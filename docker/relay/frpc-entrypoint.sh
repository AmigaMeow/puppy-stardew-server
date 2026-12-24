#!/bin/sh
# =============================================================================
# frpc entrypoint for the relay-frp profile
# relay-frp 部署形态的 frpc 启动脚本
#
# Runs inside the pinned official image fatedier/frpc:v0.72.1 (alpine based,
# busybox sh; upstream dockerfiles/Dockerfile-for-frpc). POSIX sh only.
# 运行在钉死版本的官方镜像里（alpine + busybox sh），只用 POSIX sh 语法。
#
# What it does / 做什么:
#   1. Checks FRP_SERVER_ADDR, FRP_SERVER_PORT, FRPC_LOCAL_IP and the token
#      secret file. A missing variable would otherwise be rendered by frp's
#      template engine as the literal text "<no value>".
#      检查变量和令牌文件；缺变量时 frp 模板会渲染成 "<no value>"，所以先拦住。
#   2. Runs "frpc verify" on the template (frp renders the env itself).
#      用 frpc verify 检查配置。
#   3. Starts frpc. Optional net-namespace watchdog, see below.
#      启动 frpc；可选的网络命名空间看门狗见下文。
#
# The token is never printed. Only its length is checked.
# 令牌永远不打印，只检查长度。
#
# Watchdog (FRPC_NETNS_WATCHDOG=<seconds>, 0 = off; compose default 120):
#   Only active when FRPC_NETWORK_MODE starts with "service:" or "container:"
#   (the compose default is service:stardew-server). When the game
#   container restarts, Docker gives it a NEW network namespace; a container
#   that joined the old one keeps running in the old, now empty namespace and
#   can no longer reach 127.0.0.1:24642. The watchdog notices that no socket
#   is bound to UDP 24642 in its namespace for <seconds> and exits, so Docker's
#   restart policy starts frpc again inside the game container's current
#   namespace.
#   看门狗只在共用网络模式（service:/container:，compose 默认）下生效：游戏容器重启后网络命名空间
#   会换新的，frpc 留在旧的空命名空间里就连不到游戏。看门狗发现本命名空间里
#   连续 N 秒没有任何程序占用 UDP 24642，就退出，让 Docker 重启 frpc。
#   While the game itself is starting (SteamCMD, SMAPI) the port is not bound
#   yet either; then frpc restarts once in the same namespace, which is
#   harmless. 游戏还在启动时也会触发一次重启，同一个命名空间，无害。
#
# IPv6: frp joins serverAddr and serverPort itself (net.JoinHostPort), so the
# address must NOT have brackets. "[2001:db8::1]" is accepted here and the
# brackets are removed before frpc starts.
# IPv6：frp 自己拼接地址和端口，serverAddr 不能带方括号；这里会自动去掉。
# =============================================================================

set -u

FRPC_BIN="${FRPC_BIN:-/usr/bin/frpc}"
FRPC_CONFIG="${FRPC_CONFIG:-/etc/frp/frpc.toml}"
FRP_TOKEN_PATH="${FRP_TOKEN_PATH:-/run/secrets/frp_token}"
PROC_NET_DIR="${PROC_NET_DIR:-/proc/net}"
GAME_PORT=24642
WATCHDOG_INTERVAL="${FRPC_NETNS_WATCHDOG_INTERVAL:-10}"

log()  { echo "[puppy-frpc] $1"; }
err()  { echo "[puppy-frpc] ERROR: $1" >&2; }

# ---------------------------------------------------------------------------
# Validation helpers (also sourced by tests/test-relay.sh)
# 校验函数（测试脚本也会 source 它们）
# ---------------------------------------------------------------------------

# Host name, IPv4 or IPv6 literal. Only these characters, so the value can
# never break out of the TOML string it is placed in.
# 只允许这些字符，保证值不能跳出 TOML 字符串。
valid_host() {
    _v="$1"
    [ -n "$_v" ] || return 1
    [ "$_v" = "<no value>" ] && return 1
    [ "${#_v}" -le 253 ] || return 1
    printf '%s' "$_v" | grep -Eq '^[A-Za-z0-9._:-]+$' || return 1
    # Reject the documentation placeholders.
    case "$_v" in
        your.vps.ip|YOUR_VPS_IP|x.x.x.x|example.com) return 1 ;;
    esac
    return 0
}

# "[2001:db8::1]" -> "2001:db8::1"; anything else unchanged.
# 去掉 IPv6 地址两边的方括号。
strip_brackets() {
    case "$1" in
        \[*\]) printf '%s' "$1" | sed -e 's/^\[//' -e 's/\]$//' ;;
        *) printf '%s' "$1" ;;
    esac
}

# 0 when the watchdog makes sense for this network mode.
# 网络模式是 service:/container: 时返回 0。
watchdog_applies() {
    case "${FRPC_NETWORK_MODE:-service:stardew-server}" in
        service:*|container:*) return 0 ;;
        *) return 1 ;;
    esac
}

valid_port() {
    _p="$1"
    printf '%s' "$_p" | grep -Eq '^[0-9]{1,5}$' || return 1
    [ "$_p" -ge 1 ] && [ "$_p" -le 65535 ]
}

# Prints nothing about the content; returns 0 when the file holds a usable
# token (>= 16 non-whitespace characters, no inner whitespace).
# 不输出内容；令牌至少 16 个字符、中间不能有空白时返回 0。
token_file_ok() {
    _f="$1"
    [ -f "$_f" ] || return 2
    [ -r "$_f" ] || return 5
    _len=$(tr -d ' \t\r\n' < "$_f" | wc -c | tr -d ' ')
    [ "$_len" -ge 16 ] || return 3
    # Inner whitespace (e.g. two tokens pasted on one line) is not allowed.
    _lines=$(sed -e 's/^[[:space:]]*//' -e 's/[[:space:]]*$//' "$_f" | grep -c .)
    [ "$_lines" -eq 1 ] || return 4
    if sed -e 's/^[[:space:]]*//' -e 's/[[:space:]]*$//' "$_f" | grep -q '[[:space:]]'; then
        return 4
    fi
    return 0
}

# 0 when something in this network namespace is bound to local UDP port 24642.
# /proc/net/udp{,6}: field 2 is local_address "HEXIP:HEXPORT"; 24642 = 0x6042.
# 本网络命名空间里有程序占用 UDP 24642 时返回 0。
game_socket_present() {
    _hex=$(printf '%04X' "$GAME_PORT")
    for _f in "$PROC_NET_DIR/udp" "$PROC_NET_DIR/udp6"; do
        [ -r "$_f" ] || continue
        if awk -v want="$_hex" '
            NR > 1 {
                n = split($2, a, ":")
                if (toupper(a[n]) == want) { found = 1 }
            }
            END { exit(found ? 0 : 1) }' "$_f"; then
            return 0
        fi
    done
    return 1
}

check_environment() {
    _ok=0
    FRP_SERVER_ADDR=$(strip_brackets "${FRP_SERVER_ADDR:-}")
    FRPC_LOCAL_IP=$(strip_brackets "${FRPC_LOCAL_IP:-}")
    export FRP_SERVER_ADDR FRPC_LOCAL_IP
    if ! valid_host "${FRP_SERVER_ADDR:-}"; then
        err "FRP_SERVER_ADDR is missing or invalid. Set it in .env to the VPS public IP or domain."
        err "FRP_SERVER_ADDR 未设置或格式不对。请在 .env 里填 VPS 的公网 IP 或域名。"
        _ok=1
    fi
    if ! valid_port "${FRP_SERVER_PORT:-}"; then
        err "FRP_SERVER_PORT is missing or invalid (1-65535, default 7000)."
        err "FRP_SERVER_PORT 未设置或格式不对（1-65535，默认 7000）。"
        _ok=1
    fi
    if ! valid_host "${FRPC_LOCAL_IP:-}"; then
        err "FRPC_LOCAL_IP is invalid (default 127.0.0.1)."
        err "FRPC_LOCAL_IP 格式不对（默认 127.0.0.1）。"
        _ok=1
    fi
    token_file_ok "$FRP_TOKEN_PATH"
    case $? in
        0) ;;
        2) err "Token secret file not found or unreadable: $FRP_TOKEN_PATH (host side: FRP_TOKEN_FILE, default ./data/relay/frp_token)."
           err "找不到令牌文件或无法读取：$FRP_TOKEN_PATH（宿主机上是 FRP_TOKEN_FILE，默认 ./data/relay/frp_token）。"
           _ok=1 ;;
        5) err "Token secret file exists but cannot be read: frpc runs with no capabilities, so the file must be mode 644 (in a mode-700 folder). Run docker/relay/set-token.sh again, or on the host: chmod 644 <file> (FRP_TOKEN_FILE, default ./data/relay/frp_token)."
           err "令牌文件存在但读不了：frpc 没有任何特权，令牌文件要是 644（放在权限 700 的目录里）。请重新运行 docker/relay/set-token.sh，或在宿主机上 chmod 644 该文件（FRP_TOKEN_FILE，默认 ./data/relay/frp_token）。"
           _ok=1 ;;
        3) err "Token file is empty or shorter than 16 characters. Copy the token from the VPS (see relay/vps/install-vps.sh output) with docker/relay/set-token.sh."
           err "令牌文件为空或少于 16 个字符。请用 docker/relay/set-token.sh 写入 VPS 上生成的令牌（见 install-vps.sh 的提示）。"
           _ok=1 ;;
        *) err "Token file must contain exactly one token on one line."
           err "令牌文件里只能有一行、一个令牌。"
           _ok=1 ;;
    esac
    case "${FRPC_NETNS_WATCHDOG:-0}" in
        ''|*[!0-9]*)
            err "FRPC_NETNS_WATCHDOG must be a number of seconds (0 = off)."
            err "FRPC_NETNS_WATCHDOG 必须是秒数（0 = 关闭）。"
            _ok=1 ;;
    esac
    return $_ok
}

run_with_watchdog() {
    _limit="$1"
    "$FRPC_BIN" -c "$FRPC_CONFIG" &
    _child=$!
    trap 'kill -TERM "$_child" 2>/dev/null; wait "$_child"; exit 0' TERM INT
    _missing=0
    log "net-namespace watchdog on: exit after ${_limit}s without a UDP ${GAME_PORT} socket"
    log "网络命名空间看门狗已开启：连续 ${_limit} 秒没有 UDP ${GAME_PORT} 监听就退出重启"
    while kill -0 "$_child" 2>/dev/null; do
        sleep "$WATCHDOG_INTERVAL"
        if game_socket_present; then
            _missing=0
        else
            _missing=$((_missing + WATCHDOG_INTERVAL))
            if [ "$_missing" -ge "$_limit" ]; then
                err "No UDP ${GAME_PORT} socket in this network namespace for ${_missing}s; the game container was probably restarted. Exiting so Docker restarts frpc."
                err "本网络命名空间已 ${_missing} 秒没有 UDP ${GAME_PORT}，游戏容器可能重启过。退出，让 Docker 重启 frpc。"
                kill -TERM "$_child" 2>/dev/null
                wait "$_child" 2>/dev/null
                exit 1
            fi
        fi
    done
    wait "$_child"
    exit $?
}

main() {
    log "starting (frp v0.72.1 pinned image) / 启动中"
    if ! check_environment; then
        err "Refusing to start. See docs/hostguard/networking.md."
        err "配置不完整，不启动。请看 docs/hostguard/networking.md。"
        exit 64
    fi
    log "relay target: ${FRP_SERVER_ADDR}:${FRP_SERVER_PORT}, local game: ${FRPC_LOCAL_IP}:${GAME_PORT}/udp"
    log "中继服务器：${FRP_SERVER_ADDR}:${FRP_SERVER_PORT}，本地游戏：${FRPC_LOCAL_IP}:${GAME_PORT}/udp"

    # README v0.72.1: "frpc verify -c ./frpc.toml" checks the configuration.
    if ! "$FRPC_BIN" verify -c "$FRPC_CONFIG"; then
        err "frpc verify failed. / frpc 配置检查失败。"
        exit 65
    fi

    if [ "${FRPC_NETNS_WATCHDOG:-0}" -gt 0 ]; then
        if watchdog_applies; then
            run_with_watchdog "$FRPC_NETNS_WATCHDOG"
        fi
        log "watchdog not used in network mode ${FRPC_NETWORK_MODE:-?} / 当前网络模式不使用看门狗"
    fi
    exec "$FRPC_BIN" -c "$FRPC_CONFIG"
}

if [ "${PUPPY_FRPC_ENTRYPOINT_LIB:-0}" != "1" ]; then
    main "$@"
fi
