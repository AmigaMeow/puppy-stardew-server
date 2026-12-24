'use strict';
// Co-op load watch (spec §8.3) and automatic rollback of a save that cannot be loaded (spec §8.4).
//
// HostGuard loads the save itself (CoopAutoLoader, up to 3 tries inside one game process) and
// writes `autoload` events (detail.result: started | loaded | failed | timeout | gave_up). This
// module decides, once per game process, whether that process's co-op load failed:
//   - HostGuard wrote `gave_up`, or
//   - co-op was not up SUPERVISOR_COOP_LOAD_TIMEOUT seconds after the game started, or
//   - HostGuard reports co-op up (RUNNING) but UDP 24642 is not bound for 60 seconds (only while
//     SUPERVISOR_COOP_UDP_CHECK is on and ALLOW_IP_CONNECTIONS is not false; the port tables are
//     /proc/net/udp and /proc/net/udp6, port 24642 = hex 6042).
// Only processes in which HostGuard itself started a load (`autoload` `started`) are counted:
// with no save to load, HOSTGUARD_AUTOLOAD=false or someone loading by hand on VNC, nothing is
// retried (one coop_load_failed notification, as before).
// A failed load restarts the game (reason coop_load, the normal limited restart) up to
// SUPERVISOR_COOP_LOAD_RETRIES times. After the last one: with SUPERVISOR_AUTO_ROLLBACK=true and
// HostGuard having reported a failed load of the same save on every attempt, the newest verified
// daily/season-end backup of that save is restored (the restore path backs up the broken save
// first) and the game gets one more try; otherwise coop_load_failed (critical) and HALTED.
// The rollback is also refused when the software (image, version lock, game, SMAPI, HostGuard,
// rules table or mod set; lib/software.js) differs from the last good load: then the update is
// the more likely cause, not the save (reason software_changed; no_baseline when no good load
// was ever recorded).
// A game process that exits (crashes) after HostGuard started a load and before co-op was up
// also counts as a failed attempt (reason process_exited; never a save problem, so it never
// leads to an automatic rollback). The started load is kept in state.json (coopLoadInProgress),
// so this also works when the whole container restarted with the game and the Supervisor only
// finds out on its next start. The record carries the container run (procs.containerRunId):
// one left by an earlier container run counts only when that run's Supervisor saw the game gone
// before it shut down (exitSeen); otherwise the whole container was stopped or killed with the
// game (docker kill, PID 1 killed, GAME_STOP_GRACE=0) and the record is dropped. A game killed on
// its own (for example by the kernel when memory runs out) is seen gone and counted like a crash.
// A deliberate docker stop is never counted: run-as-steam.sh writes a stop marker just before it
// signals the game (cfg.paths.stopMarkerFile, Supervisor.stopRequested), and a game exit seen
// after it is ignored.
// The last good load is kept per save (state.json goodLoads; lastGoodLoad is the newest of all):
// the software check compares with the last good load of the save that fails.
// The counters live in state.json because a restart may restart the whole container.
// Copyright (c) 2026 Puppy Stardew Server Contributors. MIT License.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const childProcess = require('child_process');
const udp = require('./udp');
const messages = require('./messages');
const backupMod = require('./backup');
const software = require('./software');
const procs = require('./procs');
const defaultCoopLoad = require('./persist').defaultCoopLoad;

const ROLLBACK_KINDS = ['daily', 'season-end'];

// Whether HostGuard auto-loads the save: HOSTGUARD_AUTOLOAD when set, otherwise `AutoLoad` in
// Mods/HostGuard/config.json (next to HostGuard.dll), otherwise true (HostGuard's default).
function autoLoadSetting(cfg) {
  if (cfg.hostguardAutoLoad === true || cfg.hostguardAutoLoad === false) return cfg.hostguardAutoLoad;
  try {
    const j = JSON.parse(fs.readFileSync(path.join(path.dirname(cfg.paths.hostguardDll), 'config.json'), 'utf8'));
    if (j && typeof j.AutoLoad === 'boolean') return j.AutoLoad;
  } catch (e) { /* missing or unreadable: HostGuard uses its default */ }
  return true;
}

// HostGuard's Ipc.Enabled from Mods/HostGuard/config.json, read like autoLoadSetting() reads
// AutoLoad (no environment variable overrides it). false: HostGuard writes no state file and reads
// no commands (HostGuardEngine only writes run/hostguard-state.json while Ipc.Enabled), so the
// Supervisor never gets a heartbeat. Missing or unreadable file, or no boolean there: true
// (HostGuard's default).
function ipcEnabledSetting(cfg) {
  try {
    const j = JSON.parse(fs.readFileSync(path.join(path.dirname(cfg.paths.hostguardDll), 'config.json'), 'utf8'));
    if (j && j.Ipc && typeof j.Ipc === 'object' && typeof j.Ipc.Enabled === 'boolean') return j.Ipc.Enabled;
  } catch (e) { /* missing or unreadable: HostGuard uses its default */ }
  return true;
}

function freshProcess(startMs) {
  return {
    done: false,         // co-op loaded (RUNNING and UDP bound or unknown)
    failed: false,       // this process already counted as a failed attempt
    notified: false,     // notify-only path: coop_load_failed sent once
    clockMs: startMs,    // the co-op timeout counts from here (game start, or a HALTED clear)
    noUdpSinceMs: null,  // RUNNING but UDP not bound since
    sw: null,            // software fingerprint taken when HostGuard started the load
    al: freshAl()
  };
}

function freshAl() {
  return { started: false, loaded: false, loadFailures: 0, gaveUp: false, saveName: null, errors: [] };
}

// HostGuard started a load and never reported it loaded, but reported it failed (exception or
// its own load timeout, or gave up after those).
function saveLoadFailed(al) {
  return !!(al && al.started && !al.loaded && (al.loadFailures > 0 || al.gaveUp));
}

// How many saves keep their last good load in state.json goodLoads.
const GOOD_LOADS_KEPT = 10;

function CoopLoadMonitor(sup) {
  this.sup = sup;
  this.cur = freshProcess(0);
  this.udpListening = null;
  this.rollbackBusy = false;
  this.runId = undefined; // container run identity, read once (procs.containerRunId)
}

CoopLoadMonitor.prototype._cfg = function () { return this.sup.cfg; };
CoopLoadMonitor.prototype._stopRequested = function () {
  try { return typeof this.sup.stopRequested === 'function' && this.sup.stopRequested() === true; } catch (e) { return false; }
};
CoopLoadMonitor.prototype._p = function () { return this.sup.persist.data; };
CoopLoadMonitor.prototype._runId = function () {
  if (this.runId === undefined) {
    try { this.runId = procs.containerRunId(this._cfg().paths.procDir); } catch (e) { this.runId = null; }
  }
  return this.runId;
};

// HostGuard's state data when it was written by the current game process (same pid, not older
// than the process), else null. A state file left by the previous process must not stand for
// this one (its versions could hide a game or HostGuard update).
CoopLoadMonitor.prototype._hgData = function () {
  const r = this.sup.hgRaw;
  const g = this.sup.game;
  if (!r || !g || r.pid !== g.pid || !r.data) return null;
  if (g.startMs && typeof r.wallMs === 'number' && r.wallMs < g.startMs - 5000) return null;
  return r.data;
};

CoopLoadMonitor.prototype._fingerprint = function () {
  return software.fingerprint(this._cfg(), this._hgData());
};

CoopLoadMonitor.prototype._t = function (key, table) {
  const r = (table || messages.COOP_FAIL_REASONS)[key];
  return r ? r[this._cfg().lang] : String(key);
};

// A new game process was found. A load still on record in state.json for this same process
// (the Supervisor restarted while the game kept running) is carried on; one of an earlier
// process that is gone now counts as a failed attempt (process_exited).
CoopLoadMonitor.prototype.newProcess = function (startMs, pid, now) {
  this.cur = freshProcess(startMs);
  const p = this._p();
  const m = p.coopLoadInProgress;
  if (!m) return;
  const ms = Date.parse(m.gameStartUtc);
  if (pid !== undefined && m.pid === pid && isFinite(ms) && Math.abs(ms - startMs) < 2000) {
    const al = this.cur.al;
    al.started = true;
    al.loaded = m.loaded === true;
    al.loadFailures = typeof m.loadFailures === 'number' ? m.loadFailures : 0;
    al.gaveUp = m.gaveUp === true;
    al.saveName = backupMod.isValidSaveName(m.saveName) ? m.saveName : null;
    al.errors = Array.isArray(m.errors) ? m.errors.slice(0, 5) : [];
    this.cur.sw = m.software || null;
    return;
  }
  // A record from an earlier container run whose Supervisor never saw the game exit: the
  // container was stopped or killed together with the game (docker kill, PID 1 killed, docker stop with
  // GAME_STOP_GRACE=0). That is not a failed load; drop it.
  const runId = this._runId();
  if (m.runId && runId && m.runId !== runId && m.exitSeen !== true) {
    this.sup.logger.info('上一次容器运行时有一个没加载完的记录（进程 ' + m.pid + '），但当时没看到游戏自己退出（多半是容器被停止或强制结束），不算失败的加载',
      'A load record from the previous container run (pid ' + m.pid + ') was never seen to end by a game exit (the container was most likely stopped or killed); not counted as a failed load');
    p.coopLoadInProgress = null;
    this.sup.persist.save();
    return;
  }
  const al = freshAl();
  al.started = true;
  al.loaded = m.loaded === true;
  al.loadFailures = typeof m.loadFailures === 'number' ? m.loadFailures : 0;
  al.gaveUp = m.gaveUp === true;
  al.saveName = backupMod.isValidSaveName(m.saveName) ? m.saveName : null;
  al.errors = Array.isArray(m.errors) ? m.errors.slice(0, 5) : [];
  this.sup.logger.warn('上一个游戏进程（' + m.pid + '）开始加载存档后、进入联机之前就退出了，算一次联机加载失败',
    'The previous game process (' + m.pid + ') exited after starting to load the save and before co-op was up; counted as a failed co-op load');
  this._failed(now === undefined ? this.sup.now() : now, 'process_exited',
    { pid: m.pid, gameStartMs: isFinite(ms) ? ms : null, al: al, sw: m.software || null, noRestart: true, current: false });
};

// The tracked game process is gone and the Supervisor did not stop it itself. When HostGuard
// had started a load in it and co-op was not up yet, that is a failed attempt (process_exited);
// the game is started again by crash-monitor.sh or by Docker, so no restart is requested.
// During docker stop (run-as-steam.sh wrote its stop marker) the exit is never counted.
CoopLoadMonitor.prototype.onProcessExit = function (now, game) {
  const c = this.cur;
  const p = this._p();
  const stopping = c.done || c.failed || !c.al.started ? false : this._stopRequested();
  if (c.done || c.failed || !c.al.started || stopping) {
    if (stopping) {
      this.sup.logger.info('容器正在停止（docker stop），游戏进程 ' + game.pid + ' 在联机加载完成之前退出，不算联机加载失败',
        'The container is stopping (docker stop): game process ' + game.pid + ' exited before co-op was up; not counted as a failed co-op load');
    }
    if (p.coopLoadInProgress && game && p.coopLoadInProgress.pid === game.pid) {
      p.coopLoadInProgress = null;
      this.sup.persist.save();
    }
    return;
  }
  this.sup.logger.warn('游戏进程 ' + game.pid + ' 在联机加载完成之前退出了', 'Game process ' + game.pid + ' exited before co-op was up');
  this._failed(now, 'process_exited', { pid: game.pid, gameStartMs: game.startMs, al: c.al, sw: c.sw, noRestart: true, current: true });
};

// The Supervisor is shutting down. A load in a game process that is still running cannot be
// judged (this is usually `docker stop`): forget it. During docker stop (run-as-steam.sh wrote
// its stop marker before it signalled the game) the load is forgotten too, also when the game
// already exited. Otherwise, when the process is already gone (the steam phase ended by itself),
// the record stays for the next start, which counts it (exitSeen marks that this Supervisor saw
// it gone; a record without it from an earlier container run is not counted).
CoopLoadMonitor.prototype.onShutdown = function () {
  const p = this._p();
  const m = p.coopLoadInProgress;
  if (!m) return;
  const ms = Date.parse(m.gameStartUtc);
  let alive = false;
  try { alive = procs.sameProcess(this._cfg().paths.procDir, m.pid, isFinite(ms) ? ms : null); } catch (e) { alive = false; }
  if (!alive && this._stopRequested()) {
    this.sup.logger.info('容器正在停止（docker stop），没加载完的存档记录（进程 ' + m.pid + '）不算联机加载失败',
      'The container is stopping (docker stop): the unfinished load (pid ' + m.pid + ') is not counted as a failed co-op load');
  }
  if (alive || this._stopRequested()) {
    p.coopLoadInProgress = null;
  } else {
    m.exitSeen = true;
  }
  this.sup.persist.save();
};

// Keeps state.json's coopLoadInProgress in step with the current process's load.
CoopLoadMonitor.prototype._saveMarker = function () {
  const g = this.sup.game;
  const al = this.cur.al;
  if (!g || !al.started || this.cur.done || this.cur.failed) return;
  this._p().coopLoadInProgress = {
    pid: g.pid, gameStartUtc: new Date(g.startMs).toISOString(), startedUtc: this.cur.startedUtc || new Date(this.sup.now()).toISOString(),
    saveName: al.saveName, loaded: al.loaded, loadFailures: al.loadFailures, gaveUp: al.gaveUp, errors: al.errors.slice(0, 5),
    software: this.cur.sw, runId: this._runId()
  };
  this.sup.persist.save();
};

// Every tick, before the lifecycle is decided.
CoopLoadMonitor.prototype.readUdp = function () {
  try {
    this.udpListening = udp.listeningState(this._cfg().paths.netProcDir, this._cfg().gameUdpPort);
  } catch (e) {
    this.udpListening = null;
  }
  return this.udpListening;
};

// HostGuard `autoload` event. Only events written by the current game process are used.
CoopLoadMonitor.prototype.onAutoload = function (ev, d) {
  const sup = this.sup;
  const g = sup.game;
  if (!g) return;
  const ts = Date.parse(ev.ts);
  if (isFinite(ts) && g.startMs && ts < g.startMs - 5000) return;
  const al = this.cur.al;
  const result = String(d.result || '');
  if (backupMod.isValidSaveName(d.saveName)) al.saveName = d.saveName;
  if (result === 'started') {
    if (!al.started) {
      this.cur.startedUtc = new Date(sup.now()).toISOString();
      this.cur.sw = this._fingerprint();
    }
    al.started = true;
  } else if (result === 'loaded') {
    al.loaded = true;
  } else if (result === 'failed' || result === 'timeout') {
    // failed = the load call threw (detail.error is the exception type); timeout = the load did
    // not finish within HostGuard's own 120 s. Both mean the save did not load in this try.
    al.loadFailures++;
    if (typeof d.error === 'string' && al.errors.length < 5) al.errors.push(d.error.slice(0, 80));
  } else if (result === 'gave_up') {
    al.gaveUp = true;
    sup.logger.warn('HostGuard 自动加载存档连续失败，已经放弃（存档 ' + (al.saveName || '-') + '）',
      'HostGuard gave up auto-loading the save (save ' + (al.saveName || '-') + ')');
  }
  if (['started', 'loaded', 'failed', 'timeout', 'gave_up'].indexOf(result) >= 0) this._saveMarker();
};

// Called from Supervisor._evaluate() with the lifecycle target it computed. Returns the target to
// use (COOP_LOAD instead of RUNNING while UDP 24642 is known not to be bound yet).
CoopLoadMonitor.prototype.evaluate = function (now, target) {
  const sup = this.sup;
  const cfg = this._cfg();
  const c = this.cur;
  if (!sup.game || !sup.hb.seen || target === 'HUNG' || target === 'FROZEN' || c.done) return target;
  if (target === 'RUNNING') {
    // udpListening null (port tables unreadable) or the check switched off: RUNNING is enough.
    if (!cfg.coopUdpCheck || this.udpListening !== false) {
      this._succeeded(now);
      return target;
    }
    if (c.noUdpSinceMs === null) {
      c.noUdpSinceMs = now;
      sup.logger.info('HostGuard 报告已进入联机，正在确认 UDP ' + cfg.gameUdpPort + ' 端口在监听',
        'HostGuard reports co-op up; checking that UDP ' + cfg.gameUdpPort + ' is listening');
    }
    if (!c.failed && now - c.noUdpSinceMs >= cfg.coopUdpGraceSec * 1000) this._failed(now, 'udp_not_listening');
    return 'COOP_LOAD';
  }
  c.noUdpSinceMs = null;
  if (c.failed) return target;
  if (c.al.gaveUp) this._failed(now, 'autoload_gave_up');
  else if (now - c.clockMs > cfg.coopLoadTimeoutSec * 1000) this._failed(now, 'timeout');
  return target;
};

CoopLoadMonitor.prototype._succeeded = function (now) {
  const sup = this.sup;
  const c = this.cur;
  c.done = true;
  const secs = (now - sup.game.startMs) / 1000;
  sup.metrics.coopLoadSeconds.observe(secs);
  const port = this._cfg().gameUdpPort;
  let udpZh;
  let udpEn;
  if (!this._cfg().coopUdpCheck) { udpZh = '，没有检查 UDP 端口（检查已关闭）'; udpEn = ', UDP check off'; }
  else if (this.udpListening === true) { udpZh = '，UDP ' + port + ' 在监听'; udpEn = ', UDP ' + port + ' listening'; }
  else { udpZh = '，没法读端口表，没有核对 UDP 端口'; udpEn = ', port table unreadable, UDP not checked'; }
  sup.logger.info('游戏已进入联机状态（启动后 ' + Math.round(secs) + ' 秒' + udpZh + '）',
    'Game is up with co-op loaded (' + Math.round(secs) + ' s after start' + udpEn + ')');
  const p = this._p();
  if (p.coopLoad.failures > 0 || p.coopLoad.afterRollback) {
    sup.logger.info(p.coopLoad.afterRollback
      ? '自动回退后的存档加载成功，失败计数清零' : '之前失败过的联机加载这次成功了，失败计数清零',
    p.coopLoad.afterRollback ? 'The save restored by the automatic rollback loaded; failure count reset' : 'Co-op loaded after earlier failures; failure count reset');
    p.coopLoad = defaultCoopLoad();
  }
  // The software of this good load: a later automatic rollback of the same save compares with it.
  const good = { ts: new Date(now).toISOString(), pid: sup.game.pid, saveName: c.al.saveName || sup.hb.saveName || null,
    software: this._fingerprint() };
  p.lastGoodLoad = good;
  if (backupMod.isValidSaveName(good.saveName)) {
    const map = p.goodLoads && typeof p.goodLoads === 'object' ? p.goodLoads : {};
    map[good.saveName] = { ts: good.ts, pid: good.pid, software: good.software };
    // Keep the newest GOOD_LOADS_KEPT saves.
    const names = Object.keys(map).sort(function (a, b) { return String(map[b].ts).localeCompare(String(map[a].ts)); });
    names.slice(GOOD_LOADS_KEPT).forEach(function (n) { delete map[n]; });
    p.goodLoads = map;
  }
  p.coopLoadInProgress = null;
  sup.persist.save();
};

// Whether the current attempt shows that the save itself could not be loaded.
CoopLoadMonitor.prototype._saveLoadFailed = function () {
  return saveLoadFailed(this.cur.al);
};

// x (optional): the process the failure belongs to when it is not simply the current one:
// {pid, gameStartMs, al, sw, noRestart, current}. noRestart: the process is already gone and is
// started again by crash-monitor.sh or Docker, so no restart is requested.
CoopLoadMonitor.prototype._failed = function (now, why, x) {
  const sup = this.sup;
  const cfg = this._cfg();
  const c = this.cur;
  if (!x) x = { pid: sup.game ? sup.game.pid : null, gameStartMs: sup.game ? sup.game.startMs : null, al: c.al, sw: c.sw, current: true };
  if (x.current) c.failed = true;
  const al = x.al;
  const p = this._p();
  if (p.coopLoadInProgress && p.coopLoadInProgress.pid === x.pid) p.coopLoadInProgress = null;
  const whyText = this._t(why) + (why === 'timeout' ? '（' + cfg.coopLoadTimeoutSec + 's）' : '');
  const detail = (why === 'process_exited' ? 'pid ' + x.pid : 'HostGuard ' + (sup.hb.state || '-')) + (al.saveName ? ', save ' + al.saveName : '');

  // Not HostGuard's own load (no save, HOSTGUARD_AUTOLOAD=false, someone on VNC): nothing to
  // retry. One notification per game process, as before.
  const notifyOnly = !al.started || cfg.coopLoadRetries === 0 || !cfg.autoRestart;
  if (notifyOnly || p.halted) {
    sup.persist.save();
    let note;
    if (p.halted) note = ['当前是 HALTED，不自动重启', 'HALTED: not restarting'];
    else if (!al.started) note = ['HostGuard 这次没有自己加载存档（没有存档、HOSTGUARD_AUTOLOAD=false 或有人在 VNC 里操作），只发通知', 'HostGuard did not start a load itself this time (no save, HOSTGUARD_AUTOLOAD=false or someone on VNC); notifying only'];
    else if (!cfg.autoRestart) note = ['自动重启已关闭（SUPERVISOR_AUTO_RESTART=false），只发通知', 'automatic restart is off (SUPERVISOR_AUTO_RESTART=false); notifying only'];
    else note = ['SUPERVISOR_COOP_LOAD_RETRIES=0，只发通知', 'SUPERVISOR_COOP_LOAD_RETRIES=0; notifying only'];
    sup.logger.error('自动联机加载失败：' + whyText + '（' + detail + '）。' + note[0], 'Co-op auto-load failed: ' + this._tEn(why) + ' (' + detail + '). ' + note[1]);
    if (!x.current || !c.notified) {
      if (x.current) c.notified = true;
      sup.notifier.notify('coop_load_failed', { reason: whyText });
    }
    return;
  }

  // Counted attempt.
  const last = Date.parse(p.coopLoad.lastFailureUtc);
  if (p.coopLoad.failures > 0 && isFinite(last) && now - last > cfg.coopFailureStaleSec * 1000) {
    sup.logger.info('上次联机加载失败已经是很久以前的事，失败计数从头开始', 'The last failed co-op load is old; counting starts over');
    p.coopLoad = defaultCoopLoad();
  }
  const cl = p.coopLoad;
  cl.failures++;
  cl.lastFailureUtc = new Date(now).toISOString();
  cl.attempts.push({ ts: cl.lastFailureUtc, gameStartUtc: x.gameStartMs ? new Date(x.gameStartMs).toISOString() : null, pid: x.pid, why: why,
    // A game that exited while loading is never counted as a save problem (even when HostGuard
    // had reported a failed try before the exit): a crash says nothing certain about the save.
    saveName: al.saveName, saveLoadFailed: why === 'process_exited' ? false : saveLoadFailed(al), errors: al.errors.slice(),
    software: x.sw || (x.current ? this._fingerprint() : null) });
  sup.persist.save();
  const total = cfg.coopLoadRetries + 1;
  const final = !!cl.afterRollback || cl.failures > cfg.coopLoadRetries;
  sup.logger.error('自动联机加载失败（第 ' + cl.failures + '/' + total + ' 次）：' + whyText + '（' + detail + '）',
    'Co-op auto-load failed (attempt ' + cl.failures + '/' + total + '): ' + this._tEn(why) + ' (' + detail + ')');
  if (!final) {
    if (x.noRestart) {
      sup.logger.warn('游戏进程已经不在了，由 crash-monitor.sh 或 Docker 重新启动，这次不用 Supervisor 重启（SUPERVISOR_COOP_LOAD_RETRIES=' + cfg.coopLoadRetries + '）',
        'The game process is already gone; crash-monitor.sh or Docker starts it again, so the Supervisor does not restart it (SUPERVISOR_COOP_LOAD_RETRIES=' + cfg.coopLoadRetries + ')');
      return;
    }
    sup.logger.warn('重启游戏再试一次（SUPERVISOR_COOP_LOAD_RETRIES=' + cfg.coopLoadRetries + '）',
      'Restarting the game to try again (SUPERVISOR_COOP_LOAD_RETRIES=' + cfg.coopLoadRetries + ')');
    const r = sup.restarter.request('coop_load', { source: 'coop_load', detail: why + ' ' + cl.failures + '/' + total });
    if (!r.ok) sup.logger.warn('没有重启：' + r.error, 'Not restarting: ' + r.error);
    return;
  }
  this._final(now, whyText);
};

CoopLoadMonitor.prototype._tEn = function (why) {
  const r = messages.COOP_FAIL_REASONS[why];
  return r ? r.en : String(why);
};

// Why no automatic rollback can be made now, or null when it can (then .saveName is the save).
CoopLoadMonitor.prototype.rollbackBlocker = function (now) {
  const cfg = this._cfg();
  const p = this._p();
  const cl = p.coopLoad;
  if (!cfg.autoRollback) return { code: 'off' };
  if (cl.afterRollback) {
    // The restore registered by the rollback did not go through: the old (broken) save is
    // still there, so this failure says nothing about the backup.
    const ar = cl.afterRollback;
    const failedRestore = p.restores.some(function (r) {
      return r && r.id === ar.id && r.ok === false && (!r.finishedUtc || !ar.ts || r.finishedUtc >= ar.ts);
    });
    return { code: failedRestore ? 'restore_failed' : 'after_rollback' };
  }
  const lastRb = Date.parse(p.lastAutoRollbackUtc);
  if (isFinite(lastRb) && now - lastRb < cfg.autoRollbackWindowSec * 1000) return { code: 'window' };
  // Every attempt counted in this run must show a failed load of one and the same save.
  const atts = cl.attempts.slice(-cl.failures);
  let save = null;
  for (let i = 0; i < atts.length; i++) {
    const a = atts[i];
    if (!a || a.saveLoadFailed !== true || !backupMod.isValidSaveName(a.saveName)) return { code: 'not_save_problem' };
    if (save === null) save = a.saveName;
    else if (a.saveName !== save) return { code: 'not_save_problem' };
  }
  if (!save || atts.length < cl.failures) return { code: 'not_save_problem' };
  // The software must be the same as at the last good load: after an update of the image,
  // mods, SMAPI, HostGuard or the game, a save that fails to load is more likely broken by the
  // update, and an older save would not help.
  if (cfg.autoRollbackSoftwareCheck === false) {
    return { code: null, saveName: save, sinceMs: Date.parse(atts[0].gameStartUtc) || now };
  }
  const good = goodLoadOf(p, save);
  if (!good || !good.software) return { code: 'no_baseline', saveName: save };
  const changed = [];
  for (let i = 0; i < atts.length; i++) {
    const r = software.compare(good.software, atts[i].software || null);
    if (r.compared === 0) return { code: 'no_baseline', saveName: save };
    r.changed.forEach(function (k) { if (changed.indexOf(k) < 0) changed.push(k); });
  }
  if (changed.length) return { code: 'software_changed', saveName: save, changed: changed, lastGoodUtc: good.ts || null };
  return { code: null, saveName: save, sinceMs: Date.parse(atts[0].gameStartUtc) || now };
};

// The last good load of this save: goodLoads[save], or (state.json from round 4, before
// goodLoads) lastGoodLoad when it is this save's. Null when this save never loaded fine.
function goodLoadOf(p, save) {
  const map = p.goodLoads && typeof p.goodLoads === 'object' ? p.goodLoads : null;
  if (map && map[save] && typeof map[save] === 'object') return map[save];
  if (p.lastGoodLoad && p.lastGoodLoad.saveName === save) return p.lastGoodLoad;
  return null;
}

CoopLoadMonitor.prototype._final = function (now, whyText) {
  const self = this;
  const sup = this.sup;
  const b = this.rollbackBlocker(now);
  if (b.code) { this._halt(whyText, b.code, b); return; }
  this.rollbackBusy = true;
  this._rollback(b.saveName, b.sinceMs).then(function (res) {
    self.rollbackBusy = false;
    if (!res.ok) self._halt(whyText, res.code);
  }, function (err) {
    self.rollbackBusy = false;
    sup.logger.error('自动回退出错：' + (err && err.message), 'Automatic rollback error: ' + (err && err.message));
    self._halt(whyText, 'restore_failed');
  });
};

CoopLoadMonitor.prototype._halt = function (whyText, noRollback, b) {
  const sup = this.sup;
  const cfg = this._cfg();
  const p = this._p();
  const attempts = p.coopLoad.failures;
  const changed = b && Array.isArray(b.changed) ? b.changed : null;
  if (noRollback !== 'off') {
    const r = messages.NO_ROLLBACK_REASONS[noRollback];
    const chZh = changed ? '（变了的：' + software.describe(changed, 'zh') + '）' : '';
    const chEn = changed ? ' (changed: ' + software.describe(changed, 'en') + ')' : '';
    sup.logger.warn('没有自动回退存档：' + this._t(noRollback, messages.NO_ROLLBACK_REASONS) + chZh,
      'No automatic rollback: ' + (r ? r.en : String(noRollback)) + chEn);
  }
  sup.logger.error('自动联机加载 ' + attempts + ' 次都失败了，进入 HALTED，不再自动重启。处理好之后在面板“房主状态”页点“解除 HALTED”，或运行：node /home/steam/supervisor/cli.js halt-clear',
    'Co-op auto-load failed ' + attempts + ' times; entering HALTED, no more automatic restarts. When fixed, click "Clear HALTED" on the panel "Host status" page or run: node /home/steam/supervisor/cli.js halt-clear');
  sup.notifier.notify('coop_load_failed', { reason: whyText, attempts: attempts, halted: true, noRollback: noRollback, autoRollback: cfg.autoRollback,
    changed: changed ? software.describe(changed, cfg.lang) : null });
  sup.halt('coop_load_failed', { notify: false });
};

// SHA-256 (hex) of a readable stream, or null on any error.
function hashStream(stream) {
  return new Promise(function (resolve) {
    const h = crypto.createHash('sha256');
    let done = false;
    function finish(v) { if (!done) { done = true; resolve(v); } }
    stream.on('data', function (d) { h.update(d); });
    stream.on('end', function () { finish(h.digest('hex')); });
    stream.on('error', function () { finish(null); });
  });
}

// Hash of the main save file Saves/<save>/<save> now, or null.
function currentSaveHash(cfg, saveName) {
  let st;
  try { st = fs.createReadStream(path.join(cfg.paths.savesDir, saveName, saveName)); } catch (e) { return Promise.resolve(null); }
  return hashStream(st);
}

// Hash of <save>/<save> inside a backup archive (tar -xzOf, never unpacked to disk), or null.
function archiveSaveHash(cfg, file, saveName) {
  let child;
  try {
    child = childProcess.spawn(cfg.tarBin, ['-xzOf', file, '--', saveName + '/' + saveName], {
      stdio: ['ignore', 'pipe', 'ignore'],
      env: backupMod.tarEnv()
    });
  } catch (e) { return Promise.resolve(null); }
  const timer = setTimeout(function () { try { child.kill('SIGKILL'); } catch (e) { /* ignore */ } }, 5 * 60 * 1000);
  const exited = new Promise(function (resolve) {
    child.on('error', function () { resolve(-1); });
    child.on('close', function (code) { resolve(code); });
  });
  const hashed = hashStream(child.stdout);
  // 'close' comes after stdout has ended; on a failed start stdout may never end, so do not wait.
  return exited.then(function (code) {
    clearTimeout(timer);
    return code === 0 ? hashed : null;
  });
}

// Restores the newest daily/season-end backup of saveName made before sinceMs that passes the
// archive check and whose main save file differs from the save that just failed to load (an
// identical copy would fail the same way). Resolves {ok} or {ok:false, code}.
CoopLoadMonitor.prototype._rollback = function (saveName, sinceMs) {
  const self = this;
  const sup = this.sup;
  const cfg = this._cfg();
  const safeSave = backupMod.fileSafe(saveName);
  const cands = sup.backups.list().filter(function (b) {
    const t = Date.parse(b.createdUtc);
    return ROLLBACK_KINDS.indexOf(b.kind) >= 0 && b.save === safeSave && isFinite(t) && t < sinceMs;
  });
  let curHash = null;
  function next(i) {
    if (i >= cands.length) return Promise.resolve(null);
    const file = sup.backups.resolveId(cands[i].id);
    if (!file) return next(i + 1);
    return sup.backups.inspectArchive(file, saveName).then(function (v) {
      if (!v.ok) {
        sup.logger.warn('备份 ' + cands[i].id + ' 检查没通过（' + v.error + '），看更早的一个', 'Backup ' + cands[i].id + ' failed the check (' + v.error + '); trying an older one');
        return next(i + 1);
      }
      if (!curHash) return cands[i];
      return archiveSaveHash(cfg, file, saveName).then(function (h) {
        if (h && h === curHash) {
          sup.logger.warn('备份 ' + cands[i].id + ' 里的存档和读不出来的这份完全一样，看更早的一个',
            'Backup ' + cands[i].id + ' holds exactly the save that fails to load; trying an older one');
          return next(i + 1);
        }
        return cands[i];
      });
    });
  }
  sup.logger.warn('存档 ' + saveName + ' 每次都读不出来，开始自动回退（SUPERVISOR_AUTO_ROLLBACK=true）',
    'Save ' + saveName + ' failed to load every time; starting an automatic rollback (SUPERVISOR_AUTO_ROLLBACK=true)');
  return currentSaveHash(cfg, saveName).then(function (h) {
    curHash = h;
    return next(0);
  }).then(function (pick) {
    if (!pick) return { ok: false, code: 'no_backup' };
    // Bookkeeping and the auto_rollback notification happen as soon as the restore is
    // registered and before the game is stopped (the restart waits for notifications still
    // being sent; without ENABLE_CRASH_RESTART the whole container stops with the game).
    function onRegistered() {
      const p = self._p();
      const attempts = p.coopLoad.failures;
      const ts = new Date(sup.now()).toISOString();
      p.lastAutoRollbackUtc = ts;
      p.autoRollbacks.push({ ts: ts, id: pick.id, saveName: saveName, attempts: attempts });
      p.coopLoad = defaultCoopLoad();
      p.coopLoad.afterRollback = { id: pick.id, saveName: saveName, ts: ts };
      sup.persist.save();
      sup.logger.warn('自动回退：存档 ' + saveName + ' 将恢复为 ' + pick.id + '（恢复前会先把现在这份存档备份到 pre-restore/）。回退后的存档只再试一次，还失败就进入 HALTED',
        'Automatic rollback: save ' + saveName + ' will be restored from ' + pick.id + ' (the current save is backed up to pre-restore/ first). The restored save gets one try; if it fails too, HALTED');
      sup.notifier.notify('auto_rollback', { saveName: saveName, id: pick.id, createdUtc: pick.createdUtc, attempts: attempts, autoRollbackWindowHours: Math.round(cfg.autoRollbackWindowSec / 3600) });
    }
    return sup.requestRestore(pick.id, 'auto_rollback', { onRegistered: onRegistered }).then(function (r) {
      if (!r.ok) {
        sup.logger.error('自动回退：登记恢复失败（' + r.error + '）', 'Automatic rollback: registering the restore failed (' + r.error + ')');
        return { ok: false, code: 'restore_failed' };
      }
      sup.logger.info(r.gameStopping ? '自动回退：正在停止游戏，恢复在游戏下次启动前执行' : '自动回退：恢复在游戏下次启动前执行',
        r.gameStopping ? 'Automatic rollback: stopping the game; the restore runs before the next game start' : 'Automatic rollback: the restore runs before the next game start');
      return { ok: true, id: pick.id };
    });
  });
};

// HALTED was cleared by an admin: counting starts over, and the current process (if co-op is
// still not up) gets a fresh timeout from now.
CoopLoadMonitor.prototype.onHaltCleared = function (now) {
  this._p().coopLoad = defaultCoopLoad();
  const c = this.cur;
  if (!c.done) {
    c.failed = false;
    c.notified = false;
    c.clockMs = now;
    c.noUdpSinceMs = null;
    c.al.gaveUp = false;
  }
};

CoopLoadMonitor.prototype.status = function () {
  const cfg = this._cfg();
  const p = this._p();
  const cl = p.coopLoad;
  return {
    loaded: this.cur.done,
    failedThisProcess: this.cur.failed,
    autoloadStarted: this.cur.al.started,
    saveName: this.cur.al.saveName,
    failures: cl.failures,
    retries: cfg.coopLoadRetries,
    udpCheck: cfg.coopUdpCheck,
    udpGraceSeconds: cfg.coopUdpGraceSec,
    timeoutSeconds: cfg.coopLoadTimeoutSec,
    lastFailureUtc: cl.lastFailureUtc,
    attempts: cl.attempts.slice(-5),
    afterRollback: cl.afterRollback,
    autoRollback: cfg.autoRollback,
    autoRollbackWindowSec: cfg.autoRollbackWindowSec,
    lastAutoRollbackUtc: p.lastAutoRollbackUtc,
    rollbackInProgress: this.rollbackBusy,
    lastGoodLoadUtc: p.lastGoodLoad ? p.lastGoodLoad.ts || null : null,
    loadInProgress: p.coopLoadInProgress ? { pid: p.coopLoadInProgress.pid, saveName: p.coopLoadInProgress.saveName || null,
      startedUtc: p.coopLoadInProgress.startedUtc || null } : null
  };
};

module.exports = { CoopLoadMonitor: CoopLoadMonitor, ROLLBACK_KINDS: ROLLBACK_KINDS, autoLoadSetting: autoLoadSetting, ipcEnabledSetting: ipcEnabledSetting, saveLoadFailed: saveLoadFailed,
  goodLoadOf: goodLoadOf, GOOD_LOADS_KEPT: GOOD_LOADS_KEPT };
