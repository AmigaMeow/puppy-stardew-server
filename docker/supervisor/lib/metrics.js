'use strict';
// Prometheus text metrics written to a file every 15 s; status-reporter.sh appends that file to
// its own /metrics output. Names follow docs/hostguard/architecture.md (spec §8.7, manager_* renamed
// supervisor_*). Fingerprint ids are never used as labels.
// Copyright (c) 2026 Puppy Stardew Server Contributors. MIT License.

const util = require('./util');
const HG_STATES = require('./hostguard').HG_STATES;

const RECOVERY_BUCKETS = [1, 3, 5, 10, 15, 30, 60, 120, 300, 600];
const COOP_BUCKETS = [15, 30, 60, 90, 120, 180, 300, 600];
const LEVELS = ['L1', 'L2', 'L3', 'L4', 'L5'];

function Histogram(buckets) {
  this.buckets = buckets;
  this.counts = buckets.map(function () { return 0; });
  this.sum = 0;
  this.count = 0;
}

Histogram.prototype.observe = function (v) {
  if (typeof v !== 'number' || !isFinite(v) || v < 0) return;
  for (let i = 0; i < this.buckets.length; i++) if (v <= this.buckets[i]) this.counts[i]++;
  this.sum += v;
  this.count++;
};

Histogram.prototype.lines = function (name) {
  const out = [];
  for (let i = 0; i < this.buckets.length; i++) out.push(name + '_bucket{le="' + this.buckets[i] + '"} ' + this.counts[i]);
  out.push(name + '_bucket{le="+Inf"} ' + this.count);
  out.push(name + '_sum ' + fmt(this.sum));
  out.push(name + '_count ' + this.count);
  return out;
};

function fmt(n) {
  if (typeof n !== 'number' || !isFinite(n)) return '0';
  return String(Math.round(n * 1000) / 1000);
}

function esc(v) {
  return String(v).replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n').slice(0, 64);
}

function normLevel(l) {
  const s = String(l || '').toUpperCase();
  return LEVELS.indexOf(s) >= 0 ? s : 'unknown';
}

function normState(s) {
  return HG_STATES.indexOf(s) >= 0 ? s : 'unknown';
}

function Metrics() {
  this.stuck = {};          // "state|level" -> count
  this.recoveryLevel = {};  // level -> count
  this.recoverySeconds = new Histogram(RECOVERY_BUCKETS);
  this.coopLoadSeconds = new Histogram(COOP_BUCKETS);
}

Metrics.prototype.stuckDetected = function (state, level) {
  const k = normState(state) + '|' + normLevel(level);
  this.stuck[k] = (this.stuck[k] || 0) + 1;
};

Metrics.prototype.recoveryLevelUsed = function (level) {
  const l = normLevel(level);
  this.recoveryLevel[l] = (this.recoveryLevel[l] || 0) + 1;
};

// snap: {hgState (string|null), fingerprints (number|null), restartsByReason {}, lastBackupMs, dayNumber, frozen,
//        udpListening (bool|null), coopLoadFailures, ipcSchemaOk, hostguardHeartbeatSeen, hostguardNoHeartbeat}
Metrics.prototype.render = function (snap) {
  const L = [];
  L.push('# HELP hostguard_state Current HostGuard state (one-hot; all 0 when no fresh heartbeat).');
  L.push('# TYPE hostguard_state gauge');
  for (let i = 0; i < HG_STATES.length; i++) {
    L.push('hostguard_state{state="' + HG_STATES[i] + '"} ' + (snap.hgState === HG_STATES[i] ? 1 : 0));
  }
  L.push('# HELP hostguard_stuck_total Stuck situations seen (from HostGuard recovery_start events).');
  L.push('# TYPE hostguard_stuck_total counter');
  const self = this;
  Object.keys(this.stuck).sort().forEach(function (k) {
    const p = k.split('|');
    L.push('hostguard_stuck_total{state="' + esc(p[0]) + '",level="' + esc(p[1]) + '"} ' + self.stuck[k]);
  });
  L.push('# HELP hostguard_recovery_seconds Time from recovery_start to a successful recovery_end.');
  L.push('# TYPE hostguard_recovery_seconds histogram');
  Array.prototype.push.apply(L, this.recoverySeconds.lines('hostguard_recovery_seconds'));
  L.push('# HELP hostguard_recovery_level_total Recovery levels used.');
  L.push('# TYPE hostguard_recovery_level_total counter');
  Object.keys(this.recoveryLevel).sort().forEach(function (l) {
    L.push('hostguard_recovery_level_total{level="' + esc(l) + '"} ' + self.recoveryLevel[l]);
  });
  L.push('# HELP hostguard_fingerprints Number of entries in the fingerprint library.');
  L.push('# TYPE hostguard_fingerprints gauge');
  L.push('hostguard_fingerprints ' + (typeof snap.fingerprints === 'number' ? snap.fingerprints : 0));
  L.push('# HELP supervisor_restarts_total Game restarts performed by the Supervisor.');
  L.push('# TYPE supervisor_restarts_total counter');
  const r = snap.restartsByReason || {};
  Object.keys(r).sort().forEach(function (k) {
    L.push('supervisor_restarts_total{reason="' + esc(k) + '"} ' + (Number(r[k]) || 0));
  });
  L.push('# HELP supervisor_backup_last_success_timestamp Unix time of the last successful backup (0 = none yet).');
  L.push('# TYPE supervisor_backup_last_success_timestamp gauge');
  L.push('supervisor_backup_last_success_timestamp ' + (snap.lastBackupMs ? Math.floor(snap.lastBackupMs / 1000) : 0));
  L.push('# HELP supervisor_coop_load_seconds Time from game process start to RUNNING (co-op loaded).');
  L.push('# TYPE supervisor_coop_load_seconds histogram');
  Array.prototype.push.apply(L, this.coopLoadSeconds.lines('supervisor_coop_load_seconds'));
  if (typeof snap.dayNumber === 'number' && isFinite(snap.dayNumber)) {
    L.push('# HELP game_day_number Total days played in the loaded save.');
    L.push('# TYPE game_day_number gauge');
    L.push('game_day_number ' + snap.dayNumber);
  }
  if (typeof snap.udpListening === 'boolean') {
    L.push('# HELP supervisor_game_udp_listening 1 when UDP 24642 is bound in the container (left out when /proc/net/udp cannot be read).');
    L.push('# TYPE supervisor_game_udp_listening gauge');
    L.push('supervisor_game_udp_listening ' + (snap.udpListening ? 1 : 0));
  }
  L.push('# HELP supervisor_coop_load_failures Failed co-op loads since the last good one (SUPERVISOR_COOP_LOAD_RETRIES).');
  L.push('# TYPE supervisor_coop_load_failures gauge');
  L.push('supervisor_coop_load_failures ' + (typeof snap.coopLoadFailures === 'number' ? snap.coopLoadFailures : 0));
  L.push('# HELP supervisor_ipc_schema_ok 0 while the HostGuard state file has an unsupported schemaVersion.');
  L.push('# TYPE supervisor_ipc_schema_ok gauge');
  L.push('supervisor_ipc_schema_ok ' + (snap.ipcSchemaOk === false ? 0 : 1));
  L.push('# HELP supervisor_hostguard_heartbeat_seen 1 once HostGuard has written a heartbeat for the current game process (0 also when HostGuard is not installed or no game runs).');
  L.push('# TYPE supervisor_hostguard_heartbeat_seen gauge');
  L.push('supervisor_hostguard_heartbeat_seen ' + (snap.hostguardHeartbeatSeen ? 1 : 0));
  L.push('# HELP supervisor_hostguard_no_heartbeat 1 while HostGuard.dll is installed but the game process has not reported for SUPERVISOR_HOSTGUARD_FIRST_HEARTBEAT_SEC (notification hostguard_no_heartbeat).');
  L.push('# TYPE supervisor_hostguard_no_heartbeat gauge');
  L.push('supervisor_hostguard_no_heartbeat ' + (snap.hostguardNoHeartbeat ? 1 : 0));
  L.push('# HELP idle_frozen 1 while the game process is frozen by the experimental idle freeze.');
  L.push('# TYPE idle_frozen gauge');
  L.push('idle_frozen ' + (snap.frozen ? 1 : 0));
  return L.join('\n') + '\n';
};

Metrics.prototype.write = function (file, snap) {
  util.writeFileAtomic(file, this.render(snap), 0o644);
};

module.exports = { Metrics: Metrics, Histogram: Histogram, RECOVERY_BUCKETS: RECOVERY_BUCKETS, COOP_BUCKETS: COOP_BUCKETS };
