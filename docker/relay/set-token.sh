#!/bin/bash
# =============================================================================
# Write the frp relay token on the game host (relay-frp profile)
# 在游戏主机上写入 frp 中继令牌（relay-frp 部署形态）
#
# Usage / 用法（在项目根目录执行）:
#   ./docker/relay/set-token.sh                # type or paste the token, then Enter
#   ssh root@VPS cat /opt/puppy-relay/frp_token | ./docker/relay/set-token.sh
#
# The token is read from standard input (no echo on a terminal) and written to
# ${FRP_TOKEN_FILE:-./data/relay/frp_token} with mode 644, inside a folder with
# mode 700: frpc (root in its container, with no capabilities) can read it, other
# users on the host cannot get into the folder. It is never printed and never
# passed on a command line (command lines are visible in "ps").
# 令牌从标准输入读取（终端里不回显），写到上面的文件：文件权限 644，所在目录权限 700。
# 这样 frpc（容器里没有任何 capability 的 root）能读到，宿主机上的其他用户进不了这个目录。
# 令牌不会被打印，也不放在命令行参数里（命令行参数别人用 ps 能看到）。
# =============================================================================

set -euo pipefail

TOKEN_FILE="${FRP_TOKEN_FILE:-./data/relay/frp_token}"

say() { echo "[set-token] $*"; }
die() { echo "[set-token] 错误 / ERROR: $*" >&2; exit 1; }

case "${1:-}" in
    -h|--help)
        sed -n '2,15p' "$0"
        exit 0 ;;
    "") ;;
    *) die "不接受参数，令牌请从标准输入传入 / no arguments; pass the token on stdin" ;;
esac

token=""
if [ -t 0 ]; then
    printf '请粘贴 VPS 上的中继令牌后按回车（不会显示）/ Paste the relay token, then Enter: ' >&2
    IFS= read -r -s token || true
    echo >&2
else
    IFS= read -r token || true
fi

# Trim surrounding whitespace (frp trims it too).
token="${token#"${token%%[![:space:]]*}"}"
token="${token%"${token##*[![:space:]]}"}"

[ -n "$token" ] || die "没有读到令牌 / no token read"
[ "${#token}" -ge 16 ] || die "令牌太短（至少 16 个字符）/ token shorter than 16 characters"
case "$token" in
    *[[:space:]]*) die "令牌中间不能有空白 / token must not contain whitespace" ;;
esac

dir=$(dirname "$TOKEN_FILE")
mkdir -p "$dir"
chmod 700 "$dir" 2>/dev/null || true
# The file itself is readable by everyone (644), so the folder must keep everybody else out.
# 文件本身是 644，所以目录必须是 700，挡住其他用户。
dir_mode=$(stat -c %a "$dir" 2>/dev/null || stat -f %Lp "$dir" 2>/dev/null || true)
[ "$dir_mode" = "700" ] || \
    die "无法把 $dir 设为权限 700（令牌文件要放在只有你能进的目录里）/ could not set $dir to mode 700"

old_umask=$(umask)
umask 077
tmp=$(mktemp "$dir/.frp_token.XXXXXX")
umask "$old_umask"
printf '%s\n' "$token" > "$tmp"
chmod 644 "$tmp"
mv -f "$tmp" "$TOKEN_FILE"
token=""

say "已写入 ${TOKEN_FILE}（文件权限 644，目录权限 700，长度已检查，内容不显示）"
say "Written to $TOKEN_FILE (file mode 644 in a mode-700 folder; content not shown)"
say "改了令牌后重启 frpc / restart frpc after a change:"
say "  docker compose -f docker-compose.yml -f docker-compose.relay.yml --profile relay-frp up -d --force-recreate frpc"
