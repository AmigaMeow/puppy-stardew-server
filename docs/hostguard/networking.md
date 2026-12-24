# 组网：让朋友连上服务器

这份文档讲三件事：选哪种部署形态、每种怎么配、怎么确认别人真的连得上。

相关文件：

| 文件 | 作用 |
|---|---|
| `docker-compose.yml` | 主文件。默认就是 `direct`（直连） |
| `docker-compose.relay.yml` | 中继附加文件，里面只有 frpc 一个服务，只在 `relay-frp` profile 下启动 |
| `docker/relay/frpc.toml.tpl` | frpc 配置模板（frp v0.72.1） |
| `docker/relay/frpc-entrypoint.sh` | frpc 容器的启动检查脚本 |
| `docker/relay/set-token.sh` | 在游戏主机上写入中继令牌 |
| `relay/vps/` | 放到 VPS 上用：`docker-compose.vps.yml`、`frps.toml.tpl`、`install-vps.sh`、`uninstall-vps.sh` |
| `tools/check-exposed-ports.sh` | 检查宿主机发布了哪些端口，管理端口有没有对外开放 |
| `tests/test-relay.sh` | 离线测试 |

## 1. 先记住三条

1. **游戏端口固定是 24642/UDP。** 电脑版客户端“输入 IP 加入”时只填 IP、不填端口，所以对外的那个端口必须是 24642。网上有主机商说可以填“IP:端口”，我们没有实测，不依赖它。
2. **只有 24642/udp 需要让朋友访问。** 面板（18642）、VNC（5900）、指标（9090）、Supervisor API（18701，只在容器内 127.0.0.1）、manager（18700，不发布）都不应该对公网开放，更不能经中继转发。
3. **IP 直连要打开。** 环境变量 `ALLOW_IP_CONNECTIONS` 默认 `true`，启动时会确保游戏设置里允许 IP 连接。设成 `false` 后谁也无法用 IP 加入。用 IP 直连进来的玩家没有 Steam 身份。

## 2. 选择部署形态

| 形态 | 适合 | 需要什么 | 状态 |
|---|---|---|---|
| `direct`（默认） | 服务器有公网 IP（云主机），或家里路由器能做端口转发、而且不是 CGNAT | 放行并转发 24642/udp | 已实现 |
| `relay-frp`（简写 `relay`） | 服务器在家里或内网，没有公网 IP、是 CGNAT，或者不想暴露家里的 IP | 一台自己的 VPS，上面跑 frps；游戏这边跑 frpc | 已实现 |
| `relay-wg` | 同上，想用 WireGuard 隧道 | — | **暂缓**，只有本文第 9 节的说明 |
| `overlay` | 几个朋友组私网（Tailscale、Headscale、ZeroTier） | 每个玩家都装客户端 | **暂缓**，只有本文第 9 节的说明 |

怎么选：

- 用云主机跑服务器 → `direct`。
- 在家里跑，先按第 3.2 节判断是不是 CGNAT。不是 CGNAT 而且能改路由器 → `direct` 加端口转发；是 CGNAT 或改不了路由器 → `relay-frp`。
- `relay-frp` 的 VPS 选离**玩家**近的机房。所有游戏流量都会多绕一次 VPS，延迟大约是“玩家到 VPS”加“VPS 到你家”。

## 3. direct（默认）

### 3.1 启动

什么都不用加：

```bash
docker compose up -d
```

主文件把游戏端口发布成 `24642:24642/udp`（所有地址）。

### 3.2 NAT 和端口转发检查清单

按顺序检查，每一步都过了再看下一步：

1. **服务器上游戏在监听。** 在宿主机上：
   ```bash
   sudo ss -lunp | grep 24642
   ```
   应该看到 24642（Docker 发布的端口，进程可能显示为 docker-proxy 或者什么都不显示，这都正常）。也可以看面板首页或 `docker logs puppy-stardew` 里游戏是否已经进入联机。
2. **宿主机防火墙放行了 24642/udp。** 例如 ufw：`sudo ufw allow 24642/udp`；firewalld：`sudo firewall-cmd --permanent --add-port=24642/udp && sudo firewall-cmd --reload`。注意：Docker 发布的端口会绕过 ufw 的规则，所以“ufw 里没放行也能连上”是正常现象；反过来，ufw 里拒绝也拦不住 Docker 发布的端口。管理端口要靠绑定 127.0.0.1 来保护（第 6 节），不要指望 ufw。
3. **云主机：安全组放行 24642/udp。** 阿里云、腾讯云、AWS、Azure 等都有一层“安全组/网络安全组”，和系统防火墙是两回事，两边都要放行。
4. **家里：路由器端口转发。** 在路由器管理页面找“端口转发 / 虚拟服务器 / NAT 映射”，加一条：外部端口 24642、内部端口 24642、协议 UDP、内部 IP 是跑服务器那台电脑的局域网 IP（建议在路由器里给它固定 IP）。
5. **家里：是不是 CGNAT。** 打开路由器管理页面看“WAN 口 IP”，再在同一个网络里的电脑上打开任意一个“查看我的 IP”的网站，两个数对比：
   - 一样 → 你有公网 IPv4，端口转发能用。
   - 不一样，或者 WAN 口 IP 在 `100.64.0.0` 到 `100.127.255.255` 之间，或者是 `10.x`、`172.16-31.x`、`192.168.x` → 你在运营商的 NAT（CGNAT）后面，端口转发没用，请用 `relay-frp`，或者打电话问运营商能不能给公网 IP。
   - 光猫也在做路由（“光猫拨号 + 路由器再拨一层”）时，要在光猫上也做一次转发，或者把光猫改成桥接。
6. **从外面测一次**（第 7 节）。

### 3.3 公网 IP 会变怎么办

家里宽带的公网 IP 经常变。可以用路由器自带的 DDNS，把一个域名指向家里的 IP；但游戏客户端只认 IP，玩家每次都要先查一下当前 IP。IP 变得频繁的话，`relay-frp` 更省事：玩家永远填 VPS 的 IP。`PUBLIC_IP` 环境变量只影响面板上显示的联机地址。

## 4. relay-frp（自己的 VPS 中转）

原理：VPS 上的 frps 在公网监听 24642/udp；家里的 frpc 主动连 VPS（TCP，默认 7000 端口，TLS 加密，令牌认证），把收到的 UDP 包转给本机游戏的 24642。玩家填 **VPS 的 IP**。家里不需要公网 IP，也不需要做端口转发。

版本：frp **v0.72.1**，两个镜像都钉死了标签和摘要：

- `fatedier/frpc:v0.72.1@sha256:3029c5c8e8bed962eecedcda1d31b42b2be09c056ca33178c2b0c91155d2b3b6`
- `fatedier/frps:v0.72.1@sha256:046bd956b6c3cae4ce0756081536ec09d2fe797b4e55a0dcea3e8b63123a6b1a`

（摘要是 2026-12-16 从 Docker Hub 读的；配置项都对照过 v0.72.1 标签下的官方 `conf/*_full_example.toml` 和源码。）

### 4.1 VPS 端（大约 5 分钟）

VPS 要求：Linux、x86-64 或 ARM 都行（frp 镜像是多架构的），有公网 IPv4，能装 Docker。

1. 把仓库里的 `relay/vps/` 整个文件夹复制到 VPS，例如：
   ```bash
   scp -r relay/vps root@<VPS的IP>:/root/puppy-relay-src
   ```
2. 在 VPS 上运行：
   ```bash
   cd /root/puppy-relay-src
   sudo ./install-vps.sh                  # 已经装好 Docker 时
   sudo ./install-vps.sh --install-docker # Debian/Ubuntu 上顺便装 Docker
   ```
   脚本会：
   - 把文件装到 `/opt/puppy-relay/`（目录权限 700）；
   - **只在第一次**生成令牌：`openssl rand -hex 32`（没有 openssl 时读 `/dev/urandom`），64 个十六进制字符，存在 `/opt/puppy-relay/frp_token`，权限 600、归 root（frps 在容器里是没有任何特权的 root，只能读自己的文件）。**默认不显示令牌**；
   - 如果 ufw 或 firewalld 正在运行，放行 `24642/udp` 和控制端口（默认 `7000/tcp`），并把加了哪些规则记到 `install.state`。脚本**不会**替你打开一个原本关着的防火墙（避免把 SSH 也关在外面）；
   - 启动 frps 容器（`puppy-frps`，host 网络）。
   
   常用选项：
   - `--bind-port 443`：控制端口改成 443（有些网络只放行常见端口）。不能用 24642。
   - `--allow-from 203.0.113.7`：控制端口只允许这个来源（填你家的公网 IP；家里 IP 会变的话别用）。
   - `--ipv6`：同时监听 IPv6。
   - `--rotate-token`：换新令牌（旧令牌立刻失效，游戏主机要重新写入）。
   - `--show-token`：最后把令牌打印出来。只在没法用第 4.2 节的管道方式时用，打印后不要截图、不要发到群里。
   
   重复运行是安全的：令牌和上次的选项都会保留。
3. **云厂商安全组**里放行 `24642/udp` 和控制端口（默认 `7000/tcp`），SSH 保持原样。其他端口都不要开。
4. 检查：
   ```bash
   cd /opt/puppy-relay && docker compose -f docker-compose.vps.yml ps
   docker logs puppy-frps
   ```

卸载：`sudo /opt/puppy-relay/uninstall-vps.sh`（停止容器，删除脚本当初加的防火墙规则，保留文件和令牌）；加 `--purge` 连目录和令牌一起删。安全组里的规则需要你自己去删。Docker 本身不会被卸载。

### 4.2 游戏主机端（大约 5 分钟）

在项目根目录：

1. 把令牌从 VPS 复制过来，**不经过屏幕**：
   ```bash
   ssh root@<VPS的IP> cat /opt/puppy-relay/frp_token | ./docker/relay/set-token.sh
   ```
   或者直接运行 `./docker/relay/set-token.sh`，再粘贴令牌（输入时不显示）。令牌写到 `./data/relay/frp_token`：文件权限 644，所在目录 `./data/relay/` 权限 700（frpc 容器里没有任何特权，靠 644 才读得到；目录 700 挡住宿主机上的其他用户）。`data/` 已经在 `.gitignore` 里，不会被提交。令牌不能放在命令行参数里，脚本会拒绝。
2. 在 `.env` 里加：
   ```bash
   FRP_SERVER_ADDR=<VPS的公网IP或域名>
   FRP_SERVER_PORT=7000
   ```
3. 启动：
   ```bash
   docker compose -f docker-compose.yml -f docker-compose.relay.yml --profile relay-frp up -d
   ```
   `--profile relay` 也可以，效果一样。
4. 检查：`docker logs puppy-frpc`，能看到 `login to server success` 和 `[puppy-stardew-udp] start proxy success` 就说明隧道通了；VPS 上 `docker logs puppy-frps` 能看到 `new proxy [puppy-stardew-udp] type [udp] success`。
5. 告诉朋友：加入游戏时填 **VPS 的 IP**。

想以后直接 `docker compose up -d`（例如 `update.sh` 就是这么调用的）也带上中继，可以在 `.env` 里加：

```bash
COMPOSE_FILE=docker-compose.yml:docker-compose.relay.yml
COMPOSE_PROFILES=relay-frp
```

（Windows 上 `COMPOSE_FILE` 的分隔符是 `;`。）

### 4.3 frpc 的启动检查

`frpc-entrypoint.sh` 在启动 frpc 之前检查：`FRP_SERVER_ADDR`、`FRP_SERVER_PORT`、`FRPC_LOCAL_IP` 格式对不对，令牌文件在不在、是否至少 16 个字符、是否只有一行。有问题就打印中文和英文的原因并退出（退出码 64），**不会**带着错误配置启动。然后运行 `frpc verify` 检查配置（失败退出码 65）。令牌永远不打印，只检查长度。

frpc 的配置里：只有一条 UDP 转发（本地 24642 → VPS 24642）；没有开 frpc 的管理接口（`webServer`），也关了指标端口；`loginFailExit = false`，VPS 晚开机也会一直重试；控制连接用 TLS。

VPS 的 frps 配置里：`transport.tls.force = true`（只收加密连接）；`allowPorts` 只有 24642、`maxPortsPerClient = 1`，所以**就算令牌泄露，别人也只能占用 24642，开不了 VPS 上别的端口**；frps 的面板（dashboard）、指标、HTTP 虚拟主机、KCP、QUIC 都没有配置，保持关闭。

已知不足：frpc 默认不校验 frps 的证书（这是 frp 的默认行为），理论上有人能在中间冒充 VPS。要防这个，需要自己签 CA 并配置 `transport.tls.trustedCaFile`，本项目没有做，属于进阶加固。

### 4.4 frpc 和游戏容器怎么连：网络模式

`FRPC_NETWORK_MODE` 控制 frpc 容器用哪种网络：

| 取值 | 说明 |
|---|---|
| `service:stardew-server`（默认） | frpc 和游戏容器共用网络，游戏就在 `127.0.0.1:24642`。宿主机上不多开端口，Windows/macOS 的 Docker Desktop 也能用。 |
| `host` | frpc 用宿主机网络，经主文件已发布的 `24642/udp` 访问游戏。只建议 Linux 用。 |

**默认模式要注意游戏容器重启和重建：**

- 游戏容器**重启**（崩溃后 Docker 自动重启、Supervisor 让游戏退出后容器重启等）时，Docker 会给它一个新的网络空间，frpc 还留在旧的、已经空了的网络空间里，连不到游戏。所以启动脚本带了一个看门狗：`FRPC_NETNS_WATCHDOG`（默认 120 秒），连续这么久在自己的网络里看不到任何程序占用 UDP 24642，frpc 就自己退出，Docker 再把它拉起来，这时就进到游戏容器新的网络里了。游戏本身启动比较慢时（下载、SMAPI 加载），看门狗也可能让 frpc 重启一次，这是无害的。设 `0` 关闭看门狗。`host` 模式下看门狗不起作用。
- 游戏容器被**重建**（删掉再新建，例如面板上的“重建容器”按钮，或只用主文件执行 `docker compose up -d --force-recreate`）时，frpc 跟不上，会一直起不来。处理方法：重新执行一次第 4.2 节第 3 步的命令；或者在 `.env` 里按上面的方法设置 `COMPOSE_FILE`/`COMPOSE_PROFILES`；或者在 Linux 上改用 `FRPC_NETWORK_MODE=host`（这个模式不受重启和重建影响）。
- 用两个 `-f` 文件执行的 compose 操作（例如 `restart stardew-server`）会顺带重启 frpc（`depends_on` 里的 `restart: true`，需要 Docker Compose v2.17 以上）。

### 4.5 断线与重连

- frpc 和 VPS 之间断了以后，frpc 会自己重连（frp v0.72.1 源码里重试间隔从 1 秒开始翻倍，最长 20 秒；第一次登录前最长 10 秒），frpc 进程挂了由 Docker 的 `restart: unless-stopped` 拉起。
- 隧道断开期间，已经在游戏里的玩家会怎样（是等一会儿就恢复，还是被踢回标题画面），**我们没有实测**。规格 §11.5 要求的“杀掉隧道进程，30 秒内恢复，并记录游戏会话表现”需要在真实环境里做一次，结果记在 `docs/hostguard/launch-checklist.md` 一类的验收记录里。

### 4.6 令牌的管理

- 令牌只存在两个文件里：VPS 的 `/opt/puppy-relay/frp_token`（权限 600，归 root）和游戏主机的 `./data/relay/frp_token`（文件 644，目录 `./data/relay/` 700）。frpc 和 frps 都去掉了全部 capability（`cap_drop: ALL`），**不加** `DAC_READ_SEARCH`：在 Docker 默认的 seccomp 设置下，它还会放开 `open_by_handle_at`，这是已知的读取宿主机文件的办法。frps 只额外保留 `NET_BIND_SERVICE`（控制端口小于 1024 时才用得到）。
- 旧版本的 `set-token.sh` 把令牌写成 600。升级后 frpc 如果报“令牌文件存在但读不了”，重新运行一次 `./docker/relay/set-token.sh`，或者在宿主机上 `chmod 644 data/relay/frp_token`（目录保持 700）。两边都通过 Docker secret（容器里的 `/run/secrets/frp_token`）交给 frp，**不放在环境变量里**（环境变量用 `docker inspect` 就能看到），不写进镜像，不写进配置文件，日志里不打印。
- 换令牌：VPS 上 `sudo ./install-vps.sh --rotate-token`，再在游戏主机上重新执行第 4.2 节第 1 步，然后
  `docker compose -f docker-compose.yml -f docker-compose.relay.yml --profile relay-frp up -d --force-recreate frpc`。
- 想放在别的位置：游戏主机上设 `FRP_TOKEN_FILE=/路径/文件`（`set-token.sh` 和 compose 都认这个变量）。

## 5. IPv6

- **frp 配置里的 IPv6 地址不加方括号。** frp 自己拼接“地址:端口”。`FRP_SERVER_ADDR=2001:db8::1` 是对的；写成 `[2001:db8::1]` 也行，启动脚本会自动去掉方括号。
- **frps 监听 IPv6：** `install-vps.sh --ipv6`，会把 `FRPS_BIND_ADDR` 设成 `::`，在 Linux 默认设置下同时收 IPv4 和 IPv6。
- **docker compose 端口写法里要加方括号：** 例如 `"[::1]:18642:18642"` 只绑本机 IPv6。`PANEL_BIND_HOST` 一类变量填 IPv6 时也要带方括号（`PANEL_BIND_HOST=[::1]`）。
- **浏览器地址要加方括号：** 例如 `http://[2001:db8::1]:18642`。
- **游戏客户端的 IP 输入框能不能填 IPv6，我们没有验证。** 最稳的做法是给玩家一个 IPv4 地址。家里只有 IPv6 公网、没有公网 IPv4 时，正好用 `relay-frp`：玩家连 VPS 的 IPv4，frpc 可以通过 IPv6 连到 VPS（`FRP_SERVER_ADDR` 填 VPS 的 IPv6 地址，VPS 用 `--ipv6` 安装）。如果你实测了 IPv6 直连，欢迎把结果补到这里，带不带方括号都试一下。
- 用域名时，`FRP_SERVER_ADDR` 可以直接填域名；只给了 AAAA 记录的域名在没有 IPv6 的网络里会连不上。

## 6. 只开放游戏端口：管理端口的保护

主文件里管理端口的默认绑定：

| 端口 | 用途 | 默认绑定 | 变量 |
|---|---|---|---|
| 24642/udp | 游戏 | 所有地址（必须） | — |
| 18642/tcp | Web 面板 | **所有地址** | `PANEL_BIND_HOST` |
| 5900/tcp | VNC | **所有地址** | `VNC_BIND_HOST` |
| 9090/tcp | 指标 | 127.0.0.1 | `METRICS_BIND_HOST` |
| 18701 | Supervisor API | 不发布，只在容器内 127.0.0.1 | — |
| 18700 | stardew-manager | 不发布 | — |

公网服务器上建议在 `.env` 里加：

```bash
PANEL_BIND_HOST=127.0.0.1
VNC_BIND_HOST=127.0.0.1
```

然后用 SSH 隧道访问：`ssh -L 18642:127.0.0.1:18642 用户@服务器`，浏览器打开 `http://127.0.0.1:18642`。

检查当前配置：

```bash
tools/check-exposed-ports.sh
```

它会读 `docker-compose.yml`（和存在时的 `docker-compose.relay.yml`），按 `.env` 和当前环境变量展开 `${...}`，列出每个发布到宿主机的端口；面板、VNC、指标、Supervisor API、manager 端口绑在所有地址上时给出警告，退出码 1；没问题退出码 0；读不了文件退出码 2。它还会检查 `docker/relay/frpc.toml.tpl` 里是不是只转发了 24642/udp。需要 python3 和 PyYAML（Debian/Ubuntu 包名 `python3-yaml`）；没有 PyYAML 时可以加 `--docker`，改用 `docker compose config` 的结果。

这个工具只看配置。要看此刻实际在监听什么，在宿主机上运行 `sudo ss -lntup`；在 VPS 上同样运行，应该只看到 SSH、控制端口（默认 7000）和 24642/udp。

中继模式下，VPS 上只有 24642/udp 对玩家开放，面板等管理端口不经过中继；但家里那台机器上，主文件的端口发布仍然生效，所以上面的建议同样适用（尤其是局域网里有别人的时候）。

## 7. 怎么确认别人连得上

UDP 没法用“ping 一下端口”或浏览器来测，按下面几种方法，从简单到直接：

1. **看服务器在不在监听**：
   - 游戏主机：`sudo ss -lunp | grep 24642`
   - VPS（中继模式）：`sudo ss -lunp | grep 24642`，应看到 frps；`docker logs puppy-frps` 里有 `new proxy [puppy-stardew-udp] type [udp] success`。
2. **看包能不能到**：在服务器（或 VPS）上抓包：
   ```bash
   sudo tcpdump -ni any udp port 24642
   ```
   让外面的朋友（必须是**另一个网络**，例如用手机流量开热点的电脑）发一个测试包：
   ```bash
   echo test | nc -u -w1 <服务器或VPS的IP> 24642
   ```
   抓包窗口里出现这个包，就说明防火墙、安全组、端口转发都通了。游戏会忽略这个包，不影响运行。在中继模式下，可以同时在 VPS 和家里的游戏主机上抓包，看包是在哪一段丢的。
   注意：在家里的局域网里用公网 IP 测自己，很多路由器不支持“回环”，测不通不代表外面也不通。
3. **真正加入一次**：用电脑版客户端“合作 → 加入 → 输入 IP”，填服务器 IP（中继模式填 VPS 的 IP），只填 IP、不填端口。
4. **记录延迟**：玩家那边 `ping <服务器或VPS的IP>`；中继模式下再在家里 `ping <VPS的IP>`，两段加起来大约就是游戏延迟。规格要求记录 RTT，可以把数字记到验收记录里。VPS 可能禁 ping，这时看不到结果不代表网络不通。

连不上时按这个顺序查：游戏是否已经在联机状态（面板/日志） → `ALLOW_IP_CONNECTIONS` 没被设成 `false` → 第 3.2 节清单 → 中继模式看两边的 frp 日志（令牌不对时 frpc 会一直登录失败、看不到 `login to server success`） → 客户端和服务器的游戏版本是否一致。

## 8. 手机玩家用 IP 加入

- 星露谷手机版的联机是官方的隐藏实验功能，需要先在标题画面按官方移动端联机指南解锁（指南里的步骤是按顺序点标题画面上的叶子），然后只能用“输入 IP”的方式加入。具体步骤以官方指南为准，我们没有在真机上验证。
- 填服务器的 IP（中继模式填 VPS 的 IP），不填端口。
- 1.6 起联机要求**版本号和构建号都一致**。有玩家反映 iOS 版 1.6.15 的构建号和电脑版不同，一直卡在“连接中”。安卓是否同样不一致，未确认。连不上先对比两边的构建号。
- Apple Arcade 版不支持联机。手机装不了 SMAPI，任何需要客户端也装的 mod，手机玩家都用不了（服务器自己的 mod 不受影响）。
- 主机版（Switch、PlayStation、Xbox）不能和电脑版联机。
- 和电脑版一样，需要 `ALLOW_IP_CONNECTIONS=true`（默认）。

## 9. 为什么暂缓 relay-wg 和 overlay

规格 v0.1 里列了 `relay-wg`（VPS 当 WireGuard 端点加 DNAT）和 `overlay`（Tailscale/Headscale/ZeroTier）。可行性评估建议先推迟，这一版只做 `direct` 和 `relay-frp`，原因：

- **relay-wg 要动的东西多，出错难查。** 需要 VPS 内核支持 WireGuard、开 IP 转发、写 iptables/nftables 的 DNAT 规则；还要让回包也走隧道（策略路由或 SNAT），否则游戏主机会把回包直接从家里的线路发出去，玩家收不到。这些规则和 Docker 自己的 iptables 规则、云主机的网络设置互相影响，不同发行版写法也不同。它比 frp 省的那点开销，对 2～8 人的星露谷不明显。
- **relay-frp 已经覆盖了同样的场景**（家里没公网 IP、CGNAT），全部在容器里，装卸都是一条命令，有令牌、有端口白名单。
- **overlay 要每个玩家都装客户端**、加入同一个私网，手机玩家也要装，对“把 IP 发给朋友就能玩”的目标不友好；Tailscale 的协调服务器不是开源的（Headscale 是自托管的替代），不适合内置到项目里。
- 两者都还没有端到端测试手段。

如果你自己想用 overlay：服务器所在的机器（宿主机）加入 Tailscale 等私网后，`direct` 形态不用改任何配置，玩家加入同一个私网后填服务器的私网 IP 即可（例如 Tailscale 的 `100.x.y.z`）。这条路本项目不提供脚本，也不做测试。以后如果实现 `relay-wg`，按规格写在 `docker/relay/` 和 `relay/vps/` 下，并先按当时稳定版的官方文档核对语法。

## 10. 环境变量

游戏主机 `.env`（只在 `relay-frp` 时需要）：

| 变量 | 默认 | 说明 |
|---|---|---|
| `FRP_SERVER_ADDR` | 空（必填） | VPS 公网 IP 或域名；IPv6 带不带方括号都可以 |
| `FRP_SERVER_PORT` | `7000` | frps 控制端口（TCP），要和 VPS 上 `--bind-port` 一致 |
| `FRP_TOKEN_FILE` | `./data/relay/frp_token` | 令牌文件路径（宿主机上） |
| `FRPC_LOCAL_IP` | `127.0.0.1` | frpc 把游戏流量发到哪里，一般不用改 |
| `FRPC_NETWORK_MODE` | `service:stardew-server` | 见第 4.4 节；Linux 上可改 `host` |
| `FRPC_NETNS_WATCHDOG` | `120` | 秒，0 = 关闭；只在 `service:`/`container:` 模式下起作用 |
| `COMPOSE_FILE` / `COMPOSE_PROFILES` | 不设 | 可选，见第 4.2 节，让普通的 `docker compose up -d` 也带上中继 |

VPS 上的 `/opt/puppy-relay/.env` 由 `install-vps.sh` 生成（`FRPS_BIND_ADDR`、`FRPS_BIND_PORT`），要改请重新运行脚本。

## 11. 测试

```bash
bash tests/test-relay.sh
```

全部离线：语法检查；用示例变量渲染 frpc/frps 模板并用 Python `tomllib` 解析（Python 3.11 以下改用简单检查）；用 PyYAML 解析三个 compose 文件；用假的 `frpc` 程序和假的 `/proc/net/udp` 跑启动脚本和看门狗；在临时目录里跑 `install-vps.sh`/`uninstall-vps.sh`（不碰防火墙和 Docker）；用示例 compose 文件跑 `check-exposed-ports.sh`。

**没有覆盖、需要真实环境验证的：** 真正拉起 frpc/frps 容器、玩家经中继加入并走完一个游戏日、杀掉隧道后的恢复时间和游戏会话表现、ufw/firewalld 的真实规则、Docker Desktop 上的 `service:` 网络模式、手机和 IPv6 加入。
