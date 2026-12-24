#!/bin/bash
# Game Wrapper with Auto-restart
# 游戏包装器，支持自动重启
#
# Stopping (docker stop / docker compose down): SIGTERM or SIGINT to this script is passed on
# to the game (SIGCONT first, in case the game is paused, then SIGTERM). The script waits up to
# GAME_STOP_GRACE seconds (default 20, at least 2) for the game to exit, then SIGKILLs it, and exits
# without restarting. A game that exits by itself (crash, or the Supervisor's restart, which
# signals the game process and not this script) is restarted as before.
# 停止时（docker stop）：本脚本收到的 SIGTERM/SIGINT 会转给游戏（先 SIGCONT，再 SIGTERM），
# 最多等 GAME_STOP_GRACE 秒（默认 20，最少 2）让游戏自己退出，超时才强制结束，然后本脚本退出、不再重启。
# A stop that arrives while pre-game-start.sh runs (for example a backup restore) is handled
# only after it returns; run-as-steam.sh (PID 1) gives up after GAME_STOP_GRACE + 10 seconds.
# 如果停止信号来时 pre-game-start.sh 正在执行（比如正在恢复备份），要等它结束才处理。
#
# Overrides (tests): GAME_DIR, GAME_CMD (default ./StardewModdingAPI), PRE_GAME_START,
#   CRASH_RESTART_DELAY (seconds before a restart, default 10).

GAME_DIR="${GAME_DIR:-/home/steam/stardewvalley}"
GAME_CMD="${GAME_CMD:-./StardewModdingAPI}"
MAX_RESTARTS=${MAX_CRASH_RESTARTS:-5}
RESTART_WINDOW=300  # 5 minutes
RESTART_DELAY="${CRASH_RESTART_DELAY:-10}"
STOP_GRACE="${GAME_STOP_GRACE:-20}"
case "$STOP_GRACE" in ''|*[!0-9]*) STOP_GRACE=20 ;; esac
# At least 2 seconds: GAME_STOP_GRACE=0 (the old runuser-as-PID-1 way, see run-as-steam.sh) or 1
# would otherwise SIGKILL the game at once. With 0, runuser itself still kills everything about
# 2 seconds after SIGTERM, so 2 here changes nothing there.
# 最少 2 秒：GAME_STOP_GRACE 是 0 或 1 时按 2 秒算，避免一收到停止信号就强制结束游戏。
STOP_GRACE=$((10#$STOP_GRACE))
[ "$STOP_GRACE" -lt 2 ] && STOP_GRACE=2
case "$RESTART_DELAY" in ''|*[!0-9]*) RESTART_DELAY=10 ;; esac
# Runs before every game start: applies a pending Supervisor restore, re-checks IP connections.
# 每次启动游戏前执行：应用 Supervisor 的待恢复备份、复查 IP 直连设置。
PRE_GAME_START="${PRE_GAME_START:-/home/steam/scripts/pre-game-start.sh}"

GREEN='\033[0;32m'
RED='\033[0;31m'
NC='\033[0m'

log() { echo -e "${GREEN}[Game-Wrapper]${NC} $1"; }
log_error() { echo -e "${RED}[Game-Wrapper]${NC} $1"; }

RESTART_TIMES=()

run_pre_game_start() {
    # Never blocks the restart loop for good: the hook has its own timeout and always exits 0.
    if [ -f "$PRE_GAME_START" ]; then
        bash "$PRE_GAME_START" || log_error "pre-game-start.sh 返回非零，继续启动游戏"
    fi
}

can_restart() {
    local now=$(date +%s)
    local recent=0
    for t in "${RESTART_TIMES[@]}"; do
        [ $((now - t)) -lt $RESTART_WINDOW ] && recent=$((recent + 1))
    done
    [ $recent -lt $MAX_RESTARTS ]
}

GAME_PID=""

# stop_game_and_exit <signal name>: pass the stop on to the game, wait, exit (no restart)
stop_game_and_exit() {
    trap '' TERM INT
    log "收到停止信号（$1），正在让游戏正常退出（最多等 ${STOP_GRACE} 秒）/ stop requested, stopping the game..."
    if [ -n "$GAME_PID" ] && kill -0 "$GAME_PID" 2>/dev/null; then
        kill -CONT "$GAME_PID" 2>/dev/null
        kill -TERM "$GAME_PID" 2>/dev/null
        # Watchdog: SIGKILL after the grace period. `wait` below reaps the game as soon as
        # it exits, then the watchdog (and its sleep) is stopped.
        (
            trap 'kill "$sp" 2>/dev/null; exit 0' TERM
            sleep "$STOP_GRACE" >/dev/null 2>&1 &
            sp=$!
            wait "$sp"
            if kill -0 "$GAME_PID" 2>/dev/null; then
                echo -e "${RED}[Game-Wrapper]${NC} 游戏 ${STOP_GRACE} 秒内没有退出，强制结束 / game did not exit in time, killing it"
                kill -KILL "$GAME_PID" 2>/dev/null
            fi
        ) &
        local wd=$!
        wait "$GAME_PID" 2>/dev/null
        log "游戏已退出（退出码: $?）/ game exited"
        kill -TERM "$wd" 2>/dev/null
        wait "$wd" 2>/dev/null
    fi
    log "已停止，不再重启 / stopped, no restart"
    exit 0
}
trap 'stop_game_and_exit TERM' TERM
trap 'stop_game_and_exit INT' INT

cd "$GAME_DIR" || exit 1

# The game runs in the background so that this script can react to signals while it runs;
# its stdin stays this script's stdin (a background job would get /dev/null otherwise).
exec 3<&0

while true; do
    run_pre_game_start
    log "启动游戏服务器..."
    "$GAME_CMD" --server <&3 3<&- &
    GAME_PID=$!
    wait "$GAME_PID"
    EXIT_CODE=$?
    GAME_PID=""

    log_error "游戏进程已退出（退出码: $EXIT_CODE）"

    if ! can_restart; then
        log_error "重启次数过多（${MAX_RESTARTS}次/${RESTART_WINDOW}秒）"
        log_error "容器将退出，请检查日志"
        exit 1
    fi

    RESTART_TIMES+=("$(date +%s)")
    [ ${#RESTART_TIMES[@]} -gt $MAX_RESTARTS ] && RESTART_TIMES=("${RESTART_TIMES[@]:1}")

    log "${RESTART_DELAY}秒后自动重启..."
    # Background sleep + wait, so that a stop during the delay is handled at once.
    sleep "$RESTART_DELAY" &
    wait $!
done

