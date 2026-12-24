# 完整版架构与接口约定

这份文件是各个模块之间的“合同”：路径、文件格式、命令、端口、环境变量都以这里为准。改任何一项，先改这里。

## 组件

| 组件 | 位置 | 语言 | 跑在哪 | 职责 |
|---|---|---|---|---|
| HostGuard.Core | `src/HostGuard.Core/` | C# net6.0，**不引用游戏** | 被 HostGuard 引用 | 状态机、进展检测、规则表、恢复阶梯决策、指纹、安全模式、事件日志、文件 IPC、聊天命令解析与限频、文案、配置模型。可以在没有游戏的机器上编译和单元测试。 |
| HostGuard（模组） | `src/HostGuard/` | C# net6.0 + SMAPI | 游戏进程内 | 第一批已有功能（自动联机加载、节日、跳过场、婚礼）+ 游戏适配层 `GameApi`（实现 Core 的 `IGameApi`）+ 把 Core 接到 SMAPI 事件上。 |
| Supervisor（监督进程） | `docker/supervisor/` | Node.js，**必须兼容 Node 12**（镜像里 Ubuntu 22.04 自带的 nodejs），不加 npm 依赖 | 游戏容器内，后台进程 | 心跳/卡死检测、受限重启、HALTED、按游戏日备份与保留、恢复、异地备份、通知、指标、本机 REST API、审计日志、实验性空闲冻结（默认关）。 |
| Web 面板扩展 | `docker/web-panel/` | Node.js（同样兼容 Node 12） | 游戏容器内 | “房主状态”页：状态、事件、指纹、规则表编辑（校验+历史+回滚，默认关闭，`HOSTGUARD_PANEL_RULES_EDIT=true` 才能编辑）、策略、操作按钮。经面板登录，通过本机 REST 调 Supervisor。 |
| 部署脚本 | `docker/scripts/`、根目录脚本、`docker-compose.yml` | bash | 容器内 / 宿主机 | 启动 Supervisor、IP 直连检查、Steam 长期登录、版本锁定与升级回滚、游戏文件快照。 |
| 组网 | `docker/relay/`、`relay/vps/` | compose / bash | 宿主机 / VPS | `direct`（默认）、`relay-frp` profile 与 VPS 安装/卸载脚本；`relay-wg` 和 `overlay` 只写文档（见 `networking.md` 第 9 节）。 |
| e2e 测试台 | `tests/e2e/`、`tools/` | Python 3 + pytest | 开发机 | 场景枚举、夹具生成、执行、判定、报告。离线部分（解析、判定、报告）能在没有游戏的机器上测试。 |

名字说明：Puppy 原来已经有一个叫 `stardew-manager` 的容器（负责面板触发的“重建容器”），为了不混淆，规格里的 Manager 在这里叫 **Supervisor**。

## 容器内路径

| 用途 | 路径 | 备注 |
|---|---|---|
| 游戏 | `/home/steam/stardewvalley` | 卷 `data/game` |
| HostGuard 配置与规则 | `/home/steam/stardewvalley/Mods/HostGuard/{config.json,rules.json,messages.json}` | `rules.json`、`messages.json` 第一次启动从镜像复制，之后不覆盖 |
| 存档 | `/home/steam/.config/StardewValley/Saves` | 卷 `data/saves` |
| 运行时目录（不持久） | `/home/steam/.local/share/puppy-stardew/run` | 环境变量 `HOSTGUARD_RUN_DIR` 可改 |
| HostGuard 持久数据 | `/home/steam/.local/share/puppy-stardew/logs/hostguard/` | 在卷 `data/logs` 里；环境变量 `HOSTGUARD_DATA_DIR` 可改 |
| Supervisor 持久数据 | `/home/steam/.local/share/puppy-stardew/logs/supervisor/` | 在卷 `data/logs` 里 |
| 备份根目录 | `/home/steam/.local/share/puppy-stardew/backups` | 卷 `data/backups`。面板原有的手动备份放在根目录，**面板会把根目录里超过 MAX_BACKUPS 的 .tar.gz 删掉**，所以 Supervisor 的备份必须放子目录 `hostguard/` |

## 文件 IPC（HostGuard ↔ Supervisor / 面板）

选文件 IPC、不用 HttpListener 的原因：1.6 跑在 .NET 6 上，Linux 下 HttpListener 有已知竞态问题（JunimoServer 为此打了补丁）；文件 IPC 不开端口，Supervisor 和面板都在同一个容器里，直接读写即可。

### 状态文件 `run/hostguard-state.json`

HostGuard 在**游戏线程**上每秒写一次（先写 `.tmp` 再 rename，保证原子性）。Supervisor 看 `wallClockUtc` 判断心跳。

```json
{
  "schemaVersion": 1,
  "tick": 12345,
  "wallClockUtc": "2026-12-16T05:00:00.000Z",
  "pid": 4321,
  "state": "ACTIVE",
  "since": "2026-12-16T04:58:00.000Z",
  "onlineCount": 2,
  "onlinePlayers": ["Alice", "Bob"],
  "date": { "season": "spring", "day": 13, "year": 1, "time": 900, "dayNumber": 13 },
  "snapshot": {
    "location": "Desert", "tileX": 0, "tileY": 0, "inBed": false, "isPaused": false,
    "menuType": null, "dialogueUp": false, "dialogueHash": null,
    "eventId": null, "eventSkippable": null, "eventCommandIndex": null, "isFestivalEvent": false,
    "isFestivalDay": true, "festivalId": "spring13", "inFestival": false,
    "minigame": null, "readyChecks": [], "netReady": true, "saveName": "Farm_123456789"
  },
  "noProgressSeconds": 0,
  "lastFingerprintId": null,
  "recovery": null,
  "safeMode": false,
  "policy": { "festivalPolicy": "attend", "eventPolicy": "play", "overrideExpiresUtc": null },
  "versions": { "game": "1.6.15", "smapi": "4.5.2", "hostguard": "1.0.0", "rules": 3 },
  "degraded": [], "watchdogOnly": false, "testMode": false
}
```

- 采集失败的字段写 `null`，不能让一次失败中断 tick。
- `recovery`：`{ "level": "L2", "startedUtc": "...", "fingerprintId": "..." }` 或 `null`。
- `degraded`：启动自检时发现缺失的游戏 API 名称列表（缺了就禁用对应规则，不崩溃）；缺失的关键成员写成 `Game1.<成员名>`，加载存档后关键读取连续失败写成 `read:<字段>`。
- `watchdogOnly`（实现时新增）：关键的游戏 API 缺失、自检本身出错，或加载存档后关键读取连续 60 次失败时为 `true`。这时 HostGuard 只做“看门狗”：不做自动操作，卡住时从 L4（通知）开始，在 L4 等 `Recovery.WatchdogL4HoldMinutes`（默认 5 分钟，0 = 不等；第四轮）再到 L5（请求重启），节日里和有玩家在线的过夜结算仍最多到 L4；`ready_host`、`warp_host_bed`、`start_festival_event`、L1–L3 的 `force_level` 和测试命令被拒绝（`watchdog_only`），`save_now`、`chat_say`、L4/L5 的 `force_level` 照常。同时写一条 critical 的 `error` 事件（`detail.where` 为 `self_check`），紧接着一条 `watchdog_only` 事件（第四轮，见下面“事件日志”）。字段只增加，`schemaVersion` 仍是 1。
- 状态名只能是：`BOOT TITLE LOADING IDLE_PAUSED ACTIVE WAIT_SLEEP DAY_TRANSITION IN_MENU IN_EVENT IN_FESTIVAL IN_MINIGAME STUCK RECOVERING SAFE_MODE`。
- 标题画面（没加载存档）时也要写，`state` 为 `TITLE`，`date` 为 `null`。

### 命令 `run/commands/`

- 发命令：写 `run/commands/<unixMillis>-<id>.json`，内容 `{"id":"<唯一>","type":"save_now","args":{},"source":"supervisor|panel|chat","requestedUtc":"..."}`。先写 `.tmp` 再 rename 成 `.json`。
- HostGuard 每秒在游戏线程上处理，处理完把**结果**写到 `run/commands/done/<同名>.json`：`{"id":"...","accepted":true,"error":null,"result":{...},"finishedUtc":"..."}`，并删除原文件。坏文件移到 `run/commands/failed/`。
- 同一个 `id` 只执行一次（幂等）。命令限速：同一类型每 5 秒最多 1 次，超出的直接回 `accepted:false,error:"rate_limited"`。
- 命令类型（白名单）：

| type | args | 作用 |
|---|---|---|
| `save_now` | — | 只有在线人数为 0 时执行（白天中途存档在有人时不安全，JunimoServer 的 SaveNow 也这么限制）；有人在线回 `accepted:false,error:"players_online"` |
| `reload_rules` | — | 重新读取并校验 `rules.json`，失败保留旧表 |
| `set_policy` | `{"festivalPolicy":"attend|skip","eventPolicy":"play|skip_private_only","ttlMinutes":60}` | 临时覆盖，到期恢复 |
| `force_level` | `{"level":"L1".."L5"}` | 立刻执行某一级恢复 |
| `exit_safe_mode` | — | 退出安全模式 |
| `chat_say` | `{"text":"..."}` | 以房主身份在聊天里说一句（长度 ≤ 200） |
| `dump_snapshot` | — | 把当前完整快照写到 `logs/hostguard/snapshots/<时间>.json` |
| `ready_host` | — | 把房主设为 ready（睡觉类只在房主已在床上时） |
| `warp_host_bed` | — | 把房主传送回床 |
| `start_festival_event` | — | 节日里跳过倒计时，立刻开始主活动（等同聊天 `!event`） |
| `test_console` | `{"name":"world_setday","args":["12"]}` | **只有 `TestMode=true` 时接受**。只允许 `world_setday world_setseason world_setyear world_settime world_freezetime`，给 e2e 测试台生成夹具用。SMAPI 4 没有让模组调用控制台命令的接口（`ICommandHelper.Trigger` 已去掉），所以这几个命令由 HostGuard 自己实现同样的效果；`world_settime` 只能往后调 |
| `test_sleep_host` | — | 只有 `TestMode=true`：把房主传回床并设 sleep ready，用来在测试里推进到第二天 |

### 事件日志 `logs/hostguard/events.jsonl`

一行一个 JSON：`ts`、`tick`、`level`（`debug|info|warn|error|critical`）、`type`、`state`、`from`、`to`、`rule`、`action`、`fingerprintId`、`detail`（对象）。单文件 10 MB，保留 10 个（`events.1.jsonl` … `events.9.jsonl`）。**不得**写对话原文和任何凭据。

`type` 取值：`state_change autopilot_action escalate recovery_start recovery_end fingerprint_new fingerprint_repeated rule_hit safe_mode_enter safe_mode_exit command_received chat_command error saved day_started save_loaded restart_requested festival_start festival_end autoload watchdog_only`。

Supervisor 依赖的几个：
- `saved`（SMAPI `Saved` 之后）：`detail` 含 `saveName`、`season`、`day`、`year`、`isSeasonEnd`（刚结束的那一天是 28 日，见文末）。Supervisor 据此做“每个游戏日一次”的备份。
- `restart_requested`（恢复阶梯到 L5，或聊天 `!restart` 投票通过，或 `!admin restart`）：`detail` 含 `reason`、`requestedBy`。HostGuard 自己不杀进程，由 Supervisor 执行受限重启。
- `watchdog_only`（第四轮新增，`critical`）：HostGuard 进入仅看门狗模式时写，每个游戏进程只写一次，紧跟在那条 `error`（`detail.where: self_check`）后面。`detail`：`reason`（`missing_game_api`、`self_check_failed`、`essential_reads_failing`，认不出时按 `unknown`）、`missing`（字符串数组，缺的接口或读不到的项）。Supervisor 收到后发 `watchdog_only` 通知（每个游戏进程一次；比这个游戏进程启动早 5 秒以上的旧事件不算）。
- 转成通知的：`escalate`（到 L4、`recovery_disabled`、任何级别的 `hold_timeout` 时 → `stuck_detected`；`restart_loop` 时 → critical 级别的 `stuck_detected`）、`recovery_end`（恢复成功、而且这次之前发过 `stuck_detected` 时 → `recovery_succeeded`）、`fingerprint_repeated`、`safe_mode_enter`（→ `safe_mode_entered`）。`recovery_start` 和 `day_started` 不发通知（`recovery_start` 只计入指标）。细节见文末“实现与约定的差异 → 事件”。

### 指纹库 `logs/hostguard/fingerprints.json`

`{"version":1,"items":[{"id","state","menuType","eventId","festivalId","location","date":{"season","day","year"},"dialogueHash","firstSeen","lastSeen","count","recentHits":["iso..."],"gameVersion","modVersion","ruleHit":null}]}`。`id` = 其余描述字段（不含统计和版本）的稳定哈希（SHA-256 前 12 个十六进制字符）。24 小时内同一指纹 ≥ `RepeatFingerprintThreshold` 次：写 `fingerprint_repeated` 事件，并提高该指纹的起始恢复级别。提高一级（L0 → L1）。统计次数时不看游戏日期（见文末“实现与约定的差异”）。

### 规则表 `Mods/HostGuard/rules.json`

```json
{ "version": 3, "rules": [
  { "id": "ship-menu", "match": { "menuType": "ShippingMenu" }, "action": { "type": "confirm_menu" }, "note": "..." }
] }
```

- `match` 可用字段：`state`、`menuType`、`eventId`、`festivalId`、`location`、`minigame`、`dialogueUp`。全部要相等（字符串区分大小写）。
- `action.type`：`confirm_menu close_menu press_key skip_event advance_dialogue choose warp park wait escalate notify`。参数：`press_key` 用 `key`（只允许 `Escape Enter Space Y N`）；`choose` 用 `index` 或 `textContains`；`warp`/`park` 用 `location`、`tile:[x,y]`；`wait` 用 `seconds`；`notify` 用 `message`。
- 匹配顺序：`match` 字段多的优先，同样多按文件顺序。
- 校验失败（JSON 坏、未知 action、缺参数）时整个文件不生效，保留旧表并写 `error` 事件。
- 代码里不写死菜单名和事件 ID，默认规则都在 `rules.json`。

### 聊天文案 `Mods/HostGuard/messages.json`

`{"zh":{"key":"文本 {0}"},"en":{...}}`。缺 key 时回落到内置默认（中英都有）。

## Supervisor

- 进程：`node /home/steam/supervisor/index.js`，由 entrypoint 在游戏启动前放到后台。`SUPERVISOR_ENABLED=false` 时不启动。
- 源码：`docker/supervisor/`，镜像里复制到 `/home/steam/supervisor/`。
- 生命周期状态：`INIT STARTING_GAME WAIT_TITLE COOP_LOAD RUNNING HUNG RESTART HALTED`，以及实验性的 `FROZEN`。
- **只有在本次游戏进程里见过 HostGuard 心跳之后**才会判断卡死。没装 HostGuard（没有 DLL）时 Supervisor 只做备份、通知、指标，不会去杀进程。
- 装了 HostGuard 却一直没有心跳（实跑后新增）：`Mods/HostGuard/HostGuard.dll` 在（所以 `hostguard-setup.sh` 已经停用了 ServerAutoLoad、关了 Always On Server 的节日处理），但游戏进程启动 `SUPERVISOR_HOSTGUARD_FIRST_HEARTBEAT_SEC` 秒（默认 300，0 = 关）后，HostGuard 还没有为这个进程写过一次 `run/hostguard-state.json`（多半是模组在 SMAPI 里没加载成功，或者游戏在第一帧之前就卡住了）。这时生命周期照旧停在 `WAIT_TITLE`（没有心跳就不判卡死），但写一条错误日志、发一次 `hostguard_no_heartbeat`（critical，每个游戏进程一次），`/api/status` 的 `supervisor.hostguardNoHeartbeat` 不再是 `null`，`cli.js smoke-check` 回 `FAIL hostguard_no_heartbeat`（`update.sh` 把它当 `WAIT`，等到 `UPDATE_SMOKE_TIMEOUT` 到时还是它才算失败）。只通知，不重启（模组加载不了，重启也只会一直重启）。时间从游戏进程的启动时间算（`/proc` 里的启动时间），Supervisor 自己重启不会让它重新计时。不算的情况：没有 DLL（没装，或 `HOSTGUARD_ENABLED=false` 时被改名为 `Mods/.HostGuard.disabled`）；`Mods/HostGuard/config.json` 里 `Ipc.Enabled` 是 `false`（HostGuard 这时本来就不写状态文件；读法和 `AutoLoad` 一样，没有这一项或读不出来按 `true`；每个游戏进程写一条普通日志说不检查）；**这个游戏进程（pid 相同）**写的状态文件版本不支持（这时 HostGuard 在写文件，由 `ipc_schema_mismatch` 报告；以前的进程留下的、版本不支持的旧文件不算）；正在重启、游戏被冻结、正在 `docker stop`。通知、日志和面板横幅只说存档**多半**不会自己加载（如果只是 HostGuard.Core 没启动，HostGuard 自带的第一批自动加载还可能把存档加载上），原因写“HostGuard 或 HostGuard.Core 没有启动成功”；`HOSTGUARD_AUTOLOAD=false`（ServerAutoLoad 照常开着）时不写这句。之后来了第一次心跳就清掉并写一条日志；换了新的游戏进程重新计时，到时间再发一次。
- 重启方式：对游戏进程发 SIGTERM，10 秒后 SIGKILL。之后谁把游戏拉起来：`ENABLE_CRASH_RESTART=true` 时是 `crash-monitor.sh` 的循环；否则游戏退出导致容器退出，由 Docker 的 `restart: unless-stopped` 重启整个容器。两种都行。重启历史存在 `logs/supervisor/state.json`，所以限频跨容器重启也有效。
- 重启前：有人在线时先广播（`chat_say`）并等 15 秒；没人在线时先发 `save_now` 最多等 15 秒。
- 限频：`SUPERVISOR_RESTART_MAX`（默认 5）次 / `SUPERVISOR_RESTART_WINDOW`（默认 3600 秒），间隔指数退避 `SUPERVISOR_RESTART_DELAY × 2^(n-1)`（n 是窗口内已有的重启次数），上限 300 秒。同一游戏日 L5 ≥ 2 次 → HALTED（`l5_repeat`）；正常情况下 HostGuard 在同一游戏日第二次需要 L5 时就不再请求重启（见文末），同一个游戏进程也不会为同一天请求第二次，所以这一条是后备。HALTED 时不再自动重启，只通知；面板或 API 解除。
- 恢复备份：不能在游戏运行时解压。流程是写 `logs/supervisor/restore-pending.json` → 停游戏 → 游戏下一次启动前，`/home/steam/scripts/pre-game-start.sh` 调 `node /home/steam/supervisor/cli.js apply-pending-restore`：先把当前存档备份到 `backups/hostguard/pre-restore/`，再解压，再删标记。`entrypoint.sh` 和 `crash-monitor.sh` 每次启动游戏前都调 `pre-game-start.sh`。
- 联机加载（规格 §8.3，`docker/supervisor/lib/coopload.js`）：每个游戏进程判断一次联机加载有没有成功。算失败的情况：HostGuard 写了 `autoload` 事件 `gave_up`；游戏启动 `SUPERVISOR_COOP_LOAD_TIMEOUT` 秒（默认 600）后还没进入联机；装了 HostGuard 时，HostGuard 已经报 `RUNNING`，但 UDP 24642 连续 60 秒没在监听（看 `/proc/net/udp` 和 `/proc/net/udp6`，端口的十六进制是 `6042`，状态 `07`；`SUPERVISOR_COOP_UDP_CHECK=false` 或 `ALLOW_IP_CONNECTIONS=false` 时不看端口，读不到这两个文件时也不看）。只有 HostGuard 这次自己开始加载了（`autoload` `started`）才算一次“失败的尝试”：没有存档、`HOSTGUARD_AUTOLOAD=false`、有人在 VNC 里手动操作时，照旧只发一次 `coop_load_failed`，不重启。算的话就用普通的受限重启（原因 `coop_load`，算进 `SUPERVISOR_RESTART_MAX`）再试，最多 `SUPERVISOR_COOP_LOAD_RETRIES` 次（默认 2；0 = 和以前一样只通知）。最后一次也失败：先看能不能自动回退（下一条），不能就发 `coop_load_failed`（critical，带“已进入 HALTED”）并进入 HALTED（原因 `coop_load_failed`），日志里中英文写明怎么解除。加载成功一次计数就清零；上次失败超过 24 小时也从头算。计数存在 `state.json` 的 `coopLoad` 里（重启可能是整个容器重启）。解除 HALTED 时也清零。
- 自动回退存档（规格 §8.4）：`SUPERVISOR_AUTO_ROLLBACK=false`（默认关）。打开后，联机加载最后一次也失败、而且每次失败都是 HostGuard 报告同一个存档加载失败（`autoload` 的 `failed` 或 `timeout`）时，在这个存档的 `daily`、`season-end` 备份里找最新的一份：要早于第一次失败时游戏的启动时间、检查过能打开（和 `cli.js verify` 一样），而且主存档文件和现在这份坏的不一样（一样的跳过，再往前找）。找到就按上面的恢复流程登记（`requestRestore`，恢复前照常把当前存档备份到 `pre-restore/`），重启一次，发 `auto_rollback`（critical）。每 `SUPERVISOR_AUTO_ROLLBACK_WINDOW` 秒（默认 86400，最少 3600）最多一次，上次时间存在 `state.json` 的 `lastAutoRollbackUtc`。换回的存档也加载失败，或者恢复没做成（`restore-result.json` 报失败）→ 不再回退，直接 HALTED。不回退的原因写进日志和通知：`off`、`after_rollback`、`window`、`not_save_problem`、`software_changed`、`no_baseline`、`no_backup`、`restore_failed`。
- 软件指纹（第四轮，`docker/supervisor/lib/software.js`）：每次联机加载成功，Supervisor 在 `state.json` 的 `lastGoodLoad` 里记下时间、存档名和当时的软件：镜像 ID（构建时写的 `/home/steam/image-build-id`）、`versions.env` 的摘要、游戏、SMAPI、HostGuard 版本和规则表版本（从状态文件的 `versions`），以及模组组合的摘要（`Mods/` 下每个模组的文件夹名、`UniqueID`、`Version`，读不到 `manifest.json` 时用文件内容的摘要；`.` 开头的停用模组不算）。第五轮起按存档分别记：`state.json` 的 `goodLoads`（`{存档名: {ts, pid, software}}`，保留最近 10 个存档），`lastGoodLoad` 仍是所有存档里最近的一次（`/api/status` 的 `coopLoad.lastGoodLoadUtc` 用它；面板不显示）。第六轮：读到第四轮留下的 `state.json`（有 `lastGoodLoad`、没有 `goodLoads`）时，先把 `lastGoodLoad` 记成它那个存档的一项，以后别的存档加载成功也不会把它冲掉。游戏、SMAPI、HostGuard、规则表版本只取**当前游戏进程**写的状态文件（进程号相同、时间不早于进程启动）；状态文件还是上一个进程的时，这几项记为读不到（`null`），不拿旧进程的版本充数。每次失败的尝试也带上开始加载时的软件。准备自动回退时，和**这个存档**上次加载成功时的软件比较（`goodLoads` 里这个存档的一项；第四轮留下的 `state.json` 没有 `goodLoads` 时，`lastGoodLoad` 是这个存档的才用），只要有一项不一样，就不回退（`software_changed`，HALTED 的通知里列出变了的项）；这个存档没有加载成功的记录（别的存档有也不算），或者两边没有一项能比较，也不回退（`no_baseline`）。读不到的项（`null`）不比较。`SUPERVISOR_AUTO_ROLLBACK_SOFTWARE_CHECK=false` 时不比较（第三轮的做法）。原因：更新以后存档读不出来，多半是新软件的问题，换回旧存档没有用，还会丢进度。
- 加载中崩溃（第四轮）：HostGuard 开始加载（`autoload` `started`）以后、成功之前游戏进程自己没了，算一次失败的尝试（原因 `process_exited`，不算存档的问题，所以不会触发自动回退；第五轮起即使退出前 HostGuard 已经报过一次读档失败，这次尝试的 `saveLoadFailed` 也是 `false`）。这时不由 Supervisor 重启（游戏由 `crash-monitor.sh` 或 Docker 拉起），只计数；到了 `SUPERVISOR_COOP_LOAD_RETRIES` 次照常 HALTED。“正在加载”记在 `state.json` 的 `coopLoadInProgress`（进程号、启动时间、存档、软件），所以 Supervisor 自己也跟着容器重启时，下次启动发现上一个进程没加载完就没了，也算一次。Supervisor 自己发起的重启、`docker stop` 都不算（清掉记录）。第六轮：`docker stop` 时 `run-as-steam.sh` 在给游戏发停止信号之前先写停止标记 `/run/puppy-stardew/stop-requested`（见下面“停止容器”），Supervisor 看到它以后，游戏退出一律不算，Supervisor 关闭时也直接清掉记录（以前游戏如果在 Supervisor 收到 SIGTERM 之前就退出了，会被算成 `process_exited`）。第五轮：记录里有这次容器运行的标识 `runId`（内核的 `boot_id` 加容器里 1 号进程的启动时间，`procs.containerRunId`）；Supervisor 关闭时游戏已经不在了，就在记录上标 `exitSeen: true`。下次启动时，记录来自**另一次**容器运行、又没有 `exitSeen`，说明 Supervisor 没机会看到游戏退出（整个容器被强制结束（`docker kill`，或 1 号进程被杀），或 `GAME_STOP_GRACE=0` 时的 `docker stop`），这时不算失败，只写一条日志并清掉记录。没有 `runId` 的旧记录（第四轮写的）照旧算；读不到 `boot_id` 或 1 号进程时 `runId` 为 `null`，也照旧算。只有游戏进程被杀（比如容器内存不够时内核通常只杀掉游戏）不在此列：Supervisor 看得到游戏没了，照样算一次 `process_exited`。
- IPC 版本（规格 §13）：Supervisor 只认 `schemaVersion` 为 `1` 的状态文件（`hostguard.js` 的 `SUPPORTED_SCHEMA_VERSIONS`）。缺少、不是数字（比如字符串 `"1"`）或者是别的数字时：中英文日志写一次、发一次 `ipc_schema_mismatch`（warn），之后当作没有 HostGuard（不判卡死、不看心跳），也不写命令文件（`/api/command` 等回 409 `ipc_schema_mismatch`）。状态文件恢复成支持的版本就自动恢复，并写一条日志；下次再不对再发一次。面板读文件时（Supervisor 没运行）也做同样的检查。

### 本机 REST API

- 只监听 `127.0.0.1:${SUPERVISOR_API_PORT:-18701}`（容器内），不在 compose 里映射端口。面板在同一容器里通过它调用。
- 每个请求都要带 `X-Supervisor-Token: <令牌>`。令牌：环境变量 `SUPERVISOR_API_TOKEN`；为空时 Supervisor 启动时生成随机令牌写到 `run/supervisor-token`（权限 600），面板从这个文件读。
- 写操作写审计日志 `logs/supervisor/audit.jsonl`：`ts`、`actor`（面板传 `X-Actor`，默认 `api`）、`action`、`args`、`result`。

| 方法与路径 | 说明 |
|---|---|
| `GET /api/status` | `{supervisor:{state,since,restarts:[...],halted,haltedReason,frozen,lastBackup,hostguardAutoLoad,udpListening,coopLoad:{loaded,failures,retries,udpCheck,afterRollback,autoRollback,lastAutoRollbackUtc,lastGoodLoadUtc,loadInProgress,...},ipcSchema:{supported,ok,found,mismatchSinceUtc},savesPresent,hostguardHeartbeatSeen,hostguardInstalled,hostguardNoHeartbeat}, hostguard:<状态文件内容或null；版本不支持时为null>, heartbeatAgeSeconds, watchdogOnly, degraded}`。`udpListening` 是 `true`/`false`，读不到端口表时是 `null`。`watchdogOnly`（第四轮）是状态文件的同名字段（`true`/`false`，没有状态文件时 `null`），`degraded` 是状态文件的 `degraded`（最多 50 项，没有时 `null`）；面板据此显示红色横幅。`supervisor.hostguardNoHeartbeat`（实跑后新增）：装了 HostGuard、这个游戏进程启动 `SUPERVISOR_HOSTGUARD_FIRST_HEARTBEAT_SEC` 秒后还没有心跳时为 `{sinceUtc（游戏进程启动时间）,seconds（到现在多少秒）,pid,detectedUtc,limitSeconds}`，其他时候 `null`；面板据此显示红色横幅 |
| `GET /api/events?limit=50` | `{events:[...]}`，最近的 HostGuard 事件（倒序），limit 1–500 |
| `GET /api/fingerprints?offset=0&limit=50` | `{total,offset,limit,items:[...]}`，按最后出现时间倒序 |
| `POST /api/command` | `{type,args}`，只透传上面命令白名单里的类型 |
| `POST /api/restart` | `{reason}`，走受限重启 |
| `POST /api/halt/clear` | 解除 HALTED |
| `POST /api/backup` | 立即备份 |
| `GET /api/backups` | `{backups:[{id,kind:"daily|season-end|manual|pre-restore|pre-restart",file,size,createdUtc,gameDate,save}]}`，`id` = 相对 `backups/hostguard/` 的路径 |
| `POST /api/restore` | `{id}`，按上面的恢复流程 |
| `POST /api/rules/reload` | 发 `reload_rules` 命令 |
| `POST /api/policy` | `{festivalPolicy,eventPolicy,ttlMinutes}`，发 `set_policy` |
| `POST /api/safe-mode/exit` | 发 `exit_safe_mode` |
| `POST /api/wake` | 解冻（实验性冻结） |
| `POST /api/notify/test` | 每个已配置的通知渠道发一条测试消息 |

### 备份

- 触发：HostGuard 的 `saved` 事件（每个游戏日一次）、每次重启前（`pre-restart`，不只是 L5）、恢复前（`pre-restore`）、API 或命令行（`manual`）。没装 HostGuard 时改为发现存档主文件被改写后做每日备份。
- 打包前等存档稳定：间隔 1 秒两次检查存档目录的总大小和最新 mtime 都不变，最多等 30 秒。
- 文件：`backups/hostguard/daily/<save>-<YYYYmmdd-HHMMSS>-<season><day>y<year>.tar.gz`；季末同时复制到 `backups/hostguard/season-end/`。有 HostGuard 时只看 `saved` 事件的 `isSeasonEnd`（刚结束的那一天是 28 日；存档本身带的是下一季 1 日的日期），不看存档日期；没有 HostGuard（发现存档文件变化做的备份）时按存档日期判断：过夜存档里已经是第二天的日期，所以存档日期是某季 1 日就算季末，第 1 年春 1 日（新农场）除外。打包的是 `Saves/<save>` 这一个存档文件夹，tar 里的路径是 `<save>/...`。
- 保留：`daily` 每个存档留最近 `BACKUP_DAILY_KEEP`（默认 14）个；`season-end` 在 `BACKUP_KEEP_SEASON_END=true`（默认）时永久保留，否则和 `daily` 一样按数量删；`pre-restart`、`pre-restore` 每个存档各留 20 个；`manual` 不自动删。
- 文件名里不知道游戏日期时省略最后一段；同一秒重名时加 `-2`、`-3`。
- 校验：备份后 `tar -tzf` 能列出，且包含 `<save>/<save>` 主文件；失败发 `backup_failed` 通知。
- 异地：`OFFSITE_BACKUP=none|rclone|rsync|command`（默认 none）。`rclone` 用 `OFFSITE_RCLONE_REMOTE`（需要用户自己装好 rclone 配置，镜像不自带 rclone 时给出警告）；`rsync` 用 `OFFSITE_RSYNC_TARGET`（ssh 目标）；`command` 用 `OFFSITE_COMMAND`，把备份文件路径作为第一个参数。异地失败只告警（`offsite_failed`），不影响本地备份；通知里只有退出码（或 `timeout`），rsync/ssh/rclone 自己的错误输出只写进本机的 Supervisor 日志，而且目标里的用户名、主机名和路径都打码。
- 磁盘：备份目录所在磁盘可用空间低于 `DISK_LOW_MB`（默认 1024）时发 `disk_low`。

### 通知

- 渠道：`NOTIFY_WEBHOOK_URL`（通用 JSON POST）、`NOTIFY_DISCORD_WEBHOOK_URL`（Discord 格式）、`NOTIFY_TELEGRAM_BOT_TOKEN` + `NOTIFY_TELEGRAM_CHAT_ID`。都为空就不发。邮件（SMTP）不实现，文档说明可以用通用 webhook 接邮件服务。
- 类型和级别：`stuck_detected` warn、`recovery_succeeded` info、`restart_performed` warn、`halted` critical、`fingerprint_repeated` warn、`backup_failed` error、`offsite_failed` error、`disk_low` warn、`coop_load_failed` critical（只通知时，或带“已进入 HALTED”）、`auto_rollback` critical、`ipc_schema_mismatch` warn、`safe_mode_entered` warn、`hung_detected` error、`watchdog_only` critical（第四轮：HostGuard 进入仅看门狗模式，写原因和缺的项，每个游戏进程一次）、`hostguard_no_heartbeat` critical（实跑后新增：装了 HostGuard，但游戏进程启动 `SUPERVISOR_HOSTGUARD_FIRST_HEARTBEAT_SEC` 秒后 HostGuard 还没有上报过状态，存档多半不会自己加载（`HOSTGUARD_AUTOLOAD=false` 时不写这句）；`Ipc.Enabled=false` 时不发；写分钟数、SMAPI 日志位置和怎么换回原来的做法，每个游戏进程一次）、`test` info。
- 停止时（SIGTERM）Supervisor 最多等 4 秒把还在发的通知发完再退出；恢复备份和自动回退的重启在停游戏前最多等 5 秒（`auto_rollback` 通知在停游戏之前发出）。
- 同一类型 5 分钟内合并（只发一次并在下一次带上合并数量）；critical 不合并。
- 文案中文（`NOTIFY_LANG=zh`，可改 `en`）。不得带凭据、令牌、完整 webhook 地址。

### 指标

不新开端口。Supervisor 每 15 秒把指标写到 `/home/steam/.local/share/puppy-stardew/metrics-supervisor.prom`，`status-reporter.sh` 输出时把它拼在原有指标后面（端口仍是 9090，默认只绑 127.0.0.1）。指标名照规格 §8.7，只是规格里的 `manager_*` 改叫 `supervisor_*`（规格的 Manager 在这里叫 Supervisor，见上面“名字说明”）：`hostguard_state{state}`、`hostguard_stuck_total{state,level}`、`hostguard_recovery_seconds`（histogram）、`hostguard_recovery_level_total{level}`、`hostguard_fingerprints`、`supervisor_restarts_total{reason}`、`supervisor_backup_last_success_timestamp`、`supervisor_coop_load_seconds`（histogram）、`game_day_number`、`idle_frozen`；另外加了 `supervisor_game_udp_listening`（UDP 24642 在监听为 1；读不到端口表时不输出）、`supervisor_coop_load_failures`（上次成功以来联机加载失败几次）、`supervisor_ipc_schema_ok`（状态文件版本不支持时为 0）、`supervisor_hostguard_heartbeat_seen`（这个游戏进程的 HostGuard 心跳收到过为 1，没装 HostGuard 或没有游戏进程时为 0）、`supervisor_hostguard_no_heartbeat`（实跑后新增：`hostguard_no_heartbeat` 的情况还在时为 1）。指纹 id 不当 label。

### 实验性空闲冻结（默认关）

`IDLE_FREEZE=false`（默认）。打开后：HostGuard 报 `IDLE_PAUSED`、在线 0 人持续 `IDLE_FREEZE_AFTER_SECONDS`（默认 600）→ 发 `save_now` → 对游戏进程 SIGSTOP；每 200 毫秒读 `/proc/net/udp` 和 `/proc/net/udp6` 里本地端口 24642（十六进制 `6042`）那一行的 `rx_queue`，非零就 SIGCONT；冻结超过 `IDLE_FREEZE_MAX_HOURS`（默认 24）就解冻做一次健康检查。冻结期间不判 HUNG。已知风险见 `docs/hostguard/decisions.md`。

## 环境变量总表（新增）

| 变量 | 默认 | 说明 |
|---|---|---|
| `SUPERVISOR_ENABLED` | `true` | |
| `SUPERVISOR_HEARTBEAT_TIMEOUT` | `60` | 秒。规格写 10 秒，这里默认放宽，避免游戏偶尔卡一下就被重启 |
| `SUPERVISOR_HOSTGUARD_FIRST_HEARTBEAT_SEC` | `300` | 实跑后新增：装了 HostGuard、游戏进程启动这么多秒后还没有一次心跳，就发 `hostguard_no_heartbeat`（只通知，不重启）。0 = 关，其他值 60–3600 |
| `SUPERVISOR_AUTO_RESTART` | `true` | 卡死和 L5 时是否自动重启 |
| `SUPERVISOR_RESTART_MAX` / `SUPERVISOR_RESTART_WINDOW` / `SUPERVISOR_RESTART_DELAY` | `5` / `3600` / `10` | |
| `SUPERVISOR_API_PORT` / `SUPERVISOR_API_TOKEN` | `18701` / 空 | |
| `SUPERVISOR_CHAT_RESTART_COOLDOWN` | `1800` | 实现时新增：两次聊天重启之间至少隔多少秒（0 = 不限制）；`!admin restart` 不受限制 |
| `SUPERVISOR_RESTORE_MAX_AGE` | `1800` | 实现时新增：恢复标记的有效期（秒） |
| `SUPERVISOR_COOP_LOAD_TIMEOUT` | `600` | 游戏启动多少秒后还没进入联机算一次失败 |
| `SUPERVISOR_COOP_LOAD_RETRIES` | `2` | 规格 §8.3：联机加载失败后重启几次再进 HALTED（0–20；0 = 只通知，以前的做法） |
| `SUPERVISOR_COOP_UDP_CHECK` | `true` | 实现时新增：装了 HostGuard 时，进入联机还要求 UDP 24642 在监听；`ALLOW_IP_CONNECTIONS=false` 时自动不看 |
| `SUPERVISOR_AUTO_ROLLBACK` | `false` | 规格 §8.4：存档加载不了时自动换回最近一份好的备份 |
| `SUPERVISOR_AUTO_ROLLBACK_WINDOW` | `86400` | 规格 §8.4：自动回退最多每多少秒一次（3600 秒到 365 天），时间记在 `state.json` |
| `SUPERVISOR_AUTO_ROLLBACK_SOFTWARE_CHECK` | `true` | 第四轮新增：上次正常加载以后软件变了（或没有正常加载的记录）就不自动回退（`software_changed`、`no_baseline`）；`false` = 不比较 |
| `UPDATE_SMOKE_TIMEOUT` / `UPDATE_SMOKE_INTERVAL` | `600` / `10` | 规格 §13：`./update.sh` 冒烟测试最多等多少秒、每隔几秒看一次。只给主机上的 `update.sh` 用（从环境或 `.env` 按文本读），不进容器 |
| `BACKUP_ON_GAME_DAY` | `true` | 每个游戏日存档后备份 |
| `BACKUP_DAILY_KEEP` / `BACKUP_KEEP_SEASON_END` | `14` / `true` | |
| `OFFSITE_BACKUP` 等 | `none` | 见上 |
| `DISK_LOW_MB` | `1024` | |
| `NOTIFY_*` | 空 | 见上 |
| `NOTIFY_LANG` | `zh` | |
| `IDLE_FREEZE` 等 | `false` | 实验性 |
| `HOSTGUARD_RUN_DIR` / `HOSTGUARD_DATA_DIR` | 见上 | 一般不用改 |
| `SUPERVISOR_STOP_MARKER_FILE` | `/run/puppy-stardew/stop-requested` | 第六轮新增，一般不用改（测试用）：Supervisor 从这里读 `run-as-steam.sh` 在 `docker stop` 时写的停止标记 |
| `ALLOW_IP_CONNECTIONS` | `true` | 启动时确保 `startup_preferences` 里 `ipConnectionsEnabled` 是 true；设 false 则改成 false。HostGuard 也看它（和游戏里的实际设置），用来决定聊天 `!admin` 能不能用，见文末“聊天命令” |
| `SKIP_GAME_UPDATE` | — | 不新增：游戏文件存在时 entrypoint 本来就不更新游戏 |
| `HOSTGUARD_ENABLED` | `true` | 实现时新增：`false` 停用 HostGuard，恢复原来的模组组合 |
| `DISABLE_AUTOHIDEHOST` | 空（自动） | 实现时新增：留空时启用 HostGuard 自动停用 AutoHideHost（避免对话框/传送/准备框冲突）、停用 HostGuard 时自动恢复；设 `false` 强制同时运行，`true` 始终停用 |
| `MODSTACK_BACKUP` / `MODSTACK_BACKUP_KEEP` | `true` / `10` | 实现时新增：切换模组组合前备份存档 |
| `HOSTGUARD_PANEL_RULES_EDIT` | `false` | 实现时新增：允许面板在线编辑规则表 |
| `VERSION_LOCK_ACTION` | `disable-hostguard` | 实现时新增：版本不一致时 `disable-hostguard` / `warn` / `stop` |
| `STEAM_CLEAR_SESSION` | `false` | 实现时新增：清掉保存的 Steam 登录会话 |
| `OFFSITE_TIMEOUT` | `1800` | 实现时新增：单次异地复制最长秒数 |
| `NOTIFY_SERVER_NAME` | 空 | 实现时新增：通知里显示的服务器名 |
| `GAME_STOP_GRACE` | `20` | 实现时新增：`docker stop` 时给游戏多少秒自己退出（0 = 旧做法，约 2 秒；1 按 2 算） |
| `STOP_GRACE_PERIOD` | `40s` | 实现时新增：compose 的 `stop_grace_period`；最坏情况下停容器要 `GAME_STOP_GRACE` + 15 秒（等游戏最多 `GAME_STOP_GRACE` + 10 秒，再等其他后台程序最多 5 秒），所以至少要比 `GAME_STOP_GRACE` 多 15 秒 |
| `GAME_UPDATE_SMAPI_REPAIR` | `true` | 实现时新增：`./update.sh game` 后 SMAPI 不完整时自动重装（`false` = 只提示）；已放进 compose |
| `PRE_GAME_RESTORE_TIMEOUT` | `900` | 实现时新增：游戏启动前执行恢复的时间上限（秒） |
| `GAME_SNAPSHOT_KEEP` | `3` | 实现时新增：游戏快照保留几份 |

完整列表（含范围和内部变量）见 [config-reference.md](config-reference.md)。

## HostGuard 新增配置（config.json）

在第一批的扁平开关之外，新增这些分组。默认值按规格 §14.1，和规格不一样的地方：

- 规格的 `policy.neverChoose` 默认关键词里没有“卖”，这里加上了（卖东西和买东西一样可能造成损失）。
- 规格的 `festival.warpLeadMinutes`、`festival.parkTile` 在这里叫 `Festival.WarpLeadMinutes`（默认 0，规格是 10）、`Festival.ParkTile`（默认 `null`）和 `Festival.ParkTileByFestival`（按节日 ID 覆盖，默认 `{}`）。组名用单数 `Festival`，因为第一批已经有布尔开关 `Festivals`。默认值都保持第一批的做法；游戏在节日开放时间之前不让进，所以 `WarpLeadMinutes` 大于 0 的实际效果是“开放时间一到、有玩家在线就进去，不等玩家先进”。`festival.safeModeAttend` 在这里叫 `SafeMode.FestivalAttend`。
- 规格的 `ipc.mode`、`ipc.port`、`ipc.token` 没有：只有文件 IPC，开关是 `Ipc.Enabled`（见 [decisions.md](decisions.md)）。
- 规格里没有、实现时新增的键：`Monitor.Enabled`、`Autopilot.Enabled`、`Thresholds.FestivalMaxSeconds`、`Thresholds.TransitionWithPlayersSeconds`、`Thresholds.AllReadySleepSeconds`、`Recovery.Enabled`、`Recovery.AllowRestart`、`Recovery.HoldMaxMinutes`、`Festival.ParkTileByFestival`、`SafeMode.FestivalAttend`、`Chat` 里除 `Prefix`、`CommandRateLimitPerMinute`、`SleepVote` 以外的键、`TestMode`。


```json
"Monitor":   { "Enabled": true },
"Policy":    { "FestivalPolicy": "attend", "EventPolicy": "play", "DefaultChoice": "first",
               "NeverChoose": ["buy","purchase","discard","trash","购买","丢弃","卖"] },
"Autopilot": { "Enabled": true, "InputIntervalMs": 500, "MaxRetriesPerSignature": 5,
               "DialogueAdvanceDelayMs": 1500, "PrivateEventDetection": false },
"Thresholds":{ "MenuSeconds": 10, "EventSeconds": 30, "FestivalSeconds": 60, "MinigameSeconds": 20,
               "TransitionSeconds": 45, "LoadingSeconds": 120, "AllReadySleepSeconds": 15,
               "FestivalMaxSeconds": 3000, "TransitionWithPlayersSeconds": 600 },
"Recovery":  { "Enabled": true, "LevelTimeoutsSeconds": [3, 10, 15, 15], "RepeatFingerprintThreshold": 3,
               "AllowRestart": true, "HoldMaxMinutes": 30, "WatchdogL4HoldMinutes": 5, "RestartWaitMaxMinutes": 15 },
"SafeMode":  { "Enabled": true, "FestivalAttend": false },
"Chat":      { "Enabled": true, "Prefix": "!", "CommandRateLimitPerMinute": 3, "Admins": [],
               "AdminRequiresSteam": true, "UnstickCooldownSeconds": 300, "RestartVote": true, "RestartCooldownMinutes": 30,
               "SleepVote": false, "EventCommand": true },
"Ipc":       { "Enabled": true },
"Log":       { "MaxFileMB": 10, "MaxFiles": 10 },
"TestMode":  false
```

`Policy.EventPolicy` 和第一批的 `SkipEvents` 的关系：房主自己触发的过场只有房主看得到（是私有的），第一批默认跳过它们（`SkipEvents=true`），这不影响玩家。`EventPolicy` 只管**共享**事件（节日、婚礼以外的多人可见事件）：`play` = 不跳、只等待和推进对话；`skip_private_only` = 只跳私有事件。

`TestMode=true` 时才接受 e2e 测试台用的额外命令（`test_console`、`test_sleep_host`），生产环境保持 false。

`Thresholds.FestivalMaxSeconds`、`Thresholds.TransitionWithPlayersSeconds`、`Chat.RestartCooldownMinutes`、`Recovery.HoldMaxMinutes`、`Chat.AdminRequiresSteam` 是实现时新增的，见文末。`Recovery.WatchdogL4HoldMinutes`（默认 5，0–1440，0 = 以前的做法：L4 下一刻就到 L5）和 `Recovery.RestartWaitMaxMinutes`（默认 15，1–1440，不能关）是第四轮新增的，见文末“事件”。`Chat.Admins` 只认玩家 ID（见文末）。

## 环境与兼容约束

- 所有 Node 代码：只用 Node 12 支持的语法和 API（不用 `?.`、`??`、`??=`、`fetch`、`AbortController`、`String.prototype.replaceAll`、`Array.prototype.at`、`node:` 前缀的模块名、`fs/promises`（Node 12 里是 `require('fs').promises`））。测试用 Node 12 跑一遍。
- C#：`HostGuard.Core` 只依赖 .NET 6 基础库和 `System.Text.Json`（不加第三方包）。游戏适配层可以用 SMAPI 自带的 Newtonsoft.Json。
- 所有新行为都有开关；没有 `HostGuard.dll` 时，Supervisor 不杀进程，其余行为和原来一样。
- 不得在日志、面板、通知里输出 Steam 凭据、面板密码、令牌、webhook 完整地址。

## 实现与约定的差异

下面是实现时有意和上面约定不同、或者约定没写清楚、实现时补上的地方。为什么这样做，见 [decisions.md](decisions.md)。各模块的细节以模块自己的 README 为准（`src/HostGuard/README.md`、`docker/supervisor/README.md`、`tests/e2e/README.md`）。

### 状态文件

- `snapshot.readyChecks` 是对象数组：`[{"name":"sleep","readyCount":1,"requiredCount":2,"hostReady":false,"isSleep":true}]`。读不到时是 `null`。
- 最外层多一个 `testMode`（布尔值），就是 `config.json` 的 `TestMode`。e2e 测试台据此判断能不能发测试命令，一般不用再加 `--assume-testmode`（`tests/e2e/README.md`）。
- `onlineCount`、`onlinePlayers` 在拿不到快照时是 `null`。`versions.rules` 在还没有成功加载过规则表时是 `null`。

### 命令

- `test_console` 不是调用 SMAPI 命令，而是 HostGuard 自己实现那 5 个命令的效果（SMAPI 4 去掉了 `ICommandHelper.Trigger`）。`world_setday` 1–28，`world_setyear` 1–1000，`world_settime` 600–2600 且只能往后调，`world_freezetime` 参数必须是 `1` 或 `0`。
- `done/` 里的 `error` 可能是：`unknown_type`、`test_mode_off`、`bad_args`（`result.reason` 说明哪个参数不对；文字读不出来时是 `unreadable_text`）、`rate_limited`、`exception`、`no_result`、`players_unknown`、`players_online`（带 `onlineCount`）、`not_loaded`、`invalid_rules`（带 `errors`）、`recovery_disabled`、`restart_not_allowed`、`no_ready_check`、`host_not_in_bed`、`not_in_festival`、`action_failed`（`result.reason` 是游戏层给的原因，比如 `protected_menu`、`not_whitelisted`、`festivals_disabled`）、`restart_not_requested`（见下一条）。
- `force_level` 指定 L5：真的写出了新的 `restart_requested` 时 `accepted: true`，`result` 是 `{"level":"L5","restartRequested":true}`；恢复到了 L5 但没有写出新的请求时 `accepted: false`、`error: "restart_not_requested"`，`result.reason` 是 `already_requested_in_episode`（这一轮恢复已经做过 L5 这一步）、`already_requested`（这个游戏进程今天已经请求过，重启没有发生）、`pending`（120 秒内刚请求过，合并了）或 `restart_loop`。
- 移到 `failed/` 的原因：`too_large`、`unreadable`、`bad_json`（JSON 坏了，或者文字不是合法的 UTF-16，比如单独的 `\ud800`）、`missing_id_or_type`、`exception`（处理这个文件时抛了没预料到的异常；`error` 事件的 `detail.error` 是异常类型）。一个坏文件不会挡住排在它后面的命令。同一个 `id` 第二次出现不再执行，直接写回第一次的结果，`command_received` 事件里 `duplicate` 为 `true`。
- `set_policy` 的 `ttlMinutes` 范围是 1–10080（7 天）。面板界面只允许填 1–1440，API 允许到 10080。

### 事件

- `escalate`：到 L4 时 `detail.level` 是 `L4`，`detail.reason` 是这次卡住的原因（比如 `no_progress`、`retries_exhausted`）。同一个游戏日第二次需要 L5 时，HostGuard **不写 `restart_requested`**，而是写一条 `critical` 级别的 `escalate`，`detail.level` 为 `L5`、`detail.reason` 为 `restart_loop`。Supervisor 收到后发 `stuck_detected` 通知，不进入 HALTED。“第二次”只看**之前的游戏进程**记下的 L5（重启真的发生过）。第六轮：同一个游戏进程对同一个存档的同一个游戏日只写一次这条 critical `escalate`（聊天里也只说一次）；之后再到这一步只记一条 `info` 级别的 `autopilot_action`（`action: recovery_level`，`detail.result: "restart_loop_repeat"`，带 `level`、`stuckState`、`dayNumber`），不写 `escalate`、不在聊天里说（Supervisor 不为它发通知）。换了游戏日或存档会再报一次。L4 的 `escalate` 照样写，Supervisor 每一轮照样发普通的“卡住”通知；这一轮的 L5 会是已经报过的 `restart_loop` 时，L4 那一步不在聊天里说“升级”。
- L4 `escalate` 的 `detail.restartRefusal`（第六轮）：L5 这一步不会写出新的 `restart_requested` 时说明原因：`restart_loop`、`already_requested`（这个游戏进程已经请求过，或请求还没处理完）、`already_requested_in_episode`（这一轮恢复已经做过 L5 这一步）；`restart_not_allowed` 只是保险，实际到不了（`Recovery.AllowRestart=false` 时最多到 L4）。会请求重启、或最高级别低于 L5 时是 `null`。这时 `detail.restartAfterMinutes` 也是 `null`（不会有重启，不写“N 分钟后重启”）。Supervisor 对 `restart_loop` 在“卡住”通知里写“这个游戏日已经自动重启过一次，这次不会再自动重启”，其他值不写进通知。
- 同一个游戏进程今天已经请求过一次重启（重启没有发生，比如 Supervisor 拒绝了）又需要 L5 时：这不算 `restart_loop`，也不再请求（否则 Supervisor 会按同一天两次 L5 进入 HALTED），只写一条 `warn` 级别的 `autopilot_action`（`action: recovery_level`，`detail.result: "restart_already_requested"`）。恢复停在 L5，按下面“在 L5 等重启”的上限结束（`Recovery.RestartWaitMaxMinutes`，`outcome: "restart_not_done"`）。第七轮起，这段等待和它结束后隔开的那段时间也只在房主状态或画面变了时提前结束，玩家上线下线、准备人数变化不算（例外：早先那次请求不到 120 秒时，这次算合并进了那次请求，和 `force_level` 的 `pending` 一样，按“在 L5 已经请求了重启、等 Supervisor”算，这段等待只在房主状态变了时提前结束，画面变化也不算；结束后隔开的那段时间照样看房主状态和画面）；这一轮 L4 的 `escalate` 带 `detail.restartRefusal: "already_requested"`，照样每轮写，但聊天里的“已经通知管理员”同一个游戏进程对同一个存档的同一个游戏日只说一次（和 `restart_loop` 一样）。读不到游戏日期时（第四轮）：同一个游戏进程只要请求过一次重启就不再请求；只有前后两次的日期都读得到、而且是不同的游戏日（或不同的存档），同一个进程才会再请求。
- 在 L5 等重启（第四轮）：这个游戏进程已经请求了重启（或者今天早先请求过、重启没发生）时，最多等 `Recovery.RestartWaitMaxMinutes`（默认 15 分钟，1–1440，不能关；`Recovery.HoldMaxMinutes` 是 0 时也算，两个取短的）。重启还没来（Supervisor 拒绝了、HALTED、关了自动重启），先写 `escalate`（`detail.level: "L5"`、`detail.reason: "hold_timeout"`、`detail.outcome: "restart_not_done"`，Supervisor 发“卡住”通知），再写 `recovery_end`（`outcome: "restart_not_done"`），自动驾驶重新开始；同一个游戏进程不会因此再写 `restart_requested`。约定原来写的是固定 15 分钟，实现成可配置、默认 15。第五轮起，L5 这一步**没有**请求重启时（同一游戏日第二次的 `restart_loop`；`Recovery.AllowRestart=false` 时恢复最多到 L4，到不了这一步）也受这个上限：到时先写 `escalate`（`detail.level: "L5"`、`detail.reason: "hold_timeout"`、`detail.outcome: "restart_refused"`），再写 `recovery_end`（`outcome: "restart_refused"`），之后和 `hold_timeout` 一样隔开一段时间；还卡着时新一轮恢复会再到 L4、再发“卡住”通知，也就是每隔这段时间提醒一次管理员。`Recovery.HoldMaxMinutes` 更短时按它结束（`outcome: "hold_timeout"`）。第六轮：这段“L5 没有请求重启”的等待，以及它结束后（`restart_refused`、`hold_timeout`，或按时间算卡住的原因下的 `situation_changed`）隔开的那段时间，只在房主状态或画面变了（菜单、对话框、问题数、剧情和剧情命令序号、小游戏、所在地点、游戏日期）时提前结束，和仅看门狗模式的 L4 等待一样；玩家上线下线、准备人数、游戏时间、房主站的格子都不算（以前有玩家进进出出时，大约每 2 分钟就开始新的一轮）。按时间算卡住的原因照旧不看任何变化。停在 L4 的恢复也一样（见下面“停住的恢复”）；在 L5 已经请求了重启的情况不变。第七轮：在 L5 发现这个进程早先请求过、重启没发生（`restart_already_requested`）时的等待也按这一条算（早先那次请求不到 120 秒时除外：那时算已经请求了重启，只在房主状态变了时提前结束；以前玩家进进出出时 2 小时里有 53 次 L4 `escalate`、108 条聊天提示）；请求了重启、等满 `Recovery.RestartWaitMaxMinutes` 没等到（`restart_not_done`）或等满更短的 `HoldMaxMinutes`（`hold_timeout`）结束后隔开的那段时间，也只在房主状态或画面变了时提前结束（下一轮也不会再请求重启）。
- 仅看门狗模式下到 L4 以后先等 `Recovery.WatchdogL4HoldMinutes`（第四轮，默认 5 分钟），给管理员时间处理，再到 L5。这时 L4 的 `escalate` 带 `detail.restartAfterMinutes`（这段等待的分钟数），Supervisor 的“卡住”通知里写“N 分钟内情况没有变化，接着会重启游戏”。等的时候房主状态或画面变了（菜单、对话框、剧情、小游戏、所在地点、游戏日期），这次恢复就结束（`recovery_end` 的 `outcome: "situation_changed"`，`detail.screenChanged`），不请求重启；第五轮起玩家上线下线、准备人数变化、游戏时间走动、房主站的格子都不算，不会让重启一直推后。`Recovery.HoldMaxMinutes` 不会提前结束这段等待（第五轮起，比它短也一样），等满就到 L5。管理员用 `force_level` 指定 L5 不受影响。
- 节日（第四轮）：`Festival.ParkTile` 站位记 `autopilot_action`，顶层 `action: "festival_park"`，`detail` 有 `result: "ok"`、`festivalId`、`tileX`、`tileY`。房主在节日入口的“等待其他玩家”框里时，过了关闭时间，或者节日策略变成 `skip`（管理员临时设置或进了安全模式），房主马上退出这个框，记 `autopilot_action`，顶层 `action: "festival_leave_gate"`，`detail` 有 `result: "ok"`、`reason`（`festival_closed` 或 `policy_skip`）、`festivalId`。
- `restart_requested` 的 `detail.reason`：恢复梯子是 `recovery_l5`，聊天投票是 `chat_vote`，`!admin restart` 是 `chat_admin`。以 `chat` 开头的不算 L5（不计入“同一游戏日 L5 次数”，也不进安全模式），也永远不会让 Supervisor 进入 HALTED（见下面 Supervisor 一节）。HostGuard 在 120 秒内不会重复写**同一种原因**的 `restart_requested`（三种原因各算各的），所以投票刚请求过重启时，管理员的 `!admin restart` 照样会写出去。写出 `restart_requested` 只是“请求”，Supervisor 可能拒绝（次数上限、HALTED、自动重启关闭、冷却），HostGuard 不知道结果。
- `saved` 的 `isSeasonEnd`：过夜存档时游戏日期已经变成第二天早上（睡过春 28 日，存档里是夏 1 日），所以不能在 `Saved` 时看日期。HostGuard 在 SMAPI `DayEnding`（日期还是旧的一天）时记下日期，`isSeasonEnd` = “刚结束的那一天是 28 日”。没有经过 `DayEnding` 的存档（比如白天的 `save_now`）不算季末。`season`、`day`、`year` 仍是存档里的（新的一天的）日期。
- `recovery_end` 的 `detail.outcome`：成功是 `recovered`，其他（`gave_up`、`situation_changed`、`hold_timeout`、`restart_not_done`、`restart_refused`（第五轮）等）都算没恢复。`situation_changed` 时另有 `detail.screenChanged`（第五轮，`true`/`false`）。
- 停住的恢复：恢复停在 L4（不允许重启）或在 L5 等重启时，自动驾驶是停着的。房主状态或画面一变，这次恢复马上结束（`situation_changed`）；第六轮起，停在 L4 的等待（`Recovery.AllowRestart=false`，或节日里、有玩家在线的过夜结算里最多到 L4）和仅看门狗模式的 L4 等待一样，只看房主状态和画面（菜单、对话框、问题数、剧情和剧情命令序号、小游戏、所在地点、游戏日期），玩家上线下线、准备人数、游戏时间、房主站的格子都不算（以前有玩家每 2 分钟进出一次时，2 小时里有大约 60 次 L4 `escalate`、120 条聊天提示），这样结束后隔开的那段时间也只在房主状态或画面变了时提前结束；房主恢复正常时照样马上结束（`recovered` 或 `situation_changed`）；第七轮起，因为有玩家在线的过夜结算（`noRestartReason: day_transition_players_online`）停在 L4 时，准备好的总人数比这次等待里见过的最多人数还多，`Recovery.HoldMaxMinutes` 从这一刻重新算（不结束这次恢复，不写新事件、不在聊天里说），这样玩家一个个慢慢准备好时不会被误报“30 分钟没人处理”；玩家上线下线、准备人数没有超过见过的最多人数时不重新算，所以有人反复进出也最多推后几次；第八轮起，重新算的只是 `HoldMaxMinutes` 的计时，这次等待的开始时间不变，所以仅看门狗模式下玩家都走了、限制解除以后，L4 的 `WatchdogL4HoldMinutes` 等待仍从真正开始等的时候算，不会因为准备人数涨过而推后重启；这条“准备人数创新高”的规则没有在真实游戏里验证过：过夜结算时在线的玩家大概都已经准备好了，准备人数很可能不会再涨，这条规则可能永远用不上（留着没有坏处）；不管怎样，过夜结算等满 `HoldMaxMinutes` 还卡着，就照样按 `hold_timeout` 报告；L0–L3 往上升的过程中任何变化照旧都算进展；在 L5 已经请求了重启、等 Supervisor 时只看房主状态变没变，画面变化不算（Supervisor 重启前提醒玩家，有人因此下线也会让画面变化）；等满 `Recovery.HoldMaxMinutes`（默认 30 分钟）还没人处理，先写 `escalate`（`detail.reason` 为 `hold_timeout`，`detail.level` 是当时的级别），再结束（`hold_timeout`），自动驾驶重新开始，同样的卡住在同样长的时间内不再开始新的恢复。这段时间里自动驾驶又放弃了（重试用完、没有安全选项、规则要求 `escalate`），不会马上开始恢复，但会记下来，状态显示 `STUCK`；时间到了、房主还在同一个状态，就马上开始新的一轮恢复并再通知管理员（像 `WAIT_SLEEP` 这种不按“多久没变化”算卡住的状态也一样）。这段时间结束时自动驾驶的重试次数也重新从零算。在线玩家变成 0 时重新检查“最多到 L4”的限制，允许的话继续到 L5。
- 有玩家在线的过夜结算里，玩家还停在出货单结尾页时，自动操作得到的是“等待”而不是“失败”，不消耗重试次数；重试用完、或没有安全的选项时也不开始恢复（写 `stuck_deferred`），只有超过 `Thresholds.TransitionWithPlayersSeconds` 才算卡住。
- Supervisor 的通知：`recovery_start` **不发**通知（大多数卡住几秒内就自己好了）；恢复升到 L4（`escalate`，文字里带原因）或恢复被关闭（`recovery_disabled`）时发 `stuck_detected`；`restart_loop` 发 critical 级别的 `stuck_detected`（不合并）；`hold_timeout`（任何级别）也发 `stuck_detected`；`recovery_succeeded` 只在这次卡住之前发过 `stuck_detected` 时才发。第五轮起 `stuck_detected` 带上 `escalate` 的 `detail.outcome`、`detail.restartAfterMinutes`、`detail.holdMinutes`：`restart_not_done` 时标题是“请求的重启没有发生”（critical，不合并），`restart_refused` 时是“房主卡住，没有自动重启”（第六轮起文字里只说同一个游戏日已经重启过一次，不再说“配置不允许”：`Recovery.AllowRestart=false` 时到不了 L5），`hold_timeout` 时写等了多少分钟没人处理，仅看门狗模式的 L4 写“N 分钟内情况没有变化，接着会重启游戏”（`detail.restartAfterMinutes` 是 `null` 时不写）。
- 自动 L5 的限制：节日里（`festival`），以及有玩家在线时的过夜结算（`day_transition_players_online`；读不到在线玩家名单时也按有玩家算），恢复最多到 L4，不会自动请求重启；`recovery_start`/`escalate` 的 `detail.noRestartReason` 写原因（Supervisor 不把它写进通知，通知里的原因是 `detail.reason`）。请求重启前会再检查一次。管理员用 `force_level` 指定 L5 不受这条限制，但受上面“同一游戏日”和“同一个游戏进程”两条限制。节日里只有菜单或对话框停着不动超过 `Thresholds.FestivalSeconds` 才算卡住；什么都没挡着时，在节日里待满 `Thresholds.FestivalMaxSeconds`（默认 3000 秒）才算。有玩家在线的过夜结算用 `Thresholds.TransitionWithPlayersSeconds`（默认 600 秒）代替 `TransitionSeconds`（读不到在线玩家名单时也用它）。
- 节日结束：节日超时后先试正常结束（结束对话）；正常结束 60 秒后节日还在进行，超时兜底可以强制结束；这时已经没有玩家在场，也直接强制结束。每个节日最多强制结束一次。

### 指纹

- 起始恢复级别和约定一样：达到门槛后提高一级（从 L1 开始），不会再往上加。
- 指纹 `id` 里包含游戏日期，同一种情况在不同日期是不同的指纹。但判断“反复出现”时不看日期：状态、菜单、事件、节日、地点、对话都相同的所有指纹，24 小时内的次数合在一起算（现实里一天可以过好几个游戏日）。
- `fingerprint_repeated` 在达到门槛后每次再卡住都会写。
- 最多保存 1000 条，每条最多记 50 个最近时间。

### 安全模式

- 额外文件 `logs/hostguard/safe-mode.json`：是否处于安全模式、进入原因、L5 记录（判断“同一游戏日第二次 L5”用，L5 记录保留 7 天、最多 20 条，只看 2 天内的）。每条 L5 记录有 `utc`、`dayNumber`、`saveName`、`instance`（写它的游戏进程的随机编号；旧文件里没有这一项的记录按“之前的进程”算）。
- L5 重启前先记下“重启后进入安全模式”，同时记下是哪个游戏进程记的（每个进程一个随机编号，另记进程号和启动时间备查）。只有**新的**游戏进程加载存档（`SaveLoaded`）后才进入安全模式；重启被拒绝、游戏还是原来那个进程时不进入，标记留给下一个进程。完整过完一个游戏日后自动退出。
- 安全模式下房主只做睡觉（白天传回床上）。节日：`SafeMode.FestivalAttend=false`（默认）时固定跳过（不看面板的临时节日策略），`true` 时照常按配置和面板的临时策略；事件（过场）策略不受安全模式影响。

### 聊天命令

- `Chat.Admins` 只认玩家 ID（一串数字，写成字符串）。任何人进服时都能起和管理员一样的名字，所以不认名字；写了名字的项启动时被忽略，SMAPI 日志里有警告。玩家在聊天里输入 `!whoami` 能看到自己的 ID。
- IP 直连开着时，用 IP 加入的玩家不经过 Steam 核对身份，可以冒用别人的玩家 ID。“开着”指：环境变量 `ALLOW_IP_CONNECTIONS` 是开（不设、空、认不出的值都算开），**或者**游戏里实际的设置（`Game1.options.ipConnectionsEnabled`）是开、或者读不到（`ip-connections.sh` 可能没改成功 `startup_preferences`）。环境变量是 false 而游戏里的设置是开或读不到时，SMAPI 日志里有一条警告。`Chat.AdminRequiresSteam=true`（默认）时，IP 直连开着就拒绝所有 `!admin` 命令；`Chat.Admins` 不为空而 IP 直连开着时，启动时 SMAPI 日志里有警告。网页面板不受影响。
- `!restart` 投票通过时 HostGuard 只是写出请求，聊天里说“已请求重启，管理程序允许的话会重启”（文案键 `restart_vote_requested`，以前叫 `restart_vote_passed`）；Supervisor 可以拒绝。投票要超过在线玩家（不算房主）的一半，而且有 2 人或更多在线时至少 2 票；只有 1 人在线时 1 票就行（人数不知道时按 2 票）。两次聊天重启之间至少隔 `Chat.RestartCooldownMinutes`（默认 30 分钟，0 = 不限制），时间记在 `logs/hostguard/chat-restart.json`，重启后照样算。`!admin restart` 不受这个冷却限制，但会重新开始计时；Supervisor 的 `SUPERVISOR_CHAT_RESTART_COOLDOWN` 也同样不拦它（见下面 Supervisor 一节），只有 Supervisor 的重启次数上限照样算。

### 规则表

- 最外层除了 `version`、`rules`，还可以有 `note`。每条规则还可以有 `enabled`（默认 `true`）。不认识的字段一律报错。
- 允许 `//` 注释和末尾多余的逗号。
- `park` 的 `location` 可以不写（表示当前地点）；`warp` 必须写。`tile` 每个数 0–10000，`choose.index` 0–20，`wait.seconds` 1–3600，`notify.message` 最多 200 字符。
- `match.state` 比较的是基础状态（`IN_MENU` 等），写 `STUCK`、`RECOVERING`、`SAFE_MODE` 永远匹配不上。
- 规则在两个地方用：平时的自动驾驶，以及恢复梯子的 L1。
- 面板在线编辑（默认关闭）：保存前校验，旧文件留 `rules.json.bak`，历史放在 `logs/hostguard/rules-history/`（最多 50 份），每次保存和回滚写 `logs/supervisor/audit.jsonl`。

### Supervisor

- 心跳超时在 `BOOT`、`LOADING`、`DAY_TRANSITION` 时放宽到 2 倍。
- 第一次重启（窗口内）没有等待；之后间隔 `SUPERVISOR_RESTART_DELAY × 2^(n-1)`，最多 300 秒。
- 重启原因：`hung`、`l5`、`chat`、`api`、`restore`、`coop_load`（联机加载失败后再试，和 `hung` 一样算自动重启）。HALTED 的原因多了 `coop_load_failed`。`restore` 不计入次数上限，也不受 HALTED 限制。`hung` 在等待期间如果收到同一个游戏进程的新心跳，就取消重启。
- 聊天请求的重启（`chat`）：算进窗口内的总次数，但判断“自动重启超过上限、要不要进 HALTED”时不算，所以**永远不会因为聊天重启进入 HALTED**。总次数到上限、处于 HALTED、自动重启关闭，或距离上次聊天重启不到 `SUPERVISOR_CHAT_RESTART_COOLDOWN` 秒（默认 1800，记在 `state.json`）时，这次不重启，写日志并在聊天里说明。冷却时间只拦投票（`chat_vote`）；`!admin restart`（`chat_admin`）不受冷却限制，但照样算进总次数、照样在上限时被拒绝，并重新开始冷却计时。HostGuard 自己也有冷却（`Chat.RestartCooldownMinutes`，默认 30 分钟，记在 `logs/hostguard/chat-restart.json`）。
- 停止游戏之前：先做 `pre-restart` 备份，把重启历史写进 `state.json`，再发 `restart_performed` 通知（最多等 5 秒），最后才发 SIGTERM。默认模式（`ENABLE_CRASH_RESTART=false`）下游戏一停整个容器就退出，Supervisor 也跟着退出，所以要先写好、先发出去。用 Supervisor 时建议设 `ENABLE_CRASH_RESTART=true`，这样只重启游戏，面板、Supervisor、中继都不跟着重启。
- 恢复标记登记后超过 `SUPERVISOR_RESTORE_MAX_AGE` 秒（默认 1800）还没执行就作废：改名为 `restore-pending.expired.json` 并发通知。
- `cli.js apply-pending-restore` 不写 `state.json`（Supervisor 可能同时在运行），结果写到 `logs/supervisor/restore-result.json`，由运行中的 Supervisor 接收后删除；执行期间有锁文件 `restore-running.json`。
- 恢复的两次改名之间被打断时，命令行工具和 Supervisor 启动时都会检查 `Saves/` 里留下的 `.puppy-restore-old-*`：存档文件夹不见了就改回去并发通知；解压用的临时文件夹直接删掉。
- 解除 HALTED 时清空每个游戏日的 L5 计数，重启次数也重新开始算。
- 命令行（第四轮，给主机上的 `update.sh` 用）：`cli.js smoke-check [--halted-before <ISO 时间|none>]`：装了 HostGuard、`supervisor.hostguardNoHeartbeat` 有值时回 `FAIL hostguard_no_heartbeat`（实跑后新增；`update.sh` 把这一个当 `WAIT` 接着等，第一次启动慢的好镜像在 `UPDATE_SMOKE_TIMEOUT` 内还能通过，到时还是它才算失败、换回旧镜像；别的 `FAIL` 照旧马上算失败）；`none` 表示更新前没有 HALTED，这时现在的 HALTED 一定是新镜像带来的（`FAIL`）；给了时间而且和现在的 `haltedSince` 一样，回 `HALTED_BEFORE`（更新前就有）；不给或 `unknown` 时按以前的办法比较 HALTED 时间和 Supervisor 的启动时间。`cli.js halt-info` 输出 `HALTED <haltedSince> <原因代码>` 或 `NOT_HALTED`（先问运行中的 Supervisor，问不到读 `state.json`）。`cli.js auto-rollbacks [--since <ISO 时间>]` 每次自动回退输出一行 `AUTO_ROLLBACK <时间> <存档> <备份 id>`，没有时输出 `NONE`（读 `state.json` 的 `autoRollbacks`）。
- Supervisor 自己由 `supervisor_run_loop` 运行，退出后自动拉起（间隔 5 秒起，最多 300 秒），输出在 `logs/supervisor/console.log`。
- API 的状态码：`/api/command` HostGuard 接受 200、拒绝 409、10 秒没处理 504；`/api/restart` 202 / 409 / 429；`/api/restore` 202 / 404 / 422；请求体超过 64 KB 回 413；令牌不对 401。

### 面板

- 面板自己的接口在 `/api/hostguard/*`（`status`、`overview`、`events`、`fingerprints`、`snapshots`、`backups`、`backups/download`、`backup`、`restore`、`restart`、`halt/clear`、`safe-mode/exit`、`wake`、`notify/test`、`policy`、`command`、`rules`、`rules/validate`、`rules/reload`、`rules/rollback`），再由服务器端转给 Supervisor。`restore`、`restart`、`command` 里的 `force_level` 要带 `confirm:true`。
- 面板只透传这些命令：`force_level`、`dump_snapshot`、`ready_host`、`warp_host_bed`、`start_festival_event`、`chat_say`。
- Supervisor 没运行时，面板直接只读 HostGuard 的文件。
- `GET /api/hostguard/status` 和 `overview` 顶层多了 `watchdogOnly`（`true`/`false`/`null`）和 `degraded`（字符串数组，最多 50 项，每项最多 120 字符），先取 Supervisor 的同名字段，没有时取状态文件里的（第四轮）。实跑后又多了 `hostguardNoHeartbeat`：Supervisor 的 `supervisor.hostguardNoHeartbeat` 检查过以后的 `{sinceUtc,seconds,pid,limitSeconds}`，没有或 Supervisor 没运行时 `null`（只有 Supervisor 知道游戏进程的启动时间）；有值时“房主状态”页顶上显示红色横幅“HostGuard 没有上报状态”，写明存档多半不会自己加载（按 `supervisor.hostguardAutoLoad`：`false` 时不写这句）、可能是 HostGuard 或 HostGuard.Core 没启动、看哪个 SMAPI 日志、怎么换回原来的做法。`watchdogOnly` 为 `true` 时“房主状态”页顶上显示红色横幅，写明自动处理都没开、卡住时只通知并在一段时间后重启，并列出 `degraded` 里的项。
- 上游面板只有一个管理员密码，登录令牌都带 `admin` 角色，所以“只有管理员能操作”在现在等于“登录了就能操作”。
- 备份下载用的 60 秒令牌（带 `purpose`）只能用来下载，不能当登录令牌用。
- `/api/hostguard/*` 的请求体最多 2 MB（超过回 413），在面板全局的 70 MB 解析之前生效。
- `policy` 的 `ttlMinutes` 接口允许 1–10080，页面上只让填 1–1440。
- 规则表的检查和 HostGuard 完全一样（同样的文件 HostGuard 接受，面板也接受；HostGuard 拒绝的，面板也拒绝）。面板自己另外限制文件最大 256 KB、最多 500 条规则。

### 部署

- 版本锁定：支持的版本写在 `docker/versions.env`；`VERSION_LOCK_ACTION`、`GAME_BUILD_PIN`、`GAME_BUILD_STRICT` 决定不一致时怎么办；结果写 `data/logs/version-lock-status.txt`。`./update.sh game | game-snapshot | game-snapshots | game-rollback | game-accept | restore-saves` 是手动升级和回滚的入口。
- 模组组合切换（`HOSTGUARD_ENABLED`、`DISABLE_AUTOHIDEHOST` 等）前先备份存档到 `backups/modstack/`，停用的模组改名为 `Mods/.<名字>.disabled`，记录在 `data/logs/modstack-history.log`。
- `rules.json`、`messages.json` 的复制规则：用户改过的绝不覆盖，新版本放 `.new`（见 `docker/mods/HostGuard/README.md`）。默认的两个文件放在仓库的 `docker/mods/HostGuard/` 里，随镜像一起构建；改了 `src/HostGuard/` 里的那两份之后，用 `build.sh --data-only` 同步过去。
- Steam：登录会话保存在 `data/steam`，下载完可以删掉 `STEAM_PASSWORD`；`STEAM_CLEAR_SESSION=true` 清掉会话。
- 停止容器：`docker/scripts/run-as-steam.sh` 做 1 号进程，`docker stop` 时把 SIGTERM（先 SIGCONT）直接转给 steam 用户那一层（`crash-monitor.sh`，或 `ENABLE_CRASH_RESTART=false` 时的游戏本身），最多等 `GAME_STOP_GRACE + 10` 秒；`crash-monitor.sh` 再转给游戏，最多等 `GAME_STOP_GRACE` 秒（默认 20，小于 2 按 2 算，避免一收到停止信号就强制结束），然后退出、不再重启。先给游戏这一层发信号，紧接着给 Supervisor 发 SIGTERM（它不再监视，不会把停止当成崩溃；被冻结的游戏由 `run-as-steam.sh` 给整个 steam 阶段发 SIGCONT 解冻）；游戏停下后，其余 steam 阶段的程序（面板、辅助脚本）再收到 SIGTERM，最多再等 5 秒，还没退出就 SIGKILL。Supervisor 收到停止信号时删掉自己没打完的备份临时文件（`backups/hostguard/*/.tmp-<进程号>-*`），下次启动时也会删掉中断留下的（进程已不在或超过 1 小时的）。所以最坏情况是 `GAME_STOP_GRACE + 15` 秒；compose 的 `stop_grace_period` 是 `${STOP_GRACE_PERIOD:-40s}`，至少要比 `GAME_STOP_GRACE` 多 15 秒。`GAME_STOP_GRACE=0` 回到旧做法（`runuser` 做 1 号进程，游戏约 2 秒后被强制结束）。
- root 阶段的加固：以 root 运行或被 root 加载的脚本（`entrypoint.sh`、`run-as-steam.sh`、`deploy-lib.sh`、`set-resolution.sh`、`init-container.sh`）放在 `/usr/local/lib/puppy-stardew/`，root:root 755，steam 用户改不了；镜像的 ENTRYPOINT 和 compose 里 `stardew-init` 的 entrypoint 都指向这里。Xorg 的配置 `10-monitor.conf` 也归 root。面板写的 `runtime.env`（steam 用户可写）一直是按文本解析、不 source；root 阶段只取一份白名单里的变量（分辨率、性能模式、`USE_GPU`、`GAME_STOP_GRACE`），其余变量（如 `PATH`、`LD_PRELOAD`、`RUN_AS_USER`、`HOSTGUARD_RUN_DIR`）到 steam 阶段才读。`USE_GPU` 留在白名单里，因为面板的“Use GPU”开关写的就是 `runtime.env` 里的它，而 Xorg 只能由 root 启动；为它做的 root 操作另外加固：Xorg 日志写到 `/var/log`（不写进 steam 的主目录）；`/tmp/.X11-unix` 用之前先检查，是符号链接或文件就删掉，不归 root 的目录挪开，再建成 root 自己的 1777 目录，做不到就跳过 Xorg。root 阶段读 `runtime.env` 时，文件路径里有符号链接就不读。`HOSTGUARD_RUN_DIR`、`HOSTGUARD_DATA_DIR`、`SUPERVISOR_DATA_DIR` 在 root 阶段只有解析符号链接后仍在 `/home/steam/.local/share/puppy-stardew/` 里面才会创建和 chown，否则跳过并写日志。root 用的每一条路径（这个基础目录本身、`run/commands` 和它的子目录、`web-panel/data`、init 容器建的数据目录）只要任何一段是符号链接就整条跳过并警告（`deploy-lib.sh` 的 `puppy_path_is_literal`、`puppy_root_mkdir`、`puppy_root_chown_tree`）；chown 一律不跟随符号链接，也不改有多个硬链接的普通文件（防止通过硬链接改到别处 root 的文件）。`run-as-steam.sh` 的目标用户固定是 steam，`RUN_AS_USER` 只在测试时（同时设置 `PUPPY_TEST_ALLOW_RUN_AS_USER=1`）才有效，而且不能是 root。
- 游戏启动前执行恢复的时间上限是 `PRE_GAME_RESTORE_TIMEOUT`（默认 900 秒）。
- 游戏快照：保留最新的 `GAME_SNAPSHOT_KEEP` 份（已放进 compose，可以在 `.env` 里改），锁定版本最新的那一份另外保留、永远不会被自动删；做快照后整份压缩包读一遍检查；恢复时先解压到 `data/game` 里的临时目录，成功后再替换。
- 停止容器补充（第四轮）：steam 阶段自己结束（游戏或 `crash-monitor.sh` 自己退出，不是 `docker stop`）时，`run-as-steam.sh` 也给 Supervisor、面板等后台程序发 SIGTERM，最多等 5 秒再 SIGKILL，退出码照旧。这时这些程序已经不在 `runuser` 下面了，所以它在等待期间每 2 秒记一次 steam 阶段的进程。第五轮：每次只调用一次 `ps -e -o pid=,ppid=,uid=,args=`，用 awk 找出 steam 用户在 `runuser` 或本脚本下面的进程，加上上次记下、现在还在运行的；只记还在运行的进程，列表不会随运行时间变长（以前会记下见过的每一个进程，包括后台循环里的每个 `sleep`，几小时后停止时光查进程就要很久）。`docker stop` 时先给游戏发信号，再查找其他进程，游戏的收尾时间不被占用。
- 停止容器补充（第六轮）：扫描结果的两行各以一个字母开头（`A` 所有 steam 阶段进程，`S` 其中的 Supervisor）。以前没有 Supervisor 在运行时（`SUPERVISOR_ENABLED=false`，或 Supervisor 退出后在等重启），空的第二行被命令替换去掉，所有进程都被当成 Supervisor，和游戏一起收到 SIGTERM（Xvfb、面板、`crash-monitor.sh` 的停止看门狗），不理 SIGTERM 的游戏要到最后才被强制结束。现在其他程序一定在游戏停下以后才收到 SIGTERM。另外，`docker stop` 时 `run-as-steam.sh` 在给游戏发信号**之前**写停止标记 `/run/puppy-stardew/stop-requested`（内容是信号名，只用 shell 内建命令写，不开新进程）。这个目录是 root 自己的（755），`run-as-steam.sh` 启动时建好、删掉上一次运行留下的标记；目录不是 root 自己的、是符号链接或建不了，就不用标记（写一行日志）。第七轮起，目录归 root 但组或其他用户也能写（比如在那里挂了 tmpfs，默认是 1777）时，启动时（steam 阶段开始之前）先 `chmod go-w`，去不掉就不用标记（写一行日志）；停止时只在标记的位置什么都没有时才写（用 noclobber），那里已经有东西就不写、写一行日志，照样马上给游戏发信号。第八轮更正：让 steam 用户放不进符号链接或管道文件的，是启动时检查的目录权限（归 root，组和其他用户不能写）；写之前的检查和 noclobber 只防 root 自己留下的东西，bash 的 noclobber 只在文件不存在时才用 O_EXCL，已有的符号链接会被跟着写、管道文件会被打开，所以挡不住“检查之后、写之前”才出现的东西。root 从不读这个目录里的东西。Supervisor（steam 用户）只读它（`SUPERVISOR_STOP_MARKER_FILE`，一般不用改）：文件存在、而且不早于容器 1 号进程的启动时间，就说明正在 `docker stop`，之后看到的游戏退出不算联机加载失败，关闭时也清掉“正在加载”的记录。steam 阶段自己结束（不是 `docker stop`）时不写标记，游戏退出照旧算。`GAME_STOP_GRACE=0`（`exec runuser`）时也没有标记，按第五轮的办法处理。
- `./update.sh` 第四轮的改动（下一条是原来的做法，这里只写不同的地方）：回退点只会是**通过了检查的镜像**。构建前把现在的 `:local` 另打标签 `:candidate-prev`（不再直接覆盖 `:previous`），但只在它的镜像 ID 记在 `data/.update-state` 里（`VERIFIED_SERVER_IMAGE`、`VERIFIED_MANAGER_IMAGE`、`VERIFIED_UTC`、`VERIFIED_HOW`，按文本读，不 source）时才打；第一次用（没有这个文件）时，现在的镜像算通过，先记下来。检查通过：记下新镜像的 ID，`:candidate-prev` 改成 `:previous` 并删掉这个标签。检查没通过或者 `docker compose up -d` 本身失败（`FAIL compose_up_failed`，比如新的 `stardew-init` 出错）：换回 `:candidate-prev`（没有就用 `:previous`），再 `up -d`。`--no-smoke`、`--no-rollback`、更新前就有的 HALTED：新镜像留着但不记为通过，`:candidate-prev` 照样改成 `:previous`。所以以前用 `--no-rollback` 留下的坏镜像，下次更新不会变成回退点。重建容器之前用 `cli.js halt-info`（容器没在运行时读 `data/logs/supervisor/state.json`）记下当时是不是 HALTED，传给 `smoke-check --halted-before`。检查结束后用 `cli.js auto-rollbacks --since <步骤 4 的时间>` 列出这段时间里 Supervisor 自动回退过的存档。没有 Supervisor 时看 UDP 端口改成 `cat /proc/net/udp /proc/net/udp6 2>/dev/null | awk ...`（没有 IPv6 时 `/proc/net/udp6` 不存在，以前 awk 会直接出错，检查永远不过）。
- `./update.sh`（代码更新，规格 §13）：`git pull --ff-only` 前记下当前提交；备份 `data/saves/`；构建前把 `puppy-stardew-server:local`、`puppy-stardew-manager:local` 另打标签 `:previous`（第四轮起是 `:candidate-prev`，见上一条）；`docker compose build`、`up -d`；然后冒烟测试，最多等 `UPDATE_SMOKE_TIMEOUT` 秒（默认 600）：容器在运行、没在反复重启，而且 Supervisor 开着时 `cli.js smoke-check` 回 `OK`（装了 HostGuard 时要进入联机且 UDP 24642 在监听；没有存档或关了自动加载时，收到心跳就算；没有 HostGuard 时看游戏进程和 UDP 端口），Supervisor 关着时看游戏进程和 UDP 端口。不通过就把 `:previous` 打回 `:local` 再 `up -d`，中英文说明“镜像退回了、git 代码没退回”，并打印退回代码的 `git checkout <旧提交>` 命令，退出码非 0。`--no-smoke` 不测，`--no-rollback` 只报告不退回。更新前就已经是 HALTED 的不算新镜像的问题：不退回，提示先解除。只有通过后才删掉没有标签的旧镜像。
- `backup.sh`（规格 §8.5）：容器在运行、Supervisor 开着时，转调 `docker compose exec -T -u steam stardew-server node /home/steam/supervisor/cli.js backup-now`，备份放在 `data/backups/hostguard/manual/`（Supervisor 的备份，只备份当前存档）；失败时退出码 1，并提示可以用 `./backup.sh --legacy`。容器没在运行、Supervisor 关着、或者加 `--legacy` 时，和以前完全一样（在主机上把 `data/saves` 打包到 `./backups/`，留 7 份）。
- `quick-start.sh` 用 `docker compose up -d --build` 在本地构建镜像（以前是 `pull`，但镜像名是 `:local`，拉不到）。
- `game-update.sh` 更新后检查 SMAPI 文件是否完整，不完整就按 `entrypoint.sh` 的方法重装（`GAME_UPDATE_SMAPI_REPAIR=false` 时只提示）。
- 中继：只实现了 `relay-frp`；`relay-wg` 和 `overlay` 只写文档。

### 规格里没做的

规格里有、实现里没有（或者做法不同）的几项。实际做法和原因见 [decisions.md](decisions.md) 最后一节的表。

- §8.3 联机加载失败：没有 `coop_load` 命令。加载本身还是 HostGuard 在游戏进程里做（`CoopAutoLoader`，进程内最多 3 次，每次 120 秒），Supervisor 看结果，失败就按上面“联机加载”那条重启、最后进 HALTED。“UDP 24642 在监听”只在装了 HostGuard、开着 IP 直连时作为判据。
- §8.4 自动回退：做了，但默认关（`SUPERVISOR_AUTO_ROLLBACK=false`），而且只在每次失败都是同一个存档加载失败时才回退；上次正常加载以后软件变了（或没有正常加载的记录）也不回退（第四轮）。
- §8.5 `backup.sh`：转调的是 Supervisor 的 `cli.js backup-now`（规格里叫 Manager），只备份当前存档；上游面板的自动备份（`ENABLE_AUTO_BACKUP`，`data/backups/` 根目录）照旧。
- §13 `update.sh` 回滚：只退回镜像，不退回 git 代码（会打印命令）；冒烟测试不等玩家加入，只看游戏在运行、联机已打开。回退点是最后一个通过检查的镜像（第四轮，`data/.update-state`）。
- §7.7、§14.1 `festival.warpLeadMinutes`、`festival.parkTile`：做了，名字和默认值不同（见上面“HostGuard 新增配置”）；默认关，开了也要在游戏里逐个节日验证（站位不检查那一格能不能站）。
- §7.13 BotClient 模式（测试用的第二个游戏实例）：没做。e2e 测试台的 T2 场景要你自己提供测试客户端和它的驱动程序（`E2E_BOT_CMD`），没有时 T2 场景显示为“跳过”（`tests/e2e/README.md`）。
- §9.1 指纹点开看截图：没做。没有截图，只有状态快照（`dump_snapshot`）。
- §10.1 空闲冻结的档 1（暂停 + 降低更新频率）：没做。只有档 0（游戏自己暂停，默认）和档 2（`IDLE_FREEZE`，默认关）。
- §8.6 邮件（SMTP）通知：没做。要邮件就把 `NOTIFY_WEBHOOK_URL` 指向能把 webhook 转成邮件的服务；原因是不想在容器里保管 SMTP 账号密码、处理加密连接和退信。
- §7.10、§9.1 安全模式下从面板临时让房主进节日：没做。`SafeMode.FestivalAttend=false`（默认）时，安全模式下节日策略固定是“跳过”，面板的临时节日策略（`set_policy`）不起作用，要进节日只能把它改成 `true` 并重启游戏；`SafeMode.FestivalAttend=true` 时，安全模式下节日照常按配置和面板的临时策略。事件（过场）策略不受安全模式影响。要在 `false` 时从面板放开，得先定义它和安全模式退出、策略过期的关系并在游戏里测试。
