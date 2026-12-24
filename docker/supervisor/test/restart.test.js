'use strict';
// Restart controller and lifecycle with a fake game (a copy of `sleep`): heartbeat gating,
// SIGTERM / SIGKILL, pre-restart chat_say / save_now, pre-restart backup, limits, backoff, HALTED.
// Copyright (c) 2026 Puppy Stardew Server Contributors. MIT License.

const assert = require('assert');
const fs = require('fs');
const h = require('./harness');
const Persist = require('../lib/persist').Persist;
const procs = require('../lib/procs');

// Supervisor that only sees the given fake game. tweak(cfg) may change timings.
function setup(gameOpts, tweak) {
  const root = h.tmpDir();
  const game = h.fakeGame(root, gameOpts);
  const notifier = h.fakeNotifier();
  const s = h.makeSup(root, {
    notifier: notifier,
    env: { SUPERVISOR_GAME_PROCESS: game.name },
    cfg: function (cfg) {
      cfg.heartbeatTimeoutSec = 1;
      cfg.killGraceSec = 0.5;
      cfg.preRestartWaitSec = 0.2;
      cfg.restartDelaySec = 0;
      if (tweak) tweak(cfg);
    }
  });
  return { root: root, game: game, sup: s.sup, cfg: s.cfg, notifier: notifier, lines: s.lines };
}

function persisted(cfg) { return JSON.parse(fs.readFileSync(cfg.paths.persistFile, 'utf8')); }

h.test('procs: finds the fake game by name and reads its start time', function () {
  const root = h.tmpDir();
  const game = h.fakeGame(root);
  return h.waitFor(function () { return procs.findGame('/proc', game.name, {}); }, 3000).then(function (g) {
    assert.strictEqual(g.pid, game.pid);
    assert.ok(Math.abs(g.startMs - Date.now()) < 60000);
    assert.strictEqual(procs.findGame('/proc', 'NoSuchGameName123', {}), null);
    assert.strictEqual(procs.sameProcess('/proc', game.pid, g.startMs + 10000), false);
  });
});

h.test('without any HostGuard heartbeat the game is never killed (WAIT_TITLE)', function () {
  const c = setup();
  return c.sup.start().then(function () {
    return h.sleep(2500);
  }).then(function () {
    assert.strictEqual(c.game.exited(), false);
    assert.strictEqual(c.sup.lifecycle.state, 'WAIT_TITLE');
    assert.strictEqual(c.sup.hb.seen, false);
    assert.deepStrictEqual(c.notifier.types(), []);
  });
}, 10000);

h.test('a heartbeat from another pid does not count; the game is not killed', function () {
  const c = setup();
  h.writeState(c.cfg.paths.runDir, { pid: 999999, wallClockUtc: new Date(Date.now() - 60000).toISOString() });
  return c.sup.start().then(function () { return h.sleep(2500); }).then(function () {
    assert.strictEqual(c.game.exited(), false);
    assert.strictEqual(c.sup.hb.seen, false);
  });
}, 10000);

h.test('lifecycle follows HostGuard: TITLE -> COOP_LOAD, ACTIVE + netReady -> RUNNING', function () {
  const c = setup();
  const hb = h.heartbeat(c.cfg.paths.runDir, { pid: c.game.pid, state: 'TITLE', date: null, snapshot: null });
  return c.sup.start().then(function () {
    return h.waitFor(function () { return c.sup.lifecycle.state === 'COOP_LOAD'; }, 3000, 'COOP_LOAD');
  }).then(function () {
    hb.set({ state: 'ACTIVE', snapshot: { netReady: true, saveName: 'Farm_1' }, date: { season: 'spring', day: 1, year: 1, dayNumber: 1 } });
    return h.waitFor(function () { return c.sup.lifecycle.state === 'RUNNING'; }, 3000, 'RUNNING');
  }).then(function () {
    assert.strictEqual(c.sup.metrics.coopLoadSeconds.count, 1);
    assert.strictEqual(c.sup.hb.saveName, 'Farm_1');
  });
}, 10000);

h.test('heartbeat stops -> HUNG -> SIGTERM restart, recorded in state.json, pre-restart backup', function () {
  const c = setup();
  h.fakeSave(c.cfg.paths.savesDir, 'Farm_1');
  const hb = h.heartbeat(c.cfg.paths.runDir, { pid: c.game.pid, state: 'ACTIVE', onlineCount: 0 });
  return c.sup.start().then(function () {
    return h.waitFor(function () { return c.sup.lifecycle.state === 'RUNNING'; }, 3000, 'RUNNING');
  }).then(function () {
    hb.stop();
    return c.game.exitP;
  }).then(function (exit) {
    assert.strictEqual(exit.signal, 'SIGTERM');
    return h.waitFor(function () { return !c.sup.restarter.inProgress; }, 3000);
  }).then(function () {
    const p = persisted(c.cfg);
    assert.strictEqual(p.restarts.length, 1);
    assert.strictEqual(p.restarts[0].reason, 'hung');
    assert.strictEqual(p.restarts[0].pid, c.game.pid);
    assert.strictEqual(p.restartsByReason.hung, 1);
    assert.deepStrictEqual(c.notifier.types(), ['hung_detected', 'restart_performed']);
    const kinds = c.sup.backups.list().map(function (b) { return b.kind; });
    assert.deepStrictEqual(kinds, ['pre-restart']);
    assert.strictEqual(c.sup.lastRestartResult.ok, true);
    assert.strictEqual(c.sup.lifecycle.state, 'STARTING_GAME');
  });
}, 15000);

h.test('a game that ignores SIGTERM gets SIGKILL after the grace period', function () {
  const c = setup({ ignoreTerm: true });
  h.heartbeat(c.cfg.paths.runDir, { pid: c.game.pid, state: 'ACTIVE', onlineCount: 0 });
  h.fakeHostGuard(c.cfg.paths.commandsDir);
  const t0 = Date.now();
  return c.sup.start().then(function () {
    return h.waitFor(function () { return c.sup.hb.seen; }, 3000);
  }).then(function () {
    const r = c.sup.restarter.request('api', { source: 'api', detail: 'test' });
    assert.strictEqual(r.ok, true);
    return c.game.exitP;
  }).then(function (exit) {
    assert.strictEqual(exit.signal, 'SIGKILL');
    assert.ok(Date.now() - t0 >= 500);
    return h.waitFor(function () { return c.sup.lastRestartResult; }, 3000);
  }).then(function (res) {
    assert.strictEqual(res.ok, true);
  });
}, 15000);

h.test('pre-restart: players online -> chat_say and wait; nobody online -> save_now', function () {
  const c = setup();
  const hb = h.heartbeat(c.cfg.paths.runDir, { pid: c.game.pid, state: 'ACTIVE', onlineCount: 2 });
  const hg = h.fakeHostGuard(c.cfg.paths.commandsDir);
  return c.sup.start().then(function () {
    return h.waitFor(function () { return c.sup.hb.seen && c.sup.hb.onlineCount === 2; }, 3000);
  }).then(function () {
    return c.sup.restarter._warn('api');
  }).then(function () {
    assert.deepStrictEqual(hg.types(), ['chat_say']);
    assert.ok(hg.got[0].args.text.length <= 200);
    hb.set({ onlineCount: 0 });
    return h.waitFor(function () { return c.sup.hb.onlineCount === 0; }, 3000);
  }).then(function () {
    return c.sup.restarter._warn('api');
  }).then(function () {
    assert.deepStrictEqual(hg.types(), ['chat_say', 'save_now']);
  });
}, 10000);

h.test('backoff: delay x 2^(n-1), capped at 300 s; limit inside the window', function () {
  const c = setup(null, function (cfg) { cfg.restartDelaySec = 10; cfg.restartMax = 3; cfg.restartWindowSec = 3600; });
  const now = Date.now();
  const d = c.sup.persist.data;
  const rc = c.sup.restarter;
  assert.strictEqual(rc.backoffMs(now), 0);
  d.restarts.push({ ts: new Date(now - 1000).toISOString(), reason: 'hung' });
  assert.strictEqual(rc.backoffMs(now), 9000);
  d.restarts.push({ ts: new Date(now - 1000).toISOString(), reason: 'hung' });
  assert.strictEqual(rc.backoffMs(now), 19000);
  c.cfg.restartDelaySec = 200;
  assert.strictEqual(rc.backoffMs(now), 299000); // 400 s capped to 300 s
  // Old entries outside the window and restores (counted:false) do not count.
  d.restarts.push({ ts: new Date(now - 7200 * 1000).toISOString(), reason: 'hung' });
  d.restarts.push({ ts: new Date(now - 10).toISOString(), reason: 'restore', counted: false });
  assert.strictEqual(rc.recentRestarts(now).length, 2);
});

h.test('restart limit reached by an automatic restart -> HALTED, game left running', function () {
  const c = setup(null, function (cfg) { cfg.restartMax = 2; });
  const now = Date.now();
  c.sup.persist.data.restarts.push({ ts: new Date(now - 60000).toISOString(), reason: 'hung' });
  c.sup.persist.data.restarts.push({ ts: new Date(now - 30000).toISOString(), reason: 'hung' });
  c.sup.persist.save();
  const hb = h.heartbeat(c.cfg.paths.runDir, { pid: c.game.pid, state: 'ACTIVE' });
  return c.sup.start().then(function () {
    return h.waitFor(function () { return c.sup.hb.seen; }, 3000);
  }).then(function () {
    // A manual restart over the limit is refused without HALTED.
    const r = c.sup.restarter.request('api', {});
    assert.strictEqual(r.ok, false);
    assert.strictEqual(r.error, 'restart_limit');
    assert.strictEqual(c.sup.persist.data.halted, false);
    hb.stop();
    return h.waitFor(function () { return c.sup.lifecycle.state === 'HALTED'; }, 4000, 'HALTED');
  }).then(function () {
    const p = persisted(c.cfg);
    assert.strictEqual(p.halted, true);
    assert.strictEqual(p.haltedCode, 'restart_limit');
    assert.ok(p.haltedReason);
    assert.ok(c.notifier.types().indexOf('halted') >= 0);
    return h.sleep(1500);
  }).then(function () {
    assert.strictEqual(c.game.exited(), false);
    // While HALTED nothing restarts.
    assert.strictEqual(c.sup.restarter.request('hung', {}).error, 'halted');
  });
}, 15000);

h.test('two L5 requests on the same game day -> HALTED (counted across game restarts)', function () {
  const c = setup();
  const date = { season: 'summer', day: 5, year: 2, dayNumber: 33 };
  let hb = h.heartbeat(c.cfg.paths.runDir, { pid: c.game.pid, state: 'STUCK', date: date });
  h.fakeHostGuard(c.cfg.paths.commandsDir);
  const dataDir = c.cfg.paths.hostguardDataDir;
  let game2;
  return c.sup.start().then(function () {
    return h.waitFor(function () { return c.sup.hb.seen; }, 3000);
  }).then(function () {
    h.appendEvent(dataDir, { type: 'restart_requested', detail: { reason: 'L5', requestedBy: 'recovery' } });
    return c.game.exitP;
  }).then(function () {
    return h.waitFor(function () { return !c.sup.restarter.inProgress && !c.sup.game; }, 5000, 'restart done');
  }).then(function () {
    assert.strictEqual(persisted(c.cfg).restarts[0].reason, 'l5');
    hb.stop();
    // The "next" game process (same fake binary name).
    game2 = h.fakeGame(c.root, { name: c.game.name });
    hb = h.heartbeat(c.cfg.paths.runDir, { pid: game2.pid, state: 'STUCK', date: date });
    return h.waitFor(function () { return c.sup.game && c.sup.game.pid === game2.pid && c.sup.hb.seen; }, 5000, 'game2 heartbeat');
  }).then(function () {
    h.appendEvent(dataDir, { type: 'restart_requested', detail: { reason: 'L5' } });
    return h.waitFor(function () { return c.sup.lifecycle.state === 'HALTED'; }, 3000, 'HALTED');
  }).then(function () {
    const p = persisted(c.cfg);
    assert.strictEqual(p.haltedCode, 'l5_repeat');
    assert.strictEqual(p.l5['Farm_1|2-summer-5'], 2);
    return h.sleep(800);
  }).then(function () {
    assert.strictEqual(game2.exited(), false);
    // Persisted: a new Supervisor process still sees HALTED.
    const p2 = new Persist(c.cfg.paths.persistFile, null);
    assert.strictEqual(p2.data.halted, true);
    // Clearing HALTED resets the L5 counts and allows restarts again.
    assert.strictEqual(c.sup.clearHalt('tester'), true);
    assert.deepStrictEqual(persisted(c.cfg).l5, {});
    assert.notStrictEqual(c.sup.lifecycle.state, 'HALTED');
  });
}, 20000);

h.test('SUPERVISOR_AUTO_RESTART=false: HUNG is only notified', function () {
  const c = setup(null, function (cfg) { cfg.autoRestart = false; });
  const hb = h.heartbeat(c.cfg.paths.runDir, { pid: c.game.pid, state: 'ACTIVE' });
  return c.sup.start().then(function () {
    return h.waitFor(function () { return c.sup.hb.seen; }, 3000);
  }).then(function () {
    hb.stop();
    return h.waitFor(function () { return c.sup.lifecycle.state === 'HUNG'; }, 4000, 'HUNG');
  }).then(function () {
    return h.sleep(1000);
  }).then(function () {
    assert.strictEqual(c.game.exited(), false);
    assert.deepStrictEqual(c.notifier.types(), ['hung_detected']);
    assert.strictEqual(c.notifier.sent[0].params.autoRestart, false);
  });
}, 10000);

h.test('restart history from state.json limits restarts after a Supervisor restart', function () {
  const c = setup(null, function (cfg) { cfg.restartMax = 1; });
  c.sup.persist.data.restarts.push({ ts: new Date(Date.now() - 5000).toISOString(), reason: 'hung' });
  c.sup.persist.save();
  // A second Supervisor instance reading the same file.
  const c2 = h.makeSup(c.root, { env: { SUPERVISOR_GAME_PROCESS: c.game.name }, notifier: h.fakeNotifier(),
    cfg: function (cfg) { cfg.restartMax = 1; } });
  assert.strictEqual(c2.sup.restarter.recentRestarts(Date.now()).length, 1);
  c2.sup.game = { pid: c.game.pid, startMs: null };
  assert.strictEqual(c2.sup.restarter.request('api', {}).error, 'restart_limit');
});

h.test('chat-requested restarts (chat_vote/chat_admin) do not count as L5 for HALTED', function () {
  const c = setup(null, function (cfg) { cfg.autoRestart = false; });
  h.heartbeat(c.cfg.paths.runDir, { pid: c.game.pid, state: 'ACTIVE' });
  return c.sup.start().then(function () {
    return h.waitFor(function () { return c.sup.hb.seen; }, 3000);
  }).then(function () {
    h.appendEvent(c.cfg.paths.hostguardDataDir, { type: 'restart_requested', detail: { reason: 'chat_vote', requestedBy: 'Alice,Bob' } });
    h.appendEvent(c.cfg.paths.hostguardDataDir, { type: 'restart_requested', detail: { reason: 'chat_admin', requestedBy: 'Alice' } });
    return h.sleep(600);
  }).then(function () {
    assert.strictEqual(c.sup.persist.data.halted, false);
    assert.deepStrictEqual(c.sup.persist.data.l5, {});
    assert.deepStrictEqual(c.notifier.types(), []);
    assert.strictEqual(c.game.exited(), false);
  });
}, 10000);

h.test('HUNG restart waiting for backoff is called off when the heartbeat comes back', function () {
  const c = setup(null, function (cfg) { cfg.restartDelaySec = 3; });
  c.sup.persist.data.restarts.push({ ts: new Date().toISOString(), reason: 'hung' });
  c.sup.persist.save();
  const fields = { pid: c.game.pid, state: 'ACTIVE' };
  let hb = h.heartbeat(c.cfg.paths.runDir, fields);
  return c.sup.start().then(function () {
    return h.waitFor(function () { return c.sup.lifecycle.state === 'RUNNING'; }, 3000);
  }).then(function () {
    hb.stop();
    return h.waitFor(function () { return c.sup.restarter.inProgress; }, 4000, 'restart pending');
  }).then(function () {
    assert.strictEqual(c.sup.restarter.current.phase, 'backoff');
    hb = h.heartbeat(c.cfg.paths.runDir, fields);
    return h.waitFor(function () { return c.sup.lastRestartResult; }, 5000, 'restart result');
  }).then(function (res) {
    assert.strictEqual(res.aborted, true);
    return h.waitFor(function () { return c.sup.lifecycle.state === 'RUNNING'; }, 3000);
  }).then(function () {
    assert.strictEqual(c.game.exited(), false);
    assert.strictEqual(JSON.parse(fs.readFileSync(c.cfg.paths.persistFile, 'utf8')).restarts.length, 1);
  });
}, 15000);

h.test('chat restart over the limit is refused (said in chat), never HALTED; auto restarts ignore chat ones', function () {
  const c = setup(null, function (cfg) { cfg.restartMax = 2; cfg.chatRestartCooldownSec = 0; });
  const now = Date.now();
  c.sup.persist.data.restarts.push({ ts: new Date(now - 60000).toISOString(), reason: 'chat' });
  c.sup.persist.data.restarts.push({ ts: new Date(now - 30000).toISOString(), reason: 'chat' });
  c.sup.persist.save();
  h.heartbeat(c.cfg.paths.runDir, { pid: c.game.pid, state: 'ACTIVE', onlineCount: 2 });
  const hg = h.fakeHostGuard(c.cfg.paths.commandsDir);
  return c.sup.start().then(function () {
    return h.waitFor(function () { return c.sup.hb.seen; }, 3000);
  }).then(function () {
    h.appendEvent(c.cfg.paths.hostguardDataDir, { type: 'restart_requested', detail: { reason: 'chat_vote', requestedBy: 'Alice,Bob' } });
    return h.waitFor(function () { return hg.types().indexOf('chat_say') >= 0; }, 3000, 'refusal in chat');
  }).then(function () {
    assert.ok(/重启次数太多/.test(hg.got[0].args.text), hg.got[0].args.text);
    assert.strictEqual(c.sup.persist.data.halted, false);
    assert.strictEqual(c.sup.restarter.inProgress, false);
    assert.strictEqual(c.game.exited(), false);
    assert.deepStrictEqual(c.notifier.types(), []);
    // The two chat restarts do not count for the automatic HALTED decision.
    assert.strictEqual(c.sup.restarter.recentRestarts(Date.now(), { excludeChat: true }).length, 0);
    // (l5, not hung: a hung restart is called off while the heartbeat is alive.)
    const r = c.sup.restarter.request('l5', { source: 'test' });
    assert.strictEqual(r.ok, true);
    return c.game.exitP;
  }).then(function () {
    assert.strictEqual(c.sup.persist.data.halted, false);
  });
}, 15000);

h.test('chat restart cooldown (SUPERVISOR_CHAT_RESTART_COOLDOWN) is persisted and refuses a second chat restart', function () {
  const c = setup(null, function (cfg) { cfg.chatRestartCooldownSec = 1800; });
  h.heartbeat(c.cfg.paths.runDir, { pid: c.game.pid, state: 'ACTIVE', onlineCount: 0 });
  const hg = h.fakeHostGuard(c.cfg.paths.commandsDir);
  return c.sup.start().then(function () {
    return h.waitFor(function () { return c.sup.hb.seen; }, 3000);
  }).then(function () {
    h.appendEvent(c.cfg.paths.hostguardDataDir, { type: 'restart_requested', detail: { reason: 'chat_admin', requestedBy: 'Alice' } });
    return c.game.exitP;
  }).then(function () {
    return h.waitFor(function () { return !c.sup.restarter.inProgress; }, 5000);
  }).then(function () {
    const p = persisted(c.cfg);
    assert.strictEqual(p.restarts[0].reason, 'chat');
    assert.ok(p.lastChatRestartUtc);
    // A new Supervisor (e.g. after a container restart) still knows the cooldown.
    const c2 = h.makeSup(c.root, { env: { SUPERVISOR_GAME_PROCESS: c.game.name, SUPERVISOR_CHAT_RESTART_COOLDOWN: '1800' }, notifier: h.fakeNotifier() });
    c2.sup.game = { pid: 12345, startMs: null };
    const r = c2.sup.restarter.request('chat', {});
    assert.strictEqual(r.ok, false);
    assert.strictEqual(r.error, 'chat_cooldown');
    assert.ok(r.waitSeconds > 1700 && r.waitSeconds <= 1800, String(r.waitSeconds));
    assert.strictEqual(c2.sup.persist.data.halted, false);
    assert.ok(/分钟后才能再用聊天命令重启/.test(require('../lib/messages').chatRestartRefused('zh', 'chat_cooldown', r.waitSeconds)));
    assert.strictEqual(hg.types().indexOf('chat_say'), -1);
  });
}, 20000);

h.test('chat_admin restart skips SUPERVISOR_CHAT_RESTART_COOLDOWN; chat_vote inside the cooldown is refused', function () {
  const c = setup(null, function (cfg) { cfg.chatRestartCooldownSec = 1800; });
  const now = Date.now();
  c.sup.persist.data.restarts.push({ ts: new Date(now - 60000).toISOString(), reason: 'chat' });
  c.sup.persist.data.lastChatRestartUtc = new Date(now - 60000).toISOString();
  c.sup.persist.save();
  h.heartbeat(c.cfg.paths.runDir, { pid: c.game.pid, state: 'ACTIVE', onlineCount: 0 });
  const hg = h.fakeHostGuard(c.cfg.paths.commandsDir);
  return c.sup.start().then(function () {
    return h.waitFor(function () { return c.sup.hb.seen; }, 3000);
  }).then(function () {
    // Direct check of the controller: only the explicit exemption skips the cooldown.
    assert.strictEqual(c.sup.restarter.chatCooldownMs(Date.now()) > 0, true);
    h.appendEvent(c.cfg.paths.hostguardDataDir, { type: 'restart_requested', detail: { reason: 'chat_vote', requestedBy: 'Alice,Bob' } });
    return h.waitFor(function () { return hg.types().indexOf('chat_say') >= 0; }, 3000, 'refusal in chat');
  }).then(function () {
    assert.ok(/分钟后才能再用聊天命令重启/.test(hg.got[0].args.text), hg.got[0].args.text);
    assert.strictEqual(c.game.exited(), false);
    assert.strictEqual(c.sup.restarter.inProgress, false);
    h.appendEvent(c.cfg.paths.hostguardDataDir, { type: 'restart_requested', detail: { reason: 'chat_admin', requestedBy: '123456789' } });
    return c.game.exitP;
  }).then(function () {
    return h.waitFor(function () { return !c.sup.restarter.inProgress; }, 5000);
  }).then(function () {
    const p = persisted(c.cfg);
    assert.strictEqual(p.halted, false);
    assert.deepStrictEqual(p.l5, {});
    assert.strictEqual(p.restarts.length, 2);
    assert.strictEqual(p.restarts[1].reason, 'chat');
    assert.strictEqual(p.restarts[1].detail, 'chat_admin');
    // The admin restart restarts the cooldown timer (same as HostGuard's own chat cooldown).
    assert.strictEqual(p.lastChatRestartUtc, p.restarts[1].ts);
  });
}, 20000);

h.test('chat_admin restart over the window limit is still refused and never HALTED', function () {
  const c = setup(null, function (cfg) { cfg.restartMax = 1; cfg.chatRestartCooldownSec = 1800; });
  c.sup.persist.data.restarts.push({ ts: new Date(Date.now() - 30000).toISOString(), reason: 'chat' });
  c.sup.persist.save();
  c.sup.game = { pid: c.game.pid, startMs: null };
  const r = c.sup.restarter.request('chat', { skipChatCooldown: true });
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.error, 'restart_limit');
  assert.strictEqual(c.sup.persist.data.halted, false);
  const r2 = c.sup.restarter.request('chat', {});
  assert.strictEqual(r2.error, 'chat_cooldown');
  assert.strictEqual(c.sup.persist.data.halted, false);
});

h.test('restart_performed ("restarting") is sent and state.json written BEFORE the game is stopped', function () {
  const seen = [];
  const c = setup();
  const notifier = c.notifier;
  notifier.notify = function (type, params) {
    seen.push({ type: type, params: params, gameAlive: !c.game.exited(), persisted: JSON.parse(fs.readFileSync(c.cfg.paths.persistFile, 'utf8')) });
    return new Promise(function (r) { setTimeout(function () { r({ sent: true }); }, 300); });
  };
  h.heartbeat(c.cfg.paths.runDir, { pid: c.game.pid, state: 'ACTIVE', onlineCount: 0 });
  h.fakeHostGuard(c.cfg.paths.commandsDir);
  let notifiedAt = 0;
  return c.sup.start().then(function () {
    return h.waitFor(function () { return c.sup.hb.seen; }, 3000);
  }).then(function () {
    assert.strictEqual(c.sup.restarter.request('api', { detail: 'test' }).ok, true);
    return h.waitFor(function () { return seen.length; }, 5000, 'notification');
  }).then(function () {
    notifiedAt = Date.now();
    return c.game.exitP;
  }).then(function () {
    const rp = seen.filter(function (x) { return x.type === 'restart_performed'; })[0];
    assert.ok(rp, JSON.stringify(seen));
    assert.strictEqual(rp.gameAlive, true);
    assert.strictEqual(rp.persisted.restarts.length, 1);
    assert.strictEqual(rp.params.fullContainer, true); // ENABLE_CRASH_RESTART not set
    assert.ok(Date.now() - notifiedAt >= 200, 'the stop waited for the notification');
    const zh = require('../lib/messages').render('restart_performed', rp.params, 'zh');
    assert.strictEqual(zh.title, '正在重启游戏');
    assert.ok(/整个容器会跟着重启/.test(zh.message));
  });
}, 15000);

h.test('a notification that hangs delays the stop by at most restartNotifyWaitMs', function () {
  const c = setup(null, function (cfg) { cfg.restartNotifyWaitMs = 400; cfg.crashRestart = true; });
  c.notifier.notify = function () { return new Promise(function () {}); };
  h.heartbeat(c.cfg.paths.runDir, { pid: c.game.pid, state: 'ACTIVE', onlineCount: 0 });
  h.fakeHostGuard(c.cfg.paths.commandsDir);
  let t0;
  return c.sup.start().then(function () {
    return h.waitFor(function () { return c.sup.hb.seen; }, 3000);
  }).then(function () {
    t0 = Date.now();
    assert.strictEqual(c.sup.restarter.request('api', {}).ok, true);
    return c.game.exitP;
  }).then(function () {
    assert.ok(Date.now() - t0 < 4000, String(Date.now() - t0));
  });
}, 15000);
