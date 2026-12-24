// Copyright (c) 2026 Puppy Stardew Server Contributors. MIT License.
using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using HostGuard.Core;

namespace HostGuard.Core.Tests;

/// <summary>
/// Review round 5: the watchdog-only wait at L4 is not cancelled by players coming and going and
/// is not cut short by Recovery.HoldMaxMinutes; the L5 wait after HostGuard refused the restart
/// (restart_loop) is bounded; the festival skip log line does not say "not today".
/// </summary>
public static class ReviewRound5Tests
{
    private static DateTime L4At(Env env) => env.Of(EventTypes.Escalate).First(e => (string?)e.D("level") == "L4").At;

    private static Env WatchdogStuck(Action<CoreConfig>? configure = null)
    {
        var env = new Env(c => configure?.Invoke(c), LadderTests.CloseRule);
        env.Engine.SetWatchdogOnly(SelfCheck.ReasonEssentialReadsFailing, new[] { "read:menu" });
        env.Api.Snap = Snapshots.Menu("StuckMenu", 2);
        LadderTests.TickUntil(env, () => env.Of(EventTypes.Escalate).Count > 0, 200, "L4");
        return env;
    }

    private static GameSnapshot StuckWith(int online, int readyCount)
    {
        var s = Snapshots.Menu("StuckMenu", online);
        s.ReadyChecks = new List<ReadyCheckInfo>
        {
            new ReadyCheckInfo { Name = "sleep", ReadyCount = readyCount, RequiredCount = online, IsSleep = true },
        };
        return s;
    }

    // ------------------------------------------------------------------ finding 1

    [Test]
    public static void WatchdogL4WaitIgnoresPlayersComingAndGoing()
    {
        using var env = WatchdogStuck();
        var l4 = L4At(env);
        // A player leaves and rejoins every minute, and the ready count moves: the progress
        // signature changes each time, but the host's screen does not.
        int i = 0;
        while (env.Clock.UtcNow < l4.AddMinutes(4.5))
        {
            i++;
            env.Api.Snap = StuckWith(i % 2 == 0 ? 2 : 3, i % 3);
            env.Tick(60);
        }
        Check.True(env.Engine.RecoveryActive && env.Engine.Recovery!.Level == RecoveryLevel.L4, "still waiting at L4");
        Check.Equal(0, env.Of(EventTypes.RecoveryEnd).Count, "not ended by player count / ready count changes");
        LadderTests.TickUntil(env, () => env.Of(EventTypes.RestartRequested).Count > 0, 120, "restart after the hold");
        var at = env.Of(EventTypes.RestartRequested).Single().At;
        Check.True(at >= l4.AddMinutes(5) && at <= l4.AddMinutes(5).AddSeconds(5), "restart about 5 minutes after L4: " + (at - l4));
        Check.Equal(1, env.Of(EventTypes.Escalate).Count(e => (string?)e.D("level") == "L4"), "one L4 escalate");
    }

    [Test]
    public static void WatchdogL4WaitEndsOnAScreenChange()
    {
        using var env = WatchdogStuck();
        env.Tick(60);
        env.Api.Snap = Snapshots.Menu("OtherMenu", 2); // still IN_MENU, but a different menu
        env.Tick(3);
        Check.False(env.Engine.RecoveryActive, "episode ended");
        Check.Equal(0, env.Of(EventTypes.RestartRequested).Count, "no restart");
        var end = env.Of(EventTypes.RecoveryEnd).Single();
        Check.Equal("situation_changed", end.D("outcome"), "outcome");
        Check.Equal(true, end.D("screenChanged"), "screenChanged");
        Check.Equal("L4", end.D("heldLevel"), "heldLevel");
    }

    [Test]
    public static void WatchdogL4WaitEndsOnADialogueChange()
    {
        using var env = WatchdogStuck();
        env.Tick(30);
        var s = Snapshots.Menu("StuckMenu", 2);
        s.DialogueUp = true;
        s.DialogueHash = "abc";
        env.Api.Snap = s;
        env.Tick(3);
        Check.False(env.Engine.RecoveryActive, "episode ended");
        Check.Equal("situation_changed", env.Of(EventTypes.RecoveryEnd).Single().D("outcome"), "outcome");
    }

    [Test]
    public static void ScreenSignatureLeavesOutPlayersReadyCountsAndClock()
    {
        var a = StuckWith(2, 0);
        var b = StuckWith(3, 2);
        b.Date!.Time = 1300;
        b.TileX = 40;
        Check.Equal(StateTracker.ScreenSignature(a), StateTracker.ScreenSignature(b), "same screen");
        Check.True(StateTracker.Signature(HostState.IN_MENU, a) != StateTracker.Signature(HostState.IN_MENU, b), "progress signature differs");
        foreach (var change in new Action<GameSnapshot>[]
        {
            x => x.MenuType = "Other",
            x => x.DialogueUp = true,
            x => x.DialogueHash = "h",
            x => x.EventId = "ev1",
            x => x.EventCommandIndex = 3,
            x => x.Minigame = "Mini",
            x => x.Location = "Town",
            x => x.Date!.DayNumber = 6,
        })
        {
            var c = StuckWith(2, 0);
            change(c);
            Check.True(StateTracker.ScreenSignature(a) != StateTracker.ScreenSignature(c), "screen change detected");
        }
    }

    [Test]
    public static void PlainL4HoldEndsOnScreenChange()
    {
        // Not watchdog-only, restart not allowed. Round 6 changed the rule for this held L4: a
        // player joining no longer ends it (see ReviewRound6Tests), a screen change still does.
        using var env = new Env(c => { c.Autopilot.Enabled = false; c.Recovery.AllowRestart = false; c.Recovery.HoldMaxMinutes = 0; },
            LadderTests.CloseRule);
        env.Api.Snap = StuckWith(2, 0);
        LadderTests.TickUntil(env, () => env.Of(EventTypes.Escalate).Count > 0, 300, "L4");
        env.Tick(10);
        env.Api.Snap = StuckWith(3, 0);
        env.Tick(2);
        Check.True(env.Engine.RecoveryActive, "a player joining does not end it");
        var c = StuckWith(3, 0);
        c.MenuType = "OtherMenu";
        env.Api.Snap = c;
        env.Tick(2);
        Check.False(env.Engine.RecoveryActive, "ended");
        Check.Equal("situation_changed", env.Of(EventTypes.RecoveryEnd).Single().D("outcome"), "outcome");
    }

    // ------------------------------------------------------------------ finding 2

    [Test]
    public static void WatchdogL4WaitIsNotCutShortByHoldMax()
    {
        using var env = WatchdogStuck(c => c.Recovery.HoldMaxMinutes = 3);
        var l4 = L4At(env);
        Check.Equal(5.0, env.Of(EventTypes.Escalate).Single().D("restartAfterMinutes"), "escalate announces the restart");
        LadderTests.TickUntil(env, () => env.Of(EventTypes.RestartRequested).Count > 0, 400, "restart after the watchdog wait");
        var at = env.Of(EventTypes.RestartRequested).Single().At;
        Check.True(at >= l4.AddMinutes(5) && at <= l4.AddMinutes(5).AddSeconds(5), "restart about 5 minutes after L4: " + (at - l4));
        Check.Equal(0, env.Of(EventTypes.Escalate).Count(e => (string?)e.D("reason") == "hold_timeout"), "no hold_timeout at L4");
        Check.Equal(0, env.Of(EventTypes.RecoveryEnd).Count, "still running (waiting at L5)");
    }

    [Test]
    public static void WatchdogL4WaitLongerThanHoldMaxStillRestarts()
    {
        using var env = WatchdogStuck(c => { c.Recovery.HoldMaxMinutes = 10; c.Recovery.WatchdogL4HoldMinutes = 20; });
        var l4 = L4At(env);
        while (env.Clock.UtcNow < l4.AddMinutes(19))
        {
            env.Tick(1, 10);
        }
        Check.True(env.Engine.RecoveryActive && env.Engine.Recovery!.Level == RecoveryLevel.L4, "still at L4 after HoldMaxMinutes");
        LadderTests.TickUntil(env, () => env.Of(EventTypes.RestartRequested).Count > 0, 200, "restart after 20 minutes");
        // At L5 the usual limits apply again (HoldMaxMinutes 10 is shorter than RestartWaitMaxMinutes 15).
        var asked = env.Of(EventTypes.RestartRequested).Single().At;
        LadderTests.TickUntil(env, () => !env.Engine.RecoveryActive, 11 * 60 + 30, "L5 wait ended");
        var end = env.Of(EventTypes.RecoveryEnd).Single();
        Check.Equal("hold_timeout", end.D("outcome"), "L5 wait bounded by HoldMaxMinutes");
        Check.True(end.At - asked < TimeSpan.FromMinutes(10.2), "about 10 minutes at L5");
    }

    // ------------------------------------------------------------------ finding 3

    private static Env RestartLoop(int holdMax)
    {
        var env = new Env(c => { c.Autopilot.Enabled = false; c.Recovery.HoldMaxMinutes = holdMax; }, LadderTests.CloseRule);
        env.Api.Snap = Snapshots.Menu("StuckMenu");
        LadderTests.TickUntil(env, () => env.Of(EventTypes.RestartRequested).Count > 0, 300, "first L5");
        // The Supervisor restarted the game; the same game day is loaded again and the host is stuck again.
        env.Restart();
        env.Events.Clear();
        env.Api.Snap = Snapshots.Active(1);
        env.Engine.OnSaveLoaded();
        env.Tick();
        env.Api.Snap = Snapshots.Menu("StuckMenu");
        LadderTests.TickUntil(env, () => env.Of(EventTypes.Escalate).Any(e => (string?)e.D("reason") == "restart_loop"), 300, "loop detected");
        return env;
    }

    [Test]
    public static void L5WaitAfterRestartLoopIsBoundedWhenHoldMaxIsZero()
    {
        using var env = RestartLoop(0);
        var loopAt = env.Of(EventTypes.Escalate).Single(e => (string?)e.D("reason") == "restart_loop").At;
        Check.True(env.Engine.RecoveryActive && env.Engine.Recovery!.Level == RecoveryLevel.L5, "waits at L5");
        Check.False(env.Engine.Recovery!.RestartAsked, "no restart asked");
        while (env.Clock.UtcNow < loopAt.AddMinutes(14))
        {
            env.Tick(1, 5);
        }
        Check.True(env.Engine.RecoveryActive, "still waiting at 14 minutes");
        LadderTests.TickUntil(env, () => !env.Engine.RecoveryActive, 3 * 60, "ended");
        var end = env.Of(EventTypes.RecoveryEnd).Single();
        Check.Equal("restart_refused", end.D("outcome"), "outcome");
        Check.Equal(15, end.D("holdMinutes"), "minutes");
        Check.Equal("L5", end.D("heldLevel"), "heldLevel");
        var esc = env.Of(EventTypes.Escalate).Single(e => (string?)e.D("reason") == "hold_timeout");
        Check.Equal("L5", esc.D("level"), "escalate level");
        Check.Equal("restart_refused", esc.D("outcome"), "escalate outcome");
        Check.True(esc.At <= end.At, "escalate first");
        Check.True(env.LogLines.Any(l => l.Text.Contains("没有请求重启") && l.Text.Contains("同一个游戏日第二次需要重启")), "SMAPI log says why");
        Check.Equal(0, env.Of(EventTypes.RestartRequested).Count, "still no restart");

        // The autopilot runs again; the same stuck state gets a hold-off (30 minutes when HoldMaxMinutes is 0).
        env.Tick(60);
        Check.False(env.Engine.RecoveryActive, "no new episode right away");
    }

    [Test]
    public static void ShorterHoldMaxWinsAfterRestartLoop()
    {
        using var env = RestartLoop(10);
        LadderTests.TickUntil(env, () => !env.Engine.RecoveryActive, 11 * 60 + 30, "ended");
        Check.Equal("hold_timeout", env.Of(EventTypes.RecoveryEnd).Single().D("outcome"), "HoldMaxMinutes came first");
    }

    // ------------------------------------------------------------------ finding 4

    [Test]
    public static void FestivalSkipLogLinesDoNotSayNotToday()
    {
        var dir = new DirectoryInfo(AppContext.BaseDirectory);
        while (dir != null && !File.Exists(Path.Combine(dir.FullName, "src", "HostGuard", "Festivals", "FestivalHandler.cs")))
        {
            dir = dir.Parent;
        }
        Check.True(dir != null, "repository found");
        var text = File.ReadAllText(Path.Combine(dir!.FullName, "src", "HostGuard", "Festivals", "FestivalHandler.cs"));
        var skipLines = text.Split('\n').Where(l => l.Contains("_monitor.Log") && l.Contains("节日策略")).ToList();
        Check.Equal(2, skipLines.Count, "both skip log lines found");
        foreach (var l in skipLines)
        {
            Check.False(l.Contains("今天不进"), "no 'not today' (the host may go in when the policy goes back): " + l.Trim());
            Check.True(l.Contains("attend"), "says what brings the host back: " + l.Trim());
        }
    }
}
