#!/bin/bash
# Deployment helpers shared by entrypoint.sh (sourced, never executed on its own).
# 部署辅助函数，由 entrypoint.sh 以 source 方式加载（不单独执行）。
#
#   steam_load_secrets [dir]            read STEAM_USERNAME / STEAM_PASSWORD from Docker secrets
#   steam_credentials_decision <file>   decide whether Steam credentials are needed at startup
#   steam_mask <text>                   "ab***" form of a user name for logs
#   steamcmd_app_update <dir> <app> <branch> <password|cached>  run SteamCMD app_update
#   puppy_bool <value> <default>        normalise true/false/1/0/yes/no/on/off
#   rotate_log_file <file> <max> <keep> size-based rotation (file -> file.1 ... file.<keep>)
#   rotating_log_writer <file> [max] [keep]  copy stdin into <file>, rotating by size
#   supervisor_run_loop <index.js> <log> run the HostGuard Supervisor, restart it if it crashes
#
# No `set -e`, no `exit`: this file is sourced into the entrypoint.
# Never print STEAM_PASSWORD or any other credential from here.

_dl_log() {
    if declare -F log_info >/dev/null 2>&1; then log_info "$1"; else echo "$1"; fi
}

# ---- Steam credentials -------------------------------------------------------

# steam_load_secrets [secrets_dir]
# Fill STEAM_USERNAME / STEAM_PASSWORD from Docker secrets when the env vars are empty.
# 环境变量为空时，从 Docker secrets 读取 Steam 账号和密码。
steam_load_secrets() {
    local dir="${1:-/run/secrets}"
    if [ -z "${STEAM_USERNAME:-}" ] && [ -f "$dir/steam_username" ]; then
        STEAM_USERNAME="$(tr -d '\r\n' < "$dir/steam_username")"
        _dl_log "Steam username loaded from Docker Secret / 已从 Docker Secret 读取 Steam 用户名"
    fi
    if [ -z "${STEAM_PASSWORD:-}" ] && [ -f "$dir/steam_password" ]; then
        STEAM_PASSWORD="$(tr -d '\r\n' < "$dir/steam_password")"
        _dl_log "Steam password loaded from Docker Secret / 已从 Docker Secret 读取 Steam 密码"
    fi
}

# steam_credentials_decision <game binary path>
# Prints one word and returns 0/1:
#   installed        game present: no Steam login at startup at all             -> 0
#   download         game missing, user name and password present               -> 0
#   download-cached  game missing, only the user name: try the login session
#                    SteamCMD saved in data/steam on an earlier login           -> 0
#   missing          game missing and no user name                               -> 1 (container must exit)
# 游戏已安装时启动不需要登录 Steam；只有下载（首次安装或重新下载）才需要。
# 只填了用户名、没填密码时，尝试用之前登录留在 data/steam 里的会话。
steam_credentials_decision() {
    local game_binary="$1"
    if [ -n "$game_binary" ] && [ -f "$game_binary" ]; then
        echo "installed"
        return 0
    fi
    if [ -z "${STEAM_USERNAME:-}" ]; then
        echo "missing"
        return 1
    fi
    if [ -z "${STEAM_PASSWORD:-}" ]; then
        echo "download-cached"
        return 0
    fi
    echo "download"
    return 0
}

# steam_mask <text>: first two characters followed by *** (empty -> "(未设置)")
# Steam 用户名在日志里只显示前两位。
steam_mask() {
    local v="${1:-}"
    if [ -z "$v" ]; then
        echo "(未设置/not set)"
    else
        printf '%s***\n' "${v:0:2}"
    fi
}

# steamcmd_app_update <install dir> <app id> <branch> <login mode>
# Runs SteamCMD once: login, app_update <app> [-beta <branch>] validate, quit. Returns its exit code.
#   login mode "password": +login <user> <password> (STEAM_GUARD_CODE is passed when set)
#   login mode "cached":   +login <user> only. SteamCMD then uses the login it saved on an
#                          earlier successful login (kept in data/steam -> /home/steam/Steam).
# stdin is left alone so a Steam Guard prompt can be answered (docker attach / run -it).
# The password goes only into SteamCMD's arguments; nothing here prints it.
# Override for tests: STEAMCMD (default /home/steam/steamcmd/steamcmd.sh).
# 只把密码传给 SteamCMD 的参数，这里不打印任何凭据。cached 模式只用用户名，依赖之前保存的登录会话。
steamcmd_app_update() {
    local dir="$1" app="${2:-413150}" branch="${3:-public}" mode="${4:-password}"
    local steamcmd="${STEAMCMD:-/home/steam/steamcmd/steamcmd.sh}"
    local args=(+force_install_dir "$dir")
    if [ "$mode" = "cached" ]; then
        args+=(+login "${STEAM_USERNAME:-}")
    else
        if [ -n "${STEAM_GUARD_CODE:-}" ]; then
            args+=(+set_steam_guard_code "$STEAM_GUARD_CODE")
        fi
        args+=(+login "${STEAM_USERNAME:-}" "${STEAM_PASSWORD:-}")
    fi
    args+=(+app_update "$app")
    case "$branch" in
        ''|public) ;;
        *) args+=(-beta "$branch") ;;
    esac
    args+=(validate +quit)
    "$steamcmd" "${args[@]}"
}

# ---- Small helpers -----------------------------------------------------------

# puppy_bool <value> <default true|false>: prints true or false
puppy_bool() {
    case "$(printf '%s' "${1:-}" | tr '[:upper:]' '[:lower:]' | tr -d '[:space:]')" in
        1|true|yes|on) echo "true" ;;
        0|false|no|off) echo "false" ;;
        *) echo "${2:-false}" ;;
    esac
}

# ---- Root phase: paths the steam user can change -----------------------------
#
# The steam user owns /home/steam and everything in the data folders. While a script runs as
# root (entrypoint phase 1, init-container.sh), a symlink anywhere in a path under steam's home
# could send a root mkdir/chown/chmod somewhere else (for example to /usr/local/lib). chown -h -P
# only protects the last part of a path, so root first checks the WHOLE path with these helpers.
# No steam process runs during the root phase (the container has just started), so the path
# cannot change between the check and the use.
# 以 root 运行时，steam 用户主目录下的路径里任何一段是符号链接，都可能让 root 改到别处的文件。
# 所以 root 在 mkdir/chown/chmod 之前先检查整条路径。root 阶段时容器刚启动，没有 steam 进程在跑。

# puppy_path_is_literal <path>: true when <path> is absolute, already in normal form, and no
# existing part of it is a symlink (realpath gives back exactly the same text).
puppy_path_is_literal() {
    local p="${1:-}" real
    case "$p" in /*) ;; *) return 1 ;; esac
    real="$(realpath -m -- "$p" 2>/dev/null)" || return 1
    [ -n "$real" ] && [ "$real" = "$p" ]
}

# puppy_root_mkdir <dir>...: mkdir -p each folder whose path has no symlink in it; others are
# skipped with a warning. Returns 1 when any folder was skipped.
puppy_root_mkdir() {
    local d rc=0
    for d in "$@"; do
        if puppy_path_is_literal "$d"; then
            mkdir -p -- "$d" 2>/dev/null || true
        else
            _dl_warn "跳过 $d：路径里有符号链接（root 阶段不跟随符号链接）/ skipped $d: a part of the path is a symlink"
            rc=1
        fi
    done
    return "$rc"
}

# puppy_root_chown_tree <dir>...: give every file and folder under <dir> to 1000:1000 without
# following any symlink (find does not follow them; chown -h changes the link itself). Skipped:
# a <dir> whose path has a symlink in it, and regular files with more than one hard link (a hard
# link to a root file elsewhere on the same file system would otherwise be chowned too).
# 把目录下的文件交给 steam（1000:1000）：不跟随符号链接，路径里有符号链接的目录整个跳过，
# 有多个硬链接的普通文件也跳过（防止通过硬链接改到别处 root 的文件）。
puppy_root_chown_tree() {
    local d hard rc=0
    for d in "$@"; do
        if ! puppy_path_is_literal "$d"; then
            _dl_warn "不修改 $d 的所有者：路径里有符号链接 / not chowning $d: a part of the path is a symlink"
            rc=1
            continue
        fi
        [ -e "$d" ] || continue
        find "$d" \( -type d -o -type l -o \( -type f -links 1 \) \) \
            ! \( -uid 1000 -gid 1000 \) -exec chown -h 1000:1000 -- {} + 2>/dev/null
        hard="$(find "$d" -type f -links +1 ! -uid 1000 2>/dev/null | head -n 5)"
        if [ -n "$hard" ]; then
            _dl_warn "这些文件有多个硬链接，没有改所有者 / files with several hard links not chowned: $(echo $hard)"
        fi
    done
    return "$rc"
}

_dl_warn() {
    if declare -F log_warn >/dev/null 2>&1; then log_warn "$1"; else echo "[WARN] $1"; fi
}

# rotate_log_file <file> <max bytes> <keep>
# When <file> is larger than <max bytes>: file.<keep-1> -> file.<keep>, ..., file -> file.1.
rotate_log_file() {
    local file="$1" max="${2:-10485760}" keep="${3:-3}"
    [ -f "$file" ] || return 0
    local size
    size=$(stat -c %s "$file" 2>/dev/null || echo 0)
    case "$size" in ''|*[!0-9]*) size=0 ;; esac
    [ "$size" -gt "$max" ] || return 0
    [ "$keep" -ge 1 ] 2>/dev/null || keep=1
    local i=$keep
    rm -f "$file.$keep" 2>/dev/null
    while [ "$i" -gt 1 ]; do
        local prev=$((i - 1))
        [ -f "$file.$prev" ] && mv -f "$file.$prev" "$file.$i" 2>/dev/null
        i=$prev
    done
    mv -f "$file" "$file.1" 2>/dev/null
    return 0
}

# rotating_log_writer <file> [max bytes] [keep]
# Appends stdin to <file> line by line; checks the size every 100 lines.
rotating_log_writer() {
    local file="$1" max="${2:-10485760}" keep="${3:-3}"
    local n=0 line
    mkdir -p "$(dirname "$file")" 2>/dev/null
    rotate_log_file "$file" "$max" "$keep"
    while IFS= read -r line || [ -n "$line" ]; do
        printf '%s\n' "$line" >> "$file" 2>/dev/null
        n=$((n + 1))
        if [ "$n" -ge 100 ]; then
            n=0
            rotate_log_file "$file" "$max" "$keep"
        fi
    done
}

# ---- Supervisor --------------------------------------------------------------

# supervisor_run_loop <index.js> <console log file>
# Runs `node <index.js>` with its stdout/stderr going to <console log file> (rotated at 10 MB,
# 3 old files kept). A crash (non-zero exit) is logged to the container log with the last lines
# of output and the Supervisor is started again with backoff (5s doubling to 300s; reset after
# 10 minutes of uptime). A clean exit (code 0) ends the loop.
# Steam credentials and the VNC password are removed from the Supervisor's environment.
# Overrides for tests: SUPERVISOR_NODE (default node), SUPERVISOR_BACKOFF_START, SUPERVISOR_BACKOFF_MAX,
# SUPERVISOR_MAX_RUNS (stop after N runs; 0 = forever).
supervisor_run_loop() {
    local index="$1" logfile="$2"
    local node_bin="${SUPERVISOR_NODE:-node}"
    local backoff="${SUPERVISOR_BACKOFF_START:-5}"
    local backoff_max="${SUPERVISOR_BACKOFF_MAX:-300}"
    local max_runs="${SUPERVISOR_MAX_RUNS:-0}"
    local runs=0 started rc

    while true; do
        runs=$((runs + 1))
        started=$(date +%s)
        printf '[entrypoint] %s starting Supervisor (run %s)\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$runs" \
            | rotating_log_writer "$logfile"
        env -u STEAM_PASSWORD -u STEAM_GUARD_CODE -u VNC_PASSWORD \
            "$node_bin" "$index" 2>&1 | rotating_log_writer "$logfile"
        rc=${PIPESTATUS[0]}

        if [ "$rc" -eq 0 ]; then
            echo "[Supervisor-Runner] Supervisor exited normally (code 0); not restarting / 监督进程正常退出，不再重启"
            return 0
        fi

        echo "[Supervisor-Runner] ⚠ Supervisor exited with code $rc; last output / 监督进程异常退出（退出码 $rc），最后几行输出："
        tail -n 5 "$logfile" 2>/dev/null | sed 's/^/[Supervisor-Runner]   /'

        if [ "$max_runs" -gt 0 ] 2>/dev/null && [ "$runs" -ge "$max_runs" ]; then
            return "$rc"
        fi
        if [ $(( $(date +%s) - started )) -ge 600 ]; then
            backoff="${SUPERVISOR_BACKOFF_START:-5}"
        fi
        echo "[Supervisor-Runner] restarting in ${backoff}s / ${backoff} 秒后重启监督进程（游戏不受影响）"
        sleep "$backoff"
        backoff=$((backoff * 2))
        [ "$backoff" -gt "$backoff_max" ] && backoff="$backoff_max"
    done
}
