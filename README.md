<div align="center">

<table>
<tr>
<td width="30%" align="center">
  <img src="logo.png" alt="Puppy Stardew Server Logo" width="200"/>
</td>
<td width="70%">

# Puppy Stardew Server
## Dockerized Stardew Valley Multiplayer Server

[![Docker Pulls](https://img.shields.io/docker/pulls/truemanlive/puppy-stardew-server)](https://hub.docker.com/r/truemanlive/puppy-stardew-server)
[![Docker Image Size](https://img.shields.io/docker/image-size/truemanlive/puppy-stardew-server)](https://hub.docker.com/r/truemanlive/puppy-stardew-server)
[![GitHub Stars](https://img.shields.io/github/stars/AmigaMeow/puppy-stardew-server)](https://github.com/AmigaMeow/puppy-stardew-server)
[![License](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

English | [中文](README_CN.md)

**Production-ready deployment, browser-based operations, and persistent save management**

</td>
</tr>
</table>

</div>

---

## Project Status: Actively Maintained & Fully Open Source

> **This project is actively developed and welcomes community contributions** — bug fixes, security patches, and **new features** are all fair game. See [CONTRIBUTING.md](CONTRIBUTING.md) to get started. Licensed under **MIT**: free to use, modify, and redistribute, including for **commercial purposes**.

**What this project is.** A Dockerized, *always-on dedicated host* for Stardew Valley. The container runs the actual game and acts as the multiplayer host, paired with the built-in open-source **HostGuard 1.0.0** mod, an external **Supervisor**, and a **Web Management Panel** for 24/7 unattended operation.

**Architecture & HostGuard improvements.** Stardew Valley has no official headless dedicated-server mode — **the host is a full game participant**. Historically, festivals, weddings, non-skippable events, and container restarts (requiring manual VNC save reloads under `ServerAutoLoad`) were major pain points. The bundled **HostGuard (MIT, adapted from JunimoServer)** — now shipping with precompiled `HostGuard.dll` and `HostGuard.Core.dll` built and live-verified against **Stardew Valley 1.6.15 + SMAPI 4.5.2** — addresses these systematically:
- **Unattended co-op auto-load (no VNC after setup):** loads the save directly in co-op host mode (`multiplayerMode = 2`) and verifies UDP `24642` is listening;
- **Festival, wedding, cutscene & stuck-recovery automation:** handles all 8 main festivals (entry, countdown with `!event` skip, main event start, exit, timeout backstop) and all 4 Stardew 1.6 passive festivals, skips non-skippable host-blocking cutscenes, completes weddings without stalling clients, and runs L0–L5 stuck recovery with safe mode;
- **External Supervisor & Web Panel:** heartbeat monitoring, bounded restarts with `HALTED` protection, per-day and season-end save backups, Discord / Telegram / webhook alerts, and a live "Host Status" page.

See [`docs/hostguard/`](docs/hostguard/README.md) and [KNOWN_ISSUES.md](KNOWN_ISSUES.md). You can switch back to the legacy mod stack at any time by setting `HOSTGUARD_ENABLED=false` in `.env` (saves are backed up automatically before switching).

**Best fit:** hobbyist and community groups wanting a 24/7 persistent Stardew Valley world accessible across PC / Mac / Android / iOS via IP direct join or self-hosted frp relay.

---

## Overview

Puppy Stardew Server packages Stardew Valley, SMAPI, and a curated server-oriented mod stack into a Docker-based deployment workflow. The project is designed for operators who want a repeatable multiplayer server setup with persistent data, predictable restart behavior, and a web-based management surface.

It supports both one-command bootstrap and manual Docker Compose deployment. Once installed, the server can be operated through the web panel for save management, log inspection, runtime configuration, backups, and mod workflows.

## Project Architecture

The runtime is organized as a single game container with persistent bind mounts for saves, logs, backups, panel state, and custom mods. The web panel and automation scripts live alongside the game process so operators can manage the server without attaching to the container for routine tasks.

```mermaid
graph TB
    subgraph "Client Layer"
        PC[PC Players]
        Mobile[iOS/Android Players]
        Console[Console Players]
    end

    subgraph "Network Layer"
        FW[Firewall<br/>Port 24642/UDP]
        VNC[VNC Access<br/>Port 5900/TCP]
        Metrics[Metrics<br/>Port 9090/TCP]
        WebPanel[Web Panel<br/>Port 18642/TCP]
    end

    subgraph "Docker Container"
        Entry[Entrypoint Script]
        Steam[SteamCMD<br/>Game Downloader]
        SMAPI[SMAPI 4.5.2<br/>Mod Loader]
        Sup[Supervisor<br/>Heartbeat / Backup / Alerts]

        subgraph "Game Mods"
            HG[HostGuard v1.0.0<br/>Co-op AutoLoad + Festivals/Recovery]
            AHH[AutoHideHost v1.2.2<br/>Instant Sleep + Hidden Host]
            AOS[Always On Server v1.20.3<br/>24/7 Automation]
            SLG[Skill Level Guard v1.4.0<br/>Skill Protection]
        end

        Game[Stardew Valley 1.6.15<br/>Game Server]
    end

    subgraph "Data Persistence"
        Saves[(Save Files)]
        Config[(Mod Configs)]
        SteamData[(Steam Cache)]
    end

    PC --> FW
    Mobile --> FW
    Console --> FW
    FW --> Game

    VNC -.-> Entry
    Entry --> Steam
    Entry --> Sup
    Steam --> SMAPI
    SMAPI --> HG
    SMAPI --> AHH
    SMAPI --> AOS
    SMAPI --> SLG
    HG --> Game
    AHH --> Game
    AOS --> Game
    SLG --> Game
    Sup -.-> Game

    Game -.-> Saves
    Game -.-> Config
    Steam -.-> SteamData

    style HG fill:#98FB98
    style AHH fill:#90EE90
    style Game fill:#FFD700
    style SMAPI fill:#87CEEB
    style SLG fill:#FFA500
```

## Core Capabilities

- **One-command bootstrap** for first-time deployment on Docker hosts
- **Manual Compose deployment** for operators who prefer explicit infrastructure control
- **Persistent runtime state** for saves, logs, backups, panel authentication, and uploaded mods
- **Integrated web panel** for status, logs, saves, config changes, and operational actions
- **Automatic save loading** through the bundled server automation stack
- **Headless operation** with optional VNC only when interactive setup is needed
- **Backup and restore workflows** including archive download and uploaded save import
- **Mod management workflows** for custom mod upload, installation, and cleanup
- **Monitoring and recovery hooks** including Prometheus metrics and crash restart controls

<div align="center">

![Instant Sleep Demo](https://raw.githubusercontent.com/AmigaMeow/puppy-stardew-server/main/screenshots/game/instant-sleep-demo.gif)

*Included automation allows the server to progress without waiting on a visible host client.*

</div>

## Web Panel Screenshots

### Dashboard

![Web Panel Dashboard](screenshots/panel/Dashboard.png)

Operational overview with server status, join details, runtime metrics, and health signals.

### Saves and Backups

![Web Panel Saves](screenshots/panel/Saves.png)

Save archive upload, default save selection, backup execution, and downloadable restore points.

## Release Highlights

### v1.3.0 (December 2026)

Major release shipping **HostGuard 1.0.0**, the external **Supervisor**, the Web Panel **"Host Status"** page, self-hosted frp relay support, and automated CI / container image publishing.

- **Precompiled HostGuard 1.0.0 out of the box:** built and live-verified against **Stardew Valley 1.6.15 + SMAPI 4.5.2** (18/18 T1 E2E scenarios passed, including unattended co-op auto-load with UDP 24642 bound, all 8 main festivals, and all 4 Stardew 1.6 passive festivals). Automatically parks `ServerAutoLoad` and `AutoHideHost` (after backing up saves) to prevent dialogue/warp/ready-check conflicts.
- **Real-game 1.6.15 fixes:** added a short-lived unpause lease so host warps, bed sleep, and empty-server festival exits complete even while Always On Server pauses an empty world; fixed sequential overnight `LevelUpMenu` false retries; hardened `FestivalHandler` 60Hz callbacks and active-festival state guards.
- **Supervisor & Web Panel "Host Status":** heartbeat and UDP monitoring, bounded restarts with `HALTED` protection, per-day and season-end save backups, Discord / Telegram / webhook alerts, temporary festival/event policies, and `rules.json` validation.
- **Ops, security & prebuilt GHCR images:** self-hosted frp relay, version locking and `./update.sh` smoke-test rollback, optional `GALLIUM_DRIVER=softpipe`, no-git archive fallback in quick-start scripts, GitHub Actions CI, and public GHCR images (`ghcr.io/amigameow/puppy-stardew-server:latest` & `ghcr.io/amigameow/puppy-stardew-manager:latest`).

### v1.1.1 (September 2026)

First tagged release of 2026. Focuses on security hardening and reported bug fixes.

- **Security hardening** for the web panel and manager service: optional manager shared secret, security headers, sanitized errors, per-IP API rate limiting, and short-lived signed tokens for backup downloads.
- **Metrics endpoint no longer exposed by default** — the Prometheus port now binds to `127.0.0.1` unless `METRICS_BIND_HOST=0.0.0.0` is set.
- **SMAPI updated to 4.5.2** (compatible with the shipped game 1.6.15).
- **Fixed ~25% CPU busy-loop** in the status reporter when `nc` (netcat) is missing from the image (#4).

### v1.0.77 (March 2026)

This release focused on closing the gap between a working prototype and an operator-friendly server distribution.

- **First-run panel setup** replaces shared default credentials with an explicit password initialization flow.
- **Theme and UI polish** adds light/dark mode support and improves navigation consistency across login and panel pages.
- **Save management** now includes uploaded save import, default save selection, background backup jobs, and downloadable backup archives.
- **Config workflows** support runtime updates for Steam credentials and container-affecting settings from the web panel.
- **Logs and status reporting** provide better categorization, richer dashboard metadata, improved join IP handling, and more accurate player state reporting.
- **Bootstrap and runtime fixes** clean up quick-start output, reduce headless audio noise, and improve behavior in non-interactive server environments.

## Quick Start

### Watch the One-Command Deployment in Action

[![asciicast](https://asciinema.org/a/SYBS2qWsb5ZlSolbFPuoA7EJY.svg)](https://asciinema.org/a/SYBS2qWsb5ZlSolbFPuoA7EJY)

### Option 1: One-Command Deployment (Recommended for Beginners)

**English Version:**

```bash
curl -sSL https://raw.githubusercontent.com/AmigaMeow/puppy-stardew-server/main/quick-start.sh | bash
```

The script will:
- Check your Docker installation
- Guide you to enter Steam credentials
- Create all necessary directories with correct permissions
- Generate configuration files
- Start the server
- Show you connection information

**That's it!** ☕ Grab a coffee while it downloads the game (~1.5GB).

<details>
<summary><h3>Option 2: Manual Setup (For Advanced Users)</h3></summary>

#### Prerequisites

- Docker and Docker Compose installed
  - **Quick install** (Linux): `curl -fsSL https://get.docker.com | sh`
  - **Or follow official guide**: [Get Docker](https://docs.docker.com/get-docker/)
- A Steam account **with Stardew Valley purchased**
- 2GB RAM minimum, 4GB recommended
- 2GB free disk space

#### Step 1: Download Repository & Build Files

```bash
# Clone the repository (recommended)
git clone https://github.com/AmigaMeow/puppy-stardew-server.git
cd puppy-stardew-server

# Or download the full repository archive without git (the ./docker folder is needed to build)
mkdir -p puppy-stardew-server && cd puppy-stardew-server
curl -fsSL https://github.com/AmigaMeow/puppy-stardew-server/archive/refs/heads/main.tar.gz | tar -xz --strip-components=1
```

#### Step 2: Configure Environment

```bash
# Copy environment template
cp .env.example .env

# Edit with your Steam credentials
nano .env  # or use your favorite editor
```

**`.env` example:**
```env
STEAM_USERNAME=your_steam_username
STEAM_PASSWORD=your_steam_password
ENABLE_VNC=true
# Leave blank to auto-generate a random password at startup
# (retrieve with: docker exec <container> cat /home/steam/web-panel/data/vnc_password.txt)
VNC_PASSWORD=
```

**Important**: You MUST own Stardew Valley on Steam. Game files are downloaded via your account.

#### Step 3: Initialize Data Directories

**CRITICAL: This step prevents "Disk write failure" errors!**

```bash
# Run the initialization script (Recommended)
./init.sh

# Or manual setup
mkdir -p data/{saves,game,steam,logs,backups,panel,custom-mods}
chown -R 1000:1000 data/
```

#### Step 4: Start the Server

```bash
# Build the local image and start the server
docker compose up -d --build

# View logs
docker logs -f puppy-stardew
```

> **Tip (Prebuilt GHCR Images):** If you prefer pulling prebuilt images instead of building locally on a small server, public images for every release are published at `ghcr.io/amigameow/puppy-stardew-server:latest` and `ghcr.io/amigameow/puppy-stardew-manager:latest`.

**If Steam Guard is enabled**, you'll need to enter the code:

```bash
docker attach puppy-stardew
# Paste your Steam Guard code and press ENTER
# IMPORTANT: No output will be shown - this is normal!
# Wait a few seconds, game download will start automatically
# Press Ctrl+P Ctrl+Q to detach (NOT Ctrl+C!)
```

</details>

## Initial Setup (First Run Only)

After the server starts, you have **two options** to manage your server:

### Option A: Web Management Panel (Recommended) 🌐

Access the web panel at `http://your-server-ip:18642`

- **First visit**: you'll be prompted to create the admin password in the browser
- **Features**:
  - Real-time server status dashboard
  - Live log streaming with filters
  - Interactive terminal for SMAPI console
  - Player management
  - Save file backup/download
  - Configuration editor
  - Mod management

### Option B: VNC Remote Desktop

1. **Connect to VNC:**
   - Address: `your-server-ip:5900`
   - Password: the `VNC_PASSWORD` from your `.env` file. If you left it blank, a random password is generated at startup — retrieve it with `docker exec <container> cat /home/steam/web-panel/data/vnc_password.txt`
   - VNC Client: [RealVNC](https://www.realvnc.com/en/connect/download/viewer/), [TightVNC](https://www.tightvnc.com/), or any VNC viewer

2. **In the VNC window:**
   - **For NEW farm**: Click "CO-OP" → "Host" → Select "Starting Cabins" (Number of Cabins)
     - **IMPORTANT**: Starting Cabins = Number of players who can join (excluding host)
     - Example: Select "3 Cabins" to allow 3 friends to join (4 players total)
     - If you select "0 Cabins", other players will see "No available slots" error
   - **For EXISTING save**: Click "Load" → Select your save file

3. **Once loaded:**
   - The ServerAutoLoad mod will remember your save
   - Future restarts will auto-load this save
   - Always On Server will automatically enable Auto Mode
   - You can disconnect from VNC

4. **Players can now connect!**
   - Open Stardew Valley
   - Click "Co-op" → "Join LAN Game"
   - Your server should appear in the list automatically
   - Or manually enter your server IP: `192.168.1.100` (example)
   - **Important**:
     - Just enter IP address, **NO port number needed** (not `192.168.1.100:24642`)
     - Port 24642/UDP is used automatically
     - For internet play with port forwarding, forward **UDP** protocol (not TCP)

## What's Inside

### Pre-installed Mods

| Mod | Version | Purpose | Key Features |
|-----|---------|---------|--------------|
| **Always On Server** | v1.20.3 | Keeps server running 24/7 without host player | Headless server operation |
| **AutoHideHost** | v1.2.2 | Custom mod - Hides host player and enables instant sleep | Seamless day-night transitions |
| **ServerAutoLoad** | v1.2.1 | Custom mod - Automatically loads your save on startup | No manual VNC loading needed |
| **✨ Skill Level Guard** | v1.4.0 | **NEW** - Prevents forced Level 10 bug & enables auto-activation | XP-based level calculation + Auto Mode activation |
| **HostGuard** | v1.0.0 | Custom mod (MIT, adapted from JunimoServer) - unattended host: co-op auto-load, festivals, weddings, cutscenes, stuck detection and recovery, chat commands | Precompiled `HostGuard.dll` + `HostGuard.Core.dll` included (built & verified on Stardew Valley 1.6.15 + SMAPI 4.5.2; source in `src/HostGuard/`, rebuild via `bash src/HostGuard/build.sh`) |

**HostGuard (enabled by default):** precompiled `HostGuard.dll` and `HostGuard.Core.dll` are shipped in `docker/mods/HostGuard/`. When active, HostGuard automatically parks `ServerAutoLoad` and `AutoHideHost` (avoiding `DialogueBox` / warp / `ReadyCheckDialog` conflicts during festivals and recovery) and turns off Always On Server's festival handling (nothing is deleted; saves are backed up first). Set `DISABLE_AUTOHIDEHOST=false` if you explicitly want `AutoHideHost` alongside HostGuard, or `HOSTGUARD_ENABLED=false` to revert cleanly to the legacy stack. A Supervisor process alongside the game monitors heartbeats, restarts hung games within limits, creates per-day and season-end save backups, and sends Discord / Telegram / webhook alerts; the web panel adds a "Host Status" page. `SAVE_NAME` in `.env`, when set, always decides which save is loaded. Verified live on Stardew Valley 1.6.15 + SMAPI 4.5.2 (unattended co-op reload with UDP 24642 bound, daily/manual backups, and 18/18 T1 E2E scenarios covering all 8 main festivals and 4 passive 1.6 festivals); interactive multi-player human client scenarios (T2) remain recommended to test on your own server. Docs (Chinese): [`docs/hostguard/`](docs/hostguard/README.md).

**What's New in v1.0.58:**
- 🎉 **Fixed**: Always On Server auto-enables correctly after container restart
- ✅ **Added**: Skill Level Guard v1.4.0 with ToggleAutoMode invocation via reflection
- ✅ **Verified**: Game pauses when no players connected
- ✅ **Tested**: ServerAutoLoad and Always On Server work seamlessly together

All mods are pre-configured and ready to use!

## Common Tasks

<details>
<summary><b>View Server Logs</b></summary>

```bash
# Real-time logs
docker logs -f puppy-stardew

# Last 100 lines
docker logs --tail 100 puppy-stardew
```
</details>

<details>
<summary><b>Restart Server</b></summary>

```bash
docker compose restart
```
</details>

<details>
<summary><b>Stop Server</b></summary>

```bash
docker compose down
```
</details>

<details>
<summary><b>Update to Latest Version</b></summary>

The image is built from this folder (`build: ./docker`), so `docker compose up -d` alone does **not** pick up new code: always rebuild.

```bash
git pull
docker compose up -d --build
```

Or run `./update.sh`: it does `git pull --ff-only`, backs up `data/saves/` to `backups/`, runs `docker compose build` (the server keeps running meanwhile) and `docker compose up -d`, then waits up to `UPDATE_SMOKE_TIMEOUT` seconds (default 600) for the game to run and co-op to open. If that does not happen (or `docker compose up -d` itself fails) it starts the last image that passed this check again and exits with an error (the git code is not rolled back; the command for that is printed). Images that passed are recorded in `data/.update-state`; only they become the `:previous` rollback point. If the script is interrupted (Ctrl-C, SSH drop) after the build, it keeps the last checked image as `:previous` and says whether the server already runs the new, unchecked image; run `./update.sh --no-pull` again to check it (it does not roll back by itself when interrupted). `./update.sh --no-pull` rebuilds the code you already have; `--no-smoke` skips the check, `--no-rollback` only reports.

Using the frp relay (`docker-compose.relay.yml`)? frpc now runs with no capabilities, so the token file must be mode 644 inside a mode-700 folder. A token written by an older `set-token.sh` (mode 600) cannot be read any more: run `./docker/relay/set-token.sh` again, or `chmod 644 data/relay/frp_token` (see `docs/hostguard/networking.md` §4.6).
</details>

<details>
<summary><b>Backup Your Saves</b></summary>

```bash
# Manual backup
tar -czf backup-$(date +%Y%m%d).tar.gz data/saves/

# Or use the backup script (after running quick-start.sh). While the server runs with the
# Supervisor on, it asks the Supervisor (data/backups/hostguard/manual/); otherwise, or with
# --legacy, it packs data/saves into ./backups/
./backup.sh
```
</details>

<details>
<summary><b>Replace or Upload New Save</b></summary>

You can replace the current save or upload a new one at any time.

### Method 1: Upload Save from Your PC

1. **Locate your save on your PC**:
   - **Windows**: `%AppData%\StardewValley\Saves\YourFarm_123456789\`
   - **Mac**: `~/.config/StardewValley/Saves/YourFarm_123456789/`
   - **Linux**: `~/.config/StardewValley/Saves/YourFarm_123456789/`

2. **Upload to server**:
   ```bash
   # Copy the entire save folder to the server
   scp -r YourFarm_123456789/ root@your-server:/root/puppy-stardew-server/data/saves/Saves/
   ```

3. **Restart container** (it will auto-fix permissions):
   ```bash
   docker compose restart
   ```

4. **Verify**:
   ```bash
   docker logs -f puppy-stardew
   # Look for: "✓ SAVE LOADED SUCCESSFULLY"
   ```

### Method 2: Replace Existing Save

1. **Backup current save** (optional but recommended):
   ```bash
   tar -czf old-save-$(date +%Y%m%d).tar.gz data/saves/
   ```

2. **Remove old save**:
   ```bash
   rm -rf data/saves/Saves/OldFarm_*
   ```

3. **Upload new save** (same as Method 1, step 2-4)

### Important Notes

- **Permissions are auto-fixed**: The container automatically fixes file permissions on startup (v1.0.59+)
- **No manual chown needed**: Just restart the container after uploading
- **Save format**: Must be a co-op save (created via CO-OP menu, not "New" menu)
- **ServerAutoLoad**: Will automatically detect and load the new save

### Troubleshooting

If save doesn't load:
```bash
# Check if save files exist
docker exec puppy-stardew ls -la /home/steam/.config/StardewValley/Saves/

# Check permissions (should be steam:steam or 1000:1000)
docker exec puppy-stardew ls -l /home/steam/.config/StardewValley/Saves/YourFarm_*/

# Force restart to trigger permission fix
docker compose restart
```
</details>

## Troubleshooting

<details>
<summary><b>Error: "Disk write failure" when downloading game</b></summary>

**Cause**: Data directories have wrong permissions.

**Fix** (v1.0.59+):
```bash
# Simply restart the container - it will auto-fix permissions
docker compose restart
```

**Manual fix** (if auto-fix doesn't work):
```bash
chown -R 1000:1000 data/
docker compose restart
```

**Note**: Since v1.0.59, the container automatically fixes file permissions on startup. You only need to restart the container after uploading files.
</details>

<details>
<summary><b>Steam Guard code required</b></summary>

If you have Steam Guard enabled:

```bash
docker attach puppy-stardew
# Paste the code from your email/mobile app and press ENTER
# IMPORTANT: You won't see any output - this is normal!
# Wait a few seconds for game download to start automatically
# Press Ctrl+P Ctrl+Q to detach (NOT Ctrl+C!)
```

**Tip**: Consider using Steam Guard mobile app for faster codes.
</details>

<details>
<summary><b>Game won't start</b></summary>

1. Check logs: `docker logs puppy-stardew`
2. Verify Steam credentials in `.env`
3. Ensure you own Stardew Valley on Steam
4. Check disk space: `df -h`
5. If running on newer cloud x86-64 CPUs and logs show `LLVM ERROR: 64-bit code requested on a subtarget that doesn't support it!` (Ubuntu 22.04 Mesa `llvmpipe` crash), set `GALLIUM_DRIVER=softpipe` in `.env` and run `docker compose up -d`
6. Restart: `docker compose restart`
</details>

<details>
<summary><b>Players can't connect</b></summary>

1. **Check firewall**: Port `24642/udp` must be open
   ```bash
   # Ubuntu/Debian
   sudo ufw allow 24642/udp

   # CentOS/RHEL
   sudo firewall-cmd --add-port=24642/udp --permanent
   sudo firewall-cmd --reload
   ```

2. **Verify server is running**:
   ```bash
   docker ps | grep puppy-stardew
   ```

3. **Check if save is loaded**: Connect via VNC or check logs for "Save loaded"

4. **Ensure game versions match**: Server and clients must have same Stardew Valley version
</details>

<details>
<summary><b>Always On Server not auto-enabling</b></summary>

**Fixed in v1.0.58!**

If you still experience this after updating:

1. **Update and rebuild the image**:
   ```bash
   git pull
   docker compose up -d --build
   ```

2. **Check mod version**:
   ```bash
   docker logs puppy-stardew | grep "Skill Level Guard"
   # Should show v1.4.0
   ```

3. **Verify auto-enable logs**:
   ```bash
   docker logs puppy-stardew | grep "Auto mode on"
   # Should show "Auto mode on!" message
   ```
</details>

## Advanced Configuration

<details>
<summary><b>Crash Auto-Restart</b></summary>

The server automatically restarts the game if it crashes. Restarts are rate-limited to prevent infinite loops.

**Configuration** (via environment variables in `.env`):
```env
ENABLE_CRASH_RESTART=true        # Enable/disable auto-restart (default: false)
MAX_CRASH_RESTARTS=5             # Max restarts within 5 minutes (default: 5)
```

**How it works:**
- If the game process exits unexpectedly, `crash-monitor.sh` restarts it after 10 seconds
- A maximum of `MAX_CRASH_RESTARTS` restarts are allowed within 5 minutes
- If the limit is exceeded, the container stops to prevent restart loops
- Check logs for restart events: `docker logs puppy-stardew | grep "restart"`
- With the HostGuard Supervisor on (the default), `ENABLE_CRASH_RESTART=true` is recommended: a Supervisor restart then restarts only the game; with `false` it restarts the whole container (web panel included)
- On `docker stop` the game gets `GAME_STOP_GRACE` seconds (default 20, at least 2) to exit cleanly. Docker itself waits `STOP_GRACE_PERIOD` (default `40s`) before killing the container; keep it at least 15 seconds longer than `GAME_STOP_GRACE` (the Supervisor and the other helpers also need time to shut down)

</details>

<details>
<summary><b>Prometheus Metrics</b></summary>

Monitor your server health with Prometheus-compatible metrics at `http://your-server:9090/metrics`.

**Enable metrics** (in `.env`):
```env
ENABLE_METRICS=true
METRICS_PORT=9090
```

**Expose the port** (in `docker-compose.yml`):
```yaml
ports:
  - "24642:24642/udp"
  - "5900:5900/tcp"
  - "9090:9090/tcp"   # Prometheus metrics
```

**Available metrics:**
- `stardew_players_online` - Number of connected players
- `stardew_server_uptime_seconds` - Server uptime
- `stardew_crash_restarts_total` - Total crash restarts
- `stardew_save_last_loaded_timestamp` - Last save load time

**Example Prometheus scrape config:**
```yaml
scrape_configs:
  - job_name: 'stardew'
    static_configs:
      - targets: ['your-server:9090']
```

</details>

<details>
<summary><b>Save Selector</b></summary>

Choose which save file to auto-load by setting the `SAVE_NAME` environment variable.

**Configuration** (in `.env`):
```env
SAVE_NAME=MyFarm_123456789
```

**How it works:**
- If `SAVE_NAME` is set, ServerAutoLoad will load that specific save
- If not set, the most recently modified save is loaded (default behavior)
- The save name must match the folder name in `data/saves/Saves/`

**List available saves:**
```bash
ls data/saves/Saves/
# Output: MyFarm_123456789  AnotherFarm_987654321
```

</details>

<details>
<summary><b>Custom Mods</b></summary>

Install your own SMAPI mods by placing them in the `data/custom-mods/` directory.

**Step 1:** Create the custom mods directory (if not already present):
```bash
mkdir -p data/custom-mods
```

**Step 2:** Download and extract your mod into the directory:
```bash
# Example: Install a mod from Nexus Mods
unzip CJBCheatsMenu-1.35.0.zip -d data/custom-mods/
```

**Step 3:** Restart the server:
```bash
docker compose restart
```

**How it works:**
- On startup, the container copies mods from `data/custom-mods/` into the SMAPI Mods folder
- Mods persist across container recreations via the volume mount
- Each mod should be in its own subfolder with a `manifest.json`

**Directory structure:**
```
data/custom-mods/
├── CJBCheatsMenu/
│   ├── manifest.json
│   └── CJBCheatsMenu.dll
└── ChatCommands/
    ├── manifest.json
    └── ChatCommands.dll
```

</details>

<details>
<summary><b>Player Access Control</b></summary>

Restrict who can join your server using a whitelist or blacklist.

**Configuration** (in `.env`):
```env
PLAYER_ACCESS_MODE=whitelist      # "whitelist", "blacklist", or "open" (default: open)
PLAYER_ACCESS_FILE=data/player-access.json
```

**Whitelist example** (`data/player-access.json`):
```json
{
  "mode": "whitelist",
  "players": [
    { "name": "FarmerJane", "note": "My friend" },
    { "name": "FarmerBob", "note": "Brother" }
  ]
}
```

**Blacklist example** (`data/player-access.json`):
```json
{
  "mode": "blacklist",
  "players": [
    { "name": "Griefer123", "note": "Destroyed crops" }
  ]
}
```

**How it works:**
- **whitelist** mode: Only listed players can join
- **blacklist** mode: Listed players are blocked from joining
- **open** mode: Anyone can join (default)
- Changes take effect on server restart

</details>

<details>
<summary><b>Docker Secrets</b></summary>

Use Docker Secrets for secure credential storage instead of plain-text `.env` files.

**Step 1:** Create secret files:
```bash
echo "your_steam_username" | docker secret create steam_username -
echo "your_steam_password" | docker secret create steam_password -
echo "your_vnc_password" | docker secret create vnc_password -
```

**Step 2:** Update `docker-compose.yml` (add these keys to the existing `stardew-server` service; keep its `build: ./docker` and `image: puppy-stardew-server:local`, because this repository builds the image locally with HostGuard, the Supervisor and the hardened scripts in it — the older prebuilt `truemanlive/puppy-stardew-server` image from Docker Hub does not contain them):
```yaml
services:
  stardew-server:
    build: ./docker
    image: puppy-stardew-server:local
    secrets:
      - steam_username
      - steam_password
      - vnc_password
    environment:
      - STEAM_USERNAME_FILE=/run/secrets/steam_username
      - STEAM_PASSWORD_FILE=/run/secrets/steam_password
      - VNC_PASSWORD_FILE=/run/secrets/vnc_password

secrets:
  steam_username:
    external: true
  steam_password:
    external: true
  vnc_password:
    external: true
```

**How it works:**
- Secrets are mounted as files at `/run/secrets/<name>` inside the container
- The entrypoint script reads `*_FILE` environment variables and loads values from those files
- Secrets are never exposed in `docker inspect` or process listings
- **Note:** Docker Secrets require Docker Swarm mode (`docker swarm init`)

**Alternative for Docker Compose (non-Swarm):**
```yaml
secrets:
  steam_username:
    file: ./secrets/steam_username.txt
  steam_password:
    file: ./secrets/steam_password.txt
```

</details>

<details>
<summary><b>Customize Mod Settings</b></summary>

Mod configs are in `/home/steam/stardewvalley/Mods/` inside the container:

```bash
# Edit AutoHideHost config
docker exec puppy-stardew nano /home/steam/stardewvalley/Mods/AutoHideHost/config.json

# Edit Always On Server config
docker exec puppy-stardew nano /home/steam/stardewvalley/Mods/AlwaysOnServer/config.json

# Edit ServerAutoLoad config
docker exec puppy-stardew nano /home/steam/stardewvalley/Mods/ServerAutoLoad/config.json
```

After editing, restart the server:
```bash
docker compose restart
```
</details>

<details>
<summary><b>Change Port Numbers</b></summary>

Edit `docker-compose.yml`:

```yaml
ports:
  - "24642:24642/udp"  # Change first number to your desired port
  - "5900:5900/tcp"    # VNC port
```

Restart after changes:
```bash
docker compose up -d
```
</details>

<details>
<summary><b>Disable VNC After Setup</b></summary>

Edit `.env`:
```env
ENABLE_VNC=false
```

Restart:
```bash
docker compose up -d
```

This saves ~50MB RAM.
</details>

## System Requirements

**Server:**
- **CPU**: 1+ cores (2+ recommended for 4+ players)
- **RAM**: 2GB minimum (4GB recommended for 4+ players)
- **Disk**: 2GB free space
- **OS**: Linux, Windows (Docker Desktop), macOS (Docker Desktop)
- **Network**: Open port 24642/UDP (and 5900/TCP for VNC)

**Clients:**
- Stardew Valley (any platform: PC, Mac, Linux, iOS, Android)
- Same game version as server (1.6.15)
- LAN or internet connection to server

## License & Legal

**License**: MIT License - free to use, modify, and distribute.

**Important Legal Notes:**
- You MUST own Stardew Valley on Steam
- Game files are downloaded via YOUR Steam account
- This is NOT a piracy tool
- Mods follow their original licenses:
  - Always On Server: [Unlicense](https://github.com/funny-snek/Always-On-Server-for-Multiplayer) (public domain; the 1.6 build used here is the [perkmi fork](https://github.com/perkmi/Always-On-Server-for-Multiplayer))
  - HostGuard: MIT (custom mod for this project, adapted from [JunimoServer](https://github.com/stardew-valley-dedicated-server/server), MIT; see `THIRD_PARTY_NOTICES.md`)
  - ServerAutoLoad: MIT (custom mod for this project)
  - AutoHideHost: MIT (custom mod for this project)
  - Skill Level Guard: MIT (custom mod for this project)

## Credits

- **Stardew Valley** by [ConcernedApe](https://www.stardewvalley.net/)
- **SMAPI** by [Pathoschild](https://smapi.io/)
- **Always On Server** by funny-snek & Zuberii
- **Docker** by Docker, Inc.

## Contributing

Contributions are welcome! Please:

1. Fork the repository
2. Create a feature branch
3. Submit a pull request

## Support & Community

- **Bug Reports**: [GitHub Issues](https://github.com/AmigaMeow/puppy-stardew-server/issues)
- **Questions**: [GitHub Discussions](https://github.com/AmigaMeow/puppy-stardew-server/discussions)
- **Docker Hub**: [truemanlive/puppy-stardew-server](https://hub.docker.com/r/truemanlive/puppy-stardew-server)

## Star History

If this project helps you, consider giving it a star! ⭐

---

<div align="center">


</div>
