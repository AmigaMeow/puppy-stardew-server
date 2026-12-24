'use strict';
// The Supervisor: ties process tracking, HostGuard heartbeat, lifecycle states, restarts, backups,
// notifications, metrics, idle freeze and the REST API together. index.js only builds and starts it.
// Copyright (c) 2026 Puppy Stardew Server Contributors. MIT License.

const fs = require('fs');
const path = require('path');
const util = require('./util');
const logMod = require('./log');
const procs = require('./procs');
const hostguard = require('./hostguard');
const commands = require('./commands');
const messages = require('./messages');
const Notifier = require('./notifier').Notifier;
const Persist = require('./persist').Persist;
const Metrics = require('./metrics').Metrics;
const backupMod = require('./backup');
const RestartController = require('./restart').RestartController;
const Freezer = require('./freeze').Freezer;
const EventTailer = require('./events').EventTailer;
const SaveWatcher = require('./savewatch').SaveWatcher;
const coopload = require('./coopload');
const CoopLoadMonitor = coopload.CoopLoadMonitor;
const apiMod = require('./api');

const VERSION = '1.0.0';
const LIFECYCLE = ['INIT', 'STARTING_GAME', 'WAIT_TITLE', 'COOP_LOAD', 'RUNNING', 'HUNG', 'RESTART', 'HALTED', 'FROZEN'];
// States in which the game thread may legitimately pause longer (loading, saving): the heartbeat
// timeout is doubled there.
const SLOW_STATES = ['BOOT', 'LOADING', 'DAY_TRANSITION'];

function freshHb() {
  return { seen: false, seenAtMs: 0, lastWallMs: 0, state: null, onlineCount: null, saveName: null, date: null, netReady: null };
}

function levelOf(ev) {
  const d = ev.detail && typeof ev.detail === 'object' ? ev.detail : {};
  const c = [d.level, d.to, ev.to, ev.action];
  for (let i = 0; i < c.length; i++) {
    if (typeof c[i] === 'string' && /^L[1-5]$/.test(c[i])) return c[i];
  }
  return null;
}

function Supervisor(cfg, opts) {
  opts = opts || {};
  const self = this;
  this.cfg = cfg;
  this.now = opts.now || function () { return Date.now(); };
  this.logger = opts.logger || logMod.createLogger({ lang: cfg.lang, secrets: cfg.secrets, file: cfg.paths.logFile, quiet: !!opts.quiet });
  this.notifier = opts.notifier || new Notifier(cfg, this.logger, { post: opts.post });
  this.persist = new Persist(cfg.paths.persistFile, this.logger);
  this.metrics = new Metrics();
  this.backups = new backupMod.BackupManager(cfg, this.logger, this.notifier, this.persist, {
    currentSave: function () { return self.hb.saveName || (self.hgRaw && self.hgRaw.saveName) || null; }
  });
  this.restarter = new RestartController(this);
  this.freezer = new Freezer(this);
  this.tailer = new EventTailer(cfg.paths.eventsFile, function (ev) { self.onEvent(ev); }, { logger: this.logger });
  this.saveWatch = new SaveWatcher(cfg.paths.savesDir);
  this.findGame = opts.findGame || function (hintPid) {
    return procs.findGame(cfg.paths.procDir, cfg.gameProcessName, { hintPid: hintPid });
  };
  this.apiPort = opts.apiPort;
  this.startedMs = this.now();
  this.lifecycle = { state: 'INIT', since: new Date(this.startedMs).toISOString(), sinceMs: this.startedMs };
  this.game = null;
  this.hb = freshHb();
  this.hgRaw = null;
  this.hungEpisode = false;
  this.coopMon = new CoopLoadMonitor(this);
  // Set while run/hostguard-state.json has a schemaVersion this Supervisor does not support:
  // {version, sinceUtc}. HostGuard is then treated as absent (spec §13).
  this.schemaMismatch = null;
  this.recovery = null;
  this.timers = [];
  this.api = null;
  this.lastSaveWatchMs = 0;
  this.lastRestartResult = null;
  this.fingerprintsCount = null;
  this.watchdogNotifiedPid = null; // game pid the watchdog_only notification was sent for
  // HostGuard.dll installed but no heartbeat from this game process for
  // cfg.hostguardFirstHeartbeatSec (see _checkFirstHeartbeat): {key, pid, sinceMs, detectedMs}
  // while the condition holds, else null. noHbNotifiedKey: game process (pid:startMs) the
  // hostguard_no_heartbeat notification was sent for (one per game process).
  this.noHb = null;
  this.noHbNotifiedKey = null;
  // HostGuard's Ipc.Enabled (Mods/HostGuard/config.json) as read for one game process, once the
  // first-heartbeat check is due: {key, enabled}. With Ipc.Enabled=false HostGuard never writes a
  // heartbeat, so the check is skipped (one info line per game process).
  this.noHbIpc = null;
  this.stopped = false;
  this.stopMarkerSeen = false; // see stopRequested()
}

Supervisor.prototype.t = function (zh, en) { return this.logger.tr(zh, en); };

// docker stop in progress: run-as-steam.sh (PID 1) writes cfg.paths.stopMarkerFile just before it
// signals the game, so a game exit from then on is a deliberate stop (never a failed co-op load),
// even when the game exits before this process gets SIGTERM. A marker older than PID 1 (left by an
// earlier run of the container; run-as-steam.sh removes those at start anyway) does not count.
// Once seen, the answer stays true. Only read here, never written.
Supervisor.prototype.stopRequested = function () {
  if (this.stopMarkerSeen) return true;
  let st = null;
  try { st = fs.statSync(this.cfg.paths.stopMarkerFile); } catch (e) { return false; }
  if (!st.isFile()) return false;
  let pid1Ms = null;
  try { pid1Ms = procs.processStartMs(this.cfg.paths.procDir, 1); } catch (e) { pid1Ms = null; }
  if (typeof pid1Ms === 'number' && st.mtimeMs < pid1Ms - 2000) return false;
  this.stopMarkerSeen = true;
  return true;
};

Supervisor.prototype.sendCommand = function (type, args, timeoutMs, source) {
  // A HostGuard whose state file has an unsupported schemaVersion gets no command files.
  if (this.schemaMismatch) return Promise.resolve({ id: null, done: false, accepted: false, error: 'ipc_schema_mismatch', delivered: false });
  return commands.sendCommand(this.cfg.paths.commandsDir, type, args, { timeoutMs: timeoutMs, source: source || 'supervisor' });
};

Supervisor.prototype.setLifecycle = function (state, why) {
  if (LIFECYCLE.indexOf(state) < 0 || state === this.lifecycle.state) return;
  const prev = this.lifecycle.state;
  const now = this.now();
  this.lifecycle = { state: state, since: new Date(now).toISOString(), sinceMs: now };
  this.logger.info('状态 ' + prev + ' → ' + state + (why ? '（' + why + '）' : ''), 'State ' + prev + ' -> ' + state + (why ? ' (' + why + ')' : ''));
};

// ---- heartbeat ------------------------------------------------------------------------------

// "Fresh" = HostGuard answered within the last few seconds (used before sending commands).
Supervisor.prototype.heartbeatFresh = function (now) {
  if (!this.hb.seen || this.freezer.isFrozen()) return false;
  return now - this.hb.lastWallMs <= this.cfg.heartbeatFreshSec * 1000;
};

// Age used for HUNG: counted from the newest of last heartbeat, Supervisor start and last thaw.
Supervisor.prototype.hungAgeMs = function (now) {
  return now - Math.max(this.hb.lastWallMs, this.startedMs, this.freezer.thawedAtMs || 0);
};

Supervisor.prototype._trackGame = function (g, now) {
  const same = !!(g && this.game && this.game.pid === g.pid &&
    (this.game.startMs === g.startMs || (this.game.startMs && g.startMs && Math.abs(this.game.startMs - g.startMs) < 2000)));
  if (same) {
    this.game.procState = g.state;
    return;
  }
  if (this.game) {
    const old = this.game;
    this.logger.warn('游戏进程 ' + old.pid + ' 已经不在了', 'Game process ' + old.pid + ' is gone');
    // Not stopped by this Supervisor: a co-op load still running in it counts as failed.
    if (!this.restarter.inProgress) this.coopMon.onProcessExit(now, old);
    this.game = null;
    this.hb = freshHb();
    this.hungEpisode = false;
  }
  if (!g) return;
  this.game = { pid: g.pid, startMs: g.startMs || now, procState: g.state, seenMs: now };
  this.hb = freshHb();
  this.hungEpisode = false;
  this.watchdogNotifiedPid = null;
  this.logger.info('发现游戏进程 ' + g.pid, 'Found game process ' + g.pid);
  this.coopMon.newProcess(this.game.startMs, this.game.pid, now);
};

Supervisor.prototype._updateHeartbeat = function () {
  const r = this.hgRaw;
  const g = this.game;
  if (!r || !g || r.pid !== g.pid) return;
  // A state file older than the process belongs to an earlier game run.
  if (g.startMs && r.wallMs < g.startMs - 5000) return;
  if (!this.hb.seen) {
    this.hb.seen = true;
    this.hb.seenAtMs = this.now();
    this.logger.info('收到本次游戏进程的 HostGuard 心跳（进程 ' + g.pid + '）', 'Got a HostGuard heartbeat from the current game process (pid ' + g.pid + ')');
  }
  if (r.wallMs > this.hb.lastWallMs) this.hb.lastWallMs = r.wallMs;
  this.hb.state = r.state;
  this.hb.onlineCount = r.onlineCount;
  this.hb.saveName = backupMod.isValidSaveName(r.saveName) ? r.saveName : null;
  this.hb.date = r.date;
  const snap = r.data && r.data.snapshot;
  this.hb.netReady = snap && typeof snap.netReady === 'boolean' ? snap.netReady : null;
};

// ---- main tick ------------------------------------------------------------------------------

Supervisor.prototype.tick = function () {
  if (this.stopped) return;
  const now = this.now();
  try {
    const raw = hostguard.readState(this.cfg.paths.stateFile);
    this.hgRaw = this._checkSchema(raw && !raw.invalid ? raw : null);
    this._trackGame(this.findGame(this.hgRaw ? this.hgRaw.pid : null), now);
    this.coopMon.readUdp();
    this._updateHeartbeat();
    this._ingestRestoreResult();
    this.tailer.poll();
    this.freezer.tick(now);
    this._evaluate(now);
    this._checkFirstHeartbeat(now);
    this._saveWatchTick(now);
  } catch (err) {
    this.logger.error('主循环出错：' + (err && err.stack || err), 'Main loop error: ' + (err && err.stack || err));
  }
};

// IPC schema check (spec §13). Returns the state to use: null while the file's schemaVersion is
// missing, not a number or not supported (HostGuard is then treated as absent: no heartbeat, no
// hang detection, no commands). Logged and notified once per episode; recovers by itself when a
// supported file appears. A missing or unreadable file changes nothing here.
Supervisor.prototype._checkSchema = function (raw) {
  if (!raw) {
    if (this.schemaMismatch && this.hb.seen) { this.hb = freshHb(); this.hungEpisode = false; }
    return null;
  }
  const sch = raw.schema || hostguard.schemaStatus(raw.data);
  if (sch.ok) {
    if (this.schemaMismatch) {
      this.schemaMismatch = null;
      this.logger.info('HostGuard 状态文件的格式（schemaVersion ' + sch.version + '）又能识别了，恢复正常处理',
        'The HostGuard state file format (schemaVersion ' + sch.version + ') is supported again; back to normal');
    }
    return raw;
  }
  const shown = sch.version === null ? null : String(JSON.stringify(sch.version)).slice(0, 40);
  if (!this.schemaMismatch) {
    // pid: the game process that wrote the mismatching file (null when it says none); used by
    // _checkFirstHeartbeat, which only trusts a mismatching file of the current game process.
    this.schemaMismatch = { version: shown, sinceUtc: new Date(this.now()).toISOString(), pid: raw.pid || null };
    const sup = hostguard.SUPPORTED_SCHEMA_VERSIONS.join(', ');
    this.logger.error('HostGuard 状态文件的 schemaVersion 是 ' + (shown === null ? '（缺失）' : shown) + '，这个 Supervisor 只支持 ' + sup +
      '。在格式恢复之前按没有安装 HostGuard 处理：不判断卡死、不发命令。HostGuard 和 Supervisor 可能不是同一个版本，请重新构建镜像',
    'The HostGuard state file has schemaVersion ' + (shown === null ? '(missing)' : shown) + '; this Supervisor supports ' + sup +
      '. Until that changes HostGuard is treated as absent: no hang detection, no commands. HostGuard and the Supervisor probably come from different versions; rebuild the image');
    this.notifier.notify('ipc_schema_mismatch', { found: shown, supported: sup });
  } else {
    // Same episode: keep showing what the file says now (no new log line or notification).
    this.schemaMismatch.version = shown;
    this.schemaMismatch.pid = raw.pid || null;
  }
  if (this.hb.seen) { this.hb = freshHb(); this.hungEpisode = false; }
  return null;
};

Supervisor.prototype._evaluate = function (now) {
  const cfg = this.cfg;
  if (this.restarter.inProgress) return;
  const halted = this.persist.data.halted;
  let target;
  if (!this.game) {
    target = 'STARTING_GAME';
  } else if (this.freezer.isFrozen()) {
    target = 'FROZEN';
  } else if (!this.hb.seen) {
    // No heartbeat from this process yet (or HostGuard is not installed): never judged HUNG.
    target = 'WAIT_TITLE';
  } else {
    const age = this.hungAgeMs(now);
    const timeoutMs = cfg.heartbeatTimeoutSec * 1000 * (SLOW_STATES.indexOf(this.hb.state) >= 0 ? 2 : 1);
    if (age > timeoutMs) {
      target = 'HUNG';
      if (!this.hungEpisode) {
        this.hungEpisode = true;
        const sec = Math.round(age / 1000);
        const willRestart = cfg.autoRestart && !halted;
        this.logger.error('HostGuard 已经 ' + sec + ' 秒没有心跳，判定游戏卡死（进程 ' + this.game.pid + '）',
          'No HostGuard heartbeat for ' + sec + ' s; the game is hung (pid ' + this.game.pid + ')');
        this.notifier.notify('hung_detected', { seconds: sec, pid: this.game.pid, autoRestart: willRestart });
        if (willRestart) {
          const r = this.restarter.request('hung', { source: 'heartbeat', detail: sec + 's' });
          if (!r.ok) this.logger.warn('没有重启：' + r.error, 'Not restarting: ' + r.error);
        }
      }
    } else {
      if (this.hungEpisode) {
        this.hungEpisode = false;
        this.logger.info('HostGuard 心跳恢复了', 'HostGuard heartbeat is back');
      }
      if (this.hb.state === 'BOOT') target = 'WAIT_TITLE';
      else if (hostguard.PRE_WORLD_STATES.indexOf(this.hb.state) >= 0 || this.hb.netReady === false) target = 'COOP_LOAD';
      else target = 'RUNNING';
    }
  }
  // Co-op load success (RUNNING + UDP 24642 bound) or failure: retries, rollback, HALTED.
  target = this.coopMon.evaluate(now, target);
  if (this.restarter.inProgress) return;
  if (this.persist.data.halted) target = 'HALTED';
  this.setLifecycle(target);
};

// Live Docker run: HostGuard.dll is installed, so hostguard-setup.sh parked ServerAutoLoad and
// turned the Always On Server festival handling off, but HostGuard never wrote
// run/hostguard-state.json for this game process (the mod failed to load in SMAPI, or the game
// hangs before its first tick). _evaluate() then stays in WAIT_TITLE for ever (no heartbeat is
// never judged HUNG) and the save is never loaded. After cfg.hostguardFirstHeartbeatSec, counted
// from the game process start (/proc start time, so a Supervisor restart does not reset it), this
// logs an error, sends ONE hostguard_no_heartbeat notification per game process and shows the
// condition in /api/status. Never a restart (a mod that does not load would only restart in a
// loop). Not while: the switch is 0, HostGuard.dll is absent (not installed or parked by
// HOSTGUARD_ENABLED=false), HostGuard's config.json has Ipc.Enabled=false (HostGuard then never
// writes the state file; one info line per game process instead), the state file of THIS game
// process (same pid) has an unsupported schemaVersion (HostGuard does answer;
// ipc_schema_mismatch covers it; a leftover file of an earlier process does not count), a restart
// is in progress, the game is frozen, or docker stop is under way. A late first heartbeat clears
// it and is logged.
Supervisor.prototype._checkFirstHeartbeat = function (now) {
  const limitSec = this.cfg.hostguardFirstHeartbeatSec;
  const g = this.game;
  const key = g ? g.pid + ':' + g.startMs : null;
  const prev = this.noHb;
  if (prev && (!g || prev.key !== key)) {
    // The game process it was about is gone (a new one starts its own clock).
    this.noHb = null;
  } else if (prev && this.hb.seen) {
    const late = Math.round((now - prev.sinceMs) / 1000);
    this.noHb = null;
    this.logger.info('HostGuard 的第一次心跳到了（进程 ' + g.pid + '，游戏启动后 ' + late + ' 秒），“HostGuard 没有上报状态”的问题已经没有了',
      'The first HostGuard heartbeat arrived (pid ' + g.pid + ', ' + late + ' s after the game started); the "HostGuard has not reported" problem is gone');
  }
  let active = false;
  const schemaThisGame = !!(this.schemaMismatch && g && this.schemaMismatch.pid === g.pid);
  if (limitSec > 0 && g && !this.hb.seen && !schemaThisGame && !this.restarter.inProgress && !this.freezer.isFrozen()) {
    const ageMs = now - g.startMs;
    active = ageMs >= limitSec * 1000 && util.isFile(this.cfg.paths.hostguardDll) && !this.stopRequested();
  }
  if (active) {
    // HostGuard reads config.json once at game start, so one read per game process is enough.
    if (!this.noHbIpc || this.noHbIpc.key !== key) {
      this.noHbIpc = { key: key, enabled: coopload.ipcEnabledSetting(this.cfg) };
      if (!this.noHbIpc.enabled) {
        this.logger.info('HostGuard 的 config.json 里 Ipc.Enabled=false，HostGuard 不写状态文件，所以游戏进程 ' + g.pid + ' 不检查 HostGuard 有没有上报状态（hostguard_no_heartbeat）',
          'Ipc.Enabled=false in HostGuard\'s config.json, so HostGuard writes no state file: no HostGuard heartbeat check (hostguard_no_heartbeat) for game process ' + g.pid);
      }
    }
    if (!this.noHbIpc.enabled) active = false;
  }
  if (!active) {
    if (this.noHb && !this.hb.seen) this.noHb = null; // DLL removed, restart started, docker stop, ...
    return;
  }
  if (!this.noHb) this.noHb = { key: key, pid: g.pid, sinceMs: g.startMs, detectedMs: now };
  if (this.noHbNotifiedKey === key) return;
  this.noHbNotifiedKey = key;
  const minutes = Math.max(1, Math.floor((now - g.startMs) / 60000));
  const autoLoad = coopload.autoLoadSetting(this.cfg);
  this.logger.error('HostGuard.dll 已经装好，但游戏进程 ' + g.pid + ' 启动 ' + minutes + ' 分钟了，HostGuard 还没有上报过一次状态（run/hostguard-state.json）。' +
    (autoLoad ? 'ServerAutoLoad 已经停用，存档多半不会自己加载。' : '') +
    '多半是 HostGuard 或 HostGuard.Core 没有启动成功，请看 SMAPI 日志 data/saves/ErrorLogs/SMAPI-latest.txt。不会因此自动重启游戏',
  'HostGuard.dll is installed, but game process ' + g.pid + ' started ' + minutes + ' min ago and HostGuard has not reported once (run/hostguard-state.json). ' +
    (autoLoad ? 'ServerAutoLoad is parked, so the save will probably not load by itself. ' : '') +
    'Most likely HostGuard or HostGuard.Core failed to start; see the SMAPI log data/saves/ErrorLogs/SMAPI-latest.txt. The game is not restarted for this');
  this.notifier.notify('hostguard_no_heartbeat', { minutes: minutes, pid: g.pid, autoLoad: autoLoad });
};

// /api/status supervisor.hostguardNoHeartbeat: null, or since when (game process start) and for
// how many seconds HostGuard has not reported.
Supervisor.prototype.noHeartbeatStatus = function (now) {
  const n = this.noHb;
  if (!n) return null;
  return { sinceUtc: new Date(n.sinceMs).toISOString(), seconds: Math.max(0, Math.round((now - n.sinceMs) / 1000)), pid: n.pid,
    detectedUtc: new Date(n.detectedMs).toISOString(), limitSeconds: this.cfg.hostguardFirstHeartbeatSec };
};

Supervisor.prototype.afterRestart = function (r) {
  this.lastRestartResult = { ts: new Date(this.now()).toISOString(), ok: !!r.ok, reason: r.reason || null, error: r.error || null, aborted: !!r.aborted };
  if (r.ok && !r.noGame) {
    this.game = null;
    this.hb = freshHb();
    this.hungEpisode = false;
    this.setLifecycle('STARTING_GAME');
  } else if (r.aborted) {
    // hungEpisode is cleared by _evaluate() once the heartbeat age is below the timeout again.
    this.logger.info('心跳已恢复，取消这次重启', 'Heartbeat came back; restart cancelled');
  } else if (!r.ok) {
    this.logger.error('重启没有完成：' + (r.error || '-'), 'Restart did not complete: ' + (r.error || '-'));
  }
  this._evaluate(this.now());
};

// ---- HALTED -------------------------------------------------------------------------------

// opts.notify === false: no `halted` notification (the caller sends its own, more specific one).
Supervisor.prototype.halt = function (code, opts) {
  const d = this.persist.data;
  if (d.halted) return;
  const lang = this.cfg.lang;
  const r = messages.HALT_REASONS[code];
  d.halted = true;
  d.haltedCode = code;
  d.haltedReason = r ? r[lang] : String(code);
  d.haltedSince = new Date(this.now()).toISOString();
  this.persist.save();
  this.logger.error('进入 HALTED，停止自动重启：' + d.haltedReason, 'Entering HALTED, automatic restarts stopped: ' + d.haltedReason);
  if (!opts || opts.notify !== false) this.notifier.notify('halted', { reason: code });
  this.setLifecycle('HALTED', code);
};

Supervisor.prototype.clearHalt = function (actor) {
  const d = this.persist.data;
  if (!d.halted) return false;
  d.halted = false;
  d.haltedCode = null;
  d.haltedReason = null;
  d.haltedSince = null;
  d.haltClearedUtc = new Date(this.now()).toISOString();
  d.l5 = {}; // restart counting starts over after a manual clear
  this.coopMon.onHaltCleared(this.now()); // co-op load retries too
  this.persist.save();
  this.logger.warn('HALTED 已解除（操作者：' + (actor || 'api') + '），恢复自动重启', 'HALTED cleared by ' + (actor || 'api') + '; automatic restarts are back on');
  this.hungEpisode = false;
  this.setLifecycle('INIT', 'halt cleared');
  this._evaluate(this.now());
  return true;
};

// ---- HostGuard events ---------------------------------------------------------------------

Supervisor.prototype.onEvent = function (ev) {
  const d = ev.detail && typeof ev.detail === 'object' ? ev.detail : {};
  switch (ev.type) {
    case 'saved': {
      if (!this.cfg.backupOnGameDay) return;
      const saveName = backupMod.isValidSaveName(d.saveName) ? d.saveName : this.hb.saveName;
      const gameDate = { season: d.season, day: d.day, year: d.year };
      const gd = backupMod.normGameDate(gameDate);
      const key = (saveName || '?') + '|' + (gd ? gd.year + '-' + gd.season + '-' + gd.day : 'unknown');
      this.backups.daily(saveName, gameDate, key, d.isSeasonEnd === true);
      return;
    }
    case 'restart_requested':
      this.onRestartRequested(ev, d);
      return;
    case 'autoload':
      this.coopMon.onAutoload(ev, d);
      return;
    case 'recovery_start': {
      const level = levelOf(ev);
      // detail.stuckState is the state that got stuck; ev.state is usually RECOVERING by then.
      const state = (typeof d.stuckState === 'string' && d.stuckState) || ev.state || this.hb.state;
      this.metrics.stuckDetected(state, level);
      this.metrics.recoveryLevelUsed(level);
      // No notification yet: most recoveries finish by themselves within seconds. stuck_detected is
      // sent when HostGuard escalates (L4, restart loop, recovery disabled).
      this.recovery = { startMs: Date.parse(ev.ts) || this.now(), level: level, state: state,
        reason: typeof d.reason === 'string' ? d.reason : null, fingerprintId: ev.fingerprintId || null, notified: false };
      return;
    }
    case 'escalate': {
      const level = levelOf(ev);
      if (level) this.metrics.recoveryLevelUsed(level);
      if (this.recovery && level) this.recovery.level = level;
      const rec = this.recovery;
      const st = (typeof d.stuckState === 'string' && d.stuckState) || (rec && rec.state) || ev.state || this.hb.state;
      const fp = ev.fingerprintId || (rec && rec.fingerprintId) || null;
      let notify = false;
      if (level === 'L5' && d.reason === 'restart_loop') {
        // HostGuard refused a second restart on the same game day: no more automatic restarts
        // today. Critical, so it is never merged into an earlier stuck_detected.
        this.logger.error('HostGuard 在同一个游戏日第二次需要重启，已停止自动重启，需要人工处理',
          'HostGuard needed a second restart on the same game day; automatic restarts stopped, needs a human');
        this.notifier.notify('stuck_detected', { restartLoop: true, state: st, date: this.hb.date, level: 'L5', fingerprintId: fp }, { level: 'critical' });
        notify = true;
      } else if (level === 'L4' || d.reason === 'recovery_disabled' || d.reason === 'hold_timeout') {
        // L4 = HostGuard could not recover by itself; recovery_disabled = it is not allowed to try;
        // hold_timeout = a held episode (any level) ran out of time and HostGuard gave up on it.
        let why = typeof d.reason === 'string' && d.reason ? d.reason : (rec && rec.reason);
        if (d.reason === 'recovery_disabled' && typeof d.stuckReason === 'string') why = 'recovery_disabled: ' + d.stuckReason;
        // detail.outcome (hold_timeout escalations): hold_timeout | restart_not_done (a restart was
        // asked for and never happened) | restart_refused (L5 reached, no restart asked for).
        // detail.restartAfterMinutes (watchdog-only L4): a restart is asked for after that hold.
        const outcome = typeof d.outcome === 'string' && /^[a-z_]{1,40}$/.test(d.outcome) ? d.outcome : null;
        const after = typeof d.restartAfterMinutes === 'number' && isFinite(d.restartAfterMinutes) && d.restartAfterMinutes > 0
          ? Math.round(d.restartAfterMinutes * 10) / 10 : null;
        const holdMinutes = typeof d.holdMinutes === 'number' && isFinite(d.holdMinutes) ? d.holdMinutes : null;
        // detail.restartRefusal (round 6, L4): why the L5 step will not ask for a restart; then
        // restartAfterMinutes is null. Only restart_loop is worded in the notification.
        const noRestart = d.restartRefusal === 'restart_loop' ? 'restart_loop' : null;
        // A restart that was asked for and did not happen leaves the host stuck with nothing more
        // done automatically by this game process: critical, never merged into an earlier one.
        this.notifier.notify('stuck_detected', { state: st, reason: why || null, date: this.hb.date, level: level || '-', fingerprintId: fp,
          outcome: outcome, restartAfterMinutes: noRestart ? null : after, holdMinutes: holdMinutes, noRestart: noRestart },
        outcome === 'restart_not_done' ? { level: 'critical' } : undefined);
        notify = true;
      }
      if (notify) {
        if (rec) rec.notified = true;
        else this.recovery = { startMs: this.now(), level: level, state: st, reason: null, fingerprintId: fp, notified: true };
      }
      return;
    }
    case 'recovery_end': {
      // HostGuard writes outcome "recovered" on success; anything else (gave_up, left_world,
      // nobody_online, monitor_disabled, ...) is not a successful recovery.
      const outcome = String(d.outcome || d.result || '');
      const failed = outcome !== 'recovered';
      const level = (typeof d.highestLevel === 'string' && /^L[1-5]$/.test(d.highestLevel) ? d.highestLevel : null) ||
        levelOf(ev) || (this.recovery && this.recovery.level);
      let seconds = typeof d.seconds === 'number' ? d.seconds : (typeof d.durationSeconds === 'number' ? d.durationSeconds :
        (typeof d.durationMs === 'number' ? d.durationMs / 1000 : null));
      if (seconds === null && this.recovery) seconds = Math.max(0, ((Date.parse(ev.ts) || this.now()) - this.recovery.startMs) / 1000);
      // "Recovered" is only worth a message when "stuck" was sent for this episode.
      const wasNotified = !!(this.recovery && this.recovery.notified);
      this.recovery = null;
      if (failed) return;
      if (seconds !== null) this.metrics.recoverySeconds.observe(seconds);
      if (wasNotified) this.notifier.notify('recovery_succeeded', { seconds: seconds === null ? null : Math.round(seconds), level: level });
      return;
    }
    case 'fingerprint_repeated':
      // hitsLast24h is the number that crossed the threshold (all fingerprints with the same
      // description, last 24 h); detail.count is the lifetime count of this one fingerprint.
      this.notifier.notify('fingerprint_repeated', { fingerprintId: ev.fingerprintId || d.id || d.fingerprintId,
        hitsLast24h: typeof d.hitsLast24h === 'number' ? d.hitsLast24h : null, state: ev.state || d.state });
      return;
    case 'safe_mode_enter':
      this.notifier.notify('safe_mode_entered', { reason: d.reason || ev.rule || null });
      return;
    case 'watchdog_only':
      this._onWatchdogOnly(ev, d);
      return;
    default:
      return;
  }
};

// HostGuard entered watchdog-only mode (critical game API missing, self-check failed, or the
// essential reads kept failing after the save loaded): no automatic handling any more; when the
// host gets stuck, HostGuard notifies (L4), holds Recovery.WatchdogL4HoldMinutes, then asks for
// a restart (L5). One critical notification per game process.
Supervisor.prototype._onWatchdogOnly = function (ev, d) {
  const g = this.game;
  const ts = Date.parse(ev.ts);
  if (g && g.startMs && isFinite(ts) && ts < g.startMs - 5000) return; // written by an earlier process
  const key = g ? g.pid : 'none';
  if (this.watchdogNotifiedPid === key) return;
  this.watchdogNotifiedPid = key;
  const reason = typeof d.reason === 'string' && d.reason ? d.reason.slice(0, 60) : 'unknown';
  const missing = Array.isArray(d.missing)
    ? d.missing.filter(function (m) { return typeof m === 'string' && m; }).slice(0, 20).map(function (m) { return m.slice(0, 80); })
    : [];
  this.logger.error('HostGuard 进入只看门狗模式（原因 ' + reason + '，缺少：' + (missing.join(', ') || '-') + '）：不再自动处理，卡住时只通知、过一段时间后请求重启',
    'HostGuard entered watchdog-only mode (reason ' + reason + ', missing: ' + (missing.join(', ') || '-') + '): no automatic handling; when stuck it only notifies, then asks for a restart after a hold');
  this.notifier.notify('watchdog_only', { reason: reason, missing: missing, pid: g ? g.pid : null });
};

Supervisor.prototype.onRestartRequested = function (ev, d) {
  const cfg = this.cfg;
  if (!this.game || !this.hb.seen) {
    this.logger.warn('收到 restart_requested，但还没有收到本次游戏进程的 HostGuard 心跳，忽略',
      'Got restart_requested but no HostGuard heartbeat from the current game process yet; ignored');
    return;
  }
  const p = this.persist.data;
  const why = String(d.reason || d.requestedBy || '-').slice(0, 100);
  // HostGuard writes reason "chat_vote" / "chat_admin" for player-requested restarts; those are not
  // recovery level L5 and do not count toward the "two L5 on one game day" rule. They never lead to
  // HALTED: over the limit or inside the chat cooldown they are refused (and said so in chat).
  // `!admin restart` (chat_admin) is exempt from SUPERVISOR_CHAT_RESTART_COOLDOWN, the same as it
  // is exempt from HostGuard's own Chat.RestartCooldownMinutes.
  const fromChat = typeof d.reason === 'string' && d.reason.indexOf('chat') === 0;
  if (fromChat) { this._chatRestart(why, d.reason === 'chat_admin'); return; }
  const key = hostguard.gameDayKey(this.hb.date, this.hb.saveName);
  const count = (p.l5[key] || 0) + 1;
  p.l5[key] = count;
  this.persist.save();
  this.logger.warn('HostGuard 请求重启（L5，原因 ' + why + '），本游戏日第 ' + count + ' 次',
    'HostGuard requested a restart (L5, reason ' + why + '), #' + count + ' on this game day');
  if (p.halted) {
    this.logger.warn('当前是 HALTED，不自动重启', 'HALTED: not restarting automatically');
    return;
  }
  // Fallback only: HostGuard itself stops asking after the first L5 of a game day (restart_loop).
  if (count >= 2) { this.halt('l5_repeat'); return; }
  if (!cfg.autoRestart) {
    this.logger.warn('自动重启已关闭（SUPERVISOR_AUTO_RESTART=false），只发通知', 'Automatic restart is off (SUPERVISOR_AUTO_RESTART=false); notifying only');
    this.notifier.notify('stuck_detected', { state: this.hb.state, reason: why, date: this.hb.date, level: 'L5', fingerprintId: ev.fingerprintId });
    return;
  }
  const r = this.restarter.request('l5', { source: 'hostguard', detail: why });
  if (!r.ok) this.logger.warn('没有重启：' + r.error, 'Not restarting: ' + r.error);
};

// A restart asked for in chat. Refusals are logged and said in chat; never HALTED.
// isAdmin: `!admin restart` (reason chat_admin) skips the chat cooldown, nothing else.
Supervisor.prototype._chatRestart = function (why, isAdmin) {
  const p = this.persist.data;
  this.logger.warn('玩家在聊天里请求重启（' + why + '）', 'Players requested a restart in chat (' + why + ')');
  let code;
  let wait = 0;
  if (p.halted) code = 'halted';
  else if (!this.cfg.autoRestart) code = 'auto_restart_off';
  else {
    const r = this.restarter.request('chat', { source: 'hostguard', detail: why, skipChatCooldown: !!isAdmin });
    if (r.ok) return;
    code = r.error;
    wait = r.waitSeconds || 0;
  }
  this.logger.warn('不执行聊天请求的重启：' + code + (wait ? '（还要等 ' + wait + ' 秒）' : ''),
    'Chat restart refused: ' + code + (wait ? ' (' + wait + ' s left)' : ''));
  if (code === 'restart_in_progress') return; // a restart is already on its way
  this.sayInChat(messages.chatRestartRefused(this.cfg.lang, code, wait));
};

// chat_say through HostGuard, only while it answers. Resolves true when HostGuard accepted it.
Supervisor.prototype.sayInChat = function (text) {
  const log = this.logger;
  if (!this.heartbeatFresh(this.now())) return Promise.resolve(false);
  return this.sendCommand('chat_say', { text: String(text).slice(0, 200) }, 5000).then(function (r) {
    const ok = !!(r && r.done && r.accepted);
    if (!ok) log.warn('聊天提示没有发出去（' + ((r && r.error) || 'not_accepted') + '）', 'Chat message not sent (' + ((r && r.error) || 'not_accepted') + ')');
    return ok;
  }, function () { return false; });
};

// ---- restore ------------------------------------------------------------------------------

// opts.onRegistered(): called once the restore marker is written, before the game is stopped.
Supervisor.prototype.requestRestore = function (id, actor, opts) {
  const self = this;
  return this.backups.requestRestore(id, actor).then(function (r) {
    if (!r.ok) return r;
    if (opts && typeof opts.onRegistered === 'function') {
      try { opts.onRegistered(r); } catch (e) { self.logger.warn('恢复登记后的处理出错：' + e.message, 'After registering the restore: ' + e.message); }
    }
    if (!self.game) return { ok: true, pending: r.pending, gameStopping: false };
    const rr = self.restarter.request('restore', { source: 'api', actor: actor, detail: id });
    if (!rr.ok) {
      self.logger.warn('恢复已登记，但现在不能停止游戏（' + rr.error + '），下次游戏启动前执行',
        'Restore registered but the game cannot be stopped now (' + rr.error + '); it runs before the next game start');
      return { ok: true, pending: r.pending, gameStopping: rr.error === 'restart_in_progress' };
    }
    return { ok: true, pending: r.pending, gameStopping: true };
  });
};

// ---- fallback without HostGuard -------------------------------------------------------------

Supervisor.prototype._saveWatchTick = function (now) {
  if (now - this.lastSaveWatchMs < this.cfg.saveWatchIntervalMs) return;
  this.lastSaveWatchMs = now;
  // Paused while a restore waits or runs: the save folder is about to be swapped.
  if (!this.cfg.backupOnGameDay || this.hb.seen || backupMod.restoreBusy(this.cfg)) { this.saveWatch.baseline(); return; }
  const changed = this.saveWatch.poll();
  const self = this;
  changed.forEach(function (name) {
    const gd = backupMod.readSaveGameInfoDate(path.join(self.cfg.paths.savesDir, name));
    self.logger.info('没有 HostGuard：发现存档 ' + name + ' 刚保存过，做每日备份', 'No HostGuard: save ' + name + ' was just written; making a daily backup');
    // The overnight save already carries the next morning's date: day 1 = a season just ended.
    // 过夜存档里已经是第二天的日期：存档日期是 1 日，说明上一季刚结束。
    self.backups.daily(name, gd, null, backupMod.isSeasonEndBySaveDate(gd));
  });
};

// ---- restore result from cli.js ------------------------------------------------------------

// `cli.js apply-pending-restore` must not write state.json while this process runs, so it leaves
// its result in restore-result.json; it is taken over here (history, last backup, notification
// when the CLI could not send it).
Supervisor.prototype._ingestRestoreResult = function () {
  const file = this.cfg.paths.restoreInboxFile;
  if (!util.exists(file)) return null;
  const r = util.readJsonSafe(file, null);
  try { fs.unlinkSync(file); } catch (e) { /* ignore */ }
  if (!r || typeof r !== 'object') return null;
  const p = this.persist.data;
  p.restores.push({ finishedUtc: r.finishedUtc || null, ok: !!r.ok, id: r.id || null, saveName: r.saveName || null, error: r.error || null });
  const pre = r.preRestore;
  if (pre && typeof pre === 'object' && pre.id) {
    p.lastBackup = { ok: true, id: pre.id, kind: 'pre-restore', saveName: pre.saveName || r.saveName || null, size: pre.size || null, ts: pre.createdUtc || r.finishedUtc || null, gameDate: null };
    if (pre.createdUtc && (!p.lastSuccessfulBackupUtc || pre.createdUtc > p.lastSuccessfulBackupUtc)) p.lastSuccessfulBackupUtc = pre.createdUtc;
  }
  this.persist.save();
  this.saveWatch.baseline();
  if (r.ok) {
    this.logger.info('已记录恢复结果：' + r.id + ' → 存档 ' + r.saveName, 'Recorded restore result: ' + r.id + ' -> save ' + r.saveName);
  } else {
    this.logger.warn('已记录恢复结果：失败（' + (r.reasonText || r.error) + '）', 'Recorded restore result: failed (' + (r.reasonText || r.error) + ')');
    if (r.notified !== true) this.notifier.notify('backup_failed', { op: 'restore', id: r.id, reason: r.reasonText || r.error });
  }
  return r;
};

// ---- status / metrics -----------------------------------------------------------------------

Supervisor.prototype.statusObject = function () {
  const now = this.now();
  const cfg = this.cfg;
  const p = this.persist.data;
  const f = this.freezer.frozen;
  const cur = this.restarter.current;
  const r = this.hgRaw;
  return {
    supervisor: {
      version: VERSION,
      state: this.lifecycle.state,
      since: this.lifecycle.since,
      startedUtc: new Date(this.startedMs).toISOString(),
      restarts: p.restarts.slice(-20),
      chatRestartCooldownSeconds: Math.ceil(this.restarter.chatCooldownMs(now) / 1000),
      crashRestart: cfg.crashRestart,
      restores: p.restores.slice(-10),
      restartsInWindow: this.restarter.recentRestarts(now).length,
      restartMax: cfg.restartMax,
      restartWindowSec: cfg.restartWindowSec,
      autoRestart: cfg.autoRestart,
      restartInProgress: cur ? { reason: cur.reason, phase: cur.phase, startedUtc: new Date(cur.startedMs).toISOString() } : null,
      lastRestartResult: this.lastRestartResult,
      halted: p.halted,
      haltedReason: p.haltedReason,
      haltedCode: p.haltedCode,
      haltedSince: p.haltedSince,
      frozen: !!f,
      frozenSince: f ? f.since : null,
      idleFreezeEnabled: cfg.idleFreeze.enabled,
      lastBackup: p.lastBackup,
      lastSuccessfulBackupUtc: p.lastSuccessfulBackupUtc,
      pendingRestore: util.readJsonSafe(cfg.paths.restorePendingFile, null),
      lastRestore: util.readJsonSafe(cfg.paths.restoreResultFile, null),
      game: this.game ? { pid: this.game.pid, startedUtc: new Date(this.game.startMs).toISOString() } : null,
      hostguardHeartbeatSeen: this.hb.seen,
      hostguardInstalled: util.isFile(cfg.paths.hostguardDll),
      // HostGuard.dll installed but no heartbeat from this game process for
      // SUPERVISOR_HOSTGUARD_FIRST_HEARTBEAT_SEC: {sinceUtc, seconds, pid, detectedUtc, limitSeconds}; else null.
      hostguardNoHeartbeat: this.noHeartbeatStatus(now),
      hostguardAutoLoad: coopload.autoLoadSetting(cfg),
      // UDP 24642 bound (true/false; null = /proc/net/udp unreadable). Spec §8.3 success check.
      udpListening: this.coopMon.udpListening,
      coopLoad: this.coopMon.status(),
      // HostGuard state file format (spec §13). ok false: `hostguard` below is null on purpose.
      ipcSchema: { supported: hostguard.SUPPORTED_SCHEMA_VERSIONS.slice(), ok: !this.schemaMismatch,
        found: this.schemaMismatch ? this.schemaMismatch.version : (r && r.schema ? r.schema.version : null),
        mismatchSinceUtc: this.schemaMismatch ? this.schemaMismatch.sinceUtc : null },
      savesPresent: backupMod.listSaveDirs(cfg.paths.savesDir).length > 0,
      offsite: cfg.offsite.mode,
      notifyChannels: this.notifier.channels().map(function (c) { return c.kind; })
    },
    hostguard: r ? r.data : null,
    // From the state file: HostGuard runs in watchdog-only mode (null = no supported state file).
    watchdogOnly: r && r.data ? r.data.watchdogOnly === true : null,
    degraded: r && r.data && Array.isArray(r.data.degraded) ? r.data.degraded.slice(0, 50) : null,
    heartbeatAgeSeconds: r ? Math.max(0, Math.round((now - r.wallMs) / 1000)) : null
  };
};

Supervisor.prototype.writeStatusFile = function () {
  try {
    util.writeJsonAtomic(this.cfg.paths.statusFile, { ts: new Date(this.now()).toISOString(), supervisor: this.statusObject().supervisor }, 0o644);
  } catch (e) { /* run dir may be read-only in odd setups */ }
};

Supervisor.prototype.writeMetrics = function () {
  const now = this.now();
  const fresh = this.hb.seen && !this.freezer.isFrozen() && this.hungAgeMs(now) <= this.cfg.heartbeatTimeoutSec * 1000;
  let fp = null;
  try { fp = hostguard.readFingerprints(this.cfg.paths.fingerprintsFile).length; } catch (e) { fp = null; }
  const date = this.hb.date;
  try {
    this.metrics.write(this.cfg.paths.metricsFile, {
      hgState: fresh || this.freezer.isFrozen() ? this.hb.state : null,
      fingerprints: fp,
      restartsByReason: this.persist.data.restartsByReason,
      lastBackupMs: Date.parse(this.persist.data.lastSuccessfulBackupUtc) || 0,
      dayNumber: date && typeof date.dayNumber === 'number' ? date.dayNumber : null,
      frozen: this.freezer.isFrozen(),
      udpListening: this.coopMon.udpListening,
      coopLoadFailures: this.persist.data.coopLoad.failures,
      ipcSchemaOk: !this.schemaMismatch,
      hostguardHeartbeatSeen: !!(this.game && this.hb.seen),
      hostguardNoHeartbeat: !!this.noHb
    });
  } catch (e) {
    this.logger.warn('写指标文件失败：' + e.message, 'Writing the metrics file failed: ' + e.message);
  }
};

Supervisor.prototype.onFreezeChange = function () {
  this._evaluate(this.now());
  this.writeMetrics();
};

// ---- start / stop ---------------------------------------------------------------------------

Supervisor.prototype.start = function () {
  const self = this;
  const cfg = this.cfg;
  const log = this.logger;
  [cfg.paths.supervisorDataDir, cfg.paths.runDir].forEach(function (d) { try { util.mkdirp(d); } catch (e) { /* reported later */ } });
  log.info('Supervisor ' + VERSION + ' 启动（进程 ' + process.pid + '）', 'Supervisor ' + VERSION + ' starting (pid ' + process.pid + ')');
  cfg.warnings.forEach(function (w) {
    log.warn('环境变量 ' + w.name + ' 的值无效，改用默认值 ' + w.used, 'Invalid value for ' + w.name + '; using the default ' + w.used);
  });
  if (!util.isFile(cfg.paths.hostguardDll)) {
    log.info('没有找到 HostGuard.dll：只做备份、通知和指标，不会因为卡死去重启游戏',
      'HostGuard.dll not found: only backups, notifications and metrics; the game is never restarted for hangs');
  }
  if (cfg.idleFreeze.enabled) log.warn('实验性空闲冻结已打开（IDLE_FREEZE=true）', 'Experimental idle freeze is ON (IDLE_FREEZE=true)');
  if (cfg.apiToken && cfg.apiToken.length < 16) {
    log.warn('SUPERVISOR_API_TOKEN 太短（少于 16 个字符），容易被猜到；建议留空让 Supervisor 自动生成，或换一个更长的',
      'SUPERVISOR_API_TOKEN is short (under 16 characters) and easy to guess; leave it empty to have one generated, or use a longer one');
  }
  if (!cfg.crashRestart && cfg.autoRestart) {
    log.info('ENABLE_CRASH_RESTART 没有打开：Supervisor 重启游戏时整个容器都会重启（由 Docker 拉起），建议设 ENABLE_CRASH_RESTART=true',
      'ENABLE_CRASH_RESTART is off: when the Supervisor restarts the game the whole container restarts (Docker brings it back); ENABLE_CRASH_RESTART=true is recommended');
  }
  // A restore cut off between its two renames leaves the save folder missing: put it back.
  try { this.backups.repairInterruptedRestore(); } catch (e) { log.warn('检查中断的恢复时出错：' + e.message, 'Checking for an interrupted restore failed: ' + e.message); }
  this._ingestRestoreResult();
  // A backup cut off by a stop or crash leaves backups/hostguard/*/.tmp-* behind: remove them.
  try { this.backups.removeStaleTmpFiles(false); } catch (e) { log.warn('清理备份临时文件时出错：' + e.message, 'Removing backup temp files failed: ' + e.message); }
  if (this.persist.data.halted) {
    log.warn('仍处于 HALTED（' + this.persist.data.haltedReason + '），不会自动重启游戏', 'Still HALTED (' + this.persist.data.haltedReason + '); no automatic restarts');
  }
  this.freezer.recoverOnStart();
  this.tailer.start();
  this.saveWatch.baseline();
  this.api = apiMod.createApi(this);
  return this.api.listen(this.apiPort).then(function (port) {
    self.boundPort = port;
    log.info('本机 API 已监听 127.0.0.1:' + port, 'Local API listening on 127.0.0.1:' + port);
    try { util.writeFileAtomic(cfg.paths.pidFile, process.pid + '\n', 0o644); } catch (e) { /* ignore */ }
    self.tick();
    self.writeMetrics();
    self.writeStatusFile();
    self._every(cfg.tickMs, function () { self.tick(); });
    self._every(cfg.metricsIntervalMs, function () { self.writeMetrics(); });
    self._every(cfg.statusIntervalMs, function () { self.writeStatusFile(); });
    self._every(cfg.diskCheckIntervalMs, function () { self.backups.checkDisk(); });
    self.backups.checkDisk();
    return port;
  });
};

Supervisor.prototype._every = function (ms, fn) {
  const t = setInterval(fn, ms);
  this.timers.push(t);
};

Supervisor.prototype.stop = function () {
  const first = !this.stopped;
  this.stopped = true;
  this.timers.forEach(function (t) { clearInterval(t); });
  this.timers = [];
  this.freezer.stop();
  this.tailer.stop();
  // A co-op load in a game that is still running cannot be judged now (usually docker stop);
  // one in a game that already exited stays on record for the next start.
  if (first) { try { this.coopMon.onShutdown(); } catch (e) { /* ignore */ } }
  // A backup still running is abandoned: remove its temp file now (the next start would too).
  try { this.backups.removeStaleTmpFiles(true); } catch (e) { /* ignore */ }
  const p = this.api ? this.api.close() : Promise.resolve();
  try { fs.unlinkSync(this.cfg.paths.pidFile); } catch (e) { /* ignore */ }
  // Give notifications still being sent (auto_rollback, halted, ...) a few seconds; index.js
  // exits after 5 seconds anyway.
  const flushed = typeof this.notifier.flush === 'function' ? this.notifier.flush(this.cfg.stopNotifyWaitMs) : Promise.resolve();
  return Promise.all([p, flushed]).then(function () { return undefined; });
};

module.exports = { Supervisor: Supervisor, VERSION: VERSION, LIFECYCLE: LIFECYCLE, levelOf: levelOf };
