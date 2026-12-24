# Puppy Stardew Server - Public Version
# 小狗星谷服务器 - 公开版本
#
# This Docker image does NOT include the game files.
# Users must provide their own Steam credentials to download Stardew Valley.
# 此镜像不包含游戏本体文件。
# 用户需要提供自己的 Steam 账号来下载星露谷物语。

FROM ubuntu:22.04

# Prevent interactive prompts during installation
# 避免安装过程中的交互提示
ENV DEBIAN_FRONTEND=noninteractive

# SMAPI version installed in the image. Must equal SMAPI_VERSION in docker/versions.env
# (the version lock; tests/test-deploy.sh checks that they match).
# 镜像安装的 SMAPI 版本，必须和 docker/versions.env 里的 SMAPI_VERSION 一致。
ARG SMAPI_VERSION=4.5.2

LABEL maintainer="truemanlive" \
      description="Stardew Valley dedicated server with auto-pause and instant sleep" \
      version="1.1.1"

# Install all dependencies in a single layer and clean up
# 在单层中安装所有依赖并清理
RUN dpkg --add-architecture i386 && \
    apt-get update && apt-get install -y --no-install-recommends \
    # Core tools
    wget curl unzip ca-certificates \
    # SteamCMD dependencies
    lib32gcc-s1 libcurl3-gnutls:i386 \
    # Game rendering
    libsdl2-2.0-0 \
    libgl1-mesa-dri libgl1-mesa-glx libegl1-mesa \
    # X11 display
    xserver-xorg-core xserver-xorg-video-modesetting \
    x11-xserver-utils xvfb x11vnc openbox xdotool \
    # Runtime
    dotnet-runtime-6.0 \
    # Utilities (netcat-openbsd: the 9090 metrics endpoint in status-reporter.sh)
    procps net-tools netcat-openbsd \
    # Off-site backups of the Supervisor (OFFSITE_BACKUP=rsync); rclone is not included
    # 异地备份（OFFSITE_BACKUP=rsync）用；镜像不带 rclone
    rsync openssh-client \
    # Node.js for web panel
    nodejs npm \
    && \
    # Clean up apt cache in same layer to reduce image size
    # 在同一层清理 apt 缓存以减小镜像大小
    rm -rf /var/lib/apt/lists/* /var/cache/apt/archives/* \
           /usr/share/doc/* /usr/share/man/* /usr/share/info/* \
           /usr/share/lintian/* /usr/share/locale/* \
           /tmp/* /var/tmp/*

# Create non-root user and Xorg config in single layer
# 在单层中创建用户和 Xorg 配置
RUN useradd -m -s /bin/bash steam && \
    mkdir -p /home/steam/steamcmd /home/steam/stardewvalley \
             /home/steam/.config/StardewValley /home/steam/scripts && \
    chown -R steam:steam /home/steam && \
    (usermod -aG video steam || true) && \
    # Xorg modesetting config for GPU acceleration
    mkdir -p /etc/X11/xorg.conf.d && \
    cat > /etc/X11/xorg.conf.d/20-modesetting.conf <<'EOF'
Section "Device"
  Identifier "IntelGPU0"
  Driver "modesetting"
  Option "AccelMethod" "glamor"
  Option "DRI" "3"
EndSection
EOF

# Set working directory and switch to steam user
WORKDIR /home/steam
USER steam

# Download SteamCMD and SMAPI in a single layer, clean up downloads
# 在单层中下载 SteamCMD 和 SMAPI，清理下载文件
RUN wget -qO- 'https://steamcdn-a.akamaihd.net/client/installer/steamcmd_linux.tar.gz' | \
    tar zxvf - -C /home/steam/steamcmd && \
    wget -qO smapi.zip "https://github.com/Pathoschild/SMAPI/releases/download/${SMAPI_VERSION}/SMAPI-${SMAPI_VERSION}-installer.zip" && \
    unzip -q smapi.zip -d smapi && \
    rm smapi.zip

# Copy pre-configured mods to a temporary location
# 将预配置的模组复制到临时位置
USER root
COPY mods/ /home/steam/preinstalled-mods/
RUN chown -R steam:steam /home/steam/preinstalled-mods && \
    chmod -R 755 /home/steam/preinstalled-mods
USER steam

# Copy scripts for the steam user (everything that runs as steam) to scripts/
# 复制 steam 用户运行的脚本到 scripts/
COPY --chown=steam:steam scripts/auto-backup.sh scripts/auto-enable-server.sh \
     scripts/auto-handle-passout.sh scripts/auto-handle-readycheck.sh \
     scripts/auto-reconnect-server.sh scripts/crash-monitor.sh \
     scripts/event-handler.sh scripts/key-lock.sh \
     scripts/log-manager.sh scripts/log-monitor.sh scripts/player-access.sh \
     scripts/save-selector.sh scripts/set-resolution.sh scripts/status-reporter.sh \
     scripts/view-logs.sh scripts/vnc-monitor.sh \
     scripts/hostguard-setup.sh scripts/game-version-check.sh \
     scripts/deploy-lib.sh scripts/pre-game-start.sh scripts/ip-connections.sh \
     scripts/game-snapshot.sh scripts/game-update.sh \
     /home/steam/scripts/
RUN chmod +x /home/steam/scripts/*.sh

# Scripts that root executes or sources (the entrypoint before it drops privileges,
# run-as-steam.sh as PID 1, deploy-lib.sh sourced by the entrypoint, set-resolution.sh in the
# GPU root phase, init-container.sh in the init container) live in a root-owned folder,
# root:root 755, so the steam user cannot change them. Their path is fixed in entrypoint.sh
# (PUPPY_ROOT_LIB_DIR) and in docker-compose.yml (stardew-init).
# 以 root 运行或被 root 加载的脚本放在 root 所有的目录里（root:root 755），steam 用户改不了。
USER root
COPY --chown=root:root scripts/entrypoint.sh scripts/run-as-steam.sh scripts/deploy-lib.sh \
     scripts/set-resolution.sh scripts/init-container.sh \
     /usr/local/lib/puppy-stardew/
RUN chown root:root /usr/local/lib/puppy-stardew /usr/local/lib/puppy-stardew/*.sh && \
    chmod 755 /usr/local/lib/puppy-stardew /usr/local/lib/puppy-stardew/*.sh
USER steam

# Version lock (game / SMAPI pins, Steam app and branch), read by the scripts; never sourced
# 版本锁定文件（游戏、SMAPI 版本，Steam app 和分支），脚本只读取不 source
COPY --chown=steam:steam versions.env /home/steam/versions.env

# HostGuard Supervisor (Node.js, no npm dependencies; its tests are not copied)
# HostGuard 监督进程（Node.js，无 npm 依赖；不复制测试）
COPY --chown=steam:steam supervisor/index.js supervisor/cli.js /home/steam/supervisor/
COPY --chown=steam:steam supervisor/lib/ /home/steam/supervisor/lib/

# Copy config files
# 复制配置文件
COPY --chown=steam:steam config/startup_preferences /home/steam/startup_preferences.template
# Read by Xorg, which runs as root (USE_GPU=true): root-owned, not writable by steam
# Xorg 以 root 运行时会读这个文件，所以归 root 所有，steam 用户改不了
COPY --chown=root:root config/10-monitor.conf /etc/X11/xorg.conf.d/10-monitor.conf

# Copy web panel and install dependencies
# 复制 Web 管理面板并安装依赖
COPY --chown=steam:steam web-panel/ /home/steam/web-panel/
RUN cd /home/steam/web-panel && npm ci --only=production && \
    chown -R steam:steam /home/steam/web-panel

# Run as root to allow permission fixes on startup
# 以 root 身份运行以允许启动时修复权限
USER root
RUN chmod 644 /etc/X11/xorg.conf.d/10-monitor.conf
# A new ID for each image that is built differently (a cached build keeps it). The Supervisor
# keeps it with the last good save load, to tell "the software changed" from "the save broke".
# 每次构建内容不同的镜像都会有新的 ID（用缓存时不变）。Supervisor 把它和“最后一次成功加载”一起
# 记下，用来分清是软件变了还是存档坏了。
RUN printf '%s-%s\n' "$(date -u +%Y%m%dT%H%M%SZ)" "$(cat /proc/sys/kernel/random/uuid)" > /home/steam/image-build-id && \
    chmod 644 /home/steam/image-build-id

# Expose game port (UDP), VNC port (TCP), metrics port (TCP), and web panel port (TCP)
# 暴露游戏端口（UDP）、VNC 端口（TCP）、指标端口（TCP）和 Web 面板端口（TCP）
# The Supervisor API (127.0.0.1:18701 inside the container) is deliberately NOT exposed.
# Supervisor 的本机 API（容器内 127.0.0.1:18701）故意不暴露。
EXPOSE 24642/udp 5900/tcp 9090/tcp 18642/tcp

# Health check to ensure server is running
# 健康检查确保服务器正在运行
HEALTHCHECK --interval=30s --timeout=10s --start-period=120s --retries=3 \
    CMD pgrep -f "StardewModdingAPI" > /dev/null || exit 1

# Set entrypoint (the root-owned copy; see above)
# 设置启动脚本（root 所有的那一份，见上）
ENTRYPOINT ["/usr/local/lib/puppy-stardew/entrypoint.sh"]
