'use strict';
// Live Docker run fix: HostGuard.dll installed (ServerAutoLoad parked) but HostGuard never writes
// run/hostguard-state.json for this game process. Before the fix the Supervisor stayed in
// WAIT_TITLE for ever without a word; now it logs, sends one hostguard_no_heartbeat per game
// process after SUPERVISOR_HOSTGUARD_FIRST_HEARTBEAT_SEC (counted from the game process start),
// shows it in /api/status and the metrics, and smoke-check answers FAIL. Never a restart.
// Copyright (c) 2026 Puppy Stardew Server Contributors. MIT License.

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const h = require('./harness');
const util = require('../lib/util');
const loadConfig = require('../lib/config').loadConfig;
const messages = require('../lib/messages');
const smokeVerdict = require('../cli').smokeVerdict;

const MIN = 60 * 1000;

function installDll(root) {
  util.mkdirp(path.join(root, 'Mods', 'HostGuard'));
  fs.writeFileSync(path.join(root, 'Mods', 'HostGuard', 'HostGuard.dll'), 'dll');
  fs.writeFileSync(path.join(root, 'Mods', 'HostGuard', 'manifest.json'), '{ "UniqueID": "puppy.HostGuard", "Version": "1.0.0" }');
}

// A Supervisor driven by hand: fake game process (pid/startMs set by the test), fake clock,
// tick() called directly (not started). opts.dll false: HostGuard.dll not installed.
function setup(opts) {
  opts = opts || {};
  const root = h.tmpDir();
  if (opts.dll !== false) installDll(root);
  const notifier = h.fakeNotifier();
  const clock = { ms: Date.now() };
  const game = { cur: { pid: 4242, startMs: clock.ms, state: 'S' } };
  const s = h.makeSup(root, {
    notifier: notifier,
    env: opts.env || {},
    findGame: function () { return game.cur; }
  });
  s.sup.now = function () { return clock.ms; };
  util.mkdirp(s.cfg.paths.runDir);
  return {
    root: root, sup: s.sup, cfg: s.cfg, lines: s.lines, notifier: notifier, clock: clock, game: game,
    at: function (ms) { clock.ms = game.cur ? game.cur.startMs + ms : clock.ms + ms; s.sup.tick(); },
    sent: function () { return notifier.sent.filter(function (n) { return n.type === 'hostguard_no_heartbeat'; }); }
  };
}

function writeHb(c, pid) {
  h.writeState(c.cfg.paths.runDir, { pid: pid, state: 'TITLE', wallClockUtc: new Date(c.clock.ms).toISOString() });
}

h.test('config: SUPERVISOR_HOSTGUARD_FIRST_HEARTBEAT_SEC default 300, 0 = off, 60-3600, bad values fall back to 300', function () {
  assert.strictEqual(loadConfig({}).hostguardFirstHeartbeatSec, 300);
  assert.strictEqual(loadConfig({ SUPERVISOR_HOSTGUARD_FIRST_HEARTBEAT_SEC: '0' }).hostguardFirstHeartbeatSec, 0);
  assert.strictEqual(loadConfig({ SUPERVISOR_HOSTGUARD_FIRST_HEARTBEAT_SEC: '60' }).hostguardFirstHeartbeatSec, 60);
  assert.strictEqual(loadConfig({ SUPERVISOR_HOSTGUARD_FIRST_HEARTBEAT_SEC: '3600' }).hostguardFirstHeartbeatSec, 3600);
  ['59', '1', '3601', 'abc', '-5', '1.5'].forEach(function (v) {
    const cfg = loadConfig({ SUPERVISOR_HOSTGUARD_FIRST_HEARTBEAT_SEC: v });
    assert.strictEqual(cfg.hostguardFirstHeartbeatSec, 300, v);
    assert.ok(cfg.warnings.some(function (w) { return w.name === 'SUPERVISOR_HOSTGUARD_FIRST_HEARTBEAT_SEC'; }), v + ' warned');
  });
  const compose = fs.readFileSync(path.join(__dirname, '..', '..', '..', 'docker-compose.yml'), 'utf8');
  assert.ok(compose.indexOf('SUPERVISOR_HOSTGUARD_FIRST_HEARTBEAT_SEC=${SUPERVISOR_HOSTGUARD_FIRST_HEARTBEAT_SEC:-300}') >= 0, 'docker-compose.yml');
  const envEx = fs.readFileSync(path.join(__dirname, '..', '..', '..', '.env.example'), 'utf8');
  assert.ok(envEx.indexOf('# SUPERVISOR_HOSTGUARD_FIRST_HEARTBEAT_SEC=300') >= 0, '.env.example');
});

h.test('DLL installed, no heartbeat: nothing before the limit, then one critical notification, error log, status; stays WAIT_TITLE, no restart', function () {
  const c = setup();
  c.at(0);
  assert.strictEqual(c.sup.lifecycle.state, 'WAIT_TITLE');
  c.at(299 * 1000);
  assert.strictEqual(c.sent().length, 0, 'not before 300 s');
  assert.strictEqual(c.sup.statusObject().supervisor.hostguardNoHeartbeat, null);
  c.at(300 * 1000);
  assert.strictEqual(c.sent().length, 1);
  const n = c.sent()[0];
  assert.strictEqual(n.params.minutes, 5);
  assert.strictEqual(n.params.pid, 4242);
  assert.strictEqual(n.params.autoLoad, true);
  assert.strictEqual(messages.LEVELS.hostguard_no_heartbeat, 'critical');
  assert.ok(c.lines.some(function (l) { return /\[ERROR\]/.test(l) && /HostGuard\.dll 已经装好/.test(l); }), c.lines.join('\n'));
  const st = c.sup.statusObject().supervisor;
  assert.strictEqual(st.hostguardNoHeartbeat.seconds, 300);
  assert.strictEqual(st.hostguardNoHeartbeat.pid, 4242);
  assert.strictEqual(st.hostguardNoHeartbeat.limitSeconds, 300);
  assert.strictEqual(st.hostguardNoHeartbeat.sinceUtc, new Date(c.game.cur.startMs).toISOString());
  for (let i = 1; i <= 20; i++) c.at(300 * 1000 + i * MIN);
  assert.strictEqual(c.sent().length, 1, 'once per game process');
  assert.strictEqual(c.sup.statusObject().supervisor.hostguardNoHeartbeat.seconds, 300 + 20 * 60);
  assert.strictEqual(c.sup.lifecycle.state, 'WAIT_TITLE');
  assert.strictEqual(c.sup.restarter.inProgress, false, 'never a restart');
  assert.strictEqual(c.notifier.sent.length, 1, JSON.stringify(c.notifier.types()));
});

h.test('the clock is the game process start time: a Supervisor started later fires at once for an old game', function () {
  const c = setup();
  c.game.cur.startMs = c.clock.ms - 10 * MIN; // game older than this Supervisor
  c.sup.tick();
  assert.strictEqual(c.sent().length, 1);
  assert.strictEqual(c.sent()[0].params.minutes, 10);
  assert.strictEqual(c.sup.statusObject().supervisor.hostguardNoHeartbeat.seconds, 600);
});

h.test('does not fire: no HostGuard.dll (not installed or parked), switch 0, unsupported schemaVersion', function () {
  const none = setup({ dll: false });
  none.at(0); none.at(30 * MIN);
  assert.strictEqual(none.sent().length, 0);
  assert.strictEqual(none.sup.statusObject().supervisor.hostguardNoHeartbeat, null);
  // Parked by HOSTGUARD_ENABLED=false: hostguard-setup.sh renames Mods/HostGuard to Mods/.HostGuard.disabled.
  const parked = setup({ dll: false });
  util.mkdirp(path.join(parked.root, 'Mods', '.HostGuard.disabled'));
  fs.writeFileSync(path.join(parked.root, 'Mods', '.HostGuard.disabled', 'HostGuard.dll'), 'dll');
  parked.at(0); parked.at(30 * MIN);
  assert.strictEqual(parked.sent().length, 0);
  const off = setup({ env: { SUPERVISOR_HOSTGUARD_FIRST_HEARTBEAT_SEC: '0' } });
  off.at(0); off.at(30 * MIN);
  assert.strictEqual(off.sent().length, 0);
  const sch = setup();
  h.writeState(sch.cfg.paths.runDir, { pid: 4242, schemaVersion: 99 });
  sch.at(0); sch.at(30 * MIN);
  assert.strictEqual(sch.sent().length, 0, 'HostGuard answers; ipc_schema_mismatch covers it');
  assert.ok(sch.notifier.types().indexOf('ipc_schema_mismatch') >= 0);
});

h.test('does not fire: a heartbeat from this game process (also an old state file of the same process after a Supervisor restart)', function () {
  const c = setup();
  c.at(0);
  writeHb(c, 4242);
  c.at(10 * 1000);
  assert.strictEqual(c.sup.hb.seen, true);
  c.at(30 * MIN);
  assert.strictEqual(c.sent().length, 0);
  // A state file of an earlier game process (other pid) does not count.
  const other = setup();
  writeHb(other, 1111);
  other.at(0); other.at(6 * MIN);
  assert.strictEqual(other.sent().length, 1);
});

h.test('a late first heartbeat clears the condition and logs it; no second notification', function () {
  const c = setup();
  c.at(0); c.at(6 * MIN);
  assert.strictEqual(c.sent().length, 1);
  assert.ok(c.sup.statusObject().supervisor.hostguardNoHeartbeat);
  writeHb(c, 4242);
  c.at(7 * MIN);
  assert.strictEqual(c.sup.statusObject().supervisor.hostguardNoHeartbeat, null);
  assert.ok(c.lines.some(function (l) { return /第一次心跳到了/.test(l); }), c.lines.join('\n'));
  c.at(20 * MIN);
  assert.strictEqual(c.sent().length, 1);
});

h.test('does not fire while the game is frozen or a restart is in progress', function () {
  const f = setup({ env: { IDLE_FREEZE: 'true' } }); // with the freeze off a frozen game is thawed at once
  f.at(0);
  f.sup.freezer.frozen = { pid: 4242, startMs: f.game.cur.startMs, sinceMs: f.clock.ms, since: new Date(f.clock.ms).toISOString() };
  f.at(30 * MIN);
  assert.strictEqual(f.sent().length, 0, 'frozen');
  f.sup.freezer.frozen = null;
  const r = setup();
  r.at(0);
  r.sup.restarter.inProgress = true;
  r.at(30 * MIN);
  assert.strictEqual(r.sent().length, 0, 'restart in progress');
  assert.strictEqual(r.sup.statusObject().supervisor.hostguardNoHeartbeat, null);
  r.sup.restarter.inProgress = false;
});

h.test('fires again for a new game process; the condition of the old one is dropped', function () {
  const c = setup();
  c.at(0); c.at(6 * MIN);
  assert.strictEqual(c.sent().length, 1);
  const start2 = c.clock.ms + 1000;
  c.game.cur = { pid: 5555, startMs: start2, state: 'S' };
  c.clock.ms = start2 + 1000;
  c.sup.tick();
  assert.strictEqual(c.sup.statusObject().supervisor.hostguardNoHeartbeat, null, 'new process, new clock');
  c.at(4 * MIN);
  assert.strictEqual(c.sent().length, 1);
  c.at(5 * MIN);
  assert.strictEqual(c.sent().length, 2);
  assert.strictEqual(c.sent()[1].params.pid, 5555);
  // No game at all: nothing to report.
  c.game.cur = null;
  c.clock.ms += 1000;
  c.sup.tick();
  assert.strictEqual(c.sup.statusObject().supervisor.hostguardNoHeartbeat, null);
});

h.test('HOSTGUARD_AUTOLOAD=false: the notification does not claim the save is left unloaded', function () {
  const c = setup({ env: { HOSTGUARD_AUTOLOAD: 'false' } });
  c.at(0); c.at(5 * MIN);
  assert.strictEqual(c.sent()[0].params.autoLoad, false);
  const zh = messages.render('hostguard_no_heartbeat', c.sent()[0].params, 'zh').message;
  assert.ok(zh.indexOf('存档不会自己加载') < 0, zh);
});

h.test('notification text zh/en: minutes, SMAPI log path, the documented way back (HOSTGUARD_ENABLED=false), no restart', function () {
  ['zh', 'en'].forEach(function (l) {
    const r = messages.render('hostguard_no_heartbeat', { minutes: 5, pid: 4242, autoLoad: true }, l);
    assert.ok(r.title, l);
    assert.ok(r.message.indexOf('5') >= 0, l);
    assert.ok(r.message.indexOf('data/saves/ErrorLogs/SMAPI-latest.txt') >= 0, l);
    assert.ok(r.message.indexOf('HOSTGUARD_ENABLED=false') >= 0, l);
    assert.ok(r.message.indexOf('docker compose up -d') >= 0, l);
    assert.ok(r.message.indexOf('ServerAutoLoad') >= 0, l);
  });
  assert.ok(/不会因为这个自动重启/.test(messages.render('hostguard_no_heartbeat', { minutes: 5 }, 'zh').message));
  assert.ok(/does not restart the game/.test(messages.render('hostguard_no_heartbeat', { minutes: 5 }, 'en').message));
});

h.test('smokeVerdict: hostguardNoHeartbeat set -> FAIL hostguard_no_heartbeat; not set -> WAIT as before', function () {
  const base = { startedUtc: new Date().toISOString(), hostguardInstalled: true, state: 'WAIT_TITLE', hostguardHeartbeatSeen: false, halted: false };
  assert.deepStrictEqual(smokeVerdict({ supervisor: Object.assign({}, base, { hostguardNoHeartbeat: null }) }), { word: 'WAIT', detail: 'state=WAIT_TITLE' });
  assert.deepStrictEqual(smokeVerdict({ supervisor: Object.assign({}, base, { hostguardNoHeartbeat: { sinceUtc: base.startedUtc, seconds: 301 } }) }),
    { word: 'FAIL', detail: 'hostguard_no_heartbeat' });
  // HALTED from before the update still wins.
  const halted = Object.assign({}, base, { halted: true, haltedSince: '2026-01-01T00:00:00.000Z', haltedCode: 'restart_limit', hostguardNoHeartbeat: { seconds: 400 } });
  assert.strictEqual(smokeVerdict({ supervisor: halted }, '2026-01-01T00:00:00.000Z').word, 'HALTED_BEFORE');
});

h.test('running Supervisor: /api/status, status file and metrics show it; a heartbeat clears it', function () {
  const root = h.tmpDir();
  installDll(root);
  const notifier = h.fakeNotifier();
  const startMs = Date.now() - 6 * MIN; // the game started before this Supervisor
  const s = h.makeSup(root, { notifier: notifier, findGame: function () { return { pid: 4343, startMs: startMs, state: 'S' }; } });
  let port;
  return s.sup.start().then(function (p) {
    port = p;
    return h.waitFor(function () { return notifier.types().indexOf('hostguard_no_heartbeat') >= 0; }, 3000, 'notified');
  }).then(function () {
    return h.request(port, 'GET', '/api/status', { token: s.sup.api.token() });
  }).then(function (r) {
    assert.strictEqual(r.status, 200);
    const n = r.json.supervisor.hostguardNoHeartbeat;
    assert.ok(n && n.seconds >= 360 && n.pid === 4343, JSON.stringify(n));
    assert.strictEqual(smokeVerdict(r.json, 'none').word, 'FAIL');
    s.sup.writeMetrics();
    s.sup.writeStatusFile();
    const m = fs.readFileSync(s.cfg.paths.metricsFile, 'utf8');
    assert.ok(m.indexOf('supervisor_hostguard_no_heartbeat 1\n') >= 0, m);
    assert.ok(m.indexOf('supervisor_hostguard_heartbeat_seen 0\n') >= 0, m);
    assert.ok(JSON.parse(fs.readFileSync(s.cfg.paths.statusFile, 'utf8')).supervisor.hostguardNoHeartbeat);
    h.writeState(s.cfg.paths.runDir, { pid: 4343, state: 'TITLE' });
    return h.waitFor(function () { return s.sup.hb.seen && !s.sup.noHb; }, 3000, 'cleared');
  }).then(function () {
    s.sup.writeMetrics();
    const m = fs.readFileSync(s.cfg.paths.metricsFile, 'utf8');
    assert.ok(m.indexOf('supervisor_hostguard_no_heartbeat 0\n') >= 0, m);
    assert.ok(m.indexOf('supervisor_hostguard_heartbeat_seen 1\n') >= 0, m);
    return h.request(port, 'GET', '/api/status', { token: s.sup.api.token() });
  }).then(function (r) {
    assert.strictEqual(r.json.supervisor.hostguardNoHeartbeat, null);
    assert.strictEqual(notifier.types().filter(function (t) { return t === 'hostguard_no_heartbeat'; }).length, 1);
  });
}, 15000);

// ---- Review fixes (round "live 1 fix 2") ----

function writeHgConfig(root, obj) {
  fs.writeFileSync(path.join(root, 'Mods', 'HostGuard', 'config.json'), JSON.stringify(obj));
}

h.test('Ipc.Enabled=false in Mods/HostGuard/config.json: no alert, one info line per game process', function () {
  const c = setup();
  writeHgConfig(c.root, { AutoLoad: true, Ipc: { Enabled: false } });
  c.at(0); c.at(6 * MIN);
  for (let i = 7; i <= 30; i++) c.at(i * MIN);
  assert.strictEqual(c.sent().length, 0, 'no hostguard_no_heartbeat');
  assert.strictEqual(c.sup.statusObject().supervisor.hostguardNoHeartbeat, null);
  const info = function () { return c.lines.filter(function (l) { return /\[INFO\]/.test(l) && /Ipc\.Enabled=false/.test(l); }); };
  assert.strictEqual(info().length, 1, c.lines.join('\n'));
  assert.ok(/4242/.test(info()[0]), info()[0]);
  // A new game process gets its own line (and is still not alerted).
  const start2 = c.clock.ms + 1000;
  c.game.cur = { pid: 5555, startMs: start2, state: 'S' };
  c.at(10 * MIN);
  assert.strictEqual(c.sent().length, 0);
  assert.strictEqual(info().length, 2);
  assert.ok(/5555/.test(info()[1]), info()[1]);
});

h.test('Ipc.Enabled true, missing or not a boolean: the alert still fires', function () {
  [{ Ipc: { Enabled: true } }, { AutoLoad: true }, { Ipc: { Enabled: 'false' } }, { Ipc: false }, null].forEach(function (conf) {
    const c = setup();
    if (conf !== null) writeHgConfig(c.root, conf);
    c.at(0); c.at(5 * MIN);
    assert.strictEqual(c.sent().length, 1, JSON.stringify(conf));
  });
  const bad = setup();
  fs.writeFileSync(path.join(bad.root, 'Mods', 'HostGuard', 'config.json'), '{ not json');
  bad.at(0); bad.at(5 * MIN);
  assert.strictEqual(bad.sent().length, 1, 'unreadable config.json');
  const coopload = require('../lib/coopload');
  assert.strictEqual(coopload.ipcEnabledSetting(bad.cfg), true);
  writeHgConfig(bad.root, { Ipc: { Enabled: false } });
  assert.strictEqual(coopload.ipcEnabledSetting(bad.cfg), false);
});

h.test('unsupported schemaVersion in a leftover state file of an earlier game process does not hide the alert', function () {
  const c = setup();
  h.writeState(c.cfg.paths.runDir, { pid: 1111, schemaVersion: 99 });
  c.at(0); c.at(5 * MIN);
  assert.ok(c.notifier.types().indexOf('ipc_schema_mismatch') >= 0, 'mismatch still reported');
  assert.strictEqual(c.sent().length, 1, 'alert for the current game process');
  assert.strictEqual(c.sent()[0].params.pid, 4242);
  // The current process then writes a mismatching file itself: HostGuard answers, so the
  // condition is dropped (ipc_schema_mismatch covers it).
  const d = setup();
  h.writeState(d.cfg.paths.runDir, { pid: 1111, schemaVersion: 99 });
  d.at(0);
  h.writeState(d.cfg.paths.runDir, { pid: 4242, schemaVersion: 99 });
  d.at(5 * MIN);
  assert.strictEqual(d.sent().length, 0);
  assert.strictEqual(d.sup.schemaMismatch.pid, 4242);
  // No pid in the mismatching file: it cannot be tied to this process, so the alert fires.
  const e = setup();
  h.writeState(e.cfg.paths.runDir, { schemaVersion: 99 });
  e.at(0); e.at(5 * MIN);
  assert.strictEqual(e.sent().length, 1);
});

h.test('notification and error log say the save will probably not load, and name HostGuard / HostGuard.Core failing to start', function () {
  const zh = messages.render('hostguard_no_heartbeat', { minutes: 5, pid: 1, autoLoad: true }, 'zh').message;
  const en = messages.render('hostguard_no_heartbeat', { minutes: 5, pid: 1, autoLoad: true }, 'en').message;
  assert.ok(zh.indexOf('存档多半不会自己加载') >= 0 && zh.indexOf('HostGuard.Core 没有启动成功') >= 0, zh);
  assert.ok(en.indexOf('will probably not load by itself') >= 0 && en.indexOf('HostGuard.Core failed to start') >= 0, en);
  assert.ok(!/will NOT load/.test(en), en);
  assert.ok(zh.indexOf('所以存档不会自己加载') < 0, zh);
  const c = setup();
  c.at(0); c.at(5 * MIN);
  const err = c.lines.filter(function (l) { return /\[ERROR\]/.test(l) && /HostGuard\.dll/.test(l); }).join('\n');
  assert.ok(/存档多半不会自己加载/.test(err) && /HostGuard\.Core/.test(err), err);
});
