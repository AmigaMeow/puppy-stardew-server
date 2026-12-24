#!/bin/bash
# Game version lock check / 游戏版本锁定检查
#
# Runs at every container start, before mods are configured. It compares what is installed
# with the pinned stack in versions.env (GAME_VERSION, SMAPI_VERSION, STEAM_BUILD_ID):
#
#   * Steam buildid: read from SteamCMD's app manifest (steamapps/appmanifest_413150.acf).
#     This is Steam's depot build number, not the game's own version or the "build" a phone
#     shows; it only tells that the game files changed. The pin comes from, in this order:
#     GAME_BUILD_PIN (.env) > STEAM_BUILD_ID (versions.env) > data/logs/game-build-pin.txt
#     (learned automatically, see below, or written by `game-version-check.sh --accept`).
#   * Game and SMAPI version: read from the first lines of the previous SMAPI log
#     ("SMAPI 4.5.2 with Stardew Valley 1.6.15 ..."). The log is from the previous run, so it is
#     only trusted when the Steam buildid has not changed since that run.
#   * Learning: with no pin yet, when the log is trusted and shows GAME_VERSION, the current
#     buildid is stored as the pin. From then on a re-download of another version (e.g. 1.7)
#     is noticed before the game starts.
#
# 每次容器启动时（配置模组之前）执行，把已安装的游戏和 versions.env 里锁定的版本比较：
#   * Steam buildid：从 SteamCMD 的 app manifest 读取，只用来发现游戏文件变了。锁定值的来源
#     依次是 .env 的 GAME_BUILD_PIN、versions.env 的 STEAM_BUILD_ID、data/logs/game-build-pin.txt
#     （自动学到的，或 --accept 写入的）。
#   * 游戏和 SMAPI 版本：读上一次运行的 SMAPI 日志。只有 buildid 自上次运行以来没变时才可信。
#   * 自动学习：还没有锁定值、日志可信且显示的是 GAME_VERSION 时，把当前 buildid 记为锁定值。
#
# What happens on a mismatch / 不一致时怎么办（VERSION_LOCK_ACTION）：
#   disable-hostguard (default)  warn, exit 2: the entrypoint starts the game WITHOUT HostGuard
#                                (Mods/HostGuard is parked; the old ServerAutoLoad / Always On
#                                Server handling comes back). 默认：报警，本次不启用 HostGuard。
#   warn                         warn only, exit 0.  只报警。
#   stop                         exit 1: the container refuses to start. 拒绝启动。
#   GAME_BUILD_STRICT=true (batch 1 switch) means "stop".
#
# Usage:  game-version-check.sh            check (exit 0 ok/unknown/warn, 1 stop, 2 disable HostGuard)
#         game-version-check.sh --accept   store the current buildid as the pin (after a manual
#                                          upgrade you have tested); exit 0, or 1 when impossible
#         game-version-check.sh --report   read-only: compare the installed buildid with the pin,
#                                          write nothing; exit 0 same/unknown, 2 different
#
# Never sources versions.env. Paths can be overridden (tests): GAME_DIR, GAME_BUILD_RECORD,
# GAME_BUILD_PIN_FILE, VERSION_LOCK_STATUS_FILE, VERSIONS_FILE, SMAPI_LOG_FILE.

GAME_DIR="${GAME_DIR:-/home/steam/stardewvalley}"
GV_LOG_DIR="/home/steam/.local/share/puppy-stardew/logs"
GAME_BUILD_RECORD="${GAME_BUILD_RECORD:-$GV_LOG_DIR/game-build.txt}"
GAME_BUILD_PIN_FILE="${GAME_BUILD_PIN_FILE:-$(dirname "$GAME_BUILD_RECORD")/game-build-pin.txt}"
VERSION_LOCK_STATUS_FILE="${VERSION_LOCK_STATUS_FILE:-$(dirname "$GAME_BUILD_RECORD")/version-lock-status.txt}"
VERSIONS_FILE="${VERSIONS_FILE:-/home/steam/versions.env}"
SMAPI_LOG_FILE="${SMAPI_LOG_FILE:-/home/steam/.config/StardewValley/ErrorLogs/SMAPI-latest.txt}"

gv_log() { echo -e "\033[0;36m[Game-Version]\033[0m $1"; }

# gv_versions_value <KEY>: value from versions.env (KEY=value lines; the file is never sourced)
gv_versions_value() {
    [ -f "$VERSIONS_FILE" ] || return 0
    sed -n "s/^[[:space:]]*$1=[\"']\{0,1\}\([^\"' #]*\).*/\1/p" "$VERSIONS_FILE" | tail -n 1
}

# gv_acf_build: Steam buildid from the app manifest (empty when unknown)
gv_acf_build() {
    local app acf
    app="$(gv_versions_value STEAM_APP_ID)"
    app="${app:-413150}"
    acf="$GAME_DIR/steamapps/appmanifest_${app}.acf"
    [ -f "$acf" ] || return 0
    sed -n 's/^[[:space:]]*"buildid"[[:space:]]*"\([0-9]*\)".*/\1/p' "$acf" | head -n 1
}

# gv_action: warn | disable-hostguard | stop
gv_action() {
    if [ "$(printf '%s' "${GAME_BUILD_STRICT:-}" | tr '[:upper:]' '[:lower:]')" = "true" ]; then
        echo "stop"
        return
    fi
    case "$(printf '%s' "${VERSION_LOCK_ACTION:-}" | tr '[:upper:]' '[:lower:]' | tr -d '[:space:]')" in
        warn) echo "warn" ;;
        stop) echo "stop" ;;
        ''|disable-hostguard) echo "disable-hostguard" ;;
        *)
            gv_log "⚠ VERSION_LOCK_ACTION=${VERSION_LOCK_ACTION} 无法识别，按 disable-hostguard 处理 / unknown value, using disable-hostguard" >&2
            echo "disable-hostguard" ;;
    esac
}

gv_write_status() {
    mkdir -p "$(dirname "$VERSION_LOCK_STATUS_FILE")" 2>/dev/null
    printf '%s %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$1" > "$VERSION_LOCK_STATUS_FILE" 2>/dev/null || true
}

BUILD="$(gv_acf_build)"

# gv_pin: prints "<pin>|<source>" (GAME_BUILD_PIN > versions.env STEAM_BUILD_ID > pin file)
gv_pin() {
    local p
    p="$(printf '%s' "${GAME_BUILD_PIN:-}" | tr -dc '0-9')"
    [ -n "$p" ] && { echo "$p|GAME_BUILD_PIN"; return; }
    p="$(gv_versions_value STEAM_BUILD_ID | tr -dc '0-9')"
    [ -n "$p" ] && { echo "$p|versions.env STEAM_BUILD_ID"; return; }
    if [ -f "$GAME_BUILD_PIN_FILE" ]; then
        p="$(head -n 1 "$GAME_BUILD_PIN_FILE" | tr -dc '0-9')"
        [ -n "$p" ] && { echo "$p|$GAME_BUILD_PIN_FILE"; return; }
    fi
    echo "|"
}

# gv_fix_owner <file>: files written as root (docker compose run) go to the steam user
gv_fix_owner() {
    [ "$(id -u)" = "0" ] && chown 1000:1000 "$1" 2>/dev/null
    return 0
}

# ---- --report: read-only comparison (used by game-update.sh right after SteamCMD) ----
# Writes nothing, so the next container start still sees that the files changed.
# 只读对比：不写任何文件，下次启动时仍能发现游戏文件变了。
if [ "${1:-}" = "--report" ]; then
    gv_pin_line="$(gv_pin)"
    gv_p="${gv_pin_line%%|*}"; gv_src="${gv_pin_line#*|}"
    gv_log "已安装的 Steam buildid / installed buildid: ${BUILD:-未知/unknown}"
    gv_log "锁定的 buildid / pinned buildid: ${gv_p:-（还没有/none yet）}${gv_src:+（$gv_src）}"
    gv_log "本镜像支持的游戏版本 / supported game version: $(gv_versions_value GAME_VERSION)（versions.env）"
    if [ -z "$BUILD" ] || [ -z "$gv_p" ]; then
        gv_log "无法比较（缺 buildid 或锁定值），下次启动时会再检查 / cannot compare now; checked again at the next start"
        exit 0
    fi
    if [ "$gv_p" = "$BUILD" ]; then
        gv_log "✓ 和锁定值一致 / matches the pin"
        exit 0
    fi
    gv_log "⚠ 和锁定值不一致：下次启动时按 VERSION_LOCK_ACTION 处理（默认本次不启用 HostGuard）"
    gv_log "  Differs from the pin: the next start applies VERSION_LOCK_ACTION (default: HostGuard off)"
    exit 2
fi

# ---- --accept: store the current buildid as the learned pin --------------------
if [ "${1:-}" = "--accept" ]; then
    if [ -z "$BUILD" ]; then
        gv_log "❌ 读不到当前游戏的 Steam buildid（没有 app manifest），无法记录 / cannot read the current buildid"
        exit 1
    fi
    if [ -n "${GAME_BUILD_PIN:-}" ] || [ -n "$(gv_versions_value STEAM_BUILD_ID | tr -dc '0-9')" ]; then
        gv_log "⚠ GAME_BUILD_PIN（.env）或 versions.env 的 STEAM_BUILD_ID 已设置，它们优先于自动记录的值。"
        gv_log "  请直接把它改成 $BUILD / GAME_BUILD_PIN or STEAM_BUILD_ID is set and wins; change it to $BUILD"
    fi
    mkdir -p "$(dirname "$GAME_BUILD_PIN_FILE")" 2>/dev/null
    if echo "$BUILD" > "$GAME_BUILD_PIN_FILE" 2>/dev/null; then
        gv_fix_owner "$GAME_BUILD_PIN_FILE"
        gv_log "✓ 已把当前 buildid $BUILD 记为锁定值（$GAME_BUILD_PIN_FILE）/ buildid $BUILD accepted as the pin"
        exit 0
    fi
    gv_log "❌ 写不进 $GAME_BUILD_PIN_FILE / could not write the pin file"
    exit 1
fi

ACTION="$(gv_action)"
WANT_GAME="$(gv_versions_value GAME_VERSION)"
WANT_SMAPI="$(gv_versions_value SMAPI_VERSION)"

# ---- Previous SMAPI log ---------------------------------------------------------
LOG_SMAPI=""
LOG_GAME=""
if [ -f "$SMAPI_LOG_FILE" ]; then
    gv_line=$(head -n 20 "$SMAPI_LOG_FILE" 2>/dev/null | grep -o 'SMAPI [0-9][^ ]* with Stardew Valley [0-9][^ ]*' | head -n 1)
    if [ -n "$gv_line" ]; then
        LOG_SMAPI=$(echo "$gv_line" | sed 's/^SMAPI \([^ ]*\) with.*/\1/')
        LOG_GAME=$(echo "$gv_line" | sed 's/.*Stardew Valley \([^ ]*\)$/\1/')
        gv_log "上次运行：SMAPI $LOG_SMAPI，星露谷 $LOG_GAME / last run: SMAPI $LOG_SMAPI, Stardew Valley $LOG_GAME"
    fi
fi

# ---- Steam buildid record ---------------------------------------------------------
PREVIOUS=""
[ -f "$GAME_BUILD_RECORD" ] && PREVIOUS=$(head -n 1 "$GAME_BUILD_RECORD" | tr -dc '0-9')
if [ -n "$BUILD" ]; then
    mkdir -p "$(dirname "$GAME_BUILD_RECORD")" 2>/dev/null
    echo "$BUILD" > "$GAME_BUILD_RECORD" 2>/dev/null || true
    gv_log "当前游戏 Steam buildid：$BUILD / installed Steam buildid: $BUILD"
    if [ -n "$PREVIOUS" ] && [ "$PREVIOUS" != "$BUILD" ]; then
        gv_log "⚠ 游戏文件变了：buildid $PREVIOUS → $BUILD。玩家客户端必须和服务器是同一个游戏版本才能加入。"
        gv_log "   The game files changed (buildid $PREVIOUS → $BUILD). Players need the same game version."
    fi
elif [ -d "$GAME_DIR" ]; then
    gv_log "⚠ 找不到 Steam app manifest，无法读 buildid（非 Steam 安装？）/ no app manifest, buildid unknown"
fi

# The SMAPI log describes the previous run. Trust it only when the files have not changed since.
LOG_TRUSTED=false
if [ -n "$LOG_GAME" ]; then
    if [ -z "$BUILD" ] || [ "$PREVIOUS" = "$BUILD" ]; then
        LOG_TRUSTED=true
    else
        gv_log "游戏文件在上次运行后变了，上次的 SMAPI 日志不代表现在的版本，本次只按 buildid 判断"
    fi
fi

# ---- Pin -------------------------------------------------------------------------------
GV_PIN_LINE="$(gv_pin)"
PIN="${GV_PIN_LINE%%|*}"
PIN_SOURCE="${GV_PIN_LINE#*|}"

if [ -z "$PIN" ] && [ -n "$BUILD" ] && [ "$LOG_TRUSTED" = "true" ] && [ -n "$WANT_GAME" ] \
    && [ "$LOG_GAME" = "$WANT_GAME" ]; then
    mkdir -p "$(dirname "$GAME_BUILD_PIN_FILE")" 2>/dev/null
    if echo "$BUILD" > "$GAME_BUILD_PIN_FILE" 2>/dev/null; then
        PIN="$BUILD"; PIN_SOURCE="$GAME_BUILD_PIN_FILE"
        gv_log "✓ 已记下 $WANT_GAME 对应的 buildid $BUILD，以后游戏文件变了会在启动前发现"
        gv_log "  Learned buildid $BUILD for $WANT_GAME; a different download will be noticed from now on"
    fi
fi

# ---- Compare ---------------------------------------------------------------------------
REASONS=()
if [ -n "$PIN" ] && [ -n "$BUILD" ] && [ "$PIN" != "$BUILD" ]; then
    REASONS+=("buildid $BUILD != $PIN")
    gv_log "⚠ 游戏 buildid $BUILD 与锁定值 $PIN 不一致（来源：$PIN_SOURCE）"
    gv_log "   可能是 data/game 被删后 SteamCMD 下了新版本，或者手动升级过。"
    gv_log "   回到锁定版本：./update.sh game-rollback；确认新版本可用后：./update.sh game-accept"
fi
if [ "$LOG_TRUSTED" = "true" ] && [ -n "$WANT_GAME" ] && [ "$LOG_GAME" != "$WANT_GAME" ]; then
    REASONS+=("game $LOG_GAME != $WANT_GAME")
    gv_log "⚠ 游戏版本 $LOG_GAME 与锁定的 $WANT_GAME 不一致。大版本（如 1.7）可能让 SMAPI 和模组失效，玩家也必须同为 $LOG_GAME"
fi
if [ "$LOG_TRUSTED" = "true" ] && [ -n "$WANT_SMAPI" ] && [ -n "$LOG_SMAPI" ] && [ "$LOG_SMAPI" != "$WANT_SMAPI" ]; then
    REASONS+=("smapi $LOG_SMAPI != $WANT_SMAPI")
    gv_log "⚠ SMAPI $LOG_SMAPI 与锁定的 $WANT_SMAPI 不一致 / SMAPI $LOG_SMAPI differs from the pinned $WANT_SMAPI"
fi

if [ "${#REASONS[@]}" -eq 0 ]; then
    if [ -n "$PIN" ] && [ -n "$BUILD" ]; then
        gv_log "✓ 版本锁定检查通过（buildid $BUILD）/ version lock OK"
        gv_write_status "ok build=$BUILD"
    else
        gv_log "版本锁定：还没有可比较的锁定值，只做记录 / no pin yet, recorded only"
        gv_write_status "unknown build=${BUILD:-none}"
    fi
    exit 0
fi

gv_write_status "mismatch action=$ACTION $(IFS=';'; echo "${REASONS[*]}")"
case "$ACTION" in
    stop)
        gv_log "❌ 版本不一致，按设置（VERSION_LOCK_ACTION=stop 或 GAME_BUILD_STRICT=true）停止启动"
        gv_log "   Version mismatch: refusing to start (VERSION_LOCK_ACTION=stop / GAME_BUILD_STRICT=true)"
        exit 1 ;;
    warn)
        gv_log "⚠ 版本不一致，按设置（VERSION_LOCK_ACTION=warn）只报警，照常启动"
        exit 0 ;;
    *)
        gv_log "⚠ 版本不一致：本次不启用 HostGuard（它是按 $WANT_GAME 写的），游戏照常启动"
        gv_log "   Version mismatch: HostGuard is NOT started this time; the game starts without it."
        gv_log "   想照常启用：VERSION_LOCK_ACTION=warn；想拒绝启动：VERSION_LOCK_ACTION=stop"
        exit 2 ;;
esac
