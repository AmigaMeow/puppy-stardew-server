#!/bin/bash
# Build HostGuard and copy it into docker/mods/HostGuard/ for the Docker image.
# 编译 HostGuard，并复制到 docker/mods/HostGuard/ 供镜像使用。
#
# Needs: .NET 6+ SDK, and a local Stardew Valley 1.6.x with SMAPI 4.x installed.
# The game is found automatically in the usual Steam/GOG folders; otherwise:
#   GAME_PATH="/path/to/Stardew Valley" bash src/HostGuard/build.sh
# The game DLLs are only referenced at build time and are never copied or committed.
#
#   bash src/HostGuard/build.sh --data-only
#     only copies the default rules.json / messages.json (no build, no game needed).
#     只复制默认的 rules.json / messages.json（不编译，不需要游戏）。
#
# Files copied to docker/mods/HostGuard/ / 复制到 docker/mods/HostGuard/ 的文件：
#   HostGuard.dll, manifest.json      always (after a successful build)
#   HostGuard.Core.dll                when the build produced it
#   rules.json, messages.json         always when src/HostGuard/ has them: these are the
#                                     image's DEFAULTS. On the server they are copied into
#                                     Mods/HostGuard only when missing, or when the server's
#                                     copy was never edited (docker/scripts/hostguard-setup.sh).
#   config.json                       only when docker/mods/HostGuard/ has none yet
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
REPO="$(cd "$HERE/../.." && pwd)"
OUT="$REPO/docker/mods/HostGuard"

copy_data_files() {
    local f
    mkdir -p "$OUT"
    for f in rules.json messages.json config.json; do
        if [ -f "$HERE/$f" ]; then
            cp -f "$HERE/$f" "$OUT/$f"
            echo "✓ $f -> $OUT"
        fi
    done
    if [ -f "$REPO/THIRD_PARTY_NOTICES.md" ]; then
        cp -f "$REPO/THIRD_PARTY_NOTICES.md" "$OUT/THIRD_PARTY_NOTICES.md"
        echo "✓ THIRD_PARTY_NOTICES.md -> $OUT"
    fi
}

if [ "${1:-}" = "--data-only" ]; then
    copy_data_files
    exit 0
fi

ARGS=(build "$HERE/HostGuard.csproj" -c Release -nologo)
if [ -n "${GAME_PATH:-}" ]; then
    ARGS+=("-p:GamePath=$GAME_PATH")
fi

dotnet "${ARGS[@]}"

DLL="$HERE/bin/Release/net6.0/HostGuard.dll"
if [ ! -f "$DLL" ]; then
    echo "HostGuard.dll not found at $DLL" >&2
    exit 1
fi

mkdir -p "$OUT"
cp -f "$DLL" "$HERE/manifest.json" "$OUT/"
echo "✓ HostGuard.dll -> $OUT"
# HostGuard.Core.dll (game-free core) is required by HostGuard.dll at runtime. Game/SMAPI DLLs
# are never copied (ModBuildConfig does not put them in the output folder; we copy by name anyway).
CORE="$(dirname "$DLL")/HostGuard.Core.dll"
if [ ! -f "$CORE" ]; then
    echo "HostGuard.Core.dll not found at $CORE" >&2
    exit 1
fi
cp -f "$CORE" "$OUT/"
echo "✓ HostGuard.Core.dll -> $OUT"
copy_data_files
