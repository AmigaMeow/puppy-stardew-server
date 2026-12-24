#!/bin/bash
# Run the steam-user part of the container and pass `docker stop` on to it properly.
# 以 steam 用户运行容器的第二阶段，并把 docker stop 正确地转给它。
#
# Why: entrypoint.sh used to `exec runuser -u steam -- ...`, so runuser was PID 1. On SIGTERM
# runuser passes SIGTERM to its child, waits only 2 seconds, SIGKILLs it and exits; with PID 1
# gone the whole container is killed. The game therefore had about 2 seconds to shut down,
# whatever crash-monitor.sh did. This helper stays PID 1 instead: it starts runuser in the
# background, and on SIGTERM/SIGINT sends SIGCONT + the signal straight to runuser's child
# (the steam phase: crash-monitor.sh, or the game itself when ENABLE_CRASH_RESTART=false),
# then waits up to GAME_STOP_GRACE + 10 seconds for it to finish before SIGKILLing it.
# The game is signalled first, before any process lookup; the Supervisor gets SIGTERM right
# after it; the other steam-phase programs (web panel, helper scripts) get SIGTERM once the game
# has stopped, with up to 5 more seconds to exit. Process lookups are one `ps` call each, and
# only processes that still run are remembered.
# 以前 runuser 是 1 号进程：它收到 SIGTERM 后只等 2 秒就强杀子进程并退出，整个容器随之结束，
# 游戏只有约 2 秒时间退出。现在本脚本做 1 号进程，把停止信号直接转给 steam 阶段的进程，
# 最多等 GAME_STOP_GRACE + 10 秒。先给游戏发信号，再查找其他进程；Supervisor 紧接着收到 SIGTERM；其他后台程序在游戏停下后收到
# SIGTERM，再等最多 5 秒。docker-compose.yml 的 stop_grace_period 要比这些加起来长（至少多 15 秒）。
#
# Usage (root): run-as-steam.sh <command> [args...]
# GAME_STOP_GRACE=0 turns this off: plain `exec runuser` as before (about 2 seconds).
# GAME_STOP_GRACE=0 表示不用本功能：和以前一样直接 exec runuser（游戏约 2 秒内被强制结束）。
# 1 is treated as 2, like crash-monitor.sh does.
#
# This script runs as root. In the image it lives in /usr/local/lib/puppy-stardew/ (root:root,
# 755), so the steam user cannot change it.
# 本脚本以 root 运行，镜像里放在 /usr/local/lib/puppy-stardew/（root 所有，steam 用户改不了）。
#
# The target user is always steam. Tests only: RUN_AS_USER is honoured when
# PUPPY_TEST_ALLOW_RUN_AS_USER=1 is also set (never set it in a real container), and even then
# it must not be root (UID 0).
# 目标用户固定是 steam。RUN_AS_USER 只在测试时（同时设置 PUPPY_TEST_ALLOW_RUN_AS_USER=1）才有效，
# 而且不能是 root。

ras_log() { echo -e "\033[0;32m[Stop]\033[0m $1"; }

RAS_USER="steam"
if [ -n "${RUN_AS_USER:-}" ] && [ "$RUN_AS_USER" != "steam" ]; then
    if [ "${PUPPY_TEST_ALLOW_RUN_AS_USER:-}" = "1" ]; then
        RAS_USER="$RUN_AS_USER"
    else
        ras_log "忽略 RUN_AS_USER（只在测试时有效），仍以 steam 用户运行 / RUN_AS_USER ignored (tests only), running as steam"
    fi
fi
if [ "$(id -u "$RAS_USER" 2>/dev/null)" = "0" ]; then
    ras_log "拒绝以 root 运行游戏阶段（RUN_AS_USER=$RAS_USER）/ refusing to run the steam phase as root"
    exit 2
fi
RAS_GRACE="${GAME_STOP_GRACE:-20}"
case "$RAS_GRACE" in ''|*[!0-9]*) RAS_GRACE=20 ;; esac
RAS_GRACE=$((10#$RAS_GRACE))
[ "$RAS_GRACE" -eq 1 ] && RAS_GRACE=2

if [ $# -eq 0 ]; then
    echo "usage: $0 <command> [args...]" >&2
    exit 2
fi

# Stop marker (round 6): on docker stop this script writes RAS_STOP_MARKER just before it
# signals the game. The Supervisor (which runs as steam and only reads the file) then knows that
# a game exit from then on is a deliberate stop and never counts it as a failed co-op load, even
# when the game exits before the Supervisor itself gets SIGTERM. The folder is root's own
# (/run/puppy-stardew, 755): steam cannot put a symlink or another file in its place, and root
# never reads or runs anything from it. A marker from an earlier run of this container
# (docker restart keeps /run) is removed here first. Nothing is written when the steam phase
# ends by itself. When the folder cannot be made root's own, there is no marker (logged).
# Round 7: root-owned is not enough. If something mounted there lets others write (a compose
# tmpfs is 1777 by default), steam could put a symlink (root would write through it) or a FIFO
# (the write would block before the game is signalled) in the marker's place. So group/others
# write is taken away here (chmod go-w, before the steam phase starts); if it cannot be, there
# is no marker (logged). That folder mode (no group/other write, checked here at start) is what
# keeps steam from planting anything at the marker path. At stop time the marker is written only
# when nothing is at that path yet, with noclobber; this only guards against root's own leftovers.
# (Round 8: bash noclobber uses O_EXCL only when the path is absent; it still follows an existing
# symlink to a non-regular file and opens an existing FIFO, so it is not a guard against a race.)
# 停止标记（第六轮）：docker stop 时，本脚本在给游戏发信号之前写下这个文件。Supervisor（steam 用户，
# 只读这个文件）看到它，就知道之后游戏退出是有意停止，不算联机加载失败。目录归 root（755），
# steam 用户放不进符号链接；root 也不从里面读或执行任何东西。启动时先删掉上一次运行留下的标记。
# 第七轮：只看目录归 root 不够。如果那里挂了别人也能写的目录（compose 的 tmpfs 默认是 1777），
# steam 用户能放一个符号链接（root 会顺着它写到别的文件里）或一个管道文件（写的时候卡住，游戏收不到信号）。
# 所以启动时（steam 阶段开始之前）去掉组和其他用户的写权限；去不掉就不用标记（写一行日志）。
# 真正让 steam 用户放不进东西的，是启动时检查并保证的目录权限（组和其他用户不能写）。
# 停止时只在那个位置什么都没有时才写（noclobber），这只防 root 自己留下的东西
# （第八轮：bash 的 noclobber 只在文件不存在时用 O_EXCL，已有的符号链接和管道文件照样会被打开）。
RAS_STOP_MARKER="/run/puppy-stardew/stop-requested"
if [ "${PUPPY_TEST_ALLOW_RUN_AS_USER:-}" = "1" ] && [ -n "${PUPPY_TEST_RAS_STOP_MARKER:-}" ]; then
    RAS_STOP_MARKER="$PUPPY_TEST_RAS_STOP_MARKER"
fi
ras_marker_dir="${RAS_STOP_MARKER%/*}"
if [ ! -e "$ras_marker_dir" ] && [ ! -L "$ras_marker_dir" ]; then
    mkdir -m 755 -- "$ras_marker_dir" 2>/dev/null
fi
# ras_dir_others_write <dir>: true when group or others may write the folder (mode from stat).
ras_dir_others_write() {
    local m
    m="$(stat -c %a -- "$1" 2>/dev/null)" || return 0
    case "$m" in ''|*[!0-7]*) return 0 ;; esac
    [ $(( 8#$m & 8#022 )) -ne 0 ]
}
if [ -d "$ras_marker_dir" ] && [ ! -L "$ras_marker_dir" ] && [ -O "$ras_marker_dir" ] && [ "$(id -u)" = "0" ]; then
    if ras_dir_others_write "$ras_marker_dir"; then
        ras_log "停止标记目录 $ras_marker_dir 别的用户也能写，改成只有 root 能写（chmod go-w）/ stop marker folder writable by others, removing group/other write"
        chmod go-w -- "$ras_marker_dir" 2>/dev/null
    fi
    if [ ! -L "$ras_marker_dir" ] && ! ras_dir_others_write "$ras_marker_dir"; then
        rm -f -- "$RAS_STOP_MARKER" 2>/dev/null
    else
        ras_log "停止标记目录 $ras_marker_dir 别的用户也能写，而且改不了；不用停止标记，docker stop 时 Supervisor 只靠 SIGTERM 判断 / stop marker folder writable by others, no stop marker"
        RAS_STOP_MARKER=""
    fi
else
    ras_log "无法使用停止标记目录 $ras_marker_dir（不是 root 自己的目录）；docker stop 时 Supervisor 只靠 SIGTERM 判断 / stop marker folder unusable, no stop marker"
    RAS_STOP_MARKER=""
fi
unset ras_marker_dir

if [ "$RAS_GRACE" -eq 0 ]; then
    exec runuser -u "$RAS_USER" -- "$@"
fi

# A background job of a non-interactive shell would ignore SIGINT/SIGQUIT and read /dev/null;
# reset the signals and keep stdin (docker attach is used to type the Steam Guard code).
( trap - INT QUIT; exec runuser -u "$RAS_USER" -- "$@" ) <&0 &
RAS_PID=$!

RAS_UID="$(id -u "$RAS_USER" 2>/dev/null)"
# Seconds to wait for the other steam-phase programs (Supervisor, web panel, helpers) after the
# game has stopped. The Supervisor exits by itself within 5 seconds of SIGTERM.
# 游戏停下后，再等其他 steam 阶段程序（Supervisor、面板等）最多几秒。
RAS_HELPER_GRACE=5
RAS_SCAN_INTERVAL=2
# Tests only (same flag as RUN_AS_USER): a shorter scan interval and a trace of what the script
# sees. 只在测试时有效：更短的扫描间隔，以及把扫描结果打印出来。
RAS_TRACE=""
if [ "${PUPPY_TEST_ALLOW_RUN_AS_USER:-}" = "1" ]; then
    [ "${PUPPY_TEST_RAS_TRACE:-}" = "1" ] && RAS_TRACE=1
    case "${PUPPY_TEST_RAS_SCAN_INTERVAL:-}" in
        ''|*[!0-9.]*|*.*.*|.*|*.) ;;
        *) RAS_SCAN_INTERVAL="$PUPPY_TEST_RAS_SCAN_INTERVAL" ;;
    esac
fi
ras_trace() { [ -n "$RAS_TRACE" ] && echo "ras-trace $1 $(date +%s%N)"; }

# The steam-phase processes that run now (kept up to date while the game runs, see the end):
# when the steam phase ends by itself, the background programs are no longer below runuser.
# Only processes that still run are kept, so the list never grows beyond what runs right now
# (it used to keep every process ever seen, including each `sleep` of the helper loops).
# 现在还在运行的 steam 阶段进程（见文件末尾）：steam 阶段自己结束时，后台程序已经不在 runuser 下面了。
# 只保留还在运行的进程，列表不会越来越长（以前会记下见过的每一个进程，包括后台循环里的每个 sleep）。
RAS_SEEN=""

# ras_scan: one `ps` call for all processes (no pgrep/ps per process). Prints two lines, each
# starting with a marker letter so that an empty list cannot shift the other one (round 6: with
# no Supervisor running, "$(...)" dropped the empty second line and every process was taken for
# the Supervisor):
#   A <pids>  the steam-phase processes running now: target user, and below runuser or below
#             this script, or in RAS_SEEN and still running as the target user;
#   S <pids>  those of them that are the Supervisor (supervisor/index.js).
# If ps gives nothing, the A line is RAS_SEEN unchanged. Read the output with ras_parse.
# 用一次 ps 列出所有进程（不再对每个进程各调用一次 pgrep/ps）。输出两行，各以一个字母开头：
# A 现在的 steam 阶段进程；S 其中的 Supervisor。没有 Supervisor 时 S 行是空的，不会把所有进程都当成 Supervisor。
ras_scan() {
    ps -e -o pid=,ppid=,uid=,args= 2>/dev/null | awk -v uid="$RAS_UID" -v roots="$RAS_PID $$" -v seen="$RAS_SEEN" '
        { n++; pid[n] = $1; par[$1] = $2; usr[$1] = $3; issup[$1] = ($0 ~ /supervisor\/index\.js/) }
        END {
            if (n == 0) { print "A " seen; print "S"; exit }
            k = split(roots, r, " "); for (i = 1; i <= k; i++) below[r[i]] = 1
            k = split(seen, s, " "); for (i = 1; i <= k; i++) old[s[i]] = 1
            more = 1
            while (more) {
                more = 0
                for (i = 1; i <= n; i++) {
                    p = pid[i]
                    if (!(p in below) && (par[p] in below)) { below[p] = 1; more = 1 }
                }
            }
            all = ""; sv = ""
            for (i = 1; i <= n; i++) {
                p = pid[i]
                if (usr[p] == uid && ((p in below) || (p in old))) {
                    all = all " " p
                    if (issup[p]) sv = sv " " p
                }
            }
            print "A" all; print "S" sv
        }'
}

# ras_parse <ras_scan output>: RAS_ALL / RAS_SUP = the pids after the A / S marker (no fork).
# Pids are digits only, so the letters A and S can only be the markers.
ras_parse() {
    RAS_ALL=""; RAS_SUP=""
    case "$1" in *A*) RAS_ALL="${1#*A}"; RAS_ALL="${RAS_ALL%%S*}" ;; esac
    case "$1" in *S*) RAS_SUP="${1##*S}" ;; esac
}

# ras_remember: RAS_SEEN = the steam-phase processes running now (one ps call).
ras_remember() {
    ras_parse "$(ras_scan)"
    set -- $RAS_ALL
    RAS_SEEN="$*"
    [ -n "$RAS_TRACE" ] && ras_trace "seen=$#"
}

# ras_running <pid>...: those of the given processes that still run as the target user (one ps call)
ras_running() {
    [ $# -gt 0 ] || return 0
    ps -e -o pid=,uid= 2>/dev/null | awk -v uid="$RAS_UID" -v want=" $* " '$2 == uid && index(want, " " $1 " ") { print $1 }'
}

# ras_stop_helpers <pid>...: SIGTERM those that still run as the target user, wait up to
# RAS_HELPER_GRACE seconds, then SIGKILL the rest. They would be SIGKILLed anyway when this
# process (PID 1) exits.
# 给还在运行的 steam 阶段后台程序发 SIGTERM，最多等 RAS_HELPER_GRACE 秒，再强制结束剩下的。
ras_stop_helpers() {
    local i
    local -a left=()
    left=($(ras_running "$@"))
    [ "${#left[@]}" -gt 0 ] || return 0
    kill -TERM "${left[@]}" 2>/dev/null
    for i in $(seq 1 $((RAS_HELPER_GRACE * 5))); do
        left=($(ras_running "${left[@]}"))
        [ "${#left[@]}" -eq 0 ] && return 0
        sleep 0.2
    done
    ras_log "后台程序 ${RAS_HELPER_GRACE} 秒内没有退出，强制结束 / helpers still running after ${RAS_HELPER_GRACE}s, killing"
    kill -KILL "${left[@]}" 2>/dev/null
}

# ras_mark_stop <signal>: write the stop marker with shell builtins only (no new process).
# Written only when nothing is at the path (the stale one was removed at start and only this
# function writes it), and with noclobber. These two only guard against root's own leftovers:
# bash noclobber uses O_CREAT|O_EXCL only when the path is absent and still follows an existing
# symlink to a non-regular file (e.g. a device) or opens a FIFO, so it does not close the gap between the check and the write. What
# keeps steam from planting a symlink or FIFO there is the folder mode (root's own, no group/other
# write), checked at start.
# 只用 shell 内建命令写停止标记：那个位置已经有东西就不写，写的时候用 noclobber。这只防 root 自己留下的东西；
# 让 steam 用户放不进符号链接或管道文件的，是启动时检查过的目录权限（归 root，组和其他用户不能写）。
ras_mark_stop() {
    [ -n "$RAS_STOP_MARKER" ] || return 0
    if [ -e "$RAS_STOP_MARKER" ] || [ -L "$RAS_STOP_MARKER" ]; then
        ras_log "停止标记的位置已经有别的东西，不写停止标记 / something is already at the stop marker path, not writing it"
        return 0
    fi
    set -C
    if { printf '%s\n' "$1" > "$RAS_STOP_MARKER"; } 2>/dev/null; then
        set +C
        ras_trace "marker-written"
    else
        set +C
        ras_log "停止标记写不进去 / could not write the stop marker"
    fi
}

ras_stop() {
    trap '' TERM INT
    local child wd rc
    local -a tree=() sup=()
    # The stop marker first (builtins only, no new process), so the Supervisor already knows
    # about the stop when the game exits; then the game, before any other lookup, so none of its
    # grace time is spent here.
    # 先写停止标记（只用内建命令，不开新进程），再把信号发给游戏，然后才做别的事，不占用游戏的收尾时间。
    ras_mark_stop "$1"
    child="$(pgrep -P "$RAS_PID" 2>/dev/null | head -n 1)"
    if [ -n "$child" ]; then
        kill -CONT "$child" 2>/dev/null
        kill -"$1" "$child" 2>/dev/null
    else
        # No child found (should not happen): fall back to runuser's own handling.
        kill -"$1" "$RAS_PID" 2>/dev/null
    fi
    ras_trace "game-signalled"
    ras_log "收到 $1，已转给游戏进程，最多等 $((RAS_GRACE + 10)) 秒 / passed $1 on, waiting up to $((RAS_GRACE + 10))s"
    # Every steam-phase process, taken now (one ps call): once the game has stopped, the
    # background programs (Supervisor, web panel, helper scripts) are no longer below runuser.
    # 现在记下 steam 阶段的所有进程（一次 ps）：游戏停下后，后台程序就不在 runuser 下面了。
    ras_parse "$(ras_scan)"
    tree=($RAS_ALL)
    sup=($RAS_SUP)
    ras_trace "collected=${#tree[@]}"
    # Thaw everything (a frozen game below crash-monitor.sh included). The Supervisor gets the
    # signal right after the game: it stops watching (so it does not treat the stop as a crash).
    # 解冻所有进程（包括 crash-monitor.sh 下面被冻结的游戏）。Supervisor 紧接着收到信号，不再监视，不会把停止当成崩溃。
    if [ "${#tree[@]}" -gt 0 ]; then kill -CONT "${tree[@]}" 2>/dev/null; fi
    if [ "${#sup[@]}" -gt 0 ]; then kill -TERM "${sup[@]}" 2>/dev/null; fi
    (
        trap 'kill "$sp" 2>/dev/null; exit 0' TERM
        sleep $((RAS_GRACE + 10)) >/dev/null 2>&1 &
        sp=$!
        wait "$sp"
        ras_log "等待超时，强制结束 / timed out, killing"
        [ -n "$child" ] && kill -KILL "$child" 2>/dev/null
        kill -KILL "$RAS_PID" 2>/dev/null
    ) &
    wd=$!
    wait "$RAS_PID"
    rc=$?
    kill -TERM "$wd" 2>/dev/null
    wait "$wd" 2>/dev/null

    # The rest of the steam phase (Supervisor, web panel, helper scripts) would be SIGKILLed when
    # this process (PID 1) exits: send SIGTERM and give them a few seconds to finish.
    # 其余的 steam 阶段程序在本进程（1 号进程）退出时会被强制结束：先发 SIGTERM，等几秒让它们收尾。
    RAS_SEEN="${tree[*]}"
    ras_remember
    ras_stop_helpers $RAS_SEEN
    exit "$rc"
}
trap 'ras_stop TERM' TERM
trap 'ras_stop INT' INT

# Wait for the steam phase, noting its processes every RAS_SCAN_INTERVAL seconds. When it ends
# by itself (the game, or crash-monitor.sh, exited without docker stop), the Supervisor and the
# other background programs get SIGTERM and up to RAS_HELPER_GRACE seconds to finish (the
# Supervisor sends its last notifications then), instead of being killed with the container.
# 等 steam 阶段结束，期间每隔几秒记下它的进程。它自己结束时（游戏或 crash-monitor.sh 自己退出，
# 不是 docker stop），Supervisor 和其他后台程序先收到 SIGTERM，最多再等 RAS_HELPER_GRACE 秒收尾
# （Supervisor 这时把最后的通知发出去），而不是随容器一起被强制结束。
while kill -0 "$RAS_PID" 2>/dev/null; do
    ras_remember
    sleep "$RAS_SCAN_INTERVAL" &
    wait $! 2>/dev/null
done
wait "$RAS_PID"
rc=$?
trap '' TERM INT
ras_remember
ras_log "steam 阶段已结束（退出码 $rc），让后台程序收尾 / the steam phase ended (exit $rc), stopping the helpers"
ras_stop_helpers $RAS_SEEN
exit "$rc"
