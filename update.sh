#!/bin/bash
# Puppy Stardew Server - One-Click Update Script
# 小狗星谷服务器 - 一键更新脚本
#
# Usage / 用法:
#   ./update.sh              update the project and rebuild the image:
#                            git pull --ff-only, back up saves, docker compose build, docker compose up -d
#                            更新本项目并重新构建镜像：git pull、备份存档、docker compose build、docker compose up -d
#   ./update.sh --no-pull    same, but without git pull (rebuild what is in this folder now)
#                            同上，但不运行 git pull（按当前目录里的代码重新构建）
#   --no-smoke               skip the check after the update (below) / 不做更新后的检查
#   --no-rollback            check, but do not put the previous image back when it fails
#                            照样检查，但失败时不换回旧镜像
#
# The rollback point is the last image that passed this check. Before building, the image in
# use now is tagged :candidate-prev, but only when it passed the check before (its ID is in
# data/.update-state; an image that was in use before this file existed counts as checked).
# After `docker compose up -d` the script waits up to UPDATE_SMOKE_TIMEOUT seconds (default 600)
# for the server to come up: the container runs and is not restarting, and the game reaches
# co-op (asked from the Supervisor inside the container: cli.js smoke-check; with
# SUPERVISOR_ENABLED=false: game process up and UDP 24642 bound). When it does, the new image is
# recorded as checked and :candidate-prev becomes :previous. When it does not, or
# `docker compose up -d` itself fails, :candidate-prev (or, when there is none, :previous) is
# tagged :local again and `docker compose up -d` is run once more. An image that never passed
# the check (an earlier update with --no-smoke, --no-rollback or a HALTED from before) never
# becomes :previous, so running this script again never loses the real rollback point.
# Interrupted (Ctrl-C, SSH drop, kill) after the build: :candidate-prev becomes :previous, and
# the script says whether the server already runs the new, unchecked image (then run it again:
# ./update.sh --no-pull checks it and rolls back if it fails). It does not roll back by itself.
# A rerun also finds a :candidate-prev left by a run that could not clean up (SIGKILL, power
# loss) and makes it :previous when it is the image recorded as checked.
# Only the images go back; the code from git (docker-compose.yml, scripts) stays new; the
# message says which git command takes the code back too. Automatic save rollbacks the
# Supervisor made after the restart (SUPERVISOR_AUTO_ROLLBACK) are listed at the end.
# 回退点是最后一个通过检查的镜像。构建前，只有现在用的镜像以前通过过检查（它的 ID 记在
# data/.update-state 里；这个文件出现之前就在用的镜像也算通过），才另打标签 :candidate-prev。
# docker compose up -d 之后最多等 UPDATE_SMOKE_TIMEOUT 秒（默认 600）：容器在运行、没有反复重启，
# 游戏进入联机（问容器里的 Supervisor：cli.js smoke-check；SUPERVISOR_ENABLED=false 时看游戏进程在、
# UDP 24642 在监听）。通过了就把新镜像记为“已检查”，:candidate-prev 改名为 :previous。没通过、或者
# docker compose up -d 本身失败，就把 :candidate-prev（没有的话用 :previous）改回 :local，再
# docker compose up -d 一次。没通过检查的镜像（以前用 --no-smoke、--no-rollback 更新的，或者遇到
# 更新前就有的 HALTED）不会变成 :previous，所以再运行一次本脚本也不会丢掉真正的回退点。
# 构建之后被打断（Ctrl-C、SSH 断开、kill）：:candidate-prev 改成 :previous，并提示服务器是不是已经在用
# 没检查过的新镜像（这时请再运行 ./update.sh --no-pull：它会检查，不通过就换回）。被打断时不会自动换回。
# 再运行时，如果上次没来得及收尾（被强制杀掉、断电）留下了 :candidate-prev，并且它就是记录里“已检查”的镜像，
# 也会把它改成 :previous。
# 只换回镜像；从 git 拿到的代码（docker-compose.yml、脚本）还是新的，提示里会给出把代码也换回去的
# git 命令。重启后 Supervisor 自动回退过存档（SUPERVISOR_AUTO_ROLLBACK）的话，最后会列出来。
#
# The image is built from this folder (docker-compose.yml: build: ./docker, image
# puppy-stardew-server:local); `docker compose up -d` alone does NOT rebuild it, so an update
# always needs `docker compose up -d --build` (or this script).
# 镜像是用本目录的代码构建的；只运行 docker compose up -d 不会重新构建，所以更新后一定要
# docker compose up -d --build（或者用本脚本）。
#
# Game files (version lock, see docker/versions.env) / 游戏文件（版本锁定，见 docker/versions.env）:
#   ./update.sh game [--branch <name>] [-y]   snapshot, then update the game with SteamCMD (manual only)
#   ./update.sh game-snapshot                 tar data/game + saves into data/backups/game-snapshots/
#   ./update.sh game-snapshots                list snapshots and save backups
#   ./update.sh game-rollback [file] [--with-saves] [-y]   put a snapshot back (newest by default)
#   ./update.sh game-accept                   record the installed build as the version-lock pin
#   ./update.sh restore-saves <file> [-y]     put saves back from data/backups/modstack/ or a snapshot
# Each one runs the script inside a one-off container (docker compose run) and stops the
# server first when it has to. Nothing here runs automatically.
# 这些命令都在临时容器里运行对应脚本，需要时先停服务器；都不会自动执行。

GREEN='\033[0;32m'
YELLOW='\033[1;33m'
RED='\033[0;31m'
BLUE='\033[0;34m'
NC='\033[0m'

CONTAINER="puppy-stardew"
SELF="$(cd "$(dirname "$0")" && pwd)/$(basename "$0")"
# Work in the project folder (docker-compose.yml is there), wherever the script is called from.
# 在项目目录里运行（docker-compose.yml 在这里），不管从哪里调用本脚本。
cd "$(dirname "$SELF")" || exit 1

log_info() { echo -e "${GREEN}[Update]${NC} $1"; }
log_warn() { echo -e "${YELLOW}[Update]${NC} $1"; }
log_error() { echo -e "${RED}[Update]${NC} $1"; }
log_step() { echo -e "${BLUE}$1${NC}"; }

# ---------------------------------------------------------------------------
# Game-file subcommands / 游戏文件相关子命令
# ---------------------------------------------------------------------------
compose() {
    if docker compose version >/dev/null 2>&1; then
        docker compose "$@"
    else
        docker-compose "$@"
    fi
}

server_running() {
    docker ps -q -f "name=^${CONTAINER}\$" 2>/dev/null | grep -q .
}

# confirm <question>: true when -y/--yes was given or the user answers y
confirm() {
    [ "$ASSUME_YES" = "true" ] && return 0
    local ans
    read -r -p "$1 [y/N] " ans
    case "$ans" in y|Y|yes|YES) return 0 ;; esac
    return 1
}

stop_server_for() {
    if server_running; then
        log_info "Stopping the game server for: $1 / 为了$1，先停服务器..."
        compose stop stardew-server || { log_error "  ✗ Could not stop the server / 停服务器失败"; exit 1; }
        WAS_RUNNING=true
    fi
}

run_script() {
    # run_script <script in /home/steam/scripts> [args...]
    local script="$1"; shift
    compose run --rm --no-deps --entrypoint "/home/steam/scripts/$script" stardew-server "$@"
}

ASSUME_YES=false
WAS_RUNNING=false
SUBCOMMAND=""
case "${1:-}" in
    game|game-snapshot|game-snapshots|game-rollback|game-accept|restore-saves|help|-h|--help)
        SUBCOMMAND="$1"; shift ;;
esac

if [ -n "$SUBCOMMAND" ]; then
    ARGS=()
    for a in "$@"; do
        case "$a" in
            -y|--yes) ASSUME_YES=true ;;
            *) ARGS+=("$a") ;;
        esac
    done

    case "$SUBCOMMAND" in
        game)
            log_warn "This updates the game files with SteamCMD. Read the 1.7 plan in docker/versions.env first."
            log_warn "这会用 SteamCMD 更新游戏文件。请先看 docker/versions.env 里的 1.7 应对方案。"
            log_warn "A snapshot of data/game + saves is made first. 更新前会先做快照。"
            confirm "Continue? 继续吗？" || { log_info "Cancelled / 已取消"; exit 0; }
            stop_server_for "update the game / 更新游戏"
            run_script game-update.sh --yes "${ARGS[@]}"
            RC=$?
            log_info "Start the server again with: docker compose up -d / 用 docker compose up -d 重新启动服务器"
            exit $RC ;;
        game-snapshot)
            stop_server_for "a consistent snapshot / 做一致的快照"
            run_script game-snapshot.sh create manual
            RC=$?
            if [ "$WAS_RUNNING" = "true" ]; then
                log_info "Starting the server again / 重新启动服务器..."
                compose up -d
            fi
            exit $RC ;;
        game-snapshots)
            run_script game-snapshot.sh list
            exit $? ;;
        game-rollback)
            RC=0
            run_script game-snapshot.sh restore "${ARGS[@]}" || RC=$?   # prints the plan, changes nothing
            [ "$RC" -eq 3 ] || exit "$RC"
            confirm "Restore this snapshot? 恢复这个快照吗？" || { log_info "Cancelled / 已取消"; exit 0; }
            stop_server_for "roll back the game / 回滚游戏"
            run_script game-snapshot.sh restore "${ARGS[@]}" --yes
            RC=$?
            log_info "Start the server again with: docker compose up -d / 用 docker compose up -d 重新启动服务器"
            exit $RC ;;
        game-accept)
            run_script game-version-check.sh --accept
            exit $? ;;
        restore-saves)
            if [ "${#ARGS[@]}" -eq 0 ]; then
                log_error "Usage: ./update.sh restore-saves <file> (see ./update.sh game-snapshots)"
                exit 2
            fi
            RC=0
            run_script game-snapshot.sh restore-saves "${ARGS[@]}" || RC=$?   # plan only
            [ "$RC" -eq 3 ] || exit "$RC"
            confirm "Replace ALL saves with this backup? 用这个备份替换全部存档吗？" || { log_info "Cancelled / 已取消"; exit 0; }
            stop_server_for "restore saves / 恢复存档"
            run_script game-snapshot.sh restore-saves "${ARGS[@]}" --yes
            RC=$?
            log_info "Start the server again with: docker compose up -d / 用 docker compose up -d 重新启动服务器"
            exit $RC ;;
        *)
            awk 'NR > 1 && !/^#/ {exit} NR > 1 {print}' "$SELF"
            exit 0 ;;
    esac
fi

# ---------------------------------------------------------------------------
# Default: update the project and rebuild the image / 默认：更新项目并重新构建镜像
# ---------------------------------------------------------------------------
DO_PULL=true
DO_SMOKE=true
DO_ROLLBACK=true
for a in "$@"; do
    case "$a" in
        --no-pull) DO_PULL=false ;;
        --no-smoke) DO_SMOKE=false ;;
        --no-rollback) DO_ROLLBACK=false ;;
        -y|--yes) ASSUME_YES=true ;;
        *)
            log_error "Unknown argument: $a / 不认识的参数：$a"
            log_error "The image is built from this folder, so there is no image tag to choose here. To use"
            log_error "another version, switch the code first (for example: git checkout <tag>), then run ./update.sh --no-pull."
            log_error "镜像是用本目录的代码构建的，这里不能选镜像版本。要换版本，先切换代码（例如 git checkout <标签>），"
            log_error "再运行 ./update.sh --no-pull。帮助：./update.sh help"
            exit 2 ;;
    esac
done

log_step "========================================"
log_step "  Puppy Stardew Server Updater"
log_step "  小狗星谷服务器更新工具"
log_step "========================================"
echo ""

# Images built from this folder (docker-compose.yml: image: ...:local) / 本目录构建的镜像
IMAGES="puppy-stardew-server puppy-stardew-manager"
SERVER_SERVICE="stardew-server"
SUPERVISOR_CLI="/home/steam/supervisor/cli.js"
# IDs of the images that last passed the check (KEY=value lines, read with sed, never sourced)
# 最后一次通过检查的镜像 ID（KEY=value，按文本读，不 source）
UPDATE_STATE="data/.update-state"
# Also read from .env (as text, never sourced) when not set in the shell / 没在命令行设置时也从 .env 读（按文本读，不执行）
if [ -z "${UPDATE_SMOKE_TIMEOUT:-}" ] && [ -f .env ]; then
    UPDATE_SMOKE_TIMEOUT="$(sed -n 's/^[[:space:]]*UPDATE_SMOKE_TIMEOUT[[:space:]]*=[[:space:]]*//p' .env | tail -n 1 | tr -d "\"' \r")"
fi
if [ -z "${UPDATE_SMOKE_INTERVAL:-}" ] && [ -f .env ]; then
    UPDATE_SMOKE_INTERVAL="$(sed -n 's/^[[:space:]]*UPDATE_SMOKE_INTERVAL[[:space:]]*=[[:space:]]*//p' .env | tail -n 1 | tr -d "\"' \r")"
fi
case "${UPDATE_SMOKE_TIMEOUT:-}" in
    ''|*[!0-9]*) SMOKE_TIMEOUT=600 ;;
    *) SMOKE_TIMEOUT="$UPDATE_SMOKE_TIMEOUT" ;;
esac
case "${UPDATE_SMOKE_INTERVAL:-}" in
    ''|*[!0-9]*|0) SMOKE_INTERVAL=10 ;;
    *) SMOKE_INTERVAL="$UPDATE_SMOKE_INTERVAL" ;;
esac

# image_id <image:tag>: the image ID, empty when there is no such image
image_id() { docker image inspect --format '{{.Id}}' "$1" 2>/dev/null | head -n 1; }
# state_key <image>: its key in data/.update-state
state_key() {
    case "$1" in
        puppy-stardew-server) echo VERIFIED_SERVER_IMAGE ;;
        *) echo VERIFIED_MANAGER_IMAGE ;;
    esac
}
state_get() { [ -f "$UPDATE_STATE" ] && sed -n "s/^$1=//p" "$UPDATE_STATE" | tail -n 1; }
# state_record <how>: records the IDs of the :local images as checked
state_record() {
    local img id tmp="$UPDATE_STATE.tmp.$$"
    mkdir -p "$(dirname "$UPDATE_STATE")" 2>/dev/null
    if {
        echo "# Written by update.sh: images that passed the check after an update (rollback points)."
        echo "# update.sh 写的：更新后通过检查的镜像（回退点）。"
        for img in $IMAGES; do
            id="$(image_id "$img:local")"
            [ -n "$id" ] && echo "$(state_key "$img")=$id"
        done
        echo "VERIFIED_UTC=$(date -u +%Y-%m-%dT%H:%M:%SZ)"
        echo "VERIFIED_HOW=$1"
    } > "$tmp" 2>/dev/null && mv -f "$tmp" "$UPDATE_STATE" 2>/dev/null; then
        return 0
    fi
    rm -f "$tmp" 2>/dev/null
    log_warn "  ⚠ Could not write $UPDATE_STATE / 没能写 $UPDATE_STATE"
}
# promote_candidates: :candidate-prev -> :previous (the checked image from before the update)
promote_candidates() {
    local img
    for img in $CANDIDATES; do
        if docker tag "$img:candidate-prev" "$img:previous"; then
            log_info "  ✓ $img:previous = the checked image from before this update / 更新前通过检查的镜像"
        else
            log_warn "  ⚠ Could not tag $img:previous / 没能打标签 $img:previous"
        fi
        docker image rm "$img:candidate-prev" >/dev/null 2>&1
    done
    CANDIDATES=""
}
drop_candidates() {
    local img
    for img in $CANDIDATES; do docker image rm "$img:candidate-prev" >/dev/null 2>&1; done
    CANDIDATES=""
}
# rollback_source <image>: the tag to roll back to (:candidate-prev, else :previous), or empty
rollback_source() {
    case " $CANDIDATES " in *" $1 "*) echo "$1:candidate-prev"; return ;; esac
    docker image inspect "$1:previous" >/dev/null 2>&1 && echo "$1:previous"
}

# The code before this update, for the "go back" hint / 更新前的代码版本，用于提示怎么退回
OLD_REV=""
if [ -d .git ] && command -v git >/dev/null 2>&1; then
    OLD_REV="$(git rev-parse --short HEAD 2>/dev/null || true)"
fi

# Step 1: get the new code / 步骤 1：获取新代码
if [ "$DO_PULL" = "true" ]; then
    log_info "Step 1: Getting the latest code (git pull --ff-only)..."
    log_info "步骤 1：获取最新代码（git pull --ff-only）..."
    if [ ! -d .git ] || ! command -v git >/dev/null 2>&1; then
        log_warn "  ⚠ Not a git checkout (or git missing): using the code in this folder as it is"
        log_warn "  ⚠ 这里不是 git 仓库（或没装 git）：直接用本目录现有的代码"
    elif ! git pull --ff-only; then
        log_error "  ✗ git pull failed (local changes or a diverged branch?). Nothing was changed."
        log_error "  ✗ git pull 失败（可能本地改过文件或分支分叉了），没有做任何改动。"
        log_error "  Fix it by hand, or run ./update.sh --no-pull to rebuild the current code."
        log_error "  请手动处理，或用 ./update.sh --no-pull 按当前代码重新构建。"
        exit 1
    fi
else
    log_info "Step 1: --no-pull: using the code in this folder / --no-pull：用本目录现有的代码"
fi
echo ""

# Step 2: Backup saves / 步骤 2：备份存档
log_info "Step 2: Backing up saves..."
log_info "步骤 2：备份存档..."

BACKUP_DIR="backups"
BACKUP_FILE=""
mkdir -p "$BACKUP_DIR"

if [ -d "data/saves" ]; then
    BACKUP_FILE="$BACKUP_DIR/saves-pre-update-$(date +%Y%m%d-%H%M%S).tar.gz"
    if tar -czf "$BACKUP_FILE" data/saves/ 2>/dev/null; then
        log_info "  ✓ Backup saved to / 备份已保存到: $BACKUP_FILE"
    else
        log_warn "  ⚠ Backup failed, continuing anyway / 备份失败，继续更新"
    fi
else
    log_warn "  No saves directory found / 未找到存档目录"
fi
echo ""

# Step 3: build the images (the server keeps running meanwhile) / 步骤 3：构建镜像（服务器照常运行）
# Keep the images in use now as :candidate-prev when they passed the check before; they become
# :previous once the new image passes, and are put back when it does not. :previous itself is
# only ever set from a checked image.
# 现在用的镜像如果以前通过过检查，就另存为 :candidate-prev：新镜像通过检查后改成 :previous，
# 没通过就换回它。:previous 只会来自通过检查的镜像。
CANDIDATES=""
HAD_STATE=false
[ -f "$UPDATE_STATE" ] && HAD_STATE=true

# An earlier run that was interrupted (Ctrl-C, SSH drop, killed) after the build can leave the
# checked image from before only as :candidate-prev, while :local is the new, unchecked image.
# When :candidate-prev is the image recorded as checked in data/.update-state, it becomes
# :previous now, so it stays the rollback point.
# 上一次更新如果在构建之后被打断（Ctrl-C、SSH 断开、被杀掉），更新前通过检查的镜像可能只剩
# :candidate-prev 这个标签，:local 已经是没检查过的新镜像。:candidate-prev 正是 data/.update-state
# 里记的“已检查”镜像时，现在把它改成 :previous，回退点就不会丢。
if [ "$HAD_STATE" = "true" ]; then
    for img in $IMAGES; do
        cp_id="$(image_id "$img:candidate-prev")"
        [ -n "$cp_id" ] || continue
        # Also when :local is the image recorded as checked and :candidate-prev is another one: a
        # run killed between promote_candidates and state_record by an older update.sh (which
        # recorded first). :candidate-prev is only ever made from a checked image.
        # :local 是记录里的“已检查”镜像、:candidate-prev 是另一个时也算（旧版 update.sh 先记录后改标签，中间被杀）。
        lc_id="$(image_id "$img:local")"
        st_id="$(state_get "$(state_key "$img")")"
        if [ "$cp_id" != "$lc_id" ] && { [ "$cp_id" = "$st_id" ] || { [ -n "$lc_id" ] && [ "$lc_id" = "$st_id" ]; }; }; then
            if docker tag "$img:candidate-prev" "$img:previous"; then
                docker image rm "$img:candidate-prev" >/dev/null 2>&1
                log_warn "  ⚠ An earlier update was interrupted: $img:candidate-prev (the last checked image) → $img:previous"
                log_warn "  ⚠ 上一次更新被打断过：$img:candidate-prev（最后通过检查的镜像）→ $img:previous，作为回退点"
            else
                log_warn "  ⚠ Could not tag $img:previous / 没能打标签 $img:previous"
            fi
        fi
    done
fi

# The :local images before the build: an interrupt after the build has finished (the signal is
# only handled once `compose build` returns, or Ctrl-C during the HALTED check below) leaves the
# new, unchecked image as :local; the message then says so.
# 构建前的 :local 镜像：构建完成后才被打断时（信号要等 compose build 结束才处理，或在下面检查
# HALTED 时按了 Ctrl-C），:local 已经是没检查过的新镜像，提示里要说清楚。
LOCAL_BEFORE=""
for img in $IMAGES; do LOCAL_BEFORE="$LOCAL_BEFORE $img=$(image_id "$img:local")"; done
# local_before_id <image>: the ID of <image>:local before the build (empty when there was none)
local_before_id() {
    local e
    for e in $LOCAL_BEFORE; do case "$e" in "$1="*) printf '%s' "${e#*=}"; return ;; esac; done
}

# Interrupted from here on (Ctrl-C, SSH drop = SIGHUP, kill): keep the rollback point and say
# what state the server is in. The trap does not roll the image back by itself.
# 从这里开始如果被打断（Ctrl-C、SSH 断开、kill）：保住回退点，并说明服务器现在是什么状态。
# 被打断时不会自动换回镜像。
PHASE="build"
on_interrupt() {
    trap '' INT TERM HUP
    local sig="$1" img cp_id built=""
    echo ""
    log_error "  ✗ Interrupted ($sig) / 更新被打断（${sig}）"
    # :candidate-prev is only ever made from a checked image. When :local still is that image
    # (nothing was replaced), the extra tag is just removed; otherwise it becomes :previous.
    for img in $CANDIDATES; do
        cp_id="$(image_id "$img:candidate-prev")"
        [ -n "$cp_id" ] || continue
        if [ "$cp_id" = "$(image_id "$img:local")" ]; then
            docker image rm "$img:candidate-prev" >/dev/null 2>&1
        elif docker tag "$img:candidate-prev" "$img:previous"; then
            docker image rm "$img:candidate-prev" >/dev/null 2>&1
            log_warn "  $img:previous = the checked image from before this update / 更新前通过检查的镜像"
        fi
    done
    CANDIDATES=""
    case "$PHASE" in
        build)
            for img in $IMAGES; do
                cp_id="$(image_id "$img:local")"
                [ -n "$cp_id" ] && [ "$cp_id" != "$(local_before_id "$img")" ] && built="$built $img"
            done
            if [ -z "$built" ]; then
                log_warn "  The server was not restarted; it still runs the image from before."
                log_warn "  服务器没有重启，还在用更新前的镜像。"
                log_warn "  Run ./update.sh --no-pull again to finish the update. / 要完成更新，请再运行 ./update.sh --no-pull"
            else
                log_error "  The new image was already built: :local is now the NEW image, which was NOT checked."
                log_error "  新镜像已经构建好了：:local 现在是新镜像，还没有检查过。"
                log_warn "  The server was not restarted and still runs the image from before, but the next"
                log_warn "  'docker compose up -d' (or anything that recreates the container) would start the unchecked image."
                log_warn "  服务器没有重启，还在用更新前的镜像；但下一次 docker compose up -d（或任何重建容器的操作）会用没检查过的新镜像启动。"
                log_warn "  Run ./update.sh --no-pull again: it checks the new image and rolls back if it fails."
                log_warn "  请再运行 ./update.sh --no-pull：它会检查新镜像，不通过就换回。"
                for img in $built; do
                    if [ -n "$(image_id "$img:previous")" ]; then
                        log_warn "  Or go back to the checked image / 或者换回通过检查的镜像: docker tag $img:previous $img:local"
                    else
                        log_warn "  $img: there is no checked image to go back to / $img 没有通过检查的镜像可以换回"
                    fi
                done
            fi ;;
        up)
            log_error "  The server was already restarted with the NEW image, which was NOT checked."
            log_error "  服务器已经用新镜像重启了，但新镜像还没有检查过。"
            log_warn "  Run ./update.sh --no-pull again: it checks the new image and rolls back to :previous if it fails."
            log_warn "  请再运行 ./update.sh --no-pull：它会检查新镜像，不通过就换回 :previous。"
            log_warn "  Or roll back by hand / 或者手动换回: docker tag puppy-stardew-server:previous puppy-stardew-server:local && docker tag puppy-stardew-manager:previous puppy-stardew-manager:local && docker compose up -d" ;;
        rollback)
            log_error "  The rollback was interrupted; check which image runs and start it with: docker compose up -d"
            log_error "  换回镜像的过程被打断了，请确认在用哪个镜像，再运行 docker compose up -d" ;;
    esac
    case "$sig" in INT) exit 130 ;; HUP) exit 129 ;; *) exit 143 ;; esac
}
trap 'on_interrupt INT' INT
trap 'on_interrupt TERM' TERM
trap 'on_interrupt HUP' HUP

for img in $IMAGES; do
    cur_id="$(image_id "$img:local")"
    [ -n "$cur_id" ] || continue
    if [ "$HAD_STATE" = "true" ] && [ "$cur_id" != "$(state_get "$(state_key "$img")")" ]; then
        log_warn "  ⚠ $img:local never passed the check after an update (an earlier update failed, or used --no-smoke / --no-rollback);"
        log_warn "    it does not become the rollback point. $img:previous stays as it is."
        log_warn "  ⚠ $img:local 更新后没有通过过检查（上次更新失败了，或用了 --no-smoke / --no-rollback），不作为回退点，$img:previous 保持不变。"
        continue
    fi
    if docker tag "$img:local" "$img:candidate-prev"; then
        CANDIDATES="$CANDIDATES $img"
        log_info "  ✓ $img:local → $img:candidate-prev（更新前的镜像 / image before the update）"
    else
        log_warn "  ⚠ Could not tag $img:candidate-prev / 没能打标签 $img:candidate-prev"
    fi
done
# First run with this file: the images in use now are the ones that worked so far.
# 第一次用这个记录文件：现在在用的镜像就是一直正常的那个。
if [ "$HAD_STATE" != "true" ] && [ -n "$CANDIDATES" ]; then
    state_record "in use before $UPDATE_STATE existed"
fi
HAVE_PREVIOUS=false
[ -n "$(rollback_source puppy-stardew-server)" ] && HAVE_PREVIOUS=true
log_info "Step 3: Building the images (docker compose build)..."
log_info "步骤 3：构建镜像（docker compose build），这段时间服务器照常运行..."
if ! compose build; then
    drop_candidates
    log_error "  ✗ Build failed; the running server was not changed / 构建失败，正在运行的服务器没有改动"
    log_error "  Check your network connection and the output above / 请检查网络和上面的输出"
    exit 1
fi
log_info "  ✓ Images built / 镜像构建完成"
echo ""

# Whether the Supervisor is HALTED now, before the container is recreated: the smoke check
# then tells an old HALTED (HALTED_BEFORE) from one that came with the new image (FAIL).
# Asked from the running Supervisor (cli.js halt-info); otherwise read from its state file.
# 记下重建容器之前 Supervisor 是不是 HALTED，好让检查分清“更新前就有的 HALTED”和“新镜像带来的”。
HALTED_BEFORE_ARG="unknown"
halted_line=""
if server_running; then
    halted_line="$(compose exec -T -u steam "$SERVER_SERVICE" node "$SUPERVISOR_CLI" halt-info 2>/dev/null | grep -E '^(HALTED|NOT_HALTED)( |$)' | tail -n 1)"
fi
if [ -z "$halted_line" ] && [ -f data/logs/supervisor/state.json ]; then
    if grep -q '^  "halted": true' data/logs/supervisor/state.json; then
        halted_line="HALTED $(sed -n 's/^  "haltedSince": "\([^"]*\)".*/\1/p' data/logs/supervisor/state.json | head -n 1)"
    else
        halted_line="NOT_HALTED"
    fi
fi
case "$halted_line" in
    NOT_HALTED) HALTED_BEFORE_ARG="none" ;;
    "HALTED "?*) HALTED_BEFORE_ARG="$(printf '%s' "$halted_line" | awk '{print $2}')" ;;
esac
case "$HALTED_BEFORE_ARG" in
    none|unknown) ;;
    *) log_warn "  ⚠ The Supervisor is HALTED since $HALTED_BEFORE_ARG (before this update) / 更新前 Supervisor 已经是 HALTED（从 $HALTED_BEFORE_ARG 起）" ;;
esac

# Step 4: recreate the containers with the new image / 步骤 4：用新镜像重建容器
STEP4_UTC="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
UP_FAILED=false
PHASE="up"
log_info "Step 4: Restarting with the new image (docker compose up -d)..."
log_info "步骤 4：用新镜像重启（docker compose up -d）..."
if ! compose up -d; then
    # For example the new stardew-init exited with an error: the server is down. Treated like a
    # failed check: the image is rolled back below (unless --no-rollback).
    # 比如新的 stardew-init 出错退出了，服务器没起来。按检查失败处理：下面换回旧镜像（--no-rollback 除外）。
    UP_FAILED=true
    log_error "  ✗ Failed to start server (docker compose up -d) / 启动服务器失败（docker compose up -d）"
    log_error "  Check / 查看: docker logs puppy-stardew-init ; docker logs $CONTAINER"
else
    log_info "  ✓ Server started / 服务器已启动"

    # Verify init container completed
    sleep 2
    INIT_EXIT=$(docker inspect --format='{{.State.ExitCode}}' puppy-stardew-init 2>/dev/null)
    if [ "$INIT_EXIT" != "0" ] && [ -n "$INIT_EXIT" ]; then
        log_warn "  ⚠ Init container exit code / 初始化容器退出码: $INIT_EXIT"
        log_warn "  Check / 查看: docker logs puppy-stardew-init"
    fi
fi
echo ""

# Step 5: check that the server comes up, roll the image back if not
# 步骤 5：检查服务器能不能正常起来，起不来就换回旧镜像
CONTAINER_STATE=""
SMOKE_RESULT=""

# container_ok: the server container runs and is not restarting / 容器在运行、没有在重启
container_ok() {
    CONTAINER_STATE="$(docker inspect --format '{{.State.Running}} {{.State.Restarting}}' "$CONTAINER" 2>/dev/null)"
    [ "$CONTAINER_STATE" = "true false" ]
}

# smoke_once: sets SMOKE_RESULT to OK, WAIT, FAIL or HALTED_BEFORE (plus a detail)
smoke_once() {
    SMOKE_RESULT="WAIT container_not_running"
    container_ok || { SMOKE_RESULT="WAIT container:${CONTAINER_STATE:-missing}"; return; }
    local enabled out
    enabled="$(compose exec -T "$SERVER_SERVICE" sh -c 'printf "%s" "${SUPERVISOR_ENABLED:-true}"' 2>/dev/null)" || { SMOKE_RESULT="WAIT exec_failed"; return; }
    case "$(printf '%s' "$enabled" | tr '[:upper:]' '[:lower:]' | tr -d '[:space:]')" in
        0|false|no|off)
            # No Supervisor: the game process is up and UDP 24642 (hex 6042) is bound (state 07);
            # with ALLOW_IP_CONNECTIONS=false the game opens no UDP port, so only the process counts.
            # 没有 Supervisor：游戏进程在、UDP 24642 在监听；ALLOW_IP_CONNECTIONS=false 时只看进程。
            out="$(compose exec -T "$SERVER_SERVICE" sh -c '
                pgrep -f StardewModdingAPI >/dev/null 2>&1 || { echo "WAIT no_game_process"; exit 0; }
                case "$(printf "%s" "${ALLOW_IP_CONNECTIONS:-true}" | tr "[:upper:]" "[:lower:]")" in
                    0|false|no|off) echo "OK game_process_udp_unchecked"; exit 0 ;;
                esac
                # cat first: awk given both files stops with an error when /proc/net/udp6 is
                # missing (no IPv6), and the check would then never pass.
                if cat /proc/net/udp /proc/net/udp6 2>/dev/null | awk "\$2 ~ /:6042\$/ && \$4 == \"07\" { f = 1 } END { exit !f }"; then
                    echo "OK game_and_udp"
                else
                    echo "WAIT udp_not_listening"
                fi' 2>/dev/null)" || { SMOKE_RESULT="WAIT exec_failed"; return; }
            ;;
        *)
            out="$(compose exec -T -u steam "$SERVER_SERVICE" node "$SUPERVISOR_CLI" smoke-check --halted-before "$HALTED_BEFORE_ARG" 2>/dev/null)"
            ;;
    esac
    out="$(printf '%s\n' "$out" | grep -E '^(OK|WAIT|FAIL|HALTED_BEFORE)( |$)' | tail -n 1)"
    SMOKE_RESULT="${out:-WAIT no_answer}"
}

rollback_images() {
    local img src ok=true
    for img in $IMAGES; do
        src="$(rollback_source "$img")"
        if [ -n "$src" ]; then
            docker tag "$src" "$img:local" || ok=false
            log_info "  $src → $img:local"
        fi
    done
    drop_candidates
    [ "$ok" = "true" ] || return 1
    compose up -d
}

# report_auto_rollbacks: automatic save rollbacks the Supervisor made since step 4
# (SUPERVISOR_AUTO_ROLLBACK, state.json autoRollbacks) / 列出步骤 4 之后 Supervisor 自动回退的存档
report_auto_rollbacks() {
    local out lines
    container_ok || return 0
    out="$(compose exec -T -u steam "$SERVER_SERVICE" node "$SUPERVISOR_CLI" auto-rollbacks --since "$STEP4_UTC" 2>/dev/null)"
    lines="$(printf '%s\n' "$out" | grep -E '^AUTO_ROLLBACK ')"
    if [ -n "$lines" ]; then
        log_warn "  ⚠ After the restart the Supervisor rolled a save back automatically (a save could not be loaded):"
        log_warn "  ⚠ 重启后 Supervisor 自动回退了存档（有存档读不出来）："
        printf '%s\n' "$lines" | while read -r _w ts save id; do
            log_warn "    $ts  $save ← $id"
        done
        log_warn "  The save from before is in data/backups/hostguard/pre-restore/. Progress after that backup is gone."
        log_warn "  回退前的存档在 data/backups/hostguard/pre-restore/。那个备份之后的进度没有了。"
    elif ! printf '%s\n' "$out" | grep -qx 'NONE'; then
        log_warn "  ⚠ Could not ask the Supervisor about automatic save rollbacks; see autoRollbacks in data/logs/supervisor/state.json"
        log_warn "  ⚠ 没能问到 Supervisor 有没有自动回退存档，请看 data/logs/supervisor/state.json 里的 autoRollbacks"
    fi
}

git_back_hint() {
    local new_rev=""
    if [ -n "$OLD_REV" ]; then new_rev="$(git rev-parse --short HEAD 2>/dev/null || true)"; fi
    if [ "$DO_PULL" = "true" ] && [ -n "$OLD_REV" ] && [ -n "$new_rev" ] && [ "$new_rev" != "$OLD_REV" ]; then
        log_warn "  The code from git (docker-compose.yml, scripts) was NOT rolled back ($OLD_REV → $new_rev). To go back to it too:"
        log_warn "  从 git 拿到的代码（docker-compose.yml、脚本）没有退回（$OLD_REV → ${new_rev}）。要把代码也退回去："
        log_warn "    git checkout $OLD_REV && docker compose up -d"
        log_warn "  (back to your branch later / 以后回到分支: git checkout - )"
    else
        log_warn "  This update pulled no new code, so only the image was rolled back; the code in this folder is as it was."
        log_warn "  To use older code: git log, then git checkout <commit> && docker compose up -d --build"
        log_warn "  这次没有拉取新代码，只换回了镜像，本目录的代码没变。要用更早的代码：先 git log，再 git checkout <提交> && docker compose up -d --build"
    fi
}

SMOKE_FAILED=false
if [ "$UP_FAILED" = "true" ]; then
    SMOKE_RESULT="FAIL compose_up_failed"
    SMOKE_FAILED=true
elif [ "$DO_SMOKE" = "true" ]; then
    log_info "Step 5: Checking that the server comes up (up to ${SMOKE_TIMEOUT} s)..."
    log_info "步骤 5：检查服务器能不能正常起来（最多等 ${SMOKE_TIMEOUT} 秒）..."
    deadline=$(( $(date +%s) + SMOKE_TIMEOUT ))
    last=""
    while :; do
        smoke_once
        if [ "$SMOKE_RESULT" != "$last" ]; then
            log_info "  … $SMOKE_RESULT"
            last="$SMOKE_RESULT"
        fi
        case "$SMOKE_RESULT" in
            "FAIL hostguard_no_heartbeat"|"FAIL hostguard_no_heartbeat "*)
                # HostGuard has not reported yet (SUPERVISOR_HOSTGUARD_FIRST_HEARTBEAT_SEC, default
                # 300 s, can be shorter than SMOKE_TIMEOUT): a slow first boot may still pass, so
                # keep waiting like WAIT; at the deadline this stays the last result (a failure).
                # HostGuard 还没上报：第一次启动慢时可能还会好，像 WAIT 一样等到最后；到时还是这个结果就算失败。
                ;;
            OK*|FAIL*|HALTED_BEFORE*) break ;;
        esac
        [ "$(date +%s)" -ge "$deadline" ] && break
        # In the background, so an interrupt is handled at once / 放到后台，被打断时能马上处理
        sleep "$SMOKE_INTERVAL" &
        wait $!
    done
    report_auto_rollbacks
    case "$SMOKE_RESULT" in
        OK*)
            log_info "  ✓ The server is up / 服务器已正常起来（${SMOKE_RESULT#OK }）"
            # :previous first, then the record: a run killed in between (kill -9) still has the
            # checked image from before as :previous, and the next run sees :local as unchecked.
            # 先打 :previous 标签，再写记录：中间被强制结束（kill -9）时，更新前通过检查的镜像仍是 :previous。
            promote_candidates
            state_record "smoke check: $SMOKE_RESULT"
            PHASE="done" ;;
        HALTED_BEFORE*)
            # HALTED from before the update: a rollback of the image would not change that.
            log_warn "  ⚠ The Supervisor is still HALTED from before this update (${SMOKE_RESULT#HALTED_BEFORE }); the image is kept."
            log_warn "  ⚠ 监督进程还处于更新前就有的 HALTED（${SMOKE_RESULT#HALTED_BEFORE }），镜像不换回。"
            log_warn "  Clear it on the panel (Host status → Clear HALTED) or with / 在面板“房主状态”点“解除 HALTED”，或运行："
            log_warn "    docker compose exec -u steam $SERVER_SERVICE node $SUPERVISOR_CLI halt-clear"
            log_warn "  then check again with / 然后再检查：./update.sh --no-pull"
            log_warn "  The new image is not recorded as checked; the rollback point stays the image from before."
            log_warn "  新镜像没有记为“已检查”，回退点还是更新前的镜像。"
            promote_candidates
            exit 1 ;;
        *)
            SMOKE_FAILED=true ;;
    esac
else
    log_warn "Step 5: --no-smoke: not checking the server / --no-smoke：不检查服务器"
    log_warn "  The new image is not recorded as checked: it will not become the rollback point."
    log_warn "  新镜像没有记为“已检查”，以后不会被当作回退点。"
    promote_candidates
fi

if [ "$SMOKE_FAILED" = "true" ]; then
    log_error "  ✗ The server did not come up properly (waited up to ${SMOKE_TIMEOUT} s; last result: ${SMOKE_RESULT})"
    log_error "  ✗ 服务器没有正常起来（最多等 ${SMOKE_TIMEOUT} 秒；最后结果：${SMOKE_RESULT}）"
    log_error "  Logs / 日志: docker logs --tail 200 $CONTAINER ; data/logs/supervisor/"
    if [ "$DO_ROLLBACK" != "true" ]; then
        promote_candidates
        log_warn "  --no-rollback: the new image stays (not recorded as checked) / --no-rollback：保留新镜像（没有记为“已检查”）"
        [ "$HAVE_PREVIOUS" = "true" ] && log_warn "  To go back by hand / 手动换回: docker tag puppy-stardew-server:previous puppy-stardew-server:local && docker compose up -d"
        exit 1
    fi
    if [ "$HAVE_PREVIOUS" != "true" ]; then
        drop_candidates
        log_error "  ✗ There was no checked image before this update, so there is nothing to roll back to."
        log_error "  ✗ 更新前没有通过检查的镜像，没法换回。"
        git_back_hint
        exit 1
    fi
    log_warn "  Rolling back to the last checked image (→ :local, docker compose up -d)..."
    log_warn "  正在换回最后一个通过检查的镜像（→ :local，再 docker compose up -d）..."
    PHASE="rollback"
    if rollback_images; then
        log_warn "  ✓ The image was rolled back; the server runs the last checked image."
        log_warn "  ✓ 镜像已经换回，服务器在用最后一个通过检查的镜像。"
    else
        log_error "  ✗ Rolling back the image failed too; see the output above."
        log_error "  ✗ 换回镜像也失败了，请看上面的输出。"
    fi
    git_back_hint
    case "$SMOKE_RESULT" in
        FAIL\ halted*)
            # HALTED is kept in data/logs/supervisor/state.json, so it is still there after the rollback.
            log_warn "  The Supervisor stays HALTED after the rollback (kept in data/logs/supervisor/state.json). Once the"
            log_warn "  game runs again, clear it on the panel (Host status → Clear HALTED) or with:"
            log_warn "  换回镜像后监督进程仍是 HALTED（记在 data/logs/supervisor/state.json）。游戏正常后在面板“房主状态”点“解除 HALTED”，或运行："
            log_warn "    docker compose exec -u steam $SERVER_SERVICE node $SUPERVISOR_CLI halt-clear" ;;
    esac
    [ -n "$BACKUP_FILE" ] && log_info "  Saves backed up before the update / 更新前的存档备份: $BACKUP_FILE"
    exit 1
fi
echo ""

PHASE="done"
# Remove the old, now untagged copies of the image / 删除被替换下来的旧镜像（已没有标签的）
log_info "Cleaning up old images / 清理旧镜像..."
docker image prune -f --filter "label=maintainer=truemanlive" >/dev/null 2>&1
echo ""

log_step "========================================"
log_step "  ✅ Update complete! / 更新完成！"
log_step "========================================"
log_info ""
log_info "Check logs / 查看日志: docker logs -f $CONTAINER"
[ -n "$BACKUP_FILE" ] && log_info "Backup location / 备份位置: $BACKUP_FILE"
log_info ""
exit 0
