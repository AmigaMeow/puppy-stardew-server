#!/bin/bash
# Init Container Script - Run permission fixes before main container starts
# 初始化容器脚本 - 在主容器启动前修复权限
#
# This script runs as root in a lightweight init container to:
# 1. Fix data directory ownership (UID 1000 = steam user)
# 2. Create required directories (including the HostGuard / Supervisor data folders)
# 3. Set up libcurl compatibility symlink
#
# After this runs, the main container can start as non-root (steam user).
# In the image this script is /usr/local/lib/puppy-stardew/init-container.sh (root:root 755).
# 镜像里本脚本在 /usr/local/lib/puppy-stardew/（root 所有，steam 用户改不了）。

GREEN='\033[0;32m'
YELLOW='\033[1;33m'
NC='\033[0m'

log_info() { echo -e "${GREEN}[Init]${NC} $1"; }
log_warn() { echo -e "${YELLOW}[Init]${NC} $1"; }

# Root-phase path helpers (puppy_path_is_literal, puppy_root_mkdir, puppy_root_chown_tree) from
# deploy-lib.sh, which sits next to this script in the root-owned folder.
# 路径检查函数来自同一个 root 所有目录里的 deploy-lib.sh。
INIT_LIB_DIR="$(dirname "$(readlink -f "$0")")"
if [ -f "$INIT_LIB_DIR/deploy-lib.sh" ]; then
    # shellcheck source=/dev/null
    . "$INIT_LIB_DIR/deploy-lib.sh"
fi
if ! declare -F puppy_root_chown_tree >/dev/null 2>&1; then
    log_warn "找不到 deploy-lib.sh，不修改任何目录 / deploy-lib.sh not found next to this script, nothing changed"
    exit 1
fi

log_info "================================================"
log_info "  Puppy Stardew Server - Init Container"
log_info "  小狗星谷服务器 - 初始化容器"
log_info "================================================"

# 1. Create required data directories
log_info "Creating data directories..."
DIRS=(
    "/home/steam/.config/StardewValley"
    "/home/steam/.config/StardewValley/ErrorLogs"
    "/home/steam/stardewvalley"
    "/home/steam/Steam"
    "/home/steam/web-panel/data"
    "/home/steam/.local/share/puppy-stardew"
    "/home/steam/.local/share/puppy-stardew/logs"
    "/home/steam/.local/share/puppy-stardew/backups"
    # HostGuard / Supervisor data (docs/hostguard/architecture.md)
    # HostGuard 和 Supervisor 的持久数据目录
    "/home/steam/.local/share/puppy-stardew/logs/hostguard"
    "/home/steam/.local/share/puppy-stardew/logs/supervisor"
    "/home/steam/.local/share/puppy-stardew/backups/hostguard"
    "/home/steam/.local/share/puppy-stardew/backups/modstack"
    "/home/steam/.local/share/puppy-stardew/backups/game-snapshots"
)

# The data folders are writable by the steam user (from the main container), so a part of a
# path can be a symlink. Root only uses a path with no symlink in it (else: skipped, warning).
# 数据目录 steam 用户可写，路径里可能有符号链接；root 只用没有符号链接的路径，否则跳过并警告。
for dir in "${DIRS[@]}"; do
    puppy_root_mkdir "$dir"
done
log_info "✓ Directories created"

# 2. Fix ownership to steam user (UID 1000): never follows a symlink, skips hard-linked files
# 2. 把所有者改成 steam（UID 1000）：不跟随符号链接，不改有多个硬链接的文件
log_info "Fixing file ownership..."
FIXED_COUNT=0
for dir in "${DIRS[@]}"; do
    if puppy_path_is_literal "$dir" && [ -d "$dir" ]; then
        WRONG_OWNER=$(find "$dir" ! -uid 1000 2>/dev/null | wc -l)
        if [ "$WRONG_OWNER" -gt 0 ]; then
            log_warn "Fixing $WRONG_OWNER file(s) in $dir"
            puppy_root_chown_tree "$dir"
            FIXED_COUNT=$((FIXED_COUNT + WRONG_OWNER))
        fi
    fi
done

if [ "$FIXED_COUNT" -gt 0 ]; then
    log_info "✓ Fixed permissions for $FIXED_COUNT file(s)"
else
    log_info "✓ All permissions correct"
fi

# 3. Setup libcurl compatibility for SteamCMD
log_info "Setting up libcurl compatibility..."
if [ ! -f "/usr/lib/x86_64-linux-gnu/libcurl.so.4" ]; then
    rm -f /usr/lib/x86_64-linux-gnu/libcurl.so.4 2>/dev/null || true
    ln -sf /usr/lib/i386-linux-gnu/libcurl.so.4 /usr/lib/x86_64-linux-gnu/libcurl.so.4
    log_info "✓ libcurl symlink created"
else
    log_info "✓ libcurl already configured"
fi

# 4. GPU: nothing to prepare here. The X socket folder and the Xorg log are handled by the main
#    container's root phase (entrypoint.sh); this container's /tmp is not shared with it.
# 4. GPU：这里不用准备。X 的 socket 目录和 Xorg 日志由主容器的 root 阶段处理。

log_info "================================================"
log_info "  Init complete! Main container can start."
log_info "  初始化完成！主容器可以启动。"
log_info "================================================"
