# HostGuard 桩程序集编译检查

这里放的是手写的“桩”程序集：`Stardew Valley`（含 Netcode）、`StardewModdingAPI`、
`MonoGame.Framework`、`0Harmony`。它们**只声明 HostGuard 模组用到的类型和成员**，方法体全是
`throw null`，不能运行，也不含任何游戏代码（没有看过、也没有用过反编译的游戏代码）。签名来自
SMAPI 4.5.2 的公开源码、星露谷 wiki 和 JunimoServer（MIT）里的调用写法。

## 怎么跑

```
bash tests/HostGuard.Stubs/stub-build.sh
```

脚本先编译四个桩程序集，再用 `Check/HostGuard.StubCheck.csproj` 把 `src/HostGuard/` 下所有
`.cs` 文件和 `src/HostGuard.Core` 一起编译，警告也算错误。退出码 0 就是通过。
语言设置和正式的 `src/HostGuard/HostGuard.csproj` 一样（net6.0、`Nullable=annotations`、
不开隐式 using），但不用 ModBuildConfig，所以不需要游戏。

SMAPI 自带的 ModBuildConfig 分析器（4.4.0）要求更新的 C# 编译器（Roslyn 4.9），这里的
.NET 8.0.1xx SDK 是 Roslyn 4.8，加载时报 CS9057，所以默认不用它。编译器够新时可以这样打开：
`ANALYZER=~/.nuget/packages/pathoschild.stardew.modbuildconfig/4.4.0/analyzers/dotnet/cs/SMAPI.ModBuildConfig.Analyzer.dll bash tests/HostGuard.Stubs/stub-build.sh`。

## 它能证明什么，不能证明什么

**能证明**：在“桩里写的这些名字和签名都对”的前提下，模组代码没有语法错误、类型错误、
少写的 using、拼错的自己的方法名，`HostGuard.Core` 的接口也都实现齐了。

**不能证明**：
- 桩里的名字和签名跟真实的星露谷 1.6.15 / SMAPI 4.5.2 / Harmony 一致。下面“没确认的成员”
  任何一个写错了，正式编译都会失败。
- 运行起来是对的（游戏行为、时机、联机同步）。
- 通过反射按名字读的成员（见最后一节）存在。这些在运行时由启动自检检查，不在则写进
  状态文件的 `degraded`。

**正式编译仍然必须做**：在装了星露谷 1.6.x 和 SMAPI 4.x 的机器上运行
`bash src/HostGuard/build.sh`，然后实际进游戏测一遍。

## 没确认的成员

“已确认”指在 SMAPI 4.5.2 源码或 JunimoServer 里看到了同样的写法。其余都是按记忆和公开资料写的，
**没有在真实 DLL 上核对过**：

星露谷（`Stardew Valley.dll`）：
- `Game1.gameMode`、`Game1.multiplayerMode` 的类型（桩里写 `byte`）
- `Game1.stats` 是字段还是属性；`Stats.DaysPlayed` 是 `uint` 属性
- `Game1.otherFarmers` 的类型（桩里写 `Dictionary<long, Farmer>`，代码只用 `.Count`）
- `Game1.weddingsToday` 的类型（桩里写 `List<long>`，代码只用 `.Count`）
- `Game1.getOnlineFarmers()` 的返回类型（真实是 `FarmerCollection`，桩里写 `IEnumerable<Farmer>`）
- `Game1.server` 的类型（桩里写 `StardewValley.Network.IGameServer`，代码只和 null 比较）
- `Game1.netReady` 的类型名和命名空间（桩里写 `StardewValley.Network.NetReady.ReadySynchronizer`；方法名
  `GetNumberReady`、`GetNumberRequired`、`IsReady`、`SetLocalReady` 已确认）
- `Game1.newDaySync` 的类型（桩里写 `NewDaySynchronizer`；`hasInstance()`、`hasFinished()` 已确认）
- `Game1.netWorldState` 是 `NetRoot<NetWorldState>`、`NetWorldState.IsPaused`（`.Value.IsPaused` 写法已确认）
- `Game1.currentSeason` 有 setter 且是 `string`（测试命令 `world_setseason` 用）
- `Game1.setGraphicsForSeason(bool onLoad = false)` 的参数
- `Game1.performTenMinuteClockUpdate()`（测试命令 `world_settime` 用）
- `Game1.getLocationFromName(string)`、`Game1.getLocationRequest(string, bool isStructure = false)` 的第二个参数
- `Game1.fadeClear()`、`Game1.eventFinished()`、`Game1.eventOver`、`Game1.pauseTime`、`Game1.fadeToBlackAlpha`、
  `Game1.dialogueTyping`、`Game1.displayHUD`（第一批婚礼、节日代码在用）
- `Character.FacingDirection`、`Character.Halt()`、`Character.position` 是 `NetPosition` 且有 `Set(Vector2)`
  （`position.Set` 写法已确认）
- `GameLocation.IsTemporary`、`GameLocation.checkForEvents()`、`GameLocation.answerDialogueAction(string, string[])` 的返回类型
- `Event.endBehaviors(string[], GameLocation)` 的参数、`Event.TryStartEndFestivalDialogue(Farmer)` 的返回类型、
  `Event.skipped`、`Event.eventCommands` 是 `string[]`
- `Object(string itemId, int initialStack, bool isRecipe, int price, int quality)` 构造函数
- `Response.responseText` 是公开字段
- `Utility.getDefaultWarpLocation(string, ref int, ref int)` 的返回类型
- `ArgUtility.SplitBySpace(string)`（真实版本可能还有可选的 limit 参数）
- `IClickableMenu.receiveLeftClick(int, int, bool playSound = true)`、`receiveKeyPress(Keys)`、
  `exitThisMenu(bool playSound = true)`、`readyToClose()`
- `LevelUpMenu.isActive`、`informationUp`、`isProfessionChooser`、`RemoveLevelFromLevelList()`（JunimoServer 用法）
- `TitleMenu.subMenu` 是静态字段
- `ChatBox.receiveChatMessage(long sourceFarmer, int chatKind, LocalizedContentManager.LanguageCode language, string message)`
  的参数名（Harmony 按参数名匹配后置补丁；名字照 JunimoServer）
- `Multiplayer.StartServer()`、`saveFarmhands()`、`isDisconnecting(Farmer)`、`sendChatMessage(...)`、`AllPlayers`
  （JunimoServer 用法，但没有对照真实签名）
- `FarmHouse.GetPlayerBedSpot()` 返回 `Point`（JunimoServer 用法）
- `Game1.GetPlayer(long id, bool onlyOnline = false)` 的第一个参数名（代码只按位置传）

SMAPI（`StardewModdingAPI.dll`，已对照 4.5.2 源码）：`Mod`、`IModHelper`、`IMonitor.Log`、`IReflectionHelper`
（`GetField` / `GetProperty` / `GetMethod` 带 `required`）、`IReflectedField` / `IReflectedProperty` / `IReflectedMethod`、
`Context`、`Constants`、`SDate`、`LoadStage`、`GameLoop` / `Multiplayer` / `Specialized` 事件及参数类。
`IModHelper.GameContent`、`IGameContentHelper.Load<T>(string)`（读节日数据 `Data/Festivals/<季节><日期>` 用）按 SMAPI 的公开文档写，
没有对照 4.5.2 源码核对；节日数据的值类型按 `Dictionary<string, string>` 读（`conditions` 键的格式见 JunimoServer 的节日测试）。
桩里把 `IManifest`、`ISemanticVersion` 放在同一个程序集里（真实在 `SMAPI.Toolkit.CoreInterfaces.dll`，命名空间相同）。

MonoGame：`Vector2`（构造函数、`* float`）、`Point`（`==`）、`Keys` 的几个值。

Harmony（`0Harmony.dll`，Harmony 2.x）：`new Harmony(string)`、`Harmony.Patch(MethodBase, prefix, postfix, transpiler, finalizer)`、
`HarmonyMethod(Type, string, Type[])`、`AccessTools.Method(Type, string, Type[], Type[])`。

## 通过反射按名字读的成员（编译检查管不到）

这些不在桩里，运行时用 SMAPI 反射读，找不到就停用相关功能并写进 `degraded`：

- `DialogueBox.isQuestion`、`DialogueBox.responses`、`DialogueBox.selectedResponse` → 缺了就不能自动回答问题（`choose`）
- `DialogueBox.getCurrentString()` → 缺了 `dialogueHash` 为 null
- `ReadyCheckDialog.checkName` → 缺了就把节日外的任何准备确认框都当成睡觉确认框（只会更保守）
- `Event.CurrentCommand`（或 `currentCommand`）→ 缺了 `eventCommandIndex` 为 null
- `ShippingMenu.introTimer`、`currentPage`、`outro`、`okClicked()` → 缺了不能自动点出货画面的 OK
- `ReadyCheckDialog.checkName` 另外用来认出房主在节日入口等人（`Festival.WarpLeadMinutes`），缺了这一项不起作用
- 第一批已有的：`Event.eventFinished`（缺了不跳过剧情）、`Event.festivalHost`（缺了不自动开始节日主活动）、
  `Event.addItemToLuauSoup`（缺了不往汤里加东西）；启动自检也查这三个
- 启动自检还按名字查 `Game1` 上读房主状态必需的成员（`activeClickableMenu`、`CurrentEvent`、`player` 等），
  缺了 HostGuard.Core 进入“仅看门狗模式”（见 `src/HostGuard/README.md`）
