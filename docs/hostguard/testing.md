# 测试步骤

分两部分：

- **第一部分：不需要游戏的测试**。已全部跑过并通过。
- **第 1.5 / 1.6 部分：Docker 实跑与真游戏 1.6.15 实机验证（2026-12-25）**。`HostGuard.dll` / `HostGuard.Core.dll` 已针对真实 **Stardew Valley 1.6.15 + SMAPI 4.5.2** 正式编译通过（0 警告 0 错误），并完成了免 VNC 重启自动联机、UDP 24642 监听、实时备份及 **18/18 项 T1 实机 E2E 场景**（含全部 8 个主节日 + 4 个 1.6 被动节日）。
- **第二部分：真人多端联机与破坏性验收（T2）**。涉及真人客户端同时连入（PC/手机跨端联机、真人入场参加节日与 `!event`、婚礼、聊天 `!admin`、故障注入等）的操作清单，供开服前按需核验。

日志位置：

- 容器启动日志：`docker logs -f puppy-stardew`
- 游戏日志（SMAPI）：`data/saves/ErrorLogs/SMAPI-latest.txt`，或面板的日志页
- HostGuard 事件：`data/logs/hostguard/events.jsonl`，或面板“房主状态”页的“最近事件”
- Supervisor：`data/logs/supervisor/console.log`

---

## 第一部分：不需要游戏的测试

全部在仓库根目录运行。最近一次结果（以 2026-12-18 的提交为准，`hostguard-full` 分支，第八轮审查修正之后，表里每一行都重新跑过；实跑后的修正（2026-12-21）之后重新跑了 Supervisor、Web 面板、启动脚本、部署脚本和 e2e 离线部分，见各行）：

| 测试 | 命令 | 结果 |
|---|---|---|
| HostGuard.Core 单元测试 | `cd tests/HostGuard.Core.Tests && dotnet run -c Release` | 176 项通过，0 失败 |
| 模组桩编译检查 | `bash tests/HostGuard.Stubs/stub-build.sh` | 0 警告 0 错误，`STUB BUILD OK` |
| Supervisor | `cd docker/supervisor && node test/run.js` | 171 项通过（Node 22 和 Node 12.22.12 各跑一遍；实跑后的修正新增 `live1.test.js` 16 项，其中 4 项是审查后补的） |
| Web 面板 | `cd docker/web-panel && node test/run.js` | 85 项通过（实跑后的修正新增 3 项，其中 1 项是审查后补的；Node 22 和 Node 12.22.12 各跑一遍；第八轮时 82 项各连跑 3 遍） |
| 启动脚本（第一批功能） | `bash tests/test-new-features.sh` | 108 项全部通过（第八轮，连跑 3 遍）。实跑后的修正之后在开发机上跑是 107 项通过、1 项失败：`get_uptime_seconds should return 0`，因为这台机器上正好有一个别的程序留下的、命令行里带 `StardewModdingAPI` 的进程（`pgrep -f` 找到了它）；这次没有改 `status-reporter.sh`，和本次修改无关 |
| 部署脚本 | `bash tests/test-deploy.sh` | 525 项全部通过（审查后新增 3 项：`update.sh` 把 `FAIL hostguard_no_heartbeat` 当 `WAIT` 等到最后、普通 `FAIL` 只问一次；含没有 Supervisor 时停止容器的先后顺序、停止标记（第七轮：先写标记再发信号的顺序、别人能写的标记目录、标记位置上的符号链接和管道文件）、`update.sh` 构建完成后才被打断、run-as-steam 一次 ps 扫描且只记活着的进程、 `docker stop` 转发、游戏这一层自己退出后停后台程序、快照保留和校验、升级后 SMAPI 修复、root 阶段加固、`update.sh` 重新构建、只用通过检查的镜像回退、`up -d` 失败回退；以 root 运行时才会跑真正的 `runuser` 和 chown 检查，否则这几项显示 SKIP） |
| 中继 | `bash tests/test-relay.sh` | 113 项全部通过 |
| e2e 测试台的离线部分 | `python3 -m pytest tests/e2e -q` | 104 通过，1 跳过（要连真服务器的冒烟测试） |
| e2e 场景文件校验 | `python3 tests/e2e/run.py --dry-run` | 返回 0（53 个场景文件都合格） |
| 场景清单是否最新 | `python3 tools/enumerate_scenarios.py --check` | “检查通过”；其中 28 个场景标为低或中把握，`save_write_kill` 标为没跑过 |

Supervisor 和面板必须兼容 Node 12（镜像里 Ubuntu 22.04 自带的版本）。有 Node 12 时这样跑：`/path/to/node-v12/bin/node test/run.js`。

**这些测试能说明什么**：核心逻辑（状态判断、恢复梯子、规则表、指纹、安全模式、命令、聊天命令）、Supervisor（心跳、重启、HALTED、备份、恢复、通知、冻结）、面板接口和页面、部署脚本，都按约定工作；模组代码在“假设的游戏接口”下能编译。

**不能说明什么**：游戏接口的名字和签名对不对（见 `tests/HostGuard.Stubs/README.md` 的“没确认的成员”），以及在游戏里实际表现对不对。这些要靠第二部分。

---

## 1.5 在 Docker 里实跑过的（2026-12-21，没有游戏）

在一台云电脑上用 Docker 29 真的构建、启动过，游戏本体用一个“替身”脚本代替（不是游戏文件：它只写一行 SMAPI 日志、可选地在 UDP 24642 上回包、收到 TERM 就退出）。那台电脑的网络拦了 Steam 和 Alpine 的下载地址，所以测试时 steamcmd 用了替身、Manager 容器用了替身镜像（Manager 是上游原样，没改过）；其他都是仓库里的原样。结果：

- 镜像能构建（apt、SMAPI 安装包、面板 `npm ci`、文件权限）；`stardew-init` 正常结束；root 阶段正常。
- 没填 Steam 账号、也没有游戏时：按预期停在“首次下载游戏需要 STEAM_USERNAME”，容器按 `restart` 策略反复重试。
- 有“替身游戏”时：Xvfb、VNC、面板（首次设密码、登录、房主状态页拿到 Supervisor 状态）、Supervisor（本机 API 要令牌）、指标 9090、`./backup.sh`（没有存档时退出码 1，有存档时生成 `backups/hostguard/manual/*.tar.gz`）都正常。
- `docker stop`：约 1.6 秒，先给游戏发 TERM，停止标记 `/run/puppy-stardew/stop-requested` 写了（`docker diff` 能看到），Supervisor 正常退出。
- 游戏自己退出：整个容器退出、由 Docker 重启；`ENABLE_CRASH_RESTART=true` 时游戏被 `kill -9` 后 10 秒内在容器里重启。
- 中继：本机起一个 frps（替代 VPS）和 frpc，UDP 包从 frps 的 24642 进来、经 frpc 到容器、回包成功；`smoke-check` 返回 `OK game_and_udp`。
- `./update.sh --no-pull` 跑了两次：第一次检查通过（`OK game_and_udp`）；第二次故意让检查失败，脚本自动把镜像换回上一次通过检查的那个，服务器继续运行。
- 放进 `HostGuard.dll` 后：启动脚本切换模组组合（停用 ServerAutoLoad 和 Always On Server 的节日处理），切换前自动备份了存档。
- 这次实跑发现了一个问题并已修好：装了 HostGuard 但它没有上报状态（没加载起来）时，Supervisor 以前一直等、不通知。现在超过 `SUPERVISOR_HOSTGUARD_FIRST_HEARTBEAT_SEC`（默认 300 秒）就发严重级别通知 `hostguard_no_heartbeat`，面板显示红色提示；用新镜像实跑确认通知会发出。

没测到的：真游戏、真 Steam 下载和登录、真 SMAPI 加载 HostGuard、Manager 容器本身。

---

## 1.6 真游戏 1.6.15 正式编译与实机验证（2026-12-25）

在独立云端 `linux/amd64` 沙盒中使用正版 **Stardew Valley 1.6.15 (Linux 64-bit) + SMAPI 4.5.2 + .NET 8 SDK** 完成正式编译与真实容器实机测试（测试完成后已彻底销毁沙盒内的游戏文件与凭证，仓库仅保留自研开源的 `HostGuard.dll` 与 `HostGuard.Core.dll`）：

1. **正式编译与自检**：
   - `GAME_PATH=... bash src/HostGuard/build.sh`：**0 Warning(s), 0 Error(s)**，产出 `HostGuard.dll`、`HostGuard.Core.dll`；
   - `bash tests/HostGuard.Stubs/stub-build.sh`：**0 Warning(s), 0 Error(s), `STUB BUILD OK`**；
   - `HostGuard.Core.Tests`：**176 通过，0 失败**；`pytest tests/e2e -q`：**104 通过，1 跳过**；`sudo bash tests/test-deploy.sh`：**525 通过，0 失败**；`sudo bash tests/test-relay.sh`：**114 通过，0 失败**；
   - 真实游戏启动 SMAPI 4.5.2 加载 `HostGuard 1.0.0` + `HostGuard.Core.dll` + Harmony `ChatHook` + `rules.json` v3（4 条规则），**0 报错**；启动自检 **`degraded: []`**、**`watchdogOnly: false`**、**`ipcSchema: { ok: true, found: 1 }`**；`ServerAutoLoad` 自动停用为 `.ServerAutoLoad.disabled`。
2. **免 VNC 重启自动联机 + UDP 24642 + 实时备份**：
   - 创建联机存档 `PuppyTest_457873805` 后重启容器，**全程不连 VNC**，约 22 秒进入联机房主模式（`multiplayerMode=2`）；
   - `cli.js smoke-check` 返回 `OK running`，`/proc/net/udp` 确认 **UDP `24642`（`:6042`）真实监听**，Supervisor `RUNNING`、HostGuard `IDLE_PAUSED`；
   - 容器运行时执行 `./backup.sh` 通过 Supervisor IPC 生成 `data/backups/hostguard/manual/*.tar.gz` 并通过 `tar -tzf` 校验；Web 面板 `18642` HTTP 200 正常响应，`docker stop` 1 秒内优雅退出（`ExitCode=0`）。
3. **实机 E2E 套件（18 / 18 全绿，0 失败，0 出错）**：
   - `python3 tests/e2e/run.py --smoke`：**6/6 通过**（`advance_day_basic`、`backup_after_save`、`ip_join_listen`、`recovery_force_l1`、`smoke_ipc_dump_snapshot`、`smoke_state_heartbeat`）；
   - `python3 tests/e2e/run.py --category festival --tier T1`：**8/8 全部主节日通过**（彩蛋节 `spring13`、花舞节 `spring24`、夏威夷宴会 `summer11`、月光水母之舞 `summer28`、星露谷展览会 `fall16`、万灵节 `fall27`、冰雪节 `winter8`、冬日星盛宴 `winter25`）；
   - `python3 tests/e2e/run.py --category passive_festival --tier T1`：**4/4 全部 1.6 被动节日通过**（沙漠节 `desertfestival`、鳟鱼大赛 `troutderby`、鱿鱼节 `squidfest`、夜市 `nightmarket`），过夜自动生成 `data/backups/hostguard/daily/*` 每日备份。
4. **实机测试发现并修复的问题**：
   - **Always On Server 空服暂停阻塞房主传送与节日离场**：无人在线时 Always On Server 每帧将 `Game1.netWorldState.Value.IsPaused` 设为 `true`，冻结了星露谷 1.6 的 `Game1.warpFarmer` 渐变状态机（导致回床睡觉和最后一名玩家掉线时的节日离场传送卡死）。已在 `GameApi` + `ModEntry`（`[EventPriority(EventPriority.Low)] UpdateTicking`）和 `FestivalHandler` 接入短时解除暂停租约，过夜在 `OnDayStarted` 自动释放交还暂停；
   - **过夜连续升级弹窗误消耗重试次数**：Always On Server 夜间连续弹出多个不同 `LevelUpMenu` 实例时曾耗尽 5 次重试并误触发 L1 恢复；已在 `GameApi.ConfirmMenu` 按菜单实例区分真实进展；
   - **节日 60Hz 回调与状态防误清加固**：`FestivalHandler` 补齐 `!event` / `EndFestival` 异常保护、节日进行中 `UpdateFestivalStatus` 防误清以及房主已在节日内时的自动接管兜底；
   - **新代云 CPU Mesa LLVM 15 崩溃**：Ubuntu 22.04 默认 `llvmpipe` 在部分新云 CPU 上会报 LLVM 64-bit subtarget 崩溃，已在 `docker-compose.yml` / `.env.example` 新增可选 `GALLIUM_DRIVER=softpipe`。
5. **仍建议在真实开服中复核的项（T2 真人多端）**：真人客户端同时通过 IP / 手机连入并参加节日主活动（`!event`、准备检查、超时强制结束）、多人婚礼过场、聊天 `!admin` 命令与破坏性故障注入（下方第 5、6、9、10、11、13、19 节）。

## 第二部分：在有游戏的机器上做

先把整个 `data/` 复制一份（`cp -a data data.bak-$(date +%F)`），**用复制出来的测试存档测**，不要用正式存档。

两个容易踩的点：

- 改了 `.env` 要用 `docker compose up -d` 才生效，`docker compose restart` 不会读新的 `.env`。
- SMAPI 控制台命令这样输入：`docker attach puppy-stardew`，输入命令回车，然后按 **Ctrl+P 再按 Ctrl+Q** 退出（不要按 Ctrl+C）。

每一步写了“看什么算通过”。测完把结果按“哪一步、通过还是没通过、没通过时的日志片段”发回来。

### 1. 正式编译 HostGuard.dll

需要：.NET 6 或更高的 SDK、星露谷 1.6.15、SMAPI 4.5.2（和 `docker/versions.env` 一样）。

```
bash src/HostGuard/build.sh
# 游戏不在默认位置时：
GAME_PATH="/path/to/Stardew Valley" bash src/HostGuard/build.sh
```

**通过**：输出里有 `✓ HostGuard.dll -> .../docker/mods/HostGuard`、`✓ HostGuard.Core.dll -> ...`，以及 `rules.json`、`messages.json` 的复制行；`docker/mods/HostGuard/` 里出现这些文件。

**没通过**：把整段编译报错发回来。多半是 `tests/HostGuard.Stubs/README.md` 里列的某个游戏成员名字或类型不对。

编出来的 DLL 不分系统。游戏自己的 DLL 只在编译时用，不会被复制，也不要提交。

### 2. 启动

```
docker compose up -d --build
docker logs -f puppy-stardew
```

**通过**（容器日志）：

- 版本检查没有报不一致（`data/logs/version-lock-status.txt` 里是一致）。
- `[HostGuard-Setup]` 显示 HostGuard 已安装；第一次切换模组组合时有“✓ 切换前已备份存档：...”，文件在 `data/backups/modstack/`。
- “✓ Supervisor started”。

**通过**（SMAPI 日志）：

- `HostGuard 1.0.0: AutoLoad=True, ... Monitor=True, Autopilot=True, Recovery=True, Chat=True, Ipc=True, TestMode=False`
- 没有“聊天命令不可用”；没有 `HostGuard.Core 启动失败`。
- “规则表已加载：版本 3，4 条”。
- 面板“房主状态”页的“降级的游戏接口”是“无”。有内容就记下来发回（说明某些游戏接口在启动自检时没找到）。

### 3. 自动联机加载（最重要）

1. SMAPI 日志依次出现：`[HostGuard] 以联机房主身份加载存档：存档名（来源：...，第 1 次）`、`[HostGuard] SAVE LOADED SUCCESSFULLY: ...`、约 10 秒后 `[HostGuard] 联机服务已启动，UDP 24642 正在监听，玩家可以加入。`
2. 电脑版通过 IP 加入，能进农场。
3. `docker compose restart stardew-server`，全程不开 VNC，等日志出现“正在监听”后再加入。重复 10 次以上，其中几次用 `docker compose down && docker compose up -d`。
4. `.env` 设 `SAVE_NAME=另一个存档文件夹名`，`docker compose up -d`：加载的是这个存档（`SAVE_NAME` 优先于 `config.json` 的 `SaveName` 和面板选的存档）。测完删掉。
5. `SAVE_NAME` 和 `SaveName` 都空时，在面板切换默认存档后重启：加载的是新选的存档。
6. 用 VNC 在标题画面打开“加载”或“合作”菜单停着：HostGuard 不打断你。
7. 用 VNC 打开一个单机存档：不会自动跳过场、关对话框、变成联机；SMAPI 日志有“当前存档不是联机房主……暂停”。

**通过**：每次都不开 VNC 就能加入。

### 4. 状态和面板

1. 面板“房主状态”：没人在线时是 `IDLE_PAUSED`，有人在线时 `ACTIVE`；心跳是几秒前；游戏日期、在线玩家正确。
2. “监督进程”一栏状态 `RUNNING`。
3. 点“保存当前快照”，“状态快照”里出现一条，能打开看。
4. 点“发送测试通知”（先配好至少一种通知，见 [runbook.md](runbook.md) 第 9 节）：手机上收到中文测试消息。

### 5. 节日

日期调整：开 `TestMode`（`config.json` 里 `"TestMode": true`，重启游戏），然后用夹具工具调到节日前一天再真睡一晚：

```
python3 tools/make_fixture.py day_before_spring13 --sleep
```

（也可以用 `docker attach` 输入 SMAPI 自带的 `world_setseason spring`、`world_setday 12`，再让大家睡觉。）**测完把 `TestMode` 改回 `false`。**

每个节日至少一个真人参加，看：

1. 玩家进入节日后房主跟进去；聊天里有中文倒计时（默认 5 分钟）。
2. 玩家在聊天里打 `!event`：倒计时马上结束，主活动开始。
3. 主活动（找彩蛋、跳舞、汤、水母、展览、冰钓）能开始、结束，大家能离开回家。
4. 节日没有被 AutoHideHost 跳过或打断。
5. **节日跳过**：面板“临时策略”选“节日：跳过”，应用 60 分钟，再进一次节日日：房主当天不进节日，聊天里有说明；玩家能正常过完这一天。测完点“节日：参加”或在聊天里 `!admin policy reset`（要先把自己的玩家 ID 加进 `Chat.Admins`，见第 9 步）。
6. 节日当天没人在线：跨过节日那天，第二天正常。
7. 节日超时兜底：把某个节日的 `*TimeOutSeconds` 临时调小（比如 120），节日里让房主身上开着一个菜单挡住正常结束。**通过**：SMAPI 日志先有正常结束的尝试，60 秒后节日还没结束时被强制结束，玩家回家；没有玩家在场时也会强制结束。测完改回。

### 6. 婚礼

有玩家结婚的那天。**通过**：婚礼过场播放完，玩家没有卡在“等待其他玩家”。

### 7. 过场和对话

1. 一个会对所有人播放的过场，或者以前让服务器卡住过的过场：房主不卡住，玩家能继续。SMAPI 日志有 `[HostGuard] 跳过房主身上的事件 ...` 或事件日志里有 `autopilot_action`。
2. 房主身上出现对话框时，过约 1.5 秒自动推进；出现问题选项（比如问要不要买东西）时，**不会**选“购买”“丢弃”这类选项。

### 8. 过夜：出货菜单、升级菜单、和玩家一起睡

1. 有玩家出货的那晚：出货结算菜单自动按确定（事件日志 `rule_hit`，规则 `shipping-menu`），过夜正常。
2. 房主升级那晚（房主一般不升级，可以跳过）：升级菜单自动确定。**重点看 5 级、10 级选职业那种**：能不能自动选掉；选不掉时恢复梯子会接手，记下发生了什么。
3. 两个玩家一起睡：所有玩家上床后房主也睡，第二天正常。房主在床上时由自动驾驶回答睡觉准备；房主不在床上、其他人都睡了超过 15 秒时，HostGuard 判定卡住并把房主送回床上（事件日志里能看到）。只有一个人睡时房主不抢先结束这一天。

### 9. 聊天命令

先让自己在聊天里输入 `!whoami`，把显示的玩家 ID 写进 `Chat.Admins`（写成字符串），重启游戏。再写一个玩家名字进去，重启后 SMAPI 日志里应该有“不是玩家 ID……已忽略”的警告。

**`!admin` 命令默认是被拒绝的**：IP 直连默认开着，`Chat.AdminRequiresSteam` 默认是 `true`，这时所有 `!admin` 都被拒绝（见下面第 9.1 步）。要测下面的 `!admin` 命令，先满足其中一个条件：

- `.env` 里 `ALLOW_IP_CONNECTIONS=false`，`docker compose up -d`，而且游戏里的设置也真的关了（SMAPI 日志里**没有**“ALLOW_IP_CONNECTIONS=false，但游戏里的 IP 直连设置还是开着的”或“读不到游戏里的 IP 直连设置”这两条警告）。这时只能用 Steam 邀请加入。
- 或者在测试机上把 `config.json` 的 `Chat.AdminRequiresSteam` 改成 `false`，重启游戏。**测完改回 `true`。**

不想改这些时，同样的操作用面板按钮或命令文件做（[runbook.md](runbook.md) 第 13 节）。

逐个试：`!help`、`!status`、`!whoami`、`!unstick`（冷却 300 秒）、`!event`（节日里）、`!restart`（2 人在线时要 2 票；1 人在线时 1 票；成功一次后 30 分钟内再投票会被拒绝并说明还要等几分钟）、`!admin reload`、`!admin safemode exit`、`!admin policy festival skip 30`、`!admin policy reset`。**通过**：都有中文回复；不在 `Chat.Admins` 里的人用 `!admin` 被拒绝；同一个人一分钟超过 3 条被限频；`!restart` 投票通过时聊天里说的是“已请求重启服务器。管理程序允许的话，服务器会重启”。

9.1 **`Chat.AdminRequiresSteam`**：恢复默认（IP 直连开着、`Chat.AdminRequiresSteam=true`），`Chat.Admins` 里有你的 ID。**通过**：启动时 SMAPI 日志有“IP 直连开着……聊天里的 !admin 命令现在一律拒绝”的警告；`!admin reload` 被拒绝，聊天里是“服务器开着 IP 直连……请用网页面板操作”；`events.jsonl` 里这条 `chat_command` 的 `result` 是 `ip_connections`。再按上面第一个条件关掉 IP 直连：`!admin reload` 能用。

9.2 **`!admin restart` 不会被投票“吞掉”**（要先满足上面的条件；会让 Supervisor 拒绝重启，只在测试机上做）：临时设 `SUPERVISOR_AUTO_RESTART=false`，`docker compose up -d`。两个玩家投票 `!restart` 通过，2 分钟内管理员再打 `!admin restart`。**通过**：`events.jsonl` 里有两条 `restart_requested`，`detail.reason` 分别是 `chat_vote` 和 `chat_admin`；两次 Supervisor 都在聊天里说明没有重启（自动重启关着）。测完删掉 `SUPERVISOR_AUTO_RESTART`。

### 10. 卡住和恢复

1. 房主身上开一个不会自己关的菜单（用 VNC 点开），等 10 秒以上：状态变 `STUCK` → `RECOVERING`，菜单被关掉，事件日志有 `recovery_start`、`recovery_end`（`outcome: recovered`）；在 L4 之前就好了的话**不会**收到通知。
   再试一个关不掉的情况（比如加一条只做 `wait` 的规则，或者暂时关掉自动驾驶）让它升到 L4：收到带原因的“卡住”通知，好了以后收到“恢复成功”。
2. 面板“强制执行恢复级别”选 L3：房主被送回床上。
3. 同一个情况重复 3 次（可以跨游戏日）：事件日志有 `fingerprint_repeated`，下一轮 `recovery_start` 从 L1 开始，面板“卡住指纹”里对应的行次数增加。
4. 节日里让房主卡住（菜单停着不动）：恢复最多到 L4，`recovery_start` 的 `detail.noRestartReason` 是 `festival`，游戏**不**重启。“卡住”通知里的原因是卡住的原因（比如 `no_progress`），不是 `festival`。
5. **`Recovery.HoldMaxMinutes` / `hold_timeout`**：在测试机上把 `config.json` 的 `Recovery.HoldMaxMinutes` 改成 `2`、`Recovery.AllowRestart` 改成 `false`，重启游戏。按第 1 步的办法让恢复升到 L4，然后什么都不做。**通过**：约 2 分钟后事件日志有 `escalate`（`detail.reason: hold_timeout`），再收到一次“卡住”通知（原因 `hold_timeout`），聊天里有提示，然后 `recovery_end`（`outcome: hold_timeout`）；之后约 2 分钟内面板显示 `STUCK`、不开始新的恢复；还卡着的话时间到了马上开始新的一轮并再通知。测完改回 `30` 和 `true`。

### 11. 通过 Supervisor 重启

1. **面板重启**：点“重启游戏”，有人在线时聊天里先提醒，15 秒后重启；`data/backups/hostguard/pre-restart/` 里多一份备份；游戏停止**之前**就收到 `restart_performed` 通知；游戏起来后自动加载，玩家能重新加入。`ENABLE_CRASH_RESTART=true` 和 `false` 各试一次：`true` 时面板不断线，`false` 时整个容器重启。
2. **L5 和安全模式**：面板强制执行 L5。游戏重启后状态为 `SAFE_MODE`，收到 `safe_mode_entered` 通知；房主只睡觉；过完一个游戏日自动退出（或用面板“退出安全模式”）。
3. **同一天第二次 L5**：在同一个游戏日（重启后的新游戏进程里）再强制执行一次 L5。**通过**：游戏**不**重启；聊天里有“今天已经重启过一次……”；事件日志有 `escalate`（`level: L5`，`reason: restart_loop`）；收到 L5 的“卡住”通知；面板不显示 HALTED；面板上这次“强制执行”的结果是 `restart_not_requested`（原因 `restart_loop`）。`data/logs/hostguard/safe-mode.json` 里的 L5 记录带 `instance`。
4. **游戏卡死**（会杀掉游戏，只在测试存档上做）：`docker exec puppy-stardew pkill -STOP -f StardewModdingAPI`。约 60 秒后 Supervisor 判定卡死（`hung_detected` 通知），约 10 秒后强制结束并重启。游戏起来后玩家能加入。
5. **次数上限**：临时设 `SUPERVISOR_RESTART_MAX=2`，连续用面板重启 3 次：第 3 次被拒绝；自动重启（第 4 步那种）超过上限时进入 HALTED，收到 `halted` 通知；面板“解除 HALTED”后恢复。聊天投票重启被拒绝时不会进入 HALTED。测完改回。
6. **停止容器**：`docker compose stop stardew-server`，看 `docker logs`：有“收到停止信号……正在让游戏正常退出”（`ENABLE_CRASH_RESTART=true` 时），游戏在 20 秒内自己退出，没有被强制结束；没有“后台程序 5 秒内没有退出，强制结束”；`data/logs/supervisor/console.log` 里 Supervisor 正常停止；`data/backups/hostguard/` 的各子目录里没有留下 `.tmp-*` 文件。
7. **`GAME_STOP_GRACE` / `STOP_GRACE_PERIOD`**：`.env` 里临时设 `GAME_STOP_GRACE=40`、`STOP_GRACE_PERIOD=55s`，`docker compose up -d`。`time docker compose stop stardew-server`。**通过**：`docker logs` 里 `run-as-steam` 的那一行写的是“最多等 50 秒”；整个停止不超过 55 秒，Docker 没有强制结束容器（`docker inspect puppy-stardew --format '{{.State.ExitCode}}'` 不是 137）。测完删掉这两行。
8. **L5 被拒绝后不重复请求**：临时设 `SUPERVISOR_RESTART_MAX=1`，面板“重启游戏”一次用掉名额，再在面板强制执行 L5。**通过**：Supervisor 拒绝重启（日志里说明原因）；再强制执行一次 L5，面板显示 `restart_not_requested`（原因 `already_requested`）；事件日志有 `autopilot_action`（`detail.result: restart_already_requested`），**没有** `restart_loop`，Supervisor 没有进入 HALTED。测完改回。

### 12. 备份和恢复

1. 过一个游戏日：`data/backups/hostguard/daily/` 里多一份，文件名带游戏日期。睡过某季 28 日那一晚后，`season-end/` 里也有一份（文件名里是下一季 1 日，事件日志里那条 `saved` 的 `isSeasonEnd` 是 `true`）。
2. 面板“立即备份”：`manual/` 里多一份；能在面板下载。
3. 面板选一份旧备份“恢复”：游戏停止 → 重新启动 → 加载的是那份备份的日期；`pre-restore/` 里有恢复前的存档。
4. 设一个异地目标（比如 `OFFSITE_BACKUP=rsync`），点“立即备份”，到目标位置确认文件到了。故意填错目标，收到 `offsite_failed` 通知（里面只有退出码，没有主机名、用户名、路径），本地备份照常；`data/logs/supervisor/console.log` 里有具体错误，目标的用户名、主机名、路径打了码。

### 13. 手机和电脑一起

1. 一部手机、一台电脑同时通过 IP 加入，一起玩完一个游戏日、一起睡觉。
2. 两边在聊天里发中文，互相看得到。

**通过**：都能进、过夜、不掉线。手机连不上时先对比版本号和构建号（[runbook.md](runbook.md) 第 11 节）。

### 14. 中继（只在要用 `relay-frp` 时）

按 [networking.md](networking.md) 第 4 节装好 VPS 和 frpc，第 7 节确认外面能连。**通过**：电脑和手机都通过 VPS 的 IP 加入，玩完一个游戏日；`bash tests/test-relay.sh` 通过。

### 15. 版本锁定和升级回滚

1. 正常启动时 `data/logs/version-lock-status.txt` 显示一致，`data/logs/game-build-pin.txt` 记下了 build 编号。
2. `./update.sh game-snapshot`，`./update.sh game-snapshots` 能列出来。
3. 临时设 `GAME_BUILD_PIN=1`（错的值），`docker compose up -d`：日志说版本不一致，这次 HostGuard 不启用（ServerAutoLoad 回来）。再设 `VERSION_LOCK_ACTION=stop`：容器退出。测完删掉这两行。
4. 在测试机上试一次 `./update.sh game-rollback`（恢复刚才的快照），游戏能正常启动。

### 16. 换模组组合

1. `.env` 设 `HOSTGUARD_ENABLED=false`，`docker compose up -d`：`data/backups/modstack/` 里多一份存档备份；`Mods/.HostGuard.disabled` 存在；ServerAutoLoad 回来；`data/logs/modstack-history.log` 多一行。
2. 改回 `true`：HostGuard 回来，`config.json` 和你改过的 `rules.json` 都还在。

### 17. e2e 测试台（可选）

装好 `TestMode` 后，按 `tests/e2e/README.md` 跑冒烟：

```
python3 tests/e2e/run.py --smoke
```

状态文件里有 `testMode` 字段，测试台据此判断 TestMode 有没有开，不用加 `--assume-testmode`。报告在 `tests/e2e/reports/<UTC 时间>/`。测完把 `TestMode` 改回 `false`。

### 18. 部署：root 脚本、升级、中继令牌、命令文件

1. **root 所有的脚本**：`docker exec puppy-stardew ls -l /usr/local/lib/puppy-stardew/`。**通过**：`entrypoint.sh`、`run-as-steam.sh`、`deploy-lib.sh`、`set-resolution.sh`、`init-container.sh` 都是 `root root`、`-rwxr-xr-x`；`docker exec -u steam puppy-stardew touch /usr/local/lib/puppy-stardew/x` 失败（没有权限）；`docker inspect puppy-stardew --format '{{.Config.Entrypoint}}'` 指向这个目录；`docker logs puppy-stardew-init` 没有报错，退出码 0。
2. **升级要重新构建**：在测试机上改一行能看出来的东西（比如 `docker/scripts/` 里某个脚本的一行日志），先只运行 `docker compose up -d`：日志里还是旧的（没有重新构建）。再运行 `./update.sh --no-pull`。**通过**：`backups/saves-pre-update-*.tar.gz` 多一份；构建时服务器照常运行；最后容器用新镜像重建，日志里是新的那一行；`docker inspect --format '{{.State.ExitCode}}' puppy-stardew-init` 是 0。有 git 仓库时再跑一次不带参数的 `./update.sh`，确认它先 `git pull --ff-only`；本地改过文件时 `git pull` 失败，脚本直接退出，什么都没改。
3. **中继令牌的权限**（只在用 `relay-frp` 时）：`stat -c '%a %n' data/relay data/relay/frp_token`。**通过**：目录 `700`，文件 `644`；`docker inspect puppy-frpc --format '{{.HostConfig.CapAdd}} {{.HostConfig.CapDrop}}'` 里没有 `DAC_READ_SEARCH`，`CapDrop` 是 `ALL`；frpc 能连上 VPS。再 `chmod 600 data/relay/frp_token` 并重建 frpc（`docker compose -f docker-compose.yml -f docker-compose.relay.yml --profile relay-frp up -d --force-recreate frpc`）：`docker logs puppy-frpc` 报“令牌文件存在但读不了”；重新运行 `./docker/relay/set-token.sh`（或 `chmod 644`）后再重建，恢复正常。
4. **坏命令文件不挡住后面的命令**：在 `run/commands/` 里先放一个文字不合法的命令文件，再放一个正常的：
   ```
   docker exec -u steam puppy-stardew sh -c 'd=/home/steam/.local/share/puppy-stardew/run/commands; printf "%s" "{\"id\":\"bad1\",\"type\":\"chat_say\",\"args\":{\"text\":\"\\ud800\"}}" > "$d/1-bad.json.tmp" && mv "$d/1-bad.json.tmp" "$d/1-bad.json"; printf "%s" "{\"id\":\"ok1\",\"type\":\"dump_snapshot\",\"args\":{}}" > "$d/2-ok.json.tmp" && mv "$d/2-ok.json.tmp" "$d/2-ok.json"'
   ```
   **通过**：几秒后 `1-bad.json` 在 `run/commands/failed/` 里，`events.jsonl` 有一条 `error` 事件（`detail.where: commands`，`detail.reason: bad_json`）；`2-ok.json` 照常执行，结果在 `run/commands/done/2-ok.json`（`accepted: true`），`data/logs/hostguard/snapshots/` 多一个快照。

### 19. 第四轮：联机加载失败、自动回退、看门狗、备份和更新脚本

这一节要故意弄坏存档或镜像，**只在测试机、测试存档上做**。先 `cp -a data data.bak-$(date +%F)`。下面的“通知”要先配好至少一种通知渠道。

1. **联机加载失败 → 重试 → HALTED**：把测试存档复制一份（`cp -a data/saves/Farm_1 data/saves/Broken_1`，存档文件夹里的主存档文件也要改名成 `Broken_1`，名字和文件夹一样），再把主存档文件截短：`truncate -s 1000 data/saves/Broken_1/Broken_1`。`.env` 设 `SAVE_NAME=Broken_1`、`SUPERVISOR_AUTO_ROLLBACK=false`，`docker compose up -d`。**通过**：游戏一共启动 3 次（第一次 + `SUPERVISOR_COOP_LOAD_RETRIES` 默认 2 次），`data/logs/supervisor/console.log` 里每次失败都有一行原因，重启原因是 `coop_load`；最后收到 `coop_load_failed` 通知（写着“已进入 HALTED”），面板显示 HALTED，原因 `coop_load_failed`；不再自动重启。面板点“解除 HALTED”后失败次数清零（`docker exec -u steam puppy-stardew node /home/steam/supervisor/cli.js status` 里 `supervisor.coopLoad.failures` 是 0）。测完删掉 `SAVE_NAME` 和 `Broken_1`。
2. **加载中崩溃**：正常存档，`docker compose restart stardew-server`，SMAPI 日志一出现“以联机房主身份加载存档”就 `docker exec puppy-stardew pkill -KILL -f StardewModdingAPI`。**通过**：`data/logs/supervisor/state.json` 的 `coopLoad.failures` 变成 1，最近一次尝试的原因是 `process_exited`；Supervisor 日志写“这次不用 Supervisor 重启”，游戏由 `crash-monitor.sh`（或 Docker）拉起；下一次加载成功后 `failures` 回到 0。`ENABLE_CRASH_RESTART=false` 时整个容器重启，计数照样是 1（记在 `coopLoadInProgress` 里）。
3. **自动回退**：`.env` 设 `SUPERVISOR_AUTO_ROLLBACK=true`，`docker compose up -d`，正常加载测试存档，过一个游戏日（让 `data/backups/hostguard/daily/` 里有一份这个存档的备份）。然后 `docker compose stop stardew-server`，按第 1 步的办法把**这个存档自己的**主存档文件截短，`docker compose up -d`。**通过**：重试完以后收到 `auto_rollback` 通知（写着存档名和用的哪一份备份），而且这条通知在游戏被停下**之前**就到了；`data/backups/hostguard/pre-restore/` 里有截短的那份；游戏再启动后加载的是备份的日期；24 小时内再弄坏一次，不再回退，直接 HALTED（通知里不回退的原因是“最近已经自动回退过一次”）。
4. **软件变了不回退**：接着上一步（先解除 HALTED、恢复好存档，正常加载一次，确认 `state.json` 的 `goodLoads` 里有这个存档（第五轮起按存档分别记录）。`docker compose stop stardew-server`，弄坏存档，然后 `.env` 设 `DISABLE_AUTOHIDEHOST=true`（模组组合变了），`docker compose up -d`。**通过**：重试完以后**不**回退，直接 HALTED；`coop_load_failed` 通知里写“软件变了”，并列出“模组组合”；`pre-restore/` 里没有新文件。再设 `SUPERVISOR_AUTO_ROLLBACK_SOFTWARE_CHECK=false` 重复一次：这次会回退。注意：自动回退过一次以后，`SUPERVISOR_AUTO_ROLLBACK_WINDOW`（默认 24 小时）内不回退的原因会先变成“最近已经自动回退过一次”，看不出软件检查的效果。所以这一步前后各要隔开这段时间：测试时把它设成 `3600`，每次等 1 小时（解除 HALTED 不会清掉上次自动回退的时间，所以不能靠调换步骤的顺序绕开）。测完把这几项改回去、恢复存档。
5. **IPC 版本不对**：
   ```
   docker exec puppy-stardew pkill -STOP -f StardewModdingAPI
   docker exec -u steam puppy-stardew sh -c 'f=/home/steam/.local/share/puppy-stardew/run/hostguard-state.json; sed "s/\"schemaVersion\": *1/\"schemaVersion\": 2/" "$f" > "$f.tmp" && mv "$f.tmp" "$f"'
   ```
   **通过**：几秒内收到 `ipc_schema_mismatch` 通知（只一次），面板有“状态文件的格式……不认识”的横幅，HostGuard 的状态不显示；等 2 分钟，Supervisor **没有**判定卡死（这时按没有 HostGuard 处理）。然后 `docker exec puppy-stardew pkill -CONT -f StardewModdingAPI`：几秒后 Supervisor 日志写“恢复”，横幅消失，状态正常显示。
6. **`backup.sh`**：容器在运行时，在仓库根目录 `./backup.sh`。**通过**：`data/backups/hostguard/manual/` 多一份当前存档的备份，脚本打印出这个路径。`./backup.sh --legacy`：`./backups/` 里多一份整个 `data/saves` 的压缩包（最多留 7 份）。`docker compose stop stardew-server` 后再 `./backup.sh`：自动用老办法（`./backups/`）。
7. **`update.sh` 通过检查**：在测试机上改一行能看出来的东西（比如某个脚本的一行日志），`./update.sh --no-pull`。**通过**：最后有“服务器已正常起来”；`data/.update-state` 里有 `VERIFIED_SERVER_IMAGE=sha256:...`，和 `docker image inspect --format '{{.Id}}' puppy-stardew-server:local` 一样；`docker image ls puppy-stardew-server` 里有 `previous`，没有 `candidate-prev`。
8. **`update.sh` 检查没通过 → 换回镜像**：再改一行，`UPDATE_SMOKE_TIMEOUT=30 ./update.sh --no-pull`（30 秒内游戏进不了联机，检查一定不过）。**通过**：最后结果是 `WAIT …`，然后“正在换回最后一个通过检查的镜像”，`puppy-stardew-server:local` 的 ID 又等于 `data/.update-state` 里的那个；服务器能正常加载，玩家能加入；提示里说 git 代码没有退回。
9. **`docker compose up -d` 失败 → 换回镜像**：在 `docker/scripts/init-container.sh` 第二行临时加一行 `exit 1`，`./update.sh --no-pull`。**通过**：`docker compose up -d` 报 `stardew-init` 失败，脚本写 `FAIL compose_up_failed`，换回上一个镜像后再 `up -d`，服务器起来了，退出码不是 0。删掉那一行后再 `./update.sh --no-pull`，恢复正常。再加上那一行，用 `./update.sh --no-pull --no-rollback`：不换回，提示手动换回的命令；然后删掉那一行，`./update.sh --no-pull`：这次的回退点是本步骤里删掉那一行后通过检查的那个镜像（`--no-rollback` 那次留下的镜像没通过检查，脚本写“没有通过过检查……不作为回退点”）。
10. **更新前就是 HALTED**：先按第 1 步让 Supervisor 进入 HALTED（不解除），把 `SAVE_NAME` 改回正常存档（不要重启），然后 `./update.sh --no-pull`。**通过**：步骤 4 之前有一行“更新前 Supervisor 已经是 HALTED”；最后结果是 `HALTED_BEFORE …`，镜像**不**换回，提示先解除 HALTED；解除后再 `./update.sh --no-pull` 能通过。另外，更新前**不是** HALTED、新镜像启动后进入 HALTED 时（第 1 步的坏存档），结果是 `FAIL halted:…`，镜像被换回。
11. **更新后自动回退了存档**：`SUPERVISOR_AUTO_ROLLBACK=true`、有每日备份时，停掉服务器、弄坏当前存档，然后 `./update.sh --no-pull`。**通过**：脚本最后列出“重启后 Supervisor 自动回退了存档”，带存档名和备份 id。
12. **`Festival.WarpLeadMinutes`**：`config.json` 设 `"Festival": {"WarpLeadMinutes": 10}`，重启游戏，按第 5 节调到节日当天，至少一个玩家在线、但玩家先不去入口。**通过**：开放时间前 10 分钟 SMAPI 日志有一条“快开始了”；开放时间一到房主自己进场，停在“等待其他玩家”框里，状态是 `IN_FESTIVAL`，不算卡住；玩家进场后节日正常开始。再试一次让玩家一直不进场：过了关闭时间房主退出这个框，事件日志有 `autopilot_action`（`action: festival_leave_gate`，`reason: festival_closed`），当天不再进。房主在框里等的时候在面板把节日策略改成“跳过”：房主马上退出这个框（`reason: policy_skip`）。没人在线时什么都不做。测完改回 `0`。
13. **`Festival.ParkTile` / `ParkTileByFestival`**：用 VNC 在节日地图里找一个能站的格子（SMAPI 控制台 `debug where` 或看坐标），`config.json` 设 `"ParkTile": {"X": .., "Y": ..}`，再给另一个节日设 `"ParkTileByFestival": {"spring13": {"X": .., "Y": ..}}`。**通过**：进节日约 2 秒后房主被放到那个格子一次，事件日志有 `autopilot_action`（`action: festival_park`，`detail` 里 `festivalId`、`tileX`、`tileY` 对）；`spring13` 用的是自己那一项；主活动开始后不再挪。写一个不合法的坐标（比如 `-1`）：启动时 SMAPI 日志有“配置已修正”，不挪房主。测完删掉。
14. **仅看门狗模式**：不能靠正常操作触发（要游戏接口真的缺了，比如游戏被自动更新）。能用的办法：在测试机上用一个和 HostGuard 不配套的游戏版本启动一次（`VERSION_LOCK_ACTION=warn`，让 HostGuard 照样加载）。**通过**：SMAPI 日志有“仅看门狗模式”的 `ERROR`；事件日志先有一条 `error`（`detail.where: self_check`、`watchdogOnly: true`），紧接着一条 `watchdog_only`；收到一条 `watchdog_only` 通知（严重级别，写原因和缺的项），同一个游戏进程只收到一次；面板“房主状态”页顶上是红色横幅，列出缺的项；`docker exec -u steam puppy-stardew node /home/steam/supervisor/cli.js status` 的结果里 `watchdogOnly` 是 `true`。用 VNC 打开一个菜单让房主卡住：直接到 L4（收到“卡住”通知），之后约 `Recovery.WatchdogL4HoldMinutes`（默认 5）分钟情况没变才请求重启（L5）；在这 5 分钟里关掉菜单，这次恢复结束，不重启。测完换回锁定的游戏版本（第 15 节）。
15. **`update.sh` 被打断（第五轮）**：改一行能看出来的东西，`./update.sh --no-pull`，看到“步骤 5：检查服务器能不能正常起来”以后按 Ctrl-C。**通过**：脚本写“服务器已经用新镜像重启了，但新镜像还没有检查过”，并提示再运行 `./update.sh --no-pull`；`docker image ls puppy-stardew-server` 里 `previous` 是更新前那个通过检查的镜像（ID 等于 `data/.update-state` 里的），没有 `candidate-prev`；退出码 130。然后再 `./update.sh --no-pull`：这次检查新镜像，通过就记为“已检查”；用 `UPDATE_SMOKE_TIMEOUT=30` 让检查不过时，会换回 `previous`（不会写“没法换回”）。在步骤 3（构建）时按 Ctrl-C：脚本写“服务器没有重启”，`local` 还是原来的镜像。
16. **加载中 `docker stop` 不算失败（第六轮）**：弄一个加载要几十秒的存档（或在 HostGuard 开始加载后马上做），看到事件日志里 `autoload` 的 `started`、还没进入联机时 `docker compose stop stardew-server`，再 `docker compose up -d`。**通过**：下次启动没有“上一个游戏进程……算一次联机加载失败”；`state.json` 的 `coopLoad.failures` 没有增加、`coopLoadInProgress` 是 `null`。Supervisor 日志里的“容器正在停止（docker stop）……不算联机加载失败”只在游戏比 Supervisor 先退出时才有，没有这一行不算失败。停止标记：在 `stop` 之后、`up -d` 之前（容器停着）运行 `docker diff puppy-stardew | grep puppy-stardew`，应看到 `A /run/puppy-stardew/stop-requested`；`docker cp puppy-stardew:/run/puppy-stardew/stop-requested - | tar -xOf -` 打印出 `TERM`（`docker cp … -` 输出的是 tar 包）。`up -d` 以后它被删掉（`docker exec puppy-stardew ls -la /run/puppy-stardew/` 里没有这个文件，目录是 root 所有、`drwxr-xr-x`）。
17. **没有 Supervisor 时停止容器（第六轮）**：`.env` 设 `SUPERVISOR_ENABLED=false`，`docker compose up -d`，等游戏起来后 `time docker compose stop stardew-server`。**通过**：`docker logs` 里游戏先收到停止信号并退出，面板、Xvfb 之后才停（没有 `[Stop] 等待超时` 这一行）；用时远小于 `GAME_STOP_GRACE` + 15 秒。测完改回去。
18. **过夜结算里准备人数会不会涨（第八轮，没有在游戏里验证过）**：第七轮加了一条规则：因为有玩家在线的过夜结算停在 L4 时，准备好的总人数比这次等待里见过的最多人数还多，`Recovery.HoldMaxMinutes` 就重新算。单元测试用的是编出来的快照，真实游戏里过夜结算时在线的玩家大概都已经准备好了，这条规则可能永远用不上。在测试机上把 `Recovery.HoldMaxMinutes` 改成 `5`，两三个玩家在线一起睡，过夜结算时让恢复停在 L4（`recovery_start` 的 `detail.noRestartReason` 是 `day_transition_players_online`；不容易自然卡住时可以暂时关掉自动驾驶），用 `dump_snapshot` 每隔一会儿看一次 `readyChecks`。**要记下来的**：过夜结算里 `readyCount` 有没有往上涨过、`requiredCount` 是多少。**通过**：不管涨没涨，还卡着的话最后都有 `escalate`（`detail.reason: hold_timeout`）和 `recovery_end`（`outcome: hold_timeout`），从最后一次准备人数创新高（没涨过就从开始等）算起约 5 分钟。测完改回 `30`。

19. **装了 HostGuard 却一直没有心跳（实跑后新增）**：容器每次启动时 `hostguard-setup.sh` 都会把镜像里的 `HostGuard.dll`、`HostGuard.Core.dll` 再复制到 `Mods/HostGuard/`，所以在主机上改了也会被换回去。要在容器运行时改，再只重启游戏：`.env` 设 `ENABLE_CRASH_RESTART=true`（这样只重启游戏，不重启容器），`docker compose up -d`，等游戏正常起来以后：
   ```
   docker compose exec -u steam stardew-server sh -c 'cd /home/steam/stardewvalley/Mods/HostGuard && mv HostGuard.dll HostGuard.dll.good && printf broken > HostGuard.dll'
   docker compose exec stardew-server pkill -f StardewModdingAPI
   ```
   （坏的 DLL，SMAPI 跳过这个模组；也可以不弄坏 DLL，改成把依赖挪走：`mv HostGuard.Core.dll /tmp/`。）游戏由 `crash-monitor.sh` 重新拉起。`SUPERVISOR_HOSTGUARD_FIRST_HEARTBEAT_SEC` 留默认的 300。**通过**：SMAPI 日志 `data/saves/ErrorLogs/SMAPI-latest.txt` 里 HostGuard 加载失败；新游戏进程启动约 5 分钟后，`data/logs/supervisor/console.log` 有一行错误“HostGuard.dll 已经装好，但游戏进程 … 启动 5 分钟了，HostGuard 还没有上报过一次状态”；收到一条 `hostguard_no_heartbeat` 通知（严重级别，写着存档多半不会自己加载、可能是 HostGuard 或 HostGuard.Core 没启动、SMAPI 日志的位置、`HOSTGUARD_ENABLED=false`），之后同一个游戏进程不再发；面板“房主状态”页顶上有红色横幅“HostGuard 没有上报状态”；`docker compose exec -u steam stardew-server node /home/steam/supervisor/cli.js smoke-check` 输出 `FAIL hostguard_no_heartbeat`、退出码 3；指标里 `supervisor_hostguard_no_heartbeat 1`（`docker compose exec stardew-server cat /home/steam/.local/share/puppy-stardew/metrics-supervisor.prom`）；Supervisor 没有重启游戏，生命周期还是 `WAIT_TITLE`。然后 `docker compose up -d --force-recreate stardew-server`：启动时好的 DLL 被复制回去，心跳正常，横幅消失，不再有这条通知。想看换回原来的做法：`.env` 设 `HOSTGUARD_ENABLED=false`、`docker compose up -d`，ServerAutoLoad 回来、存档自己加载；测完删掉这一项再 `docker compose up -d`。`Ipc.Enabled=false` 不报警：把 `Mods/HostGuard/config.json` 的 `Ipc.Enabled` 改成 `false`，`SUPERVISOR_HOSTGUARD_FIRST_HEARTBEAT_SEC=60`，然后 `docker compose up -d`（改了 .env 要重新创建容器才生效；`config.json` 不会被覆盖）。**通过**：约 1 分钟后 `console.log` 只有一行普通日志“……Ipc.Enabled=false……不检查……”，没有 `hostguard_no_heartbeat` 通知和横幅。测完改回 `true`、删掉这个变量。
