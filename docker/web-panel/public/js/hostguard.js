/**
 * "房主状态" (HostGuard) page.
 *
 * Talks only to /api/hostguard/* on the panel (which talks to the Supervisor server-side).
 * Every piece of text that comes from the server, HostGuard's state file, events, fingerprints,
 * backups or rules goes through hgEsc() before it is put into HTML, or is set with textContent /
 * textarea.value. Nothing here builds inline event handlers from data.
 *
 * Loaded after app.js; uses its globals: API, t, currentLang, currentPage, translations, showToast,
 * formatSize.
 */

/* global API, t, currentLang, currentPage, translations, showToast, formatSize */

// ─── i18n (Chinese first) ────────────────────────────────────────
Object.assign(translations.zh, {
  'nav.hostguard': '房主状态',
  'hg.state': 'HostGuard 状态', 'hg.since': '已持续', 'hg.online': '在线玩家', 'hg.gameDate': '游戏日期',
  'hg.recovery': '恢复级别', 'hg.heartbeat': '心跳', 'hg.details': 'HostGuard 详情',
  'hg.supervisor': '监督进程（Supervisor）', 'hg.actions': '操作', 'hg.events': '最近事件',
  'hg.fingerprints': '卡住指纹', 'hg.snapshots': '状态快照', 'hg.backups': 'HostGuard 备份',
  'hg.rules': '规则表 rules.json', 'hg.refresh': '刷新', 'hg.close': '关闭',
  'hg.btnBackup': '立即备份', 'hg.btnRestart': '重启游戏', 'hg.btnReloadRules': '重新加载规则',
  'hg.btnExitSafe': '退出安全模式', 'hg.btnClearHalt': '解除 HALTED', 'hg.btnNotifyTest': '发送测试通知',
  'hg.btnSnapshot': '保存当前快照', 'hg.btnWake': '唤醒（解冻）', 'hg.btnApply': '应用', 'hg.btnForce': '执行',
  'hg.btnSay': '发送', 'hg.btnValidate': '检查格式', 'hg.btnSaveRules': '保存并重新加载',
  'hg.restartReason': '重启原因（可不填）', 'hg.restartReasonPh': '例如：卡在节日里出不来',
  'hg.policyTitle': '临时策略（到时间自动恢复）', 'hg.festivalAttend': '节日：参加', 'hg.festivalSkip': '节日：跳过',
  'hg.eventPlay': '事件：不跳过', 'hg.eventSkipPrivate': '事件：只跳过私有事件', 'hg.minutes': '分钟',
  'hg.forceTitle': '强制执行恢复级别（会打断玩家）', 'hg.sayTitle': '以房主身份在聊天里说一句', 'hg.sayPh': '最多 200 个字',
  'hg.backupsHint': '这里是监督进程按游戏日做的备份（backups/hostguard/）。恢复会停止游戏、先备份当前存档，再解压所选备份并重新启动。',
  'hg.loading': '加载中…', 'hg.none': '无', 'hg.yes': '是', 'hg.no': '否', 'hg.unknown': '未知',
  'hg.empty': '暂无数据', 'hg.updated': '更新于 {time}', 'hg.secondsAgo': '{n} 秒前',
  'hg.fromSupervisor': '来自监督进程', 'hg.fromFiles': '直接读取文件（只读）',
  'hg.bannerFiles': '监督进程未运行或连不上（{msg}）。下面是直接读取 HostGuard 状态文件看到的内容，只能查看；需要监督进程的操作暂时不能用。',
  'hg.bannerNotInstalled': '没有检测到 HostGuard：Mods/HostGuard/HostGuard.dll 不存在。房主状态页只在装了 HostGuard 时有内容。',
  'hg.bannerDisabled': 'HostGuard 已被停用（模组在 Mods/.HostGuard.disabled 里）。',
  'hg.bannerNoState': '还没有收到 HostGuard 的状态（游戏可能还在启动，或还没写出状态文件）。',
  'hg.bannerStale': 'HostGuard 的心跳已经 {n} 秒没有更新，游戏可能卡住了或没有在运行。',
  'hg.bannerFileError': '状态文件读不了：{msg}',
  'hg.bannerHalted': '监督进程处于 HALTED：已停止自动重启。原因：{reason}。处理好问题后点“解除 HALTED”。',
  'hg.bannerSafeMode': 'HostGuard 处于安全模式。',
  'hg.bannerWatchdogOnly': 'HostGuard 只在看门：它需要的游戏接口有问题，自动驾驶和 L0–L3 自动恢复都关了（第一批功能：自动加载存档、节日、婚礼、跳过剧情、点掉对话框，按各自的开关照常运行）。卡住时只会发通知，过一段时间后重启游戏。不能用的接口：{list}。通常是游戏或 SMAPI 更新后和 HostGuard 不配套，请更新 HostGuard（./update.sh），或把游戏版本锁回去。',
  'hg.bannerNoHeartbeat': 'HostGuard 没有上报状态：HostGuard.dll 已经装好，但游戏启动 {min} 分钟了（进程 {pid}），HostGuard 还没有写过一次状态文件。{load}可能的原因：HostGuard 在 SMAPI 里没有加载成功（编译出错或缺少依赖），或者 HostGuard.Core 没有启动成功：请在 SMAPI 日志 data/saves/ErrorLogs/SMAPI-latest.txt 里找 HostGuard 的报错。想先换回原来的做法：在 .env 里设 HOSTGUARD_ENABLED=false，再运行 docker compose up -d。监督进程不会因为这个自动重启游戏。',
  'hg.bannerNoHeartbeatNoLoad': '装了 HostGuard 时 ServerAutoLoad 是停用的，所以存档多半不会自己加载，玩家多半进不来（如果只是 HostGuard.Core 没启动，HostGuard 自带的自动加载可能还会把存档加载上）。',
  'hg.bannerSchema': 'HostGuard 状态文件的格式（schemaVersion {found}）这个版本的监督进程不认识（支持 {supported}）。为了不显示错误的数据，HostGuard 的状态先不显示，监督进程也按没有 HostGuard 处理。HostGuard 和监督进程可能不是同一个版本，请重新构建镜像（./update.sh）。',
  'hg.bannerCoopFail': '自动联机加载失败 {n} 次（最多重试 {max} 次）。',
  'hg.bannerRollback': '最近一次自动回退存档：{id}（{time}）。',
  'hg.s.udp': 'UDP 24642 在监听', 'hg.s.coopLoad': '联机加载',
  'hg.coopLoaded': '已进入联机', 'hg.coopNotYet': '还没进入联机', 'hg.coopFailures': '连续失败 {n} 次 / 最多重试 {max} 次',
  'hg.udpOff': '不检查（检查已关闭）',
  'hg.bannerLoadFail': '读取房主状态失败：{msg}',
  'hg.noAdmin': '当前登录没有管理员权限，只能查看。',
  'hg.supDownNote': '监督进程没在运行，这些操作暂时不能用。',
  'hg.d.safeMode': '安全模式', 'hg.d.degraded': '降级的游戏接口', 'hg.d.policy': '节日 / 事件策略',
  'hg.d.override': '临时覆盖到期', 'hg.d.noProgress': '没有进展', 'hg.d.lastFp': '最近指纹',
  'hg.d.players': '在线名单', 'hg.d.location': '房主位置', 'hg.d.menu': '当前菜单', 'hg.d.event': '当前事件 / 节日',
  'hg.d.versions': '版本', 'hg.d.recoveryDetail': '恢复详情', 'hg.d.save': '存档',
  'hg.s.state': '状态', 'hg.s.since': '进入这个状态', 'hg.s.restarts': '最近重启', 'hg.s.halted': 'HALTED',
  'hg.s.lastBackup': '最近备份', 'hg.s.frozen': '空闲冻结（实验）', 'hg.s.source': '数据来源',
  'hg.seconds': '{n} 秒', 'hg.restartCount': '共 {n} 次（显示最近 5 次）',
  'hg.col.time': '时间', 'hg.col.level': '级别', 'hg.col.type': '类型', 'hg.col.state': '状态', 'hg.col.detail': '说明',
  'hg.col.fp': '指纹', 'hg.col.where': '菜单 / 事件 / 节日', 'hg.col.location': '地点', 'hg.col.count': '次数',
  'hg.col.lastSeen': '最近出现', 'hg.col.rule': '命中规则', 'hg.view': '查看', 'hg.download': '下载', 'hg.restore': '恢复',
  'hg.rollback': '回滚到这个版本',
  'hg.rulesMeta': '{file} · {rules} 条规则 · 版本 {version} · {size} · 修改于 {mtime}',
  'hg.rulesMissing': '规则文件不存在（HostGuard 第一次启动时会从镜像复制默认规则）。',
  'hg.rulesValid': '格式正确', 'hg.rulesInvalid': '有错误：HostGuard 不会使用这个文件，会继续用旧规则',
  'hg.rulesWarnings': '提醒', 'hg.rulesErrors': '错误',
  'hg.rulesReadOnly': '在线编辑没有打开（只读）。要改规则，请直接改文件后点“重新加载规则”；或者设置环境变量 HOSTGUARD_PANEL_RULES_EDIT=true 并重启容器来打开在线编辑。',
  'hg.rulesEditable': '可以在线编辑。保存前会检查格式，旧文件会留一份 rules.json.bak 和历史版本。',
  'hg.rulesHistory': '历史版本', 'hg.historyItem': '{time} · {size}',
  'hg.done': '{what}：已完成', 'hg.failed': '{what}：失败',
  'hg.confirmRestart': '确定要重启游戏吗？\n在线玩家会掉线。有人在线时会先在聊天里提醒并等 15 秒。',
  'hg.confirmRestore': '确定要恢复这个备份吗？\n{id}\n\n游戏会停止，先自动备份当前存档，再用这个备份替换，然后重新启动。在线玩家会掉线，备份之后的进度会丢失。',
  'hg.confirmClearHalt': '确定要解除 HALTED 吗？\n解除后监督进程会恢复自动重启。请先确认导致反复重启的问题已经处理。',
  'hg.confirmExitSafe': '确定要让 HostGuard 退出安全模式吗？',
  'hg.confirmPolicy': '确定要临时改成：{festival}、{event}，持续 {ttl} 分钟吗？',
  'hg.confirmForce': '确定要立刻执行恢复级别 {level} 吗？\n这可能打断正在玩的玩家，L5 会重启游戏。',
  'hg.confirmSaveRules': '确定要保存规则文件吗？\n保存后会通知 HostGuard 重新加载。',
  'hg.confirmRollback': '确定要把规则文件回滚到这个版本吗？\n{id}',
  'hg.badTtl': '分钟数必须是 1 到 1440 之间的整数', 'hg.emptySay': '要说的话不能是空的',
  'hg.kind.daily': '每日', 'hg.kind.season-end': '季末', 'hg.kind.manual': '手动',
  'hg.kind.pre-restore': '恢复前', 'hg.kind.pre-restart': '重启前',
});

Object.assign(translations.en, {
  'nav.hostguard': 'Host Status',
  'hg.state': 'HostGuard state', 'hg.since': 'For', 'hg.online': 'Online players', 'hg.gameDate': 'Game date',
  'hg.recovery': 'Recovery level', 'hg.heartbeat': 'Heartbeat', 'hg.details': 'HostGuard details',
  'hg.supervisor': 'Supervisor', 'hg.actions': 'Actions', 'hg.events': 'Recent events',
  'hg.fingerprints': 'Stuck fingerprints', 'hg.snapshots': 'State snapshots', 'hg.backups': 'HostGuard backups',
  'hg.rules': 'Rules (rules.json)', 'hg.refresh': 'Refresh', 'hg.close': 'Close',
  'hg.btnBackup': 'Backup now', 'hg.btnRestart': 'Restart game', 'hg.btnReloadRules': 'Reload rules',
  'hg.btnExitSafe': 'Exit safe mode', 'hg.btnClearHalt': 'Clear HALTED', 'hg.btnNotifyTest': 'Send test notification',
  'hg.btnSnapshot': 'Save snapshot', 'hg.btnWake': 'Wake (unfreeze)', 'hg.btnApply': 'Apply', 'hg.btnForce': 'Run',
  'hg.btnSay': 'Send', 'hg.btnValidate': 'Check', 'hg.btnSaveRules': 'Save and reload',
  'hg.restartReason': 'Restart reason (optional)', 'hg.restartReasonPh': 'e.g. stuck in a festival',
  'hg.policyTitle': 'Temporary policy (reverts automatically)', 'hg.festivalAttend': 'Festivals: attend', 'hg.festivalSkip': 'Festivals: skip',
  'hg.eventPlay': 'Events: do not skip', 'hg.eventSkipPrivate': 'Events: skip private only', 'hg.minutes': 'minutes',
  'hg.forceTitle': 'Force a recovery level (interrupts players)', 'hg.sayTitle': 'Say something in chat as the host', 'hg.sayPh': 'Up to 200 characters',
  'hg.backupsHint': 'Backups made by the Supervisor once per game day (backups/hostguard/). Restoring stops the game, backs up the current save, unpacks the chosen backup and starts again.',
  'hg.loading': 'Loading…', 'hg.none': 'None', 'hg.yes': 'Yes', 'hg.no': 'No', 'hg.unknown': 'Unknown',
  'hg.empty': 'No data', 'hg.updated': 'Updated {time}', 'hg.secondsAgo': '{n} s ago',
  'hg.fromSupervisor': 'From the Supervisor', 'hg.fromFiles': 'Read from files (read-only)',
  'hg.bannerFiles': 'The Supervisor is not running or not reachable ({msg}). Showing HostGuard\'s state file directly, read-only; actions that need the Supervisor are unavailable.',
  'hg.bannerNotInstalled': 'HostGuard not detected: Mods/HostGuard/HostGuard.dll does not exist.',
  'hg.bannerDisabled': 'HostGuard is disabled (the mod is in Mods/.HostGuard.disabled).',
  'hg.bannerNoState': 'No HostGuard state yet (the game may still be starting).',
  'hg.bannerStale': 'HostGuard\'s heartbeat has not changed for {n} s; the game may be hung or not running.',
  'hg.bannerFileError': 'Cannot read the state file: {msg}',
  'hg.bannerHalted': 'Supervisor is HALTED: automatic restarts stopped. Reason: {reason}. Fix the cause, then click "Clear HALTED".',
  'hg.bannerSafeMode': 'HostGuard is in safe mode.',
  'hg.bannerWatchdogOnly': 'HostGuard is in watchdog-only mode: game APIs it needs are not working, so the autopilot and the L0–L3 automatic recovery are off (the batch-1 features: save auto-load, festivals, weddings, cutscene skipping and dialogue clicking keep running per their own switches). When the game gets stuck it only notifies, and restarts the game after a while. Not working: {list}. Usually the game or SMAPI was updated and no longer matches HostGuard: update HostGuard (./update.sh) or lock the game version back.',
  'hg.bannerNoHeartbeat': 'HostGuard has not reported: HostGuard.dll is installed, but the game started {min} min ago (pid {pid}) and HostGuard has not written its state file once. {load}Likely causes: HostGuard failed to load in SMAPI (a bad build or a missing dependency), or HostGuard.Core failed to start: look for HostGuard errors in the SMAPI log data/saves/ErrorLogs/SMAPI-latest.txt. To go back to the old setup for now: set HOSTGUARD_ENABLED=false in .env and run docker compose up -d. The Supervisor does not restart the game for this.',
  'hg.bannerNoHeartbeatNoLoad': 'With HostGuard installed ServerAutoLoad is parked, so the save will probably not load by itself and players probably cannot join (if only HostGuard.Core failed to start, HostGuard\'s own auto-load may still load it). ',
  'hg.bannerSchema': 'This Supervisor does not understand the HostGuard state file format (schemaVersion {found}; supported: {supported}). HostGuard data is hidden instead of shown wrong, and the Supervisor treats HostGuard as absent. HostGuard and the Supervisor probably come from different versions: rebuild the image (./update.sh).',
  'hg.bannerCoopFail': 'Co-op auto-load failed {n} time(s) (up to {max} retries).',
  'hg.bannerRollback': 'Last automatic save rollback: {id} ({time}).',
  'hg.s.udp': 'UDP 24642 listening', 'hg.s.coopLoad': 'Co-op load',
  'hg.coopLoaded': 'co-op up', 'hg.coopNotYet': 'co-op not up yet', 'hg.coopFailures': '{n} failure(s) in a row / up to {max} retries',
  'hg.udpOff': 'not checked (check off)',
  'hg.bannerLoadFail': 'Failed to load host status: {msg}',
  'hg.noAdmin': 'This login has no admin rights; view only.',
  'hg.supDownNote': 'The Supervisor is not running; these actions are unavailable.',
  'hg.d.safeMode': 'Safe mode', 'hg.d.degraded': 'Degraded game APIs', 'hg.d.policy': 'Festival / event policy',
  'hg.d.override': 'Override expires', 'hg.d.noProgress': 'No progress for', 'hg.d.lastFp': 'Last fingerprint',
  'hg.d.players': 'Online players', 'hg.d.location': 'Host location', 'hg.d.menu': 'Current menu', 'hg.d.event': 'Event / festival',
  'hg.d.versions': 'Versions', 'hg.d.recoveryDetail': 'Recovery', 'hg.d.save': 'Save',
  'hg.s.state': 'State', 'hg.s.since': 'In this state', 'hg.s.restarts': 'Recent restarts', 'hg.s.halted': 'HALTED',
  'hg.s.lastBackup': 'Last backup', 'hg.s.frozen': 'Idle freeze (experimental)', 'hg.s.source': 'Data source',
  'hg.seconds': '{n} s', 'hg.restartCount': '{n} in total (last 5 shown)',
  'hg.col.time': 'Time', 'hg.col.level': 'Level', 'hg.col.type': 'Type', 'hg.col.state': 'State', 'hg.col.detail': 'Details',
  'hg.col.fp': 'Fingerprint', 'hg.col.where': 'Menu / event / festival', 'hg.col.location': 'Location', 'hg.col.count': 'Count',
  'hg.col.lastSeen': 'Last seen', 'hg.col.rule': 'Rule hit', 'hg.view': 'View', 'hg.download': 'Download', 'hg.restore': 'Restore',
  'hg.rollback': 'Roll back to this version',
  'hg.rulesMeta': '{file} · {rules} rules · version {version} · {size} · modified {mtime}',
  'hg.rulesMissing': 'The rules file does not exist (HostGuard copies the default rules on first start).',
  'hg.rulesValid': 'Valid', 'hg.rulesInvalid': 'Has errors: HostGuard will not use this file and keeps the old rules',
  'hg.rulesWarnings': 'Warnings', 'hg.rulesErrors': 'Errors',
  'hg.rulesReadOnly': 'Online editing is off (read-only). Edit the file directly, then click "Reload rules"; or set HOSTGUARD_PANEL_RULES_EDIT=true and restart the container.',
  'hg.rulesEditable': 'Online editing is on. Saving checks the format first and keeps rules.json.bak plus a history copy.',
  'hg.rulesHistory': 'History', 'hg.historyItem': '{time} · {size}',
  'hg.done': '{what}: done', 'hg.failed': '{what}: failed',
  'hg.confirmRestart': 'Restart the game?\nOnline players will be disconnected. If someone is online they get a chat warning and 15 seconds first.',
  'hg.confirmRestore': 'Restore this backup?\n{id}\n\nThe game stops, the current save is backed up, this backup replaces it and the game starts again. Players are disconnected and progress after the backup is lost.',
  'hg.confirmClearHalt': 'Clear HALTED?\nThe Supervisor will restart the game automatically again. Make sure the cause of the repeated restarts is fixed first.',
  'hg.confirmExitSafe': 'Make HostGuard leave safe mode?',
  'hg.confirmPolicy': 'Temporarily switch to {festival}, {event} for {ttl} minutes?',
  'hg.confirmForce': 'Run recovery level {level} now?\nThis may interrupt players; L5 restarts the game.',
  'hg.confirmSaveRules': 'Save the rules file?\nHostGuard will be told to reload it.',
  'hg.confirmRollback': 'Roll the rules file back to this version?\n{id}',
  'hg.badTtl': 'Minutes must be a whole number from 1 to 1440', 'hg.emptySay': 'The message cannot be empty',
  'hg.kind.daily': 'Daily', 'hg.kind.season-end': 'Season end', 'hg.kind.manual': 'Manual',
  'hg.kind.pre-restore': 'Before restore', 'hg.kind.pre-restart': 'Before restart',
});

const HG_LABELS = {
  zh: {
    state: {
      BOOT: '启动中', TITLE: '标题画面', LOADING: '加载中', IDLE_PAUSED: '没人在线（已暂停）', ACTIVE: '正常运行',
      WAIT_SLEEP: '等待睡觉', DAY_TRANSITION: '换日中', IN_MENU: '菜单中', IN_EVENT: '过场中', IN_FESTIVAL: '节日中',
      IN_MINIGAME: '小游戏中', STUCK: '卡住了', RECOVERING: '正在恢复', SAFE_MODE: '安全模式',
    },
    sup: {
      INIT: '初始化', STARTING_GAME: '正在启动游戏', WAIT_TITLE: '等待标题画面', COOP_LOAD: '正在加载联机存档',
      RUNNING: '运行中', HUNG: '游戏卡死', RESTART: '正在重启', HALTED: '已停止自动重启', FROZEN: '已冻结（实验）',
    },
    event: {
      state_change: '状态变化', autopilot_action: '自动处理', escalate: '升级恢复', recovery_start: '开始恢复',
      recovery_end: '恢复结束', fingerprint_new: '新的卡住指纹', fingerprint_repeated: '同一指纹反复出现', rule_hit: '命中规则',
      safe_mode_enter: '进入安全模式', safe_mode_exit: '退出安全模式', command_received: '收到命令', chat_command: '聊天命令',
      error: '错误', saved: '已存档', day_started: '新的一天', save_loaded: '存档已加载', restart_requested: '请求重启',
      festival_start: '节日开始', festival_end: '节日结束', autoload: '自动加载',
    },
    season: { spring: '春', summer: '夏', fall: '秋', winter: '冬' },
    halt: { restart_limit: '重启次数超过上限', l5_repeat: '同一游戏日内两次请求重启（L5）', coop_load_failed: '自动联机加载重试后仍然失败' },
    restartReason: { hung: '游戏卡死（心跳超时）', l5: 'HostGuard 请求重启（L5）', api: '管理员通过面板/API 重启', restore: '恢复备份', coop_load: '自动联机加载失败，重启再试', chat: '玩家在聊天里请求重启' },
    festival: { attend: '节日：参加', skip: '节日：跳过' },
    eventPolicy: { play: '事件：不跳过', skip_private_only: '事件：只跳过私有事件' },
    level: { debug: '调试', info: '信息', warn: '警告', error: '错误', critical: '严重' },
  },
  en: {
    state: {
      BOOT: 'Booting', TITLE: 'Title screen', LOADING: 'Loading', IDLE_PAUSED: 'Idle (paused)', ACTIVE: 'Running',
      WAIT_SLEEP: 'Waiting for sleep', DAY_TRANSITION: 'Day transition', IN_MENU: 'In a menu', IN_EVENT: 'In a cutscene',
      IN_FESTIVAL: 'At a festival', IN_MINIGAME: 'In a minigame', STUCK: 'Stuck', RECOVERING: 'Recovering', SAFE_MODE: 'Safe mode',
    },
    sup: {
      INIT: 'Starting', STARTING_GAME: 'Starting game', WAIT_TITLE: 'Waiting for title', COOP_LOAD: 'Loading co-op save',
      RUNNING: 'Running', HUNG: 'Game hung', RESTART: 'Restarting', HALTED: 'Halted', FROZEN: 'Frozen (experimental)',
    },
    event: {},
    season: { spring: 'Spring', summer: 'Summer', fall: 'Fall', winter: 'Winter' },
    halt: { restart_limit: 'restart limit exceeded', l5_repeat: 'two L5 restart requests on the same game day', coop_load_failed: 'co-op auto-load still failed after the retries' },
    restartReason: { hung: 'game hung (heartbeat timeout)', l5: 'HostGuard requested a restart (L5)', api: 'admin restart (panel/API)', restore: 'restoring a backup', coop_load: 'co-op auto-load failed; retrying', chat: 'players asked in chat' },
    festival: { attend: 'festivals: attend', skip: 'festivals: skip' },
    eventPolicy: { play: 'events: do not skip', skip_private_only: 'events: skip private only' },
    level: {},
  },
};

const HG_STATE_TONE = {
  ACTIVE: 'ok', IDLE_PAUSED: 'ok', WAIT_SLEEP: 'ok', DAY_TRANSITION: 'ok', TITLE: 'info', BOOT: 'info', LOADING: 'info',
  IN_MENU: 'info', IN_EVENT: 'info', IN_FESTIVAL: 'info', IN_MINIGAME: 'info',
  STUCK: 'error', RECOVERING: 'warn', SAFE_MODE: 'warn',
};

// ─── State ───────────────────────────────────────────────────────
const hg = {
  status: null,
  statusError: null,
  skewMs: 0,
  fingerprints: null,
  backups: null,
  snapshots: null,
  rules: null,
  rulesCheck: null,
  timer: null,
  overviewBusy: false,
};

// ─── Helpers ─────────────────────────────────────────────────────
function hgEsc(value) {
  if (value === null || value === undefined) return '';
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
    .replace(/`/g, '&#96;');
}

function hgTf(key, params) {
  let text = t(key);
  Object.keys(params || {}).forEach(function(k) {
    text = text.split('{' + k + '}').join(String(params[k]));
  });
  return text;
}

function hgLabels() {
  return HG_LABELS[currentLang] || HG_LABELS.zh;
}

function hgLabel(group, code) {
  if (code === null || code === undefined || code === '') return t('hg.unknown');
  const table = hgLabels()[group] || {};
  const zh = HG_LABELS.zh[group] || {};
  return table[code] || (currentLang === 'en' ? String(code) : (zh[code] || String(code)));
}

function hgLocale() {
  return currentLang === 'zh' ? 'zh-CN' : 'en-US';
}

function hgTime(iso) {
  if (!iso || typeof iso !== 'string') return '--';
  const ms = Date.parse(iso);
  if (isNaN(ms)) return String(iso);
  return new Date(ms).toLocaleString(hgLocale());
}

function hgNow() {
  return Date.now() + hg.skewMs;
}

function hgDuration(seconds) {
  if (typeof seconds !== 'number' || !isFinite(seconds) || seconds < 0) return '--';
  const s = Math.floor(seconds);
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  if (currentLang === 'zh') {
    if (d > 0) return d + ' 天 ' + h + ' 小时';
    if (h > 0) return h + ' 小时 ' + m + ' 分';
    if (m > 0) return m + ' 分 ' + sec + ' 秒';
    return sec + ' 秒';
  }
  if (d > 0) return d + 'd ' + h + 'h';
  if (h > 0) return h + 'h ' + m + 'm';
  if (m > 0) return m + 'm ' + sec + 's';
  return sec + 's';
}

function hgSinceSeconds(iso) {
  if (!iso || typeof iso !== 'string') return null;
  const ms = Date.parse(iso);
  if (isNaN(ms)) return null;
  return Math.max(0, (hgNow() - ms) / 1000);
}

function hgGameTime(time) {
  if (typeof time !== 'number' || !isFinite(time)) return '';
  const h = Math.floor(time / 100);
  const m = time % 100;
  return h + ':' + (m < 10 ? '0' : '') + m;
}

function hgGameDate(date) {
  if (!date || typeof date !== 'object') return '--';
  const season = hgLabel('season', date.season);
  const time = hgGameTime(date.time);
  if (currentLang === 'zh') {
    return '第 ' + (date.year === undefined ? '?' : date.year) + ' 年 ' + season + ' ' + (date.day === undefined ? '?' : date.day) + ' 日' + (time ? ' ' + time : '');
  }
  return 'Y' + (date.year === undefined ? '?' : date.year) + ' ' + season + ' ' + (date.day === undefined ? '?' : date.day) + (time ? ', ' + time : '');
}

function hgKind(kind) {
  if (!kind) return '';
  const key = 'hg.kind.' + kind;
  const text = t(key);
  return text === key ? String(kind) : text;
}

function hgBackupGameDate(value) {
  if (!value) return '';
  if (typeof value === 'object') return hgGameDate(value);
  return String(value);
}

function hgDetail(label, valueHtml, wide) {
  return '<div class="detail-item' + (wide ? ' detail-item-wide' : '') + '">' +
    '<div class="detail-label">' + hgEsc(label) + '</div>' +
    '<div class="detail-value hg-detail-value">' + valueHtml + '</div></div>';
}

function hgTone(tone, textHtml) {
  return '<span class="hg-tone hg-tone-' + hgEsc(tone) + '">' + textHtml + '</span>';
}

function hgCompactJson(value, max) {
  if (value === null || value === undefined) return '';
  let text;
  try { text = typeof value === 'string' ? value : JSON.stringify(value); } catch (e) { text = String(value); }
  if (text.length > (max || 200)) text = text.slice(0, max || 200) + '…';
  return text;
}

function hgSetHtml(id, html) {
  const el = document.getElementById(id);
  if (el) el.innerHTML = html;
}

function hgSetText(id, text) {
  const el = document.getElementById(id);
  if (el) el.textContent = text;
}

/** Fetch JSON and keep the HTTP status (API.post/get drop it). */
async function hgRequest(method, url, body) {
  const options = { method: method };
  if (body !== undefined) options.body = JSON.stringify(body);
  let resp;
  try {
    resp = await API.fetch(url, options);
  } catch (e) {
    return { ok: false, status: 0, data: { error: currentLang === 'zh' ? '连不上面板' : 'Cannot reach the panel' } };
  }
  if (!resp) return { ok: false, status: 401, data: null };
  let data = null;
  try { data = await resp.json(); } catch (e) { data = null; }
  return { ok: resp.ok, status: resp.status, data: data };
}

function hgErrorText(r) {
  if (r && r.data && typeof r.data.error === 'string') return r.data.error;
  return 'HTTP ' + (r ? r.status : '?');
}

// ─── Page lifecycle ──────────────────────────────────────────────
function hgEnterPage() {
  hgLoadOverview();
  hgLoadFingerprints();
  hgLoadSnapshots();
  hgLoadBackups();
  hgLoadRules();
  if (!hg.timer) {
    hg.timer = setInterval(function() {
      if (currentPage === 'hostguard' && !document.hidden) hgLoadOverview();
    }, 5000);
  }
}

function hgRerender() {
  hgRenderStatus();
  hgRenderFingerprints();
  hgRenderSnapshots();
  hgRenderBackups();
  hgRenderRules();
}

async function hgLoadOverview() {
  if (hg.overviewBusy) return;
  hg.overviewBusy = true;
  try {
    const r = await hgRequest('GET', '/api/hostguard/overview?events=20');
    if (r.ok && r.data) {
      hg.status = r.data;
      hg.statusError = null;
      const serverMs = Date.parse(r.data.serverTime);
      hg.skewMs = isNaN(serverMs) ? 0 : serverMs - Date.now();
    } else {
      hg.statusError = hgErrorText(r);
    }
  } finally {
    hg.overviewBusy = false;
  }
  hgRenderStatus();
}

// ─── Status rendering ────────────────────────────────────────────
function hgRenderStatus() {
  const st = hg.status;
  hgRenderBanners();
  if (!st) {
    ['hg-state', 'hg-since', 'hg-online', 'hg-date', 'hg-recovery', 'hg-heartbeat'].forEach(function(id) { hgSetText(id, '--'); });
    hgSetHtml('hg-details', '<div class="empty-state">' + hgEsc(t('hg.loading')) + '</div>');
    hgSetHtml('hg-supervisor', '');
    hgSetHtml('hg-events', '');
    hgApplyPermissions();
    return;
  }
  const g = st.hostguard && typeof st.hostguard === 'object' ? st.hostguard : null;

  const stateEl = document.getElementById('hg-state');
  if (stateEl) {
    stateEl.textContent = g ? hgLabel('state', g.state) : '--';
    stateEl.className = 'stat-value hg-tone-' + (g ? (HG_STATE_TONE[g.state] || 'info') : 'muted');
    stateEl.title = g && g.state ? String(g.state) : '';
  }
  const sinceS = g ? hgSinceSeconds(g.since) : null;
  hgSetText('hg-since', sinceS === null ? '--' : hgDuration(sinceS));
  hgSetText('hg-online', g && typeof g.onlineCount === 'number' ? String(g.onlineCount) : '--');
  hgSetText('hg-date', g && g.date ? hgGameDate(g.date) : (g ? '--' : '--'));
  const rec = g && g.recovery && typeof g.recovery === 'object' ? g.recovery : null;
  hgSetText('hg-recovery', rec ? String(rec.level || '?') : (g ? t('hg.none') : '--'));
  const hb = typeof st.heartbeatAgeSeconds === 'number' ? st.heartbeatAgeSeconds : null;
  const hbEl = document.getElementById('hg-heartbeat');
  if (hbEl) {
    hbEl.textContent = hb === null ? '--' : hgTf('hg.secondsAgo', { n: hb });
    hbEl.className = 'stat-value hg-tone-' + (hb === null ? 'muted' : (hb > 60 ? 'error' : (hb > 10 ? 'warn' : 'ok')));
  }
  hgSetText('hg-updated', hgTf('hg.updated', { time: new Date().toLocaleTimeString(hgLocale()) }));

  // HostGuard details
  if (!g) {
    hgSetHtml('hg-details', '<div class="empty-state">' + hgEsc(t('hg.empty')) + '</div>');
  } else {
    const snap = g.snapshot && typeof g.snapshot === 'object' ? g.snapshot : {};
    const pol = g.policy && typeof g.policy === 'object' ? g.policy : {};
    const ver = g.versions && typeof g.versions === 'object' ? g.versions : {};
    const degraded = Array.isArray(g.degraded) ? g.degraded : [];
    const players = Array.isArray(g.onlinePlayers) ? g.onlinePlayers : [];
    let html = '';
    html += hgDetail(t('hg.d.safeMode'), g.safeMode ? hgTone('warn', hgEsc(t('hg.yes'))) : hgEsc(t('hg.no')));
    html += hgDetail(t('hg.d.degraded'), degraded.length
      ? hgTone('warn', degraded.map(hgEsc).join('、'))
      : hgEsc(t('hg.none')));
    html += hgDetail(t('hg.d.policy'), hgEsc(hgLabel('festival', pol.festivalPolicy) + ' / ' + hgLabel('eventPolicy', pol.eventPolicy)));
    html += hgDetail(t('hg.d.override'), pol.overrideExpiresUtc ? hgEsc(hgTime(pol.overrideExpiresUtc)) : hgEsc(t('hg.none')));
    html += hgDetail(t('hg.d.noProgress'), typeof g.noProgressSeconds === 'number' ? hgEsc(hgTf('hg.seconds', { n: g.noProgressSeconds })) : '--');
    html += hgDetail(t('hg.d.lastFp'), g.lastFingerprintId ? '<code>' + hgEsc(g.lastFingerprintId) + '</code>' : hgEsc(t('hg.none')));
    html += hgDetail(t('hg.d.recoveryDetail'), rec
      ? hgEsc(String(rec.level || '?') + ' · ' + hgTime(rec.startedUtc) + (rec.fingerprintId ? ' · ' + rec.fingerprintId : ''))
      : hgEsc(t('hg.none')));
    html += hgDetail(t('hg.d.location'), snap.location
      ? hgEsc(snap.location + (typeof snap.tileX === 'number' ? ' (' + snap.tileX + ', ' + snap.tileY + ')' : '') + (snap.inBed ? (currentLang === 'zh' ? ' · 在床上' : ' · in bed') : ''))
      : '--');
    html += hgDetail(t('hg.d.menu'), snap.menuType ? hgEsc(snap.menuType) : hgEsc(t('hg.none')));
    const where = [snap.eventId ? 'event ' + snap.eventId : '', snap.festivalId ? 'festival ' + snap.festivalId : '', snap.minigame ? 'minigame ' + snap.minigame : '']
      .filter(Boolean).join(' · ');
    html += hgDetail(t('hg.d.event'), where ? hgEsc(where) : hgEsc(t('hg.none')));
    html += hgDetail(t('hg.d.save'), snap.saveName ? hgEsc(snap.saveName) : '--');
    html += hgDetail(t('hg.d.versions'), hgEsc(['game ' + (ver.game || '?'), 'SMAPI ' + (ver.smapi || '?'), 'HostGuard ' + (ver.hostguard || '?'), 'rules ' + (ver.rules === undefined || ver.rules === null ? '?' : ver.rules)].join(' · ')));
    html += hgDetail(t('hg.d.players'), players.length ? hgEsc(players.join('、')) : hgEsc(t('hg.none')), true);
    hgSetHtml('hg-details', html);
  }

  hgRenderSupervisor();
  hgRenderEvents();
  hgApplyPermissions();
}

function hgRenderBanners() {
  const st = hg.status;
  const items = [];
  if (hg.statusError) items.push(['error', hgTf('hg.bannerLoadFail', { msg: hg.statusError })]);
  if (st) {
    const sup = st.supervisor || {};
    const g = st.hostguard;
    const noHb = st.hostguardNoHeartbeat && typeof st.hostguardNoHeartbeat === 'object' ? st.hostguardNoHeartbeat : null;
    if (noHb) {
      items.push(['error', hgTf('hg.bannerNoHeartbeat', {
        min: typeof noHb.seconds === 'number' ? Math.max(1, Math.floor(noHb.seconds / 60)) : '?',
        pid: typeof noHb.pid === 'number' ? noHb.pid : '?',
        // HOSTGUARD_AUTOLOAD=false (supervisor.hostguardAutoLoad false): ServerAutoLoad stays on,
        // so the "save will probably not load" sentence would be wrong. Unknown: keep it.
        load: sup.hostguardAutoLoad === false ? '' : t('hg.bannerNoHeartbeatNoLoad'),
      })]);
    }
    if (st.watchdogOnly === true) {
      const wdList = Array.isArray(st.degraded) && st.degraded.length ? st.degraded.join(currentLang === 'zh' ? '、' : ', ') : t('hg.unknown');
      items.push(['error', hgTf('hg.bannerWatchdogOnly', { list: wdList })]);
    }
    if (st.source === 'files') items.push(['warn', hgTf('hg.bannerFiles', { msg: sup.message || t('hg.unknown') })]);
    if (sup.halted) items.push(['error', hgTf('hg.bannerHalted', { reason: hgLabel('halt', sup.haltedCode || sup.haltedReason) })]);
    if (st.install && !st.install.dll && st.install.disabled) items.push(['info', t('hg.bannerDisabled')]);
    else if (!st.detected) items.push(['info', t('hg.bannerNotInstalled')]);
    else if (!g && !noHb) items.push(['info', t('hg.bannerNoState')]);
    if (st.hostguardFileError) items.push(['warn', hgTf('hg.bannerFileError', { msg: st.hostguardFileError })]);
    if (g && typeof st.heartbeatAgeSeconds === 'number' && st.heartbeatAgeSeconds > 60) {
      items.push(['warn', hgTf('hg.bannerStale', { n: st.heartbeatAgeSeconds })]);
    }
    if (g && g.safeMode) items.push(['warn', t('hg.bannerSafeMode')]);
    const sch = sup.ipcSchema;
    if (sch && sch.ok === false) {
      items.push(['error', hgTf('hg.bannerSchema', {
        found: sch.found === null || sch.found === undefined ? '-' : sch.found,
        supported: Array.isArray(sch.supported) ? sch.supported.join(', ') : '?',
      })]);
    }
    const cl = sup.coopLoad;
    if (cl && typeof cl.failures === 'number' && cl.failures > 0 && !sup.halted) {
      items.push(['warn', hgTf('hg.bannerCoopFail', { n: cl.failures, max: typeof cl.retries === 'number' ? cl.retries : '?' })]);
    }
    if (cl && cl.afterRollback && typeof cl.afterRollback === 'object') {
      items.push(['warn', hgTf('hg.bannerRollback', { id: cl.afterRollback.id || '?', time: hgTime(cl.afterRollback.ts) })]);
    }
  }
  hgSetHtml('hg-banners', items.map(function(it) {
    return '<div class="hg-banner hg-banner-' + hgEsc(it[0]) + '">' + hgEsc(it[1]) + '</div>';
  }).join(''));
}

function hgRenderSupervisor() {
  const st = hg.status;
  if (!st) return;
  const sup = st.supervisor || {};
  let html = '';
  html += hgDetail(t('hg.s.source'), hgEsc(st.source === 'supervisor' ? t('hg.fromSupervisor') : t('hg.fromFiles')));
  const supState = sup.state ? hgLabel('sup', sup.state) : t('hg.unknown');
  const tone = sup.state === 'RUNNING' ? 'ok' : (sup.state === 'HALTED' || sup.state === 'HUNG' ? 'error' : (sup.state ? 'info' : 'muted'));
  html += hgDetail(t('hg.s.state'), hgTone(tone, hgEsc(supState)) + (sup.state ? ' <code>' + hgEsc(sup.state) + '</code>' : ''));
  const sinceS = hgSinceSeconds(sup.since);
  html += hgDetail(t('hg.s.since'), sinceS === null ? '--' : hgEsc(hgDuration(sinceS)));
  html += hgDetail(t('hg.s.halted'), sup.halted
    ? hgTone('error', hgEsc(t('hg.yes') + ' · ' + hgLabel('halt', sup.haltedCode || sup.haltedReason) + (sup.haltedSince ? ' · ' + hgTime(sup.haltedSince) : '')))
    : hgEsc(sup.halted === false ? t('hg.no') : t('hg.unknown')));
  const lb = sup.lastBackup;
  let lbText = '--';
  if (lb && typeof lb === 'object') {
    const when = lb.ts || lb.createdUtc || lb.finishedUtc;
    lbText = hgEsc([when ? hgTime(when) : '', hgKind(lb.kind), lb.id || lb.file || ''].filter(Boolean).join(' · '));
    if (lb.ok === false) lbText = hgTone('error', lbText + hgEsc(lb.error ? ' · ' + lb.error : ''));
  } else if (typeof lb === 'string') {
    lbText = hgEsc(hgTime(lb));
  }
  html += hgDetail(t('hg.s.lastBackup'), lbText);
  html += hgDetail(t('hg.s.frozen'), hgEsc(sup.frozen ? t('hg.yes') : (sup.frozen === false ? t('hg.no') : '--')));
  const cl = sup.coopLoad && typeof sup.coopLoad === 'object' ? sup.coopLoad : null;
  if (cl) {
    const clText = (cl.loaded ? t('hg.coopLoaded') : t('hg.coopNotYet')) +
      (typeof cl.failures === 'number' && cl.failures > 0 ? ' · ' + hgTf('hg.coopFailures', { n: cl.failures, max: cl.retries }) : '');
    html += hgDetail(t('hg.s.coopLoad'), cl.failures > 0 ? hgTone('warn', hgEsc(clText)) : hgEsc(clText));
  }
  if (cl && cl.udpCheck === false) html += hgDetail(t('hg.s.udp'), hgEsc(t('hg.udpOff')));
  else if (typeof sup.udpListening === 'boolean') {
    html += hgDetail(t('hg.s.udp'), sup.udpListening ? hgEsc(t('hg.yes')) : hgTone('warn', hgEsc(t('hg.no'))));
  }
  const restarts = Array.isArray(sup.restarts) ? sup.restarts : [];
  let rHtml = hgEsc(t('hg.none'));
  if (restarts.length) {
    rHtml = '<div class="hg-small">' + hgEsc(hgTf('hg.restartCount', { n: restarts.length })) + '</div><ul class="hg-list">' +
      restarts.slice(-5).reverse().map(function(r) {
        if (!r || typeof r !== 'object') return '<li>' + hgEsc(hgCompactJson(r, 120)) + '</li>';
        return '<li>' + hgEsc(hgTime(r.ts || r.time || r.utc) + ' · ' + hgLabel('restartReason', r.reason) + (r.detail ? ' · ' + hgCompactJson(r.detail, 120) : '')) + '</li>';
      }).join('') + '</ul>';
  }
  html += hgDetail(t('hg.s.restarts'), rHtml, true);
  hgSetHtml('hg-supervisor', html);
}

function hgRenderEvents() {
  const st = hg.status;
  if (!st) return;
  const events = Array.isArray(st.events) ? st.events : [];
  hgSetText('hg-events-source', st.eventsSource === 'files' ? t('hg.fromFiles') : (st.eventsSource ? t('hg.fromSupervisor') : ''));
  if (!events.length) {
    hgSetHtml('hg-events', '<div class="empty-state">' + hgEsc(t('hg.empty')) + '</div>');
    return;
  }
  const rows = events.map(function(ev) {
    if (!ev || typeof ev !== 'object') return '';
    const parts = [];
    if (ev.from || ev.to) parts.push((ev.from || '?') + ' → ' + (ev.to || '?'));
    if (ev.rule) parts.push((currentLang === 'zh' ? '规则 ' : 'rule ') + ev.rule);
    if (ev.action) parts.push((currentLang === 'zh' ? '动作 ' : 'action ') + (typeof ev.action === 'string' ? ev.action : hgCompactJson(ev.action, 80)));
    if (ev.fingerprintId) parts.push((currentLang === 'zh' ? '指纹 ' : 'fp ') + ev.fingerprintId);
    if (ev.detail !== undefined && ev.detail !== null) parts.push(hgCompactJson(ev.detail, 200));
    const lvl = typeof ev.level === 'string' ? ev.level : '';
    const tone = lvl === 'critical' || lvl === 'error' ? 'error' : (lvl === 'warn' ? 'warn' : 'muted');
    return '<tr>' +
      '<td class="hg-nowrap">' + hgEsc(hgTime(ev.ts)) + '</td>' +
      '<td>' + hgTone(tone, hgEsc(hgLabel('level', lvl))) + '</td>' +
      '<td title="' + hgEsc(ev.type) + '">' + hgEsc(hgLabel('event', ev.type)) + '</td>' +
      '<td>' + hgEsc(ev.state ? hgLabel('state', ev.state) : '') + '</td>' +
      '<td class="hg-break">' + hgEsc(parts.join(' · ')) + '</td>' +
      '</tr>';
  }).join('');
  hgSetHtml('hg-events', '<table class="hg-table"><thead><tr>' +
    '<th>' + hgEsc(t('hg.col.time')) + '</th><th>' + hgEsc(t('hg.col.level')) + '</th><th>' + hgEsc(t('hg.col.type')) + '</th>' +
    '<th>' + hgEsc(t('hg.col.state')) + '</th><th>' + hgEsc(t('hg.col.detail')) + '</th></tr></thead><tbody>' + rows + '</tbody></table>');
}

/** Disable buttons the current login or the current Supervisor state cannot use. */
function hgApplyPermissions() {
  const st = hg.status;
  const perms = st && st.permissions ? st.permissions : { admin: false, rulesEdit: false };
  const supRunning = !!(st && st.source === 'supervisor');
  document.querySelectorAll('#page-hostguard .hg-admin').forEach(function(btn) {
    const isRulesSave = btn.classList.contains('hg-rules-edit');
    let enabled = !!perms.admin;
    if (isRulesSave) enabled = enabled && !!(hg.rules && hg.rules.editable);
    else enabled = enabled && supRunning;
    btn.disabled = !enabled;
  });
  document.querySelectorAll('#page-hostguard .hg-rules-edit').forEach(function(btn) {
    btn.style.display = hg.rules && hg.rules.editEnabled ? '' : 'none';
  });
  const notes = [];
  if (st && !perms.admin) notes.push(t('hg.noAdmin'));
  if (st && !supRunning) notes.push(t('hg.supDownNote'));
  hgSetText('hg-actions-note', notes.join(' '));
  // Restore buttons in the backup list follow the same rule.
  document.querySelectorAll('#hg-backups [data-hg-restore]').forEach(function(btn) {
    btn.disabled = !(perms.admin && supRunning);
  });
  document.querySelectorAll('#hg-rules-history [data-hg-rollback]').forEach(function(btn) {
    btn.disabled = !(perms.admin && hg.rules && hg.rules.editable);
  });
}

// ─── Fingerprints ────────────────────────────────────────────────
async function hgLoadFingerprints() {
  const r = await hgRequest('GET', '/api/hostguard/fingerprints?limit=50');
  hg.fingerprints = r.ok && r.data ? r.data : { error: hgErrorText(r), items: [] };
  hgRenderFingerprints();
}

function hgRenderFingerprints() {
  const data = hg.fingerprints;
  if (!data) { hgSetHtml('hg-fingerprints', '<div class="empty-state">' + hgEsc(t('hg.loading')) + '</div>'); return; }
  if (data.error) { hgSetHtml('hg-fingerprints', '<div class="hg-banner hg-banner-error">' + hgEsc(data.error) + '</div>'); return; }
  const items = Array.isArray(data.items) ? data.items : [];
  if (!items.length) { hgSetHtml('hg-fingerprints', '<div class="empty-state">' + hgEsc(t('hg.empty')) + '</div>'); return; }
  const rows = items.map(function(fp, i) {
    if (!fp || typeof fp !== 'object') return '';
    const where = [fp.menuType, fp.eventId ? 'event ' + fp.eventId : '', fp.festivalId ? 'festival ' + fp.festivalId : ''].filter(Boolean).join(' · ');
    const rule = fp.ruleHit ? (typeof fp.ruleHit === 'string' ? fp.ruleHit : hgCompactJson(fp.ruleHit, 60)) : t('hg.none');
    return '<tr>' +
      '<td><code>' + hgEsc(fp.id) + '</code></td>' +
      '<td>' + hgEsc(fp.state ? hgLabel('state', fp.state) : '') + '</td>' +
      '<td class="hg-break">' + hgEsc(where) + '</td>' +
      '<td>' + hgEsc(fp.location || '') + '</td>' +
      '<td>' + hgEsc(typeof fp.count === 'number' ? fp.count : '') + '</td>' +
      '<td class="hg-nowrap">' + hgEsc(hgTime(fp.lastSeen)) + '</td>' +
      '<td>' + hgEsc(rule) + '</td>' +
      '<td><button class="btn btn-sm" type="button" data-hg-fp="' + i + '">' + hgEsc(t('hg.view')) + '</button></td>' +
      '</tr>';
  }).join('');
  const note = data.source === 'files' ? '<p class="hg-note">' + hgEsc(t('hg.fromFiles')) + '</p>' : '';
  hgSetHtml('hg-fingerprints', note + '<table class="hg-table"><thead><tr>' +
    '<th>' + hgEsc(t('hg.col.fp')) + '</th><th>' + hgEsc(t('hg.col.state')) + '</th><th>' + hgEsc(t('hg.col.where')) + '</th>' +
    '<th>' + hgEsc(t('hg.col.location')) + '</th><th>' + hgEsc(t('hg.col.count')) + '</th><th>' + hgEsc(t('hg.col.lastSeen')) + '</th>' +
    '<th>' + hgEsc(t('hg.col.rule')) + '</th><th></th></tr></thead><tbody>' + rows + '</tbody></table>');
}

// ─── Snapshots ───────────────────────────────────────────────────
async function hgLoadSnapshots() {
  const r = await hgRequest('GET', '/api/hostguard/snapshots');
  hg.snapshots = r.ok && r.data ? r.data : { error: hgErrorText(r), snapshots: [] };
  hgRenderSnapshots();
}

function hgRenderSnapshots() {
  const data = hg.snapshots;
  if (!data) { hgSetHtml('hg-snapshots', '<div class="empty-state">' + hgEsc(t('hg.loading')) + '</div>'); return; }
  if (data.error) { hgSetHtml('hg-snapshots', '<div class="hg-banner hg-banner-error">' + hgEsc(data.error) + '</div>'); return; }
  const list = Array.isArray(data.snapshots) ? data.snapshots : [];
  if (!list.length) { hgSetHtml('hg-snapshots', '<div class="empty-state">' + hgEsc(t('hg.empty')) + '</div>'); return; }
  hgSetHtml('hg-snapshots', list.map(function(s) {
    return '<div class="save-item"><div class="save-info">' +
      '<div class="save-name"><span>' + hgEsc(s.name) + '</span></div>' +
      '<div class="save-meta">' + hgEsc(formatSize(s.size) + ' · ' + hgTime(s.mtime)) + '</div></div>' +
      '<div class="save-actions"><button class="btn btn-sm" type="button" data-hg-snapshot="' + hgEsc(s.name) + '">' + hgEsc(t('hg.view')) + '</button></div></div>';
  }).join(''));
}

// ─── Backups ─────────────────────────────────────────────────────
async function hgLoadBackups() {
  const r = await hgRequest('GET', '/api/hostguard/backups');
  hg.backups = r.ok && r.data ? r.data : { error: hgErrorText(r), backups: [] };
  hgRenderBackups();
}

function hgRenderBackups() {
  const data = hg.backups;
  if (!data) { hgSetHtml('hg-backups', '<div class="empty-state">' + hgEsc(t('hg.loading')) + '</div>'); return; }
  if (data.error) { hgSetHtml('hg-backups', '<div class="hg-banner hg-banner-error">' + hgEsc(data.error) + '</div>'); return; }
  const list = Array.isArray(data.backups) ? data.backups : [];
  if (!list.length) { hgSetHtml('hg-backups', '<div class="empty-state">' + hgEsc(t('hg.empty')) + '</div>'); hgApplyPermissions(); return; }
  const note = data.source === 'files' ? '<p class="hg-note">' + hgEsc(t('hg.fromFiles')) + '</p>' : '';
  hgSetHtml('hg-backups', note + list.map(function(b) {
    if (!b || typeof b !== 'object') return '';
    const meta = [hgKind(b.kind), typeof b.size === 'number' ? formatSize(b.size) : '', hgTime(b.createdUtc), hgBackupGameDate(b.gameDate)].filter(Boolean).join(' · ');
    return '<div class="save-item"><div class="save-info">' +
      '<div class="save-name"><span>' + hgEsc(b.file || b.id) + '</span></div>' +
      '<div class="save-meta">' + hgEsc(meta) + '</div>' +
      '<div class="save-meta hg-small">' + hgEsc(b.id) + '</div></div>' +
      '<div class="save-actions">' +
      '<button class="btn btn-sm btn-primary" type="button" data-hg-download="' + hgEsc(b.id) + '">' + hgEsc(t('hg.download')) + '</button>' +
      '<button class="btn btn-sm btn-warning" type="button" data-hg-restore="' + hgEsc(b.id) + '">' + hgEsc(t('hg.restore')) + '</button>' +
      '</div></div>';
  }).join(''));
  hgApplyPermissions();
}

async function hgDownloadBackup(id) {
  const r = await hgRequest('POST', '/api/hostguard/backups/download-token', { id: id });
  if (!r.ok || !r.data || !r.data.token) {
    showToast(hgErrorText(r), 'error');
    return;
  }
  window.location.href = '/api/hostguard/backups/download?id=' + encodeURIComponent(id) + '&token=' + encodeURIComponent(r.data.token);
}

// ─── Rules ───────────────────────────────────────────────────────
async function hgLoadRules() {
  const r = await hgRequest('GET', '/api/hostguard/rules');
  hg.rules = r.ok && r.data ? r.data : { error: hgErrorText(r) };
  hg.rulesCheck = null;
  const ta = document.getElementById('hg-rules-text');
  if (ta && hg.rules && typeof hg.rules.text === 'string') ta.value = hg.rules.text;
  hgRenderRules();
}

function hgRenderValidation(v) {
  if (!v) return '';
  let html = '<div class="hg-banner ' + (v.valid ? 'hg-banner-ok' : 'hg-banner-error') + '">' +
    hgEsc(v.valid ? t('hg.rulesValid') : t('hg.rulesInvalid')) + '</div>';
  const errs = Array.isArray(v.errors) ? v.errors : [];
  const warns = Array.isArray(v.warnings) ? v.warnings : [];
  if (errs.length) {
    html += '<div class="hg-small">' + hgEsc(t('hg.rulesErrors')) + '</div><ul class="hg-list hg-tone-error">' + errs.map(function(e) {
      return '<li>' + (e.path ? '<code>' + hgEsc(e.path) + '</code> ' : '') + hgEsc(e.message) + '</li>';
    }).join('') + '</ul>';
  }
  if (warns.length) {
    html += '<div class="hg-small">' + hgEsc(t('hg.rulesWarnings')) + '</div><ul class="hg-list hg-tone-warn">' + warns.map(function(e) {
      return '<li>' + (e.path ? '<code>' + hgEsc(e.path) + '</code> ' : '') + hgEsc(e.message) + '</li>';
    }).join('') + '</ul>';
  }
  return html;
}

function hgRenderRules() {
  const data = hg.rules;
  const ta = document.getElementById('hg-rules-text');
  if (!data) { hgSetText('hg-rules-meta', t('hg.loading')); return; }
  if (data.error) {
    hgSetText('hg-rules-meta', '');
    hgSetHtml('hg-rules-validation', '<div class="hg-banner hg-banner-error">' + hgEsc(data.error) + '</div>');
    return;
  }
  const mode = data.editEnabled ? t('hg.rulesEditable') : t('hg.rulesReadOnly');
  if (!data.exists) {
    hgSetText('hg-rules-meta', t('hg.rulesMissing') + ' ' + mode);
  } else {
    const v = data.validation || {};
    hgSetText('hg-rules-meta', hgTf('hg.rulesMeta', {
      file: data.file || 'rules.json',
      rules: typeof v.ruleCount === 'number' ? v.ruleCount : '?',
      version: v.version === null || v.version === undefined ? '?' : v.version,
      size: formatSize(data.size),
      mtime: hgTime(data.mtime),
    }) + '。' + mode);
  }
  hgSetHtml('hg-rules-validation', hgRenderValidation(hg.rulesCheck || data.validation));
  if (ta) ta.readOnly = !data.editable;

  const history = Array.isArray(data.history) ? data.history : [];
  if (!history.length) {
    hgSetHtml('hg-rules-history', '');
  } else {
    hgSetHtml('hg-rules-history', '<h4 class="hg-subtitle">' + hgEsc(t('hg.rulesHistory')) + '</h4><div class="saves-list">' +
      history.map(function(h) {
        return '<div class="save-item"><div class="save-info"><div class="save-meta">' +
          hgEsc(hgTf('hg.historyItem', { time: hgTime(h.savedUtc), size: formatSize(h.size) })) + '</div></div>' +
          '<div class="save-actions">' +
          '<button class="btn btn-sm" type="button" data-hg-history="' + hgEsc(h.id) + '">' + hgEsc(t('hg.view')) + '</button>' +
          (data.editEnabled ? '<button class="btn btn-sm btn-warning" type="button" data-hg-rollback="' + hgEsc(h.id) + '">' + hgEsc(t('hg.rollback')) + '</button>' : '') +
          '</div></div>';
      }).join('') + '</div>');
  }
  hgApplyPermissions();
}

async function hgValidateRules() {
  const ta = document.getElementById('hg-rules-text');
  const r = await hgRequest('POST', '/api/hostguard/rules/validate', { text: ta ? ta.value : '' });
  if (!r.ok || !r.data) { showToast(hgErrorText(r), 'error'); return; }
  hg.rulesCheck = r.data;
  hgSetHtml('hg-rules-validation', hgRenderValidation(r.data));
}

async function hgSaveRules(btn) {
  const ta = document.getElementById('hg-rules-text');
  if (!ta || !hg.rules || !hg.rules.editable) return;
  if (!confirm(t('hg.confirmSaveRules'))) return;
  await hgWithButton(btn, async function() {
    const r = await hgRequest('PUT', '/api/hostguard/rules', { text: ta.value, baseHash: hg.rules.hash || undefined });
    if (r.ok && r.data && r.data.success) {
      showToast(r.data.unchanged ? r.data.message : (r.data.reload && r.data.reload.message) || t('hg.rulesValid'), r.data.reload && !r.data.reload.requested ? 'warn' : 'success');
      await hgLoadRules();
    } else {
      if (r.data && Array.isArray(r.data.errors)) {
        hgSetHtml('hg-rules-validation', hgRenderValidation({ valid: false, errors: r.data.errors, warnings: r.data.warnings || [] }));
      }
      showToast(hgErrorText(r), 'error');
    }
  });
}

async function hgShowHistory(id) {
  const r = await hgRequest('GET', '/api/hostguard/rules/history/' + encodeURIComponent(id));
  if (!r.ok || !r.data) { showToast(hgErrorText(r), 'error'); return; }
  hgShowModal(t('hg.rulesHistory') + ' · ' + hgTime(r.data.savedUtc), String(r.data.text || ''));
}

async function hgRollback(id, btn) {
  if (!confirm(hgTf('hg.confirmRollback', { id: id }))) return;
  await hgWithButton(btn, async function() {
    const r = await hgRequest('POST', '/api/hostguard/rules/rollback', { historyId: id });
    if (r.ok && r.data && r.data.success) {
      showToast((r.data.reload && r.data.reload.message) || t('hg.rulesValid'), 'success');
      await hgLoadRules();
    } else {
      showToast(hgErrorText(r), 'error');
    }
  });
}

// ─── Modal ───────────────────────────────────────────────────────
function hgShowModal(title, text) {
  const modal = document.getElementById('hgModal');
  if (!modal) return;
  document.getElementById('hgModalTitle').textContent = title;
  document.getElementById('hgModalBody').textContent = text;
  modal.style.display = 'flex';
}

function hgCloseModal() {
  const modal = document.getElementById('hgModal');
  if (modal) modal.style.display = 'none';
}

async function hgShowSnapshot(name) {
  const r = await hgRequest('GET', '/api/hostguard/snapshots/' + encodeURIComponent(name));
  if (!r.ok || !r.data) { showToast(hgErrorText(r), 'error'); return; }
  hgShowModal(String(name), JSON.stringify(r.data.snapshot, null, 2));
}

// ─── Actions ─────────────────────────────────────────────────────
async function hgWithButton(btn, fn) {
  if (btn) btn.disabled = true;
  try {
    await fn();
  } finally {
    if (btn) btn.disabled = false;
    hgApplyPermissions();
  }
}

/** POST an action, toast the result, refresh the status. */
async function hgPost(btn, url, body, label) {
  await hgWithButton(btn, async function() {
    const r = await hgRequest('POST', url, body);
    if (r.ok) showToast(hgTf('hg.done', { what: label }), 'success');
    else showToast(hgTf('hg.failed', { what: label }) + '：' + hgErrorText(r), 'error');
  });
  hgLoadOverview();
}

function hgButtonLabel(btn) {
  return btn && btn.textContent ? btn.textContent.trim() : '';
}

const HG_ACTIONS = {
  backup: function(btn) {
    return hgPost(btn, '/api/hostguard/backup', {}, hgButtonLabel(btn)).then(hgLoadBackups);
  },
  restart: function(btn) {
    if (!confirm(t('hg.confirmRestart'))) return null;
    const reasonEl = document.getElementById('hg-restart-reason');
    const reason = reasonEl ? reasonEl.value.trim() : '';
    return hgPost(btn, '/api/hostguard/restart', { confirm: true, reason: reason }, hgButtonLabel(btn));
  },
  reloadRules: function(btn) {
    return hgPost(btn, '/api/hostguard/rules/reload', {}, hgButtonLabel(btn));
  },
  exitSafeMode: function(btn) {
    if (!confirm(t('hg.confirmExitSafe'))) return null;
    return hgPost(btn, '/api/hostguard/safe-mode/exit', {}, hgButtonLabel(btn));
  },
  clearHalt: function(btn) {
    if (!confirm(t('hg.confirmClearHalt'))) return null;
    return hgPost(btn, '/api/hostguard/halt/clear', {}, hgButtonLabel(btn));
  },
  notifyTest: function(btn) {
    return hgPost(btn, '/api/hostguard/notify/test', {}, hgButtonLabel(btn));
  },
  snapshot: function(btn) {
    return hgPost(btn, '/api/hostguard/command', { type: 'dump_snapshot' }, hgButtonLabel(btn))
      .then(function() { setTimeout(hgLoadSnapshots, 2000); });
  },
  wake: function(btn) {
    return hgPost(btn, '/api/hostguard/wake', {}, hgButtonLabel(btn));
  },
  policy: function(btn) {
    const festival = document.getElementById('hg-festival-policy').value;
    const eventPolicy = document.getElementById('hg-event-policy').value;
    const ttlRaw = document.getElementById('hg-policy-ttl').value;
    const ttl = Number(ttlRaw);
    if (!/^\d+$/.test(String(ttlRaw).trim()) || ttl < 1 || ttl > 1440) {
      showToast(t('hg.badTtl'), 'error');
      return null;
    }
    if (!confirm(hgTf('hg.confirmPolicy', { festival: hgLabel('festival', festival), event: hgLabel('eventPolicy', eventPolicy), ttl: ttl }))) return null;
    return hgPost(btn, '/api/hostguard/policy', { festivalPolicy: festival, eventPolicy: eventPolicy, ttlMinutes: ttl }, hgButtonLabel(btn));
  },
  forceLevel: function(btn) {
    const level = document.getElementById('hg-force-level').value;
    if (!confirm(hgTf('hg.confirmForce', { level: level }))) return null;
    return hgPost(btn, '/api/hostguard/command', { type: 'force_level', args: { level: level }, confirm: true }, hgButtonLabel(btn) + ' ' + level);
  },
  say: function(btn) {
    const el = document.getElementById('hg-say-text');
    const text = el ? el.value.trim() : '';
    if (!text) { showToast(t('hg.emptySay'), 'error'); return null; }
    return hgPost(btn, '/api/hostguard/command', { type: 'chat_say', args: { text: text } }, hgButtonLabel(btn))
      .then(function() { if (el) el.value = ''; });
  },
  loadFingerprints: function() { return hgLoadFingerprints(); },
  loadSnapshots: function() { return hgLoadSnapshots(); },
  loadBackups: function() { return hgLoadBackups(); },
  loadRules: function() { return hgLoadRules(); },
  validateRules: function() { return hgValidateRules(); },
  saveRules: function(btn) { return hgSaveRules(btn); },
};

function hgOnClick(event) {
  const target = event.target.closest('button');
  if (!target || target.disabled) return;
  const page = document.getElementById('page-hostguard');
  if (!page || !page.contains(target)) return;
  const ds = target.dataset;
  if (ds.hgAction && HG_ACTIONS[ds.hgAction]) {
    HG_ACTIONS[ds.hgAction](target);
  } else if (ds.hgRestore) {
    const id = ds.hgRestore;
    if (!confirm(hgTf('hg.confirmRestore', { id: id }))) return;
    hgPost(target, '/api/hostguard/restore', { id: id, confirm: true }, hgButtonLabel(target));
  } else if (ds.hgDownload) {
    hgDownloadBackup(ds.hgDownload);
  } else if (ds.hgSnapshot) {
    hgShowSnapshot(ds.hgSnapshot);
  } else if (ds.hgHistory) {
    hgShowHistory(ds.hgHistory);
  } else if (ds.hgRollback) {
    hgRollback(ds.hgRollback, target);
  } else if (ds.hgFp !== undefined) {
    const items = hg.fingerprints && Array.isArray(hg.fingerprints.items) ? hg.fingerprints.items : [];
    const fp = items[parseInt(ds.hgFp, 10)];
    if (fp) hgShowModal(t('hg.col.fp') + ' ' + String(fp.id || ''), JSON.stringify(fp, null, 2));
  }
}

(function hgSetup() {
  document.addEventListener('click', hgOnClick);
  const close = document.getElementById('hgModalClose');
  if (close) close.addEventListener('click', hgCloseModal);
  const modal = document.getElementById('hgModal');
  if (modal) {
    modal.addEventListener('click', function(e) { if (e.target === modal) hgCloseModal(); });
  }
  document.addEventListener('keydown', function(e) { if (e.key === 'Escape') hgCloseModal(); });
})();
