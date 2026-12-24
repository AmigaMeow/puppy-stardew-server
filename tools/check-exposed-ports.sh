#!/bin/bash
# =============================================================================
# check-exposed-ports.sh - which host ports does the stack publish?
# 检查这套部署在宿主机上发布了哪些端口，管理类端口是否对外开放
#
# Reads the compose files (no Docker needed), fills in ${VAR:-default} from
# the environment and the project's .env, and prints every published port.
# Warns when the web panel (18642), VNC (5900), metrics (9090), the
# Supervisor API (18701) or the manager (18700) is published on all
# addresses (0.0.0.0 / :: / no address). Also checks that the frpc relay
# template forwards only the game port 24642/udp.
# 读 compose 文件（不需要 Docker），按环境变量和项目 .env 展开 ${VAR:-默认值}，
# 列出所有发布到宿主机的端口。面板、VNC、指标、Supervisor API、manager
# 端口如果绑在所有地址上（0.0.0.0、:: 或没写地址）就警告。
# 同时检查 frpc 中继模板是否只转发游戏端口 24642/udp。
#
# Usage / 用法（项目根目录）:
#   tools/check-exposed-ports.sh                       # docker-compose.yml (+ relay file if present)
#   tools/check-exposed-ports.sh -f a.yml -f b.yml     # explicit files / 指定文件
#   tools/check-exposed-ports.sh --env-file .env.prod
#   tools/check-exposed-ports.sh --docker              # use "docker compose config" instead
#
# Exit code / 退出码: 0 = no warning 没有警告, 1 = warnings 有警告, 2 = error 出错
#
# Needs python3. The default mode also needs PyYAML (Debian/Ubuntu:
# python3-yaml). Without PyYAML, --docker uses "docker compose config
# --format json" and needs only the standard library.
# 需要 python3；默认模式还需要 PyYAML（python3-yaml）。没有 PyYAML 时可以用 --docker。
#
# This only reads configuration. To see what is REALLY listening right now:
# 这里只看配置；要看实际在监听什么，在宿主机上运行：
#   sudo ss -lntup
# =============================================================================

set -u

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
FILES=()
ENV_FILE=""
USE_DOCKER=0
FRPC_TEMPLATE=""
NO_FRPC_CHECK=0

usage() { sed -n '2,33p' "$0"; }

while [ $# -gt 0 ]; do
    case "$1" in
        -f|--file) [ $# -ge 2 ] || { echo "missing value for $1" >&2; exit 2; }; FILES+=("$2"); shift 2 ;;
        --env-file) [ $# -ge 2 ] || { echo "missing value for $1" >&2; exit 2; }; ENV_FILE="$2"; shift 2 ;;
        --frpc-template) [ $# -ge 2 ] || { echo "missing value for $1" >&2; exit 2; }; FRPC_TEMPLATE="$2"; shift 2 ;;
        --no-frpc-check) NO_FRPC_CHECK=1; shift ;;
        --docker) USE_DOCKER=1; shift ;;
        -h|--help) usage; exit 0 ;;
        *) echo "未知选项 / unknown option: $1" >&2; exit 2 ;;
    esac
done

if [ ${#FILES[@]} -eq 0 ]; then
    FILES=("$ROOT_DIR/docker-compose.yml")
    [ -f "$ROOT_DIR/docker-compose.relay.yml" ] && FILES+=("$ROOT_DIR/docker-compose.relay.yml")
fi
for f in "${FILES[@]}"; do
    [ -f "$f" ] || { echo "找不到文件 / file not found: $f" >&2; exit 2; }
done

# Project dir = directory of the first file (compose does the same).
PROJECT_DIR="$(cd "$(dirname "${FILES[0]}")" && pwd)"
if [ -z "$ENV_FILE" ] && [ -f "$PROJECT_DIR/.env" ]; then
    ENV_FILE="$PROJECT_DIR/.env"
fi
if [ -z "$FRPC_TEMPLATE" ] && [ -f "$PROJECT_DIR/docker/relay/frpc.toml.tpl" ]; then
    FRPC_TEMPLATE="$PROJECT_DIR/docker/relay/frpc.toml.tpl"
fi
[ "$NO_FRPC_CHECK" -eq 1 ] && FRPC_TEMPLATE=""

command -v python3 >/dev/null 2>&1 || { echo "需要 python3 / python3 is required" >&2; exit 2; }

DOCKER_JSON=""
if [ "$USE_DOCKER" -eq 1 ]; then
    command -v docker >/dev/null 2>&1 || { echo "没有 docker 命令 / docker not found" >&2; exit 2; }
    args=()
    for f in "${FILES[@]}"; do args+=(-f "$f"); done
    [ -n "$ENV_FILE" ] && args+=(--env-file "$ENV_FILE")
    DOCKER_JSON="$(mktemp)"
    trap 'rm -f "$DOCKER_JSON"' EXIT
    if ! docker compose "${args[@]}" config --format json > "$DOCKER_JSON"; then
        echo "docker compose config 失败 / failed" >&2
        exit 2
    fi
fi

export CEP_ENV_FILE="$ENV_FILE" CEP_DOCKER_JSON="$DOCKER_JSON" CEP_FRPC_TEMPLATE="$FRPC_TEMPLATE"

python3 - "${FILES[@]}" <<'PYEOF'
import json
import os
import re
import sys

SENSITIVE = {
    18642: "Web 管理面板 / web panel (PANEL_BIND_HOST)",
    5900: "VNC (VNC_BIND_HOST)",
    9090: "Prometheus 指标 / metrics (METRICS_BIND_HOST)",
    18701: "Supervisor API（只应在容器内 127.0.0.1）/ Supervisor API",
    18700: "stardew-manager API",
}
GAME_PORT = 24642
ALL_ADDRS = {"", "0.0.0.0", "::", "[::]"}

warnings = []


def warn(msg):
    warnings.append(msg)
    print("  [警告/WARN] " + msg)


# ---------------------------------------------------------------- env ------
def read_env_file(path):
    env = {}
    if not path:
        return env
    with open(path, encoding="utf-8") as fh:
        for raw in fh:
            line = raw.strip()
            if not line or line.startswith("#"):
                continue
            if line.startswith("export "):
                line = line[7:].lstrip()
            if "=" not in line:
                continue
            key, val = line.split("=", 1)
            key = key.strip()
            val = val.strip()
            if len(val) >= 2 and val[0] == val[-1] and val[0] in "\"'":
                val = val[1:-1]
            else:
                # strip inline comment " #..."
                val = re.split(r"\s+#", val, maxsplit=1)[0]
            env[key] = val
    return env


ENV = read_env_file(os.environ.get("CEP_ENV_FILE", ""))
ENV.update({k: v for k, v in os.environ.items() if not k.startswith("CEP_")})


def interpolate(text):
    """Subset of compose interpolation: $$, $VAR, ${VAR}, ${VAR:-d},
    ${VAR-d}, ${VAR:+a}, ${VAR+a}, ${VAR:?e}, ${VAR?e}; defaults may nest."""
    out = []
    i = 0
    n = len(text)
    while i < n:
        c = text[i]
        if c != "$":
            out.append(c)
            i += 1
            continue
        if i + 1 < n and text[i + 1] == "$":
            out.append("$")
            i += 2
            continue
        if i + 1 < n and text[i + 1] == "{":
            depth = 1
            j = i + 2
            while j < n and depth:
                if text[j] == "{":
                    depth += 1
                elif text[j] == "}":
                    depth -= 1
                j += 1
            if depth:
                raise ValueError("unterminated ${ in: " + text)
            body = text[i + 2 : j - 1]
            m = re.match(r"^([A-Za-z_][A-Za-z0-9_]*)(?:(:?[-+?])(.*))?$", body, re.S)
            if not m:
                raise ValueError("bad variable: ${" + body + "}")
            name, op, arg = m.group(1), m.group(2), m.group(3)
            val = ENV.get(name)
            if op is None:
                out.append(val or "")
            elif op in (":-", "-"):
                use_default = val is None or (op == ":-" and val == "")
                out.append(interpolate(arg) if use_default else val)
            elif op in (":+", "+"):
                has = val is not None and (op == "+" or val != "")
                out.append(interpolate(arg) if has else "")
            else:  # :? and ?
                missing = val is None or (op == ":?" and val == "")
                if missing:
                    raise ValueError("required variable %s: %s" % (name, arg))
                out.append(val)
            i = j
            continue
        m = re.match(r"[A-Za-z_][A-Za-z0-9_]*", text[i + 1 :])
        if m:
            out.append(ENV.get(m.group(0), ""))
            i += 1 + len(m.group(0))
            continue
        out.append("$")
        i += 1
    return "".join(out)


def walk(obj):
    if isinstance(obj, dict):
        return {k: walk(v) for k, v in obj.items()}
    if isinstance(obj, list):
        return [walk(v) for v in obj]
    if isinstance(obj, str):
        return interpolate(obj)
    return obj


# ------------------------------------------------------------- load --------
def load_services(files):
    """Return {service: {"ports": [...], "network_mode": str, "profiles": [...]}}."""
    docker_json = os.environ.get("CEP_DOCKER_JSON", "")
    services = {}
    if docker_json:
        with open(docker_json, encoding="utf-8") as fh:
            data = json.load(fh)
        docs = [data]
    else:
        try:
            import yaml  # PyYAML
        except ImportError:
            print("需要 PyYAML（apt install python3-yaml），或改用 --docker / PyYAML missing, or use --docker",
                  file=sys.stderr)
            sys.exit(2)
        docs = []
        for f in files:
            with open(f, encoding="utf-8") as fh:
                docs.append(walk(yaml.safe_load(fh) or {}))
    for doc in docs:
        for name, svc in (doc.get("services") or {}).items():
            svc = svc or {}
            cur = services.setdefault(name, {"ports": [], "network_mode": None, "profiles": []})
            cur["ports"].extend(svc.get("ports") or [])
            if svc.get("network_mode"):
                cur["network_mode"] = svc["network_mode"]
            if svc.get("profiles"):
                cur["profiles"] = list(svc["profiles"])
    return services


# ------------------------------------------------------------ ports --------
def expand_range(text):
    if text is None or text == "":
        return [None]
    text = str(text)
    if "-" in text:
        a, b = text.split("-", 1)
        return list(range(int(a), int(b) + 1))
    return [int(text)]


def parse_short(spec):
    """'[ip:][host:]container[/proto]' -> list of (ip, published, target, proto)."""
    spec = str(spec).strip()
    proto = "tcp"
    if "/" in spec:
        spec, proto = spec.rsplit("/", 1)
    ip = ""
    if spec.startswith("["):
        end = spec.index("]")
        ip = spec[: end + 1]
        spec = spec[end + 2 :]  # skip "]:"
        parts = spec.split(":")
    else:
        parts = spec.split(":")
        if len(parts) == 3:
            ip = parts.pop(0)
        elif len(parts) > 3:
            # bare IPv6 without brackets: last two parts are host:container
            ip = ":".join(parts[:-2])
            parts = parts[-2:]
    if len(parts) == 1:
        host, target = None, parts[0]
    else:
        host, target = parts[0] or None, parts[1]
    targets = expand_range(target)
    hosts = expand_range(host) if host else [None] * len(targets)
    if len(hosts) == 1 and len(targets) > 1:
        hosts = hosts * len(targets)
    return [(ip, h, t, proto) for h, t in zip(hosts, targets)]


def parse_long(entry):
    ip = str(entry.get("host_ip", "") or "")
    proto = str(entry.get("protocol", "tcp") or "tcp")
    target = entry.get("target")
    published = entry.get("published")
    targets = expand_range(target)
    hosts = expand_range(published) if published not in (None, "") else [None] * len(targets)
    if len(hosts) == 1 and len(targets) > 1:
        hosts = hosts * len(targets)
    return [(ip, h, t, proto) for h, t in zip(hosts, targets)]


def addr_label(ip):
    return ip if ip else "0.0.0.0/::（所有地址 / all addresses）"


def check_services(services):
    print("== 宿主机发布的端口 / ports published on the host ==")
    any_port = False
    for name in sorted(services):
        svc = services[name]
        prof = svc["profiles"]
        tag = " (profile: %s)" % ",".join(prof) if prof else ""
        nm = svc["network_mode"] or ""
        if nm == "host":
            print("- %s%s: network_mode=host（容器直接用宿主机网络，它监听的端口都在宿主机上）" % (name, tag))
        elif nm.startswith("service:") or nm.startswith("container:"):
            print("- %s%s: network_mode=%s（共用对方的网络，自己不发布端口）" % (name, tag, nm))
        for entry in svc["ports"]:
            try:
                rows = parse_long(entry) if isinstance(entry, dict) else parse_short(entry)
            except (ValueError, IndexError) as exc:
                warn("%s: 看不懂的端口写法 / cannot parse port %r (%s)" % (name, entry, exc))
                continue
            for ip, host, target, proto in rows:
                any_port = True
                hp = host if host is not None else "随机/random"
                print("- %s%s: %s:%s -> %s/%s" % (name, tag, addr_label(ip), hp, target, proto))
                public = ip in ALL_ADDRS
                if target in SENSITIVE and public:
                    warn("%s: %s 对所有地址开放（%s:%s）。建议绑 127.0.0.1，用 SSH 隧道访问。"
                         % (name, SENSITIVE[target], addr_label(ip), hp))
                    print("               %s is published on all addresses; bind it to 127.0.0.1." % SENSITIVE[target])
                elif target == GAME_PORT and proto != "udp":
                    warn("%s: 游戏端口 %s 用的是 %s，应为 udp / game port should be udp" % (name, target, proto))
    if not any_port:
        print("  （没有发布任何端口 / nothing published）")


# ------------------------------------------------------------- frpc --------
def check_frpc(path):
    print("== frpc 中继模板 / frpc relay template: %s ==" % path)
    with open(path, encoding="utf-8") as fh:
        lines = [l.split("#", 1)[0].strip() for l in fh]
    blocks = []
    cur = None
    for line in lines:
        if line == "[[proxies]]":
            cur = {}
            blocks.append(cur)
            continue
        if line.startswith("[["):
            cur = None
            continue
        if cur is not None and "=" in line:
            k, v = [x.strip() for x in line.split("=", 1)]
            cur[k] = v.strip('"')
    if any(l.startswith("webServer.port") for l in lines):
        warn("frpc 模板打开了 webServer（管理接口）/ frpc admin webServer enabled")
    if not blocks:
        warn("frpc 模板里没有 [[proxies]] / no proxies in frpc template")
    for b in blocks:
        desc = "%s %s %s -> %s" % (b.get("name"), b.get("type"), b.get("localPort"), b.get("remotePort"))
        print("- proxy " + desc)
        ok = b.get("type") == "udp" and b.get("localPort") == str(GAME_PORT) and b.get("remotePort") == str(GAME_PORT)
        if not ok:
            warn("frpc 模板只应转发 %s/udp，发现 / only %s/udp may go through the relay, found: %s"
                 % (GAME_PORT, GAME_PORT, desc))
    if len(blocks) > 1:
        warn("frpc 模板里有 %d 条转发，应只有 1 条 / %d proxies, expected 1" % (len(blocks), len(blocks)))


def main(files):
    try:
        services = load_services(files)
    except ValueError as exc:
        print("变量展开失败 / interpolation error: %s" % exc, file=sys.stderr)
        sys.exit(2)
    print("compose 文件 / files: " + ", ".join(files))
    if os.environ.get("CEP_ENV_FILE"):
        print("env 文件 / env file: " + os.environ["CEP_ENV_FILE"])
    check_services(services)
    tpl = os.environ.get("CEP_FRPC_TEMPLATE", "")
    if tpl:
        check_frpc(tpl)
    print()
    if warnings:
        print("结果：%d 条警告。/ Result: %d warning(s)." % (len(warnings), len(warnings)))
        sys.exit(1)
    print("结果：没有发现管理端口对外开放。/ Result: no management port published on all addresses.")
    sys.exit(0)


main(sys.argv[1:])
PYEOF
