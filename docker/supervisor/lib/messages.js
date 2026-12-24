'use strict';
// Notification titles and texts (zh default, en optional) and chat broadcast texts.
// Copyright (c) 2026 Puppy Stardew Server Contributors. MIT License.

const LEVELS = {
  stuck_detected: 'warn',
  recovery_succeeded: 'info',
  restart_performed: 'warn',
  halted: 'critical',
  fingerprint_repeated: 'warn',
  backup_failed: 'error',
  offsite_failed: 'error',
  disk_low: 'warn',
  coop_load_failed: 'critical',
  safe_mode_entered: 'warn',
  hung_detected: 'error',
  auto_rollback: 'critical',
  ipc_schema_mismatch: 'warn',
  watchdog_only: 'critical',
  hostguard_no_heartbeat: 'critical',
  test: 'info'
};

function v(x, dflt) {
  if (x === undefined || x === null || x === '') return dflt === undefined ? '-' : dflt;
  return String(x).slice(0, 300);
}

function fmtDate(d) {
  if (!d || typeof d !== 'object') return '-';
  return v(d.season) + ' ' + v(d.day) + ' Y' + v(d.year);
}

const HALT_REASONS = {
  restart_limit: { zh: '重启次数超过上限', en: 'restart limit exceeded' },
  l5_repeat: { zh: '同一游戏日内 HostGuard 两次请求重启（L5）', en: 'HostGuard requested a restart (L5) twice on the same game day' },
  coop_load_failed: { zh: '自动联机加载重试后仍然失败', en: 'the co-op auto-load still failed after the retries' }
};

const RESTART_REASONS = {
  hung: { zh: '游戏卡死（心跳超时）', en: 'game hung (heartbeat timeout)' },
  l5: { zh: 'HostGuard 请求重启（L5）', en: 'HostGuard requested a restart (L5)' },
  chat: { zh: '玩家在聊天里请求重启', en: 'players requested a restart in chat' },
  api: { zh: '管理员通过 API/面板重启', en: 'admin restart via API/panel' },
  restore: { zh: '恢复备份', en: 'restoring a backup' },
  coop_load: { zh: '自动联机加载失败，重启游戏再试', en: 'co-op auto-load failed; restarting the game to try again' }
};

// Why one co-op load attempt counted as failed (log lines and notifications).
const COOP_FAIL_REASONS = {
  timeout: { zh: '游戏启动后超时还没有进入联机状态', en: 'co-op was not up before the timeout' },
  autoload_gave_up: { zh: 'HostGuard 自动加载存档连续失败，已经放弃', en: 'HostGuard gave up auto-loading the save' },
  udp_not_listening: { zh: 'HostGuard 报告已进入联机，但 UDP 24642 端口一直没有在监听', en: 'HostGuard reports co-op up, but nothing listens on UDP 24642' },
  process_exited: { zh: 'HostGuard 开始加载存档后，游戏在进入联机之前就退出了（可能崩溃了）', en: 'the game exited after HostGuard started loading the save and before co-op was up (it may have crashed)' }
};

// Why no automatic rollback was made after the last failed co-op load.
const NO_ROLLBACK_REASONS = {
  off: { zh: '自动回退没有打开（SUPERVISOR_AUTO_ROLLBACK=false）', en: 'automatic rollback is off (SUPERVISOR_AUTO_ROLLBACK=false)' },
  after_rollback: { zh: '这已经是自动回退之后的存档，它也加载失败了', en: 'this is the save restored by an automatic rollback, and it failed too' },
  window: { zh: '最近已经自动回退过一次（SUPERVISOR_AUTO_ROLLBACK_WINDOW 内只回退一次）', en: 'an automatic rollback already happened recently (one per SUPERVISOR_AUTO_ROLLBACK_WINDOW)' },
  not_save_problem: { zh: '没法确定是存档本身读不出来（不是每次都由 HostGuard 报告读档失败），不回退', en: 'it is not clear that the save itself cannot be loaded (HostGuard did not report a failed load on every attempt), so no rollback' },
  no_backup: { zh: '找不到这个存档可用的每日备份或季末备份', en: 'no usable daily or season-end backup of this save was found' },
  restore_failed: { zh: '恢复备份没有成功（登记或解压失败），存档还是原来那份', en: 'restoring the backup did not work (registering or unpacking failed); the save is unchanged' },
  software_changed: { zh: '上次成功加载以后，软件变了（镜像、模组、SMAPI、HostGuard 或游戏版本）。这时读档失败更可能是软件的问题，换旧存档也没用，所以不回退。先检查最近的更新（可以用 ./update.sh 换回旧镜像，或换回旧模组）', en: 'the software changed since the last good load (image, mods, SMAPI, HostGuard or game version). The failed load is then more likely caused by the update, and an older save would not help, so no rollback. Check the recent update first (./update.sh can put the previous image back, or put the old mods back)' },
  no_baseline: { zh: '还没有记录过成功加载时的软件版本，没法确认软件没有变，所以不回退', en: 'no successful load has been recorded yet, so it cannot be told that the software is unchanged; no rollback' }
};

function reasonText(table, key, lang, extra) {
  // Codes not in the table are shown as they are (v() trims them).
  const r = table[key];
  const s = r ? r[lang] : v(key);
  if (!extra) return s;
  return lang === 'en' ? s + ' (' + v(extra) + ')' : s + '（' + v(extra) + '）';
}

const CLEAR_HINT = {
  zh: '处理完问题后，在面板“房主状态”页解除 HALTED，或在容器里运行：node /home/steam/supervisor/cli.js halt-clear',
  en: 'After fixing the problem, clear HALTED on the panel "Host status" page or run inside the container: node /home/steam/supervisor/cli.js halt-clear'
};

const T = {
  stuck_detected: function (p, l) {
    // p.restartLoop: HostGuard needed a second restart (L5) on the same game day and refused it.
    if (p.restartLoop) {
      return l === 'en'
        ? { title: 'Automatic restarts stopped for today (game day)', message: 'HostGuard needed a second restart on the same game day (state ' + v(p.state) + ', game date ' + fmtDate(p.date) + '), so the game is NOT restarted automatically again on this game day. Please check the server (panel "Host status" page or VNC).' }
        : { title: '本游戏日不再自动重启', message: '同一个游戏日里第二次需要重启游戏（状态 ' + v(p.state) + '，游戏日期 ' + fmtDate(p.date) + '），这个游戏日内不会再自动重启，需要人工处理。请在面板“房主状态”页或用 VNC 检查。' };
    }
    const facts = l === 'en'
      ? 'State ' + v(p.state) + ', reason ' + v(p.reason) + ', game date ' + fmtDate(p.date) + ', recovery level ' + v(p.level) + ', fingerprint ' + v(p.fingerprintId) + '.'
      : '状态 ' + v(p.state) + '，原因 ' + v(p.reason) + '，游戏日期 ' + fmtDate(p.date) + '，当前恢复级别 ' + v(p.level) + '，指纹 ' + v(p.fingerprintId) + '。';
    const waited = typeof p.holdMinutes === 'number' ? p.holdMinutes : null;
    // p.outcome (HostGuard's hold_timeout escalation) says how the wait ended.
    if (p.outcome === 'restart_not_done') {
      return l === 'en'
        ? { title: 'Requested restart did not happen', message: 'HostGuard asked for a game restart' + (waited !== null ? ' ' + waited + ' min ago' : '') + ', but the restart did not happen (the Supervisor may have refused it, be HALTED, or have automatic restarts off). This game process will not ask again; the host may still be stuck. Please check the server (panel "Host status" page or VNC). ' + facts }
        : { title: '请求的重启没有发生', message: 'HostGuard 请求了重启游戏' + (waited !== null ? '（已经等了 ' + waited + ' 分钟）' : '') + '，但重启没有发生（Supervisor 可能拒绝了、处于 HALTED，或关了自动重启）。这个游戏进程不会再请求重启，房主可能还卡着，需要人工处理。请在面板“房主状态”页或用 VNC 检查。' + facts };
    }
    if (p.outcome === 'restart_refused') {
      return l === 'en'
        ? { title: 'Host stuck, no automatic restart', message: 'Recovery reached L5, but HostGuard did not ask for a restart (a second restart on the same game day is not done automatically)' + (waited !== null ? ', and nobody handled it for ' + waited + ' min' : '') + '. Please check the server (panel "Host status" page or VNC). ' + facts }
        : { title: '房主卡住，没有自动重启', message: '恢复到了 L5，但 HostGuard 没有请求重启（同一个游戏日已经重启过一次，第二次不会自动重启）' + (waited !== null ? '，等了 ' + waited + ' 分钟没有人处理' : '') + '。请在面板“房主状态”页或用 VNC 检查。' + facts };
    }
    let tail = '';
    if (p.outcome === 'hold_timeout' && waited !== null) {
      tail = l === 'en' ? ' Nobody handled it for ' + waited + ' min; HostGuard ends this recovery and its automatic handling starts over.'
        : '等了 ' + waited + ' 分钟没有人处理，HostGuard 先结束这次恢复，自动处理重新开始。';
    }
    if (p.noRestart === 'restart_loop') {
      tail += l === 'en' ? ' The game was already restarted automatically once on this game day, so no automatic restart follows; please check the server.'
        : '这个游戏日已经自动重启过一次，这次不会再自动重启，需要人工处理。';
    } else if (typeof p.restartAfterMinutes === 'number' && p.restartAfterMinutes > 0) {
      tail += l === 'en' ? ' Watchdog-only mode: if nothing changes within ' + p.restartAfterMinutes + ' min, a game restart follows.'
        : '仅看门狗模式：如果 ' + p.restartAfterMinutes + ' 分钟内情况没有变化，接着会重启游戏。';
    }
    return l === 'en'
      ? { title: 'Host looks stuck', message: facts + tail }
      : { title: '房主疑似卡住', message: facts + tail };
  },
  recovery_succeeded: function (p, l) {
    return l === 'en'
      ? { title: 'Recovered', message: 'HostGuard recovered after ' + v(p.seconds) + ' s using level ' + v(p.level) + '.' }
      : { title: '已自动恢复', message: 'HostGuard 用时 ' + v(p.seconds) + ' 秒恢复，使用的级别 ' + v(p.level) + '。' };
  },
  restart_performed: function (p, l) {
    // Sent just before the game is stopped (afterwards the whole container may already be gone).
    const tail = p.fullContainer
      ? (l === 'en' ? ' The game is the main program of the container, so the whole container restarts (Docker brings it back).' : '游戏是容器的主程序，整个容器会跟着重启，由 Docker 重新拉起。')
      : '';
    return l === 'en'
      ? { title: 'Restarting the game', message: 'Reason: ' + reasonText(RESTART_REASONS, p.reason, 'en', p.detail) + '. Restarts in the last ' + v(p.windowMinutes) + ' min: ' + v(p.count) + '/' + v(p.max) + '.' + tail }
      : { title: '正在重启游戏', message: '原因：' + reasonText(RESTART_REASONS, p.reason, 'zh', p.detail) + '。最近 ' + v(p.windowMinutes) + ' 分钟内第 ' + v(p.count) + '/' + v(p.max) + ' 次。' + tail };
  },
  halted: function (p, l) {
    return l === 'en'
      ? { title: 'Supervisor HALTED: automatic restarts stopped', message: 'Reason: ' + reasonText(HALT_REASONS, p.reason, 'en') + '. The game is no longer restarted automatically. ' + CLEAR_HINT.en }
      : { title: 'Supervisor 已进入 HALTED：停止自动重启', message: '原因：' + reasonText(HALT_REASONS, p.reason, 'zh') + '。之后不会再自动重启游戏，需要人工处理。' + CLEAR_HINT.zh };
  },
  fingerprint_repeated: function (p, l) {
    return l === 'en'
      ? { title: 'Same stuck situation keeps repeating', message: 'Fingerprint ' + v(p.fingerprintId) + ' seen ' + v(p.hitsLast24h) + ' times in 24 h (state ' + v(p.state) + '). A rule in rules.json is probably missing.' }
      : { title: '同一种卡住情况反复出现', message: '指纹 ' + v(p.fingerprintId) + ' 在 24 小时内出现 ' + v(p.hitsLast24h) + ' 次（状态 ' + v(p.state) + '），可能需要在 rules.json 里补一条规则。' };
  },
  backup_failed: function (p, l) {
    if (p.op === 'restore_interrupted') {
      return l === 'en'
        ? { title: 'Interrupted restore repaired', message: 'A restore was interrupted and save ' + v(p.saveName) + ' was missing. The previous save folder was put back. ' + v(p.note, '') }
        : { title: '上次恢复备份被中断，已修复', message: '上次恢复备份中途被打断，存档 ' + v(p.saveName) + ' 的文件夹不见了，已经把原来的存档文件夹放回原处。' + v(p.note, '') };
    }
    if (p.op === 'restore') {
      return l === 'en'
        ? { title: 'Restore failed', message: 'Backup ' + v(p.id) + ' was not restored: ' + v(p.reason) + '. The current save was left unchanged.' }
        : { title: '恢复备份失败', message: '备份 ' + v(p.id) + ' 没有恢复：' + v(p.reason) + '。当前存档保持原样。' };
    }
    return l === 'en'
      ? { title: 'Backup failed', message: 'Backup of save ' + v(p.saveName) + ' (' + v(p.kind) + ') failed: ' + v(p.reason) + '.' }
      : { title: '备份失败', message: '存档 ' + v(p.saveName) + '（' + v(p.kind) + '）备份失败：' + v(p.reason) + '。' };
  },
  offsite_failed: function (p, l) {
    return l === 'en'
      ? { title: 'Offsite backup failed', message: 'Mode ' + v(p.mode) + ': ' + v(p.reason) + '. The local backup is fine.' }
      : { title: '异地备份失败', message: '方式 ' + v(p.mode) + '：' + v(p.reason) + '。本地备份不受影响。' };
  },
  disk_low: function (p, l) {
    return l === 'en'
      ? { title: 'Disk space low', message: 'Only ' + v(p.freeMb) + ' MB free on the backup disk (threshold ' + v(p.thresholdMb) + ' MB).' }
      : { title: '磁盘空间不足', message: '备份所在磁盘只剩 ' + v(p.freeMb) + ' MB（阈值 ' + v(p.thresholdMb) + ' MB）。' };
  },
  coop_load_failed: function (p, l) {
    // p.halted: the last allowed attempt failed and the Supervisor entered HALTED.
    // p.attempts: failed attempts so far; p.noRollback: code from NO_ROLLBACK_REASONS (or null).
    const tries = p.attempts ? (l === 'en' ? ' Failed attempts: ' + v(p.attempts) + '.' : '失败次数：' + v(p.attempts) + '。') : '';
    const nr = p.noRollback && p.noRollback !== 'off' ? (l === 'en' ? ' No automatic rollback: ' + reasonText(NO_ROLLBACK_REASONS, p.noRollback, 'en') + '.' : '没有自动回退：' + reasonText(NO_ROLLBACK_REASONS, p.noRollback, 'zh') + '。') : '';
    // p.changed: readable list of what changed since the last good load (software_changed).
    const ch = p.changed ? (l === 'en' ? ' Changed since the last good load: ' + v(p.changed) + '.' : '上次成功加载以后变了的：' + v(p.changed) + '。') : '';
    if (p.halted) {
      return l === 'en'
        ? { title: 'Co-op auto-load failed; Supervisor HALTED', message: v(p.reason) + '.' + tries + nr + ch + ' The game is not restarted automatically any more; players cannot join. Check the SMAPI log (data/logs) or use VNC. ' + CLEAR_HINT.en }
        : { title: '自动联机加载失败，Supervisor 已进入 HALTED', message: v(p.reason) + '。' + tries + nr + ch + '之后不会再自动重启游戏，玩家无法加入。请看 SMAPI 日志（data/logs）或用 VNC 检查。' + CLEAR_HINT.zh };
    }
    return l === 'en'
      ? { title: 'Co-op auto-load failed', message: v(p.reason) + '.' + tries + ' Players probably cannot join. Check the SMAPI log or use VNC.' }
      : { title: '自动联机加载失败', message: v(p.reason) + '。' + tries + '玩家可能无法加入，请看 SMAPI 日志或用 VNC 检查。' };
  },
  auto_rollback: function (p, l) {
    return l === 'en'
      ? { title: 'Save rolled back automatically', message: 'Save ' + v(p.saveName) + ' could not be loaded (' + v(p.attempts) + ' failed attempts), so it was rolled back to backup ' + v(p.id) + ' (made ' + v(p.createdUtc) + '). The broken save is kept as a pre-restore backup (backups/hostguard/pre-restore/). Progress after that backup is lost. If this save fails to load too, the Supervisor enters HALTED.' }
      : { title: '已自动回退存档', message: '存档 ' + v(p.saveName) + ' 读不出来（失败 ' + v(p.attempts) + ' 次），已经回退到备份 ' + v(p.id) + '（做于 ' + v(p.createdUtc) + '）。读不出来的那份存档已经另存为恢复前备份（backups/hostguard/pre-restore/）。这个备份之后的进度没有了。如果回退后的存档也加载失败，Supervisor 会进入 HALTED。' };
  },
  ipc_schema_mismatch: function (p, l) {
    return l === 'en'
      ? { title: 'HostGuard state file has an unsupported format', message: 'run/hostguard-state.json has schemaVersion ' + v(p.found, 'missing') + '; this Supervisor supports ' + v(p.supported) + '. HostGuard is treated as absent (no hang detection, no commands) until a supported file appears. HostGuard and the Supervisor probably come from different versions: rebuild the image (./update.sh).' }
      : { title: 'HostGuard 状态文件格式不支持', message: 'run/hostguard-state.json 的 schemaVersion 是 ' + v(p.found, '缺失') + '，这个 Supervisor 只支持 ' + v(p.supported) + '。在出现支持的格式之前，按没有安装 HostGuard 处理（不判断卡死、不发命令）。HostGuard 和 Supervisor 可能不是同一个版本，请重新构建镜像（./update.sh）。' };
  },
  watchdog_only: function (p, l) {
    // p.missing: names of the game APIs or reads HostGuard is missing (may be empty).
    const missing = Array.isArray(p.missing) && p.missing.length ? p.missing.join(', ') : '-';
    return l === 'en'
      ? { title: 'HostGuard is in watchdog-only mode', message: 'Reason: ' + v(p.reason) + '. Missing: ' + v(missing) + '. The autopilot and the L0–L3 automatic recovery are off (the batch-1 features: save auto-load, festivals, weddings, cutscene skipping and dialogue clicking keep running per their own switches). When the host gets stuck it only notifies (L4), waits for a while (Recovery.WatchdogL4HoldMinutes), then asks for a restart (L5). This usually means the game or SMAPI version does not match this HostGuard: check the SMAPI log and docker/versions.env.' }
      : { title: 'HostGuard 进入只看门狗模式', message: '原因：' + v(p.reason) + '。缺少：' + v(missing) + '。自动驾驶和 L0–L3 自动恢复都关了（第一批功能：自动加载存档、节日、婚礼、跳过剧情、点掉对话框，按各自的开关照常运行）。房主卡住时只发通知（L4），等一段时间（Recovery.WatchdogL4HoldMinutes）后再请求重启（L5）。通常是游戏或 SMAPI 的版本和这个 HostGuard 不配套：请看 SMAPI 日志和 docker/versions.env。' };
  },
  hostguard_no_heartbeat: function (p, l) {
    // p.minutes: minutes since the game process started; p.autoLoad: HostGuard is set to load
    // the save itself (then ServerAutoLoad is parked). Only "probably": when just HostGuard.Core
    // failed to start, the batch-1 auto-loader inside HostGuard can still load the save.
    const noLoad = p.autoLoad === false ? ''
      : (l === 'en' ? ' ServerAutoLoad is parked (and Always On Server\'s festival handling is off) while HostGuard is installed, so the save will probably not load by itself and players probably cannot join (if only HostGuard.Core failed to start, HostGuard\'s own auto-load may still load it).'
        : 'HostGuard 装好时 ServerAutoLoad 是停用的（Always On Server 的节日处理也关了），所以存档多半不会自己加载，玩家多半进不来（如果只是 HostGuard.Core 没启动，HostGuard 自带的自动加载可能还会把存档加载上）。');
    return l === 'en'
      ? { title: 'HostGuard has not reported', message: 'HostGuard.dll is installed, but HostGuard has not reported once in the ' + v(p.minutes) + ' min since the game started (pid ' + v(p.pid) + '; no run/hostguard-state.json).' + noLoad +
          ' Likely causes: HostGuard failed to load in SMAPI (a bad build or a missing dependency), HostGuard.Core failed to start, or the game hangs before its first tick. Look for HostGuard errors in the SMAPI log: data/saves/ErrorLogs/SMAPI-latest.txt. To go back to the old setup for now: set HOSTGUARD_ENABLED=false in .env and run docker compose up -d (HostGuard is renamed to Mods/.HostGuard.disabled with its config kept; ServerAutoLoad and the Always On Server festival handling come back). The Supervisor does not restart the game for this.' }
      : { title: 'HostGuard 没有上报状态', message: 'HostGuard.dll 已经装好，但游戏启动 ' + v(p.minutes) + ' 分钟了（进程 ' + v(p.pid) + '），HostGuard 还没有上报过一次状态（没有 run/hostguard-state.json）。' + noLoad +
          '可能的原因：HostGuard 在 SMAPI 里没有加载成功（比如编译出错、缺少依赖），HostGuard.Core 没有启动成功，或者游戏在第一帧之前就卡住了。请在 SMAPI 日志 data/saves/ErrorLogs/SMAPI-latest.txt 里找 HostGuard 的报错。想先换回原来的做法：在 .env 里设 HOSTGUARD_ENABLED=false，再运行 docker compose up -d（HostGuard 改名为 Mods/.HostGuard.disabled，配置保留；ServerAutoLoad 和 Always On Server 的节日处理会恢复）。Supervisor 不会因为这个自动重启游戏。' };
  },
  safe_mode_entered: function (p, l) {
    return l === 'en'
      ? { title: 'HostGuard entered safe mode', message: 'Reason: ' + v(p.reason) + '. Automatic actions are reduced until safe mode is exited.' }
      : { title: 'HostGuard 进入安全模式', message: '原因：' + v(p.reason) + '。退出安全模式前自动操作会减少。' };
  },
  hung_detected: function (p, l) {
    const tail = p.autoRestart === false
      ? (l === 'en' ? ' Automatic restart is off (SUPERVISOR_AUTO_RESTART=false).' : '自动重启已关闭（SUPERVISOR_AUTO_RESTART=false）。')
      : (l === 'en' ? ' A limited restart will follow.' : '将执行受限重启。');
    return l === 'en'
      ? { title: 'Game hung', message: 'No HostGuard heartbeat for ' + v(p.seconds) + ' s (pid ' + v(p.pid) + ').' + tail }
      : { title: '游戏卡死', message: 'HostGuard 已经 ' + v(p.seconds) + ' 秒没有心跳（进程 ' + v(p.pid) + '）。' + tail };
  },
  test: function (p, l) {
    return l === 'en'
      ? { title: 'Test notification', message: 'This is a test message from the Puppy Stardew Server supervisor.' }
      : { title: '测试通知', message: '这是 Puppy 星露谷服务器 Supervisor 发出的测试消息。' };
  }
};

function render(type, params, lang) {
  const fn = T[type];
  const l = lang === 'en' ? 'en' : 'zh';
  if (!fn) return { title: String(type), message: '' };
  return fn(params || {}, l);
}

function mergedSuffix(count, lang) {
  if (!count) return '';
  return lang === 'en'
    ? ' (' + count + ' more of this type in the last 5 minutes were merged.)'
    : '（此前 5 分钟内另有 ' + count + ' 条同类通知被合并。）';
}

// In-game chat text when a restart asked for in chat is refused (≤ 200 chars).
// code: chat_cooldown | restart_limit | halted | auto_restart_off | other
function chatRestartRefused(lang, code, waitSeconds) {
  const min = Math.max(1, Math.ceil((waitSeconds || 0) / 60));
  if (lang === 'en') {
    if (code === 'chat_cooldown') return '[Server] Restarted recently. A chat restart is possible again in about ' + min + ' min.';
    if (code === 'restart_limit') return '[Server] Too many restarts recently. Not restarting now; please try again later.';
    if (code === 'halted') return '[Server] Automatic restarts are paused until an admin checks the server. Not restarting.';
    if (code === 'auto_restart_off') return '[Server] Automatic restart is turned off on this server. Not restarting.';
    return '[Server] Cannot restart right now. Please try again later.';
  }
  if (code === 'chat_cooldown') return '【服务器】刚刚重启过，大约 ' + min + ' 分钟后才能再用聊天命令重启。';
  if (code === 'restart_limit') return '【服务器】最近重启次数太多，这次不重启，请稍后再试。';
  if (code === 'halted') return '【服务器】自动重启已暂停，需要管理员处理，这次不重启。';
  if (code === 'auto_restart_off') return '【服务器】这个服务器关闭了自动重启，这次不重启。';
  return '【服务器】现在不能重启，请稍后再试。';
}

// In-game chat text broadcast before a restart (≤ 200 chars).
function restartChat(lang, seconds) {
  return lang === 'en'
    ? '[Server] Restarting in ' + seconds + ' s to recover. Please wait and reconnect afterwards.'
    : '【服务器】' + seconds + ' 秒后自动重启以恢复运行，请稍后重新连接。';
}

module.exports = { LEVELS: LEVELS, render: render, mergedSuffix: mergedSuffix, restartChat: restartChat,
  chatRestartRefused: chatRestartRefused, HALT_REASONS: HALT_REASONS, COOP_FAIL_REASONS: COOP_FAIL_REASONS,
  NO_ROLLBACK_REASONS: NO_ROLLBACK_REASONS, reasonText: reasonText, CLEAR_HINT: CLEAR_HINT };
