'use strict';
// Round-5 fixes: the co-op load record carries the container run (a record from a run that was
// stopped or killed with the game is not counted), fingerprints only from the current game
// process's state file, process_exited never counts as a save problem, the last good load per
// save, and stuck_detected passing on HostGuard's outcome / restartAfterMinutes.
// Copyright (c) 2026 Puppy Stardew Server Contributors. MIT License.

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const h = require('./harness');
const util = require('../lib/util');
const procs = require('../lib/procs');
const software = require('../lib/software');
const messages = require('../lib/messages');
const coopload = require('../lib/coopload');
const Persist = require('../lib/persist').Persist;

function persisted(cfg) { return JSON.parse(fs.readFileSync(cfg.paths.persistFile, 'utf8')); }

function writeManifest(root, folder, text) {
  util.mkdirp(path.join(root, 'Mods', folder));
  fs.writeFileSync(path.join(root, 'Mods', folder, 'manifest.json'), text);
}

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
  writeManifest(root, 'HostGuard', '{ "UniqueID": "puppy.HostGuard", "Version": "1.0.0" }');
  return { root: root, game: game, sup: s.sup, cfg: s.cfg, notifier: notifier, lines: s.lines };
}

function waitTracked(c, game) {
  return h.waitFor(function () { return c.sup.game && c.sup.game.pid === game.pid && c.sup.hb.seen; }, 5000, 'tracking ' + game.pid);
}

function oldRecord(c, extra) {
  return Object.assign({ pid: 999999, gameStartUtc: new Date(Date.now() - 120000).toISOString(), startedUtc: new Date(Date.now() - 100000).toISOString(),
    saveName: 'Farm_1', loaded: false, loadFailures: 1, gaveUp: false, errors: ['XmlException'], software: software.fingerprint(c.cfg, null) }, extra || {});
}

// ---- container run identity ---------------------------------------------------------------------

h.test('procs.containerRunId: boot ID + PID 1 start time; changes with PID 1, null when unreadable', function () {
  const real = procs.containerRunId('/proc');
  assert.ok(real && /^[0-9a-f-]+\/\d+$/.test(real), String(real));
  assert.strictEqual(procs.containerRunId('/proc'), real, 'stable');
  const root = h.tmpDir();
  util.mkdirp(path.join(root, 'sys', 'kernel', 'random'));
  util.mkdirp(path.join(root, '1'));
  fs.writeFileSync(path.join(root, 'sys', 'kernel', 'random', 'boot_id'), 'abcd-1234\n');
  const stat = function (ticks) { return '1 (run-as-steam.s) S 0 1 1 0 -1 4194560 0 0 0 0 0 0 0 0 20 0 1 0 ' + ticks + ' 0 0\n'; };
  fs.writeFileSync(path.join(root, '1', 'stat'), stat(5000));
  assert.strictEqual(procs.containerRunId(root), 'abcd-1234/5000');
  fs.writeFileSync(path.join(root, '1', 'stat'), stat(9000));
  assert.strictEqual(procs.containerRunId(root), 'abcd-1234/9000', 'a new container run has a new PID 1');
  fs.unlinkSync(path.join(root, 'sys', 'kernel', 'random', 'boot_id'));
  assert.strictEqual(procs.containerRunId(root), null);
});

h.test('load record from an earlier container run that ended without the Supervisor seeing the game exit (docker kill, OOM, GAME_STOP_GRACE=0): not counted', function () {
  const c = setup({ SUPERVISOR_COOP_LOAD_RETRIES: '2' });
  c.sup.persist.data.coopLoadInProgress = oldRecord(c, { runId: 'other-boot/1' });
  c.sup.persist.save();
  h.heartbeat(c.cfg.paths.runDir, { pid: c.game.pid, state: 'TITLE', date: null, snapshot: null });
  return c.sup.start().then(function () {
    return waitTracked(c, c.game);
  }).then(function () {
    return h.waitFor(function () { return persisted(c.cfg).coopLoadInProgress === null; }, 3000, 'record dropped');
  }).then(function () {
    const p = persisted(c.cfg);
    assert.strictEqual(p.coopLoad.failures, 0, 'a stopped container is not a failed load');
    assert.ok(c.lines.some(function (l) { return /不算失败的加载|not counted as a failed load/.test(l); }));
  });
}, 10000);

h.test('load record from an earlier container run whose Supervisor saw the game gone (exitSeen): counted as process_exited, never a save problem', function () {
  const c = setup({ SUPERVISOR_COOP_LOAD_RETRIES: '2' });
  c.sup.persist.data.coopLoadInProgress = oldRecord(c, { runId: 'other-boot/1', exitSeen: true });
  c.sup.persist.save();
  h.heartbeat(c.cfg.paths.runDir, { pid: c.game.pid, state: 'TITLE', date: null, snapshot: null });
  return c.sup.start().then(function () {
    return h.waitFor(function () { return persisted(c.cfg).coopLoad.failures === 1; }, 3000, 'counted');
  }).then(function () {
    const a = persisted(c.cfg).coopLoad.attempts[0];
    assert.strictEqual(a.why, 'process_exited');
    assert.strictEqual(a.saveLoadFailed, false, 'HostGuard reported a failed try before the crash; still not a save problem');
    assert.strictEqual(c.sup.persist.data.restarts.length, 0);
  });
}, 10000);

h.test('the load record carries the container run; shutdown after the game is gone marks it exitSeen', function () {
  const c = setup({ SUPERVISOR_COOP_LOAD_RETRIES: '2' });
  h.heartbeat(c.cfg.paths.runDir, { pid: c.game.pid, state: 'LOADING', date: null, snapshot: null });
  return c.sup.start().then(function () {
    return waitTracked(c, c.game);
  }).then(function () {
    h.appendEvent(c.cfg.paths.hostguardDataDir, { type: 'autoload', detail: { result: 'started', saveName: 'Farm_1', attempt: 1 } });
    return h.waitFor(function () { return persisted(c.cfg).coopLoadInProgress; }, 3000, 'load on record');
  }).then(function () {
    const ip = persisted(c.cfg).coopLoadInProgress;
    assert.strictEqual(ip.runId, procs.containerRunId('/proc'));
    assert.ok(ip.runId, 'run identity readable here');
    assert.notStrictEqual(ip.exitSeen, true);
    // The game dies and the Supervisor is stopped before its next tick notices (the steam phase
    // ended): the record stays for the next start, marked as seen gone.
    c.sup.stopped = true;
    c.game.child.kill('SIGKILL');
    return c.game.exitP;
  }).then(function () {
    c.sup.stopped = false;
    return c.sup.stop();
  }).then(function () {
    const ip = persisted(c.cfg).coopLoadInProgress;
    assert.ok(ip, 'kept for the next start');
    assert.strictEqual(ip.exitSeen, true);
  });
}, 15000);

h.test('a load record without a run identity (written before round 5) is still counted', function () {
  const c = setup({ SUPERVISOR_COOP_LOAD_RETRIES: '2' });
  c.sup.persist.data.coopLoadInProgress = oldRecord(c);
  c.sup.persist.save();
  h.heartbeat(c.cfg.paths.runDir, { pid: c.game.pid, state: 'TITLE', date: null, snapshot: null });
  return c.sup.start().then(function () {
    return h.waitFor(function () { return persisted(c.cfg).coopLoad.failures === 1; }, 3000, 'counted');
  });
}, 10000);

// ---- fingerprint only from the current game process -----------------------------------------------

h.test('fingerprint at load start: versions from a state file of an earlier game process are not used', function () {
  const c = setup();
  // State file still from the previous game process (other pid), with old versions.
  h.writeState(c.cfg.paths.runDir, { pid: 424242, state: 'ACTIVE', versions: { game: '1.6.14', smapi: '4.0.0', hostguard: '0.9.0', rules: 2 } });
  return c.sup.start().then(function () {
    return h.waitFor(function () { return c.sup.game && c.sup.game.pid === c.game.pid; }, 5000, 'game found');
  }).then(function () {
    h.appendEvent(c.cfg.paths.hostguardDataDir, { type: 'autoload', detail: { result: 'started', saveName: 'Farm_1', attempt: 1 } });
    return h.waitFor(function () { return c.sup.coopMon.cur.sw; }, 3000, 'fingerprint taken');
  }).then(function () {
    const sw = c.sup.coopMon.cur.sw;
    assert.strictEqual(sw.game, null, 'old process versions not used');
    assert.strictEqual(sw.hostguard, null);
    assert.ok(sw.mods, 'the rest is still read');
    // The state file of the current process is used.
    h.writeState(c.cfg.paths.runDir, { pid: c.game.pid, state: 'LOADING', versions: { game: '1.6.15', smapi: '4.5.2', hostguard: '1.0.0', rules: 3 } });
    return h.waitFor(function () { return c.sup.hgRaw && c.sup.hgRaw.pid === c.game.pid; }, 3000, 'state read');
  }).then(function () {
    assert.strictEqual(c.sup.coopMon._fingerprint().game, '1.6.15');
  });
}, 10000);

// ---- last good load per save -----------------------------------------------------------------------

function blockerSetup(extra) {
  const root = h.tmpDir();
  const s = h.makeSup(root, { env: Object.assign({ SUPERVISOR_AUTO_ROLLBACK: 'true', SUPERVISOR_COOP_LOAD_RETRIES: '1' }, extra || {}), findGame: function () { return null; } });
  const p = s.sup.persist.data;
  const swA = { imageId: 'img1', versionsEnv: 'v', game: '1.6.15', smapi: '4.5.2', hostguard: '1.0.0', rules: '3', mods: 'modsA' };
  const swB = Object.assign({}, swA, { mods: 'modsB' });
  return { sup: s.sup, p: p, swA: swA, swB: swB };
}

function failedAttempts(p, save, sw) {
  p.coopLoad.failures = 2;
  p.coopLoad.attempts = [1, 2].map(function () {
    return { ts: new Date().toISOString(), gameStartUtc: new Date(Date.now() - 60000).toISOString(), pid: 5, why: 'autoload_gave_up', saveName: save, saveLoadFailed: true, software: sw };
  });
}

h.test('rollback software check compares with the last good load of the failing save, not of another save', function () {
  const b = blockerSetup();
  // Farm_A loaded fine with mods A; later Farm_B loaded fine with other mods (lastGoodLoad = Farm_B).
  b.p.goodLoads = { Farm_A: { ts: '2026-12-01T00:00:00.000Z', pid: 1, software: b.swA }, Farm_B: { ts: '2026-12-02T00:00:00.000Z', pid: 2, software: b.swB } };
  b.p.lastGoodLoad = { ts: '2026-12-02T00:00:00.000Z', pid: 2, saveName: 'Farm_B', software: b.swB };
  failedAttempts(b.p, 'Farm_A', b.swA);
  const r = b.sup.coopMon.rollbackBlocker(Date.now());
  assert.strictEqual(r.code, null, JSON.stringify(r));
  assert.strictEqual(r.saveName, 'Farm_A');
  // Farm_A failing with mods B: changed since Farm_A last loaded fine.
  failedAttempts(b.p, 'Farm_A', b.swB);
  assert.strictEqual(b.sup.coopMon.rollbackBlocker(Date.now()).code, 'software_changed');
  // A save that never loaded fine has no baseline, even though other saves do.
  failedAttempts(b.p, 'Farm_C', b.swA);
  assert.strictEqual(b.sup.coopMon.rollbackBlocker(Date.now()).code, 'no_baseline');
});

h.test('state.json from round 4 (lastGoodLoad only): used for its own save, no_baseline for another save', function () {
  const b = blockerSetup();
  b.p.goodLoads = {};
  b.p.lastGoodLoad = { ts: '2026-12-02T00:00:00.000Z', pid: 2, saveName: 'Farm_A', software: b.swA };
  failedAttempts(b.p, 'Farm_A', b.swA);
  assert.strictEqual(b.sup.coopMon.rollbackBlocker(Date.now()).code, null);
  failedAttempts(b.p, 'Farm_B', b.swA);
  assert.strictEqual(b.sup.coopMon.rollbackBlocker(Date.now()).code, 'no_baseline');
});

h.test('a good load is stored per save (newest saves kept); persist drops broken entries', function () {
  const b = blockerSetup();
  const mon = b.sup.coopMon;
  const n = coopload.GOOD_LOADS_KEPT + 3;
  const t0 = Date.parse('2026-12-01T00:00:00.000Z');
  for (let i = 0; i < n; i++) {
    b.sup.game = { pid: 100 + i, startMs: t0 + i * 60000 };
    mon.cur = { done: false, failed: false, al: { saveName: 'Farm_' + i, started: true, loaded: true }, sw: null, clockMs: 0, noUdpSinceMs: null };
    mon._succeeded(t0 + i * 60000 + 30000);
  }
  const p = JSON.parse(fs.readFileSync(b.sup.cfg.paths.persistFile, 'utf8'));
  assert.strictEqual(Object.keys(p.goodLoads).length, coopload.GOOD_LOADS_KEPT);
  assert.ok(p.goodLoads['Farm_' + (n - 1)] && !p.goodLoads.Farm_0, Object.keys(p.goodLoads).join(','));
  assert.strictEqual(p.lastGoodLoad.saveName, 'Farm_' + (n - 1));
  assert.strictEqual(p.goodLoads['Farm_' + (n - 1)].pid, 100 + n - 1);
  // Broken entries are dropped on load.
  p.goodLoads.Bad = { ts: 'x' };
  p.goodLoads.Worse = 5;
  fs.writeFileSync(b.sup.cfg.paths.persistFile, JSON.stringify(p));
  const again = new Persist(b.sup.cfg.paths.persistFile, h.quietLogger());
  assert.ok(!again.data.goodLoads.Bad && !again.data.goodLoads.Worse);
  assert.strictEqual(Object.keys(again.data.goodLoads).length, coopload.GOOD_LOADS_KEPT);
  fs.writeFileSync(b.sup.cfg.paths.persistFile, JSON.stringify({ goodLoads: [1, 2] }));
  assert.deepStrictEqual(new Persist(b.sup.cfg.paths.persistFile, h.quietLogger()).data.goodLoads, {});
});

h.test('process_exited attempts never make a rollback possible (not_save_problem)', function () {
  const b = blockerSetup();
  b.p.goodLoads = { Farm_A: { ts: '2026-12-01T00:00:00.000Z', pid: 1, software: b.swA } };
  failedAttempts(b.p, 'Farm_A', b.swA);
  b.p.coopLoad.attempts[1].why = 'process_exited';
  b.p.coopLoad.attempts[1].saveLoadFailed = false;
  assert.strictEqual(b.sup.coopMon.rollbackBlocker(Date.now()).code, 'not_save_problem');
});

// ---- stuck_detected: outcome and restartAfterMinutes ------------------------------------------------

h.test('stuck_detected: watchdog-only L4 says a restart follows in N minutes (zh/en)', function () {
  const root = h.tmpDir();
  const notifier = h.fakeNotifier();
  const s = h.makeSup(root, { notifier: notifier, findGame: function () { return null; } });
  return s.sup.start().then(function () {
    h.appendEvent(s.cfg.paths.hostguardDataDir, { type: 'escalate', level: 'error',
      detail: { level: 'L4', reason: 'no_progress', stuckState: 'IN_MENU', restartAllowed: true, restartAfterMinutes: 15 } });
    return h.waitFor(function () { return notifier.sent.length >= 1; }, 3000);
  }).then(function () {
    const n = notifier.sent[0];
    assert.strictEqual(n.type, 'stuck_detected');
    assert.strictEqual(n.params.restartAfterMinutes, 15);
    assert.strictEqual(n.opts.level, undefined, 'normal level');
    const zh = messages.render('stuck_detected', n.params, 'zh');
    const en = messages.render('stuck_detected', n.params, 'en');
    assert.ok(/15 分钟内情况没有变化，接着会重启游戏/.test(zh.message), zh.message);
    assert.ok(/within 15 min, a game restart follows/.test(en.message), en.message);
    assert.ok(/原因 no_progress/.test(zh.message));
  });
});

h.test('stuck_detected: hold_timeout with outcome restart_not_done says the requested restart did not happen (critical)', function () {
  const root = h.tmpDir();
  const notifier = h.fakeNotifier();
  const s = h.makeSup(root, { notifier: notifier, findGame: function () { return null; } });
  return s.sup.start().then(function () {
    h.appendEvent(s.cfg.paths.hostguardDataDir, { type: 'escalate', level: 'error',
      detail: { level: 'L5', reason: 'hold_timeout', outcome: 'restart_not_done', stuckReason: 'no_progress', stuckState: 'IN_MENU', holdMinutes: 10 } });
    h.appendEvent(s.cfg.paths.hostguardDataDir, { type: 'escalate', level: 'error',
      detail: { level: 'L5', reason: 'hold_timeout', outcome: 'restart_refused', stuckState: 'IN_MENU', holdMinutes: 30 } });
    h.appendEvent(s.cfg.paths.hostguardDataDir, { type: 'escalate', level: 'error',
      detail: { level: 'L4', reason: 'hold_timeout', outcome: 'hold_timeout', stuckState: 'IN_MENU', holdMinutes: 60 } });
    return h.waitFor(function () { return notifier.sent.length >= 3; }, 3000);
  }).then(function () {
    const a = notifier.sent[0];
    assert.strictEqual(a.params.outcome, 'restart_not_done');
    assert.strictEqual(a.opts.level, 'critical');
    const zh = messages.render('stuck_detected', a.params, 'zh');
    const en = messages.render('stuck_detected', a.params, 'en');
    assert.strictEqual(zh.title, '请求的重启没有发生');
    assert.ok(/已经等了 10 分钟/.test(zh.message) && /重启没有发生/.test(zh.message), zh.message);
    assert.ok(/did not happen/.test(en.title + en.message) && /10 min ago/.test(en.message), en.message);
    const b = notifier.sent[1];
    assert.strictEqual(b.params.outcome, 'restart_refused');
    assert.ok(/没有请求重启/.test(messages.render('stuck_detected', b.params, 'zh').message));
    assert.ok(/did not ask for a restart/.test(messages.render('stuck_detected', b.params, 'en').message));
    const c = notifier.sent[2];
    assert.ok(/等了 60 分钟没有人处理/.test(messages.render('stuck_detected', c.params, 'zh').message));
    // Unknown or odd outcomes are not passed on.
    assert.strictEqual(messages.render('stuck_detected', { state: 'X', outcome: null }, 'zh').title, '房主疑似卡住');
  });
});

h.test('stuck_detected: outcome that is not a plain code is ignored', function () {
  const root = h.tmpDir();
  const notifier = h.fakeNotifier();
  const s = h.makeSup(root, { notifier: notifier, findGame: function () { return null; } });
  return s.sup.start().then(function () {
    h.appendEvent(s.cfg.paths.hostguardDataDir, { type: 'escalate',
      detail: { level: 'L4', reason: 'hold_timeout', outcome: 'Restart Not Done <b>', restartAfterMinutes: -3, stuckState: 'IN_MENU' } });
    return h.waitFor(function () { return notifier.sent.length >= 1; }, 3000);
  }).then(function () {
    assert.strictEqual(notifier.sent[0].params.outcome, null);
    assert.strictEqual(notifier.sent[0].params.restartAfterMinutes, null);
  });
});
