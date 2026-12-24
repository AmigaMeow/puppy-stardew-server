// Copyright (c) 2026 Puppy Stardew Server Contributors. MIT License.
using System;
using System.Collections.Generic;
using System.Linq;
using HostGuard.Core;

namespace HostGuard.Core.Tests;

/// <summary>
/// Review round 4: watchdog-only mode holds at L4 before a restart, the wait for a restart
/// that never comes is bounded, one game process never asks twice when the date is unknown,
/// and the dedicated watchdog_only event.
/// </summary>
public static class ReviewRound4Tests
{
    private static List<string> Levels(Env env) =>
        env.Of(EventTypes.AutopilotAction).Where(e => e.E.Action == "recovery_level").Select(e => (string)e.D("level")!).ToList();

    private static DateTime L4At(Env env) => env.Of(EventTypes.Escalate).First(e => (string?)e.D("level") == "L4").At;

    // ------------------------------------------------------------------ finding 1

    [Test]
    public static void WatchdogOnlyWaitsAtL4BeforeRestart()
    {
        using var env = new Env(c => { }, LadderTests.CloseRule);
        env.Engine.SetWatchdogOnly(SelfCheck.ReasonEssentialReadsFailing, new[] { "read:menu" });
        env.Api.Snap = Snapshots.Menu("StuckMenu", 2); // players online
        LadderTests.TickUntil(env, () => env.Of(EventTypes.Escalate).Count > 0, 200, "L4");
        var l4 = L4At(env);
        var esc = env.Of(EventTypes.Escalate).Single();
        Check.Equal(true, esc.D("restartAllowed"), "restart allowed later");
        Check.Equal(5.0, esc.D("restartAfterMinutes"), "escalate says when the restart comes");

        // 4.5 minutes later: still at L4, no restart asked for.
        while (env.Clock.UtcNow < l4.AddMinutes(4.5))
        {
            env.Tick();
        }
        Check.Equal(0, env.Of(EventTypes.RestartRequested).Count, "no restart before the hold ends");
        Check.True(env.Engine.RecoveryActive && env.Engine.Recovery!.Level == RecoveryLevel.L4, "waits at L4");

        LadderTests.TickUntil(env, () => env.Of(EventTypes.RestartRequested).Count > 0, 60, "restart after the hold");
        var at = env.Of(EventTypes.RestartRequested).Single().At;
        Check.True(at >= l4.AddMinutes(5) && at <= l4.AddMinutes(5).AddSeconds(5), "restart about 5 minutes after L4: " + (at - l4));
        Check.Seq(new[] { "L4", "L5" }, Levels(env), "only L4 and L5");
        Check.Equal(0, env.Api.Calls.Count(c => c != "ChatSay"), "no game input");
    }

    [Test]
    public static void WatchdogL4HoldEndsWithoutRestartWhenTheSituationChanges()
    {
        using var env = new Env(c => { }, LadderTests.CloseRule);
        env.Engine.SetWatchdogOnly(SelfCheck.ReasonMissingEssential, new[] { "Game1.player" });
        env.Api.Snap = Snapshots.Menu("StuckMenu", 2);
        LadderTests.TickUntil(env, () => env.Of(EventTypes.Escalate).Count > 0, 200, "L4");
        env.Tick(60);
        env.Api.Snap = Snapshots.Active(2); // the admin closed the menu
        env.Tick(10);
        Check.False(env.Engine.RecoveryActive, "episode ended");
        Check.Equal(0, env.Of(EventTypes.RestartRequested).Count, "no restart");
        var outcome = (string?)env.Of(EventTypes.RecoveryEnd).Single().D("outcome");
        Check.True(outcome == "situation_changed" || outcome == "recovered", "ended by the change: " + outcome);
    }

    [Test]
    public static void WatchdogL4HoldZeroRestartsAtOnce()
    {
        using var env = new Env(c => c.Recovery.WatchdogL4HoldMinutes = 0, LadderTests.CloseRule);
        env.Engine.SetWatchdogOnly(SelfCheck.ReasonMissingEssential, new[] { "Game1.player" });
        env.Api.Snap = Snapshots.Menu("StuckMenu");
        LadderTests.TickUntil(env, () => env.Of(EventTypes.RestartRequested).Count > 0, 200, "restart");
        Check.True(env.Of(EventTypes.RestartRequested).Single().At - L4At(env) <= TimeSpan.FromSeconds(2), "next tick after L4");
        Check.Equal(null, env.Of(EventTypes.Escalate).Single().D("restartAfterMinutes"), "no hold announced");
    }

    [Test]
    public static void WatchdogL4HoldDoesNotDelayAnAdminsForceL5()
    {
        using var env = new Env(c => { }, LadderTests.CloseRule);
        env.Engine.SetWatchdogOnly(SelfCheck.ReasonMissingEssential, new[] { "Game1.player" });
        env.Api.Snap = Snapshots.Menu("StuckMenu");
        LadderTests.TickUntil(env, () => env.Of(EventTypes.Escalate).Count > 0, 200, "L4");
        env.Tick(5);
        var name = env.SendCommand("f1", "force_level", "{\"level\":\"L5\"}");
        env.Tick();
        Check.True(env.Result(name).GetProperty("accepted").GetBoolean(), "accepted");
        Check.Equal(1, env.Of(EventTypes.RestartRequested).Count, "restart asked for at once");
    }

    [Test]
    public static void WatchdogL4HoldAppliesToAnL4EpisodeRunningWhenTheModeStarts()
    {
        using var env = new Env(c => { c.Autopilot.Enabled = false; }, LadderTests.CloseRule);
        env.Api.Snap = Snapshots.Menu("StuckMenu");
        env.Api.Result = n => ActionResult.Fail("nope");
        LadderTests.TickUntil(env, () => env.Engine.RecoveryActive && env.Engine.Recovery!.Level == RecoveryLevel.L4, 300, "L4");
        // L4 goes to L5 on the next tick normally; switch to watchdog-only in between.
        env.Engine.SetWatchdogOnly(SelfCheck.ReasonEssentialReadsFailing, new[] { "read:menu" });
        Check.True(env.Engine.RecoveryActive && env.Engine.Recovery!.Level == RecoveryLevel.L4, "L4 kept");
        env.Tick(60);
        Check.Equal(0, env.Of(EventTypes.RestartRequested).Count, "held at L4");
        LadderTests.TickUntil(env, () => env.Of(EventTypes.RestartRequested).Count > 0, 300, "restart after the hold");
    }

    [Test]
    public static void WatchdogL4HoldConfigNormalized()
    {
        var c = new CoreConfig();
        Check.Equal(5, c.Recovery.WatchdogL4HoldMinutes, "default 5");
        Check.Equal(15, c.Recovery.RestartWaitMaxMinutes, "default 15");
        c.Recovery.WatchdogL4HoldMinutes = -1;
        c.Recovery.RestartWaitMaxMinutes = 0;
        var w = c.Normalize();
        Check.Equal(0, c.Recovery.WatchdogL4HoldMinutes, "clamped to 0");
        Check.Equal(1, c.Recovery.RestartWaitMaxMinutes, "clamped to 1 (cannot be switched off)");
        Check.True(w.Any(x => x.Contains("Recovery.WatchdogL4HoldMinutes")), "warned (hold)");
        Check.True(w.Any(x => x.Contains("Recovery.RestartWaitMaxMinutes")), "warned (restart wait)");
        c.Recovery.WatchdogL4HoldMinutes = 99999;
        c.Recovery.RestartWaitMaxMinutes = 99999;
        c.Normalize();
        Check.Equal(1440, c.Recovery.WatchdogL4HoldMinutes, "max hold");
        Check.Equal(1440, c.Recovery.RestartWaitMaxMinutes, "max restart wait");
    }

    // ------------------------------------------------------------------ finding 2

    private static Env StuckUntilRestart(int holdMax)
    {
        var env = new Env(c => { c.Autopilot.Enabled = false; c.Recovery.HoldMaxMinutes = holdMax; }, LadderTests.CloseRule);
        env.Api.Snap = Snapshots.Menu("StuckMenu");
        LadderTests.TickUntil(env, () => env.Of(EventTypes.RestartRequested).Count > 0, 300, "L5");
        return env;
    }

    private static void TickUntilEnded(Env env, int maxMinutes)
    {
        LadderTests.TickUntil(env, () => !env.Engine.RecoveryActive, maxMinutes * 60 + 30, "episode ended");
    }

    [Test]
    public static void RestartWaitIsBoundedWhenHoldMaxIsZero()
    {
        using var env = StuckUntilRestart(0);
        var asked = env.Of(EventTypes.RestartRequested).Single().At;
        while (env.Clock.UtcNow < asked.AddMinutes(14))
        {
            env.Tick(1, 5);
        }
        Check.True(env.Engine.RecoveryActive && env.Engine.Recovery!.Level == RecoveryLevel.L5, "still waiting at 14 minutes");
        TickUntilEnded(env, 3);
        var ended = env.Of(EventTypes.RecoveryEnd).Single();
        Check.Equal("restart_not_done", ended.D("outcome"), "outcome");
        Check.Equal(15, ended.D("holdMinutes"), "minutes");
        Check.True(ended.At - asked >= TimeSpan.FromMinutes(15) && ended.At - asked < TimeSpan.FromMinutes(15.2), "about 15 minutes: " + (ended.At - asked));
        var esc = env.Of(EventTypes.Escalate).Single(e => (string?)e.D("reason") == "hold_timeout");
        Check.Equal("L5", esc.D("level"), "escalate level");
        Check.Equal("restart_not_done", esc.D("outcome"), "escalate outcome");
        Check.Equal(EventLevels.Error, esc.E.Level, "escalate level field");
        Check.True(esc.At <= ended.At, "escalate first");
        Check.True(env.LogLines.Any(l => l.Text.Contains("重启没有发生")), "SMAPI log says so");

        // Still stuck: after the hold-off (30 minutes when HoldMaxMinutes is 0) a new episode
        // reaches L5 again, but this process does not ask a second time.
        LadderTests.TickUntil(env, () => env.Of(EventTypes.AutopilotAction).Any(e => (string?)e.D("result") == "restart_already_requested"),
            3000, "second L5");
        Check.Equal(1, env.Of(EventTypes.RestartRequested).Count, "not asked twice");
        Check.True(env.Engine.Recovery!.RestartAsked, "the second wait is bounded too");
        TickUntilEnded(env, 16);
        Check.Equal("restart_not_done", env.Of(EventTypes.RecoveryEnd).Last().D("outcome"), "second wait ends the same way");
    }

    [Test]
    public static void ShorterHoldMaxWinsOverRestartWait()
    {
        using var env = StuckUntilRestart(10);
        var asked = env.Of(EventTypes.RestartRequested).Single().At;
        TickUntilEnded(env, 12);
        var ended = env.Of(EventTypes.RecoveryEnd).Single();
        Check.Equal("hold_timeout", ended.D("outcome"), "HoldMaxMinutes came first");
        Check.True(ended.At - asked < TimeSpan.FromMinutes(10.2), "about 10 minutes");
        Check.Equal("hold_timeout", env.Of(EventTypes.Escalate).Single(e => (string?)e.D("reason") == "hold_timeout").D("outcome"), "escalate outcome");
    }

    [Test]
    public static void RestartWaitWinsOverLongerHoldMax()
    {
        using var env = StuckUntilRestart(30);
        var asked = env.Of(EventTypes.RestartRequested).Single().At;
        TickUntilEnded(env, 17);
        var ended = env.Of(EventTypes.RecoveryEnd).Single();
        Check.Equal("restart_not_done", ended.D("outcome"), "restart wait came first");
        Check.True(ended.At - asked < TimeSpan.FromMinutes(15.2), "about 15 minutes");
    }

    [Test]
    public static void HeldL4IsNotBoundedByTheRestartWait()
    {
        using var env = new Env(c => { c.Autopilot.Enabled = false; c.Recovery.AllowRestart = false; c.Recovery.HoldMaxMinutes = 0; }, LadderTests.CloseRule);
        env.Api.Snap = Snapshots.Menu("StuckMenu");
        LadderTests.TickUntil(env, () => env.Of(EventTypes.Escalate).Count > 0, 300, "L4");
        env.Tick(25 * 12, 5);
        Check.True(env.Engine.RecoveryActive && env.Engine.Recovery!.Level == RecoveryLevel.L4, "L4 with HoldMaxMinutes 0 still waits for the admin");
    }

    // ------------------------------------------------------------------ finding 3

    private static GameSnapshot NoDate()
    {
        var s = Snapshots.Menu("StuckMenu");
        s.Date = null;
        return s;
    }

    [Test]
    public static void UnknownDateNeverAsksTwiceInOneProcess()
    {
        using var env = new Env(c => c.Autopilot.Enabled = false, LadderTests.CloseRule);
        env.Api.Snap = NoDate();
        LadderTests.TickUntil(env, () => env.Of(EventTypes.RestartRequested).Count > 0, 300, "first L5");
        Check.Equal(null, env.Engine.SafeMode.L5History.Single().DayNumber, "recorded without a day");
        // The restart never comes: the wait ends after 15 minutes, then after the hold-off
        // (30 minutes) a new episode reaches L5 again.
        LadderTests.TickUntil(env, () => env.Of(EventTypes.AutopilotAction).Any(e => (string?)e.D("result") == "restart_already_requested"),
            4000, "second L5");
        Check.Equal(1, env.Of(EventTypes.RestartRequested).Count, "asked once (the Supervisor would HALT on l5_repeat)");
        Check.Equal(0, env.Of(EventTypes.Escalate).Count(e => (string?)e.D("reason") == "restart_loop"), "not a restart loop");
        Check.Equal(1, env.Engine.SafeMode.L5History.Count, "one L5 recorded");
    }

    [Test]
    public static void DateLostAfterARequestStillBlocksASecondOne()
    {
        using var env = new Env(c => c.Autopilot.Enabled = false, LadderTests.CloseRule);
        env.Api.Snap = Snapshots.Menu("StuckMenu");
        LadderTests.TickUntil(env, () => env.Of(EventTypes.RestartRequested).Count > 0, 300, "first L5 (day 5)");
        env.Api.Snap = NoDate();
        LadderTests.TickUntil(env, () => env.Of(EventTypes.AutopilotAction).Any(e => (string?)e.D("result") == "restart_already_requested"),
            4000, "second L5 without a date");
        Check.Equal(1, env.Of(EventTypes.RestartRequested).Count, "asked once");
    }

    [Test]
    public static void KnownLaterDayMayAskAgain()
    {
        using var env = new Env(c => c.Autopilot.Enabled = false, LadderTests.CloseRule);
        env.Api.Snap = Snapshots.Menu("StuckMenu");
        LadderTests.TickUntil(env, () => env.Of(EventTypes.RestartRequested).Count > 0, 300, "first L5 (day 5)");
        var next = Snapshots.Menu("StuckMenu");
        next.Date = new GameDate { Season = "spring", Day = 6, Year = 1, Time = 900, DayNumber = 6 };
        env.Api.Snap = next;
        LadderTests.TickUntil(env, () => env.Of(EventTypes.RestartRequested).Count > 1, 4000, "L5 on day 6");
        Check.Equal(0, env.Of(EventTypes.AutopilotAction).Count(e => (string?)e.D("result") == "restart_already_requested"), "not blocked");
    }

    // ------------------------------------------------------------------ finding 4

    [Test]
    public static void WatchdogOnlyWritesADedicatedEvent()
    {
        using var env = new Env(c => { }, LadderTests.CloseRule, start: false);
        env.Engine.SetWatchdogOnly(SelfCheck.ReasonMissingEssential, new[] { "Game1.netReady", "read:menu" });
        Check.Equal(0, env.Of(EventTypes.WatchdogOnly).Count, "not before Start");
        env.Engine.Start();
        var ev = env.Of(EventTypes.WatchdogOnly).Single();
        Check.Equal("watchdog_only", ev.E.Type, "type");
        Check.Equal(EventLevels.Critical, ev.E.Level, "critical");
        Check.Equal(SelfCheck.ReasonMissingEssential, ev.D("reason"), "reason");
        Check.Seq(new[] { "Game1.netReady", "read:menu" }, ((IEnumerable<string>)ev.D("missing")!), "missing");
        Check.Equal(2, ev.E.Detail!.Count, "only reason and missing");
        Check.Equal(null, ev.E.Action, "no action");
        var err = env.Events.FindIndex(e => e.Type == EventTypes.Error && Equals(e.D("watchdogOnly"), true) && e.D("reason") != null);
        Check.True(err >= 0 && err < env.Events.FindIndex(e => e.Type == EventTypes.WatchdogOnly), "error event kept, written first");

        env.Engine.SetWatchdogOnly("other", new[] { "read:date" });
        env.Tick(3);
        Check.Equal(1, env.Of(EventTypes.WatchdogOnly).Count, "once per process");
        Check.True(EventTypes.All.Contains("watchdog_only"), "known type (not rewritten as error)");
    }

    [Test]
    public static void WatchdogOnlyEventAtRunTime()
    {
        using var env = new Env(c => { });
        env.Tick(2);
        env.Engine.SetWatchdogOnly(SelfCheck.ReasonEssentialReadsFailing, new[] { "read:menu" });
        var ev = env.Of(EventTypes.WatchdogOnly).Single();
        Check.Equal(SelfCheck.ReasonEssentialReadsFailing, ev.D("reason"), "reason");
        Check.Equal(null, ev.D("badType"), "not marked as an unknown type");
    }

    // ------------------------------------------------------------------ finding 5

    [Test]
    public static void LogEventKeepsTopLevelAction()
    {
        using var env = new Env(c => { });
        env.Engine.LogEvent(EventLevels.Info, EventTypes.AutopilotAction,
            new Dictionary<string, object?> { ["result"] = "ok", ["festivalId"] = "spring13" }, "festival_park");
        var ev = env.Of(EventTypes.AutopilotAction).Last();
        Check.Equal("festival_park", ev.E.Action, "top-level action");
        Check.Equal(null, ev.D("action"), "not inside detail");
    }
}
