#!/bin/bash
# Manual game update / 手动更新游戏
#
# The server NEVER updates the game by itself (see docker/versions.env for the 1.7 plan).
# This script is the one explicit way to do it. From the host run `./update.sh game`, which
# stops the server, runs this script in a one-off container and tells you how to go on.
# 服务器从不自动更新游戏（1.7 方案见 docker/versions.env）。这个脚本是唯一的更新方式；
# 在宿主机上运行 ./update.sh game，它会先停服务器，再在临时容器里运行本脚本。
#
# Steps / 步骤：
#   1. refuse while the game is running;                          游戏运行时拒绝执行
#   2. print the plan; nothing happens without --yes;              不加 --yes 只打印计划
#   3. snapshot data/game + saves (game-snapshot.sh create);       先做快照，失败就停止
#   4. SteamCMD app_update for the pinned branch (versions.env STEAM_BRANCH, or --branch);
#      login: user name + password when STEAM_PASSWORD is set, otherwise only the user name
#      (the login session SteamCMD saved in data/steam on an earlier login);
#      Steam Guard: answer the prompt in this terminal, or set STEAM_GUARD_CODE;
#   5. SMAPI check: SteamCMD's "validate" puts back the game's own files, so a launcher that
#      the SMAPI installer replaced can become vanilla again. When SMAPI was installed before
#      the update and its files no longer look complete, SMAPI is installed again exactly the
#      way entrypoint.sh does it (GAME_UPDATE_SMAPI_REPAIR=false: only report, no reinstall).
#      SteamCMD 的 validate 会把游戏自带的文件换回原版；更新前装过 SMAPI、更新后 SMAPI 文件不完整时，
#      用和 entrypoint.sh 一样的方法重装 SMAPI（GAME_UPDATE_SMAPI_REPAIR=false 时只提示不重装）。
#   6. read-only version check (game-version-check.sh --report) and what to do next:
#        test it, then `./update.sh game-accept` (record the new build as the pin), or
#        `./update.sh game-rollback` (put the snapshot back).
#
# Usage: game-update.sh [--yes] [--branch <name>]
# Exit codes: 0 updated, 1 failed (snapshot kept; also when SMAPI is broken after the update
#   and could not be repaired), 2 usage, 3 not confirmed, 4 game running.
# Overrides (tests): GAME_DIR, VERSIONS_FILE, STEAMCMD, GAME_SNAPSHOT_SCRIPT, VERSION_CHECK_SCRIPT,
#   DEPLOY_LIB, SMAPI_INSTALLER_DIR (default /home/steam/smapi), GAME_UPDATE_DOTNET (default
#   dotnet), GAME_UPDATE_SKIP_RUNNING_CHECK=true, GAME_UPDATE_AS_ROOT=true.

GAME_DIR="${GAME_DIR:-/home/steam/stardewvalley}"
VERSIONS_FILE="${VERSIONS_FILE:-/home/steam/versions.env}"
SCRIPTS_DIR="$(cd "$(dirname "$0")" && pwd)"
GAME_SNAPSHOT_SCRIPT="${GAME_SNAPSHOT_SCRIPT:-$SCRIPTS_DIR/game-snapshot.sh}"
DEPLOY_LIB="${DEPLOY_LIB:-$SCRIPTS_DIR/deploy-lib.sh}"

gu_log() { echo -e "\033[0;36m[Game-Update]\033[0m $1"; }
gu_err() { echo -e "\033[0;31m[Game-Update]\033[0m $1" >&2; }

# Drop to the steam user when started as root (docker compose run uses the image's root user).
if [ "$(id -u)" = "0" ] && id steam >/dev/null 2>&1 && [ "${GAME_UPDATE_AS_ROOT:-}" != "true" ]; then
    exec runuser -u steam -- "$0" "$@"
fi

if [ ! -f "$DEPLOY_LIB" ]; then
    gu_err "❌ 找不到 $DEPLOY_LIB"
    exit 1
fi
# shellcheck source=/dev/null
. "$DEPLOY_LIB"

versions_value() {
    [ -f "$VERSIONS_FILE" ] || return 0
    sed -n "s/^[[:space:]]*$1=[\"']\{0,1\}\([^\"' #]*\).*/\1/p" "$VERSIONS_FILE" | tail -n 1
}

YES=false
BRANCH=""
while [ $# -gt 0 ]; do
    case "$1" in
        --yes|-y) YES=true ;;
        --branch) shift; BRANCH="${1:-}" ;;
        *) gu_err "用法 / usage: $0 [--yes] [--branch <name>]"; exit 2 ;;
    esac
    shift
done

APP="$(versions_value STEAM_APP_ID)"; APP="${APP:-413150}"
[ -n "$BRANCH" ] || BRANCH="$(versions_value STEAM_BRANCH)"
BRANCH="${BRANCH:-public}"
case "$BRANCH" in
    *[!A-Za-z0-9_.-]*) gu_err "❌ 分支名不合法 / invalid branch name"; exit 2 ;;
esac
PINNED_GAME="$(versions_value GAME_VERSION)"

if [ "${GAME_UPDATE_SKIP_RUNNING_CHECK:-}" != "true" ] && pgrep -f StardewModdingAPI >/dev/null 2>&1; then
    gu_err "❌ 游戏正在运行。请先停服务器：docker compose stop stardew-server（./update.sh game 会自动做）"
    exit 4
fi

acf_build() {
    sed -n 's/^[[:space:]]*"buildid"[[:space:]]*"\([0-9]*\)".*/\1/p' \
        "$GAME_DIR/steamapps/appmanifest_${APP}.acf" 2>/dev/null | head -n 1
}

# gu_smapi_problems: prints one line per problem with the SMAPI files in GAME_DIR (nothing
# when they look complete). Checked: the files entrypoint.sh's install leaves (launcher,
# StardewModdingAPI.dll, smapi-internal/), and, when the installer kept a backup of the game's
# launcher (StardewValley-original), that StardewValley is still SMAPI's launcher.
# NOTE: whether SMAPI 4.x replaces the StardewValley launcher on Linux was not verified here;
# the launcher check only fires when that backup file exists.
gu_smapi_problems() {
    local f
    for f in StardewModdingAPI StardewModdingAPI.dll; do
        [ -f "$GAME_DIR/$f" ] || echo "缺少 / missing: $f"
    done
    [ -d "$GAME_DIR/smapi-internal" ] || echo "缺少 / missing: smapi-internal/"
    if [ -f "$GAME_DIR/StardewValley-original" ] && [ -f "$GAME_DIR/StardewValley" ] \
        && ! grep -q 'StardewModdingAPI' "$GAME_DIR/StardewValley" 2>/dev/null; then
        echo "启动脚本 StardewValley 被换回了原版 / the StardewValley launcher is the vanilla one again"
    fi
    return 0
}

# gu_reinstall_smapi: the same command entrypoint.sh runs (Step 3: Install SMAPI)
gu_reinstall_smapi() {
    local dir="${SMAPI_INSTALLER_DIR:-/home/steam/smapi}" dotnet="${GAME_UPDATE_DOTNET:-dotnet}" inst
    inst="$(ls -1d "$dir"/SMAPI*/internal/linux/SMAPI.Installer.dll 2>/dev/null | head -n 1)"
    if [ -z "$inst" ]; then
        gu_err "   找不到 SMAPI 安装程序（$dir/SMAPI*/internal/linux/SMAPI.Installer.dll）"
        return 1
    fi
    if ! command -v "$dotnet" >/dev/null 2>&1; then
        gu_err "   找不到 dotnet，无法运行 SMAPI 安装程序"
        return 1
    fi
    ( cd "$(dirname "$dir")" && echo "1" | "$dotnet" "$inst" --install --game-path "$GAME_DIR" )
}

steam_load_secrets /run/secrets
BEFORE="$(acf_build)"
SMAPI_BEFORE=false
[ -f "$GAME_DIR/StardewModdingAPI" ] && SMAPI_BEFORE=true
LOGIN_MODE=password
[ -n "${STEAM_PASSWORD:-}" ] || LOGIN_MODE=cached

gu_log "========================================================"
gu_log " 手动更新游戏 / Manual game update"
gu_log "========================================================"
gu_log " 现在的 Steam buildid / installed buildid: ${BEFORE:-未知/unknown}"
gu_log " 本镜像支持的游戏版本 / supported game version: ${PINNED_GAME:-?}（versions.env）"
gu_log " Steam 分支 / branch: $BRANCH"
gu_log " Steam 账号 / account: $(steam_mask "${STEAM_USERNAME:-}")，登录方式 / login: $LOGIN_MODE"
gu_log ""
gu_log " 将会 / this will:"
gu_log "  1. 把 data/game 和存档打包成快照（backups/game-snapshots/）"
gu_log "  2. 用 SteamCMD 把游戏更新到该分支的最新版本"
gu_log "  3. 告诉你怎样确认新版本，或者回滚"
gu_log ""
gu_log " ⚠ 如果 Steam 上已经是新的大版本（例如 1.7），而 SMAPI 和 HostGuard 还没支持它，不要更新。"
gu_log " ⚠ Do not update to a new major version (e.g. 1.7) before SMAPI and HostGuard support it."
gu_log " ⚠ 玩家的游戏版本必须和服务器一样。/ Players must run the same game version."

if [ "$YES" != "true" ]; then
    gu_log "没有加 --yes，什么都没改 / not confirmed (--yes), nothing changed"
    exit 3
fi

if [ -z "${STEAM_USERNAME:-}" ]; then
    gu_err "❌ STEAM_USERNAME 未设置（.env 或 Docker Secret）。更新游戏需要登录 Steam。"
    gu_err "   STEAM_USERNAME is not set. Updating the game needs a Steam login."
    exit 1
fi
if [ "$LOGIN_MODE" = "cached" ]; then
    gu_log "STEAM_PASSWORD 为空：尝试使用 data/steam 里保存的登录会话。失败的话，临时在 .env 里填上密码再运行。"
    gu_log "STEAM_PASSWORD is empty: trying the saved Steam login session. If it fails, set it temporarily."
fi

# 1. Snapshot first; no snapshot, no update.
if [ ! -f "$GAME_SNAPSHOT_SCRIPT" ]; then
    gu_err "❌ 找不到快照脚本，停止 / snapshot script missing, stopping"
    exit 1
fi
if ! bash "$GAME_SNAPSHOT_SCRIPT" create "pre-update"; then
    gu_err "❌ 快照失败，没有更新游戏 / snapshot failed, the game was NOT updated"
    exit 1
fi

# 2. SteamCMD
gu_log "正在运行 SteamCMD（如果要求 Steam Guard 验证码，在这里输入）..."
gu_log "Running SteamCMD (enter the Steam Guard code here if asked)..."
steamcmd_app_update "$GAME_DIR" "$APP" "$BRANCH" "$LOGIN_MODE"
RC=$?
unset STEAM_PASSWORD STEAM_GUARD_CODE
AFTER="$(acf_build)"

if [ "$RC" -ne 0 ] || [ ! -f "$GAME_DIR/StardewValley" ]; then
    gu_err "❌ SteamCMD 失败（退出码 $RC）。游戏文件可能只更新了一部分。"
    gu_err "   回滚到更新前：./update.sh game-rollback"
    gu_err "   SteamCMD failed (exit $RC). Roll back with: ./update.sh game-rollback"
    exit 1
fi

# 3. Report
gu_log "✓ SteamCMD 完成。buildid：${BEFORE:-?} → ${AFTER:-?}"
if [ -n "$BEFORE" ] && [ "$BEFORE" = "$AFTER" ]; then
    gu_log "  游戏文件没有变化（已经是最新）/ nothing changed (already up to date)"
fi

# 3b. SMAPI still intact? (only when it was installed before; otherwise the next container
#     start installs it as usual)
if [ "$SMAPI_BEFORE" = "true" ]; then
    SMAPI_PROBLEMS="$(gu_smapi_problems)"
    if [ -n "$SMAPI_PROBLEMS" ]; then
        gu_log "⚠ 更新后 SMAPI 的文件不完整 / SMAPI files are incomplete after the update:"
        printf '%s\n' "$SMAPI_PROBLEMS" | while IFS= read -r line; do gu_log "    - $line"; done
        if [ "${GAME_UPDATE_SMAPI_REPAIR:-true}" != "false" ]; then
            gu_log "正在重新安装 SMAPI（和容器启动时的安装方法一样）/ reinstalling SMAPI..."
            gu_reinstall_smapi
            SMAPI_PROBLEMS="$(gu_smapi_problems)"
        fi
        if [ -n "$SMAPI_PROBLEMS" ]; then
            gu_err "❌ SMAPI 现在不能用，服务器启动后游戏会起不来或不加载模组。游戏文件已经更新。"
            printf '%s\n' "$SMAPI_PROBLEMS" | while IFS= read -r line; do gu_err "    - $line"; done
            gu_err "   修复办法（任选一个）："
            gu_err "   1. 删除 data/game/StardewModdingAPI 这个文件，再 docker compose up -d；"
            gu_err "      容器启动时发现没有 SMAPI，会自动重新安装。"
            gu_err "   2. 回到更新前：./update.sh game-rollback"
            gu_err "   SMAPI is broken after the update. Delete data/game/StardewModdingAPI and start the"
            gu_err "   server (the container reinstalls SMAPI), or roll back: ./update.sh game-rollback"
            exit 1
        fi
        gu_log "✓ SMAPI 已重新安装 / SMAPI reinstalled"
    else
        gu_log "✓ SMAPI 文件完整 / SMAPI files intact"
    fi
fi
# 4. Version check, read-only (--report writes nothing: a full check would record the new
#    buildid and make the next start trust the SMAPI log written by the old version).
# 只读的版本检查（--report 不写文件；完整检查会记下新 buildid，让下次启动误信旧版本的 SMAPI 日志）。
VERSION_CHECK_SCRIPT="${VERSION_CHECK_SCRIPT:-$SCRIPTS_DIR/game-version-check.sh}"
VC_RC=0
if [ -f "$VERSION_CHECK_SCRIPT" ]; then
    gu_log ""
    GAME_DIR="$GAME_DIR" VERSIONS_FILE="$VERSIONS_FILE" bash "$VERSION_CHECK_SCRIPT" --report
    VC_RC=$?
fi
if [ "$VC_RC" -eq 2 ]; then
    gu_log ""
    gu_log "⚠ 新的游戏文件和版本锁定不一致。下次启动时默认不启用 HostGuard（VERSION_LOCK_ACTION）。"
    gu_log "⚠ The new game files differ from the version lock; HostGuard stays off at the next start by default."
fi
gu_log ""
gu_log "下一步 / next steps:"
gu_log "  1. 启动服务器：docker compose up -d"
gu_log "  2. 看日志第一行的版本：docker logs puppy-stardew 2>&1 | grep 'with Stardew Valley'"
gu_log "     SMAPI 不支持新版本时游戏会起不来，HostGuard 也会因为版本不一致而自动停用。"
gu_log "  3a. 一切正常、所有玩家也更新了：./update.sh game-accept（把新版本记为锁定值），"
gu_log "      并在 docker/versions.env 里改 GAME_VERSION（走 PR）。"
gu_log "  3b. 有问题：./update.sh game-rollback（恢复快照里的游戏文件；存档要一起恢复加 --with-saves）"
exit 0
