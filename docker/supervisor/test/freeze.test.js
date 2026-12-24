'use strict';
// Experimental idle freeze with a fake /proc (net/udp + udp6) and a fake game: off by default,
// save_now then SIGSTOP, wake on rx_queue of port 24642 (hex 6042), POST /api/wake, no HUNG while
// frozen, thaw after IDLE_FREEZE_MAX_HOURS, thaw when the Supervisor stops.
// Copyright (c) 2026 Puppy Stardew Server Contributors. MIT License.

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const h = require('./harness');
const udp = require('../lib/udp');

function setup(env, tweak) {
  const root = h.tmpDir();
  const game = h.fakeGame(root);
  const proc = h.fakeProc(root, [game.pid]);
  const notifier = h.fakeNotifier();
  const s = h.makeSup(root, {
    notifier: notifier,
    env: Object.assign({ SUPERVISOR_GAME_PROCESS: game.name, SUPERVISOR_PROC_DIR: proc.dir }, env || {}),
    cfg: function (cfg) {
      cfg.heartbeatTimeoutSec = 1;
      cfg.idleFreeze.afterSec = 0.3;
      cfg.idleFreeze.pollMs = 50;
      if (tweak) tweak(cfg);
    }
  });
  const hg = h.fakeHostGuard(s.cfg.paths.commandsDir);
  const hb = h.heartbeat(s.cfg.paths.runDir, { pid: game.pid, state: 'IDLE_PAUSED', onlineCount: 0 });
  return { root: root, game: game, proc: proc, sup: s.sup, cfg: s.cfg, hg: hg, hb: hb, notifier: notifier };
}

// Freeze, then stop the heartbeat like a real stopped process would.
function frozen(c) {
  return c.sup.start().then(function () {
    return h.waitFor(function () { return c.sup.freezer.isFrozen(); }, 5000, 'frozen');
  }).then(function () {
    c.hb.stop();
    return h.waitFor(function () { return h.procState(c.game.pid) === 'T'; }, 2000, 'process stopped');
  });
}

h.test('/proc/net/udp parsing: port 24642 (6042) rx_queue from udp and udp6', function () {
  const text = '  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode ref pointer drops\n' +
    '  12: 00000000:6042 00000000:0000 07 00000000:00000340 00:00000000 00000000  1000        0 12345 2 0000000000000000 0\n' +
    '  13: 0100007F:0035 00000000:0000 07 00000000:00000010 00:00000000 00000000     0        0 1 2 0000000000000000 0\n';
  const s = udp.parseProcNetUdp(text, 24642);
  assert.strictEqual(s.length, 1);
  assert.strictEqual(s[0].rxQueue, 0x340);
  const root = h.tmpDir();
  const p = h.fakeProc(root, []);
  assert.strictEqual(udp.rxPending(p.dir, 24642), 0);
  assert.strictEqual(udp.isListening(p.dir, 24642), true);
  fs.writeFileSync(path.join(p.dir, 'net', 'udp6'), text.replace('00000000:6042', '00000000000000000000000000000000:6042'));
  assert.strictEqual(udp.rxPending(p.dir, 24642), 0x340);
  assert.strictEqual(udp.rxPending(path.join(root, 'missing'), 24642), 0);
});

h.test('IDLE_FREEZE is off by default: an idle game is never stopped', function () {
  const c = setup({}, function (cfg) { assert.strictEqual(cfg.idleFreeze.enabled, false); });
  return c.sup.start().then(function () { return h.sleep(1200); }).then(function () {
    assert.strictEqual(c.sup.freezer.isFrozen(), false);
    assert.notStrictEqual(h.procState(c.game.pid), 'T');
    assert.deepStrictEqual(c.hg.types(), []);
  });
}, 10000);

h.test('freezes after the idle time (save_now first), no HUNG while frozen, wakes on UDP rx_queue', function () {
  const c = setup({ IDLE_FREEZE: 'true' });
  return frozen(c).then(function () {
    assert.deepStrictEqual(c.hg.types(), ['save_now']);
    assert.strictEqual(c.sup.lifecycle.state, 'FROZEN');
    const p = JSON.parse(fs.readFileSync(c.cfg.paths.persistFile, 'utf8'));
    assert.strictEqual(p.frozen.pid, c.game.pid);
    assert.ok(/idle_frozen 1/.test(fs.readFileSync(c.cfg.paths.metricsFile, 'utf8')));
    return h.sleep(2000); // longer than the 1 s heartbeat timeout
  }).then(function () {
    assert.strictEqual(c.sup.lifecycle.state, 'FROZEN');
    assert.deepStrictEqual(c.notifier.types(), []);
    assert.strictEqual(c.game.exited(), false);
    c.hb = h.heartbeat(c.cfg.paths.runDir, { pid: c.game.pid, state: 'ACTIVE', onlineCount: 1 });
    c.proc.setUdp(0x40);
    return h.waitFor(function () { return !c.sup.freezer.isFrozen(); }, 2000, 'thawed');
  }).then(function () {
    assert.strictEqual(c.sup.freezer.lastThawReason, 'udp');
    assert.notStrictEqual(h.procState(c.game.pid), 'T');
    assert.ok(/idle_frozen 0/.test(fs.readFileSync(c.cfg.paths.metricsFile, 'utf8')));
    return h.waitFor(function () { return c.sup.lifecycle.state === 'RUNNING'; }, 2000, 'RUNNING');
  });
}, 15000);

h.test('POST /api/wake thaws the game', function () {
  const c = setup({ IDLE_FREEZE: 'true' });
  return frozen(c).then(function () {
    return h.request(c.sup.boundPort, 'POST', '/api/wake', { token: c.sup.api.token() });
  }).then(function (r) {
    assert.strictEqual(r.status, 200);
    assert.deepStrictEqual(r.json, { wasFrozen: true });
    assert.notStrictEqual(h.procState(c.game.pid), 'T');
    assert.strictEqual(c.sup.freezer.lastThawReason, 'api');
    assert.strictEqual(JSON.parse(fs.readFileSync(c.cfg.paths.persistFile, 'utf8')).frozen, null);
  });
}, 15000);

h.test('thaws after IDLE_FREEZE_MAX_HOURS for a health check; a thawed game that stays silent is HUNG', function () {
  const c = setup({ IDLE_FREEZE: 'true' }, function (cfg) { cfg.idleFreeze.maxHours = 1.5 / 3600; cfg.autoRestart = false; });
  return frozen(c).then(function () {
    return h.waitFor(function () { return !c.sup.freezer.isFrozen(); }, 4000, 'max hours thaw');
  }).then(function () {
    assert.strictEqual(c.sup.freezer.lastThawReason, 'max_hours');
    assert.notStrictEqual(h.procState(c.game.pid), 'T');
    // No heartbeat after the thaw: judged HUNG after the full timeout (counted from the thaw).
    return h.waitFor(function () { return c.sup.lifecycle.state === 'HUNG'; }, 4000, 'HUNG after thaw');
  }).then(function () {
    assert.deepStrictEqual(c.notifier.types(), ['hung_detected']);
  });
}, 15000);

h.test('players online or a non-idle state prevent the freeze; save_now refused -> no freeze', function () {
  const c = setup({ IDLE_FREEZE: 'true' });
  c.hb.set({ onlineCount: 1 });
  return c.sup.start().then(function () { return h.sleep(800); }).then(function () {
    assert.strictEqual(c.sup.freezer.isFrozen(), false);
    c.hb.set({ onlineCount: 0, state: 'ACTIVE' });
    return h.sleep(800);
  }).then(function () {
    assert.strictEqual(c.sup.freezer.isFrozen(), false);
    assert.deepStrictEqual(c.hg.types(), []);
    c.hg.stop();
    const hg2 = h.fakeHostGuard(c.cfg.paths.commandsDir, function () { return { accepted: false, error: 'players_online' }; });
    c.hb.set({ state: 'IDLE_PAUSED' });
    return h.waitFor(function () { return hg2.got.length >= 1; }, 3000).then(function () { return h.sleep(300); });
  }).then(function () {
    assert.strictEqual(c.sup.freezer.isFrozen(), false);
    assert.notStrictEqual(h.procState(c.game.pid), 'T');
  });
}, 15000);

h.test('stopping the Supervisor thaws a frozen game; a new Supervisor thaws one left frozen', function () {
  const c = setup({ IDLE_FREEZE: 'true' });
  return frozen(c).then(function () {
    return c.sup.stop();
  }).then(function () {
    assert.notStrictEqual(h.procState(c.game.pid), 'T');
    // Simulate a crash that left the game stopped and the persisted frozen marker behind.
    process.kill(c.game.pid, 'SIGSTOP');
    const procs = require('../lib/procs');
    const startMs = procs.processStartMs('/proc', c.game.pid);
    const Persist = require('../lib/persist').Persist;
    const p = new Persist(c.cfg.paths.persistFile, null);
    p.data.frozen = { pid: c.game.pid, startMs: startMs, sinceMs: Date.now(), since: new Date().toISOString() };
    p.save();
    return h.waitFor(function () { return h.procState(c.game.pid) === 'T'; }, 2000);
  }).then(function () {
    const s2 = h.makeSup(c.root, { notifier: h.fakeNotifier(),
      env: { SUPERVISOR_GAME_PROCESS: c.game.name, SUPERVISOR_PROC_DIR: c.proc.dir } });
    s2.sup.freezer.recoverOnStart();
    return h.waitFor(function () { return h.procState(c.game.pid) !== 'T'; }, 2000, 'thawed on start').then(function () {
      assert.strictEqual(s2.sup.persist.data.frozen, null);
    });
  });
}, 15000);
