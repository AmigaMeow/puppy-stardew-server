# HostGuard

让无人值守的房主不再卡住的 SMAPI 模组，专为 Puppy Stardew Server 写。
大部分做法改编自 [JunimoServer](https://github.com/stardew-valley-dedicated-server/server)（MIT），
改编的文件和许可证全文见仓库根目录的 `THIRD_PARTY_NOTICES.md`。

A SMAPI mod that keeps the unattended host from getting stuck. Most of the logic is
adapted from JunimoServer (MIT); see `THIRD_PARTY_NOTICES.md`.

## 它做什么

| 功能 | 说明 | 开关 |
|---|---|---|
| 重启后自动联机加载 | 在标题画面直接用联机模式（`multiplayerMode = 2`）加载存档，不用再开 VNC 点 CO-OP → Load。加载后 10 秒若联机服务没起来，会补一次启动，并检查 UDP 24642 是否在监听。 | `AutoLoad` / `HOSTGUARD_AUTOLOAD` |
| 节日 | 在线玩家都走进节日入口后，房主自动跟进；然后按倒计时自动开始主活动（彩蛋、花舞、夏威夷宴会汤、月光水母、展览评分、冰钓），玩家都准备离开或全部下线时结束节日；另有按真实时间计的超时兜底。没有玩家在线时房主不进节日。可选：节日开放后房主先进场（`Festival.WarpLeadMinutes`）、进场后站到指定格子（`Festival.ParkTile`），见下文。 | `Festivals` / `HOSTGUARD_FESTIVALS`；`Festival` 组 |
| 不可跳过的过场 | 跳过会卡住房主的过场（节日和婚礼除外），并关掉弹出的对话框。 | `SkipEvents` / `HOSTGUARD_SKIP_EVENTS`；关对话框是 `DismissDialogues`（只能在 config.json 里改） |
| 婚礼 | 让房主配合完成婚礼的“等待其他玩家”步骤，避免玩家卡住。 | `HandleWeddings` / `HOSTGUARD_WEDDINGS` |
| 中文聊天提示 | 节日倒计时等提示默认中文，并给消息打上中文语言标记，手机和电脑上都能显示汉字。 | `Language` / `HOSTGUARD_LANG`（`zh` 或 `en`） |
| 卡住检测（1.0 起） | 每秒看一次房主在做什么（菜单、过场、节日、睡觉、过夜……），写进状态文件，某个状态停太久就算卡住。 | `Monitor.Enabled` |
| 自动驾驶（1.0 起） | 房主身上弹出的菜单、对话、可跳过的过场，按规则表（`rules.json`）自动点掉；玩家都睡了时让房主也去睡。 | `Autopilot.Enabled` |
| 自动恢复（1.0 起） | 卡住后一级一级往上试，见下文“恢复的几级”。 | `Recovery.Enabled`，重启另看 `Recovery.AllowRestart` |
| 安全模式（1.0 起） | 因为卡住（L5）重启之后进入：房主只睡觉，默认不进节日。完整过完一个没卡住的游戏日后自动退出，也可以用 `!admin safemode exit` 或面板退出。 | `SafeMode.Enabled`、`SafeMode.FestivalAttend` |
| 聊天命令（1.0 起） | 玩家在游戏聊天里输入 `!help` 等命令，见下文。 | `Chat.Enabled` |
| 和 Supervisor 通信（1.0 起） | 写状态文件、读命令文件（Web 面板的按钮走这里）。 | `Ipc.Enabled` |

## 恢复的几级（1.0 起）

房主卡住后从 L0 开始（同一种卡住 24 小时内出现满 `Recovery.RepeatFingerprintThreshold` 次时，从 L1 开始），每一级等 `Recovery.LevelTimeoutsSeconds` 里的秒数，没好转就升一级。中途画面有变化就重新计时；房主恢复正常 5 秒后结束。

| 级别 | 做什么 |
|---|---|
| L0 | 只再看一次，不动手 |
| L1 | 用规则表（`rules.json`）里匹配这个画面的那条规则（确认、关闭、选择、传送等） |
| L2 | 通用办法：关菜单、推进对话，再按 Esc、Enter（画面上有问题选项时不按，免得选错）；只有确定是房主私有的过场才跳过 |
| L3 | 把房主传送回床上（节日、过夜结算、加载中不做） |
| L4 | 在聊天里告诉玩家，写 `escalate` 事件，由 Supervisor 通知管理员 |
| L5 | 请 Supervisor 重启游戏（`restart_requested`），重启后进入安全模式 |

- **节日里不会自动重启**：节日里卡住只走 L1、L2，然后停在 L4 等管理员（不走 L3、不走 L5）。节日本身“没变化”是正常的（时间停着，房主站着等玩家），只有菜单或对话框停着不动超过 `Thresholds.FestivalSeconds`（默认 60 秒）才算卡住；什么都没挡着时，只有在节日里待了超过 `Thresholds.FestivalMaxSeconds`（默认 3000 秒）才算，这比第一批节日代码自己的超时兜底（倒计时 300 秒 + 超时 2000 秒）还长。`FestivalMaxSeconds` 改得比“最长的节日倒计时 + 节日超时 + 300 秒余量”还短时，启动时自动改大到这个值，SMAPI 日志里有一条“配置已修正”（`Festivals` 关掉时不检查）。
- **过夜结算时有玩家在线也不会自动重启**：房主可能在等还停在出货画面的玩家，这是玩家自己的节奏。这时要停 `Thresholds.TransitionWithPlayersSeconds`（默认 600 秒）没变化才算卡住，而且最多到 L4（重启会让大家丢掉这一天）。没人在线时仍按 `Thresholds.TransitionSeconds`（45 秒）。玩家还在出货画面时，房主的出货画面停在收尾部分，再按确定也没用：游戏层这时回答“等待”（`not_on_main_page`），不算一次失败的尝试，不会用掉 `Autopilot.MaxRetriesPerSignature`（事件日志里只记一条 `result: "waiting"`）。就算自动驾驶的尝试次数用完了（`retries_exhausted`）或者遇到没有安全选项的问题，这时也不开始恢复（记一条 `result: "stuck_deferred"`），照样等到 600 秒。等的过程中玩家全都走了（游戏没暂停），停在 L4 的恢复会重新检查，允许重启时继续到 L5。读不到在线玩家名单时按“有玩家在线”处理（用 600 秒，最多到 L4），不会因为读不到就重启。
- **同一个游戏日第二次需要 L5**：只看**之前的游戏进程**记下的 L5（也就是重启真的发生过）。这时不再请求重启，改写一条 `critical` 的 `escalate`（`reason: restart_loop`），在聊天里说一声，等管理员处理。同一个游戏进程对同一个存档的同一个游戏日只这样通知一次：之后再卡住、又到 L5 时，只记一条 `info` 的 `autopilot_action`（`result: "restart_loop_repeat"`），不再写 `critical` 的 `escalate`，聊天里也不再说“自动重启已停止”和 L4 的“已经通知管理员”（L4 的 `escalate` 事件照写）。换了游戏日或存档会重新通知。如果是**同一个游戏进程**今天已经请求过一次重启（重启没有发生，比如 Supervisor 拒绝了），这不算“重启循环”：不写 `restart_loop`，也不再请求第二次（否则 Supervisor 会按“同一游戏日两次 L5”进入 HALTED），只记一条 `autopilot_action`（`result: "restart_already_requested"`），恢复停在 L5，按下面“停在顶上不会一直等下去”的规则结束并通知管理员。读不到游戏日期时也一样：同一个游戏进程只要请求过一次重启，就不再请求（日期读不到时没法判断是不是同一天，再请求一次 Supervisor 会按同一天算）。只有前后两次的日期都读得到、而且是不同的游戏日（或不同的存档），同一个进程才会再请求。`safe-mode.json` 里每条 L5 记录带上写它的进程（`instance`）；旧文件里没有这一项的记录按“之前的进程”算。
- 管理员用面板或命令 `force_level` 指定 L5 时不受“节日、有玩家在线的过夜结算”的限制，但同样受上一条限制。没有写出新的 `restart_requested` 时，命令结果是 `accepted: false`、`error: "restart_not_requested"`，`result.reason` 说明原因：`already_requested_in_episode`（这次恢复已经请求过）、`already_requested`（这个游戏进程今天请求过，重启没发生）、`pending`（120 秒内刚请求过，合并了）、`restart_loop`。真的请求了重启时结果是 `accepted: true`，`result.restartRequested: true`。面板会把这个错误显示出来。
- `Recovery.AllowRestart: false` 时最多到 L4。
- **停在顶上不会一直等下去**：恢复停在 L4（不允许重启，或者这种情况下不能重启）或者在 L5 等一个一直没来的重启时，自动驾驶是停着的。下面任何一种情况出现，这次恢复就结束，自动驾驶重新开始（重试次数从零算）：房主的状态变了、画面有变化（`recovery_end` 的 `outcome` 是 `situation_changed`；在 L5 已经请求了重启、正在等 Supervisor 时，只有房主的状态变了才算，画面变化不算，因为 Supervisor 重启前会先提醒玩家，有人因此下线也会让画面“变化”；在 L5 但没有重启在等（HostGuard 没有请求重启，`restart_loop`；或者这个游戏进程早先请求过、重启没有发生，`restart_already_requested`，第七轮起；但早先那次请求不到 120 秒时，这次算合并进了那次请求，和“已经请求了重启”一样只看房主的状态，画面变化不算）时，以及停在 L4 时（不允许重启，或者节日里、有玩家在线的过夜结算里最多到 L4），只有房主的状态变了，或者真正的画面变了（菜单、对话框、剧情、小游戏、所在地点、游戏日期）才算，玩家上线下线、准备人数变化不算，不然玩家来来去去会让恢复几秒钟就重来一次，每次都通知管理员、在聊天里说；房主恢复正常时照样马上结束。第七轮起有一个例外：因为“有玩家在线的过夜结算”停在 L4 时，准备好的人数比这次等待里见过的最多人数还多，就说明过夜结算在往前走，`HoldMaxMinutes` 从这时重新算（不结束这次恢复，不再通知）；只有玩家上线下线、准备人数没有创新高时不重新算）；或者等满 `Recovery.HoldMaxMinutes`（默认 30 分钟，0 = 一直等管理员）还没人处理（先写一条 `escalate`，`reason: "hold_timeout"`，在聊天里告诉玩家，再写 `recovery_end`，`outcome: "hold_timeout"`）；或者在 L5 等这个游戏进程请求的重启等满 `Recovery.RestartWaitMaxMinutes`（默认 15 分钟，`HoldMaxMinutes` 是 0 时也算，两个取短的）重启还没来（Supervisor 拒绝了、处于 HALTED 或关了自动重启）：同样先写 `escalate`（`reason: "hold_timeout"`，`detail.outcome: "restart_not_done"`），再写 `recovery_end`，`outcome: "restart_not_done"`，这个进程不会再请求一次重启；或者到了 L5 但 HostGuard 自己没有请求重启（同一个游戏日第二次需要重启，`restart_loop`），也是等满 `Recovery.RestartWaitMaxMinutes`（`HoldMaxMinutes` 更短时按它）就结束：先写 `escalate`（`reason: "hold_timeout"`，`detail.outcome: "restart_refused"`），再写 `recovery_end`，`outcome: "restart_refused"`。因为等太久结束之后，同样的卡住在接下来的 `HoldMaxMinutes` 分钟内（设成 0 时按 30 分钟）不会马上再开始一次恢复，状态显示 `STUCK`，自动驾驶照常试；过了这段时间还卡着，就重新开始恢复并再通知管理员。像房主在床上等其他人（`WAIT_SLEEP`）这种不按“多久没变化”算卡住的状态也一样：这段时间里自动驾驶的尝试又用完了，状态就显示 `STUCK`，时间一到马上重新开始恢复；这段时间结束时自动驾驶的尝试次数也重新从零算。节日里待太久（`festival_too_long`）这种按时间算的卡住，画面变了也一样等这段时间。停在 L4 的那次恢复、或者在 L5 没等到重启就结束的那次恢复（`restart_loop`、`restart_already_requested`、请求了重启但没发生的 `restart_not_done`，后两种第七轮起）结束之后，这段时间也只在房主状态变了或者真正的画面变了时提前结束，玩家上线下线、准备人数变化不会让它提前结束。`restart_already_requested` 那一轮 L4 的“已经通知管理员”聊天提示，同一个游戏进程对同一个存档的同一个游戏日只说一次（第七轮起；L4 的 `escalate` 事件照写）。

## 聊天命令（1.0 起）

前缀默认是 `!`（`Chat.Prefix`）。每人每分钟最多 3 条命令（`Chat.CommandRateLimitPerMinute`）。

| 命令 | 作用 |
|---|---|
| `!help` | 列出现在能用的命令 |
| `!status` | 房主现在的状态、游戏日期、在线人数 |
| `!whoami` | 显示自己的玩家 ID（填管理员名单要用） |
| `!unstick` | 房主卡住时手动开始恢复（有冷却，默认 300 秒；`Recovery.Enabled` 关掉时不可用） |
| `!event` | 节日里跳过倒计时，马上开始主活动（`Chat.EventCommand`） |
| `!restart` | 投票重启，由 Supervisor 重启（`Chat.RestartVote` 和 `Recovery.AllowRestart` 都开时才有）。投票通过时 HostGuard 只是“请求”重启，聊天里也只说“已请求重启，管理程序允许的话会重启”：Supervisor 可能因为次数上限、HALTED、自动重启关闭或它自己的冷却而不重启（它会在聊天里说明）。`Chat.RestartCooldownMinutes` 从请求的那一刻开始算，Supervisor 拒绝了也照样算。要超过在线玩家（不算房主）的一半同意，而且有 2 人或更多在线时至少要 2 票；只有 1 人在线时 1 票就行。上一次聊天重启（投票或管理员）之后 `Chat.RestartCooldownMinutes`（默认 30 分钟，0 = 不限制）内不能再投票重启，这个时间记在数据目录的 `chat-restart.json` 里，重启后照样算。Supervisor 另有自己的聊天重启冷却 `SUPERVISOR_CHAT_RESTART_COOLDOWN` |
| `!sleep` | 只显示多少人已经准备睡觉，不会强制结束这一天（`Chat.SleepVote`，默认关） |
| `!admin restart` / `!admin safemode exit` / `!admin policy festival attend\|skip [分钟]` / `!admin policy event play\|skip_private_only [分钟]` / `!admin policy reset` / `!admin reload` | 管理员命令，只有 `Chat.Admins` 里列出的玩家 ID 能用；IP 直连开着时默认一律拒绝（见下面）。管理员重启不受 `Chat.RestartCooldownMinutes` 限制（但会重新开始这个冷却计时），也不受 Supervisor 的 `SUPERVISOR_CHAT_RESTART_COOLDOWN` 限制；Supervisor 的重启次数上限（`SUPERVISOR_RESTART_MAX` / `SUPERVISOR_RESTART_WINDOW`）照样算。超过上限时这次不重启，在聊天里说明。HostGuard 120 秒内不重复写同一种原因的 `restart_requested`（`recovery_l5`、`chat_vote`、`chat_admin` 各算各的），所以投票刚请求过重启时管理员再 `!admin restart` 也会写出去 |

**管理员只认玩家 ID，不认名字**：任何人进服时都可以起和管理员一样的名字（IP 直连默认开着），所以 `Chat.Admins` 里只能写玩家 ID（一串数字，写成字符串，例如 `"Admins": ["-1234567890123456789"]`）。写了名字的项启动时会被忽略，SMAPI 日志里会有一条警告。查 ID：让这位玩家在游戏聊天里输入 `!whoami`；或者看事件日志 `events.jsonl` 里这位玩家发命令时 `chat_command` 记录的 `playerId`。改完 `config.json` 要重启游戏才生效。

**IP 直连开着时，玩家 ID 也可能被冒用**：用 IP 加入的玩家不经过 Steam 核对身份，客户端可以报任何玩家 ID，包括管理员的。部署默认开着 IP 直连（`ALLOW_IP_CONNECTIONS`，不设就是开）。所以：

- `Chat.AdminRequiresSteam`（默认 `true`）：IP 直连开着时，所有 `!admin` 命令一律拒绝（在聊天里说明原因，事件日志里 `chat_command` 的 `result` 是 `ip_connections`）。HostGuard 分不出每个玩家是怎么加入的，所以只能整体开或关。
- `Chat.Admins` 不是空的、IP 直连又开着时，启动时 SMAPI 日志里有一条警告。
- 想在聊天里用管理员命令：关掉 IP 直连（`.env` 里 `ALLOW_IP_CONNECTIONS=false`，手机玩家就进不来了）；或者确实接受被冒用的风险，把 `Chat.AdminRequiresSteam` 改成 `false`（冒用的人就能重启服务器、退出安全模式、改策略、重新加载规则表）。平时管理员用网页面板操作就行，面板不受这个限制。
- HostGuard 从游戏进程的环境变量里读 `ALLOW_IP_CONNECTIONS`，读法和 `docker/scripts/ip-connections.sh` 一样：先去掉所有空白字符，不设、空、或认不出的值都算开，只有 `false`/`0`/`no`/`off` 算关。不在 Docker 里运行时一般没有这个变量，也按开处理。
- 除了这个变量，HostGuard 还看游戏里实际的 IP 直连设置：`ALLOW_IP_CONNECTIONS` 是关的，但游戏里的设置还开着或者读不到（比如 `startup_preferences` 没改成功），也按开处理，SMAPI 日志里有一条警告。
- 另外还看游戏里的实际设置（`Game1.options.ipConnectionsEnabled`，游戏从 `startup_preferences` 读）。部署脚本改 `startup_preferences` 失败时，游戏可能仍然接受 IP 加入，所以**环境变量和游戏设置只要有一个是开（或者读不到游戏设置），就按开处理**。`ALLOW_IP_CONNECTIONS=false` 而游戏设置是开或读不到时，加载存档后 SMAPI 日志里有一条警告。

聊天里请求的重启（投票或管理员）永远不会让 Supervisor 进入 HALTED，也不算恢复梯子的 L5，重启后不进安全模式。

房主自己（服务器）发的聊天不会被当成命令。

聊天命令靠一个 Harmony 补丁拿到聊天内容（挂在 `ChatBox.receiveChatMessage` 后面，只读不改）。SMAPI 自带 Harmony，不用另装。补丁挂不上时，SMAPI 日志里会有“聊天命令不可用”，状态文件的 `degraded` 里会有 `chat_commands`，其他功能照常。

## 节日：提前进场和站位（`Festival` 组）

规格 §7.7、§14.1 的 `festival.warpLeadMinutes`、`festival.parkTile`。默认都关着，节日照第一批的方式进行。名字叫 `Festival`（单数），因为第一批的节日总开关已经叫 `Festivals`（`true`/`false`）。

- `Festival.WarpLeadMinutes`（默认 `0`，范围 0–600 游戏分钟）：大于 0 时，有玩家在线就让房主自己先进节日，不等玩家都走到入口。**游戏不让任何人在节日开放时间之前进场**（会弹回“节日正在准备中”），所以房主最早在开放时间进场：时间到了“开放时间减去这个分钟数”只在 SMAPI 日志里记一条“快开始了”，开放时间一到才进。节日的开放、关闭时间从游戏的节日数据读（`Data/Festivals/<季节><日期>` 的 `conditions`，比如 `Town/900 1400`），读不到时这一天照第一批的方式进。没人在线时什么都不做（游戏暂停着）。房主先进场后会停在游戏自己的“等待其他玩家”框里，HostGuard 把这当成节日进行中（状态 `IN_FESTIVAL`，状态文件 `snapshot.readyChecks` 里有一项 `festivalStart`、`hostReady: true`），不会去关它，也不算卡住；过了关闭时间还有人没到，房主退出这个框，当天不再进。房主在这个框里等的时候节日策略改成了 `skip`（管理员临时设置或进了安全模式），房主马上退出这个框，不进节日；策略改回 `attend` 后当天还可以再进。规格默认 10，这里默认 0：游戏本来就不让提前进，设成任何大于 0 的数效果都一样（“开放就进”），而第一批“等玩家都到入口再进”的做法已经在用、没有在游戏里比较过两种做法，所以先保持原样。启动自检找不到 `ReadyCheckDialog.checkName` 时这一项不起作用。
- `Festival.ParkTile`（默认 `null` = 不挪房主）：写成 `{"X": 10, "Y": 20}`。房主进节日 2 秒后、主活动开始前，在没有菜单、对话框、小游戏挡着时，把房主放到这个格子上一次（和 JunimoServer 摆放房主的写法一样：设位置后停下）。主活动开始后不再挪。坐标必须是 0–10000 的整数，不对时启动时改成不设置，SMAPI 日志里有“配置已修正”。HostGuard 不检查这个格子在节日地图里能不能站，请自己在游戏里确认。
- `Festival.ParkTileByFestival`（默认 `{}`）：按节日分别设，键是节日 ID（季节加日期，小写，比如 `spring13`、`fall16`），值同上，比 `ParkTile` 优先。不是节日 ID 的键、坐标不对的项启动时忽略（日志里有说明）。
- 进场和站位都写进 SMAPI 日志；站位另记一条事件 `autopilot_action`（顶层 `action: "festival_park"`，`detail` 有 `result: "ok"`、`festivalId`、`tileX`、`tileY`）。房主退出入口的等待框时记一条 `autopilot_action`（顶层 `action: "festival_leave_gate"`，`detail` 有 `result: "ok"`、`reason`（`festival_closed` 或 `policy_skip`）、`festivalId`）。

## 兼容自检和仅看门狗模式（规格 §13）

游戏启动完（SMAPI `GameLaunched`）时，HostGuard 按名字检查它要用的游戏成员，缺了的写 SMAPI 日志、写进状态文件的 `degraded`，只停用用到它的那部分，不崩溃：

| 缺的成员（`degraded` 里的名字） | 停用什么 |
|---|---|
| `DialogueBox.isQuestion` / `responses` / `selectedResponse`、`Response.responseText`（`choose`） | 自动回答问题（规则动作 `choose`） |
| `DialogueBox.getCurrentString`（同名） | 只是 `dialogueHash` 为 null |
| `ReadyCheckDialog.checkName`（同名） | 分不清是哪种“等待其他玩家”框（都按睡觉确认框处理，不会去关）；`Festival.WarpLeadMinutes` 不起作用 |
| `Event.CurrentCommand`（同名） | 只是 `eventCommandIndex` 为 null |
| `ShippingMenu` 的 `introTimer` / `currentPage` / `outro` / `okClicked`（`ShippingMenu.okClicked`） | 自动点出货画面的 OK |
| `Event.eventFinished`（同名） | 第一批的“跳过房主身上的剧情”（`SkipEvents`），关对话框照常 |
| `Event.festivalHost`（同名） | 节日主活动不能自动开始，节日只靠超时兜底结束；`!event` 不可用 |
| `Event.addItemToLuauSoup`（同名） | 夏威夷宴会不往汤里加东西 |
| Harmony 挂不上 `ChatBox.receiveChatMessage`（`chat_commands`） | 聊天命令 |

**仅看门狗模式**：下面任何一种情况，HostGuard.Core 改成只看不动：

- 自检找不到读房主状态必需的成员（`Game1.activeClickableMenu`、`CurrentEvent`、`player`、`currentLocation`、`timeOfDay`、`dayOfMonth`、`currentSeason`、`netReady`、`netWorldState`、`newDaySync`、`whereIsTodaysFest`、`currentMinigame`；`degraded` 里写 `Game1.<名字>`）。这些是编译时就引用的，正常情况下缺了 SMAPI 根本不会加载模组，所以这一条是保险；
- 自检本身出错；
- 已经加载存档后，必需的状态读取（菜单、过场、日期、地点、房主位置、暂停、节日、准备确认、过夜结算）连续 60 秒每秒都有失败的（`degraded` 里写 `read:<名字>`，比如 `read:menu`）。

这时：自动驾驶不动手；卡住后不走 L0–L3，直接 L4（告诉玩家、写 `escalate`，由 Supervisor 通知管理员）；允许重启时先在 L4 等 `Recovery.WatchdogL4HoldMinutes`（默认 5 分钟，给管理员时间处理；0 = 马上），情况还没变再到 L5（请求重启）。等的时候房主状态或画面变了（菜单、对话框、剧情、小游戏、所在地点、游戏日期），这次恢复就结束，不请求重启；玩家上线下线、准备人数变化不算，不会让重启一直推后。`Recovery.HoldMaxMinutes` 不会提前结束这段等待（比它短也一样）。L4 的 `escalate` 里 `restartAfterMinutes` 写着多少分钟后请求重启；如果到了 L5 也不会请求（同一个游戏日第二次需要重启 `restart_loop`，或者这个游戏进程已经请求过一次），就没有 `restartAfterMinutes`，改写 `restartRefusal`（`restart_loop`、`already_requested` 或 `already_requested_in_episode`），SMAPI 日志也不说会请求重启。节日里和有玩家在线的过夜结算仍然只到 L4，次数和“同一游戏日”的限制照旧。会动游戏的命令（`ready_host`、`warp_host_bed`、`start_festival_event`、`force_level` 的 L1–L3、测试命令）回 `accepted: false`、`error: "watchdog_only"`；`save_now`、`chat_say`、`force_level` 的 L4/L5 照常。聊天里 `!unstick` 回“自动恢复已关闭”，`!event` 不可用。这个模式一直保持到游戏重启。第一批功能（自动加载存档、节日、婚礼、跳过剧情）按各自的开关和上表照常运行；因为自动驾驶不再推进对话框，第一批的 `DismissDialogues` 重新打开（只改内存）。房主不会自己去睡觉（AutoHideHost 等其他模组照旧），所以过夜要靠玩家或重启。

进入这个模式时：SMAPI 日志里有一条 `ERROR`（“仅看门狗模式”），事件日志有一条 `critical` 级别的 `error` 事件（`detail.where: "self_check"`、`detail.watchdogOnly: true`、`detail.reason`、`detail.missing`），紧接着一条专门的 `critical` 级别 `watchdog_only` 事件（`detail.reason`、`detail.missing`，每个游戏进程只写一次，供 Supervisor 发通知）；启动时有 `degraded` 项也会写一条 `warn` 的 `error` 事件（`detail.where: "self_check"`、`detail.degraded`）。`detail.reason` 是 `missing_game_api`（缺必需成员）、`self_check_failed`（自检出错）或 `essential_reads_failing`（运行中读不到）。

**状态文件新增字段**（只加字段，`schemaVersion` 仍是 1）：`watchdogOnly`（`true`/`false`，在 `degraded` 和 `testMode` 之间）。`degraded` 原来就有，现在也列出看门狗模式缺的项。

## 1.0 新增的行为说明

- **只管联机房主**：加载的是单机存档（比如有人用 VNC 打开单机）时，卡住检测照样写状态文件，但不会自动点菜单、不会恢复、不会重启。重新加载联机存档后自动恢复。
- **自动驾驶开启时，第一批的 `DismissDialogues` 自动不运行**：对话框改由自动驾驶处理（它不会误点问题选项）。这只在内存里改，不改 `config.json`，而且只在 HostGuard.Core 成功启动之后才改；Core 没启动起来时第一批照旧点对话框。关掉自动驾驶（`Autopilot.Enabled: false` 或 `Monitor.Enabled: false`）后第一批的对话框处理也照旧。
- **房主私有过场**：第一批的 `SkipEvents` 照旧跳过房主身上的普通过场（节日和婚礼除外），`Policy.EventPolicy` 不改变这一点。
- **节日策略**：当前生效的节日策略是 `skip` 时，房主不进节日；是 `attend` 时照第一批的方式进节日。生效的策略这样定：安全模式开着、而且 `SafeMode.FestivalAttend` 是 `false`（默认）时是 `skip`；不然用 `!admin policy festival …` 或面板设的临时策略（到期为止）；都没有时用 `Policy.FestivalPolicy`。安全模式下 `SafeMode.FestivalAttend` 是 `true` 时，安全模式不影响节日。这个策略是随时重新看的，不是一天只定一次：节日还开着的时候策略变回 `attend`（临时策略到期、管理员改回来、安全模式结束），房主照样可能进节日。
- **不会动的东西**：准备确认框（“等待其他玩家”那种）、标题画面、出货画面里的确认和存档画面，自动驾驶的“关菜单/按键”都不会碰，避免把这一天卡住。节日和婚礼里的准备确认仍由第一批的节日、婚礼代码处理。
- **存档名**：`.env` 的 `SAVE_NAME` 有值时优先于 `config.json` 的 `SaveName`。
- **测试命令**：`TestMode: true` 时才接受改日期、让房主睡觉之类的测试命令，正式服务器请保持 `false`。SMAPI 4 不再提供调用控制台命令的接口，所以 `world_setday` 等命令由 HostGuard 自己实现同样的效果（`world_settime` 只能往后调）。
- **文件位置**：状态文件和命令文件在运行时目录 `/home/steam/.local/share/puppy-stardew/run`（`HOSTGUARD_RUN_DIR` 可改），事件日志、卡住记录等在 `/home/steam/.local/share/puppy-stardew/logs/hostguard/`（`HOSTGUARD_DATA_DIR` 可改），详见 `docs/hostguard/architecture.md`。

## 编译

需要：.NET 6 或更高的 SDK，以及本机装好的星露谷 1.6.x 和 SMAPI 4.x（只在编译时引用游戏的 DLL，不会复制，也不要提交）。模组引用同仓库的 `src/HostGuard.Core`（不依赖游戏，可单独测试：`cd tests/HostGuard.Core.Tests && dotnet run -c Release`）。

```
bash src/HostGuard/build.sh
# 游戏不在默认位置时：
GAME_PATH="/path/to/Stardew Valley" bash src/HostGuard/build.sh
```

脚本会把 `HostGuard.dll`、`HostGuard.Core.dll` 和 `manifest.json` 放到 `docker/mods/HostGuard/`。之后重新构建镜像（`docker compose up -d --build`）。

没有游戏时，可以先用桩程序集检查代码能不能编译：`bash tests/HostGuard.Stubs/stub-build.sh`。这只说明代码在“假设的游戏接口”下能编译，正式编译仍要在装了游戏的机器上跑 `build.sh`，详见 `tests/HostGuard.Stubs/README.md`。

## 和其他预装模组的关系

容器启动时 `docker/scripts/hostguard-setup.sh` 会自动处理：

- **ServerAutoLoad**：HostGuard 自动加载开启时，移到 `Mods/.ServerAutoLoad.disabled`（两个一起跑会抢着加载存档）。关掉 `HOSTGUARD_AUTOLOAD` 后会还原。
- **Always On Server**：HostGuard 节日开启时，把它的 `festivalsOn` 改成 `false`，避免两边同时处理节日。关掉后只在当初是由 HostGuard 改的情况下改回 `true`。
- **AutoHideHost**：不动它。它仍负责把房主藏在沙漠、自动确认睡觉和出货。HostGuard 不在婚礼后移动房主，交给 AutoHideHost。
- **event-handler.sh**：仍按日志里的 `SAVE LOADED SUCCESSFULLY` 按 F9 打开 Always On Server 的自动模式，HostGuard 会输出这行日志。HostGuard 加载很快时，脚本启动后会先补查一次日志，不会漏掉。
- **ServerAutoLoad 的设置**：HostGuard 接管自动加载时，ServerAutoLoad 自己的 `EnableAutoLoad`、`SaveFileName` 不再起作用，用下面的存档顺序选存档。

镜像里和 `Mods/` 里都没有 `HostGuard.dll` 时，以上都不改，服务器照旧运行；不完整的 `Mods/HostGuard` 文件夹会被移到 `Mods/.HostGuard.no-dll`，避免 SMAPI 报错。以点开头的文件夹 Web 面板不显示，也不能删除。

HostGuard 只在“房主 + 联机服务器”的存档里自动操作。用 VNC 打开单机存档时它不会跳过过场、关对话框或启动联机服务。

## 配置

第一次启动会生成 `data/game/Mods/HostGuard/config.json`，之后不会覆盖。`.env` 里的 `HOSTGUARD_*` 留空时按这个文件；填了值就以环境变量为准（改完 `.env` 要 `docker compose up -d`）。

- `SaveName`：指定存档文件夹名。实际顺序是 `.env` 的 `SAVE_NAME` → 这里的 `SaveName` → Web 面板选的存档（`Saves/.selected_save`，启动时也会被存档选择脚本改写）→ 最近保存的存档。
- `AutoLoadDelaySeconds`：到标题画面后等几秒再加载，默认 3。
- `ReloadOnReturnToTitle`：游戏回到标题画面时是否重新加载，默认 `false`。
- `*CountdownSeconds`：节日主活动开始前的倒计时，默认 300 秒（Always On Server 是 60 秒，可按需要调小）。
- `*TimeOutSeconds`：节日超时兜底，默认 2000 秒（真实时间）。
- `FestivalExitWarningSeconds`：超时兜底强制结束前多久发提醒，默认 120 秒。玩家正常一起离开时不会有这条提醒。
- 正常结束节日（玩家都准备离开，或者没人了）走的是游戏的结束对话框，偶尔会没生效（比如那一刻房主正好有菜单开着）。这种情况下节日还在进行时：超时兜底照样会强制结束（正常结束的尝试过了 60 秒以后）；已经没有其他玩家时，60 秒后直接强制结束，不再等超时。
- 节日期间 HostGuard 会把节日标为不可跳过，防止 AutoHideHost 把节日当普通过场跳掉。

1.0 新增的配置组（默认值都在 `config.json` 里，和 `docs/hostguard/architecture.md` 一致）：

- `Monitor.Enabled`：卡住检测总开关。关掉后自动驾驶和恢复也都不运行。
- `Policy`：`FestivalPolicy`（`attend` 进节日 / `skip` 不进）、`EventPolicy`（`play` / `skip_private_only`）、`DefaultChoice`（遇到问题选项时默认选哪个）、`NeverChoose`（含这些字的选项永远不自动选，比如“购买”“丢弃”）。
- `Autopilot`：`Enabled`、`InputIntervalMs`（两次自动输入至少隔多久）、`MaxRetriesPerSignature`（同一个画面最多自动处理几次）、`DialogueAdvanceDelayMs`、`PrivateEventDetection`（默认关）。
- `Thresholds`：各状态停多少秒算卡住（菜单 10、过场 30、节日 60、小游戏 20、过夜 45、加载 120，玩家都睡了 15）。另有 `FestivalMaxSeconds`（默认 3000，节日里没有菜单或对话框挡着时，待多久才算卡住）和 `TransitionWithPlayersSeconds`（默认 600，有玩家在线时过夜结算停多久才算卡住），见上文“恢复的几级”。
- `Recovery`：`Enabled`、`LevelTimeoutsSeconds`（L0 到 L3 每一级等多久再升级）、`RepeatFingerprintThreshold`（同一种卡住 24 小时内出现几次就从 L1 开始；按“同一种”算，不看游戏日期）、`AllowRestart`（是否允许请求重启）、`HoldMaxMinutes`（恢复停在 L4 或 L5 最多等多久，默认 30 分钟，0 = 一直等，见上文“恢复的几级”）、`RestartWaitMaxMinutes`（在 L5 等这个进程请求的重启最多等多久，默认 15 分钟，1–1440，不能关）、`WatchdogL4HoldMinutes`（仅看门狗模式下，L4 之后等多久再到 L5，默认 5 分钟，0 = 马上；这段等待不受 `HoldMaxMinutes` 限制，玩家进出也不会让它重新开始）。
- `SafeMode`：`Enabled`、`FestivalAttend`（安全模式下是否仍进节日）。
- `Chat`：`Enabled`、`Prefix`、`CommandRateLimitPerMinute`、`Admins`（管理员的玩家 ID，不能写名字）、`AdminRequiresSteam`（IP 直连开着时拒绝管理员命令，默认 `true`）、`UnstickCooldownSeconds`、`RestartVote`、`RestartCooldownMinutes`（上一次聊天重启之后多少分钟内不能投票重启，默认 30，0 = 不限制；管理员重启不受限制）、`SleepVote`、`EventCommand`。
- `Ipc.Enabled`：状态文件和命令文件。
- `Log`：事件日志单个文件最大多少 MB、最多留几个文件。
- `TestMode`：测试命令开关，默认 `false`。状态文件里的 `testMode` 字段显示它现在是否打开。
- `Festival`：`WarpLeadMinutes`（默认 0）、`ParkTile`（默认 `null`）、`ParkTileByFestival`（默认 `{}`），见上文“节日：提前进场和站位”。

旧的 `config.json`（只有第一批的设置）也能用：缺的组按默认值补上，不会报错。
