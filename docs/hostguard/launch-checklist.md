# 上线清单（完整版）

按顺序做，每一项做完打勾。前提：[testing.md](testing.md) 第二部分已经在测试机上做完，`HostGuard.dll`、`HostGuard.Core.dll`、`rules.json`、`messages.json` 已经编译、复制到 `docker/mods/HostGuard/` 并提交进你们自己的仓库。

日常怎么管见 [runbook.md](runbook.md)，所有设置见 [config-reference.md](config-reference.md)。

---

## A. 选云服务器

- [ ] **地区**：选离大多数玩家最近的机房。先用各家的测速 IP 在手机和电脑上 ping 一下，选延迟最低的。
- [ ] **配置**：上游要求最低 2GB 内存，4 人以上推荐 2 核 4GB。磁盘至少 20GB（游戏、镜像、日志、按游戏日的备份、游戏快照；一份游戏快照大约是 `data/game` 的大小）。
- [ ] **系统**：Ubuntu 22.04 或 24.04 LTS，x86-64。
- [ ] **网络**：要能收 UDP。家里宽带没有公网 IP、或者云厂商挡 UDP 时，看 [networking.md](networking.md) 决定要不要用 `relay-frp`。
- [ ] **价格**：以下单当天官网为准，先买一个月试。

## B. 服务器安全设置（买完马上做，第一次启动前做完）

- [ ] 用 SSH 密钥登录，关掉密码登录。
- [ ] 云厂商防火墙入站**只开**：UDP 24642（所有人）、TCP 22（最好只填你自己的 IP）。用 `relay-frp` 中继时，要放行的是 VPS 上的 UDP 24642 和控制端口（默认 TCP 7000），家里那台不用做端口转发，见 [networking.md](networking.md) 第 4 节。
- [ ] **不要**对外开 5900（VNC）、18642（面板）、9090（指标）。Supervisor 接口 18701 本来就不发布。
- [ ] `.env` 里加（Docker 发布的端口会绕过 ufw，必须靠这两行）：
  ```
  PANEL_BIND_HOST=127.0.0.1
  VNC_BIND_HOST=127.0.0.1
  ```
  **一定在第一次启动前加好**：面板第一次打开时由访问者设置管理密码，谁先打开谁就能设。面板登录后就能重启游戏、恢复备份。
- [ ] 跑一次 `tools/check-exposed-ports.sh`，没有警告（退出码 0）。
- [ ] 用面板或 VNC 时从自己电脑开 SSH 隧道：
  ```
  ssh -L 18642:127.0.0.1:18642 -L 5900:127.0.0.1:5900 用户名@服务器IP
  ```
- [ ] VNC 密码：`VNC_PASSWORD` 留空时自动生成，在 `data/panel/vnc_password.txt`。

## C. 部署

- [ ] 装 Docker 和 Compose 插件（`docker compose version`）。
- [ ] `git clone` **你们自己的仓库**，确认 `docker/mods/HostGuard/` 里有两个 DLL、`rules.json`、`messages.json`。
- [ ] `cp .env.example .env && chmod 600 .env`。
- [ ] `./init.sh`（建 `data/` 目录并改权限）。
- [ ] 把测试通过的存档整个文件夹放进 `data/saves/Saves/`。
- [ ] 想固定加载某个存档就在 `.env` 设 `SAVE_NAME=存档文件夹名`。**它优先于 `config.json` 的 `SaveName` 和面板选的存档。**
- [ ] `.env` 里设 `ENABLE_CRASH_RESTART=true`（建议）。开着 Supervisor 时，这样 Supervisor 重启游戏只重启游戏进程；保持 `false` 的话每次重启都是整个容器重启，面板、Supervisor、中继都跟着重启，也更慢。
- [ ] `GAME_STOP_GRACE` 保持默认 20：`docker stop`、`docker compose down/restart` 时游戏有 20 秒自己退出（`docker-compose.yml` 的 `stop_grace_period` 是 `${STOP_GRACE_PERIOD:-40s}`，把 `GAME_STOP_GRACE` 调大时要在 `.env` 里把 `STOP_GRACE_PERIOD` 也调大，至少多 15 秒，给 Supervisor 等留出收尾时间）。
- [ ] 以后改了 `.env` 要 `docker compose up -d`；`docker compose restart` 不读新的 `.env`。
- [ ] 以后升级本项目（拉了新代码）要重新构建镜像：`./update.sh`（先 `git pull --ff-only`、备份 `data/saves`，再 `docker compose build` 和 `docker compose up -d`），或者手动 `git pull` 后 `docker compose up -d --build`。只 `docker compose up -d` 还是旧镜像，HostGuard 和脚本都不会更新。`./update.sh` 更新后会检查服务器能不能正常起来（最多等 `UPDATE_SMOKE_TIMEOUT` 秒，默认 600）；没起来就自动换回最后一个通过检查的镜像（只换镜像，git 代码不退回，脚本会打印退回代码的命令），退出码不是 0。脚本在构建之后被打断（Ctrl-C、SSH 断开）时会说明服务器是不是已经在用没检查过的新镜像，这时再运行一次 `./update.sh --no-pull`。脚本最后要是列出了“自动回退了存档”，照它说的去 `data/backups/hostguard/pre-restore/` 找原来的存档。不管结果如何，升级后照 J 节看一遍状态。
- [ ] 用 `relay-frp` 中继时：令牌由 `docker/relay/set-token.sh` 写到 `data/relay/frp_token`，文件权限 644、所在目录 700（frpc 容器没有任何特权，靠 644 才读得到）。从旧版本升级过来的，要重新跑一次 `set-token.sh`，否则中继报“令牌文件存在但读不了”。

## D. Steam 登录（只做一次）

- [ ] 专用账号，**自己买了星露谷**（家庭共享不行）。
- [ ] `.env` 填 `STEAM_USERNAME`、`STEAM_PASSWORD`，`docker compose up -d`，`docker logs -f puppy-stardew`。
- [ ] 要 Steam Guard 时：`docker attach puppy-stardew` 粘贴验证码回车，**Ctrl+P 再 Ctrl+Q** 退出。或者把验证码填到 `STEAM_GUARD_CODE` 再 `docker compose up -d`，成功后删掉。
- [ ] 看到 `✅ 游戏下载完成！`。
- [ ] **把 `STEAM_PASSWORD` 从 `.env` 删掉**，`docker compose up -d`，确认还能正常启动。登录会话存在 `data/steam`，以后 `./update.sh game` 只用用户名就会先试这个会话。

## E. 锁定游戏版本

服务器和所有玩家必须是同一个游戏版本，现在是 **1.6.15**（SMAPI 4.5.2），写在 `docker/versions.env`。

- [ ] 第一次下载完核对：SMAPI 日志开头那行是 `Stardew Valley 1.6.15`。Steam 下载的是当前版本，不一定是 1.6.15；不一样时先别继续，把测试机上能用的 Linux 版 `data/game` 复制过来。
- [ ] `data/logs/version-lock-status.txt` 显示一致；`data/logs/game-build-pin.txt` 已经自动记下 Steam build 编号（这个编号和手机上看到的版本号、build 号无关）。
- [ ] 决定版本不一致时怎么办（`VERSION_LOCK_ACTION`）：默认 `disable-hostguard`（这次不启用 HostGuard，回到原来的模组组合，玩家仍能玩）。想更严格就设 `stop`。
- [ ] `./update.sh game-snapshot` 做一份快照，把 `data/backups/game-snapshots/` 里的文件复制到服务器以外。**这是回到 1.6.15 的唯一办法。**
- [ ] 通知玩家：
  - 电脑（Steam）：没有可靠的禁止更新办法，官方出新版本时要尽快约好一起升级（[runbook.md](runbook.md) 第 7 节）。
  - iPhone：设置 → App Store → 关掉“App 更新”。
  - 安卓：Google Play 星露谷页面 → ⋮ → 关掉“启用自动更新”。

## F. 小屋

- [ ] 每个玩家要一间空小屋。原版最多 8 人，房主占 1 个。不够就在游戏里找罗宾建。
- [ ] 提醒玩家进游戏时选自己的角色。

## G. HostGuard 设置

改 `data/game/Mods/HostGuard/config.json`（第一次启动后才有），改完重启游戏：

- [ ] `TestMode` 是 `false`。
- [ ] `Chat.Admins` 填上管理员的**玩家 ID**（不填就没人能用 `!admin`）。只认 ID，不认名字（任何人都能起同样的名字），写了名字会被忽略。查 ID：管理员进游戏后在聊天里输入 `!whoami`，把显示的数字写成字符串，例如 `"Admins": ["-1234567890123456789"]`，改完重启游戏。注意：IP 直连开着（`ALLOW_IP_CONNECTIONS` 不是 false，默认是开的；`.env` 设了 false 但游戏里的 IP 直连设置还开着或读不到，也算开着）而 `Chat.AdminRequiresSteam` 保持默认 true 时，所有 `!admin` 命令都会被拒绝，因为用 IP 加入的人可以冒用管理员的 ID。所以默认配置下聊天里试 `!admin reload` 会被拒绝，这是正常的；同样的事用面板“房主状态”页的“重新加载规则”做（面板打不开时用命令文件，见 [runbook.md](runbook.md) 第 13 节）。要在聊天里用管理员命令，就关掉 IP 直连（并确认 SMAPI 日志里没有“游戏里 IP 直连还开着”的警告），或者明白风险后把 `Chat.AdminRequiresSteam` 改成 false，再用 `!admin reload` 试一下能不能用。
- [ ] 想要节日倒计时短一些就调 `*CountdownSeconds`（默认 300 秒；玩家也可以用 `!event` 跳过）。
- [ ] 其他保持默认。`Recovery.AllowRestart` 保持 `true`，否则 HostGuard 恢复不了时只能等人。
- [ ] `HOSTGUARD_PANEL_RULES_EDIT` 保持 `false`，规则表直接改文件（[rules-guide.md](rules-guide.md)）。
- [ ] `IDLE_FREEZE` 保持 `false`（[decisions.md](decisions.md)）。

## H. 备份

- [ ] 按游戏日的备份默认就开着（`BACKUP_ON_GAME_DAY=true`），每个存档留 14 份，季末永久保留。确认过完一个游戏日后 `data/backups/hostguard/daily/` 里有新文件。
- [ ] 上游的面板备份（`ENABLE_AUTO_BACKUP`）是另一套，可开可不开。
- [ ] **配异地备份**（`OFFSITE_BACKUP`，见 [runbook.md](runbook.md) 第 6 节）。面板“立即备份”后到目标位置确认文件到了。配不了时，至少每周手动复制一次：
  ```
  scp -r 用户名@服务器IP:路径/data/backups/hostguard ~/星露谷备份/
  ```
- [ ] **恢复演练**：在面板“HostGuard 备份”里恢复一份前一天的备份，进游戏确认日期对、玩家能进；再恢复回最新的。

## I. 通知

- [ ] 在 `.env` 填 Discord、Telegram 或通用 webhook 中的至少一种，`NOTIFY_SERVER_NAME` 填个好认的名字，`docker compose up -d`。
- [ ] 面板点“发送测试通知”，手机收到。
- [ ] 想清楚谁看通知、多久能处理。最要紧的是 `halted`、`coop_load_failed`，以及“卡住”通知（恢复升到 L4、恢复被关掉、停住的恢复等满 `Recovery.HoldMaxMinutes` 时才发；“本游戏日不再自动重启”是严重级别，见 [runbook.md](runbook.md) 第 4 节）。节日里、有玩家在线的过夜结算里（读不到在线名单时也算有玩家）卡住时不会自动重启，只发 L4 通知等人。

## J. 上线前验收（全部通过再公布）

- [ ] 面板“房主状态”：HostGuard `IDLE_PAUSED` 或 `ACTIVE`，心跳几秒前，“降级的游戏接口”是“无”，Supervisor `RUNNING`。
- [ ] 一部手机、一台电脑同时通过 IP 加入，一起玩完一个游戏日、一起睡觉，第二天正常；两边能看到对方的中文聊天。
- [ ] `docker compose restart stardew-server`（不开 VNC），两人都能直接重新加入。
- [ ] 面板“重启游戏”一次，玩家能重新加入，收到重启通知。
- [ ] 聊天里 `!status`、`!help` 有回复。
- [ ] 至少一个节日有真人参加并顺利结束（测试存档上测过也可以）。
- [ ] 恢复演练做过。
- [ ] 从外网（不是服务器自己）`nc -vz 服务器IP 18642` 和 `nc -vz 服务器IP 5900` 都连不上。

## K. 开服当天

在群里发：

- [ ] 服务器 IP（不加端口，默认 24642），游戏版本 1.6.15，“先别更新游戏”。
- [ ] **电脑**：合作 → 加入 → 输入 IP。
- [ ] **手机**：按官方移动端联机指南在标题画面解锁合作按钮，然后输入 IP。iPhone 第一次会弹“本地网络”权限，允许后再试一次。Apple Arcade 的 “Stardew Valley+” 不能联机。
- [ ] 聊天命令：`!help`、`!status`、`!unstick`（房主卡住时）、`!event`（节日里不想等倒计时）、`!restart`（投票重启；2 人以上在线时至少 2 票，两次之间至少隔 30 分钟）。
- [ ] 出问题找谁。
- [ ] 夏威夷宴会上服务器会往汤里放一个铱星级杨桃（照搬 JunimoServer）。
- [ ] 开服后头一周每天看一次面板的“最近事件”和“卡住指纹”，反复出现的情况照 [rules-guide.md](rules-guide.md) 加规则。
