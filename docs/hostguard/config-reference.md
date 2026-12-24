# 配置项总表

所有和 HostGuard 完整版有关的设置都在这里：`.env` 里的环境变量，和 HostGuard 的 `config.json`。默认值都对照过代码（`docker-compose.yml`、`.env.example`、`docker/supervisor/lib/config.js`、`src/HostGuard/config.json`、`src/HostGuard.Core/Config.cs`、`src/HostGuard/ModConfig.cs`、`docker/scripts/*.sh`）。

## 0. 先搞清楚谁优先

1. **`.env` → 容器**：`.env` 里的值经 `docker-compose.yml` 传进容器。改了 `.env` 要 `docker compose up -d` 才生效，`docker compose restart` 不会读新的 `.env`。
2. **面板改过的设置**存在 `data/panel/runtime.env`，同一个设置面板里的值优先于 `.env`（这是上游原有的行为）。这个文件 steam 用户能改，所以容器的 root 阶段只取其中一小份白名单（`USE_GPU`、分辨率、刷新率、性能模式、`TARGET_FPS`、`GAME_STOP_GRACE`），其余变量到 steam 阶段才读；文件路径里有符号链接时 root 阶段完全不读它。`USE_GPU` 留在白名单里，因为面板的“Use GPU”开关写的就是它，而 Xorg 只能由 root 启动；为它做的 root 操作另外加固了（Xorg 日志写到 `/var/log`；`/tmp/.X11-unix` 先确认是 root 自己的普通目录再用，不是就删掉或挪开重建，做不到就跳过 Xorg）。
3. **HostGuard 的开关**：`HOSTGUARD_AUTOLOAD`、`HOSTGUARD_FESTIVALS`、`HOSTGUARD_SKIP_EVENTS`、`HOSTGUARD_WEDDINGS`、`HOSTGUARD_LANG` 留空时按 `config.json`；填了值就以环境变量为准。
4. **存档名**：`.env` 的 `SAVE_NAME` 有值时**一定优先**。顺序是 `SAVE_NAME` → `config.json` 的 `SaveName` → 面板选的存档（`Saves/.selected_save`）→ 最近保存的存档。
5. **Supervisor 的数字设置**填了不合法的值（不是数字、超出范围）时，用默认值并在日志里警告，不会启动失败。HostGuard `config.json` 的数字超出范围时，按最近的边界值用，并在 SMAPI 日志里警告。

布尔值写 `true` / `false`。

---

## 1. 环境变量

### 1.1 HostGuard 和模组组合

| 变量 | 默认 | 说明 |
|---|---|---|
| `HOSTGUARD_ENABLED` | `true` | 总开关。`false` = 停用 HostGuard（改名为 `Mods/.HostGuard.disabled`，配置保留），恢复原来的 ServerAutoLoad 和 Always On Server 节日处理 |
| `HOSTGUARD_AUTOLOAD` | 空（按 `config.json` 的 `AutoLoad`） | 自动以联机模式加载存档。开着时 ServerAutoLoad 被停用 |
| `HOSTGUARD_FESTIVALS` | 空（按 `Festivals`） | 节日处理。开着时 Always On Server 的 `festivalsOn` 被改成 `false` |
| `HOSTGUARD_SKIP_EVENTS` | 空（按 `SkipEvents`） | 跳过房主身上的普通过场 |
| `HOSTGUARD_WEDDINGS` | 空（按 `HandleWeddings`） | 婚礼配合 |
| `HOSTGUARD_LANG` | 空（按 `Language`，默认 `zh`） | 聊天提示语言，`zh` 或 `en` |
| `DISABLE_AUTOHIDEHOST` | 空（自动） | 留空 = 启用 HostGuard 时自动停用 AutoHideHost（避免与 HostGuard 抢关节日对话框、守护窗口拉回或误点准备框），停用 HostGuard 时自动恢复；`false` = 强制同时保留 AutoHideHost；`true` = 始终停用 |
| `MODSTACK_BACKUP` | `true` | 切换模组组合前先把所有存档打包到 `data/backups/modstack/`；备份失败就不切换。强烈建议保持 `true` |
| `MODSTACK_BACKUP_KEEP` | `10` | 上面这种备份保留几份 |
| `HOSTGUARD_PANEL_RULES_EDIT` | `false` | `true` = 允许在面板里在线编辑 `rules.json`（检查格式、留历史、可回滚） |
| `HOSTGUARD_RUN_DIR` | 空（`/home/steam/.local/share/puppy-stardew/run`） | 状态文件和命令文件的目录（容器内）。一般不改 |
| `HOSTGUARD_DATA_DIR` | 空（`/home/steam/.local/share/puppy-stardew/logs/hostguard`） | 事件日志、指纹等的目录（容器内）。一般不改 |

### 1.2 存档和加入

| 变量 | 默认 | 说明 |
|---|---|---|
| `SAVE_NAME` | 空 | 要加载的存档文件夹名（整个文件夹名，带数字）。有值时优先于其他所有选存档的方式 |
| `ALLOW_IP_CONNECTIONS` | `true` | 每次游戏启动前把 `startup_preferences` 里的 `ipConnectionsEnabled` 设成这个值（只改这一项，原文件留 `.bak`）。`false` = 关闭 IP 直连。HostGuard 也读这个变量：开着时（不设、空、认不出的值都算开）用 IP 加入的玩家可以冒用任何玩家 ID，所以 `Chat.AdminRequiresSteam=true`（默认）时聊天里的 `!admin` 命令一律拒绝，见 `Chat.AdminRequiresSteam`。设成 `false` 也不一定够：HostGuard 还看游戏里实际的设置，那边开着或读不到时仍按开着处理 |

### 1.3 Steam

| 变量 | 默认 | 说明 |
|---|---|---|
| `STEAM_USERNAME` | 空 | 下载游戏用的 Steam 账号（必须自己买了星露谷） |
| `STEAM_PASSWORD` | 空 | 第一次下载时要填。登录会话保存在 `data/steam` 后可以删掉，之后只填用户名会先试保存的会话 |
| `STEAM_GUARD_CODE` | 空 | Steam Guard 验证码（邮件那种）。用完删掉 |
| `STEAM_CLEAR_SESSION` | `false` | `true` = 这次启动先删掉保存的登录会话（换账号、会话坏了时用一次，之后改回） |

游戏装好后平时启动不登录 Steam。只有 `data/game` 为空和 `./update.sh game` 时才需要登录。

### 1.4 版本锁定

| 变量 | 默认 | 说明 |
|---|---|---|
| `VERSION_LOCK_ACTION` | `disable-hostguard` | 游戏版本和锁定的不一致时：`disable-hostguard` = 这次启动不启用 HostGuard（等于这次 `HOSTGUARD_ENABLED=false`），游戏照常启动；`warn` = 只报警；`stop` = 容器退出 |
| `GAME_BUILD_PIN` | 空 | 锁定的 Steam build 编号。优先级：`GAME_BUILD_PIN` > `docker/versions.env` 的 `STEAM_BUILD_ID` > 自动记下的 `data/logs/game-build-pin.txt` |
| `GAME_BUILD_STRICT` | `false` | `true` 等于 `VERSION_LOCK_ACTION=stop` |
| `GAME_SNAPSHOT_KEEP` | `3` | `./update.sh` 做的游戏快照保留几份（每份大约和 `data/game` 一样大）。锁定版本最新的那一份不会因为这个数量被删，也不占名额 |

锁定的版本本身写在 `docker/versions.env`（`GAME_VERSION=1.6.15`、`SMAPI_VERSION=4.5.2`、`STEAM_APP_ID=413150`、`STEAM_BRANCH=public`、`STEAM_BUILD_ID` 故意留空）。这个文件不是 `.env`，改它等于换支持的版本，要重新构建镜像。

### 1.5 Supervisor（监督进程）

| 变量 | 默认 | 范围 | 说明 |
|---|---|---|---|
| `SUPERVISOR_ENABLED` | `true` | | `false` = 不启动 Supervisor（面板的房主状态页只能读文件，没有自动重启和备份） |
| `SUPERVISOR_HEARTBEAT_TIMEOUT` | `60` | 5–86400 秒 | 心跳多久没更新算卡死。启动、加载、过夜时自动放宽到 2 倍 |
| `SUPERVISOR_HOSTGUARD_FIRST_HEARTBEAT_SEC` | `300` | 0，或 60–3600 秒 | 实跑后新增。装了 HostGuard（`Mods/HostGuard/HostGuard.dll` 在）时，游戏进程启动这么多秒后 HostGuard 还没有上报过一次状态（多半是 HostGuard 或 HostGuard.Core 没有启动成功；这时 ServerAutoLoad 是停用的，存档多半不会自己加载，`HOSTGUARD_AUTOLOAD=false` 时例外），就写错误日志、发一次 `hostguard_no_heartbeat`（critical，每个游戏进程一次），面板“房主状态”页显示红色横幅。`./update.sh` 的检查把它当“还没好”接着等，到 `UPDATE_SMOKE_TIMEOUT` 还是这样才算失败。HostGuard 的 `Ipc.Enabled` 是 `false` 时（见 §2）它本来就不写状态文件，这时不检查，每个游戏进程写一条普通日志。时间从游戏进程启动算，Supervisor 重启不重新计时。只通知，不重启游戏。0 = 关；不在范围内的值按 300 并在日志里提醒。处理办法见 [runbook.md](runbook.md) |
| `SUPERVISOR_AUTO_RESTART` | `true` | | `false` = 卡死时只通知，不重启 |
| `SUPERVISOR_RESTART_MAX` | `5` | 1–1000 | 时间窗口内最多重启几次，超过进入 HALTED |
| `SUPERVISOR_RESTART_WINDOW` | `3600` | 60–604800 秒 | 上面的时间窗口 |
| `SUPERVISOR_RESTART_DELAY` | `10` | 0–3600 秒 | 两次重启之间的最短间隔基数，第 n 次是它的 2^(n-1) 倍，最多 300 秒 |
| `SUPERVISOR_API_PORT` | `18701` | | 本机接口端口，只监听 127.0.0.1，不对外发布 |
| `SUPERVISOR_API_TOKEN` | 空 | | 接口令牌。空时启动时随机生成，写到 `run/supervisor-token`（只有 steam 用户能读）。面板在服务器端读取，不会发给浏览器。自己设置时至少 16 个字符（太短启动日志会警告） |
| `SUPERVISOR_CHAT_RESTART_COOLDOWN` | `1800` | 0–604800 秒 | 上一次聊天重启之后，多少秒内不执行 `!restart` 投票请求的重启，0 = 不限制。`!admin restart` 不受这一项限制（但同样算进重启次数上限，也会重新开始计时）。记在 `data/logs/supervisor/state.json`，容器重启后仍然有效。聊天重启永远不会让 Supervisor 进入 HALTED |
| `SUPERVISOR_RESTORE_MAX_AGE` | `1800` | 60–2592000 秒 | 请求恢复备份后，超过这么久还没执行（比如游戏一直没停）就作废，标记改名为 `restore-pending.expired.json` 并发通知 |
| `SUPERVISOR_COOP_LOAD_TIMEOUT` | `600` | 30–86400 秒 | 游戏启动后多少秒还没进入联机，这次联机加载算失败 |
| `SUPERVISOR_COOP_LOAD_RETRIES` | `2` | 0–20 | HostGuard 自己加载存档失败后，重启游戏再试几次；都不行就发 `coop_load_failed` 并进入 HALTED。`0` = 只发通知、不重启（以前的做法）。加载成功一次就清零。HostGuard 这次没有自己开始加载（没有存档、`HOSTGUARD_AUTOLOAD=false`、有人在 VNC 里操作）时不重启，只通知。重启照样算进 `SUPERVISOR_RESTART_MAX` |
| `SUPERVISOR_COOP_UDP_CHECK` | `true` | | 装了 HostGuard 时，“进入联机”还要求 UDP 24642 在监听（看容器里的 `/proc/net/udp`、`/proc/net/udp6`）；HostGuard 已经报 `RUNNING`，但 60 秒内端口没在监听，也算失败一次。`ALLOW_IP_CONNECTIONS=false` 时自动不看（这时游戏可能不开这个端口） |
| `SUPERVISOR_AUTO_ROLLBACK` | `false` | | 联机加载重试完还失败、而且每次都是同一个存档加载不了时，先把当前存档备份，换回这个存档最近一份检查过没问题的 `daily`/`season-end` 备份，再启动一次，发 `auto_rollback` 通知。换回的也不行就进入 HALTED |
| `SUPERVISOR_AUTO_ROLLBACK_WINDOW` | `86400` | 3600–31536000 秒 | 自动回退最多每这么多秒一次。上次的时间记在 `data/logs/supervisor/state.json`，容器重启后仍然有效 |
| `SUPERVISOR_AUTO_ROLLBACK_SOFTWARE_CHECK` | `true` | | 第四轮新增。这个存档上次正常加载以后软件变了（镜像、游戏、SMAPI、HostGuard、规则表、模组组合），或者这个存档还没有正常加载的记录（第五轮起按存档分别记录，别的存档的记录不算），就不自动回退，直接 HALTED（通知里的原因是“软件变了”或“没有正常加载的记录”，并列出变了的项）。这时多半是更新出了问题，换回旧存档没用还会丢进度。`false` = 不比较（第三轮的做法） |

联机加载中游戏进程自己没了（崩溃），也算一次失败的加载（第四轮），但不由 Supervisor 重启、也不算存档的问题。这个记录存在 `state.json` 里，Supervisor 跟着容器重启后照样算。第五轮起，整个容器被强制结束（`docker kill`，或 1 号进程被杀），或 `GAME_STOP_GRACE=0` 时被停止（Supervisor 没机会看到游戏退出）的，下次启动不算失败（记录里带容器运行的标识）。第六轮起，正常的 `docker stop` 一定不算：`run-as-steam.sh` 在给游戏发停止信号之前先写停止标记，Supervisor 看到后不再把游戏退出算成失败。只有游戏进程自己被杀（比如内存不够时内核只杀掉游戏）照样算一次。

### 1.6 备份

| 变量 | 默认 | 范围 | 说明 |
|---|---|---|---|
| `BACKUP_ON_GAME_DAY` | `true` | | 每个游戏日存档后备份到 `data/backups/hostguard/daily/` |
| `BACKUP_DAILY_KEEP` | `14` | 1–10000 | 每个存档保留几份每日备份 |
| `BACKUP_KEEP_SEASON_END` | `true` | | 季末的备份（睡过某季 28 日那一晚的存档，存档里的日期已经是下一季 1 日）另存到 `season-end/` 并永久保留；`false` 时和每日一样按数量删。有 HostGuard 时看 `saved` 事件的 `isSeasonEnd`；没有 HostGuard 时看存档日期是不是 1 日（第 1 年春 1 日除外） |
| `DISK_LOW_MB` | `1024` | 0 = 关 | 备份所在磁盘可用空间低于这么多 MB 时通知 |
| `PRE_GAME_RESTORE_TIMEOUT` | `900` | 秒 | 游戏启动前执行恢复的时间上限。慢硬盘上解压大存档可能要几分钟，只是游戏晚一点启动 |

上游原有的面板备份（`ENABLE_AUTO_BACKUP`、`MAX_BACKUPS`、`BACKUP_HOUR`、`BACKUP_COMPRESSION_LEVEL`）是另一套，放在 `data/backups/` 根目录，和上面互不影响。

### 1.7 异地备份

| 变量 | 默认 | 说明 |
|---|---|---|
| `OFFSITE_BACKUP` | `none` | `none`、`rclone`、`rsync`、`command` |
| `OFFSITE_RCLONE_REMOTE` | 空 | rclone 目标，如 `myremote:stardew`。镜像不带 rclone，要自己挂载程序和配置（`docker-compose.yml` 里有注释掉的例子） |
| `OFFSITE_RSYNC_TARGET` | 空 | rsync 目标，如 `user@host:/backups/`。日志、通知和 API 里会被遮住（rsync、ssh、rclone 自己的错误输出里出现的用户名、主机名、路径也会打码）。走 ssh 要把密钥挂到 `/home/steam/.ssh`（`./data/ssh`，默认注释掉） |
| `OFFSITE_COMMAND` | 空 | 自己的程序路径，备份文件路径作为第一个参数传入，不经过 shell |
| `OFFSITE_TIMEOUT` | `1800` | 单次异地复制最长秒数（5–86400） |

异地复制失败时发 `offsite_failed` 通知，通知里只有方式和退出码（或 `timeout`）；工具自己的错误输出只写进本机的 Supervisor 日志（`data/logs/supervisor/console.log`），而且打了码。

### 1.8 通知

| 变量 | 默认 | 说明 |
|---|---|---|
| `NOTIFY_WEBHOOK_URL` | 空 | 通用 JSON POST |
| `NOTIFY_DISCORD_WEBHOOK_URL` | 空 | Discord webhook |
| `NOTIFY_TELEGRAM_BOT_TOKEN` | 空 | Telegram 机器人令牌 |
| `NOTIFY_TELEGRAM_CHAT_ID` | 空 | Telegram 会话 ID（和上一项都填才启用） |
| `NOTIFY_LANG` | `zh` | `zh` 或 `en` |
| `NOTIFY_SERVER_NAME` | 空（用 `SERVER_NAME`，再没有就用容器主机名） | 通知里显示的服务器名 |

都留空就不发通知。这几个值等于密码，不要公开。

### 1.9 实验性空闲冻结（默认关，先看 [decisions.md](decisions.md)）

| 变量 | 默认 | 范围 | 说明 |
|---|---|---|---|
| `IDLE_FREEZE` | `false` | | 没人在线时暂停游戏进程 |
| `IDLE_FREEZE_AFTER_SECONDS` | `600` | 10–604800 | 没人在线多久后冻结 |
| `IDLE_FREEZE_MAX_HOURS` | `24` | 0.01–720 | 冻结多久后解冻做一次健康检查 |

### 1.10 端口绑定

| 变量 | 默认 | 说明 |
|---|---|---|
| `PANEL_BIND_HOST` | `0.0.0.0` | Web 面板 18642 绑在哪个地址。公网服务器设 `127.0.0.1`，用 SSH 隧道访问。IPv6 地址要加方括号 |
| `VNC_BIND_HOST` | `0.0.0.0` | VNC 5900 绑在哪个地址。公网服务器设 `127.0.0.1` |
| `METRICS_BIND_HOST` | `127.0.0.1` | 上游的 Prometheus 指标 9090 |

游戏端口 UDP 24642 固定对外。Supervisor 接口 18701 不发布。

### 1.11 中继（只在 `relay-frp` 时需要）

`FRP_SERVER_ADDR`（必填）、`FRP_SERVER_PORT`（`7000`）、`FRP_TOKEN_FILE`（`./data/relay/frp_token`）、`FRPC_LOCAL_IP`（`127.0.0.1`）、`FRPC_NETWORK_MODE`（`service:stardew-server`）、`FRPC_NETNS_WATCHDOG`（`120`）、`COMPOSE_FILE` / `COMPOSE_PROFILES`。说明见 [networking.md](networking.md) 第 10 节。

### 1.12 上游原有的变量（没改，列出来备查）

`ENABLE_VNC`、`VNC_PASSWORD`、`ENABLE_LOG_MONITOR`、`USE_GPU`、`RESOLUTION_WIDTH`、`RESOLUTION_HEIGHT`、`REFRESH_RATE`、`LOW_PERF_MODE`、`TARGET_FPS`、`ENABLE_AUTO_BACKUP`、`MAX_BACKUPS`、`BACKUP_HOUR`、`BACKUP_COMPRESSION_LEVEL`、`ENABLE_CRASH_RESTART`、`MAX_CRASH_RESTARTS`、`PUBLIC_IP`、`MANAGER_SECRET`、`API_RATE_LIMIT`、`METRICS_PORT`、`TZ`。含义见 `.env.example`。

和 HostGuard 有关的一点：`ENABLE_CRASH_RESTART=false`（默认）时，Supervisor 结束游戏进程后整个容器退出，由 Docker 的 `restart: unless-stopped` 拉起，面板、Supervisor 自己、中继容器都跟着重启，也更慢；`true` 时由 `crash-monitor.sh` 在容器里只重启游戏，它有自己的次数限制（`MAX_CRASH_RESTARTS`，5 分钟内）。**开着 Supervisor 时建议设 `ENABLE_CRASH_RESTART=true`**（`.env.example` 也这样建议）。

停止容器时给游戏的时间（完整版新增）：

| 变量 | 默认 | 说明 |
|---|---|---|
| `GAME_STOP_GRACE` | `20` | `docker stop` / `docker compose down` 时给游戏多少秒自己退出，超时才强制结束。`docker-compose.yml` 里的 `stop_grace_period` 取 `STOP_GRACE_PERIOD`（默认 `40s`），要比它至少多 15 秒，把它调大时要一起改。`1` 按 2 算；`0` = 旧做法（游戏约 2 秒后被强制结束）。面板没有这个设置；`runtime.env` 里有这一项时 root 阶段也认 |
| `STOP_GRACE_PERIOD` | `40s` | Docker 停容器时总共等多久才强制结束（`docker-compose.yml` 的 `stop_grace_period`）。停止时 1 号进程 `run-as-steam.sh` 先把信号发给游戏这一层，紧接着发给 Supervisor（第五轮起先发给游戏，再查找其他进程），最多等 `GAME_STOP_GRACE` + 10 秒；游戏停下后再给面板等其他后台程序发 SIGTERM，最多再等 5 秒。最坏要 `GAME_STOP_GRACE` + 15 秒，所以至少要多 15 秒 |

### 1.13 内部变量（一般不用碰）

这些没有放进 `docker-compose.yml`，主要给测试用；要改得自己加到 `docker-compose.yml` 的 `environment` 里（最后一张表除外）。

| 变量 | 默认 | 说明 |
|---|---|---|
| `SUPERVISOR_DATA_DIR` | `.../logs/supervisor` | Supervisor 的持久数据目录 |
| `BACKUPS_DIR`（或 `BACKUP_ROOT`） | `.../backups` | 备份根目录，Supervisor 用其下的 `hostguard/` |
| `SAVES_DIR` | `/home/steam/.config/StardewValley/Saves` | 存档目录 |
| `METRICS_FILE` | `.../metrics-supervisor.prom` | Supervisor 指标文件 |
| `HOSTGUARD_DLL` | `/home/steam/stardewvalley/Mods/HostGuard/HostGuard.dll` | 判断 HostGuard 装没装 |
| `SUPERVISOR_PROC_DIR` | `/proc` | 测试用 |
| `SUPERVISOR_STOP_MARKER_FILE` | `/run/puppy-stardew/stop-requested` | 第六轮，测试用：`run-as-steam.sh` 在 `docker stop` 时（给游戏发信号之前）写的停止标记，Supervisor 只读；看到以后游戏退出不算联机加载失败 |
| `SUPERVISOR_GAME_PROCESS` | `StardewModdingAPI` | 游戏进程名 |
| `SUPERVISOR_KILL_GRACE` | `10` | SIGTERM 后等几秒再 SIGKILL |
| `SUPERVISOR_PRE_RESTART_WAIT` | `15` | 重启前广播后等几秒、存档最多等几秒 |
| `SUPERVISOR_TAR` | `tar` | 打包用的程序 |
| `NOTIFY_TELEGRAM_API_BASE` | Telegram 官方地址 | 测试用 |
| `SUPERVISOR_DEBUG` | 空 | 输出调试日志 |
| `SUPERVISOR_API_TIMEOUT_MS` | `4000` | 面板调 Supervisor 接口的超时（面板读） |
| `PRE_GAME_START_TIMEOUT` | — | `PRE_GAME_RESTORE_TIMEOUT` 的旧名字，那个没设时才用 |
| `VERSIONS_FILE` | `/home/steam/versions.env` | 第四轮：Supervisor 记“软件指纹”时读的版本文件（只取摘要） |
| `SUPERVISOR_IMAGE_ID_FILE` | `/home/steam/image-build-id` | 第四轮：镜像构建时写的 ID，记进“软件指纹”。文件不存在时这一项不比较 |

`...` 指 `/home/steam/.local/share/puppy-stardew`。

下面这个已经放进 `docker-compose.yml`，在 `.env` 里改就行：

| 变量 | 默认 | 说明 |
|---|---|---|
| `GAME_UPDATE_SMAPI_REPAIR` | `true` | `./update.sh game` 更新后 SMAPI 文件不完整时自动重装；`false` = 只提示（`game-update.sh` 读） |

### 1.14 主机上的更新脚本（不进容器）

`./update.sh` 在主机上运行，下面两项从命令行环境读；没设时从 `.env` 里按文本读（不会执行 `.env`）。

| 变量 | 默认 | 说明 |
|---|---|---|
| `UPDATE_SMOKE_TIMEOUT` | `600` | 更新后启动新镜像，最多等多少秒看服务器是否正常（游戏在运行、联机已打开）。不正常（或 `docker compose up -d` 本身失败）就换回最后一个通过检查的镜像（git 代码不退回）。`./update.sh --no-smoke` 不检查，`--no-rollback` 只报告 |
| `UPDATE_SMOKE_INTERVAL` | `10` | 每隔几秒看一次 |

第四轮起，`update.sh` 把通过检查的镜像 ID 记在 `data/.update-state`（脚本自己写，不用改）。构建前只有通过过检查的镜像才另存为 `:candidate-prev`，新镜像通过后它才变成 `:previous`；用 `--no-smoke`、`--no-rollback` 留下的、或遇到更新前就有的 HALTED 时留下的新镜像不记为通过，下次更新也不会被当作回退点。删掉这个文件等于“现在用的镜像算通过”。检查结束后，如果 Supervisor 在这段时间里自动回退过存档，脚本会列出来。第五轮：构建之后被打断（Ctrl-C、SSH 断开、kill）时，`:candidate-prev` 改成 `:previous`，脚本提示服务器是不是已经在用没检查过的新镜像（这时再运行 `./update.sh --no-pull`；被打断时不会自动换回）；来不及收尾时，下次运行发现 `:candidate-prev` 正是这个文件里记的镜像，也会把它改成 `:previous`。

---

## 2. HostGuard 的 config.json

服务器上的文件：`data/game/Mods/HostGuard/config.json`。第一次启动从镜像复制，之后不会被覆盖。改完要重启游戏（面板“重启游戏”或 `docker compose restart stardew-server`）才生效。

### 2.1 第一批的项目（加载、节日、过场、婚礼）

| 键 | 默认 | 说明 |
|---|---|---|
| `AutoLoad` | `true` | 自动以联机模式加载存档（`HOSTGUARD_AUTOLOAD` 有值时以它为准） |
| `SaveName` | `""` | 存档文件夹名。**`.env` 的 `SAVE_NAME` 有值时它不起作用** |
| `AutoLoadDelaySeconds` | `3` | 到标题画面后等几秒再加载 |
| `ReloadOnReturnToTitle` | `false` | 回到标题画面时是否重新加载 |
| `SkipEvents` | `true` | 跳过房主身上的普通过场（节日、婚礼除外） |
| `DismissDialogues` | `true` | 关房主身上的对话框。`Monitor.Enabled` 和 `Autopilot.Enabled` 都开时，这一项在内存里自动关掉，由自动驾驶处理对话（不改文件） |
| `HandleWeddings` | `true` | 婚礼配合 |
| `Festivals` | `true` | 节日处理 |
| `Language` | `"zh"` | 聊天提示语言，`zh` / `en`，不分大小写 |
| `EggHuntCountdownSeconds`、`FlowerDanceCountdownSeconds`、`LuauSoupCountdownSeconds`、`JellyDanceCountdownSeconds`、`GrangeDisplayCountdownSeconds`、`IceFishingCountdownSeconds` | `300` | 节日主活动开始前的倒计时（秒）。`!event` 可以跳过倒计时 |
| `FestivalExitWarningSeconds` | `120` | 节日超时强制结束前多久提醒 |
| `EggFestivalTimeOutSeconds`、`FlowerDanceTimeOutSeconds`、`LuauTimeOutSeconds`、`DanceOfJelliesTimeOutSeconds`、`FairTimeOutSeconds`、`SpiritsEveTimeOutSeconds`、`FestivalOfIceTimeOutSeconds`、`WinterStarTimeOutSeconds` | `2000` | 节日超时兜底（真实时间秒） |

### 2.2 完整版新增的配置组

| 键 | 默认 | 范围 / 可选值 | 说明 |
|---|---|---|---|
| `Monitor.Enabled` | `true` | | 卡住检测总开关。关掉后自动驾驶和恢复都不运行 |
| `Policy.FestivalPolicy` | `"attend"` | `attend` / `skip` | 房主进不进节日 |
| `Policy.EventPolicy` | `"play"` | `play` / `skip_private_only` | 过场策略。`skip_private_only` 只在 `Autopilot.PrivateEventDetection` 开着、且能判断是私有过场时跳过 |
| `Policy.DefaultChoice` | `"first"` | `first` / `random` / `safe-list` | 遇到问题选项、没有规则时选哪个。`safe-list` = 不自动选，只按规则表的 `choose` 选 |
| `Policy.NeverChoose` | `buy purchase discard trash 购买 丢弃 卖` | 文字列表 | 选项文字含这些字时永远不自动选 |
| `Autopilot.Enabled` | `true` | | 自动驾驶（关菜单、推进对话、按规则操作） |
| `Autopilot.InputIntervalMs` | `500` | 100–60000 | 两次自动输入至少隔多少毫秒 |
| `Autopilot.MaxRetriesPerSignature` | `5` | 1–100 | 同一个画面最多自动操作几次 |
| `Autopilot.DialogueAdvanceDelayMs` | `1500` | 0–600000 | 普通对话停留多久后推进 |
| `Autopilot.PrivateEventDetection` | `false` | | 判断“只有房主在看的过场”。默认关。现在的判断很粗：不是节日、不是婚礼的过场都当作私有，没在游戏里验证过，打开前先在测试存档上试 |
| `Thresholds.MenuSeconds` | `10` | 3–86400 | 菜单停多久算卡住 |
| `Thresholds.EventSeconds` | `30` | 同上 | 过场 |
| `Thresholds.FestivalSeconds` | `60` | 同上 | 节日里菜单或对话框停多久算卡住 |
| `Thresholds.FestivalMaxSeconds` | `3000` | 60–86400 | 节日里没有菜单或对话框挡着时，在节日里待多久才算卡住（比第一批节日代码的倒计时 + 超时兜底还长）。`Festivals` 开着时，启动时检查：比“最长的一个节日的倒计时 + 节日超时（`*CountdownSeconds` + `*TimeOutSeconds`；集市按两者中较大的，没有主活动的节日按超时）+ 300 秒”还短，就自动改成这个值（最多 86400），SMAPI 日志里写“配置已修正” |
| `Thresholds.MinigameSeconds` | `20` | 同上 | 小游戏 |
| `Thresholds.TransitionSeconds` | `45` | 同上 | 过夜（没人在线时） |
| `Thresholds.TransitionWithPlayersSeconds` | `600` | 3–86400 | 有玩家在线时过夜结算停多久才算卡住（房主可能在等还停在出货画面的玩家）。这种卡住最多到 L4，不会自动重启 |
| `Thresholds.LoadingSeconds` | `120` | 同上 | 加载 |
| `Thresholds.AllReadySleepSeconds` | `15` | 同上 | 其他玩家都睡了、房主还没睡 |
| `Recovery.Enabled` | `true` | | 恢复梯子 |
| `Recovery.LevelTimeoutsSeconds` | `[3, 10, 15, 15]` | 4 个数，每个 1–3600 | L0 到 L3 每一级等多久再升级；L4 之后（允许重启时）马上到 L5（仅看门狗模式下先等 `Recovery.WatchdogL4HoldMinutes`） |
| `Recovery.RepeatFingerprintThreshold` | `3` | 1–1000 | 同一种卡住 24 小时内出现几次算“反复出现” |
| `Recovery.AllowRestart` | `true` | | 是否允许请求 Supervisor 重启（L5、`!restart`、`!admin restart`）。节日里、有玩家在线的过夜结算里，自动恢复最多到 L4，不会自动重启；过夜结算停在 L4 时玩家都走了（游戏没暂停），会重新检查，允许时继续到 L5 |
| `Recovery.HoldMaxMinutes` | `30` | 0–10080 | 恢复停在 L4（不能重启）或在 L5 等重启时，自动驾驶是停着的。等满这么多分钟还没人处理，就写 `escalate`（`reason: hold_timeout`，Supervisor 发“卡住”通知）、在聊天里说一声、结束这次恢复（`recovery_end` 的 `outcome: hold_timeout`），自动驾驶重新开始；同样的卡住在接下来同样长的时间内不会再开始恢复（状态显示 `STUCK`），这段时间里自动驾驶又放弃了的，时间一到马上开始新的恢复。0 = 一直等管理员（这段“不再开始”的时间按 30 分钟算）。房主状态变了或画面有变化时，停着的恢复马上结束（`outcome: situation_changed`）；在 L5 已经请求了重启时只看房主状态，画面变化不算；在 L5 但没有重启在等时（HostGuard 没有请求重启，`restart_loop`；或者这个游戏进程早先请求过、重启没有发生，`restart_already_requested`，第七轮起；早先那次请求不到 120 秒时除外，那时算合并进了那次请求，和“已经请求了重启”一样只看房主状态，画面变化也不算），以及停在 L4 时（不允许重启，或节日里、有玩家在线的过夜结算里最多到 L4；第六轮起），只看房主状态和真正的画面（菜单、对话框、剧情、小游戏、所在地点、游戏日期），玩家上线下线、准备人数变化不算，这样的恢复结束后“不再开始”的那段时间也一样（在 L5 等请求的重启没等到、以 `restart_not_done` 结束的，或等满更短的 `HoldMaxMinutes`、在 L5 以 `hold_timeout` 结束的也一样，第七轮起）；房主恢复正常时照样马上结束。因为有玩家在线的过夜结算停在 L4 时，准备好的人数比这次等待里见过的最多人数还多，这个时间从那一刻重新算（第七轮起；不结束恢复，不再通知；玩家上线下线、准备人数没有创新高时不重新算；第八轮起只重新算这个时间，不影响仅看门狗模式下 L4 等待的起点）。这一条没有在真实游戏里验证过：过夜结算时在线的玩家大概都已经准备好了，准备人数很可能不会再涨，这一条可能用不上；过夜结算等满这个时间还卡着，照样按 `hold_timeout` 报告。在 L5 等还受 `Recovery.RestartWaitMaxMinutes` 限制（两个取短的）。仅看门狗模式下 L4 之后、重启之前的那段等待不受它限制（那段等待自己有 `Recovery.WatchdogL4HoldMinutes` 这个上限），这样即使它比 `WatchdogL4HoldMinutes` 短，房主也照样会被重启 |
| `Recovery.WatchdogL4HoldMinutes` | `5` | 0–1440 | 只在“仅看门狗模式”下用（见 HostGuard README）：恢复到 L4（已通知管理员）后，先在 L4 等这么多分钟，给管理员时间处理，再到 L5 请求重启（L4 的 `escalate` 里 `restartAfterMinutes` 写着这个分钟数；到了 L5 也不会请求重启时，比如同一个游戏日第二次需要重启，没有这一项，改写 `restartRefusal`）。等的时候房主状态变了或画面变了（菜单、对话框、剧情、小游戏、所在地点、游戏日期），这次恢复就结束（`outcome: situation_changed`），不请求重启；玩家上线下线、准备人数变化、游戏时间走动都不算，不会让这次重启一直推后。`Recovery.HoldMaxMinutes` 不会提前结束这段等待（比它短也一样），等满就到 L5。节日里、有玩家在线的过夜结算里照旧最多到 L4。0 = 不等，下一刻就到 L5（以前的做法）。管理员用 `force_level` 指定 L5 不受影响 |
| `Recovery.RestartWaitMaxMinutes` | `15` | 1–1440，不能关 | 恢复到 L5、这个游戏进程已经请求了重启（或者今天早先请求过、重启没有发生）时，最多等这么多分钟。重启一直没来（Supervisor 拒绝了、处于 HALTED、关了自动重启），就写 `escalate`（`reason: hold_timeout`，`detail.outcome: restart_not_done`，Supervisor 发“卡住”通知）、在聊天里说一声、结束这次恢复（`recovery_end` 的 `outcome: restart_not_done`），自动驾驶重新开始。`Recovery.HoldMaxMinutes` 是 0 时也照样生效；比 `HoldMaxMinutes` 长时按 `HoldMaxMinutes` 结束（`outcome: hold_timeout`）。同一个游戏进程不会因此再请求一次重启。到了 L5 但 HostGuard 自己没有请求重启（同一个游戏日第二次需要重启，`restart_loop`）时，也最多等这么多分钟，然后同样先写 `escalate`（`reason: hold_timeout`，`detail.outcome: restart_refused`），再结束（`recovery_end` 的 `outcome: restart_refused`），自动驾驶重新开始。这段等待和结束后“不再开始”的那段时间里，玩家上线下线、准备人数变化都不算变化（第七轮起，`restart_already_requested` 的等待、以 `restart_not_done` 结束后“不再开始”的那段时间也一样；已经请求了重启、还在等 Supervisor 的那段等待只看房主状态，早先那次请求不到 120 秒时的 `restart_already_requested` 也算这一种，因为它合并进了那次请求）。同一个游戏进程对同一个存档的同一个游戏日只写一次 `critical` 的 `restart_loop` `escalate` 并在聊天里说一次，之后只记 `info` 的 `autopilot_action`（`result: restart_loop_repeat`）。`restart_already_requested` 那一轮 L4 的“已经通知管理员”聊天提示也是同一个进程、同一个存档、同一个游戏日只说一次（第七轮起；`escalate` 事件照写）。`Recovery.AllowRestart` 是 `false` 时恢复最多到 L4，到不了这里（不会有 `restart_refused`），停在 L4 的恢复按 `Recovery.HoldMaxMinutes` 结束 |
| `SafeMode.Enabled` | `true` | | L5 重启后进入安全模式 |
| `SafeMode.FestivalAttend` | `false` | | 安全模式下是否仍进节日 |
| `Chat.Enabled` | `true` | | 聊天命令 |
| `Chat.Prefix` | `"!"` | | 命令前缀 |
| `Chat.CommandRateLimitPerMinute` | `3` | 1–60 | 每人每分钟最多几条命令 |
| `Chat.Admins` | `[]` | 玩家 ID（数字，写成字符串） | 能用 `!admin` 的人。**只认玩家 ID，不认名字**（任何人都能起同样的名字），写了名字的项启动时被忽略并在 SMAPI 日志里警告。玩家在聊天里输入 `!whoami` 能看到自己的 ID |
| `Chat.AdminRequiresSteam` | `true` | | IP 直连开着时拒绝所有 `!admin` 命令。“开着”指 `ALLOW_IP_CONNECTIONS` 是开（不设也算），或者游戏里实际的设置是开或读不到。原因：用 IP 加入的玩家不经过 Steam 核对身份，可以冒用管理员的玩家 ID；HostGuard 分不出每个玩家是怎么加入的。`Chat.Admins` 不是空的、IP 直连又开着时，启动时 SMAPI 日志里有警告。想在聊天里用管理员命令：关掉 IP 直连，或者接受风险改成 `false`。网页面板不受影响 |
| `Chat.UnstickCooldownSeconds` | `300` | 0–86400 | `!unstick` 的冷却 |
| `Chat.RestartVote` | `true` | | `!restart` 投票：要超过在线玩家（不算房主）的一半，2 人或更多在线时至少 2 票，只有 1 人在线时 1 票。通过时 HostGuard 只是请求重启，Supervisor 可能拒绝 |
| `Chat.RestartCooldownMinutes` | `30` | 0–10080 | 上一次聊天重启（投票或 `!admin restart`）之后多少分钟内不能投票重启，0 = 不限制。从请求的那一刻算，Supervisor 拒绝了也照样算。记在 `data/logs/hostguard/chat-restart.json`，重启后照样算。`!admin restart` 不受这一项限制，但会重新开始计时；Supervisor 的 `SUPERVISOR_CHAT_RESTART_COOLDOWN` 只管投票，也不限制 `!admin restart`（Supervisor 的重启次数上限照样算）。聊天重启永远不会让 Supervisor 进入 HALTED |
| `Chat.SleepVote` | `false` | | `!sleep`（只显示人数） |
| `Chat.EventCommand` | `true` | | `!event` |
| `Ipc.Enabled` | `true` | | 写状态文件、读命令文件。关掉后 Supervisor 收不到心跳，面板也看不到状态；Supervisor 也不再发 `hostguard_no_heartbeat`（它直接读这个 config.json 里的 `Ipc.Enabled`，每个游戏进程写一条日志说不检查） |
| `Log.MaxFileMB` | `10` | 1–1024 | `events.jsonl` 单个文件最大 MB |
| `Log.MaxFiles` | `10` | 1–100 | 事件日志最多留几个文件 |
| `TestMode` | `false` | | `true` 时接受测试命令（改日期、让房主睡觉）。状态文件里的 `testMode` 显示它现在的值。**正式服务器保持 `false`** |
| `Festival.WarpLeadMinutes` | `0` | 0–600（游戏分钟） | 规格 §7.7、§14.1 的 `festival.warpLeadMinutes`。0 = 照第一批的方式（玩家都走到节日入口后房主再进）。大于 0 时，有玩家在线就让房主自己先进节日；游戏不让任何人在节日开放时间之前进场，所以房主最早在开放时间进（开放时间从游戏的节日数据 `conditions` 读，读不到时这一天按 0 处理）。没人在线时什么都不做。房主在入口等玩家时算节日进行中，不算卡住；过了关闭时间还有人没到，房主离开入口。规格默认 10，这里默认 0，原因见 [decisions.md](decisions.md)。组名用单数 `Festival`，因为 `Festivals` 已经是第一批的节日开关 |
| `Festival.ParkTile` | `null` | `{"X": 0–10000, "Y": 0–10000}` 或 `null` | 规格的 `festival.parkTile`。房主进节日 2 秒后、主活动开始前，没有菜单、对话框、小游戏挡着时，把房主放到这个格子上一次。`null` = 不挪。坐标不对时改成 `null` 并在日志里写“配置已修正”。不检查这个格子在节日地图里能不能站 |
| `Festival.ParkTileByFestival` | `{}` | 键：节日 ID（`spring13`、`spring24`、`summer11`、`summer28`、`fall16`、`fall27`、`winter8`、`winter25`），值同上 | 按节日分别设站位，比 `ParkTile` 优先。键不分大小写（启动时改成小写），不是节日 ID 的键、坐标不对的项忽略并在日志里说明 |

“反复出现”的效果：达到门槛后，下一轮恢复从 L1 开始（只提高一级）。计数时不看游戏日期：状态、菜单、事件、节日、地点、对话都相同就算同一种。

兼容自检（规格 §13）没有配置项：启动时缺的游戏成员只停用用到它的部分，写进状态文件的 `degraded`；缺了读房主状态必需的成员、自检本身出错、或者加载存档后必需的状态读取连续 60 秒失败时，HostGuard.Core 进入“仅看门狗模式”（不自动操作，卡住只走 L4、L5），状态文件的 `watchdogOnly` 为 `true`。详见 `src/HostGuard/README.md` 的“兼容自检和仅看门狗模式”。

### 2.3 其他文件

| 文件 | 说明 |
|---|---|
| `rules.json` | 规则表，见 [rules-guide.md](rules-guide.md) |
| `messages.json` | 玩家在聊天里看到的文字（中文和英文）。没有这个文件或某一项缺了，用内置文字；格式错误时用内置文字并在日志里说明 |
