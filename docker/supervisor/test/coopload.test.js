'use strict';
// Co-op load watch (spec §8.3), automatic rollback (spec §8.4), IPC schemaVersion check (spec §13)
// and the update.sh smoke verdict: UDP 24642 from /proc/net/udp fixtures, retries through the
// normal restart path, HALTED after the last failure, counter reset after a good load, rollback
// to the newest usable backup at most once per window.
// Copyright (c) 2026 Puppy Stardew Server Contributors. MIT License.

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const h = require('./harness');
const udp = require('../lib/udp');
const util = require('../lib/util');
const Persist = require('../lib/persist').Persist;
const smokeVerdict = require('../cli').smokeVerdict;
const coopload = require('../lib/coopload');
const software = require('../lib/software');

// Mods/<name>/manifest.json for the software fingerprint, and a last good load with exactly
// this software (so the rollback is not refused as software_changed / no_baseline).
function goodSoftware(c) {
  fakeMods(c.root);
  c.sup.persist.data.lastGoodLoad = { ts: new Date(Date.now() - 86400000).toISOString(), pid: 1, saveName: 'Farm_1', software: software.fingerprint(c.cfg, null) };
  c.sup.persist.save();
}
function fakeMods(root) {
  ['HostGuard', 'AutoHideHost'].forEach(function (n) {
    util.mkdirp(path.join(root, 'Mods', n));
    fs.writeFileSync(path.join(root, 'Mods', n, 'manifest.json'), '{ "Name": "' + n + '", "UniqueID": "puppy.' + n + '", "Version": "1.0.0" }');
  });
}

function persisted(cfg) { return JSON.parse(fs.readFileSync(cfg.paths.persistFile, 'utf8')); }

// Supervisor watching one fake game. env: extra environment; tweak(cfg) changes timings.
function setup(env, tweak) {
  const root = h.tmpDir();
  const game = h.fakeGame(root);
  const notifier = h.fakeNotifier();
  const e = Object.assign({ SUPERVISOR_GAME_PROCESS: game.name }, env || {});
  const s = h.makeSup(root, {
    notifier: notifier,
    env: e,
    cfg: function (cfg) {
      cfg.heartbeatTimeoutSec = 30;
      cfg.killGraceSec = 0.5;
      cfg.preRestartWaitSec = 0.2;
      cfg.restartDelaySec = 0;
      if (tweak) tweak(cfg);
    }
  });
  const net = h.netProc(root, true);
  return { root: root, game: game, sup: s.sup, cfg: s.cfg, notifier: notifier, lines: s.lines, net: net };
}

// HostGuard's three load tries in one process, each thrown by SaveGame.Load, then gave_up.
function failedLoadEvents(dataDir, saveName, opts) {
  opts = opts || {};
  for (let i = 1; i <= 3; i++) {
    h.appendEvent(dataDir, { type: 'autoload', level: 'info', detail: { result: 'started', saveName: saveName, attempt: i } });
    if (opts.timeouts) h.appendEvent(dataDir, { type: 'autoload', level: 'warn', detail: { result: 'timeout', saveName: saveName, attempt: i } });
    else h.appendEvent(dataDir, { type: 'autoload', level: 'error', detail: { result: 'failed', saveName: saveName, attempt: i, error: 'XmlException' } });
  }
  h.appendEvent(dataDir, { type: 'autoload', level: 'error', detail: { result: 'gave_up', saveName: saveName, attempt: 3 } });
}

// Waits until the Supervisor tracks `game` and has its heartbeat.
function waitTracked(c, game) {
  return h.waitFor(function () { return c.sup.game && c.sup.game.pid === game.pid && c.sup.hb.seen; }, 5000, 'tracking ' + game.pid);
}

// ---- /proc/net/udp fixtures ----------------------------------------------------------------

h.test('udp.listeningState: port 24642 (hex 6042) bound in udp or udp6; connected, other ports, missing tables', function () {
  const root = h.tmpDir();
  const n = h.netProc(root, 'udp');
  assert.strictEqual(udp.listeningState(n.dir, 24642), true);
  n.set('udp6');
  assert.strictEqual(udp.listeningState(n.dir, 24642), true, 'IPv6 dual-stack socket');
  n.set('connected');
  assert.strictEqual(udp.listeningState(n.dir, 24642), false, 'a connected socket is not a listener');
  n.set(false);
  assert.strictEqual(udp.listeningState(n.dir, 24642), false);
  assert.strictEqual(udp.listeningState(n.dir, 53), true, 'the other socket in the fixture');
  n.remove();
  assert.strictEqual(udp.listeningState(n.dir, 24642), null, 'unreadable tables: unknown');
  // Only one of the two tables readable (no IPv6 in the container): still an answer.
  util.mkdirp(path.join(n.dir, 'net'));
  fs.writeFileSync(path.join(n.dir, 'net', 'udp'), '  sl  local_address rem_address   st\n  12: 00000000:6042 00000000:0000 07 00000000:00000000 00:00000000 00000000  1000        0 12345 2 0000000000000000 0\n');
  assert.strictEqual(udp.listeningState(n.dir, 24642), true);
});

// ---- success, counters ---------------------------------------------------------------------

h.test('RUNNING needs UDP 24642: COOP_LOAD until bound, then RUNNING; a good load resets the failure count', function () {
  const c = setup();
  c.net.set(false);
  // An earlier failed attempt is on record.
  const p0 = c.sup.persist;
  p0.data.coopLoad.failures = 1;
  p0.data.coopLoad.lastFailureUtc = new Date().toISOString();
  p0.data.coopLoad.attempts.push({ ts: p0.data.coopLoad.lastFailureUtc, why: 'autoload_gave_up', saveName: 'Farm_1', saveLoadFailed: true });
  p0.save();
  const hb = h.heartbeat(c.cfg.paths.runDir, { pid: c.game.pid, state: 'ACTIVE' });
  return c.sup.start().then(function () {
    return waitTracked(c, c.game);
  }).then(function () {
    return h.sleep(400);
  }).then(function () {
    assert.strictEqual(c.sup.lifecycle.state, 'COOP_LOAD');
    assert.strictEqual(c.sup.statusObject().supervisor.udpListening, false);
    assert.strictEqual(c.sup.statusObject().supervisor.coopLoad.loaded, false);
    c.net.set('udp6');
    return h.waitFor(function () { return c.sup.lifecycle.state === 'RUNNING'; }, 3000, 'RUNNING');
  }).then(function () {
    const st = c.sup.statusObject().supervisor;
    assert.strictEqual(st.udpListening, true);
    assert.strictEqual(st.coopLoad.loaded, true);
    assert.strictEqual(st.coopLoad.failures, 0);
    assert.strictEqual(persisted(c.cfg).coopLoad.failures, 0);
    assert.strictEqual(c.sup.metrics.coopLoadSeconds.count, 1);
    hb.stop();
    c.sup.writeMetrics();
    const m = fs.readFileSync(c.cfg.paths.metricsFile, 'utf8');
    assert.ok(m.indexOf('supervisor_game_udp_listening 1\n') >= 0);
    assert.ok(m.indexOf('supervisor_coop_load_failures 0\n') >= 0);
    assert.ok(c.lines.some(function (l) { return /UDP 24642/.test(l); }));
  });
}, 15000);

h.test('ALLOW_IP_CONNECTIONS=false (or SUPERVISOR_COOP_UDP_CHECK=false): RUNNING without UDP 24642', function () {
  const c = setup({ ALLOW_IP_CONNECTIONS: 'false' });
  c.net.set(false);
  assert.strictEqual(c.cfg.coopUdpCheck, false);
  assert.strictEqual(h.makeCfg(c.root, { SUPERVISOR_COOP_UDP_CHECK: 'false' }).coopUdpCheck, false);
  assert.strictEqual(h.makeCfg(c.root, {}).coopUdpCheck, true);
  h.heartbeat(c.cfg.paths.runDir, { pid: c.game.pid, state: 'ACTIVE' });
  return c.sup.start().then(function () {
    return h.waitFor(function () { return c.sup.lifecycle.state === 'RUNNING'; }, 3000, 'RUNNING');
  }).then(function () {
    assert.strictEqual(c.sup.statusObject().supervisor.coopLoad.udpCheck, false);
    assert.deepStrictEqual(c.notifier.types(), []);
  });
}, 10000);

// ---- retries and HALTED --------------------------------------------------------------------

h.test('autoload gave_up -> restart (coop_load) -> fails again -> coop_load_failed + HALTED; halt-clear resets', function () {
  const c = setup({ SUPERVISOR_COOP_LOAD_RETRIES: '1' });
  h.fakeHostGuard(c.cfg.paths.commandsDir);
  h.fakeSave(c.cfg.paths.savesDir, 'Farm_1');
  const dataDir = c.cfg.paths.hostguardDataDir;
  let hb = h.heartbeat(c.cfg.paths.runDir, { pid: c.game.pid, state: 'TITLE', date: null, snapshot: null });
  let game2;
  return c.sup.start().then(function () {
    return waitTracked(c, c.game);
  }).then(function () {
    failedLoadEvents(dataDir, 'Farm_1');
    return c.game.exitP;
  }).then(function () {
    return h.waitFor(function () { return !c.sup.restarter.inProgress && !c.sup.game; }, 5000, 'restart done');
  }).then(function () {
    const p = persisted(c.cfg);
    assert.strictEqual(p.restarts[p.restarts.length - 1].reason, 'coop_load');
    assert.strictEqual(p.coopLoad.failures, 1);
    assert.strictEqual(p.coopLoad.attempts[0].why, 'autoload_gave_up');
    assert.strictEqual(p.coopLoad.attempts[0].saveLoadFailed, true);
    assert.strictEqual(p.halted, false);
    assert.ok(c.notifier.types().indexOf('restart_performed') >= 0);
    assert.ok(c.notifier.types().indexOf('coop_load_failed') < 0, 'no coop_load_failed before the last try');
    assert.ok(c.lines.some(function (l) { return /1\/2/.test(l); }), 'attempt 1/2 logged');
    hb.stop();
    game2 = h.fakeGame(c.root, { name: c.game.name });
    hb = h.heartbeat(c.cfg.paths.runDir, { pid: game2.pid, state: 'TITLE', date: null, snapshot: null });
    return waitTracked(c, game2);
  }).then(function () {
    failedLoadEvents(dataDir, 'Farm_1');
    return h.waitFor(function () { return c.sup.lifecycle.state === 'HALTED'; }, 4000, 'HALTED');
  }).then(function () {
    const p = persisted(c.cfg);
    assert.strictEqual(p.halted, true);
    assert.strictEqual(p.haltedCode, 'coop_load_failed');
    assert.strictEqual(p.coopLoad.failures, 2);
    const n = c.notifier.sent.filter(function (x) { return x.type === 'coop_load_failed'; });
    assert.strictEqual(n.length, 1);
    assert.strictEqual(n[0].params.halted, true);
    assert.strictEqual(n[0].params.attempts, 2);
    assert.strictEqual(n[0].params.noRollback, 'off');
    assert.ok(c.notifier.types().indexOf('halted') < 0, 'one critical notification, not two');
    assert.ok(c.lines.some(function (l) { return /halt-clear/.test(l); }), 'log says how to get out');
    return h.sleep(600);
  }).then(function () {
    assert.strictEqual(game2.exited(), false, 'no restart while HALTED');
    assert.strictEqual(c.sup.clearHalt('tester'), true);
    assert.strictEqual(persisted(c.cfg).coopLoad.failures, 0);
    assert.notStrictEqual(c.sup.lifecycle.state, 'HALTED');
  });
}, 30000);

h.test('RUNNING but UDP 24642 never bound for the grace time counts as a failed load', function () {
  const c = setup({ SUPERVISOR_COOP_LOAD_RETRIES: '2' }, function (cfg) { cfg.coopUdpGraceSec = 0.5; });
  h.fakeHostGuard(c.cfg.paths.commandsDir);
  c.net.set(false);
  h.heartbeat(c.cfg.paths.runDir, { pid: c.game.pid, state: 'ACTIVE' });
  return c.sup.start().then(function () {
    return waitTracked(c, c.game);
  }).then(function () {
    h.appendEvent(c.cfg.paths.hostguardDataDir, { type: 'autoload', detail: { result: 'started', saveName: 'Farm_1', attempt: 1 } });
    h.appendEvent(c.cfg.paths.hostguardDataDir, { type: 'autoload', detail: { result: 'loaded', saveName: 'Farm_1', attempt: 1 } });
    return c.game.exitP;
  }).then(function () {
    return h.waitFor(function () { return !c.sup.restarter.inProgress; }, 5000);
  }).then(function () {
    const p = persisted(c.cfg);
    assert.strictEqual(p.coopLoad.failures, 1);
    assert.strictEqual(p.coopLoad.attempts[0].why, 'udp_not_listening');
    assert.strictEqual(p.coopLoad.attempts[0].saveLoadFailed, false, 'the save itself loaded');
  });
}, 15000);

h.test('SUPERVISOR_COOP_LOAD_RETRIES=0: old behaviour, one coop_load_failed, no restart, no HALTED', function () {
  const c = setup({ SUPERVISOR_COOP_LOAD_RETRIES: '0' });
  h.heartbeat(c.cfg.paths.runDir, { pid: c.game.pid, state: 'TITLE', date: null, snapshot: null });
  return c.sup.start().then(function () {
    return waitTracked(c, c.game);
  }).then(function () {
    failedLoadEvents(c.cfg.paths.hostguardDataDir, 'Farm_1');
    return h.waitFor(function () { return c.notifier.types().indexOf('coop_load_failed') >= 0; }, 3000, 'notified');
  }).then(function () {
    return h.sleep(800);
  }).then(function () {
    assert.strictEqual(c.game.exited(), false);
    const p = c.sup.persist.data;
    assert.strictEqual(p.halted, false);
    assert.strictEqual(p.restarts.length, 0);
    assert.strictEqual(c.notifier.types().filter(function (t) { return t === 'coop_load_failed'; }).length, 1);
    assert.notStrictEqual(c.notifier.sent[0].params.halted, true);
  });
}, 10000);

h.test('timeout without a load HostGuard started itself (no save, VNC): notify only, no restart', function () {
  const c = setup({}, function (cfg) { cfg.coopLoadTimeoutSec = 1; });
  h.heartbeat(c.cfg.paths.runDir, { pid: c.game.pid, state: 'TITLE', date: null, snapshot: null });
  return c.sup.start().then(function () {
    return h.waitFor(function () { return c.notifier.types().indexOf('coop_load_failed') >= 0; }, 4000, 'notified');
  }).then(function () {
    return h.sleep(500);
  }).then(function () {
    assert.strictEqual(c.game.exited(), false);
    assert.strictEqual(c.sup.persist.data.restarts.length, 0);
    assert.strictEqual(c.sup.persist.data.halted, false);
  });
}, 10000);

h.test('timeout after HostGuard started a load counts and restarts; events of an earlier process are ignored', function () {
  const c = setup({}, function (cfg) { cfg.coopLoadTimeoutSec = 1; });
  h.fakeHostGuard(c.cfg.paths.commandsDir);
  h.heartbeat(c.cfg.paths.runDir, { pid: c.game.pid, state: 'LOADING', date: null, snapshot: null });
  return c.sup.start().then(function () {
    return waitTracked(c, c.game);
  }).then(function () {
    // Written long before this game process started: ignored.
    h.appendEvent(c.cfg.paths.hostguardDataDir, { ts: new Date(Date.now() - 3600000).toISOString(), type: 'autoload', detail: { result: 'gave_up', saveName: 'Farm_1' } });
    h.appendEvent(c.cfg.paths.hostguardDataDir, { type: 'autoload', detail: { result: 'started', saveName: 'Farm_1', attempt: 1 } });
    return c.game.exitP;
  }).then(function () {
    return h.waitFor(function () { return !c.sup.restarter.inProgress; }, 5000);
  }).then(function () {
    const p = persisted(c.cfg);
    assert.strictEqual(p.coopLoad.attempts[0].why, 'timeout');
    assert.strictEqual(p.coopLoad.attempts[0].saveLoadFailed, false, 'a plain timeout does not prove the save is bad');
  });
}, 15000);

// ---- automatic rollback --------------------------------------------------------------------

// Makes a daily backup of Saves/Farm_1 with the given main-file content, then waits a second so
// the backup is older than the next game start.
function dailyBackup(c, content) {
  h.fakeSave(c.cfg.paths.savesDir, 'Farm_1', content);
  return c.sup.backups.create('daily', { saveName: 'Farm_1', gameDate: { season: 'spring', day: 3, year: 1 } }).then(function (b) {
    assert.ok(b.ok, 'backup made: ' + JSON.stringify(b));
    return h.sleep(1100).then(function () { return b; });
  });
}

h.test('SUPERVISOR_AUTO_ROLLBACK=true: save fails every time -> pre-restore, newest different backup restored, auto_rollback; fails again -> HALTED', function () {
  const c = setup({ SUPERVISOR_COOP_LOAD_RETRIES: '1', SUPERVISOR_AUTO_ROLLBACK: 'true' });
  h.fakeHostGuard(c.cfg.paths.commandsDir);
  const dataDir = c.cfg.paths.hostguardDataDir;
  let older;
  let hb;
  let game2;
  let game3;
  goodSoftware(c);
  // Two backups: the newest holds exactly the broken save, so the older one must be picked.
  c.game.child.kill('SIGKILL');
  return c.game.exitP.then(function () {
    return dailyBackup(c, '<SaveGame>good</SaveGame>');
  }).then(function (b) {
    older = b;
    return dailyBackup(c, '<SaveGame>broken</SaveGame>');
  }).then(function () {
    game2 = h.fakeGame(c.root, { name: c.game.name });
    hb = h.heartbeat(c.cfg.paths.runDir, { pid: game2.pid, state: 'TITLE', date: null, snapshot: null });
    return c.sup.start();
  }).then(function () {
    return waitTracked(c, game2);
  }).then(function () {
    failedLoadEvents(dataDir, 'Farm_1');
    return game2.exitP;
  }).then(function () {
    return h.waitFor(function () { return !c.sup.restarter.inProgress && !c.sup.game; }, 5000, 'restart 1 done');
  }).then(function () {
    hb.stop();
    game3 = h.fakeGame(c.root, { name: c.game.name });
    hb = h.heartbeat(c.cfg.paths.runDir, { pid: game3.pid, state: 'TITLE', date: null, snapshot: null });
    return waitTracked(c, game3);
  }).then(function () {
    failedLoadEvents(dataDir, 'Farm_1');
    return game3.exitP;
  }).then(function () {
    return h.waitFor(function () { return c.notifier.types().indexOf('auto_rollback') >= 0 && !c.sup.restarter.inProgress; }, 8000, 'auto_rollback');
  }).then(function () {
    const pending = JSON.parse(fs.readFileSync(c.cfg.paths.restorePendingFile, 'utf8'));
    assert.strictEqual(pending.id, older.id, 'the older backup, not the copy of the broken save');
    assert.strictEqual(pending.actor, 'auto_rollback');
    const p = persisted(c.cfg);
    assert.strictEqual(p.halted, false);
    assert.ok(p.lastAutoRollbackUtc);
    assert.strictEqual(p.autoRollbacks.length, 1);
    assert.strictEqual(p.coopLoad.afterRollback.id, older.id);
    assert.strictEqual(p.restarts[p.restarts.length - 1].reason, 'restore');
    const n = c.notifier.sent.filter(function (x) { return x.type === 'auto_rollback'; })[0];
    assert.strictEqual(n.params.id, older.id);
    assert.strictEqual(n.params.saveName, 'Farm_1');
    assert.ok(c.notifier.types().indexOf('coop_load_failed') < 0);
    // The restored save gets one try: it fails too -> HALTED, no second rollback.
    hb.stop();
    const game4 = h.fakeGame(c.root, { name: c.game.name });
    hb = h.heartbeat(c.cfg.paths.runDir, { pid: game4.pid, state: 'TITLE', date: null, snapshot: null });
    return waitTracked(c, game4).then(function () {
      failedLoadEvents(dataDir, 'Farm_1');
      return h.waitFor(function () { return c.sup.lifecycle.state === 'HALTED'; }, 4000, 'HALTED');
    });
  }).then(function () {
    const n = c.notifier.sent.filter(function (x) { return x.type === 'coop_load_failed'; });
    assert.strictEqual(n.length, 1);
    assert.strictEqual(n[0].params.noRollback, 'after_rollback');
    assert.strictEqual(persisted(c.cfg).autoRollbacks.length, 1);
  });
}, 45000);

// Unit-level checks of the rollback decision with a stub Supervisor.
function stubSup(env, data) {
  const root = h.tmpDir();
  const cfg = h.makeCfg(root, env);
  const p = new Persist(cfg.paths.persistFile, null);
  Object.keys(data || {}).forEach(function (k) { p.data[k] = data[k]; });
  return { cfg: cfg, persist: p, logger: h.quietLogger([]), now: function () { return Date.now(); } };
}

h.test('rollback blockers: off, window, not every attempt a failed load, mixed saves, failed restore', function () {
  const now = Date.now();
  const sw = { imageId: 'img-1', versionsEnv: null, game: '1.6.15', smapi: '4.5.2', hostguard: '1.0.0', rules: '3', mods: 'aaaaaaaaaaaa' };
  const good = { lastGoodLoad: { ts: new Date(now - 86400000).toISOString(), saveName: 'Farm_1', software: sw } };
  const att = function (saveName, failed, s) { return { ts: new Date(now).toISOString(), gameStartUtc: new Date(now - 60000).toISOString(), why: 'autoload_gave_up', saveName: saveName, saveLoadFailed: failed, software: s === undefined ? sw : s }; };
  function blocker(env, cl, extra, noGood) {
    const s = stubSup(env, Object.assign({ coopLoad: Object.assign({ failures: cl.length, attempts: cl, lastFailureUtc: null, afterRollback: null }) }, noGood ? {} : good, extra || {}));
    return new coopload.CoopLoadMonitor(s).rollbackBlocker(now);
  }
  const on = { SUPERVISOR_AUTO_ROLLBACK: 'true' };
  assert.strictEqual(blocker({}, [att('Farm_1', true)]).code, 'off');
  assert.strictEqual(blocker(on, [att('Farm_1', true), att('Farm_1', true)]).code, null);
  assert.strictEqual(blocker(on, [att('Farm_1', true), att('Farm_1', true)]).saveName, 'Farm_1');
  assert.strictEqual(blocker(on, [att('Farm_1', true), att('Farm_1', false)]).code, 'not_save_problem');
  assert.strictEqual(blocker(on, [att('Farm_1', true), att('Farm_2', true)]).code, 'not_save_problem');
  assert.strictEqual(blocker(on, [att('Farm_1', true)], { lastAutoRollbackUtc: new Date(now - 3600000).toISOString() }).code, 'window');
  assert.strictEqual(blocker(Object.assign({ SUPERVISOR_AUTO_ROLLBACK_WINDOW: '3600' }, on), [att('Farm_1', true)],
    { lastAutoRollbackUtc: new Date(now - 7200000).toISOString() }).code, null, 'older than the window');
  // After a rollback: the restored save failed -> after_rollback; the restore itself failed -> restore_failed.
  const ar = { id: 'daily/x.tar.gz', saveName: 'Farm_1', ts: new Date(now - 30000).toISOString() };
  const s1 = stubSup(on, { coopLoad: { failures: 1, attempts: [att('Farm_1', true)], afterRollback: ar } });
  assert.strictEqual(new coopload.CoopLoadMonitor(s1).rollbackBlocker(now).code, 'after_rollback');
  const s2 = stubSup(on, { coopLoad: { failures: 1, attempts: [att('Farm_1', true)], afterRollback: ar },
    restores: [{ id: ar.id, ok: false, finishedUtc: new Date(now - 10000).toISOString(), error: 'tar failed' }] });
  assert.strictEqual(new coopload.CoopLoadMonitor(s2).rollbackBlocker(now).code, 'restore_failed');
  // Software: no good load on record, or the attempt carries no fingerprint -> no_baseline;
  // any known part changed -> software_changed (with the list); an unknown part is not compared.
  assert.strictEqual(blocker(on, [att('Farm_1', true)], {}, true).code, 'no_baseline');
  assert.strictEqual(blocker(on, [att('Farm_1', true, null)]).code, 'no_baseline');
  const modsChanged = Object.assign({}, sw, { mods: 'bbbbbbbbbbbb' });
  const b1 = blocker(on, [att('Farm_1', true), att('Farm_1', true, modsChanged)]);
  assert.strictEqual(b1.code, 'software_changed');
  assert.deepStrictEqual(b1.changed, ['mods']);
  const b2 = blocker(on, [att('Farm_1', true, Object.assign({}, sw, { hostguard: '1.1.0', imageId: 'img-2' }))]);
  assert.deepStrictEqual(b2.changed, ['imageId', 'hostguard']);
  assert.strictEqual(blocker(on, [att('Farm_1', true, Object.assign({}, sw, { hostguard: null, imageId: null }))]).code, null, 'unknown parts are not compared');
  assert.strictEqual(blocker(on, [att('Farm_1', true, { mods: null })]).code, 'no_baseline', 'nothing comparable');
  // SUPERVISOR_AUTO_ROLLBACK_SOFTWARE_CHECK=false: the round-3 decision (no software comparison).
  const offCheck = Object.assign({ SUPERVISOR_AUTO_ROLLBACK_SOFTWARE_CHECK: 'false' }, on);
  assert.strictEqual(blocker(offCheck, [att('Farm_1', true, modsChanged)]).code, null);
  assert.strictEqual(blocker(offCheck, [att('Farm_1', true)], {}, true).code, null);
  assert.strictEqual(blocker(offCheck, [att('Farm_1', true), att('Farm_1', false)]).code, 'not_save_problem');
});

h.test('auto rollback with no usable backup -> HALTED with no_backup', function () {
  const c = setup({ SUPERVISOR_COOP_LOAD_RETRIES: '1', SUPERVISOR_AUTO_ROLLBACK: 'true' });
  h.fakeHostGuard(c.cfg.paths.commandsDir);
  h.fakeSave(c.cfg.paths.savesDir, 'Farm_1');
  goodSoftware(c);
  const p0 = c.sup.persist;
  p0.data.coopLoad.failures = 1;
  p0.data.coopLoad.lastFailureUtc = new Date().toISOString();
  p0.data.coopLoad.attempts.push({ ts: p0.data.coopLoad.lastFailureUtc, gameStartUtc: new Date(Date.now() - 300000).toISOString(), why: 'autoload_gave_up', saveName: 'Farm_1', saveLoadFailed: true,
    software: p0.data.lastGoodLoad.software });
  p0.save();
  h.heartbeat(c.cfg.paths.runDir, { pid: c.game.pid, state: 'TITLE', date: null, snapshot: null });
  return c.sup.start().then(function () {
    return waitTracked(c, c.game);
  }).then(function () {
    failedLoadEvents(c.cfg.paths.hostguardDataDir, 'Farm_1');
    return h.waitFor(function () { return c.sup.lifecycle.state === 'HALTED'; }, 5000, 'HALTED');
  }).then(function () {
    const n = c.notifier.sent.filter(function (x) { return x.type === 'coop_load_failed'; });
    assert.strictEqual(n[0].params.noRollback, 'no_backup');
    assert.ok(!util.exists(c.cfg.paths.restorePendingFile));
    assert.strictEqual(c.game.exited(), false);
  });
}, 15000);

h.test('persist: coopLoad / autoRollbacks repaired from a damaged state.json', function () {
  const root = h.tmpDir();
  const f = path.join(root, 'state.json');
  fs.writeFileSync(f, JSON.stringify({ version: 1, coopLoad: { failures: 'x' }, autoRollbacks: 5, lastAutoRollbackUtc: 7 }));
  const p = new Persist(f, null);
  assert.deepStrictEqual(p.data.coopLoad, { failures: 0, attempts: [], lastFailureUtc: null, afterRollback: null });
  assert.deepStrictEqual(p.data.autoRollbacks, []);
  assert.strictEqual(p.data.lastAutoRollbackUtc, null);
});

h.test('autoLoadSetting: HOSTGUARD_AUTOLOAD wins, else AutoLoad in config.json, else true', function () {
  const root = h.tmpDir();
  const cfg = h.makeCfg(root, {});
  assert.strictEqual(coopload.autoLoadSetting(cfg), true);
  util.mkdirp(path.dirname(cfg.paths.hostguardDll));
  fs.writeFileSync(path.join(path.dirname(cfg.paths.hostguardDll), 'config.json'), JSON.stringify({ AutoLoad: false }));
  assert.strictEqual(coopload.autoLoadSetting(cfg), false);
  assert.strictEqual(coopload.autoLoadSetting(h.makeCfg(root, { HOSTGUARD_AUTOLOAD: 'true' })), true);
});

// ---- IPC schemaVersion (spec §13) ----------------------------------------------------------

h.test('schemaVersion missing / string / unsupported: HostGuard treated as absent, one notification, no commands; recovers', function () {
  const c = setup();
  const got = h.fakeHostGuard(c.cfg.paths.commandsDir);
  const hb = h.heartbeat(c.cfg.paths.runDir, { pid: c.game.pid, state: 'ACTIVE', schemaVersion: 2 });
  let port;
  return c.sup.start().then(function (p) {
    port = p;
    return h.waitFor(function () { return c.sup.schemaMismatch; }, 3000, 'mismatch');
  }).then(function () {
    return h.sleep(400);
  }).then(function () {
    assert.strictEqual(c.sup.hb.seen, false, 'no heartbeat taken from it');
    assert.strictEqual(c.sup.lifecycle.state, 'WAIT_TITLE');
    const st = c.sup.statusObject();
    assert.strictEqual(st.hostguard, null, 'no wrong data in the status');
    assert.strictEqual(st.supervisor.ipcSchema.ok, false);
    assert.strictEqual(st.supervisor.ipcSchema.found, '2');
    assert.deepStrictEqual(st.supervisor.ipcSchema.supported, [1]);
    return h.request(port, 'POST', '/api/command', { token: c.cfg.apiToken || fs.readFileSync(c.cfg.paths.tokenFile, 'utf8').trim(), body: { type: 'dump_snapshot', args: {} } });
  }).then(function (r) {
    assert.strictEqual(r.status, 409);
    assert.strictEqual(r.json.error, 'ipc_schema_mismatch');
    assert.strictEqual(got.got.length, 0, 'no command file written');
    // A string "1" or a missing field is not supported either; still one notification.
    hb.set({ schemaVersion: '1' });
    return h.sleep(300);
  }).then(function () {
    hb.set({ schemaVersion: undefined });
    return h.sleep(300);
  }).then(function () {
    assert.strictEqual(c.sup.schemaMismatch.version, null, 'shows what the file says now');
    assert.strictEqual(c.notifier.types().filter(function (t) { return t === 'ipc_schema_mismatch'; }).length, 1);
    c.sup.writeMetrics();
    assert.ok(fs.readFileSync(c.cfg.paths.metricsFile, 'utf8').indexOf('supervisor_ipc_schema_ok 0\n') >= 0);
    hb.set({ schemaVersion: 1 });
    return h.waitFor(function () { return !c.sup.schemaMismatch && c.sup.hb.seen; }, 3000, 'recovered');
  }).then(function () {
    assert.strictEqual(c.sup.statusObject().supervisor.ipcSchema.ok, true);
    assert.ok(c.sup.statusObject().hostguard);
    assert.ok(c.lines.some(function (l) { return /schemaVersion/.test(l) && /(又能识别|supported again)/.test(l); }));
    // A new mismatch later is a new episode: notified again.
    hb.set({ schemaVersion: 3 });
    return h.waitFor(function () { return c.notifier.types().filter(function (t) { return t === 'ipc_schema_mismatch'; }).length === 2; }, 3000, 'second episode');
  });
}, 15000);

// ---- update.sh smoke verdict ---------------------------------------------------------------

h.test('smokeVerdict: OK / WAIT / FAIL / HALTED_BEFORE', function () {
  const started = '2026-12-17T10:00:00.000Z';
  function v(sup) { return smokeVerdict({ supervisor: Object.assign({ startedUtc: started }, sup) }).word; }
  assert.strictEqual(smokeVerdict(null).word, 'WAIT');
  assert.strictEqual(v({ halted: true, haltedSince: '2026-12-17T10:05:00.000Z' }), 'FAIL');
  assert.strictEqual(v({ halted: true, haltedSince: '2026-12-16T10:05:00.000Z' }), 'HALTED_BEFORE');
  const hg = { hostguardInstalled: true, ipcSchema: { ok: true }, game: { pid: 1 } };
  assert.strictEqual(v(Object.assign({ state: 'RUNNING', coopLoad: { loaded: true } }, hg)), 'OK');
  assert.strictEqual(v(Object.assign({ state: 'COOP_LOAD', coopLoad: { loaded: false }, hostguardHeartbeatSeen: true, savesPresent: true }, hg)), 'WAIT');
  assert.strictEqual(v(Object.assign({ state: 'COOP_LOAD', coopLoad: { loaded: false }, hostguardHeartbeatSeen: true, savesPresent: false }, hg)), 'OK');
  assert.strictEqual(v(Object.assign({ state: 'COOP_LOAD', coopLoad: { loaded: false }, hostguardHeartbeatSeen: true, hostguardAutoLoad: false }, hg)), 'OK');
  // No HostGuard, or a state file of an unsupported version: game process + UDP.
  assert.strictEqual(v({ hostguardInstalled: false, game: { pid: 1 }, udpListening: true }), 'OK');
  assert.strictEqual(v({ hostguardInstalled: false, game: { pid: 1 }, udpListening: false }), 'WAIT');
  assert.strictEqual(v({ hostguardInstalled: false, game: null, udpListening: false }), 'WAIT');
  assert.strictEqual(v({ hostguardInstalled: false, game: { pid: 1 }, udpListening: false, coopLoad: { udpCheck: false } }), 'OK');
  const mm = smokeVerdict({ supervisor: { startedUtc: started, hostguardInstalled: true, ipcSchema: { ok: false }, game: { pid: 1 }, udpListening: true } });
  assert.strictEqual(mm.word, 'OK');
  assert.ok(/ipc_schema_mismatch/.test(mm.detail));
});

h.test('cli smoke-check: one line and exit code; WAIT (exit 1) when the Supervisor is not reachable', function () {
  const root = h.tmpDir();
  const env = h.envFor(root, { SUPERVISOR_API_PORT: '1', SUPERVISOR_API_TOKEN: 'abcdefghijklmnopqrstuvwxyz' });
  return h.runNode([path.join(__dirname, '..', 'cli.js'), 'smoke-check'], env, 20000).then(function (r) {
    assert.strictEqual(r.code, 1);
    assert.strictEqual(r.stdout.trim(), 'WAIT supervisor_unreachable');
  });
}, 25000);
