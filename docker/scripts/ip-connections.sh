#!/bin/bash
# IP connections / IP 直连
#
# Phone players (and anyone without Steam invites) join by typing the server IP. The game reads
# that switch from <ipConnectionsEnabled> inside <clientOptions> of
# ~/.config/StardewValley/startup_preferences (see docs/hostguard/spec-errata.md item 7;
# docker/config/startup_preferences ships it as true). This script keeps it in line with
# ALLOW_IP_CONNECTIONS (default true; false turns IP joining off).
# 手机玩家只能输入 IP 加入。游戏从 startup_preferences 的 <clientOptions> 里的
# <ipConnectionsEnabled> 读取这个开关（见 spec-errata.md 第 7 条）。本脚本让它和
# ALLOW_IP_CONNECTIONS 保持一致（默认 true；设 false 则关闭 IP 直连）。
#
# Safety rules / 安全规则：
#   * File missing -> nothing is done (the entrypoint copies the template before the first
#     start; this runs again before every start). 文件不存在就什么都不做。
#   * Only the text of that one element is changed. If the element is missing, appears more
#     than once, or the result would differ anywhere else, the file is left untouched.
#     只改这一个元素的值；元素不存在、出现多次、或改完后别处有变化，都不改文件。
#   * The edit is made on a copy, checked, the old file is kept as startup_preferences.bak,
#     then the copy is renamed over the original (atomic on the same file system).
#     先改副本、检查，旧文件留成 .bak，再用 rename 替换。
#
# Run:    ip-connections.sh [startup_preferences file] [quiet]   (always exits 0)
# Source: defines ip_connections_wanted, ensure_ip_connections, ip_connections_apply.
#
# ensure_ip_connections <file> <true|false> prints one word:
#   same        already the wanted value                       (return 0)
#   changed     value rewritten, backup kept in <file>.bak       (return 0)
#   missing     file does not exist                              (return 1)
#   no-element  no <ipConnectionsEnabled> element                (return 1)
#   multiple    more than one element                            (return 1)
#   error       could not rewrite safely; file left as it was    (return 1)

IPC_DEFAULT_PREFS="/home/steam/.config/StardewValley/startup_preferences"

ipc_log() { echo -e "\033[0;36m[IP-Connections]\033[0m $1"; }

# ip_connections_wanted: prints true or false from ALLOW_IP_CONNECTIONS (empty -> true)
ip_connections_wanted() {
    case "$(printf '%s' "${ALLOW_IP_CONNECTIONS:-}" | tr '[:upper:]' '[:lower:]' | tr -d '[:space:]')" in
        ''|1|true|yes|on) echo "true" ;;
        0|false|no|off) echo "false" ;;
        *)
            ipc_log "⚠ ALLOW_IP_CONNECTIONS=${ALLOW_IP_CONNECTIONS} 无法识别，按 true 处理 / unrecognised value, using true" >&2
            echo "true"
            ;;
    esac
}

# _ipc_normalise <file>: the file with every ipConnectionsEnabled element replaced by a fixed
# token, so two versions can be compared everywhere else.
_ipc_normalise() {
    perl -0pe 's#<ipConnectionsEnabled>[^<]*</ipConnectionsEnabled>#<IPC/>#g; s#<ipConnectionsEnabled\s*/>#<IPC/>#g' "$1"
}

ensure_ip_connections() {
    local file="$1" want="$2"
    [ "$want" = "false" ] || want="true"

    if [ ! -f "$file" ]; then
        echo "missing"
        return 1
    fi
    if ! command -v perl >/dev/null 2>&1; then
        echo "error"
        return 1
    fi

    local count
    count=$(grep -o '<ipConnectionsEnabled>[^<]*</ipConnectionsEnabled>\|<ipConnectionsEnabled[[:space:]]*/>' "$file" 2>/dev/null | wc -l | tr -d '[:space:]')
    if [ "$count" = "0" ]; then
        echo "no-element"
        return 1
    fi
    if [ "$count" != "1" ]; then
        echo "multiple"
        return 1
    fi

    local current
    current=$(grep -o '<ipConnectionsEnabled>[^<]*</ipConnectionsEnabled>' "$file" 2>/dev/null | head -n 1 \
        | sed 's#<[^>]*>##g' | tr -d '[:space:]' | tr '[:upper:]' '[:lower:]')
    if [ "$current" = "$want" ]; then
        echo "same"
        return 0
    fi

    local tmp="$file.puppy-tmp.$$"
    if ! cp -p "$file" "$tmp" 2>/dev/null; then
        rm -f "$tmp" 2>/dev/null
        echo "error"
        return 1
    fi
    if ! WANT="$want" perl -0pi -e '
            s#<ipConnectionsEnabled>[^<]*</ipConnectionsEnabled>#<ipConnectionsEnabled>$ENV{WANT}</ipConnectionsEnabled>#;
            s#<ipConnectionsEnabled\s*/>#<ipConnectionsEnabled>$ENV{WANT}</ipConnectionsEnabled>#;
        ' "$tmp" 2>/dev/null; then
        rm -f "$tmp" 2>/dev/null
        echo "error"
        return 1
    fi

    # Checks: exactly one element with the wanted value, nothing else changed, root closed.
    local ok=true
    [ "$(grep -o "<ipConnectionsEnabled>$want</ipConnectionsEnabled>" "$tmp" | wc -l | tr -d '[:space:]')" = "1" ] || ok=false
    if [ "$ok" = "true" ] && [ "$(_ipc_normalise "$file" | cksum)" != "$(_ipc_normalise "$tmp" | cksum)" ]; then
        ok=false
    fi
    if [ "$ok" = "true" ] && grep -q '<StartupPreferences' "$file" && ! grep -q '</StartupPreferences>' "$tmp"; then
        ok=false
    fi
    if [ "$ok" != "true" ]; then
        rm -f "$tmp" 2>/dev/null
        echo "error"
        return 1
    fi

    if ! cp -p "$file" "$file.bak" 2>/dev/null; then
        rm -f "$tmp" 2>/dev/null
        echo "error"
        return 1
    fi
    if ! mv -f "$tmp" "$file" 2>/dev/null; then
        rm -f "$tmp" 2>/dev/null
        echo "error"
        return 1
    fi
    echo "changed"
    return 0
}

# ip_connections_apply <file> [quiet]: apply ALLOW_IP_CONNECTIONS and log the result.
# With "quiet", an unchanged file is not logged. Always returns 0.
ip_connections_apply() {
    local file="${1:-$IPC_DEFAULT_PREFS}" quiet="${2:-}"
    local want result
    want=$(ip_connections_wanted)
    result=$(ensure_ip_connections "$file" "$want")
    case "$result" in
        same)
            [ "$quiet" = "quiet" ] || ipc_log "✓ IP 直连（手机玩家可加入）= $want（已是该值）/ IP connections already $want" ;;
        changed)
            ipc_log "✓ 已把 IP 直连设为 $want，原文件备份为 $(basename "$file").bak / IP connections set to $want (backup: .bak)"
            [ "$want" = "false" ] && ipc_log "  ⚠ 手机玩家只能用 IP 加入，关闭后手机玩家无法连接 / phone players can only join by IP" ;;
        missing)
            [ "$quiet" = "quiet" ] || ipc_log "找不到 $file（游戏第一次启动后才有），下次启动前再检查 / not there yet, checked again before the next start" ;;
        no-element)
            ipc_log "⚠ $file 里没有 <ipConnectionsEnabled>，未修改。请在游戏的联机设置里确认 IP 直连是否打开"
            ipc_log "  ⚠ no <ipConnectionsEnabled> element; file left unchanged" ;;
        multiple)
            ipc_log "⚠ $file 里有多个 <ipConnectionsEnabled>，不确定该改哪个，未修改 / several elements found, file left unchanged" ;;
        *)
            ipc_log "⚠ 无法安全地修改 $file 里的 IP 直连设置，文件保持原样 / could not update safely, file left unchanged" ;;
    esac
    return 0
}

if [ "${BASH_SOURCE[0]}" = "$0" ]; then
    ip_connections_apply "${1:-$IPC_DEFAULT_PREFS}" "${2:-}"
    exit 0
fi
