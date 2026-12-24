#!/bin/bash
# HostGuard setup and mod-stack switching - runs once per container start, after mods are
# installed and before the game starts.
# HostGuard 安装与模组组合切换：每次容器启动、装完模组后、游戏启动前执行一次。
#
# The "mod stack" is which of these is active:
#   hostguard       Mods/HostGuard (needs HostGuard.dll)
#   serverautoload  Mods/ServerAutoLoad (parked as Mods/.ServerAutoLoad.disabled while HostGuard
#                   loads the save itself; SMAPI ignores folders starting with a dot)
#   aosfestivals    Always On Server's festivalsOn (set to false while HostGuard runs festivals)
#   autohidehost    Mods/AutoHideHost (parked as Mods/.AutoHideHost.disabled automatically
#                   while HostGuard is active to avoid DialogueBox/warp/ReadyCheck conflicts,
#                   and restored when HostGuard is off; set DISABLE_AUTOHIDEHOST=false to keep
#                   it running alongside HostGuard, or true to always park it)
# “模组组合”指上面四项各自是开还是关。
#
# Switches / 开关（环境变量；HOSTGUARD_AUTOLOAD / HOSTGUARD_FESTIVALS 留空时按
# Mods/HostGuard/config.json，和模组自己的判断方式一样）：
#   HOSTGUARD_ENABLED=false        park HostGuard, bring the old stack back (default true)
#   HOSTGUARD_VERSION_BLOCKED=true set by the entrypoint when game-version-check.sh found a
#                                  version mismatch: same as HOSTGUARD_ENABLED=false this time
#   HOSTGUARD_AUTOLOAD / HOSTGUARD_FESTIVALS   as in batch 1
#   DISABLE_AUTOHIDEHOST           empty (default): park AutoHideHost while HostGuard is active
#                                  and restore it when HostGuard is off; true = always park;
#                                  false = keep AutoHideHost active alongside HostGuard
#   MODSTACK_BACKUP=false          do not back up the saves before a stack change (default true)
#   MODSTACK_BACKUP_KEEP=10        how many of those backups to keep
#
# Save migration / 换模组组合时的存档保护：
#   Before ANY change of the stack, the whole Saves folder is archived to
#   backups/modstack/saves-<time>.tar.gz and the archive is checked with `tar -tzf`.
#   If that backup fails, the stack is NOT changed (when the current stack is unsafe - e.g.
#   HostGuard and ServerAutoLoad would both load the save - the old stack without HostGuard
#   is used instead). Every change is written to logs/modstack-history.log.
#   Nothing is deleted: parked mods stay in Mods/.<name>.disabled, so switching back is only a
#   matter of changing the switches; restoring a save backup:
#   ./update.sh restore-saves <file>  (docker/scripts/game-snapshot.sh restore-saves).
#   每次切换前先把整个 Saves 打包到 backups/modstack/ 并检查；备份失败就不切换。
#   停用的模组只是改名放在 Mods/.<名字>.disabled，改回开关即可切回去。
#
# Default files / 默认文件：config.json is copied only when missing. rules.json / messages.json
#    are copied when missing; a copy the user never edited (tracked by .<name>.shipped-sha256)
#    is replaced by a newer default with the old file kept as <name>.bak; an edited copy is
#    never overwritten (the newer default goes next to it as <name>.new). See hg_copy_data_file.
#    config.json 只在缺失时复制；rules.json / messages.json 缺失时复制，用户没改过的副本遇到
#    新版本会被替换（旧文件留 .bak），用户改过的绝不覆盖（新版本放 .new 旁边）。
#
# This file is sourced by entrypoint.sh: no `exit`, no `set -e`. Exports HOSTGUARD_ACTIVE.
# Paths can be overridden for tests: PREINSTALLED_MODS_DIR, GAME_MODS_DIR, HG_SAVES_DIR,
# MODSTACK_BACKUP_DIR, MODSTACK_HISTORY.

PREINSTALLED_MODS_DIR="${PREINSTALLED_MODS_DIR:-/home/steam/preinstalled-mods}"
GAME_MODS_DIR="${GAME_MODS_DIR:-/home/steam/stardewvalley/Mods}"
HG_SAVES_DIR="${HG_SAVES_DIR:-/home/steam/.config/StardewValley/Saves}"
MODSTACK_BACKUP_DIR="${MODSTACK_BACKUP_DIR:-/home/steam/.local/share/puppy-stardew/backups/modstack}"
MODSTACK_HISTORY="${MODSTACK_HISTORY:-/home/steam/.local/share/puppy-stardew/logs/modstack-history.log}"

hg_log() { echo -e "\033[0;36m[HostGuard-Setup]\033[0m $1"; }

HG_SRC="$PREINSTALLED_MODS_DIR/HostGuard"
HG_DST="$GAME_MODS_DIR/HostGuard"
HG_PARKED="$GAME_MODS_DIR/.HostGuard.disabled"
HG_NODLL="$GAME_MODS_DIR/.HostGuard.no-dll"
SAL="$GAME_MODS_DIR/ServerAutoLoad"
SAL_OFF="$GAME_MODS_DIR/.ServerAutoLoad.disabled"
AHH="$GAME_MODS_DIR/AutoHideHost"
AHH_OFF="$GAME_MODS_DIR/.AutoHideHost.disabled"
AOS_CFG="$GAME_MODS_DIR/AlwaysOnServer/config.json"
AOS_MARKER="$GAME_MODS_DIR/AlwaysOnServer/.festivals-off-by-hostguard"

HOSTGUARD_ACTIVE=false
HG_HAVE_NODE=false
command -v node >/dev/null 2>&1 && HG_HAVE_NODE=true

# hg_bool <value> <default true|false>: prints true or false
hg_bool() {
    case "$(printf '%s' "${1:-}" | tr '[:upper:]' '[:lower:]' | tr -d '[:space:]')" in
        1|true|yes|on) echo "true" ;;
        0|false|no|off) echo "false" ;;
        *) echo "${2:-false}" ;;
    esac
}

# The HostGuard config.json that counts: the active one, else a parked one, else the image's.
hg_config_file() {
    local f
    for f in "$HG_DST/config.json" "$HG_PARKED/config.json" "$HG_NODLL/config.json" "$HG_SRC/config.json"; do
        [ -f "$f" ] && { echo "$f"; return; }
    done
}

# hg_switch <env value> <config.json key>: returns 0 (on) or 1 (off)
hg_switch() {
    case "$(echo "${1:-}" | tr '[:upper:]' '[:lower:]' | tr -d '[:space:]')" in
        1|true|yes|on) return 0 ;;
        0|false|no|off) return 1 ;;
    esac
    local cfg
    cfg="$(hg_config_file)"
    if [ "$HG_HAVE_NODE" = "true" ] && [ -n "$cfg" ]; then
        local v
        v="$(node -e '
try {
  const cfg = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"));
  const v = cfg[process.argv[2]];
  console.log(v === false ? "false" : "true");
} catch (e) { console.log("true"); }' "$cfg" "$2" 2>/dev/null)"
        [ "$v" = "false" ] && return 1
    fi
    return 0
}

# hg_json_version <file>: integer top-level "version", empty when unknown
hg_json_version() {
    [ "$HG_HAVE_NODE" = "true" ] && [ -f "$1" ] || return 0
    node -e '
try {
  const v = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).version;
  if (Number.isInteger(v)) console.log(String(v));
} catch (e) {}' "$1" 2>/dev/null
}

# hg_aos_festivals_value: prints on / off / unknown (Always On Server's festivalsOn)
hg_aos_festivals_value() {
    if [ ! -f "$AOS_CFG" ] || [ "$HG_HAVE_NODE" != "true" ]; then
        echo "unknown"
        return
    fi
    node -e '
try {
  const cfg = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"));
  console.log(cfg.festivalsOn === false ? "off" : "on");
} catch (e) { console.log("unknown"); }' "$AOS_CFG" 2>/dev/null || echo unknown
}

set_aos_festivals() {
    # $1 = true|false; prints "changed", "same" or "error"
    node -e '
const fs = require("fs");
const [file, raw] = process.argv.slice(1);
try {
  const want = raw === "true";
  const cfg = JSON.parse(fs.readFileSync(file, "utf8"));
  if (cfg.festivalsOn !== want) {
    cfg.festivalsOn = want;
    fs.writeFileSync(file, JSON.stringify(cfg, null, 2) + "\n");
    console.log("changed");
  } else {
    console.log("same");
  }
} catch (e) { console.log("error"); }' "$AOS_CFG" "$1" 2>/dev/null || echo error
}

# hg_sha <file>: SHA-256 of a file (empty when unreadable)
hg_sha() {
    sha256sum "$1" 2>/dev/null | cut -d' ' -f1
}

# hg_copy_data_file <name>: rules.json / messages.json from the image.
#   * missing in Mods/HostGuard              -> copied
#   * the copy there is the one the image put there earlier (its SHA-256 still equals the
#     hash recorded in .<name>.shipped-sha256, so the user never edited it) and the image now
#     ships a newer one                      -> replaced; the old file is kept as <name>.bak
#   * the user edited it (or its origin is unknown) and the image ships a newer one
#                                            -> NOT touched; the new default is put next to it
#                                               as <name>.new and a notice is logged
# "Newer": when both files have an integer top-level "version", the image's must be higher;
# otherwise (e.g. messages.json has no "version") a different content counts as newer, but
# only for an unedited copy.
# 用户改过的文件绝不覆盖；只有镜像放进去、用户没改过的副本才会被新版本替换（旧文件留成 .bak）。
hg_copy_data_file() {
    local f="$1"
    local src="$HG_SRC/$f" dst="$HG_DST/$f" rec="$HG_DST/.$f.shipped-sha256"
    [ -f "$src" ] || return 0

    if [ ! -f "$dst" ]; then
        if cp "$src" "$dst"; then
            hg_sha "$src" > "$rec" 2>/dev/null
            hg_log "✓ 已复制默认 $f / default $f copied"
        else
            hg_log "⚠ 复制默认 $f 失败 / could not copy default $f"
        fi
        return 0
    fi
    cmp -s "$src" "$dst" && return 0

    local shipped mine versioned=false unedited=false
    shipped="$(hg_json_version "$src")"
    mine="$(hg_json_version "$dst")"
    if [ -n "$shipped" ] && [ -n "$mine" ]; then
        versioned=true
        # Same or older default in the image: nothing to offer.
        [ "$shipped" -gt "$mine" ] || return 0
    fi
    if [ -f "$rec" ] && [ "$(head -n 1 "$rec" 2>/dev/null)" = "$(hg_sha "$dst")" ]; then
        unedited=true
    fi

    if [ "$unedited" = "true" ]; then
        if cp -p "$dst" "$dst.bak" 2>/dev/null && cp "$src" "$dst.hg-tmp" 2>/dev/null \
            && mv -f "$dst.hg-tmp" "$dst" 2>/dev/null; then
            hg_sha "$src" > "$rec" 2>/dev/null
            rm -f "$dst.new" 2>/dev/null
            hg_log "✓ 默认 $f 已更新${shipped:+到版本 $shipped}（你没改过它；旧文件留成 $f.bak）"
            hg_log "  Default $f updated${shipped:+ to version $shipped} (it was unedited; old copy kept as $f.bak)"
        else
            rm -f "$dst.hg-tmp" 2>/dev/null
            hg_log "⚠ 更新默认 $f 失败，继续用原来的文件 / could not update the default $f; the old one stays"
        fi
        return 0
    fi

    # Edited by the user: never overwrite. Only a versioned file gets a .new + notice.
    [ "$versioned" = "true" ] || return 0
    if ! cmp -s "$src" "$dst.new" 2>/dev/null; then
        cp "$src" "$dst.new" 2>/dev/null
    fi
    hg_log "镜像里有新版默认 $f（版本 $shipped，你在用的是版本 $mine），放在 Mods/HostGuard/$f.new。"
    hg_log "  你的 $f 改过，所以没有动它。需要时对照合并（规则表可以在面板的规则表页面看）。"
    hg_log "  A newer default $f (v$shipped, yours v$mine) is in $f.new; yours was edited and is unchanged."
}

# hg_copy_defaults: config.json only when missing; rules.json / messages.json as above.
# 只在缺失时复制 config.json；rules.json / messages.json 见 hg_copy_data_file。
hg_copy_defaults() {
    if [ -f "$HG_SRC/config.json" ] && [ ! -f "$HG_DST/config.json" ]; then
        cp "$HG_SRC/config.json" "$HG_DST/config.json" 2>/dev/null \
            || hg_log "⚠ 复制默认 config.json 失败 / could not copy default config.json"
    fi
    hg_copy_data_file rules.json
    hg_copy_data_file messages.json
}

# ---- 1. Observe the stack as it is on disk ---------------------------------------
hg_dll_available() {
    [ -f "$HG_SRC/HostGuard.dll" ] || [ -f "$HG_DST/HostGuard.dll" ] || [ -f "$HG_PARKED/HostGuard.dll" ]
}

OBS_HG=off;   [ -f "$HG_DST/HostGuard.dll" ] && OBS_HG=on
OBS_SAL=none; [ -d "$SAL_OFF" ] && OBS_SAL=off; [ -d "$SAL" ] && OBS_SAL=on
OBS_AHH=none; [ -d "$AHH_OFF" ] && OBS_AHH=off; [ -d "$AHH" ] && OBS_AHH=on
OBS_FEST=none
if [ -f "$AOS_CFG" ]; then
    OBS_FEST="$(hg_aos_festivals_value)"
fi

# ---- 2. Decide the wanted stack -------------------------------------------------------
HG_WANT_REASON=""
WANT_HG=off
if ! hg_dll_available; then
    HG_WANT_REASON="nodll"
elif [ "$(hg_bool "${HOSTGUARD_VERSION_BLOCKED:-}" false)" = "true" ]; then
    HG_WANT_REASON="version"
elif [ "$(hg_bool "${HOSTGUARD_ENABLED:-}" true)" = "false" ]; then
    HG_WANT_REASON="switch"
else
    WANT_HG=on
fi

HG_AUTOLOAD_ON=false;  hg_switch "${HOSTGUARD_AUTOLOAD:-}" AutoLoad && HG_AUTOLOAD_ON=true
HG_FESTIVALS_ON=false; hg_switch "${HOSTGUARD_FESTIVALS:-}" Festivals && HG_FESTIVALS_ON=true

hg_want_sal() {   # $1 = hostguard on/off
    [ "$OBS_SAL" = "none" ] && { echo none; return; }
    if [ "$1" = "on" ] && [ "$HG_AUTOLOAD_ON" = "true" ]; then echo off; else echo on; fi
}
hg_want_fest() {  # $1 = hostguard on/off
    case "$OBS_FEST" in none|unknown) echo "$OBS_FEST"; return ;; esac
    if [ "$1" = "on" ] && [ "$HG_FESTIVALS_ON" = "true" ]; then
        echo off
    elif [ -f "$AOS_MARKER" ]; then
        echo on            # undo only what HostGuard turned off itself
    else
        echo "$OBS_FEST"   # the user's own setting stays
    fi
}
hg_want_ahh() {  # $1 = hostguard on/off
    [ "$OBS_AHH" = "none" ] && { echo none; return; }
    case "$(printf '%s' "${DISABLE_AUTOHIDEHOST:-}" | tr '[:upper:]' '[:lower:]' | tr -d '[:space:]')" in
        1|true|yes|on)  echo off; return ;;
        0|false|no|off) echo on;  return ;;
    esac
    if [ "$1" = "on" ]; then echo off; else echo on; fi
}

WANT_SAL="$(hg_want_sal "$WANT_HG")"
WANT_FEST="$(hg_want_fest "$WANT_HG")"
WANT_AHH="$(hg_want_ahh "$WANT_HG")"

hg_stack_string() {  # hg sal fest ahh
    echo "hostguard=$1 serverautoload=$2 aosfestivals=$3 autohidehost=$4"
}
OBS_STACK="$(hg_stack_string "$OBS_HG" "$OBS_SAL" "$OBS_FEST" "$OBS_AHH")"

# ---- 3. Back up the saves before a change -------------------------------------------------
# hg_modstack_backup: prints the archive path, "none" (no saves), "skipped" (switched off);
# returns 1 when the backup failed.
hg_modstack_backup() {
    if [ "$(hg_bool "${MODSTACK_BACKUP:-}" true)" = "false" ]; then
        echo "skipped"
        return 0
    fi
    if [ ! -d "$HG_SAVES_DIR" ] || [ -z "$(ls -A "$HG_SAVES_DIR" 2>/dev/null)" ]; then
        echo "none"
        return 0
    fi
    local out base n=1
    base="$MODSTACK_BACKUP_DIR/saves-$(date -u +%Y%m%d-%H%M%S)"
    out="$base.tar.gz"
    while [ -e "$out" ]; do
        n=$((n + 1))
        out="$base-$n.tar.gz"
    done
    if mkdir -p "$MODSTACK_BACKUP_DIR" 2>/dev/null \
        && tar -czf "$out" -C "$(dirname "$HG_SAVES_DIR")" "$(basename "$HG_SAVES_DIR")" 2>/dev/null \
        && tar -tzf "$out" >/dev/null 2>&1; then
        # Retention: keep the newest MODSTACK_BACKUP_KEEP archives
        local keep="${MODSTACK_BACKUP_KEEP:-10}"
        case "$keep" in ''|*[!0-9]*|0) keep=10 ;; esac
        ls -1t "$MODSTACK_BACKUP_DIR"/saves-*.tar.gz 2>/dev/null | tail -n +"$((keep + 1))" | while IFS= read -r old; do
            rm -f "$old"
        done
        echo "$out"
        return 0
    fi
    rm -f "$out" 2>/dev/null
    return 1
}

HG_BACKUP_RESULT=""
WANT_STACK="$(hg_stack_string "$WANT_HG" "$WANT_SAL" "$WANT_FEST" "$WANT_AHH")"
if [ "$WANT_STACK" != "$OBS_STACK" ]; then
    hg_log "模组组合要变：$OBS_STACK → $WANT_STACK"
    hg_log "  Mod stack change: $OBS_STACK -> $WANT_STACK"
    if HG_BACKUP_RESULT="$(hg_modstack_backup)"; then
        case "$HG_BACKUP_RESULT" in
            none)    hg_log "  还没有存档，不需要备份 / no saves yet, nothing to back up" ;;
            skipped) hg_log "  ⚠ MODSTACK_BACKUP=false：切换前没有备份存档 / saves NOT backed up (switched off)" ;;
            *)       hg_log "  ✓ 切换前已备份存档：$HG_BACKUP_RESULT"
                     hg_log "    恢复方法 / to restore: ./update.sh restore-saves $(basename "$HG_BACKUP_RESULT")" ;;
        esac
    else
        HG_BACKUP_RESULT="failed"
        hg_log "❌ 切换模组组合前备份存档失败（磁盘满或没有写权限？），这次不切换"
        hg_log "❌ Could not back up the saves before the mod stack change; the change is NOT made."
        # Keep what is on disk, unless that is unsafe (two loaders / two festival handlers):
        # then use the old stack without HostGuard.
        WANT_HG="$OBS_HG"; WANT_SAL="$OBS_SAL"; WANT_FEST="$OBS_FEST"; WANT_AHH="$OBS_AHH"
        if [ "$WANT_HG" = "on" ]; then
            if { [ "$WANT_SAL" = "on" ] && [ "$HG_AUTOLOAD_ON" = "true" ]; } \
                || { [ "$WANT_FEST" = "on" ] && [ "$HG_FESTIVALS_ON" = "true" ]; }; then
                hg_log "❌ 现在磁盘上的组合会让两个模组同时加载存档或处理节日，改用不带 HostGuard 的原组合"
                WANT_HG=off
                HG_WANT_REASON="backup-failed"
                WANT_SAL="$(hg_want_sal off)"
                WANT_FEST="$(hg_want_fest off)"
                WANT_AHH="$(hg_want_ahh off)"
            fi
        fi
        WANT_STACK="$(hg_stack_string "$WANT_HG" "$WANT_SAL" "$WANT_FEST" "$WANT_AHH")"
    fi
fi

# ---- 4. Apply ---------------------------------------------------------------------------
# HostGuard
if [ "$WANT_HG" = "on" ]; then
    if [ ! -d "$HG_DST" ]; then
        if [ -d "$HG_PARKED" ]; then
            mv "$HG_PARKED" "$HG_DST" && hg_log "✓ 已恢复停用前的 Mods/HostGuard（含你的配置）"
        elif [ -d "$HG_NODLL" ]; then
            mv "$HG_NODLL" "$HG_DST"
        fi
    fi
    if [ -f "$HG_SRC/HostGuard.dll" ]; then
        # Every DLL of the image's HostGuard (HostGuard.dll and HostGuard.Core.dll) + manifest.
        if mkdir -p "$HG_DST" && cp -f "$HG_SRC"/*.dll "$HG_SRC/manifest.json" "$HG_DST/"; then
            hg_copy_defaults
            HOSTGUARD_ACTIVE=true
            hg_log "✓ HostGuard 已安装/更新"
        else
            hg_log "⚠ HostGuard 复制失败，本次不启用，保持原来的 ServerAutoLoad 和节日处理"
            WANT_HG=off
            HG_WANT_REASON="copy"
            WANT_SAL="$(hg_want_sal off)"
            WANT_FEST="$(hg_want_fest off)"
            WANT_AHH="$(hg_want_ahh off)"
        fi
    elif [ -f "$HG_DST/HostGuard.dll" ]; then
        hg_copy_defaults
        HOSTGUARD_ACTIVE=true
        hg_log "✓ 使用 Mods/HostGuard 里已有的 HostGuard.dll"
    fi
    if [ "$HOSTGUARD_ACTIVE" != "true" ] && [ "$WANT_HG" = "on" ]; then
        # Should not happen (the DLL vanished?): never park the old mods without HostGuard.
        hg_log "⚠ 找不到可用的 HostGuard.dll，本次不启用 HostGuard"
        WANT_HG=off
        HG_WANT_REASON="copy"
        WANT_SAL="$(hg_want_sal off)"
        WANT_FEST="$(hg_want_fest off)"
        WANT_AHH="$(hg_want_ahh off)"
    fi
fi
if [ "$WANT_HG" != "on" ]; then
    case "$HG_WANT_REASON" in
        nodll)   hg_log "HostGuard 未启用（还没有编译出 HostGuard.dll），保持原来的 ServerAutoLoad 和节日处理" ;;
        version) hg_log "⚠ 游戏版本和锁定的不一致，本次不启用 HostGuard，改用原来的 ServerAutoLoad 和节日处理" ;;
        switch)  hg_log "HOSTGUARD_ENABLED=false：HostGuard 已停用，使用原来的 ServerAutoLoad 和节日处理" ;;
        backup-failed) hg_log "HostGuard 本次不启用（见上面的备份错误）" ;;
    esac
    if [ -d "$HG_DST" ]; then
        if [ "$HG_WANT_REASON" = "nodll" ]; then
            rm -rf "$HG_NODLL"
            mv "$HG_DST" "$HG_NODLL"
        else
            rm -rf "$HG_PARKED"
            mv "$HG_DST" "$HG_PARKED" && hg_log "  Mods/HostGuard 已改名为 Mods/.HostGuard.disabled（配置都在，打开开关即可恢复）"
        fi
    fi
fi

# ServerAutoLoad
case "$WANT_SAL" in
    off)
        if [ -d "$SAL" ]; then
            rm -rf "$SAL_OFF"
            mv "$SAL" "$SAL_OFF"
            hg_log "✓ 已停用 ServerAutoLoad（改由 HostGuard 直接以联机房主身份加载存档）"
        elif [ -d "$SAL_OFF" ]; then
            hg_log "ServerAutoLoad 保持停用（由 HostGuard 加载存档）"
        fi ;;
    on)
        if [ -d "$SAL_OFF" ] && [ ! -d "$SAL" ]; then
            mv "$SAL_OFF" "$SAL"
            hg_log "✓ 已恢复 ServerAutoLoad"
        elif [ -d "$SAL_OFF" ] && [ -d "$SAL" ]; then
            rm -rf "$SAL_OFF"
        fi ;;
esac

# Always On Server festivals
if [ "$WANT_FEST" = "off" ] && [ "$OBS_FEST" != "off" ]; then
    case "$(set_aos_festivals false)" in
        changed)
            touch "$AOS_MARKER"
            hg_log "✓ 已关闭 Always On Server 的节日处理（改由 HostGuard 处理节日）" ;;
        same) : ;;
        *)
            hg_log "⚠ Always On Server 的 config.json 读写失败，没能关闭它的节日处理，两个模组可能同时处理节日" ;;
    esac
elif [ "$WANT_FEST" = "on" ] && [ -f "$AOS_MARKER" ]; then
    # Only undo a change HostGuard made itself; a user's own festivalsOn=false stays.
    if [ "$(set_aos_festivals true)" != "error" ]; then
        rm -f "$AOS_MARKER"
        hg_log "✓ 已恢复 Always On Server 的节日处理"
    else
        hg_log "⚠ 没能恢复 Always On Server 的节日处理（config.json 不可读），下次启动再试"
    fi
elif [ "$OBS_FEST" = "unknown" ] && [ -f "$AOS_CFG" ] && [ "$HOSTGUARD_ACTIVE" = "true" ] \
    && [ "$HG_FESTIVALS_ON" = "true" ]; then
    if [ "$HG_HAVE_NODE" != "true" ]; then
        hg_log "⚠ 找不到 node，无法读写 Always On Server 的节日开关，两个模组可能同时处理节日"
    else
        hg_log "⚠ Always On Server 的 config.json 读写失败，没能关闭它的节日处理，两个模组可能同时处理节日"
    fi
fi

# AutoHideHost
case "$WANT_AHH" in
    off)
        if [ -d "$AHH" ]; then
            rm -rf "$AHH_OFF"
            mv "$AHH" "$AHH_OFF"
            if [ "$(hg_bool "${DISABLE_AUTOHIDEHOST:-}" false)" = "true" ]; then
                hg_log "✓ DISABLE_AUTOHIDEHOST=true：已停用 AutoHideHost（改名为 Mods/.AutoHideHost.disabled）"
            else
                hg_log "✓ 已停用 AutoHideHost（改名为 Mods/.AutoHideHost.disabled；避免与 HostGuard 冲突，如需同时运行请设 DISABLE_AUTOHIDEHOST=false）"
            fi
        fi ;;
    on)
        if [ -d "$AHH_OFF" ] && [ ! -d "$AHH" ]; then
            mv "$AHH_OFF" "$AHH"
            hg_log "✓ 已恢复 AutoHideHost"
        fi ;;
esac

# ---- 5. History -----------------------------------------------------------------------
FINAL_FEST="$WANT_FEST"
FINAL_STACK="$(hg_stack_string "$([ "$HOSTGUARD_ACTIVE" = "true" ] && echo on || echo off)" "$WANT_SAL" "$FINAL_FEST" "$WANT_AHH")"
if [ "$FINAL_STACK" != "$OBS_STACK" ] || [ "$HG_BACKUP_RESULT" = "failed" ]; then
    if mkdir -p "$(dirname "$MODSTACK_HISTORY")" 2>/dev/null; then
        printf '%s from=[%s] to=[%s] backup=%s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" \
            "$OBS_STACK" "$FINAL_STACK" "${HG_BACKUP_RESULT:-none}" >> "$MODSTACK_HISTORY" 2>/dev/null
    fi
fi

export HOSTGUARD_ACTIVE
