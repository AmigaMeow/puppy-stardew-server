'use strict';
// Round-4 fixes: software fingerprint and the software_changed rollback refusal, a game that
// exits while loading counted as a failed co-op load (also across a Supervisor restart), the
// watchdog_only notification and status field, notifications that must get out before the game
// stops (restore restart, SIGTERM), and the update.sh helpers in cli.js (smoke-check
// --halted-before, halt-info, auto-rollbacks).
// Copyright (c) 2026 Puppy Stardew Server Contributors. MIT License.

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const h = require('./harness');
const util = require('../lib/util');
const software = require('../lib/software');
const messages = require('../lib/messages');
const Notifier = require('../lib/notifier').Notifier;
const smokeVerdict = require('../cli').smokeVerdict;

function persisted(cfg) { return JSON.parse(fs.readFileSync(cfg.paths.persistFile, 'utf8')); }

function writeManifest(root, folder, text) {
  util.mkdirp(path.join(root, 'Mods', folder));
  fs.writeFileSync(path.join(root, 'Mods', folder, 'manifest.json'), text);
}

function fakeMods(root, hgVersion) {
  writeManifest(root, 'HostGuard', '{ "Name": "HostGuard", "UniqueID": "puppy.HostGuard", "Version": "' + (hgVersion || '1.0.0') + '" }');
  writeManifest(root, 'AutoHideHost', '{ "Name": "AutoHideHost", "UniqueID": "x.AutoHideHost", "Version": "2.0.0" }');
}

function setup(env, tweak) {
  const root = h.tmpDir();
  const game = h.fakeGame(root);
  const notifier = h.fakeNotifier();
  const s = h.makeSup(root, {
    notifier: notifier,
    env: Object.assign({ SUPERVISOR_GAME_PROCESS: game.name }, env || {}),
    cfg: function (cfg) {
      cfg.heartbeatTimeoutSec = 30;
      cfg.killGraceSec = 0.5;
      cfg.preRestartWaitSec = 0.2;
      cfg.restartDelaySec = 0;
      if (tweak) tweak(cfg);
    }
  });
  const net = h.netProc(root, true);
  fakeMods(root);
  return { root: root, game: game, sup: s.sup, cfg: s.cfg, notifier: notifier, lines: s.lines, net: net };
}

function waitTracked(c, game) {
  return h.waitFor(function () { return c.sup.game && c.sup.game.pid === game.pid && c.sup.hb.seen; }, 5000, 'tracking ' + game.pid);
}

function failedLoadEvents(dataDir, saveName) {
  h.appendEvent(dataDir, { type: 'autoload', detail: { result: 'started', saveName: saveName, attempt: 1 } });
  h.appendEvent(dataDir, { type: 'autoload', level: 'error', detail: { result: 'failed', saveName: saveName, attempt: 1, error: 'XmlException' } });
  h.appendEvent(dataDir, { type: 'autoload', level: 'error', detail: { result: 'gave_up', saveName: saveName, attempt: 1 } });
}

// ---- software fingerprint --------------------------------------------------------------------

h.test('software.fingerprint: mods (comments, trailing commas, disabled, grouped), versions.env, image id, HostGuard versions', function () {
  const root = h.tmpDir();
  const cfg = h.makeCfg(root, { VERSIONS_FILE: path.join(root, 'versions.env'), SUPERVISOR_IMAGE_ID_FILE: path.join(root, 'image-build-id') });
  assert.strictEqual(cfg.paths.modsDir, path.join(root, 'Mods'));
  const empty = software.fingerprint(cfg, null);
  assert.strictEqual(empty.mods, null, 'no Mods folder: unknown');
  assert.strictEqual(empty.imageId, null);
  writeManifest(root, 'HostGuard', '{\n  // comment\n  "Name": "HostGuard",\n  "UniqueID": "puppy.HostGuard",\n  "Version": "1.0.0",\n  "MinimumApiVersion": "4.0.0",\n}');
  writeManifest(root, '.Old.disabled', '{ "UniqueID": "old", "Version": "9" }');
  writeManifest(root, path.join('Group', 'Inner'), '{ "UniqueID": "inner", "Version": "1.2" }');
  writeManifest(root, 'Broken', 'not json at all');
  fs.writeFileSync(path.join(root, 'versions.env'), 'GAME_VERSION=1.6.15\nSMAPI_VERSION=4.5.2\n');
  fs.writeFileSync(path.join(root, 'image-build-id'), '20261218T010203Z\n');
  const hg = { versions: { game: '1.6.15', smapi: '4.5.2', hostguard: '1.0.0', rules: 3 } };
  const a = software.fingerprint(cfg, hg);
  const lines = software.modLines(cfg.paths.modsDir);
  assert.ok(lines.indexOf('HostGuard|puppy.HostGuard|1.0.0') >= 0, JSON.stringify(lines));
  assert.ok(lines.indexOf('Group/Inner|inner|1.2') >= 0, 'one level of grouping folders');
  assert.ok(lines.some(function (l) { return /^Broken\|#[0-9a-f]{12}$/.test(l); }), 'unreadable manifest: file hash');
  assert.ok(!lines.some(function (l) { return /Old/.test(l); }), 'disabled mods are left out');
  assert.strictEqual(a.modCount, 3);
  assert.strictEqual(a.imageId, '20261218T010203Z');
  assert.ok(/^[0-9a-f]{12}$/.test(a.versionsEnv));
  assert.strictEqual(a.rules, '3');
  assert.deepStrictEqual(software.compare(a, software.fingerprint(cfg, hg)), { changed: [], compared: 7 });
  // A mod version change shows up as "mods"; a new HostGuard as "hostguard".
  writeManifest(root, path.join('Group', 'Inner'), '{ "UniqueID": "inner", "Version": "1.3" }');
  const b = software.fingerprint(cfg, { versions: { game: '1.6.15', smapi: '4.5.2', hostguard: '1.1.0', rules: 3 } });
  assert.deepStrictEqual(software.compare(a, b).changed, ['hostguard', 'mods']);
  assert.strictEqual(software.compare(a, software.fingerprint(cfg, null)).compared, 3, 'HostGuard parts unknown: not compared');
  assert.ok(/模组组合/.test(software.describe(['mods'], 'zh')));
  assert.ok(/HostGuard version/.test(software.describe(['hostguard'], 'en')));
});

h.test('a good co-op load records the software (lastGoodLoad); the load record is cleared', function () {
  const c = setup();
  h.heartbeat(c.cfg.paths.runDir, { pid: c.game.pid, state: 'ACTIVE', versions: { game: '1.6.15', smapi: '4.5.2', hostguard: '1.0.0', rules: 3 } });
  return c.sup.start().then(function () {
    return waitTracked(c, c.game);
  }).then(function () {
    h.appendEvent(c.cfg.paths.hostguardDataDir, { type: 'autoload', detail: { result: 'started', saveName: 'Farm_1', attempt: 1 } });
    h.appendEvent(c.cfg.paths.hostguardDataDir, { type: 'autoload', detail: { result: 'loaded', saveName: 'Farm_1', attempt: 1 } });
    return h.waitFor(function () { return c.sup.lifecycle.state === 'RUNNING' && persisted(c.cfg).lastGoodLoad; }, 4000, 'good load');
  }).then(function () {
    const p = persisted(c.cfg);
    assert.strictEqual(p.lastGoodLoad.pid, c.game.pid);
    assert.strictEqual(p.lastGoodLoad.software.hostguard, '1.0.0');
    assert.strictEqual(p.lastGoodLoad.software.game, '1.6.15');
    assert.ok(/^[0-9a-f]{12}$/.test(p.lastGoodLoad.software.mods));
    assert.strictEqual(p.coopLoadInProgress, null);
    assert.ok(c.sup.statusObject().supervisor.coopLoad.lastGoodLoadUtc);
  });
}, 15000);

h.test('SUPERVISOR_AUTO_ROLLBACK=true but the mods changed since the last good load: no rollback (software_changed), HALTED says what changed', function () {
  const c = setup({ SUPERVISOR_COOP_LOAD_RETRIES: '1', SUPERVISOR_AUTO_ROLLBACK: 'true' });
  h.fakeHostGuard(c.cfg.paths.commandsDir);
  h.fakeSave(c.cfg.paths.savesDir, 'Farm_1');
  const p0 = c.sup.persist;
  p0.data.lastGoodLoad = { ts: new Date(Date.now() - 86400000).toISOString(), pid: 1, saveName: 'Farm_1', software: software.fingerprint(c.cfg, null) };
  // Then a mod was updated, and the first attempt with it already failed.
  writeManifest(c.root, 'AutoHideHost', '{ "UniqueID": "x.AutoHideHost", "Version": "2.1.0" }');
  p0.data.coopLoad.failures = 1;
  p0.data.coopLoad.lastFailureUtc = new Date().toISOString();
  p0.data.coopLoad.attempts.push({ ts: p0.data.coopLoad.lastFailureUtc, gameStartUtc: new Date(Date.now() - 300000).toISOString(), why: 'autoload_gave_up',
    saveName: 'Farm_1', saveLoadFailed: true, software: software.fingerprint(c.cfg, null) });
  p0.save();
  h.heartbeat(c.cfg.paths.runDir, { pid: c.game.pid, state: 'TITLE', date: null, snapshot: null });
  return c.sup.start().then(function () {
    return waitTracked(c, c.game);
  }).then(function () {
    failedLoadEvents(c.cfg.paths.hostguardDataDir, 'Farm_1');
    return h.waitFor(function () { return c.sup.lifecycle.state === 'HALTED'; }, 5000, 'HALTED');
  }).then(function () {
    const n = c.notifier.sent.filter(function (x) { return x.type === 'coop_load_failed'; });
    assert.strictEqual(n.length, 1);
    assert.strictEqual(n[0].params.noRollback, 'software_changed');
    assert.ok(/模组组合/.test(n[0].params.changed), n[0].params.changed);
    assert.ok(!util.exists(c.cfg.paths.restorePendingFile), 'nothing restored');
    assert.strictEqual(persisted(c.cfg).autoRollbacks.length, 0);
    const zh = messages.render('coop_load_failed', n[0].params, 'zh').message;
    assert.ok(/软件变了/.test(zh) && /上次成功加载以后变了的：模组组合/.test(zh), zh);
    const en = messages.render('coop_load_failed', Object.assign({}, n[0].params, { changed: software.describe(['mods'], 'en') }), 'en').message;
    assert.ok(/software changed/.test(en) && /Changed since the last good load: mod set/.test(en), en);
    assert.ok(c.lines.some(function (l) { return /没有自动回退存档/.test(l) && /模组组合/.test(l); }));
  });
}, 15000);

// ---- a game that exits while loading ----------------------------------------------------------

h.test('game exits after HostGuard started a load and before co-op: failed attempt (process_exited), no Supervisor restart', function () {
  const c = setup({ SUPERVISOR_COOP_LOAD_RETRIES: '2' });
  h.heartbeat(c.cfg.paths.runDir, { pid: c.game.pid, state: 'LOADING', date: null, snapshot: null });
  return c.sup.start().then(function () {
    return waitTracked(c, c.game);
  }).then(function () {
    h.appendEvent(c.cfg.paths.hostguardDataDir, { type: 'autoload', detail: { result: 'started', saveName: 'Farm_1', attempt: 1 } });
    return h.waitFor(function () { return persisted(c.cfg).coopLoadInProgress; }, 3000, 'load on record');
  }).then(function () {
    const ip = persisted(c.cfg).coopLoadInProgress;
    assert.strictEqual(ip.pid, c.game.pid);
    assert.strictEqual(ip.saveName, 'Farm_1');
    assert.ok(ip.software && ip.software.mods, 'software taken when the load started');
    c.game.child.kill('SIGKILL'); // a crash
    return h.waitFor(function () { return persisted(c.cfg).coopLoad.failures === 1; }, 4000, 'counted');
  }).then(function () {
    const p = persisted(c.cfg);
    assert.strictEqual(p.coopLoad.attempts[0].why, 'process_exited');
    assert.strictEqual(p.coopLoad.attempts[0].pid, c.game.pid);
    assert.strictEqual(p.coopLoad.attempts[0].saveLoadFailed, false, 'a crash alone does not prove the save is bad');
    assert.strictEqual(p.coopLoadInProgress, null);
    assert.strictEqual(p.restarts.length, 0, 'crash-monitor.sh or Docker starts the game again');
    assert.ok(c.lines.some(function (l) { return /进入联机之前就退出|exited before co-op/.test(l); }));
  });
}, 15000);

h.test('the load record survives a container restart: the next Supervisor counts the old process (process_exited) without restarting the new game', function () {
  const c = setup({ SUPERVISOR_COOP_LOAD_RETRIES: '2' });
  const p0 = c.sup.persist;
  p0.data.coopLoadInProgress = { pid: 999999, gameStartUtc: new Date(Date.now() - 120000).toISOString(), startedUtc: new Date(Date.now() - 100000).toISOString(),
    saveName: 'Farm_1', loaded: false, loadFailures: 1, gaveUp: false, errors: ['XmlException'], software: software.fingerprint(c.cfg, null) };
  p0.save();
  h.heartbeat(c.cfg.paths.runDir, { pid: c.game.pid, state: 'TITLE', date: null, snapshot: null });
  return c.sup.start().then(function () {
    return h.waitFor(function () { return persisted(c.cfg).coopLoad.failures === 1; }, 3000, 'counted');
  }).then(function () {
    return h.sleep(500);
  }).then(function () {
    const p = persisted(c.cfg);
    assert.strictEqual(p.coopLoad.attempts[0].why, 'process_exited');
    assert.strictEqual(p.coopLoad.attempts[0].pid, 999999);
    // Round 5: a crash while loading is never a save problem, even when HostGuard had reported a
    // failed try before the exit (so it can never lead to an automatic rollback).
    assert.strictEqual(p.coopLoad.attempts[0].saveLoadFailed, false, 'process_exited is never a save problem');
    assert.strictEqual(p.coopLoadInProgress, null);
    assert.strictEqual(p.restarts.length, 0);
    assert.strictEqual(c.game.exited(), false, 'the new game is left alone');
    assert.strictEqual(c.sup.coopMon.cur.al.started, false, 'the new process starts fresh');
  });
}, 10000);

h.test('the load record of the same, still running process is carried on after a Supervisor restart', function () {
  const c = setup({ SUPERVISOR_COOP_LOAD_RETRIES: '2' });
  const procs = require('../lib/procs');
  const startMs = procs.processStartMs('/proc', c.game.pid);
  c.sup.persist.data.coopLoadInProgress = { pid: c.game.pid, gameStartUtc: new Date(startMs).toISOString(), startedUtc: new Date().toISOString(),
    saveName: 'Farm_1', loaded: false, loadFailures: 1, gaveUp: false, errors: [], software: null };
  c.sup.persist.save();
  h.heartbeat(c.cfg.paths.runDir, { pid: c.game.pid, state: 'LOADING', date: null, snapshot: null });
  return c.sup.start().then(function () {
    return waitTracked(c, c.game);
  }).then(function () {
    assert.strictEqual(c.sup.coopMon.cur.al.started, true);
    assert.strictEqual(c.sup.coopMon.cur.al.loadFailures, 1);
    assert.strictEqual(persisted(c.cfg).coopLoad.failures, 0);
    // Shutdown while that game still runs (docker stop): the record is dropped, nothing counted later.
    return c.sup.stop();
  }).then(function () {
    assert.strictEqual(persisted(c.cfg).coopLoadInProgress, null);
  });
}, 10000);

h.test('shutdown after the loading game already exited keeps the record for the next start', function () {
  const c = setup();
  const g = h.fakeGame(c.root, { name: c.game.name + 'x' });
  g.child.kill('SIGKILL');
  return g.exitP.then(function () {
    c.sup.persist.data.coopLoadInProgress = { pid: g.pid, gameStartUtc: new Date(Date.now() - 5000).toISOString(), startedUtc: new Date().toISOString(),
      saveName: 'Farm_1', loaded: false, loadFailures: 0, gaveUp: false, errors: [], software: null };
    c.sup.persist.save();
    return c.sup.stop();
  }).then(function () {
    assert.strictEqual(persisted(c.cfg).coopLoadInProgress.pid, g.pid);
  });
});

h.test('a game the Supervisor stops itself (restart) is not a failed co-op load', function () {
  const c = setup({ SUPERVISOR_COOP_LOAD_RETRIES: '2' });
  h.fakeHostGuard(c.cfg.paths.commandsDir);
  h.heartbeat(c.cfg.paths.runDir, { pid: c.game.pid, state: 'LOADING', date: null, snapshot: null });
  return c.sup.start().then(function () {
    return waitTracked(c, c.game);
  }).then(function () {
    h.appendEvent(c.cfg.paths.hostguardDataDir, { type: 'autoload', detail: { result: 'started', saveName: 'Farm_1', attempt: 1 } });
    return h.waitFor(function () { return persisted(c.cfg).coopLoadInProgress; }, 3000, 'load on record');
  }).then(function () {
    assert.strictEqual(c.sup.restarter.request('api', { source: 'api' }).ok, true);
    return c.game.exitP;
  }).then(function () {
    return h.waitFor(function () { return !c.sup.restarter.inProgress; }, 5000, 'restart done');
  }).then(function () {
    return h.sleep(300);
  }).then(function () {
    const p = persisted(c.cfg);
    assert.strictEqual(p.coopLoad.failures, 0);
    assert.strictEqual(p.coopLoadInProgress, null);
  });
}, 15000);

// ---- watchdog-only mode -----------------------------------------------------------------------

h.test('watchdog_only event: one critical notification per game process; /api/status watchdogOnly and degraded from the state file', function () {
  const c = setup();
  const hb = h.heartbeat(c.cfg.paths.runDir, { pid: c.game.pid, state: 'ACTIVE', degraded: ['Game1.netReady', 'read:menu'], watchdogOnly: true });
  return c.sup.start().then(function () {
    return waitTracked(c, c.game);
  }).then(function () {
    // Written before this game process started: ignored.
    h.appendEvent(c.cfg.paths.hostguardDataDir, { ts: new Date(Date.now() - 3600000).toISOString(), level: 'critical', type: 'watchdog_only', detail: { reason: 'old', missing: [] } });
    h.appendEvent(c.cfg.paths.hostguardDataDir, { level: 'critical', type: 'watchdog_only', detail: { reason: 'missing_game_api', missing: ['Game1.netReady', 'read:menu', 42] } });
    h.appendEvent(c.cfg.paths.hostguardDataDir, { level: 'critical', type: 'watchdog_only', detail: { reason: 'missing_game_api', missing: ['Game1.netReady'] } });
    return h.waitFor(function () { return c.notifier.types().indexOf('watchdog_only') >= 0; }, 3000, 'notified');
  }).then(function () {
    return h.sleep(300);
  }).then(function () {
    const n = c.notifier.sent.filter(function (x) { return x.type === 'watchdog_only'; });
    assert.strictEqual(n.length, 1, 'once per game process');
    assert.strictEqual(n[0].params.reason, 'missing_game_api');
    assert.deepStrictEqual(n[0].params.missing, ['Game1.netReady', 'read:menu']);
    assert.strictEqual(messages.LEVELS.watchdog_only, 'critical');
    const zh = messages.render('watchdog_only', n[0].params, 'zh');
    assert.ok(/只看门狗模式/.test(zh.title) && /Game1\.netReady, read:menu/.test(zh.message) && /L4/.test(zh.message) && /L5/.test(zh.message), zh.message);
    const en = messages.render('watchdog_only', n[0].params, 'en');
    assert.ok(/watchdog-only/.test(en.title) && /missing_game_api/.test(en.message));
    const st = c.sup.statusObject();
    assert.strictEqual(st.watchdogOnly, true);
    assert.deepStrictEqual(st.degraded, ['Game1.netReady', 'read:menu']);
    hb.set({ watchdogOnly: false, degraded: [] });
    return h.sleep(250);
  }).then(function () {
    assert.strictEqual(c.sup.statusObject().watchdogOnly, false);
  });
}, 10000);

// ---- notifications before the game stops ----------------------------------------------------

h.test('Notifier.flush waits for sends in progress (bounded); a restore restart waits for them before stopping the game', function () {
  const root = h.tmpDir();
  const game = h.fakeGame(root);
  const done = [];
  const cfg0 = h.makeCfg(root, { NOTIFY_WEBHOOK_URL: 'http://127.0.0.1:9/hook' });
  const slowPost = function () { return h.sleep(700).then(function () { done.push(Date.now()); return { status: 200, body: '' }; }); };
  const notifier = new Notifier(cfg0, h.quietLogger([]), { post: slowPost });
  const s = h.makeSup(root, {
    notifier: notifier,
    env: { SUPERVISOR_GAME_PROCESS: game.name, NOTIFY_WEBHOOK_URL: 'http://127.0.0.1:9/hook' },
    cfg: function (cfg) { cfg.killGraceSec = 0.5; cfg.preRestartWaitSec = 0.1; cfg.restartDelaySec = 0; }
  });
  let exitAt = null;
  game.exitP.then(function () { exitAt = Date.now(); });
  notifier.notify('test', {}, { force: true });
  return notifier.flush(100).then(function (v) {
    assert.strictEqual(v, false, 'bounded');
    return notifier.flush(3000);
  }).then(function (v) {
    assert.strictEqual(v, true);
    assert.strictEqual(notifier.pending.length, 0);
    return s.sup.start();
  }).then(function () {
    return h.waitFor(function () { return s.sup.game && s.sup.game.pid === game.pid; }, 3000, 'tracked');
  }).then(function () {
    notifier.notify('auto_rollback', { saveName: 'Farm_1', id: 'daily/x.tar.gz' });
    assert.strictEqual(s.sup.restarter.request('restore', { source: 'api' }).ok, true);
    return game.exitP;
  }).then(function () {
    return h.waitFor(function () { return exitAt; }, 2000);
  }).then(function () {
    assert.strictEqual(done.length, 2);
    assert.ok(exitAt >= done[1], 'the game stopped only after the auto_rollback notification went out');
  });
}, 15000);

// ---- cli helpers for update.sh ----------------------------------------------------------------

h.test('smokeVerdict --halted-before: same HALTED -> HALTED_BEFORE, new HALTED -> FAIL, none -> FAIL', function () {
  const st = function (since) { return { supervisor: { startedUtc: '2026-12-18T10:00:00.000Z', halted: true, haltedSince: since, haltedCode: 'restart_limit' } }; };
  // The container was not recreated (startedUtc older than the halt): the start time would say FAIL.
  assert.strictEqual(smokeVerdict(st('2026-12-18T11:00:00.000Z')).word, 'FAIL');
  assert.strictEqual(smokeVerdict(st('2026-12-18T11:00:00.000Z'), '2026-12-18T11:00:00.000Z').word, 'HALTED_BEFORE');
  // The Supervisor restarted after an old HALTED: the start time would say HALTED_BEFORE.
  assert.strictEqual(smokeVerdict(st('2026-12-17T11:00:00.000Z')).word, 'HALTED_BEFORE');
  assert.strictEqual(smokeVerdict(st('2026-12-18T12:00:00.000Z'), '2026-12-17T11:00:00.000Z').word, 'FAIL', 'a new HALTED after the update');
  assert.strictEqual(smokeVerdict(st('2026-12-17T11:00:00.000Z'), 'none').word, 'FAIL', 'not HALTED before the update');
  assert.strictEqual(smokeVerdict(st('2026-12-17T11:00:00.000Z'), 'unknown').word, 'HALTED_BEFORE', 'unknown: start time as before');
  assert.strictEqual(smokeVerdict({ supervisor: { halted: false, state: 'RUNNING', hostguardInstalled: true, coopLoad: { loaded: true } } }, 'none').word, 'OK');
});

h.test('cli halt-info and auto-rollbacks read state.json when the Supervisor is not reachable', function () {
  const root = h.tmpDir();
  const env = h.envFor(root, { SUPERVISOR_API_PORT: '1', SUPERVISOR_API_TOKEN: 'abcdefghijklmnopqrstuvwxyz' });
  const cli = path.join(__dirname, '..', 'cli.js');
  const sf = path.join(root, 'logs', 'supervisor', 'state.json');
  util.mkdirp(path.dirname(sf));
  fs.writeFileSync(sf, JSON.stringify({ version: 1, halted: false, autoRollbacks: [] }));
  return h.runNode([cli, 'halt-info'], env, 20000).then(function (r) {
    assert.strictEqual(r.code, 0);
    assert.strictEqual(r.stdout, 'NOT_HALTED\n');
    return h.runNode([cli, 'auto-rollbacks', '--since', '2026-12-18T00:00:00Z'], env, 20000);
  }).then(function (r) {
    assert.strictEqual(r.stdout, 'NONE\n');
    fs.writeFileSync(sf, JSON.stringify({ version: 1, halted: true, haltedSince: '2026-12-18T09:00:00.000Z', haltedCode: 'coop_load_failed',
      autoRollbacks: [{ ts: '2026-12-17T09:00:00.000Z', id: 'daily/old.tar.gz', saveName: 'Farm_1' }, { ts: '2026-12-18T10:00:00.000Z', id: 'daily/new.tar.gz', saveName: 'Farm_1' }] }));
    return h.runNode([cli, 'halt-info'], env, 20000);
  }).then(function (r) {
    assert.strictEqual(r.stdout, 'HALTED 2026-12-18T09:00:00.000Z coop_load_failed\n');
    return h.runNode([cli, 'auto-rollbacks', '--since', '2026-12-18T00:00:00Z'], env, 20000);
  }).then(function (r) {
    assert.strictEqual(r.code, 0);
    assert.strictEqual(r.stdout, 'AUTO_ROLLBACK 2026-12-18T10:00:00.000Z Farm_1 daily/new.tar.gz\n');
    return h.runNode([cli, 'auto-rollbacks'], env, 20000);
  }).then(function (r) {
    assert.strictEqual(r.stdout.split('\n').filter(Boolean).length, 2);
  });
}, 60000);
