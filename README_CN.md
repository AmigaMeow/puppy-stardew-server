<div align="center">

<table>
<tr>
<td width="30%" align="center">
  <img src="logo.png" alt="Puppy Stardew Server Logo" width="200"/>
</td>
<td width="70%">

# Puppy Stardew Server
## Docker 化的星露谷物语联机服务器

[![Docker Pulls](https://img.shields.io/docker/pulls/truemanlive/puppy-stardew-server)](https://hub.docker.com/r/truemanlive/puppy-stardew-server)
[![Docker Image Size](https://img.shields.io/docker/image-size/truemanlive/puppy-stardew-server)](https://hub.docker.com/r/truemanlive/puppy-stardew-server)
[![GitHub Stars](https://img.shields.io/github/stars/AmigaMeow/puppy-stardew-server)](https://github.com/AmigaMeow/puppy-stardew-server)
[![License](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

[English](README.md) | 中文

**面向部署与运维的 Web 面板、持久化存档与自动化联机方案**

</td>
</tr>
</table>

</div>

---

## 项目状态：活跃开发 · 完全开源

> **本项目恢复活跃开发，欢迎社区贡献**——bug 修复、安全补丁、**新功能**统统欢迎，参见 [CONTRIBUTING.md](CONTRIBUTING.md)。基于 **MIT 许可证**开源：可自由使用、修改、再分发，**包括商业用途**。

**这个项目是什么。** 一个 Docker 化的、**24/7 常驻的星露谷专用房主**。容器内运行真实游戏并充当联机房主，配合全新自研的开源模组 **HostGuard 1.0.0**、**Supervisor 监督进程** 与 **Web 管理面板**，适合日常休闲联机以及让世界 24 小时无人值守保持在线。

**架构现状与 HostGuard 改进。** 星露谷本身没有官方“无头专用服务器”——**房主是一个完整的游戏参与者**，当游戏夺走房主控制权（节日、婚礼、不可跳过的过场、弹窗）时，传统方案容易卡住，且旧版 `ServerAutoLoad` 重启后常需通过 VNC 手动重新加载才能初始化联机。现在内置的 **HostGuard（MIT，改编自 JunimoServer）** 已针对这些痛点做了系统性修复：
- **免 VNC 自动联机加载**：启动时直接以联机房主模式（`multiplayerMode = 2`）加载存档并校验 `UDP 24642` 监听；
- **节日 / 婚礼 / 过场自动化与卡住恢复**：覆盖 8 个主节日进场、倒计时（支持玩家 `!event` 跳过）、主活动启动、离场及超时强退兜底，并提供 L0–L5 分级卡住恢复与安全模式；
- **外部 Supervisor 守护**：心跳监控、卡死受限重启与 `HALTED` 保护、按游戏日及季末自动备份、Discord/Telegram/Webhook 告警，以及 Web 面板“房主状态”页。

详见 [`docs/hostguard/`](docs/hostguard/README.md) 与 [KNOWN_ISSUES.md](KNOWN_ISSUES.md)。如你仍希望使用旧版模组组合，只需在 `.env` 设置 `HOSTGUARD_ENABLED=false` 即可无损切回。

**最适合的场景：** 想要一个 24/7 持久世界、支持跨平台（PC / Mac / 安卓 / iOS）通过 IP 直连或 frp 中继联机的朋友群与社区部署。

---

## 项目概述

Puppy Stardew Server 将 Stardew Valley、SMAPI 和一组面向服务器运行场景的模组整合到 Docker 部署流程中，目标是提供一个可重复部署、可持久化、可运维的联机服务器方案。

项目同时支持一键脚本和手动 Docker Compose 部署。部署完成后，日常操作可以尽量通过 Web 面板完成，包括状态查看、日志筛选、存档管理、备份恢复、配置修改以及模组处理，而不是反复进入容器手工排查。

## 项目架构

运行时以单个游戏容器为核心，配合持久化目录保存存档、日志、备份、面板状态和自定义模组。Web 面板与自动化脚本和游戏进程协同工作，用于降低服务器部署后的维护成本。

```mermaid
graph TB
    subgraph "客户端层"
        PC[PC玩家]
        Mobile[iOS/Android玩家]
        Console[主机玩家]
    end

    subgraph "网络层"
        FW[防火墙<br/>端口 24642/UDP]
        VNC[VNC访问<br/>端口 5900/TCP]
        Metrics[监控指标<br/>端口 9090/TCP]
        WebPanel[Web面板<br/>端口 18642/TCP]
    end

    subgraph "Docker容器"
        Entry[启动脚本]
        Steam[SteamCMD<br/>游戏下载器]
        SMAPI[SMAPI 4.5.2<br/>模组加载器]
        Sup[Supervisor<br/>心跳/备份/通知]

        subgraph "游戏模组"
            HG[HostGuard v1.0.0<br/>自动联机 + 节日/过场/恢复]
            AHH[AutoHideHost v1.2.2<br/>即时睡眠 + 隐藏房主]
            AOS[Always On Server v1.20.3<br/>24/7自动化]
            SLG[Skill Level Guard v1.4.0<br/>技能等级保护]
        end

        Game[星露谷物语 1.6.15<br/>游戏服务器]
    end

    subgraph "数据持久化"
        Saves[(存档文件)]
        Config[(模组配置)]
        SteamData[(Steam缓存)]
    end

    PC --> FW
    Mobile --> FW
    Console --> FW
    FW --> Game

    VNC -.-> Entry
    Entry --> Steam
    Entry --> Sup
    Steam --> SMAPI
    SMAPI --> HG
    SMAPI --> AHH
    SMAPI --> AOS
    SMAPI --> SLG
    HG --> Game
    AHH --> Game
    AOS --> Game
    SLG --> Game
    Sup -.-> Game

    Game -.-> Saves
    Game -.-> Config
    Steam -.-> SteamData

    style HG fill:#98FB98
    style AHH fill:#90EE90
    style Game fill:#FFD700
    style SMAPI fill:#87CEEB
    style SLG fill:#FFA500
```

## 核心能力

- **一键部署入口**，适合首次在 Docker 主机上快速拉起服务
- **手动 Compose 部署**，适合希望显式控制环境变量和挂载目录的用户
- **运行时数据持久化**，覆盖存档、日志、备份、面板认证和自定义模组
- **集成式 Web 面板**，用于状态查看、日志筛选、存档管理、配置变更和常见运维操作
- **自动存档加载链路**，在容器重启后恢复指定存档
- **无头运行模式**，仅在需要首次交互时启用可选 VNC
- **备份与恢复流程**，支持备份下载、存档上传和默认存档切换
- **模组管理流程**，支持自定义模组上传、安装和删除
- **监控与恢复能力**，包含 Prometheus 指标和崩溃恢复控制

<div align="center">

![即时睡眠演示](https://raw.githubusercontent.com/AmigaMeow/puppy-stardew-server/main/screenshots/game/instant-sleep-demo.gif)

*自动化模组可以让服务器在无可见房主的情况下继续推进游戏流程。*

</div>

## Web 管理面板截图

### 仪表盘

![Web 管理面板仪表盘](screenshots/panel/仪表盘.png)

提供服务器状态、联机信息、运行指标和关键健康信号的集中视图。

### 登录页面

![Web 管理面板登录页面](screenshots/panel/后台登录.png)

首次访问可直接初始化管理密码，后续用于统一入口认证。

## 版本更新摘要

### v1.3.0 (2026年12月)

重大版本更新：引入自研开源 **HostGuard 1.0.0** 无人值守房主模组、**Supervisor 监督进程**、**Web 面板“房主状态”页**、自建 frp 中继与全量 CI / 自动镜像发布。

- **预编译 HostGuard 1.0.0 开箱即用**：已针对真实 **Stardew Valley 1.6.15 + SMAPI 4.5.2** 正式编译并通过实机验证（18/18 项 T1 E2E 全绿，涵盖免 VNC 重启自动联机、UDP 24642 监听、全部 8 个主节日与 4 个 1.6 被动节日），启用时自动停用 `ServerAutoLoad` 与 `AutoHideHost` 避免冲突，切换前自动备份存档。
- **实机修复关键阻塞 Bug**：修复 Always On Server 空服暂停冻结房主回床/节日离场传送、夜间连续 `LevelUpMenu` 误触发恢复、节日 60Hz 异常与状态防误清等问题。
- **Supervisor 与 Web 面板“房主状态”页**：心跳与 UDP 监控、卡死受限重启与 `HALTED` 保护、按游戏日及季末自动备份、Discord / Telegram / Webhook 告警、临时策略与规则表校验。
- **运维、安全与镜像发布**：自建 frp 中继、版本锁定与 `./update.sh` 冒烟回滚、可选 `GALLIUM_DRIVER=softpipe`、无 `git` 一键脚本压缩包回退，并新增官方公开 GHCR 预构建镜像（`ghcr.io/amigameow/puppy-stardew-server:latest`）与 GitHub Actions 全量 CI。

### v1.1.1 (2026年9月)

2026 年的第一个正式版本，重点是安全加固和已报告的 bug 修复。

- **Web 面板与 manager 服务安全加固**：可选 manager 共享密钥、安全响应头、错误信息脱敏、按 IP 的 API 限流、备份下载改用短时签名 token。
- **指标端口默认不再对外暴露**：Prometheus 端口默认绑定 `127.0.0.1`，需要远程抓取时设置 `METRICS_BIND_HOST=0.0.0.0`。
- **SMAPI 升级到 4.5.2**（与随附的游戏 1.6.15 兼容）。
- **修复状态报告器在镜像缺少 `nc`（netcat）时约 25% 的 CPU 忙循环**（#4）。

### v1.0.77 (2026年3月)

这一版的重点是把项目从“能运行”进一步整理成“更适合长期运维”的服务器分发形态。

- **首次访问初始化**：Web 面板改为首次访问设置管理密码，不再依赖共享默认口令。
- **界面与交互改进**：补齐亮色和暗色主题，统一登录页与主面板的交互体验。
- **存档流程补强**：支持存档上传、默认存档选择、后台备份任务以及备份包下载。
- **配置链路完善**：面板内可安全更新 Steam 凭证，并对需要重建容器的配置提供更明确的处理路径。
- **日志与状态修复**：改进分类日志、联机地址展示、在线人数统计和仪表盘运行状态。
- **启动与运行环境修复**：清理一键脚本文案，完善无头音频默认配置，降低纯 Docker 环境中的噪声和误导信息。

## 推荐云服务器（开箱即用）

星露谷联机服务器需要一台拥有公网 IP 且可放行 **UDP 24642** 端口的 Linux（推荐 Ubuntu 22.04 / 24.04 LTS x86-64）云服务器。最低要求 **2 核 2GB 内存 / 20GB+ 磁盘**（不建议选 0.5G / 1G 内存机型，容易内存不足崩溃）；**4 人以上联机或安装大量自定义模组建议选择 2 核 4GB 及以上配置**。

如果你还没有现成服务器，可以参考阿里云活动专区选购开箱即用的高性价比机型：

👉 **[阿里云服务器优惠活动入口](https://www.aliyun.com/minisite/goods?userCode=9l3an8ag)**

| 推荐机型 | 配置 | 参考活动价 | 适用场景 |
|---|---|---|---|
| **轻量应用服务器 2核2G** | 200M 峰值带宽、40GB ESSD 云盘 | **¥68/年起**（新人专享） | 2–4 人轻量联机、低成本尝鲜 |
| **云服务器 ECS e 实例 2核2G** | 99 计划、续费同价 | **¥99/年起** | 长期 24/7 稳定常驻开服 |
| **2核4G 及以上机型** | 更大内存余量 | 以活动页实时价格为准 | 4 人以上多人联机 / 安装较多自定义模组 |

> 💡 **安全与选购提示**：
> - 系统镜像选择 **Ubuntu 22.04 / 24.04 LTS** 即可，按下方“快速开始”一条命令就能跑起来；
> - 在云厂商防火墙/安全组中，公网入站**只开放 `24642/UDP`（联机）与 `22/TCP`（SSH）**，管理面板 `18642` 与 VNC `5900` 建议在 `.env` 里绑定 `127.0.0.1` 后通过 SSH 隧道访问（详见 [`docs/hostguard/launch-checklist.md`](docs/hostguard/launch-checklist.md)）；
> - 活动价格与规则以阿里云官网页面实时展示为准，上方入口包含项目推广链接，通过该链接选购可支持本项目持续维护。

---

## 快速开始

### 观看一键部署演示

[![asciicast](https://asciinema.org/a/SYBS2qWsb5ZlSolbFPuoA7EJY.svg)](https://asciinema.org/a/SYBS2qWsb5ZlSolbFPuoA7EJY)

### 方式 1：一键部署（推荐首次使用）

**中文版（官方）:**

```bash
curl -sSL https://raw.githubusercontent.com/AmigaMeow/puppy-stardew-server/main/quick-start-zh.sh | bash
```

**中文版（国内加速）:**

如果上面的命令访问失败，可以使用以下加速服务：

```bash
# 加速方案 1: jsDelivr CDN（推荐）
curl -sSL https://cdn.jsdelivr.net/gh/AmigaMeow/puppy-stardew-server@main/quick-start-zh.sh | bash

# 加速方案 2: Statically CDN
curl -sSL https://cdn.statically.io/gh/AmigaMeow/puppy-stardew-server/main/quick-start-zh.sh | bash

# 加速方案 3: GitHack
curl -sSL https://raw.githack.com/AmigaMeow/puppy-stardew-server/main/quick-start-zh.sh | bash
```

**⚠️ 如果所有加速方案都无法访问**，请使用**方式 2：手动部署**（见下方），步骤同样简单，且**完全不需要访问 GitHub**。

脚本会自动：
- 检查 Docker 安装
- 引导输入 Steam 凭证
- 创建必要目录并设置正确权限
- 生成配置文件
- 启动服务器
- 显示连接信息

**就这么简单！** ☕ 下载游戏文件时去喝杯咖啡（约 1.5GB）。

<details>
<summary><h3>方式 2：手动部署（使用官方 GHCR 预构建镜像，免本地构建）</h3></summary>

#### 前置要求

- 已安装 Docker 和 Docker Compose
  - **快速安装**（Linux）：`curl -fsSL https://get.docker.com | sh`
  - **或参考官方指南**：[安装 Docker](https://docs.docker.com/get-docker/)
- 一个 Steam 账户，**并且已购买星露谷物语**
- 最低 2GB 内存，推荐 4GB
- 2GB 可用磁盘空间

#### 步骤 1：创建工作目录和配置文件

> **提示**：下面直接使用 GitHub Container Registry（GHCR）上自动构建发布的官方公开镜像 `ghcr.io/amigameow/puppy-stardew-server:latest`（**已内置 HostGuard 1.0.0、Supervisor、Web 面板“房主状态”页与加固启动脚本**，免本地构建，适合 2核2G 云服务器快速部署）。如需使用本仓库完整功能（`./update.sh`、`./backup.sh`、`stardew-init`、`stardew-manager` 或本地自定义构建），请 `git clone` 仓库后执行 `docker compose up -d --build`。

```bash
# 创建工作目录
mkdir -p ~/puppy-stardew && cd ~/puppy-stardew

# 直接创建 docker-compose.yml（使用官方公开 GHCR 镜像，含完整 HostGuard + Supervisor）
cat > docker-compose.yml << 'EOF'
services:
  stardew-server:
    image: ghcr.io/amigameow/puppy-stardew-server:latest
    container_name: puppy-stardew
    restart: unless-stopped
    stdin_open: true
    tty: true
    stop_grace_period: 40s
    environment:
      - STEAM_USERNAME=${STEAM_USERNAME}
      - STEAM_PASSWORD=${STEAM_PASSWORD}
      - ENABLE_VNC=${ENABLE_VNC:-true}
      # 留空则启动时自动生成随机密码（写入容器内 web-panel/data/vnc_password.txt）
      - VNC_PASSWORD=${VNC_PASSWORD:-}
      - ENABLE_CRASH_RESTART=${ENABLE_CRASH_RESTART:-true}
      - HOSTGUARD_ENABLED=${HOSTGUARD_ENABLED:-true}
      - SUPERVISOR_ENABLED=${SUPERVISOR_ENABLED:-true}
      - GALLIUM_DRIVER=${GALLIUM_DRIVER:-}
    ports:
      - "24642:24642/udp"
      - "${VNC_BIND_HOST:-127.0.0.1}:5900:5900/tcp"
      - "${PANEL_BIND_HOST:-127.0.0.1}:18642:18642/tcp"
    volumes:
      - ./data/saves:/home/steam/.config/StardewValley:rw
      - ./data/game:/home/steam/stardewvalley:rw
      - ./data/steam:/home/steam/Steam:rw
      - ./data/logs:/home/steam/.local/share/puppy-stardew/logs:rw
      - ./data/backups:/home/steam/.local/share/puppy-stardew/backups:rw
      - ./data/panel:/home/steam/web-panel/data:rw
      - ./data/custom-mods:/home/steam/custom-mods:rw
    deploy:
      resources:
        limits:
          cpus: '2.0'
          memory: 2G
        reservations:
          memory: 1G
EOF

# 创建 .env 配置文件
cat > .env << 'EOF'
# Steam 账户信息（必填 - 请修改为您的真实账号）
STEAM_USERNAME=your_steam_username
STEAM_PASSWORD=your_steam_password

# VNC 配置（可选）
ENABLE_VNC=true
# 留空则启动时自动生成随机密码
# （用 docker exec <容器> cat /home/steam/web-panel/data/vnc_password.txt 读取）
VNC_PASSWORD=
EOF
```

#### 步骤 2：编辑配置文件，填入您的 Steam 凭证

```bash
# 使用文本编辑器修改 .env 文件
nano .env  # 或使用 vi、vim 等编辑器
```

**重要**：您必须在 Steam 上拥有星露谷物语。游戏文件通过您的账户下载。

#### 步骤 3：初始化数据目录

```bash
# 创建数据目录并设置正确权限
mkdir -p data/{saves,game,steam,logs,backups,panel,custom-mods}
chown -R 1000:1000 data/
```

**⚠️ 此步骤很重要！** 权限设置不正确会导致 "Disk write failure" 错误。从 v1.0.59+ 版本开始，容器会自动修复权限，但首次创建目录时仍需正确设置。

#### 步骤 4：启动服务器

```bash
# 启动服务器
docker compose up -d

# 查看日志
docker logs -f puppy-stardew
```

**如果启用了 Steam 令牌**，您需要输入验证码：

```bash
docker attach puppy-stardew
# 粘贴您的 Steam 令牌代码并按回车
# 重要：不会显示任何内容 - 这是正常的！
# 等待几秒钟，游戏会自动开始下载
# 按 Ctrl+P Ctrl+Q 分离（不是 Ctrl+C！）
```

</details>

## 初始设置（仅首次运行）

服务器启动后，您有**两种方式**管理服务器：

### 方式 A：Web 管理面板（推荐）🌐

访问 Web 面板：`http://服务器IP:18642`

- **首次访问**：浏览器会提示您创建管理密码
- **功能特性**：
  - 实时服务器状态仪表盘
  - 实时日志流与过滤器
  - SMAPI 控制台交互终端
  - 玩家管理
  - 存档备份/下载
  - 配置编辑器
  - 模组管理

### 方式 B：VNC 远程桌面

1. **连接到 VNC：**
   - 地址：`服务器IP:5900`
   - 密码：您在 `.env` 文件中设置的 `VNC_PASSWORD`；若留空，则启动时自动生成随机密码，用 `docker exec <容器> cat /home/steam/web-panel/data/vnc_password.txt` 读取
   - VNC 客户端：[RealVNC](https://www.realvnc.com/en/connect/download/viewer/)、[TightVNC](https://www.tightvnc.com/) 或任何 VNC 查看器

2. **在 VNC 窗口中：**
   - **创建新农场**：点击"合作"→"主机"→ 选择"起始小屋数量"
     - **重要**：起始小屋数量 = 可以加入的玩家数量（不包括主机）
     - 例如：选择"3个小屋"允许3个朋友加入（总共4名玩家）
     - 如果选择"0个小屋"，其他玩家会看到"没有空闲位置"错误
   - **加载现有存档**：点击"加载"→ 选择您的存档文件

3. **加载完成后：**
   - ServerAutoLoad 模组会记住您的存档
   - 以后重启会自动加载此存档
   - Always On Server 会自动启用 Auto Mode
   - 您可以断开 VNC 连接了

4. **玩家现在可以连接了！**
   - 打开星露谷物语
   - 点击"合作" → "加入局域网游戏"
   - 服务器会自动出现在列表中
   - 或手动输入服务器IP：`192.168.1.100`（示例）
   - **重要说明**：
     - 只需输入IP地址，**不需要加端口号**（不是`192.168.1.100:24642`）
     - 自动使用24642/UDP端口
     - 如需内网穿透或端口转发，必须转发**UDP协议**（不是TCP）

## 包含内容

### 预装模组

| 模组 | 版本 | 用途 | 主要功能 |
|-----|------|------|--------|
| **Always On Server** | v1.20.3 | 保持服务器 24/7 运行，不需要房主在线 | 无人值守服务器运行 |
| **AutoHideHost** | v1.2.2 | 自定义模组 - 隐藏房主玩家并启用即时睡眠 | 无缝昼夜过渡 |
| **ServerAutoLoad** | v1.2.1 | 自定义模组 - 启动时自动加载存档 | 无需手动VNC加载 |
| **✨ Skill Level Guard** | v1.4.0 | **新版** - 防止Always On Server强制升到10级并实现自动启用 | 基于经验值精确计算等级 + Auto Mode自动启用 |
| **HostGuard** | v1.0.0 | 自定义模组（MIT，改编自 JunimoServer）- 无人值守房主：联机自动加载、节日、婚礼、过场、卡住检测与 L0–L5 自动恢复、聊天命令 | 已预编译 `HostGuard.dll` / `HostGuard.Core.dll`（星露谷 1.6.15 + SMAPI 4.5.2），开箱即用；源码位于 `src/HostGuard/`，支持 `bash src/HostGuard/build.sh` 随时重编 |

**HostGuard（默认启用）**：已随镜像预装针对 **Stardew Valley 1.6.15 + SMAPI 4.5.2** 正式编译并通过实机验证的 `HostGuard.dll` 与 `HostGuard.Core.dll`（免 VNC 重启自动联机 + UDP 24642 监听 + 每日/手动备份 + 全部 12 个节日日 T1 实机 E2E 18/18 通过；真人多端入场参加节日与聊天管理等 T2 场景仍建议在正式开服前复核）。启用时会自动接替并停用 `ServerAutoLoad` 与 `AutoHideHost`（分别改名至 `.ServerAutoLoad.disabled` / `.AutoHideHost.disabled`，不删除，避免旧版 AutoHideHost 抢关节日对话框、守护窗口拉回沙漠或误点准备框）并关闭 `Always On Server` 的旧节日处理，切换前自动备份全部存档。游戏旁边的 **Supervisor** 监督进程负责心跳监控、卡死受限重启、按游戏日与季末自动备份、Discord / Telegram / Webhook 告警，Web 面板提供专属“房主状态”页。`.env` 中 `SAVE_NAME` 有值时优先级最高；若需同时保留 `AutoHideHost` 可设 `DISABLE_AUTOHIDEHOST=false`，若需完整切回旧版模组组合只需设置 `HOSTGUARD_ENABLED=false` 后执行 `docker compose up -d`。完整文档见 [`docs/hostguard/`](docs/hostguard/README.md)。

> 💡 **新款云 CPU 软渲染提示**：如果在较新款 x86-64 云服务器上看到 `LLVM ERROR: 64-bit code requested on a subtarget that doesn't support it`，在 `.env` 中加入 `GALLIUM_DRIVER=softpipe` 后执行 `docker compose up -d` 即可解决。

**v1.0.66 新功能：**
- 🔄 **崩溃自动重启**：游戏进程意外退出后自动恢复
- 📊 **实时监控**：Prometheus 指标端点，支持 Grafana 仪表板
- 🔧 **自定义模组**：通过 `data/custom-mods/` 安装任意 SMAPI 模组
- 🔐 **安全凭证**：支持 Docker Secrets 替代明文密码

所有模组都已预配置，开箱即用！

## 常用操作

<details>
<summary><b>查看服务器日志</b></summary>

```bash
# 实时日志
docker logs -f puppy-stardew

# 最后 100 行
docker logs --tail 100 puppy-stardew
```
</details>

<details>
<summary><b>重启服务器</b></summary>

```bash
docker compose restart
```
</details>

<details>
<summary><b>停止服务器</b></summary>

```bash
docker compose down
```
</details>

<details>
<summary><b>更新到最新版本</b></summary>

镜像是用本目录的代码构建的（`build: ./docker`），只运行 `docker compose up -d` **不会**用上新代码，一定要重新构建：

```bash
git pull
docker compose up -d --build
```

也可以运行 `./update.sh`：它会 `git pull --ff-only`、把 `data/saves/` 备份到 `backups/`、运行 `docker compose build`（这段时间服务器照常运行）和 `docker compose up -d`，然后最多等 `UPDATE_SMOKE_TIMEOUT` 秒（默认 600）看游戏是否运行、联机是否打开。没有的话（或者 `docker compose up -d` 本身失败了）就换回最后一个通过检查的镜像重新启动，并以错误退出（git 代码不会退回，会打印退回代码的命令）。通过检查的镜像记在 `data/.update-state`，只有它们会变成回退用的 `:previous`。构建之后脚本被打断（Ctrl-C、SSH 断开）时，最后一个通过检查的镜像留作 `:previous`，脚本会说明服务器是不是已经在用没检查过的新镜像；这时再运行一次 `./update.sh --no-pull` 检查它（被打断时不会自动换回）。`./update.sh --no-pull` 只按当前代码重新构建；`--no-smoke` 不检查，`--no-rollback` 只报告不换回。

用了 frp 中继（`docker-compose.relay.yml`）的：frpc 现在不带任何特权运行，令牌文件要是 644、放在权限 700 的目录里。旧版 `set-token.sh` 写的令牌是 600，升级后读不了：重新运行一次 `./docker/relay/set-token.sh`，或者 `chmod 644 data/relay/frp_token`（见 `docs/hostguard/networking.md` 第 4.6 节）。
</details>

<details>
<summary><b>备份存档</b></summary>

```bash
# 手动备份
tar -czf backup-$(date +%Y%m%d).tar.gz data/saves/

# 或使用备份脚本（运行 quick-start.sh 后可用）。服务器在运行、Supervisor 开着时，
# 由 Supervisor 备份（data/backups/hostguard/manual/）；否则或加 --legacy 时打包 data/saves 到 ./backups/
./backup.sh
```
</details>

<details>
<summary><b>更换或上传新存档</b></summary>

您可以随时更换当前存档或上传新存档。

### 方法 1：从本机上传存档

1. **在本机找到存档位置**：
   - **Windows**: `%AppData%\StardewValley\Saves\你的农场_123456789\`
   - **Mac**: `~/.config/StardewValley/Saves/你的农场_123456789/`
   - **Linux**: `~/.config/StardewValley/Saves/你的农场_123456789/`

2. **上传到服务器**：
   ```bash
   # 将整个存档文件夹复制到服务器
   scp -r 你的农场_123456789/ root@服务器IP:/root/puppy-stardew-server/data/saves/Saves/
   ```

3. **重启容器**（会自动修复权限）：
   ```bash
   docker compose restart
   ```

4. **验证加载**：
   ```bash
   docker logs -f puppy-stardew
   # 查找："✓ SAVE LOADED SUCCESSFULLY"
   ```

### 方法 2：替换现有存档

1. **备份当前存档**（可选但推荐）：
   ```bash
   tar -czf old-save-$(date +%Y%m%d).tar.gz data/saves/
   ```

2. **删除旧存档**：
   ```bash
   rm -rf data/saves/Saves/旧农场_*
   ```

3. **上传新存档**（同方法 1 的步骤 2-4）

### 重要提示

- **权限自动修复**：容器启动时会自动修复文件权限（v1.0.59+）
- **无需手动 chown**：上传文件后只需重启容器即可
- **存档格式**：必须是多人存档（通过 CO-OP 菜单创建，而非"新游戏"）
- **ServerAutoLoad**：会自动检测并加载新存档

### 故障排除

如果存档没有加载：
```bash
# 检查存档文件是否存在
docker exec puppy-stardew ls -la /home/steam/.config/StardewValley/Saves/

# 检查权限（应该是 steam:steam 或 1000:1000）
docker exec puppy-stardew ls -l /home/steam/.config/StardewValley/Saves/你的农场_*/

# 强制重启以触发权限修复
docker compose restart
```
</details>

## 故障排除

<details>
<summary><b>错误："Disk write failure" 下载游戏时</b></summary>

**原因**：数据目录权限不正确。

**解决方法**（v1.0.59+）：
```bash
# 只需重启容器 - 会自动修复权限
docker compose restart
```

**手动修复**（如果自动修复不起作用）：
```bash
chown -R 1000:1000 data/
docker compose restart
```

**注意**：从 v1.0.59 开始，容器启动时会自动修复文件权限。上传文件后只需重启容器即可。
</details>

<details>
<summary><b>需要 Steam 令牌代码</b></summary>

如果您启用了 Steam 令牌：

```bash
docker attach puppy-stardew
# 粘贴您邮箱/手机应用中的代码并按回车
# 重要：不会显示任何输出 - 这是正常的！
# 等待几秒钟，游戏会自动开始下载
# 按 Ctrl+P Ctrl+Q 分离（不是 Ctrl+C！）
```

**提示**：建议使用 Steam 令牌手机应用，获取代码更快。
</details>

<details>
<summary><b>游戏无法启动</b></summary>

1. 检查日志：`docker logs puppy-stardew`
2. 验证 `.env` 中的 Steam 凭证
3. 确保您在 Steam 上拥有星露谷物语
4. 检查磁盘空间：`df -h`
5. 重启：`docker compose restart`
</details>

<details>
<summary><b>玩家无法连接</b></summary>

1. **检查防火墙**：端口 `24642/udp` 必须开放
   ```bash
   # Ubuntu/Debian
   sudo ufw allow 24642/udp

   # CentOS/RHEL
   sudo firewall-cmd --add-port=24642/udp --permanent
   sudo firewall-cmd --reload
   ```

2. **验证服务器正在运行**：
   ```bash
   docker ps | grep puppy-stardew
   ```

3. **检查存档是否已加载**：通过 VNC 连接或检查日志中的 "Save loaded"

4. **确保游戏版本匹配**：服务器和客户端必须是相同的星露谷物语版本
</details>

<details>
<summary><b>Always On Server 未自动启用</b></summary>

**v1.0.58 已修复此问题！**

如果更新后仍然出现：

1. **更新代码并重新构建镜像**：
   ```bash
   git pull
   docker compose up -d --build
   ```

2. **检查模组版本**：
   ```bash
   docker logs puppy-stardew | grep "Skill Level Guard"
   # 应该显示 v1.4.0
   ```

3. **查看启用日志**：
   ```bash
   docker logs puppy-stardew | grep "Auto mode on"
   # 应该显示 "Auto mode on!" 消息
   ```
</details>

## 高级配置

<details>
<summary><b>崩溃自动重启</b></summary>

游戏崩溃时自动重启，限制 5 分钟内最多重启 5 次，防止无限循环。默认关闭。开着 HostGuard 的 Supervisor（默认开）时建议打开：这样 Supervisor 重启游戏时只重启游戏，否则整个容器（包括网页面板）都会重启。`docker stop` 时游戏有 `GAME_STOP_GRACE` 秒（默认 20，最少 2）自己退出；Docker 最多等 `STOP_GRACE_PERIOD`（默认 `40s`）就强制结束容器，它要比 `GAME_STOP_GRACE` 至少多 15 秒（Supervisor 等后台程序也要时间收尾）。

在 `.env` 中添加：
```env
ENABLE_CRASH_RESTART=true
MAX_CRASH_RESTARTS=5
```

重启后生效：
```bash
docker compose down && docker compose up -d
```
</details>

<details>
<summary><b>Prometheus 监控指标</b></summary>

服务器自动在端口 9090 暴露 Prometheus 格式的指标：

```bash
# 查看指标
curl http://localhost:9090/metrics
```

**可用指标：**
| 指标名 | 说明 |
|--------|------|
| `puppy_stardew_game_running` | 游戏进程是否运行 (1/0) |
| `puppy_stardew_players_online` | 在线玩家数 |
| `puppy_stardew_uptime_seconds` | 运行时间（秒） |
| `puppy_stardew_memory_usage_mb` | 内存使用（MB） |
| `puppy_stardew_cpu_usage_percent` | CPU 使用率 |
| `puppy_stardew_events_passout_total` | 晕倒事件次数 |

自定义端口：在 `.env` 中设置 `METRICS_PORT=8080`
</details>

<details>
<summary><b>存档选择器</b></summary>

指定自动加载哪个存档：

```env
SAVE_NAME=MyFarm_123456789
```

查看可用存档：
```bash
docker exec puppy-stardew ls /home/steam/.config/StardewValley/Saves/
```
</details>

<details>
<summary><b>安装自定义模组</b></summary>

将模组放入 `data/custom-mods/` 目录，重启容器后自动安装。

```bash
# 支持两种格式：
# 1. 模组目录
cp -r MyCustomMod/ data/custom-mods/

# 2. ZIP 压缩包
cp MyMod.zip data/custom-mods/
```

重启生效：
```bash
docker compose restart
```

> 注意：自定义模组目录以只读方式挂载，原始文件不会被修改。
</details>

<details>
<summary><b>玩家访问控制（白名单/黑名单）</b></summary>

在存档目录创建配置文件 `data/saves/player-access.conf`：

**白名单模式**（只允许列表中的玩家）：
```
MODE=whitelist
Alice
Bob
Charlie
```

**黑名单模式**（禁止列表中的玩家）：
```
MODE=blacklist
Griefer123
BadPlayer
```

**禁用**（默认，允许所有人）：
```
MODE=disabled
```

重启后生效。
</details>

<details>
<summary><b>Docker Secrets（安全凭证存储）</b></summary>

替代明文 `.env` 文件，更安全地存储 Steam 凭证：

```bash
# 1. 创建密钥文件
mkdir -p secrets
echo "your_username" > secrets/steam_username.txt
echo "your_password" > secrets/steam_password.txt
chmod 600 secrets/*.txt

# 2. 在 docker-compose.yml 中启用 secrets 部分
# 详见 docker-compose.yml 底部的注释说明

# 3. 从 environment 中移除 STEAM_USERNAME 和 STEAM_PASSWORD
```

容器会自动从 `/run/secrets/` 读取凭证。
</details>

<details>
<summary><b>自定义模组设置</b></summary>

模组配置文件在容器内的 `/home/steam/stardewvalley/Mods/` 目录：

```bash
# 编辑 AutoHideHost 配置
docker exec puppy-stardew nano /home/steam/stardewvalley/Mods/AutoHideHost/config.json

# 编辑 Always On Server 配置
docker exec puppy-stardew nano /home/steam/stardewvalley/Mods/AlwaysOnServer/config.json

# 编辑 ServerAutoLoad 配置
docker exec puppy-stardew nano /home/steam/stardewvalley/Mods/ServerAutoLoad/config.json
```

编辑后重启服务器：
```bash
docker compose restart
```
</details>

<details>
<summary><b>更改端口号</b></summary>

编辑 `docker-compose.yml`：

```yaml
ports:
  - "24642:24642/udp"  # 更改第一个数字为您想要的端口
  - "5900:5900/tcp"    # VNC 端口
```

更改后重启：
```bash
docker compose up -d
```
</details>

<details>
<summary><b>设置完成后禁用 VNC</b></summary>

编辑 `.env`：
```env
ENABLE_VNC=false
```

重启：
```bash
docker compose up -d
```

这可以节省约 50MB 内存。
</details>

## 系统要求

**服务器：**
- **CPU**：1+ 核心（4+ 玩家推荐 2+）
- **内存**：最低 2GB（4+ 玩家推荐 4GB）
- **磁盘**：2GB 可用空间
- **操作系统**：Linux、Windows（Docker Desktop）、macOS（Docker Desktop）
- **网络**：开放端口 24642/UDP（VNC 需要 5900/TCP）

**客户端：**
- 星露谷物语（任何平台：PC、Mac、Linux、iOS、Android）
- 与服务器相同的游戏版本（1.6.15）
- 局域网或互联网连接到服务器

## 许可证与法律

**许可证**：MIT 许可证 - 免费使用、修改和分发。

**重要法律说明：**
- 您必须在 Steam 上拥有星露谷物语
- 游戏文件通过您的 Steam 账户下载
- 这不是盗版工具
- 模组遵循其原始许可证：
  - Always On Server：[Unlicense](https://github.com/funny-snek/Always-On-Server-for-Multiplayer)（公有领域；这里用的 1.6 版本来自 [perkmi 分支](https://github.com/perkmi/Always-On-Server-for-Multiplayer)）
  - HostGuard：MIT（本项目自定义模组，改编自 [JunimoServer](https://github.com/stardew-valley-dedicated-server/server)，MIT；见 `THIRD_PARTY_NOTICES.md`）
  - ServerAutoLoad：MIT（本项目自定义模组）
  - AutoHideHost：MIT（本项目自定义模组）
  - Skill Level Guard：MIT（本项目自定义模组）

## 致谢

- **星露谷物语** by [ConcernedApe](https://www.stardewvalley.net/)
- **SMAPI** by [Pathoschild](https://smapi.io/)
- **Always On Server** by funny-snek & Zuberii
- **Docker** by Docker, Inc.

## 贡献

欢迎贡献！请：

1. Fork 本仓库
2. 创建功能分支
3. 提交 Pull Request

## 支持与社区

- **错误报告**：[GitHub Issues](https://github.com/AmigaMeow/puppy-stardew-server/issues)
- **问题讨论**：[GitHub Discussions](https://github.com/AmigaMeow/puppy-stardew-server/discussions)
- **Docker Hub**：[truemanlive/puppy-stardew-server](https://hub.docker.com/r/truemanlive/puppy-stardew-server)

## Star 历史

如果这个项目帮助了您，请考虑给个 Star！⭐

---

<div align="center">

**为星露谷物语社区用爱制作**


</div>
