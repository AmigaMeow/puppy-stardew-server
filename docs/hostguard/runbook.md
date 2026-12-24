# 日常运维手册

给每天管服务器的人看。讲的是：平时看哪里、各种状态是什么意思、出了状况怎么处理、怎么备份恢复、怎么升级游戏。
所有路径都是服务器上仓库目录里的路径（`data/...`）。容器名是 `puppy-stardew`。

先记住三件事：

1. **面板的“房主状态”页是主要入口**。它能看状态、事件、卡住记录、备份，能点按钮做备份、重启、恢复。
2. **服务器不会自己更新游戏**。要升级必须手动跑 `./update.sh game`，见第 7 节。
3. **`.env` 里的 `SAVE_NAME` 有值时，它决定加载哪个存档**，优先于 HostGuard `config.json` 的 `SaveName` 和面板里选的存档。

---

## 1. 各部分是干什么的

| 部分 | 在哪里跑 | 干什么 |
|---|---|---|
| HostGuard 模组 | 游戏进程里 | 自动以联机模式加载存档；处理节日、婚礼、过场；房主卡住时按恢复梯子自己恢复；每秒写一次状态文件；接聊天命令 |
| Supervisor（监督进程） | 同一个容器里，游戏进程外 | 看 HostGuard 的心跳；游戏卡死时重启游戏（有次数限制）；按游戏日备份；发通知；给面板提供接口 |
| Web 面板 | `stardew-server` 容器里 | “房主状态”页显示上面两者的信息，按钮通过 Supervisor 执行 |

游戏线程卡死时 HostGuard 也跟着不动，这时只能靠 Supervisor 从外面重启。

## 2. HostGuard 的状态是什么意思

面板“房主状态”页最上面的“HostGuard 状态”，以及状态文件 `run/hostguard-state.json` 里的 `state`：

| 状态 | 意思 | 要不要管 |
|---|---|---|
| `BOOT` | 游戏刚启动 | 不用 |
| `TITLE` | 在标题画面，HostGuard 准备自动加载存档 | 停在这里超过几分钟要看 SMAPI 日志 |
| `LOADING` | 正在加载存档或联机还没就绪 | 不用 |
| `IDLE_PAUSED` | 没人在线（游戏一般是暂停的） | 不用，这是平时最常见的状态 |
| `ACTIVE` | 有人在线，房主正常 | 不用 |
| `WAIT_SLEEP` | 房主已经在床上，等其他玩家睡觉 | 不用 |
| `DAY_TRANSITION` | 过夜、存档中 | 不用 |
| `IN_MENU` | 房主身上开着菜单或对话框 | 停很久才算卡住，HostGuard 会自己处理 |
| `IN_EVENT` | 房主在过场里 | 同上 |
| `IN_FESTIVAL` | 房主在节日里 | 同上 |
| `IN_MINIGAME` | 房主在小游戏里 | 同上 |
| `STUCK` | 某个状态停太久没有进展，判定为卡住 | HostGuard 马上开始恢复，看下一节 |
| `RECOVERING` | 正在按恢复梯子恢复 | 一般几十秒内会好；收到 L4 通知时要看 |
| `SAFE_MODE` | 安全模式（重启后进入），房主只负责睡觉 | 见第 4 节 |

“多久算卡住”在 `config.json` 的 `Thresholds` 里：菜单 10 秒、过场 30 秒、节日里菜单或对话框 60 秒、小游戏 20 秒、过夜 45 秒、加载 120 秒，玩家都睡了房主还没睡 15 秒。两个例外：节日里什么都没挡着时要待满 3000 秒（`FestivalMaxSeconds`）才算（改得比节日代码自己的倒计时 + 超时 + 300 秒还短时，启动时自动改大，SMAPI 日志里有“配置已修正”）；有玩家在线时过夜结算要停 600 秒（`TransitionWithPlayersSeconds`）才算，这段时间里玩家还停在出货画面、自动操作试了几次都没用，也不会提前开始恢复（事件日志里是 `result: "waiting"` 或 `"stuck_deferred"`）。

### 恢复梯子

卡住后 HostGuard 一级一级往上试，每一级等一会儿看有没有好（默认依次等 3、10、15、15 秒）：

| 级别 | 做什么 |
|---|---|
| L0 | 再确认一次是不是真的卡住 |
| L1 | 按规则表 `rules.json` 里匹配这个情况的规则做（见 [rules-guide.md](rules-guide.md)） |
| L2 | 通用办法：关菜单、推进对话、按 Esc 或回车。遇到问题选项（比如“要买吗？”）不会乱按 |
| L3 | 把房主送回床上（节日、过夜、加载中不做） |
| L4 | 停下来，写一条 `escalate` 事件，Supervisor 发通知叫人 |
| L5 | 请 Supervisor 重启游戏（`Recovery.AllowRestart` 为 `true` 时） |

好了以后要持续 5 秒正常，这一轮才算结束（事件 `recovery_end`，结果 `recovered`）。

**节日里、有玩家在线的过夜结算里不会自动重启**：最多到 L4，然后等人（重启会打断节日，或者让大家丢掉这一天）。管理员用面板“强制执行恢复级别”选 L5 照样执行（但同一个游戏日已经重启过一次、或者这个游戏进程今天已经请求过重启时不会再请求，面板显示 `restart_not_requested` 和原因，见第 4 节）。过夜结算停在 L4 时玩家都走了（游戏没暂停），会重新检查，允许重启时接着到 L5。

**停在 L4（或在 L5 等重启）不会一直等下去**：这时自动操作是停着的。房主状态变了或画面有变化，这一轮马上结束（`recovery_end` 的结果是 `situation_changed`），自动操作重新开始；在 L5 已经请求了重启、等 Supervisor 重启时，只有房主状态变了才算（重启前的提醒会让玩家下线，画面因此变化不算）。等满 `Recovery.HoldMaxMinutes`（默认 30 分钟，0 = 一直等）还没人处理：写一条 `escalate`（`detail.reason` 是 `hold_timeout`，不管停在 L4 还是 L5 都会再收到一次“卡住”通知）、聊天里告诉玩家、结束这一轮（结果 `hold_timeout`），自动操作重新试；同样的卡住在接下来同样长的时间里不会马上再开始一轮，面板上显示 `STUCK`，过了这段时间还卡着就重新开始并再通知（这段时间里自动操作又放弃了的，时间一到马上开始）。

同一种卡住情况 24 小时内反复出现（达到 `RepeatFingerprintThreshold`，默认 3 次；不看游戏日期，状态、菜单、事件、节日、地点相同就算同一种），下次从 L1 开始（只提高一级），并写 `fingerprint_repeated` 事件、发通知。

## 3. Supervisor 在做什么

面板“监督进程（Supervisor）”一栏的“状态”：

| 状态 | 意思 |
|---|---|
| `INIT` | Supervisor 刚启动 |
| `STARTING_GAME` | 等游戏进程出现 |
| `WAIT_TITLE` | 游戏已启动，等 HostGuard 第一次心跳 |
| `COOP_LOAD` | 等存档以联机模式加载好（超过 `SUPERVISOR_COOP_LOAD_TIMEOUT` 秒，默认 10 分钟，没好就算失败一次，见第 4 节“联机加载失败”） |
| `RUNNING` | 正常 |
| `HUNG` | 心跳超时，判定游戏卡死 |
| `RESTART` | 正在重启游戏 |
| `HALTED` | 已停止自动重启，等人处理（见第 4 节） |
| `FROZEN` | 实验性空闲冻结中（默认不会出现，见 [decisions.md](decisions.md)） |

**判定卡死**：HostGuard 每秒写一次心跳。超过 `SUPERVISOR_HEARTBEAT_TIMEOUT` 秒（默认 60）没有更新就算卡死；游戏在启动、加载、过夜时放宽到 2 倍。只有收到过当前这个游戏进程的心跳以后才会判定，所以游戏刚启动、HostGuard 还没加载时不会被误杀。

**重启游戏的过程**：

1. 有人在线：先在游戏聊天里提醒，等 15 秒。没人在线：先让 HostGuard 存一次档，最多等 15 秒（游戏还有响应时才做）。
2. 做一份“重启前”备份，把这次重启记进 `data/logs/supervisor/state.json`，发出“正在重启游戏”的通知（`restart_performed`，最多等 5 秒）。这些都在停止游戏**之前**做完。
3. 对游戏进程发 SIGTERM，10 秒还没退出就 SIGKILL。
4. 游戏重新拉起：默认（`ENABLE_CRASH_RESTART=false`）是**整个容器**退出再由 Docker 重启，面板、Supervisor、中继都会跟着重启；设了 `ENABLE_CRASH_RESTART=true` 时由 `crash-monitor.sh` 在容器里只重启游戏。**开着 Supervisor 时建议设 `ENABLE_CRASH_RESTART=true`**。

**次数限制**：`SUPERVISOR_RESTART_WINDOW` 秒内（默认 1 小时）最多 `SUPERVISOR_RESTART_MAX` 次（默认 5）。两次之间至少隔 `SUPERVISOR_RESTART_DELAY × 2^(n-1)` 秒，最多 300 秒。自动重启（卡死、L5）超过上限就进入 HALTED。从面板恢复备份引起的重启不算次数；面板“重启游戏”、聊天投票、管理员聊天命令都算进总次数，总次数到上限后这些请求会被拒绝。

**聊天请求的重启**（`!restart` 投票、`!admin restart`）永远不会让 Supervisor 进入 HALTED，也不算 L5，重启后不进安全模式。投票通过时聊天里说的是“已请求重启，管理程序允许的话会重启”，因为 Supervisor 可能拒绝。投票重启要等上一次聊天重启过了 `SUPERVISOR_CHAT_RESTART_COOLDOWN` 秒（默认 1800）；HostGuard 那边也有 `Chat.RestartCooldownMinutes`（默认 30 分钟）。`!admin restart` 两个冷却都不受限制，但照样算进 Supervisor 的重启次数上限。被拒绝时游戏聊天里会说明原因。

**停止容器**（`docker stop`、`docker compose down`、`docker compose restart`）：游戏有 `GAME_STOP_GRACE` 秒（默认 20）自己退出，超时才强制结束（这是 `ENABLE_CRASH_RESTART=true` 时，由 `crash-monitor.sh` 结束；默认 `ENABLE_CRASH_RESTART=false` 时没有 `crash-monitor.sh`，由 1 号进程 `run-as-steam.sh` 在 `GAME_STOP_GRACE` + 10 秒后强制结束）；游戏先收到停止信号，Supervisor 紧接着收到（第五轮起先发给游戏，服务器运行多久都不会占用游戏的收尾时间）；游戏停下后，面板等其他后台程序再有最多 5 秒收尾。所以最坏要 `GAME_STOP_GRACE` + 15 秒，`docker-compose.yml` 的 `stop_grace_period` 取 `STOP_GRACE_PERIOD`（默认 40 秒），至少要比 `GAME_STOP_GRACE` 多 15 秒，把 `GAME_STOP_GRACE` 调大时要一起调大。以前游戏只有约 2 秒。`GAME_STOP_GRACE=1` 按 2 秒算；想回到旧做法设 `GAME_STOP_GRACE=0`。第六轮起：停止时先写一个停止标记再通知游戏，Supervisor 看到它就不会把这次停止算成联机加载失败（哪怕游戏退得比 Supervisor 收到信号还快）；没开 Supervisor（`SUPERVISOR_ENABLED=false`）时，面板、Xvfb 等程序也一定在游戏停下以后才收到停止信号，不理停止信号的游戏照样被强制结束：`ENABLE_CRASH_RESTART=true` 时在 `GAME_STOP_GRACE` 秒后（`crash-monitor.sh`），默认（`false`）时在 `GAME_STOP_GRACE` + 10 秒后（`run-as-steam.sh`）。第七轮起，`/run/puppy-stardew` 如果是别的用户也能写的目录（比如挂了 tmpfs），启动时会改成只有 root 能写（日志 `[Stop] 停止标记目录 … 别的用户也能写`）；改不了就不用停止标记。

Supervisor 自己的日志在 `data/logs/supervisor/console.log`。Supervisor 进程挂了会被自动拉起（间隔从 5 秒逐步加到 300 秒）。

## 4. 出状况时怎么办

先打开面板“房主状态”页，看最上面有没有黄色或红色提示，再看“最近事件”。

### 收到“卡住”通知（`stuck_detected`）

- HostGuard 刚开始恢复时**不发**通知（大多数几秒内就自己好了）。这几种情况才发：恢复升到 L4；恢复被关掉（`Recovery.Enabled=false`，原因 `recovery_disabled: ...`）；停住的恢复等满 `Recovery.HoldMaxMinutes`（原因 `hold_timeout`，L4、L5 都发）；同一游戏日第二次需要重启（`restart_loop`，严重级别）。文字里带卡住的状态和原因（同类通知 5 分钟内合并）。之后如果恢复好了，会收到“恢复成功”（`recovery_succeeded`）；没发过“卡住”通知的恢复不会发“恢复成功”。
- 几种情况：
  - L4：HostGuard 自己处理不了，正在等人。通知里的原因是这次卡住的原因（比如 `no_progress`、`retries_exhausted`、`rule_escalate`）。允许重启时会接着到 L5；节日里、有玩家在线的过夜结算里（读不到在线名单时也算有玩家）停在 L4 不会重启，这个“不能重启的原因”（`festival`、`day_transition_players_online`）不在通知里，要看事件日志里那条 `escalate` 的 `detail.noRestartReason`。第七轮起，有玩家在线的过夜结算里，准备好的人数又多了一个（超过这次等待里见过的最多人数），`Recovery.HoldMaxMinutes` 就从头算，玩家慢慢准备时不会收到误报的 `hold_timeout`。
  - 原因是 `hold_timeout`：已经在 L4（或在 L5 等一个没来的重启）等了 `Recovery.HoldMaxMinutes` 分钟没人处理，HostGuard 先放下这一轮，让自动操作再试；之后还卡着会再通知。
  - 标题“请求的重启没有发生”（第五轮，严重级别，不合并）：HostGuard 请求了重启，等了 `Recovery.RestartWaitMaxMinutes`（默认 15）分钟重启还没发生。看 Supervisor 日志为什么没重启（次数上限、HALTED、`SUPERVISOR_AUTO_RESTART=false`）。这个游戏进程不会再请求重启，需要你处理（面板“重启游戏”，或先解除 HALTED）。
  - 标题“房主卡住，没有自动重启”（第五轮）：恢复到了 L5，但 HostGuard 没有请求重启（同一个游戏日已经重启过一次），等满时间没人处理。还卡着的话过一段时间会再提醒。`Recovery.AllowRestart=false` 时恢复最多到 L4，不会有这个通知，停在 L4 的按 `hold_timeout` 通知。第六轮起，这段等待和之后隔开的时间里，玩家上线下线、准备人数变化不会让新一轮恢复提前开始，只有房主的画面或状态变了才会。
  - 仅看门狗模式的 L4（第五轮）：通知最后写“N 分钟内情况没有变化，接着会重启游戏”（N 是 `Recovery.WatchdogL4HoldMinutes`）。玩家上线下线不会让这个重启推后，房主的画面变了（菜单、对话框、剧情、地点、日期）才会取消。
  - L5，严重级别（critical，不合并），标题“本游戏日不再自动重启”：**同一个游戏日第二次需要重启，HostGuard 不再请求重启**，游戏保持原样。这时玩家在聊天里会看到“今天已经重启过一次，还是卡住了……”，事件日志里有一条 `escalate`，`detail.reason` 是 `restart_loop`。第六轮起，同一个游戏进程对同一个存档的同一个游戏日只发一次这个严重通知、聊天里也只说一次；这一天之后再卡住，`events.jsonl` 里是 `autopilot_action`（`detail.result: restart_loop_repeat`），通知是普通的 L4“卡住”，文字里写“这个游戏日已经自动重启过一次，这次不会再自动重启”。换了游戏日或存档会再发一次严重通知。
  - 设了 `SUPERVISOR_AUTO_RESTART=false` 或 `Recovery.Enabled=false` 时：Supervisor 收到重启请求只通知不重启，或者 HostGuard 不恢复只通知。
  - L5 请求被 Supervisor 拒绝（比如次数到上限）、游戏还是原来那个进程时：HostGuard 不会为同一天再请求一次（再请求会让 Supervisor 进 HALTED），事件日志里有一条 `autopilot_action`，`detail.result` 是 `restart_already_requested`，恢复停在 L5，等满 `Recovery.RestartWaitMaxMinutes`（默认 15 分钟；`Recovery.HoldMaxMinutes` 更短时按它）后结束，通知同上面“请求的重启没有发生”（`escalate` 的 `detail.outcome` 是 `restart_not_done`）。第七轮起，这段等待和之后隔开的时间里，玩家上线下线、准备人数变化不会让新一轮恢复提前开始，只有房主的画面或状态变了才会；这一轮 L4 的“已经通知管理员”聊天提示同一个存档同一个游戏日只说一次（L4 的“卡住”通知照发）。这时用面板“重启游戏”。
- 做法：
  1. 在面板看“HostGuard 详情”里的“当前菜单”“当前事件 / 节日”“房主位置”，点“保存当前快照”留个记录。
  2. 试“强制执行恢复级别”选 L2 或 L3（会打断玩家）。
  3. 还不行就点“重启游戏”。有人在线时会先提醒并等 15 秒。
  4. 事后看“卡住指纹”，同样的情况出现过不止一次就照 [rules-guide.md](rules-guide.md) 加一条规则。
- 这种情况下面板**不会**显示 HALTED，Supervisor 仍是 `RUNNING`（游戏没有卡死，只是房主卡住了）。

### HALTED

面板顶部红字“监督进程处于 HALTED”，会写原因：

- `restart_limit`：一小时内自动重启太多次。通常是游戏一启动就出问题（存档坏了、模组和游戏版本不配、节日每次都卡住）。
- `l5_repeat`：同一个游戏日 HostGuard 第二次请求重启。正常情况下 HostGuard 自己会先拦住（见上一节），这条是后备。
- `coop_load_failed`：存档连续几次都没能以联机模式加载好（见下一节）。

HALTED 时不会自动重启，面板的“重启游戏”也会被拒绝（恢复备份除外）。处理：

1. 看“最近事件”和 `data/logs/supervisor/console.log`，找出反复重启的原因。
2. 看 SMAPI 日志（`data/saves/ErrorLogs/SMAPI-latest.txt` 或面板日志页）有没有红色报错。
3. 问题是存档的：恢复一个出问题之前的备份（第 6 节）。
4. 处理好以后点“解除 HALTED”（或在容器里 `node /home/steam/supervisor/cli.js halt-clear`）。解除时会清掉 L5 计数，重启次数也重新开始算。

### 联机加载失败（`coop_load_failed`）

HostGuard 自己加载存档，Supervisor 看结果。下面几种算“这次加载失败”：HostGuard 试了 3 次都没加载上；游戏启动 10 分钟（`SUPERVISOR_COOP_LOAD_TIMEOUT`）还没进入联机；HostGuard 说已经在运行，但 UDP 24642 端口 1 分钟都没在监听（开着 IP 直连时才看）。

- 失败后会自动重启游戏再试，最多 `SUPERVISOR_COOP_LOAD_RETRIES` 次（默认 2）。还不行就发 `coop_load_failed`（写着“已进入 HALTED”），进入 HALTED，原因 `coop_load_failed`。加载成功一次，次数就清零。
- 没有存档、关了自动加载（`HOSTGUARD_AUTOLOAD=false`）、有人在 VNC 里自己操作时，只发一次通知，不重启。
- 处理：
  1. 看 SMAPI 日志里加载存档时的红色报错（`data/saves/ErrorLogs/SMAPI-latest.txt`），和“最近事件”里的 `autoload` 事件（`failed` 时会写出错类型）。
  2. 常见原因：存档坏了、存档是更新版本的游戏存的、模组和游戏版本不配、存档名写错（`SAVE_NAME`）。
  3. 存档坏了：恢复一份出问题之前的备份（第 6 节）。
  4. 关了 IP 直连、又确定游戏不开 UDP 24642 的话，可以设 `SUPERVISOR_COOP_UDP_CHECK=false`（`ALLOW_IP_CONNECTIONS=false` 时本来就不看）。
  5. 处理好以后解除 HALTED（面板按钮，或 `docker compose exec -u steam stardew-server node /home/steam/supervisor/cli.js halt-clear`）。解除后失败次数清零，Supervisor 再等一次加载。
- 自动回退（`SUPERVISOR_AUTO_ROLLBACK=true`，默认关）：重试完还失败、而且每次都是同一个存档加载出错时，进 HALTED 之前先自动换回这个存档最近一份检查过没问题的每日或季末备份（和现在的坏存档一样的备份会跳过），换之前把当前存档备份到 `pre-restore/`，然后重启一次，发 `auto_rollback` 通知（写着用的是哪一份备份）。24 小时（`SUPERVISOR_AUTO_ROLLBACK_WINDOW`）内最多一次。换回的存档也加载不了，就直接进 HALTED，不再回退。收到 `auto_rollback` 后，玩家会丢掉那份备份之后的进度；想要回原来那份，它在 `data/backups/hostguard/pre-restore/` 里。
- 软件变了就不自动回退（第四轮）：这个存档上次正常加载以后，镜像、游戏、SMAPI、HostGuard、规则表或模组组合变了（比如刚运行过 `./update.sh`、换了模组），存档读不出来多半是新软件的问题，Supervisor 不换回旧存档，直接进 HALTED。`coop_load_failed` 通知里写“软件变了”，并列出上次成功加载以后变了的项；还没有正常加载的记录时写“没有正常加载的记录”。处理：先把软件换回去（`./update.sh` 换回的镜像、或者把模组改回去），解除 HALTED 看能不能加载；确定是存档坏了，再按第 6 节手动恢复备份。不想做这个比较：`SUPERVISOR_AUTO_ROLLBACK_SOFTWARE_CHECK=false`。
- 加载到一半游戏崩溃（第四轮）：也算一次失败的加载（原因“加载中游戏进程退出了”），重启由 `crash-monitor.sh` 或 Docker 做；到了重试次数照常进 HALTED。这种失败不算存档的问题，不会自动回退。第五轮起，整个容器被强制结束（`docker kill`，或 1 号进程被杀），或在 `GAME_STOP_GRACE=0` 时被 `docker stop`（Supervisor 来不及看到游戏退出）时，下次启动不再把这次停止算成失败的加载。第六轮起，正常的 `docker stop` / `docker compose down` / `docker compose restart` 也一定不算，哪怕游戏退得很快（停止时先写停止标记，Supervisor 看到后不再把游戏退出算成失败）。只有游戏自己被杀（比如内存不够时内核只杀掉游戏）照样算一次。
- 软件比较按存档分开（第五轮）：只和**这个存档自己**上次正常加载时比。换着玩几个存档时，另一个存档的成功加载不会被当成这个存档的记录；这个存档从没正常加载过，就是“没有正常加载的记录”。

### 仅看门狗模式（`watchdog_only`）

收到 `watchdog_only` 通知（严重级别），面板“房主状态”页顶上有红色横幅：HostGuard 需要的游戏接口有问题（缺了、自检出错，或者运行中一直读不到），自动驾驶和 L0–L3 自动恢复都关了；第一批功能（自动加载存档、节日、婚礼、跳过剧情、点掉对话框 `DismissDialogues`）按各自的开关照常运行。卡住时只通知你（L4），等 `Recovery.WatchdogL4HoldMinutes`（默认 5 分钟）情况还没变，才请求重启（L5）。通知和横幅里列出不能用的项。

1. 多半是游戏或 SMAPI 更新了、和这个版本的 HostGuard 不配套。看 `data/logs/version-lock-status.txt` 和 SMAPI 日志里 HostGuard 的 `ERROR`。
2. 游戏被自动更新了：按第 7 节把游戏换回锁定的版本（`./update.sh game-rollback`），或者等 HostGuard 出了配套的版本再 `./update.sh`。
3. 这个模式一直保持到游戏重启。处理好以后在面板点“重启游戏”。

### HostGuard 没有上报状态（`hostguard_no_heartbeat`）

收到 `hostguard_no_heartbeat` 通知（严重级别），面板“房主状态”页顶上有红色横幅“HostGuard 没有上报状态”，`./update.sh` 的检查显示 `FAIL hostguard_no_heartbeat`：`Mods/HostGuard/HostGuard.dll` 装好了，但游戏启动 5 分钟（`SUPERVISOR_HOSTGUARD_FIRST_HEARTBEAT_SEC`，默认 300 秒）了，HostGuard 还一次状态都没写（容器里没有 `/home/steam/.local/share/puppy-stardew/run/hostguard-state.json`，Supervisor 日志停在 WAIT_TITLE）。装了 HostGuard 时 ServerAutoLoad 是停用的（Always On Server 的节日处理也关了），所以**存档多半不会自己加载，玩家多半进不来**（`HOSTGUARD_AUTOLOAD=false` 时 ServerAutoLoad 照常开着，通知和横幅不写这句；如果只是 HostGuard.Core 没启动、HostGuard 本身加载了，它自带的自动加载可能还会把存档加载上）。`Mods/HostGuard/config.json` 里 `Ipc.Enabled` 设成了 `false` 时 HostGuard 本来就不写状态文件，Supervisor 不发这个通知，只在日志里写一条“不检查”。Supervisor 不会因为这个重启游戏（模组加载不了，重启也没用），每个游戏进程只发一次。

1. 看 SMAPI 日志 `data/saves/ErrorLogs/SMAPI-latest.txt`，搜 `HostGuard`：常见的是“Skipped mods”里写着 HostGuard 加载失败（编译出来的 DLL 不对、缺少 `HostGuard.Core.dll` 或别的依赖、SMAPI 版本不对），或者 HostGuard 加载时报了 `ERROR`；也看有没有“HostGuard.Core 启动失败”或“HostGuard.Core 没能启动”（这时只运行第一批功能，状态文件也不写）。日志里根本没有游戏启动完的内容，就是游戏在第一帧之前就卡住了（用 VNC 看一眼）。
2. 想先让玩家能进来：在 `.env` 里设 `HOSTGUARD_ENABLED=false`，运行 `docker compose up -d`。HostGuard 会被改名为 `Mods/.HostGuard.disabled`（配置保留），ServerAutoLoad 和 Always On Server 的节日处理恢复，和装 HostGuard 之前一样（切换前会先备份存档到 `data/backups/modstack/`）。修好以后改回 `HOSTGUARD_ENABLED=true` 再 `docker compose up -d`。
3. 是 `./update.sh` 之后出现的：`update.sh` 先接着等（第一次启动慢时 HostGuard 可能晚一点才上报），到 `UPDATE_SMOKE_TIMEOUT`（默认 600 秒）还是这样才算失败，自动换回上一个通过检查的镜像；没换（`--no-rollback`，或者没有可换回的镜像）就按第 2 步处理，或重新编译 HostGuard（`bash src/HostGuard/build.sh`）后再 `./update.sh --no-pull`。
4. HostGuard 后来又写出状态了（比如游戏只是启动得特别慢），Supervisor 日志里有一条“HostGuard 的第一次心跳到了”，横幅消失，不用处理。启动本来就慢的机器可以把 `SUPERVISOR_HOSTGUARD_FIRST_HEARTBEAT_SEC` 调大（最多 3600）；不想要这个提醒设 `0`。

### IPC 版本不对（`ipc_schema_mismatch`）

HostGuard 的状态文件（`run/hostguard-state.json`）带一个格式版本号 `schemaVersion`，Supervisor 只认 `1`。不对时日志写一次、发一次 `ipc_schema_mismatch`，然后当作没装 HostGuard：不判卡死、不发命令（面板的 HostGuard 操作会被拒绝），面板顶部有提示。通常是 HostGuard 模组和镜像不是同一次构建的（比如手动换了 `Mods/HostGuard`）。用同一份代码重新构建镜像（`./update.sh --no-pull`），或者换回配套的 HostGuard。版本对上以后自动恢复。

### 安全模式（SAFE_MODE）

L5 重启后，新的游戏进程加载完存档就进入安全模式（重启被拒绝、游戏还是原来那个进程时不进入）：

- 房主只做一件事：睡觉（白天站着不动时送回床上）。
- 节日默认不进（`SafeMode.FestivalAttend` 为 `true` 时照常进）。
- 完整过完一个游戏日、期间没再卡住，自动退出。
- 想马上退出：面板“退出安全模式”，或管理员在聊天里打 `!admin safemode exit`（默认用不了，条件见第 13 节）。

安全模式本身不需要处理。如果每次退出后很快又卡住，按“反复出现的卡住”处理。

### 反复出现的卡住（`fingerprint_repeated`）

1. 面板“卡住指纹”表按次数排，记下次数多的那几行：状态、菜单/事件/节日、地点、命中规则。
2. 详细记录在 `data/logs/hostguard/fingerprints.json`。注意指纹里包含游戏日期，同一个菜单在不同日期卡住是不同的指纹，所以要看“菜单 / 事件 / 节日”这一列是不是同一个（HostGuard 自己判断“反复出现”时也不看日期）。
3. 照 [rules-guide.md](rules-guide.md) 写规则。

### 玩家连不上

1. 面板上 HostGuard 状态是不是 `ACTIVE` 或 `IDLE_PAUSED`。`TITLE`、`LOADING` 很久不变就看 SMAPI 日志里 `[HostGuard]` 开头的行。
2. SMAPI 日志里有没有“联机服务已启动，UDP 24642 正在监听”。
3. 游戏版本是不是一样（第 7 节）。
4. 防火墙、中继，见 [networking.md](networking.md) 第 7 节。

## 5. 事件日志、指纹、快照

都在 `data/logs/hostguard/`：

| 文件 | 内容 |
|---|---|
| `events.jsonl` | 每行一条事件（JSON），字段 `ts`（UTC 时间）、`level`、`type`、`state`、`rule`、`action`、`fingerprintId`、`detail`。超过 `Log.MaxFileMB` 会轮换成 `events.1.jsonl`…… |
| `fingerprints.json` | 每种卡住情况一条：`id`、`state`、`menuType`、`eventId`、`festivalId`、`location`、`date`、`count`、`recentHits`、`ruleHit` |
| `snapshots/` | 面板“保存当前快照”写的完整状态 |
| `safe-mode.json` | 安全模式和 L5 记录（判断“同一天第二次 L5”用） |

常用的事件类型：`state_change`（状态变化）、`recovery_start` / `recovery_end`（一次恢复的开始和结果）、`rule_hit`（规则命中）、`autopilot_action`（自动操作）、`escalate`（L4，或 L5 被拦）、`restart_requested`（请求重启，`detail.reason` 是 `recovery_l5`、`chat_vote` 或 `chat_admin`）、`saved`（存档完成）、`error`（出错，比如 `rules.json` 格式不对）。

在服务器上快速看：

```
tail -n 50 data/logs/hostguard/events.jsonl
grep '"type":"escalate"' data/logs/hostguard/events.jsonl | tail
```

## 6. 备份和恢复

### 自动备份

Supervisor 的备份放在 `data/backups/hostguard/` 下：

| 子目录 | 什么时候做 | 保留多少 |
|---|---|---|
| `daily/` | 每个游戏日存档后（`BACKUP_ON_GAME_DAY=true`） | 每个存档最近 `BACKUP_DAILY_KEEP` 份（默认 14） |
| `season-end/` | 睡过某季 28 日的那一晚存的档另存一份（这份存档里的日期已经是下一季 1 日；有 HostGuard 时按 `saved` 事件的 `isSeasonEnd` 判断，没有 HostGuard 时按存档日期是 1 日判断，第 1 年春 1 日除外） | `BACKUP_KEEP_SEASON_END=true` 时永久保留，否则和每日一样 |
| `pre-restart/` | 每次重启游戏前 | 每个存档 20 份 |
| `pre-restore/` | 每次恢复备份前，先备份当前存档 | 每个存档 20 份 |
| `manual/` | 面板“立即备份”或命令行 | 不自动删 |

文件名是 `存档名-日期-时间-游戏日期.tar.gz`（比如 `Farm_123456789-20261217-031500-spring13y2.tar.gz`；不知道游戏日期时没有最后一段）。每份备份打包后都会检查能不能读、里面有没有存档主文件。

面板原来自带的备份（根目录 `data/backups/*.tar.gz`、`ENABLE_AUTO_BACKUP`）照旧存在，和这里是两套，互不影响。

根目录的 `./backup.sh`：容器在运行、Supervisor 开着时，它让 Supervisor 做一份 `manual/` 备份（只备份当前存档，会打印备份文件的位置）；容器没在运行或 Supervisor 关着时，和以前一样把 `data/saves` 整个打包到 `./backups/`（留 7 份）。想用老办法就加 `--legacy`。

### 恢复

面板“HostGuard 备份”表里点某一份的“恢复”，确认后：

1. Supervisor 记下要恢复哪一份，停止游戏。
2. 游戏下次启动前，先把当前存档备份到 `pre-restore/`，再解压选中的备份。
3. 游戏起来后加载的就是恢复后的存档。

失败时当前存档保持原样，并发 `backup_failed` 通知；记录在 `data/logs/supervisor/restore-pending.failed.json`。恢复不会挡住游戏启动，但最多花 `PRE_GAME_RESTORE_TIMEOUT` 秒（默认 900）。

请求恢复后超过 `SUPERVISOR_RESTORE_MAX_AGE` 秒（默认 1800）还没执行（比如游戏一直没停），这次恢复作废：标记改名为 `restore-pending.expired.json` 并发通知，需要的话重新发起。恢复被打断（比如容器被强制停止）时，下次启动会自动把存档文件夹改回去并发通知。

命令行做法（在服务器上）：

```
docker exec -u steam puppy-stardew node /home/steam/supervisor/cli.js list-backups
docker exec -u steam puppy-stardew node /home/steam/supervisor/cli.js restore daily/存档名-....tar.gz
```

`restore` 后面跟的是 `list-backups` 里的 `id`（相对 `backups/hostguard/` 的路径）。

**每月至少做一次恢复演练**：用测试存档恢复一份备份，进游戏看日期对不对。

### 异地备份

本地备份和服务器在同一块盘上，盘坏了就都没了。设 `OFFSITE_BACKUP`，每份新备份会再复制一份出去：

- `rsync`：`OFFSITE_RSYNC_TARGET=user@host:/backups/`。镜像里有 rsync 和 ssh；需要把 ssh 私钥放进 `data/ssh/`，并打开 `docker-compose.yml` 里 `./data/ssh:/home/steam/.ssh:ro` 那一行（默认注释掉）。
- `rclone`：镜像里没有 rclone，要自己放程序和配置，打开 `docker-compose.yml` 里那两行注释。`OFFSITE_RCLONE_REMOTE=名字:路径`。
- `command`：`OFFSITE_COMMAND=脚本路径`，备份文件路径作为第一个参数。

异地复制失败只发 `offsite_failed` 通知，本地备份不受影响。通知里只有退出码；具体的错误（rsync、ssh、rclone 自己的输出）在 `data/logs/supervisor/console.log`，里面目标的用户名、主机名、路径都打了码。设好后用面板“立即备份”测一次，到目标位置确认文件到了。

磁盘可用空间低于 `DISK_LOW_MB`（默认 1024 MB）会发 `disk_low` 通知。

## 7. 游戏版本锁定和手动升级

### 升级本项目（镜像和脚本）

镜像是用本目录的代码构建的（`docker-compose.yml` 里是 `build: ./docker`，镜像名 `puppy-stardew-server:local`）。只运行 `docker compose up -d` **不会**重新构建，新代码用不上；新脚本（例如 `stardew-init` 用的 `/usr/local/lib/puppy-stardew/init-container.sh`）旧镜像里没有，服务器会起不来。所以每次更新都要：

```
git pull
docker compose up -d --build
```

或者运行 `./update.sh`：它依次做 `git pull --ff-only`、把 `data/saves/` 打包到 `backups/`、把现在的镜像另打标签 `:candidate-prev`（只在它以前通过过检查时）、`docker compose build`（构建时服务器照常运行）、`docker compose up -d`，然后检查新镜像（冒烟测试）。`git pull` 失败（本地改过文件或分支分叉）时什么都不改，直接退出。`./update.sh --no-pull` 跳过 `git pull`，只按当前代码重新构建。

冒烟测试：最多等 `UPDATE_SMOKE_TIMEOUT` 秒（默认 600，可以写在 `.env` 里），看容器在运行、游戏在运行、联机已经打开（有 HostGuard 时要进入联机、UDP 24642 在监听；没有存档时收到 HostGuard 心跳就算）。没通过（或者 `docker compose up -d` 本身就失败了）就换回最后一个通过检查的镜像并重新启动，退出码不是 0。通过了才把新镜像记为“已检查”（`data/.update-state`），更新前的镜像变成 `:previous`。用 `--no-smoke`、`--no-rollback` 留下的新镜像不算通过，下次更新时不会被当作回退点，所以重复运行 `./update.sh` 不会丢掉真正能用的旧镜像（第四轮）。脚本被打断（第五轮）：构建之后按了 Ctrl-C、SSH 断开或被 kill 时，脚本把 `:candidate-prev`（更新前通过检查的镜像）改成 `:previous`，并告诉你服务器现在的情况：还没重启（还是旧镜像），或者已经用新镜像重启、但新镜像**没有检查过**。后一种情况请再运行一次 `./update.sh --no-pull`（会检查新镜像，不通过就换回 `:previous`），或者手动换回：`docker tag puppy-stardew-server:previous puppy-stardew-server:local && docker tag puppy-stardew-manager:previous puppy-stardew-manager:local && docker compose up -d`。被打断时脚本不会自己换回镜像。脚本来不及收尾就被强制结束（断电、`kill -9`）时，下次运行发现留下的 `:candidate-prev` 正是 `data/.update-state` 里记的“已检查”镜像，也会先把它改成 `:previous`。检查结束后，要是 Supervisor 在这段时间里自动换回过存档（`SUPERVISOR_AUTO_ROLLBACK`），脚本会列出来：哪个存档、换成了哪一份备份。**注意：退回的只是镜像，git 代码还是新的**，脚本会打印退回代码的命令（`git checkout <旧提交> && docker compose up -d`）；你也可以先看日志找原因。更新前就已经是 HALTED 的，脚本不退回，只提示先解除 HALTED。`--no-smoke` 不检查；`--no-rollback` 只报告、不换回。没通过时存档备份在 `backups/` 里。用了中继（`docker-compose.relay.yml`）又没在 `.env` 里设 `COMPOSE_FILE`/`COMPOSE_PROFILES` 的，更新后再执行一次 [networking.md](networking.md) 第 4.2 节第 3 步的命令。frpc 现在不带任何特权运行，令牌文件要是 644（所在目录 700）：以前用旧版 `set-token.sh` 写的令牌是 600，升级后 frpc 会报“令牌文件存在但读不了”，重新运行一次 `./docker/relay/set-token.sh`，或者 `chmod 644 data/relay/frp_token`（见 networking.md 第 4.6 节）。

游戏本身的升级是另一回事，见下面。

服务器和所有玩家的游戏版本必须一样。现在锁定的是**星露谷 1.6.15 + SMAPI 4.5.2**（写在 `docker/versions.env`）。

- 服务器只在 `data/game` 为空时下载游戏，平时不会更新。
- 每次启动 `game-version-check.sh` 会比较已安装的游戏和锁定的版本，结果写在 `data/logs/version-lock-status.txt`。
- Steam 的 build 编号：第一次在 SMAPI 报告 1.6.15 的那次启动后自动记到 `data/logs/game-build-pin.txt`。`.env` 的 `GAME_BUILD_PIN` 或 `versions.env` 的 `STEAM_BUILD_ID` 有值时用它们。
- 不一致时按 `VERSION_LOCK_ACTION` 处理：`disable-hostguard`（默认，这次启动不启用 HostGuard，回到原来的模组组合）、`warn`（只报警）、`stop`（拒绝启动）。`GAME_BUILD_STRICT=true` 等于 `stop`。

### 升级流程（比如 1.7 出来以后）

前提：SMAPI 已经出了支持新版本的版本，HostGuard 和其他在用的模组都更新并在测试机上测过。

1. 现在就做一份快照，并复制到服务器以外：
   ```
   ./update.sh game-snapshot
   ./update.sh game-snapshots        # 列出快照，在 data/backups/game-snapshots/
   ```
   Steam 只提供当前版本，快照是回到旧版本的唯一办法。默认只保留最近 3 份（`.env` 里的 `GAME_SNAPSHOT_KEEP`）；锁定版本最新的那一份另外保留、不会被自动删。重要的那份还是要复制到服务器以外。每份快照做完会整个读一遍检查；恢复快照时先解压到临时目录，成功后才替换现在的游戏文件。
2. 改 `docker/versions.env` 里的 `GAME_VERSION`、`SMAPI_VERSION`，以及 `docker/Dockerfile` 里的 `ARG SMAPI_VERSION`，重新构建镜像（`docker compose build`）。
3. 提前通知玩家约好时间一起更新。
4. 运行 `./update.sh game`。它会停服务器、先做快照、用 SteamCMD 更新、检查 SMAPI 文件是否完整（不完整就自动重装 SMAPI）、最后做一次只读的版本检查并告诉你下一步。
5. `docker compose up -d`，按 [testing.md](testing.md) 第二部分在测试存档上测。
6. 没问题：`./update.sh game-accept`，把新的 build 编号记为锁定值。
7. 有问题：`./update.sh game-rollback` 恢复最新的快照（也可以指定文件名）。新版本保存过的存档旧版本可能读不了，这时加 `--with-saves`（快照之后的进度会丢）。然后 `docker compose up -d`。

`./update.sh restore-saves <文件>` 可以只恢复存档（快照里的，或换模组组合前的备份 `data/backups/modstack/saves-*.tar.gz`），恢复前会先把当前存档打包留着。

这些命令都会先问一次，加 `-y` 跳过询问。

## 8. Steam 登录

Steam 账号只用来下载游戏文件（第一次部署，以及 `./update.sh game`）。

- 第一次：`.env` 填 `STEAM_USERNAME` 和 `STEAM_PASSWORD`，`docker compose up -d`。要 Steam Guard 验证码时，`docker attach puppy-stardew` 输入，按 **Ctrl+P 再按 Ctrl+Q** 退出（别按 Ctrl+C）；或者把验证码填到 `STEAM_GUARD_CODE` 再 `docker compose up -d`，成功后删掉。
- 登录成功后 SteamCMD 把登录会话存在 `data/steam`，以后只填 `STEAM_USERNAME` 也会先试这个会话，**所以下载完可以把 `STEAM_PASSWORD` 从 `.env` 删掉**。游戏装好后平时启动根本不登录 Steam。
- 会话失效时（日志停在要输密码的地方），再填一次 `STEAM_PASSWORD` 或用 `docker attach` 输入。
- 换账号或会话坏了：设一次 `STEAM_CLEAR_SESSION=true` 启动，之后改回 `false`。
- 日志里不会打印密码，用户名会打码。

## 9. 通知

在 `.env` 里填任意一种（可以同时填几种），`docker compose up -d` 后在面板点“发送测试通知”：

| 渠道 | 要填的 |
|---|---|
| 通用 webhook（JSON POST，可接邮件服务） | `NOTIFY_WEBHOOK_URL` |
| Discord | `NOTIFY_DISCORD_WEBHOOK_URL` |
| Telegram | `NOTIFY_TELEGRAM_BOT_TOKEN` 和 `NOTIFY_TELEGRAM_CHAT_ID`（两个都填才启用） |

- 语言：`NOTIFY_LANG=zh` 或 `en`。服务器名：`NOTIFY_SERVER_NAME`（默认是容器主机名）。
- 同一类通知 5 分钟内只发一次，下一条会带上被合并了几条；严重级别（HALTED、联机加载失败、自动回退）不合并。
- 这些值等于密码，不要发到群里或提交到仓库。Supervisor 的日志和接口不会显示它们。

通知类型：`stuck_detected`（恢复升到 L4、恢复被关掉、停住的恢复超时 `hold_timeout`；同一天拒绝第二次重启时是严重级别）、`recovery_succeeded`（只在发过“卡住”通知之后）、`restart_performed`（停止游戏之前发）、`halted`、`fingerprint_repeated`、`backup_failed`、`offsite_failed`、`disk_low`、`coop_load_failed`（只通知时，或者重试完进入 HALTED 时）、`auto_rollback`（自动换回了备份，严重级别）、`ipc_schema_mismatch`、`safe_mode_entered`、`hung_detected`、`watchdog_only`（HostGuard 进入仅看门狗模式，严重级别，见第 4 节）、`hostguard_no_heartbeat`（装了 HostGuard，但游戏启动后一直没有上报状态，存档多半不会自己加载（HOSTGUARD_AUTOLOAD=false 时例外），严重级别，见第 4 节）、`test`。没有邮件（SMTP）渠道：要邮件就把通用 webhook 接到能转发邮件的服务上。

## 10. 面板“房主状态”页各部分

| 部分 | 看什么 / 能做什么 |
|---|---|
| 顶部六格 | HostGuard 状态、已持续、在线玩家、游戏日期、恢复级别、心跳（多少秒前） |
| HostGuard 详情 | 安全模式、降级的游戏接口、节日/事件策略、在线名单、房主位置、当前菜单、当前事件/节日、版本、存档 |
| 监督进程 | 状态、最近重启、HALTED、最近备份、联机加载（是否加载好、失败几次）、UDP 24642、空闲冻结、数据来源。IPC 版本不对、联机加载失败过、刚自动回退过时，顶部有提示 |
| 操作 | 立即备份、重启游戏、重新加载规则、退出安全模式、解除 HALTED、发送测试通知、保存当前快照、唤醒（解冻） |
| 临时策略 | 临时改节日参加/跳过、事件不跳过/只跳过私有事件，1 到 1440 分钟后自动恢复 |
| 强制执行恢复级别 | 立即执行 L1 到 L5，会打断玩家，要确认 |
| 以房主身份说一句 | 用房主在游戏聊天里发一句话，最多 200 字 |
| 最近事件、卡住指纹、状态快照 | 见第 5 节 |
| HostGuard 备份 | 下载、恢复 |
| 规则表 rules.json | 查看、检查格式；`HOSTGUARD_PANEL_RULES_EDIT=true` 时可以在线编辑和回滚，见 [rules-guide.md](rules-guide.md) |

Supervisor 没运行时，页面顶部会提示“直接读取文件（只读）”，能看不能操作。

面板只有一个管理员密码，登录后都是管理员权限。面板端口不要对外开放，用 SSH 隧道访问（见 [launch-checklist.md](launch-checklist.md)）。

## 11. 玩家加入

- **电脑**：合作 → 加入 → 输入服务器 IP（不加端口）。
- **手机**：手机版联机是隐藏功能，要先按官方移动端联机指南在标题画面解锁，然后只能输入 IP 加入。iPhone 第一次会弹“本地网络”权限，允许后再试一次。Apple Arcade 的 “Stardew Valley+” 不能联机。
- 版本必须一样。有玩家反映 iOS 1.6.15 的构建号和电脑版不同、一直卡在“连接中”；手机连不上时先对比两边的版本号和构建号。
- 服务器要允许 IP 加入：`ALLOW_IP_CONNECTIONS=true`（默认），每次游戏启动前会自动写进 `startup_preferences`。IP 直连开着时聊天里的 `!admin` 命令默认用不了（见第 13 节）。
- 每个玩家需要一间空小屋。

## 12. 中继

服务器直连不通（家里宽带没有公网 IP、云厂商挡 UDP 等）时，可以用自己的 VPS 做 frp 中转（`relay-frp`）。怎么判断、怎么装、怎么测，都在 [networking.md](networking.md)。

## 13. 聊天命令（给玩家和管理员）

| 命令 | 作用 |
|---|---|
| `!help` | 列出能用的命令 |
| `!status` | 房主状态、游戏日期、在线人数 |
| `!whoami` | 显示自己的玩家 ID（填 `Chat.Admins` 要用） |
| `!unstick` | 手动让房主开始恢复（最高到 L3，冷却 300 秒） |
| `!event` | 节日里跳过倒计时，马上开始主活动 |
| `!restart` | 投票重启：要超过在线玩家（不算房主）的一半同意，2 人或更多在线时至少 2 票，只有 1 人在线时 1 票。两次聊天重启之间至少隔 30 分钟（`Chat.RestartCooldownMinutes`） |
| `!sleep` | 只显示多少人准备睡了（默认关） |
| `!admin ...` | 管理员命令：`restart`、`safemode exit`、`policy festival attend\|skip [分钟]`、`policy event play\|skip_private_only [分钟]`、`policy reset`、`reload` |

管理员要写在 `config.json` 的 `Chat.Admins` 里，**只能写玩家 ID，不能写名字**（任何人都能起同样的名字），默认没有管理员。查 ID：让这位玩家在聊天里输入 `!whoami`，把显示的数字写成字符串，例如 `"Admins": ["-1234567890123456789"]`，改完重启游戏。写了名字的项会被忽略，SMAPI 日志里有警告。`!admin restart` 不受 HostGuard 的 `Chat.RestartCooldownMinutes` 和 Supervisor 的 `SUPERVISOR_CHAT_RESTART_COOLDOWN` 限制（重启次数上限照样算），投票刚请求过重启时也照样会发出去。每人每分钟最多 3 条命令。

**IP 直连开着时，聊天管理员命令默认不能用**：用 IP 加入的玩家不经过 Steam 核对身份，可以冒用管理员的玩家 ID。IP 直连默认开着（`ALLOW_IP_CONNECTIONS`），所以 `Chat.AdminRequiresSteam=true`（默认）时所有 `!admin` 命令都会被拒绝，聊天里会说明原因；`Chat.Admins` 不是空的时，启动时 SMAPI 日志里也有警告。HostGuard 除了看 `ALLOW_IP_CONNECTIONS`，还看游戏里实际的 IP 直连设置：`.env` 里设了 `false`，但游戏里的设置还是开着或者读不到（比如 `startup_preferences` 没改成功），也按“开着”处理，SMAPI 日志里有一条警告。管理员平时用网页面板操作。确实要在聊天里用：关掉 IP 直连（`.env` 里 `ALLOW_IP_CONNECTIONS=false`，`docker compose up -d`，再确认 SMAPI 日志里没有上面那条警告；手机玩家就进不来了），或者接受被冒用的风险，把 `Chat.AdminRequiresSteam` 改成 `false`。

不用聊天也能做同样的事：

| 聊天命令 | 面板“房主状态”页 | 命令文件的 `type` |
|---|---|---|
| `!admin restart` | “重启游戏” | 没有（重启由 Supervisor 做，用面板或 `POST /api/restart`） |
| `!admin safemode exit` | “退出安全模式” | `exit_safe_mode` |
| `!admin policy ...` | “临时策略” | `set_policy`，`args` 如 `{"festivalPolicy":"skip","ttlMinutes":30}` |
| `!admin policy reset` | 没有一模一样的按钮：在“临时策略”里设回 `config.json` 里的值（默认“节日：参加”“事件：不跳过”），到时间后自动恢复 | 同样用 `set_policy` 设回原来的值 |
| `!admin reload` | “重新加载规则” | `reload_rules` |

面板打不开时，可以在服务器上直接写一个命令文件（先写 `.tmp` 再改名，HostGuard 每秒处理一次，结果在 `run/commands/done/` 里同名的文件，坏文件会被移到 `run/commands/failed/`）：

```
docker exec -u steam puppy-stardew sh -c 'd=/home/steam/.local/share/puppy-stardew/run/commands; n=$(date +%s%3N)-manual; printf "{\"id\":\"%s\",\"type\":\"reload_rules\",\"args\":{}}" "$n" > "$d/$n.json.tmp" && mv "$d/$n.json.tmp" "$d/$n.json" && sleep 3 && cat "$d/done/$n.json"'
```
