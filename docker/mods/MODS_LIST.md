# Puppy Stardew Server - Included Mods

This document lists all the mods included in the Puppy Stardew Server Docker image.

## Mod List

### 1. Always On Server
- **Author**: funny-snek & Zuberii
- **Version**: 1.20.3-unofficial.5-mikkoperkele
- **Description**: A Headless server mod.
- **Unique ID**: mikko.Always_On_Server
- **Nexus Link**: https://www.nexusmods.com/stardewvalley/mods/2677
- **Files**:
  - Always On Server.dll (44K)
  - config.json (909 bytes)
  - manifest.json (305 bytes)
  - ConnectionsCount.txt (1 byte)
  - data/ directory with 3 JSON files (111 bytes each)

### 2. Server Auto Load
- **Author**: Puppy-Stardew
- **Version**: 1.1.0
- **Description**: Save management and auto-load helper for dedicated servers. Automatically loads the most recent save on startup.
- **Unique ID**: puppystardew.ServerAutoLoad
- **Files**:
  - ServerAutoLoad.dll (24K)
  - config.json (45 bytes)
  - manifest.json (354 bytes)
- **Features**:
  - **Automatic save loading** - No manual VNC loading required!
  - Automatic save file detection and sorting by date
  - Auto-loads most recent save or configured save
  - Save monitoring and logging
  - Configuration tracking

### 3. AutoHideHost
- **Author**: AI Developer
- **Version**: 1.0.0
- **Description**: Automatically hides the host player in multiplayer servers and provides seamless day-night transitions without waiting prompts.
- **Unique ID**: AIdev.AutoHideHost
- **Files**:
  - AutoHideHost.dll
  - config.json
  - manifest.json

### 4. Skill Level Guard
- **Author**: Puppy-Stardew
- **Version**: 1.1.0
- **Description**: Prevents Always On Server from forcing host to Level 10, restores real XP-based levels safely.
- **Unique ID**: Puppy.SkillLevelGuard
- **Files**:
  - SkillLevelGuard.dll (9.7K)
  - manifest.json (440 bytes)
- **Features**:
  - **XP-based level calculation** - Restores accurate skill levels based on experience points
  - **Prevents auto-level 10** - Blocks Always On Server's forced skill upgrades
  - **Clears level-up queue** - Prevents unwanted LevelUpMenu popups
  - **Preserves normal progression** - Doesn't interfere with natural skill upgrades

### 5. HostGuard
- **Author**: Puppy Stardew Server Contributors (adapted from JunimoServer, MIT; see `THIRD_PARTY_NOTICES.md`)
- **Version**: 1.0.0
- **Description**: Keeps the unattended host from getting stuck: loads the save straight into co-op hosting after a restart, runs festivals, skips non-skippable cutscenes and completes weddings; detects a stuck host and recovers step by step (rules table, close menus / keys, warp to bed, alert the admin, ask the Supervisor for a restart); safe mode after a restart; chat commands (`!help`, `!status`, `!whoami`, `!unstick`, `!event`, `!restart`, `!sleep`, `!admin ...`; `!admin` is refused while IP connections are on unless `Chat.AdminRequiresSteam` is `false`); writes a state file every second for the Supervisor and the web panel.
- **Unique ID**: puppystardew.HostGuard
- **Minimum SMAPI**: 4.0.0 (the image ships SMAPI 4.5.2 for Stardew Valley 1.6.15, see `docker/versions.env`)
- **Source**: `src/HostGuard/` and `src/HostGuard.Core/` (build with `bash src/HostGuard/build.sh`; `--data-only` copies only `rules.json` and `messages.json`)
- **Files**:
  - HostGuard.dll, HostGuard.Core.dll (built locally, not shipped until compiled)
  - config.json, manifest.json
  - rules.json, messages.json (copied here by `build.sh`)
- **Notes**:
  - Not yet compiled against the real game or tested in it; see `docs/hostguard/testing.md`.
  - Active only when `HostGuard.dll` is present and `HOSTGUARD_ENABLED` is not `false`. While active, Server Auto Load is parked (when auto-load is on) and Always On Server's `festivalsOn` is turned off (when festivals are on). Before any such switch all saves are backed up to `data/backups/modstack/`; parked mods are renamed to `Mods/.<name>.disabled`, never deleted. `DISABLE_AUTOHIDEHOST=true` also parks AutoHideHost.
  - A version mismatch with `docker/versions.env` keeps HostGuard off for that start by default (`VERSION_LOCK_ACTION=disable-hostguard`).
  - Switches live in `data/game/Mods/HostGuard/config.json`; the env vars `HOSTGUARD_AUTOLOAD`, `HOSTGUARD_FESTIVALS`, `HOSTGUARD_SKIP_EVENTS`, `HOSTGUARD_WEDDINGS`, `HOSTGUARD_LANG` override them when set (empty = use config.json).
  - Save choice: `SAVE_NAME` in `.env` (wins when set) → HostGuard `SaveName` → the save picked in the web panel → the newest save. Server Auto Load's own settings are not used while HostGuard auto-load is active.
  - `rules.json` / `messages.json` you edited on the server are never overwritten by an image update (a newer default goes to `*.new`).
  - Works together with the HostGuard Supervisor (`docker/supervisor/`) and the web panel "Host Status" page. Docs: `docs/hostguard/` (Chinese).

## Installation

These mods are pre-installed in the Docker image and will be automatically loaded when the server starts. Each mod's configuration can be customized by mounting a volume to the `/home/steam/stardewvalley/Mods/` directory in the container.

## Mod Requirements

- **SMAPI**: All mods require SMAPI (Stardew Modding API) version 4.0.0 or higher
- **Game Version**: Stardew Valley 1.6+

## Notes

- **Always On Server**: Enables headless 24/7 server operation
- **Server Auto Load**: Helps manage and monitor saves in headless mode. Displays save information and loading instructions on startup
- **AutoHideHost**: Ensures the host player remains hidden and handles day/night transitions seamlessly with instant sleep functionality
- **Skill Level Guard**: Critical fix for Always On Server's forced Level 10 issue. Uses Harmony patches to intercept and correct skill levels based on actual XP. Tested and verified working in v1.0.49+

## Usage

### First Time Setup

1. Start the container
2. **For existing saves**: Server Auto Load will automatically detect and load the most recent save
3. **For new saves**: Connect via VNC (port 5900) to create a new farm
4. Once loaded, the game runs continuously

### After Container Restart

- **Automatic!** Server Auto Load will automatically load the most recent save (while HostGuard is active, HostGuard loads the save instead, in the order given under HostGuard above)
- No manual VNC loading required
- The game continues running 24/7 via Always On Server

### Manual Configuration (Optional)

If you want to load a specific save instead of the most recent one:
1. Edit `/home/steam/stardewvalley/Mods/ServerAutoLoad/config.json`
2. Set `"SaveFileName": "your_save_name_here"`
3. Restart the container

While HostGuard is active (its auto-load on), Server Auto Load is parked and this setting has no effect: set `SAVE_NAME` in `.env` (then `docker compose up -d`) or `SaveName` in `data/game/Mods/HostGuard/config.json` instead.
