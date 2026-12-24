// Copyright (c) 2026 Puppy Stardew Server Contributors. MIT License.
using System;
using System.Collections.Generic;
using System.Linq;
using HostGuard.Core;

namespace HostGuard.Core.Tests;

/// <summary>
/// Review round 6: after the L5 step refused the restart (restart_loop) players coming and going
/// no longer end the wait at L5 or the hold-off after it, the restart_loop critical escalate and
/// its chat notices go out once per game day and save per process, and the L4 escalate does not
/// promise a watchdog-only restart that the L5 step will refuse. Also (round 6, MEDIUM) a held
/// L4 wait (Recovery.AllowRestart = false, or the festival / day-transition-with-players cap)
/// and the hold-off after it end early only on a base-state or screen change.
/// </summary>
public static class ReviewRound6Tests
{
    private const string EscalatedText = "房主没能自己恢复，已经通知管理员。";
    private const string RestartLoopText = "今天已经重启过一次，还是卡住了。自动重启已停止，等管理员处理。";

    /// <summary>
    /// First game process asks for an L5 restart; the "restarted" process gets stuck again on the
    /// same game day and the L5 step refuses (restart_loop). Returns at the restart_loop escalate.
    /// </summary>
    private static Env RestartLoop(bool watchdog = false, Action<CoreConfig>? configure = null)
    {
        var env = new Env(c =>
        {
            c.Autopilot.Enabled = false;
            configure?.Invoke(c);
        }, LadderTests.CloseRule);
        if (watchdog)
        {
            env.Engine.SetWatchdogOnly(SelfCheck.ReasonEssentialReadsFailing, new[] { "read:menu" });
        }
        env.Api.Snap = Snapshots.Menu("StuckMenu");
        LadderTests.TickUntil(env, () => env.Of(EventTypes.RestartRequested).Count > 0, 900, "first L5");
        env.Restart();
        env.Events.Clear();
        env.LogLines.Clear();
        env.Api.Said.Clear();
        if (watchdog)
        {
            env.Engine.SetWatchdogOnly(SelfCheck.ReasonEssentialReadsFailing, new[] { "read:menu" });
        }
        env.Api.Snap = Snapshots.Active(1);
        env.Engine.OnSaveLoaded();
        env.Tick();
        env.Api.Snap = Snapshots.Menu("StuckMenu");
        LadderTests.TickUntil(env, () => LoopCriticals(env) > 0 || LoopRepeats(env) > 0, 900, "loop detected");
        return env;
    }

    private static int LoopCriticals(Env env) =>
        env.Of(EventTypes.Escalate).Count(e => (string?)e.D("reason") == "restart_loop");

    private static int LoopRepeats(Env env) =>
        env.Of(EventTypes.AutopilotAction).Count(e => (string?)e.D("result") == "restart_loop_repeat");

    private static GameSnapshot StuckWith(int online, int readyCount, string menu = "StuckMenu")
    {
        var s = Snapshots.Menu(menu, online);
        s.ReadyChecks = new List<ReadyCheckInfo>
        {
            new ReadyCheckInfo { Name = "sleep", ReadyCount = readyCount, RequiredCount = online, IsSleep = true },
        };
        return s;
    }

    /// <summary>Players join/leave and the ready count moves once a minute until <paramref name="until"/>.</summary>
    private static void Churn(Env env, DateTime until, string menu = "StuckMenu")
    {
        int i = 0;
        while (env.Clock.UtcNow < until)
        {
            i++;
            env.Api.Snap = StuckWith(i % 2 == 0 ? 1 : 2, i % 3, menu);
            env.Tick(60);
        }
    }

    // ------------------------------------------------------------------ finding 1 (a)

    [Test]
    public static void RefusedL5WaitIgnoresPlayersComingAndGoing()
    {
        using var env = RestartLoop();
        Check.True(env.Engine.RecoveryActive && env.Engine.Recovery!.Level == RecoveryLevel.L5, "waiting at L5");
        var loopAt = env.Of(EventTypes.Escalate).Last().At;
        // RestartWaitMaxMinutes is 15 by default: churn for 10 minutes.
        Churn(env, loopAt.AddMinutes(10));
        Check.True(env.Engine.RecoveryActive && env.Engine.Recovery!.Level == RecoveryLevel.L5, "still waiting at L5");
        Check.Equal(0, env.Of(EventTypes.RecoveryEnd).Count, "not ended by player count / ready count changes");

        // A real screen change (another menu) still ends the wait.
        env.Api.Snap = Snapshots.Menu("OtherMenu", 2);
        env.Tick(2);
        var end = env.Of(EventTypes.RecoveryEnd).Single();
        Check.Equal("situation_changed", (string?)end.D("outcome"), "ended by the screen change");
        Check.Equal(true, end.D("screenChanged") is bool b && b, "screenChanged");
    }

    [Test]
    public static void RefusedL5WaitStillEndsAfterRestartWait()
    {
        using var env = RestartLoop();
        var loopAt = env.Of(EventTypes.Escalate).Last().At;
        Churn(env, loopAt.AddMinutes(16));
        var end = env.Of(EventTypes.RecoveryEnd).Single();
        Check.Equal("restart_refused", (string?)end.D("outcome"), "bounded by RestartWaitMaxMinutes");
    }

    // ------------------------------------------------------------------ finding 1 (b)

    [Test]
    public static void HoldOffAfterRefusedIgnoresPlayersComingAndGoing()
    {
        using var env = RestartLoop(configure: c => c.Recovery.HoldMaxMinutes = 30);
        LadderTests.TickUntil(env, () => env.Of(EventTypes.RecoveryEnd).Count > 0, 20 * 60, "restart_refused");
        var end = env.Of(EventTypes.RecoveryEnd).Single();
        Check.Equal("restart_refused", (string?)end.D("outcome"), "refused");
        int starts = env.Of(EventTypes.RecoveryStart).Count;

        // 25 minutes of players joining and leaving inside the 30-minute hold-off: no new episode.
        Churn(env, end.At.AddMinutes(25));
        Check.Equal(starts, env.Of(EventTypes.RecoveryStart).Count, "no new episode during the hold-off");
        Check.False(env.Engine.RecoveryActive, "not recovering");
        Check.Equal(HostState.STUCK, env.Engine.ReportedState, "shown as STUCK");

        // A screen change ends the hold-off: the new screen gets its own episode once it is stuck.
        env.Api.Snap = Snapshots.Menu("OtherMenu", 2);
        LadderTests.TickUntil(env, () => env.Of(EventTypes.RecoveryStart).Count > starts, 300, "new episode after a screen change");
    }

    [Test]
    public static void HoldOffAfterRefusedEndsOnTime()
    {
        using var env = RestartLoop(configure: c => c.Recovery.HoldMaxMinutes = 30);
        LadderTests.TickUntil(env, () => env.Of(EventTypes.RecoveryEnd).Count > 0, 20 * 60, "restart_refused");
        var end = env.Of(EventTypes.RecoveryEnd).Single();
        int starts = env.Of(EventTypes.RecoveryStart).Count;
        Churn(env, end.At.AddMinutes(29));
        Check.Equal(starts, env.Of(EventTypes.RecoveryStart).Count, "nothing before the hold-off ends");
        Churn(env, end.At.AddMinutes(33));
        Check.True(env.Of(EventTypes.RecoveryStart).Count > starts, "new episode after the hold-off");
    }

    // ------------------------------------------------------------------ finding 1 (c)

    [Test]
    public static void RestartLoopReportedOncePerDayAndSave()
    {
        foreach (var watchdog in new[] { false, true })
        {
            using var env = RestartLoop(watchdog, c => c.Recovery.HoldMaxMinutes = 30);
            var start = env.Clock.UtcNow;
            // Two hours of a stuck host with players coming and going every two minutes.
            int i = 0;
            while (env.Clock.UtcNow < start.AddMinutes(120))
            {
                i++;
                env.Api.Snap = Snapshots.Menu("StuckMenu", (i / 120) % 2 == 0 ? 1 : 2);
                env.Tick();
            }
            var tag = " (watchdog " + watchdog + ")";
            Check.Equal(1, LoopCriticals(env), "one critical restart_loop escalate" + tag);
            Check.True(LoopRepeats(env) >= 1, "later ones are info autopilot_action restart_loop_repeat" + tag);
            Check.True(env.Of(EventTypes.AutopilotAction).Where(e => (string?)e.D("result") == "restart_loop_repeat")
                .All(e => e.E.Level == EventLevels.Info), "repeat is info" + tag);
            Check.Equal(1, env.Api.Said.Count(t => t == RestartLoopText), "notice_restart_loop once" + tag);
            Check.Equal(1, env.Api.Said.Count(t => t == EscalatedText), "notice_escalated once" + tag);
            // Each cycle is L4 -> refused L5 -> RestartWaitMaxMinutes -> 30-minute hold-off: at
            // most 3 in two hours, not one every few seconds.
            var l4 = env.Of(EventTypes.Escalate).Count(e => (string?)e.D("level") == "L4");
            Check.True(l4 >= 2 && l4 <= 3, "L4 escalates bounded by the hold-off: " + l4 + tag);
            Check.Equal(0, env.Of(EventTypes.RestartRequested).Count, "no restart" + tag);
        }
    }

    [Test]
    public static void RestartLoopReportedAgainForAnotherDay()
    {
        using var env = RestartLoop(configure: c => c.Recovery.HoldMaxMinutes = 30);
        Check.Equal(1, LoopCriticals(env), "day 5 reported");
        // Another game process also restarted on day 6 (written by hand: a different instance).
        env.Engine.SafeMode.RecordL5(env.Clock.UtcNow, 6, "Farm_123", true, "another-process");
        env.Api.Snap = Snapshots.Active(1, dayNumber: 6);
        LadderTests.TickUntil(env, () => !env.Engine.RecoveryActive, 60, "recovered on the new day");
        var s = Snapshots.Active(1, dayNumber: 6);
        s.MenuType = "StuckMenu";
        env.Api.Snap = s;
        LadderTests.TickUntil(env, () => LoopCriticals(env) > 1 || LoopRepeats(env) > 0, 900, "loop on day 6");
        Check.Equal(2, LoopCriticals(env), "a new game day is reported again");
        Check.Equal(0, LoopRepeats(env), "not a repeat");
        Check.Equal(2, env.Api.Said.Count(t => t == RestartLoopText), "notice_restart_loop for each day");
    }

    // ------------------------------------------------------------------ finding 2

    [Test]
    public static void WatchdogL4DoesNotPromiseRefusedRestart()
    {
        using var env = RestartLoop(watchdog: true);
        var l4 = env.Of(EventTypes.Escalate).Single(e => (string?)e.D("level") == "L4");
        Check.Equal(null, l4.D("restartAfterMinutes"), "no restartAfterMinutes when L5 will refuse");
        Check.Equal("restart_loop", (string?)l4.D("restartRefusal"), "restartRefusal");
        Check.False(env.LogLines.Any(l => l.Text.Contains("就请求重启")), "log does not say a restart will be requested");
        Check.True(env.LogLines.Any(l => l.Text.Contains("这次不会再请求重启")), "log says no restart this time");
    }

    [Test]
    public static void WatchdogL4DoesNotPromiseSecondRequest()
    {
        // The same game process asked once; the restart never came (restart_not_done). The next
        // episode's L4 must not say a restart will be requested: the L5 step will not ask again.
        using var env = new Env(c => { c.Recovery.HoldMaxMinutes = 30; }, LadderTests.CloseRule);
        env.Engine.SetWatchdogOnly(SelfCheck.ReasonEssentialReadsFailing, new[] { "read:menu" });
        env.Api.Snap = Snapshots.Menu("StuckMenu");
        LadderTests.TickUntil(env, () => env.Of(EventTypes.RestartRequested).Count > 0, 900, "first L5");
        var first = env.Of(EventTypes.Escalate).First(e => (string?)e.D("level") == "L4");
        Check.Equal(5.0, Convert.ToDouble(first.D("restartAfterMinutes")), "first L4 promises the restart");
        Check.Equal(null, first.D("restartRefusal"), "no refusal on the first L4");
        LadderTests.TickUntil(env, () => env.Of(EventTypes.Escalate).Count(e => (string?)e.D("level") == "L4") > 1, 4 * 3600, "second L4");
        var second = env.Of(EventTypes.Escalate).Last(e => (string?)e.D("level") == "L4");
        Check.Equal(null, second.D("restartAfterMinutes"), "no restartAfterMinutes when the process asked already");
        Check.Equal("already_requested", (string?)second.D("restartRefusal"), "restartRefusal");
        Check.Equal(1, env.Of(EventTypes.RestartRequested).Count, "still one request");
    }

    // ------------------------------------------------------------------ finding 3 (held L4)

    private const string RecoveringText = "房主好像卡住了，服务器正在尝试恢复，请稍候。";

    /// <summary>The L4 step's escalate events (not the hold_timeout ones, which also say L4).</summary>
    private static int L4Escalates(Env env) =>
        env.Of(EventTypes.Escalate).Count(e => (string?)e.D("level") == "L4" && (string?)e.D("reason") != "hold_timeout");

    /// <summary>A festival with a box that stays up (stuck), <paramref name="online"/> players.</summary>
    private static GameSnapshot StuckFestival(int online, int readyCount)
    {
        var s = LadderTests.Festival(online);
        s.MenuType = "StuckMenu";
        s.ReadyChecks = new List<ReadyCheckInfo>
        {
            new ReadyCheckInfo { Name = "festivalStart", ReadyCount = readyCount, RequiredCount = online },
        };
        return s;
    }

    private static GameSnapshot StuckTransition(int online, int readyCount)
    {
        var s = Snapshots.Active(online);
        s.DayTransition = true;
        s.MenuType = "SaveGameMenu";
        s.ReadyChecks = new List<ReadyCheckInfo>
        {
            new ReadyCheckInfo { Name = "sleep", ReadyCount = readyCount, RequiredCount = online, IsSleep = true },
        };
        return s;
    }

    /// <summary>
    /// Two hours, one tick a second; every two minutes a player joins or leaves (1 or 2 online)
    /// and the ready count moves. The screen itself never changes.
    /// </summary>
    private static void TwoHoursOfChurn(Env env, Func<int, int, GameSnapshot> snap)
    {
        var start = env.Clock.UtcNow;
        while (env.Clock.UtcNow < start.AddMinutes(120))
        {
            var k = (int)((env.Clock.UtcNow - start).TotalSeconds / 120);
            env.Api.Snap = snap(k % 2 == 0 ? 1 : 2, k % 3 == 0 ? 0 : 1);
            env.Tick();
        }
    }

    [Test]
    public static void HeldL4NoRestartIgnoresPlayersComingAndGoing()
    {
        foreach (var autopilot in new[] { false, true })
        {
            using var env = new Env(c =>
            {
                c.Autopilot.Enabled = autopilot;
                c.Recovery.AllowRestart = false;
                c.Recovery.HoldMaxMinutes = 30;
            }, LadderTests.CloseRule);
            TwoHoursOfChurn(env, (online, ready) => StuckWith(online, ready));
            var tag = " (autopilot " + autopilot + ")";
            // Each cycle: climb to L4, 30 minutes held, hold_timeout, 30 minutes hold-off.
            // Before the fix every player change ended the wait: about 60 L4 escalates.
            var l4 = L4Escalates(env);
            Check.True(l4 >= 2 && l4 <= 3, "L4 escalates bounded by HoldMax + hold-off: " + l4 + tag);
            var escalated = env.Api.Said.Count(t => t == EscalatedText);
            Check.True(escalated >= 2 && escalated <= 3, "notice_escalated bounded: " + escalated + tag);
            Check.True(env.Api.Said.Count(t => t == RecoveringText) <= 3, "notice_recovering bounded" + tag);
            Check.True(env.Api.Said.Count <= 10, "all chat notices bounded: " + env.Api.Said.Count + tag);
            var ends = env.Of(EventTypes.RecoveryEnd).Select(e => (string?)e.D("outcome")).ToList();
            Check.False(ends.Contains("situation_changed"), "players coming and going never end the held L4" + tag);
            Check.True(ends.Contains("hold_timeout"), "hold_timeout still ends it" + tag);
            Check.True(env.Api.Said.Any(t => t.StartsWith("房主卡住后等了 30 分钟", StringComparison.Ordinal)), "notice_hold_timeout sent" + tag);
            Check.Equal(0, env.Of(EventTypes.RestartRequested).Count, "no restart" + tag);
        }
    }

    [Test]
    public static void HeldL4NoHoldLimitEscalatesOnce()
    {
        using var env = new Env(c =>
        {
            c.Autopilot.Enabled = false;
            c.Recovery.AllowRestart = false;
            c.Recovery.HoldMaxMinutes = 0;
        }, LadderTests.CloseRule);
        TwoHoursOfChurn(env, (online, ready) => StuckWith(online, ready));
        Check.Equal(1, L4Escalates(env), "one L4 escalate");
        Check.Equal(1, env.Api.Said.Count(t => t == EscalatedText), "one notice_escalated");
        Check.True(env.Engine.RecoveryActive && env.Engine.Recovery!.Level == RecoveryLevel.L4, "still held at L4");
    }

    [Test]
    public static void FestivalCappedL4IgnoresPlayersComingAndGoing()
    {
        using var env = new Env(c => { c.Autopilot.Enabled = false; c.Recovery.HoldMaxMinutes = 30; }, LadderTests.CloseRule);
        TwoHoursOfChurn(env, StuckFestival);
        var l4 = L4Escalates(env);
        Check.True(l4 >= 1 && l4 <= 3, "L4 escalates bounded in a festival: " + l4);
        Check.True(env.Api.Said.Count(t => t == EscalatedText) <= 3, "notice_escalated bounded");
        Check.True(env.Of(EventTypes.Escalate).Where(e => (string?)e.D("level") == "L4")
            .All(e => (string?)e.D("noRestartReason") == "festival"), "held by the festival cap");
        Check.True(env.Of(EventTypes.RecoveryEnd).All(e => (string?)e.D("outcome") != "situation_changed"),
            "players coming and going never end the held L4");
        Check.Equal(0, env.Of(EventTypes.RestartRequested).Count, "no restart in a festival");
    }

    [Test]
    public static void DayTransitionCappedL4IgnoresPlayersComingAndGoing()
    {
        using var env = new Env(c => { c.Autopilot.Enabled = false; c.Recovery.HoldMaxMinutes = 30; });
        env.Api.Snap = StuckTransition(1, 0);
        LadderTests.TickUntil(env, () => L4Escalates(env) > 0, 900, "L4 in the day transition");
        Check.Equal("day_transition_players_online", env.Engine.Recovery!.NoRestartReason, "capped");
        var l4At = env.Clock.UtcNow;
        // 20 minutes of a farmhand joining and leaving (never 0 online) and ready counts moving.
        int i = 0;
        while (env.Clock.UtcNow < l4At.AddMinutes(20))
        {
            i++;
            env.Api.Snap = StuckTransition(i % 2 == 0 ? 1 : 2, i % 3);
            env.Tick(120);
        }
        Check.True(env.Engine.RecoveryActive && env.Engine.Recovery!.Level == RecoveryLevel.L4, "still held at L4");
        Check.Equal(0, env.Of(EventTypes.RecoveryEnd).Count, "not ended by player or ready count changes");
        Check.Equal(1, L4Escalates(env), "one L4 escalate");

        // The day transition finishes (base state changes): the episode ends as recovered.
        env.Api.Snap = Snapshots.Active(2, dayNumber: 6);
        LadderTests.TickUntil(env, () => !env.Engine.RecoveryActive, 15, "ended by the base-state change");
        Check.Equal("recovered", (string?)env.Of(EventTypes.RecoveryEnd).Single().D("outcome"), "recovered");
    }

    [Test]
    public static void HeldL4StillEndsOnScreenOrBaseStateChange()
    {
        // Screen change (another menu) during the held L4: ended at once.
        using (var env = new Env(c => { c.Autopilot.Enabled = false; c.Recovery.AllowRestart = false; }, LadderTests.CloseRule))
        {
            env.Api.Snap = StuckWith(1, 0);
            LadderTests.TickUntil(env, () => L4Escalates(env) > 0, 300, "L4");
            env.Tick(30);
            env.Api.Snap = StuckWith(2, 1, "OtherMenu");
            env.Tick();
            var end = env.Of(EventTypes.RecoveryEnd).Single();
            Check.Equal("situation_changed", (string?)end.D("outcome"), "screen change");
            Check.Equal(true, end.D("screenChanged") is bool b && b, "screenChanged");
        }
        // Festival cap: the box goes away (festival back to normal): recovered within the healthy hold.
        using (var env = new Env(c => c.Autopilot.Enabled = false, LadderTests.CloseRule))
        {
            env.Api.Snap = StuckFestival(2, 0);
            LadderTests.TickUntil(env, () => L4Escalates(env) > 0, 600, "festival L4");
            env.Tick(60);
            env.Api.Snap = LadderTests.Festival(2);
            LadderTests.TickUntil(env, () => !env.Engine.RecoveryActive, 10, "recovered");
            Check.Equal("recovered", (string?)env.Of(EventTypes.RecoveryEnd).Single().D("outcome"), "recovered");
        }
        // Host back to normal (menu closed): recovered within the healthy hold.
        using (var env = new Env(c => { c.Autopilot.Enabled = false; c.Recovery.AllowRestart = false; }, LadderTests.CloseRule))
        {
            env.Api.Snap = StuckWith(1, 0);
            LadderTests.TickUntil(env, () => L4Escalates(env) > 0, 300, "L4");
            env.Tick(30);
            env.Api.Snap = Snapshots.Active(2);
            env.Tick();
            // The menu going away is also a screen change, so the wait ends on this very tick.
            Check.False(env.Engine.RecoveryActive, "ended at once");
            Check.Equal("situation_changed", (string?)env.Of(EventTypes.RecoveryEnd).Single().D("outcome"), "ended");
            env.Tick(10);
            Check.Equal(0, env.Of(EventTypes.RecoveryStart).Count(e => e.At > env.Of(EventTypes.RecoveryEnd).Single().At),
                "no new episode for a healthy host");
            Check.Equal(HostState.ACTIVE, env.Engine.ReportedState, "ACTIVE");
        }
    }

    [Test]
    public static void HoldOffAfterHeldL4IgnoresPlayersButEndsOnScreenChange()
    {
        using var env = new Env(c =>
        {
            c.Autopilot.Enabled = false;
            c.Recovery.AllowRestart = false;
            c.Recovery.HoldMaxMinutes = 30;
        }, LadderTests.CloseRule);
        env.Api.Snap = StuckWith(1, 0);
        LadderTests.TickUntil(env, () => env.Of(EventTypes.RecoveryEnd).Count > 0, 40 * 60, "hold_timeout");
        var end = env.Of(EventTypes.RecoveryEnd).Single();
        Check.Equal("hold_timeout", (string?)end.D("outcome"), "hold_timeout");
        int starts = env.Of(EventTypes.RecoveryStart).Count;

        // 25 minutes of players joining and leaving inside the 30-minute hold-off: no new episode.
        Churn(env, end.At.AddMinutes(25));
        Check.Equal(starts, env.Of(EventTypes.RecoveryStart).Count, "no new episode during the hold-off");
        Check.Equal(HostState.STUCK, env.Engine.ReportedState, "shown as STUCK");

        // A screen change ends the hold-off: the new screen gets its own episode once it is stuck.
        env.Api.Snap = Snapshots.Menu("OtherMenu", 2);
        LadderTests.TickUntil(env, () => env.Of(EventTypes.RecoveryStart).Count > starts, 120, "new episode after a screen change");
    }

    [Test]
    public static void NormalClimbStillCountsPlayerChangesAsProgress()
    {
        // L0..L3 are not a held wait: any progress-signature change resets the level timer.
        using var env = new Env(c => { c.Autopilot.Enabled = false; c.Recovery.AllowRestart = false; }, "{\"version\":3,\"rules\":[]}");
        env.Api.Snap = StuckWith(1, 0);
        LadderTests.TickUntil(env, () => env.Engine.RecoveryActive, 60, "episode");
        var level = env.Engine.Recovery!.Level;
        for (int i = 0; i < 30; i++)
        {
            env.Api.Snap = StuckWith(i % 2 == 0 ? 2 : 1, 0);
            env.Tick(2);
        }
        Check.True(env.Engine.RecoveryActive, "still recovering");
        Check.Equal(level, env.Engine.Recovery!.Level, "no level up while players keep changing");
        Check.Equal(0, L4Escalates(env), "no escalate");
    }
}
