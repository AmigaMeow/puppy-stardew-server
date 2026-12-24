#!/bin/bash
# Puppy Stardew Server Entrypoint Script - v1.1.1
# 小狗星谷服务器启动脚本 - v1.1.1

# DO NOT use set -e - we need manual error handling
# 不使用 set -e - 需要手动错误处理

# Color codes for pretty logging
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
RED='\033[0;31m'
BLUE='\033[0;34m'
CYAN='\033[0;36m'
NC='\033[0m'

# Scripts that run as root (this one, run-as-steam.sh, deploy-lib.sh, set-resolution.sh) are
# installed root:root 755 in this folder, outside the steam user's home, so the steam user can
# not change them. Fixed path on purpose (not taken from the environment).
# 以 root 运行的脚本放在这个目录（root 所有，steam 用户改不了）；路径写死，不从环境变量读。
PUPPY_ROOT_LIB_DIR="/usr/local/lib/puppy-stardew"

PANEL_ENV_FILE=${ENV_FILE:-/home/steam/web-panel/data/runtime.env}

if [ ! -f "$PANEL_ENV_FILE" ] && [ -f "/home/steam/.env" ]; then
    PANEL_ENV_FILE="/home/steam/.env"
fi

# runtime.env is written by the web panel and is writable by the steam user. While this script
# runs as root (phase 1) only these keys are taken from it; everything else is loaded again,
# unchanged, when the script re-runs as steam (phase 2). This keeps steam-controlled values such
# as PATH, LD_PRELOAD, RUN_AS_USER or HOSTGUARD_RUN_DIR away from the root phase.
# runtime.env 由面板写入，steam 用户可以改。root 阶段只读下面这些变量；其余变量在 steam 阶段照常读取。
# USE_GPU stays on the list: the panel's "Use GPU" switch writes it here, and Xorg can only be
# started as root. What root does for it is hardened instead (prepare_x11_socket_dir, Xorg log
# in /var/log). 面板的“Use GPU”开关写的就是这里，Xorg 只能由 root 启动，所以 USE_GPU 保留；
# 相关的 root 操作已经加固。
ROOT_PHASE_ENV_KEYS=" USE_GPU LOW_PERF_MODE TARGET_FPS RESOLUTION_WIDTH RESOLUTION_HEIGHT REFRESH_RATE \
LOW_PERF_RESOLUTION_WIDTH LOW_PERF_RESOLUTION_HEIGHT LOW_PERF_REFRESH_RATE LOW_PERF_COLOR_DEPTH GAME_STOP_GRACE "

# load_panel_env_overrides [file] [root|all]: read KEY=value lines as data (never sourced) and
# export them. Mode root (the default while running as root) keeps only ROOT_PHASE_ENV_KEYS.
load_panel_env_overrides() {
    local env_file=${1:-$PANEL_ENV_FILE}
    local mode=${2:-}
    local skipped=""

    [ -f "$env_file" ] || return 0
    if [ -z "$mode" ]; then
        if [ "$(id -u)" = "0" ]; then mode=root; else mode=all; fi
    fi
    # As root, read the file only when no part of its path is a symlink (it lives in the steam
    # user's folders; root must not read whatever a link points to).
    # root 阶段只在路径里没有符号链接时才读这个文件。
    if [ "$mode" = "root" ] && [ "$(realpath -m -- "$env_file" 2>/dev/null)" != "$env_file" ]; then
        echo -e "\033[1;33m[WARN]\033[0m root 阶段不读取 $env_file：路径里有符号链接 / not read while running as root: a part of the path is a symlink"
        return 0
    fi

    while IFS= read -r line || [ -n "$line" ]; do
        case "$line" in
            ''|\#*) continue ;;
        esac

        local key=${line%%=*}
        local value=${line#*=}

        case "$key" in
            ''|*[!A-Za-z0-9_]*)
                continue
                ;;
        esac

        if [ "$mode" = "root" ]; then
            case "$ROOT_PHASE_ENV_KEYS" in
                *" $key "*) ;;
                *)
                    case "$key" in
                        PATH|LD_*|BASH_ENV|ENV|IFS|SHELLOPTS|BASHOPTS|PS4|RUN_AS_USER|PUPPY_*|HOSTGUARD_RUN_DIR|HOSTGUARD_DATA_DIR|SUPERVISOR_DATA_DIR)
                            skipped="$skipped $key" ;;
                    esac
                    continue
                    ;;
            esac
        fi

        export "$key=$value"
    done < "$env_file"

    if [ -n "$skipped" ]; then
        echo -e "\033[1;33m[WARN]\033[0m root 阶段不读取 $env_file 里的这些变量:${skipped}（steam 阶段照常读取） / not used while running as root:${skipped}"
    fi
}

load_panel_env_overrides

# Resolution and performance environment variables with defaults
DEFAULT_RESOLUTION_WIDTH=1280
DEFAULT_RESOLUTION_HEIGHT=720
DEFAULT_REFRESH_RATE=60
LOW_PERF_DEFAULT_WIDTH=800
LOW_PERF_DEFAULT_HEIGHT=600
LOW_PERF_DEFAULT_FPS=30
LOW_PERF_DEFAULT_COLOR_DEPTH=16

sanitize_uint() {
    local val="$1" fallback="$2"
    case "$val" in
        ''|*[!0-9]*|0) echo "$fallback" ;;
        *) echo "$val" ;;
    esac
}

LOW_PERF_MODE=${LOW_PERF_MODE:-false}
TARGET_FPS_RAW=${TARGET_FPS:-}
RESOLUTION_WIDTH=$(sanitize_uint "${RESOLUTION_WIDTH:-}" "$DEFAULT_RESOLUTION_WIDTH")
RESOLUTION_HEIGHT=$(sanitize_uint "${RESOLUTION_HEIGHT:-}" "$DEFAULT_RESOLUTION_HEIGHT")
REFRESH_RATE=$(sanitize_uint "${REFRESH_RATE:-${TARGET_FPS_RAW:-}}" "$DEFAULT_REFRESH_RATE")
TARGET_FPS=$(sanitize_uint "${TARGET_FPS_RAW:-}" "$REFRESH_RATE")
XVFB_COLOR_DEPTH=24
XVFB_FB_DIR=""
XVFB_FB_ARGS=()

# Logging functions
log_info() {
    echo -e "${GREEN}[Puppy-Stardew]${NC} $1"
}

log_warn() {
    echo -e "${YELLOW}[Puppy-Stardew]${NC} $1"
}

log_error() {
    echo -e "${RED}[Puppy-Stardew]${NC} $1"
}

log_step() {
    echo -e "${BLUE}${1}${NC}"
}

log_steam() {
    echo -e "${CYAN}$1${NC}"
}

configure_audio_driver() {
    if [ -n "${SDL_AUDIODRIVER:-}" ]; then
        :
    else
        export SDL_AUDIODRIVER=dummy
        log_info "No explicit audio driver configured; defaulting SDL_AUDIODRIVER=dummy"
        log_info "未显式配置音频驱动，默认使用 SDL_AUDIODRIVER=dummy"
    fi

    if [ -z "${ALSOFT_DRIVERS:-}" ]; then
        export ALSOFT_DRIVERS=null
        log_info "No explicit OpenAL driver configured; defaulting ALSOFT_DRIVERS=null"
        log_info "未显式配置 OpenAL 驱动，默认使用 ALSOFT_DRIVERS=null"
    fi
}

configure_performance_mode() {
    if [ "$LOW_PERF_MODE" != "true" ]; then
        return 0
    fi

    RESOLUTION_WIDTH=$(sanitize_uint "${LOW_PERF_RESOLUTION_WIDTH:-}" "$LOW_PERF_DEFAULT_WIDTH")
    RESOLUTION_HEIGHT=$(sanitize_uint "${LOW_PERF_RESOLUTION_HEIGHT:-}" "$LOW_PERF_DEFAULT_HEIGHT")

    if [ -z "$TARGET_FPS_RAW" ]; then
        TARGET_FPS=$LOW_PERF_DEFAULT_FPS
    fi
    REFRESH_RATE=$(sanitize_uint "${LOW_PERF_REFRESH_RATE:-}" "$TARGET_FPS")
    XVFB_COLOR_DEPTH=$(sanitize_uint "${LOW_PERF_COLOR_DEPTH:-}" "$LOW_PERF_DEFAULT_COLOR_DEPTH")

    export SDL_VIDEODRIVER=${SDL_VIDEODRIVER:-x11}
    export SDL_AUDIODRIVER=${SDL_AUDIODRIVER:-dummy}
    export MONO_GC_PARAMS=${MONO_GC_PARAMS:-nursery-size=8m}
    export DOTNET_GCHeapHardLimit=${DOTNET_GCHeapHardLimit:-0x30000000}

    if [ "${USE_GPU:-false}" != "true" ]; then
        export LIBGL_ALWAYS_SOFTWARE=${LIBGL_ALWAYS_SOFTWARE:-1}
    fi

    XVFB_FB_DIR=${XVFB_FB_DIR:-/dev/shm/xvfb}
    # Xvfb runs as steam: create the folder in the steam phase only (a folder made by root here
    # would be root-owned and Xvfb could not write to it).
    # Xvfb 以 steam 用户运行，所以只在 steam 阶段建这个目录。
    if [ "$(id -u)" = "0" ]; then
        XVFB_FB_ARGS=()
    elif mkdir -p "$XVFB_FB_DIR" 2>/dev/null; then
        XVFB_FB_ARGS=(-fbdir "$XVFB_FB_DIR")
    else
        XVFB_FB_DIR=""
        XVFB_FB_ARGS=()
    fi

    log_info "Low performance mode enabled"
    log_info "低性能模式已启用"
    log_info "  Render target: ${RESOLUTION_WIDTH}x${RESOLUTION_HEIGHT} @ ${REFRESH_RATE}fps"
    log_info "  Xvfb color depth: ${XVFB_COLOR_DEPTH}bit"
    log_info "  SDL_VIDEODRIVER=${SDL_VIDEODRIVER}"
    log_info "  SDL_AUDIODRIVER=${SDL_AUDIODRIVER}"
    log_info "  MONO_GC_PARAMS=${MONO_GC_PARAMS}"
    log_info "  DOTNET_GCHeapHardLimit=${DOTNET_GCHeapHardLimit}"
    if [ -n "${LIBGL_ALWAYS_SOFTWARE:-}" ]; then
        log_info "  LIBGL_ALWAYS_SOFTWARE=${LIBGL_ALWAYS_SOFTWARE}"
    fi
    if [ -n "$XVFB_FB_DIR" ]; then
        log_info "  Xvfb framebuffer directory: $XVFB_FB_DIR"
    fi
}

apply_startup_preferences_tuning() {
    local config_file=$1

    [ -f "$config_file" ] || return 0

    if [ "$LOW_PERF_MODE" != "true" ]; then
        return 0
    fi

    RES_W="$RESOLUTION_WIDTH" RES_H="$RESOLUTION_HEIGHT" perl -0pi -e '
        s#<fullscreenResolutionX>.*?</fullscreenResolutionX>#<fullscreenResolutionX>$ENV{RES_W}</fullscreenResolutionX>#s;
        s#<fullscreenResolutionY>.*?</fullscreenResolutionY>#<fullscreenResolutionY>$ENV{RES_H}</fullscreenResolutionY>#s;
        s#<preferredResolutionX>.*?</preferredResolutionX>#<preferredResolutionX>$ENV{RES_W}</preferredResolutionX>#s;
        s#<preferredResolutionY>.*?</preferredResolutionY>#<preferredResolutionY>$ENV{RES_H}</preferredResolutionY>#s;
        s#<vsyncEnabled>.*?</vsyncEnabled>#<vsyncEnabled>true</vsyncEnabled>#s;
        s#<startMuted>.*?</startMuted>#<startMuted>true</startMuted>#s;
        s#<musicVolumeLevel>.*?</musicVolumeLevel>#<musicVolumeLevel>0</musicVolumeLevel>#s;
        s#<soundVolumeLevel>.*?</soundVolumeLevel>#<soundVolumeLevel>0</soundVolumeLevel>#s;' "$config_file"
}

# Function to download game via steamcmd
# 下载游戏函数
download_game_via_steam() {
    log_info "========================================="
    log_info "  Starting Steam download process"
    log_info "  开始 Steam 下载流程"
    log_info "========================================="
    log_info ""
    log_info "If Steam Guard is required, you will see a prompt."
    log_info "如果需要 Steam Guard，您会看到提示。"
    log_info ""
    log_info "To input Steam Guard code:"
    log_info "输入 Steam Guard 验证码："
    log_info "  1. You should already have run: docker attach puppy-stardew"
    log_info "  1. 您应该已经运行了：docker attach puppy-stardew"
    log_info "  2. Enter the code when prompted below"
    log_info "  2. 在下面提示时输入验证码"
    log_info "  3. Press ENTER"
    log_info "  3. 按回车"
    log_info ""
    log_info "After successful authentication, game will download (~708MB)"
    log_info "验证成功后，游戏将开始下载（约708MB）"
    log_info "========================================="
    log_info ""

    # $1 = login mode: password (user name + password) or cached (user name only; uses the
    # login session SteamCMD saved in data/steam on an earlier successful login)
    # $1 = 登录方式：password（用户名+密码）或 cached（只用用户名，使用 data/steam 里保存的登录会话）
    local login_mode="${1:-password}"
    local steam_app steam_branch
    steam_app="$(versions_value STEAM_APP_ID)"; steam_app="${steam_app:-413150}"
    steam_branch="$(versions_value STEAM_BRANCH)"; steam_branch="${steam_branch:-public}"

    # Support STEAM_GUARD_CODE environment variable for easier auth
    # 支持 STEAM_GUARD_CODE 环境变量以简化验证
    if [ -n "$STEAM_GUARD_CODE" ] && [ "$login_mode" = "password" ]; then
        log_info "Using Steam Guard code from environment variable"
        log_info "使用环境变量中的 Steam Guard 验证码"
    fi
    if [ "$login_mode" = "cached" ]; then
        log_info "STEAM_PASSWORD is empty: trying the saved Steam login session (data/steam)"
        log_info "STEAM_PASSWORD 为空：尝试使用 data/steam 里保存的 Steam 登录会话"
        log_info "If the log stops at a password prompt, there is no saved session: run"
        log_info "'docker attach puppy-stardew' and type it, or set STEAM_PASSWORD in .env and restart."
        log_info "如果日志停在要求输入密码的地方，说明没有保存的会话：用 docker attach puppy-stardew 输入，"
        log_info "或者在 .env 里填上 STEAM_PASSWORD 后重启。"
    fi
    if [ "$steam_branch" != "public" ]; then
        log_info "Steam branch / Steam 分支: $steam_branch"
    fi

    # Run steamcmd WITHOUT pipe - this preserves stdin! (Steam Guard prompt)
    # 运行 steamcmd 不使用管道 - 保留stdin！（Steam Guard 提示要用）
    steamcmd_app_update /home/steam/stardewvalley "$steam_app" "$steam_branch" "$login_mode"

    DOWNLOAD_EXIT_CODE=$?

    # Check result
    if [ -f "/home/steam/stardewvalley/StardewValley" ]; then
        log_info "✅ Game downloaded successfully!"
        log_info "✅ 游戏下载完成！"
        return 0
    else
        log_error "❌ Game download failed (exit code: $DOWNLOAD_EXIT_CODE)"
        log_error "❌ 游戏下载失败（退出码：$DOWNLOAD_EXIT_CODE）"
        log_error ""
        log_error "Common causes / 常见原因："
        if [ "$login_mode" = "cached" ]; then
            log_error "  0. No saved Steam login: set STEAM_PASSWORD once (it can be removed again later)"
            log_error "  0. 没有保存的 Steam 登录会话：先填一次 STEAM_PASSWORD（下载完可以再删掉）"
        fi
        log_error "  1. Steam Guard code incorrect / Steam Guard 验证码错误"
        log_error "  2. Network timeout / 网络超时"
        log_error "  3. Insufficient disk space / 磁盘空间不足"
        log_error "  4. Steam API rate limit / Steam API 速率限制"
        return 1
    fi
}

# prepare_x11_socket_dir <dir>: make <dir> (normally /tmp/.X11-unix) a real folder owned by
# root with mode 1777. A symlink or file in its place is removed; a folder owned by someone else
# (left in /tmp by the steam user on an earlier start) is moved aside. Returns 1 when <dir> is
# still not a root-owned folder afterwards.
# 让 /tmp/.X11-unix 成为 root 所有的普通目录（1777）：符号链接或文件删掉，别人的目录挪开。
prepare_x11_socket_dir() {
    local d="${1:-/tmp/.X11-unix}" aside
    if [ -L "$d" ] || { [ -e "$d" ] && [ ! -d "$d" ]; }; then
        log_warn "$d 不是普通目录（可能是符号链接），已删除 / $d is not a plain folder (maybe a symlink), removed"
        rm -f -- "$d" 2>/dev/null
    elif [ -d "$d" ] && [ "$(stat -c %u -- "$d" 2>/dev/null)" != "0" ]; then
        aside="$d.old-$(date +%s)-$$"
        log_warn "$d 不归 root 所有，挪到 $aside / $d is not owned by root, moved to $aside"
        mv -T -- "$d" "$aside" 2>/dev/null || rm -rf --one-file-system -- "$d" 2>/dev/null
    fi
    [ -e "$d" ] || [ -L "$d" ] || mkdir -m 1777 -- "$d" 2>/dev/null
    if [ -L "$d" ] || [ ! -d "$d" ] || [ "$(stat -c %u -- "$d" 2>/dev/null)" != "0" ]; then
        return 1
    fi
    chmod 1777 -- "$d" 2>/dev/null
    return 0
}

# =============================================
# GPU-related helper function
# GPU 加速相关辅助函数
# =============================================
start_gpu_xorg() {
    local context=${1:-"unknown"}
    if [ "$USE_GPU" != "true" ]; then
        log_warn "USE_GPU != true, skipping GPU startup (context: $context)"
        log_warn "USE_GPU != true，跳过 GPU 启动逻辑（context: $context）"
        return 3
    fi

    log_info "USE_GPU=true -> Attempting to start Xorg :99 for GPU rendering (context: $context)"
    log_info "USE_GPU=true -> 在 ${context} 阶段尝试启动 Xorg :99 以使用 GPU 渲染"
    rm -f /tmp/.X99-lock /tmp/.tX99-lock 2>/dev/null || true

    if [ -e /dev/dri/renderD128 ] || ls /dev/dri 2>/dev/null | grep -q .; then
        log_info "Detected /dev/dri, starting Xorg :99 (context: $context)"
        log_info "检测到 /dev/dri，准备启动 Xorg :99 (context: $context)"

        # X socket folder: /tmp is writable by steam and kept across restarts, so make sure it
        # is a real root-owned folder before chmod (chmod follows symlinks).
        # X 的 socket 目录：/tmp 里 steam 也能写，先确认它是 root 自己的普通目录再 chmod。
        if ! prepare_x11_socket_dir /tmp/.X11-unix; then
            log_warn "/tmp/.X11-unix 不能安全使用，跳过 Xorg / /tmp/.X11-unix is not safe to use, Xorg skipped (context: $context)"
            return 2
        fi
        rm -f /tmp/.X11-unix/X99 2>/dev/null || true

        # The Xorg log goes to /var/log (root's own folder), never into the steam user's home.
        # Xorg 日志写到 /var/log（root 自己的目录），不写进 steam 用户的主目录。
        local xorg_log_dir=/var/log

        # Start Xorg in background
        Xorg -noreset +extension GLX +extension RANDR :99 -logfile "$xorg_log_dir/Xorg.0.log" &
        sleep 2

        # Set resolution via set-resolution.sh (the root-owned copy: this may run as root)
        local set_res="$PUPPY_ROOT_LIB_DIR/set-resolution.sh"
        if [ ! -x "$set_res" ] && [ "$(id -u)" != "0" ]; then set_res=/home/steam/scripts/set-resolution.sh; fi
        DISPLAY=:99 "$set_res" "${RESOLUTION_WIDTH}" "${RESOLUTION_HEIGHT}" "${REFRESH_RATE}" || {
            log_warn "Failed to set resolution (context: $context), continuing with default"
            log_warn "设置分辨率失败（context: $context），将继续使用默认分辨率"
        }
        sleep 1

        if pgrep -x Xorg >/dev/null 2>&1; then
            export DISPLAY=${DISPLAY:-:99}
            log_info "✓ Xorg started on :99 (context: $context)"
            log_info "✓ Xorg 已在 :99 启动（context: $context）"
            if command -v glxinfo >/dev/null 2>&1; then
                log_info "OpenGL renderer:"
                glxinfo | grep -i "OpenGL renderer" | head -n 1 || true
            fi
            return 0
        else
            log_warn "Xorg failed to start (context: $context)"
            log_warn "Xorg 未能在 ${context} 阶段启动"
            return 2
        fi
    else
        log_warn "/dev/dri not detected, skipping Xorg startup (context: $context)"
        log_warn "/dev/dri 未检测到或不可访问，跳过 Xorg 启动（context: $context）"
        return 1
    fi
}

# Shared deployment helpers (Steam credentials, Supervisor runner, ...)
# 部署辅助函数（Steam 凭据、Supervisor 运行循环等）
# As root only the root-owned copy is sourced; the copy in /home/steam/scripts is steam's.
# root 阶段只加载 root 所有的那一份。
if [ -f "$PUPPY_ROOT_LIB_DIR/deploy-lib.sh" ]; then
    # shellcheck source=/dev/null
    . "$PUPPY_ROOT_LIB_DIR/deploy-lib.sh"
elif [ "$(id -u)" != "0" ] && [ -f /home/steam/scripts/deploy-lib.sh ]; then
    # shellcheck source=/dev/null
    . /home/steam/scripts/deploy-lib.sh
fi

VERSIONS_FILE="${VERSIONS_FILE:-/home/steam/versions.env}"
# versions_value <KEY>: one value from versions.env (never sourced)
versions_value() {
    [ -f "$VERSIONS_FILE" ] || return 0
    sed -n "s/^[[:space:]]*$1=[\"']\{0,1\}\([^\"' #]*\).*/\1/p" "$VERSIONS_FILE" | tail -n 1
}

HG_BASE_DIR="/home/steam/.local/share/puppy-stardew"
HG_RUN_DIR="${HOSTGUARD_RUN_DIR:-$HG_BASE_DIR/run}"
HG_DATA_DIR="${HOSTGUARD_DATA_DIR:-$HG_BASE_DIR/logs/hostguard}"
SUPERVISOR_DATA_DIR_EFFECTIVE="${SUPERVISOR_DATA_DIR:-$HG_BASE_DIR/logs/supervisor}"

# hg_dir_under_base <dir> [base]: true when <dir> (after resolving every symlink, also for parts
# that do not exist yet) is strictly inside <base> as written (default HG_BASE_DIR). The base is
# compared as a literal path, so a symlinked base never counts as inside.
# 目录解析符号链接后必须在 HG_BASE_DIR 里面，root 阶段才会去 chown/chmod 它。
hg_dir_under_base() {
    local dir="$1" base="${2:-$HG_BASE_DIR}" real
    [ -n "$dir" ] || return 1
    case "$dir" in /*) ;; *) return 1 ;; esac
    real="$(realpath -m -- "$dir" 2>/dev/null)" || return 1
    case "$real" in "$base"/?*) return 0 ;; *) return 1 ;; esac
}

# prepare_hostguard_dirs: create the run dir (not persistent) and the persistent data dirs,
# owned by steam (UID 1000). Works as root (chown) and as steam (mkdir only).
# As root:
#  - nothing is done when the path of HG_BASE_DIR itself has a symlink in it;
#  - a folder from HOSTGUARD_RUN_DIR / HOSTGUARD_DATA_DIR / SUPERVISOR_DATA_DIR is only created
#    and chowned when it resolves inside HG_BASE_DIR;
#  - mkdir/chown/chmod are only used on paths with no symlink in them (run/commands and its
#    subfolders included), and chown never follows a symlink or changes a hard-linked file.
# 以 root 运行时：HG_BASE_DIR 路径里有符号链接就什么都不做；只处理解析后在 HG_BASE_DIR 里面的
# 目录；mkdir/chown/chmod 只用在没有符号链接的路径上，chown 不跟随符号链接、不改有多个硬链接的文件。
prepare_hostguard_dirs() {
    local is_root=false d
    local -a own=()
    [ "$(id -u)" = "0" ] && is_root=true
    if [ "$is_root" != true ]; then
        mkdir -p "$HG_RUN_DIR/commands/done" "$HG_RUN_DIR/commands/failed" \
                 "$HG_DATA_DIR" "$SUPERVISOR_DATA_DIR_EFFECTIVE" \
                 "$HG_BASE_DIR/backups/hostguard" "$HG_BASE_DIR/backups/modstack" \
                 "$HG_BASE_DIR/backups/game-snapshots" 2>/dev/null || true
        chmod 700 "$HG_RUN_DIR" 2>/dev/null || true
        return 0
    fi

    if ! puppy_path_is_literal "$HG_BASE_DIR"; then
        log_warn "不处理 HostGuard 目录：$HG_BASE_DIR 的路径里有符号链接 / HostGuard folders skipped: a part of $HG_BASE_DIR is a symlink"
        return 0
    fi
    for d in "$HG_RUN_DIR" "$HG_DATA_DIR" "$SUPERVISOR_DATA_DIR_EFFECTIVE"; do
        if ! hg_dir_under_base "$d"; then
            log_warn "不处理目录 $d：解析后不在 $HG_BASE_DIR 里面（root 阶段只改这个目录下的权限）/ skipped $d: not inside $HG_BASE_DIR after resolving symlinks"
            continue
        fi
        # Inside the base after resolving: use the resolved path from here on, so no symlink is
        # followed by mkdir/chown/chmod.
        own+=("$(realpath -m -- "$d")")
    done
    local o
    for o in "${own[@]}"; do
        puppy_root_mkdir "$o"
        if [ "$o" = "$(realpath -m -- "$HG_RUN_DIR")" ]; then
            # run/commands and its subfolders: only when none of them is a symlink
            puppy_root_mkdir "$o/commands" && puppy_root_mkdir "$o/commands/done" "$o/commands/failed"
        fi
    done
    puppy_root_mkdir "$HG_BASE_DIR/backups" && puppy_root_mkdir "$HG_BASE_DIR/backups/hostguard" \
        "$HG_BASE_DIR/backups/modstack" "$HG_BASE_DIR/backups/game-snapshots"
    if [ "${#own[@]}" -gt 0 ]; then
        puppy_root_chown_tree "${own[@]}"
    fi
    for o in "$HG_BASE_DIR/backups/hostguard" "$HG_BASE_DIR/backups/modstack" "$HG_BASE_DIR/backups/game-snapshots"; do
        if puppy_path_is_literal "$o" && [ -d "$o" ]; then chown -h 1000:1000 -- "$o" 2>/dev/null || true; fi
    done
    # The run dir holds the Supervisor API token: only the steam user may read it.
    # run 目录里有 Supervisor API 令牌，只允许 steam 用户读取。
    # (chmod follows symlinks: only on a run dir inside HG_BASE_DIR whose path has no symlink.)
    local run_real
    run_real="$(realpath -m -- "$HG_RUN_DIR" 2>/dev/null)"
    if hg_dir_under_base "$HG_RUN_DIR" && puppy_path_is_literal "$run_real" && [ -d "$run_real" ]; then
        chmod 700 -- "$run_real" 2>/dev/null || true
    fi
}

# clear_stale_run_files: a `docker restart` keeps the container file system, so the previous
# game's state file and unprocessed commands would still be there. Remove them before the
# Supervisor and the game start (results in commands/done and commands/failed are kept).
# docker restart 会保留容器文件系统：启动前清掉上一次留下的状态文件和没处理的命令。
clear_stale_run_files() {
    rm -f "$HG_RUN_DIR/hostguard-state.json" "$HG_RUN_DIR/hostguard-state.json.tmp" 2>/dev/null
    find "$HG_RUN_DIR/commands" -maxdepth 1 -type f \( -name '*.json' -o -name '*.tmp' \) -delete 2>/dev/null
    return 0
}

# start_supervisor: run the HostGuard Supervisor in the background (contract: started by the
# entrypoint before the game; SUPERVISOR_ENABLED=false turns it off).
# 在游戏启动前把 Supervisor 放到后台运行；SUPERVISOR_ENABLED=false 时不启动。
start_supervisor() {
    local index="/home/steam/supervisor/index.js"
    if [ "$(puppy_bool "${SUPERVISOR_ENABLED:-}" true)" != "true" ]; then
        log_info "Supervisor disabled (SUPERVISOR_ENABLED=false) / 监督进程已关闭"
        return 0
    fi
    if [ ! -f "$index" ]; then
        log_warn "Supervisor not found at $index, skipped / 找不到 Supervisor，跳过"
        return 0
    fi
    if ! command -v node >/dev/null 2>&1; then
        log_warn "node not found, Supervisor not started / 找不到 node，未启动 Supervisor"
        return 0
    fi
    supervisor_run_loop "$index" "$SUPERVISOR_DATA_DIR_EFFECTIVE/console.log" &
    log_info "✓ Supervisor started (PID: $!, log: logs/supervisor/console.log)"
    log_info "✓ 监督进程已启动（本机 API 只监听 127.0.0.1:${SUPERVISOR_API_PORT:-18701}，不对外开放）"
}

# =============================================
# Phase 1: Root Initialization
# 阶段1：Root 初始化
#
# Permission fixes are handled by the init container (init-container.sh).
# This phase only handles GPU Xorg startup (requires root) and user switch.
# 权限修复由初始化容器 (init-container.sh) 处理。
# 此阶段仅处理 GPU Xorg 启动（需要 root）和用户切换。
# =============================================

configure_audio_driver
configure_performance_mode

if [ "$(id -u)" = "0" ]; then
    log_step "================================================"
    log_step "  Phase 1: Root Initialization"
    log_step "  阶段1：Root 初始化"
    log_step "================================================"

    # Fix libcurl compatibility for SteamCMD (idempotent, fast)
    if [ ! -e "/usr/lib/x86_64-linux-gnu/libcurl.so.4" ]; then
        ln -sf /usr/lib/i386-linux-gnu/libcurl.so.4 /usr/lib/x86_64-linux-gnu/libcurl.so.4
        log_info "✅ libcurl symlink created"
    fi

    # Try to start Xorg in root phase if USE_GPU=true
    # Xorg requires root privileges to access /dev/dri
    if [ "$USE_GPU" = "true" ]; then
        start_gpu_xorg "root" || {
            log_warn "GPU startup in root phase unsuccessful, will fallback to Xvfb"
        }
    fi

    # These folders are in the steam user's home, so steam can change any part of the path
    # (for example replace /home/steam/.local with a folder holding a symlink). Root uses a path
    # only when no part of it is a symlink, and chown never follows a symlink or changes a
    # hard-linked file (deploy-lib.sh: puppy_root_mkdir, puppy_root_chown_tree).
    # 这些目录在 steam 用户的主目录里，路径的任何一段 steam 都能换掉。root 只用没有符号链接的路径，
    # chown 不跟随符号链接，也不改有多个硬链接的文件。
    puppy_root_mkdir "$HG_BASE_DIR" && puppy_root_mkdir "$HG_BASE_DIR/logs" "$HG_BASE_DIR/backups"
    puppy_root_mkdir /home/steam/web-panel/data
    puppy_root_chown_tree "$HG_BASE_DIR" /home/steam/web-panel/data
    # HostGuard / Supervisor directories (contract: docs/hostguard/architecture.md)
    # HostGuard 和 Supervisor 用的目录
    prepare_hostguard_dirs

    log_info "Switching to steam user..."

    # Re-execute this script as steam user. run-as-steam.sh stays PID 1 and passes
    # `docker stop` on to the game with time to exit (runuser alone gives it about 2 seconds).
    # 以 steam 用户重新执行本脚本。run-as-steam.sh 留作 1 号进程，docker stop 时给游戏留出退出时间。
    # Only the root-owned copy (the one in /home/steam/scripts belongs to steam).
    # 只用 root 所有的那一份（/home/steam/scripts 里的属于 steam 用户）。
    if [ -x "$PUPPY_ROOT_LIB_DIR/run-as-steam.sh" ]; then
        exec "$PUPPY_ROOT_LIB_DIR/run-as-steam.sh" env DISPLAY="$DISPLAY" "$0" "$@"
    fi
    exec runuser -u steam -- env DISPLAY="$DISPLAY" "$0" "$@"
fi

# =============================================
# Phase 2: Steam User Operations
# 阶段2：Steam 用户操作
# =============================================

log_step "================================================"
log_step "  Puppy Stardew Server v1.1.1 Starting..."
log_step "  小狗星谷服务器 v1.1.1 启动中..."
log_step "================================================"

# Verify we're running as steam user
if [ "$(id -u)" != "1000" ]; then
    log_error "ERROR: Script must run as steam user (UID 1000)"
    log_error "错误：脚本必须以 steam 用户（UID 1000）运行"
    exit 1
fi

# Step 1: Validate Steam credentials (supports Docker Secrets)
# 步骤 1：验证 Steam 凭证（支持 Docker Secrets）
#
# Steam login is only needed to DOWNLOAD the game (first start, or after data/game was
# emptied) and for the manual `./update.sh game`. Once the game is installed the server starts
# without any Steam credentials, so STEAM_PASSWORD can be removed from .env afterwards.
# Steam Guard: the first login needs the code once (docker attach, or STEAM_GUARD_CODE).
# SteamCMD then keeps a login session in data/steam (mounted at /home/steam/Steam), which
# later logins with only STEAM_USERNAME try to reuse. Credentials are never printed.
# 只有下载游戏（首次启动或 data/game 被清空后）和手动运行 ./update.sh game 时才需要登录 Steam。
# 游戏装好后，不填 Steam 账号密码也能启动，所以下载完可以把 STEAM_PASSWORD 从 .env 删掉。
# Steam Guard 验证码只在第一次登录时需要输入一次；SteamCMD 会把登录会话保存在 data/steam，
# 之后只填 STEAM_USERNAME 时会尝试沿用。日志里不会打印账号密码。
log_step "Step 1: Validating configuration..."

steam_load_secrets /run/secrets
GAME_BINARY="/home/steam/stardewvalley/StardewValley"
STEAM_DECISION="$(steam_credentials_decision "$GAME_BINARY")"

case "$STEAM_DECISION" in
    installed)
        log_info "Game already installed: Steam login not needed for this start"
        log_info "游戏已安装：本次启动不需要登录 Steam"
        ;;
    download|download-cached)
        log_info "Steam username / Steam 用户名: $(steam_mask "$STEAM_USERNAME")"
        ;;
    *)
        log_error "Game not installed and STEAM_USERNAME is not set!"
        log_error "游戏还没下载，且 STEAM_USERNAME 未设置！"
        log_error "Set STEAM_USERNAME and STEAM_PASSWORD via .env file or Docker Secrets for the first download."
        log_error "首次下载游戏需要在 .env 或 Docker Secrets 里设置 STEAM_USERNAME 和 STEAM_PASSWORD。"
        exit 1
        ;;
esac

# Step 2: Download game if needed
if [ "$STEAM_DECISION" != "installed" ]; then
    log_step "Step 2: Downloading Stardew Valley..."
    log_warn "Game files not found. Downloading from Steam..."
    log_warn "未找到游戏文件。正在从 Steam 下载..."
    log_warn "This will take 5-10 minutes depending on your connection."
    log_warn "根据网络情况，此过程需要 5-10 分钟。"
    log_warn "The current public Steam build is downloaded. The image is tested with Stardew Valley $(versions_value GAME_VERSION)."
    log_warn "下载的是 Steam 当前的版本；本镜像按星露谷 $(versions_value GAME_VERSION) 测试。"
    log_warn "刚下载的这次启动还无法判断游戏版本；从下一次启动起，版本检查会读 SMAPI 日志，版本不对时默认停用 HostGuard。"
    log_warn "The version cannot be checked on this first start; from the next start on, a different version turns HostGuard off by default."
    log_warn ""

    # Old Steam logs and temp files are removed. The saved login session in data/steam/config
    # is KEPT (it is what makes later logins work without a new Steam Guard code); set
    # STEAM_CLEAR_SESSION=true once to throw it away (e.g. after changing the Steam account).
    # 清理旧的 Steam 日志和临时文件。data/steam/config 里保存的登录会话默认保留（之后登录就不用
    # 再输 Steam Guard 验证码）；换了 Steam 账号或会话坏了，设一次 STEAM_CLEAR_SESSION=true 清掉。
    log_info "Cleaning Steam logs and temp files..."
    rm -rf /home/steam/Steam/logs/* 2>/dev/null || true
    rm -rf /tmp/steam* 2>/dev/null || true
    if [ "$(puppy_bool "${STEAM_CLEAR_SESSION:-}" false)" = "true" ]; then
        log_warn "STEAM_CLEAR_SESSION=true: removing the saved Steam login session (data/steam/config)"
        log_warn "STEAM_CLEAR_SESSION=true：删除保存的 Steam 登录会话，这次登录可能要输入 Steam Guard 验证码"
        rm -rf /home/steam/Steam/config/* 2>/dev/null || true
    fi
    if [ "$STEAM_DECISION" = "download" ]; then
        LOGIN_MODE=password
    else
        LOGIN_MODE=cached
    fi

    # Download game (handles Steam Guard automatically)
    if ! download_game_via_steam "$LOGIN_MODE"; then
        log_error "Failed to download game. Container will exit."
        log_error "游戏下载失败。容器将退出。"
        exit 1
    fi
else
    log_step "Step 2: Game files found, skipping download"
    log_info "✓ Stardew Valley already downloaded"
    log_info "✓ 星露谷物语已下载"
fi

# The Steam password is not needed after this point: keep it out of every process started
# below (web panel, Supervisor, game).
# 之后不再需要 Steam 密码：不让它出现在后面启动的任何进程（面板、Supervisor、游戏）的环境里。
unset STEAM_PASSWORD STEAM_GUARD_CODE

# Step 2.5: Version lock - compare the installed game / SMAPI with docker/versions.env
# 步骤 2.5：版本锁定——把已安装的游戏和 SMAPI 与 versions.env 比较
HOSTGUARD_VERSION_BLOCKED=false
if [ -x "/home/steam/scripts/game-version-check.sh" ]; then
    /home/steam/scripts/game-version-check.sh
    VERSION_CHECK_RC=$?
    case "$VERSION_CHECK_RC" in
        0) ;;
        2)
            HOSTGUARD_VERSION_BLOCKED=true
            log_warn "Version mismatch: HostGuard stays off for this start (VERSION_LOCK_ACTION)"
            log_warn "版本不一致：本次启动不启用 HostGuard（见 VERSION_LOCK_ACTION）"
            ;;
        *)
            log_error "Game version does not match the version lock (VERSION_LOCK_ACTION=stop / GAME_BUILD_STRICT=true). Container will exit."
            log_error "游戏版本与锁定的不一致（VERSION_LOCK_ACTION=stop 或 GAME_BUILD_STRICT=true），容器退出。"
            log_error "Roll back: ./update.sh game-rollback   回滚：./update.sh game-rollback"
            exit 1
            ;;
    esac
fi
export HOSTGUARD_VERSION_BLOCKED

# Step 3: Install SMAPI
log_step "Step 3: Installing SMAPI mod loader..."

if [ ! -f "/home/steam/stardewvalley/StardewModdingAPI" ]; then
    log_info "Installing SMAPI..."
    cd /home/steam
    echo "1" | dotnet smapi/SMAPI*/internal/linux/SMAPI.Installer.dll --install --game-path /home/steam/stardewvalley

    if [ $? -ne 0 ]; then
        log_error "Failed to install SMAPI!"
        log_error "SMAPI 安装失败！"
        exit 1
    fi

    log_info "✓ SMAPI installed successfully!"
else
    log_info "✓ SMAPI already installed"
fi

# Step 4: Install mods
log_step "Step 4: Installing mods..."

mkdir -p /home/steam/stardewvalley/Mods

if [ -d "/home/steam/preinstalled-mods" ]; then
    # AutoHideHost may be parked as .AutoHideHost.disabled (DISABLE_AUTOHIDEHOST=true): that
    # still means the mods were installed before, so do not copy everything in again.
    # AutoHideHost 可能被改名停用了，那也说明模组装过，不要重新整体复制。
    if [ -d "/home/steam/stardewvalley/Mods/AutoHideHost" ] || [ -d "/home/steam/stardewvalley/Mods/.AutoHideHost.disabled" ]; then
        log_info "✓ Mods already installed"
    else
        log_info "Installing mods..."
        cp -r /home/steam/preinstalled-mods/* /home/steam/stardewvalley/Mods/
        log_info "✓ Mods installed successfully!"
    fi

    log_info "Installed mods:"
    ls -1 /home/steam/stardewvalley/Mods/ | while read mod; do
        log_info "  ✓ $mod"
    done
fi

# Step 4.5: Install user-provided mods from custom-mods volume
# 步骤 4.5：从 custom-mods 卷安装用户提供的模组
CUSTOM_MODS_DIR="/home/steam/custom-mods"
if [ -d "$CUSTOM_MODS_DIR" ] && [ "$(ls -A "$CUSTOM_MODS_DIR" 2>/dev/null)" ]; then
    log_step "Step 4.5: Installing custom mods..."
    log_info "Found custom mods in $CUSTOM_MODS_DIR"

    for mod_entry in "$CUSTOM_MODS_DIR"/*; do
        mod_name=$(basename "$mod_entry")

        # Skip hidden files
        [[ "$mod_name" == .* ]] && continue

        if [ -d "$mod_entry" ]; then
            # It's a mod directory - copy to Mods/
            log_info "  Installing mod: $mod_name"
            cp -r "$mod_entry" "/home/steam/stardewvalley/Mods/$mod_name"
        elif [[ "$mod_entry" == *.zip ]]; then
            # It's a zip file - extract to Mods/
            log_info "  Extracting mod: $mod_name"
            unzip -q -o "$mod_entry" -d "/home/steam/stardewvalley/Mods/" 2>/dev/null || {
                log_warn "  ⚠ Failed to extract: $mod_name"
            }
        fi
    done
    log_info "✓ Custom mods installed"
fi

# Step 4.6: HostGuard (auto co-op load, festivals, events) and conflict handling
# 步骤 4.6：HostGuard（重启直进联机、节日、事件）及与旧模组的冲突处理
if [ -f "/home/steam/scripts/hostguard-setup.sh" ]; then
    log_step "Step 4.6: Configuring HostGuard..."
    # shellcheck source=/dev/null
    . /home/steam/scripts/hostguard-setup.sh
fi

# Step 5: Setup virtual display
log_step "Step 5: Starting virtual display..."

# Check if Xorg is already running from root phase
START_XVFB_FALLBACK=false

if pgrep -x Xorg >/dev/null 2>&1; then
    export DISPLAY=${DISPLAY:-:99}
    log_info "Detected Xorg process, using DISPLAY=${DISPLAY}"
    log_info "检测到 Xorg 进程，使用 DISPLAY=${DISPLAY}"
    if command -v glxinfo >/dev/null 2>&1; then
        log_info "OpenGL renderer:"
        glxinfo | grep -i "OpenGL renderer" | head -n 1 || true
    fi
else
    # Fallback to Xvfb if GPU not enabled or failed
    if [ "$USE_GPU" = "true" ]; then
        log_warn "Xorg not running in steam phase, falling back to Xvfb"
        log_warn "steam 阶段 Xorg 未运行，回退到 Xvfb（软件渲染）"
    fi
    START_XVFB_FALLBACK=true
fi

# Start Xvfb as fallback
if [ "$START_XVFB_FALLBACK" = "true" ]; then
    log_info "Starting Xvfb (software rendering fallback)..."
    log_info "启动 Xvfb（软件渲染后备）..."
    rm -f /tmp/.X99-lock /tmp/.X11-unix/X99 2>/dev/null || true
    Xvfb :99 -screen 0 "${RESOLUTION_WIDTH}x${RESOLUTION_HEIGHT}x${XVFB_COLOR_DEPTH}" -ac +extension GLX +render -noreset "${XVFB_FB_ARGS[@]}" &
    export DISPLAY=${DISPLAY:-:99}
    sleep 3
    log_info "✓ Virtual display started on ${DISPLAY} (${RESOLUTION_WIDTH}x${RESOLUTION_HEIGHT}x${XVFB_COLOR_DEPTH})"
    log_info "✓ 虚拟显示已启动 ${DISPLAY} (${RESOLUTION_WIDTH}x${RESOLUTION_HEIGHT}x${XVFB_COLOR_DEPTH})"
fi

# Step 6: Start VNC server (optional)
if [ "$ENABLE_VNC" = "true" ]; then
    log_step "Step 6: Starting VNC server..."

    # Do not ship a weak well-known default. If no password is provided, generate
    # a random one at runtime and persist it to a protected file for the operator.
    VNC_PASSWORD_FILE="/home/steam/web-panel/data/vnc_password.txt"
    VNC_PASSWORD_GENERATED=false
    if [ -z "$VNC_PASSWORD" ]; then
        VNC_PASSWORD=$(LC_ALL=C tr -dc 'A-Za-z0-9' </dev/urandom 2>/dev/null | head -c 8)
        VNC_PASSWORD_GENERATED=true
    fi

    if [ ${#VNC_PASSWORD} -gt 8 ]; then
        log_warn "VNC password > 8 chars, truncating to 8 characters (x11vnc limit)"
        VNC_PASSWORD="${VNC_PASSWORD:0:8}"
    fi

    # Persist the effective password to a 0600 file so the monitor and operator
    # can read it without printing the secret to container logs.
    export VNC_PASSWORD
    mkdir -p "$(dirname "$VNC_PASSWORD_FILE")" 2>/dev/null || true
    if printf '%s' "$VNC_PASSWORD" > "$VNC_PASSWORD_FILE" 2>/dev/null; then
        chmod 600 "$VNC_PASSWORD_FILE" 2>/dev/null || true
    fi

    # Wait for X server to be fully ready
    sleep 2

    # Start x11vnc pointing to current DISPLAY
    log_info "Starting x11vnc on display ${DISPLAY} (port 5900)..."
    x11vnc -display "${DISPLAY}" -forever -shared -passwd "$VNC_PASSWORD" -rfbport 5900 -noxdamage -bg 2>&1 | grep -v "^$"

    # Wait for x11vnc to start
    sleep 2

    # Verify VNC is running
    if pgrep -x "x11vnc" >/dev/null; then
        log_info "✓ VNC server started successfully on port 5900"
        if [ "$VNC_PASSWORD_GENERATED" = "true" ]; then
            log_info "  A random VNC password was generated (VNC_PASSWORD was not set)."
        fi
        log_info "  Password stored at: $VNC_PASSWORD_FILE (not printed to logs)"
        log_info "  Retrieve it with: docker exec <container> cat $VNC_PASSWORD_FILE"
        log_info "  Connect to: your-server-ip:5900"

        # Start VNC monitor to keep it alive
        # 启动 VNC 监控，保持服务存活
        if [ -f "/home/steam/scripts/vnc-monitor.sh" ]; then
            log_info "Starting VNC health monitor..."
            /home/steam/scripts/vnc-monitor.sh &
            log_info "✓ VNC monitor started (30s check interval)"
        fi
    else
        log_error "✗ VNC server failed to start"
        log_error "Check logs above for errors"
    fi
else
    log_step "Step 6: VNC disabled (set ENABLE_VNC=true to enable)"
fi

# Step 7: Setup optimized game config for VNC display
log_step "Step 7: Configuring game display settings..."

CONFIG_DIR="/home/steam/.config/StardewValley"
CONFIG_FILE="$CONFIG_DIR/startup_preferences"
TEMPLATE="/home/steam/startup_preferences.template"

# Create config directory if not exists
mkdir -p "$CONFIG_DIR"

# Copy optimized config template if startup_preferences doesn't exist yet
# 如果startup_preferences还不存在，复制优化的配置模板
if [ ! -f "$CONFIG_FILE" ]; then
    if [ -f "$TEMPLATE" ]; then
        cp "$TEMPLATE" "$CONFIG_FILE"
        log_info "✓ Applied optimized display config (fullscreen mode for VNC)"
        log_info "✓ 已应用优化的显示配置（VNC全屏模式）"
    else
        log_warn "⚠ Template not found, game will use default settings"
    fi
else
    log_info "✓ Game config already exists, keeping user settings"
fi

apply_startup_preferences_tuning "$CONFIG_FILE"
if [ "$LOW_PERF_MODE" = "true" ]; then
    log_info "✓ Applied low performance startup preferences"
    log_info "✓ 已应用低性能启动偏好设置"
fi

# Step 7.5: Select save if specified
if [ -n "$SAVE_NAME" ]; then
    log_step "Step 7.5: Selecting save file..."
    /home/steam/scripts/save-selector.sh
fi

# Step 8: Start log monitoring (optional)
if [ "$ENABLE_LOG_MONITOR" = "true" ]; then
    log_step "Step 8: Starting log monitoring..."

    if [ -f "/home/steam/scripts/log-monitor.sh" ]; then
        /home/steam/scripts/log-monitor.sh &
        log_info "✓ Log monitoring started"
    fi
else
    log_step "Step 8: Log monitoring disabled"
fi

# Step 9: Start game server
log_step "Step 9: Starting game server..."
log_info "================================================"
log_info "  Server is starting!"
log_info "  服务器启动中！"
log_info "================================================"
log_info ""
log_info "Save setup options:"
log_info "存档初始化方式："
log_info "  1. Web panel: http://localhost:18642 (set admin password on first visit)"
log_info "  1. Web 面板：http://localhost:18642（首次访问先设置管理密码）"
log_info "  2. Upload an existing save in the panel and set it as the default auto-load save"
log_info "  2. 在面板上传现有存档，并设为默认自动加载存档"
log_info "  3. Optional: use VNC only if you want to create a new save manually in-game"
log_info "  3. 可选：只有想手动进游戏创建新存档时才使用 VNC"
log_info ""
log_info "Players connect via:"
log_info "玩家连接方式："
log_info "  1. Open Stardew Valley → CO-OP → Join LAN Game"
log_info "  1. 打开星露谷物语 → CO-OP → 加入局域网游戏"
log_info "  2. Server will appear automatically, or enter server IP directly"
log_info "  2. 服务器会自动出现，或直接输入服务器IP"
log_info "  3. No port number needed (default: 24642/UDP)"
log_info "  3. 无需输入端口号（默认：24642/UDP）"
log_info "================================================"
log_info ""

cd /home/steam/stardewvalley

# Step 8.5: HostGuard Supervisor (heartbeat watch, limited restarts, backups, notifications)
# 步骤 8.5：HostGuard 监督进程（心跳检测、受限重启、备份、通知）
log_step "Step 8.5: Starting HostGuard Supervisor..."
prepare_hostguard_dirs
clear_stale_run_files
start_supervisor

# Start unified event handler in background
log_info "Starting unified event handler..."
/home/steam/scripts/event-handler.sh &

# Start auto-backup if enabled
if [ "$ENABLE_AUTO_BACKUP" = "true" ]; then
    log_info "Starting auto-backup service..."
    /home/steam/scripts/auto-backup.sh &
fi

# Start status reporter (Prometheus metrics + JSON status)
log_info "Starting status reporter (metrics port: ${METRICS_PORT:-9090})..."
/home/steam/scripts/status-reporter.sh &

# Start web panel
log_info "Starting web management panel (port: 18642)..."
cd /home/steam/web-panel
node server.js &
WEB_PANEL_PID=$!
log_info "✓ Web panel started (PID: $WEB_PANEL_PID)"
log_info "  Access at: http://localhost:18642"
cd /home/steam/stardewvalley

# Start player access control if configured
if [ -f "/home/steam/.config/StardewValley/player-access.conf" ]; then
    log_info "Starting player access control..."
    /home/steam/scripts/player-access.sh &
fi

# Start crash monitor if enabled
if [ "$ENABLE_CRASH_RESTART" = "true" ]; then
    log_info "Starting game with crash auto-restart..."
    log_info "启动游戏（崩溃自动重启模式）..."

    # Use crash-monitor.sh which wraps game in restart loop
    exec /home/steam/scripts/crash-monitor.sh
else
    # Pending backup restore + IP connection setting, right before the game starts
    # 游戏启动前：应用待恢复的备份、检查 IP 直连设置
    if [ -f "/home/steam/scripts/pre-game-start.sh" ]; then
        bash /home/steam/scripts/pre-game-start.sh || true
    fi
    # Run game with exec (traditional, container exits on crash).
    # docker stop: run-as-steam.sh (PID 1) sends SIGCONT + SIGTERM straight to this process and
    # SIGKILLs it after GAME_STOP_GRACE + 10 seconds (default 30). Without run-as-steam.sh
    # (GAME_STOP_GRACE=0) runuser is PID 1 and kills the game 2 seconds after SIGTERM.
    # docker stop 时 run-as-steam.sh 直接给游戏发 SIGTERM，最多等 GAME_STOP_GRACE + 10 秒。
    exec ./StardewModdingAPI --server
fi
