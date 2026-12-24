// Adapted from JunimoServer (https://github.com/stardew-valley-dedicated-server/server)
// file mod/JunimoServer/Services/AlwaysOnServer/AlwaysOnFestivals.cs at commit 4e4e4eb.
// Copyright (c) 2024 Stardew Valley Dedicated Server - Team and Contributors; Copyright 2024 junimohost.
// Licensed under the MIT License; see THIRD_PARTY_NOTICES.md at the repository root.
// Changes: announcements are localized (Chinese by default) and settings come from HostGuard's
// ModConfig; the !event command (StartEventCommand / _eventCommandUsed) is reached through
// HostGuard.Core (chat !event and the start_festival_event command) via RequestStartNow; the
// host does not walk into a festival while the effective festival policy is "skip"; festival
// start and end are written to HostGuard's event log; a graceful end that did not take effect
// no longer blocks the wall-clock timeout's forced end (and with nobody left the host force-ends
// after a grace period); Festival.WarpLeadMinutes lets the host go in on its own as soon as the
// festival opens (window read from the game's festival data), and leave the entrance again if the
// festival closes while it still waits there; Festival.ParkTile / ParkTileByFestival place the host
// on a tile once after entering; the main event and the Luau soup item are skipped when the
// startup self-check did not find the game members they use (MainEventSupported, LuauSoupSupported,
// LeadEntrySupported).
// Copyright (c) 2026 Puppy Stardew Server Contributors.
using System;
using System.Collections.Generic;
using System.Linq;
using HostGuard.Core;
using HostGuard.Util;
using Microsoft.Xna.Framework;
using StardewModdingAPI;
using StardewValley;
using StardewValley.Menus;
using SObject = StardewValley.Object;

namespace HostGuard.Festivals;

/// <summary>
/// Runs festivals on the headless host, mirroring the game's own DedicatedServer behaviour:
/// warp the host in once the other players are ready, count down and start the main event,
/// leave when the others are ready to leave, with a wall-clock backstop so a stalled festival
/// always ends.
/// </summary>
public class FestivalHandler
{
    // When the timeout backstop clock starts ticking
    private enum TimeoutStart
    {
        OnEntry,
        AfterMainEvent,
    }

    private class FestivalSpec
    {
        public Func<bool> IsToday;

        // Clear active-festival state once in-game time reaches this (HHMM, e.g. 1410 = 14:10)
        public int ResetCutoff;
        public bool RestoreHudOnReset;

        // Main-event festivals run a host-triggered countdown then start the event;
        // leave-only festivals (HasMainEvent = false) just wait for players to leave.
        public bool HasMainEvent;
        public Func<int> CountdownSeconds;
        public string AnnounceText;
        public Action OnAnnounce; // e.g. add the iridium starfruit to the Luau soup

        // Wall-clock backstop: end the festival and warp everyone home once this elapses
        // (from entry or after the main event)
        public Func<double> TimeoutSeconds;

        // Only read on the main-event path; leave-only festivals leave it defaulted (OnEntry).
        public TimeoutStart TimeoutStart;
    }

    private readonly List<FestivalSpec> _festivals;

    // Active festival and main-event countdown state
    private FestivalSpec _activeFestival;
    private DateTime? _runStartTime;
    private bool _announced;
    private bool _started;
    private bool _eventCommandUsed;

    // Wall-clock timeout backstop state
    private DateTime? _timeoutStartTime;
    private bool _timeoutWarned;

    private bool _warpingToFestival;
    private DateTime? _warpStartedAt;
    private const double WarpLatchTimeoutSeconds = 30;
    private bool _startedFestivalEnd;

    // HostGuard addition: a graceful end (TryStartEndFestivalDialogue) can quietly do nothing
    // (e.g. a host menu opened in between). It latches _startedFestivalEnd, which used to stop
    // the wall-clock timeout's forced end for good. Now: once a graceful attempt is older than
    // GracefulEndGraceSeconds and the festival is still running, the timeout may force-end it
    // (and so may the no-players path); a forced end happens at most once per festival.
    private DateTime? _gracefulEndAt;
    private bool _forcedEnd;
    private const double GracefulEndGraceSeconds = 60;

    // Independent per-second throttles for the two diagnostic log lines
    private DateTime _lastStartLogTime = DateTime.MinValue;
    private DateTime _lastLeaveLogTime = DateTime.MinValue;

    private readonly IModHelper _helper;
    private readonly IMonitor _monitor;
    private readonly ModConfig Config;
    private readonly Messages _messages;
    private bool _skipLogged;

    // HostGuard addition: Festival.WarpLeadMinutes (lead entry) and Festival.ParkTile state.
    private string _windowDay;
    private FestivalWindow _window;
    private FestivalEntryDecision? _lastLeadDecision;
    private bool _leadEntry;
    private bool _gateCancelled;
    private bool _parkDone;
    private DateTime? _enteredAt;
    private const double ParkDelaySeconds = 2;

    /// <summary>
    /// HostGuard addition: false when the startup self-check did not find <c>Event.festivalHost</c>.
    /// The host then never starts a main event (it would throw every second and keep the timeout
    /// backstop from running); every festival is run like a leave-only one.
    /// </summary>
    public bool MainEventSupported { get; set; } = true;

    /// <summary>HostGuard addition: false when the self-check did not find <c>Event.addItemToLuauSoup</c>.</summary>
    public bool LuauSoupSupported { get; set; } = true;

    /// <summary>
    /// HostGuard addition: false when the self-check did not find <c>ReadyCheckDialog.checkName</c>.
    /// The host's wait at the festival entrance can then not be recognised, so Festival.WarpLeadMinutes
    /// is not used (the batch-1 rule applies).
    /// </summary>
    public bool LeadEntrySupported { get; set; } = true;

    public FestivalHandler(IModHelper helper, IMonitor monitor, ModConfig config, Messages messages)
    {
        _helper = helper;
        _monitor = monitor;
        Config = config;
        _messages = messages;
        _festivals = BuildFestivalSpecs();
    }

    /// <summary>
    /// HostGuard addition: the festival policy to follow now ("attend" or "skip"; safe mode and
    /// temporary overrides already applied by HostGuard.Core). Null = always attend.
    /// </summary>
    public Func<string> FestivalPolicy { get; set; }

    /// <summary>
    /// HostGuard addition: temporarily keep the world unpaused so a festival entry/exit warp can
    /// finish even if Always On Server paused the empty server when the last player left.
    /// </summary>
    public Action<double> HoldUnpaused { get; set; }

    /// <summary>
    /// HostGuard addition: (level, type, detail, action) sink for festival_start / festival_end /
    /// autopilot_action in HostGuard's event log. <c>action</c> is the event's top-level
    /// <c>action</c> field (null for most events).
    /// </summary>
    public Action<string, string, Dictionary<string, object>, string> LogEvent { get; set; }

    private static string TodayFestivalId() => $"{Game1.currentSeason}{Game1.dayOfMonth}";

    private void Log(string type, Dictionary<string, object> detail)
    {
        try
        {
            LogEvent?.Invoke("info", type, detail, null);
        }
        catch
        {
            // logging must never break festivals
        }
    }

    /// <summary>
    /// HostGuard addition, ported from JunimoServer's StartEventCommand: skip the countdown and
    /// start the festival's main event on the next one-second pass. Returns null when accepted,
    /// else a short reason.
    /// </summary>
    public string RequestStartNow()
    {
        if (Game1.CurrentEvent is not { isFestival: true })
        {
            return "not_in_festival";
        }
        var spec = _festivals.FirstOrDefault(f => f.IsToday());
        if (spec == null)
        {
            return "unknown_festival";
        }
        if (!spec.HasMainEvent)
        {
            return "no_main_event";
        }
        if (!MainEventSupported)
        {
            return "not_supported";
        }
        if (_activeFestival == spec && _started)
        {
            return "already_started";
        }
        _eventCommandUsed = true;
        _activeFestival = spec;
        _monitor.Log("[HostGuard] 收到立即开始节日活动的请求，跳过倒计时", LogLevel.Info);
        return null;
    }

    private List<FestivalSpec> BuildFestivalSpecs()
    {
        return new List<FestivalSpec>
        {
            new FestivalSpec
            {
                IsToday = FestivalDates.IsEggFestivalToday,
                ResetCutoff = 1410,
                HasMainEvent = true,
                CountdownSeconds = () => Config.EggHuntCountdownSeconds,
                AnnounceText = _messages.EggHunt,
                TimeoutStart = TimeoutStart.AfterMainEvent,
                TimeoutSeconds = () => Config.EggFestivalTimeOutSeconds,
            },
            new FestivalSpec
            {
                IsToday = FestivalDates.IsFlowerDanceToday,
                ResetCutoff = 1410,
                HasMainEvent = true,
                CountdownSeconds = () => Config.FlowerDanceCountdownSeconds,
                AnnounceText = _messages.FlowerDance,
                TimeoutStart = TimeoutStart.AfterMainEvent,
                TimeoutSeconds = () => Config.FlowerDanceTimeOutSeconds,
            },
            new FestivalSpec
            {
                IsToday = FestivalDates.IsLuauToday,
                ResetCutoff = 1410,
                HasMainEvent = true,
                CountdownSeconds = () => Config.LuauSoupCountdownSeconds,
                AnnounceText = _messages.LuauSoup,
                OnAnnounce = AddIridiumStarfruitToSoup,
                TimeoutStart = TimeoutStart.AfterMainEvent,
                TimeoutSeconds = () => Config.LuauTimeOutSeconds,
            },
            new FestivalSpec
            {
                IsToday = FestivalDates.IsDanceOfJelliesToday,
                ResetCutoff = 2410,
                HasMainEvent = true,
                CountdownSeconds = () => Config.JellyDanceCountdownSeconds,
                AnnounceText = _messages.JellyDance,
                TimeoutStart = TimeoutStart.AfterMainEvent,
                TimeoutSeconds = () => Config.DanceOfJelliesTimeOutSeconds,
            },
            new FestivalSpec
            {
                IsToday = FestivalDates.IsStardewValleyFairToday,
                ResetCutoff = 1510,
                RestoreHudOnReset = true,
                HasMainEvent = true,
                CountdownSeconds = () => Config.GrangeDisplayCountdownSeconds,
                AnnounceText = _messages.GrangeJudging,
                TimeoutStart = TimeoutStart.OnEntry,
                TimeoutSeconds = () => Config.FairTimeOutSeconds,
            },
            new FestivalSpec
            {
                IsToday = FestivalDates.IsSpiritsEveToday,
                ResetCutoff = 2400,
                RestoreHudOnReset = true,
                HasMainEvent = false,
                TimeoutSeconds = () => Config.SpiritsEveTimeOutSeconds,
            },
            new FestivalSpec
            {
                IsToday = FestivalDates.IsFestivalOfIceToday,
                ResetCutoff = 1410,
                HasMainEvent = true,
                CountdownSeconds = () => Config.IceFishingCountdownSeconds,
                AnnounceText = _messages.IceFishing,
                TimeoutStart = TimeoutStart.AfterMainEvent,
                TimeoutSeconds = () => Config.FestivalOfIceTimeOutSeconds,
            },
            new FestivalSpec
            {
                IsToday = FestivalDates.IsFeastOfWinterStarToday,
                ResetCutoff = 1410,
                HasMainEvent = false,
                TimeoutSeconds = () => Config.WinterStarTimeOutSeconds,
            },
        };
    }

    /// <summary>
    /// Get elapsed seconds since a start time, or 0 if not started.
    /// </summary>
    private static double ElapsedSeconds(DateTime? startTime)
    {
        if (!startTime.HasValue)
        {
            return 0;
        }

        return (DateTime.UtcNow - startTime.Value).TotalSeconds;
    }

    private void AddIridiumStarfruitToSoup()
    {
        if (!LuauSoupSupported)
        {
            return;
        }
        var item = new SObject("268", 1, false, -1, 3);
        _helper
            .Reflection.GetMethod(Game1.CurrentEvent, "addItemToLuauSoup")
            .Invoke(item, Game1.player);
    }

    /// <summary>
    /// Called on time change. Handles festival reset when time passes the festival window.
    /// </summary>
    public void UpdateFestivalStatus()
    {
        // Reset once we hold festival state and time has passed the festival window.
        // Not gated on connected players: a festival can end with nobody present
        // (the no-players leave path), and that stale state must still clear so it
        // doesn't poison the next festival. Never clear while the festival event is
        // still running, or the countdown / timeout backstop would stop firing.
        if (_activeFestival == null || Game1.CurrentEvent?.isFestival == true)
        {
            return;
        }

        var currentTime = Game1.timeOfDay;

        foreach (var spec in _festivals)
        {
            if (spec.IsToday() && currentTime >= spec.ResetCutoff)
            {
                ResetFestivalState();
                if (spec.RestoreHudOnReset)
                {
                    Game1.displayHUD = true;
                }
                ClearActiveFestival();
                break;
            }
        }
    }

    private void ResetFestivalState()
    {
        _timeoutStartTime = null;
        _timeoutWarned = false;
        _warpingToFestival = false;
        _startedFestivalEnd = false;
        _gracefulEndAt = null;
        _forcedEnd = false;
    }

    /// <summary>A graceful end was tried at least <see cref="GracefulEndGraceSeconds"/> ago and the festival still runs.</summary>
    private bool GracefulEndStale() =>
        _gracefulEndAt.HasValue && ElapsedSeconds(_gracefulEndAt) >= GracefulEndGraceSeconds;

    /// <summary>The wall-clock backstop may force the end now: no end tried yet, or only a graceful one that did not take.</summary>
    private bool MayForceEnd() => !_forcedEnd && (!_startedFestivalEnd || GracefulEndStale());

    /// <summary>
    /// HostGuard addition: clear all festival state. Called on day start, save load and return to
    /// title so a warp that never completed (for example because another mod warped the host
    /// away) can't block festivals for the rest of the session.
    /// </summary>
    public void Reset()
    {
        ResetFestivalState();
        ClearActiveFestival();
        _warpStartedAt = null;
        _skipLogged = false;
        _windowDay = null;
        _window = null;
        _lastLeadDecision = null;
        _leadEntry = false;
        _gateCancelled = false;
        _parkDone = false;
        _enteredAt = null;
    }

    private void ClearActiveFestival()
    {
        _activeFestival = null;
        _runStartTime = null;
        _announced = false;
        _started = false;
        _eventCommandUsed = false;
    }

    /// <summary>
    /// Called every tick. Warps the host to the festival when other players are ready,
    /// mirroring the game's DedicatedServer (monitor ready state, then warp directly).
    /// </summary>
    public void HandleFestivalStart()
    {
        if (
            Game1.whereIsTodaysFest != null
            && (DateTime.UtcNow - _lastStartLogTime).TotalSeconds >= 1.0
        )
        {
            _lastStartLogTime = DateTime.UtcNow;
            var numberReady = Game1.netReady.GetNumberReady("festivalStart");
            var numberRequired = Game1.netReady.GetNumberRequired("festivalStart");
            _monitor.Log(
                $"[Festival] online={OnlineFarmers.CountOthers()}, otherFarmers={Game1.otherFarmers.Count}, isFestival={Game1.CurrentEvent?.isFestival}, warping={_warpingToFestival}, ready={numberReady}/{numberRequired}, CheckOthersReady={CheckOthersReady("festivalStart")}",
                LogLevel.Trace
            );
        }

        // Don't warp the host in if nobody (online, non-disconnecting) is there to attend.
        // Consistent with the no-players end check; CurrentEvent is null here so otherFarmers
        // would be live, but use the same online count so a player disconnecting mid-warp-in is
        // seen immediately rather than one removeDisconnectedFarmers pass later.
        if (OnlineFarmers.CountOthers() == 0)
        {
            return;
        }

        // HostGuard addition: if the warp in never completed (OnWarp did not fire because another
        // warp replaced it), release the latch after a while so the host can try again.
        // Not while the host waits in its own entrance dialog (lead entry): that warp is still under way.
        if (_warpingToFestival && Game1.CurrentEvent?.isFestival != true && _warpStartedAt.HasValue
            && (DateTime.UtcNow - _warpStartedAt.Value).TotalSeconds > WarpLatchTimeoutSeconds
            && !HostWaitingAtGate())
        {
            _monitor.Log("Festival warp did not complete, retrying", LogLevel.Warn);
            _warpingToFestival = false;
            _warpStartedAt = null;
        }

        // HostGuard addition (Festival.WarpLeadMinutes): the host went in on its own and still waits
        // at the entrance. Leave the waiting dialog when the festival policy changed to "skip"
        // (admin override or safe mode) while it waited, or when the festival has closed (nobody
        // can join any more) instead of sitting in it for the rest of the day.
        if (_leadEntry && HostWaitingAtGate())
        {
            if (FestivalPolicy?.Invoke() == "skip")
            {
                LeaveGateForSkip();
            }
            else
            {
                LeaveGateAfterClose();
            }
            return;
        }

        if (Game1.CurrentEvent?.isFestival == true || _warpingToFestival)
        {
            return;
        }

        // HostGuard addition: festival policy "skip" (admin override or safe mode). The host
        // stays out; HostGuard.Core has already told the players why.
        if (Game1.whereIsTodaysFest != null && FestivalPolicy?.Invoke() == "skip")
        {
            if (!_skipLogged)
            {
                _skipLogged = true;
                _monitor.Log("[HostGuard] 节日策略是 skip（管理员设置或安全模式），房主先不进节日；策略改回 attend 后，节日还开着时照常进场", LogLevel.Info);
            }
            return;
        }

        // HostGuard addition (spec §7.7 item 2, Festival.WarpLeadMinutes > 0): go in on its own as
        // soon as the festival opens while players are online, instead of waiting for all of them.
        if (Game1.whereIsTodaysFest != null && LeadMinutes > 0 && LeadEntrySupported && TryLeadEntry())
        {
            return;
        }

        if (Game1.whereIsTodaysFest != null && CheckOthersReady("festivalStart"))
        {
            _monitor.Log(
                "Other players ready for festival, warping host to festival location",
                LogLevel.Info
            );
            WarpIntoFestival();
        }
    }

    /// <summary>
    /// The batch-1 entry: mark the host ready for "festivalStart" and warp it to the festival
    /// location (the game opens its own waiting dialog until every player is ready, then warps in).
    /// </summary>
    private void WarpIntoFestival()
    {
        _warpingToFestival = true;
        _warpStartedAt = DateTime.UtcNow;
        if (Game1.netWorldState?.Value?.IsPaused == true || Game1.paused)
        {
            HoldUnpaused?.Invoke(15);
        }

        // Mark host as ready so players' ReadyCheckDialog completes
        Game1.netReady.SetLocalReady("festivalStart", true);

        var locationRequest = Game1.getLocationRequest(Game1.whereIsTodaysFest);
        locationRequest.OnWarp += delegate
        {
            _warpingToFestival = false;
            BeginActiveFestival();
        };

        int x = -1;
        int y = -1;
        Utility.getDefaultWarpLocation(Game1.whereIsTodaysFest, ref x, ref y);
        Game1.warpFarmer(locationRequest, x, y, 2);
    }

    /// <summary>
    /// HostGuard addition: today's festival window from the game's festival data
    /// (<c>Data/Festivals/&lt;season&gt;&lt;day&gt;</c>, key <c>conditions</c>, e.g. "Town/900 1400";
    /// format as described in JunimoServer's docs and tests). Read once per day; null when it
    /// cannot be read (lead entry is then not used and the batch-1 rule applies).
    /// </summary>
    private FestivalWindow TodayWindow()
    {
        var id = TodayFestivalId();
        if (_windowDay == id)
        {
            return _window;
        }
        _windowDay = id;
        _window = null;
        try
        {
            var data = _helper.GameContent.Load<Dictionary<string, string>>("Data/Festivals/" + id);
            if (data != null && data.TryGetValue("conditions", out var conditions))
            {
                _window = FestivalPlan.ParseConditions(conditions);
            }
            if (_window == null)
            {
                _monitor.Log($"[HostGuard] 读不懂节日 {id} 的时间（conditions），Festival.WarpLeadMinutes 今天不起作用，房主照旧等玩家都到了再进场", LogLevel.Warn);
            }
        }
        catch (Exception ex)
        {
            _monitor.Log($"[HostGuard] 读不到节日 {id} 的数据（{ex.GetType().Name}），Festival.WarpLeadMinutes 今天不起作用，房主照旧等玩家都到了再进场", LogLevel.Warn);
        }
        return _window;
    }

    /// <summary>Festival.WarpLeadMinutes; 0 when the group is missing (config not normalized because HostGuard.Core did not start).</summary>
    private int LeadMinutes => Config.Festival?.WarpLeadMinutes ?? 0;

    /// <summary>Lead entry (Festival.WarpLeadMinutes). Returns true when the host started going in.</summary>
    private bool TryLeadEntry()
    {
        if (_gateCancelled)
        {
            return false; // left the entrance after closing time once today; do not go back
        }
        var window = TodayWindow();
        var decision = FestivalPlan.DecideEntry(
            LeadMinutes,
            Game1.timeOfDay,
            window,
            OnlineFarmers.CountOthers(),
            FestivalPolicy?.Invoke() ?? PolicyValues.Attend,
            Game1.CurrentEvent?.isFestival == true || _warpingToFestival
        );
        if (decision != _lastLeadDecision)
        {
            _lastLeadDecision = decision;
            if (decision == FestivalEntryDecision.WaitForOpen)
            {
                _monitor.Log(
                    $"[HostGuard] 节日 {TodayFestivalId()} 快开始了（Festival.WarpLeadMinutes={LeadMinutes}），"
                        + $"但游戏不让人在开放时间 {window?.Open} 之前进场，房主到时再进",
                    LogLevel.Info
                );
            }
        }
        if (decision != FestivalEntryDecision.Enter)
        {
            return false;
        }
        if (Game1.activeClickableMenu != null || Game1.CurrentEvent != null || Game1.currentMinigame != null)
        {
            return false; // never replace a menu or leave an event; try again next tick
        }
        _monitor.Log(
            $"[HostGuard] 节日 {TodayFestivalId()} 已开放（{window}），有玩家在线，房主先进场等玩家（Festival.WarpLeadMinutes）",
            LogLevel.Info
        );
        _leadEntry = true;
        WarpIntoFestival();
        return true;
    }

    /// <summary>The host's own "waiting for the other players" dialog for the festival entrance is up.</summary>
    private bool HostWaitingAtGate()
    {
        if (Game1.activeClickableMenu is not ReadyCheckDialog dialog || Game1.CurrentEvent?.isFestival == true)
        {
            return false;
        }
        var name = _helper.Reflection.GetField<string>(dialog, "checkName", required: false)?.GetValue();
        return name == ReadyCheckNames.FestivalStart;
    }

    /// <summary>
    /// Lead entry only: the festival closed while the host still waits at the entrance. Take back
    /// the host's ready and close the waiting dialog (unverified in the game: if the dialog does not
    /// close, HostGuard.Core's festival backstop and the admin notice still apply).
    /// </summary>
    private void LeaveGateAfterClose()
    {
        var window = TodayWindow();
        if (window == null || Game1.timeOfDay <= window.Close)
        {
            return;
        }
        _monitor.Log($"[HostGuard] 节日 {TodayFestivalId()} 已过关闭时间 {window.Close}，还有玩家没到，房主离开入口", LogLevel.Info);
        _gateCancelled = true;
        LeaveGate("festival_closed");
    }

    /// <summary>
    /// Lead entry only: the festival policy became "skip" while the host waited at the entrance.
    /// Same steps as <see cref="LeaveGateAfterClose"/> (same caveat). The host may go in again
    /// today if the policy goes back to "attend" (so <c>_gateCancelled</c> is not set).
    /// </summary>
    private void LeaveGateForSkip()
    {
        _monitor.Log($"[HostGuard] 节日策略改成了 skip（管理员设置或安全模式），房主离开节日 {TodayFestivalId()} 的入口，先不进节日；策略改回 attend 后，节日还开着时还可能再进场", LogLevel.Info);
        _skipLogged = true;
        LeaveGate("policy_skip");
    }

    /// <summary>Take back the host's ready for the festival entrance and close its waiting dialog.</summary>
    private void LeaveGate(string reason)
    {
        _leadEntry = false;
        _warpingToFestival = false;
        _warpStartedAt = null;
        Game1.netReady.SetLocalReady("festivalStart", false);
        Game1.exitActiveMenu();
        try
        {
            LogEvent?.Invoke("info", "autopilot_action", new Dictionary<string, object>
            {
                ["result"] = "ok",
                ["reason"] = reason,
                ["festivalId"] = TodayFestivalId(),
            }, "festival_leave_gate");
        }
        catch
        {
            // logging must never break festivals
        }
    }

    /// <summary>
    /// HostGuard addition (spec §7.7 item 4): once per festival, after entering and before the
    /// main event, put the host on Festival.ParkTile (or the festival's own entry in
    /// ParkTileByFestival). Same position change as JunimoServer's SleepHostNow uses for the bed
    /// spot (<c>Game1.player.position.Set</c> + <c>Halt</c>). Skipped while a menu, dialogue or
    /// minigame is up; once the main event has started it is not done any more.
    /// </summary>
    private void ParkHostOnce()
    {
        if (_parkDone)
        {
            return;
        }
        var tile = FestivalPlan.ParkTileFor(Config.Festival, TodayFestivalId());
        if (tile == null || _started)
        {
            _parkDone = true;
            return;
        }
        if (_enteredAt == null || ElapsedSeconds(_enteredAt) < ParkDelaySeconds)
        {
            return;
        }
        if (Game1.activeClickableMenu != null || Game1.dialogueUp || Game1.currentMinigame != null)
        {
            return; // try again next second
        }
        _parkDone = true;
        Game1.player.position.Set(new Vector2(tile.X * 64f, tile.Y * 64f));
        Game1.player.Halt();
        _monitor.Log($"[HostGuard] 房主在节日 {TodayFestivalId()} 里站到 ({tile.X}, {tile.Y})（Festival.ParkTile）", LogLevel.Info);
        try
        {
            LogEvent?.Invoke("info", "autopilot_action", new Dictionary<string, object>
            {
                ["result"] = "ok",
                ["festivalId"] = TodayFestivalId(),
                ["tileX"] = tile.X,
                ["tileY"] = tile.Y,
            }, "festival_park");
        }
        catch
        {
            // logging must never break festivals
        }
    }

    /// <summary>
    /// Mark today's festival active and reset its main-event countdown state.
    /// Called once the host finishes warping into the festival.
    /// </summary>
    private void BeginActiveFestival()
    {
        // Clear the end/timeout latches too, not just countdown state. Normally
        // UpdateFestivalStatus's reset-cutoff path clears them when the prior festival's day
        // ends, but a date jump (/test/set_date) lands at 06:00 — below any ResetCutoff — so a
        // prior festival's _startedFestivalEnd can survive into the next one and make
        // HandleFestivalLeave early-return, stranding it on the wall-clock timeout. Resetting
        // here makes each festival start clean regardless of how the day changed.
        ResetFestivalState();
        _activeFestival = _festivals.FirstOrDefault(spec => spec.IsToday());
        _leadEntry = false;
        _parkDone = false;
        _enteredAt = DateTime.UtcNow;
        _runStartTime = null;
        _announced = false;
        _started = false;
        _eventCommandUsed = false;
        Log("festival_start", new Dictionary<string, object>
        {
            ["festivalId"] = TodayFestivalId(),
            ["location"] = Game1.whereIsTodaysFest,
            ["hasMainEvent"] = _activeFestival?.HasMainEvent,
        });
    }

    /// <summary>
    /// Get the festival host NPC for the current event.
    /// </summary>
    private NPC GetFestivalHost()
    {
        if (Game1.CurrentEvent == null)
        {
            return null;
        }
        return _helper.Reflection.GetField<NPC>(Game1.CurrentEvent, "festivalHost").GetValue();
    }

    /// <summary>
    /// Check if other players (excluding host) are ready for a given ready check.
    /// Same logic as DedicatedServer.CheckOthersReady.
    /// </summary>
    private bool CheckOthersReady(string readyCheck)
    {
        int numberReady = Game1.netReady.GetNumberReady(readyCheck);
        if (numberReady <= 0)
        {
            return false;
        }

        // If not fully ready, check if everyone except host is ready
        if (!Game1.netReady.IsReady(readyCheck))
        {
            return numberReady >= Game1.netReady.GetNumberRequired(readyCheck) - 1;
        }

        return false;
    }

    /// <summary>
    /// Called once per second. Drives the active festival's main-event countdown
    /// (or, for leave-only festivals, just the timeout backstop).
    /// </summary>
    public void HandleFestivalEvents()
    {
        if (Game1.CurrentEvent?.isFestival != true)
        {
            return;
        }

        // Self-healing: if the host entered a festival without our OnWarp callback running
        // (e.g. manual VNC entry or lead-entry dialog transition), adopt today's festival so
        // countdown, main event, and timeout backstop still run.
        if (_activeFestival == null && !_startedFestivalEnd)
        {
            if (_festivals.Any(f => f.IsToday()))
            {
                _monitor.Log($"[HostGuard] 检测到房主已在节日 {TodayFestivalId()} 中，自动接管节日倒计时与超时兜底", LogLevel.Info);
                BeginActiveFestival();
            }
        }

        if (_activeFestival == null)
        {
            return;
        }

        ParkHostOnce();

        if (_activeFestival.HasMainEvent && MainEventSupported)
        {
            RunMainEventCountdown(_activeFestival);
        }
        else
        {
            RunLeaveOnly(_activeFestival);
        }
    }

    /// <summary>
    /// Announce a countdown, then start the host-triggered main event when it elapses.
    /// </summary>
    private void RunMainEventCountdown(FestivalSpec spec)
    {
        // From JunimoServer's StartEventCommand: !event moves the countdown start back so the
        // main event starts now.
        if (_eventCommandUsed)
        {
            _eventCommandUsed = false;
            _runStartTime = DateTime.UtcNow.AddSeconds(-spec.CountdownSeconds());
            if (!_announced)
            {
                _announced = true;
                try
                {
                    spec.OnAnnounce?.Invoke();
                }
                catch (Exception ex)
                {
                    _monitor.Log($"[HostGuard] 节日公告附加操作失败（{TodayFestivalId()}）：{ex.Message}", LogLevel.Warn);
                }
            }
        }

        if (!_runStartTime.HasValue)
        {
            _runStartTime = DateTime.UtcNow;
        }

        double elapsed = ElapsedSeconds(_runStartTime);
        double countdownSeconds = spec.CountdownSeconds();

        if (spec.TimeoutStart == TimeoutStart.OnEntry)
        {
            RunFestivalTimeout(spec);
        }

        if (!_announced)
        {
            _announced = true;
            float countdownMinutes = spec.CountdownSeconds() / 60f;
            Chat.SendPublic(string.Format(spec.AnnounceText, countdownMinutes));
            try
            {
                spec.OnAnnounce?.Invoke();
            }
            catch (Exception ex)
            {
                _monitor.Log($"[HostGuard] 节日公告附加操作失败（{TodayFestivalId()}）：{ex.Message}", LogLevel.Warn);
            }
        }

        if (elapsed >= countdownSeconds)
        {
            // Kick off the main event first, then start its timeout — the ordering here is what
            // guarantees the event is triggered before the backstop begins.
            if (!_started)
            {
                _started = true;
                try
                {
                    var festivalHost = GetFestivalHost();
                    if (festivalHost != null)
                    {
                        Game1.CurrentEvent.answerDialogueQuestion(festivalHost, "yes");
                    }
                }
                catch (Exception ex)
                {
                    _monitor.Log($"[HostGuard] 启动节日主活动失败（{TodayFestivalId()}）：{ex.Message}", LogLevel.Warn);
                }
            }

            if (spec.TimeoutStart == TimeoutStart.AfterMainEvent)
            {
                RunFestivalTimeout(spec);
            }
        }
    }

    /// <summary>
    /// Festivals with no host-triggered main event. Like the game's DedicatedServer,
    /// the host only leaves once other players are ready (handled in
    /// <see cref="HandleFestivalLeave"/>); here we just run the wall-clock backstop
    /// so an empty or AFK festival still ends.
    /// </summary>
    private void RunLeaveOnly(FestivalSpec spec)
    {
        RunFestivalTimeout(spec);
    }

    /// <summary>
    /// Wall-clock backstop: warn at <see cref="ModConfig.FestivalExitWarningSeconds"/>
    /// before the timeout, then end the festival and warp everyone home so a stalled
    /// festival can't hang.
    /// </summary>
    private void RunFestivalTimeout(FestivalSpec spec)
    {
        if (!_timeoutStartTime.HasValue)
        {
            _timeoutStartTime = DateTime.UtcNow;
        }

        double resetElapsed = ElapsedSeconds(_timeoutStartTime);
        double timeoutSeconds = spec.TimeoutSeconds();

        if (!_timeoutWarned && resetElapsed >= timeoutSeconds - Config.FestivalExitWarningSeconds)
        {
            Chat.SendPublic(
                string.Format(_messages.FestivalExitWarning, Config.FestivalExitWarningSeconds / 60f)
            );
            _timeoutWarned = true;
        }

        // MayForceEnd so this and HandleFestivalLeave's no-players path don't both fire on the
        // same tick; a graceful end that has not taken effect after the grace period no longer
        // blocks it (this is only called while the festival is still running).
        if (resetElapsed >= timeoutSeconds && MayForceEnd())
        {
            EndFestival(
                "Festival timeout reached, ending festival and sending players home",
                force: true,
                why: "timeout"
            );
        }
    }

    /// <summary>
    /// Called every tick. Ends the festival like the game's DedicatedServer: once no online
    /// players remain, or once the remaining players are ready to leave. Both paths go through
    /// <c>TryStartEndFestivalDialogue</c> (the host's own festivalEnd ready then satisfies the
    /// check, since NumberRequired excludes disconnecting players) — matching DedicatedServer.cs:306.
    /// </summary>
    public void HandleFestivalLeave()
    {
        if (Game1.CurrentEvent?.isFestival != true || _forcedEnd)
        {
            return;
        }
        if (_startedFestivalEnd)
        {
            // HostGuard addition: a graceful end was tried and the festival is still running.
            // With nobody left after the grace period, force it (nobody is thrown out); with
            // players still there, the wall-clock timeout decides (RunFestivalTimeout).
            if (GracefulEndStale() && OnlineFarmers.CountOthers() == 0)
            {
                EndFestival(
                    "Festival still running after a graceful end and no players remain, forcing the end",
                    force: true,
                    why: "no_players_forced"
                );
            }
            return;
        }

        // TryStartEndFestivalDialogue (both graceful ends) no-ops while a host menu is open, but
        // EndFestival latches _startedFestivalEnd unconditionally — so ending here while the grange
        // results box is open would strand the festival. Gate on no menu; HandleDialogueBox clears
        // that box on its next one-second pass. The wall-clock backstop force-ends regardless of any menu.
        var noHostMenu = Game1.activeClickableMenu is null;

        // No online players left at the festival: end it so the host isn't stranded. Mirrors
        // DedicatedServer.Tick's onlineIds.Count == 0 branch (DedicatedServer.cs:294-308), which
        // ends via TryStartEndFestivalDialogue (force: false) — with no one else online the host's
        // own festivalEnd ready satisfies the check and the festival ends gracefully. Counts
        // online non-disconnecting players, NOT otherFarmers.Count (see OnlineFarmers).
        if (OnlineFarmers.CountOthers() == 0 && noHostMenu)
        {
            EndFestival(
                "No players remaining at festival, ending and sending host home",
                force: false,
                why: "no_players"
            );
            return;
        }

        if ((DateTime.UtcNow - _lastLeaveLogTime).TotalSeconds >= 1.0)
        {
            _lastLeaveLogTime = DateTime.UtcNow;
            var endReady = Game1.netReady.GetNumberReady("festivalEnd");
            var endRequired = Game1.netReady.GetNumberRequired("festivalEnd");
            _monitor.Log(
                $"[FestivalLeave] online={OnlineFarmers.CountOthers()}, ready={endReady}/{endRequired}, CheckOthersReady={CheckOthersReady("festivalEnd")}",
                LogLevel.Trace
            );
        }

        if (CheckOthersReady("festivalEnd") && noHostMenu)
        {
            EndFestival(
                "Other players ready to leave festival, triggering end dialogue",
                force: false,
                why: "players_ready"
            );
        }
    }

    /// <summary>
    /// End the active festival. <paramref name="force"/> = true calls <c>forceEndFestival</c>
    /// (ends immediately, warps everyone home, no dialog) for the wall-clock timeout backstop,
    /// where players may still be online but stalled. false uses <c>TryStartEndFestivalDialogue</c>
    /// (the ReadyCheckDialog flow) for the graceful paths — players ready to leave, or no online
    /// players remaining — matching the game's DedicatedServer. The <c>?.</c> guards against
    /// <c>CurrentEvent</c> clearing before this runs.
    /// </summary>
    private void EndFestival(string reason, bool force, string why)
    {
        _monitor.Log(reason, LogLevel.Info);
        Log("festival_end", new Dictionary<string, object>
        {
            ["festivalId"] = TodayFestivalId(),
            ["reason"] = why,
            ["force"] = force,
        });
        _startedFestivalEnd = true;
        if (force || OnlineFarmers.CountOthers() == 0)
        {
            // Keep the world unpaused long enough for the festival exit warp/fade to finish even
            // when Always On Server tries to pause because the last player disconnected.
            HoldUnpaused?.Invoke(20);
        }
        if (force)
        {
            _forcedEnd = true;
            try
            {
                Game1.CurrentEvent?.forceEndFestival(Game1.player);
            }
            catch (Exception ex)
            {
                _monitor.Log($"[HostGuard] 强制结束节日失败（{TodayFestivalId()}）：{ex.Message}", LogLevel.Warn);
            }
        }
        else
        {
            _gracefulEndAt = DateTime.UtcNow;
            try
            {
                Game1.CurrentEvent?.TryStartEndFestivalDialogue(Game1.player);
            }
            catch (Exception ex)
            {
                _monitor.Log($"[HostGuard] 触发节日离场对话失败（{TodayFestivalId()}）：{ex.Message}", LogLevel.Warn);
            }
        }
    }
}
