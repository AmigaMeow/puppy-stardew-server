// Copyright (c) 2026 Puppy Stardew Server Contributors. MIT License.
using System;
using System.Collections.Generic;
using System.Linq;
using HostGuard.Core;

namespace HostGuard.Core.Tests;

/// <summary>
/// Review round 7. (1) When the L5 step finds that this game process already asked for a restart
/// that never came (already_requested), the wait at L5 and the hold-off after restart_not_done
/// end early only on a base-state or screen change, not on players joining or leaving or ready
/// counts, and the L4 "escalated" chat notice for already_requested is said once per game day and
/// save. (2) While held at L4 by the day-transition-with-players cap, a new highest ready count
/// restarts the Recovery.HoldMaxMinutes timer, so slow farmhands do not cause a false hold_timeout.
/// The (2) tests use synthetic snapshots; whether a real day transition ever shows a rising ready
/// count is unverified (probably not: the players online are likely all sleep-ready already).
/// </summary>
public static class ReviewRound7Tests
{
    private const string EscalatedText = "房主没能自己恢复，已经通知管理员。";

    private static GameSnapshot StuckWith(int online, int readyCount, string menu = "StuckMenu")
    {
        var s = Snapshots.Menu(menu, online);
        s.ReadyChecks = new List<ReadyCheckInfo>
        {
            new ReadyCheckInfo { Name = "sleep", ReadyCount = readyCount, RequiredCount = online, IsSleep = true },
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

    private static int L4Escalates(Env env) =>
        env.Of(EventTypes.Escalate).Count(e => (string?)e.D("level") == "L4" && (string?)e.D("reason") != "hold_timeout");

    private static List<string?> Ends(Env env) =>
        env.Of(EventTypes.RecoveryEnd).Select(e => (string?)e.D("outcome")).ToList();

    // ------------------------------------------------------------------ finding 1

    /// <summary>
    /// The reviewer's scenario: the first L5 asks for a restart that never comes; for two hours a
    /// player joins or leaves and the ready count moves every two minutes on an unchanged screen.
    /// Before the fix: about 53 L4 escalates and 108 chat lines (19 / 40 in watchdog-only mode).
    /// </summary>
    [Test]
    public static void AlreadyRequestedWaitIgnoresPlayersComingAndGoing()
    {
        foreach (var watchdog in new[] { false, true })
        {
            using var env = new Env(c => { c.Autopilot.Enabled = false; c.Recovery.HoldMaxMinutes = 30; }, LadderTests.CloseRule);
            if (watchdog)
            {
                env.Engine.SetWatchdogOnly(SelfCheck.ReasonEssentialReadsFailing, new[] { "read:menu" });
            }
            var tag = " (watchdog " + watchdog + ")";
            env.Api.Snap = StuckWith(1, 0);
            LadderTests.TickUntil(env, () => env.Of(EventTypes.RestartRequested).Count > 0, 900, "first L5" + tag);
            var start = env.Clock.UtcNow;
            while (env.Clock.UtcNow < start.AddMinutes(120))
            {
                var k = (int)((env.Clock.UtcNow - start).TotalSeconds / 120);
                env.Api.Snap = StuckWith(k % 2 == 0 ? 1 : 2, k % 3 == 0 ? 0 : 1);
                env.Tick();
            }
            var l4 = L4Escalates(env);
            Check.True(l4 >= 2 && l4 <= 4, "L4 escalates bounded: " + l4 + tag);
            Check.True(env.Of(EventTypes.Escalate).Any(e => (string?)e.D("restartRefusal") == "already_requested"),
                "later episodes find the restart already asked for" + tag);
            var ends = Ends(env);
            Check.False(ends.Contains("situation_changed"), "players coming and going never end the L5 wait" + tag);
            Check.True(ends.Contains("restart_not_done"), "RestartWaitMaxMinutes still ends it" + tag);
            Check.Equal(1, env.Of(EventTypes.RestartRequested).Count, "never a second request" + tag);
            Check.True(env.Api.Said.Count(t => t == EscalatedText) <= 2, "notice_escalated bounded" + tag);
            Check.True(env.Api.Said.Count <= 12, "all chat notices bounded: " + env.Api.Said.Count + tag);
        }
    }

    /// <summary>The already_requested L5 wait still ends on a real screen change.</summary>
    [Test]
    public static void AlreadyRequestedWaitEndsOnScreenChange()
    {
        using var env = new Env(c => { c.Autopilot.Enabled = false; c.Recovery.HoldMaxMinutes = 30; }, LadderTests.CloseRule);
        env.Api.Snap = StuckWith(1, 0);
        LadderTests.TickUntil(env, () => Ends(env).Contains("restart_not_done"), 3600, "first restart_not_done");
        LadderTests.TickUntil(env, () => env.Of(EventTypes.AutopilotAction)
            .Any(e => (string?)e.D("result") == "restart_already_requested"), 3 * 3600, "second L5 finds it already asked");
        Check.True(env.Engine.RecoveryActive && env.Engine.Recovery!.Level == RecoveryLevel.L5, "waiting at L5");
        Check.False(env.Engine.Recovery!.RestartPending, "no restart pending");
        Check.True(env.Engine.Recovery!.ScreenOnlyHold, "screen-only wait");
        int ended = Ends(env).Count;
        env.Api.Snap = StuckWith(2, 1);
        env.Tick(30);
        Check.Equal(ended, Ends(env).Count, "player and ready changes do not end it");
        env.Api.Snap = StuckWith(2, 1, "OtherMenu");
        env.Tick(2);
        Check.Equal("situation_changed", Ends(env).Last(), "a screen change ends it");
    }

    /// <summary>
    /// After the restart this process asked for never came (restart_not_done), players joining
    /// and leaving during the hold-off do not start a new episode (the next one could not get a
    /// restart either); before the fix the hold-off ended on the first progress change.
    /// </summary>
    [Test]
    public static void HoldOffAfterRestartNotDoneIgnoresPlayersComingAndGoing()
    {
        using var env = new Env(c => { c.Autopilot.Enabled = false; c.Recovery.HoldMaxMinutes = 30; }, LadderTests.CloseRule);
        env.Api.Snap = StuckWith(1, 0);
        LadderTests.TickUntil(env, () => env.Of(EventTypes.RecoveryEnd).Count > 0, 3600, "restart_not_done");
        var end = env.Of(EventTypes.RecoveryEnd).Single();
        Check.Equal("restart_not_done", (string?)end.D("outcome"), "restart did not come");
        int starts = env.Of(EventTypes.RecoveryStart).Count;
        int i = 0;
        while (env.Clock.UtcNow < end.At.AddMinutes(25))
        {
            i++;
            env.Api.Snap = StuckWith(i % 2 == 0 ? 1 : 2, i % 3);
            env.Tick(60);
        }
        Check.Equal(starts, env.Of(EventTypes.RecoveryStart).Count, "no new episode during the hold-off");
        Check.Equal(HostState.STUCK, env.Engine.ReportedState, "shown as STUCK");

        // A screen change still ends the hold-off.
        env.Api.Snap = StuckWith(2, 0, "OtherMenu");
        LadderTests.TickUntil(env, () => env.Of(EventTypes.RecoveryStart).Count > starts, 300, "new episode after a screen change");
    }

    /// <summary>
    /// No churn at all: every cycle (restart_not_done, hold-off, new episode) writes its L4
    /// escalate, but the chat notice for an already_requested L4 is said once per game day and save.
    /// </summary>
    [Test]
    public static void AlreadyRequestedNoticeOncePerDayAndSave()
    {
        using var env = new Env(c => { c.Autopilot.Enabled = false; c.Recovery.HoldMaxMinutes = 30; }, LadderTests.CloseRule);
        env.Api.Snap = StuckWith(1, 0);
        LadderTests.TickUntil(env, () => env.Of(EventTypes.Escalate)
            .Count(e => (string?)e.D("restartRefusal") == "already_requested") >= 3, 6 * 3600, "three already_requested escalates");
        // First L4 (restart asked for) + first already_requested L4; nothing for the later ones.
        Check.Equal(2, env.Api.Said.Count(t => t == EscalatedText), "notice_escalated once for already_requested");
        Check.Equal(1, env.Of(EventTypes.RestartRequested).Count, "one request");
    }

    // ------------------------------------------------------------------ finding 2

    /// <summary>
    /// The reviewer's scenario, with a SYNTHETIC snapshot: 8 players in the day transition, one
    /// more gets ready every four minutes (7 of 8 after 28 minutes). Before the fix: a false
    /// hold_timeout at 30 minutes. This tests the ladder logic only and does not model the real
    /// game: in a real day transition the players online are probably all sleep-ready already, so
    /// the game likely never shows such a snapshot (unverified; see docs/hostguard/testing.md §19).
    /// </summary>
    [Test]
    public static void SyntheticReadyRiseInDayTransitionRestartsHoldTimer()
    {
        using var env = new Env(c => { c.Autopilot.Enabled = false; c.Recovery.HoldMaxMinutes = 30; });
        env.Api.Snap = StuckTransition(8, 0);
        LadderTests.TickUntil(env, () => L4Escalates(env) > 0, 1200, "L4");
        Check.Equal("day_transition_players_online", env.Engine.Recovery!.NoRestartReason, "capped");
        var at = env.Clock.UtcNow;
        int ready = 0;
        DateTime lastRise = at;
        while (env.Clock.UtcNow < at.AddMinutes(32))
        {
            if (((int)(env.Clock.UtcNow - at).TotalSeconds) % 240 == 0 && ready < 7)
            {
                ready++;
                lastRise = env.Clock.UtcNow;
            }
            env.Api.Snap = StuckTransition(8, ready);
            env.Tick();
        }
        Check.Equal(0, env.Of(EventTypes.RecoveryEnd).Count, "no false hold_timeout while players get ready");
        Check.True(env.Engine.RecoveryActive && env.Engine.Recovery!.Level == RecoveryLevel.L4, "still held at L4");
        Check.Equal(1, L4Escalates(env), "one L4 escalate");

        // Nobody gets ready any more: the hold timeout comes 30 minutes after the last rise.
        LadderTests.TickUntil(env, () => env.Of(EventTypes.RecoveryEnd).Count > 0, 40 * 60, "hold_timeout");
        Check.Equal("hold_timeout", Ends(env).Single(), "hold_timeout");
        var mins = (env.Of(EventTypes.RecoveryEnd).Single().At - lastRise).TotalMinutes;
        Check.True(mins >= 30 && mins < 31, "30 minutes after the last rise: " + mins);
    }

    /// <summary>
    /// (Synthetic snapshots, like the test above.) Only a new highest ready count restarts the timer: one farmhand who gets ready, leaves and
    /// comes back again and again (players joining or leaving alone) does not put the hold timeout off.
    /// </summary>
    [Test]
    public static void DayTransitionReadyChurnDoesNotPutOffHoldTimeout()
    {
        using var env = new Env(c => { c.Autopilot.Enabled = false; c.Recovery.HoldMaxMinutes = 30; });
        env.Api.Snap = StuckTransition(2, 0);
        LadderTests.TickUntil(env, () => L4Escalates(env) > 0, 1200, "L4");
        var at = env.Clock.UtcNow;
        int i = 0;
        while (env.Clock.UtcNow < at.AddMinutes(45) && env.Of(EventTypes.RecoveryEnd).Count == 0)
        {
            i++;
            // 2 online / 1 ready, then 1 online / 0 ready, then 2 online / 0 ready, ...
            env.Api.Snap = i % 3 == 0 ? StuckTransition(2, 1) : StuckTransition(i % 3 == 1 ? 1 : 2, 0);
            env.Tick(60);
        }
        var end = env.Of(EventTypes.RecoveryEnd).Single();
        Check.Equal("hold_timeout", (string?)end.D("outcome"), "hold_timeout");
        Check.True((end.At - at).TotalMinutes <= 34, "at most one restart of the timer: " + (end.At - at).TotalMinutes);
        Check.Equal(1, L4Escalates(env), "one L4 escalate");
    }
}
