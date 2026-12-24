#!/bin/bash
# Compile check for the HostGuard SMAPI mod without the game.
# 不装游戏时检查 HostGuard 模组代码能否编译。
#
# 1. builds the hand-written stub assemblies (Stardew Valley, StardewModdingAPI,
#    MonoGame.Framework, 0Harmony) in this folder;
# 2. compiles every .cs file of src/HostGuard against them plus src/HostGuard.Core,
#    with warnings as errors.
#    SMAPI's ModBuildConfig analyzer is not used: the 4.4.0 analyzer needs a newer C#
#    compiler (Roslyn 4.9) than the .NET 8.0.1xx SDK here (Roslyn 4.8).
#
# This only proves the code compiles against the ASSUMED signatures in the stubs.
# The real build (src/HostGuard/build.sh with the game installed) is still required.
# 这只能证明代码在“假设的接口”下能编译；正式编译仍然要在装了游戏的机器上跑 build.sh。
#
# Usage: bash tests/HostGuard.Stubs/stub-build.sh      (exit 0 = compiles)
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
export DOTNET_CLI_TELEMETRY_OPTOUT=1
export DOTNET_NOLOGO=1

ARGS=(build "$HERE/Check/HostGuard.StubCheck.csproj" -c Release -nologo -v:q)
# Optional: ANALYZER=/path/to/SMAPI.ModBuildConfig.Analyzer.dll (needs a matching compiler).
if [ -n "${ANALYZER:-}" ]; then
    ARGS+=("-p:ModBuildAnalyzer=$ANALYZER")
fi

# Consistency checks (no build needed): the image's copies of config.json / manifest.json
# equal the source ones, the versions agree, and config.json carries every new config group.
REPO="$(cd "$HERE/../.." && pwd)"
python3 - "$REPO" <<'PY'
import json, re, sys
repo = sys.argv[1]
src, img = repo + "/src/HostGuard", repo + "/docker/mods/HostGuard"
errors = []
for name in ("config.json", "manifest.json"):
    if open(f"{src}/{name}", "rb").read() != open(f"{img}/{name}", "rb").read():
        errors.append(f"docker/mods/HostGuard/{name} differs from src/HostGuard/{name}")
manifest = json.load(open(f"{src}/manifest.json"))
proj = re.search(r"<Version>([^<]+)</Version>", open(f"{src}/HostGuard.csproj").read()).group(1)
if manifest.get("Version") != proj:
    errors.append(f"manifest Version {manifest.get('Version')} != csproj Version {proj}")
config = json.load(open(f"{src}/config.json"))
for group in ("Monitor", "Policy", "Autopilot", "Thresholds", "Recovery", "SafeMode", "Chat", "Ipc", "Log", "Festival"):
    if not isinstance(config.get(group), dict):
        errors.append(f"config.json has no {group} group")
if config.get("TestMode") is not False:
    errors.append("config.json TestMode must default to false")
for e in errors:
    print("CHECK FAILED: " + e, file=sys.stderr)
if errors:
    sys.exit(1)
print(f"config/manifest checks OK (version {proj})")
PY

if dotnet "${ARGS[@]}"; then
    echo "STUB BUILD OK: src/HostGuard compiles against the stub game/SMAPI assemblies."
    echo "（只证明在假设的接口下能编译，正式编译仍需游戏环境）"
else
    echo "STUB BUILD FAILED" >&2
    exit 1
fi
