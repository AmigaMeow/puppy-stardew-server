'use strict';
// Persistent Supervisor state (logs/supervisor/state.json): restart history, HALTED, L5 counts per
// game day, last backup. Written atomically so limits survive container restarts.
// Copyright (c) 2026 Puppy Stardew Server Contributors. MIT License.

const util = require('./util');
const isValidSaveName = require('./backup').isValidSaveName;

function defaults() {
  return {
    version: 1,
    halted: false,
    haltedReason: null,    // readable text (zh or en, per NOTIFY_LANG)
    haltedCode: null,      // restart_limit | l5_repeat | coop_load_failed
    haltedSince: null,
    haltClearedUtc: null,
    restarts: [],          // [{ts, reason, source, detail, pid}]
    restartsByReason: {},  // lifetime counters for metrics
    l5: {},                // gameDayKey -> count
    lastBackup: null,      // {id, kind, ts, ok, error}
    lastSuccessfulBackupUtc: null,
    frozen: null,          // {pid, startMs, since}
    lastChatRestartUtc: null, // last restart requested in chat (SUPERVISOR_CHAT_RESTART_COOLDOWN)
    restores: [],          // last restore results taken over from cli.js [{finishedUtc, ok, id, saveName, error}]
    coopLoad: defaultCoopLoad(), // failed co-op loads since the last good one (spec §8.3)
    lastAutoRollbackUtc: null,   // last automatic rollback (SUPERVISOR_AUTO_ROLLBACK_WINDOW)
    autoRollbacks: [],           // [{ts, id, saveName, attempts}]
    // Software fingerprint (lib/software.js) of the last game process whose co-op load
    // succeeded: {ts, pid, saveName, software}. The automatic rollback compares with it.
    lastGoodLoad: null,
    // The last good load per save (round 5): {<saveName>: {ts, pid, software}}, newest 10 saves.
    // The automatic rollback compares with the entry of the save that fails to load.
    goodLoads: {},
    // A co-op load HostGuard started in a game process that has not been judged yet:
    // {pid, gameStartUtc, startedUtc, saveName, loaded, loadFailures, gaveUp, errors, software,
    //  runId (container run, procs.containerRunId), exitSeen (set on shutdown when the game was gone)}.
    // Kept here so a game that exits (crashes) while loading is still counted as a failed
    // attempt when the whole container restarted with it (spec §8.3).
    coopLoadInProgress: null
  };
}

// failures: failed co-op loads (one per game process) since the last good load.
// attempts: [{ts, gameStartUtc, pid, why, saveName, saveLoadFailed}] for those failures.
// afterRollback: {id, saveName, ts} while the save restored by an automatic rollback has not
// loaded yet (one try only; a failure then means HALTED).
function defaultCoopLoad() {
  return { failures: 0, attempts: [], lastFailureUtc: null, afterRollback: null };
}

// opts.readOnly: load the file but never write it (cli.js, so it cannot overwrite what the running
// Supervisor saves at the same time).
function Persist(file, logger, opts) {
  this.file = file;
  this.logger = logger;
  this.readOnly = !!(opts && opts.readOnly);
  this.data = defaults();
  this.load();
}

Persist.prototype.load = function () {
  const raw = util.readJsonSafe(this.file, null);
  const d = defaults();
  if (raw && typeof raw === 'object') {
    Object.keys(d).forEach(function (k) { if (raw[k] !== undefined) d[k] = raw[k]; });
    if (!Array.isArray(d.restarts)) d.restarts = [];
    if (!d.restartsByReason || typeof d.restartsByReason !== 'object') d.restartsByReason = {};
    if (!d.l5 || typeof d.l5 !== 'object') d.l5 = {};
    if (!Array.isArray(d.restores)) d.restores = [];
    if (!Array.isArray(d.autoRollbacks)) d.autoRollbacks = [];
    const c = d.coopLoad;
    if (!c || typeof c !== 'object' || typeof c.failures !== 'number' || !isFinite(c.failures) || c.failures < 0 || !Array.isArray(c.attempts)) {
      d.coopLoad = defaultCoopLoad();
    } else {
      if (!c.afterRollback || typeof c.afterRollback !== 'object') c.afterRollback = null;
      if (typeof c.lastFailureUtc !== 'string') c.lastFailureUtc = null;
    }
    if (typeof d.lastAutoRollbackUtc !== 'string') d.lastAutoRollbackUtc = null;
    if (!d.lastGoodLoad || typeof d.lastGoodLoad !== 'object' || !d.lastGoodLoad.software || typeof d.lastGoodLoad.software !== 'object') d.lastGoodLoad = null;
    if (!d.goodLoads || typeof d.goodLoads !== 'object' || Array.isArray(d.goodLoads)) d.goodLoads = {};
    Object.keys(d.goodLoads).forEach(function (k) {
      const g = d.goodLoads[k];
      if (!g || typeof g !== 'object' || !g.software || typeof g.software !== 'object') delete d.goodLoads[k];
    });
    // state.json from round 4 has lastGoodLoad but no goodLoads: keep its save's baseline, or the
    // next good load of another save would overwrite lastGoodLoad and lose it (round-6 finding).
    const lg = d.lastGoodLoad;
    if (lg && Object.keys(d.goodLoads).length === 0 && isValidSaveName(lg.saveName)) {
      d.goodLoads[lg.saveName] = { ts: lg.ts, pid: lg.pid, software: lg.software };
    }
    const ip = d.coopLoadInProgress;
    if (!ip || typeof ip !== 'object' || typeof ip.pid !== 'number' || typeof ip.gameStartUtc !== 'string') d.coopLoadInProgress = null;
    d.halted = d.halted === true;
  }
  this.data = d;
  return d;
};

Persist.prototype.save = function () {
  // Keep the file small.
  if (this.readOnly) return true;
  if (this.data.restarts.length > 100) this.data.restarts = this.data.restarts.slice(-100);
  if (this.data.restores.length > 20) this.data.restores = this.data.restores.slice(-20);
  if (this.data.autoRollbacks.length > 20) this.data.autoRollbacks = this.data.autoRollbacks.slice(-20);
  if (this.data.coopLoad.attempts.length > 30) this.data.coopLoad.attempts = this.data.coopLoad.attempts.slice(-30);
  const keys = Object.keys(this.data.l5);
  if (keys.length > 20) {
    const self = this;
    keys.slice(0, keys.length - 20).forEach(function (k) { delete self.data.l5[k]; });
  }
  try {
    util.writeJsonAtomic(this.file, this.data, 0o644);
    return true;
  } catch (err) {
    if (this.logger) this.logger.error('写入 Supervisor 状态文件失败：' + err.message, 'Failed to write supervisor state file: ' + err.message);
    return false;
  }
};

module.exports = { Persist: Persist, defaults: defaults, defaultCoopLoad: defaultCoopLoad };
