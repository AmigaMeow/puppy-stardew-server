// Copyright (c) 2026 Puppy Stardew Server Contributors. MIT License.
using System;
using System.Collections.Generic;
using System.Linq;
using System.Text.Json;
using HostGuard.Core;

namespace HostGuard.Core.Tests;

/// <summary>
/// Spec §7.7 / §14.1 (festival.warpLeadMinutes, festival.parkTile) and §13 "兼容自检"
/// (watchdog-only mode).
/// </summary>
public static class FestivalAndSelfCheckTests
{
    private static readonly FestivalWindow Egg = new FestivalWindow("Town", 900, 1400);

    // ------------------------------------------------------------------ festival window

    [Test]
    public static void ParseFestivalConditions()
    {
        var w = FestivalPlan.ParseConditions("Town/900 1400")!;
        Check.Equal("Town", w.Location, "location");
        Check.Equal(900, w.Open, "open");
        Check.Equal(1400, w.Close, "close");
        var late = FestivalPlan.ParseConditions("Town/2200 2350")!;
        Check.Equal(2350, late.Close, "Spirit's Eve closes at 23:50");
        Check.Equal(1500, FestivalPlan.ParseConditions(" Town / 900  1500 extra")!.Close, "extra spaces and trailing parts are fine");
        foreach (var bad in new[] { null, "", "   ", "Town", "/900 1400", "Town/900", "Town/abc 1400", "Town/1400 900",
                     "Town/900 900", "Town/960 1400", "Town/-100 1400", "Town/900 2700", "Town/+900 1400" })
        {
            Check.Equal(null, FestivalPlan.ParseConditions(bad), "rejected: " + (bad ?? "null"));
        }
    }

    [Test]
    public static void ClockArithmetic()
    {
        Check.Equal(850, FestivalPlan.AddMinutes(900, -10), "10 minutes before 9:00");
        Check.Equal(2340, FestivalPlan.AddMinutes(2350, -10), "minutes only");
        Check.Equal(800, FestivalPlan.AddMinutes(900, -60), "one hour");
        Check.Equal(600, FestivalPlan.AddMinutes(900, -600), "never before 6:00");
        Check.Equal(1010, FestivalPlan.AddMinutes(950, 20), "forward across the hour");
        Check.Equal(850, FestivalPlan.LeadStart(Egg, 10), "lead start");
        Check.Equal(900, FestivalPlan.LeadStart(Egg, -5), "negative lead counts as 0");
    }

    [Test]
    public static void LeadEntryDecisions()
    {
        FestivalEntryDecision D(int lead, int? time, FestivalWindow? w = null, int? others = 2, string? policy = "attend", bool inFest = false) =>
            FestivalPlan.DecideEntry(lead, time, w ?? Egg, others, policy, inFest);

        Check.Equal(FestivalEntryDecision.Default, D(0, 900), "lead 0: batch-1 rule");
        Check.Equal(FestivalEntryDecision.Default, FestivalPlan.DecideEntry(10, 900, null, 2, "attend", false), "no window: batch-1 rule");
        Check.Equal(FestivalEntryDecision.Default, D(10, null), "no clock: batch-1 rule");
        Check.Equal(FestivalEntryDecision.Skip, D(10, 900, policy: "skip"), "policy skip");
        Check.Equal(FestivalEntryDecision.AlreadyIn, D(10, 900, inFest: true), "already in or warping");
        Check.Equal(FestivalEntryDecision.NobodyOnline, D(10, 900, others: 0), "nobody online: do nothing");
        Check.Equal(FestivalEntryDecision.NobodyOnline, D(10, 900, others: null), "unknown player list counts as nobody");
        Check.Equal(FestivalEntryDecision.TooEarly, D(10, 840), "before the lead time");
        Check.Equal(FestivalEntryDecision.WaitForOpen, D(10, 850), "lead time reached, festival not open yet");
        Check.Equal(FestivalEntryDecision.WaitForOpen, D(10, 850 + 0, Egg), "still waiting at 8:50");
        Check.Equal(FestivalEntryDecision.Enter, D(10, 900), "open: go in");
        Check.Equal(FestivalEntryDecision.Enter, D(10, 1400), "the game lets players in through the closing time");
        Check.Equal(FestivalEntryDecision.Closed, D(10, 1410), "after closing");
        Check.Equal(FestivalEntryDecision.Enter, D(600, 900), "a long lead still waits for the opening time");
        Check.Equal(FestivalEntryDecision.WaitForOpen, D(600, 600), "a long lead is clamped to 6:00");
    }

    // ------------------------------------------------------------------ park tile

    [Test]
    public static void ParkTileSelection()
    {
        Check.Equal(null, FestivalPlan.ParkTileFor(null, "spring13"), "no config");
        var c = new FestivalConfig();
        Check.Equal(null, FestivalPlan.ParkTileFor(c, "spring13"), "default: do not move the host");
        c.ParkTile = new FestivalTile { X = 5, Y = 6 };
        var t = FestivalPlan.ParkTileFor(c, "spring13")!;
        Check.Equal((5, 6), (t.X, t.Y), "global tile");
        c.ParkTileByFestival = new Dictionary<string, FestivalTile> { ["fall16"] = new FestivalTile { X = 30, Y = 40 } };
        t = FestivalPlan.ParkTileFor(c, "FALL16 ")!;
        Check.Equal((30, 40), (t.X, t.Y), "per-festival entry wins (id case and spaces ignored)");
        t = FestivalPlan.ParkTileFor(c, "spring13")!;
        Check.Equal((5, 6), (t.X, t.Y), "other festivals use the global tile");
        Check.Equal(5, FestivalPlan.ParkTileFor(c, null)!.X, "unknown id: global tile");
        c.ParkTile = null;
        Check.Equal(null, FestivalPlan.ParkTileFor(c, "spring13"), "only the listed festival moves the host");
        c.ParkTileByFestival["winter8"] = new FestivalTile { X = -1, Y = 3 };
        Check.Equal(null, FestivalPlan.ParkTileFor(c, "winter8"), "an invalid tile is never used");
    }

    [Test]
    public static void FestivalIds()
    {
        foreach (var ok in new[] { "spring13", "spring24", "summer11", "summer28", "fall16", "fall27", "winter8", "winter25", "spring1" })
        {
            Check.True(FestivalConfig.IsFestivalId(ok), "valid: " + ok);
        }
        foreach (var bad in new[] { null, "", "spring", "spring0", "spring08", "spring29", "Spring13", "autumn16", "spring13x", "fall-1", "winter100" })
        {
            Check.False(FestivalConfig.IsFestivalId(bad), "invalid: " + (bad ?? "null"));
        }
    }

    [Test]
    public static void FestivalConfigDefaultsAndJson()
    {
        var d = new CoreConfig();
        Check.Equal(0, d.Festival.WarpLeadMinutes, "WarpLeadMinutes off by default (batch-1 behaviour)");
        Check.Equal(null, d.Festival.ParkTile, "ParkTile not set by default");
        Check.Equal(null, d.Festival.ParkTileByFestival, "ParkTileByFestival not set by default");
        Check.Equal(0, d.Normalize().Count, "defaults need no correction");

        var json = "{\"Festival\":{\"WarpLeadMinutes\":10,\"ParkTile\":{\"X\":12,\"Y\":34},"
            + "\"ParkTileByFestival\":{\"Fall16\":{\"X\":1,\"Y\":2},\"winter8\":{\"X\":3,\"Y\":4}}}}";
        var c = JsonSerializer.Deserialize<CoreConfig>(json)!;
        Check.Equal(0, c.Normalize().Count, "valid values need no correction");
        Check.Equal(10, c.Festival.WarpLeadMinutes, "lead");
        Check.Equal((12, 34), (c.Festival.ParkTile!.X, c.Festival.ParkTile.Y), "park tile");
        Check.Seq(new[] { "fall16", "winter8" }, c.Festival.ParkTileByFestival!.Keys.OrderBy(k => k, StringComparer.Ordinal), "ids lower-cased");
        Check.Equal(1, FestivalPlan.ParkTileFor(c.Festival, "fall16")!.X, "per-festival tile");

        var empty = JsonSerializer.Deserialize<CoreConfig>("{\"Festival\":null}")!;
        Check.Equal(0, empty.Normalize().Count, "null group is replaced by defaults");
        Check.Equal(0, empty.Festival.WarpLeadMinutes, "default after null group");
    }

    [Test]
    public static void FestivalConfigNormalize()
    {
        var c = new CoreConfig();
        c.Festival.WarpLeadMinutes = -5;
        c.Festival.ParkTile = new FestivalTile { X = 10, Y = -1 };
        c.Festival.ParkTileByFestival = new Dictionary<string, FestivalTile>
        {
            ["spring13"] = new FestivalTile { X = 1, Y = 1 },
            ["Spring13"] = new FestivalTile { X = 2, Y = 2 },
            ["luau"] = new FestivalTile { X = 3, Y = 3 },
            ["fall16"] = new FestivalTile { X = 99999, Y = 1 },
            ["winter8"] = null!,
            [" WINTER25 "] = new FestivalTile { X = 7, Y = 8 },
        };
        var w = c.Normalize();
        Check.Equal(0, c.Festival.WarpLeadMinutes, "negative lead back to 0");
        Check.Equal(null, c.Festival.ParkTile, "invalid park tile dropped");
        Check.Seq(new[] { "spring13", "winter25" }, c.Festival.ParkTileByFestival!.Keys.OrderBy(k => k, StringComparer.Ordinal), "only valid entries kept");
        Check.Equal(7, c.Festival.ParkTileByFestival["winter25"].X, "trimmed and lower-cased");
        Check.True(w.Any(x => x.Contains("Festival.WarpLeadMinutes")), "warning for the lead");
        Check.True(w.Any(x => x.Contains("Festival.ParkTile=")), "warning for the park tile");
        Check.True(w.Any(x => x.Contains("luau")), "warning for a bad id");
        Check.True(w.Any(x => x.Contains("fall16")), "warning for a bad tile");
        Check.True(w.Any(x => x.Contains("winter8")), "warning for a null tile");
        Check.True(w.Any(x => x.Contains("不止一次")), "warning for a duplicate id");

        var big = new CoreConfig();
        big.Festival.WarpLeadMinutes = 100000;
        big.Normalize();
        Check.Equal(FestivalConfig.MaxWarpLeadMinutes, big.Festival.WarpLeadMinutes, "large lead clamped");
    }

    // ------------------------------------------------------------------ host waiting at the festival entrance

    private static GameSnapshot AtGate(int online)
    {
        var s = Snapshots.Active(online, dayNumber: 13);
        s.Date!.Day = 13;
        s.Location = "Town";
        s.IsFestivalDay = true;
        s.FestivalId = "spring13";
        s.MenuType = "ReadyCheckDialog";
        s.ReadyChecks = new List<ReadyCheckInfo>
        {
            new ReadyCheckInfo { Name = ReadyCheckNames.FestivalStart, ReadyCount = 1, RequiredCount = 3, HostReady = true },
        };
        return s;
    }

    [Test]
    public static void HostWaitingAtFestivalEntranceIsNotAStuckMenu()
    {
        var s = AtGate(2);
        Check.True(s.HostWaitingAtFestivalGate, "gate recognised");
        Check.Equal(HostState.IN_FESTIVAL, StateTracker.Classify(s), "waiting at the entrance is the festival, not IN_MENU");
        var other = AtGate(2);
        other.ReadyChecks![0].HostReady = false;
        Check.False(other.HostWaitingAtFestivalGate, "a check the host has not joined is not the host waiting");
        Check.Equal(HostState.IN_MENU, StateTracker.Classify(other), "then it is a menu as before");
        var inside = AtGate(2);
        inside.InFestival = true;
        Check.False(inside.HostWaitingAtFestivalGate, "inside the festival the gate is over");

        using var env = new Env();
        env.Api.Snap = AtGate(2);
        env.Tick(600);
        Check.Equal(HostState.IN_FESTIVAL, env.Engine.ReportedState, "still waiting for the players after 10 minutes");
        Check.Equal(0, env.Api.Calls.Count(c => c != "ChatSay"), "nothing pressed or closed");
        Check.Equal(0, env.Of(EventTypes.RecoveryStart).Count, "no recovery while players walk to the festival");
    }

    // ------------------------------------------------------------------ watchdog-only (spec §13)

    [Test]
    public static void SelfCheckWatchdogReason()
    {
        Check.Equal(null, SelfCheck.WatchdogReason(null, false), "nothing missing");
        Check.Equal(null, SelfCheck.WatchdogReason(new[] { "", " " }, false), "blank names ignored");
        Check.Equal(SelfCheck.ReasonMissingEssential, SelfCheck.WatchdogReason(new[] { "Game1.activeClickableMenu" }, false), "essential missing");
        Check.Equal(SelfCheck.ReasonSelfCheckFailed, SelfCheck.WatchdogReason(null, true), "self-check threw");
    }

    [Test]
    public static void EssentialReadWatchTripsOnlyOnAFullRun()
    {
        var w = new EssentialReadWatch(3);
        Check.False(w.Observe(true, new[] { "menu" }), "1");
        Check.False(w.Observe(true, new[] { "date" }), "2");
        Check.False(w.Observe(true, Array.Empty<string>()), "a clean snapshot resets the run");
        Check.False(w.Observe(false, new[] { "menu" }), "outside a world: not counted");
        Check.False(w.Observe(true, new[] { "menu" }), "1 again");
        Check.False(w.Observe(false, null), "title in between neither counts nor resets");
        Check.False(w.Observe(true, new[] { "menu", "event" }), "2 again");
        Check.True(w.Observe(true, new[] { "menu" }), "3: trips");
        Check.True(w.Tripped, "tripped");
        Check.Seq(new[] { "event", "menu" }, w.Failing, "failing reads, sorted");
        Check.False(w.Observe(true, new[] { "menu" }), "trips only once");
        Check.Equal(EssentialReadWatch.DefaultLimit, new EssentialReadWatch().Limit, "default limit");
        Check.Equal(1, new EssentialReadWatch(0).Limit, "limit at least 1");
    }

    [Test]
    public static void WatchdogOnlyFromStartNoInputOnlyL4AndL5()
    {
        using var env = new Env(c => { }, LadderTests.CloseRule, start: false);
        env.Api.DegradedList.Add("choose");
        env.Engine.SetWatchdogOnly(SelfCheck.ReasonMissingEssential, new[] { "Game1.netReady" });
        env.Engine.Start();
        Check.True(env.Engine.WatchdogOnly, "flag set");
        Check.Equal(SelfCheck.ReasonMissingEssential, env.Engine.WatchdogOnlyReason, "reason");
        var critical = env.Events.Where(e => e.Type == EventTypes.Error && Equals(e.D("watchdogOnly"), true) && e.D("reason") != null).ToList();
        Check.Equal(1, critical.Count, "one critical self_check event");
        Check.Equal(EventLevels.Critical, critical[0].E.Level, "critical level");
        Check.True(env.LogLines.Any(l => l.Level == "error" && l.Text.Contains("仅看门狗模式")), "SMAPI log says so");

        // A dialogue the autopilot would normally advance: nothing is pressed.
        var s = Snapshots.Active(1);
        s.MenuType = "DialogueBox";
        s.DialogueUp = true;
        env.Api.Snap = s;
        env.Tick(5);
        Check.Equal(0, env.Api.Calls.Count, "no autopilot input");
        using (var doc = env.StateJson())
        {
            Check.True(doc.RootElement.GetProperty("watchdogOnly").GetBoolean(), "state file watchdogOnly");
            Check.Seq(new[] { "choose", "Game1.netReady" },
                doc.RootElement.GetProperty("degraded").EnumerateArray().Select(e => e.GetString()!), "degraded lists the missing essential too");
        }

        // Stuck: straight to L4 (notice), then, after Recovery.WatchdogL4HoldMinutes (default 5),
        // L5 (restart request); no L0-L3 input.
        env.Api.Snap = Snapshots.Menu("StuckMenu");
        LadderTests.TickUntil(env, () => env.Of(EventTypes.RestartRequested).Count > 0, 700, "restart requested (after Recovery.WatchdogL4HoldMinutes at L4)");
        var levels = env.Of(EventTypes.AutopilotAction).Where(e => e.E.Action == "recovery_level").Select(e => (string)e.D("level")!).ToList();
        Check.Seq(new[] { "L4", "L5" }, levels, "only L4 and L5");
        Check.Equal(1, env.Of(EventTypes.Escalate).Count, "admin told at L4");
        Check.Equal(0, env.Api.Calls.Count(c => c != "ChatSay"), "no game input at all (the stuck-close rule was not used)");
        Check.Equal("recovery_l5", env.Of(EventTypes.RestartRequested).Single().D("reason"), "restart reason");
    }

    [Test]
    public static void WatchdogOnlyInFestivalStopsAtL4()
    {
        using var env = new Env(c => c.Thresholds.FestivalMaxSeconds = 120, LadderTests.CloseRule);
        env.Engine.SetWatchdogOnly(SelfCheck.ReasonEssentialReadsFailing, new[] { "read:menu" });
        env.Api.Snap = LadderTests.Festival(2);
        env.Tick(300);
        Check.Equal(0, env.Of(EventTypes.RestartRequested).Count, "never a restart in a festival");
        Check.True(env.Engine.RecoveryActive && env.Engine.Recovery!.Level == RecoveryLevel.L4, "waits at L4");
        Check.Equal(0, env.Api.Calls.Count(c => c != "ChatSay"), "no input");
    }

    [Test]
    public static void WatchdogOnlyAtRunTimeStopsALowLevelEpisode()
    {
        using var env = new Env(c => c.Autopilot.Enabled = false, LadderTests.CloseRule);
        env.Api.Snap = Snapshots.Menu("StuckMenu");
        LadderTests.TickUntil(env, () => env.Engine.RecoveryActive, 60, "recovery started");
        Check.True(env.Engine.Recovery!.Level < RecoveryLevel.L4, "low level");
        env.Events.Clear();
        env.Engine.SetWatchdogOnly(SelfCheck.ReasonEssentialReadsFailing, new[] { "read:menu", "read:event" });
        Check.False(env.Engine.RecoveryActive, "the L0-L3 episode is stopped");
        Check.Equal(1, env.Events.Count(e => e.Type == EventTypes.Error && Equals(e.D("watchdogOnly"), true)), "reported at once (engine already started)");
        env.Engine.SetWatchdogOnly("other", new[] { "read:date" });
        Check.Equal(SelfCheck.ReasonEssentialReadsFailing, env.Engine.WatchdogOnlyReason, "first reason wins");
        Check.Equal(1, env.Events.Count(e => e.Type == EventTypes.Error && Equals(e.D("watchdogOnly"), true)), "reported once");
        env.Api.Calls.Clear();
        LadderTests.TickUntil(env, () => env.Of(EventTypes.RestartRequested).Count > 0, 700, "restart requested (after Recovery.WatchdogL4HoldMinutes at L4)");
        Check.Equal(0, env.Api.Calls.Count(c => c != "ChatSay"), "no input after the switch");
        using var doc = env.StateJson();
        var degraded = doc.RootElement.GetProperty("degraded").EnumerateArray().Select(e => e.GetString()).ToList();
        Check.True(degraded.Contains("read:menu") && degraded.Contains("read:date"), "run-time names in degraded");
    }

    [Test]
    public static void WatchdogOnlyRefusesDrivingCommands()
    {
        using var env = new Env(c => { c.Chat.Admins = new[] { "1001" }; c.Chat.EventCommand = true; c.Chat.CommandRateLimitPerMinute = 20; });
        env.Engine.SetWatchdogOnly(SelfCheck.ReasonMissingEssential, new[] { "Game1.player" });
        var s = LadderTests.Festival(1);
        env.Api.Snap = s;
        env.Tick();
        var names = new Dictionary<string, string>
        {
            ["ready_host"] = env.SendCommand("a", "ready_host", "{}", "1-a.json"),
            ["warp_host_bed"] = env.SendCommand("b", "warp_host_bed", "{}", "2-b.json"),
            ["start_festival_event"] = env.SendCommand("c", "start_festival_event", "{}", "3-c.json"),
            ["force_level_L2"] = env.SendCommand("d", "force_level", "{\"level\":\"L2\"}", "4-d.json"),
        };
        env.Tick();
        foreach (var kv in names)
        {
            var r = env.Result(kv.Value);
            Check.False(r.GetProperty("accepted").GetBoolean(), kv.Key + " refused");
            Check.Equal("watchdog_only", r.GetProperty("error").GetString(), kv.Key + " error");
        }
        env.Clock.Advance(6); // one command of a type per 5 s
        var say = env.SendCommand("e", "chat_say", "{\"text\":\"hi\"}", "5-e.json");
        var l4 = env.SendCommand("f", "force_level", "{\"level\":\"L4\"}", "6-f.json");
        env.Tick();
        Check.True(env.Result(say).GetProperty("accepted").GetBoolean(), "chat_say still works (used before a restart)");
        Check.True(env.Result(l4).GetProperty("accepted").GetBoolean(), "force_level L4 still works: " + env.Result(l4));
        Check.Equal(0, env.Api.Calls.Count(c => c != "ChatSay"), "no game input");

        env.Engine.OnChatMessage(1001, "P1", "!event");
        env.Engine.OnChatMessage(1001, "P1", "!unstick");
        Check.False(env.Api.Calls.Contains("StartFestivalEvent"), "!event does not start the main event");
        Check.True(env.Api.Said.Last().Contains("自动恢复已关闭"), "!unstick answers that automatic recovery is off: " + env.Api.Said.Last());
        Check.Equal("watchdog_only", env.Of(EventTypes.ChatCommand).Last().D("result"), "logged as watchdog_only");
        Check.Equal(0, env.Api.Calls.Count(c => c != "ChatSay"), "chat commands send no input");
    }

    [Test]
    public static void NormalModeIsNotWatchdogOnly()
    {
        using var env = new Env();
        env.Tick();
        Check.False(env.Engine.WatchdogOnly, "off by default");
        using var doc = env.StateJson();
        Check.Equal(JsonValueKind.False, doc.RootElement.GetProperty("watchdogOnly").ValueKind, "state file false");
    }
}
