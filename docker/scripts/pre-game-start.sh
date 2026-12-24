#!/bin/bash
# Pre-game-start hook / 每次启动游戏前执行的钩子
#
# Called by entrypoint.sh (right before `exec ./StardewModdingAPI`) and by crash-monitor.sh
# (before every start in its restart loop). Runs as the steam user.
# 由 entrypoint.sh（exec 游戏之前）和 crash-monitor.sh（每次重启循环启动游戏之前）调用。
#
# 1. Apply a pending backup restore requested through the Supervisor (panel or API):
#    only when the marker logs/supervisor/restore-pending.json exists, run
#      node /home/steam/supervisor/cli.js apply-pending-restore
#    (the CLI backs up the current save to backups/hostguard/pre-restore/, unpacks the chosen
#    backup and deletes the marker; see docs/hostguard/architecture.md). Limited by a timeout.
#    A failure or timeout is logged loudly but NEVER stops the game from starting.
#    只有存在“待恢复”标记文件时才调用 Supervisor 的命令行去恢复备份。
#    失败或超时只大声报警，绝不阻止游戏启动。
# 2. Re-apply ALLOW_IP_CONNECTIONS to startup_preferences (the game may have rewritten it).
#
# Always exits 0. No `set -e`.
# Time limit for the restore: PRE_GAME_RESTORE_TIMEOUT seconds (default 900; set in .env).
# Unpacking a large save backup on a slow disk can take minutes, so the default is generous;
# the game simply starts a bit later. 恢复备份的时间上限（默认 900 秒），慢硬盘上解压大存档也够用。
# Overrides (tests): SUPERVISOR_CLI, PRE_GAME_START_TIMEOUT (older name, used when
#   PRE_GAME_RESTORE_TIMEOUT is empty),
#   PRE_GAME_START_LOG, PRE_GAME_START_NODE, STARTUP_PREFERENCES_FILE, IP_CONNECTIONS_SCRIPT,
#   RESTORE_PENDING_FILE (default $SUPERVISOR_DATA_DIR/restore-pending.json, the same
#   SUPERVISOR_DATA_DIR override the Supervisor itself honours).

PGS_CLI="${SUPERVISOR_CLI:-/home/steam/supervisor/cli.js}"
PGS_TIMEOUT="${PRE_GAME_RESTORE_TIMEOUT:-${PRE_GAME_START_TIMEOUT:-900}}"
PGS_LOG_FILE="${PRE_GAME_START_LOG:-/home/steam/.local/share/puppy-stardew/logs/supervisor/pre-game-start.log}"
PGS_NODE="${PRE_GAME_START_NODE:-node}"
PGS_PREFS="${STARTUP_PREFERENCES_FILE:-/home/steam/.config/StardewValley/startup_preferences}"
PGS_IP_SCRIPT="${IP_CONNECTIONS_SCRIPT:-$(dirname "$0")/ip-connections.sh}"
PGS_MARKER="${RESTORE_PENDING_FILE:-${SUPERVISOR_DATA_DIR:-/home/steam/.local/share/puppy-stardew/logs/supervisor}/restore-pending.json}"

case "$PGS_TIMEOUT" in ''|*[!0-9]*|0) PGS_TIMEOUT=900 ;; esac

pgs_log() {
    echo -e "\033[0;35m[Pre-Game-Start]\033[0m $1"
    if mkdir -p "$(dirname "$PGS_LOG_FILE")" 2>/dev/null; then
        printf '%s %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$1" >> "$PGS_LOG_FILE" 2>/dev/null
    fi
}

pgs_loud() {
    pgs_log "❌❌❌ ========================================================"
    pgs_log "❌ $1"
    [ -n "${2:-}" ] && pgs_log "❌ $2"
    pgs_log "❌ 游戏仍会照常启动；请查看 logs/supervisor/ 下的日志，必要时在面板里重新发起恢复"
    pgs_log "❌ The game starts anyway; see logs/supervisor/ and retry the restore from the panel if needed"
    pgs_log "❌❌❌ ========================================================"
}

# Run "$@" with a timeout; prints its output through pgs_log; returns its exit code
# (124 = timed out).
pgs_run_with_timeout() {
    local rc
    if command -v timeout >/dev/null 2>&1; then
        timeout -k 10 "$PGS_TIMEOUT" "$@" 2>&1 | while IFS= read -r line || [ -n "$line" ]; do pgs_log "  $line"; done
        rc=${PIPESTATUS[0]}
        # timeout returns 137 when it had to send SIGKILL after -k
        [ "$rc" -eq 137 ] && rc=124
        return "$rc"
    fi

    # Fallback without coreutils timeout: background job + watchdog
    local out
    out=$(mktemp 2>/dev/null || echo "/tmp/pre-game-start.$$")
    "$@" > "$out" 2>&1 &
    local pid=$! waited=0
    while kill -0 "$pid" 2>/dev/null; do
        if [ "$waited" -ge "$PGS_TIMEOUT" ]; then
            kill -TERM "$pid" 2>/dev/null
            sleep 2
            kill -KILL "$pid" 2>/dev/null
            wait "$pid" 2>/dev/null
            while IFS= read -r line || [ -n "$line" ]; do pgs_log "  $line"; done < "$out"
            rm -f "$out"
            return 124
        fi
        sleep 1
        waited=$((waited + 1))
    done
    wait "$pid"
    rc=$?
    while IFS= read -r line || [ -n "$line" ]; do pgs_log "  $line"; done < "$out"
    rm -f "$out"
    return "$rc"
}

pgs_apply_pending_restore() {
    if [ ! -f "$PGS_MARKER" ]; then
        # No restore was requested.
        return 0
    fi
    pgs_log "发现待恢复的备份标记，开始恢复 / pending restore found: $PGS_MARKER"
    if [ ! -f "$PGS_CLI" ]; then
        pgs_loud "有待恢复的备份，但找不到 $PGS_CLI，没有恢复 / a restore is pending but the Supervisor CLI is missing" \
                 "标记文件保留，装好 Supervisor 后下次启动会再试 / the marker is kept and retried at the next start"
        return 0
    fi
    if ! command -v "$PGS_NODE" >/dev/null 2>&1; then
        pgs_loud "找不到 node，无法检查待恢复的备份 / node not found, pending restore not checked"
        return 0
    fi

    local rc
    pgs_run_with_timeout "$PGS_NODE" "$PGS_CLI" apply-pending-restore
    rc=$?
    case "$rc" in
        0)
            if [ -f "$PGS_MARKER" ]; then
                pgs_loud "恢复命令返回成功，但标记文件还在 / the restore command succeeded but the marker is still there" \
                         "下次启动会再试一次 / it will be tried again at the next start"
            else
                pgs_log "✓ 备份已恢复 / backup restored"
            fi ;;
        124)
            pgs_loud "恢复备份超时（${PGS_TIMEOUT} 秒），已中止 / restore timed out after ${PGS_TIMEOUT}s and was stopped" \
                     "存档可能只恢复了一部分；恢复前的存档在 backups/hostguard/pre-restore/ / the save may be partly restored; the pre-restore copy is in backups/hostguard/pre-restore/" ;;
        *)
            pgs_loud "恢复备份失败（退出码 $rc）/ restore failed (exit code $rc)" ;;
    esac
    return 0
}

pgs_ip_connections() {
    [ -f "$PGS_IP_SCRIPT" ] || return 0
    bash "$PGS_IP_SCRIPT" "$PGS_PREFS" quiet 2>&1 | while IFS= read -r line || [ -n "$line" ]; do echo "$line"; done
    return 0
}

pgs_apply_pending_restore
pgs_ip_connections
exit 0
