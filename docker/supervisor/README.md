# Supervisor（监督进程）

Supervisor 是跑在游戏容器里的一个后台 Node.js 进程，和游戏放在同一个容器里，但不在游戏进程里面。游戏线程卡死时，游戏里的 HostGuard 模组没法自己处理，这时由 Supervisor 在外面重启游戏、做备份、发通知。

- 启动方式：容器入口脚本在启动游戏前执行 `node /home/steam/supervisor/index.js`，放到后台运行。`SUPERVISOR_ENABLED=false` 时不启动。
- 运行环境：必须兼容 Node 12（Ubuntu 22.04 自带的 nodejs），只用 Node 自带模块，没有 npm 依赖。
- 接口约定以 `docs/hostguard/architecture.md` 为准，这里只做说明。

## 它做什么

| 功能 | 说明 |
|---|---|
| 心跳和卡死检测 | 每秒读一次 `run/hostguard-state.json`。**只有在本次游戏进程里收到过 HostGuard 心跳以后**才会判断卡死：心跳超过 `SUPERVISOR_HEARTBEAT_TIMEOUT` 秒（加载、换日时放宽一倍）就算卡死（HUNG）。没装 HostGuard、或者 HostGuard 从没写过心跳时，Supervisor 绝不会去杀游戏进程。 |
| 生命周期状态 | `INIT STARTING_GAME WAIT_TITLE COOP_LOAD RUNNING HUNG RESTART HALTED`，以及实验性的 `FROZEN`。联机加载失败的处理见下一行。 |
| 联机加载失败（规格 §8.3，`lib/coopload.js`） | 每个游戏进程判断一次。算失败：HostGuard 写了 `autoload` 事件 `gave_up`；游戏启动 `SUPERVISOR_COOP_LOAD_TIMEOUT` 秒后还没进入联机；装了 HostGuard 时，HostGuard 已经报 `RUNNING` 但 UDP 24642 连续 60 秒没在监听（读 `/proc/net/udp`、`/proc/net/udp6`，端口十六进制 `6042`、状态 `07`；`SUPERVISOR_COOP_UDP_CHECK=false` 或 `ALLOW_IP_CONNECTIONS=false` 时不看，读不到这两个文件也不看）。HostGuard 这次自己开始加载了（`autoload` `started`）才重启再试（原因 `coop_load`，走普通的受限重启），最多 `SUPERVISOR_COOP_LOAD_RETRIES` 次；最后一次也失败就发 `coop_load_failed`（带“已进入 HALTED”）并进入 HALTED（`coop_load_failed`）。没有自己开始加载（没有存档、`HOSTGUARD_AUTOLOAD=false`、有人在 VNC 里）或 `SUPERVISOR_COOP_LOAD_RETRIES=0` 时只发一次通知。成功一次计数清零；上次失败超过 24 小时也从头算；解除 HALTED 时也清零。计数在 `state.json` 的 `coopLoad` 里。 |
| 自动回退存档（规格 §8.4，默认关） | `SUPERVISOR_AUTO_ROLLBACK=true` 时，最后一次也失败、而且每次都是 HostGuard 报告同一个存档加载失败（`autoload` 的 `failed` 或 `timeout`），就在这个存档的 `daily`、`season-end` 备份里找最新的一份：早于第一次失败时游戏的启动时间、能打开、主存档文件和现在这份不一样。找到就按“恢复备份”的流程登记（当前存档先备份到 `pre-restore/`），重启一次，发 `auto_rollback`。每 `SUPERVISOR_AUTO_ROLLBACK_WINDOW` 秒最多一次（`state.json` 的 `lastAutoRollbackUtc`）。换回的存档也失败，或者恢复没做成，就进入 HALTED。 |
| 软件指纹和“软件变了不回退”（第四轮，`lib/software.js`） | 每次联机加载成功，在 `state.json` 的 `lastGoodLoad` 记下当时的软件：镜像 ID（`/home/steam/image-build-id`）、`versions.env` 摘要、游戏、SMAPI、HostGuard、规则表版本、模组组合摘要（`Mods/` 下每个模组的文件夹名、`UniqueID`、`Version`）。自动回退前比较：有一项变了就不回退（`software_changed`，HALTED 通知里列出变了的项），没有记录也不回退（`no_baseline`）。`SUPERVISOR_AUTO_ROLLBACK_SOFTWARE_CHECK=false` 不比较。第五轮：按存档分别记在 `goodLoads`（最近 10 个存档），只和**读不出来的这个存档**上次加载成功时比（别的存档的记录不算，没有就是 `no_baseline`）；`lastGoodLoad` 仍是所有存档里最近的一次。游戏、SMAPI、HostGuard、规则表版本只取当前游戏进程写的状态文件，上一个进程留下的不用（记为读不到）。 |
| 加载中崩溃（第四轮） | HostGuard 开始加载后、成功之前游戏进程自己没了，算一次失败的加载（原因 `process_exited`，不算存档的问题），不由 Supervisor 重启。“正在加载”记在 `state.json` 的 `coopLoadInProgress`，Supervisor 自己也重启了照样算。Supervisor 自己发起的重启、`docker stop` 都不算（第六轮：`run-as-steam.sh` 给游戏发停止信号之前先写停止标记 `/run/puppy-stardew/stop-requested`，Supervisor 只读它；看到以后游戏退出一律不算，关闭时也清掉记录）。第五轮：退出前 HostGuard 报过读档失败也不算存档的问题（`saveLoadFailed: false`）；记录里带这次容器运行的标识（`runId`：`boot_id` 加容器 1 号进程的启动时间），Supervisor 关闭时游戏已经不在了就标 `exitSeen`。来自另一次容器运行、又没有 `exitSeen` 的记录（整个容器被强制结束：`docker kill` 或 1 号进程被杀；`GAME_STOP_GRACE=0` 时的停止）不算，只写日志并清掉。只有游戏进程被杀（比如内存不够时内核只杀掉游戏）照样算。 |
| 卡住通知的细节（第五轮） | `escalate` 的 `detail.outcome` 和 `detail.restartAfterMinutes` 会带进 `stuck_detected`：`restart_not_done`（请求的重启等了 `holdMinutes` 分钟还没发生）标题是“请求的重启没有发生”，critical，不合并；`restart_refused`（到了 L5 但 HostGuard 没有请求重启）标题是“房主卡住，没有自动重启”；`hold_timeout` 写等了多少分钟没人处理；仅看门狗模式的 L4 写“N 分钟内情况没有变化，接着会重启游戏”。 |
| 装了 HostGuard 却没有心跳（实跑后新增） | `Mods/HostGuard/HostGuard.dll` 在（ServerAutoLoad 因此停用），游戏进程启动 `SUPERVISOR_HOSTGUARD_FIRST_HEARTBEAT_SEC` 秒（默认 300）后 HostGuard 还没写过一次状态文件（多半是 HostGuard 或 HostGuard.Core 没有启动成功）：写错误日志，发 `hostguard_no_heartbeat`（critical，每个游戏进程一次），`/api/status` 的 `supervisor.hostguardNoHeartbeat` 有值，面板显示红色横幅，`smoke-check` 回 `FAIL hostguard_no_heartbeat`（`update.sh` 把它当 `WAIT`，到时还是它才算失败）。从游戏进程的启动时间算，Supervisor 重启不重新计时。只通知，不重启。没有 DLL（没装或被停用）、`Mods/HostGuard/config.json` 里 `Ipc.Enabled` 是 `false`（HostGuard 本来就不写状态文件；每个游戏进程写一条普通日志）、**这个游戏进程（pid 相同）**的状态文件版本不支持（以前进程留下的旧文件不算）、正在重启、冻结中、`docker stop` 时不算；来了第一次心跳就清掉并写日志。 |
| 仅看门狗模式通知（第四轮） | 收到 HostGuard 的 `watchdog_only` 事件时发 `watchdog_only`（critical），每个游戏进程一次；`/api/status` 顶层有 `watchdogOnly`、`degraded`，面板据此显示红色横幅。 |
| IPC 版本检查（规格 §13） | 只认 `schemaVersion: 1`（`lib/hostguard.js` 的 `SUPPORTED_SCHEMA_VERSIONS`）。缺少、不是数字或不支持时，中英文日志写一次、发一次 `ipc_schema_mismatch`，然后当作没有 HostGuard（不判卡死），不写命令文件（命令类 API 回 409 `ipc_schema_mismatch`）；版本对上后自动恢复。`/api/status` 的 `supervisor.ipcSchema` 显示结果。 |
| 受限重启 | 卡死、HostGuard 请求重启（`restart_requested`，L5）或 API 请求时执行。重启前：有人在线先在聊天里广播（`chat_say`）并等 15 秒；没人在线先发 `save_now`，最多等 15 秒（只在 HostGuard 还有响应时做）。然后做一次 `pre-restart` 备份，记下重启历史，发出“正在重启游戏”的通知（最多等 5 秒），最后对游戏进程发 SIGTERM，10 秒后还没退出就发 SIGKILL。游戏由 `crash-monitor.sh` 或 Docker 的 `restart: unless-stopped` 重新拉起。**默认模式（`ENABLE_CRASH_RESTART=false`）下这等于重启整个容器**，见下文“默认模式下重启的是整个容器”。 |
| 限频和 HALTED | `SUPERVISOR_RESTART_WINDOW` 秒内最多 `SUPERVISOR_RESTART_MAX` 次；两次重启之间至少间隔 `SUPERVISOR_RESTART_DELAY × 2^(n-1)` 秒，最多 300 秒。自动重启（卡死、L5）超过上限就进入 HALTED：不再自动重启，只发通知，需要在面板或 API 里解除。同一个游戏日第二次需要 L5 时（第一次 L5 是之前的游戏进程记下的，也就是重启真的发生过），正常情况下 HostGuard 自己不再请求重启，而是写一条 `restart_loop` 的 `escalate`，Supervisor 发一条 critical 通知“本游戏日不再自动重启”，**不进入 HALTED**；只有 HostGuard 还是第二次写了 `restart_requested` 时，才按后备规则进入 HALTED（`l5_repeat`）。同一个游戏进程也不会为同一天请求第二次重启（上一次被拒绝时，它只写一条 `autopilot_action`，`result: restart_already_requested`，等管理员）。重启历史保存在 `logs/supervisor/state.json`，容器重启后仍然有效。 |
| 聊天请求的重启 | 玩家在聊天里投票（`chat_vote`）或管理员用聊天命令（`chat_admin`）请求的重启不算 L5，**永远不会让 Supervisor 进入 HALTED**。窗口内总重启次数已到上限、距离上次聊天重启不到 `SUPERVISOR_CHAT_RESTART_COOLDOWN` 秒（默认 1800，记在 state.json 里；只对投票 `chat_vote` 有效，管理员的 `chat_admin` 不受这个限制）、处于 HALTED、或自动重启关闭时，这次重启直接不做，写日志，并在游戏聊天里说明原因。`chat_admin` 的重启照样算进窗口内的总次数，也会重新开始冷却计时。聊天重启算进窗口内的总次数（影响管理员手动重启和聊天重启），但判断“自动重启是否超过上限、要不要进 HALTED”时不算它们，保证卡死后的自动恢复不会被玩家的重启占满。 |
| 备份 | HostGuard 每次存档（`saved` 事件，每个游戏日一次）后备份；重启前备份；API 或命令行手动备份。打包前等存档稳定（间隔 1 秒两次检查总大小和最新修改时间都不变，最多等 30 秒），用系统 `tar` 打包，打包后用 `tar -tzf` 检查，必须包含 `<存档名>/<存档名>` 主文件。没装 HostGuard 时，改为发现存档主文件被改写后做每日备份。 |
| 恢复备份 | 游戏运行时不能解压。API 收到恢复请求后写 `logs/supervisor/restore-pending.json`，然后停止游戏；游戏下次启动前 `pre-game-start.sh` 调用 `node cli.js apply-pending-restore`：先把当前存档备份到 `backups/hostguard/pre-restore/`，再解压，最后删除标记文件。失败时当前存档保持原样，标记改名为 `restore-pending.failed.json`，并发通知。标记登记后超过 `SUPERVISOR_RESTORE_MAX_AGE` 秒（默认 1800）还没执行，就不再执行：标记改名为 `restore-pending.expired.json` 并发通知，需要的话重新发起恢复。命令行工具不写 `state.json`（Supervisor 可能同时在运行），结果写到 `restore-result.json`，由运行中的 Supervisor 接收（记入恢复历史和“最近一次备份”，命令行没能发出的失败通知由它补发）。恢复进行中（有标记或 `restore-running.json`）时暂停“没有 HostGuard 时按存档变化做备份”。恢复的两次改名之间被打断（超时、SIGKILL）会让存档文件夹暂时不见：命令行工具和 Supervisor 启动时都会检查 `Saves/` 里留下的 `.puppy-restore-old-*` 文件夹，存档文件夹不见了就把旧的改回去，并发通知；`.puppy-restore-*` 解压用的临时文件夹直接删除。 |
| 异地备份 | `OFFSITE_BACKUP=none|rclone|rsync|command`。失败只告警（`offsite_failed`），不影响本地备份。通知里只写退出码；rsync/ssh/rclone 自己的错误输出只写进本机日志，而且目标里的用户名、主机名和路径都打码。 |
| 通知 | 通用 webhook、Discord、Telegram。同一类型 5 分钟内只发一次，下一次发送时带上被合并的数量；critical 级别不合并。 |
| 指标 | 每 15 秒写一次 Prometheus 文本文件，由 `status-reporter.sh` 拼到原有指标后面。 |
| 本机 API | 只监听 `127.0.0.1`，给面板用。 |
| 空闲冻结（实验性，默认关） | 见下文。 |

## 文件和目录

| 路径（容器内默认值） | 内容 |
|---|---|
| `~/.local/share/puppy-stardew/run/hostguard-state.json` | HostGuard 写的状态（心跳） |
| `~/.local/share/puppy-stardew/run/commands/` | 发给 HostGuard 的命令（结果在 `done/`） |
| `~/.local/share/puppy-stardew/run/supervisor-token` | 自动生成的 API 令牌（权限 600） |
| `~/.local/share/puppy-stardew/run/supervisor-status.json`、`supervisor.pid` | 状态快照、进程号 |
| `~/.local/share/puppy-stardew/logs/hostguard/events.jsonl` | HostGuard 事件（Supervisor 从文件末尾开始增量读取，支持日志轮转） |
| `~/.local/share/puppy-stardew/logs/supervisor/state.json` | 重启历史、HALTED、每个游戏日的 L5 次数、最近一次备份、冻结状态 |
| `~/.local/share/puppy-stardew/logs/supervisor/audit.jsonl` | API 写操作审计日志 |
| `~/.local/share/puppy-stardew/logs/supervisor/supervisor.log` | Supervisor 日志（超过 5 MB 轮转一次） |
| `~/.local/share/puppy-stardew/logs/supervisor/restore-pending.json`、`restore-last.json` | 待恢复标记、上次恢复结果（面板显示） |
| `~/.local/share/puppy-stardew/logs/supervisor/restore-pending.failed.json`、`restore-pending.expired.json` | 执行失败、过期没执行的恢复标记（留着方便查看，不会再执行） |
| `~/.local/share/puppy-stardew/logs/supervisor/restore-result.json`、`restore-running.json` | 命令行交给 Supervisor 的恢复结果（接收后删除）；恢复进行中的锁文件 |
| `~/.local/share/puppy-stardew/backups/hostguard/{daily,season-end,manual,pre-restart,pre-restore}/` | 备份。放在子目录里，面板清理根目录旧备份时不会删到。打包中的文件叫 `.tmp-<进程号>-...`；备份被停止或崩溃打断时留下的这种文件，Supervisor 启动时删除（进程已不在，或文件超过 1 小时），Supervisor 收到停止信号时也删掉自己的 |
| `~/.local/share/puppy-stardew/metrics-supervisor.prom` | 指标文件 |

备份文件名：`<存档名>-<YYYYmmdd-HHMMSS>-<季节><日>y<年>.tar.gz`，例如 `Farm_123456789-20261216-050000-spring13y1.tar.gz`。不知道游戏日期时（手动备份、重启前备份）省略最后一段。同一秒里重名时末尾加 `-2`、`-3`。

保留规则（按存档分别计算）：`daily` 留最近 `BACKUP_DAILY_KEEP` 个；`season-end`（季末的备份另存一份：有 HostGuard 时只看 `saved` 事件里的 `isSeasonEnd`，也就是“刚结束的那一天是 28 日”，存档里的日期是第二天早上，不拿它判断；`isSeasonEnd` 不是 true 的不算季末。没有 HostGuard、靠发现存档文件变化做备份时，按存档日期判断：过夜存档里已经是第二天的日期，所以存档日期是 1 日就说明上一季刚结束，第 1 年春 1 日（新农场）除外）在 `BACKUP_KEEP_SEASON_END=true` 时永久保留，设为 false 时和 daily 一样只留最近的几个；`pre-restart`、`pre-restore` 各留最近 20 个；`manual` 不自动删除。

## 环境变量

| 变量 | 默认 | 说明 |
|---|---|---|
| `SUPERVISOR_ENABLED` | `true` | false 时不启动 |
| `SUPERVISOR_HEARTBEAT_TIMEOUT` | `60` | 心跳超时（秒，5–86400） |
| `SUPERVISOR_HOSTGUARD_FIRST_HEARTBEAT_SEC` | `300` | 实跑后新增：装了 HostGuard 时，游戏进程启动多少秒后还没有一次心跳就发 `hostguard_no_heartbeat`（0 = 关，其他 60–3600；不对时按 300） |
| `SUPERVISOR_AUTO_RESTART` | `true` | 卡死和 L5 时是否自动重启；false 时只通知 |
| `SUPERVISOR_RESTART_MAX` | `5` | 时间窗口内最多重启次数 |
| `SUPERVISOR_RESTART_WINDOW` | `3600` | 时间窗口（秒） |
| `SUPERVISOR_RESTART_DELAY` | `10` | 退避基数（秒），实际间隔 `DELAY × 2^(n-1)`，最多 300 秒 |
| `SUPERVISOR_API_PORT` | `18701` | API 端口（只监听 127.0.0.1，不要在 compose 里映射） |
| `SUPERVISOR_API_TOKEN` | 空 | API 令牌；为空时启动时随机生成并写到 `run/supervisor-token`。自己设置时至少 16 个字符，太短启动日志会警告 |
| `SUPERVISOR_CHAT_RESTART_COOLDOWN` | `1800` | 聊天投票（`!restart`）请求的重启两次之间至少隔多少秒（0–604800，0 表示不限制）；记在 state.json 里，容器重启后仍然有效。管理员的 `!admin restart`（`chat_admin`）不受这个限制，但会重新开始计时。聊天请求的重启永远不会导致 HALTED |
| `SUPERVISOR_RESTORE_MAX_AGE` | `1800` | 恢复标记的有效期（秒，60–2592000）；超过这个时间还没执行的恢复会作废 |
| `SUPERVISOR_COOP_LOAD_TIMEOUT` | `600` | 游戏启动后多少秒还没进入联机算一次失败（30–86400） |
| `SUPERVISOR_COOP_LOAD_RETRIES` | `2` | 联机加载失败后重启再试几次，之后进入 HALTED（0–20；0 = 只通知） |
| `SUPERVISOR_COOP_UDP_CHECK` | `true` | 装了 HostGuard 时，进入联机还要求 UDP 24642 在监听；`ALLOW_IP_CONNECTIONS=false` 时自动关 |
| `SUPERVISOR_AUTO_ROLLBACK` | `false` | 存档加载不了时自动换回最近一份好的备份 |
| `SUPERVISOR_AUTO_ROLLBACK_WINDOW` | `86400` | 自动回退最多每多少秒一次（3600–31536000） |
| `SUPERVISOR_AUTO_ROLLBACK_SOFTWARE_CHECK` | `true` | 第四轮：上次正常加载以后软件变了，或没有正常加载的记录，就不自动回退；`false` = 不比较 |
| `VERSIONS_FILE`、`SUPERVISOR_IMAGE_ID_FILE` | `/home/steam/versions.env`、`/home/steam/image-build-id` | 内部用（测试）：软件指纹读的两个文件 |
| `ENABLE_CRASH_RESTART` | `false` | 原有变量，Supervisor 只读取它：决定重启时只重启游戏（true），还是整个容器跟着重启（false，见下文） |
| `BACKUP_ON_GAME_DAY` | `true` | 每个游戏日存档后备份 |
| `BACKUP_DAILY_KEEP` | `14` | 每个存档保留的每日备份数 |
| `BACKUP_KEEP_SEASON_END` | `true` | 季末备份永久保留 |
| `OFFSITE_BACKUP` | `none` | `none`、`rclone`、`rsync`、`command` |
| `OFFSITE_RCLONE_REMOTE` | 空 | rclone 目标，例如 `myremote:stardew`。镜像不带 rclone，需要自己装好并配置 |
| `OFFSITE_RSYNC_TARGET` | 空 | rsync 目标（ssh），例如 `user@host:/backups/`。里面有用户名、主机名和路径，在日志和通知里写成 `***` |
| `OFFSITE_COMMAND` | 空 | 自定义程序的路径；备份文件路径作为第一个参数传入。不经过 shell。这个值和 `OFFSITE_RCLONE_REMOTE` 一样，在日志和通知里写成 `***` |
| `OFFSITE_TIMEOUT` | `1800` | 异地备份超时（秒） |
| `DISK_LOW_MB` | `1024` | 备份所在磁盘可用空间低于这个值（MB）时发 `disk_low`（最多每小时一次）；0 表示不检查 |
| `NOTIFY_WEBHOOK_URL` | 空 | 通用 webhook（JSON POST：`type level title message ts server`）。想发邮件可以接一个把 webhook 转成邮件的服务 |
| `NOTIFY_DISCORD_WEBHOOK_URL` | 空 | Discord webhook |
| `NOTIFY_TELEGRAM_BOT_TOKEN`、`NOTIFY_TELEGRAM_CHAT_ID` | 空 | Telegram 机器人，两个都填才启用 |
| `NOTIFY_LANG` | `zh` | 通知和日志语言，可改 `en` |
| `NOTIFY_SERVER_NAME` | 主机名 | 通知里显示的服务器名（也会读 `SERVER_NAME`） |
| `IDLE_FREEZE` | `false` | 实验性空闲冻结 |
| `IDLE_FREEZE_AFTER_SECONDS` | `600` | 没人在线多久后冻结 |
| `IDLE_FREEZE_MAX_HOURS` | `24` | 冻结最长时间，到时解冻做一次健康检查 |
| `HOSTGUARD_RUN_DIR` | `~/.local/share/puppy-stardew/run` | 运行时目录 |
| `HOSTGUARD_DATA_DIR` | `~/.local/share/puppy-stardew/logs/hostguard` | HostGuard 数据目录 |

一般不用改、主要给测试用的变量：`SUPERVISOR_DATA_DIR`（Supervisor 数据目录）、`BACKUPS_DIR`（备份根目录，和面板同名）、`SAVES_DIR`（存档目录）、`METRICS_FILE`、`HOSTGUARD_DLL`（用来判断是否装了 HostGuard，只影响提示）、`SUPERVISOR_PROC_DIR`（默认 `/proc`）、`SUPERVISOR_STOP_MARKER_FILE`（第六轮，默认 `/run/puppy-stardew/stop-requested`：`run-as-steam.sh` 在 `docker stop` 时写的停止标记，Supervisor 只读）、`SUPERVISOR_GAME_PROCESS`（游戏进程名，默认 `StardewModdingAPI`）、`SUPERVISOR_KILL_GRACE`（SIGTERM 到 SIGKILL 的秒数，默认 10）、`SUPERVISOR_PRE_RESTART_WAIT`（重启前等待秒数，默认 15）、`SUPERVISOR_TAR`（tar 程序，默认 `tar`）、`NOTIFY_TELEGRAM_API_BASE`、`SUPERVISOR_DEBUG=true`（输出调试日志）。

填错的数值会被忽略并改用默认值，启动日志里有警告。

## 默认模式下重启的是整个容器

默认（`ENABLE_CRASH_RESTART=false`）时，游戏是容器的主程序：容器入口脚本最后用 `exec` 启动游戏，游戏一退出，容器就退出。所以 **Supervisor 重启游戏 = 重启整个容器**：Supervisor 自己、Web 面板也会跟着停掉，然后由 Docker 的重启策略（`restart: unless-stopped`）把容器重新拉起；用了 FRP 中转时，中转 sidecar 由它自己的看门狗重新连上。为此 Supervisor 在停止游戏之前就把重启历史写进 `state.json`，并先发出“正在重启游戏”的通知（最多等 5 秒），停止游戏以后不再依赖任何还没写下的状态。

使用 Supervisor 时建议设 `ENABLE_CRASH_RESTART=true`：这时游戏由 `crash-monitor.sh` 的循环拉起，重启只影响游戏进程，Supervisor 和面板一直在运行，重启更快，通知和日志也不会中断。

## 本机 REST API

- 地址：`http://127.0.0.1:${SUPERVISOR_API_PORT}`，只在容器内能访问。
- 每个请求都要带 `X-Supervisor-Token: <令牌>`，令牌比较用的是固定耗时比较。令牌不对返回 401。
- 写操作（所有 POST）写审计日志 `logs/supervisor/audit.jsonl`：`ts`、`actor`（请求头 `X-Actor`，默认 `api`）、`action`、`args`（名字像密码、令牌的字段写成 `***`）、`result`。
- 请求体必须是 JSON 对象，最大 64 KB（超过返回 413）。所有回答都是 JSON。

| 方法与路径 | 请求 | 回答 |
|---|---|---|
| `GET /api/status` | — | `{supervisor:{state,since,restarts,halted,haltedReason,frozen,lastBackup,hostguardAutoLoad,udpListening,coopLoad,ipcSchema,savesPresent,...}, hostguard:<状态文件内容或 null（版本不支持时也是 null）>, heartbeatAgeSeconds, watchdogOnly, degraded}`。`watchdogOnly`：状态文件的同名字段，没有状态文件时 `null`；`degraded`：状态文件的 `degraded`（最多 50 项）。`coopLoad` 另有 `lastGoodLoadUtc`、`loadInProgress`（第四轮）。`udpListening`：`true`/`false`，读不到端口表时 `null`；`coopLoad`：`loaded`、`failures`、`retries`、`udpCheck`、`attempts`（最近 5 次）、`afterRollback`、`autoRollback`、`lastAutoRollbackUtc` 等；`ipcSchema`：`{supported,ok,found,mismatchSinceUtc}`；`hostguardNoHeartbeat`（实跑后新增）：装了 HostGuard、游戏进程启动 `SUPERVISOR_HOSTGUARD_FIRST_HEARTBEAT_SEC` 秒后还没有心跳时为 `{sinceUtc（游戏进程启动时间）,seconds,pid,detectedUtc,limitSeconds}`，否则 `null`（也写进 `run/supervisor-status.json`） |
| `GET /api/events?limit=50` | limit 1–500 | `{events:[...]}`，最新的在前，跨 `events.N.jsonl` 读取 |
| `GET /api/fingerprints?offset=0&limit=50` | — | `{total,offset,limit,items:[...]}`，按最后出现时间倒序 |
| `GET /api/backups` | — | `{backups:[{id,kind,file,size,createdUtc,gameDate,save}]}`，`id` 是相对 `backups/hostguard/` 的路径 |
| `POST /api/command` | `{type,args}` | 只透传命令白名单里的类型。HostGuard 接受回 200，拒绝回 409（带 `error`），10 秒没处理回 504（命令文件会被收回） |
| `POST /api/restart` | `{reason}` | 202 `{accepted:true,waitSeconds}`；没有游戏进程、正在重启、HALTED 时回 409；超过次数上限回 429 |
| `POST /api/halt/clear` | — | `{halted:false,changed}`，同时清空每个游戏日的 L5 计数，之后重新开始计算重启次数 |
| `POST /api/backup` | — | `{backup:{id,kind,file,size,createdUtc,gameDate,save}}`，失败回 500 |
| `POST /api/restore` | `{id}` | 202 `{accepted:true,pending,gameStopping}`；备份不存在 404，备份内容不对 422 |
| `POST /api/rules/reload` | — | 发 `reload_rules` |
| `POST /api/policy` | `{festivalPolicy,eventPolicy,ttlMinutes}` | 发 `set_policy`（ttlMinutes 1–10080，默认 60） |
| `POST /api/safe-mode/exit` | — | 发 `exit_safe_mode` |
| `POST /api/wake` | — | `{wasFrozen}`，解除空闲冻结 |
| `POST /api/notify/test` | — | `{configured,results:[{channel,ok,error}]}`，向每个已配置的渠道发一条测试消息 |

## 命令行

在容器里运行 `node /home/steam/supervisor/cli.js <命令>`：

| 命令 | 说明 |
|---|---|
| `apply-pending-restore` | 执行待恢复的备份（`pre-game-start.sh` 在游戏启动前调用）。没有标记时什么也不做；游戏还在运行时不执行，返回 2 |
| `status` | 显示状态（Supervisor 没运行时读文件） |
| `backup-now [--save <存档名>]` | 立即备份（Supervisor 在运行时通过 API 做，避免两个备份同时进行） |
| `list-backups` | 列出备份 |
| `restore <id>` | 恢复备份 |
| `halt-clear` | 解除 HALTED（同时清零联机加载失败次数） |
| `smoke-check [--halted-before <ISO 时间\|none>]` | 给 `update.sh` 用的冒烟检查，输出一行 `OK …` / `WAIT …` / `FAIL …` / `HALTED_BEFORE …`。退出码：0 = 通过（装了 HostGuard 时：`RUNNING` 且联机加载成功；没有存档或关了自动加载时收到心跳就算；没有 HostGuard 时：游戏进程在、UDP 24642 在监听或不检查）；1 = 还没好，继续等（包括 Supervisor 还没响应）；3 = 这次启动后进入了 HALTED，或者装了 HostGuard 却一直没有心跳（`FAIL hostguard_no_heartbeat`，实跑后新增；`update.sh` 把这一个当 `WAIT` 接着等，到 `UPDATE_SMOKE_TIMEOUT` 还是它才算失败、换回旧镜像，别的 `FAIL` 马上算失败）；4 = 这次启动之前就已经是 HALTED。第四轮：`update.sh` 在重建容器前问一次 `halt-info`，把结果用 `--halted-before` 传进来：`none` = 更新前没有 HALTED，现在的 HALTED 一定算新镜像的（`FAIL`）；时间和现在的 `haltedSince` 一样 = 更新前就有（`HALTED_BEFORE`）；不传或 `unknown` 时按以前的办法比较 HALTED 时间和 Supervisor 的启动时间 |
| `halt-info` | 第四轮：输出一行 `HALTED <haltedSince> <原因代码>` 或 `NOT_HALTED`。先问运行中的 Supervisor，问不到读 `state.json` |
| `auto-rollbacks [--since <ISO 时间>]` | 第四轮：每次自动回退输出一行 `AUTO_ROLLBACK <时间> <存档> <备份 id>`，没有时输出 `NONE`（读 `state.json` 的 `autoRollbacks`）。`update.sh` 用它报告更新后自动回退过的存档 |
| `notify-test` | 向每个已配置的通知渠道发测试消息 |

日志输出到标准错误，结果（JSON）输出到标准输出。

## 通知

| 类型 | 级别 | 什么时候发 |
|---|---|---|
| `stuck_detected` | warn | HostGuard 的恢复升到 L4（`escalate`），或恢复被关闭（`recovery_disabled`），或停住的恢复等满 `Recovery.HoldMaxMinutes`（`escalate` 的 `reason` 是 `hold_timeout`，L4、L5 都发），或自动重启关闭时收到 L5。文字里带卡住的状态和原因：原因是 `escalate` 的 `detail.reason`（L4 时是这次卡住的原因，比如 `no_progress`；`hold_timeout`；`recovery_disabled: <卡住原因>`），`detail.noRestartReason`（`festival`、`day_transition_players_online`）不写进通知。HostGuard 开始恢复（`recovery_start`）时不发，因为大多数情况几秒内就自己恢复了。同一游戏日第二次需要重启（`restart_loop`）时也用这个类型，但级别是 critical（不会被合并），标题是“本游戏日不再自动重启”。第五轮：`detail.outcome` 是 `restart_not_done` 时级别是 critical，标题“请求的重启没有发生”；`restart_refused` 时标题“房主卡住，没有自动重启”；仅看门狗模式的 L4 带 `restartAfterMinutes`，文字里写多少分钟后重启 |
| `recovery_succeeded` | info | HostGuard 恢复成功，并且这次卡住之前发过 `stuck_detected` |
| `restart_performed` | warn | 马上要停止游戏进行重启（“正在重启游戏”）。在停止游戏**之前**发出，因为默认模式下停止游戏后 Supervisor 自己也会跟着容器退出 |
| `halted` | critical | 进入 HALTED |
| `fingerprint_repeated` | warn | 同一种卡住情况反复出现。文字里的次数是事件里的 `detail.hitsLast24h`（最近 24 小时内、描述相同的所有指纹合计，也就是达到门槛的那个数），不是这一个指纹的累计次数 `detail.count` |
| `backup_failed` | error | 备份、季末复制或恢复失败、恢复标记过期；上次恢复被中断后修复了存档文件夹 |
| `offsite_failed` | error | 异地备份失败。只写方式（`rsync` 等）和退出码（或 `timeout`）；工具自己的错误输出只在本机日志里（打码） |
| `disk_low` | warn | 磁盘空间不足 |
| `coop_load_failed` | critical | 联机加载失败：只通知的情况（HostGuard 没自己加载、`SUPERVISOR_COOP_LOAD_RETRIES=0`、自动重启关闭），或重试完进入 HALTED（文字里写次数、原因和为什么没有自动回退；第四轮起，不回退的原因还可能是“软件变了”（并列出上次成功加载以后变了的项）或“没有正常加载的记录”，失败原因还可能是“加载中游戏进程退出了”） |
| `auto_rollback` | critical | 自动换回了备份（写存档名、用的哪一份备份、失败了几次） |
| `ipc_schema_mismatch` | warn | HostGuard 状态文件的 `schemaVersion` 不支持（每次出现只发一次） |
| `safe_mode_entered` | warn | HostGuard 进入安全模式 |
| `hung_detected` | error | 心跳超时 |
| `watchdog_only` | critical | 第四轮：HostGuard 进入仅看门狗模式（必需的游戏接口缺失、自检出错或运行中读不到关键状态），写原因和缺的项；每个游戏进程一次 |
| `hostguard_no_heartbeat` | critical | 实跑后新增：装了 HostGuard，但游戏启动 N 分钟了 HostGuard 还没上报过状态；写明存档多半不会自己加载（`HOSTGUARD_AUTOLOAD=false` 时不写这句）、可能是 HostGuard 或 HostGuard.Core 没启动、SMAPI 日志 `data/saves/ErrorLogs/SMAPI-latest.txt`、怎么换回原来的做法（`.env` 设 `HOSTGUARD_ENABLED=false` 再 `docker compose up -d`）；每个游戏进程一次，不重启；`Ipc.Enabled=false` 时不发 |
| `test` | info | `POST /api/notify/test` 或 `cli.js notify-test` |

日志和通知里不会出现令牌、密码、完整的 webhook 地址（只保留域名，路径写成 `/***`）。不实现邮件（SMTP）。

`auto_rollback` 在停止游戏**之前**发出；恢复备份和自动回退的重启在停游戏前最多等 5 秒，让通知发完。Supervisor 收到 SIGTERM 时最多等 4 秒把还在发的通知发完再退出（第四轮）。

## 指标

文件 `metrics-supervisor.prom`，每 15 秒写一次：`hostguard_state{state}`（当前状态为 1，其余为 0；没有新心跳时全是 0）、`hostguard_stuck_total{state,level}`、`hostguard_recovery_seconds`（histogram）、`hostguard_recovery_level_total{level}`、`hostguard_fingerprints`、`supervisor_restarts_total{reason}`、`supervisor_backup_last_success_timestamp`、`supervisor_coop_load_seconds`（histogram）、`game_day_number`（知道日期时才输出）、`idle_frozen`、`supervisor_game_udp_listening`（读不到端口表时不输出）、`supervisor_coop_load_failures`、`supervisor_ipc_schema_ok`、`supervisor_hostguard_heartbeat_seen`（这个游戏进程的心跳收到过为 1）、`supervisor_hostguard_no_heartbeat`（`hostguard_no_heartbeat` 的情况还在时为 1）。指纹 id 不作为 label。计数器在 Supervisor 重启后从 0 开始，`supervisor_restarts_total` 例外（保存在 state.json 里）。

## 实验性空闲冻结（默认关）

`IDLE_FREEZE=true` 时：HostGuard 报告 `IDLE_PAUSED`、在线 0 人，持续 `IDLE_FREEZE_AFTER_SECONDS` 秒后，先发 `save_now`（成功才继续），再对游戏进程发 SIGSTOP。冻结期间每 200 毫秒读一次 `/proc/net/udp` 和 `/proc/net/udp6` 里本地端口 24642（十六进制 `6042`）的 `rx_queue`，不为 0 就发 SIGCONT 解冻；`POST /api/wake` 也能解冻。冻结超过 `IDLE_FREEZE_MAX_HOURS` 小时会解冻做一次健康检查。冻结期间不判断卡死；解冻后重新从 0 计算心跳超时，解冻后收到新的心跳才可能再次冻结。Supervisor 退出时会先解冻游戏；如果 Supervisor 异常退出留下了冻结的游戏，下次启动时会先解冻。已知风险见 `docs/hostguard/decisions.md`。

## 测试

```bash
cd docker/supervisor
node test/run.js            # 全部测试
node test/run.js backup     # 只跑名字里含 backup 的测试
```

测试只用临时目录、一个改名的 `sleep` 进程当假游戏、本机的假 HTTP 服务器和假的 `/proc/net/udp`，不需要游戏和网络。需要系统里有 `tar`、`df`、`sleep`。
