// Copyright (c) 2026 Puppy Stardew Server Contributors. MIT License.
using System;
using System.Collections.Generic;
using System.Linq;
using HostGuard.Core;

namespace HostGuard.Core.Tests;

/// <summary>
/// Review round 8. The round-7 "new highest ready count restarts the hold timer" rule (L4 held by
/// the day-transition-with-players cap) must only restart the Recovery.HoldMaxMinutes timer, not
/// move the start of the wait: in watchdog-only mode the wait at L4 before a restart
/// (Recovery.WatchdogL4HoldMinutes) counts from the real start of the wait, so once the cap is
/// lifted (all players left) the restart is not put off again.
/// </summary>
public static class ReviewRound8Tests
{
    private static GameSnapshot Transition(int online, int ready)
    {
        var s = Snapshots.Active(online);
        s.DayTransition = true;
        s.MenuType = "SaveGameMenu";
        s.ReadyChecks = new List<ReadyCheckInfo>
        {
            new ReadyCheckInfo { Name = "sleep", ReadyCount = ready, RequiredCount = online, IsSleep = true },
        };
        return s;
    }

    /// <summary>
    /// Watchdog-only, held at L4 by "day_transition_players_online" for 21 minutes, then (when
    /// <paramref name="rise"/>) one more player gets ready, then all players leave: seconds from
    /// the cap being lifted to restart_requested.
    /// </summary>
    private static double SecondsFromCapLiftToRestart(bool rise)
    {
        using var env = new Env(c => { c.Autopilot.Enabled = false; c.Recovery.HoldMaxMinutes = 30; });
        env.Engine.SetWatchdogOnly(SelfCheck.ReasonEssentialReadsFailing, new[] { "read:menu" });
        env.Api.Snap = Transition(2, 0);
        LadderTests.TickUntil(env, () => env.Engine.Recovery?.Level == RecoveryLevel.L4, 1200, "L4");
        env.Tick();
        Check.Equal("day_transition_players_online", env.Engine.Recovery!.NoRestartReason, "capped");
        Check.True(env.Engine.Recovery!.HoldStartedUtc != null, "hold started");
        var holdStart = env.Engine.Recovery!.HoldStartedUtc!.Value;
        env.Tick(60 * 20);
        if (rise)
        {
            env.Api.Snap = Transition(2, 1);
        }
        env.Tick(60);
        Check.True(env.Engine.RecoveryActive && env.Engine.Recovery!.Level == RecoveryLevel.L4, "still held at L4");
        // The wait's start is not moved by the new high (only the hold-timeout timer is).
        Check.Equal<DateTime?>(holdStart, env.Engine.Recovery!.HoldStartedUtc, "HoldStartedUtc is the wait's real start");
        env.Api.Snap = Transition(0, 0);
        env.Tick();
        var lifted = env.Clock.UtcNow;
        Check.True(env.Of(EventTypes.AutopilotAction).Any(e => (string?)e.D("result") == "restart_cap_lifted"), "cap lifted");
        LadderTests.TickUntil(env, () => env.Of(EventTypes.RestartRequested).Count > 0, 900, "restart");
        return (env.Of(EventTypes.RestartRequested).Single().At - lifted).TotalSeconds;
    }

    /// <summary>
    /// The reviewer's probe. Before the fix the ready rise moved HoldStartedUtc, so the restart
    /// came about four minutes after the cap was lifted (WatchdogL4HoldMinutes from the rise)
    /// instead of at once (the wait had already lasted 21 minutes, longer than 5).
    /// </summary>
    [Test]
    public static void WatchdogWaitAfterCapLiftCountsFromRealHoldStart()
    {
        var without = SecondsFromCapLiftToRestart(false);
        var with = SecondsFromCapLiftToRestart(true);
        Check.True(without < 10, "no rise: restart at once after the cap is lifted: " + without);
        Check.True(with < 10, "ready rise: restart at once after the cap is lifted too: " + with);
    }

    /// <summary>
    /// The ready-count rule still restarts only the hold-timeout timer: the hold_timeout comes
    /// HoldMaxMinutes after the last rise, while HoldStartedUtc stays at the start of the wait.
    /// (A synthetic snapshot, see the note on the round-7 ready-count tests: unverified in a real game.)
    /// </summary>
    [Test]
    public static void ReadyRiseMovesOnlyTheHoldTimeoutTimer()
    {
        using var env = new Env(c => { c.Autopilot.Enabled = false; c.Recovery.HoldMaxMinutes = 30; });
        env.Api.Snap = Transition(4, 0);
        LadderTests.TickUntil(env, () => env.Engine.Recovery?.Level == RecoveryLevel.L4, 1200, "L4");
        env.Tick();
        var start = env.Engine.Recovery!.HoldStartedUtc!.Value;
        env.Tick(60 * 20);
        env.Api.Snap = Transition(4, 1);
        env.Tick();
        var rise = env.Clock.UtcNow;
        Check.Equal<DateTime?>(start, env.Engine.Recovery!.HoldStartedUtc, "wait start unchanged");
        LadderTests.TickUntil(env, () => env.Of(EventTypes.RecoveryEnd).Count > 0, 40 * 60, "hold_timeout");
        var end = env.Of(EventTypes.RecoveryEnd).Single();
        Check.Equal("hold_timeout", (string?)end.D("outcome"), "hold_timeout");
        var mins = (end.At - rise).TotalMinutes;
        Check.True(mins >= 30 && mins < 31, "30 minutes after the rise: " + mins);
    }
}
