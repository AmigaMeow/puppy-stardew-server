'use strict';
// Round-6 fixes: a deliberate docker stop (run-as-steam.sh's stop marker) never counts a game
// exit during a co-op load as a failed load, also when the game exits before the Supervisor gets
// SIGTERM; a round-4 state.json keeps its lastGoodLoad baseline when another save loads.
// Copyright (c) 2026 Puppy Stardew Server Contributors. MIT License.

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const h = require('./harness');
const util = require('../lib/util');
const Persist = require('../lib/persist').Persist;

function persisted(cfg) { return JSON.parse(fs.readFileSync(cfg.paths.persistFile, 'utf8')); }

function setup(env) {
  const root = h.tmpDir();
  const game = h.fakeGame(root);
  const notifier = h.fakeNotifier();
  const s = h.makeSup(root, {
    notifier: notifier,
    env: Object.assign({ SUPERVISOR_GAME_PROCESS: game.name }, env || {}),
    cfg: function (cfg) { cfg.heartbeatTimeoutSec = 30; cfg.killGraceSec = 0.5; cfg.preRestartWaitSec = 0.2; cfg.restartDelaySec = 0; }
  });
  h.netProc(root, true);
  util.mkdirp(path.join(root, 'Mods', 'HostGuard'));
  fs.writeFileSync(path.join(root, 'Mods', 'HostGuard', 'manifest.json'), '{ "UniqueID": "puppy.HostGuard", "Version": "1.0.0" }');
  return { root: root, game: game, sup: s.sup, cfg: s.cfg, notifier: notifier, lines: s.lines };
}

// What run-as-steam.sh does on docker stop, just before it signals the game.
function writeStopMarker(cfg) {
  util.mkdirp(path.dirname(cfg.paths.stopMarkerFile));
  fs.writeFileSync(cfg.paths.stopMarkerFile, 'TERM\n');
}

// A game whose HostGuard started loading Farm_1 (co-op not up yet).
function loading(c) {
  h.heartbeat(c.cfg.paths.runDir, { pid: c.game.pid, state: 'LOADING', date: null, snapshot: null });
  return c.sup.start().then(function () {
    return h.waitFor(function () { return c.sup.game && c.sup.game.pid === c.game.pid && c.sup.hb.seen; }, 5000, 'tracking');
  }).then(function () {
    h.appendEvent(c.cfg.paths.hostguardDataDir, { type: 'autoload', detail: { result: 'started', saveName: 'Farm_1', attempt: 1 } });
    return h.waitFor(function () { return persisted(c.cfg).coopLoadInProgress; }, 3000, 'load on record');
  });
}

h.test('config: the stop marker path defaults to /run/puppy-stardew/stop-requested (run-as-steam.sh writes it there)', function () {
  const cfg = require('../lib/config').loadConfig({});
  assert.strictEqual(cfg.paths.stopMarkerFile, '/run/puppy-stardew/stop-requested');
  const script = fs.readFileSync(path.join(__dirname, '..', '..', 'scripts', 'run-as-steam.sh'), 'utf8');
  assert.ok(script.indexOf('RAS_STOP_MARKER="/run/puppy-stardew/stop-requested"') >= 0, 'same path in run-as-steam.sh');
});

h.test('docker stop: the game exits during a co-op load after the stop marker and before the Supervisor gets SIGTERM: not counted', function () {
  const c = setup({ SUPERVISOR_COOP_LOAD_RETRIES: '2' });
  return loading(c).then(function () {
    writeStopMarker(c.cfg);
    c.game.child.kill('SIGKILL'); // the game stops quickly; the Supervisor's next tick sees it gone
    return c.game.exitP;
  }).then(function () {
    return h.waitFor(function () { return c.sup.game === null; }, 4000, 'exit noticed');
  }).then(function () {
    return h.sleep(300);
  }).then(function () {
    const p = persisted(c.cfg);
    assert.strictEqual(p.coopLoad.failures, 0, 'a deliberate stop is never a failed load');
    assert.strictEqual(p.coopLoad.attempts.length, 0);
    assert.strictEqual(p.coopLoadInProgress, null, 'record dropped');
    assert.strictEqual(c.notifier.sent.length, 0, JSON.stringify(c.notifier.sent));
    assert.ok(c.lines.some(function (l) { return /docker stop/.test(l) && /不算联机加载失败/.test(l); }), c.lines.join('\n'));
    return c.sup.stop();
  }).then(function () {
    assert.strictEqual(persisted(c.cfg).coopLoadInProgress, null, 'nothing left for the next start');
  });
}, 15000);

h.test('docker stop: the game is already gone when the Supervisor shuts down (stop marker): record dropped, not marked exitSeen', function () {
  const c = setup({ SUPERVISOR_COOP_LOAD_RETRIES: '2' });
  return loading(c).then(function () {
    c.sup.stopped = true; // no tick notices the exit before the shutdown
    writeStopMarker(c.cfg);
    c.game.child.kill('SIGKILL');
    return c.game.exitP;
  }).then(function () {
    c.sup.stopped = false;
    return c.sup.stop();
  }).then(function () {
    const p = persisted(c.cfg);
    assert.strictEqual(p.coopLoadInProgress, null, 'the next start has nothing to count');
    assert.strictEqual(p.coopLoad.failures, 0);
  });
}, 15000);

h.test('no stop marker (the steam phase ended by itself): a game gone at shutdown is still kept as exitSeen', function () {
  const c = setup({ SUPERVISOR_COOP_LOAD_RETRIES: '2' });
  return loading(c).then(function () {
    c.sup.stopped = true;
    c.game.child.kill('SIGKILL');
    return c.game.exitP;
  }).then(function () {
    c.sup.stopped = false;
    return c.sup.stop();
  }).then(function () {
    const ip = persisted(c.cfg).coopLoadInProgress;
    assert.ok(ip && ip.exitSeen === true, JSON.stringify(ip));
  });
}, 15000);

h.test('a stop marker older than PID 1 (left by an earlier container run) does not count: the crash is counted', function () {
  const c = setup({ SUPERVISOR_COOP_LOAD_RETRIES: '2' });
  return loading(c).then(function () {
    writeStopMarker(c.cfg);
    fs.utimesSync(c.cfg.paths.stopMarkerFile, 1000, 1000); // 1970: before PID 1 started
    c.game.child.kill('SIGKILL');
    return h.waitFor(function () { return persisted(c.cfg).coopLoad.failures === 1; }, 4000, 'counted');
  }).then(function () {
    assert.strictEqual(persisted(c.cfg).coopLoad.attempts[0].why, 'process_exited');
    assert.strictEqual(c.sup.stopRequested(), false);
  });
}, 15000);

h.test('stopRequested: false without the file or for a folder; true once a fresh marker is seen, and stays true', function () {
  const root = h.tmpDir();
  const s = h.makeSup(root, { findGame: function () { return null; } });
  assert.strictEqual(s.sup.stopRequested(), false);
  util.mkdirp(s.cfg.paths.stopMarkerFile);
  assert.strictEqual(s.sup.stopRequested(), false, 'a folder is not a marker');
  util.rmrf(s.cfg.paths.stopMarkerFile);
  writeStopMarker(s.cfg);
  assert.strictEqual(s.sup.stopRequested(), true);
  fs.unlinkSync(s.cfg.paths.stopMarkerFile);
  assert.strictEqual(s.sup.stopRequested(), true, 'remembered');
});

// ---- round-4 state.json: lastGoodLoad is kept as its save's baseline ---------------------------------

h.test('state.json from round 4: lastGoodLoad seeds goodLoads, so a good load of another save does not lose it', function () {
  const root = h.tmpDir();
  const cfg = h.makeCfg(root);
  const swA = { imageId: 'img1', versionsEnv: 'v', game: '1.6.15', smapi: '4.5.2', hostguard: '1.0.0', rules: '3', mods: 'modsA' };
  util.mkdirp(path.dirname(cfg.paths.persistFile));
  const old = require('../lib/persist').defaults();
  delete old.goodLoads;
  old.lastGoodLoad = { ts: '2026-12-01T00:00:00.000Z', pid: 7, saveName: 'Farm_A', software: swA };
  fs.writeFileSync(cfg.paths.persistFile, JSON.stringify(old));
  const loaded = new Persist(cfg.paths.persistFile, null);
  assert.deepStrictEqual(loaded.data.goodLoads, { Farm_A: { ts: '2026-12-01T00:00:00.000Z', pid: 7, software: swA } });

  // The Supervisor starts with that file; then Farm_B loads fine (lastGoodLoad becomes Farm_B).
  const s = h.makeSup(root, { env: { SUPERVISOR_AUTO_ROLLBACK: 'true', SUPERVISOR_COOP_LOAD_RETRIES: '1' }, findGame: function () { return null; } });
  const mon = s.sup.coopMon;
  s.sup.game = { pid: 200, startMs: Date.now() - 60000 };
  mon.cur = { done: false, failed: false, al: { saveName: 'Farm_B', started: true, loaded: true }, sw: null, clockMs: 0, noUdpSinceMs: null };
  mon._succeeded(Date.now());
  const p2 = new Persist(cfg.paths.persistFile, null).data;
  assert.strictEqual(p2.lastGoodLoad.saveName, 'Farm_B');
  assert.ok(p2.goodLoads.Farm_A && p2.goodLoads.Farm_B, Object.keys(p2.goodLoads).join(','));
  assert.deepStrictEqual(p2.goodLoads.Farm_A.software, swA);

  // Farm_A failing later with the same software still has its baseline (no no_baseline).
  s.sup.persist.data.coopLoad.failures = 2;
  s.sup.persist.data.coopLoad.attempts = [1, 2].map(function () {
    return { ts: new Date().toISOString(), gameStartUtc: new Date(Date.now() - 60000).toISOString(), pid: 5, why: 'autoload_gave_up', saveName: 'Farm_A', saveLoadFailed: true, software: swA };
  });
  assert.strictEqual(mon.rollbackBlocker(Date.now()).code, null);
});

h.test('persist: goodLoads already present is not touched by lastGoodLoad; an invalid save name is not seeded', function () {
  const root = h.tmpDir();
  const file = path.join(root, 'state.json');
  const sw = { mods: 'm' };
  fs.writeFileSync(file, JSON.stringify({ lastGoodLoad: { ts: 't2', pid: 2, saveName: 'Farm_B', software: sw }, goodLoads: { Farm_A: { ts: 't1', pid: 1, software: sw } } }));
  assert.deepStrictEqual(Object.keys(new Persist(file, null).data.goodLoads), ['Farm_A']);
  fs.writeFileSync(file, JSON.stringify({ lastGoodLoad: { ts: 't2', pid: 2, saveName: '../x', software: sw } }));
  assert.deepStrictEqual(new Persist(file, null).data.goodLoads, {});
  fs.writeFileSync(file, JSON.stringify({ lastGoodLoad: { ts: 't2', pid: 2, saveName: null, software: sw } }));
  assert.deepStrictEqual(new Persist(file, null).data.goodLoads, {});
});

// ---- stuck_detected texts after the round-6 HostGuard changes -----------------------------------------

h.test('stuck_detected: restart_refused no longer claims "not allowed by its configuration" (zh/en)', function () {
  const messages = require('../lib/messages');
  const p = { state: 'IN_MENU', outcome: 'restart_refused', holdMinutes: 15, level: 'L5' };
  const zh = messages.render('stuck_detected', p, 'zh');
  const en = messages.render('stuck_detected', p, 'en');
  assert.ok(!/配置不允许/.test(zh.message) && /同一个游戏日已经重启过一次/.test(zh.message), zh.message);
  assert.ok(!/configuration/.test(en.message) && /second restart on the same game day/.test(en.message), en.message);
});

h.test('stuck_detected: L4 with restartRefusal restart_loop says no automatic restart follows; restartAfterMinutes ignored then', function () {
  const messages = require('../lib/messages');
  const root = h.tmpDir();
  const notifier = h.fakeNotifier();
  const s = h.makeSup(root, { notifier: notifier, findGame: function () { return null; } });
  return s.sup.start().then(function () {
    h.appendEvent(s.cfg.paths.hostguardDataDir, { type: 'escalate', level: 'error',
      detail: { level: 'L4', reason: 'no_progress', stuckState: 'IN_MENU', restartAfterMinutes: 15, restartRefusal: 'restart_loop' } });
    h.appendEvent(s.cfg.paths.hostguardDataDir, { type: 'escalate', level: 'error',
      detail: { level: 'L4', reason: 'no_progress', stuckState: 'IN_MENU', restartAfterMinutes: null, restartRefusal: 'already_requested' } });
    return h.waitFor(function () { return notifier.sent.length >= 1; }, 3000);
  }).then(function () {
    return h.sleep(500);
  }).then(function () {
    const a = notifier.sent[0];
    assert.strictEqual(a.params.noRestart, 'restart_loop');
    assert.strictEqual(a.params.restartAfterMinutes, null);
    const zh = messages.render('stuck_detected', a.params, 'zh').message;
    const en = messages.render('stuck_detected', a.params, 'en').message;
    assert.ok(/这次不会再自动重启/.test(zh) && !/接着会重启游戏/.test(zh), zh);
    assert.ok(/no automatic restart follows/.test(en) && !/a game restart follows/.test(en), en);
    sentOther(notifier.sent.slice(1));
  });
  function sentOther(rest) {
    // The second one may be merged into the first (same stuck episode); when sent, it makes no restart claim.
    rest.forEach(function (n) {
      assert.strictEqual(n.params.noRestart, null);
      assert.ok(!/接着会重启游戏|这次不会再自动重启/.test(messages.render('stuck_detected', n.params, 'zh').message));
    });
  }
});
