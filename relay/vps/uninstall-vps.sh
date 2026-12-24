#!/bin/bash
# =============================================================================
# Uninstall the frps relay from a VPS (relay-frp profile, VPS side)
# 从 VPS 上卸载 frps 中继
#
#   sudo ./uninstall-vps.sh            # stop frps, remove the firewall rules
#                                      # install-vps.sh added; keep the files
#   sudo ./uninstall-vps.sh --purge    # also delete the install dir (token too)
#
#   停止 frps，删除 install-vps.sh 当初加的防火墙规则（只删它记录过的）；
#   默认保留文件和令牌，加 --purge 连安装目录（含令牌）一起删除。
#   Docker itself is not removed. 不会卸载 Docker 本身。
#
# Options / 选项:
#   --dir DIR       install dir, default /opt/puppy-relay
#   --purge         delete the install dir / 删除安装目录
#   --no-firewall   keep the firewall rules / 不动防火墙
#   --no-stop       do not run docker compose down / 不停止容器
# Safe to run more than once. 可以重复运行。
# =============================================================================

set -euo pipefail

INSTALL_DIR="/opt/puppy-relay"
PURGE=false
DO_FIREWALL=true
DO_STOP=true

info() { echo "[uninstall-vps] $*"; }
warn() { echo "[uninstall-vps] 警告 / WARNING: $*" >&2; }
die()  { echo "[uninstall-vps] 错误 / ERROR: $*" >&2; exit 1; }

while [ $# -gt 0 ]; do
    case "$1" in
        --dir) [ $# -ge 2 ] || die "--dir 需要参数"; INSTALL_DIR="$2"; shift 2 ;;
        --purge) PURGE=true; shift ;;
        --no-firewall) DO_FIREWALL=false; shift ;;
        --no-stop) DO_STOP=false; shift ;;
        -h|--help) sed -n '2,20p' "$0"; exit 0 ;;
        *) die "未知选项 / unknown option: $1" ;;
    esac
done

if [ "$(id -u)" -ne 0 ] && { $DO_FIREWALL || $DO_STOP; }; then
    die "请用 root 运行（sudo）/ run as root"
fi

# Refuse obviously dangerous directories for --purge.
# --purge 时拒绝明显危险的目录。
case "$INSTALL_DIR" in
    ""|/|/root|/home|/etc|/usr|/var|/opt|/bin|/boot|/lib|/srv|/tmp) die "拒绝处理目录 / refusing dir: '$INSTALL_DIR'" ;;
esac

if [ ! -d "$INSTALL_DIR" ]; then
    info "安装目录不存在，没有要卸载的 / nothing installed at $INSTALL_DIR"
    exit 0
fi

if $DO_STOP; then
    if [ -f "$INSTALL_DIR/docker-compose.vps.yml" ] && command -v docker >/dev/null 2>&1; then
        info "停止 frps / stopping frps ..."
        (cd "$INSTALL_DIR" && docker compose -f docker-compose.vps.yml --env-file .env down) \
            || warn "docker compose down 失败，请手动检查 / failed, check by hand: docker ps"
    else
        warn "没有 docker 或 compose 文件，跳过停止 / docker or compose file missing, skipped"
    fi
fi

STATE_FILE="$INSTALL_DIR/install.state"
if $DO_FIREWALL && [ -f "$STATE_FILE" ]; then
    reload_firewalld=false
    while IFS= read -r line; do
        [ -n "$line" ] || continue
        tool="${line%%|*}"
        rest="${line#*|}"
        case "$tool" in
            ufw)
                # shellcheck disable=SC2086  # rule words were written by install-vps.sh
                if command -v ufw >/dev/null 2>&1 && ufw delete $rest >/dev/null 2>&1; then
                    info "已删除 ufw 规则 / removed: $rest"
                else
                    warn "删除 ufw 规则失败（可能已不存在）/ could not remove: $rest"
                fi ;;
            firewalld)
                kind="${rest%%|*}"
                value="${rest#*|}"
                if ! command -v firewall-cmd >/dev/null 2>&1; then
                    warn "没有 firewall-cmd，跳过 / skipped: $value"
                    continue
                fi
                if [ "$kind" = "port" ]; then
                    firewall-cmd --permanent --remove-port="$value" >/dev/null 2>&1 \
                        && info "已删除 firewalld 端口 / removed: $value" \
                        || warn "删除失败（可能已不存在）/ could not remove: $value"
                else
                    firewall-cmd --permanent --remove-rich-rule="$value" >/dev/null 2>&1 \
                        && info "已删除 firewalld 规则 / removed rich rule" \
                        || warn "删除失败（可能已不存在）/ could not remove rich rule"
                fi
                reload_firewalld=true ;;
            *) warn "不认识的记录，跳过 / unknown record skipped" ;;
        esac
    done < "$STATE_FILE"
    if $reload_firewalld; then
        firewall-cmd --reload >/dev/null 2>&1 || warn "firewall-cmd --reload 失败"
    fi
    : > "$STATE_FILE"
elif $DO_FIREWALL; then
    info "没有防火墙记录，跳过 / no firewall records"
fi

info "云厂商安全组里的规则需要你自己删除 / remove the cloud security-group rules yourself."

if $PURGE; then
    abs_dir=$(cd "$INSTALL_DIR" && pwd -P)
    case "$abs_dir" in
        /|/root|/home|/etc|/usr|/var|/opt|/bin|/boot|/lib|/srv|/tmp) die "拒绝删除 / refusing to delete: $abs_dir" ;;
    esac
    if [ ! -f "$abs_dir/.installed" ] && [ ! -f "$abs_dir/docker-compose.vps.yml" ]; then
        die "$abs_dir 不像 install-vps.sh 的安装目录，不删除 / does not look like an install dir"
    fi
    rm -rf -- "$abs_dir"
    info "已删除 $INSTALL_DIR（包括令牌）/ removed, token included"
else
    info "文件保留在 $INSTALL_DIR（令牌也在），彻底删除请加 --purge"
fi
