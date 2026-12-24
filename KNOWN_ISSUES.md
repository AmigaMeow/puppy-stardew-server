# Known Issues / 已知问题

This document lists known limitations and issues with workarounds.

本文档列出了已知的限制和问题及其解决方法。

---

## Festivals and Non-Skippable Events Are Not Handled (Legacy Stack Limitation)
## 节日与不可跳过事件不被处理（旧版模组组合限制）

**Update (HostGuard 1.0.0 — Precompiled & T1 Live-Verified on 1.6.15) / 更新（HostGuard 1.0.0 — 已预编译并通过 1.6.15 T1 实机验证）:**

The bundled open-source **HostGuard 1.0.0** mod (`src/HostGuard/`, MIT, adapted from JunimoServer) now ships precompiled in `docker/mods/HostGuard/` and handles festivals, non-skippable cutscenes, weddings, and stuck-state recovery on the host. Live verification on Stardew Valley 1.6.15 + SMAPI 4.5.2 passed all 12 festival day scenarios unattended (8 main festivals + 4 Stardew 1.6 passive festivals, 18/18 T1 E2E scenarios passed) and fixed pause-blocked host warps/exits when Always On Server pauses an empty world. Interactive multi-player human attendance (T2: human `!event`, ready checks, weddings) is still recommended to verify on your server; the legacy notes below apply only when `HOSTGUARD_ENABLED=false`. See [`docs/hostguard/`](docs/hostguard/README.md).

内置开源模组 **HostGuard 1.0.0**（`src/HostGuard/`，MIT，改编自 JunimoServer）现已随仓库预编译在 `docker/mods/HostGuard/` 中，默认启用并在房主端处理节日、不可跳过过场、婚礼和卡住分级恢复。已在真实 Stardew Valley 1.6.15 + SMAPI 4.5.2 环境中完成全部 12 个节日日无人过夜实机验证（8 个主节日 + 4 个 1.6 被动节日，T1 E2E 共 18/18 通过），并修复了 Always On Server 空服暂停阻塞房主传送/节日离场的问题。真人联机入场参与节日（T2：`!event`、准备检查、婚礼）仍建议在实际开服中复核；下方旧说明仅在设置 `HOSTGUARD_ENABLED=false` 时适用。详见 [`docs/hostguard/`](docs/hostguard/README.md)。

**Issue / 问题:**

When a festival starts, or when the game triggers a **non-skippable** event/cutscene, the headless host has no human to interact with it and can get **stuck**. While the host is stuck, connected players may be unable to act, effectively freezing the session.

当节日开始，或游戏触发一个**不可跳过的**事件/过场动画时，无头房主没有真人去与之交互，可能会**卡住**。房主卡住期间，已连接的玩家可能无法操作，整局游戏实际上被冻结。

**Why This Happens / 原因:**

Stardew Valley has no real dedicated-server mode — the host is a full game participant. The bundled `AutoHideHost` mod can only skip events that the game itself marks as *skippable* (`Game1.CurrentEvent.skippable`), and it auto-confirms sleep/shipping/ready-check menus. It does **not** implement any festival logic, and it cannot skip events the game marks as non-skippable.

星露谷没有真正的专用服务器模式——房主是一个完整的游戏参与者。捆绑的 `AutoHideHost` 模组只能跳过游戏本身标记为*可跳过*（`Game1.CurrentEvent.skippable`）的事件，并自动确认睡眠/出货/准备检查菜单。它**没有**实现任何节日处理逻辑，也无法跳过游戏标记为不可跳过的事件。

**Workaround / 解决方法:**

- Connect via VNC during a festival or a stuck event and interact with the host manually (advance/close the event).
- Avoid relying on fully unattended operation across festival days.

- 在节日或卡住的事件期间通过 VNC 连接，手动与房主交互（推进/关闭事件）。
- 不要指望在有节日的日子里完全无人值守地运行。

**Status / 状态:**

This is a fundamental limitation of running an unattended headless host, not a fixable bug. A robust solution requires a **human-hosted** game instead of an unattended host. See the "Project Status" section in the README for the recommended direction.

这是"无人值守无头房主"这一架构的根本性限制，而不是一个可修复的 bug。稳健的方案需要改为**真人当房主**，而不是无人值守的房主。推荐方向见 README 的"项目状态"一节。

---

## Container Restart - Manual Save Reload Required (Legacy ServerAutoLoad Only)
## 容器重启 - 需要手动重新加载存档（仅旧版 ServerAutoLoad）

**Update (Resolved by HostGuard 1.0.0 — Verified Live on 1.6.15) / 更新（HostGuard 1.0.0 已解决 — 已在 1.6.15 实机验证）:**

With HostGuard 1.0.0 enabled by default (precompiled `HostGuard.dll` included), the save is loaded straight into co-op hosting at the title screen (`Game1.multiplayerMode = 2` before `SaveGame.Load`, adapted from JunimoServer) and `ServerAutoLoad` is automatically parked. Verified live on Stardew Valley 1.6.15 + SMAPI 4.5.2: unattended container restarts automatically enter co-op hosting with UDP 24642 listening in ~22 seconds without VNC. The workaround below is only needed if you explicitly disable HostGuard (`HOSTGUARD_ENABLED=false`). See [`docs/hostguard/`](docs/hostguard/README.md).

默认启用 HostGuard 1.0.0（已内置预编译 `HostGuard.dll`）后，会在标题画面直接以联机房主模式加载存档（`SaveGame.Load` 前设置 `Game1.multiplayerMode = 2`，改编自 JunimoServer），并自动停用 `ServerAutoLoad`。已在真实 Stardew Valley 1.6.15 + SMAPI 4.5.2 容器重启中实测通过：全程免 VNC、约 22 秒自动完成联机加载并监听 UDP 24642。下方变通步骤仅在手动关闭 HostGuard（`HOSTGUARD_ENABLED=false`）时需要。详见 [`docs/hostguard/`](docs/hostguard/README.md)。

**Issue / 问题:**

When the container restarts, the save file is automatically loaded but the multiplayer server component is not fully initialized. Players cannot connect until the save is manually reloaded through VNC.

容器重启后，存档文件会自动加载，但联机服务器组件未完全初始化。玩家无法连接，需要通过 VNC 手动重新加载存档。

**Why This Happens / 原因:**

The Server Auto Load mod uses reflection to automatically load the save file on startup. However, in Stardew Valley 1.6+, the multiplayer networking layer (`Game1.server`) requires initialization through the game's Co-op menu flow, not just loading save data. The automatic load bypasses this initialization.

Server Auto Load 模组使用反射在启动时自动加载存档文件。但是在星露谷物语 1.6+ 版本中，联机网络层（`Game1.server`）需要通过游戏的 Co-op 菜单流程初始化，而不仅仅是加载存档数据。自动加载绕过了这个初始化过程。

**Workaround / 解决方法:**

After container restart, follow these steps to restore multiplayer functionality:

容器重启后，按以下步骤恢复联机功能：

1. Connect to the server via VNC (port 5900)
   通过 VNC 连接到服务器（端口 5900）

2. Press ESC to return to the title screen
   按 ESC 返回标题界面

3. Click "CO-OP" → Select your save → Click "Load"
   点击 "CO-OP" → 选择你的存档 → 点击 "加载"

4. The multiplayer server will now be fully initialized and players can connect
   联机服务器现在已完全初始化，玩家可以连接

**Time Required / 所需时间:** ~30 seconds / 约30秒

**Impact / 影响:**

- Does not affect normal operation (only after restarts)
  不影响正常运行（仅在重启后）

- Does not cause data loss - all progress is saved
  不会导致数据丢失 - 所有进度都已保存

- Container health check will still pass (game is running)
  容器健康检查仍会通过（游戏正在运行）

**Status / 状态:**

This is a known limitation. A permanent fix would require modifying the Server Auto Load mod to properly initialize the multiplayer server component, which involves complex reflection and may break with future game updates.

这是已知的限制。永久修复需要修改 Server Auto Load 模组以正确初始化联机服务器组件，这涉及复杂的反射操作，可能在未来的游戏更新中失效。

For most users, the current workaround is acceptable since container restarts are infrequent (typically only for updates or maintenance).

对于大多数用户来说，当前的解决方法是可以接受的，因为容器重启并不频繁（通常只用于更新或维护）。

---

## Audio Warnings in Logs
## 日志中的音频警告

**Issue / 问题:**

You may see these warnings in the logs:
日志中可能会看到这些警告：

```
OpenAL device could not be initialized
Steam achievements won't work because Steam isn't loaded
```

**Why This Happens / 原因:**

The server runs in a headless environment without audio hardware or Steam client.
服务器在无音频硬件或 Steam 客户端的 headless 环境中运行。

**Impact / 影响:**

None - these are harmless warnings and do not affect server functionality.
无影响 - 这些是无害的警告，不影响服务器功能。

**Workaround / 解决方法:**

No action needed. These warnings can be safely ignored.
无需操作。可以安全地忽略这些警告。

---

## VNC Connection Required for First Setup
## 首次设置需要 VNC 连接

**Issue / 问题:**

The first time you start the server, you must use VNC to create or load a save file.
首次启动服务器时，必须使用 VNC 创建或加载存档文件。

**Why This Happens / 原因:**

Stardew Valley's multiplayer server requires an active save file. The game must be launched and a Co-op save created through the in-game interface.
星露谷物语的联机服务器需要一个活动的存档文件。必须启动游戏并通过游戏内界面创建 Co-op 存档。

**Impact / 影响:**

One-time setup only. After the initial save is created, it will auto-load on subsequent starts (though multiplayer may require manual reload after restarts - see issue above).
仅需一次设置。创建初始存档后，后续启动时会自动加载（尽管重启后联机可能需要手动重新加载 - 见上述问题）。

**Workaround / 解决方法:**

Follow the setup instructions in the README:
按照 README 中的设置说明：

1. Connect via VNC (port 5900, password from .env file)
   通过 VNC 连接（端口 5900，密码来自 .env 文件）

2. Click "CO-OP" → "Start new co-op farm" or "Load" existing save
   点击 "CO-OP" → "开始新的联机农场" 或 "加载" 现有存档

3. After setup, you can disable VNC if desired to save ~50MB RAM
   设置完成后，如需节省约 50MB 内存，可禁用 VNC

---

## Reporting New Issues / 报告新问题

If you encounter an issue not listed here, please report it:
如果遇到此处未列出的问题，请报告：

- GitHub Issues: https://github.com/AmigaMeow/puppy-stardew-server/issues
- Docker Hub: https://hub.docker.com/r/truemanlive/puppy-stardew-server

Please include:
请包含：

- Container logs: `docker logs puppy-stardew`
- Game version from logs
- Steps to reproduce

---

**Last Updated:** 2026-12-25
**Version:** HostGuard 1.0.0 (Stardew Valley 1.6.15 + SMAPI 4.5.2)
