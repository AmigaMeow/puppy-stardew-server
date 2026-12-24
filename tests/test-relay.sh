#!/bin/bash
# =============================================================================
# Offline tests for the networking module (direct / relay-frp)
# 组网模块离线测试（direct / relay-frp）
#
# No Docker, no network, no game. Uses bash, sh (POSIX), python3, PyYAML and
# (Python 3.11+) tomllib. Every temporary file lives under one mktemp dir.
# 不需要 Docker、网络或游戏。
#
# Usage / 用法:  bash tests/test-relay.sh
# =============================================================================

set -u
set -o pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
TMP="$(mktemp -d /tmp/puppy-relay-test-XXXXXX)"
trap 'rm -rf "$TMP"' EXIT

RUN=0
FAILED=0
FAILED_NAMES=()

pass() { RUN=$((RUN + 1)); echo "  PASS: $1"; }
fail() { RUN=$((RUN + 1)); FAILED=$((FAILED + 1)); FAILED_NAMES+=("$1"); echo "  FAIL: $1"; [ -n "${2:-}" ] && echo "        $2"; }
check() { local name="$1"; shift; if "$@"; then pass "$name"; else fail "$name"; fi; }
section() { echo; echo "== $1 =="; }

ENTRY="$ROOT/docker/relay/frpc-entrypoint.sh"
FRPC_TPL="$ROOT/docker/relay/frpc.toml.tpl"
SET_TOKEN="$ROOT/docker/relay/set-token.sh"
RELAY_COMPOSE="$ROOT/docker-compose.relay.yml"
MAIN_COMPOSE="$ROOT/docker-compose.yml"
VPS_DIR="$ROOT/relay/vps"
CHECK="$ROOT/tools/check-exposed-ports.sh"

SAMPLE_TOKEN="0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"

# ---------------------------------------------------------------------------
section "environment / 环境"
python3 --version
HAVE_TOMLLIB=0
if python3 -c 'import tomllib' 2>/dev/null; then HAVE_TOMLLIB=1; echo "tomllib: yes"; else echo "tomllib: no (Python < 3.11), using a simple TOML check"; fi
HAVE_YAML=0
if python3 -c 'import yaml' 2>/dev/null; then HAVE_YAML=1; echo "PyYAML: yes"; else echo "PyYAML: no"; fi

# ---------------------------------------------------------------------------
section "syntax / 语法"
for f in "$ROOT/docker/relay/set-token.sh" "$VPS_DIR/install-vps.sh" "$VPS_DIR/uninstall-vps.sh" "$CHECK" "$0"; do
    check "bash -n $(basename "$f")" bash -n "$f"
done
check "sh -n frpc-entrypoint.sh (POSIX)" sh -n "$ENTRY"
if command -v dash >/dev/null 2>&1; then
    check "dash -n frpc-entrypoint.sh" dash -n "$ENTRY"
fi
if command -v shellcheck >/dev/null 2>&1; then
    check "shellcheck" shellcheck -S warning "$ENTRY" "$SET_TOKEN" "$VPS_DIR/install-vps.sh" "$VPS_DIR/uninstall-vps.sh" "$CHECK"
else
    echo "  (shellcheck not installed, skipped)"
fi
for f in "$ENTRY" "$SET_TOKEN" "$VPS_DIR/install-vps.sh" "$VPS_DIR/uninstall-vps.sh" "$CHECK"; do
    check "executable bit $(basename "$f")" test -x "$f"
done

# ---------------------------------------------------------------------------
section "template render + TOML parse / 模板渲染与 TOML 解析"

# Emulates frp's Go-template rendering for the only construct we use:
# {{ .Envs.NAME }}. A missing variable renders as "<no value>" like Go.
cat > "$TMP/render.py" <<'PY'
import os, re, sys
src = open(sys.argv[1], encoding="utf-8").read()
leftover = re.sub(r"\{\{\s*\.Envs\.[A-Za-z_][A-Za-z0-9_]*\s*\}\}", "", src)
if "{{" in leftover or "}}" in leftover:
    sys.stderr.write("template uses something other than {{ .Envs.X }}\n")
    sys.exit(3)
out = re.sub(r"\{\{\s*\.Envs\.([A-Za-z_][A-Za-z0-9_]*)\s*\}\}",
             lambda m: os.environ.get(m.group(1), "<no value>"), src)
sys.stdout.write(out)
PY

# Parses TOML with tomllib (3.11+) or, without it, a tiny line parser that is
# enough for our flat files, then runs the assertions passed as a module name.
cat > "$TMP/tomlcheck.py" <<'PY'
import json, re, sys
path, kind = sys.argv[1], sys.argv[2]
text = open(path, encoding="utf-8").read()
try:
    import tomllib
    data = tomllib.loads(text)
except ImportError:
    # Simple fallback: key = value lines, [[proxies]] tables, allowPorts list.
    data = {}
    cur = data
    for raw in text.splitlines():
        line = raw.split("#", 1)[0].strip()
        if not line:
            continue
        if line == "[[proxies]]":
            cur = {}
            data.setdefault("proxies", []).append(cur)
            continue
        m = re.match(r'^([A-Za-z0-9_.]+)\s*=\s*(.+)$', line)
        if not m:
            continue
        k, v = m.group(1), m.group(2).strip()
        if v.startswith('"'):
            v = v.strip('"')
        elif v in ("true", "false"):
            v = v == "true"
        elif re.match(r"^-?\d+$", v):
            v = int(v)
        elif v == "[":
            v = []
        node = cur
        parts = k.split(".")
        for p in parts[:-1]:
            node = node.setdefault(p, {})
        node[parts[-1]] = v
    if "allowPorts" in data:
        data["allowPorts"] = [{"single": int(x)} for x in re.findall(r"single\s*=\s*(\d+)", text)]

def g(d, dotted):
    for p in dotted.split("."):
        d = d[p]
    return d

errors = []
def need(cond, msg):
    if not cond:
        errors.append(msg)

if kind == "frpc":
    need(isinstance(g(data, "serverPort"), int), "serverPort must be an int")
    need(g(data, "auth.method") == "token", "auth.method")
    need(g(data, "auth.tokenSource.type") == "file", "tokenSource.type")
    need(g(data, "auth.tokenSource.file.path") == "/run/secrets/frp_token", "tokenSource path")
    need("token" not in data.get("auth", {}), "auth.token must not be set")
    need(g(data, "transport.tls.enable") is True, "tls.enable")
    need(data.get("loginFailExit") is False, "loginFailExit false")
    need("webServer" not in data, "no webServer")
    need(g(data, "metricsServer.port") == 0, "metrics off")
    px = data.get("proxies", [])
    need(len(px) == 1, "exactly one proxy")
    if px:
        p = px[0]
        need(p.get("type") == "udp", "proxy type udp")
        need(p.get("localPort") == 24642 and p.get("remotePort") == 24642, "24642 -> 24642")
        need(p.get("localIP") == "127.0.0.1", "localIP 127.0.0.1")
    print(json.dumps({"serverAddr": data.get("serverAddr"), "serverPort": data.get("serverPort")}))
elif kind == "frps":
    need(isinstance(g(data, "bindPort"), int), "bindPort int")
    need(g(data, "auth.tokenSource.file.path") == "/run/secrets/frp_token", "tokenSource path")
    need("token" not in data.get("auth", {}), "auth.token must not be set")
    need(g(data, "transport.tls.force") is True, "tls.force")
    need(data.get("allowPorts") == [{"single": 24642}], "allowPorts only 24642")
    need(data.get("maxPortsPerClient") == 1, "maxPortsPerClient 1")
    for k in ("webServer", "metricsServer", "vhostHTTPPort", "vhostHTTPSPort", "kcpBindPort", "quicBindPort"):
        need(k not in data, k + " must not be set")
    print(json.dumps({"bindAddr": data.get("bindAddr"), "bindPort": data.get("bindPort")}))
if errors:
    print("ERRORS: " + "; ".join(errors))
    sys.exit(1)
PY

render() { python3 "$TMP/render.py" "$1"; }

if FRP_SERVER_ADDR=203.0.113.10 FRP_SERVER_PORT=7000 FRPC_LOCAL_IP=127.0.0.1 render "$FRPC_TPL" > "$TMP/frpc.toml"; then
    pass "render frpc template"
else
    fail "render frpc template"
fi
out=$(python3 "$TMP/tomlcheck.py" "$TMP/frpc.toml" frpc 2>&1)
if [ $? -eq 0 ] && echo "$out" | grep -q '"serverAddr": "203.0.113.10"' && echo "$out" | grep -q '"serverPort": 7000'; then
    pass "frpc TOML parses and has the expected keys"
else
    fail "frpc TOML parses and has the expected keys" "$out"
fi

FRP_SERVER_ADDR=2001:db8::10 FRP_SERVER_PORT=7000 FRPC_LOCAL_IP=127.0.0.1 render "$FRPC_TPL" > "$TMP/frpc6.toml"
out=$(python3 "$TMP/tomlcheck.py" "$TMP/frpc6.toml" frpc 2>&1)
if [ $? -eq 0 ] && echo "$out" | grep -q '"serverAddr": "2001:db8::10"'; then
    pass "frpc TOML with IPv6 serverAddr (no brackets)"
else
    fail "frpc TOML with IPv6 serverAddr" "$out"
fi

# Missing env renders "<no value>" -> serverPort is not a valid TOML value.
(unset FRP_SERVER_PORT; FRP_SERVER_ADDR=x render "$FRPC_TPL") > "$TMP/frpc-bad.toml"
if [ "$HAVE_TOMLLIB" -eq 1 ]; then
    if python3 -c 'import sys,tomllib; tomllib.loads(open(sys.argv[1]).read())' "$TMP/frpc-bad.toml" 2>/dev/null; then
        fail "missing FRP_SERVER_PORT makes the TOML invalid (why the entrypoint checks first)"
    else
        pass "missing FRP_SERVER_PORT makes the TOML invalid (why the entrypoint checks first)"
    fi
fi

if FRPS_BIND_ADDR=0.0.0.0 FRPS_BIND_PORT=7000 render "$VPS_DIR/frps.toml.tpl" > "$TMP/frps.toml"; then
    pass "render frps template"
else
    fail "render frps template"
fi
out=$(python3 "$TMP/tomlcheck.py" "$TMP/frps.toml" frps 2>&1)
if [ $? -eq 0 ] && echo "$out" | grep -q '"bindPort": 7000'; then
    pass "frps TOML parses and has the expected keys"
else
    fail "frps TOML parses and has the expected keys" "$out"
fi
FRPS_BIND_ADDR=:: FRPS_BIND_PORT=443 render "$VPS_DIR/frps.toml.tpl" > "$TMP/frps6.toml"
out=$(python3 "$TMP/tomlcheck.py" "$TMP/frps6.toml" frps 2>&1)
if [ $? -eq 0 ] && echo "$out" | grep -q '"bindAddr": "::"'; then
    pass "frps TOML with bindAddr :: (IPv6)"
else
    fail "frps TOML with bindAddr ::" "$out"
fi

# The fallback parser (for Python < 3.11) must reach the same verdicts.
fallback() { python3 -c 'import sys; sys.modules["tomllib"] = None; sys.argv = sys.argv[1:]; exec(open(sys.argv[0]).read())' "$TMP/tomlcheck.py" "$@"; }
out=$(fallback "$TMP/frpc.toml" frpc 2>&1)
if [ $? -eq 0 ] && echo "$out" | grep -q '"serverPort": 7000'; then pass "fallback TOML check (no tomllib): frpc"; else fail "fallback TOML check: frpc" "$out"; fi
out=$(fallback "$TMP/frps.toml" frps 2>&1)
if [ $? -eq 0 ] && echo "$out" | grep -q '"bindPort": 7000'; then pass "fallback TOML check (no tomllib): frps"; else fail "fallback TOML check: frps" "$out"; fi
sed 's/^remotePort = 24642/remotePort = 18642/' "$TMP/frpc.toml" > "$TMP/frpc-wrong.toml"
if fallback "$TMP/frpc-wrong.toml" frpc >/dev/null 2>&1; then fail "fallback TOML check rejects a wrong remotePort"; else pass "fallback TOML check rejects a wrong remotePort"; fi
if python3 "$TMP/tomlcheck.py" "$TMP/frpc-wrong.toml" frpc >/dev/null 2>&1; then fail "TOML check rejects a wrong remotePort"; else pass "TOML check rejects a wrong remotePort"; fi

for f in "$FRPC_TPL" "$VPS_DIR/frps.toml.tpl"; do
    if grep -E '^[[:space:]]*auth\.token[[:space:]]*=' "$f" >/dev/null; then
        fail "no hard-coded auth.token in $(basename "$f")"
    else
        pass "no hard-coded auth.token in $(basename "$f")"
    fi
done

# ---------------------------------------------------------------------------
section "compose files / compose 文件"
if [ "$HAVE_YAML" -eq 1 ]; then
cat > "$TMP/compose_check.py" <<'PY'
import re, sys, yaml
main_f, relay_f, vps_f = sys.argv[1:4]
errors = []
def need(c, m):
    if not c:
        errors.append(m)

main = yaml.safe_load(open(main_f))
relay = yaml.safe_load(open(relay_f))
vps = yaml.safe_load(open(vps_f))

svcs = main["services"]
need("stardew-server" in svcs, "main compose has service stardew-server")
ports = [str(p) for p in svcs["stardew-server"].get("ports", [])]
need("24642:24642/udp" in ports, "main compose publishes 24642:24642/udp")

f = relay["services"]["frpc"]
need(set(f["profiles"]) == {"relay-frp", "relay"}, "frpc profiles relay-frp + relay")
need(re.match(r"^fatedier/frpc:v0\.72\.1@sha256:[0-9a-f]{64}$", f["image"]) is not None, "frpc image pinned tag+digest")
need(f["network_mode"] == "${FRPC_NETWORK_MODE:-service:stardew-server}", "frpc network_mode default")
need("ports" not in f, "frpc publishes no ports")
need(f.get("read_only") is True, "frpc read_only")
need(f.get("cap_drop") == ["ALL"], "frpc cap_drop ALL")
need(not f.get("cap_add"), "frpc adds no capability (no DAC_READ_SEARCH)")
need(f.get("secrets") == ["frp_token"], "frpc uses secret frp_token")
need("stardew-server" in f.get("depends_on", {}), "frpc depends_on stardew-server")
env = f.get("environment", [])
need(not any("TOKEN" in e.split("=", 1)[0] for e in env), "no token in frpc environment")
need(relay["secrets"]["frp_token"]["file"].startswith("${FRP_TOKEN_FILE:-./data/"), "token file default under data/")
for v in f["volumes"]:
    need(v.endswith(":ro"), "volume read-only: " + v)

s = vps["services"]["frps"]
need(re.match(r"^fatedier/frps:v0\.72\.1@sha256:[0-9a-f]{64}$", s["image"]) is not None, "frps image pinned tag+digest")
need(s.get("network_mode") == "host", "frps host network")
need(s.get("secrets") == ["frp_token"], "frps uses secret")
need(not any("TOKEN" in e.split("=", 1)[0] for e in s.get("environment", [])), "no token in frps env")
need(s.get("cap_drop") == ["ALL"], "frps cap_drop ALL")
need(s.get("cap_add") == ["NET_BIND_SERVICE"], "frps adds only NET_BIND_SERVICE (no DAC_READ_SEARCH)")
need(vps["secrets"]["frp_token"]["file"] == "./frp_token", "frps secret file")
need(s.get("command") == ["-c", "/etc/frp/frps.toml"], "frps command")
need(any(v.startswith("./frps.toml.tpl:/etc/frp/frps.toml") for v in s["volumes"]), "frps template mounted as .toml")

if errors:
    print("\n".join(errors))
    sys.exit(1)
PY
    out=$(python3 "$TMP/compose_check.py" "$MAIN_COMPOSE" "$RELAY_COMPOSE" "$VPS_DIR/docker-compose.vps.yml" 2>&1)
    if [ $? -eq 0 ]; then pass "compose files parse and match the design"; else fail "compose files parse and match the design" "$out"; fi
else
    echo "  (PyYAML missing, compose checks skipped)"
fi

# ---------------------------------------------------------------------------
section "frpc-entrypoint.sh functions / 启动脚本函数"

lib() {
    # Run a snippet with the entrypoint sourced as a library, under POSIX sh.
    PUPPY_FRPC_ENTRYPOINT_LIB=1 sh -c ". \"$ENTRY\"; $1"
}

check "valid_host IPv4" lib 'valid_host 203.0.113.5'
check "valid_host domain" lib 'valid_host relay.example.net'
check "valid_host IPv6" lib 'valid_host 2001:db8::1'
check "valid_host rejects empty" lib '! valid_host ""'
check "valid_host rejects <no value>" lib '! valid_host "<no value>"'
check "valid_host rejects quote injection" lib '! valid_host "1.2.3.4\" x=\"y"'
check "valid_host rejects placeholder" lib '! valid_host your.vps.ip'
check "valid_port 7000" lib 'valid_port 7000'
check "valid_port rejects 0" lib '! valid_port 0'
check "valid_port rejects 70000" lib '! valid_port 70000'
check "valid_port rejects text" lib '! valid_port 7000x'
check "strip_brackets IPv6" lib '[ "$(strip_brackets "[2001:db8::1]")" = "2001:db8::1" ]'
check "strip_brackets leaves IPv4" lib '[ "$(strip_brackets 1.2.3.4)" = "1.2.3.4" ]'
check "watchdog applies to service:" lib 'FRPC_NETWORK_MODE=service:stardew-server watchdog_applies'
check "watchdog applies by default" lib 'unset FRPC_NETWORK_MODE; watchdog_applies'
check "watchdog not for host" lib 'FRPC_NETWORK_MODE=host; ! watchdog_applies'

printf '%s\n' "$SAMPLE_TOKEN" > "$TMP/tok-good"
printf 'short\n' > "$TMP/tok-short"
printf 'aaaaaaaaaaaaaaaa bbbbbbbbbbbbbbbbb\n' > "$TMP/tok-space"
printf 'aaaaaaaaaaaaaaaaaaaa\nbbbbbbbbbbbbbbbbbbbbb\n' > "$TMP/tok-two"
check "token_file_ok good" lib "token_file_ok '$TMP/tok-good'"
check "token_file_ok missing -> 2" lib "token_file_ok '$TMP/nope'; [ \$? -eq 2 ]"
check "token_file_ok short -> 3" lib "token_file_ok '$TMP/tok-short'; [ \$? -eq 3 ]"
check "token_file_ok inner space -> 4" lib "token_file_ok '$TMP/tok-space'; [ \$? -eq 4 ]"
check "token_file_ok two lines -> 4" lib "token_file_ok '$TMP/tok-two'; [ \$? -eq 4 ]"

# Fake /proc/net with and without a socket on 24642 (0x6042).
mkdir -p "$TMP/proc-yes" "$TMP/proc-no" "$TMP/proc-v6"
hdr='  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode ref pointer drops'
printf '%s\n  12: 00000000:6042 00000000:0000 07 00000000:00000000 00:00000000 00000000  1000        0 1 2 0 0\n' "$hdr" > "$TMP/proc-yes/udp"
printf '%s\n  12: 0100007F:1F90 00000000:0000 07 00000000:00000000 00:00000000 00000000  1000        0 1 2 0 0\n' "$hdr" > "$TMP/proc-no/udp"
printf '%s\n' "$hdr" > "$TMP/proc-v6/udp"
printf '%s\n   5: 00000000000000000000000000000000:6042 00000000000000000000000000000000:0000 07 00000000:00000000 00:00000000 00000000  1000 0 1 2 0 0\n' "$hdr" > "$TMP/proc-v6/udp6"
check "game_socket_present udp" lib "PROC_NET_DIR='$TMP/proc-yes' game_socket_present"
check "game_socket_present udp6" lib "PROC_NET_DIR='$TMP/proc-v6' game_socket_present"
check "game_socket_present none" lib "PROC_NET_DIR='$TMP/proc-no'; ! game_socket_present"

# check_environment: good, bad, and the token must never appear in output.
out=$(FRP_SERVER_ADDR='[2001:db8::1]' FRP_SERVER_PORT=7000 FRPC_LOCAL_IP=127.0.0.1 FRP_TOKEN_PATH="$TMP/tok-good" \
      lib 'check_environment && echo "ADDR=$FRP_SERVER_ADDR"' 2>&1)
if [ $? -eq 0 ] && echo "$out" | grep -q '^ADDR=2001:db8::1$'; then
    pass "check_environment ok and strips IPv6 brackets"
else
    fail "check_environment ok and strips IPv6 brackets" "$out"
fi
out=$(unset FRP_SERVER_ADDR; FRP_SERVER_PORT=abc FRPC_LOCAL_IP=127.0.0.1 FRP_TOKEN_PATH="$TMP/tok-short" lib 'check_environment' 2>&1)
rc=$?
if [ $rc -ne 0 ] && echo "$out" | grep -q FRP_SERVER_ADDR && echo "$out" | grep -q FRP_SERVER_PORT && echo "$out" | grep -q '16'; then
    pass "check_environment reports every problem"
else
    fail "check_environment reports every problem" "$out"
fi
out=$(FRP_SERVER_ADDR=1.2.3.4 FRP_SERVER_PORT=7000 FRPC_LOCAL_IP=127.0.0.1 FRPC_NETNS_WATCHDOG=x FRP_TOKEN_PATH="$TMP/tok-good" lib 'check_environment' 2>&1)
if [ $? -ne 0 ] && echo "$out" | grep -q FRPC_NETNS_WATCHDOG; then pass "check_environment rejects bad watchdog value"; else fail "check_environment rejects bad watchdog value" "$out"; fi

# A token file frpc cannot read (no capabilities in the container): own error with the fix.
# Run as another user (needs root + runuser + nobody) so the 600 file is really unreadable.
if [ "$(id -u)" = "0" ] && id nobody >/dev/null 2>&1 && command -v runuser >/dev/null 2>&1; then
    urd="$(mktemp -d /tmp/puppy-relay-unread-XXXXXX)"; chmod 755 "$urd"
    cp "$ENTRY" "$urd/entry.sh"; chmod 644 "$urd/entry.sh"
    printf '%s\n' "$SAMPLE_TOKEN" > "$urd/tok"; chmod 600 "$urd/tok"
    out=$(runuser -u nobody -- env PUPPY_FRPC_ENTRYPOINT_LIB=1 FRP_SERVER_ADDR=1.2.3.4 FRP_SERVER_PORT=7000 FRPC_LOCAL_IP=127.0.0.1 \
          FRP_TOKEN_PATH="$urd/tok" sh -c ". '$urd/entry.sh'; check_environment" 2>&1); rc=$?
    if [ $rc -ne 0 ] && echo "$out" | grep -q 'chmod 644' && echo "$out" | grep -q '读不了'; then
        pass "unreadable token file: clear error with the fix (chmod 644 / set-token.sh)"
    else
        fail "unreadable token file: clear error with the fix (chmod 644 / set-token.sh)" "rc=$rc out=$out"
    fi
    chmod 644 "$urd/tok"
    out=$(runuser -u nobody -- env PUPPY_FRPC_ENTRYPOINT_LIB=1 FRP_SERVER_ADDR=1.2.3.4 FRP_SERVER_PORT=7000 FRPC_LOCAL_IP=127.0.0.1 \
          FRP_TOKEN_PATH="$urd/tok" sh -c ". '$urd/entry.sh'; check_environment" 2>&1); rc=$?
    if [ $rc -eq 0 ]; then pass "token file mode 644 readable without privileges"; else fail "token file mode 644 readable without privileges" "$out"; fi
    rm -rf "$urd"
else
    echo "  SKIP: unreadable token file test (needs root, runuser and the user nobody)"
fi

# Full main() with a stub frpc binary.
cat > "$TMP/frpc-stub" <<EOF
#!/bin/sh
echo "stub \$*" >> "$TMP/frpc-calls"
case "\$1" in verify) exit \${STUB_VERIFY_RC:-0} ;; esac
if [ -n "\${STUB_SLEEP:-}" ]; then
    sleep "\$STUB_SLEEP" &
    p=\$!
    trap 'kill \$p 2>/dev/null; exit 0' TERM
    wait \$p
fi
exit 0
EOF
chmod +x "$TMP/frpc-stub"
common_env=(FRPC_BIN="$TMP/frpc-stub" FRPC_CONFIG=/etc/frp/frpc.toml FRP_TOKEN_PATH="$TMP/tok-good"
            FRP_SERVER_ADDR=203.0.113.10 FRP_SERVER_PORT=7000 FRPC_LOCAL_IP=127.0.0.1)

rm -f "$TMP/frpc-calls"
out=$(env "${common_env[@]}" FRPC_NETNS_WATCHDOG=0 sh "$ENTRY" 2>&1)
rc=$?
calls=$(cat "$TMP/frpc-calls" 2>/dev/null)
if [ $rc -eq 0 ] && [ "$(echo "$calls" | head -n1)" = "stub verify -c /etc/frp/frpc.toml" ] \
   && [ "$(echo "$calls" | sed -n 2p)" = "stub -c /etc/frp/frpc.toml" ]; then
    pass "main: verify then exec frpc"
else
    fail "main: verify then exec frpc" "rc=$rc calls=$calls out=$out"
fi
if echo "$out" | grep -qF "$SAMPLE_TOKEN"; then fail "main output never contains the token"; else pass "main output never contains the token"; fi

rm -f "$TMP/frpc-calls"
out=$(env "${common_env[@]}" STUB_VERIFY_RC=1 sh "$ENTRY" 2>&1); rc=$?
if [ $rc -eq 65 ] && ! grep -q '^stub -c' "$TMP/frpc-calls"; then pass "main: failed verify -> exit 65, frpc not started"; else fail "main: failed verify -> exit 65" "rc=$rc"; fi

rm -f "$TMP/frpc-calls"
out=$(env "${common_env[@]}" FRP_SERVER_ADDR= sh "$ENTRY" 2>&1); rc=$?
if [ $rc -eq 64 ] && [ ! -f "$TMP/frpc-calls" ]; then pass "main: missing address -> exit 64, frpc never run"; else fail "main: missing address -> exit 64" "rc=$rc"; fi

# Watchdog: no game socket -> exits 1 after the limit.
rm -f "$TMP/frpc-calls"
start=$(date +%s)
out=$(env "${common_env[@]}" STUB_SLEEP=30 FRPC_NETWORK_MODE=service:stardew-server FRPC_NETNS_WATCHDOG=2 \
      FRPC_NETNS_WATCHDOG_INTERVAL=1 PROC_NET_DIR="$TMP/proc-no" timeout 20 sh "$ENTRY" 2>&1); rc=$?
dur=$(( $(date +%s) - start ))
if [ $rc -eq 1 ] && [ $dur -lt 15 ] && echo "$out" | grep -q "UDP 24642"; then
    pass "watchdog exits 1 when the game socket is gone (${dur}s)"
else
    fail "watchdog exits 1 when the game socket is gone" "rc=$rc dur=$dur out=$out"
fi

# Watchdog with socket present: frpc's own exit code is passed through.
out=$(env "${common_env[@]}" STUB_SLEEP=3 FRPC_NETWORK_MODE=service:stardew-server FRPC_NETNS_WATCHDOG=2 \
      FRPC_NETNS_WATCHDOG_INTERVAL=1 PROC_NET_DIR="$TMP/proc-yes" timeout 20 sh "$ENTRY" 2>&1); rc=$?
if [ $rc -eq 0 ]; then pass "watchdog keeps frpc while the game socket exists"; else fail "watchdog keeps frpc while the game socket exists" "rc=$rc out=$out"; fi

# host network mode: watchdog skipped even if configured.
rm -f "$TMP/frpc-calls"
out=$(env "${common_env[@]}" FRPC_NETWORK_MODE=host FRPC_NETNS_WATCHDOG=2 PROC_NET_DIR="$TMP/proc-no" timeout 20 sh "$ENTRY" 2>&1); rc=$?
if [ $rc -eq 0 ] && echo "$out" | grep -q "watchdog not used"; then pass "watchdog skipped in host mode"; else fail "watchdog skipped in host mode" "rc=$rc out=$out"; fi

check "no DAC_READ_SEARCH capability in any relay compose file" \
    bash -c "! grep -Eq '^[[:space:]]*-[[:space:]]*DAC_READ_SEARCH' '$RELAY_COMPOSE' '$VPS_DIR/docker-compose.vps.yml'"

# ---------------------------------------------------------------------------
section "set-token.sh / 写入令牌"
tokfile="$TMP/home/data/relay/frp_token"
out=$(printf '  %s  \n' "$SAMPLE_TOKEN" | FRP_TOKEN_FILE="$tokfile" bash "$SET_TOKEN" 2>&1); rc=$?
if [ $rc -eq 0 ] && [ "$(cat "$tokfile")" = "$SAMPLE_TOKEN" ]; then pass "set-token writes the trimmed token"; else fail "set-token writes the trimmed token" "$out"; fi
check "set-token file mode 644 (readable by frpc without capabilities)" test "$(stat -c %a "$tokfile")" = "644"
check "set-token folder mode 700 (other host users kept out)" test "$(stat -c %a "$(dirname "$tokfile")")" = "700"
if echo "$out" | grep -qF "$SAMPLE_TOKEN"; then fail "set-token never prints the token"; else pass "set-token never prints the token"; fi
out=$(printf 'short\n' | FRP_TOKEN_FILE="$TMP/t2" bash "$SET_TOKEN" 2>&1); rc=$?
if [ $rc -ne 0 ] && [ ! -f "$TMP/t2" ]; then pass "set-token rejects a short token"; else fail "set-token rejects a short token"; fi
out=$(FRP_TOKEN_FILE="$TMP/t3" bash "$SET_TOKEN" "$SAMPLE_TOKEN" </dev/null 2>&1); rc=$?
if [ $rc -ne 0 ] && [ ! -f "$TMP/t3" ]; then pass "set-token refuses the token as an argument"; else fail "set-token refuses the token as an argument"; fi

# ---------------------------------------------------------------------------
section "install-vps.sh / uninstall-vps.sh (no firewall, no docker)"
vdir="$TMP/vps"
out=$(bash "$VPS_DIR/install-vps.sh" --dir "$vdir" --no-firewall --no-start 2>&1); rc=$?
if [ $rc -eq 0 ]; then pass "install-vps first run"; else fail "install-vps first run" "$out"; fi
tok1=$(cat "$vdir/frp_token" 2>/dev/null)
if [[ "$tok1" =~ ^[0-9a-f]{64}$ ]]; then pass "token is 64 hex chars (256 bit)"; else fail "token is 64 hex chars"; fi
check "token mode 600" test "$(stat -c %a "$vdir/frp_token")" = "600"
if [ "$(id -u)" = "0" ]; then
    check "token owned by root (frps reads it as root without capabilities)" test "$(stat -c %u "$vdir/frp_token")" = "0"
fi
check "install dir mode 700" test "$(stat -c %a "$vdir")" = "700"
check ".env mode 600" test "$(stat -c %a "$vdir/.env")" = "600"
if [ -n "$tok1" ] && echo "$out" | grep -qF "$tok1"; then fail "install output never contains the token"; else pass "install output never contains the token"; fi
check "compose + template copied" test -f "$vdir/docker-compose.vps.yml" -a -f "$vdir/frps.toml.tpl" -a -f "$vdir/uninstall-vps.sh"
check ".env defaults" grep -qx 'FRPS_BIND_PORT=7000' "$vdir/.env"

out=$(bash "$VPS_DIR/install-vps.sh" --dir "$vdir" --no-firewall --no-start --ipv6 --bind-port 7443 2>&1); rc=$?
tok2=$(cat "$vdir/frp_token")
if [ $rc -eq 0 ] && [ "$tok1" = "$tok2" ]; then pass "second run keeps the token (idempotent)"; else fail "second run keeps the token" "$out"; fi
check ".env updated: port" grep -qx 'FRPS_BIND_PORT=7443' "$vdir/.env"
check ".env updated: ::" grep -qx 'FRPS_BIND_ADDR="::"' "$vdir/.env"
out=$(bash "$VPS_DIR/install-vps.sh" --dir "$vdir" --no-firewall --no-start 2>&1)
check "third run keeps previous options" grep -qx 'FRPS_BIND_PORT=7443' "$vdir/.env"

out=$(bash "$VPS_DIR/install-vps.sh" --dir "$vdir" --no-firewall --no-start --rotate-token 2>&1); rc=$?
tok3=$(cat "$vdir/frp_token")
if [ $rc -eq 0 ] && [ "$tok3" != "$tok2" ] && [[ "$tok3" =~ ^[0-9a-f]{64}$ ]]; then pass "--rotate-token makes a new token"; else fail "--rotate-token makes a new token"; fi
if echo "$out" | grep -q "令牌已更换"; then pass "--rotate-token warns that the game host needs the new token"; else fail "--rotate-token warning" "$out"; fi

out=$(bash "$VPS_DIR/install-vps.sh" --dir "$vdir" --no-firewall --no-start --show-token 2>&1)
if echo "$out" | grep -qF "$tok3"; then pass "--show-token prints the token only when asked"; else fail "--show-token prints the token"; fi

out=$(bash "$VPS_DIR/install-vps.sh" --dir "$TMP/vbad" --no-firewall --no-start --bind-port 24642 2>&1); rc=$?
if [ $rc -ne 0 ]; then pass "install rejects control port 24642"; else fail "install rejects control port 24642"; fi
out=$(bash "$VPS_DIR/install-vps.sh" --dir "$TMP/vbad" --no-firewall --no-start --allow-from 'x;rm' 2>&1); rc=$?
if [ $rc -ne 0 ]; then pass "install rejects a bad --allow-from"; else fail "install rejects a bad --allow-from"; fi

# Rendered template from the install dir with its .env values.
set -a; . "$vdir/.env"; set +a
render "$vdir/frps.toml.tpl" > "$TMP/frps-inst.toml"
out=$(python3 "$TMP/tomlcheck.py" "$TMP/frps-inst.toml" frps 2>&1)
if [ $? -eq 0 ] && echo "$out" | grep -q '"bindPort": 7443'; then pass "installed frps template renders with installed .env"; else fail "installed frps template renders" "$out"; fi
unset FRPS_BIND_ADDR FRPS_BIND_PORT

# Firewall bookkeeping: uninstall replays recorded rules with a fake ufw.
mkdir -p "$TMP/bin"
cat > "$TMP/bin/ufw" <<EOF
#!/bin/sh
echo "ufw \$*" >> "$TMP/ufw-calls"
EOF
chmod +x "$TMP/bin/ufw"
printf 'ufw|allow 24642/udp\nufw|allow 7443/tcp\n' > "$vdir/install.state"
# uninstall needs root for firewall work; run the replay only when we are root.
if [ "$(id -u)" -eq 0 ]; then
    out=$(PATH="$TMP/bin:$PATH" bash "$VPS_DIR/uninstall-vps.sh" --dir "$vdir" --no-stop 2>&1); rc=$?
    if [ $rc -eq 0 ] && grep -qx 'ufw delete allow 24642/udp' "$TMP/ufw-calls" && grep -qx 'ufw delete allow 7443/tcp' "$TMP/ufw-calls"; then
        pass "uninstall removes exactly the recorded ufw rules"
    else
        fail "uninstall removes exactly the recorded ufw rules" "$out"
    fi
    check "uninstall empties the state file" test ! -s "$vdir/install.state"
    check "uninstall keeps files without --purge" test -f "$vdir/frp_token"
else
    echo "  (not root: ufw replay test skipped)"
fi
out=$(bash "$VPS_DIR/uninstall-vps.sh" --dir "$vdir" --no-stop --no-firewall --purge 2>&1); rc=$?
if [ $rc -eq 0 ] && [ ! -e "$vdir" ]; then pass "uninstall --purge removes the install dir"; else fail "uninstall --purge" "$out"; fi
out=$(bash "$VPS_DIR/uninstall-vps.sh" --dir "$vdir" --no-stop --no-firewall --purge 2>&1); rc=$?
check "uninstall is safe to run again" test $rc -eq 0
mkdir -p "$TMP/notinstall"
out=$(bash "$VPS_DIR/uninstall-vps.sh" --dir "$TMP/notinstall" --no-stop --no-firewall --purge 2>&1); rc=$?
if [ $rc -ne 0 ] && [ -d "$TMP/notinstall" ]; then pass "uninstall --purge refuses a dir it did not install"; else fail "uninstall --purge refuses a foreign dir"; fi
out=$(bash "$VPS_DIR/uninstall-vps.sh" --dir / --no-stop --no-firewall --purge 2>&1); rc=$?
check "uninstall refuses /" test $rc -ne 0

# ---------------------------------------------------------------------------
section "check-exposed-ports.sh / 端口暴露检查"
if [ "$HAVE_YAML" -eq 1 ]; then
    # Run against the real files with a clean env file so the user's .env
    # does not change the result.
    : > "$TMP/empty.env"
    run_check() { env -u PANEL_BIND_HOST -u VNC_BIND_HOST -u METRICS_BIND_HOST "$@"; }

    out=$(run_check bash "$CHECK" -f "$MAIN_COMPOSE" -f "$RELAY_COMPOSE" --env-file "$TMP/empty.env" 2>&1); rc=$?
    if [ $rc -eq 1 ] && echo "$out" | grep -q "18642" && echo "$out" | grep -q "5900" && ! echo "$out" | grep -q "WARN.*9090"; then
        pass "defaults: warns for panel and VNC, not for metrics (127.0.0.1)"
    else
        fail "defaults: warns for panel and VNC" "rc=$rc $out"
    fi
    if echo "$out" | grep -q "24642 -> 24642/udp"; then pass "lists the game port"; else fail "lists the game port"; fi

    printf 'PANEL_BIND_HOST=127.0.0.1\nVNC_BIND_HOST="127.0.0.1"\n' > "$TMP/safe.env"
    out=$(run_check bash "$CHECK" -f "$MAIN_COMPOSE" -f "$RELAY_COMPOSE" --env-file "$TMP/safe.env" 2>&1); rc=$?
    if [ $rc -eq 0 ]; then pass "safe .env: no warnings"; else fail "safe .env: no warnings" "$out"; fi

    out=$(run_check PANEL_BIND_HOST=0.0.0.0 bash "$CHECK" -f "$MAIN_COMPOSE" --env-file "$TMP/safe.env" --no-frpc-check 2>&1); rc=$?
    if [ $rc -eq 1 ] && echo "$out" | grep -q 18642; then pass "shell env overrides .env (like compose)"; else fail "shell env overrides .env" "$out"; fi

    cat > "$TMP/bad-compose.yml" <<'EOF'
services:
  a:
    image: x
    ports:
      - "18701:18701"
      - "9090"
      - "[::]:5900:5900"
      - "[::1]:18642:18642"
      - "127.0.0.1:9091:9090"
      - target: 18642
        published: "8080"
        protocol: tcp
      - target: 24642
        published: 24642
        protocol: tcp
      - "${GAME_BIND:-0.0.0.0}:24642:24642/udp"
EOF
    out=$(bash "$CHECK" -f "$TMP/bad-compose.yml" --env-file "$TMP/empty.env" --no-frpc-check 2>&1); rc=$?
    nwarn=$(echo "$out" | grep -c '\[警告/WARN\]')
    if [ $rc -eq 1 ] && [ "$nwarn" -eq 5 ]; then
        pass "sample compose: 5 warnings (18701, bare 9090, [::]:5900, long-syntax 18642, tcp game port)"
    else
        fail "sample compose: 5 warnings" "rc=$rc nwarn=$nwarn $out"
    fi
    if echo "$out" | grep -q "\[::1\]:18642"; then pass "[::1] is treated as local"; else fail "[::1] is treated as local" "$out"; fi

    # frpc template with an extra proxy for the panel must be flagged.
    { cat "$FRPC_TPL"; printf '\n[[proxies]]\nname = "panel"\ntype = "tcp"\nlocalIP = "127.0.0.1"\nlocalPort = 18642\nremotePort = 18642\n'; } > "$TMP/frpc-extra.toml.tpl"
    out=$(bash "$CHECK" -f "$TMP/bad-compose.yml" --env-file "$TMP/empty.env" --frpc-template "$TMP/frpc-extra.toml.tpl" 2>&1); rc=$?
    if [ $rc -eq 1 ] && echo "$out" | grep -q "panel tcp 18642"; then pass "extra frpc proxy is flagged"; else fail "extra frpc proxy is flagged" "$out"; fi

    out=$(bash "$CHECK" -f "$TMP/does-not-exist.yml" 2>&1); rc=$?
    check "missing compose file -> exit 2" test $rc -eq 2
else
    echo "  (PyYAML missing, check-exposed-ports tests skipped)"
fi

# ---------------------------------------------------------------------------
section "docs / 文档"
DOC="$ROOT/docs/hostguard/networking.md"
check "networking.md exists" test -f "$DOC"
for word in "relay-frp" "IPv6" "24642" "WireGuard" "check-exposed-ports.sh" "set-token.sh" "install-vps.sh" "CGNAT" "手机"; do
    check "networking.md mentions $word" grep -q -- "$word" "$DOC"
done

# ---------------------------------------------------------------------------
echo
echo "Total: $RUN, failed: $FAILED"
if [ "$FAILED" -ne 0 ]; then
    printf '  - %s\n' "${FAILED_NAMES[@]}"
    exit 1
fi
echo "ALL PASSED"
