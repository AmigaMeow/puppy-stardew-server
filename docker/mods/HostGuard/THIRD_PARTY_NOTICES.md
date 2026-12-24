# Third-party notices / 第三方许可声明

This repository includes source code adapted from the projects below. Their
license texts are reproduced here as those licenses require.

本仓库包含改编自以下项目的源代码。按照其许可证要求，在此附上许可证全文。

---

## JunimoServer (Stardew Valley Dedicated Server)

- Project / 项目: https://github.com/stardew-valley-dedicated-server/server
- Upstream commit used / 参考的上游提交: `4e4e4eb`
- License / 许可证: MIT

Files in this repository that contain code adapted from JunimoServer
(each file also carries a header naming its source):

本仓库中改编自 JunimoServer 的文件（每个文件开头也写明了来源）：

| This repository / 本仓库 | Adapted from / 来源（JunimoServer） |
|---|---|
| `src/HostGuard/AutoLoad/CoopAutoLoader.cs` | `mod/JunimoServer/Services/GameLoader/GameLoaderService.cs`, `mod/JunimoServer/Services/GameManager/GameManagerService.cs` |
| `src/HostGuard/Festivals/FestivalHandler.cs` | `mod/JunimoServer/Services/AlwaysOnServer/AlwaysOnFestivals.cs` (including StartEventCommand / `_eventCommandUsed`, start the main event now) |
| `src/HostGuard/Events/EventSkipper.cs` | `mod/JunimoServer/Services/AlwaysOnServer/AlwaysOn.cs` (dialogue / skippable-event handling) |
| `src/HostGuard/Events/WeddingHandler.cs` | `mod/JunimoServer/Services/AlwaysOnServer/AlwaysOn.cs` (wedding handling), `mod/JunimoServer.Shared/WeddingEvent.cs` |
| `src/HostGuard/ModConfig.cs` | `mod/JunimoServer/Services/AlwaysOnServer/AlwaysOnConfig.cs` (festival countdown and timeout settings) |
| `src/HostGuard/Messages.cs` | `mod/JunimoServer/Services/AlwaysOnServer/AlwaysOnFestivals.cs` (English announcement text) |
| `src/HostGuard/ModEntry.cs` | `mod/JunimoServer/ModEntry.cs`, `mod/JunimoServer/Services/AlwaysOnServer/AlwaysOn.cs` (event wiring) |
| `src/HostGuard/Util/OnlineFarmers.cs` | `mod/JunimoServer/Util/OnlineFarmers.cs` |
| `src/HostGuard/Util/FestivalDates.cs` | `mod/JunimoServer/Util/SDateHelper.cs`, `mod/JunimoServer/Util/SDateExtensions.cs` |
| `src/HostGuard/Util/Chat.cs` | `mod/JunimoServer/Util/ChatLanguageDetector.cs`, `mod/JunimoServer/Util/ModHelperExtensions.cs` |
| `src/HostGuard/Util/SaveNow.cs` | `mod/JunimoServer/Util/SaveNow.cs` |
| `src/HostGuard/Game/GameApi.cs` | `mod/JunimoServer/Services/AlwaysOnServer/AlwaysOn.cs` (shipping / level-up menus, host sleep, skippable events), `mod/JunimoServer/Services/GameManager/GameManagerService.cs` (day transition), `mod/JunimoServer/Services/Api/ApiService.cs` (state reads) |
| `src/HostGuard/Game/ChatHook.cs` | `mod/JunimoServer/Services/ChatCommands/ChatWatcher.cs`, `mod/JunimoServer/Services/ChatCommands/ChatCommands.cs` (Harmony postfix on the chat box) |
| `src/HostGuard/Game/OnlinePlayers.cs` | `mod/JunimoServer/Util/OnlineFarmers.cs` (online, not-disconnecting filter) |

JunimoServer's credits name Always On Server (below) as the source of its keep-alive
logic, so the `AlwaysOn` code above descends from it.

JunimoServer 的致谢里写明它的“保持在线”逻辑来自 Always On Server（见下文），所以上表里改编自 `AlwaysOn` 的代码间接来自它。

No game files, decompiled game code or other binaries from JunimoServer are
included.

未包含任何游戏文件、反编译的游戏代码或 JunimoServer 的二进制文件。

### License text / 许可证全文

```
SPDX-License-Identifier: MIT

MIT License

Copyright (c) 2024 Stardew Valley Dedicated Server - Team and Contributors

Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the “Software”), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED “AS IS”, WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.



Copyright 2024 junimohost

Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the “Software”), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED “AS IS”, WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
```

---

## Other third-party software used / 其他用到的第三方软件

These are not copied into this repository's source (except where a row says so). They are
listed so it is clear what comes from where and under which license.

下面这些没有把源代码复制进本仓库（除非表里另有说明），列出来是为了说清楚哪些东西来自哪里、用什么许可证。

### SMAPI (Stardew Modding API)

- Project / 项目: https://github.com/Pathoschild/SMAPI
- License / 许可证: LGPL-3.0
- What we use / 用途: the mod loader. It is downloaded and installed into the Docker image
  when the image is built; it is not bundled in this repository's source. HostGuard is built
  against its public API. `src/HostGuard/Game/TestCommands.cs` reproduces the effect of the
  `world_setday`, `world_setseason`, `world_setyear`, `world_settime` and `world_freezetime`
  commands of SMAPI's bundled Console Commands mod (behaviour modelled on it, written
  independently for HostGuard's e2e test mode).
- 用途：模组加载器。构建镜像时下载安装，不随本仓库源代码分发；HostGuard 按它的公开接口编写。
  `src/HostGuard/Game/TestCommands.cs` 仿照 SMAPI 自带 Console Commands 模组里这 5 个命令的效果，代码是自己写的，只给 e2e 测试模式用。

### Always On Server

- Project / 项目: https://github.com/funny-snek/Always-On-Server-for-Multiplayer
- License / 许可证: Unlicense (public domain dedication)
- What we use / 用途: the compiled mod `docker/mods/AlwaysOnServer/Always On Server.dll`
  (an unofficial 1.6 update, see its `manifest.json`), installed as-is for the original mod
  set. It is also the ancestor of JunimoServer's `AlwaysOn` code that HostGuard adapts (see above).
- 用途：`docker/mods/AlwaysOnServer/` 里的已编译模组（非官方的 1.6 更新版，见它的 `manifest.json`），原样安装；它也是 HostGuard 改编的 JunimoServer `AlwaysOn` 代码的前身。

### frp

- Project / 项目: https://github.com/fatedier/frp
- License / 许可证: Apache-2.0
- What we use / 用途: the official images `fatedier/frpc` and `fatedier/frps` (pinned versions)
  are referenced by the `relay-frp` compose files; nothing of frp is copied into this
  repository. The frpc/frps config keys in our scripts follow upstream's example configs
  (`conf/frpc_full_example.toml`, `conf/frps_full_example.toml`).
- 用途：`relay-frp` 的 compose 文件引用官方镜像（固定版本），没有复制 frp 的代码；脚本里的配置项按上游示例配置写。

### Harmony

- Project / 项目: https://github.com/pardeike/Harmony
- License / 许可证: MIT
- What we use / 用途: SMAPI ships `0Harmony.dll`; HostGuard only references it at build time
  (one postfix on the game's chat box, `src/HostGuard/Game/ChatHook.cs`). It is not bundled here.
- 用途：SMAPI 自带 `0Harmony.dll`，HostGuard 只在编译时引用（聊天框上的一个 postfix），不随本仓库分发。
