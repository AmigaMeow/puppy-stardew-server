# 做了什么、没做什么、为什么

这份文档记录完整版里**故意做得和规格不一样**、**故意先不做**的地方，以及原因。规格指 `开发规格v0.1.md`，评估指之前那份方案评估。
接口约定见 [architecture.md](architecture.md)，实现和约定的具体差异见那份文档最后一节。

---

## M5 空闲冻结：做了，默认关闭

**现在的样子**

- 设 `IDLE_FREEZE=true` 才会启用，默认 `false`。
- 条件：HostGuard 报告 `IDLE_PAUSED`（没人在线、游戏暂停），而且在线 0 人，持续 `IDLE_FREEZE_AFTER_SECONDS` 秒（默认 600）。
- 冻结前 Supervisor 先让 HostGuard 存档（`save_now`），**存档成功才冻结**；然后对游戏进程发 `SIGSTOP`。
- 冻结期间每 200 毫秒读一次 `/proc/net/udp` 和 `/proc/net/udp6` 里本地端口 24642 的接收队列，不为 0 就发 `SIGCONT` 解冻。面板“唤醒（解冻）”按钮、`POST /api/wake` 也能解冻。
- 冻结超过 `IDLE_FREEZE_MAX_HOURS` 小时（默认 24）会解冻一次做健康检查。
- 冻结期间不判断卡死；Supervisor 退出时会先解冻；Supervisor 异常退出留下冻结的游戏时，下次启动先解冻。

**为什么默认关**

评估和我们自己看代码都发现这几处风险，都还没在真实服务器上量过：

1. 接收队列里记的是**字节数**，而且是内核的统计值，某些情况下不准。玩家发来的第一个包到了，队列不一定马上显示不为 0。
2. 游戏可能监听在 IPv6 双栈上，这时端口出现在 `udp6` 表里。代码两张表都读，但没有实测哪张表会有数据。
3. 客户端等房主回应大约 45 秒就放弃。解冻后游戏要先处理积压的包，玩家第一次加入可能失败，要再点一次。
4. 冻结只省 CPU，不省内存（进程还在）。没人在线时游戏本来就暂停了，再加上低帧率设置，省下的 CPU 可能不多。
5. Docker 网络、云厂商的网络转发对这件事有没有影响，没有测过。

**打开之前要量的东西**（规格 §10 要求）：冻结 1 分钟、10 分钟、1 小时、8 小时后各让玩家加入几次，记下第一次就成功的比例；冻结期间游戏内时间、内存有没有变化；解冻后存档是否正常。第一次加入失败的比例超过 20% 就保持关闭。

---

## M7 AI 截图兜底：没做

规格里的设想是：恢复梯子走到 L4 还没好，就截一张游戏画面，发给多模态模型，让它决定点哪里。

没做的原因：

1. **要往游戏窗口里注入鼠标键盘输入**。现在 HostGuard 所有恢复动作都是通过游戏自己的接口做的（关菜单、按键、传送），不碰窗口；加截图点击就要另装工具（比如 xdotool），并处理分辨率、窗口位置。
2. **要有模型的 API 密钥，并把游戏画面发到外部服务**。画面上可能有玩家名字和聊天内容。密钥放在服务器上也多了一样要保管的东西。
3. **点哪里不可预测**。模型可能点到“购买”“丢弃”之类的选项，或者点到让这一天卡住的确认框。规格要求的白名单只能限制动作种类，限制不了点的位置对不对。
4. **有费用**，而且卡住时最需要它，偏偏这时网络或服务也可能出问题。
5. **现有的东西已经覆盖了需求**：规则表（`rules.json`）把反复出现的卡住情况写成固定动作；恢复梯子从关菜单一直到重启；L4 和 HALTED 会发通知叫人。卡住指纹会记下每一种卡住情况，管理员看到重复的指纹就加一条规则，下次自动处理（见 [rules-guide.md](rules-guide.md)）。

如果以后要做，建议先只做“截图 + 记录”，把截图和指纹一起给管理员看，不让模型直接点。

---

## M8 存档租约：没做

规格里的设想是：管理员可以把存档“借”到自己电脑上玩（服务器进入 LEASED 状态、不启动这份存档），玩完再传回来，6 小时没还就自动回滚。

没做的原因：

1. 这是一整套新流程（下载、上传、版本和模组检查、超时回滚），每一步出错都可能丢进度，测试量大。
2. 我们现在的用法是一份存档一直放在服务器上，需要搬存档的情况很少。
3. 手动做同样安全，只要按下面的步骤来。

### 手动把存档搬到另一台机器（以及搬回来）

关键只有一条：**同一时间只有一个地方在跑这份存档**。在群里说清楚现在存档在谁那里。

搬出去：

1. 在面板“房主状态”页点“立即备份”，或者在服务器上运行 `docker exec -u steam puppy-stardew node /home/steam/supervisor/cli.js backup-now`。
2. 等玩家都下线，`docker compose stop stardew-server`。服务器停着，存档就不会再被写。
3. 打包存档文件夹：`tar -czf 存档名.tar.gz -C data/saves/Saves 存档名`，复制到另一台机器。
4. 另一台机器必须是**同一个游戏版本**（1.6.15）。服务器用的预装模组都不往存档里加自定义物品，另一台机器不装它们也能打开；但如果你们在服务器上另外加过会改存档内容的模组，另一台机器也要装同样的模组。
5. 在另一台机器上把文件夹放进它的 `Saves` 目录，用“合作 → 加载”打开。

搬回来：

1. 在另一台机器上存档（睡一觉），退出游戏，打包存档文件夹，复制回服务器。
2. 服务器上先把现有的存档文件夹改个名留着（比如加 `.old-日期`），再把带回来的文件夹放进 `data/saves/Saves/`。
3. `sudo chown -R 1000:1000 data/saves`。
4. `docker compose up -d`，在面板上确认游戏日期是带回来的那天，玩家能进。
5. 确认没问题后再删掉 `.old-日期` 文件夹。

注意：存档文件夹名里有一串数字（存档 ID），不要改；`SAVE_NAME` 填的是整个文件夹名。

---

## 其他延后或改动的地方

| 项目 | 现在的做法 | 原因 |
|---|---|---|
| relay-wg、overlay 两种组网 | 只写了文档（[networking.md](networking.md) 第 9 节），没有实现；实现了 `direct`（默认）和 `relay-frp` | 评估建议推迟。直连能用时不需要；需要中转时 frp 一种就够，多一种就多一套要维护和测试的东西 |
| xdotool 模拟点击 | 不用 | 设好联机模式再加载存档，联机服务就会正常起来，不需要模拟点菜单（见 [spec-errata.md](spec-errata.md) 第 5 条） |
| TimeScale（测试时加快游戏时间） | 没做 | 评估建议推迟。e2e 测试台按真实时间跑，节日场景用“改到节日前一天再真睡一晚”的夹具 |
| 规则表在线编辑 | 做了，**默认关闭**（`HOSTGUARD_PANEL_RULES_EDIT=false`） | 评估建议推迟。规则写错会让自动驾驶做错事，所以默认只能在面板上看和检查格式；打开后保存前会检查格式、留历史、能回滚，每次保存写审计日志 |
| 规格的 HTTP IPC（游戏里开 HttpListener，端口 18700） | 改成文件 IPC：HostGuard 每秒写 `run/hostguard-state.json`，读 `run/commands/*.json` | 游戏进程里不用开网络端口，少一个安全面；游戏重启、Supervisor 没运行时，文件还在，面板能直接读；好测试。而且 18700 在 Puppy 里已经被管理服务（`stardew-manager`）占用了 |
| 心跳超时 | 60 秒（规格写 10 秒），`SUPERVISOR_HEARTBEAT_TIMEOUT` 可改；游戏在启动、加载、过夜时自动放宽到 2 倍 | 存档、过夜、加载时游戏线程会停十几秒甚至更久，小配置的云服务器更慢。10 秒会把正常存档中的游戏当成卡死重启，反而可能弄坏存档 |
| 测试命令 `test_console` | HostGuard 自己实现 `world_setday`、`world_setseason`、`world_setyear`、`world_settime`、`world_freezetime` | SMAPI 4 去掉了让模组调用控制台命令的接口（`ICommandHelper.Trigger`），没法转发给 SMAPI 自带命令。效果尽量和原命令一样，但 `world_settime` 只能往后调；只在 `TestMode: true` 时可用 |
| 聊天发起的重启（`!restart` 投票、`!admin restart`） | 不算 L5，不进安全模式，不参与“同一天第二次 L5”的判断，永远不会让 Supervisor 进入 HALTED；算进窗口内的总次数（到上限后聊天重启被拒绝），但判断要不要进 HALTED 时不算。2 人以上在线时投票至少要 2 票；两次聊天重启之间有冷却（HostGuard `Chat.RestartCooldownMinutes` 默认 30 分钟，Supervisor `SUPERVISOR_CHAT_RESTART_COOLDOWN` 默认 1800 秒）；这两个冷却都不拦 `!admin restart`（它会重新开始计时，也照样算进 Supervisor 的重启次数上限）。投票通过只是“请求”重启，聊天里也这样说，Supervisor 可以拒绝 | L5 是 HostGuard 自己恢复失败后的决定，说明游戏状态有问题；玩家投票不说明这一点。算成 L5、或让它占满自动重启的名额的话，玩家反复投票就能让服务器停止自动恢复。冷却和最少 2 票是为了不让一个玩家反复重启服务器 |
| 同一个游戏日第二次需要 L5 | HostGuard **不再请求重启**，写一条严重级别的 `escalate` 事件（`level: L5`，`reason: restart_loop`），在聊天里说明，Supervisor 收到后发 `stuck_detected` 通知 | 规格 §7.10 要求同一天第二次 L5 就停止自动重启。在 HostGuard 这边拦住，可以连“重启前广播、等 15 秒、备份”这一套都不走，游戏保持原样等人处理。Supervisor 那边也会数同一天的 L5 重启，到第 2 次就进入 HALTED（`l5_repeat`），作为后备；正常情况下走不到这一步，所以这时面板**不会**显示 HALTED，而是收到“卡住”通知 |
| 同一个游戏进程为同一天再要一次 L5 | 不算 `restart_loop`，也不再请求重启，只写 `autopilot_action`（`result: restart_already_requested`），恢复停在 L5 等 `Recovery.RestartWaitMaxMinutes`（`HoldMaxMinutes` 更短时按它），没等到就以 `restart_not_done` 结束；第七轮起这段等待和之后隔开的时间不看玩家上线下线、准备人数，L4 的聊天提示同一个存档同一个游戏日只说一次 | 进程还是原来那个，说明上一次请求的重启没有发生（Supervisor 拒绝了或还没做），不是“重启后又卡住”。再请求一次，Supervisor 会按同一天两次 L5 进入 HALTED |
| 聊天 `!admin` 和 IP 直连 | 环境变量 `ALLOW_IP_CONNECTIONS` 是开，或者游戏里的实际设置是开或读不到，都按“IP 直连开着”处理，`Chat.AdminRequiresSteam=true` 时拒绝 `!admin` | 启动脚本改 `startup_preferences` 可能失败，只看环境变量会误以为 IP 直连关了；拿不准时按更安全的一边算 |
| 读不到在线玩家名单 | 按“有玩家在线”处理：过夜结算用 600 秒的门槛，最多到 L4，不自动重启 | 读不到就重启可能让在线的人丢掉这一天 |

## 规格里有、没有实现的

| 规格 | 现在的做法 | 原因 |
|---|---|---|
| §8.3 Manager 发 `coop_load` 命令，失败重试 3 次后进入 HALTED，以 UDP 24642 在监听作为成功的判据 | 做了，做法不同：没有 `coop_load` 命令，加载还是 HostGuard 在游戏进程里做（`CoopAutoLoader`，进程内最多 3 次）。Supervisor 看结果：HostGuard 自己开始加载了但没成功（放弃、超过 `SUPERVISOR_COOP_LOAD_TIMEOUT` 秒、或 `RUNNING` 了但 UDP 24642 60 秒没在监听），就重启游戏再试，最多 `SUPERVISOR_COOP_LOAD_RETRIES` 次（默认 2），还不行就发 `coop_load_failed` 并进 HALTED。HostGuard 没有自己开始加载（没有存档、关了自动加载、有人在 VNC 操作）时只通知。UDP 检查只在装了 HostGuard、`ALLOW_IP_CONNECTIONS` 不是 false 时做，`SUPERVISOR_COOP_UDP_CHECK=false` 可关 | 加载只能在游戏进程里做，不需要跨进程发命令。不是 HostGuard 自己加载的情况，重启也解决不了，所以只通知。我们认为关了 IP 直连时游戏不开 UDP 24642（没在游戏里验证），那时看端口会把正常的服务器当成失败 |
| §8.4 重启后读存档失败，自动回退到最近的有效备份 | 做了，**默认关**（`SUPERVISOR_AUTO_ROLLBACK=false`）。只在联机加载重试完、每次都是 HostGuard 报告同一个存档加载失败时才回退；用的是这个存档最新的、检查过能打开、而且和坏存档不一样的 `daily`/`season-end` 备份；回退前当前存档照常备份到 `pre-restore/`；每 `SUPERVISOR_AUTO_ROLLBACK_WINDOW` 秒（默认 24 小时）最多一次；换回的存档也不行就 HALTED。第四轮起：存档上次正常加载以后软件变了（镜像、游戏、SMAPI、HostGuard、规则表、模组组合），或者还没有正常加载的记录，就不回退（`software_changed`、`no_baseline`），直接 HALTED；`SUPERVISOR_AUTO_ROLLBACK_SOFTWARE_CHECK=false` 可关掉这个比较 | 自动判断“存档坏了”很难做准，判断错了会用旧存档覆盖进度，所以默认关，条件也定得严。更新之后存档读不出来，多半是新软件的问题，换回旧存档没用，还会丢掉进度 |
| §8.5 保留上游 `backup.sh` 入口，内部转调 Manager | 做了：容器在运行、Supervisor 开着时，`./backup.sh` 调 `cli.js backup-now`（备份在 `data/backups/hostguard/manual/`，只备份当前存档）；否则或加 `--legacy` 时和上游一样（`./backups/`，留 7 份）。上游面板的自动备份（`ENABLE_AUTO_BACKUP`）照旧 | Supervisor 打包前会等存档写完、打包后会检查；容器没开时还能用老办法 |
| §13 `update.sh` 先备份，升级后跑冒烟测试，失败自动回滚到上一个镜像标签 | 做了：构建前把 `:local` 另打标签（第四轮起是 `:candidate-prev`，只有通过检查的镜像才会变成 `:previous`，见 `data/.update-state`；`docker compose up -d` 失败也换回），启动后最多等 `UPDATE_SMOKE_TIMEOUT` 秒（默认 600）看游戏在运行、联机已打开（`cli.js smoke-check`）；不通过就换回 `:previous` 再启动，退出码非 0。**只退回镜像，不退回 git 代码**（打印 `git checkout` 命令）。`--no-smoke`、`--no-rollback` 可关 | 改动工作目录里的代码可能丢掉用户自己的修改，所以只提示命令。冒烟测试不等玩家加入，没法在脚本里可靠地模拟 |
| §7.7、§14.1 `festival.warpLeadMinutes`（提前入场的游戏分钟数）、`festival.parkTile`（节日里的站位） | 做了，叫 `Festival.WarpLeadMinutes`、`Festival.ParkTile`、`Festival.ParkTileByFestival`（组名单数，因为 `Festivals` 已经是第一批的节日开关），默认都关（`0`、`null`、`{}`），节日照第一批的方式进行。`WarpLeadMinutes` 大于 0 时：有玩家在线，房主在节日开放时间自己先进场，不等玩家都到入口；没人在线什么都不做。站位：进场后、主活动开始前、没有菜单挡着时把房主放到指定格子一次 | 游戏不让任何人在开放时间之前进节日（会弹回“节日正在准备中”，开放、关闭时间在游戏节日数据的 `conditions` 里），所以“开始前 N 分钟进场”做不到，最早只能开放就进，N 设成多少效果都一样；规格默认 10 会改变已经在用的第一批做法，而两种做法都没在游戏里比较过，所以默认 0。站位的格子要逐个节日在游戏里找，不能给默认值。两项都没在游戏里验证过 |
| §7.13 BotClient 模式 | 没做。e2e 测试台的 T2 场景由你提供测试客户端和驱动程序（`E2E_BOT_CMD`），没有时显示为“跳过” | 要再做一个能自动加入、睡觉、推进对话的客户端模组，工作量大，而且只给测试用 |
| §9.1 指纹点开看截图 | 没做。面板能看状态快照（“保存当前快照”/`dump_snapshot`） | 截图要在游戏进程里抓画面（服务器没有真正的显示器），和 M7 截图兜底一起推迟 |
| §10.1 空闲冻结的档 1（暂停 + 降低更新频率） | 没做。只有档 0（游戏自己暂停，默认）和档 2（`IDLE_FREEZE`，默认关） | 没人在线时游戏已经暂停，上游的低性能模式（`LOW_PERF_MODE`、`TARGET_FPS`）已经能降低占用 |
| §8.6 邮件（SMTP）通知 | 没做。通知渠道有通用 webhook、Discord、Telegram | 发邮件要在容器里放 SMTP 账号密码，还要处理加密连接、退信和各家邮箱的限制，多一份要保管的凭据。需要邮件时，把 `NOTIFY_WEBHOOK_URL` 指向一个能转发邮件的服务（很多邮件服务和自动化平台都提供“收到 webhook 就发邮件”） |
| §7.10、§9.1 安全模式下从面板临时让房主进节日 | 没做。`SafeMode.FestivalAttend=false`（默认）时，安全模式下节日策略固定是“跳过”，面板临时设的节日策略（`set_policy`）这时不起作用；要让房主进节日，只能把 `SafeMode.FestivalAttend` 改成 `true` 再重启游戏。`SafeMode.FestivalAttend=true` 时，安全模式下节日照常按配置和面板的临时策略。事件（过场）策略不受安全模式影响 | `SafeMode.FestivalAttend=false` 时 HostGuard 在安全模式里不看节日的临时策略，固定跳过（`HostGuardEngine.EffectiveFestivalPolicy`）。安全模式本来就是 L5 重启后“少做事、先稳住”的状态，再开一个从面板临时放开的口子，要另外定义它和安全模式退出、策略过期的关系，并在游戏里测试；在那之前，需要时改配置并重启 |
| §8.7 指标名 `manager_*` | 叫 `supervisor_restarts_total`、`supervisor_backup_last_success_timestamp`、`supervisor_coop_load_seconds`，其余和规格一样 | 规格的 Manager 在这里叫 Supervisor（见 [spec-errata.md](spec-errata.md) 第 10 条） |
| §14.1 `policy.neverChoose` 默认关键词 | 多了“卖” | 卖东西和买东西一样可能造成损失 |
