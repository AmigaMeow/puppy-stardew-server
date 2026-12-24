# 改动说明

## 一句话

在上游 Puppy 上加了一个开源 SMAPI 模组 **HostGuard**（自动联机加载、节日、婚礼、过场、卡住检测和自动恢复、聊天命令），一个在游戏外看着它的 **Supervisor**（卡死重启、按游戏日备份、通知），面板上的“房主状态”页，版本锁定和手动升级回滚，Steam 长期登录，换模组组合前自动备份存档，自建 VPS 中转（frp），以及一套 e2e 测试台。没有 `HostGuard.dll` 时服务器照旧运行。

**存档名的优先级（所有文档都按这个写）**：`.env` 的 `SAVE_NAME` → HostGuard `config.json` 的 `SaveName` → 面板选的存档（`Saves/.selected_save`）→ 最近保存的存档。`SAVE_NAME` 有值时一定用它。

## 版本基线

| 名字 | 提交 | 说明 |
|---|---|---|
| 上游基线 | `b96db42` | `AmigaMeow/puppy-stardew-server`，“Resume active development; lift feature freeze” |
| 第一批（v2） | `d27c241` | 第一批功能 + 全面审查后的修正 |
| 完整版 | `50c5eed`、`73d79d4`、`476c28f` | 各模块，游戏层接线和桩编译检查，文档和默认规则表 |
| 第一轮审查修正 | `8e6a831` | 见下面“第一轮审查后的修正” |
| 第二轮审查修正 | `9a614c0` | 见下面“第二轮审查后的修正” |
| 第三轮审查修正 | `b713a81` | 见下面“第三轮审查后的修正” |
| 补上规格里漏掉的项 | `303523d` | 见下面“补上规格里漏掉的项” |
| 第四轮审查修正 | `8fc4115` | 见下面“第四轮审查后的修正” |
| 第五轮审查修正 | `0dfa0c5` | 见下面“第五轮审查后的修正” |
| 第六轮审查修正 | `3009dfc` | 见下面“第六轮审查后的修正” |
| 第七轮审查修正 | `efc626a` | 见下面“第七轮审查后的修正” |
| 第八、九轮审查修正 | `b2f95f4`、`54d5f4c` | 见下面“第八轮审查后的修正”；第九轮只改了一句说明文字，没有找到新的代码问题 |
| Docker 实跑后的修正 | `afac3de` 和之后的说明文字提交 | 见下面“实跑后的修正”；实跑记录在 testing.md 第 1.5 节 |

参考 JunimoServer 提交 `4e4e4eb`（MIT），对照表在本文最后。

---

## 自 v2 以来（完整版）按模块的改动

### HostGuard.Core（新，`src/HostGuard.Core/`）

不引用游戏、可以在没有游戏的机器上编译和测试的核心逻辑：

- 状态机（14 个状态）和“有没有进展”的判断（`StateTracker.cs`）。
- 自动驾驶：推进对话、回答准备确认、按规则表操作；问题选项只按规则或默认策略选，含“购买”“丢弃”等字样的永远不选（`Autopilot.cs`、`Actions.cs`）。
- 恢复梯子 L0–L5（`RecoveryLadder.cs`）。
- 卡住指纹库（`FingerprintStore.cs`）、规则表解析和校验（`RuleTable.cs`）。
- 安全模式和“同一游戏日第二次 L5 不再重启”（`SafeMode.cs`、`HostGuardEngine.cs`）。
- 事件日志（JSONL，按大小轮换）、状态文件、命令文件处理（`EventLog.cs`、`StateFile.cs`、`CommandProcessor.cs`）。
- 聊天命令解析、限频、投票（`ChatCommands.cs`），中英文案（`Messages.cs`）。
- 配置模型和取值范围检查（`Config.cs`），临时策略（`PolicyState.cs`）。

### HostGuard 模组（`src/HostGuard/`）

- 版本 `0.1.0` → `1.0.0`。
- 新增游戏适配层 `Game/GameApi.cs`（实现 Core 的接口，读游戏状态、执行动作），启动时自检，缺的游戏接口写进状态文件的 `degraded`，对应动作停用，不崩溃。
- 聊天命令：Harmony 补丁挂在 `ChatBox.receiveChatMessage` 后面（`Game/ChatHook.cs`），挂不上时只停用聊天命令。
- 在线玩家（排除房主和正在断开的玩家，`Game/OnlinePlayers.cs`），存档（`Util/SaveNow.cs`，只在没人在线时）。
- 测试命令（`Game/TestCommands.cs`）：SMAPI 4 去掉了调用控制台命令的接口，`world_setday` 等由 HostGuard 自己实现，只在 `TestMode: true` 时可用。
- 默认规则表 `rules.json`（版本 3）和聊天文案 `messages.json`。
- 自动驾驶开着时，第一批的 `DismissDialogues` 在内存里自动关掉，避免误点问题选项。
- 只在“联机房主”存档里自动操作；单机存档只写状态，不操作。
- `build.sh` 会复制 `rules.json`、`messages.json`；`build.sh --data-only` 只复制这两个文件。

### Supervisor（新，`docker/supervisor/`，Node.js，兼容 Node 12，无 npm 依赖）

- 看心跳、判定卡死（默认 60 秒，启动/加载/过夜时 2 倍）、受限重启（重启前广播或存档、重启前备份、SIGTERM 后 10 秒 SIGKILL）、HALTED。
- 按游戏日备份、季末另存、恢复（游戏停止后、下次启动前解压，先备份当前存档）、异地复制（rclone / rsync / 自定义命令）、磁盘空间告警。
- 通知：通用 webhook、Discord、Telegram，中英文，5 分钟合并。
- 本机 REST 接口（只在容器内 127.0.0.1:18701，带令牌）、审计日志、指标文件（拼进原有 9090 指标）。
- 实验性空闲冻结（默认关）。
- 命令行 `cli.js`：`status`、`backup-now`、`list-backups`、`restore`、`halt-clear`、`notify-test`、`apply-pending-restore`。

### Web 面板（`docker/web-panel/`）

- 新页面“房主状态”（`public/js/hostguard.js`、`api/hostguard.js`）：状态、详情、Supervisor 状态、操作按钮、临时策略、强制恢复级别、以房主身份说话、事件、指纹、快照、备份下载和恢复、规则表查看和检查。
- 规则表在线编辑（`api/hostguard-rules.js`），默认关闭，`HOSTGUARD_PANEL_RULES_EDIT=true` 才能编辑，有校验、历史、回滚、审计。
- Supervisor 没运行时只读文件。重启、恢复、强制恢复级别要二次确认。

### 部署脚本和配置

- `docker/versions.env`（新）：锁定星露谷 1.6.15 + SMAPI 4.5.2，写了 1.7 应对方案。
- `game-version-check.sh`：和 `versions.env` 比较，自动记下 Steam build 编号；新增 `VERSION_LOCK_ACTION`（默认不一致时这次不启用 HostGuard）。
- `game-update.sh`、`game-snapshot.sh`（新）和根目录 `update.sh` 的子命令：`game`、`game-snapshot`、`game-snapshots`、`game-rollback`、`game-accept`、`restore-saves`。
- `hostguard-setup.sh`：`HOSTGUARD_ENABLED`、`DISABLE_AUTOHIDEHOST`；切换模组组合前先备份存档（`MODSTACK_BACKUP`）；停用的模组改名不删除；切换记录；`rules.json`、`messages.json` 用户改过的不覆盖。
- `entrypoint.sh`：启动 Supervisor；Steam 登录会话保存在 `data/steam`，下载完可以删掉 `STEAM_PASSWORD`，新增 `STEAM_CLEAR_SESSION`；Steam 密码不传给后面启动的进程。
- `pre-game-start.sh`、`ip-connections.sh`（新）：每次游戏启动前执行待恢复的备份、按 `ALLOW_IP_CONNECTIONS` 写 `startup_preferences`。
- `deploy-lib.sh`（新）：公用函数。
- `docker-compose.yml`、`.env.example`：上面所有新变量；`docker/Dockerfile`：复制 Supervisor、`versions.env`，装 rsync 和 ssh 客户端。

### 组网

- `docker-compose.relay.yml`、`docker/relay/`、`relay/vps/`（新）：`relay-frp` 形态（游戏主机上的 frpc + VPS 上的 frps，frp v0.72.1），VPS 安装/卸载脚本，令牌文件。
- `relay-wg`、`overlay` 只写了文档。详见 [networking.md](networking.md)。

### 测试

- `tests/HostGuard.Core.Tests/`（新）：核心逻辑单元测试。
- `tests/HostGuard.Stubs/`（新）：没有游戏时用桩程序集检查模组代码能不能编译。
- `docker/supervisor/test/`、`docker/web-panel/test/`（新）。
- `tests/test-deploy.sh`、`tests/test-relay.sh`（新），`tests/test-new-features.sh`（加项）。
- `tests/e2e/`、`tools/enumerate_scenarios.py`、`tools/make_fixture.py`（新）：e2e 测试台、53 个场景文件、夹具工具。

数字见 [testing.md](testing.md)。

### 文档

- `docs/hostguard/` 新增 `architecture.md`、`networking.md`、`runbook.md`、`rules-guide.md`、`config-reference.md`、`decisions.md`，其余更新。
- 各模块 README：`src/HostGuard/README.md`、`docker/supervisor/README.md`、`tests/e2e/README.md`、`tests/HostGuard.Stubs/README.md`、`docker/mods/HostGuard/README.md`。

---

## 第一轮审查后的修正（`8e6a831`）

独立审查找出的问题，以及怎么改的。测试数字见 [testing.md](testing.md)。

### HostGuard

| 发现的问题 | 改成 |
|---|---|
| 状态文件没有 `testMode`，e2e 测试台只能靠 `--assume-testmode` | 状态文件最外层加 `testMode`（布尔值） |
| 指纹“反复出现”时，每满一倍门槛就再升一级，最多从 L3 开始，和约定的“提高一级”不一致；而且指纹里带游戏日期，同一种卡住换一天就从 0 开始数 | 只提高一级（从 L1 开始）；计数时不看日期，状态、菜单、事件、节日、地点、对话相同的合在一起数 |
| 季末判断永远对不上：过夜存档时游戏日期已经是第二天早上，在 `Saved` 时看“是不是 28 日”不准 | 在 `DayEnding`（日期还是旧的一天）时记下日期，`isSeasonEnd` = 刚结束的那一天是 28 日 |
| `Chat.Admins` 按名字认人，谁起了和管理员一样的名字就能用 `!admin` | 只认玩家 ID，写了名字的项被忽略并警告；新增 `!whoami` 查自己的 ID |
| `!restart` 投票没有冷却，一个玩家可以反复重启服务器；在线人数不知道时 1 票就够 | 两次聊天重启之间至少隔 `Chat.RestartCooldownMinutes`（默认 30 分钟，记在 `chat-restart.json`）；2 人以上在线至少 2 票，人数不知道时按 2 票 |
| 节日里、有玩家在线的过夜结算里也会自动走到 L5 重启，节日本身“没变化”也会被当成卡住 | 这两种情况最多到 L4 等人；新增 `Thresholds.FestivalMaxSeconds`（3000）、`Thresholds.TransitionWithPlayersSeconds`（600） |
| 请求 L5 的那个游戏进程里（重启被拒绝或还没执行）再加载存档，也会进入安全模式 | 只有新的游戏进程加载存档后才进入 |
| HostGuard.Core 没启动起来时，第一批的对话框处理也被关掉了，结果没人点对话框 | 只在 Core 启动成功后才关 |

### Supervisor

| 发现的问题 | 改成 |
|---|---|
| 一开始恢复就发“卡住”通知，大多数几秒内就好了，通知太多 | 恢复升到 L4 时才发（带原因）；“恢复成功”只在发过“卡住”之后发；同一天第二次需要重启（`restart_loop`）改成严重级别 |
| 默认模式下停止游戏会让整个容器退出，原来是先停游戏再写重启历史、发通知，可能丢掉 | 先备份、写 `state.json`、发通知（最多等 5 秒），最后才停游戏；建议设 `ENABLE_CRASH_RESTART=true` |
| 聊天请求的重启会占自动重启的名额，甚至让 Supervisor 进入 HALTED | 聊天重启永远不会导致 HALTED；新增 `SUPERVISOR_CHAT_RESTART_COOLDOWN`（默认 1800 秒） |
| 恢复标记没有期限，很久以后某次启动可能突然恢复一份旧存档 | 超过 `SUPERVISOR_RESTORE_MAX_AGE`（默认 1800 秒）就作废并通知 |
| 命令行 `apply-pending-restore` 会写 `state.json`，可能和正在运行的 Supervisor 互相覆盖 | 改写 `restore-result.json`，由 Supervisor 接收 |
| 恢复的两次改名之间被打断（超时、强制结束）时，存档文件夹会暂时不见 | 命令行工具和 Supervisor 启动时检查并改回去，发通知 |
| 日志和通知里会出现异地备份目标 | `OFFSITE_RCLONE_REMOTE`、`OFFSITE_COMMAND` 写成 `***`；自己设的 API 令牌太短时警告 |

### Web 面板

| 发现的问题 | 改成 |
|---|---|
| 面板的规则表检查和 HostGuard 不一样，面板说没问题的文件可能被 HostGuard 整个拒绝 | 接受和拒绝的范围和 HostGuard 完全一样 |
| 60 秒的备份下载令牌也能当登录令牌用 | 只用于下载，登录不认 |
| HostGuard 接口的 2 MB 请求大小限制没有生效（面板全局 70 MB 的解析先执行了） | 在全局解析之前先挂 2 MB 的限制 |
| 策略时长接口只允许 1–1440 分钟，和约定的 1–10080 不一致 | 接口允许 1–10080，页面上仍只让填 1–1440 |

### 部署

| 发现的问题 | 改成 |
|---|---|
| `docker stop` 时游戏只有约 2 秒退出（`runuser` 是 1 号进程，等 2 秒就强制结束） | 新增 `docker/scripts/run-as-steam.sh` 做 1 号进程，把停止信号转给游戏；`crash-monitor.sh` 也转发；`GAME_STOP_GRACE`（默认 20 秒），compose `stop_grace_period: 40s`（第二轮改成 `${STOP_GRACE_PERIOD:-40s}`）；`GAME_STOP_GRACE=0` 回到旧做法 |
| 游戏启动前恢复的时间上限 300 秒，慢硬盘上的大存档不够 | 默认 900 秒，可用 `PRE_GAME_RESTORE_TIMEOUT` 改 |
| `GAME_SNAPSHOT_KEEP` 没传进容器，在 `.env` 里改了不起作用 | 加进 `docker-compose.yml` |
| 快照按数量清理时，可能把锁定版本唯一的一份快照删掉 | 锁定版本最新的那一份永远不删，也不占名额 |
| 做完快照只看压缩包开头有没有游戏文件，后面坏了或被截断也发现不了 | 整个压缩包读一遍检查 |
| 恢复快照时先删掉 `data/game` 里的文件再解压，解压失败就没有能用的游戏文件了 | 先解压到 `data/game` 里的临时目录，成功后再替换，失败时旧文件留着 |
| SteamCMD 更新（validate）可能把 SMAPI 换掉的启动程序换回原版 | `game-update.sh` 更新后检查 SMAPI，不完整就重装（`GAME_UPDATE_SMAPI_REPAIR`，默认 `true`） |
| `.env.example` 没提醒默认模式下 Supervisor 重启 = 整个容器重启，也没说 VNC 绑定地址 | 加了 `ENABLE_CRASH_RESTART=true` 的建议和 `VNC_BIND_HOST` 的说明 |

另外补全了改编文件的文件头和 `THIRD_PARTY_NOTICES.md`。

---

## 第二轮审查后的修正

下面是 HostGuard 本体、Supervisor、部署脚本、e2e 测试台文字和文档这几部分的修正。

### HostGuard 本体

| 发现的问题 | 改成 |
|---|---|
| 有玩家在线的过夜结算里，玩家慢慢看出货单时，自动操作因为“不在出货单主页”被算成失败重试；重试用完就开始恢复，绕过了“有玩家时过夜可以等 `TransitionWithPlayersSeconds`”的规定 | 这种情况算“等待”，不消耗重试次数；有玩家在线的过夜结算里，重试用完或没有安全选项时也不开始恢复，只按 `TransitionWithPlayersSeconds` 判断 |
| 恢复停在 L4（不允许重启）后永远不结束，自动驾驶一直停着 | 房主状态或画面变了就结束；新增 `Recovery.HoldMaxMinutes`（默认 30 分钟）超时后结束并通知管理员，自动驾驶重新开始；在线玩家变成 0 时重新检查能不能继续到 L5 |
| `Thresholds.FestivalMaxSeconds` 可以设得比节日倒计时加第一批的节日超时还短，正常的节日会被当成卡住 | 设得太短时启动警告并提高到安全下限（默认设置下限是 2600 秒，默认 3000 不变） |
| `rules.json` 里有不成对的 `\u` 代理字符时，读规则表直接抛异常 | 当成无效规则处理，重新加载时保留旧规则表 |
| `Chat.Admins` 按玩家 ID 认管理员，但 IP 直连的玩家可以冒用任何玩家 ID | 新增 `Chat.AdminRequiresSteam`（默认 true）：IP 直连开着时拒绝所有 `!admin` 命令；`Chat.Admins` 不为空而 IP 直连开着时启动警告。注意 IP 直连默认是开的，所以开箱时聊天管理员命令是关着的，管理员用网页面板，或者关掉 IP 直连，或者接受风险改成 false |
| 停住的恢复在 L5 超时时，Supervisor 不发通知（只认 L4 和 `restart_loop`） | `escalate` 的 `reason` 是 `hold_timeout` 时也发 `stuck_detected` |

### Supervisor

| 发现的问题 | 改成 |
|---|---|
| `!admin restart`（`chat_admin`）也被 `SUPERVISOR_CHAT_RESTART_COOLDOWN` 拦住，和 HostGuard 自己“管理员重启不受冷却限制”的做法不一致 | 冷却时间只拦投票（`chat_vote`）；`chat_admin` 不受冷却限制，但照样算进窗口内的总次数（到上限照样拒绝），并重新开始冷却计时。聊天请求的重启仍然永远不会导致 HALTED |
| `OFFSITE_RSYNC_TARGET`（里面有用户名、主机名、路径）在日志和通知里原样出现 | 和 `OFFSITE_RCLONE_REMOTE`、`OFFSITE_COMMAND` 一样写成 `***` |
| `fingerprint_repeated` 通知里的次数用的是这一个指纹的累计次数 `detail.count`，不是达到门槛的“24 小时内次数” | 改用 `detail.hitsLast24h` |
| 季末备份：`saved` 事件里的日期是第二天早上，Supervisor 还会在 `day === 28` 时另存季末备份，结果把“春 27 日结束”的备份也当成季末 | 有 HostGuard 时只看 `isSeasonEnd`（不是 true 就不算）；只有没装 HostGuard、靠发现存档文件变化做备份时，才按存档日期是 28 日判断（第三轮又改了：存档日期已经是第二天，所以改成按“存档日期是 1 日”判断，见下面） |

### 部署

| 发现的问题 | 改成 |
|---|---|
| `GAME_STOP_GRACE=0`（或 1）时 `crash-monitor.sh` 一收到停止信号就强制结束游戏 | 小于 2 按 2 算（`run-as-steam.sh` 里 1 也按 2 算；0 在那里仍表示旧做法） |
| compose 的 `stop_grace_period` 写死 40 秒，调大 `GAME_STOP_GRACE` 时没地方跟着调 | 改成 `${STOP_GRACE_PERIOD:-40s}`；`.env.example` 说明它必须大于 `GAME_STOP_GRACE` 加上 Supervisor 等收尾的时间 |
| 以 root 运行的脚本（entrypoint、`run-as-steam.sh`、被 root 加载的 `deploy-lib.sh`、GPU 模式下 root 运行的 `set-resolution.sh`、init 容器的 `init-container.sh`）归 steam 用户所有，放在 steam 的目录里，steam 用户可以改掉它们，下次启动时就以 root 执行 | 这些脚本放到 `/usr/local/lib/puppy-stardew/`（root:root 755），镜像的 ENTRYPOINT 和 compose 里 `stardew-init` 的 entrypoint 都改到这里；root 阶段只用这里的 `deploy-lib.sh`、`set-resolution.sh`、`run-as-steam.sh`。Xorg 的配置 `10-monitor.conf` 也改成归 root |
| root 阶段对 `HOSTGUARD_RUN_DIR`、`HOSTGUARD_DATA_DIR`、`SUPERVISOR_DATA_DIR` 指向的目录直接 `chown -R`，可能被符号链接带到别处 | 只有解析符号链接后仍在 `/home/steam/.local/share/puppy-stardew/` 里面的目录才创建和 chown，否则跳过并写日志；所有 `chown -R`（entrypoint、init 容器）都不跟随符号链接（`-h -P`）；Xorg 日志目录是符号链接时改写到 `/var/log` |
| `run-as-steam.sh` 会照环境变量 `RUN_AS_USER` 换成别的用户（甚至 root） | 目标用户固定是 steam；`RUN_AS_USER` 只在测试时（同时设置 `PUPPY_TEST_ALLOW_RUN_AS_USER=1`）才有效，而且不能是 root |
| 面板写的 `runtime.env`（steam 用户可写）在 root 阶段整份导出，`PATH`、`LD_PRELOAD` 这类变量也会进入 root 阶段 | 仍然按文本解析、不 source；root 阶段只取白名单里的变量（`USE_GPU`、分辨率、性能模式、`GAME_STOP_GRACE`），跳过的危险变量写日志；其余变量到 steam 阶段照常读取 |
| `GAME_UPDATE_SMAPI_REPAIR` 没传进容器，在 `.env` 里改了不起作用 | 加进 `docker-compose.yml` 和 `.env.example` |

### e2e 测试台和文档

| 发现的问题 | 改成 |
|---|---|
| 前提条件 `chat_admin_bot` 写的是“玩家名在 `Chat.Admins` 里”，实际只认玩家 ID | 改成玩家 ID，并说明用 `!whoami` 查看 |
| `fixtures.testmode_flag` 的说明还写着“状态文件没有 TestMode 字段” | 改成 HostGuard 会写最外层的 `testMode`，没有这个字段（旧版本）时才看 `--assume-testmode` |
| `architecture.md` 说 `recovery_start`、`day_started` 会转成通知 | 按代码改正：转成通知的是 `escalate`（L4、`restart_loop`、`recovery_disabled`）、成功的 `recovery_end`（之前发过“卡住”时）、`fingerprint_repeated`、`safe_mode_enter` |

---

## 第六轮审查后的修正

在 `0dfa0c5` 之上。HostGuard 本体的改动是同一轮里另一部分做的，这里只摘要，详见 `src/HostGuard/README.md` 和 [config-reference.md](config-reference.md) 第 2 节。

### HostGuard 本体（摘要）

| 发现的问题 | 改成 |
|---|---|
| 到了 L5 但没有请求重启（`restart_loop`）时，等待和之后隔开的时间里玩家上线下线、准备人数变化都算“情况变了”，有人来来去去时大约每 2 分钟就开始新的一轮，每轮都发通知、在聊天里说 | 只有房主状态或画面（菜单、对话框、问题数、剧情和剧情命令序号、小游戏、地点、游戏日期）变了才提前结束，和仅看门狗模式的 L4 等待一样。按时间算卡住的原因照旧不看任何变化，其他情况的隔开时间不变 |
| 同一天的 `restart_loop` 每一轮都写 critical 的 `escalate`、在聊天里说一遍 | 同一个游戏进程对同一个存档的同一个游戏日只报一次；之后记 `info` 的 `autopilot_action`（`detail.result: restart_loop_repeat`），不在聊天里说；这时 L4 的聊天提示也不说（L4 的 `escalate` 照写，Supervisor 照样发普通的“卡住”通知）。换了日期或存档再报一次 |
| L4 的 `escalate` 在 L5 不会请求重启时也带 `restartAfterMinutes`，日志也说会请求重启 | 这时 `restartAfterMinutes` 是 `null`；新字段 `detail.restartRefusal`（`restart_loop`、`already_requested`、`already_requested_in_episode`，会请求重启时是 `null`） |
| 停在 L4 时（`Recovery.AllowRestart=false`，或节日里、有玩家在线的过夜结算里最多到 L4）也一样：玩家上线下线、准备人数变化让等待马上结束，原因 `no_progress` 又没有隔开时间，玩家每 2 分钟进出一次，2 小时里有大约 60 次 L4 `escalate`、120 条聊天提示 | 停在 L4 的等待和它结束后隔开的时间，只在房主状态或画面变了时提前结束（和上面一样）；房主恢复正常时照样马上结束，`Recovery.HoldMaxMinutes` 照样生效。这样“升级”的聊天提示每轮（`HoldMaxMinutes` 加上隔开的时间）最多一次，不另外按游戏日限制。L0–L3 往上升时任何变化照旧算进展 |

没有新的配置项，`config.json`、文件格式、命令、环境变量、端口都没变（Supervisor 的测试用环境变量 `SUPERVISOR_STOP_MARKER_FILE` 除外，见下）。

### Supervisor

| 发现的问题 | 改成 |
|---|---|
| `docker stop` 时 `run-as-steam.sh` 先给游戏发信号，查完进程才通知 Supervisor；游戏在这中间退出的话，加载中的 `docker stop` 被算成 `process_exited`，用掉联机加载的重试次数，可能进 HALTED（`coop_load_failed`），和文档“`docker stop` 不算”不符 | `run-as-steam.sh` 在给游戏发信号之前写停止标记 `/run/puppy-stardew/stop-requested`（root 自己的目录，启动时删掉旧的）；Supervisor 只读它：看到以后游戏退出一律不算，关闭时也清掉“正在加载”的记录。早于容器 1 号进程启动时间的标记不算。steam 阶段自己结束时不写标记，照旧算 |
| 第四轮留下的 `state.json` 只有 `lastGoodLoad`；另一个存档加载成功后 `lastGoodLoad` 被换掉，`goodLoads` 里又没有原来那个存档，它的基准就丢了 | 读 `state.json` 时 `goodLoads` 是空的、`lastGoodLoad` 的存档名有效，就先把它记进 `goodLoads` |
| “房主卡住，没有自动重启”（`restart_refused`）的通知说“配置不允许”；`Recovery.AllowRestart=false` 时其实到不了 L5 | 只说同一个游戏日已经重启过一次（中英文） |
| L4 的“卡住”通知在 L5 不会重启（`restart_loop`）时也可能说“N 分钟后重启” | `detail.restartRefusal` 是 `restart_loop` 时写“这个游戏日已经自动重启过一次，这次不会再自动重启”，不写重启时间 |

### 部署

| 发现的问题 | 改成 |
|---|---|
| 没有 Supervisor 在运行时（`SUPERVISOR_ENABLED=false`，或 Supervisor 退出后在等重启），`run-as-steam.sh` 的扫描结果第二行是空的，被 `$(...)` 去掉后整个进程列表都被当成 Supervisor：Xvfb、面板、`crash-monitor.sh` 的停止看门狗和游戏一起收到 SIGTERM，不理 SIGTERM 的游戏要到最后一步才被强制结束（`ENABLE_CRASH_RESTART=true` 时约 19 秒，退出码 137，而不是 `GAME_STOP_GRACE` 后） | 扫描结果每行用字母开头（`A` 所有进程，`S` Supervisor），按字母取，空行不会错位；其他程序一定在游戏停下后才收到 SIGTERM。不理 SIGTERM 的游戏：`ENABLE_CRASH_RESTART=true` 时由 `crash-monitor.sh` 在 `GAME_STOP_GRACE` 秒后结束；默认（`false`）时没有 `crash-monitor.sh`，由 `run-as-steam.sh` 在 `GAME_STOP_GRACE` + 10 秒后结束（第七轮更正：以前这里和 runbook 没分开写） |
| `update.sh` 在构建完成后才处理到中断信号（信号要等 `compose build` 结束，或在检查 HALTED 时按 Ctrl-C）：`:local` 已经是没检查过的新镜像，提示却只说“服务器没有重启” | 构建前记下 `:local` 的镜像 ID；中断时 `:local` 变了就说明新镜像没检查过、下一次 `docker compose up -d` 会用它启动，给出 `docker tag <镜像>:previous <镜像>:local` 换回的办法，或再运行 `./update.sh --no-pull` |
| 检查通过后先写“已检查”记录、再把 `:candidate-prev` 改成 `:previous`；在这两步之间被 `kill -9`，更新前的镜像只剩 `:candidate-prev`，下次运行认不出来 | 先改 `:previous` 再写记录；下次运行时 `:local` 正是记录里的镜像、`:candidate-prev` 是另一个时，也把 `:candidate-prev` 改成 `:previous`（`:candidate-prev` 只会来自通过检查的镜像） |

### 文档

- “内存不够被杀不算 `process_exited`”不对：容器内存不够时内核通常只杀掉游戏，Supervisor 看得到，照样算。改成“整个容器被强制结束（`docker kill`，或 1 号进程被杀）”（`architecture.md`、`runbook.md`、`config-reference.md`、`docker/supervisor/README.md`、CHANGELOG）。`docker stop` 不算的说法和上面的停止标记对齐。
- `restart_refused` 不包括 `Recovery.AllowRestart=false`（`architecture.md`、`runbook.md`、CHANGELOG 第五轮那一条、通知文字）。
- `architecture.md`：面板不显示 `lastGoodLoad`，只有 `/api/status` 有；补上停止标记、`SUPERVISOR_STOP_MARKER_FILE`、本轮 HostGuard 的事件字段（`restartRefusal`、`restart_loop_repeat`）和 L5 等待的规则。
- `runbook.md`：`restart_loop` 的严重通知同一个存档同一个游戏日只来一次，之后看 `events.jsonl` 里的 `restart_loop_repeat` 和普通的 L4 通知；停止容器时的停止标记。

---

## 第五轮审查后的修正

在 `8fc4115` 之上。HostGuard 本体的改动是同一轮里另一部分做的，这里只摘要，详见 `src/HostGuard/README.md` 和 [config-reference.md](config-reference.md) 第 2 节。

### HostGuard 本体（摘要）

| 发现的问题 | 改成 |
|---|---|
| 仅看门狗模式在 L4 等重启时，玩家上线下线也算“情况变了”，有人来来去去，重启就一直推后 | 只有房主状态或画面（菜单、对话框、剧情、小游戏、所在地点、游戏日期）变了才结束这次恢复（`recovery_end` 多了 `detail.screenChanged`）；玩家上线下线、准备人数、游戏时间、房主站的格子都不算 |
| `Recovery.HoldMaxMinutes` 比 `Recovery.WatchdogL4HoldMinutes` 短时，仅看门狗模式的房主永远等不到重启，`escalate` 的 `restartAfterMinutes` 也就不对 | 这段等待不受 `HoldMaxMinutes` 限制，等满就到 L5 请求重启 |
| L5 这一步没有请求重启（同一游戏日第二次 `restart_loop`）时，恢复可以一直停着 | 也受 `Recovery.RestartWaitMaxMinutes` 限制，到时写 `escalate`（`detail.outcome: "restart_refused"`）和 `recovery_end`（`outcome: "restart_refused"`），之后隔开一段时间，还卡着就再提醒 |

### Supervisor

| 发现的问题 | 改成 |
|---|---|
| Supervisor 没收到 SIGTERM（`GAME_STOP_GRACE=0` 的 `docker stop`、`docker kill`、1 号进程被杀）时，`coopLoadInProgress` 留在 `state.json` 里，下次启动把一次正常的停止算成“加载中游戏进程退出了” | 记录里带这次容器运行的标识 `runId`（内核 `boot_id` 加容器 1 号进程的启动时间，`procs.containerRunId`）；Supervisor 关闭时游戏已经不在就标 `exitSeen`。来自另一次容器运行、又没有 `exitSeen` 的记录不算，只写日志、清掉。没有 `runId` 的旧记录、读不到标识时照旧算 |
| 开始加载时记的软件指纹可能用上一个游戏进程留下的状态文件里的版本，游戏或 HostGuard 更新会被掩盖 | 游戏、SMAPI、HostGuard、规则表版本只取当前游戏进程写的状态文件（进程号相同、时间不早于进程启动），否则记为读不到（`null`，不比较） |
| 加载中崩溃（`process_exited`）的尝试会带上 HostGuard 之前报的读档失败，算成“存档的问题”，可能触发自动回退，和文档不符 | `process_exited` 的尝试一律 `saveLoadFailed: false`，不会因此自动回退 |
| `lastGoodLoad` 只有一份，换着玩几个存档时，“这个存档上次正常加载以后软件变没变”比较的是别的存档 | 按存档分别记在 `state.json` 的 `goodLoads`（最近 10 个存档），自动回退时只和这个存档自己的记录比，没有就是 `no_baseline`；`lastGoodLoad` 仍是最近一次（状态页用）。第四轮留下的 `state.json` 里，`lastGoodLoad` 是这个存档的才用 |
| `stuck_detected` 不看 `escalate` 的 `detail.outcome` 和 `detail.restartAfterMinutes`：“请求的重启没有发生”读起来和普通的卡住一样，仅看门狗模式的 L4 不说接下来会重启 | 带上这两项和 `holdMinutes`：`restart_not_done` 标题“请求的重启没有发生”，critical（不合并）；`restart_refused` 标题“房主卡住，没有自动重启”；`hold_timeout` 写等了多少分钟没人处理；仅看门狗模式的 L4 写“N 分钟内情况没有变化，接着会重启游戏”（中英文） |
| `watchdog_only` 通知和面板横幅说“HostGuard 什么都不管了（跳过事件、节日处理都没开）” | 改成实际情况：关的是自动驾驶和 L0–L3 自动恢复，第一批功能（自动加载存档、节日、婚礼、跳过剧情、点掉对话框）按各自的开关照常运行 |

### 部署

| 发现的问题 | 改成 |
|---|---|
| `run-as-steam.sh` 每 2 秒把见过的每个 steam 进程都记下来（包括后台循环里的每个 `sleep`），列表一直变长；`docker stop` 时先对每个记下的进程各调用一次 `ps` 才给游戏发信号，运行几小时后 40 秒的停止时间不够，游戏被强制结束 | 只记还在运行的进程；每次扫描只调用一次 `ps -e -o pid=,ppid=,uid=,args=`，用 awk 算出 steam 用户在 `runuser` 或本脚本下面的进程；`docker stop` 时先给游戏发 SIGCONT 和停止信号，再查找其他进程、解冻整个 steam 阶段、通知 Supervisor。steam 阶段自己结束时也一样 |
| 每次扫描用递归 `pgrep` 加每个进程一次 `ps`（36 个进程约 0.68 秒 CPU） | 一次 `ps` 加 awk |
| `update.sh` 在 `docker compose up -d` 之后被打断（Ctrl-C、SSH 断开）：服务器在用没检查过的新镜像，通过检查的旧镜像只剩 `:candidate-prev`；再运行时它不被当作回退点（“没法换回”），或者换回更早的 `:previous` | 加了 INT/TERM/HUP 的处理：构建之后被打断时把 `:candidate-prev` 改成 `:previous`（`:local` 还是它时只删掉多余的标签），说明服务器现在用的是旧镜像还是没检查过的新镜像，提示再运行 `./update.sh --no-pull` 或手动换回的命令，退出码 130/143/129。被打断时不自动换回镜像（换回本身要 `docker compose up -d`，在断开的会话里做一半更糟）。来不及收尾（`kill -9`、断电）时，下次运行发现 `:candidate-prev` 正是 `data/.update-state` 里记的“已检查”镜像，也先把它改成 `:previous` |

### 文档

- 运维手册的仅看门狗模式、面板横幅、`watchdog_only` 通知：改成上面的实际情况。
- 测试清单第 19 节第 4 步：去掉“先做这一步再做第 3 步”的办法（真的自动回退后 `lastAutoRollbackUtc` 已经记下，解除 HALTED 不清它，第 3 步照样会碰到时间窗口），只留 `SUPERVISOR_AUTO_ROLLBACK_WINDOW=3600` 并等待；第 9 步：最后一次的回退点是本步骤里通过检查的镜像，不是第 7 步的；新增第 15 步（`update.sh` 被打断）。
- `decisions.md`、`architecture.md`：安全模式只在 `SafeMode.FestivalAttend=false` 时把节日固定为跳过；`true` 时照常按配置和面板的临时策略；事件策略不受安全模式影响。
- `.env.example` 里 `update.sh` 的说明补上 `:candidate-prev`、`data/.update-state`、`compose_up_failed` 和被打断时的做法；README、README_CN、运维手册、上线清单、配置说明第 1 节同步。
- `architecture.md` 同步本轮 HostGuard 的事件字段（`restart_refused`、`screenChanged`、`restartAfterMinutes`）。

---

## 第四轮审查后的修正

以 2026-12-18 的提交为准。HostGuard 本体的改动是同一轮里另一部分做的，这里只列和 Supervisor、面板、部署有关的部分。

### HostGuard 本体（摘要，详见 `src/HostGuard/README.md` 和 [config-reference.md](config-reference.md) 第 2 节）

| 发现的问题 | 改成 |
|---|---|
| 仅看门狗模式下卡住时 L4 之后马上 L5，管理员来不及处理 | 新配置 `Recovery.WatchdogL4HoldMinutes`（默认 5，0–1440，0 = 以前的做法）：先在 L4 等这么久，情况变了就不重启 |
| 进入仅看门狗模式只写一条通用的 `error` 事件，Supervisor 没有专门的通知 | 另写一条 `watchdog_only` 事件（critical，`detail.reason`、`detail.missing`，每个游戏进程一次） |
| L5 请求了重启、重启一直没来（Supervisor 拒绝、HALTED、关了自动重启）时，恢复可能一直停在 L5（`HoldMaxMinutes=0` 时永远等） | 新配置 `Recovery.RestartWaitMaxMinutes`（默认 15，1–1440，不能关）：到时写 `escalate`（`hold_timeout`，`detail.outcome: restart_not_done`）和 `recovery_end`（`restart_not_done`），同一个进程不再请求 |
| 读不到游戏日期时，同一个游戏进程可能为“同一天”再请求一次重启，让 Supervisor 进入 HALTED | 同一个进程请求过一次就不再请求；只有两次日期都读得到、而且不是同一天（或不是同一个存档）才再请求 |
| 节日站位的事件 `action` 放在 `detail` 里，和别的 `autopilot_action` 不一样 | 顶层 `action: "festival_park"`，`detail.result: "ok"` |
| 房主在节日入口的等待框里时策略改成 `skip`，房主还是会进节日 | 马上退出等待框（`festival_leave_gate`，`reason: policy_skip`；过了关闭时间是 `festival_closed`） |

### Supervisor

| 发现的问题 | 改成 |
|---|---|
| 自动回退存档时不看软件变没变：更新镜像、模组或游戏以后存档读不出来，多半是新软件的问题，换回旧存档没用还丢进度 | 每次联机加载成功记下 `lastGoodLoad`（软件指纹：镜像构建 ID、`versions.env` 摘要、游戏、SMAPI、HostGuard、规则表版本、模组组合摘要；`lib/software.js`）。回退前比较，有变化就不回退（`software_changed`，HALTED 通知里列出变了的项），没有记录也不回退（`no_baseline`）。开关 `SUPERVISOR_AUTO_ROLLBACK_SOFTWARE_CHECK`（默认 `true`）。镜像构建时写 `/home/steam/image-build-id` |
| 加载到一半游戏崩溃，不算失败的加载；Supervisor 自己也重启时（容器重启）连记录都没有 | 算一次失败（`process_exited`，不算存档的问题，不由 Supervisor 重启）；“正在加载”记在 `state.json` 的 `coopLoadInProgress`，Supervisor 重启后发现上一个进程没加载完就没了，也算一次。Supervisor 自己的重启、`docker stop` 时游戏还活着都不算 |
| 仅看门狗模式没有通知，面板也看不出来 | 新通知 `watchdog_only`（critical，每个游戏进程一次，写原因和缺的项）；`/api/status` 顶层加 `watchdogOnly`、`degraded` |
| 自动回退的重启可能在 `auto_rollback` 通知发出去之前就停了游戏（默认模式下容器跟着退出，通知丢了） | `auto_rollback` 在登记恢复时、停游戏之前发；恢复和自动回退的重启停游戏前最多等 5 秒让通知发完；收到 SIGTERM 时最多等 4 秒把还在发的通知发完 |
| `update.sh` 分不清 HALTED 是更新前就有的还是新镜像带来的（只能比较时间） | `cli.js halt-info`；`smoke-check --halted-before <时间\|none>` |
| `update.sh` 不知道更新后 Supervisor 有没有自动回退存档 | `cli.js auto-rollbacks --since <时间>` |

### Web 面板

| 发现的问题 | 改成 |
|---|---|
| 仅看门狗模式时页面上看不出来 | `watchdogOnly` 为 `true` 时“房主状态”页顶上显示红色横幅，列出 `degraded` 里的项；`/api/hostguard/status` 顶层透传 `watchdogOnly`、`degraded`（Supervisor 没运行时从状态文件读） |
| 测试 `hostguard-server.test.js` 偶尔失败：3 MB 的请求体被 413 拒绝时，连接在客户端写完之前就关了（EPIPE/ECONNRESET） | 测试先等回答，连接在回答前断开且是 EPIPE/ECONNRESET 时也算拒绝成功 |

### 部署

| 发现的问题 | 改成 |
|---|---|
| `update.sh` 每次构建前都把现在的镜像覆盖成 `:previous`：上次用 `--no-rollback`（或检查没过就留下）的坏镜像会变成回退点，真正能用的旧镜像丢了 | 只有通过检查的镜像才能当回退点：构建前打 `:candidate-prev`（只在现在的镜像 ID 记在 `data/.update-state` 里时），新镜像通过检查后才改成 `:previous` 并记下新 ID；没通过就换回 `:candidate-prev`（没有就 `:previous`） |
| `docker compose up -d` 失败（比如新的 `stardew-init` 出错）时 `update.sh` 直接退出，服务器停着 | 按检查失败处理（`FAIL compose_up_failed`），换回镜像再 `up -d`；`--no-rollback` 时不换 |
| 没有 Supervisor 时的 UDP 检查用 `awk ... /proc/net/udp /proc/net/udp6`，没有 IPv6 时第二个文件不存在，awk 出错，检查永远不过 | `cat /proc/net/udp /proc/net/udp6 2>/dev/null \| awk ...` |
| 更新前就有的 HALTED 只能靠时间猜 | 步骤 4 之前记下（`halt-info`，容器没运行时读 `state.json`），传给 `smoke-check --halted-before` |
| 更新后 Supervisor 自动回退了存档，`update.sh` 什么也不说 | 检查结束后列出步骤 4 之后的自动回退（存档名、备份 id），提示原来的存档在 `pre-restore/` |
| 游戏（或 `crash-monitor.sh`）自己退出时，`run-as-steam.sh` 马上退出，Supervisor 和面板被直接杀掉（Supervisor 的最后一条通知发不出去） | 也给它们发 SIGTERM，最多等 5 秒再 SIGKILL，退出码照旧；运行期间每 2 秒记一次 steam 阶段的进程（游戏退出后它们已经不在 `runuser` 下面了） |
| `tests/test-new-features.sh` 的 `get_uptime_seconds` 测试偶尔失败：`bash -c '...StardewModdingAPI...'` 的命令行本身被 `pgrep -f` 找到 | 从 `status-reporter.sh` 取出原函数，放进脚本文件再运行 |

### 文档

- 去掉过时的“构建镜像前一定要先运行 `build.sh --data-only`，否则没有默认规则表”（`rules.json`、`messages.json` 已经在仓库的 `docker/mods/HostGuard/` 里）；保留“改了 `src/HostGuard/` 里的那两份后用 `build.sh --data-only` 同步”。上面“需要重点留意的风险”第 6 条划掉。
- `architecture.md`、`decisions.md` 的“规格里没做的”补上 §8.6 邮件（SMTP）通知（建议用 webhook 转邮件）和 §7.10、§9.1 安全模式下从面板临时进节日（只能用配置 `SafeMode.FestivalAttend`；HostGuard 在安全模式里不看临时策略），都写了原因。
- 约定（`architecture.md`）、配置说明、运维手册、Supervisor README、上线清单（`./update.sh` 那一条）、测试清单第二部分第 19 节（在游戏里要做的检查）、测试数字按这一轮改正；`CHANGELOG.md` 第三轮那句“No smoke test or automatic rollback.”标为已过时。运维手册 HALTED 一节“恢复备份（第 5 节）”改成第 6 节。

---

## 第三轮审查后的修正（`b713a81`）

### HostGuard 本体

| 发现的问题 | 改成 |
|---|---|
| 一个坏的命令文件（读不了、不是 JSON、缺 `id` 或 `type`、太大、处理时抛异常）会一直留在 `run/commands/` 里，后面的命令都排不上 | 坏文件移到 `run/commands/failed/`，写一条 `error` 事件（`detail.reason` 是 `too_large`、`unreadable`、`bad_json`、`missing_id_or_type` 或 `exception`），后面的命令照常处理；无效的 UTF-16 文本按 `bad_json` 算；`args` 里的文字读不了时结果是 `bad_args`，`result.reason` 是 `unreadable_text` |
| 同一个游戏进程里再到 L5 也会被当成“同一游戏日第二次重启”，误报 `restart_loop`（比如 Supervisor 拒绝了第一次请求） | `safe-mode.json` 里的 L5 记录带上游戏进程标识（`instance`），只有之前**另一个**游戏进程请求过 L5 才算 `restart_loop`；同一个进程再到 L5 不再请求重启（再请求会让 Supervisor 进 HALTED），写一条 `autopilot_action`，`detail.result` 是 `restart_already_requested`，恢复停在 L5 |
| 面板“强制执行恢复级别”选 L5 时，看不出到底有没有请求重启 | 结果里有 `restartRequested: true`；没请求时是错误 `restart_not_requested`，`result.reason` 说明原因（`already_requested_in_episode`、`already_requested`、`pending`、`restart_loop`） |
| 120 秒内的重启请求不分来源合并，投票刚请求过时 `!admin restart` 会被吞掉 | 按原因（`recovery_l5`、`chat_vote`、`chat_admin`）分别去重；管理员重启照样发出去 |
| 投票通过后聊天里说“服务器马上要重启”，但 Supervisor 可能拒绝（次数上限、冷却、HALTED） | 文案键 `restart_vote_passed` 改名 `restart_vote_requested`，文字改成“重启投票通过，已请求重启服务器。管理程序允许的话，服务器会重启，请做好准备。”；`restart_admin` 也改成“已请求” |
| L5 已经请求重启、Supervisor 重启前提醒玩家时，玩家离开会改变“进展”，恢复被当成“情况变了”提前结束 | L5 有重启在等时，只有房主状态变了才结束（或者等满 `Recovery.HoldMaxMinutes`） |
| 停住的恢复超时放下（`hold_timeout`）后，同样的卡住在一段时间内不开始新的恢复；这段时间里自动操作又放弃了（重试用完、没有安全选项、规则要求升级），这次放弃只报一次就被忘掉，房主一直卡着也没人知道 | 记下这次放弃，状态显示 `STUCK`；这段时间结束时房主还在同一个状态就马上开始新的一轮恢复，再通知管理员；自动操作的重试次数重新从零算 |
| 读不到在线玩家名单时按“没人在线”处理，有玩家的过夜结算可能被重启 | 读不到名单按“有玩家”处理（不会因为猜测而重启） |
| 聊天管理员命令只看 `ALLOW_IP_CONNECTIONS`；`.env` 设了 false 但游戏里的 IP 直连设置没改成功时，仍有人能冒用 ID | 两个都看：`ALLOW_IP_CONNECTIONS` 开着，**或者**游戏里实际的 IP 直连设置开着或读不到，都按“开着”处理；`.env` 是 false 但游戏里还开着或读不到时 SMAPI 日志里有警告。`ALLOW_IP_CONNECTIONS` 的值去掉所有空白再判断，和脚本一致 |
| 正常结束节日的尝试有时什么也没发生（比如中间房主打开了菜单），之后节日超时也不再强制结束，节日一直不结束 | 正常结束的尝试过了 60 秒节日还在，就允许超时强制结束；没有玩家时过了这 60 秒直接强制结束；每个节日最多强制结束一次 |
| 恢复梯子里自动操作返回“等待”时，日志按失败（警告）记录 | 记成 `info`，`detail.result` 是 `waiting` |

### Supervisor

| 发现的问题 | 改成 |
|---|---|
| 没装 HostGuard 时，季末备份按存档日期是 28 日判断，但过夜存档里已经是第二天的日期，结果把每季第 27 天结束的备份当成季末 | 按存档日期是 1 日判断（第 1 年春 1 日除外） |
| 异地备份失败时，rsync、rclone 自己的报错（里面有主机名、路径）原样进了通知 | 通知里只有退出码（`exit N`）和“详情见 Supervisor 日志”；日志里的报错把目标的用户名、主机名、路径各部分都写成 `***` |
| 备份做到一半被停止或崩溃时，`backups/hostguard/*/.tmp-*` 临时文件留着不删 | Supervisor 启动时删掉没在运行的进程留下的、或超过 1 小时的临时文件；停止时删掉自己正在写的 |

### 部署

| 发现的问题 | 改成 |
|---|---|
| root 阶段创建和 chown 的数据目录 steam 用户可写，路径中间的某一段换成符号链接就能让 root 改到别处 | `deploy-lib.sh` 新增 `puppy_path_is_literal`、`puppy_root_mkdir`、`puppy_root_chown_tree`：路径里任何一段是符号链接就跳过并警告；chown 不跟随符号链接（`-h`），有多个硬链接的文件不改；entrypoint 和 init 容器都用这几个函数 |
| root 阶段读面板写的 `runtime.env` 时会跟随符号链接 | 路径里有符号链接就不读（警告） |
| `/tmp/.X11-unix` 可能被事先放好一个符号链接或别人的目录 | root 阶段检查：是符号链接或文件就删掉，是别人的目录就挪开，然后建成 root 所有的 1777 目录；不能安全使用时跳过 Xorg。Xorg 日志写到 `/var/log`；init 容器不再准备这个目录（它的 `/tmp` 和主容器不是一个） |
| frpc、frps 加了 `DAC_READ_SEARCH` 才能读令牌；在 Docker 默认 seccomp 下它还放开 `open_by_handle_at`，能用来读宿主机上的文件 | 去掉 `DAC_READ_SEARCH`，不保留任何 capability（frps 只留 `NET_BIND_SERVICE`）。`set-token.sh` 把令牌写成 644、所在目录 700；`install-vps.sh` 把 VPS 上的令牌改成归 root（600）；frpc 读不了令牌时报错码 5“令牌文件存在但读不了”，**从旧版本升级要重跑 `set-token.sh`** |
| `update.sh` 默认 `docker pull` 上游镜像，拿不到本仓库的 HostGuard 和脚本；只 `docker compose up -d` 也不会重新构建 | `./update.sh` 改成 `git pull --ff-only`（`--no-pull` 跳过）、把 `data/saves` 备份到 `backups/saves-pre-update-*.tar.gz`、`docker compose build`、`docker compose up -d`、清理没有标签的旧镜像。带版本号的旧用法会退出（码 2）并提示先 `git checkout`。不做冒烟测试，也不会自动回滚 |
| 停止时 Supervisor 收不到信号，其他后台程序在游戏停下后被直接杀掉 | `run-as-steam.sh` 停止时把 SIGTERM 同时发给 Supervisor 和游戏；其他 steam 阶段的后台程序在游戏停下后收到 SIGTERM，5 秒后还在才强制结束。最坏情况一共 `GAME_STOP_GRACE` + 15 秒，`STOP_GRACE_PERIOD` 至少要这么长 |
| root 阶段从 `runtime.env` 读的白名单说明不清 | 白名单是 `USE_GPU`、`LOW_PERF_MODE`、`TARGET_FPS`、分辨率和刷新率、`LOW_PERF_*`、`GAME_STOP_GRACE`；`USE_GPU` 保留是因为面板会写它 |

### 文档

- README、README_CN 的 Docker Secrets 例子和快速开始说明：本仓库的镜像要在本地构建（`build: ./docker`，`puppy-stardew-server:local`），Docker Hub 上的上游镜像不含 HostGuard。
- 运维手册、配置说明、测试清单、上线清单按上面的改动改正；`architecture.md` 和 `decisions.md` 补了“规格里没做的”（§8.3 的 HALTED、§8.4 自动回滚、§8.5 备份脚本、§13 冒烟测试和回滚、节日 `warpLeadMinutes`/`parkTile`、BotClient、截图、tier 1 等）。

---

## 补上规格里漏掉的项（Supervisor 和脚本）

规格里有、之前没做或做法不同的几项（`decisions.md` 最后一节的表），这次补上了 Supervisor 和部署脚本这一边。

| 规格 | 以前 | 现在 |
|---|---|---|
| §8.3 联机加载失败 | 游戏启动 10 分钟还没进入联机，只发一次 `coop_load_failed`，不重启 | 新的 `docker/supervisor/lib/coopload.js`：HostGuard 自己加载存档却没成功（`autoload` 放弃、超时、`RUNNING` 但 UDP 24642 一分钟没在监听）时，重启游戏再试（原因 `coop_load`），最多 `SUPERVISOR_COOP_LOAD_RETRIES` 次（默认 2，0 = 以前的只通知）；还不行就发 `coop_load_failed`（写明已进入 HALTED 和怎么解除）并进入 HALTED（`coop_load_failed`）。成功一次计数清零，计数存在 `state.json`。UDP 端口从 `/proc/net/udp`、`/proc/net/udp6` 读（`lib/udp.js`），`/api/status` 有 `udpListening`，指标有 `supervisor_game_udp_listening`；`SUPERVISOR_COOP_UDP_CHECK=false` 或 `ALLOW_IP_CONNECTIONS=false` 时不看端口。HostGuard 没有自己开始加载（没有存档、`HOSTGUARD_AUTOLOAD=false`、有人在 VNC 里）时照旧只通知 |
| §8.4 自动回退存档 | 没做 | `SUPERVISOR_AUTO_ROLLBACK`（默认 false）、`SUPERVISOR_AUTO_ROLLBACK_WINDOW`（默认 86400 秒）。重试完还失败、每次都是同一个存档加载出错时，换回这个存档最新的、检查过的、和坏存档不一样的每日或季末备份（当前存档先备份到 `pre-restore/`），重启一次，发 `auto_rollback`（critical）。换回的也失败、或者恢复没做成，就 HALTED。上次回退的时间存在 `state.json` |
| §13 IPC `schemaVersion` | Supervisor 不看 | 只认 `1`。缺少、不是数字、不支持时写一次日志（中英文）、发一次 `ipc_schema_mismatch`（warn），当作没有 HostGuard，不写命令文件（API 回 409）；对上以后自动恢复。面板直接读文件时也检查，页面顶部有提示。指标 `supervisor_ipc_schema_ok` |
| §8.5 `backup.sh` | 上游原样，只在主机上打包 `data/saves` | 容器在运行、Supervisor 开着时转调 `cli.js backup-now`（`data/backups/hostguard/manual/`）；否则或 `--legacy` 时和以前一样 |
| §13 `update.sh` 冒烟测试和回滚 | 没有 | 构建前把镜像另打标签 `:previous`；启动后最多等 `UPDATE_SMOKE_TIMEOUT` 秒（默认 600）用新的 `cli.js smoke-check` 检查（没开 Supervisor 时看游戏进程和 UDP 端口）；不通过就换回 `:previous` 再启动，中英文说明只退回了镜像、git 代码没退回，并打印退回代码的命令，退出码 1。`--no-smoke`、`--no-rollback`。更新前就是 HALTED 的不退回。通过以后才清理旧镜像 |
| `quick-start.sh`、`quick-start-zh.sh` | `docker compose pull`（镜像名是 `:local`，拉不到） | `docker compose up -d --build` |
| §7.7、§14.1 节日提前入场、站位 | 没做 | HostGuard 新增 `Festival.WarpLeadMinutes`（默认 0）、`Festival.ParkTile`（默认 `null`）、`Festival.ParkTileByFestival`（默认 `{}`），默认都保持第一批的做法。打开后：有玩家在线时节日一开放房主就进场；进场后把房主放到指定的格子一次。没在游戏里验证过 |
| §13 启动兼容自检、“只看门狗”模式 | 只检查聊天钩子和自身用到的反射 | 启动时逐个检查用到的游戏成员和反射点，缺了就关掉对应功能并写日志；关键成员缺失、自检出错或加载存档后关键读取连续失败时进入“只看门狗”模式（状态文件 `watchdogOnly: true`）：不做自动操作，卡住时从 L4 通知开始、再请求重启 |

另外：

- 面板“房主状态”页：监督进程一栏多了“联机加载”和“UDP 24642”两行；IPC 版本不对、联机加载失败过、刚自动回退过时，顶部有提示；HALTED 原因 `coop_load_failed`、重启原因 `coop_load` 有中英文说明。
- 新的环境变量都放进了 `docker-compose.yml` 和 `.env.example`（`UPDATE_SMOKE_*` 只在 `.env.example`，由主机上的 `update.sh` 读）。
- 测试：`docker/supervisor/test/coopload.test.js`（UDP 端口表样例、重试到 HALTED、解除、超时、自动回退整个流程、回退条件、IPC 版本、`smoke-check`），面板的 API 和页面测试，`tests/test-deploy.sh` 用假的 `docker`、`git` 测 `update.sh` 和 `backup.sh`。

没在真实游戏里验证过的：HostGuard 加载存档失败时是写 `failed` 还是只能等到 `timeout`（`SaveGame.Load` 不一定马上抛异常，两种都算加载失败）；关了 IP 直连时游戏是不是真的不开 UDP 24642（所以这时不看端口）。

---

## 第一批（v2 之前）的改动

### 新增

| 路径 | 作用 |
|---|---|
| `src/HostGuard/` | 模组源码（C#，net6.0，SMAPI 4.x）。`build.sh` 编译并复制到 `docker/mods/HostGuard/`。 |
| `src/HostGuard/AutoLoad/CoopAutoLoader.cs` | 标题画面自动以联机模式加载存档；选存档顺序：`SAVE_NAME` → `config.SaveName` → 面板选的 `Saves/.selected_save` → 最近保存的。最多试 3 次，每次 120 秒超时。加载后 10 秒检查联机服务和 UDP 24642。 |
| `src/HostGuard/Festivals/FestivalHandler.cs` | 节日处理（8 个节日），中文倒计时提示，超时兜底。 |
| `src/HostGuard/Events/EventSkipper.cs` | 跳过非节日、非婚礼的过场，关闭对话框。 |
| `src/HostGuard/Events/WeddingHandler.cs` | 婚礼“等待其他玩家”步骤由房主配合完成，20 秒兜底。 |
| `src/HostGuard/Util/*` | 在线人数、节日日期、带语言标记的聊天消息。 |
| `docker/mods/HostGuard/` | 预装位置（DLL 需要在装了游戏的电脑上编译后放进来）。 |
| `docker/scripts/hostguard-setup.sh` | 启动时安装 HostGuard，并处理和 ServerAutoLoad、Always On Server 的冲突。 |
| `docker/scripts/game-version-check.sh` | 启动时读取游戏 build 号，写入 `data/logs/game-build.txt`，不一致时报警。 |
| `THIRD_PARTY_NOTICES.md` | JunimoServer 的 MIT 许可全文和改编文件对照表。 |

### 修改

| 路径 | 改了什么 |
|---|---|
| `docker/scripts/entrypoint.sh` | 加了“Step 2.5 版本检查”和“Step 4.6 HostGuard”。 |
| `docker/Dockerfile` | 把新脚本加进 COPY 列表。 |
| `docker-compose.yml` | 新环境变量 `HOSTGUARD_*`、`GAME_BUILD_PIN`、`GAME_BUILD_STRICT`；面板端口改成 `${PANEL_BIND_HOST:-0.0.0.0}:18642`（默认行为不变）。 |
| `.env.example` | 上述变量的说明。 |
| `.gitignore` | 放行 `docs/hostguard/` 和 HostGuard 的项目文件。 |
| `tests/test-new-features.sh` | 新增测试（安装、冲突处理、版本锁定、配置开关）。 |
| `docker/scripts/event-handler.sh` | 启动后先补查一次 SMAPI 日志，HostGuard 加载太快时也能按 F9。 |
| `docker/scripts/log-monitor.sh` | 模组名单里加了 HostGuard。 |
| `docker/web-panel/api/mods.js`、`status.js` | 以点开头的文件夹（被停用的模组）不显示、不计数、不能删除。 |
| `README.md`、`README_CN.md` | Always On Server 的许可证从 GPL-3.0 改正为 Unlicense，加了 HostGuard 的说明。 |
| `KNOWN_ISSUES.md` | 两条老问题加了“HostGuard 已处理，待实测”的说明。 |
| `CHANGELOG.md` | Unreleased 下记了改动。 |

### v2 审查后的修正

- 自动加载只在标题画面没有打开任何子菜单时进行；只对自己发起的加载补启动联机服务；缺存档的警告只出一次；联机服务补启动改为直接调用 `Game1.Multiplayer.StartServer()`。
- 节日：每天开始、回到标题、加载存档时重置节日状态；进节日传送 30 秒没完成会重试；节日期间把节日标为不可跳过（AutoHideHost 会跳过所有可跳过的事件）。
- 只在“房主 + 联机服务器”时自动操作（`Game1.IsServer`），单机存档不受影响。
- 启动脚本：`config.json` 里的开关真的起作用（`HOSTGUARD_*` 默认留空）；没有 DLL 时把不完整的文件夹移开；Always On Server 配置读写失败时给警告；还原标记只在还原成功后删除。

---

## 和现有预装模组怎么共存

| 模组 | HostGuard 启用后 | 原因 |
|---|---|---|
| ServerAutoLoad | 移到 `Mods/.ServerAutoLoad.disabled` | 两个都在标题画面加载存档会冲突。`HOSTGUARD_AUTOLOAD=false` 或 `HOSTGUARD_ENABLED=false` 时还原 |
| Always On Server | `festivalsOn` 改为 `false`，其他功能照旧 | 避免两边同时处理节日。只有当初是 HostGuard 改的才会改回去 |
| AutoHideHost | 默认随 HostGuard 启用自动移到 `Mods/.AutoHideHost.disabled`，停用 HostGuard 时还原；设 `DISABLE_AUTOHIDEHOST=false` 可强制保留 | 避免旧版 AutoHideHost 抢关节日对话框、60 秒守护窗口拦截回床传送及误点 ReadyCheckDialog；睡觉与出货已由 HostGuard 接管 |
| SkillLevelGuard | 不动 | 无关 |
| event-handler.sh（按 F9） | 启动时补查日志 | HostGuard 在存档加载后输出 `SAVE LOADED SUCCESSFULLY` |

任何一次切换模组组合前，先把所有存档打包到 `data/backups/modstack/`（失败就不切换）。

## 需要重点留意的风险

1. **HostGuard.dll 还没在有游戏的机器上正式编译过**。桩编译检查通过只说明代码在“假设的游戏接口”下能编译；`tests/HostGuard.Stubs/README.md` 列了没核对过的游戏成员，任何一个写错，`build.sh` 都会报错。第一次编译的报错请整段发回来。
2. **所有和游戏有关的行为都没在游戏里跑过**：自动驾驶、恢复梯子、聊天命令、测试命令、升级菜单能不能替房主选职业、信件关掉后附带物品会不会丢。[testing.md](testing.md) 第二部分是要在游戏里做的检查。
3. **AutoHideHost 和 HostGuard 都会关对话框、移动房主**：一般没坏处，测试时看日志里有没有反复的操作。节日中 AutoHideHost 把房主传走会出问题，测试步骤里有专门一项。
4. **有几种卡住不会自动重启，只通知等人**：同一游戏日第二次需要 L5、节日里卡住、有玩家在线的过夜结算卡住。这时只收到“卡住”通知（L4 或严重级别），不会进入 HALTED。要有人能及时看到通知（先把通知配好）。
5. **心跳超时 60 秒**比规格的 10 秒长：游戏线程真卡死时，玩家要多等最多约 1 分钟（加载、过夜时 2 分钟）才会重启。
6. ~~镜像里要先放好 `rules.json`、`messages.json`~~（第四轮：这两个文件已经在仓库的 `docker/mods/HostGuard/` 里，这条不再是风险。改了 `src/HostGuard/` 里的那两份后，用 `build.sh --data-only` 同步过去）。
7. **空闲冻结默认关闭**，打开前看 [decisions.md](decisions.md) 里的风险和要量的东西。
8. **面板只有一个管理员密码**，登录了就能重启、恢复备份。面板端口不要对外开放。
9. **节日倒计时默认 300 秒**，比 Always On Server 的 60 秒长；玩家可以用 `!event` 跳过。
10. **夏威夷宴会**：照搬 JunimoServer 的做法，服务器会往汤里放一个铱星级杨桃。
11. **服务器和所有玩家必须是同一个游戏版本**。服务器不会自己更新；Steam 客户端会被自动更新，官方出新版本时要按 [runbook.md](runbook.md) 第 7 节一起升级。
12. **`PANEL_BIND_HOST` 填 IPv6 地址时要加方括号**，比如 `[::1]`。
13. **默认 `ENABLE_CRASH_RESTART=false` 时，Supervisor 每次重启游戏都是整个容器重启**（面板、Supervisor、中继都断一下）。开着 Supervisor 时建议设 `true`。
14. **`Chat.Admins` 以前写的名字升级后不再生效**：要换成玩家 ID（让管理员在聊天里打 `!whoami`）。
15. **第一轮审查的几项修正只在离线测试里验证过**：`docker stop` 的信号转发（`run-as-steam.sh`）、季末判断（`DayEnding`）、“新的游戏进程才进安全模式”、更新后 SMAPI 检查（Linux 上 SMAPI 4 会不会替换 `StardewValley` 启动程序没有核实）。都要在 [testing.md](testing.md) 第二部分里实际看一遍。
16. **第三轮审查的修正也只在离线测试里验证过**：节日 60 秒强制结束、游戏里 IP 直连设置的读取、`restart_already_requested`、停止时 Supervisor 和后台程序的收尾、root 阶段的符号链接检查、`/tmp/.X11-unix` 检查。[testing.md](testing.md) 第二部分有对应的检查项。
17. **升级本项目必须重新构建镜像**：用 `./update.sh` 或 `docker compose up -d --build`；只 `docker compose up -d` 还是旧镜像。用中继的要重跑一次 `docker/relay/set-token.sh`（令牌文件权限改成 644）。
18. **默认配置下聊天管理员命令是关着的**（IP 直连默认开着），管理员用网页面板，面板打不开时用命令文件（[runbook.md](runbook.md) 第 13 节）。
19. **第四到第八轮审查的修正也只在离线测试里验证过**：联机加载失败重试和自动回滚（默认关）、`update.sh` 的检查和换回镜像、被打断后的处理、停服时先通知游戏再收尾（`/run/puppy-stardew/stop-requested` 标记）、仅看门狗模式、卡住时玩家进出不再反复报警、过夜结算里准备人数涨了重新计时（游戏里过夜结算时准备人数会不会涨没核实）。[testing.md](testing.md) 第 19 节是对应的游戏内检查。

## 和 JunimoServer 文件的对应

| HostGuard | JunimoServer（提交 4e4e4eb） | 改动 |
|---|---|---|
| `AutoLoad/CoopAutoLoader.cs` | `Services/GameLoader/GameLoaderService.cs`、`Services/GameManager/GameManagerService.cs` | 存档选择改成 Puppy 的规则；加了重试次数、超时、联机服务补启动和端口检查；中文日志。 |
| `Festivals/FestivalHandler.cs` | `Services/AlwaysOnServer/AlwaysOnFestivals.cs` | 提示文字可选中文；配置来自 HostGuard；`!event` 由完整版的聊天命令提供。 |
| `Events/EventSkipper.cs` | `Services/AlwaysOnServer/AlwaysOn.cs`（对话框、过场部分） | 独立成类，加开关和日志限流。 |
| `Events/WeddingHandler.cs` | `Services/AlwaysOnServer/AlwaysOn.cs`（婚礼部分）、`JunimoServer.Shared/WeddingEvent.cs` | 去掉婚礼后把房主传回农场（交给 AutoHideHost）。 |
| `Util/OnlineFarmers.cs` | `Util/OnlineFarmers.cs` | 只改命名空间。 |
| `Util/FestivalDates.cs` | `Util/SDateHelper.cs`、`Util/SDateExtensions.cs` | 合并，只留节日判断。 |
| `Util/Chat.cs` | `Util/ChatLanguageDetector.cs`、`Util/ModHelperExtensions.cs` | 合并成一个工具类。 |

每个改编文件开头都写了来源、上游提交和版权行，**提交时请保留这些文件头和 `THIRD_PARTY_NOTICES.md`**。JunimoServer 仓库里的 `decompiled/` 目录没有用到。

## 第七轮审查后的修正

在 `3009dfc` 之上。

| 发现的问题 | 改成 |
|---|---|
| 在 L5 发现这个游戏进程早先请求过、重启没有发生（`restart_already_requested`）时，玩家上线下线、准备人数变化会结束等待；`restart_not_done` 之后隔开的时间也看这些变化，玩家进进出出时 2 小时里有 53 次 L4 `escalate`、108 条聊天提示 | L5 上没有重启在等的等待都只看房主状态和画面；在 L5 没等到重启就结束（`restart_not_done` 等）之后隔开的时间也一样；`restart_already_requested` 那一轮 L4 的聊天提示同一个进程、同一个存档、同一个游戏日只说一次（HostGuard 本体） |
| 有玩家在线的过夜结算停在 L4 时不看准备人数，玩家慢慢准备好也会在 30 分钟后误报 `hold_timeout` | 准备好的人数超过这次等待里见过的最多人数时，`Recovery.HoldMaxMinutes` 重新算；玩家进出不算（HostGuard 本体） |
| 文档说 `restart_already_requested` 等 `Recovery.HoldMaxMinutes`、以 `hold_timeout` 结束 | 改成 `Recovery.RestartWaitMaxMinutes`、`restart_not_done`（runbook、decisions）；`Recovery.HoldMaxMinutes` 的代码注释也按 config-reference 第 2 节改了 |

### 部署（第七轮）

| 发现的问题 | 改成 |
|---|---|
| 停止标记目录 `/run/puppy-stardew` 只检查是不是 root 自己的，不看权限；在那里挂一个别人也能写的目录（compose 的 tmpfs 默认 1777）时，steam 用户能在标记的位置放一个符号链接（root 停止时顺着它写，改掉别的文件）或管道文件（root 写的时候卡住，游戏收不到停止信号） | `run-as-steam.sh` 启动时（steam 阶段开始之前）发现组或其他用户能写，就 `chmod go-w`；去不掉就不用标记（写日志）。停止时只在标记的位置什么都没有时才写（noclobber），否则写一行日志、不写标记，照样马上给游戏发信号（第八轮更正：真正让 steam 用户放不进符号链接或管道文件的是启动时保证的目录权限；写之前的检查和 noclobber 只防 root 自己留下的东西，bash 的 noclobber 会跟着指向非普通文件（比如设备）的已有符号链接写、会打开管道文件） |
| “停止标记在游戏收到 SIGTERM 之前写下”的测试在先后顺序反过来时也能通过（游戏的 trap 要等当前的 `sleep` 结束才运行） | 新增测试用的 `ras-trace marker-written`，检查它在 `game-signalled` 之前；再检查 `ras_stop` 里写标记的语句在第一个 `kill` 之前。两种调换顺序的改法都会让测试失败 |
| runbook 和第六轮“部署”那一行说没有 Supervisor 时不理停止信号的游戏在 `GAME_STOP_GRACE` 秒后被强制结束；这只在 `ENABLE_CRASH_RESTART=true`（`crash-monitor.sh`）时对 | 写明默认（`false`）时由 `run-as-steam.sh` 在 `GAME_STOP_GRACE` + 10 秒后结束 |
| testing.md 第 19 节第 16 步要在容器里 `ls -l /run/puppy-stardew/`，但这时容器已经停了，下次启动标记又被删掉，做不到 | 改成在 `stop` 和 `up -d` 之间用 `docker diff` / `docker cp` 看；并写明 Supervisor 的“容器正在停止……”只在游戏比 Supervisor 先退出时才有 |

## 第八轮审查后的修正

在 `efc626a` 之上。没有新的配置项，文件格式和命令都不变。

| 发现的问题 | 改成 |
|---|---|
| 第七轮“准备人数创新高时 `Recovery.HoldMaxMinutes` 重新算”是靠改这次等待的开始时间做的；仅看门狗模式下 L4 的 `WatchdogL4HoldMinutes` 等待也从这个时间算。有玩家在线的过夜结算停在 L4、准备人数涨过一次、然后玩家都走了（限制解除）时，重启会比应有的晚，最多晚 `WatchdogL4HoldMinutes` | 另记一个只给 `HoldMaxMinutes` / `RestartWaitMaxMinutes` 用的计时起点，准备人数创新高时只改它；这次等待的开始时间不变。新增测试 `ReviewRound8Tests`：审查者的场景里，以前限制解除后约 240 秒才请求重启，现在马上请求（HostGuard 本体） |
| 过夜结算时在线的玩家大概都已经准备好了，准备人数可能根本不会再涨，第七轮这条规则在真实游戏里可能用不上；第七轮的测试用的是真实游戏大概不会出现的快照 | 规则留着（没有坏处）。代码注释、architecture.md 恢复那一段、config-reference 第 2 节 `HoldMaxMinutes` 那一行写明没有在游戏里验证过，过夜结算等满 `HoldMaxMinutes` 还卡着照样按 `hold_timeout` 报告；testing.md 第 19 节加第 18 步在游戏里看；第七轮的测试改名为 `SyntheticReadyRiseInDayTransitionRestartsHoldTimer`，注释写明用的是编出来的快照 |
| architecture.md、config-reference 第 2 节、HostGuard README 说 `restart_already_requested` 的等待只在房主状态或画面变了时提前结束；早先那次请求不到 120 秒时，这次算合并进了那次请求（`RestartPending`），只有房主状态变了才结束 | 三处都补上这个例外；config-reference `HoldMaxMinutes` 那一行原来只写了 `restart_not_done` 之后隔开的时间只看房主状态和画面，补上在 L5 以 `hold_timeout` 结束的情况（和 architecture.md 一致） |
| `run-as-steam.sh` 的注释、architecture.md、第七轮部署那一行（本文件和 CHANGELOG）说 noclobber 能挡住检查之后、写之前才出现的符号链接或管道文件；bash 的 noclobber 只在文件不存在时用 O_EXCL，已有的符号链接会被跟着写、管道文件会被打开 | 改成：让 steam 用户放不进东西的是启动时检查并保证的目录权限（归 root，组和其他用户不能写）；写之前的检查和 noclobber 只防 root 自己留下的东西。代码没改（目录权限已经堵住了，没找到真正的漏洞） |
| testing.md 第 19 节第 16 步的 `tar -xO` 没有指定从标准输入读 | 改成 `tar -xOf -` |

## 实跑后的修正

在 `1d85e02` 之上。第一次在真实的 Docker 容器里跑（用一个假的游戏进程代替游戏）时发现的问题。

| 发现的问题 | 改成 |
|---|---|
| 装了 `Mods/HostGuard/HostGuard.dll`（所以 `hostguard-setup.sh` 停用了 ServerAutoLoad、关了 Always On Server 的节日处理），但 HostGuard 从来没有为当前游戏进程写过 `run/hostguard-state.json`（模组在 SMAPI 里没加载成功，比如第一次编译坏了、缺依赖；或者游戏在第一帧之前就卡住）时，Supervisor 一直停在 `WAIT_TITLE`（没有心跳就不判卡死），不发任何通知，存档也永远不会被加载。实跑时 12 分钟以上日志里只有“状态 INIT → WAIT_TITLE”，`smoke-check` 一直是 `WAIT state=WAIT_TITLE` | 新环境变量 `SUPERVISOR_HOSTGUARD_FIRST_HEARTBEAT_SEC`（默认 300，0 = 关，60–3600）。游戏进程启动这么多秒后（按 `/proc` 里的进程启动时间算，Supervisor 自己重启不会重新计时）还没有心跳、DLL 在：写错误日志，发一次 `hostguard_no_heartbeat`（critical，每个游戏进程一次；写分钟数、存档不会自己加载、SMAPI 日志 `data/saves/ErrorLogs/SMAPI-latest.txt`、换回原来做法的办法 `HOSTGUARD_ENABLED=false` + `docker compose up -d`）。只通知，不重启，免得模组加载不了时一直重启。`/api/status` 的 `supervisor.hostguardNoHeartbeat`（`{sinceUtc,seconds,pid,detectedUtc,limitSeconds}` 或 `null`），面板“房主状态”页的红色横幅，指标 `supervisor_hostguard_heartbeat_seen`、`supervisor_hostguard_no_heartbeat`。`cli.js smoke-check` 这时回 `FAIL hostguard_no_heartbeat`（合乎原来的约定：`FAIL` 就是“这次启动坏了”，`update.sh` 对 `FAIL` 和等满还是 `WAIT` 的处理一样，都是换回旧镜像，只是不用等满 `UPDATE_SMOKE_TIMEOUT`）。不算的情况：没有 DLL（没装，或被停用改名为 `Mods/.HostGuard.disabled`）、状态文件版本不支持（HostGuard 在写文件，由 `ipc_schema_mismatch` 报告）、正在重启、游戏被冻结（冻结的前提是收到过心跳）、正在 `docker stop`。来了第一次心跳就清掉并写日志；新的游戏进程重新计时，到时间再发一次。新增测试 `docker/supervisor/test/live1.test.js` 和面板的两项测试 |
| 审查：`Mods/HostGuard/config.json` 里 `Ipc.Enabled=false` 时 HostGuard 本来就不写状态文件（`HostGuardEngine` 只在开着时写），上面这条照样报警 | Supervisor 像读 `AutoLoad` 一样读这个 config.json 里的 `Ipc.Enabled`（没有、读不出来或不是 true/false 时按 `true`），每个游戏进程在要报警时读一次；是 `false` 就不报警，每个游戏进程写一条普通日志说不检查。测试：`live1.test.js` |
| 审查：`update.sh` 遇到第一个 `FAIL` 就停，`FAIL hostguard_no_heartbeat`（默认 300 秒）会把第一次启动慢、但在 `UPDATE_SMOKE_TIMEOUT`（默认 600 秒）内本来能通过的镜像换回去 | `update.sh` 把 `FAIL hostguard_no_heartbeat` 当 `WAIT`：接着问，到时间还是它才算失败，并作为最后结果显示；别的 `FAIL` 不变。测试：`tests/test-deploy.sh` 用假的 docker 先回两次这个结果再回 `OK`（通过，不换回）、一直回这个结果（问了不止一次，最后结果是它，换回）、普通 `FAIL` 只问一次 |
| 审查：面板横幅 `hg.bannerNoHeartbeat` 总说 ServerAutoLoad 停用、存档不会加载；`HOSTGUARD_AUTOLOAD=false` 时 ServerAutoLoad 照常开着 | 横幅按 `/api/status` 里的 `supervisor.hostguardAutoLoad` 选文字：`false` 时不写这句，其他情况写（面板接口本来就原样带着 `supervisor`，不用改）。测试：`hostguard-ui.test.js` |
| 审查：通知、日志、横幅说存档“不会”加载；如果只是 HostGuard.Core 没启动（`ModEntry.cs` 里 HostGuard.Core 启动失败的两处），第一批的 `CoopAutoLoader` 还可能把存档加载上 | 改成“存档多半不会自己加载”，并写明可能的原因是 HostGuard 或 HostGuard.Core 没有启动成功（看 SMAPI 日志）。中英文的通知（`lib/messages.js`）、错误日志和面板横幅都改了。测试：`live1.test.js`、`hostguard-ui.test.js` |
| 审查：状态文件版本不支持时一律不报警，没看 pid；以前的游戏进程留下的、版本不支持的旧文件会让新进程的报警一直不出来 | `schemaMismatch` 记下写这个文件的 pid；只有这个 pid 就是当前游戏进程时才不报警（文件里没有 pid 时也报警）。测试：`live1.test.js` |
