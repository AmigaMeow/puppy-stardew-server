'use strict';
// Experimental idle freeze (IDLE_FREEZE=false by default). When HostGuard reports IDLE_PAUSED with
// nobody online for IDLE_FREEZE_AFTER_SECONDS: save_now, then SIGSTOP the game. While frozen, the
// rx_queue of the local UDP port 24642 (hex 6042) in /proc/net/udp and /proc/net/udp6 is read every
// 200 ms; anything waiting -> SIGCONT. POST /api/wake thaws too. After IDLE_FREEZE_MAX_HOURS the
// game is thawed for a health check (it may freeze again after another idle period). The
// Supervisor never judges HUNG while frozen and gives a fresh heartbeat timeout after a thaw.
// Copyright (c) 2026 Puppy Stardew Server Contributors. MIT License.

const procs = require('./procs');
const udp = require('./udp');

function Freezer(sup) {
  this.sup = sup;
  this.cfg = sup.cfg.idleFreeze;
  this.idleSinceMs = null;
  this.frozen = null;      // {pid, startMs, sinceMs, since}
  this.thawedAtMs = 0;
  this.busy = false;
  this.timer = null;
  this.lastThawReason = null;
}

Freezer.prototype._log = function () { return this.sup.logger; };

// On Supervisor start: a game left frozen by an earlier Supervisor run is always thawed.
Freezer.prototype.recoverOnStart = function () {
  const f = this.sup.persist.data.frozen;
  if (!f || !f.pid) return;
  const procDir = this.sup.cfg.paths.procDir;
  if (procs.signalIfSame(procDir, f.pid, f.startMs, 'SIGCONT')) {
    this._log().warn('上次 Supervisor 退出时游戏处于冻结状态，已解冻（进程 ' + f.pid + '）',
      'The game was left frozen by the previous Supervisor run; thawed it (pid ' + f.pid + ')');
  }
  this.sup.persist.data.frozen = null;
  this.sup.persist.save();
  this.thawedAtMs = this.sup.now();
};

Freezer.prototype.isFrozen = function () { return !!this.frozen; };

Freezer.prototype.tick = function (now) {
  const sup = this.sup;
  if (this.frozen) {
    const g = sup.game;
    if (!g || g.pid !== this.frozen.pid) {
      // The frozen process is gone (killed from outside / container restart path).
      this._clear('process_gone');
      return;
    }
    if (!this.cfg.enabled) { this.thaw('disabled'); return; }
    if (now - this.frozen.sinceMs >= this.cfg.maxHours * 3600 * 1000) this.thaw('max_hours');
    return;
  }
  if (!this.cfg.enabled || this.busy) { this.idleSinceMs = null; return; }
  if (this._idleNow(now)) {
    if (this.idleSinceMs === null) this.idleSinceMs = now;
    if (now - this.idleSinceMs >= this.cfg.afterSec * 1000) this.freeze();
  } else {
    this.idleSinceMs = null;
  }
};

Freezer.prototype._idleNow = function (now) {
  const sup = this.sup;
  if (!sup.game || !sup.hb.seen || !sup.heartbeatFresh(now)) return false;
  // After a thaw (health check, wake) only a heartbeat written after the thaw counts.
  if (this.thawedAtMs && sup.hb.lastWallMs <= this.thawedAtMs) return false;
  if (sup.restarter.inProgress || sup.lifecycle.state !== 'RUNNING') return false;
  return sup.hb.state === 'IDLE_PAUSED' && sup.hb.onlineCount === 0;
};

Freezer.prototype.freeze = function () {
  const self = this;
  const sup = this.sup;
  const log = this._log();
  this.busy = true;
  log.info('空闲冻结：没人在线已超过 ' + this.cfg.afterSec + ' 秒，先存档再冻结游戏进程',
    'Idle freeze: nobody online for ' + this.cfg.afterSec + ' s; saving, then freezing the game process');
  return sup.sendCommand('save_now', {}, 15000).then(function (r) {
    self.busy = false;
    if (!r.done || !r.accepted) {
      log.info('空闲冻结取消：save_now 没有成功（' + (r.error || 'not_accepted') + '）',
        'Idle freeze cancelled: save_now did not succeed (' + (r.error || 'not_accepted') + ')');
      self.idleSinceMs = null;
      return false;
    }
    const now = sup.now();
    const g = sup.game;
    if (!g || !self._idleNow(now) || !self.cfg.enabled) { self.idleSinceMs = null; return false; }
    if (udp.rxPending(sup.cfg.paths.procDir, self.cfg.udpPort) > 0) { self.idleSinceMs = null; return false; }
    if (!procs.signalIfSame(sup.cfg.paths.procDir, g.pid, g.startMs, 'SIGSTOP')) {
      log.warn('空闲冻结失败：无法向游戏进程发 SIGSTOP', 'Idle freeze failed: could not send SIGSTOP to the game');
      self.idleSinceMs = null;
      return false;
    }
    self.frozen = { pid: g.pid, startMs: g.startMs, sinceMs: now, since: new Date(now).toISOString() };
    sup.persist.data.frozen = self.frozen;
    sup.persist.save();
    self._startWatch();
    log.info('游戏进程已冻结（进程 ' + g.pid + '），有玩家连接时自动解冻', 'Game frozen (pid ' + g.pid + '); it thaws when a player connects');
    sup.onFreezeChange();
    return true;
  }, function () { self.busy = false; return false; });
};

Freezer.prototype._startWatch = function () {
  const self = this;
  this._stopWatch();
  this.timer = setInterval(function () {
    if (!self.frozen) { self._stopWatch(); return; }
    let rx = 0;
    try { rx = udp.rxPending(self.sup.cfg.paths.procDir, self.cfg.udpPort); } catch (e) { rx = 0; }
    if (rx > 0) self.thaw('udp');
  }, this.cfg.pollMs);
  if (this.timer.unref) this.timer.unref();
};

Freezer.prototype._stopWatch = function () {
  if (this.timer) clearInterval(this.timer);
  this.timer = null;
};

Freezer.prototype._clear = function (reason) {
  this._stopWatch();
  this.frozen = null;
  this.sup.persist.data.frozen = null;
  this.sup.persist.save();
  this.thawedAtMs = this.sup.now();
  this.idleSinceMs = null;
  this.lastThawReason = reason;
  this.sup.onFreezeChange();
};

// Returns true when the game was frozen.
Freezer.prototype.thaw = function (reason) {
  if (!this.frozen) return false;
  const f = this.frozen;
  const ok = procs.signalIfSame(this.sup.cfg.paths.procDir, f.pid, f.startMs, 'SIGCONT');
  const mins = Math.round((this.sup.now() - f.sinceMs) / 60000);
  this._log().info('游戏进程已解冻（原因：' + reason + '，冻结了约 ' + mins + ' 分钟）' + (ok ? '' : '，进程已不存在'),
    'Game thawed (reason: ' + reason + ', frozen about ' + mins + ' min)' + (ok ? '' : '; process no longer exists'));
  this._clear(reason);
  return true;
};

Freezer.prototype.stop = function () {
  if (this.frozen) this.thaw('supervisor_exit');
  this._stopWatch();
};

module.exports = { Freezer: Freezer };
