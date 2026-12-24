# 规格勘误

之前的规格文档、评估文档和上游 README 里有几处说法和代码对不上。以代码为准，更正如下。第 1–9 条是第一批时发现的，第 10 条起是完整版实现时发现或决定的（原因见 [decisions.md](decisions.md)）。

| # | 原来的说法 | 实际情况 | 影响 |
|---|---|---|---|
| 1 | 星露谷跑在 Mono 上 | 1.6 版跑在 .NET 6 上，模组也按 net6.0 编译 | HostGuard 的项目文件用 net6.0 |
| 2 | Always On Server 是 GPL-3.0 | 已核对：funny-snek 原仓库和 perkmi 维护的分支，LICENSE 文件都是 Unlicense（公有领域）。Puppy 的 README 写成 GPL-3.0 是错的，这次已改 | 这批没有抄它的代码，不影响合并 |
| 3 | Always On Server 没有节日处理 | 它有节日相关代码（Puppy 用的 mikko 分支默认 `festivalsOn=true`），只是上游已知问题里记录节日仍会卡住 | HostGuard 启用时会把它的节日开关关掉，避免两边同时处理 |
| 4 | 节日就绪用 `Game1.player.team.SetLocalReady` | 1.6 里节日进出用的是 `Game1.netReady`（`festivalStart`、`festivalEnd`），和 JunimoServer 一致 | HostGuard 按 `Game1.netReady` 写 |
| 5 | 需要用 xdotool 模拟点击作为备用方案 | 直接设 `Game1.multiplayerMode = 2` 再加载存档，联机服务就会正常起来，不需要模拟点菜单 | HostGuard 不用 xdotool；`event-handler.sh` 按 F9 的部分保留不动 |
| 6 | Web 面板和 manager 是 Python | 都是 Node.js | 面板相关的后续改动按 Node.js 写 |
| 7 | 要打开 `AllowIpConnections` 才能用 IP 加入 | `AllowIpConnections` 是 JunimoServer 自己的设置。原版游戏对应的是 `startup_preferences` 里的 `<ipConnectionsEnabled>true</ipConnectionsEnabled>`，Puppy 的模板默认就是 `true` | 不需要额外设置；上线前确认这一项是 `true`，防火墙放行 UDP 24642 |
| 8 | 手机和电脑 build 号必须一样 | 不同平台的 build 号本来就不一样（有人报告 iOS 和 PC 的 build 号不同），真正要一致的是游戏版本号（1.6.15）。你们已经实测手机连电脑版成功 | 版本锁定以“版本号一致 + 实测能连”为准，build 号只用来发现服务器被意外升级 |
| 9 | ServerAutoLoad 可以改 | 它在 Puppy 里只有 DLL，没有源码 | 不改它，HostGuard 启用时把它停掉 |
| 10 | 规格里的 Manager | Puppy 已经有一个叫 `stardew-manager` 的容器（端口 18700，负责面板触发的重建容器） | 规格的 Manager 在实现里叫 **Supervisor**，跑在游戏容器里 |
| 11 | HostGuard 用 HttpListener 开本机 HTTP 接口（端口 18700） | 18700 已被 `stardew-manager` 占用；Linux 下 HttpListener 有已知问题 | 改成文件 IPC（状态文件 + 命令文件），见 `architecture.md`、`decisions.md` |
| 12 | 心跳超时 10 秒 | 存档、过夜、加载时游戏线程会停十几秒以上 | 默认 60 秒，启动、加载、过夜时 2 倍（`SUPERVISOR_HEARTBEAT_TIMEOUT`） |
| 13 | 测试命令通过 SMAPI 的 `ICommandHelper.Trigger` 调用控制台命令 | SMAPI 4 已去掉这个接口 | HostGuard 自己实现 `world_setday` 等 5 个命令的效果，只在 `TestMode` 时可用 |
| 14 | 夹具用 debug 命令直接改到节日当天 | 直接改到节日当天不会触发节日数据，节日逻辑会静默失效（评估指出） | 夹具改到节日前一天，再真睡一晚（`tools/make_fixture.py --sleep`） |
| 15 | 判断“没人在线”用在线列表 | 掉线的玩家不会马上从 `otherFarmers` 移出（评估指出） | 在线人数 = 在线玩家减去房主和正在断开的玩家 |
| 16 | 同一游戏日第二次 L5 → Supervisor 进入 HALTED | 实现时在 HostGuard 这边先拦住：不再请求重启，写 `escalate`（`restart_loop`）并通知 | 正常情况下不会因此进入 HALTED；Supervisor 的 `l5_repeat` 保留作后备 |
| 17 | 指纹反复出现时起始级别提高一级 | 第一轮审查后已和规格一致：只提高一级（从 L1 开始）。另外“24 小时内反复出现”计数时不看游戏日期，因为指纹 `id` 里有日期，现实里一天可以过好几个游戏日 | 见 `architecture.md` 最后一节 |

## 许可证

- **JunimoServer**：MIT。可以照抄，只要保留版权和许可声明（已放进 `THIRD_PARTY_NOTICES.md` 和每个改编文件的开头）。
- **Always On Server**：已核对 https://github.com/funny-snek/Always-On-Server-for-Multiplayer 和 Puppy 实际用的 1.6 分支 https://github.com/perkmi/Always-On-Server-for-Multiplayer ，两边的 LICENSE 文件都是 Unlicense（公有领域）。Puppy 的 `README.md` 和 `README_CN.md` 原来写的 GPL-3.0 已改正。这批没有抄它的代码；HostGuard 里有几处英文提示文字和配置项结构沿用了 JunimoServer 改写过的 Always On Server 代码，按 JunimoServer 的 MIT 声明处理。
- **Puppy 本身**：MIT，和 JunimoServer 的 MIT 兼容。
