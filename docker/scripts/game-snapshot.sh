#!/bin/bash
# Game files + saves snapshots / 游戏文件和存档快照
#
# A snapshot is the version lock in practice: Steam only offers the current build, so the way
# back to a working game (e.g. 1.6.15 after a 1.7 update) is a copy of data/game made before.
# 快照才是真正的“版本锁”：Steam 只提供当前版本，回到能用的游戏（比如 1.7 更新后回到 1.6.15）
# 只能靠之前保存的 data/game 副本。
#
# Usage (inside the container; from the host use ./update.sh, which stops the server first):
#   game-snapshot.sh create [label]                  tar data/game + saves -> backups/game-snapshots/
#   game-snapshot.sh list                            list snapshots
#   game-snapshot.sh restore <file> [--with-saves] --yes
#                                                    put the snapshot's game files back
#                                                    (saves too with --with-saves)
#   game-snapshot.sh restore-saves <file> --yes      put saves back from a snapshot or from a
#                                                    mod-stack backup (backups/modstack/saves-*.tar.gz)
#
# Rules / 规则：
#   * Never runs while the game is running (StardewModdingAPI process). 游戏运行时拒绝执行。
#   * Restores need --yes; without it the plan is printed and nothing changes (exit 3).
#     恢复必须加 --yes，否则只打印要做什么，不做任何改动。
#   * Before saves are replaced, the current saves are archived to backups/modstack/.
#     覆盖存档前，先把当前存档打包到 backups/modstack/。
#   * Archives are checked with `tar -tzf` before anything is deleted.
#     删除任何东西之前先用 tar -tzf 检查压缩包完整。
#   * Free disk space is checked before a snapshot (needs about the size of data/game).
#   * Retention keeps the newest GAME_SNAPSHOT_KEEP snapshots, and never deletes the newest
#     snapshot of the locked version (its buildid equals the pin: GAME_BUILD_PIN >
#     versions.env STEAM_BUILD_ID > the learned pin file; or, with no pin, its .info shows
#     versions.env GAME_VERSION). That one is kept on top of the count.
#     只保留最新的 GAME_SNAPSHOT_KEEP 份；但“锁定版本”最新的那一份永远不会被自动删除（不占名额）。
#   * A restore unpacks into a temporary folder inside data/game first and only then swaps
#     the files; the old files are kept until the swap has worked.
#     恢复时先解压到 data/game 里的临时目录，成功后再替换；替换成功之前旧文件一直保留。
#
# Archive layout: game/... (the game folder) and saves/... (the Saves folder). A .info text
# file next to each snapshot records the Steam buildid and the last SMAPI version line.
# Exit codes: 0 ok, 1 error, 2 usage, 3 not confirmed, 4 game running.
# Overrides (tests): GAME_DIR, SAVES_DIR, SNAPSHOT_DIR, MODSTACK_BACKUP_DIR, GAME_SNAPSHOT_KEEP,
#   SMAPI_LOG_FILE, VERSIONS_FILE, GAME_BUILD_PIN_FILE, SNAPSHOT_SKIP_RUNNING_CHECK=true,
#   SNAPSHOT_SKIP_SPACE_CHECK=true.

GAME_DIR="${GAME_DIR:-/home/steam/stardewvalley}"
SAVES_DIR="${SAVES_DIR:-/home/steam/.config/StardewValley/Saves}"
BACKUP_BASE="/home/steam/.local/share/puppy-stardew/backups"
SNAPSHOT_DIR="${SNAPSHOT_DIR:-$BACKUP_BASE/game-snapshots}"
MODSTACK_BACKUP_DIR="${MODSTACK_BACKUP_DIR:-$BACKUP_BASE/modstack}"
GAME_SNAPSHOT_KEEP="${GAME_SNAPSHOT_KEEP:-3}"
SMAPI_LOG_FILE="${SMAPI_LOG_FILE:-/home/steam/.config/StardewValley/ErrorLogs/SMAPI-latest.txt}"
VERSIONS_FILE="${VERSIONS_FILE:-/home/steam/versions.env}"
# Same default as game-version-check.sh (the learned / accepted pin)
GAME_BUILD_PIN_FILE="${GAME_BUILD_PIN_FILE:-/home/steam/.local/share/puppy-stardew/logs/game-build-pin.txt}"
# Work folders inside GAME_DIR (data/game is a bind mount: a sibling folder would be on
# another filesystem and the folder itself cannot be renamed).
GS_STAGE_NAME=".snapshot-restore-new"
GS_OLD_NAME=".snapshot-restore-old"

case "$GAME_SNAPSHOT_KEEP" in ''|*[!0-9]*|0) GAME_SNAPSHOT_KEEP=3 ;; esac

gs_log() { echo -e "\033[0;36m[Game-Snapshot]\033[0m $1"; }
gs_err() { echo -e "\033[0;31m[Game-Snapshot]\033[0m $1" >&2; }

# Re-run as the steam user when started as root (docker compose run uses the image's root user),
# so every file created stays owned by UID 1000.
if [ "$(id -u)" = "0" ] && id steam >/dev/null 2>&1 && [ "${SNAPSHOT_AS_ROOT:-}" != "true" ]; then
    exec runuser -u steam -- "$0" "$@"
fi

gs_game_running() {
    [ "${SNAPSHOT_SKIP_RUNNING_CHECK:-}" = "true" ] && return 1
    pgrep -f "StardewModdingAPI" >/dev/null 2>&1
}

gs_build() {
    sed -n 's/^[[:space:]]*"buildid"[[:space:]]*"\([0-9]*\)".*/\1/p' \
        "$GAME_DIR/steamapps/appmanifest_413150.acf" 2>/dev/null | head -n 1
}

# gs_versions_value <KEY>: value from versions.env (never sourced; same parser as the others)
gs_versions_value() {
    [ -f "$VERSIONS_FILE" ] || return 0
    sed -n "s/^[[:space:]]*$1=[\"']\{0,1\}\([^\"' #]*\).*/\1/p" "$VERSIONS_FILE" | tail -n 1
}

# gs_pin: the pinned Steam buildid, same order as game-version-check.sh
# (GAME_BUILD_PIN > versions.env STEAM_BUILD_ID > learned pin file); empty when none.
gs_pin() {
    local p
    p="$(printf '%s' "${GAME_BUILD_PIN:-}" | tr -dc '0-9')"
    [ -n "$p" ] || p="$(gs_versions_value STEAM_BUILD_ID | tr -dc '0-9')"
    if [ -z "$p" ] && [ -f "$GAME_BUILD_PIN_FILE" ]; then
        p="$(head -n 1 "$GAME_BUILD_PIN_FILE" 2>/dev/null | tr -dc '0-9')"
    fi
    printf '%s' "$p"
}

# gs_snap_build <snapshot>: buildid recorded in its .info, else the one in its file name
gs_snap_build() {
    local b
    b="$(sed -n 's/^steam_buildid=\([0-9][0-9]*\)$/\1/p' "$1.info" 2>/dev/null | head -n 1)"
    [ -n "$b" ] || b="$(basename "$1" | sed -n 's/^game-[0-9]\{8\}-[0-9]\{6\}-build\([0-9][0-9]*\)-.*/\1/p')"
    printf '%s' "$b"
}

# gs_protected: prints the newest snapshot of the locked version (nothing when there is none):
# the newest whose buildid equals the pin; when no snapshot has the pinned buildid (or there
# is no pin), the newest whose .info shows "with Stardew Valley <GAME_VERSION>" (versions.env).
gs_protected() {
    local pin ver ver_re f snaps
    pin="$(gs_pin)"
    ver="$(gs_versions_value GAME_VERSION)"
    snaps="$(ls -1t "$SNAPSHOT_DIR"/game-*.tar.gz 2>/dev/null)"
    [ -n "$snaps" ] || return 0
    if [ -n "$pin" ]; then
        while IFS= read -r f; do
            [ "$(gs_snap_build "$f")" = "$pin" ] && { echo "$f"; return 0; }
        done <<< "$snaps"
    fi
    if [ -n "$ver" ]; then
        ver_re="$(printf '%s' "$ver" | sed 's/\./\\./g')"
        while IFS= read -r f; do
            grep -q "^last_smapi_line=.* with Stardew Valley $ver_re\$" "$f.info" 2>/dev/null \
                && { echo "$f"; return 0; }
        done <<< "$snaps"
    fi
    return 0
}

# gs_check_archive <file> <top folder>: the whole archive reads back (tar exit status) and
# holds <top>/. Reading it to the end catches a truncated or damaged file.
gs_check_archive() {
    local list rc
    list="$(mktemp)" || return 1
    tar -tzf "$1" > "$list" 2>/dev/null
    rc=$?
    if [ "$rc" -eq 0 ] && grep -q "^$2/" "$list"; then
        rm -f "$list"
        return 0
    fi
    rm -f "$list"
    return 1
}

# gs_resolve <name or path> <dir>...: prints an existing file path
gs_resolve() {
    local f="$1"; shift
    if [ -f "$f" ]; then echo "$f"; return 0; fi
    local d
    for d in "$@"; do
        [ -f "$d/$f" ] && { echo "$d/$f"; return 0; }
    done
    return 1
}

# gs_archive_saves <reason>: archive the current Saves into MODSTACK_BACKUP_DIR; prints the path
gs_archive_saves() {
    if [ ! -d "$SAVES_DIR" ] || [ -z "$(ls -A "$SAVES_DIR" 2>/dev/null)" ]; then
        echo "none"
        return 0
    fi
    # Never reuse an existing name: the archive being restored may have been made this second.
    local base out n=1
    base="$MODSTACK_BACKUP_DIR/saves-$(date -u +%Y%m%d-%H%M%S)-$1"
    out="$base.tar.gz"
    while [ -e "$out" ]; do
        n=$((n + 1))
        out="$base-$n.tar.gz"
    done
    mkdir -p "$MODSTACK_BACKUP_DIR" || return 1
    if tar -czf "$out" -C "$(dirname "$SAVES_DIR")" "$(basename "$SAVES_DIR")" 2>/dev/null \
        && tar -tzf "$out" >/dev/null 2>&1; then
        echo "$out"
        return 0
    fi
    rm -f "$out"
    return 1
}

gs_create() {
    local label="${1:-manual}"
    label="$(printf '%s' "$label" | tr -c 'A-Za-z0-9_.-' '-')"
    if [ ! -f "$GAME_DIR/StardewValley" ] && [ ! -f "$GAME_DIR/Stardew Valley.dll" ]; then
        gs_err "❌ $GAME_DIR 里没有游戏文件，无法做快照 / no game files to snapshot"
        return 1
    fi
    mkdir -p "$SNAPSHOT_DIR" || { gs_err "❌ 无法创建 $SNAPSHOT_DIR"; return 1; }

    if [ "${SNAPSHOT_SKIP_SPACE_CHECK:-}" != "true" ]; then
        local need_kb free_kb
        need_kb=$(du -sk "$GAME_DIR" 2>/dev/null | cut -f1)
        free_kb=$(df -Pk "$SNAPSHOT_DIR" 2>/dev/null | awk 'NR==2 {print $4}')
        if [ -n "$need_kb" ] && [ -n "$free_kb" ] && [ "$free_kb" -lt $((need_kb + 102400)) ]; then
            gs_err "❌ 磁盘空间不够：需要约 $((need_kb / 1024)) MB，只剩 $((free_kb / 1024)) MB / not enough disk space"
            return 1
        fi
    fi

    local build ts out
    build="$(gs_build)"
    ts="$(date -u +%Y%m%d-%H%M%S)"
    out="$SNAPSHOT_DIR/game-$ts-build${build:-unknown}-$label.tar.gz"
    gs_log "正在打包游戏文件和存档（约 1 GB，需要几分钟）/ packing game files and saves..."

    local gname sname
    gname="$(basename "$GAME_DIR")"
    sname="$(basename "$SAVES_DIR")"
    if [ "$gname" = "$sname" ]; then
        gs_err "❌ 游戏目录和存档目录同名，无法区分 / game and saves folders have the same name"
        return 1
    fi
    # Archive names: game/... and saves/... whatever the folders are called.
    local args=(-czf "$out" --exclude='steamapps/downloading' --exclude='steamapps/temp'
                --exclude="$gname/$GS_STAGE_NAME" --exclude="$gname/$GS_OLD_NAME"
                --transform "s,^$gname/,game/," --transform "s,^$gname\$,game,"
                --transform "s,^$sname/,saves/," --transform "s,^$sname\$,saves,"
                -C "$(dirname "$GAME_DIR")" "$gname")
    if [ -d "$SAVES_DIR" ]; then
        args+=(-C "$(dirname "$SAVES_DIR")" "$sname")
    fi
    if ! tar "${args[@]}" 2>/dev/null; then
        rm -f "$out"
        gs_err "❌ 打包失败 / tar failed"
        return 1
    fi
    if ! gs_check_archive "$out" game; then
        rm -f "$out"
        gs_err "❌ 快照检查失败（压缩包读不完整，或里面没有游戏文件），已删除这个快照 / snapshot check failed"
        return 1
    fi
    {
        echo "created_utc=$(date -u +%Y-%m-%dT%H:%M:%SZ)"
        echo "steam_buildid=${build:-unknown}"
        echo "label=$label"
        echo "last_smapi_line=$(head -n 20 "$SMAPI_LOG_FILE" 2>/dev/null | grep -o 'SMAPI [0-9][^ ]* with Stardew Valley [0-9][^ ]*' | head -n 1)"
    } > "$out.info" 2>/dev/null

    gs_log "✓ 快照已保存：$out ($(du -h "$out" 2>/dev/null | cut -f1))"
    gs_log "  建议再复制一份到服务器以外的地方 / keep a copy off the server too"

    gs_prune
    return 0
}

# Retention: keep the newest GAME_SNAPSHOT_KEEP, plus the newest snapshot of the locked
# version (gs_protected) when it is older than those.
gs_prune() {
    local keep_file old n=0
    keep_file="$(gs_protected)"
    while IFS= read -r old; do
        [ -n "$old" ] || continue
        n=$((n + 1))
        [ "$n" -le "$GAME_SNAPSHOT_KEEP" ] && continue
        if [ -n "$keep_file" ] && [ "$old" = "$keep_file" ]; then
            gs_log "  保留锁定版本的快照（不占 $GAME_SNAPSHOT_KEEP 个名额，不会自动删除）：$(basename "$old")"
            continue
        fi
        rm -f "$old" "$old.info"
        gs_log "  已删除旧快照（只保留 $GAME_SNAPSHOT_KEEP 个）：$(basename "$old")"
    done < <(ls -1t "$SNAPSHOT_DIR"/game-*.tar.gz 2>/dev/null)
}

gs_list() {
    local found=false f keep_file mark
    keep_file="$(gs_protected)"
    while IFS= read -r f; do
        [ -n "$f" ] || continue
        found=true
        mark=""
        [ "$f" = "$keep_file" ] && mark="  [锁定版本，不会自动删除 / locked version, kept]"
        echo "$(basename "$f")  $(du -h "$f" 2>/dev/null | cut -f1)  $(grep '^last_smapi_line=' "$f.info" 2>/dev/null | cut -d= -f2-)$mark"
    done < <(ls -1t "$SNAPSHOT_DIR"/game-*.tar.gz 2>/dev/null)
    [ "$found" = "true" ] || gs_log "还没有游戏快照 / no snapshots yet ($SNAPSHOT_DIR)"
    if ls "$MODSTACK_BACKUP_DIR"/saves-*.tar.gz >/dev/null 2>&1; then
        echo ""
        gs_log "存档备份（restore-saves 可用）/ save backups usable with restore-saves:"
        ls -1t "$MODSTACK_BACKUP_DIR"/saves-*.tar.gz 2>/dev/null | while IFS= read -r f; do
            echo "$(basename "$f")  $(du -h "$f" 2>/dev/null | cut -f1)"
        done
    fi
    return 0
}

# gs_replace_saves <archive> <top folder in archive>
gs_replace_saves() {
    local file="$1" top="$2" saved
    if ! saved="$(gs_archive_saves before-restore)"; then
        gs_err "❌ 覆盖前备份当前存档失败，已停止，什么都没改 / could not back up the current saves; nothing changed"
        return 1
    fi
    [ "$saved" = "none" ] || gs_log "✓ 当前存档已先备份到 $saved"
    mkdir -p "$SAVES_DIR" || return 1
    find "$SAVES_DIR" -mindepth 1 -delete 2>/dev/null
    if tar -xzf "$file" -C "$SAVES_DIR" --strip-components=1 "$top" 2>/dev/null; then
        gs_log "✓ 存档已恢复 / saves restored"
        return 0
    fi
    gs_err "❌ 解压存档失败。刚才的存档备份在：$saved / extraction failed; your previous saves are in $saved"
    return 1
}

gs_saves_top() {  # prints the top folder that holds saves in the archive (saves or Saves)
    local list="$1"
    if grep -q '^saves/' "$list"; then echo "saves"; return 0; fi
    if grep -q '^Saves/' "$list"; then echo "Saves"; return 0; fi
    return 1
}

# gs_move_entries <from> <to>: moves every entry of <from> into <to>, except the two work
# folders. Returns 1 at the first failure.
gs_move_entries() {
    local e name
    while IFS= read -r -d '' e; do
        name="$(basename "$e")"
        case "$name" in "$GS_STAGE_NAME"|"$GS_OLD_NAME") continue ;; esac
        mv -f -- "$e" "$2/" 2>/dev/null || return 1
    done < <(find "$1" -mindepth 1 -maxdepth 1 -print0 2>/dev/null)
    return 0
}

# gs_swap_game <snapshot>: unpack game/ into GAME_DIR/.snapshot-restore-new, then move the
# current files to GAME_DIR/.snapshot-restore-old, move the new ones in, and only then delete
# the old ones. On any failure the current files are put back (or left in place).
gs_swap_game() {
    local file="$1" stage="$GAME_DIR/$GS_STAGE_NAME" old="$GAME_DIR/$GS_OLD_NAME"
    if [ -e "$old" ]; then
        gs_err "❌ 发现上一次没做完的恢复留下的 $old ，已停止，什么都没改。"
        gs_err "   里面是上一次恢复之前的游戏文件。确认 $GAME_DIR 里的游戏能用（或者不再需要这些旧文件）后，"
        gs_err "   删掉这个目录再运行一次：rm -rf data/game/$GS_OLD_NAME"
        gs_err "   A previous restore did not finish; $old holds the game files from before it. Nothing changed."
        return 1
    fi
    rm -rf "$stage" 2>/dev/null
    if [ -e "$stage" ]; then
        gs_err "❌ 删不掉上次留下的临时目录 $stage / cannot remove the old temporary folder"
        return 1
    fi

    if [ "${SNAPSHOT_SKIP_SPACE_CHECK:-}" != "true" ]; then
        # The new files sit next to the current ones until the swap: needs about one more copy.
        local need_kb free_kb
        need_kb=$(du -sk "$GAME_DIR" 2>/dev/null | cut -f1)
        free_kb=$(df -Pk "$GAME_DIR" 2>/dev/null | awk 'NR==2 {print $4}')
        if [ -n "$need_kb" ] && [ -n "$free_kb" ] && [ "$free_kb" -lt $((need_kb + 102400)) ]; then
            gs_err "❌ 磁盘空间不够：恢复时新旧游戏文件要同时放一会儿，需要约 $((need_kb / 1024)) MB，只剩 $((free_kb / 1024)) MB。什么都没改。"
            gs_err "   Not enough disk space for the restore (old and new files side by side). Nothing changed."
            return 1
        fi
    fi

    if ! mkdir -p "$stage" || ! tar -xzf "$file" -C "$stage" --strip-components=1 game 2>/dev/null; then
        rm -rf "$stage"
        gs_err "❌ 解压游戏文件失败，现在的游戏文件没有动 / extraction failed; the current game files are untouched"
        return 1
    fi
    if [ ! -f "$stage/StardewValley" ] && [ ! -f "$stage/Stardew Valley.dll" ]; then
        rm -rf "$stage"
        gs_err "❌ 快照里没有游戏程序，现在的游戏文件没有动 / no game files in the snapshot; nothing changed"
        return 1
    fi

    # Swap. Every step is a rename inside GAME_DIR (one filesystem), so it is quick.
    if ! mkdir "$old" || ! gs_move_entries "$GAME_DIR" "$old"; then
        gs_move_entries "$old" "$GAME_DIR"
        rmdir "$old" 2>/dev/null
        rm -rf "$stage"
        gs_err "❌ 移开现在的游戏文件时出错，已经放回原处 / could not move the current files aside; they were put back"
        return 1
    fi
    if ! gs_move_entries "$stage" "$GAME_DIR"; then
        # Undo: new files back to the stage, old files back in place.
        gs_move_entries "$GAME_DIR" "$stage"
        if gs_move_entries "$old" "$GAME_DIR"; then
            rmdir "$old" 2>/dev/null
            rm -rf "$stage"
            gs_err "❌ 放入快照里的游戏文件时出错，已经换回原来的文件 / could not move the snapshot files in; the old files are back"
        else
            gs_err "❌ 放入快照里的游戏文件时出错，换回原来的文件也失败了。"
            gs_err "   原来的游戏文件在 data/game/$GS_OLD_NAME ，快照里的在 data/game/$GS_STAGE_NAME ，请手动处理。"
            gs_err "   Swap failed and the undo failed too: old files are in $old, new ones in $stage."
        fi
        return 1
    fi
    rmdir "$stage" 2>/dev/null
    rm -rf "$old"
    if [ -e "$old" ]; then
        gs_err "⚠ 游戏文件已恢复，但旧文件目录没删干净：data/game/$GS_OLD_NAME ，请手动删除它"
        gs_err "  The restore worked, but the old files could not all be deleted: remove $old by hand"
    fi
    return 0
}

gs_restore() {
    local file="" with_saves=false yes=false a
    for a in "$@"; do
        case "$a" in
            --with-saves) with_saves=true ;;
            --yes|-y) yes=true ;;
            *) file="$a" ;;
        esac
    done
    if [ -z "$file" ]; then
        file="$(ls -1t "$SNAPSHOT_DIR"/game-*.tar.gz 2>/dev/null | head -n 1)"
        [ -n "$file" ] || { gs_err "❌ 没有可用的快照 / no snapshot found"; return 1; }
    fi
    file="$(gs_resolve "$file" "$SNAPSHOT_DIR")" || { gs_err "❌ 找不到快照文件 / snapshot not found"; return 1; }

    local list
    list="$(mktemp)"
    if ! tar -tzf "$file" > "$list" 2>/dev/null || ! grep -q '^game/' "$list"; then
        rm -f "$list"
        gs_err "❌ 快照损坏或不是游戏快照，已停止 / broken or not a game snapshot"
        return 1
    fi
    local saves_top=""
    if [ "$with_saves" = "true" ]; then
        saves_top="$(gs_saves_top "$list")" || { rm -f "$list"; gs_err "❌ 快照里没有存档 / no saves in snapshot"; return 1; }
    fi
    rm -f "$list"

    gs_log "要恢复的快照 / snapshot: $(basename "$file")"
    [ -f "$file.info" ] && sed 's/^/    /' "$file.info"
    gs_log "将会 / this will:"
    gs_log "  1. 删除 $GAME_DIR 里现在的游戏文件，换成快照里的 / replace the current game files"
    if [ "$with_saves" = "true" ]; then
        gs_log "  2. 先备份现在的存档，再换成快照里的存档（快照之后的进度会回退）/ replace the saves (progress after the snapshot is lost)"
    else
        gs_log "  2. 存档不动。注意：新版本游戏保存过的存档，旧版本可能读不了；那种情况加 --with-saves"
        gs_log "     Saves are kept. A save written by a newer game may not load in the older one: then use --with-saves"
    fi
    if [ "$yes" != "true" ]; then
        gs_log "没有加 --yes，什么都没改 / not confirmed (--yes), nothing changed"
        return 3
    fi

    gs_swap_game "$file" || return 1
    gs_log "✓ 游戏文件已恢复（Steam buildid：$(gs_build)）/ game files restored"
    if [ "$with_saves" = "true" ]; then
        gs_replace_saves "$file" "$saves_top" || return 1
    fi
    gs_log "如果版本锁定记录的是新版本，运行 ./update.sh game-accept 把当前版本记为锁定值"
    return 0
}

gs_restore_saves() {
    local file="" yes=false a
    for a in "$@"; do
        case "$a" in
            --yes|-y) yes=true ;;
            *) file="$a" ;;
        esac
    done
    [ -n "$file" ] || { gs_err "用法 / usage: game-snapshot.sh restore-saves <file> --yes"; return 2; }
    file="$(gs_resolve "$file" "$MODSTACK_BACKUP_DIR" "$SNAPSHOT_DIR" "$BACKUP_BASE")" \
        || { gs_err "❌ 找不到备份文件 / backup not found: $file"; return 1; }

    local list top
    list="$(mktemp)"
    if ! tar -tzf "$file" > "$list" 2>/dev/null; then
        rm -f "$list"
        gs_err "❌ 备份损坏，已停止 / broken archive"
        return 1
    fi
    top="$(gs_saves_top "$list")"
    rm -f "$list"
    if [ -z "$top" ]; then
        gs_err "❌ 这个压缩包里没有 Saves 目录。HostGuard 每日备份（backups/hostguard/）请在面板里恢复。"
        gs_err "   No Saves folder in this archive. Restore HostGuard daily backups from the panel."
        return 1
    fi
    gs_log "将用 $(basename "$file") 替换全部存档（先备份现在的存档）/ all saves will be replaced (current ones backed up first)"
    if [ "$yes" != "true" ]; then
        gs_log "没有加 --yes，什么都没改 / not confirmed (--yes), nothing changed"
        return 3
    fi
    gs_replace_saves "$file" "$top"
}

cmd="${1:-}"
[ $# -gt 0 ] && shift
case "$cmd" in
    create|restore|restore-saves)
        if gs_game_running; then
            gs_err "❌ 游戏正在运行，先停服务器（./update.sh 会自动停）/ the game is running; stop the server first"
            exit 4
        fi ;;
esac
case "$cmd" in
    create)        gs_create "$@"; exit $? ;;
    list)          gs_list; exit $? ;;
    restore)       gs_restore "$@"; exit $? ;;
    restore-saves) gs_restore_saves "$@"; exit $? ;;
    *)
        echo "用法 / usage: $0 {create [label] | list | restore <file> [--with-saves] --yes | restore-saves <file> --yes}" >&2
        exit 2 ;;
esac
