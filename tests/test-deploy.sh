#!/bin/bash
# =============================================================================
# Offline tests for the deployment scripts (module D)
# 部署脚本离线测试（模块 D）
#
# No Docker, no game, no network. Everything runs in a temp dir; nothing under /home/steam
# is touched. Needs: bash, coreutils, tar, perl, python3 (+ PyYAML for the compose checks),
# node (for hostguard-setup.sh and the fake Supervisor CLI).
#
# Usage: bash tests/test-deploy.sh
# =============================================================================

set -o pipefail

REPO="$(cd "$(dirname "$0")/.." && pwd)"
S="$REPO/docker/scripts"
T=""
TESTS_RUN=0
TESTS_PASSED=0
TESTS_FAILED=0
FAILED_NAMES=()

GREEN='\033[0;32m'
RED='\033[0;31m'
YELLOW='\033[1;33m'
BLUE='\033[0;34m'
NC='\033[0m'

pass() { TESTS_RUN=$((TESTS_RUN + 1)); TESTS_PASSED=$((TESTS_PASSED + 1)); echo -e "  ${GREEN}PASS${NC}: $1"; }
fail() { TESTS_RUN=$((TESTS_RUN + 1)); TESTS_FAILED=$((TESTS_FAILED + 1)); FAILED_NAMES+=("$1"); echo -e "  ${RED}FAIL${NC}: $1"; }
skip() { echo -e "  ${YELLOW}SKIP${NC}: $1"; }
check() { # check <name> <command...>
    local name="$1"; shift
    if "$@"; then pass "$name"; else fail "$name"; fi
}
section() { echo ""; echo -e "${BLUE}== $1 ==${NC}"; }

T="$(mktemp -d /tmp/puppy-deploy-test-XXXXXX)"
trap 'rm -rf "$T"' EXIT

# Make sure no test falls back to a real /home/steam path.
export HOSTGUARD_RUN_DIR="$T/run" HOSTGUARD_DATA_DIR="$T/hgdata" SUPERVISOR_DATA_DIR="$T/supdata"

# =============================================================================
test_syntax() {
    section "1. bash -n on every deployment script"
    local f
    for f in entrypoint.sh crash-monitor.sh hostguard-setup.sh game-version-check.sh \
             status-reporter.sh init-container.sh pre-game-start.sh ip-connections.sh \
             deploy-lib.sh game-update.sh game-snapshot.sh run-as-steam.sh; do
        if [ ! -f "$S/$f" ]; then fail "exists: $f"; continue; fi
        check "syntax: docker/scripts/$f" bash -n "$S/$f"
    done
    for f in init.sh update.sh backup.sh quick-start.sh src/HostGuard/build.sh tests/test-new-features.sh tests/test-deploy.sh; do
        check "syntax: $f" bash -n "$REPO/$f"
    done
}

# =============================================================================
make_prefs() { # make_prefs <file> <value or "none" or "selfclose" or "two">
    local v="$2" el
    case "$v" in
        none) el="" ;;
        selfclose) el="    <ipConnectionsEnabled />" ;;
        two) el="    <ipConnectionsEnabled>true</ipConnectionsEnabled>
    <ipConnectionsEnabled>true</ipConnectionsEnabled>" ;;
        *) el="    <ipConnectionsEnabled>$v</ipConnectionsEnabled>" ;;
    esac
    cat > "$1" <<EOF
<?xml version="1.0" encoding="utf-8"?>
<StartupPreferences xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns:xsd="http://www.w3.org/2001/XMLSchema">
  <lastEnteredIP />
  <clientOptions>
    <fullscreen>true</fullscreen>
$el
    <serverPrivacy>FriendsOnly</serverPrivacy>
  </clientOptions>
</StartupPreferences>
EOF
}

xml_ok() { python3 -c 'import sys,xml.etree.ElementTree as E; E.parse(sys.argv[1])' "$1" 2>/dev/null; }
ipc_value() { python3 -c 'import sys,xml.etree.ElementTree as E; r=E.parse(sys.argv[1]).getroot(); e=r.find("clientOptions/ipConnectionsEnabled"); print(e.text if e is not None else "NONE")' "$1"; }
without_ipc() { grep -v 'ipConnectionsEnabled' "$1"; }

test_ip_connections() {
    section "2. ip-connections.sh"
    local d="$T/ipc" out
    mkdir -p "$d"

    # Template shipped in the image has exactly one element, set to true
    check "template: one <ipConnectionsEnabled>true</ipConnectionsEnabled>" \
        test "$(grep -c '<ipConnectionsEnabled>true</ipConnectionsEnabled>' "$REPO/docker/config/startup_preferences")" = 1

    # true -> false
    make_prefs "$d/p1" true
    cp "$d/p1" "$d/p1.orig"
    out="$(ALLOW_IP_CONNECTIONS=false bash "$S/ip-connections.sh" "$d/p1" 2>&1)"
    check "false: value changed to false" test "$(ipc_value "$d/p1")" = "false"
    check "false: .bak keeps the old file" cmp -s "$d/p1.bak" "$d/p1.orig"
    check "false: XML still parses" xml_ok "$d/p1"
    check "false: nothing else changed" diff <(without_ipc "$d/p1") <(without_ipc "$d/p1.orig")
    check "false: no temp file left" test -z "$(ls "$d" | grep puppy-tmp)"
    echo "$out" | grep -q "IP" && pass "false: logged" || fail "false: logged"

    # Already false -> same, file untouched (mtime/content)
    cp "$d/p1" "$d/p1.before"
    rm -f "$d/p1.bak"
    ALLOW_IP_CONNECTIONS=false bash "$S/ip-connections.sh" "$d/p1" >/dev/null 2>&1
    check "same value: file unchanged, no .bak" bash -c "cmp -s '$d/p1' '$d/p1.before' && [ ! -e '$d/p1.bak' ]"

    # Default (unset) -> true
    (unset ALLOW_IP_CONNECTIONS; bash "$S/ip-connections.sh" "$d/p1" >/dev/null 2>&1)
    check "unset ALLOW_IP_CONNECTIONS: back to true" test "$(ipc_value "$d/p1")" = "true"
    # Unknown value -> true
    make_prefs "$d/p1b" false
    ALLOW_IP_CONNECTIONS=maybe bash "$S/ip-connections.sh" "$d/p1b" >/dev/null 2>&1
    check "unknown value: treated as true" test "$(ipc_value "$d/p1b")" = "true"

    # Self-closing element
    make_prefs "$d/p2" selfclose
    ALLOW_IP_CONNECTIONS=true bash "$S/ip-connections.sh" "$d/p2" >/dev/null 2>&1
    check "self-closing element: set to true" test "$(ipc_value "$d/p2")" = "true"
    check "self-closing element: XML parses" xml_ok "$d/p2"

    # Missing file -> nothing created
    ALLOW_IP_CONNECTIONS=false bash "$S/ip-connections.sh" "$d/absent" >/dev/null 2>&1
    check "missing file: nothing created" bash -c "[ ! -e '$d/absent' ] && [ ! -e '$d/absent.bak' ]"

    # No element -> untouched
    make_prefs "$d/p3" none
    cp "$d/p3" "$d/p3.orig"
    out="$(ALLOW_IP_CONNECTIONS=false bash "$S/ip-connections.sh" "$d/p3" 2>&1)"
    check "no element: file untouched" cmp -s "$d/p3" "$d/p3.orig"
    echo "$out" | grep -q "没有 <ipConnectionsEnabled>" && pass "no element: warned" || fail "no element: warned"

    # Two elements -> untouched
    make_prefs "$d/p4" two
    cp "$d/p4" "$d/p4.orig"
    ALLOW_IP_CONNECTIONS=false bash "$S/ip-connections.sh" "$d/p4" >/dev/null 2>&1
    check "two elements: file untouched" cmp -s "$d/p4" "$d/p4.orig"

    # Exit code is always 0 when run as a script
    ALLOW_IP_CONNECTIONS=false bash "$S/ip-connections.sh" "$d/absent" >/dev/null 2>&1
    check "script always exits 0" test $? -eq 0

    # Real template copy: true -> false -> true round trip leaves the file identical
    cp "$REPO/docker/config/startup_preferences" "$d/p5"
    cp "$d/p5" "$d/p5.orig"
    ALLOW_IP_CONNECTIONS=false bash "$S/ip-connections.sh" "$d/p5" >/dev/null 2>&1
    ALLOW_IP_CONNECTIONS=true bash "$S/ip-connections.sh" "$d/p5" >/dev/null 2>&1
    check "template round trip false->true: identical to the original" cmp -s "$d/p5" "$d/p5.orig"
}

# =============================================================================
make_game() { # make_game <dir> <buildid>
    mkdir -p "$1/steamapps"
    printf '"AppState"\n{\n\t"appid"\t\t"413150"\n\t"buildid"\t\t"%s"\n}\n' "$2" > "$1/steamapps/appmanifest_413150.acf"
}
smapi_log() { # smapi_log <file> <smapi> <game>
    mkdir -p "$(dirname "$1")"
    printf '[12:00:00 INFO  SMAPI] SMAPI %s with Stardew Valley %s build 24356 on Unix 5.15\n' "$2" "$3" > "$1"
}

vc() { # vc <dir> [VAR=value...] [--option] -> runs game-version-check.sh with paths inside <dir>; prints exit code
    local d="$1"; shift
    local envs=() args=() a
    for a in "$@"; do
        case "$a" in --*) args+=("$a") ;; *) envs+=("$a") ;; esac
    done
    env GAME_DIR="$d/game" GAME_BUILD_RECORD="$d/logs/game-build.txt" SMAPI_LOG_FILE="$d/smapi.txt" \
        VERSIONS_FILE="$REPO/docker/versions.env" GAME_BUILD_PIN= GAME_BUILD_STRICT= VERSION_LOCK_ACTION= "${envs[@]}" \
        bash "$S/game-version-check.sh" "${args[@]}" >"$d/out.txt" 2>&1
    echo $?
}

versions_value() { sed -n "s/^[[:space:]]*$1=[\"']\{0,1\}\([^\"' #]*\).*/\1/p" "$REPO/docker/versions.env" | tail -n 1; }

test_version_lock() {
    section "3. Version lock (versions.env, game-version-check.sh)"
    check "versions.env: GAME_VERSION=1.6.15" test "$(versions_value GAME_VERSION)" = "1.6.15"
    check "versions.env: SMAPI_VERSION=4.5.2" test "$(versions_value SMAPI_VERSION)" = "4.5.2"
    check "versions.env: STEAM_APP_ID=413150" test "$(versions_value STEAM_APP_ID)" = "413150"
    local arg
    arg="$(sed -n 's/^ARG SMAPI_VERSION=\(.*\)$/\1/p' "$REPO/docker/Dockerfile" | head -n 1)"
    check "Dockerfile ARG SMAPI_VERSION equals versions.env ($arg)" test "$arg" = "$(versions_value SMAPI_VERSION)"
    check "Dockerfile downloads SMAPI by \${SMAPI_VERSION}" grep -q 'releases/download/${SMAPI_VERSION}/SMAPI-${SMAPI_VERSION}-installer.zip' "$REPO/docker/Dockerfile"
    check "versions.env documents the 1.7 plan" grep -q '1.7' "$REPO/docker/versions.env"
    check "versions.env is never sourced by the scripts" bash -c "! grep -nE '(source|\\.) +[^ ]*versions\\.env' '$S'/*.sh"

    local d
    # First start: no SMAPI log, no pin -> exit 0, buildid recorded, nothing learned
    d="$T/vc1"; make_game "$d/game" 1000
    check "first start: exit 0" test "$(vc "$d")" = 0
    check "first start: buildid recorded" test "$(cat "$d/logs/game-build.txt")" = 1000
    check "first start: no pin learned yet" test ! -e "$d/logs/game-build-pin.txt"

    # Second start: log says 1.6.15, build unchanged -> pin learned
    smapi_log "$d/smapi.txt" 4.5.2 1.6.15
    check "log 1.6.15 + same build: exit 0" test "$(vc "$d")" = 0
    check "pin learned from a trusted log" test "$(cat "$d/logs/game-build-pin.txt" 2>/dev/null)" = 1000
    grep -q "version-lock\|版本锁定检查通过\|已记下" "$d/out.txt" && pass "learn: logged" || fail "learn: logged"

    # Game files replaced by another build -> mismatch, default action exit 2
    make_game "$d/game" 2000
    check "different build: default exit 2 (HostGuard off)" test "$(vc "$d")" = 2
    grep -q "mismatch action=disable-hostguard" "$d/logs/version-lock-status.txt" \
        && pass "status file records the mismatch" || fail "status file records the mismatch"
    check "different build + VERSION_LOCK_ACTION=stop: exit 1" test "$(vc "$d" VERSION_LOCK_ACTION=stop)" = 1
    check "different build + GAME_BUILD_STRICT=true: exit 1" test "$(vc "$d" GAME_BUILD_STRICT=true)" = 1
    check "different build + VERSION_LOCK_ACTION=warn: exit 0" test "$(vc "$d" VERSION_LOCK_ACTION=warn)" = 0
    check "GAME_BUILD_PIN wins over the learned pin" test "$(vc "$d" GAME_BUILD_PIN=2000)" = 0

    # Trusted log reporting another game version (same build as last run) -> mismatch
    d="$T/vc2"; make_game "$d/game" 3000
    vc "$d" >/dev/null
    smapi_log "$d/smapi.txt" 4.5.2 1.7.0
    check "log shows 1.7.0: exit 2" test "$(vc "$d")" = 2
    check "log shows 1.7.0: nothing learned" test ! -e "$d/logs/game-build-pin.txt"
    smapi_log "$d/smapi.txt" 4.6.0 1.6.15
    check "log shows SMAPI 4.6.0: exit 2" test "$(vc "$d")" = 2

    # Log from before a file change is not trusted
    d="$T/vc3"; make_game "$d/game" 4000
    vc "$d" >/dev/null
    smapi_log "$d/smapi.txt" 4.5.2 1.6.15
    make_game "$d/game" 4001
    check "files changed since the log: not trusted, no pin learned" \
        bash -c "[ \"\$(true)\" = '' ]; r=\$(env GAME_DIR='$d/game' GAME_BUILD_RECORD='$d/logs/game-build.txt' SMAPI_LOG_FILE='$d/smapi.txt' VERSIONS_FILE='$REPO/docker/versions.env' bash '$S/game-version-check.sh' >/dev/null 2>&1; echo \$?); [ \"\$r\" = 0 ] && [ ! -e '$d/logs/game-build-pin.txt' ]"

    # --report: read-only
    d="$T/vc4"; make_game "$d/game" 5000
    mkdir -p "$d/logs"; echo 4999 > "$d/logs/game-build-pin.txt"; echo 4999 > "$d/logs/game-build.txt"
    local before; before="$(ls -l --time-style=+%s.%N "$d/logs")"
    check "--report differs: exit 2" test "$(vc "$d" --report)" = 2
    check "--report writes nothing" test "$before" = "$(ls -l --time-style=+%s.%N "$d/logs")"
    check "--report same build: exit 0" test "$(vc "$d" GAME_BUILD_PIN=5000 --report)" = 0
    # --accept
    check "--accept: exit 0" test "$(vc "$d" --accept)" = 0
    check "--accept: pin = current build" test "$(cat "$d/logs/game-build-pin.txt")" = 5000
    check "--accept: last-seen record untouched" test "$(cat "$d/logs/game-build.txt")" = 4999
    rm -f "$d/game/steamapps/appmanifest_413150.acf"
    check "--accept without manifest: exit 1" test "$(vc "$d" --accept)" = 1
}

# =============================================================================
test_pre_game_start() {
    section "4. pre-game-start.sh (fake Supervisor cli.js)"
    if ! command -v node >/dev/null 2>&1; then skip "node not installed"; return; fi
    local d="$T/pgs" out rc
    mkdir -p "$d/sup" "$d/cfg"
    # Fake CLI: records its arguments, removes the marker unless FAKE_MODE says otherwise
    cat > "$d/cli.js" <<'EOF'
const fs = require('fs');
const marker = process.env.RESTORE_PENDING_FILE;
fs.appendFileSync(process.env.FAKE_CALLS, process.argv.slice(2).join(' ') + '\n');
const mode = process.env.FAKE_MODE || 'ok';
if (mode === 'fail') { console.log('restore failed: boom'); process.exit(3); }
if (mode === 'hang') { setTimeout(function () {}, 600000); }
else { fs.unlinkSync(marker); console.log('restored ok'); }
EOF
    make_prefs "$d/cfg/startup_preferences" true
    local base=(env SUPERVISOR_CLI="$d/cli.js" RESTORE_PENDING_FILE="$d/sup/restore-pending.json"
                PRE_GAME_START_LOG="$d/pgs.log" STARTUP_PREFERENCES_FILE="$d/cfg/startup_preferences"
                FAKE_CALLS="$d/calls.txt")

    # No marker: CLI not called, IP setting applied
    out="$("${base[@]}" ALLOW_IP_CONNECTIONS=false bash "$S/pre-game-start.sh" 2>&1)"; rc=$?
    check "no marker: exit 0" test "$rc" -eq 0
    check "no marker: cli.js not called" test ! -e "$d/calls.txt"
    check "no marker: ip-connections applied (false)" test "$(ipc_value "$d/cfg/startup_preferences")" = "false"

    # Marker: CLI called with apply-pending-restore, marker removed
    echo '{"id":"daily/x.tar.gz"}' > "$d/sup/restore-pending.json"
    out="$("${base[@]}" bash "$S/pre-game-start.sh" 2>&1)"; rc=$?
    check "marker: exit 0" test "$rc" -eq 0
    check "marker: cli.js called with apply-pending-restore" test "$(cat "$d/calls.txt")" = "apply-pending-restore"
    check "marker: removed by the CLI" test ! -e "$d/sup/restore-pending.json"
    echo "$out" | grep -q "备份已恢复" && pass "marker: success logged" || fail "marker: success logged"
    check "marker: CLI output written to the log file" grep -q "restored ok" "$d/pgs.log"
    check "marker: ip-connections back to true (default)" test "$(ipc_value "$d/cfg/startup_preferences")" = "true"

    # Failing CLI: still exit 0, loud message, marker kept
    echo '{}' > "$d/sup/restore-pending.json"
    out="$("${base[@]}" FAKE_MODE=fail bash "$S/pre-game-start.sh" 2>&1)"; rc=$?
    check "failing CLI: exit 0 (game still starts)" test "$rc" -eq 0
    echo "$out" | grep -q "恢复备份失败（退出码 3）" && pass "failing CLI: loud error with exit code" || fail "failing CLI: loud error with exit code"
    check "failing CLI: marker kept for the next start" test -e "$d/sup/restore-pending.json"

    # Hanging CLI: stopped by the timeout
    local t0 t1
    t0=$(date +%s)
    out="$("${base[@]}" FAKE_MODE=hang PRE_GAME_START_TIMEOUT=2 bash "$S/pre-game-start.sh" 2>&1)"; rc=$?
    t1=$(date +%s)
    check "hanging CLI: exit 0" test "$rc" -eq 0
    check "hanging CLI: stopped within 15 s" test $((t1 - t0)) -le 15
    echo "$out" | grep -q "超时" && pass "hanging CLI: timeout reported" || fail "hanging CLI: timeout reported"
    t0=$(date +%s)
    out="$("${base[@]}" FAKE_MODE=hang PRE_GAME_RESTORE_TIMEOUT=2 PRE_GAME_START_TIMEOUT=600 bash "$S/pre-game-start.sh" 2>&1)"; rc=$?
    t1=$(date +%s)
    check "PRE_GAME_RESTORE_TIMEOUT wins over the old name" bash -c "[ $rc -eq 0 ] && [ $((t1 - t0)) -le 15 ] && printf '%s' \"\$1\" | grep -q '（2 秒）'" _ "$out"
    check "restore time limit defaults to 900 s" grep -q 'PGS_TIMEOUT="${PRE_GAME_RESTORE_TIMEOUT:-${PRE_GAME_START_TIMEOUT:-900}}"' "$S/pre-game-start.sh"

    # Missing CLI: marker kept, exit 0
    out="$(env SUPERVISOR_CLI="$d/none.js" RESTORE_PENDING_FILE="$d/sup/restore-pending.json" \
        PRE_GAME_START_LOG="$d/pgs.log" STARTUP_PREFERENCES_FILE="$d/cfg/startup_preferences" \
        bash "$S/pre-game-start.sh" 2>&1)"; rc=$?
    check "missing CLI: exit 0 and marker kept" bash -c "[ $rc -eq 0 ] && [ -e '$d/sup/restore-pending.json' ]"

    # Default marker path follows SUPERVISOR_DATA_DIR (the Supervisor's own override)
    check "default marker path is \$SUPERVISOR_DATA_DIR/restore-pending.json" \
        grep -q 'RESTORE_PENDING_FILE:-${SUPERVISOR_DATA_DIR:-/home/steam/.local/share/puppy-stardew/logs/supervisor}/restore-pending.json' "$S/pre-game-start.sh"

    # Callers: entrypoint and crash-monitor run it before every game start
    local ln_pgs ln_exec
    ln_pgs=$(grep -n 'pre-game-start.sh' "$S/entrypoint.sh" | tail -n 1 | cut -d: -f1)
    ln_exec=$(grep -n 'exec ./StardewModdingAPI --server' "$S/entrypoint.sh" | tail -n 1 | cut -d: -f1)
    check "entrypoint: pre-game-start.sh right before exec of the game" test -n "$ln_pgs" -a -n "$ln_exec" -a "${ln_pgs:-0}" -lt "${ln_exec:-0}"
    check "crash-monitor: pre-game-start in the loop before each start" \
        bash -c "awk '/^while true; do/{l=1} l&&/run_pre_game_start/{p=NR} l&&/GAME_CMD\" --server/{s=NR; exit} END{exit !(p && s && p<s)}' '$S/crash-monitor.sh'"
}

# =============================================================================
test_supervisor_start() {
    section "5. Supervisor start (entrypoint.sh, deploy-lib.sh)"
    check "entrypoint: runs node /home/steam/supervisor/index.js" grep -q 'local index="/home/steam/supervisor/index.js"' "$S/entrypoint.sh"
    check "entrypoint: SUPERVISOR_ENABLED=false turns it off" grep -q 'SUPERVISOR_ENABLED:-}" true)" != "true"' "$S/entrypoint.sh"
    local ln_sup ln_exec
    ln_sup=$(grep -n '^start_supervisor$' "$S/entrypoint.sh" | cut -d: -f1)
    ln_exec=$(grep -n 'exec /home/steam/scripts/crash-monitor.sh' "$S/entrypoint.sh" | cut -d: -f1)
    check "entrypoint: Supervisor started before the game" test -n "$ln_sup" -a "${ln_sup:-99999}" -lt "${ln_exec:-0}"
    local ln_runuser
    ln_runuser=$(grep -n 'exec runuser -u steam' "$S/entrypoint.sh" | cut -d: -f1)
    check "entrypoint: Supervisor started in the steam phase (after runuser)" test "${ln_sup:-0}" -gt "${ln_runuser:-99999}"

    # supervisor_run_loop with a fake node: restarts after a crash, strips Steam secrets
    local d="$T/sup" n
    mkdir -p "$d"
    cat > "$d/fake-node" <<'EOF'
#!/bin/bash
echo "args=$* pw=${STEAM_PASSWORD:-none} guard=${STEAM_GUARD_CODE:-none} vnc=${VNC_PASSWORD:-none}"
exit 1
EOF
    chmod +x "$d/fake-node"
    ( . "$S/deploy-lib.sh"
      STEAM_PASSWORD=hunter2pass STEAM_GUARD_CODE=12345 VNC_PASSWORD=vncpass \
      SUPERVISOR_NODE="$d/fake-node" SUPERVISOR_MAX_RUNS=2 SUPERVISOR_BACKOFF_START=0 \
      supervisor_run_loop "$d/index.js" "$d/console.log" ) > "$d/runner.out" 2>&1
    n=$(grep -c "args=$d/index.js" "$d/console.log")
    check "run loop: restarted after a crash (2 runs)" test "$n" = 2
    check "run loop: STEAM_PASSWORD / guard code / VNC password not passed to the Supervisor" \
        bash -c "grep -q 'pw=none guard=none vnc=none' '$d/console.log' && ! grep -q hunter2pass '$d/console.log'"
    check "run loop: crash reported in the container log" grep -q "退出码 1" "$d/runner.out"

    # Directories
    check "entrypoint: creates run/commands/{done,failed}" grep -q 'mkdir -p "$HG_RUN_DIR/commands/done" "$HG_RUN_DIR/commands/failed"' "$S/entrypoint.sh"
    check "entrypoint: run dir chmod 700 (token inside)" grep -q 'chmod 700 "$HG_RUN_DIR"' "$S/entrypoint.sh"
    check "init-container: creates logs/supervisor and backups/hostguard" \
        bash -c "grep -q 'logs/supervisor\"' '$S/init-container.sh' && grep -q 'backups/hostguard\"' '$S/init-container.sh'"
}

# =============================================================================
test_steam_login() {
    section "6. Steam long-term login (deploy-lib.sh, entrypoint.sh)"
    local d="$T/steam" r
    mkdir -p "$d/game" "$d/secrets"
    touch "$d/game/StardewValley"
    r="$(. "$S/deploy-lib.sh"; STEAM_USERNAME= STEAM_PASSWORD= steam_credentials_decision "$d/game/StardewValley")"
    check "game installed, no credentials: 'installed'" test "$r" = installed
    r="$(. "$S/deploy-lib.sh"; STEAM_USERNAME= STEAM_PASSWORD= steam_credentials_decision "$d/none"; echo "rc=$?")"
    check "no game, no user name: 'missing' + rc 1" test "$r" = "missing
rc=1"
    r="$(. "$S/deploy-lib.sh"; STEAM_USERNAME=bob STEAM_PASSWORD= steam_credentials_decision "$d/none")"
    check "no game, only user name: 'download-cached'" test "$r" = download-cached
    r="$(. "$S/deploy-lib.sh"; STEAM_USERNAME=bob STEAM_PASSWORD=x steam_credentials_decision "$d/none")"
    check "no game, user + password: 'download'" test "$r" = download
    r="$(. "$S/deploy-lib.sh"; steam_mask alice_long_name)"
    check "user name masked in logs" test "$r" = "al***"

    # Docker secrets
    printf 'secretuser\n' > "$d/secrets/steam_username"
    printf 'secretpass\r\n' > "$d/secrets/steam_password"
    r="$(. "$S/deploy-lib.sh"; STEAM_USERNAME=; STEAM_PASSWORD=; steam_load_secrets "$d/secrets" >/dev/null; echo "$STEAM_USERNAME|$STEAM_PASSWORD")"
    check "Docker secrets read (newline/CR stripped)" test "$r" = "secretuser|secretpass"
    r="$(. "$S/deploy-lib.sh"; STEAM_USERNAME=envuser; STEAM_PASSWORD=; steam_load_secrets "$d/secrets" >/dev/null; echo "$STEAM_USERNAME")"
    check "env var wins over the secret" test "$r" = envuser
    r="$(. "$S/deploy-lib.sh"; STEAM_USERNAME=; STEAM_PASSWORD=; steam_load_secrets "$d/secrets")"
    check "secret values never printed" bash -c "! printf '%s' '$r' | grep -q 'secretpass\|secretuser'"

    # steamcmd_app_update argument building (fake SteamCMD writes its args to a file)
    cat > "$d/steamcmd" <<EOF
#!/bin/bash
printf '%s\n' "\$@" > "$d/args.txt"
exit 0
EOF
    chmod +x "$d/steamcmd"
    ( . "$S/deploy-lib.sh"; STEAM_USERNAME=bob STEAM_PASSWORD=pw123 STEAMCMD="$d/steamcmd" steamcmd_app_update /g 413150 public password )
    check "password login: +login bob pw123" bash -c "tr '\n' ' ' < '$d/args.txt' | grep -q '+login bob pw123 +app_update 413150 validate +quit'"
    ( . "$S/deploy-lib.sh"; STEAM_USERNAME=bob STEAM_PASSWORD=pw123 STEAMCMD="$d/steamcmd" steamcmd_app_update /g 413150 public cached )
    check "cached login: user name only, no password" bash -c "tr '\n' ' ' < '$d/args.txt' | grep -q '+login bob +app_update' && ! grep -q pw123 '$d/args.txt'"
    ( . "$S/deploy-lib.sh"; STEAM_USERNAME=bob STEAMCMD="$d/steamcmd" steamcmd_app_update /g 413150 beta1 cached )
    check "non-public branch: -beta <name>" bash -c "tr '\n' ' ' < '$d/args.txt' | grep -q '+app_update 413150 -beta beta1 validate'"
    ( . "$S/deploy-lib.sh"; STEAM_USERNAME=bob STEAM_PASSWORD=pw STEAM_GUARD_CODE=ABCDE STEAMCMD="$d/steamcmd" steamcmd_app_update /g 413150 public password )
    check "STEAM_GUARD_CODE passed before +login" bash -c "tr '\n' ' ' < '$d/args.txt' | grep -q '+set_steam_guard_code ABCDE +login bob pw'"

    # Entrypoint: game installed -> no credentials needed; password unset afterwards
    check "entrypoint: no exit when the game is installed (decision 'installed')" grep -q '^    installed)' "$S/entrypoint.sh"
    check "entrypoint: STEAM_PASSWORD unset before panel/Supervisor/game" grep -q '^unset STEAM_PASSWORD STEAM_GUARD_CODE' "$S/entrypoint.sh"
    check "entrypoint: saved Steam session kept unless STEAM_CLEAR_SESSION=true" \
        bash -c "grep -q 'STEAM_CLEAR_SESSION:-}\" false)\" = \"true\"' '$S/entrypoint.sh'"
    # No script prints the password variable
    check "no script echoes/logs \$STEAM_PASSWORD" \
        bash -c "! grep -nE '(echo|log_[a-z]+|printf|gu_log|gs_log)[^#]*\\\$\\{?STEAM_PASSWORD' '$S'/*.sh '$REPO/update.sh' '$REPO/init.sh'"
}

# =============================================================================
make_hg() { # make_hg <root> : image HostGuard with DLLs + defaults, old stack in Mods, one save
    local r="$1"
    mkdir -p "$r/pre/HostGuard" "$r/mods/ServerAutoLoad" "$r/mods/AutoHideHost" "$r/mods/AlwaysOnServer" "$r/saves/Farm_1"
    echo '{"UniqueID":"puppystardew.HostGuard"}' > "$r/pre/HostGuard/manifest.json"
    echo '{"AutoLoad":true}' > "$r/pre/HostGuard/config.json"
    echo fake > "$r/pre/HostGuard/HostGuard.dll"
    echo fakecore > "$r/pre/HostGuard/HostGuard.Core.dll"
    printf '{ "version": 3, "rules": [] }\n' > "$r/pre/HostGuard/rules.json"
    printf '{ "zh": { "a": "甲" }, "en": { "a": "A" } }\n' > "$r/pre/HostGuard/messages.json"
    echo '{}' > "$r/mods/ServerAutoLoad/manifest.json"
    echo '{}' > "$r/mods/AutoHideHost/manifest.json"
    printf '{ "festivalsOn": true }\n' > "$r/mods/AlwaysOnServer/config.json"
    echo "<SaveGame/>" > "$r/saves/Farm_1/Farm_1"
}
hg() { # hg <root> [env...]
    local r="$1"; shift
    env PREINSTALLED_MODS_DIR="$r/pre" GAME_MODS_DIR="$r/mods" HG_SAVES_DIR="$r/saves" \
        MODSTACK_BACKUP_DIR="$r/modstack" MODSTACK_HISTORY="$r/history.log" "$@" \
        bash "$S/hostguard-setup.sh" > "$r/out.txt" 2>&1
}

test_hostguard_setup() {
    section "7. hostguard-setup.sh: default files and mod-stack migration"
    if ! command -v node >/dev/null 2>&1; then skip "node not installed"; return; fi
    local r="$T/hg1" b
    make_hg "$r"
    hg "$r"
    check "HostGuard.dll and HostGuard.Core.dll installed" bash -c "[ -f '$r/mods/HostGuard/HostGuard.dll' ] && [ -f '$r/mods/HostGuard/HostGuard.Core.dll' ]"
    check "rules.json copied when missing" cmp -s "$r/mods/HostGuard/rules.json" "$r/pre/HostGuard/rules.json"
    check "messages.json copied when missing" cmp -s "$r/mods/HostGuard/messages.json" "$r/pre/HostGuard/messages.json"
    check "shipped hash recorded" test -s "$r/mods/HostGuard/.rules.json.shipped-sha256"

    # Migration: backup first, history line, old mods parked (not deleted)
    b="$(ls "$r/modstack"/saves-*.tar.gz 2>/dev/null | head -n 1)"
    check "migration: saves backed up before the switch" test -n "$b"
    check "migration: backup holds the save" bash -c "tar -tzf '$b' | grep -q 'saves/Farm_1/Farm_1'"
    check "migration: ServerAutoLoad parked, not deleted" test -f "$r/mods/.ServerAutoLoad.disabled/manifest.json"
    check "migration: AutoHideHost parked by default when HostGuard is active" test -f "$r/mods/.AutoHideHost.disabled/manifest.json"
    check "migration: history line written" grep -q 'to=\[hostguard=on serverautoload=off aosfestivals=off autohidehost=off\]' "$r/history.log"
    grep -q "restore-saves" "$r/out.txt" && pass "migration: restore command shown" || fail "migration: restore command shown"

    # Same stack again: no new backup
    local nb; nb=$(ls "$r/modstack" | wc -l)
    hg "$r"
    check "no change: no extra backup" test "$(ls "$r/modstack" | wc -l)" = "$nb"

    # Unedited rules.json + newer default -> replaced, .bak kept
    printf '{ "version": 4, "rules": [ {"id":"x"} ] }\n' > "$r/pre/HostGuard/rules.json"
    hg "$r"
    check "unedited rules.json: updated to v4" grep -q '"version": 4' "$r/mods/HostGuard/rules.json"
    check "unedited rules.json: old copy in rules.json.bak" grep -q '"version": 3' "$r/mods/HostGuard/rules.json.bak"

    # Edited rules.json + newer default -> untouched, .new offered
    printf '{ "version": 4, "rules": [ {"id":"mine"} ] }\n' > "$r/mods/HostGuard/rules.json"
    printf '{ "version": 5, "rules": [] }\n' > "$r/pre/HostGuard/rules.json"
    hg "$r"
    check "edited rules.json: not overwritten" grep -q '"mine"' "$r/mods/HostGuard/rules.json"
    check "edited rules.json: newer default in rules.json.new" grep -q '"version": 5' "$r/mods/HostGuard/rules.json.new"
    grep -q "rules.json.new" "$r/out.txt" && pass "edited rules.json: notice logged" || fail "edited rules.json: notice logged"

    # Same/older version in the image -> nothing
    printf '{ "version": 2, "rules": [] }\n' > "$r/pre/HostGuard/rules.json"
    cp "$r/mods/HostGuard/rules.json" "$T/rules.before"
    hg "$r"
    check "older default: user file untouched" cmp -s "$r/mods/HostGuard/rules.json" "$T/rules.before"

    # messages.json (no version): unedited -> updated; edited -> untouched, no .new
    printf '{ "zh": { "a": "乙" }, "en": { "a": "B" } }\n' > "$r/pre/HostGuard/messages.json"
    hg "$r"
    check "unedited messages.json: updated" grep -q '乙' "$r/mods/HostGuard/messages.json"
    check "unedited messages.json: .bak kept" grep -q '甲' "$r/mods/HostGuard/messages.json.bak"
    printf '{ "zh": { "a": "我的" } }\n' > "$r/mods/HostGuard/messages.json"
    printf '{ "zh": { "a": "丙" } }\n' > "$r/pre/HostGuard/messages.json"
    hg "$r"
    check "edited messages.json: not overwritten" grep -q '我的' "$r/mods/HostGuard/messages.json"
    check "edited messages.json: no .new (no version to compare)" test ! -e "$r/mods/HostGuard/messages.json.new"

    # Reversible: HOSTGUARD_ENABLED=false brings the old stack back, HostGuard parked with its files
    hg "$r" HOSTGUARD_ENABLED=false
    check "switch back: ServerAutoLoad restored" test -d "$r/mods/ServerAutoLoad"
    check "switch back: AutoHideHost restored" test -d "$r/mods/AutoHideHost"
    check "switch back: HostGuard parked with the user's files" grep -q '"mine"' "$r/mods/.HostGuard.disabled/rules.json"
    check "switch back: AOS festivals restored" grep -q '"festivalsOn": true' "$r/mods/AlwaysOnServer/config.json"
    check "switch back: backed up again first" test "$(ls "$r/modstack"/saves-*.tar.gz | wc -l)" -ge 2
    hg "$r"
    check "switch on again: user's rules.json comes back" grep -q '"mine"' "$r/mods/HostGuard/rules.json"
    check "switch on again: AutoHideHost parked again" test -d "$r/mods/.AutoHideHost.disabled"

    # Version blocked -> HostGuard not active
    hg "$r" HOSTGUARD_VERSION_BLOCKED=true
    check "version mismatch: HostGuard parked, ServerAutoLoad and AutoHideHost back" bash -c "[ -d '$r/mods/.HostGuard.disabled' ] && [ -d '$r/mods/ServerAutoLoad' ] && [ -d '$r/mods/AutoHideHost' ]"

    # Backup impossible -> no switch
    local r2="$T/hg2"
    make_hg "$r2"
    echo file > "$T/not-a-dir"
    env PREINSTALLED_MODS_DIR="$r2/pre" GAME_MODS_DIR="$r2/mods" HG_SAVES_DIR="$r2/saves" \
        MODSTACK_BACKUP_DIR="$T/not-a-dir/sub" MODSTACK_HISTORY="$r2/history.log" \
        bash "$S/hostguard-setup.sh" > "$r2/out.txt" 2>&1
    check "backup fails: ServerAutoLoad NOT parked" test -d "$r2/mods/ServerAutoLoad"
    check "backup fails: AutoHideHost NOT parked" test -d "$r2/mods/AutoHideHost"
    check "backup fails: HostGuard not enabled" test ! -f "$r2/mods/HostGuard/HostGuard.dll"
    check "backup fails: recorded in history" grep -q 'backup=failed' "$r2/history.log"

    # DISABLE_AUTOHIDEHOST=false keeps AutoHideHost alongside HostGuard; true parks it even without HostGuard
    local r3="$T/hg3"
    make_hg "$r3"
    hg "$r3" DISABLE_AUTOHIDEHOST=false
    check "DISABLE_AUTOHIDEHOST=false: kept with HostGuard" test -d "$r3/mods/AutoHideHost"
    hg "$r3" DISABLE_AUTOHIDEHOST=true
    check "DISABLE_AUTOHIDEHOST=true: parked" test -d "$r3/mods/.AutoHideHost.disabled"
    hg "$r3" HOSTGUARD_ENABLED=false DISABLE_AUTOHIDEHOST=true
    check "DISABLE_AUTOHIDEHOST=true without HostGuard: stays parked" test -d "$r3/mods/.AutoHideHost.disabled"
    hg "$r3" HOSTGUARD_ENABLED=false
    check "empty DISABLE_AUTOHIDEHOST without HostGuard: restored" test -d "$r3/mods/AutoHideHost"
}

# =============================================================================
test_snapshot_update() {
    section "8. game-snapshot.sh / game-update.sh (manual upgrade with rollback)"
    local d="$T/gs" rc out
    mkdir -p "$d/stardewvalley" "$d/Saves/Farm_1" "$d/snap" "$d/modstack" "$d/logs"
    make_game "$d/stardewvalley" 1000
    echo "v1.6.15" > "$d/stardewvalley/StardewValley"
    echo "save-a" > "$d/Saves/Farm_1/Farm_1"
    local envs=(env GAME_DIR="$d/stardewvalley" SAVES_DIR="$d/Saves" SNAPSHOT_DIR="$d/snap"
                MODSTACK_BACKUP_DIR="$d/modstack" SMAPI_LOG_FILE="$d/none.txt" SNAPSHOT_AS_ROOT=true
                SNAPSHOT_SKIP_RUNNING_CHECK=true SNAPSHOT_SKIP_SPACE_CHECK=true
                VERSIONS_FILE="$REPO/docker/versions.env" GAME_BUILD_PIN= GAME_BUILD_PIN_FILE="$d/logs/pin.txt")

    "${envs[@]}" bash "$S/game-snapshot.sh" create test >/dev/null 2>&1; rc=$?
    local snap; snap="$(ls "$d/snap"/game-*.tar.gz 2>/dev/null | head -n 1)"
    check "snapshot: created (exit 0)" bash -c "[ $rc -eq 0 ] && [ -n '$snap' ]"
    check "snapshot: holds game/ and saves/" bash -c "tar -tzf '$snap' | grep -q '^game/StardewValley' && tar -tzf '$snap' | grep -q '^saves/Farm_1/Farm_1'"
    check "snapshot: .info records the buildid" grep -q 'steam_buildid=1000' "$snap.info"

    # Simulated upgrade, then rollback
    echo "v1.7" > "$d/stardewvalley/StardewValley"; make_game "$d/stardewvalley" 2000
    echo "save-b" > "$d/Saves/Farm_1/Farm_1"
    "${envs[@]}" bash "$S/game-snapshot.sh" restore "$(basename "$snap")" >/dev/null 2>&1; rc=$?
    check "restore without --yes: exit 3, nothing changed" bash -c "[ $rc -eq 3 ] && grep -q v1.7 '$d/stardewvalley/StardewValley'"
    "${envs[@]}" bash "$S/game-snapshot.sh" restore "$(basename "$snap")" --yes >/dev/null 2>&1; rc=$?
    check "restore --yes: game files back to the snapshot" bash -c "[ $rc -eq 0 ] && grep -q v1.6.15 '$d/stardewvalley/StardewValley'"
    check "restore --yes: saves untouched without --with-saves" grep -q save-b "$d/Saves/Farm_1/Farm_1"
    "${envs[@]}" bash "$S/game-snapshot.sh" restore "$(basename "$snap")" --with-saves --yes >/dev/null 2>&1; rc=$?
    check "restore --with-saves: saves back too" bash -c "[ $rc -eq 0 ] && grep -q save-a '$d/Saves/Farm_1/Farm_1'"
    check "restore --with-saves: current saves backed up first" bash -c "ls '$d/modstack'/saves-*before-restore.tar.gz >/dev/null 2>&1"

    # restore-saves from a mod-stack backup
    local msb; msb="$(ls "$d/modstack"/saves-*.tar.gz | head -n 1)"
    echo "save-c" > "$d/Saves/Farm_1/Farm_1"
    "${envs[@]}" bash "$S/game-snapshot.sh" restore-saves "$(basename "$msb")" --yes >/dev/null 2>&1; rc=$?
    check "restore-saves: saves replaced from backups/modstack" bash -c "[ $rc -eq 0 ] && grep -q save-b '$d/Saves/Farm_1/Farm_1'"

    # game-update.sh with a fake SteamCMD
    cat > "$d/steamcmd" <<EOF
#!/bin/bash
printf '%s\n' "\$@" > "$d/steamcmd-args.txt"
[ "\${FAKE_STEAMCMD_FAIL:-}" = "true" ] && exit 5
printf '"AppState"\n{\n\t"buildid"\t\t"3000"\n}\n' > "$d/stardewvalley/steamapps/appmanifest_413150.acf"
exit 0
EOF
    chmod +x "$d/steamcmd"
    local genv=("${envs[@]}" STEAMCMD="$d/steamcmd" VERSIONS_FILE="$REPO/docker/versions.env"
                GAME_UPDATE_SKIP_RUNNING_CHECK=true GAME_UPDATE_AS_ROOT=true GAME_BUILD_PIN=)
    local n0; n0=$(ls "$d/snap"/game-*.tar.gz | wc -l)
    out="$("${genv[@]}" STEAM_USERNAME=bob STEAM_PASSWORD=TopSecret99 bash "$S/game-update.sh" 2>&1)"; rc=$?
    check "update without --yes: exit 3, no snapshot, no SteamCMD" \
        bash -c "[ $rc -eq 3 ] && [ ! -e '$d/steamcmd-args.txt' ] && [ \$(ls '$d/snap'/game-*.tar.gz | wc -l) -eq $n0 ]"
    out="$("${genv[@]}" STEAM_USERNAME= STEAM_PASSWORD= bash "$S/game-update.sh" --yes 2>&1)"; rc=$?
    check "update without STEAM_USERNAME: exit 1 before anything" bash -c "[ $rc -eq 1 ] && [ ! -e '$d/steamcmd-args.txt' ]"
    sleep 1
    out="$("${genv[@]}" STEAM_USERNAME=bob STEAM_PASSWORD=TopSecret99 bash "$S/game-update.sh" --yes 2>&1)"; rc=$?
    check "update --yes: exit 0" test "$rc" -eq 0
    check "update --yes: snapshot made first" test "$(ls "$d/snap"/game-*pre-update*.tar.gz 2>/dev/null | wc -l)" -ge 1
    check "update --yes: SteamCMD app_update 413150 validate" bash -c "tr '\n' ' ' < '$d/steamcmd-args.txt' | grep -q '+app_update 413150 validate +quit'"
    check "update --yes: password never printed" bash -c "! printf '%s' \"\$1\" | grep -q TopSecret99" _ "$out"
    echo "$out" | grep -q "3000" && pass "update --yes: read-only version report shows the new buildid" \
        || fail "update --yes: read-only version report shows the new buildid"
    echo "$out" | grep -q "game-rollback" && pass "update --yes: rollback instructions printed" \
        || fail "update --yes: rollback instructions printed"
    rm -f "$d/steamcmd-args.txt"
    sleep 1
    out="$("${genv[@]}" STEAM_USERNAME=bob STEAM_PASSWORD= bash "$S/game-update.sh" --yes 2>&1)"; rc=$?
    check "update with only the user name: cached login (no password argument)" \
        bash -c "[ $rc -eq 0 ] && tr '\n' ' ' < '$d/steamcmd-args.txt' | grep -q '+login bob +app_update'"
    sleep 1
    out="$("${genv[@]}" STEAM_USERNAME=bob STEAM_PASSWORD=x FAKE_STEAMCMD_FAIL=true bash "$S/game-update.sh" --yes 2>&1)"; rc=$?
    check "SteamCMD fails: exit 1 with rollback hint" bash -c "[ $rc -eq 1 ] && printf '%s' \"\$1\" | grep -q game-rollback" _ "$out"
    check "game-update never runs on its own (not called by entrypoint/crash-monitor)" \
        bash -c "! grep -q 'game-update.sh' '$S/entrypoint.sh' '$S/crash-monitor.sh'"
}

# =============================================================================
test_snapshot_safety() {
    section "8b. game-snapshot.sh: locked-version retention, archive check, safe restore; SMAPI after update"
    local d="$T/gs2" rc out real_tar
    real_tar="$(command -v tar)"
    mkdir -p "$d/stardewvalley" "$d/Saves/Farm_1" "$d/snap" "$d/modstack" "$d/logs" "$d/bin"
    make_game "$d/stardewvalley" 2000
    echo "v1.7" > "$d/stardewvalley/StardewValley"
    echo "save-a" > "$d/Saves/Farm_1/Farm_1"
    local envs=(env GAME_DIR="$d/stardewvalley" SAVES_DIR="$d/Saves" SNAPSHOT_DIR="$d/snap"
                MODSTACK_BACKUP_DIR="$d/modstack" SMAPI_LOG_FILE="$d/none.txt" SNAPSHOT_AS_ROOT=true
                SNAPSHOT_SKIP_RUNNING_CHECK=true SNAPSHOT_SKIP_SPACE_CHECK=true
                VERSIONS_FILE="$REPO/docker/versions.env" GAME_BUILD_PIN= GAME_BUILD_PIN_FILE="$d/logs/pin.txt")

    # --- Retention: the newest snapshot of the pinned build survives GAME_SNAPSHOT_KEEP ---
    # Old snapshots made by hand (any tar.gz will do for retention): build 1000 = learned pin.
    local f i
    tar -czf "$d/snap/game-20250101-000000-build1000-pre-update.tar.gz" -C "$d" logs
    printf 'steam_buildid=1000\nlast_smapi_line=SMAPI 4.5.2 with Stardew Valley 1.6.15\n' > "$d/snap/game-20250101-000000-build1000-pre-update.tar.gz.info"
    tar -czf "$d/snap/game-20250102-000000-build1000-manual.tar.gz" -C "$d" logs
    printf 'steam_buildid=1000\n' > "$d/snap/game-20250102-000000-build1000-manual.tar.gz.info"
    for i in 3 4 5; do
        tar -czf "$d/snap/game-2025010$i-000000-build2000-pre-update.tar.gz" -C "$d" logs
        printf 'steam_buildid=2000\n' > "$d/snap/game-2025010$i-000000-build2000-pre-update.tar.gz.info"
    done
    i=0
    for f in 20250101 20250102 20250103 20250104 20250105; do
        i=$((i + 1))
        touch -d "2025-01-0$i 00:00:00" "$d/snap"/game-$f-*.tar.gz
    done
    echo 1000 > "$d/logs/pin.txt"
    "${envs[@]}" GAME_SNAPSHOT_KEEP=2 bash "$S/game-snapshot.sh" create test > "$d/out.txt" 2>&1; rc=$?
    check "retention: create exit 0" test "$rc" -eq 0
    check "retention: newest snapshot of the learned pin (build 1000) kept" test -f "$d/snap/game-20250102-000000-build1000-manual.tar.gz"
    check "retention: older snapshot of the pin deleted" test ! -e "$d/snap/game-20250101-000000-build1000-pre-update.tar.gz"
    check "retention: 2 newest + the pinned one = 3 left" test "$(ls "$d/snap"/game-*.tar.gz | wc -l)" -eq 3
    check "retention: build 2000 snapshots beyond the limit deleted" \
        bash -c "[ ! -e '$d/snap/game-20250103-000000-build2000-pre-update.tar.gz' ] && [ ! -e '$d/snap/game-20250103-000000-build2000-pre-update.tar.gz.info' ]"
    grep -q "保留锁定版本的快照" "$d/out.txt" && pass "retention: kept snapshot reported" || fail "retention: kept snapshot reported"
    out="$("${envs[@]}" bash "$S/game-snapshot.sh" list 2>&1)"
    printf '%s' "$out" | grep "build1000-manual" | grep -q "锁定版本" && pass "list: locked-version snapshot marked" \
        || fail "list: locked-version snapshot marked"

    # GAME_BUILD_PIN (.env) wins over the learned pin file
    for i in 6 7; do
        tar -czf "$d/snap/game-2025010$i-000000-build3000-x.tar.gz" -C "$d" logs
        touch -d "2025-01-0$i 00:00:00" "$d/snap/game-2025010$i-000000-build3000-x.tar.gz"
    done
    make_game "$d/stardewvalley" 4000
    "${envs[@]}" GAME_SNAPSHOT_KEEP=1 GAME_BUILD_PIN=2000 bash "$S/game-snapshot.sh" create test2 >/dev/null 2>&1
    make_game "$d/stardewvalley" 2000
    check "retention: GAME_BUILD_PIN=2000 keeps the newest build 2000 snapshot (outside KEEP=1)" \
        bash -c "ls '$d/snap'/game-*-build2000-test.tar.gz >/dev/null 2>&1 && [ ! -e '$d/snap/game-20250105-000000-build2000-pre-update.tar.gz' ]"
    check "retention: KEEP=1 + the pinned one = 2 left" test "$(ls "$d/snap"/game-*.tar.gz | wc -l)" -eq 2
    check "retention: with GAME_BUILD_PIN set, the learned-pin snapshot is no longer kept" \
        test ! -e "$d/snap/game-20250102-000000-build1000-manual.tar.gz"

    # No pin at all: the newest snapshot whose .info shows GAME_VERSION is kept
    rm -f "$d/logs/pin.txt" "$d/snap"/game-*
    local gv; gv="$(versions_value GAME_VERSION)"
    tar -czf "$d/snap/game-20250101-000000-build1000-a.tar.gz" -C "$d" logs
    printf 'steam_buildid=1000\nlast_smapi_line=SMAPI 4.5.2 with Stardew Valley %s\n' "$gv" > "$d/snap/game-20250101-000000-build1000-a.tar.gz.info"
    tar -czf "$d/snap/game-20250102-000000-build2000-b.tar.gz" -C "$d" logs
    printf 'steam_buildid=2000\nlast_smapi_line=SMAPI 4.6.0 with Stardew Valley 1.7.0\n' > "$d/snap/game-20250102-000000-build2000-b.tar.gz.info"
    touch -d "2025-01-01 00:00:00" "$d/snap/game-20250101-000000-build1000-a.tar.gz"
    touch -d "2025-01-02 00:00:00" "$d/snap/game-20250102-000000-build2000-b.tar.gz"
    "${envs[@]}" GAME_SNAPSHOT_KEEP=1 bash "$S/game-snapshot.sh" create test3 >/dev/null 2>&1
    check "retention without a pin: snapshot showing Stardew Valley $gv kept" test -f "$d/snap/game-20250101-000000-build1000-a.tar.gz"
    check "retention without a pin: other old snapshot deleted" test ! -e "$d/snap/game-20250102-000000-build2000-b.tar.gz"

    # --- A truncated archive must fail the creation check ---
    cat > "$d/bin/tar" <<TAREOF
#!/bin/bash
# Fake tar: FAKE_TAR=truncate cuts a newly written archive in half; FAKE_TAR=failx unpacks
# part of an archive and then fails.
out=""; prev=""; create=false; extract=false
for a in "\$@"; do
    case "\$a" in -czf) create=true ;; -xzf) extract=true ;; esac
    [ "\$prev" = "-czf" ] && out="\$a"
    prev="\$a"
done
if [ "\$create" = true ] && [ "\${FAKE_TAR:-}" = truncate ]; then
    "$real_tar" "\$@"; rc=\$?
    size=\$(stat -c %s "\$out"); truncate -s \$((size / 2)) "\$out"
    exit \$rc
fi
if [ "\$extract" = true ] && [ "\${FAKE_TAR:-}" = failx ]; then
    "$real_tar" "\$@" >/dev/null 2>&1
    exit 2
fi
exec "$real_tar" "\$@"
TAREOF
    chmod +x "$d/bin/tar"
    rm -f "$d/snap"/game-*
    # enough content that half of the archive still lists game/ entries
    head -c 300000 /dev/urandom > "$d/stardewvalley/Stardew Valley.dll"
    "${envs[@]}" PATH="$d/bin:$PATH" FAKE_TAR=truncate bash "$S/game-snapshot.sh" create trunc > "$d/out.txt" 2>&1; rc=$?
    check "truncated archive: create fails (exit 1)" test "$rc" -eq 1
    check "truncated archive: broken file removed" test "$(ls "$d/snap"/game-*trunc*.tar.gz 2>/dev/null | wc -l)" -eq 0
    grep -q "快照检查失败" "$d/out.txt" && pass "truncated archive: reported" || fail "truncated archive: reported"
    "${envs[@]}" PATH="$d/bin:$PATH" bash "$S/game-snapshot.sh" create good >/dev/null 2>&1; rc=$?
    local snap; snap="$(ls "$d/snap"/game-*good*.tar.gz 2>/dev/null | head -n 1)"
    check "normal archive through the same fake tar: create exit 0" bash -c "[ $rc -eq 0 ] && [ -n '$snap' ]"

    # --- Restore: unpack into a temp folder first, swap only on success ---
    echo "v1.7.1" > "$d/stardewvalley/StardewValley"
    echo "only-in-new" > "$d/stardewvalley/new-only.txt"
    "${envs[@]}" PATH="$d/bin:$PATH" FAKE_TAR=failx bash "$S/game-snapshot.sh" restore "$(basename "$snap")" --yes > "$d/out.txt" 2>&1; rc=$?
    check "restore, extraction fails: exit 1" test "$rc" -eq 1
    check "restore, extraction fails: current game files untouched" \
        bash -c "grep -q v1.7.1 '$d/stardewvalley/StardewValley' && [ -f '$d/stardewvalley/new-only.txt' ] && [ -f '$d/stardewvalley/Stardew Valley.dll' ]"
    check "restore, extraction fails: no temp folders left" \
        bash -c "[ ! -e '$d/stardewvalley/.snapshot-restore-new' ] && [ ! -e '$d/stardewvalley/.snapshot-restore-old' ]"
    "${envs[@]}" bash "$S/game-snapshot.sh" restore "$(basename "$snap")" --yes > "$d/out.txt" 2>&1; rc=$?
    check "restore: exit 0, game files from the snapshot" bash -c "[ $rc -eq 0 ] && grep -qx v1.7 '$d/stardewvalley/StardewValley'"
    check "restore: files not in the snapshot are gone" test ! -e "$d/stardewvalley/new-only.txt"
    check "restore: steamapps manifest back" grep -q '"2000"' "$d/stardewvalley/steamapps/appmanifest_413150.acf"
    check "restore: temp folders removed" \
        bash -c "[ ! -e '$d/stardewvalley/.snapshot-restore-new' ] && [ ! -e '$d/stardewvalley/.snapshot-restore-old' ]"
    mkdir -p "$d/stardewvalley/.snapshot-restore-old"; echo keep > "$d/stardewvalley/.snapshot-restore-old/x"
    echo "v-current" > "$d/stardewvalley/StardewValley"
    "${envs[@]}" bash "$S/game-snapshot.sh" restore "$(basename "$snap")" --yes > "$d/out.txt" 2>&1; rc=$?
    check "restore with a leftover old folder: refuses (exit 1), nothing changed" \
        bash -c "[ $rc -eq 1 ] && grep -qx v-current '$d/stardewvalley/StardewValley' && [ -f '$d/stardewvalley/.snapshot-restore-old/x' ]"
    "${envs[@]}" bash "$S/game-snapshot.sh" create excl >/dev/null 2>&1
    local snap2; snap2="$(ls "$d/snap"/game-*excl*.tar.gz 2>/dev/null | head -n 1)"
    check "create: leftover restore folders are not packed" bash -c "[ -n '$snap2' ] && ! tar -tzf '$snap2' | grep -q 'snapshot-restore'"
    rm -rf "$d/stardewvalley/.snapshot-restore-old"

    # --- game-update.sh: SMAPI files checked (and reinstalled) after SteamCMD validate ---
    local g="$T/gu2"
    mkdir -p "$g/game/smapi-internal" "$g/snap" "$g/smapi/SMAPI 4.5.2 installer/internal/linux" "$g/logs"
    make_game "$g/game" 1000
    printf '#!/bin/bash\n# SMAPI launcher\nexec ./StardewModdingAPI "$@"\n' > "$g/game/StardewValley"
    echo "vanilla launcher" > "$g/game/StardewValley-original"
    echo "apphost" > "$g/game/StardewModdingAPI"; echo dll > "$g/game/StardewModdingAPI.dll"
    touch "$g/smapi/SMAPI 4.5.2 installer/internal/linux/SMAPI.Installer.dll"
    cat > "$g/steamcmd" <<SCEOF
#!/bin/bash
# like "app_update validate": the game's own launcher comes back
echo "vanilla launcher" > "$g/game/StardewValley"
printf '"AppState"\n{\n\t"buildid"\t\t"1100"\n}\n' > "$g/game/steamapps/appmanifest_413150.acf"
exit 0
SCEOF
    cat > "$g/dotnet" <<DNEOF
#!/bin/bash
read -r answer
echo "\$answer \$*" >> "$g/dotnet-calls.txt"
[ "\${FAKE_INSTALLER:-ok}" = ok ] || exit 0
printf '#!/bin/bash\n# SMAPI launcher\nexec ./StardewModdingAPI "\$@"\n' > "$g/game/StardewValley"
exit 0
DNEOF
    chmod +x "$g/steamcmd" "$g/dotnet"
    local uenv=(env GAME_DIR="$g/game" SNAPSHOT_DIR="$g/snap" SAVES_DIR="$g/none" MODSTACK_BACKUP_DIR="$g/ms"
                SMAPI_LOG_FILE="$g/none.txt" SNAPSHOT_AS_ROOT=true SNAPSHOT_SKIP_RUNNING_CHECK=true
                SNAPSHOT_SKIP_SPACE_CHECK=true GAME_BUILD_PIN_FILE="$g/logs/pin.txt" GAME_BUILD_PIN=
                STEAMCMD="$g/steamcmd" VERSIONS_FILE="$REPO/docker/versions.env"
                GAME_UPDATE_SKIP_RUNNING_CHECK=true GAME_UPDATE_AS_ROOT=true
                SMAPI_INSTALLER_DIR="$g/smapi" GAME_UPDATE_DOTNET="$g/dotnet"
                VERSION_CHECK_SCRIPT="$g/none.sh" STEAM_USERNAME=bob STEAM_PASSWORD=x)
    out="$("${uenv[@]}" bash "$S/game-update.sh" --yes 2>&1)"; rc=$?
    check "update, launcher reverted: SMAPI reinstalled, exit 0" bash -c "[ $rc -eq 0 ] && grep -q 'SMAPI launcher' '$g/game/StardewValley'"
    check "update: SMAPI installer run like entrypoint.sh (answer 1, --install --game-path)" \
        grep -q "^1 $g/smapi/SMAPI 4.5.2 installer/internal/linux/SMAPI.Installer.dll --install --game-path $g/game\$" "$g/dotnet-calls.txt"
    printf '%s' "$out" | grep -q "SMAPI 已重新安装" && pass "update: reinstall reported" || fail "update: reinstall reported"
    rm -f "$g/dotnet-calls.txt"; sleep 1
    out="$("${uenv[@]}" FAKE_INSTALLER=broken bash "$S/game-update.sh" --yes 2>&1)"; rc=$?
    check "update, reinstall does not help: exit 1 with Chinese instructions" \
        bash -c "[ $rc -eq 1 ] && printf '%s' \"\$1\" | grep -q '删除 data/game/StardewModdingAPI' && printf '%s' \"\$1\" | grep -q game-rollback" _ "$out"
    rm -f "$g/dotnet-calls.txt"; sleep 1
    out="$("${uenv[@]}" GAME_UPDATE_SMAPI_REPAIR=false bash "$S/game-update.sh" --yes 2>&1)"; rc=$?
    check "update, GAME_UPDATE_SMAPI_REPAIR=false: no reinstall, exit 1 with instructions" \
        bash -c "[ $rc -eq 1 ] && [ ! -e '$g/dotnet-calls.txt' ]"
    printf '#!/bin/bash\n# SMAPI launcher\nexec ./StardewModdingAPI "$@"\n' > "$g/game/StardewValley"
    printf '#!/bin/bash\nexit 0\n' > "$g/steamcmd"
    sleep 1
    out="$("${uenv[@]}" bash "$S/game-update.sh" --yes 2>&1)"; rc=$?
    check "update, SMAPI intact: no reinstall, exit 0" bash -c "[ $rc -eq 0 ] && [ ! -e '$g/dotnet-calls.txt' ]"
    printf '%s' "$out" | grep -q "SMAPI 文件完整" && pass "update: intact SMAPI reported" || fail "update: intact SMAPI reported"
    rm -f "$g/game/StardewModdingAPI.dll"; sleep 1
    out="$("${uenv[@]}" bash "$S/game-update.sh" --yes 2>&1)"; rc=$?
    check "update, StardewModdingAPI.dll missing and installer does not restore it: exit 1" test "$rc" -eq 1
    rm -f "$g/game/StardewModdingAPI"; rm -f "$g/dotnet-calls.txt"; sleep 1
    out="$("${uenv[@]}" bash "$S/game-update.sh" --yes 2>&1)"; rc=$?
    check "update without SMAPI installed before: no SMAPI check (entrypoint installs it)" \
        bash -c "[ $rc -eq 0 ] && [ ! -e '$g/dotnet-calls.txt' ]"
}

# stop_wait <pid>: wait for a background job, but SIGKILL it after 20 s so a broken stop
# path fails the test instead of hanging the suite. Returns the job's exit code.
stop_wait() {
    local n=0
    while kill -0 "$1" 2>/dev/null && [ "$n" -lt 20 ]; do sleep 1; n=$((n + 1)); done
    kill -0 "$1" 2>/dev/null && kill -KILL "$1" 2>/dev/null
    wait "$1"
}

# =============================================================================
test_stop_signals() {
    section "8c. docker stop: crash-monitor.sh and run-as-steam.sh pass SIGTERM on to the game"
    local d="$T/stop" rc t0 t1
    mkdir -p "$d"
    chmod 755 "$d"
    # Fake game: logs its stdin line, exits 1 s after SIGTERM (or ignores it with FAKE_IGNORE_TERM)
    cat > "$d/game.sh" <<GEOF
#!/bin/bash
echo "start \$*" >> "$d/game.log"
if [ "\${FAKE_IGNORE_TERM:-}" = true ]; then
    trap 'echo ignored >> "$d/game.log"' TERM
else
    trap 'echo term >> "$d/game.log"; sleep 1; echo clean-exit >> "$d/game.log"; exit 0' TERM
fi
[ "\${FAKE_CRASH:-}" = true ] && { echo crash >> "$d/game.log"; exit 3; }
read -r line && echo "stdin=\$line" >> "$d/game.log"
while true; do sleep 0.2; done
GEOF
    chmod 755 "$d/game.sh"
    local cenv=(env GAME_DIR="$d" GAME_CMD="$d/game.sh" PRE_GAME_START="$d/none.sh" CRASH_RESTART_DELAY=0)

    # 1. SIGTERM: forwarded, the game exits cleanly, no restart
    : > "$d/game.log"
    echo from-stdin > "$d/stdin.txt"
    "${cenv[@]}" GAME_STOP_GRACE=10 bash "$S/crash-monitor.sh" > "$d/cm.out" 2>&1 < "$d/stdin.txt" &
    local cm=$!
    sleep 1.5
    t0=$(date +%s)
    kill -TERM "$cm"; stop_wait "$cm"; rc=$?
    t1=$(date +%s)
    check "crash-monitor TERM: game got SIGTERM and exited cleanly" bash -c "grep -qx term '$d/game.log' && grep -qx clean-exit '$d/game.log'"
    check "crash-monitor TERM: game kept the script's stdin" grep -qx "stdin=from-stdin" "$d/game.log"
    check "crash-monitor TERM: exit 0, within a few seconds" bash -c "[ $rc -eq 0 ] && [ $((t1 - t0)) -le 5 ]"
    check "crash-monitor TERM: no restart afterwards" test "$(grep -c '^start' "$d/game.log")" -eq 1
    check "crash-monitor TERM: stop logged in Chinese" grep -q "收到停止信号" "$d/cm.out"

    # 2. Game ignores SIGTERM: killed after GAME_STOP_GRACE
    : > "$d/game.log"
    "${cenv[@]}" GAME_STOP_GRACE=2 FAKE_IGNORE_TERM=true bash "$S/crash-monitor.sh" > "$d/cm.out" 2>&1 < /dev/null &
    cm=$!
    sleep 1
    t0=$(date +%s)
    kill -TERM "$cm"; stop_wait "$cm"; rc=$?
    t1=$(date +%s)
    sleep 0.5
    local alive=0
    pgrep -f "$d/game.sh" >/dev/null && alive=1
    check "crash-monitor, game ignores TERM: killed after the grace period" \
        bash -c "[ $rc -eq 0 ] && [ $((t1 - t0)) -ge 2 ] && [ $((t1 - t0)) -le 6 ] && [ $alive -eq 0 ]"
    grep -q "强制结束" "$d/cm.out" && pass "crash-monitor: forced kill reported" || fail "crash-monitor: forced kill reported"

    # 3. SIGINT is handled the same way. (A background job of this script would ignore SIGINT,
    #    so the default is restored first, as run-as-steam.sh does for the real container.)
    : > "$d/game.log"
    ( trap - INT QUIT; exec "${cenv[@]}" GAME_STOP_GRACE=10 bash "$S/crash-monitor.sh" ) > "$d/cm.out" 2>&1 < /dev/null &
    cm=$!
    sleep 1
    kill -INT "$cm"
    for t0 in 1 2 3 4 5 6 7 8 9 10; do kill -0 "$cm" 2>/dev/null || break; sleep 1; done
    kill -0 "$cm" 2>/dev/null && kill -KILL "$cm"
    wait "$cm"; rc=$?
    check "crash-monitor INT: game stopped cleanly, exit 0" bash -c "[ $rc -eq 0 ] && grep -qx clean-exit '$d/game.log'"

    # 3b. GAME_STOP_GRACE=0 or 1 counts as 2: the game (1 s to exit) is not killed at once
    : > "$d/game.log"
    "${cenv[@]}" GAME_STOP_GRACE=0 bash "$S/crash-monitor.sh" > "$d/cm.out" 2>&1 < /dev/null &
    cm=$!
    sleep 1
    kill -TERM "$cm"; stop_wait "$cm"; rc=$?
    check "crash-monitor GAME_STOP_GRACE=0: treated as 2 s, game exits cleanly (no SIGKILL)" \
        bash -c "[ $rc -eq 0 ] && grep -qx clean-exit '$d/game.log' && ! grep -q '强制结束' '$d/cm.out'"
    check "crash-monitor: GAME_STOP_GRACE below 2 raised to 2" grep -q '\[ "$STOP_GRACE" -lt 2 \] && STOP_GRACE=2' "$S/crash-monitor.sh"

    # 4. A crash is still restarted (rate limit unchanged)
    : > "$d/game.log"
    "${cenv[@]}" FAKE_CRASH=true MAX_CRASH_RESTARTS=2 timeout 20 bash "$S/crash-monitor.sh" > "$d/cm.out" 2>&1 < /dev/null; rc=$?
    check "crash-monitor: crashes restarted, then gives up (exit 1)" \
        bash -c "[ $rc -eq 1 ] && [ \$(grep -c '^start' '$d/game.log') -eq 3 ]"

    # 5. run-as-steam.sh (PID 1 helper) with the real runuser: needs root and the user nobody
    if [ "$(id -u)" != "0" ] || ! id nobody >/dev/null 2>&1 || ! command -v runuser >/dev/null 2>&1; then
        skip "run-as-steam.sh: needs root, runuser and the user nobody"
        return
    fi
    # The other user cannot enter $T (mode 700): use a readable folder of its own.
    local rd; rd="$(mktemp -d /tmp/puppy-stop-XXXXXX)"; chmod 755 "$rd"
    # The game needs 3 s to exit: more than runuser alone would give it (2 s).
    sed -e "s#$d/#$rd/#g" -e 's/sleep 1; echo clean-exit/sleep 3; echo clean-exit/' "$d/game.sh" > "$rd/game.sh"
    : > "$rd/game.log"; chmod 666 "$rd/game.log"; echo via-runuser > "$rd/stdin2.txt"
    cp "$S/crash-monitor.sh" "$rd/crash-monitor.sh"; chmod 755 "$rd/crash-monitor.sh" "$rd/game.sh"
    d="$rd"
    GAME_STOP_GRACE=10 PUPPY_TEST_ALLOW_RUN_AS_USER=1 RUN_AS_USER=nobody PUPPY_TEST_RAS_STOP_MARKER="$d/mark/stop-requested" bash "$S/run-as-steam.sh" env GAME_DIR="$d" GAME_CMD="$d/game.sh" \
        PRE_GAME_START="$d/none.sh" GAME_STOP_GRACE=10 bash "$d/crash-monitor.sh" > "$T/ras.out" 2>&1 < "$d/stdin2.txt" &
    local ras=$!
    sleep 2
    t0=$(date +%s)
    kill -TERM "$ras"; stop_wait "$ras"; rc=$?
    t1=$(date +%s)
    check "run-as-steam TERM: game ran as the other user and got the stdin line" grep -qx "stdin=via-runuser" "$d/game.log"
    check "run-as-steam TERM: game exited cleanly (more than runuser's 2 s were available)" \
        bash -c "grep -qx clean-exit '$d/game.log' && [ $rc -eq 0 ] && [ $((t1 - t0)) -le 8 ]"

    # 5b. The other steam-phase programs: the Supervisor gets SIGTERM at once (with the game),
    #     a helper gets SIGTERM after the game stopped; nothing is left running.
    mkdir -p "$d/supervisor"
    : > "$d/bg.log"; chmod 666 "$d/bg.log"
    cat > "$d/supervisor/index.js" <<SEOF
#!/bin/bash
trap 'echo "sup-term \$(date +%s%N)" >> "$d/bg.log"; sleep 0.5; echo sup-done >> "$d/bg.log"; exit 0' TERM
echo sup-start >> "$d/bg.log"
while true; do sleep 0.2; done
SEOF
    cat > "$d/helper.sh" <<HEOF
#!/bin/bash
trap 'echo "helper-term \$(date +%s%N)" >> "$d/bg.log"; exit 0' TERM
while true; do sleep 0.2; done
HEOF
    cat > "$d/phase.sh" <<PEOF
#!/bin/bash
bash "$d/supervisor/index.js" &
bash "$d/helper.sh" &
exec bash "$d/crash-monitor.sh"
PEOF
    chmod 755 "$d/supervisor" "$d/supervisor/index.js" "$d/helper.sh" "$d/phase.sh"
    : > "$d/game.log"
    GAME_STOP_GRACE=10 PUPPY_TEST_ALLOW_RUN_AS_USER=1 RUN_AS_USER=nobody PUPPY_TEST_RAS_STOP_MARKER="$d/mark/stop-requested" bash "$S/run-as-steam.sh" env GAME_DIR="$d" GAME_CMD="$d/game.sh" \
        PRE_GAME_START="$d/none.sh" GAME_STOP_GRACE=10 bash "$d/phase.sh" > "$T/ras2.out" 2>&1 < /dev/null &
    ras=$!
    sleep 2
    kill -TERM "$ras"; stop_wait "$ras"; rc=$?
    sleep 0.3
    local sup_t helper_t game_clean
    sup_t="$(sed -n 's/^sup-term //p' "$d/bg.log")"
    helper_t="$(sed -n 's/^helper-term //p' "$d/bg.log")"
    check "run-as-steam TERM: the Supervisor got SIGTERM and finished its shutdown" \
        bash -c "[ -n '$sup_t' ] && grep -qx sup-done '$d/bg.log'"
    check "run-as-steam TERM: Supervisor signalled at once (before the game finished; helper only after)" \
        bash -c "[ -n '$sup_t' ] && [ -n '$helper_t' ] && [ '$sup_t' -lt '$helper_t' ]"
    check "run-as-steam TERM: other steam-phase helpers get SIGTERM too" test -n "$helper_t"
    check "run-as-steam TERM: game still stopped cleanly, exit 0" bash -c "[ $rc -eq 0 ] && grep -qx clean-exit '$d/game.log'"
    check "run-as-steam TERM: no steam-phase process left running" \
        bash -c "! pgrep -f '$d/(supervisor/index.js|helper.sh|game.sh)' >/dev/null"
    pkill -KILL -f "$d/(supervisor/index.js|helper.sh|game.sh)" 2>/dev/null

    # 5c. The steam phase ends by itself (no docker stop): the Supervisor and the helpers, which
    #     are no longer below runuser by then, get SIGTERM and time to finish; the exit code stays.
    cat > "$d/phase2.sh" <<PEOF
#!/bin/bash
bash "$d/supervisor/index.js" &
bash "$d/helper.sh" &
sleep 3
exit 7
PEOF
    chmod 755 "$d/phase2.sh"
    : > "$d/bg.log"
    t0=$(date +%s)
    mkdir -p "$d/mark"; chmod 755 "$d/mark"; rm -f "$d/mark/stop-requested"
    GAME_STOP_GRACE=10 PUPPY_TEST_ALLOW_RUN_AS_USER=1 RUN_AS_USER=nobody PUPPY_TEST_RAS_STOP_MARKER="$d/mark/stop-requested" \
        timeout 30 bash "$S/run-as-steam.sh" bash "$d/phase2.sh" > "$T/ras3.out" 2>&1 < /dev/null; rc=$?
    t1=$(date +%s)
    sleep 0.3
    check "run-as-steam, steam phase exits by itself: exit code kept (7), within a few seconds" \
        bash -c "[ $rc -eq 7 ] && [ $((t1 - t0)) -le 12 ]"
    check "run-as-steam, steam phase exits by itself: Supervisor got SIGTERM and finished its shutdown" \
        bash -c "grep -q '^sup-term ' '$d/bg.log' && grep -qx sup-done '$d/bg.log'"
    check "run-as-steam, steam phase exits by itself: helpers got SIGTERM, nothing left running" \
        bash -c "grep -q '^helper-term ' '$d/bg.log' && ! pgrep -f '$d/(supervisor/index.js|helper.sh)' >/dev/null"
    check "run-as-steam, steam phase exits by itself: no stop marker (the Supervisor may count the exit)" test ! -e "$d/mark/stop-requested"
    pkill -KILL -f "$d/(supervisor/index.js|helper.sh|game.sh)" 2>/dev/null

    # 5d. Long uptime (round-5 finding): the remembered list holds only processes that still run
    #     (helper loops start a new `sleep` all the time), each scan is one `ps` call, and on
    #     docker stop the game is signalled before the other processes are looked up.
    cat > "$d/loop.sh" <<LEOF
#!/bin/bash
trap 'exit 0' TERM
while true; do sleep 0.05; done
LEOF
    cat > "$d/phase3.sh" <<PEOF
#!/bin/bash
bash "$d/supervisor/index.js" &
for i in 1 2 3 4; do bash "$d/loop.sh" & done
exec bash "$d/crash-monitor.sh"
PEOF
    chmod 755 "$d/loop.sh" "$d/phase3.sh"
    : > "$d/game.log"; : > "$d/bg.log"
    GAME_STOP_GRACE=10 PUPPY_TEST_ALLOW_RUN_AS_USER=1 RUN_AS_USER=nobody PUPPY_TEST_RAS_STOP_MARKER="$d/mark/stop-requested" PUPPY_TEST_RAS_TRACE=1 PUPPY_TEST_RAS_SCAN_INTERVAL=0.2 \
        bash "$S/run-as-steam.sh" env GAME_DIR="$d" GAME_CMD="$d/game.sh" PRE_GAME_START="$d/none.sh" GAME_STOP_GRACE=10 \
        bash "$d/phase3.sh" > "$T/ras4.out" 2>&1 < /dev/null &
    ras=$!
    sleep 4
    kill -TERM "$ras"; stop_wait "$ras"; rc=$?
    sleep 0.3
    local scans maxseen sig_t col_t
    scans="$(grep -c '^ras-trace seen=' "$T/ras4.out")"
    maxseen="$(sed -n 's/^ras-trace seen=\([0-9]*\) .*/\1/p' "$T/ras4.out" | sort -n | tail -n 1)"
    sig_t="$(sed -n 's/^ras-trace game-signalled //p' "$T/ras4.out")"
    col_t="$(sed -n 's/^ras-trace collected=[0-9]* //p' "$T/ras4.out")"
    check "run-as-steam, long uptime: many scans while short-lived helper processes come and go ($scans scans)" \
        test "${scans:-0}" -ge 10
    check "run-as-steam, long uptime: remembered list stays at the running processes (max ${maxseen:-?}, not every sleep ever seen)" \
        bash -c "[ -n '$maxseen' ] && [ '$maxseen' -le 20 ]"
    check "run-as-steam, long uptime: on stop the game is signalled before the other processes are looked up" \
        bash -c "[ -n '$sig_t' ] && [ -n '$col_t' ] && [ '$sig_t' -le '$col_t' ] && grep -n 'ras-trace' '$T/ras4.out' | grep -A1 game-signalled | grep -q collected="
    check "run-as-steam, long uptime: game and Supervisor still stop cleanly, nothing left running" \
        bash -c "[ $rc -eq 0 ] && grep -qx clean-exit '$d/game.log' && grep -qx sup-done '$d/bg.log' && ! pgrep -f '$d/(supervisor/index.js|loop.sh|game.sh)' >/dev/null"
    check "run-as-steam: one ps call per scan (no recursive pgrep, no ps per process)" \
        bash -c "! grep -q 'ras_descendants\|ps -o uid= -p' '$S/run-as-steam.sh' && grep -q 'ps -e -o pid=,ppid=,uid=,args=' '$S/run-as-steam.sh'"
    pkill -KILL -f "$d/(supervisor/index.js|loop.sh|game.sh)" 2>/dev/null

    # 5e. Round-6 finding: no Supervisor running (SUPERVISOR_ENABLED=false, or the Supervisor
    #     waiting to be started again). The scan then finds no Supervisor; that must not make every
    #     steam-phase process (Xvfb, web panel, crash-monitor.sh's stop watchdog) count as one.
    #     Helpers still get SIGTERM only after the game stopped, and a game that ignores SIGTERM is
    #     still killed by crash-monitor.sh after GAME_STOP_GRACE (not only at the helper stage).
    cat > "$d/game5.sh" <<GEOF
#!/bin/bash
if [ "\${FAKE_IGNORE_TERM:-}" = true ]; then
    trap 'echo "game-ignored \$(date +%s%N)" >> "$d/bg.log"' TERM
else
    trap 'echo "game-term \$(date +%s%N)" >> "$d/bg.log"; [ -f "$d/mark/stop-requested" ] && echo marker-at-game-term >> "$d/bg.log"; sleep 2; echo "game-exit \$(date +%s%N)" >> "$d/bg.log"; exit 0' TERM
fi
while true; do sleep 0.2; done
GEOF
    cat > "$d/phase5.sh" <<PEOF
#!/bin/bash
bash "$d/helper.sh" &
exec bash "$d/crash-monitor.sh"
PEOF
    chmod 755 "$d/game5.sh" "$d/phase5.sh"
    : > "$d/bg.log"
    # Stop marker (round 6, for the Supervisor): a stale one from an earlier run is removed at
    # start; on docker stop it is written before the game gets SIGTERM.
    mkdir -p "$d/mark"; chmod 755 "$d/mark"; echo stale > "$d/mark/stop-requested"
    GAME_STOP_GRACE=10 PUPPY_TEST_ALLOW_RUN_AS_USER=1 RUN_AS_USER=nobody PUPPY_TEST_RAS_STOP_MARKER="$d/mark/stop-requested" PUPPY_TEST_RAS_TRACE=1 \
        bash "$S/run-as-steam.sh" env GAME_DIR="$d" GAME_CMD="$d/game5.sh" \
        PRE_GAME_START="$d/none.sh" GAME_STOP_GRACE=10 bash "$d/phase5.sh" > "$T/ras5.out" 2>&1 < /dev/null &
    ras=$!
    sleep 2
    check "run-as-steam: a stop marker left by an earlier run is removed at start" test ! -e "$d/mark/stop-requested"
    kill -TERM "$ras"; stop_wait "$ras"; rc=$?
    sleep 0.3
    check "run-as-steam: docker stop writes the stop marker before the game gets SIGTERM" \
        bash -c "grep -qx marker-at-game-term '$d/bg.log' && grep -qx TERM '$d/mark/stop-requested'"
    # Round 7: the check above also passes when the marker is written right after the signal (the
    # game's trap runs only after its current `sleep`). The trace order and the order of the two
    # statements in ras_stop catch a swap.
    check "run-as-steam: trace shows marker-written before game-signalled" \
        bash -c "grep -o 'ras-trace \(marker-written\|game-signalled\)' '$T/ras5.out' | tr '\n' ' ' | grep -qx 'ras-trace marker-written ras-trace game-signalled '"
    check "run-as-steam: in ras_stop the marker is written before the first signal to the game (statement order)" \
        bash -c "awk '/^ras_stop\(\)/{f=1} f && /ras_mark_stop \"\\\$1\"/ && !m{m=NR} f && /kill -\"\\\$1\"/ && !k{k=NR} f && /^}/{exit} END{exit !(m && k && m < k)}' '$S/run-as-steam.sh'"
    local game_exit_t
    game_exit_t="$(sed -n 's/^game-exit //p' "$d/bg.log")"
    helper_t="$(sed -n 's/^helper-term //p' "$d/bg.log")"
    check "run-as-steam without a Supervisor: game stopped cleanly, exit 0" bash -c "[ $rc -eq 0 ] && [ -n '$game_exit_t' ]"
    check "run-as-steam without a Supervisor: helpers get SIGTERM only after the game exited" \
        bash -c "[ -n '$helper_t' ] && [ -n '$game_exit_t' ] && [ '$helper_t' -gt '$game_exit_t' ]"
    check "run-as-steam without a Supervisor: nothing left running" bash -c "! pgrep -f '$d/(helper.sh|game5.sh)' >/dev/null"
    pkill -KILL -f "$d/(helper.sh|game5.sh)" 2>/dev/null

    : > "$d/bg.log"
    t0=$(date +%s)
    GAME_STOP_GRACE=2 PUPPY_TEST_ALLOW_RUN_AS_USER=1 RUN_AS_USER=nobody PUPPY_TEST_RAS_STOP_MARKER="$d/mark/stop-requested" bash "$S/run-as-steam.sh" env GAME_DIR="$d" GAME_CMD="$d/game5.sh" \
        PRE_GAME_START="$d/none.sh" GAME_STOP_GRACE=2 FAKE_IGNORE_TERM=true bash "$d/phase5.sh" > "$T/ras6.out" 2>&1 < /dev/null &
    ras=$!
    sleep 2
    t0=$(date +%s)
    kill -TERM "$ras"; stop_wait "$ras"; rc=$?
    t1=$(date +%s)
    sleep 0.3
    local ign_t
    ign_t="$(sed -n 's/^game-ignored //p' "$d/bg.log" | head -n 1)"
    helper_t="$(sed -n 's/^helper-term //p' "$d/bg.log")"
    check "run-as-steam without a Supervisor, game ignores SIGTERM: crash-monitor.sh kills it after GAME_STOP_GRACE (exit 0, $((t1 - t0)) s, not the 12 s fallback)" \
        bash -c "[ $rc -eq 0 ] && [ -n '$ign_t' ] && [ $((t1 - t0)) -le 7 ] && grep -q '游戏 2 秒内没有退出' '$T/ras6.out' && ! grep -q '等待超时' '$T/ras6.out'"
    check "run-as-steam without a Supervisor, game ignores SIGTERM: helpers signalled at least 2 s after the game" \
        bash -c "[ -n '$helper_t' ] && [ -n '$ign_t' ] && [ \$(( ($helper_t - $ign_t) / 1000000 )) -ge 1900 ]"
    check "run-as-steam without a Supervisor, game ignores SIGTERM: nothing left running" \
        bash -c "! pgrep -f '$d/(helper.sh|game5.sh)' >/dev/null"
    pkill -KILL -f "$d/(helper.sh|game5.sh)" 2>/dev/null

    # 5f. Round-7 finding: the marker folder is root's own but others may write it (a tmpfs mounted
    #     there is 1777 by default). The steam user must not get root to write through a symlink or
    #     to block on a FIFO at the marker path; group/other write is taken away at start, and the
    #     marker is written only when nothing is at its path.
    local mcase_rc mcase_t plant_rc
    ras_marker_case() { # $1 folder mode, $2 command run once the steam phase is up (sets plant_rc)
        rm -rf "$d/mark2"; mkdir "$d/mark2"; chmod "$1" "$d/mark2"
        echo original > "$d/victim"; chmod 644 "$d/victim"
        : > "$d/bg.log"
        GAME_STOP_GRACE=10 PUPPY_TEST_ALLOW_RUN_AS_USER=1 RUN_AS_USER=nobody PUPPY_TEST_RAS_STOP_MARKER="$d/mark2/stop-requested" PUPPY_TEST_RAS_TRACE=1 \
            bash "$S/run-as-steam.sh" env GAME_DIR="$d" GAME_CMD="$d/game5.sh" \
            PRE_GAME_START="$d/none.sh" GAME_STOP_GRACE=10 bash "$d/phase5.sh" > "$T/rasm.out" 2>&1 < /dev/null &
        ras=$!
        sleep 2
        plant_rc=0; eval "$2" >/dev/null 2>&1 || plant_rc=$?
        local s0; s0=$(date +%s)
        kill -TERM "$ras"; stop_wait "$ras"; mcase_rc=$?
        mcase_t=$(( $(date +%s) - s0 ))
        sleep 0.3
        pkill -KILL -f "$d/(helper.sh|game5.sh)" 2>/dev/null
    }
    ras_marker_case 0777 'runuser -u nobody -- ln -s "$d/victim" "$d/mark2/stop-requested"'
    check "run-as-steam, marker folder 0777: group/other write taken away at start (mode now $(stat -c %a "$d/mark2"))" \
        bash -c "[ \$(( 8#\$(stat -c %a '$d/mark2') & 8#022 )) -eq 0 ] && grep -q 'chmod go-w' '$T/rasm.out'"
    check "run-as-steam, marker folder 0777: the steam user cannot put a symlink there, root does not write through one" \
        bash -c "[ $plant_rc -ne 0 ] && grep -qx original '$d/victim' && grep -qx TERM '$d/mark2/stop-requested' && [ ! -L '$d/mark2/stop-requested' ]"
    check "run-as-steam, marker folder 0777: stop still clean (exit 0, ${mcase_t} s)" \
        bash -c "[ $mcase_rc -eq 0 ] && grep -q '^game-exit ' '$d/bg.log' && [ $mcase_t -le 8 ]"
    ras_marker_case 0777 'runuser -u nobody -- mkfifo "$d/mark2/stop-requested"'
    check "run-as-steam, marker folder 0777: the steam user cannot put a FIFO there, the stop does not block (${mcase_t} s)" \
        bash -c "[ $plant_rc -ne 0 ] && [ ! -p '$d/mark2/stop-requested' ] && [ $mcase_rc -eq 0 ] && grep -q '^game-term ' '$d/bg.log' && [ $mcase_t -le 8 ]"
    # Something at the marker path anyway (put there by root here, standing in for any way the
    # folder check could be missed): not followed, not opened, not replaced.
    ras_marker_case 0755 'ln -s "$d/victim" "$d/mark2/stop-requested"'
    check "run-as-steam: a symlink at the marker path is not written through (victim unchanged, logged)" \
        bash -c "grep -qx original '$d/victim' && [ -L '$d/mark2/stop-requested' ] && grep -q '停止标记的位置已经有别的东西' '$T/rasm.out' && ! grep -q 'ras-trace marker-written' '$T/rasm.out'"
    check "run-as-steam: a symlink at the marker path: the game still stops cleanly (exit 0, ${mcase_t} s)" \
        bash -c "[ $mcase_rc -eq 0 ] && grep -q '^game-exit ' '$d/bg.log' && [ $mcase_t -le 8 ]"
    ras_marker_case 0755 'mkfifo "$d/mark2/stop-requested"'
    check "run-as-steam: a FIFO at the marker path does not block the stop (game signalled, exit 0, ${mcase_t} s)" \
        bash -c "[ $mcase_rc -eq 0 ] && grep -q '^game-term ' '$d/bg.log' && grep -q '^game-exit ' '$d/bg.log' && [ $mcase_t -le 8 ] && grep -q 'ras-trace game-signalled' '$T/rasm.out'"
    unset -f ras_marker_case
    rm -rf "$d/mark2" "$d/victim"

    check "run-as-steam: GAME_STOP_GRACE=0 falls back to exec runuser" grep -q 'exec runuser -u "$RAS_USER" -- "$@"' "$S/run-as-steam.sh"
    check "entrypoint: root phase execs the root-owned run-as-steam.sh (runuser kept as fallback)" \
        bash -c "grep -q 'exec \"\$PUPPY_ROOT_LIB_DIR/run-as-steam.sh\" env DISPLAY=' '$S/entrypoint.sh' && grep -q 'exec runuser -u steam -- env DISPLAY=' '$S/entrypoint.sh'"

    # RUN_AS_USER from the environment is ignored without the test-only flag (target: steam).
    local out
    # Without the test flag the real stop-marker folder (/run/puppy-stardew) is used: remove it
    # afterwards when this test made it.
    local had_run_dir=false; [ -e /run/puppy-stardew ] && had_run_dir=true
    out="$(RUN_AS_USER=nobody GAME_STOP_GRACE=0 bash "$S/run-as-steam.sh" id -un 2>&1)"
    [ "$had_run_dir" = false ] && rmdir /run/puppy-stardew 2>/dev/null
    check "run-as-steam: RUN_AS_USER ignored without PUPPY_TEST_ALLOW_RUN_AS_USER=1" \
        bash -c "printf '%s' \"\$1\" | grep -q '忽略 RUN_AS_USER' && ! printf '%s' \"\$1\" | grep -qx nobody" _ "$out"
    out="$(PUPPY_TEST_ALLOW_RUN_AS_USER=1 RUN_AS_USER=nobody PUPPY_TEST_RAS_STOP_MARKER="$d/mark/stop-requested" GAME_STOP_GRACE=0 bash "$S/run-as-steam.sh" id -un 2>&1)"
    check "run-as-steam: RUN_AS_USER honoured with the test-only flag" test "$out" = nobody
    PUPPY_TEST_ALLOW_RUN_AS_USER=1 RUN_AS_USER=root GAME_STOP_GRACE=0 bash "$S/run-as-steam.sh" true > "$T/ras-root.out" 2>&1; rc=$?
    check "run-as-steam: refuses to run the steam phase as root (exit 2)" \
        bash -c "[ $rc -eq 2 ] && grep -q '拒绝以 root 运行' '$T/ras-root.out'"
    rm -rf "$rd"
}

# =============================================================================
# Root phase: no root mkdir/chown/chmod through a symlink anywhere in a path (finding: steam can
# replace /home/steam/.local), hard links not chowned, /tmp/.X11-unix made safe, runtime.env
# symlink not read.
test_root_paths() {
    local lib="$1" d="$T/rootpaths" out
    mkdir -p "$d/real/sub"
    ln -s "$d/real" "$d/link"
    check "puppy_path_is_literal: plain path (also one that does not exist yet)" \
        bash -c ". '$lib'; puppy_path_is_literal '$d/real/sub' && puppy_path_is_literal '$d/real/new/deeper'"
    check "puppy_path_is_literal: a symlink in the middle of the path refused" bash -c ". '$lib'; ! puppy_path_is_literal '$d/link/sub'"
    check "puppy_path_is_literal: a symlink as the last part refused" bash -c ". '$lib'; ! puppy_path_is_literal '$d/link'"
    check "puppy_path_is_literal: relative, .. and // refused" \
        bash -c ". '$lib'; ! puppy_path_is_literal 'real/sub' && ! puppy_path_is_literal '$d/real/../real' && ! puppy_path_is_literal '$d//real'"

    # runtime.env behind a symlink: root does not read it.
    printf 'RESOLUTION_WIDTH=1999\n' > "$d/real/runtime.env"
    out="$(env -i PATH=/usr/bin:/bin bash -c ". '$lib'; load_panel_env_overrides '$d/link/runtime.env' root; echo W=\${RESOLUTION_WIDTH:-none}" 2>&1)"
    check "runtime.env as root: not read through a symlinked path" \
        bash -c "printf '%s' \"\$1\" | grep -q 'W=none' && printf '%s' \"\$1\" | grep -q '符号链接'" _ "$out"
    out="$(env -i PATH=/usr/bin:/bin bash -c ". '$lib'; load_panel_env_overrides '$d/link/runtime.env' all; echo W=\$RESOLUTION_WIDTH" 2>&1)"
    check "runtime.env as steam (mode all): symlinked path still read" test "$out" = "W=1999"

    if [ "$(id -u)" != "0" ]; then
        skip "root path hardening: needs root"
        return
    fi
    # The attack: steam replaces /home/steam/.local with its own folder where share -> a root folder.
    local home="$d/home" victim="$d/victim"
    mkdir -p "$victim/puppy-stardew/logs" "$home/.local-evil"
    echo root-script > "$victim/script.sh"
    chown -R 0:0 "$victim"; chmod 755 "$victim"
    ln -s "$victim" "$home/.local-evil/share"
    mv "$home/.local-evil" "$home/.local"
    local base="$home/.local/share/puppy-stardew"
    out="$(bash -c ". '$lib'; puppy_root_mkdir '$base' && puppy_root_mkdir '$base/logs' '$base/backups'; puppy_root_chown_tree '$base'" 2>&1)"
    check "root mkdir/chown: symlinked parent (.local/share -> root folder) skipped with a warning" \
        bash -c "printf '%s' \"\$1\" | grep -q '符号链接' && [ ! -e '$victim/puppy-stardew/backups' ]" _ "$out"
    check "root mkdir/chown: nothing behind the symlink chowned" \
        bash -c "[ -z \"\$(find '$victim' ! -uid 0)\" ]"
    out="$(HG_BASE_DIR="$base" HG_RUN_DIR="$base/run" HG_DATA_DIR="$base/logs/hostguard" \
        SUPERVISOR_DATA_DIR_EFFECTIVE="$base/logs/supervisor" bash -c ". '$lib'; prepare_hostguard_dirs" 2>&1)"
    check "prepare_hostguard_dirs (root): base path with a symlink -> nothing created or chowned" \
        bash -c "printf '%s' \"\$1\" | grep -q 'HostGuard' && [ ! -e '$victim/puppy-stardew/run' ] && [ ! -e '$victim/puppy-stardew/logs/hostguard' ] && [ -z \"\$(find '$victim' ! -uid 0)\" ]" _ "$out"

    # A real base: run/commands is a symlink to an outside folder -> done/failed not created there.
    local base2="$d/home2/.local/share/puppy-stardew" outside="$d/outside2"
    mkdir -p "$base2/run" "$outside"
    ln -s "$outside" "$base2/run/commands"
    HG_BASE_DIR="$base2" HG_RUN_DIR="$base2/run" HG_DATA_DIR="$base2/logs/hostguard" \
        SUPERVISOR_DATA_DIR_EFFECTIVE="$base2/logs/supervisor" bash -c ". '$lib'; prepare_hostguard_dirs" >/dev/null 2>&1
    check "prepare_hostguard_dirs (root): run/commands symlink -> no done/failed created behind it" \
        bash -c "[ ! -e '$outside/done' ] && [ ! -e '$outside/failed' ] && [ \"\$(stat -c %u '$outside')\" = 0 ]"
    check "prepare_hostguard_dirs (root): data folders still created and given to 1000" \
        bash -c "[ \"\$(stat -c %u '$base2/logs/hostguard')\" = 1000 ] && [ \"\$(stat -c %a '$base2/run')\" = 700 ] && [ -d '$base2/backups/hostguard' ]"

    # Hard link to a root file on the same file system: not chowned.
    echo secret > "$d/rootfile"; chown 0:0 "$d/rootfile"
    mkdir -p "$base2/logs/x"
    ln "$d/rootfile" "$base2/logs/x/hardlink"
    echo mine > "$base2/logs/x/plain"
    out="$(bash -c ". '$lib'; puppy_root_chown_tree '$base2'" 2>&1)"
    check "puppy_root_chown_tree: hard-linked file not chowned (warning), plain file chowned" \
        bash -c "[ \"\$(stat -c %u '$d/rootfile')\" = 0 ] && [ \"\$(stat -c %u '$base2/logs/x/plain')\" = 1000 ] && printf '%s' \"\$1\" | grep -q '硬链接'" _ "$out"

    # /tmp/.X11-unix: symlink removed (target untouched), foreign folder moved aside, root folder kept.
    local x="$d/x11" tgt="$d/x11-target"
    mkdir -p "$tgt"; chmod 755 "$tgt"
    ln -s "$tgt" "$x"
    bash -c ". '$lib'; prepare_x11_socket_dir '$x'" >/dev/null 2>&1; rc=$?
    check "prepare_x11_socket_dir: symlink replaced by a root folder 1777, link target not chmodded" \
        bash -c "[ $rc -eq 0 ] && [ ! -L '$x' ] && [ -d '$x' ] && [ \"\$(stat -c %a '$x')\" = 1777 ] && [ \"\$(stat -c %u '$x')\" = 0 ] && [ \"\$(stat -c %a '$tgt')\" = 755 ]"
    rm -rf "$x"; mkdir "$x"; chown 1000:1000 "$x"; touch "$x/X99"
    bash -c ". '$lib'; prepare_x11_socket_dir '$x'" >/dev/null 2>&1; rc=$?
    check "prepare_x11_socket_dir: folder owned by steam moved aside, new root folder made" \
        bash -c "[ $rc -eq 0 ] && [ \"\$(stat -c %u '$x')\" = 0 ] && [ ! -e '$x/X99' ] && ls -d '$x'.old-* >/dev/null 2>&1"
    chmod 700 "$x"
    bash -c ". '$lib'; prepare_x11_socket_dir '$x'" >/dev/null 2>&1; rc=$?
    check "prepare_x11_socket_dir: existing root folder kept, mode set to 1777" \
        bash -c "[ $rc -eq 0 ] && [ \"\$(stat -c %a '$x')\" = 1777 ]"
    rm -rf "$x" "$x".old-*; echo file > "$x"
    bash -c ". '$lib'; prepare_x11_socket_dir '$x'" >/dev/null 2>&1; rc=$?
    check "prepare_x11_socket_dir: a plain file in its place is replaced by the folder" bash -c "[ $rc -eq 0 ] && [ -d '$x' ]"
}

# =============================================================================
# ep_fn <name>: one function of entrypoint.sh, to be sourced on its own.
ep_fn() { awk -v n="$1" '$0 ~ "^" n "\\(\\) \\{" {p=1} p {print} p && /^}/ {exit}' "$S/entrypoint.sh"; }

test_root_phase() {
    section "8d. Root phase hardening (entrypoint.sh, Dockerfile, docker-compose.yml)"
    local d="$T/rootphase" lib="$T/rootphase-lib.sh" out
    mkdir -p "$d"
    {
        echo 'log_warn() { echo "WARN $1"; }'
        echo ". '$S/deploy-lib.sh'"
        sed -n '/^ROOT_PHASE_ENV_KEYS=/,/"$/p' "$S/entrypoint.sh"
        ep_fn load_panel_env_overrides
        ep_fn hg_dir_under_base
        ep_fn prepare_hostguard_dirs
        ep_fn prepare_x11_socket_dir
    } > "$lib"
    check "root phase: helper functions found in entrypoint.sh" \
        bash -c "grep -q '^prepare_hostguard_dirs()' '$lib' && grep -q '^hg_dir_under_base()' '$lib' && grep -q '^prepare_x11_socket_dir()' '$lib' && grep -q 'ROOT_PHASE_ENV_KEYS=' '$lib'"

    # runtime.env (steam-writable) is read as data; as root only the allowlisted keys are used.
    cat > "$d/runtime.env" <<'EOF2'
RESOLUTION_WIDTH=1600
GAME_STOP_GRACE=25
PATH=/tmp/evil
LD_PRELOAD=/tmp/evil.so
RUN_AS_USER=root
HOSTGUARD_RUN_DIR=/etc
VNC_PASSWORD=from-file
EVIL=$(touch /tmp/puppy-rootphase-pwned)
EOF2
    rm -f /tmp/puppy-rootphase-pwned
    out="$(env -i PATH=/usr/bin:/bin bash -c ". '$lib'; load_panel_env_overrides '$d/runtime.env' root
        echo \"W=\$RESOLUTION_WIDTH G=\$GAME_STOP_GRACE P=\$PATH L=\${LD_PRELOAD:-none} U=\${RUN_AS_USER:-none} H=\${HOSTGUARD_RUN_DIR:-none} V=\${VNC_PASSWORD:-none} E=\${EVIL:-none}\"" 2>&1)"
    check "runtime.env as root: allowlisted keys used (RESOLUTION_WIDTH, GAME_STOP_GRACE)" \
        bash -c "printf '%s' \"\$1\" | grep -q 'W=1600 G=25 '" _ "$out"
    check "runtime.env as root: PATH, LD_PRELOAD, RUN_AS_USER, HOSTGUARD_RUN_DIR and other keys not used" \
        bash -c "printf '%s' \"\$1\" | grep -q ' L=none U=none H=none V=none E=none' && ! printf '%s' \"\$1\" | grep -q 'P=[^ ]*/tmp/evil'" _ "$out"
    check "runtime.env as root: skipped risky keys are logged" \
        bash -c "printf '%s' \"\$1\" | grep -q 'root 阶段不读取.*PATH LD_PRELOAD RUN_AS_USER HOSTGUARD_RUN_DIR'" _ "$out"
    check "runtime.env: never executed (no command substitution)" test ! -e /tmp/puppy-rootphase-pwned
    out="$(env -i PATH=/usr/bin:/bin bash -c ". '$lib'; load_panel_env_overrides '$d/runtime.env' all; echo \"V=\$VNC_PASSWORD H=\$HOSTGUARD_RUN_DIR E=\$EVIL\"")"
    check "runtime.env as steam (mode all): every key loaded as plain text" \
        test "$out" = 'V=from-file H=/etc E=$(touch /tmp/puppy-rootphase-pwned)'
    check "entrypoint: runtime.env mode follows the user (root -> allowlist)" \
        grep -q 'if \[ "$(id -u)" = "0" \]; then mode=root; else mode=all; fi' "$S/entrypoint.sh"
    check "entrypoint: runtime.env is never sourced" bash -c "! grep -Eq '^[[:space:]]*(\.|source)[[:space:]].*(PANEL_ENV_FILE|runtime\.env)' '$S/entrypoint.sh'"

    # Folders from HOSTGUARD_RUN_DIR / HOSTGUARD_DATA_DIR / SUPERVISOR_DATA_DIR
    local base="$d/base" outside="$d/outside"
    mkdir -p "$base" "$outside/sub"
    touch "$outside/sub/victim"
    ln -s "$outside" "$base/link"
    check "hg_dir_under_base: plain folder inside the base" bash -c ". '$lib'; hg_dir_under_base '$base/run' '$base'"
    check "hg_dir_under_base: symlink pointing outside refused" bash -c ". '$lib'; ! hg_dir_under_base '$base/link/sub' '$base'"
    check "hg_dir_under_base: .. escaping the base refused" bash -c ". '$lib'; ! hg_dir_under_base '$base/../outside' '$base'"
    check "hg_dir_under_base: the base itself and relative paths refused" \
        bash -c ". '$lib'; ! hg_dir_under_base '$base' '$base' && ! hg_dir_under_base 'run' '$base'"
    if [ "$(id -u)" = "0" ]; then
        # As root: the folder behind the symlink is neither created nor chowned; a symlink inside
        # an accepted folder is not followed by chown.
        mkdir -p "$base/data"
        ln -s "$outside/sub/victim" "$base/data/link-to-victim"
        out="$(HG_BASE_DIR="$base" HG_RUN_DIR="$base/run" HG_DATA_DIR="$base/data" \
            SUPERVISOR_DATA_DIR_EFFECTIVE="$base/link/sup" bash -c ". '$lib'; prepare_hostguard_dirs" 2>&1)"
        check "prepare_hostguard_dirs (root): folder outside the base skipped and logged" \
            bash -c "printf '%s' \"\$1\" | grep -q '不处理目录 $base/link/sup'" _ "$out"
        check "prepare_hostguard_dirs (root): nothing created outside the base" test ! -e "$outside/sup"
        check "prepare_hostguard_dirs (root): run dir created, owned by 1000, mode 700" \
            bash -c "[ -d '$base/run/commands/done' ] && [ \"\$(stat -c %u '$base/run')\" = 1000 ] && [ \"\$(stat -c %a '$base/run')\" = 700 ]"
        check "prepare_hostguard_dirs (root): data dir chowned to 1000" test "$(stat -c %u "$base/data")" = 1000
        check "prepare_hostguard_dirs (root): chown does not follow a symlink inside" \
            bash -c "[ \"\$(stat -c %u '$outside/sub/victim')\" = 0 ] && [ \"\$(stat -c %u '$outside')\" = 0 ]"
        # Run dir that is a symlink to an outside folder: skipped, and chmod 700 not applied there.
        chmod 755 "$outside"
        rm -rf "$base/run2"; ln -s "$outside" "$base/run2"
        HG_BASE_DIR="$base" HG_RUN_DIR="$base/run2" HG_DATA_DIR="$base/data" \
            SUPERVISOR_DATA_DIR_EFFECTIVE="$base/sup" bash -c ". '$lib'; prepare_hostguard_dirs" >/dev/null 2>&1
        check "prepare_hostguard_dirs (root): symlinked run dir neither chowned nor chmodded" \
            bash -c "[ \"\$(stat -c %a '$outside')\" = 755 ] && [ \"\$(stat -c %u '$outside')\" = 0 ] && [ ! -e '$outside/commands' ]"
    else
        skip "prepare_hostguard_dirs as root: needs root"
    fi
    check "entrypoint: root phase uses the checked helpers (no plain chown -R)" \
        bash -c "grep -q 'puppy_root_chown_tree \"\$HG_BASE_DIR\" /home/steam/web-panel/data' '$S/entrypoint.sh' && ! grep -Eq 'chown -R' '$S/entrypoint.sh'"
    check "init-container: sources deploy-lib.sh and uses the checked helpers (no plain chown -R)" \
        bash -c "grep -q 'deploy-lib.sh' '$S/init-container.sh' && grep -q 'puppy_root_mkdir' '$S/init-container.sh' && grep -q 'puppy_root_chown_tree' '$S/init-container.sh' && ! grep -Eq 'chown -R' '$S/init-container.sh'"
    check "init-container: no GPU folders made in the steam home or /tmp any more" \
        bash -c "! grep -q 'share/xorg' '$S/init-container.sh' && ! grep -q 'X11-unix' '$S/init-container.sh'"
    check "entrypoint: Xorg log always in /var/log (never in the steam home)" \
        bash -c "grep -q 'local xorg_log_dir=/var/log' '$S/entrypoint.sh' && ! grep -q 'share/xorg' '$S/entrypoint.sh'"
    check "entrypoint: /tmp/.X11-unix checked before chmod (prepare_x11_socket_dir)" \
        bash -c "grep -q 'if ! prepare_x11_socket_dir /tmp/.X11-unix' '$S/entrypoint.sh' && ! grep -Eq '^[[:space:]]*chmod 1777 /tmp/.X11-unix' '$S/entrypoint.sh'"
    check "entrypoint: Xvfb framebuffer folder not created by root" \
        grep -q 'if \[ "$(id -u)" = "0" \]; then' "$S/entrypoint.sh"
    test_root_paths "$lib"

    # Root-owned scripts: entrypoint, run-as-steam.sh, deploy-lib.sh, set-resolution.sh, init-container.sh
    local dir
    dir="$(sed -n 's/^PUPPY_ROOT_LIB_DIR="\(.*\)"$/\1/p' "$S/entrypoint.sh")"
    check "entrypoint: PUPPY_ROOT_LIB_DIR is a fixed path (/usr/local/lib/puppy-stardew)" test "$dir" = /usr/local/lib/puppy-stardew
    check "entrypoint: deploy-lib.sh sourced as root only from the root-owned folder" \
        grep -q 'elif \[ "$(id -u)" != "0" \] && \[ -f /home/steam/scripts/deploy-lib.sh \]' "$S/entrypoint.sh"
    check "entrypoint: set-resolution.sh: root uses only the root-owned copy" \
        grep -q 'if \[ ! -x "$set_res" \] && \[ "$(id -u)" != "0" \]; then set_res=/home/steam/scripts/set-resolution.sh' "$S/entrypoint.sh"
    if python3 -c 'import yaml' 2>/dev/null; then
        out="$(python3 - "$REPO" 2>&1 <<'PYEOF'
import os, re, sys, yaml
repo = sys.argv[1]
df = open(os.path.join(repo, "docker", "Dockerfile")).read()
lib = "/usr/local/lib/puppy-stardew"
ok = True
def res(name, cond):
    global ok
    print(("PASS " if cond else "FAIL ") + name)
    ok = ok and cond
# Join continuation lines.
lines = re.sub(r"\\\n\s*", " ", df).splitlines()
copies = [l for l in lines if l.startswith("COPY") and lib in l]
res("Dockerfile: one COPY into %s" % lib, len(copies) == 1)
c = copies[0] if copies else ""
res("Dockerfile: that COPY is --chown=root:root", "--chown=root:root" in c)
for s in ["entrypoint.sh", "run-as-steam.sh", "deploy-lib.sh", "set-resolution.sh", "init-container.sh"]:
    res("Dockerfile: scripts/%s installed root-owned in %s" % (s, lib), "scripts/" + s in c)
res("Dockerfile: root-owned scripts chmod 755 (no group/other write)",
    any(l.startswith("RUN") and "chown root:root %s %s/*.sh" % (lib, lib) in l and "chmod 755 %s %s/*.sh" % (lib, lib) in l for l in lines))
steam_copies = " ".join(l for l in lines if l.startswith("COPY --chown=steam:steam"))
for s in ["entrypoint.sh", "run-as-steam.sh", "init-container.sh"]:
    res("Dockerfile: scripts/%s not copied steam-owned" % s, "scripts/" + s not in steam_copies)
ep = [l for l in lines if l.startswith("ENTRYPOINT")]
res("Dockerfile: ENTRYPOINT is the root-owned copy", ep == ['ENTRYPOINT ["%s/entrypoint.sh"]' % lib])
res("Dockerfile: Xorg config 10-monitor.conf root-owned",
    "COPY --chown=root:root config/10-monitor.conf /etc/X11/xorg.conf.d/10-monitor.conf" in df)
compose = yaml.safe_load(open(os.path.join(repo, "docker-compose.yml")))
res("compose: stardew-init runs the root-owned init-container.sh",
    compose["services"]["stardew-init"].get("entrypoint") == ["%s/init-container.sh" % lib])
sys.exit(0 if ok else 1)
PYEOF
)"
        while IFS= read -r line; do
            case "$line" in
                PASS\ *) pass "${line#PASS }" ;;
                FAIL\ *) fail "${line#FAIL }" ;;
                *) [ -n "$line" ] && echo "    $line" ;;
            esac
        done <<< "$out"
    else
        skip "Dockerfile/compose root-owned checks: PyYAML not installed"
    fi
}

# =============================================================================
test_status_reporter() {
    section "9. status-reporter.sh appends metrics-supervisor.prom"
    local d="$T/sr" out
    mkdir -p "$d"
    printf 'stardew_players_online 2\n' > "$d/main.prom"
    printf 'hostguard_state{state="ACTIVE"} 1\n' > "$d/sup.prom"
    out="$(. "$S/status-reporter.sh"; build_metrics_body "$d/main.prom" "$d/sup.prom" 120)"
    check "fresh Supervisor metrics appended after the original ones" \
        bash -c "printf '%s\n' \"\$1\" | head -n 1 | grep -q stardew_players_online && printf '%s\n' \"\$1\" | grep -q 'hostguard_state{state=\"ACTIVE\"} 1'" _ "$out"
    touch -d '10 minutes ago' "$d/sup.prom"
    out="$(. "$S/status-reporter.sh"; build_metrics_body "$d/main.prom" "$d/sup.prom" 120)"
    check "stale Supervisor metrics skipped" bash -c "! printf '%s' \"\$1\" | grep -q 'hostguard_state{'" _ "$out"
    out="$(. "$S/status-reporter.sh"; build_metrics_body "$d/main.prom" "$d/missing.prom" 120)"
    check "no Supervisor file: original metrics only" test "$out" = "stardew_players_online 2"
    check "default file is metrics-supervisor.prom" grep -q 'puppy-stardew/metrics-supervisor.prom' "$S/status-reporter.sh"
}

# =============================================================================
test_compose_and_image() {
    section "10. docker-compose.yml, .env.example, Dockerfile"
    if ! python3 -c 'import yaml' 2>/dev/null; then skip "PyYAML not installed"; return; fi
    local pyout rc line
    pyout="$(python3 - "$REPO" 2>&1 <<'PYEOF'
import os, re, sys, yaml
repo = sys.argv[1]
ok = True
def res(name, cond):
    global ok
    print(("PASS " if cond else "FAIL ") + name)
    ok = ok and cond

with open(os.path.join(repo, "docker-compose.yml")) as f:
    compose = yaml.safe_load(f)
svc = compose["services"]["stardew-server"]
env = {}
for item in svc["environment"]:
    k, _, v = item.partition("=")
    env[k] = v

expected = {
    "SUPERVISOR_ENABLED": "true", "SUPERVISOR_HEARTBEAT_TIMEOUT": "60", "SUPERVISOR_AUTO_RESTART": "true",
    "SUPERVISOR_RESTART_MAX": "5", "SUPERVISOR_RESTART_WINDOW": "3600", "SUPERVISOR_RESTART_DELAY": "10",
    "SUPERVISOR_API_PORT": "18701", "SUPERVISOR_API_TOKEN": "",
    "BACKUP_ON_GAME_DAY": "true", "BACKUP_DAILY_KEEP": "14", "BACKUP_KEEP_SEASON_END": "true",
    "OFFSITE_BACKUP": "none", "OFFSITE_RCLONE_REMOTE": "", "OFFSITE_RSYNC_TARGET": "", "OFFSITE_COMMAND": "",
    "DISK_LOW_MB": "1024",
    "NOTIFY_WEBHOOK_URL": "", "NOTIFY_DISCORD_WEBHOOK_URL": "", "NOTIFY_TELEGRAM_BOT_TOKEN": "",
    "NOTIFY_TELEGRAM_CHAT_ID": "", "NOTIFY_LANG": "zh",
    "IDLE_FREEZE": "false", "IDLE_FREEZE_AFTER_SECONDS": "600", "IDLE_FREEZE_MAX_HOURS": "24",
    "HOSTGUARD_RUN_DIR": "", "HOSTGUARD_DATA_DIR": "",
    "ALLOW_IP_CONNECTIONS": "true", "HOSTGUARD_PANEL_RULES_EDIT": "false",
    "HOSTGUARD_ENABLED": "true", "VERSION_LOCK_ACTION": "disable-hostguard",
    "MODSTACK_BACKUP": "true", "STEAM_USERNAME": "", "STEAM_PASSWORD": "",
    "GAME_SNAPSHOT_KEEP": "3", "GAME_STOP_GRACE": "20", "PRE_GAME_RESTORE_TIMEOUT": "900",
    "SUPERVISOR_CHAT_RESTART_COOLDOWN": "1800", "SUPERVISOR_RESTORE_MAX_AGE": "1800",
    "SUPERVISOR_COOP_LOAD_TIMEOUT": "600", "SUPERVISOR_COOP_LOAD_RETRIES": "2",
    "SUPERVISOR_COOP_UDP_CHECK": "true", "SUPERVISOR_AUTO_ROLLBACK": "false",
    "SUPERVISOR_AUTO_ROLLBACK_WINDOW": "86400", "SUPERVISOR_AUTO_ROLLBACK_SOFTWARE_CHECK": "true",
    "ENABLE_CRASH_RESTART": "false", "GAME_UPDATE_SMAPI_REPAIR": "true",
}
for k, default in expected.items():
    v = env.get(k)
    res("compose env %s=${%s:-%s}" % (k, k, default), v == "${%s:-%s}" % (k, default))

ports = [str(p) for p in svc.get("ports", [])]
res("compose: 18701 is not published", not any("18701" in p for p in ports))
res("compose: SUPERVISOR_API_PORT not used in ports", not any("SUPERVISOR_API_PORT" in p for p in ports))
res("compose: metrics bound to 127.0.0.1 by default", any(p.startswith("${METRICS_BIND_HOST:-127.0.0.1}:9090") for p in ports))
res("compose: game port 24642/udp", "24642:24642/udp" in ports)
for name, s in compose["services"].items():
    for p in s.get("ports", []) or []:
        res("compose: service %s does not publish 18701" % name, "18701" not in str(p))
res("compose: no network_mode host on the game", svc.get("network_mode") is None)
sgp = str(svc.get("stop_grace_period", ""))
m = re.fullmatch(r"\$\{STOP_GRACE_PERIOD:-(\d+)s\}", sgp)
res("compose: stop_grace_period is ${STOP_GRACE_PERIOD:-...}", m is not None)
res("compose: default stop_grace_period >= GAME_STOP_GRACE (20) + 15 s", m is not None and int(m.group(1)) >= 35)
res("compose: VNC port uses VNC_BIND_HOST", any(p.startswith("${VNC_BIND_HOST:-0.0.0.0}:5900") for p in ports))

with open(os.path.join(repo, ".env.example"), encoding="utf-8") as f:
    envex = f.read()
for k in list(expected) + ["STEAM_GUARD_CODE", "STEAM_CLEAR_SESSION", "DISABLE_AUTOHIDEHOST",
                           "MODSTACK_BACKUP_KEEP", "GAME_BUILD_PIN", "GAME_BUILD_STRICT", "OFFSITE_TIMEOUT",
                           "VNC_BIND_HOST", "STOP_GRACE_PERIOD", "UPDATE_SMOKE_TIMEOUT"]:
    res(".env.example mentions %s" % k, re.search(r"^#?\s*%s=" % k, envex, re.M) is not None)
crash = envex[envex.find("# Crash auto-restart"):envex.find("# Prometheus metrics")]
res(".env.example: ENABLE_CRASH_RESTART=true recommended with the Supervisor",
    "SUPERVISOR_ENABLED=true" in crash and "整个容器重启" in crash)
relay = envex[envex.find("中继（可选）"):]
res(".env.example has the 中继（可选） section", "中继（可选）" in envex)
for line in ["FRP_SERVER_ADDR=", "FRP_SERVER_PORT=7000", "FRP_TOKEN_FILE=./data/relay/frp_token",
             "FRPC_LOCAL_IP=127.0.0.1", "FRPC_NETWORK_MODE=service:stardew-server", "FRPC_NETNS_WATCHDOG=120",
             "# COMPOSE_FILE=docker-compose.yml:docker-compose.relay.yml", "# COMPOSE_PROFILES=relay-frp"]:
    res(".env.example relay: %s" % line, line in relay)
sg = envex[envex.find("# STOP_GRACE_PERIOD=") - 900:envex.find("# STOP_GRACE_PERIOD=")]
res(".env.example: STOP_GRACE_PERIOD must exceed GAME_STOP_GRACE plus shutdown time",
    "GAME_STOP_GRACE" in sg and "Supervisor" in sg and "40s" in sg)
res(".env.example: STOP_GRACE_PERIOD=40s default", re.search(r"^# STOP_GRACE_PERIOD=40s$", envex, re.M) is not None)
res(".env.example: COMPOSE_FILE stays commented out", re.search(r"^COMPOSE_FILE=", envex, re.M) is None)
res(".env.example: no real token value", re.search(r"^FRP_TOKEN=", envex, re.M) is None)

with open(os.path.join(repo, "docker", "Dockerfile")) as f:
    df = f.read()
res("Dockerfile: supervisor copied to /home/steam/supervisor as steam",
    "COPY --chown=steam:steam supervisor/index.js supervisor/cli.js /home/steam/supervisor/" in df
    and "COPY --chown=steam:steam supervisor/lib/ /home/steam/supervisor/lib/" in df)
res("Dockerfile: versions.env copied", "versions.env /home/steam/versions.env" in df)
for s in ["deploy-lib.sh", "pre-game-start.sh", "ip-connections.sh", "game-snapshot.sh", "game-update.sh",
          "hostguard-setup.sh", "game-version-check.sh", "run-as-steam.sh"]:
    res("Dockerfile: copies scripts/%s" % s, "scripts/%s" % s in df)
expose = " ".join(l for l in df.splitlines() if l.startswith("EXPOSE"))
res("Dockerfile: 18701 not exposed", "18701" not in expose)
res("Dockerfile: netcat for the 9090 endpoint", "netcat-openbsd" in df)
sys.exit(0 if ok else 1)
PYEOF
)"
    rc=$?
    # Count the python results into this harness
    while IFS= read -r line; do
        case "$line" in
            PASS\ *) pass "${line#PASS }" ;;
            FAIL\ *) fail "${line#FAIL }" ;;
            *) [ -n "$line" ] && echo "    $line" ;;
        esac
    done <<< "$pyout"
    [ "$rc" -eq 0 ] || fail "compose/image checks exit code $rc"
}

# =============================================================================
test_misc() {
    section "11. Misc"
    check ".gitignore: tests/e2e/reports/" grep -qx 'tests/e2e/reports/' "$REPO/.gitignore"
    check ".gitignore: __pycache__/" grep -qx '__pycache__/' "$REPO/.gitignore"
    check "update.sh help works without Docker" bash -c "bash '$REPO/update.sh' help | grep -q game-rollback"
    check "build.sh copies rules.json / messages.json" grep -q 'for f in rules.json messages.json' "$REPO/src/HostGuard/build.sh"
    check "HostGuard README documents the 1.7 plan" grep -q '1.7' "$REPO/docker/mods/HostGuard/README.md"
}

# =============================================================================
# update.sh (no subcommand): git pull, build the local image, recreate. No Docker Hub pull.
test_update_script() {
    section "12. update.sh: default update rebuilds the local image"
    local p="$T/upd" bin="$T/upd-bin" out rc
    mkdir -p "$p/.git" "$p/data/saves/Farm_1" "$bin"
    cp "$REPO/update.sh" "$p/update.sh"
    echo save > "$p/data/saves/Farm_1/Farm_1"
    make_fake_docker "$bin"
    local log="$T/upd.log" img="$T/upd-images"
    upd_reset() { : > "$log"; rm -f "$log.rev" "$p/data/.update-state"; rm -rf "$img"; mkdir -p "$img"; echo old > "$img/puppy-stardew-server_local"; echo oldm > "$img/puppy-stardew-manager_local"; }
    local fenv=(PATH="$bin:$PATH" FAKE_LOG="$log" FAKE_IMAGES="$img" UPDATE_SMOKE_INTERVAL=1)
    upd_reset
    out="$(cd / && env "${fenv[@]}" bash "$p/update.sh" 2>&1)"; rc=$?
    check "update.sh: exit 0" test "$rc" = 0
    check "update.sh: git pull --ff-only, then compose build, then compose up -d (in this order)" \
        bash -c "grep -v '^docker compose version' '$log' | grep -E '^(git pull|docker compose (build|up))' | tr '\n' '|' | grep -qx 'git pull --ff-only|docker compose build|docker compose up -d|'"
    check "update.sh: no docker pull of a Docker Hub image, no compose down" \
        bash -c "! grep -Eq '^docker (pull|compose down|compose pull)' '$log'"
    check "update.sh: saves backed up first" bash -c "ls '$p'/backups/saves-pre-update-*.tar.gz >/dev/null 2>&1"
    check "update.sh: works from another folder (cd to the project)" bash -c "[ ! -d /backups/saves-pre-update ] && [ -d '$p/backups' ]"
    check "update.sh: images tagged :candidate-prev before the build (not :previous)" \
        bash -c "grep -n '' '$log' | grep -E 'docker (tag puppy-stardew-server:local puppy-stardew-server:candidate-prev|compose build)' | head -1 | grep -q 'docker tag' && ! grep -q 'tag puppy-stardew-server:local puppy-stardew-server:previous' '$log'"
    check "update.sh: smoke OK -> :candidate-prev promoted to :previous and removed" \
        bash -c "[ \"\$(cat '$img/puppy-stardew-server_previous')\" = old ] && [ \"\$(cat '$img/puppy-stardew-manager_previous')\" = oldm ] && [ ! -f '$img/puppy-stardew-server_candidate-prev' ] && grep -qx 'docker tag puppy-stardew-server:candidate-prev puppy-stardew-server:previous' '$log'"
    check "update.sh: smoke OK -> new image IDs recorded in data/.update-state" \
        bash -c "grep -qx 'VERIFIED_SERVER_IMAGE=sha256:new' '$p/data/.update-state' && grep -qx 'VERIFIED_MANAGER_IMAGE=sha256:newm' '$p/data/.update-state'"
    check "update.sh: smoke check asks the Supervisor in the container (cli.js smoke-check --halted-before, as steam)" \
        grep -q '^docker compose exec -T -u steam stardew-server node /home/steam/supervisor/cli.js smoke-check --halted-before unknown$' "$log"
    check "update.sh: asks the Supervisor for automatic save rollbacks since step 4" \
        grep -Eq '^docker compose exec -T -u steam stardew-server node /home/steam/supervisor/cli.js auto-rollbacks --since 20[0-9-]+T[0-9:]+Z$' "$log"
    check "update.sh: smoke OK -> new image kept, old images pruned" \
        bash -c "[ \"\$(cat '$img/puppy-stardew-server_local')\" = new ] && grep -q '^docker image prune' '$log'"

    upd_reset
    out="$(env "${fenv[@]}" FAKE_SMOKE_NEW="FAIL halted:coop_load_failed" bash "$p/update.sh" 2>&1)"; rc=$?
    check "update.sh: smoke FAIL -> exit 1" test "$rc" = 1
    check "update.sh: smoke FAIL -> :candidate-prev tagged back to :local, compose up -d again, no prune" \
        bash -c "[ \"\$(cat '$img/puppy-stardew-server_local')\" = old ] && [ \"\$(cat '$img/puppy-stardew-manager_local')\" = oldm ] && [ \$(grep -cx 'docker compose up -d' '$log') = 2 ] && grep -qx 'docker tag puppy-stardew-server:candidate-prev puppy-stardew-server:local' '$log' && ! grep -q '^docker image prune' '$log' && [ ! -f '$img/puppy-stardew-server_candidate-prev' ]"
    check "update.sh: rollback report says the code was not rolled back and gives the git command (zh/en)" \
        bash -c "printf '%s' \"\$1\" | grep -q 'git checkout abc1234 && docker compose up -d' && printf '%s' \"\$1\" | grep -q 'abc1234 → def5678' && printf '%s' \"\$1\" | grep -q '没有退回' && printf '%s' \"\$1\" | grep -q 'was NOT rolled back' && printf '%s' \"\$1\" | grep -q '镜像已经换回'" _ "$out"
    check "update.sh: rollback after HALTED says HALTED stays and how to clear it" \
        bash -c "printf '%s' \"\$1\" | grep -q 'stays HALTED' && printf '%s' \"\$1\" | grep -q 'halt-clear'" _ "$out"

    check "update.sh: an ordinary smoke FAIL stops at once (asked only once)" \
        bash -c "[ \$(grep -c 'smoke-check' '$log') = 1 ]"

    # Live Docker run fix: FAIL hostguard_no_heartbeat (SUPERVISOR_HOSTGUARD_FIRST_HEARTBEAT_SEC,
    # default 300 s) is treated like WAIT, so a slow first boot can still pass before the deadline.
    upd_reset
    printf 'FAIL hostguard_no_heartbeat\nFAIL hostguard_no_heartbeat\nWAIT state=COOP_LOAD\n' > "$T/upd-seq"
    out="$(env "${fenv[@]}" FAKE_SMOKE_SEQ="$T/upd-seq" FAKE_SMOKE_NEW="OK running" bash "$p/update.sh" --no-pull 2>&1)"; rc=$?
    check "update.sh: FAIL hostguard_no_heartbeat keeps waiting; a later OK passes (exit 0, new image kept, no rollback)" \
        bash -c "[ $rc = 0 ] && [ \"\$(cat '$img/puppy-stardew-server_local')\" = new ] && [ \$(grep -cx 'docker compose up -d' '$log') = 1 ] && [ \$(grep -c 'smoke-check' '$log') = 4 ] && printf '%s' \"\$1\" | grep -q 'FAIL hostguard_no_heartbeat' && printf '%s' \"\$1\" | grep -q 'The server is up'" _ "$out"
    upd_reset
    out="$(env "${fenv[@]}" FAKE_SMOKE_NEW="FAIL hostguard_no_heartbeat" UPDATE_SMOKE_TIMEOUT=3 bash "$p/update.sh" --no-pull 2>&1)"; rc=$?
    check "update.sh: still FAIL hostguard_no_heartbeat at the deadline -> polled until then, shown as the last result, rolled back, exit 1" \
        bash -c "[ $rc = 1 ] && [ \"\$(cat '$img/puppy-stardew-server_local')\" = old ] && [ \$(grep -c 'smoke-check' '$log') -ge 2 ] && printf '%s' \"\$1\" | grep -q 'last result: FAIL hostguard_no_heartbeat' && printf '%s' \"\$1\" | grep -q '最后结果：FAIL hostguard_no_heartbeat'" _ "$out"

    upd_reset
    out="$(env "${fenv[@]}" FAKE_SMOKE_NEW="WAIT state=COOP_LOAD" UPDATE_SMOKE_TIMEOUT=2 bash "$p/update.sh" --no-pull 2>&1)"; rc=$?
    check "update.sh: still WAIT after UPDATE_SMOKE_TIMEOUT -> rolled back, exit 1" \
        bash -c "[ $rc = 1 ] && [ \"\$(cat '$img/puppy-stardew-server_local')\" = old ] && printf '%s' \"\$1\" | grep -q 'WAIT state=COOP_LOAD' && printf '%s' \"\$1\" | grep -q 'pulled no new code'" _ "$out"

    upd_reset
    env "${fenv[@]}" FAKE_STATE="true true" UPDATE_SMOKE_TIMEOUT=2 bash "$p/update.sh" --no-pull >/dev/null 2>&1; rc=$?
    check "update.sh: container keeps restarting -> rolled back, Supervisor never asked" \
        bash -c "[ $rc = 1 ] && [ \"\$(cat '$img/puppy-stardew-server_local')\" = old ] && ! grep -q 'smoke-check' '$log'"

    upd_reset
    out="$(env "${fenv[@]}" FAKE_SMOKE_NEW="FAIL halted:coop_load_failed" bash "$p/update.sh" --no-pull --no-rollback 2>&1)"; rc=$?
    check "update.sh --no-rollback: smoke FAIL -> exit 1, new image kept, no second up" \
        bash -c "[ $rc = 1 ] && [ \"\$(cat '$img/puppy-stardew-server_local')\" = new ] && [ \$(grep -cx 'docker compose up -d' '$log') = 1 ]"

    upd_reset
    env "${fenv[@]}" FAKE_SMOKE_NEW="FAIL halted:x" bash "$p/update.sh" --no-pull --no-smoke >/dev/null 2>&1; rc=$?
    check "update.sh --no-smoke: no check, exit 0" \
        bash -c "[ $rc = 0 ] && ! grep -q 'smoke-check' '$log' && [ \"\$(cat '$img/puppy-stardew-server_local')\" = new ]"

    upd_reset
    out="$(env "${fenv[@]}" FAKE_SMOKE_NEW="HALTED_BEFORE halted:restart_limit" bash "$p/update.sh" --no-pull 2>&1)"; rc=$?
    check "update.sh: HALTED from before the update -> exit 1, image kept (rollback would not help), halt-clear hint" \
        bash -c "[ $rc = 1 ] && [ \"\$(cat '$img/puppy-stardew-server_local')\" = new ] && printf '%s' \"\$1\" | grep -q 'halt-clear'" _ "$out"

    upd_reset
    env "${fenv[@]}" FAKE_SUP_ENABLED=false FAKE_NOSUP_RESULT="OK game_and_udp" bash "$p/update.sh" --no-pull >/dev/null 2>&1; rc=$?
    check "update.sh, SUPERVISOR_ENABLED=false: game process + UDP check in the container, no cli.js" \
        bash -c "[ $rc = 0 ] && ! grep -q 'smoke-check' '$log' && grep -q 'pgrep -f StardewModdingAPI' '$log' && grep -q '6042' '$log'"
    upd_reset
    env "${fenv[@]}" FAKE_SUP_ENABLED=false FAKE_NOSUP_RESULT="WAIT udp_not_listening" UPDATE_SMOKE_TIMEOUT=2 bash "$p/update.sh" --no-pull >/dev/null 2>&1; rc=$?
    check "update.sh, SUPERVISOR_ENABLED=false: UDP never bound -> rolled back" \
        bash -c "[ $rc = 1 ] && [ \"\$(cat '$img/puppy-stardew-server_local')\" = old ]"

    upd_reset
    rm -f "$img/puppy-stardew-server_local" "$img/puppy-stardew-manager_local"
    out="$(env "${fenv[@]}" FAKE_SMOKE_NEW="FAIL halted:x" bash "$p/update.sh" --no-pull 2>&1)"; rc=$?
    check "update.sh: first build (no image before) fails the check -> exit 1, says there is nothing to roll back" \
        bash -c "[ $rc = 1 ] && printf '%s' \"\$1\" | grep -q 'nothing to roll back' && ! grep -q 'tag puppy-stardew-server:previous' '$log'" _ "$out"

    # Round 4: the rollback point is only ever an image that passed the check.
    upd_reset; rm -f "$p/data/.update-state"
    env "${fenv[@]}" FAKE_SMOKE_NEW="FAIL halted:x" bash "$p/update.sh" --no-pull --no-rollback >/dev/null 2>&1
    echo new2 > "$img/puppy-stardew-server_local"
    : > "$log"
    out="$(env "${fenv[@]}" FAKE_SMOKE_NEW="FAIL halted:x" bash "$p/update.sh" --no-pull 2>&1)"; rc=$?
    check "update.sh: rerun after --no-rollback: the unchecked image does not become :previous; rollback goes to the checked one" \
        bash -c "[ $rc = 1 ] && [ \"\$(cat '$img/puppy-stardew-server_previous')\" = old ] && [ \"\$(cat '$img/puppy-stardew-server_local')\" = old ] && ! grep -q 'tag puppy-stardew-server:local puppy-stardew-server:candidate-prev' '$log' && printf '%s' \"\$1\" | grep -q 'never passed the check'" _ "$out"

    # Round 5: interrupted runs (Ctrl-C, SSH drop, kill) keep the checked image as the rollback point.
    # a) Interrupted (SIGTERM) during the check after `up -d`: :candidate-prev becomes :previous,
    #    the user is told the server runs the unchecked image and to run the script again.
    upd_reset
    printf 'VERIFIED_SERVER_IMAGE=sha256:old\nVERIFIED_MANAGER_IMAGE=sha256:oldm\n' > "$p/data/.update-state"
    out="$(env "${fenv[@]}" FAKE_SMOKE_NEW="WAIT x" UPDATE_SMOKE_TIMEOUT=600 timeout --preserve-status 4 bash "$p/update.sh" --no-pull 2>&1)"; rc=$?
    check "update.sh interrupted during the check: exit 143, server left on the new image, :candidate-prev → :previous" \
        bash -c "[ $rc = 143 ] && [ \"\$(cat '$img/puppy-stardew-server_local')\" = new ] && [ \"\$(cat '$img/puppy-stardew-server_previous')\" = old ] && [ \"\$(cat '$img/puppy-stardew-manager_previous')\" = oldm ] && [ ! -f '$img/puppy-stardew-server_candidate-prev' ] && [ ! -f '$img/puppy-stardew-manager_candidate-prev' ]"
    check "update.sh interrupted during the check: says the new image is unchecked and to rerun (zh/en)" \
        bash -c "printf '%s' \"\$1\" | grep -q 'NOT checked' && printf '%s' \"\$1\" | grep -q '新镜像还没有检查过' && printf '%s' \"\$1\" | grep -q 'update.sh --no-pull'" _ "$out"
    check "update.sh interrupted: the state file still records the old image as checked, no rollback by itself" \
        bash -c "grep -qx 'VERIFIED_SERVER_IMAGE=sha256:old' '$p/data/.update-state' && [ \$(grep -cx 'docker compose up -d' '$log') = 1 ]"
    : > "$log"
    out="$(env "${fenv[@]}" FAKE_SMOKE_NEW="FAIL halted:x" bash "$p/update.sh" --no-pull 2>&1)"; rc=$?
    check "update.sh rerun after the interrupt, new image fails: rolled back to the checked image (not 'nothing to roll back')" \
        bash -c "[ $rc = 1 ] && [ \"\$(cat '$img/puppy-stardew-server_local')\" = old ] && [ \"\$(cat '$img/puppy-stardew-manager_local')\" = oldm ] && ! printf '%s' \"\$1\" | grep -q 'nothing to roll back'" _ "$out"
    # b) Killed without a chance to clean up (SIGKILL): the rerun finds :candidate-prev, sees that it is
    #    the checked image and makes it :previous (an older :previous is replaced).
    upd_reset
    printf 'VERIFIED_SERVER_IMAGE=sha256:old\nVERIFIED_MANAGER_IMAGE=sha256:oldm\n' > "$p/data/.update-state"
    echo old > "$img/puppy-stardew-server_candidate-prev"; echo oldm > "$img/puppy-stardew-manager_candidate-prev"
    echo older > "$img/puppy-stardew-server_previous"; echo olderm > "$img/puppy-stardew-manager_previous"
    echo new > "$img/puppy-stardew-server_local"; echo newm > "$img/puppy-stardew-manager_local"
    out="$(env "${fenv[@]}" FAKE_SMOKE_NEW="FAIL halted:x" bash "$p/update.sh" --no-pull 2>&1)"; rc=$?
    check "update.sh rerun after a killed run: the checked :candidate-prev becomes the rollback point (not the older :previous)" \
        bash -c "[ $rc = 1 ] && [ \"\$(cat '$img/puppy-stardew-server_local')\" = old ] && [ \"\$(cat '$img/puppy-stardew-manager_local')\" = oldm ] && printf '%s' \"\$1\" | grep -q '上一次更新被打断过'" _ "$out"
    # A :candidate-prev that is not the checked image is not used.
    upd_reset
    printf 'VERIFIED_SERVER_IMAGE=sha256:old\nVERIFIED_MANAGER_IMAGE=sha256:oldm\n' > "$p/data/.update-state"
    echo bad > "$img/puppy-stardew-server_candidate-prev"; echo older > "$img/puppy-stardew-server_previous"
    echo new > "$img/puppy-stardew-server_local"
    env "${fenv[@]}" bash "$p/update.sh" --no-pull >/dev/null 2>&1
    check "update.sh: a :candidate-prev that is not the checked image does not become :previous" \
        bash -c "[ \"\$(cat '$img/puppy-stardew-server_previous')\" = older ] && ! grep -q 'tag puppy-stardew-server:candidate-prev puppy-stardew-server:previous' '$log'"
    # c) SSH drop (SIGHUP to the whole process group) during the build: nothing restarted,
    #    :candidate-prev removed, :previous unchanged.
    upd_reset
    printf 'VERIFIED_SERVER_IMAGE=sha256:old\nVERIFIED_MANAGER_IMAGE=sha256:oldm\n' > "$p/data/.update-state"
    echo older > "$img/puppy-stardew-server_previous"
    env "${fenv[@]}" FAKE_BUILD_SLEEP=5 setsid bash "$p/update.sh" --no-pull > "$T/upd-hup.out" 2>&1 &
    local hp=$! n=0
    while ! grep -qx 'docker compose build' "$log" && [ "$n" -lt 50 ]; do sleep 0.1; n=$((n + 1)); done
    sleep 0.3
    kill -HUP -- "-$hp" 2>/dev/null
    wait "$hp"; rc=$?
    check "update.sh SIGHUP during the build: exit 129, not restarted, :local and :previous unchanged, no :candidate-prev left" \
        bash -c "[ $rc = 129 ] && ! grep -q '^docker compose up' '$log' && [ \"\$(cat '$img/puppy-stardew-server_local')\" = old ] && [ \"\$(cat '$img/puppy-stardew-server_previous')\" = older ] && [ ! -f '$img/puppy-stardew-server_candidate-prev' ] && grep -q '服务器没有重启' '$T/upd-hup.out'"
    check "update.sh SIGHUP during the build, build did not finish: no 'unchecked image' warning" \
        bash -c "! grep -q '新镜像已经构建好了' '$T/upd-hup.out'"
    # c2) Round 6: the signal reaches only update.sh, so it is handled once the build has finished:
    #     :local is already the new, unchecked image. The message must say so and how to go back.
    upd_reset
    printf 'VERIFIED_SERVER_IMAGE=sha256:old\nVERIFIED_MANAGER_IMAGE=sha256:oldm\n' > "$p/data/.update-state"
    echo older > "$img/puppy-stardew-server_previous"
    env "${fenv[@]}" FAKE_BUILD_SLEEP=2 bash "$p/update.sh" --no-pull > "$T/upd-hup2.out" 2>&1 &
    hp=$!; n=0
    while ! grep -qx 'docker compose build' "$log" && [ "$n" -lt 50 ]; do sleep 0.1; n=$((n + 1)); done
    sleep 0.3
    kill -HUP "$hp" 2>/dev/null
    wait "$hp"; rc=$?
    check "update.sh SIGHUP handled after the build finished: exit 129, not restarted, :local new, checked image kept as :previous" \
        bash -c "[ $rc = 129 ] && ! grep -q '^docker compose up' '$log' && [ \"\$(cat '$img/puppy-stardew-server_local')\" = new ] && [ \"\$(cat '$img/puppy-stardew-server_previous')\" = old ] && [ \"\$(cat '$img/puppy-stardew-manager_previous')\" = oldm ]"
    check "update.sh SIGHUP after the build: warns that the next compose up starts the unchecked image, says how to go back (zh/en)" \
        bash -c "grep -q 'NOT checked' '$T/upd-hup2.out' && grep -q '新镜像已经构建好了' '$T/upd-hup2.out' && grep -q '下一次 docker compose up -d' '$T/upd-hup2.out' && grep -q 'docker tag puppy-stardew-server:previous puppy-stardew-server:local' '$T/upd-hup2.out' && grep -q 'docker tag puppy-stardew-manager:previous puppy-stardew-manager:local' '$T/upd-hup2.out' && grep -q 'update.sh --no-pull' '$T/upd-hup2.out' && ! grep -q '还在用更新前的镜像。' '$T/upd-hup2.out'"
    # d) Round 6: killed (kill -9) after the new image was recorded as checked but before
    #    :candidate-prev became :previous (the order of update.sh before round 6). The rerun
    #    keeps the checked image from before as the rollback point.
    upd_reset
    printf 'VERIFIED_SERVER_IMAGE=sha256:new\nVERIFIED_MANAGER_IMAGE=sha256:newm\n' > "$p/data/.update-state"
    echo old > "$img/puppy-stardew-server_candidate-prev"; echo oldm > "$img/puppy-stardew-manager_candidate-prev"
    echo older > "$img/puppy-stardew-server_previous"; echo olderm > "$img/puppy-stardew-manager_previous"
    echo new > "$img/puppy-stardew-server_local"; echo newm > "$img/puppy-stardew-manager_local"
    out="$(env "${fenv[@]}" FAKE_BUILD_FAIL=true bash "$p/update.sh" --no-pull 2>&1)"; rc=$?
    check "update.sh rerun after a kill between recording and tagging: :candidate-prev (checked) becomes :previous" \
        bash -c "[ $rc = 1 ] && [ \"\$(cat '$img/puppy-stardew-server_previous')\" = old ] && [ \"\$(cat '$img/puppy-stardew-manager_previous')\" = oldm ] && [ ! -f '$img/puppy-stardew-server_candidate-prev' ] && printf '%s' \"\$1\" | grep -q '上一次更新被打断过'" _ "$out"
    check "update.sh: after a good check :previous is tagged before the new image is recorded as checked" \
        bash -c "awk '/smoke check: \\\$SMOKE_RESULT/ { r = NR } /^            promote_candidates\$/ && !p { p = NR } END { exit !(p && r && p < r) }' '$REPO/update.sh'"

    upd_reset; rm -f "$p/data/.update-state"
    out="$(env "${fenv[@]}" FAKE_UP_FAIL=true bash "$p/update.sh" --no-pull 2>&1)"; rc=$?
    check "update.sh: docker compose up -d fails -> image rolled back, up -d again, exit 1" \
        bash -c "[ $rc = 1 ] && [ \"\$(cat '$img/puppy-stardew-server_local')\" = old ] && [ \$(grep -cx 'docker compose up -d' '$log') = 2 ] && ! grep -q 'smoke-check' '$log' && printf '%s' \"\$1\" | grep -q 'compose_up_failed'" _ "$out"
    upd_reset; rm -f "$p/data/.update-state"
    env "${fenv[@]}" FAKE_UP_FAIL=true bash "$p/update.sh" --no-pull --no-rollback >/dev/null 2>&1; rc=$?
    check "update.sh --no-rollback: docker compose up -d fails -> exit 1, no rollback" \
        bash -c "[ $rc = 1 ] && [ \"\$(cat '$img/puppy-stardew-server_local')\" = new ] && [ \$(grep -cx 'docker compose up -d' '$log') = 1 ]"

    upd_reset
    env "${fenv[@]}" FAKE_PS=abc FAKE_HALT_INFO="HALTED 2026-12-18T01:02:03.000Z restart_limit" bash "$p/update.sh" --no-pull >/dev/null 2>&1
    check "update.sh: HALTED before step 4 is asked (halt-info) and passed to smoke-check" \
        bash -c "grep -q 'cli.js halt-info$' '$log' && grep -q 'smoke-check --halted-before 2026-12-18T01:02:03.000Z$' '$log' && [ \$(grep -n 'halt-info' '$log' | head -1 | cut -d: -f1) -lt \$(grep -nx 'docker compose up -d' '$log' | head -1 | cut -d: -f1) ]"
    upd_reset
    env "${fenv[@]}" FAKE_PS=abc bash "$p/update.sh" --no-pull >/dev/null 2>&1
    check "update.sh: not HALTED before step 4 -> smoke-check --halted-before none" grep -q 'smoke-check --halted-before none$' "$log"
    upd_reset; mkdir -p "$p/data/logs/supervisor"
    printf '{\n  "halted": true,\n  "haltedSince": "2026-12-17T09:00:00.000Z",\n  "haltCode": "x"\n}\n' > "$p/data/logs/supervisor/state.json"
    env "${fenv[@]}" bash "$p/update.sh" --no-pull >/dev/null 2>&1
    check "update.sh: server not running -> HALTED read from data/logs/supervisor/state.json" \
        grep -q 'smoke-check --halted-before 2026-12-17T09:00:00.000Z$' "$log"
    rm -f "$p/data/logs/supervisor/state.json"

    upd_reset
    out="$(env "${fenv[@]}" FAKE_AUTO_RB="AUTO_ROLLBACK 2026-12-18T02:00:00.000Z Farm_1 auto/Farm_1-x.tar.gz" bash "$p/update.sh" --no-pull 2>&1)"
    check "update.sh: automatic save rollbacks after the restart are reported (zh/en)" \
        bash -c "printf '%s' \"\$1\" | grep -q 'rolled a save back automatically' && printf '%s' \"\$1\" | grep -q '自动回退了存档' && printf '%s' \"\$1\" | grep -q 'Farm_1 ← auto/Farm_1-x.tar.gz'" _ "$out"
    check "update.sh: UDP check reads /proc/net/udp and udp6 through cat (works without IPv6)" \
        grep -q 'cat /proc/net/udp /proc/net/udp6 2>/dev/null | awk' "$REPO/update.sh"

    upd_reset
    env "${fenv[@]}" bash "$p/update.sh" --no-pull >/dev/null 2>&1; rc=$?
    check "update.sh --no-pull: no git pull, still builds and recreates" \
        bash -c "[ $rc -eq 0 ] && ! grep -q '^git pull' '$log' && grep -qx 'docker compose build' '$log' && grep -qx 'docker compose up -d' '$log'"

    upd_reset
    out="$(env "${fenv[@]}" FAKE_GIT_FAIL=true bash "$p/update.sh" 2>&1)"; rc=$?
    check "update.sh: git pull fails -> exit 1, nothing built or restarted" \
        bash -c "[ $rc -eq 1 ] && ! grep -Eq '^docker compose (build|up)' '$log'"

    upd_reset
    env "${fenv[@]}" FAKE_BUILD_FAIL=true bash "$p/update.sh" --no-pull >/dev/null 2>&1; rc=$?
    check "update.sh: build fails -> exit 1, running server not recreated" \
        bash -c "[ $rc -eq 1 ] && ! grep -q '^docker compose up' '$log'"

    upd_reset
    out="$(env "${fenv[@]}" bash "$p/update.sh" v1.0.65 2>&1)"; rc=$?
    check "update.sh <version>: refused with a hint (git checkout), nothing run" \
        bash -c "[ $rc -eq 2 ] && ! grep -q '^docker compose' '$log' && printf '%s' \"\$1\" | grep -q 'git checkout'" _ "$out"
    check "update.sh: no Docker Hub image name left in the script" bash -c "! grep -q 'truemanlive/puppy-stardew-server' '$REPO/update.sh'"
    check "update.sh: UPDATE_SMOKE_TIMEOUT default 600" grep -q 'SMOKE_TIMEOUT=600' "$REPO/update.sh"

    # Docs: upgrade = git pull + docker compose up -d --build (or ./update.sh)
    local f
    for f in README.md README_CN.md docs/hostguard/runbook.md; do
        check "$f: upgrade steps rebuild the image (docker compose up -d --build)" grep -q 'docker compose up -d --build' "$REPO/$f"
    done
    check "README.md / README_CN.md: no 'docker pull truemanlive' upgrade step left" \
        bash -c "! grep -q 'docker pull truemanlive' '$REPO/README.md' '$REPO/README_CN.md'"

    section "13. quick-start.sh builds locally"
    check "quick-start.sh: no 'compose pull' (this fork builds its image)" bash -c "! grep -q 'COMPOSE_CMD pull' '$REPO/quick-start.sh'"
    check "quick-start.sh: starts with up -d --build" grep -q '\$COMPOSE_CMD up -d --build' "$REPO/quick-start.sh"
    check "quick-start.sh: repo URL kept" grep -q 'github.com/AmigaMeow/puppy-stardew-server.git' "$REPO/quick-start.sh"
}

# =============================================================================
# Fake docker / git for update.sh and backup.sh. Images are files in $FAKE_IMAGES named
# <repo>_<tag> holding a version word ("old" before the build, "new" after it).
make_fake_docker() {
    local bin="$1"
    mkdir -p "$bin"
    cat > "$bin/docker" <<'DEOF'
#!/bin/bash
echo "docker $*" >> "$FAKE_LOG"
imgfile() { printf '%s/%s' "$FAKE_IMAGES" "$(printf '%s' "$1" | tr ':' '_')"; }
# compose -f <file> ... : drop the -f option for matching
args=("$@")
if [ "${args[0]}" = compose ] && [ "${args[1]}" = -f ]; then args=(compose "${args[@]:3}"); fi
set -- "${args[@]}"
case "$1 $2" in
    "compose version") exit 0 ;;
    "compose build")
        [ "${FAKE_BUILD_FAIL:-}" = true ] && exit 1
        [ -n "${FAKE_BUILD_SLEEP:-}" ] && sleep "$FAKE_BUILD_SLEEP"
        echo new > "$(imgfile puppy-stardew-server:local)"; echo newm > "$(imgfile puppy-stardew-manager:local)"; exit 0 ;;
    "compose up")
        # FAKE_UP_FAIL=true: `up` fails while the new image is :local (e.g. stardew-init fails)
        if [ "${FAKE_UP_FAIL:-}" = true ] && [ "$(cat "$(imgfile puppy-stardew-server:local)" 2>/dev/null)" = new ]; then exit 1; fi
        exit 0 ;;
    "compose run") exit 0 ;;
    "compose exec")
        all="$*"
        case "$all" in
            *halt-info*) echo "${FAKE_HALT_INFO:-NOT_HALTED}"; exit 0 ;;
            *auto-rollbacks*) printf '%s\n' "${FAKE_AUTO_RB:-NONE}"; exit 0 ;;
            *smoke-check*)
                if [ "$(cat "$(imgfile puppy-stardew-server:local)" 2>/dev/null)" = new ]; then
                    # FAKE_SMOKE_SEQ: a file with one answer per line for the new image, used up
                    # one line per call; when it is empty, FAKE_SMOKE_NEW answers.
                    if [ -n "${FAKE_SMOKE_SEQ:-}" ] && [ -s "$FAKE_SMOKE_SEQ" ]; then
                        head -n 1 "$FAKE_SMOKE_SEQ"; sed -i '1d' "$FAKE_SMOKE_SEQ"
                    else
                        echo "${FAKE_SMOKE_NEW:-OK running}"
                    fi
                else echo "${FAKE_SMOKE_OLD:-OK running}"; fi
                exit 0 ;;
            *backup-now*)
                if [ "${FAKE_BACKUP_FAIL:-}" = true ]; then echo '{ "error": "no save folder found" }'; exit 1; fi
                printf '{\n  "backup": {\n    "id": "manual/Farm_1-20261217-101500.tar.gz",\n    "kind": "manual"\n  }\n}\n'; exit 0 ;;
            *pgrep*) echo "${FAKE_NOSUP_RESULT:-OK game_and_udp}"; exit 0 ;;
            *SUPERVISOR_ENABLED*) printf '%s' "${FAKE_SUP_ENABLED:-true}"; [ "${FAKE_CLI_MISSING:-}" = true ] && printf ' missing'; exit 0 ;;
        esac
        exit 0 ;;
    "image inspect")
        if [ "$3" = --format ]; then
            # the file content stands for the image, so it is also its ID
            [ -f "$(imgfile "$5")" ] || exit 1
            echo "sha256:$(cat "$(imgfile "$5")")"; exit 0
        fi
        [ -f "$(imgfile "$3")" ]; exit $? ;;
    "image rm") rm -f "$(imgfile "$3")"; exit 0 ;;
    "image prune") exit 0 ;;
    "tag "*) [ -f "$(imgfile "$2")" ] || exit 1; cp "$(imgfile "$2")" "$(imgfile "$3")"; exit 0 ;;
    "inspect "*)
        case "$*" in
            *ExitCode*) echo 0 ;;
            *) echo "${FAKE_STATE:-true false}" ;;
        esac
        exit 0 ;;
    "ps "*) [ -n "${FAKE_PS:-}" ] && echo "$FAKE_PS"; exit 0 ;;
esac
exit 0
DEOF
    cat > "$bin/git" <<'GEOF'
#!/bin/bash
echo "git $*" >> "$FAKE_LOG"
rev="$FAKE_LOG.rev"
case "$1" in
    rev-parse) cat "$rev" 2>/dev/null || echo abc1234; exit 0 ;;
esac
[ "${FAKE_GIT_FAIL:-}" = true ] && exit 1
[ "$1" = pull ] && echo def5678 > "$rev"
exit 0
GEOF
    chmod 755 "$bin/docker" "$bin/git"
}

# =============================================================================
# backup.sh: hands the backup to the Supervisor when it runs (spec §8.5); --legacy / no server
# keeps the upstream behaviour (tar data/saves into ./backups/).
test_backup_script() {
    section "14. backup.sh: Supervisor backup, or the old behaviour"
    local p="$T/bk" bin="$T/bk-bin" log="$T/bk.log" out rc
    mkdir -p "$p/data/saves/Farm_1"
    cp "$REPO/backup.sh" "$p/backup.sh"
    cp "$REPO/docker-compose.yml" "$p/docker-compose.yml"
    echo save > "$p/data/saves/Farm_1/Farm_1"
    make_fake_docker "$bin"
    local benv=(PATH="$bin:$PATH" FAKE_LOG="$log" FAKE_IMAGES="$T/bk-images")
    mkdir -p "$T/bk-images"

    : > "$log"; rm -rf "$p/backups"
    out="$(cd "$p" && env "${benv[@]}" FAKE_PS=abc bash ./backup.sh 2>&1)"; rc=$?
    check "backup.sh: server running + Supervisor on -> cli.js backup-now in the container, exit 0" \
        bash -c "[ $rc = 0 ] && grep -q '^docker compose -f $p/docker-compose.yml exec -T -u steam stardew-server node /home/steam/supervisor/cli.js backup-now$' '$log'"
    check "backup.sh: prints where the backup went" \
        bash -c "printf '%s' \"\$1\" | grep -q 'data/backups/hostguard/manual/Farm_1-20261217-101500.tar.gz'" _ "$out"
    check "backup.sh: Supervisor path makes no host-side archive" bash -c "! ls '$p'/backups/stardew-backup-*.tar.gz >/dev/null 2>&1"
    check "backup.sh: checks that the container is running first" grep -q '^docker ps .*name=^puppy-stardew\$' "$log"

    : > "$log"; rm -rf "$p/backups"
    out="$(cd "$p" && env "${benv[@]}" FAKE_PS=abc bash ./backup.sh --legacy 2>&1)"; rc=$?
    check "backup.sh --legacy: old behaviour (./backups/stardew-backup-*.tar.gz), no docker call" \
        bash -c "[ $rc = 0 ] && ls '$p'/backups/stardew-backup-*.tar.gz >/dev/null 2>&1 && [ ! -s '$log' ]"

    : > "$log"; rm -rf "$p/backups"
    (cd "$p" && env "${benv[@]}" FAKE_PS= bash ./backup.sh >/dev/null 2>&1); rc=$?
    check "backup.sh: server not running -> old behaviour" \
        bash -c "[ $rc = 0 ] && ls '$p'/backups/stardew-backup-*.tar.gz >/dev/null 2>&1 && ! grep -q 'backup-now' '$log'"

    : > "$log"; rm -rf "$p/backups"
    (cd "$p" && env "${benv[@]}" FAKE_PS=abc FAKE_SUP_ENABLED=false bash ./backup.sh >/dev/null 2>&1); rc=$?
    check "backup.sh: SUPERVISOR_ENABLED=false in the container -> old behaviour" \
        bash -c "[ $rc = 0 ] && ls '$p'/backups/stardew-backup-*.tar.gz >/dev/null 2>&1 && ! grep -q 'backup-now' '$log'"

    : > "$log"; rm -rf "$p/backups"
    (cd "$p" && env "${benv[@]}" FAKE_PS=abc FAKE_CLI_MISSING=true bash ./backup.sh >/dev/null 2>&1); rc=$?
    check "backup.sh: no Supervisor in the image -> old behaviour" \
        bash -c "[ $rc = 0 ] && ls '$p'/backups/stardew-backup-*.tar.gz >/dev/null 2>&1 && ! grep -q 'backup-now' '$log'"

    : > "$log"; rm -rf "$p/backups"
    out="$(cd "$p" && env "${benv[@]}" FAKE_PS=abc FAKE_BACKUP_FAIL=true bash ./backup.sh 2>&1)"; rc=$?
    check "backup.sh: Supervisor backup fails -> exit 1 with the --legacy hint, nothing else done" \
        bash -c "[ $rc = 1 ] && printf '%s' \"\$1\" | grep -q -- '--legacy' && ! ls '$p'/backups/stardew-backup-*.tar.gz >/dev/null 2>&1" _ "$out"

    (cd "$p" && env "${benv[@]}" bash ./backup.sh --bogus >/dev/null 2>&1); rc=$?
    check "backup.sh: unknown argument -> exit 2" test "$rc" = 2
    check "backup.sh: legacy part unchanged (MAX_BACKUPS=7, tar of data/saves)" \
        bash -c "grep -q '^MAX_BACKUPS=7' '$REPO/backup.sh' && grep -q 'tar -czf \"\$BACKUP_DIR/\$BACKUP_FILE\" -C data saves' '$REPO/backup.sh'"
}

# =============================================================================
test_syntax
test_ip_connections
test_version_lock
test_pre_game_start
test_supervisor_start
test_steam_login
test_hostguard_setup
test_snapshot_update
test_snapshot_safety
test_stop_signals
test_root_phase
test_status_reporter
test_compose_and_image
test_misc
test_update_script
test_backup_script

echo ""
echo "Total: $TESTS_RUN  Passed: $TESTS_PASSED  Failed: $TESTS_FAILED"
if [ "$TESTS_FAILED" -gt 0 ]; then
    for n in "${FAILED_NAMES[@]}"; do echo -e "  ${RED}✗${NC} $n"; done
    exit 1
fi
echo -e "${GREEN}ALL DEPLOY TESTS PASS${NC}"
exit 0
