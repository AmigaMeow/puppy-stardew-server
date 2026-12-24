// Event wiring follows JunimoServer (https://github.com/stardew-valley-dedicated-server/server)
// files mod/JunimoServer/ModEntry.cs and mod/JunimoServer/Services/AlwaysOnServer/AlwaysOn.cs
// at commit 4e4e4eb.
// Copyright (c) 2024 Stardew Valley Dedicated Server - Team and Contributors; Copyright 2024 junimohost.
// MIT License; see THIRD_PARTY_NOTICES.md at the repository root.
// Changes: only the SMAPI event subscriptions (game launched, save loaded, day started/ending,
// saved, one-second tick, peer connect/disconnect) are modelled on it; everything they call is
// HostGuard's own (batch-1 features, HostGuard.Core engine, chat hook, co-op-host gate).
// Copyright (c) 2026 Puppy Stardew Server Contributors.
using System;
using System.Collections.Generic;
using HostGuard.AutoLoad;
using HostGuard.Core;
using HostGuard.Events;
using HostGuard.Festivals;
using HostGuard.Game;
using StardewModdingAPI;
using StardewModdingAPI.Events;
using StardewValley;

namespace HostGuard;

/// <summary>
/// HostGuard for Puppy Stardew Server.
///
/// Batch 1 (each part has its own switch in config.json and an environment variable):
/// 1. load the save straight into co-op hosting after a restart (no VNC);
/// 2. run festivals for players;
/// 3. skip host-blocking cutscenes (including non-skippable ones) and dialogue boxes;
/// 4. complete weddings without freezing clients.
///
/// Full version: HostGuard.Core (state machine, autopilot, recovery ladder, fingerprints, rules,
/// chat commands, state file and command IPC with the Supervisor) driven through
/// <see cref="GameApi"/>. Switches: Monitor / Autopilot / Recovery / SafeMode / Chat / Ipc groups.
/// </summary>
internal sealed class ModEntry : Mod
{
    private ModConfig _config;
    private CoopAutoLoader _autoLoader;
    private FestivalHandler _festivals;
    private EventSkipper _eventSkipper;
    private WeddingHandler _weddings;

    private OnlinePlayers _players;
    private TestCommands _testCommands;
    private GameApi _gameApi;
    private HostGuardEngine _engine;
    private bool _engineStarted;
    private bool _dialoguesHandedOver;

    /// <summary>Monitor.Enabled as configured; the live value is lowered while the world is not a co-op server.</summary>
    private bool _monitorConfigured;
    private bool? _monitorSuppressed;

    public override void Entry(IModHelper helper)
    {
        _config = helper.ReadConfig<ModConfig>();
        _config.ApplyEnvironment();
        var messages = new Messages(_config.Language);

        _players = new OnlinePlayers();
        _testCommands = new TestCommands();
        _autoLoader = new CoopAutoLoader(helper, Monitor, _config);
        _festivals = new FestivalHandler(helper, Monitor, _config, messages);
        _eventSkipper = new EventSkipper(helper, Monitor, _config);
        _weddings = new WeddingHandler(Monitor);

        _gameApi = new GameApi(helper, Monitor, _config, ModManifest, _players, _festivals, _testCommands);
        try
        {
            // The engine normalizes the config groups (bad values back to defaults, with log lines).
            _engine = new HostGuardEngine(_config, _gameApi, CorePaths.FromEnvironment(helper.DirectoryPath),
                logger: new SmapiCoreLogger(Monitor), language: _config.Language, processId: Environment.ProcessId,
                ipConnectionsLive: GameApi.ReadIpConnectionsOption);
        }
        catch (Exception ex)
        {
            _engine = null;
            Monitor.Log($"[HostGuard] HostGuard.Core 启动失败，只运行第一批功能：{ex}", LogLevel.Error);
        }
        _monitorConfigured = _config.Monitor.Enabled;

        _festivals.FestivalPolicy = () => _engine?.EffectiveFestivalPolicy ?? PolicyValues.Attend;
        _festivals.LogEvent = LogCoreEvent;
        _festivals.HoldUnpaused = seconds => _gameApi.HoldUnpaused(seconds);
        _autoLoader.LogEvent = (level, type, detail) => LogCoreEvent(level, type, detail, null);

        // Chat commands need to see chat lines; SMAPI has no chat event, so a Harmony postfix
        // (SMAPI ships Harmony) on ChatBox.receiveChatMessage. Only when chat commands are on.
        if (_engine != null && _config.Chat.Enabled)
        {
            var error = ChatHook.Install(ModManifest.UniqueID);
            if (error != null)
            {
                _gameApi.AddDegraded("chat_commands");
                Monitor.Log($"[HostGuard] 聊天命令不可用（挂接聊天框失败）：{error}", LogLevel.Warn);
            }
        }

        helper.Events.GameLoop.GameLaunched += OnGameLaunched;
        helper.Events.GameLoop.SaveLoaded += OnSaveLoaded;
        helper.Events.GameLoop.DayStarted += OnDayStarted;
        helper.Events.GameLoop.DayEnding += OnDayEnding;
        helper.Events.GameLoop.Saved += OnSaved;
        helper.Events.GameLoop.ReturnedToTitle += OnReturnedToTitle;
        helper.Events.GameLoop.OneSecondUpdateTicked += _autoLoader.OnOneSecondUpdateTicked;
        helper.Events.GameLoop.OneSecondUpdateTicked += OnOneSecondUpdateTicked;
        helper.Events.GameLoop.UpdateTicking += OnUpdateTicking;
        helper.Events.GameLoop.UpdateTicked += OnUpdateTicked;
        helper.Events.GameLoop.TimeChanged += OnTimeChanged;
        helper.Events.Multiplayer.PeerConnected += OnPeerConnected;
        helper.Events.Multiplayer.PeerDisconnected += OnPeerDisconnected;
        helper.Events.Specialized.LoadStageChanged += OnLoadStageChanged;

        Monitor.Log(
            $"HostGuard {ModManifest.Version}: AutoLoad={_config.AutoLoad}, Festivals={_config.Festivals}, "
                + $"SkipEvents={_config.SkipEvents}, DismissDialogues={_config.DismissDialogues}, "
                + $"HandleWeddings={_config.HandleWeddings}, Language={_config.Language}, "
                + $"Monitor={_config.Monitor.Enabled}, Autopilot={_config.Autopilot.Enabled}, Recovery={_config.Recovery.Enabled}, "
                + $"Chat={_config.Chat.Enabled}, Ipc={_config.Ipc.Enabled}, TestMode={_config.TestMode}, "
                + $"Festival.WarpLeadMinutes={_config.Festival?.WarpLeadMinutes ?? 0}, Festival.ParkTile={_config.Festival?.ParkTile?.ToString() ?? "null"}, "
                + $"Festival.ParkTileByFestival={_config.Festival?.ParkTileByFestival?.Count ?? 0}",
            LogLevel.Info
        );

        if (_config.TestMode)
        {
            Monitor.Log("[HostGuard] TestMode 已开启：接受测试命令（改日期、让房主睡觉）。正式服务器请保持关闭。", LogLevel.Warn);
        }
        if (!_config.HandleWeddings)
        {
            Monitor.Log(
                "[HostGuard] HandleWeddings 已关闭：婚礼当天玩家可能卡在“等待其他玩家”，需要用 VNC 手动处理。",
                LogLevel.Warn
            );
        }
        if (_config.Festivals && !_config.DismissDialogues)
        {
            Monitor.Log(
                "[HostGuard] DismissDialogues 已关闭：节日里的结果对话框不会自动关掉，节日可能要等超时兜底才结束。",
                LogLevel.Warn
            );
        }
    }

    private void OnGameLaunched(object sender, GameLaunchedEventArgs e)
    {
        // A headless host is never "in focus".
        Game1.options.pauseWhenOutOfFocus = false;

        _gameApi.OnGameLaunched();
        var selfCheckOk = Guard("自检", _gameApi.SelfCheck);
        _eventSkipper.EventSkippingSupported = !_gameApi.IsDegraded("Event.eventFinished");
        if (_engine != null && !_engineStarted)
        {
            // Spec §13: essentials missing, or the self-check itself failed: HostGuard.Core runs as
            // a watchdog only (stuck detection, L4 notice, L5 restart request; no input).
            var watchdogReason = SelfCheck.WatchdogReason(_gameApi.MissingEssentials, !selfCheckOk);
            if (watchdogReason != null)
            {
                _engine.SetWatchdogOnly(watchdogReason, _gameApi.MissingEssentials);
            }
            if (Guard("HostGuard.Core 启动", _engine.Start))
            {
                _engineStarted = true;
                HandDialoguesToAutopilot();
            }
            else
            {
                Monitor.Log("[HostGuard] HostGuard.Core 没能启动，只运行第一批功能（对话框照旧由第一批处理）。", LogLevel.Error);
            }
        }
    }

    /// <summary>
    /// The batch-1 dialogue clicker would double the autopilot's R2 input. Turn it off in memory,
    /// but only now that the engine has started: if the engine failed, batch 1 keeps clicking
    /// dialogue boxes so nothing is left without a clicker.
    /// </summary>
    private void HandDialoguesToAutopilot()
    {
        if (_engine.WatchdogOnly)
        {
            return; // the autopilot does not run; batch 1 keeps clicking dialogue boxes
        }
        if (_config.ApplyAutopilotOverrides())
        {
            _dialoguesHandedOver = true;
            Monitor.Log(
                "[HostGuard] 自动驾驶已开启，第一批的“自动点掉对话框”（DismissDialogues）这次不运行，对话由自动驾驶推进，避免重复点击。",
                LogLevel.Info
            );
        }
    }

    private void OnLoadStageChanged(object sender, LoadStageChangedEventArgs e)
    {
        _gameApi.OnLoadStageChanged(e.NewStage);
    }

    private void OnSaveLoaded(object sender, SaveLoadedEventArgs e)
    {
        Game1.options.pauseWhenOutOfFocus = false;
        _gameApi.ClearUnpauseLease();
        _festivals.Reset();
        _players.Reset();
        _testCommands.Reset();
        _autoLoader.OnSaveLoaded(sender, e);
        if (_engineStarted)
        {
            UpdateMonitorGate();
            Guard("HostGuard.Core 存档加载", _engine.OnSaveLoaded);
        }
    }

    private void OnDayStarted(object sender, DayStartedEventArgs e)
    {
        _gameApi.ClearUnpauseLease();
        _festivals.Reset();
        if (_engineStarted)
        {
            Guard("HostGuard.Core 新的一天", _engine.OnDayStarted);
        }
    }

    private void OnDayEnding(object sender, DayEndingEventArgs e)
    {
        if (_engineStarted)
        {
            Guard("HostGuard.Core 一天结束", _engine.OnDayEnding);
        }
    }

    private void OnSaved(object sender, SavedEventArgs e)
    {
        if (_engineStarted)
        {
            Guard("HostGuard.Core 存档完成", _engine.OnSaved);
        }
    }

    private void OnReturnedToTitle(object sender, ReturnedToTitleEventArgs e)
    {
        _gameApi.ClearUnpauseLease();
        _festivals.Reset();
        _players.Reset();
        _testCommands.Reset();
        ChatHook.Clear();
    }

    private void OnPeerConnected(object sender, PeerConnectedEventArgs e)
    {
        var id = e.Peer.PlayerID;
        _players.OnConnected(id);
        if (_engineStarted && IsHostWorld)
        {
            var name = Game1.GetPlayer(id, onlyOnline: true)?.Name ?? "";
            Guard("HostGuard.Core 玩家加入", () => _engine.OnPlayerConnected(id, name));
        }
    }

    private void OnPeerDisconnected(object sender, PeerDisconnectedEventArgs e)
    {
        var id = e.Peer.PlayerID;
        _players.OnDisconnected(id);
        if (_engineStarted && IsHostWorld)
        {
            var name = Game1.GetPlayer(id, onlyOnline: false)?.Name ?? "";
            Guard("HostGuard.Core 玩家离开", () => _engine.OnPlayerDisconnected(id, name));
        }
    }

    // Only automate a co-op host that is actually serving (like JunimoServer's IsAutomating, which
    // is set only when Game1.IsServer). A single-player game someone opens on VNC is left alone.
    private static bool IsHostWorld => Context.IsWorldReady && Context.IsMainPlayer && Game1.IsServer;

    /// <summary>
    /// HostGuard.Core must not drive a single-player game someone opened over VNC (or a client
    /// world). While a loaded world is not a co-op server, Monitor.Enabled is lowered in memory:
    /// the state is still read and the state file still written, but no stuck detection,
    /// autopilot input or recovery happens. The configured value comes back with the next co-op load.
    /// </summary>
    private void UpdateMonitorGate()
    {
        var suppress = Context.IsWorldReady && !IsHostWorld;
        _config.Monitor.Enabled = _monitorConfigured && !suppress;
        if (_monitorSuppressed != suppress)
        {
            if (suppress && _monitorConfigured)
            {
                Monitor.Log("[HostGuard] 当前存档不是联机房主（可能是在 VNC 里开的单机），自动驾驶和恢复暂停。", LogLevel.Info);
            }
            else if (_monitorSuppressed == true && _monitorConfigured)
            {
                Monitor.Log("[HostGuard] 联机房主存档已加载，自动驾驶和恢复恢复运行。", LogLevel.Info);
            }
            _monitorSuppressed = suppress;
        }
    }

    private void OnOneSecondUpdateTicked(object sender, OneSecondUpdateTickedEventArgs e)
    {
        if (_engineStarted)
        {
            UpdateMonitorGate();
            Guard("HostGuard.Core", _engine.Tick);
            Guard("兼容自检", CheckEssentialReads);
        }

        if (!IsHostWorld)
        {
            return;
        }

        Guard("事件/对话框", _eventSkipper.OnOneSecond);
    }

    /// <summary>
    /// Spec §13 "整体失效": the game layer could not read the essential game state for a minute in
    /// a loaded world. Switch HostGuard.Core to watchdog-only mode and give dialogue boxes back to
    /// the batch-1 clicker (the autopilot no longer advances them).
    /// </summary>
    private void CheckEssentialReads()
    {
        if (!_gameApi.TakeWatchdogTrip(out var failing))
        {
            return;
        }
        _engine.SetWatchdogOnly(SelfCheck.ReasonEssentialReadsFailing, failing);
        if (_dialoguesHandedOver)
        {
            _dialoguesHandedOver = false;
            _config.DismissDialogues = true;
            Monitor.Log("[HostGuard] 仅看门狗模式：自动驾驶不再推进对话框，第一批的“自动点掉对话框”（DismissDialogues）重新打开。", LogLevel.Warn);
        }
    }

    [EventPriority(EventPriority.Low)]
    private void OnUpdateTicking(object sender, UpdateTickingEventArgs e)
    {
        if (IsHostWorld)
        {
            Guard("解除暂停租约", _gameApi.TickUnpauseLease);
        }
    }

    private void OnUpdateTicked(object sender, UpdateTickedEventArgs e)
    {
        if (_engineStarted)
        {
            // Chat lines were queued by the Harmony postfix; hand them over on the game thread.
            foreach (var line in ChatHook.Drain())
            {
                if (IsHostWorld)
                {
                    var l = line;
                    Guard("聊天命令", () => _engine.OnChatMessage(l.PlayerId, l.PlayerName, l.Text));
                }
            }
        }

        if (!IsHostWorld)
        {
            return;
        }

        if (_config.TestMode)
        {
            Guard("测试：冻结时间", _testCommands.OnUpdateTicked);
        }

        if (_config.HandleWeddings)
        {
            Guard("婚礼", _weddings.OnTick);
        }

        if (_config.Festivals)
        {
            Guard("节日防跳过", KeepFestivalFromBeingSkipped);
            Guard("节日进场", _festivals.HandleFestivalStart);
            Guard("节日离场", _festivals.HandleFestivalLeave);
            Guard("节日活动", _festivals.HandleFestivalEvents);
        }
    }

    private string _protectedFestivalId;

    /// <summary>
    /// The bundled AutoHideHost mod skips every event whose <c>skippable</c> flag is set, with no
    /// festival check, and JunimoServer notes that festivals are technically skippable. Skipping a
    /// festival on the host would break it for players, so clear the flag while a festival runs.
    /// </summary>
    private void KeepFestivalFromBeingSkipped()
    {
        var ev = Game1.CurrentEvent;
        if (ev == null || !ev.isFestival || !ev.skippable)
        {
            return;
        }

        ev.skippable = false;
        if (_protectedFestivalId != ev.id)
        {
            _protectedFestivalId = ev.id;
            Monitor.Log($"[HostGuard] 节日 {ev.id} 设为不可跳过，避免被其他模组跳过", LogLevel.Info);
        }
    }

    private void OnTimeChanged(object sender, TimeChangedEventArgs e)
    {
        if (IsHostWorld && _config.Festivals)
        {
            Guard("节日状态", _festivals.UpdateFestivalStatus);
        }
    }

    /// <summary>
    /// Batch-1 code's festival_start / festival_end / autoload / autopilot_action events into
    /// HostGuard's event log. <paramref name="action"/> goes to the event's top-level action field.
    /// </summary>
    private void LogCoreEvent(string level, string type, Dictionary<string, object> detail, string action)
    {
        _engine?.LogEvent(level, type, detail, action);
    }

    // One failing handler must not take the others (or the game loop) down with it.
    // Errors are logged at most once per minute per handler.
    private readonly Dictionary<string, DateTime> _lastError = new();

    /// <summary>Run <paramref name="action"/>; returns false when it threw.</summary>
    private bool Guard(string name, Action action)
    {
        try
        {
            action();
            return true;
        }
        catch (Exception ex)
        {
            if (!_lastError.TryGetValue(name, out var last) || (DateTime.UtcNow - last).TotalSeconds >= 60)
            {
                _lastError[name] = DateTime.UtcNow;
                Monitor.Log($"[HostGuard] {name}处理出错：{ex}", LogLevel.Error);
            }
            return false;
        }
    }
}
