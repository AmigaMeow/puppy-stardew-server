'use strict';
// Limited game restarts: rate limit (SUPERVISOR_RESTART_MAX per SUPERVISOR_RESTART_WINDOW), spacing
// with exponential backoff (SUPERVISOR_RESTART_DELAY x 2^(n-1), at most 300 s), pre-restart warning
// (chat_say + 15 s with players online, otherwise save_now up to 15 s), pre-restart backup,
// SIGTERM then SIGKILL after 10 s, HALTED handling (automatic restarts only), chat restart cooldown. History lives in logs/supervisor/state.json so
// the limits also hold across container restarts.
// Copyright (c) 2026 Puppy Stardew Server Contributors. MIT License.

const procs = require('./procs');
const messages = require('./messages');
const util = require('./util');

function RestartController(sup) {
  this.sup = sup;
  this.inProgress = false;
  this.current = null;   // {reason, source, startedMs, phase}
  this.promise = null;
}

RestartController.prototype._cfg = function () { return this.sup.cfg; };

// Restarts that count toward the limit: inside the window and after the last HALTED clear.
// opts.excludeChat: leave out restarts asked for in chat (used for the automatic HALTED decision,
// so restarts that players asked for can never push the Supervisor into HALTED).
RestartController.prototype.recentRestarts = function (now, opts) {
  const cfg = this._cfg();
  const d = this.sup.persist.data;
  const excludeChat = !!(opts && opts.excludeChat);
  const since = Math.max(now - cfg.restartWindowSec * 1000, Date.parse(d.haltClearedUtc) || 0);
  return d.restarts.filter(function (r) {
    const t = Date.parse(r.ts);
    if (excludeChat && r.reason === 'chat') return false;
    return isFinite(t) && t > since && r.counted !== false;
  });
};

// Milliseconds left of the chat restart cooldown (0 = a chat restart may run now).
RestartController.prototype.chatCooldownMs = function (now) {
  const cfg = this._cfg();
  const d = this.sup.persist.data;
  let last = Date.parse(d.lastChatRestartUtc) || 0;
  for (let i = d.restarts.length - 1; i >= 0; i--) {
    if (d.restarts[i].reason === 'chat') { last = Math.max(last, Date.parse(d.restarts[i].ts) || 0); break; }
  }
  if (!last || !cfg.chatRestartCooldownSec) return 0;
  return Math.max(0, last + cfg.chatRestartCooldownSec * 1000 - now);
};

// Minimum spacing before the next restart: none for the first one in the window, then
// delay x 2^(n-1) after the previous one, capped at restartBackoffCapSec.
RestartController.prototype.backoffMs = function (now) {
  const cfg = this._cfg();
  const recent = this.recentRestarts(now);
  if (!recent.length) return 0;
  const n = recent.length;
  const interval = Math.min(cfg.restartBackoffCapSec, cfg.restartDelaySec * Math.pow(2, n - 1)) * 1000;
  const last = Date.parse(recent[recent.length - 1].ts);
  return Math.max(0, last + interval - now);
};

// reason: hung | l5 | coop_load | chat | api | restore. opts: {source, detail, actor, skipChatCooldown}.
// Returns {ok, status, error, waitSeconds}; the restart itself runs in the background.
// Only hung, l5 and coop_load (automatic recovery) can lead to HALTED. A chat restart over the limit or
// inside its cooldown is simply refused. opts.skipChatCooldown (used for `!admin restart`,
// reason chat_admin) skips the chat cooldown only; the restart still counts toward the window
// limit and still restarts the cooldown timer, and it can never lead to HALTED either.
RestartController.prototype.request = function (reason, opts) {
  opts = opts || {};
  const sup = this.sup;
  const cfg = this._cfg();
  const now = sup.now();
  // Automatic recovery restarts: over the limit they lead to HALTED (restart_limit).
  const auto = reason === 'hung' || reason === 'l5' || reason === 'coop_load';
  if (this.inProgress) return { ok: false, status: 409, error: 'restart_in_progress' };
  if (sup.persist.data.halted && reason !== 'restore') return { ok: false, status: 409, error: 'halted' };
  if (!sup.game && reason !== 'restore') return { ok: false, status: 409, error: 'game_not_running' };
  if (reason === 'chat' && !opts.skipChatCooldown) {
    const cd = this.chatCooldownMs(now);
    if (cd > 0) return { ok: false, status: 429, error: 'chat_cooldown', waitSeconds: Math.ceil(cd / 1000) };
  }
  // A restore is a deliberate admin action: it is recorded but does not count toward the limit.
  const counted = reason !== 'restore';
  if (counted) {
    if (auto) {
      // Restarts players asked for in chat are not counted here (see recentRestarts).
      if (this.recentRestarts(now, { excludeChat: true }).length >= cfg.restartMax) {
        sup.halt('restart_limit');
        return { ok: false, status: 429, error: 'restart_limit' };
      }
    } else if (this.recentRestarts(now).length >= cfg.restartMax) {
      return { ok: false, status: 429, error: 'restart_limit' };
    }
  }
  const waitMs = counted ? this.backoffMs(now) : 0;
  const self = this;
  this.inProgress = true;
  this.current = { reason: reason, source: opts.source || reason, startedMs: now, phase: 'backoff', waitMs: waitMs };
  sup.setLifecycle('RESTART', reason);
  this.promise = this._run(reason, opts, waitMs, counted).then(function (r) {
    self.inProgress = false;
    self.current = null;
    sup.afterRestart(r);
    return r;
  }, function (err) {
    self.inProgress = false;
    self.current = null;
    sup.logger.error('重启流程出错：' + (err && err.message), 'Restart sequence error: ' + (err && err.message));
    sup.afterRestart({ ok: false, error: 'internal' });
    return { ok: false, error: 'internal' };
  });
  return { ok: true, status: 202, waitSeconds: Math.ceil(waitMs / 1000) };
};

RestartController.prototype._sleepUnless = function (ms, abortFn) {
  return new Promise(function (resolve) {
    const end = Date.now() + ms;
    function step() {
      if (abortFn && abortFn()) { resolve(false); return; }
      const left = end - Date.now();
      if (left <= 0) { resolve(true); return; }
      setTimeout(step, Math.min(250, left));
    }
    step();
  });
};

RestartController.prototype._run = function (reason, opts, waitMs, counted) {
  const self = this;
  const sup = this.sup;
  const cfg = this._cfg();
  const log = sup.logger;
  const game = sup.game;
  // A hung restart is called off only when a heartbeat newer than the one seen at request time
  // arrives from the same game process (comparing with heartbeatFresh() would loop when
  // SUPERVISOR_HEARTBEAT_TIMEOUT is shorter than the "fresh" window).
  const hbAtRequest = sup.hb.lastWallMs;
  const abortIfRecovered = reason === 'hung' ? function () {
    return !!game && sup.game === game && sup.hb.seen && sup.hb.lastWallMs > hbAtRequest;
  } : null;

  if (waitMs > 0) {
    log.info('距离上次重启太近，' + Math.ceil(waitMs / 1000) + ' 秒后再重启（退避）',
      'Last restart was recent; waiting ' + Math.ceil(waitMs / 1000) + ' s before restarting (backoff)');
  }
  return this._sleepUnless(waitMs, abortIfRecovered).then(function (waited) {
    if (!waited) return { ok: false, aborted: true, reason: reason };
    if (!game) return { ok: true, noGame: true, reason: reason };
    if (sup.freezer.isFrozen()) sup.freezer.thaw('restart');
    self.current.phase = 'warn';
    return self._warn(reason).then(function () {
      if (abortIfRecovered && abortIfRecovered()) return { ok: false, aborted: true, reason: reason };
      if (reason === 'restore') return null;
      self.current.phase = 'backup';
      return sup.backups.create('pre-restart', { noOffsite: true }).then(function () { return null; });
    }).then(function (early) {
      if (early) return early;
      self.current.phase = 'stop';
      // Record and notify BEFORE stopping the game: without ENABLE_CRASH_RESTART=true the game is
      // the container's main program, so stopping it also ends this Supervisor and nothing written
      // afterwards would survive.
      const d = sup.persist.data;
      const entry = { ts: new Date(sup.now()).toISOString(), reason: reason, source: opts.source || reason,
        detail: opts.detail ? String(opts.detail).slice(0, 200) : null, actor: opts.actor || null, pid: game.pid, counted: counted };
      d.restarts.push(entry);
      d.restartsByReason[reason] = (d.restartsByReason[reason] || 0) + 1;
      if (reason === 'chat') d.lastChatRestartUtc = entry.ts;
      // This Supervisor stops the game itself: a co-op load still running in it is not a
      // failed attempt (spec §8.3), so it must not be counted after a container restart.
      d.coopLoadInProgress = null;
      sup.persist.save();
      let notified = Promise.resolve();
      if (reason === 'restore') {
        // No restart_performed for a restore, but a notification already on its way (for example
        // auto_rollback) must get out before the game, and maybe the whole container, stops.
        notified = typeof sup.notifier.flush === 'function' ? sup.notifier.flush(cfg.restartNotifyWaitMs || 5000) : Promise.resolve();
      } else {
        const recent = self.recentRestarts(sup.now());
        notified = sup.notifier.notify('restart_performed', {
          reason: reason, detail: opts.detail, count: recent.length, max: cfg.restartMax,
          windowMinutes: Math.round(cfg.restartWindowSec / 60), fullContainer: !cfg.crashRestart
        });
      }
      // Wait for the notification, but never longer than cfg.restartNotifyWaitMs.
      return Promise.race([
        Promise.resolve(notified).then(null, function () {}),
        util.sleep(cfg.restartNotifyWaitMs || 5000)
      ]).then(function () {
        log.warn('正在停止游戏进程 ' + game.pid + '（原因：' + reason + '）' + (cfg.crashRestart ? '' : '，整个容器会跟着重启'),
          'Stopping game process ' + game.pid + ' (reason: ' + reason + ')' + (cfg.crashRestart ? '' : '; the whole container restarts with it'));
        return procs.terminate(cfg.paths.procDir, game.pid, game.startMs, cfg.killGraceSec * 1000);
      }).then(function (t) {
        if (t.result === 'failed') {
          const why = t.pid1 ? 'pid 1' : 'still running after SIGKILL';
          log.error('无法停止游戏进程（' + why + '）', 'Could not stop the game process (' + why + ')');
          return { ok: false, error: 'kill_failed', reason: reason, entry: entry };
        }
        log.info('游戏进程已停止（' + (t.result === 'kill' ? '超时后 SIGKILL' : t.result === 'term' ? 'SIGTERM' : '已经不在') + '）',
          'Game process stopped (' + t.result + ')');
        return { ok: true, reason: reason, stop: t.result, entry: entry };
      });
    });
  });
};

// Warns players or saves first. Only when HostGuard is answering (fresh heartbeat).
RestartController.prototype._warn = function (reason) {
  const sup = this.sup;
  const cfg = this._cfg();
  const log = sup.logger;
  if (!sup.hb.seen || !sup.heartbeatFresh(sup.now())) {
    log.info('HostGuard 没有响应，跳过重启前的广播/存档', 'HostGuard is not responding; skipping the pre-restart broadcast/save');
    return Promise.resolve();
  }
  const waitSec = cfg.preRestartWaitSec;
  if (sup.hb.onlineCount > 0) {
    const text = messages.restartChat(cfg.lang, Math.round(waitSec));
    return sup.sendCommand('chat_say', { text: text }, 5000).then(function (r) {
      log.info('已广播重启提示（' + (r.done && r.accepted ? '成功' : '未确认') + '），等待 ' + waitSec + ' 秒',
        'Restart warning broadcast (' + (r.done && r.accepted ? 'ok' : 'not confirmed') + '); waiting ' + waitSec + ' s');
      return util.sleep(waitSec * 1000);
    });
  }
  return sup.sendCommand('save_now', {}, waitSec * 1000).then(function (r) {
    if (r.done && r.accepted) log.info('重启前存档完成', 'Saved before restart');
    else log.warn('重启前存档没有完成（' + (r.error || 'not_accepted') + '），继续重启', 'Pre-restart save not done (' + (r.error || 'not_accepted') + '); restarting anyway');
  });
};

module.exports = { RestartController: RestartController };
