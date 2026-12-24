// Copyright (c) 2026 Puppy Stardew Server Contributors. MIT License.
using System;
using System.Collections.Generic;
using System.Linq;
using HostGuard.Core;

namespace HostGuard.Core.Tests;

public static class StateTests
{
    private static HostState? C(GameSnapshot? s) => StateTracker.Classify(s);

    [Test]
    public static void StateNamesMatchContract()
    {
        var contract = "BOOT TITLE LOADING IDLE_PAUSED ACTIVE WAIT_SLEEP DAY_TRANSITION IN_MENU IN_EVENT IN_FESTIVAL IN_MINIGAME STUCK RECOVERING SAFE_MODE".Split(' ');
        Check.Seq(contract, HostStates.AllNames, "state names");
    }

    [Test]
    public static void Classification()
    {
        Check.Equal(null, C(null), "null snapshot");
        Check.Equal(HostState.BOOT, C(new GameSnapshot { Phase = GamePhase.Boot }), "boot");
        Check.Equal(HostState.TITLE, C(Snapshots.Title()), "title");
        Check.Equal(HostState.LOADING, C(new GameSnapshot { Phase = GamePhase.Loading }), "loading");
        var s = Snapshots.Active(1);
        s.NetReady = false;
        Check.Equal(HostState.LOADING, C(s), "net not ready");
        Check.Equal(HostState.ACTIVE, C(Snapshots.Active(2)), "active");
        Check.Equal(HostState.IDLE_PAUSED, C(Snapshots.Active(0)), "nobody online");
        s = Snapshots.Menu("ShippingMenu", 0);
        s.IsPaused = true;
        Check.Equal(HostState.IDLE_PAUSED, C(s), "paused with nobody online beats menu");
        Check.Equal(HostState.IN_MENU, C(Snapshots.Menu("ShippingMenu")), "menu");
        s = Snapshots.Active(1);
        s.DialogueUp = true;
        Check.Equal(HostState.IN_MENU, C(s), "dialogue");
        s = Snapshots.Menu("X");
        s.DayTransition = true;
        Check.Equal(HostState.DAY_TRANSITION, C(s), "day transition beats menu");
        s = Snapshots.Menu("X");
        s.EventId = "e1";
        Check.Equal(HostState.IN_EVENT, C(s), "event beats menu");
        s.InFestival = true;
        Check.Equal(HostState.IN_FESTIVAL, C(s), "festival beats event");
        s.Minigame = "FishingGame";
        Check.Equal(HostState.IN_MINIGAME, C(s), "minigame beats festival");
        s = Snapshots.Active(1);
        s.InBed = true;
        Check.Equal(HostState.WAIT_SLEEP, C(s), "in bed with players");
        s = Snapshots.Menu("ReadyCheckDialog");
        s.ReadyChecks = new List<ReadyCheckInfo> { new ReadyCheckInfo { Name = "sleep", IsSleep = true, HostReady = true, ReadyCount = 1, RequiredCount = 2 } };
        Check.Equal(HostState.WAIT_SLEEP, C(s), "host ready to sleep, waiting dialog is not IN_MENU");
    }

    [Test]
    public static void InExitNeedsTwoSeconds()
    {
        var t = new StateTracker(new ThresholdsConfig());
        var now = new DateTime(2026, 1, 1, 0, 0, 0, DateTimeKind.Utc);
        t.Update(Snapshots.Menu("M"), now);
        Check.Equal(HostState.IN_MENU, t.BaseState, "in menu");
        t.Update(Snapshots.Active(1), now.AddSeconds(1));
        Check.Equal(HostState.IN_MENU, t.BaseState, "held 0 s");
        t.Update(Snapshots.Active(1), now.AddSeconds(2));
        Check.Equal(HostState.IN_MENU, t.BaseState, "held 1 s");
        t.Update(Snapshots.Active(1), now.AddSeconds(3));
        Check.Equal(HostState.ACTIVE, t.BaseState, "after 2 s");
    }

    [Test]
    public static void StuckAfterThresholdAndProgressResets()
    {
        var t = new StateTracker(new ThresholdsConfig());
        var now = new DateTime(2026, 1, 1, 0, 0, 0, DateTimeKind.Utc);
        var s = Snapshots.Menu("M");
        for (int i = 0; i <= 9; i++)
        {
            s.Date!.Time = 900 + i * 10; // the clock running is not progress in a menu
            t.Update(s, now.AddSeconds(i));
            Check.Equal(null, t.StuckReason(now.AddSeconds(i)), "not stuck at " + i);
        }
        t.Update(s, now.AddSeconds(10));
        Check.Equal("no_progress", t.StuckReason(now.AddSeconds(10)), "stuck at 10 s");
        s.DialogueHash = "other";
        t.Update(s, now.AddSeconds(11));
        Check.Equal(null, t.StuckReason(now.AddSeconds(11)), "progress resets");
        Check.Equal(0.0, t.NoProgressSeconds(now.AddSeconds(11)), "no-progress back to 0");
    }

    [Test]
    public static void ThresholdsPerState()
    {
        var th = new ThresholdsConfig();
        var t = new StateTracker(th);
        Check.Equal(10, t.ThresholdSeconds(HostState.IN_MENU), "menu");
        Check.Equal(30, t.ThresholdSeconds(HostState.IN_EVENT), "event");
        Check.Equal(60, t.ThresholdSeconds(HostState.IN_FESTIVAL), "festival");
        Check.Equal(20, t.ThresholdSeconds(HostState.IN_MINIGAME), "minigame");
        Check.Equal(45, t.ThresholdSeconds(HostState.DAY_TRANSITION), "transition");
        Check.Equal(120, t.ThresholdSeconds(HostState.LOADING), "loading");
        Check.Equal(null, t.ThresholdSeconds(HostState.WAIT_SLEEP), "wait sleep never by threshold");
        Check.Equal(null, t.ThresholdSeconds(HostState.ACTIVE), "active");
    }

    [Test]
    public static void WaitSleepOnlyStuckWhenAllReady()
    {
        var t = new StateTracker(new ThresholdsConfig());
        var now = new DateTime(2026, 1, 1, 0, 0, 0, DateTimeKind.Utc);
        var s = Snapshots.Active(2);
        s.InBed = true;
        var check = new ReadyCheckInfo { Name = "sleep", IsSleep = true, HostReady = true, ReadyCount = 2, RequiredCount = 3 };
        s.ReadyChecks = new List<ReadyCheckInfo> { check };
        for (int i = 0; i < 100; i++)
        {
            t.Update(s, now.AddSeconds(i));
        }
        Check.Equal(HostState.WAIT_SLEEP, t.BaseState, "wait sleep");
        Check.Equal(null, t.StuckReason(now.AddSeconds(99)), "players not ready: never stuck");
        check.ReadyCount = 3;
        t.Update(s, now.AddSeconds(100));
        t.Update(s, now.AddSeconds(114));
        Check.Equal(null, t.StuckReason(now.AddSeconds(114)), "14 s all ready");
        t.Update(s, now.AddSeconds(115));
        Check.Equal("all_ready_no_new_day", t.StuckReason(now.AddSeconds(115)), "15 s all ready");
    }

    [Test]
    public static void EngineReportsTitleAndStateChanges()
    {
        using var env = new Env();
        env.Api.Snap = Snapshots.Title();
        env.Tick();
        Check.Equal(HostState.TITLE, env.Engine.ReportedState, "title");
        env.Api.Snap = Snapshots.Active(1);
        env.Tick();
        Check.Equal(HostState.ACTIVE, env.Engine.ReportedState, "active");
        var changes = env.Of(EventTypes.StateChange);
        Check.Equal("TITLE", changes.Last().E.From, "from");
        Check.Equal("ACTIVE", changes.Last().E.To, "to");
    }

    [Test]
    public static void MonitorOffMeansNoInputButStateFile()
    {
        using var env = new Env(c => c.Monitor.Enabled = false, "{\"version\":3,\"rules\":[{\"id\":\"m\",\"match\":{\"menuType\":\"M\"},\"action\":{\"type\":\"confirm_menu\"}}]}");
        env.Api.Snap = Snapshots.Menu("M");
        env.Tick(30);
        Check.Equal(0, env.Api.Calls.Count, "no game calls");
        Check.Equal(HostState.IN_MENU, env.Engine.ReportedState, "still classified");
        Check.True(System.IO.File.Exists(env.Dir.Paths.StateFile), "state file written");
        Check.Equal(0, env.Of(EventTypes.RecoveryStart).Count, "no recovery");
    }
}
