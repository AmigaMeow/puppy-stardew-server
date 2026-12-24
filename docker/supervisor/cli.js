'use strict';
// Command line tool for the Supervisor (inside the container):
//   node /home/steam/supervisor/cli.js <command>
// Commands: apply-pending-restore | status | backup-now [--save <name>] | list-backups |
//           restore <id> | halt-clear | notify-test | smoke-check [--halted-before <iso|none>] |
//           halt-info | auto-rollbacks [--since <iso>] | help
// Copyright (c) 2026 Puppy Stardew Server Contributors. MIT License.

const fs = require('fs');
const http = require('http');
const loadConfig = require('./lib/config').loadConfig;
const logMod = require('./lib/log');
const Notifier = require('./lib/notifier').Notifier;
const Persist = require('./lib/persist').Persist;
const BackupManager = require('./lib/backup').BackupManager;
const procs = require('./lib/procs');
const util = require('./lib/util');
const defaultCoopLoad = require('./lib/persist').defaultCoopLoad;

const HELP = [
  '用法 / Usage: node cli.js <command>',
  '  apply-pending-restore   游戏启动前执行待恢复的备份（pre-game-start.sh 调用）/ apply a pending restore (run before the game starts)',
  '  status                  显示 Supervisor 状态 / show Supervisor status',
  '  backup-now [--save X]   立即备份 / back up now',
  '  list-backups            列出备份 / list backups',
  '  restore <id>            恢复备份（id 如 daily/xxx.tar.gz）/ restore a backup',
  '  halt-clear              解除 HALTED / clear HALTED',
  '  notify-test             向每个已配置的通知渠道发测试消息 / send a test notification to every channel',
  '  smoke-check [--halted-before <时间|none>]',
  '                          一行结果 OK/WAIT/FAIL/HALTED_BEFORE：游戏是否已进入联机（update.sh 用）/ one line: is co-op up (used by update.sh)',
  '  halt-info               一行：HALTED <开始时间> <原因> 或 NOT_HALTED（update.sh 用）/ one line: HALTED <since> <code> or NOT_HALTED',
  '  auto-rollbacks [--since <时间>]',
  '                          列出自动回退存档的记录（update.sh 用）/ list automatic save rollbacks (used by update.sh)',
  ''
].join('\n');

function makeContext(opts) {
  const cfg = loadConfig(process.env);
  const logger = logMod.createLogger({ lang: cfg.lang, secrets: cfg.secrets, file: opts && opts.noFileLog ? null : cfg.paths.logFile, stderr: true });
  const notifier = new Notifier(cfg, logger);
  // Remember every notification promise so the CLI can wait for them before exiting.
  const pending = [];
  const orig = notifier.notify.bind(notifier);
  notifier.notify = function (type, params, o) {
    const p = orig(type, params, o);
    pending.push(p);
    return p;
  };
  // readOnlyPersist: never write state.json (the running Supervisor owns it).
  const persist = new Persist(cfg.paths.persistFile, logger, { readOnly: !!(opts && opts.readOnlyPersist) });
  const backups = new BackupManager(cfg, logger, notifier, persist);
  return {
    cfg: cfg, logger: logger, notifier: notifier, persist: persist, backups: backups,
    flush: function () {
      const all = Promise.all(pending.map(function (p) { return p.then(null, function () {}); }));
      return Promise.race([all, util.sleep(20000)]);
    }
  };
}

function readToken(cfg) {
  if (cfg.apiToken) return cfg.apiToken;
  try { return fs.readFileSync(cfg.paths.tokenFile, 'utf8').trim(); } catch (e) { return null; }
}

// Calls the running Supervisor. Resolves {status, data} or null when it is not reachable.
function api(cfg, method, p, body, timeoutMs) {
  const token = readToken(cfg);
  if (!token) return Promise.resolve(null);
  return new Promise(function (resolve) {
    const payload = body === undefined ? null : Buffer.from(JSON.stringify(body), 'utf8');
    const headers = { 'X-Supervisor-Token': token, 'X-Actor': 'cli' };
    if (payload) { headers['Content-Type'] = 'application/json'; headers['Content-Length'] = payload.length; }
    let done = false;
    function finish(v) { if (!done) { done = true; resolve(v); } }
    const req = http.request({ host: '127.0.0.1', port: cfg.apiPort, path: p, method: method, headers: headers, agent: false }, function (res) {
      const chunks = [];
      res.on('data', function (c) { chunks.push(c); });
      res.on('end', function () {
        let data = null;
        try { data = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch (e) { data = null; }
        finish({ status: res.statusCode, data: data });
      });
    });
    req.setTimeout(timeoutMs || 10000, function () { req.destroy(); finish(null); });
    req.on('error', function () { finish(null); });
    if (payload) req.write(payload);
    req.end();
  });
}

function print(obj) { process.stdout.write(JSON.stringify(obj, null, 2) + '\n'); }

function supervisorPidAlive(cfg) {
  let pid = null;
  try { pid = parseInt(fs.readFileSync(cfg.paths.pidFile, 'utf8'), 10); } catch (e) { return false; }
  return procs.pidAlive(pid);
}

const COMMANDS = {
  'apply-pending-restore': function () {
    // The Supervisor may be running at the same time (ENABLE_CRASH_RESTART=true): leave state.json
    // to it; the result goes to restore-result.json, which it takes over.
    const ctx = makeContext({ readOnlyPersist: true });
    const cfg = ctx.cfg;
    // First undo a restore that was cut off between its two renames (save folder missing).
    ctx.backups.repairInterruptedRestore();
    if (!util.exists(cfg.paths.restorePendingFile)) {
      process.stdout.write(ctx.logger.tr('没有待恢复的备份', 'No pending restore') + '\n');
      return ctx.flush().then(function () { return 0; });
    }
    const game = procs.findGame(cfg.paths.procDir, cfg.gameProcessName, {});
    if (game) {
      ctx.logger.error('游戏进程 ' + game.pid + ' 还在运行，不能恢复；下次启动前再试', 'Game process ' + game.pid + ' is still running; restore not applied, will retry before the next start');
      return ctx.flush().then(function () { return 2; });
    }
    return ctx.backups.applyPendingRestore({}).then(function (r) {
      return ctx.flush().then(function () { return r.ok ? 0 : 1; });
    });
  },

  status: function () {
    const cfg = loadConfig(process.env);
    return api(cfg, 'GET', '/api/status').then(function (r) {
      if (r && r.status === 200) { print(r.data); return 0; }
      const st = util.readJsonSafe(cfg.paths.statusFile, null);
      const ps = util.readJsonSafe(cfg.paths.persistFile, null);
      print({ running: false, note: 'Supervisor API not reachable; showing files', lastStatusFile: st,
        halted: ps ? ps.halted : null, haltedReason: ps ? ps.haltedReason : null, restarts: ps ? (ps.restarts || []).slice(-10) : [] });
      return 1;
    });
  },

  'backup-now': function (args) {
    const i = args.indexOf('--save');
    const saveName = i >= 0 ? args[i + 1] : undefined;
    const cfg = loadConfig(process.env);
    // Prefer the running Supervisor so backups never run twice at once.
    const viaApi = saveName ? Promise.resolve(null) : api(cfg, 'POST', '/api/backup', {}, 180000);
    return viaApi.then(function (r) {
      if (r && r.data) { print(r.data); return r.status === 200 ? 0 : 1; }
      // Do not write state.json behind the back of a Supervisor that is alive.
      const ctx = makeContext({ readOnlyPersist: supervisorPidAlive(cfg) });
      return ctx.backups.create('manual', { saveName: saveName }).then(function (b) {
        print(b.ok ? { backup: { id: b.id, size: b.size, save: b.saveName } } : { error: b.error });
        return ctx.flush().then(function () { return b.ok ? 0 : 1; });
      });
    });
  },

  'list-backups': function () {
    const ctx = makeContext({ noFileLog: true });
    print({ backups: ctx.backups.list() });
    return Promise.resolve(0);
  },

  restore: function (args) {
    const id = args[0];
    if (!id) { process.stderr.write(HELP); return Promise.resolve(64); }
    const cfg = loadConfig(process.env);
    const mins = Math.round(cfg.restoreMaxAgeSec / 60);
    return api(cfg, 'POST', '/api/restore', { id: id }, 120000).then(function (r) {
      if (r) {
        // The Supervisor answered: never fall back to writing the marker here.
        if (!r.data) { process.stderr.write('Supervisor 的回答看不懂（HTTP ' + r.status + '）/ unreadable Supervisor answer (HTTP ' + r.status + ')\n'); return 1; }
        print(r.data);
        if (r.status === 202 && r.data.gameStopping === false) {
          process.stderr.write('注意：Supervisor 现在看不到正在运行的游戏，恢复会在游戏下一次启动前执行；超过 ' + mins + ' 分钟没执行就作废。\n' +
            'Note: the Supervisor sees no running game; the restore runs before the next game start and is dropped if not applied within ' + mins + ' min.\n');
        }
        return r.status >= 200 && r.status < 300 ? 0 : 1;
      }
      if (supervisorPidAlive(cfg)) {
        process.stderr.write('Supervisor 在运行但 API 不可用，请稍后再试 / Supervisor is running but its API is not reachable; try again later\n');
        return 1;
      }
      const ctx = makeContext();
      const game = procs.findGame(cfg.paths.procDir, cfg.gameProcessName, {});
      return ctx.backups.requestRestore(id, 'cli').then(function (x) {
        if (!x.ok) { print({ error: x.error }); return 1; }
        const note = game
          ? ctx.logger.tr('Supervisor 没有运行，游戏（进程 ' + game.pid + '）还在运行，没有人会停止它：已登记，请在 ' + mins + ' 分钟内自己重启游戏或容器，否则这次恢复会作废',
            'Supervisor not running and the game (pid ' + game.pid + ') is still running; nobody will stop it: registered, restart the game or container yourself within ' + mins + ' min or the restore is dropped')
          : ctx.logger.tr('Supervisor 没有运行：已登记，游戏下次启动前恢复（' + mins + ' 分钟内有效）',
            'Supervisor not running: registered, applied before the next game start (valid for ' + mins + ' min)');
        if (game) process.stderr.write(note + '\n');
        print({ pending: x.pending, gameRunning: !!game, note: note });
        return 0;
      });
    });
  },

  'halt-clear': function () {
    const cfg = loadConfig(process.env);
    return api(cfg, 'POST', '/api/halt/clear', {}).then(function (r) {
      if (r && r.data) { print(r.data); return r.status === 200 ? 0 : 1; }
      if (supervisorPidAlive(cfg)) {
        process.stderr.write('Supervisor 在运行但 API 不可用，请稍后再试 / Supervisor is running but its API is not reachable; try again later\n');
        return 1;
      }
      const ctx = makeContext();
      const d = ctx.persist.data;
      const changed = d.halted;
      d.halted = false; d.haltedCode = null; d.haltedReason = null; d.haltedSince = null;
      d.haltClearedUtc = new Date().toISOString();
      d.l5 = {};
      d.coopLoad = defaultCoopLoad();
      ctx.persist.save();
      print({ halted: false, changed: changed, note: 'state.json updated directly (Supervisor not running)' });
      return 0;
    });
  },

  'notify-test': function () {
    const ctx = makeContext();
    const chans = ctx.notifier.channels();
    if (!chans.length) {
      process.stdout.write(ctx.logger.tr('没有配置任何通知渠道（NOTIFY_* 都是空的）', 'No notification channel configured (all NOTIFY_* empty)') + '\n');
      return Promise.resolve(0);
    }
    return ctx.notifier.test().then(function (r) {
      print({ results: r.results.map(function (x) { return { channel: x.channel, ok: x.ok, error: x.error || null }; }) });
      return r.results.every(function (x) { return x.ok; }) ? 0 : 1;
    });
  },

  // For update.sh after an image update: prints one line "<WORD> <detail>" and exits
  // OK 0 / WAIT 1 / FAIL 3 / HALTED_BEFORE 4 (see smokeVerdict).
  // --halted-before <iso|none>: what halt-info said before the update (update.sh records it).
  'smoke-check': function (args) {
    const cfg = loadConfig(process.env);
    const i = args.indexOf('--halted-before');
    const before = i >= 0 ? args[i + 1] : undefined;
    return api(cfg, 'GET', '/api/status', undefined, 10000).then(function (r) {
      const v = smokeVerdict(r && r.status === 200 ? r.data : null, before);
      process.stdout.write(v.word + ' ' + v.detail + '\n');
      return SMOKE_EXIT[v.word];
    });
  },

  // For update.sh before an image update: "HALTED <haltedSince> <code>" or "NOT_HALTED".
  // Asks the running Supervisor; falls back to state.json when it is not reachable.
  'halt-info': function () {
    const cfg = loadConfig(process.env);
    return api(cfg, 'GET', '/api/status', undefined, 10000).then(function (r) {
      let halted;
      let since;
      let code;
      if (r && r.status === 200 && r.data && r.data.supervisor) {
        halted = r.data.supervisor.halted === true;
        since = r.data.supervisor.haltedSince;
        code = r.data.supervisor.haltedCode;
      } else {
        const ps = util.readJsonSafe(cfg.paths.persistFile, null);
        halted = !!(ps && ps.halted === true);
        since = ps ? ps.haltedSince : null;
        code = ps ? ps.haltedCode : null;
      }
      process.stdout.write(halted ? 'HALTED ' + (since || 'unknown') + ' ' + (code || '-') + '\n' : 'NOT_HALTED\n');
      return 0;
    });
  },

  // For update.sh: automatic save rollbacks (state.json autoRollbacks) made at or after --since.
  // One line each: "AUTO_ROLLBACK <ts> <save> <backup id>"; "NONE" when there is none.
  'auto-rollbacks': function (args) {
    const cfg = loadConfig(process.env);
    const i = args.indexOf('--since');
    const since = i >= 0 ? Date.parse(args[i + 1]) : NaN;
    const ps = util.readJsonSafe(cfg.paths.persistFile, null);
    const list = (ps && Array.isArray(ps.autoRollbacks) ? ps.autoRollbacks : []).filter(function (a) {
      const t = Date.parse(a && a.ts);
      return isFinite(t) && (!isFinite(since) || t >= since);
    });
    if (!list.length) process.stdout.write('NONE\n');
    list.forEach(function (a) {
      process.stdout.write('AUTO_ROLLBACK ' + a.ts + ' ' + String(a.saveName || '-').replace(/\s/g, '_') + ' ' + String(a.id || '-').replace(/\s/g, '_') + '\n');
    });
    return Promise.resolve(0);
  },

  help: function () { process.stdout.write(HELP); return Promise.resolve(0); }
};

const SMOKE_EXIT = { OK: 0, WAIT: 1, FAIL: 3, HALTED_BEFORE: 4 };

// Verdict for smoke-check from GET /api/status (null = Supervisor not reachable).
// haltedBefore: what `halt-info` said before update.sh recreated the container: the haltedSince
// time of a HALTED that was already there, "none" when it was not HALTED, or undefined/"unknown"
// when that could not be asked (then the Supervisor start time is used, as before).
//   HALTED_BEFORE: the same HALTED as before the update (an old HALTED that an image rollback
//         cannot fix; update.sh reports it and does not roll back).
//   FAIL: HALTED since the update (for example coop_load_failed); or HostGuard installed and
//         this game process has not reported once for SUPERVISOR_HOSTGUARD_FIRST_HEARTBEAT_SEC
//         (supervisor.hostguardNoHeartbeat set: HostGuard probably failed to load, and the save
//         probably is not loaded by anything else). update.sh treats this one like WAIT (a slow
//         first boot may still pass within UPDATE_SMOKE_TIMEOUT) and only fails on it when it is
//         still the answer at its deadline; every other FAIL ends update.sh's wait at once.
//   OK:   HostGuard installed and its state file supported: lifecycle RUNNING and co-op loaded
//         (UDP 24642 bound when that is checked); HostGuard auto-load off, or no save at all:
//         a HostGuard heartbeat from this game process is enough.
//         No HostGuard (or an unsupported state file): game process up and UDP 24642 bound
//         (only the game process when UDP is not checked or cannot be read).
//   WAIT: anything else.
function smokeVerdict(st, haltedBefore) {
  if (!st || typeof st !== 'object' || !st.supervisor) return { word: 'WAIT', detail: 'supervisor_unreachable' };
  const s = st.supervisor;
  if (s.halted && haltedBefore === 'none') return { word: 'FAIL', detail: 'halted:' + (s.haltedCode || '-') };
  if (s.halted && typeof haltedBefore === 'string' && isFinite(Date.parse(haltedBefore))) {
    // Same HALTED episode (haltedSince is kept in state.json) or a new one.
    return Date.parse(s.haltedSince) === Date.parse(haltedBefore)
      ? { word: 'HALTED_BEFORE', detail: 'halted:' + (s.haltedCode || '-') }
      : { word: 'FAIL', detail: 'halted:' + (s.haltedCode || '-') };
  }
  if (s.halted) {
    const since = Date.parse(s.haltedSince);
    const started = Date.parse(s.startedUtc);
    if (isFinite(since) && isFinite(started) && since < started) return { word: 'HALTED_BEFORE', detail: 'halted:' + (s.haltedCode || '-') };
    return { word: 'FAIL', detail: 'halted:' + (s.haltedCode || '-') };
  }
  const schemaOk = !(s.ipcSchema && s.ipcSchema.ok === false);
  const sfx = schemaOk ? '' : '_ipc_schema_mismatch';
  if (s.hostguardInstalled && schemaOk) {
    if (s.state === 'RUNNING' && s.coopLoad && s.coopLoad.loaded === true) return { word: 'OK', detail: 'running' };
    if (s.hostguardHeartbeatSeen && s.hostguardAutoLoad === false) return { word: 'OK', detail: 'hostguard_up_autoload_off' };
    if (s.hostguardHeartbeatSeen && s.savesPresent === false) return { word: 'OK', detail: 'hostguard_up_no_save' };
    if (s.hostguardNoHeartbeat && typeof s.hostguardNoHeartbeat === 'object') return { word: 'FAIL', detail: 'hostguard_no_heartbeat' };
    return { word: 'WAIT', detail: 'state=' + (s.state || '-') };
  }
  // UDP not checked (ALLOW_IP_CONNECTIONS=false or SUPERVISOR_COOP_UDP_CHECK=false) or the port
  // tables unreadable (null): the game process being up is all that can be told.
  const udpUnknown = (s.coopLoad && s.coopLoad.udpCheck === false) || s.udpListening === null;
  if (s.game && (s.udpListening === true || udpUnknown)) {
    return { word: 'OK', detail: (s.udpListening === true ? 'game_and_udp' : 'game_udp_unchecked') + sfx };
  }
  return { word: 'WAIT', detail: (s.game ? 'udp_not_listening' : 'no_game_process') + sfx };
}

function main(argv) {
  const cmd = argv[0] || 'help';
  const fn = COMMANDS[cmd];
  if (!fn) { process.stderr.write('未知命令 / unknown command: ' + cmd + '\n' + HELP); return Promise.resolve(64); }
  return fn(argv.slice(1)).then(null, function (err) {
    process.stderr.write('错误 / error: ' + (err && err.message) + '\n');
    return 1;
  });
}

if (require.main === module) {
  main(process.argv.slice(2)).then(function (code) { process.exit(code); });
}

module.exports = { main: main, COMMANDS: COMMANDS, smokeVerdict: smokeVerdict };
