#!/bin/bash
# =============================================================================
# Install / update the frps relay on a VPS (relay-frp profile, VPS side)
# 在 VPS 上安装或更新 frps 中继（relay-frp 部署形态的 VPS 端）
#
# Run on the VPS as root, from a copy of the relay/vps/ folder:
# 在 VPS 上用 root 运行（先把 relay/vps/ 整个文件夹复制到 VPS）：
#
#   sudo ./install-vps.sh                 # first install / 第一次安装
#   sudo ./install-vps.sh                 # again: keeps the token / 再次运行：保留原令牌
#   sudo ./install-vps.sh --rotate-token  # new token / 换新令牌
#
# What it does (idempotent; running it twice changes nothing new):
# 做什么（幂等，重复运行不会多做事）：
#   1. checks Docker + Compose (installs them with --install-docker on apt systems)
#   2. copies docker-compose.vps.yml and frps.toml.tpl to the install dir
#   3. generates a strong random token ONCE (openssl rand, else /dev/urandom),
#      stored in <dir>/frp_token with mode 600. It is NOT printed unless you
#      pass --show-token.
#   4. opens 24642/udp and the control port in ufw or firewalld if one of them
#      is active (never turns a firewall on by itself), and records exactly what
#      it added so uninstall-vps.sh can remove it
#   5. starts frps with docker compose
#   1. 检查 Docker 和 Compose（apt 系统可加 --install-docker 自动安装）
#   2. 把 docker-compose.vps.yml 和 frps.toml.tpl 复制到安装目录
#   3. 只在第一次生成高强度随机令牌，存到 <目录>/frp_token（权限 600），
#      默认不打印；加 --show-token 才显示
#   4. 如果 ufw 或 firewalld 正在运行，放行 24642/udp 和控制端口（不会自己打开防火墙），
#      并记下加了哪些规则，卸载时按记录删除
#   5. 用 docker compose 启动 frps
#
# Options / 选项:
#   --dir DIR           install dir, default /opt/puppy-relay / 安装目录
#   --bind-port PORT    frps control port (TCP), default 7000 / 控制端口
#   --ipv6              listen on "::" (IPv6 + IPv4) / 同时监听 IPv6
#   --ipv4-only         listen on "0.0.0.0" (default) / 只监听 IPv4（默认）
#   --allow-from CIDR   only this source may reach the control port / 控制端口只允许这个来源
#   --rotate-token      replace the token (the game host must get the new one)
#   --show-token        print the token at the end / 最后打印令牌
#   --install-docker    install docker.io + compose plugin with apt if missing
#   --no-firewall       do not touch ufw / firewalld / 不改防火墙
#   --no-start          do not start the container / 不启动容器
#   -h, --help
# =============================================================================

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
GAME_PORT=24642

INSTALL_DIR="/opt/puppy-relay"
OPT_BIND_PORT=""
OPT_BIND_ADDR=""
ALLOW_FROM=""
ROTATE_TOKEN=false
SHOW_TOKEN=false
INSTALL_DOCKER=false
DO_FIREWALL=true
DO_START=true

info() { echo "[install-vps] $*"; }
warn() { echo "[install-vps] 警告 / WARNING: $*" >&2; }
die()  { echo "[install-vps] 错误 / ERROR: $*" >&2; exit 1; }

usage() { sed -n '2,44p' "$0"; }

while [ $# -gt 0 ]; do
    case "$1" in
        --dir) [ $# -ge 2 ] || die "--dir 需要参数"; INSTALL_DIR="$2"; shift 2 ;;
        --bind-port) [ $# -ge 2 ] || die "--bind-port 需要参数"; OPT_BIND_PORT="$2"; shift 2 ;;
        --ipv6) OPT_BIND_ADDR="::"; shift ;;
        --ipv4-only) OPT_BIND_ADDR="0.0.0.0"; shift ;;
        --allow-from) [ $# -ge 2 ] || die "--allow-from 需要参数"; ALLOW_FROM="$2"; shift 2 ;;
        --rotate-token) ROTATE_TOKEN=true; shift ;;
        --show-token) SHOW_TOKEN=true; shift ;;
        --install-docker) INSTALL_DOCKER=true; shift ;;
        --no-firewall) DO_FIREWALL=false; shift ;;
        --no-start) DO_START=false; shift ;;
        -h|--help) usage; exit 0 ;;
        *) die "未知选项 / unknown option: $1（用 --help 查看）" ;;
    esac
done

# ---------------------------------------------------------------------------
# Checks / 检查
# ---------------------------------------------------------------------------

valid_port() {
    [[ "$1" =~ ^[0-9]{1,5}$ ]] && [ "$1" -ge 1 ] && [ "$1" -le 65535 ]
}

# IPv4 or IPv6 address, optional /prefix. Loose check: only safe characters.
valid_cidr() {
    [[ "$1" =~ ^[0-9A-Fa-f:.]+(/[0-9]{1,3})?$ ]] && [[ "$1" == *[.:]* ]]
}

if [ "$(id -u)" -ne 0 ]; then
    if $DO_FIREWALL || $DO_START; then
        die "请用 root 运行（sudo）/ run as root. (--no-firewall --no-start 时可以不用 root)"
    fi
fi

[ -f "$SCRIPT_DIR/docker-compose.vps.yml" ] || die "找不到 $SCRIPT_DIR/docker-compose.vps.yml，请复制整个 relay/vps 文件夹"
[ -f "$SCRIPT_DIR/frps.toml.tpl" ] || die "找不到 $SCRIPT_DIR/frps.toml.tpl，请复制整个 relay/vps 文件夹"

if [ -n "$ALLOW_FROM" ] && ! valid_cidr "$ALLOW_FROM"; then
    die "--allow-from 格式不对（例：203.0.113.7 或 203.0.113.0/24）"
fi

# Previous values from <dir>/.env, so a second run keeps them.
# 读取上次安装的 .env，重复运行时沿用原来的值。
read_env_value() {
    local key="$1" file="$INSTALL_DIR/.env"
    [ -f "$file" ] || return 0
    sed -n "s/^${key}=\"\{0,1\}\([^\"]*\)\"\{0,1\}\$/\1/p" "$file" | tail -n 1
}

BIND_PORT="${OPT_BIND_PORT:-$(read_env_value FRPS_BIND_PORT)}"
BIND_PORT="${BIND_PORT:-7000}"
BIND_ADDR="${OPT_BIND_ADDR:-$(read_env_value FRPS_BIND_ADDR)}"
BIND_ADDR="${BIND_ADDR:-0.0.0.0}"

valid_port "$BIND_PORT" || die "--bind-port 必须是 1-65535 / must be 1-65535"
[ "$BIND_PORT" != "$GAME_PORT" ] || die "控制端口不能是 $GAME_PORT（游戏端口）/ control port must not be $GAME_PORT"
case "$BIND_ADDR" in
    0.0.0.0|::) ;;
    *) die "FRPS_BIND_ADDR 只支持 0.0.0.0 或 :: / only 0.0.0.0 or :: supported" ;;
esac

# ---------------------------------------------------------------------------
# Docker / Docker 检查与安装
# ---------------------------------------------------------------------------

ensure_docker() {
    if command -v docker >/dev/null 2>&1 && docker compose version >/dev/null 2>&1; then
        return 0
    fi
    if ! $INSTALL_DOCKER; then
        die "没有找到 Docker 或 docker compose 插件。可以加 --install-docker（apt 系统），或按 https://docs.docker.com/engine/install/ 安装后再运行。/ Docker or the compose plugin is missing."
    fi
    command -v apt-get >/dev/null 2>&1 || die "--install-docker 只支持 apt 系统（Debian/Ubuntu）。其他系统请按 https://docs.docker.com/engine/install/ 安装。"
    info "安装 Docker（apt）/ installing Docker with apt ..."
    apt-get update
    DEBIAN_FRONTEND=noninteractive apt-get install -y docker.io
    if ! docker compose version >/dev/null 2>&1; then
        DEBIAN_FRONTEND=noninteractive apt-get install -y docker-compose-v2 \
            || DEBIAN_FRONTEND=noninteractive apt-get install -y docker-compose-plugin \
            || die "装不上 docker compose 插件，请按 https://docs.docker.com/engine/install/ 安装官方版本。"
    fi
    if command -v systemctl >/dev/null 2>&1; then
        systemctl enable --now docker || warn "systemctl enable docker 失败，请手动启动 Docker"
    fi
    docker compose version >/dev/null 2>&1 || die "docker compose 仍不可用 / still not available"
}

# ---------------------------------------------------------------------------
# Token / 令牌
# ---------------------------------------------------------------------------

# 32 random bytes as 64 hex characters. Never printed here.
# 32 字节随机数，输出 64 个十六进制字符。
gen_token() {
    local t=""
    if command -v openssl >/dev/null 2>&1; then
        t=$(openssl rand -hex 32 2>/dev/null || true)
    fi
    if ! [[ "$t" =~ ^[0-9a-f]{64}$ ]]; then
        t=$(head -c 32 /dev/urandom | od -An -tx1 | tr -d ' \n')
    fi
    [[ "$t" =~ ^[0-9a-f]{64}$ ]] || return 1
    printf '%s' "$t"
}

write_token() {
    local file="$INSTALL_DIR/frp_token" tmp token
    token=$(gen_token) || die "生成令牌失败 / token generation failed"
    tmp=$(umask 077 && mktemp "$INSTALL_DIR/.frp_token.XXXXXX")
    printf '%s\n' "$token" > "$tmp"
    chmod 600 "$tmp"
    mv -f "$tmp" "$file"
}

token_ok() {
    local file="$INSTALL_DIR/frp_token" len
    [ -f "$file" ] || return 1
    len=$(tr -d ' \t\r\n' < "$file" | wc -c | tr -d ' ')
    [ "$len" -ge 16 ]
}

# ---------------------------------------------------------------------------
# Firewall / 防火墙
# ---------------------------------------------------------------------------

STATE_FILE=""

record() {
    # One line per rule we added: "<tool>|<rule>". Only rules not already in
    # the file are added. 每条我们加的规则记一行。
    grep -qxF "$1" "$STATE_FILE" 2>/dev/null || echo "$1" >> "$STATE_FILE"
}

firewall_manual_notes() {
    warn "没有检测到正在运行的 ufw 或 firewalld，防火墙需要你自己放行："
    warn "No active ufw/firewalld found. Open these yourself:"
    warn "  ${GAME_PORT}/udp（游戏）、${BIND_PORT}/tcp（frps 控制端口）、SSH"
    warn "  例 / e.g. iptables -I INPUT -p udp --dport ${GAME_PORT} -j ACCEPT"
    warn "            iptables -I INPUT -p tcp --dport ${BIND_PORT} -j ACCEPT"
}

setup_firewall() {
    STATE_FILE="$INSTALL_DIR/install.state"
    touch "$STATE_FILE"
    chmod 600 "$STATE_FILE"

    if command -v ufw >/dev/null 2>&1 && ufw status 2>/dev/null | head -n 1 | grep -q "Status: active"; then
        info "ufw 正在运行，添加规则 / ufw active, adding rules"
        ufw allow "${GAME_PORT}/udp" >/dev/null
        record "ufw|allow ${GAME_PORT}/udp"
        if [ -n "$ALLOW_FROM" ]; then
            ufw allow from "$ALLOW_FROM" to any port "$BIND_PORT" proto tcp >/dev/null
            record "ufw|allow from ${ALLOW_FROM} to any port ${BIND_PORT} proto tcp"
        else
            ufw allow "${BIND_PORT}/tcp" >/dev/null
            record "ufw|allow ${BIND_PORT}/tcp"
        fi
        return 0
    fi

    if command -v firewall-cmd >/dev/null 2>&1 && firewall-cmd --state >/dev/null 2>&1; then
        info "firewalld 正在运行，添加规则 / firewalld running, adding rules"
        firewall-cmd --permanent --add-port="${GAME_PORT}/udp" >/dev/null
        record "firewalld|port|${GAME_PORT}/udp"
        if [ -n "$ALLOW_FROM" ]; then
            local fam="ipv4"
            [[ "$ALLOW_FROM" == *:* ]] && fam="ipv6"
            local rule="rule family=\"${fam}\" source address=\"${ALLOW_FROM}\" port port=\"${BIND_PORT}\" protocol=\"tcp\" accept"
            firewall-cmd --permanent --add-rich-rule="$rule" >/dev/null
            record "firewalld|rich|${rule}"
        else
            firewall-cmd --permanent --add-port="${BIND_PORT}/tcp" >/dev/null
            record "firewalld|port|${BIND_PORT}/tcp"
        fi
        firewall-cmd --reload >/dev/null
        return 0
    fi

    firewall_manual_notes
}

# ---------------------------------------------------------------------------
# Main / 主流程
# ---------------------------------------------------------------------------

if $DO_START; then
    ensure_docker
fi

mkdir -p "$INSTALL_DIR"
chmod 700 "$INSTALL_DIR"

if [ "$SCRIPT_DIR" != "$(cd "$INSTALL_DIR" && pwd)" ]; then
    install -m 644 "$SCRIPT_DIR/docker-compose.vps.yml" "$INSTALL_DIR/docker-compose.vps.yml"
    install -m 644 "$SCRIPT_DIR/frps.toml.tpl" "$INSTALL_DIR/frps.toml.tpl"
    install -m 755 "$SCRIPT_DIR/uninstall-vps.sh" "$INSTALL_DIR/uninstall-vps.sh" 2>/dev/null || true
fi

TOKEN_CHANGED=false
if $ROTATE_TOKEN || ! token_ok; then
    write_token
    TOKEN_CHANGED=true
    info "已生成新令牌（不显示）：$INSTALL_DIR/frp_token / new token generated (not shown)"
else
    chmod 600 "$INSTALL_DIR/frp_token"
    info "保留已有令牌 / keeping the existing token: $INSTALL_DIR/frp_token"
fi
# frps runs as root in the container with no capabilities: it can read the 600-mode token only
# when the file is root's own. frps 在容器里是没有任何 capability 的 root，令牌文件必须归 root 才读得到。
if [ "$(id -u)" -eq 0 ]; then
    chown -h 0:0 "$INSTALL_DIR/frp_token"
fi

env_tmp=$(umask 077 && mktemp "$INSTALL_DIR/.env.XXXXXX")
cat > "$env_tmp" <<EOF
# Written by install-vps.sh. Re-run the script to change these values.
# 由 install-vps.sh 生成；要改请重新运行脚本。
FRPS_BIND_ADDR="${BIND_ADDR}"
FRPS_BIND_PORT=${BIND_PORT}
EOF
chmod 600 "$env_tmp"
mv -f "$env_tmp" "$INSTALL_DIR/.env"

if $DO_FIREWALL; then
    setup_firewall
else
    info "跳过防火墙（--no-firewall）/ firewall skipped"
fi

if $DO_START; then
    info "启动 frps / starting frps ..."
    (cd "$INSTALL_DIR" && docker compose -f docker-compose.vps.yml --env-file .env up -d)
    if $TOKEN_CHANGED; then
        # A running frps keeps the old token until it is recreated.
        (cd "$INSTALL_DIR" && docker compose -f docker-compose.vps.yml --env-file .env up -d --force-recreate frps)
    fi
else
    info "跳过启动（--no-start）/ start skipped"
fi

echo
info "完成 / done."
info "控制端口 / control port: ${BIND_PORT}/tcp，游戏端口 / game port: ${GAME_PORT}/udp，监听 / listen: ${BIND_ADDR}"
info "别忘了云厂商的安全组也要放行 ${GAME_PORT}/udp 和 ${BIND_PORT}/tcp。"
info "Also open ${GAME_PORT}/udp and ${BIND_PORT}/tcp in the cloud provider's security group."
info ""
info "下一步（在游戏主机上，项目根目录）/ next, on the game host:"
info "  1) 把令牌复制过去（不经过屏幕）/ copy the token without showing it:"
info "     ssh root@<VPS> cat ${INSTALL_DIR}/frp_token | ./docker/relay/set-token.sh"
info "  2) .env 里设置 / set in .env:  FRP_SERVER_ADDR=<VPS 公网 IP 或域名>  FRP_SERVER_PORT=${BIND_PORT}"
info "  3) docker compose -f docker-compose.yml -f docker-compose.relay.yml --profile relay-frp up -d"
if $TOKEN_CHANGED && [ -f "$INSTALL_DIR/.installed" ]; then
    warn "令牌已更换，游戏主机上的旧令牌已失效，请重新执行第 1 步并重启 frpc。"
    warn "The token changed; repeat step 1 on the game host and restart frpc."
fi
touch "$INSTALL_DIR/.installed"

if $SHOW_TOKEN; then
    echo
    info "令牌（--show-token）/ token: 请不要贴到聊天群或截图里"
    cat "$INSTALL_DIR/frp_token"
fi
