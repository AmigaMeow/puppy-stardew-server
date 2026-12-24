'use strict';
// cli.js (status, backup-now, halt-clear) and index.js (SUPERVISOR_ENABLED=false, start + SIGTERM),
// config defaults / overrides, command validation and the command file format.
// Copyright (c) 2026 Puppy Stardew Server Contributors. MIT License.

const assert = require('assert');
const fs = require('fs');
const net = require('net');
const path = require('path');
const childProcess = require('child_process');
const h = require('./harness');
const config = require('../lib/config');
const commands = require('../lib/commands');

const CLI = path.join(__dirname, '..', 'cli.js');
const INDEX = path.join(__dirname, '..', 'index.js');

function freePort() {
  return new Promise(function (resolve) {
    const s = net.createServer();
    s.listen(0, '127.0.0.1', function () { const p = s.address().port; s.close(function () { resolve(p); }); });
  });
}

h.test('config: contract defaults', function () {
  const cfg = config.loadConfig({});
  assert.strictEqual(cfg.enabled, true);
  assert.strictEqual(cfg.heartbeatTimeoutSec, 60);
  assert.strictEqual(cfg.autoRestart, true);
  assert.strictEqual(cfg.restartMax, 5);
  assert.strictEqual(cfg.restartWindowSec, 3600);
  assert.strictEqual(cfg.restartDelaySec, 10);
  assert.strictEqual(cfg.restartBackoffCapSec, 300);
  assert.strictEqual(cfg.killGraceSec, 10);
  assert.strictEqual(cfg.preRestartWaitSec, 15);
  assert.strictEqual(cfg.apiHost, '127.0.0.1');
  assert.strictEqual(cfg.apiPort, 18701);
  assert.strictEqual(cfg.apiToken, '');
  assert.strictEqual(cfg.backupOnGameDay, true);
  assert.strictEqual(cfg.backupDailyKeep, 14);
  assert.strictEqual(cfg.backupKeepSeasonEnd, true);
  assert.strictEqual(cfg.offsite.mode, 'none');
  assert.strictEqual(cfg.diskLowMb, 1024);
  assert.strictEqual(cfg.lang, 'zh');
  assert.strictEqual(cfg.notify.mergeWindowSec, 300);
  assert.strictEqual(cfg.idleFreeze.enabled, false);
  assert.strictEqual(cfg.idleFreeze.afterSec, 600);
  assert.strictEqual(cfg.idleFreeze.maxHours, 24);
  assert.strictEqual(cfg.idleFreeze.pollMs, 200);
  assert.strictEqual(cfg.idleFreeze.udpPort, 24642);
  const base = '/home/steam/.local/share/puppy-stardew';
  assert.strictEqual(cfg.paths.runDir, base + '/run');
  assert.strictEqual(cfg.paths.stateFile, base + '/run/hostguard-state.json');
  assert.strictEqual(cfg.paths.commandsDir, base + '/run/commands');
  assert.strictEqual(cfg.paths.tokenFile, base + '/run/supervisor-token');
  assert.strictEqual(cfg.paths.eventsFile, base + '/logs/hostguard/events.jsonl');
  assert.strictEqual(cfg.paths.persistFile, base + '/logs/supervisor/state.json');
  assert.strictEqual(cfg.paths.auditFile, base + '/logs/supervisor/audit.jsonl');
  assert.strictEqual(cfg.paths.restorePendingFile, base + '/logs/supervisor/restore-pending.json');
  assert.strictEqual(cfg.paths.backupDir, base + '/backups/hostguard');
  assert.strictEqual(cfg.paths.savesDir, '/home/steam/.config/StardewValley/Saves');
});

h.test('config: overrides, invalid values fall back with a warning, secrets collected', function () {
  const cfg = config.loadConfig({
    SUPERVISOR_ENABLED: 'false', SUPERVISOR_RESTART_MAX: 'abc', SUPERVISOR_API_PORT: '19000', NOTIFY_LANG: 'en',
    OFFSITE_BACKUP: 'ftp', IDLE_FREEZE: 'yes', HOSTGUARD_RUN_DIR: '/tmp/x/run', SUPERVISOR_API_TOKEN: 'tok-tok-tok',
    NOTIFY_DISCORD_WEBHOOK_URL: 'https://discord.com/api/webhooks/1/zzz'
  });
  assert.strictEqual(cfg.enabled, false);
  assert.strictEqual(cfg.restartMax, 5);
  assert.strictEqual(cfg.apiPort, 19000);
  assert.strictEqual(cfg.lang, 'en');
  assert.strictEqual(cfg.offsite.mode, 'none');
  assert.strictEqual(cfg.idleFreeze.enabled, true);
  assert.strictEqual(cfg.paths.tokenFile, '/tmp/x/run/supervisor-token');
  assert.deepStrictEqual(cfg.warnings.map(function (w) { return w.name; }).sort(), ['OFFSITE_BACKUP', 'SUPERVISOR_RESTART_MAX']);
  assert.ok(cfg.secrets.indexOf('tok-tok-tok') >= 0);
  assert.ok(cfg.secrets.indexOf('https://discord.com/api/webhooks/1/zzz') >= 0);
});

h.test('commands: whitelist and argument checks', function () {
  assert.strictEqual(commands.validateCommand('save_now').ok, true);
  assert.strictEqual(commands.validateCommand('shutdown').ok, false);
  assert.strictEqual(commands.validateCommand('force_level', { level: 'L6' }).ok, false);
  assert.deepStrictEqual(commands.validateCommand('force_level', { level: 'L5' }).args, { level: 'L5' });
  assert.strictEqual(commands.validateCommand('test_console', { name: 'rm', args: [] }).ok, false);
  assert.deepStrictEqual(commands.validateCommand('test_console', { name: 'world_setday', args: ['12'] }).args, { name: 'world_setday', args: ['12'] });
  assert.strictEqual(commands.validatePolicy({ ttlMinutes: 5 }).ok, false);
  assert.deepStrictEqual(commands.validatePolicy({ eventPolicy: 'skip_private_only' }).args, { eventPolicy: 'skip_private_only', ttlMinutes: 60 });
  assert.strictEqual(commands.validateCommand('set_policy', [1]).ok, false);
});

h.test('commands: file run/commands/<unixMillis>-<id>.json, result read from done/', function () {
  const root = h.tmpDir();
  const dir = path.join(root, 'commands');
  const hg = h.fakeHostGuard(dir, function () { return { accepted: true, result: { saved: true } }; });
  return commands.sendCommand(dir, 'save_now', {}, { timeoutMs: 3000 }).then(function (r) {
    assert.strictEqual(r.done, true);
    assert.strictEqual(r.accepted, true);
    assert.deepStrictEqual(r.result, { saved: true });
    assert.ok(/^\d{13}-[0-9a-f]{16}\.json$/.test(r.file), r.file);
    const cmd = hg.got[0];
    assert.strictEqual(cmd.type, 'save_now');
    assert.strictEqual(cmd.source, 'supervisor');
    assert.strictEqual(cmd.id, r.id);
    assert.ok(!isNaN(Date.parse(cmd.requestedUtc)));
    assert.deepStrictEqual(fs.readdirSync(path.join(dir, 'done')), []);
    assert.deepStrictEqual(fs.readdirSync(dir).filter(function (n) { return n.charAt(0) === '.'; }), []);
  });
});

h.test('cli.js status / backup-now / halt-clear talk to the running Supervisor', function () {
  const root = h.tmpDir();
  h.fakeSave(path.join(root, 'Saves'), 'Farm_1');
  const s = h.makeSup(root, { notifier: h.fakeNotifier(), findGame: function () { return null; } });
  let env;
  return s.sup.start().then(function (port) {
    env = h.envFor(root, { SUPERVISOR_API_PORT: String(port) });
    return h.runNode([CLI, 'status'], env, 20000);
  }).then(function (r) {
    assert.strictEqual(r.code, 0, r.stderr);
    const st = JSON.parse(r.stdout);
    assert.ok(st.supervisor && typeof st.supervisor.state === 'string');
    return h.runNode([CLI, 'backup-now'], env, 30000);
  }).then(function (r) {
    assert.strictEqual(r.code, 0, r.stdout + r.stderr);
    assert.ok(/^manual\//.test(JSON.parse(r.stdout).backup.id));
    const audit = fs.readFileSync(s.cfg.paths.auditFile, 'utf8').trim().split('\n').map(JSON.parse);
    assert.strictEqual(audit[0].actor, 'cli');
    assert.strictEqual(audit[0].action, '/api/backup');
    return h.runNode([CLI, 'halt-clear'], env, 20000);
  }).then(function (r) {
    assert.strictEqual(r.code, 0, r.stderr);
    assert.deepStrictEqual(JSON.parse(r.stdout), { halted: false, changed: false });
  });
}, 60000);

h.test('cli.js without a running Supervisor: status falls back to files; backup-now works directly', function () {
  const root = h.tmpDir();
  h.fakeSave(path.join(root, 'Saves'), 'Farm_1');
  return freePort().then(function (port) {
    const env = h.envFor(root, { SUPERVISOR_API_PORT: String(port), SUPERVISOR_API_TOKEN: 'abcdef' });
    return h.runNode([CLI, 'status'], env, 20000).then(function (r) {
      assert.strictEqual(r.code, 1);
      assert.strictEqual(JSON.parse(r.stdout).running, false);
      return h.runNode([CLI, 'backup-now'], env, 30000);
    }).then(function (r) {
      assert.strictEqual(r.code, 0, r.stdout + r.stderr);
      assert.ok(/^manual\//.test(JSON.parse(r.stdout).backup.id));
      return h.runNode([CLI, 'nope'], env, 20000);
    }).then(function (r) {
      assert.strictEqual(r.code, 64);
    });
  });
}, 60000);

h.test('index.js: SUPERVISOR_ENABLED=false exits 0 at once', function () {
  const root = h.tmpDir();
  return h.runNode([INDEX], h.envFor(root, { SUPERVISOR_ENABLED: 'false' }), 10000).then(function (r) {
    assert.strictEqual(r.code, 0);
    assert.ok(/不启动/.test(r.stdout));
    assert.ok(!fs.existsSync(path.join(root, 'run', 'supervisor-token')));
  });
});

h.test('index.js: starts, serves the API with the generated token, exits cleanly on SIGTERM', function () {
  const root = h.tmpDir();
  return freePort().then(function (port) {
    const env = h.envFor(root, { SUPERVISOR_API_PORT: String(port), SUPERVISOR_GAME_PROCESS: 'NoSuchGame' + Date.now() });
    const child = childProcess.spawn(process.execPath, [INDEX], { env: env, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    child.stdout.on('data', function (d) { out += d; });
    child.stderr.on('data', function (d) { out += d; });
    const exitP = new Promise(function (resolve) { child.on('exit', function (code, sig) { resolve({ code: code, sig: sig }); }); });
    h.onCleanup(function () { try { child.kill('SIGKILL'); } catch (e) { /* gone */ } });
    const tokenFile = path.join(root, 'run', 'supervisor-token');
    return h.waitFor(function () { return /127\.0\.0\.1:/.test(out) && fs.existsSync(tokenFile); }, 10000, 'listening').then(function () {
      const token = fs.readFileSync(tokenFile, 'utf8').trim();
      return h.request(port, 'GET', '/api/status', { token: token });
    }).then(function (r) {
      assert.strictEqual(r.status, 200);
      assert.strictEqual(r.json.supervisor.state, 'STARTING_GAME');
      assert.strictEqual(r.json.supervisor.hostguardInstalled, false);
      return h.waitFor(function () { return fs.existsSync(path.join(root, 'metrics-supervisor.prom')); }, 5000);
    }).then(function () {
      assert.ok(fs.existsSync(path.join(root, 'run', 'supervisor.pid')));
      child.kill('SIGTERM');
      return exitP;
    }).then(function (e) {
      assert.strictEqual(e.code, 0, out);
      assert.ok(out.indexOf(fs.existsSync(tokenFile) ? fs.readFileSync(tokenFile, 'utf8').trim() : 'never') < 0);
      assert.ok(fs.existsSync(path.join(root, 'logs', 'supervisor', 'supervisor.log')));
    });
  });
}, 30000);

h.test('cli.js restore fallback: refuses when the Supervisor is alive but unreachable; warns when the game runs', function () {
  const root = h.tmpDir();
  h.fakeSave(path.join(root, 'Saves'), 'Farm_1');
  const game = h.fakeGame(root);
  let env;
  let id;
  return freePort().then(function (port) {
    env = h.envFor(root, { SUPERVISOR_API_PORT: String(port), SUPERVISOR_API_TOKEN: 'abcdefabcdefabcdef', SUPERVISOR_GAME_PROCESS: game.name });
    return h.runNode([CLI, 'backup-now'], env, 30000);
  }).then(function (r) {
    assert.strictEqual(r.code, 0, r.stdout + r.stderr);
    id = JSON.parse(r.stdout).backup.id;
    // A live Supervisor pid (this test process) whose API does not answer.
    fs.mkdirSync(path.join(root, 'run'), { recursive: true });
    fs.writeFileSync(path.join(root, 'run', 'supervisor.pid'), process.pid + '\n');
    return h.runNode([CLI, 'restore', id], env, 30000);
  }).then(function (r) {
    assert.strictEqual(r.code, 1);
    assert.ok(/API 不可用/.test(r.stderr), r.stderr);
    assert.ok(!fs.existsSync(path.join(root, 'logs', 'supervisor', 'restore-pending.json')));
    fs.unlinkSync(path.join(root, 'run', 'supervisor.pid'));
    return h.runNode([CLI, 'restore', id], env, 30000);
  }).then(function (r) {
    assert.strictEqual(r.code, 0, r.stdout + r.stderr);
    const out = JSON.parse(r.stdout);
    assert.strictEqual(out.gameRunning, true);
    assert.ok(/没有人会停止它/.test(r.stderr), r.stderr);
    assert.ok(/30 分钟/.test(out.note), out.note);
    assert.ok(fs.existsSync(path.join(root, 'logs', 'supervisor', 'restore-pending.json')));
  });
}, 60000);

h.test('config: chat cooldown, restore max age, crash-restart mode', function () {
  const d = config.loadConfig({});
  assert.strictEqual(d.chatRestartCooldownSec, 1800);
  assert.strictEqual(d.restoreMaxAgeSec, 1800);
  assert.strictEqual(d.crashRestart, false);
  const c = config.loadConfig({ SUPERVISOR_CHAT_RESTART_COOLDOWN: '0', SUPERVISOR_RESTORE_MAX_AGE: '600', ENABLE_CRASH_RESTART: 'true' });
  assert.strictEqual(c.chatRestartCooldownSec, 0);
  assert.strictEqual(c.restoreMaxAgeSec, 600);
  assert.strictEqual(c.crashRestart, true);
  assert.strictEqual(config.loadConfig({ SUPERVISOR_RESTORE_MAX_AGE: '5' }).restoreMaxAgeSec, 1800);
});
