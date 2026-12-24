// Copyright (c) 2026 Puppy Stardew Server Contributors. MIT License.
using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using HostGuard.Core;

namespace HostGuard.Core.Tests;

public static class LadderTests
{
    public const string CloseRule = "{\"version\":3,\"rules\":[{\"id\":\"stuck-close\",\"match\":{\"menuType\":\"StuckMenu\"},\"action\":{\"type\":\"close_menu\"}}]}";

    /// <summary>Tick until the condition holds (max n ticks).</summary>
    public static void TickUntil(Env env, Func<bool> cond, int max, string what)
    {
        for (int i = 0; i < max; i++)
        {
            if (cond())
            {
                return;
            }
            env.Tick();
        }
        Check.True(cond(), "reached: " + what);
    }

    private static List<(string Level, DateTime At)> Levels(Env env) =>
        env.Of(EventTypes.AutopilotAction).Where(e => e.E.Action == "recovery_level").Select(e => ((string)e.D("level")!, e.At)).ToList();

    [Test]
    public static void FullLadderL0ToL5()
    {
        using var env = new Env(c => c.Autopilot.Enabled = false, CloseRule);
        env.Api.Snap = Snapshots.Menu("StuckMenu");
        TickUntil(env, () => env.Of(EventTypes.RestartRequested).Count > 0, 200, "restart requested");

        var stuckAt = env.Of(EventTypes.RecoveryStart).Single().At;
        var levels = Levels(env);
        Check.Seq(new[] { "L0", "L1", "L2", "L3", "L4", "L5" }, levels.Select(l => l.Level), "levels in order");
        // L0 waits 3 s; L1 runs its rule step then waits 10 s; L2 runs 3 steps then waits 15 s;
        // L3 runs warp then waits 15 s; L4 goes on to L5 at the next tick.
        Check.Seq(new[] { 0.0, 3, 14, 32, 48, 49 }, levels.Select(l => (l.At - stuckAt).TotalSeconds), "level timing");
        Check.Seq(new[] { "CloseMenu", "CloseMenu", "PressKey:Escape", "PressKey:Enter", "WarpHostToBed" },
            env.Api.Calls.Where(c => c != "ChatSay"), "game calls");
        Check.Equal(1, env.Of(EventTypes.Escalate).Count, "escalate at L4");
        Check.Equal(1, env.Of(EventTypes.RuleHit).Count(e => e.E.Rule == "stuck-close"), "L1 used the rule");
        var rr = env.Of(EventTypes.RestartRequested).Single();
        Check.Equal("recovery_l5", rr.D("reason"), "restart reason");
        Check.Equal(HostState.RECOVERING, env.Engine.ReportedState, "recovering while waiting for restart");
        Check.Equal(HostState.STUCK.Name(), env.Of(EventTypes.StateChange).Select(e => e.E.To).First(t => t == "STUCK" || t == "RECOVERING"), "STUCK shown first");
        Check.True(env.Engine.SafeMode.PendingAfterRestart, "safe mode pending after L5");
        Check.True(env.Api.Said.Count > 0, "players were told");
    }

    [Test]
    public static void NoRestartWhenNotAllowed()
    {
        using var env = new Env(c => { c.Autopilot.Enabled = false; c.Recovery.AllowRestart = false; }, CloseRule);
        env.Api.Snap = Snapshots.Menu("StuckMenu");
        env.Tick(200);
        Check.Equal(0, env.Of(EventTypes.RestartRequested).Count, "no restart");
        Check.Equal(RecoveryLevel.L4, env.Engine.Recovery!.Level, "stays at L4");
        Check.Equal(1, env.Of(EventTypes.Escalate).Count, "escalated once");
    }

    [Test]
    public static void RecoveryDisabledOnlyNotifies()
    {
        using var env = new Env(c => { c.Autopilot.Enabled = false; c.Recovery.Enabled = false; }, CloseRule);
        env.Api.Snap = Snapshots.Menu("StuckMenu");
        env.Tick(60);
        Check.Equal(0, env.Api.Calls.Count(c => c != "ChatSay"), "no game input");
        Check.Equal(HostState.STUCK, env.Engine.ReportedState, "reported STUCK");
        Check.Equal(1, env.Of(EventTypes.Escalate).Count, "one escalate");
        Check.Equal(1, env.Of(EventTypes.FingerprintNew).Count, "fingerprint recorded once");
    }

    [Test]
    public static void RecoversAndEnds()
    {
        using var env = new Env(c => c.Autopilot.Enabled = false, CloseRule);
        env.Api.Snap = Snapshots.Menu("StuckMenu");
        env.Api.After = name =>
        {
            if (name == "CloseMenu")
            {
                env.Api.Snap!.MenuType = null;
            }
        };
        TickUntil(env, () => env.Of(EventTypes.RecoveryEnd).Count > 0, 60, "recovery end");
        Check.Equal("recovered", env.Of(EventTypes.RecoveryEnd).Single().D("outcome"), "outcome");
        Check.Equal("L1", env.Of(EventTypes.RecoveryEnd).Single().D("highestLevel"), "fixed at L1");
        env.Tick();
        Check.Equal(HostState.ACTIVE, env.Engine.ReportedState, "back to ACTIVE");
        Check.Equal(1, env.Api.Calls.Count(c => c == "CloseMenu"), "one close");
    }

    [Test]
    public static void RepeatFingerprintRaisesStartLevel()
    {
        using var env = new Env(c => c.Autopilot.Enabled = false, CloseRule, start: false);
        var snap = Snapshots.Menu("StuckMenu");
        var store = new FingerprintStore(env.Dir.Paths.FingerprintsFile);
        var key = FingerprintKey.From(HostState.IN_MENU, snap);
        store.Record(key, env.Clock.UtcNow.AddHours(-2), 3, null, null, null);
        store.Record(key, env.Clock.UtcNow.AddHours(-1), 3, null, null, null);
        store.Save();
        env.Engine.Start();
        env.Api.Snap = snap;
        TickUntil(env, () => env.Of(EventTypes.RecoveryStart).Count > 0, 30, "stuck");
        var rep = env.Of(EventTypes.FingerprintRepeated);
        Check.Equal(1, rep.Count, "fingerprint_repeated written");
        Check.Equal(key.Id(), rep[0].E.FingerprintId, "same id");
        Check.Equal(0, env.Of(EventTypes.FingerprintNew).Count, "not new");
        Check.Equal("L1", env.Of(EventTypes.RecoveryStart).Single().D("level"), "start level raised to L1");
    }

    [Test]
    public static void ForceLevelL3Warps()
    {
        using var env = new Env(c => c.Autopilot.Enabled = false);
        env.Api.Snap = Snapshots.Active(1);
        env.Tick();
        env.SendCommand("f1", "force_level", "{\"level\":\"L3\"}");
        env.Tick(3);
        Check.True(env.Api.Calls.Contains("WarpHostToBed"), "warped even though ACTIVE");
        env.Tick(30);
        Check.False(env.Engine.RecoveryActive, "episode ended");
    }

    [Test]
    public static void SafeModeAfterL5AndLoopStop()
    {
        using var env = new Env(c => c.Autopilot.Enabled = false, CloseRule);
        env.Api.Snap = Snapshots.Menu("StuckMenu");
        TickUntil(env, () => env.Of(EventTypes.RestartRequested).Count > 0, 200, "first L5");
        Check.True(File.Exists(env.Dir.Paths.SafeModeFile), "safe-mode.json written");

        // The Supervisor restarts the game; the save is loaded again on the same game day.
        env.Restart();
        env.Events.Clear();
        env.Api.Calls.Clear();
        env.Api.Snap = Snapshots.Active(1);
        env.Engine.OnSaveLoaded();
        Check.Equal(1, env.Of(EventTypes.SafeModeEnter).Count, "safe mode entered");
        env.Config.Autopilot.Enabled = true;
        env.Tick();
        Check.Equal(HostState.SAFE_MODE, env.Engine.ReportedState, "SAFE_MODE");
        Check.Equal(PolicyValues.Skip, env.Engine.EffectiveFestivalPolicy, "no festivals in safe mode");
        Check.True(env.Api.Calls.Contains("WarpHostToBed"), "host sent to bed");
        Check.True(env.StateJson().RootElement.GetProperty("safeMode").GetBoolean(), "state file safeMode");

        // Stuck again the same day: no second restart.
        env.Config.Autopilot.Enabled = false;
        env.Api.Snap = Snapshots.Menu("StuckMenu");
        TickUntil(env, () => env.Of(EventTypes.Escalate).Any(e => (string?)e.D("reason") == "restart_loop"), 200, "loop detected");
        Check.Equal(0, env.Of(EventTypes.RestartRequested).Count, "no second restart on the same day");
        Check.Equal(EventLevels.Critical, env.Of(EventTypes.Escalate).Last().E.Level, "critical");
    }

    [Test]
    public static void SafeModeExitsAfterCleanDay()
    {
        using var env = new Env(c => c.Autopilot.Enabled = false);
        File.WriteAllText(env.Dir.Paths.SafeModeFile, "{\"active\":false,\"pendingAfterRestart\":true,\"l5\":[]}");
        env.Restart();
        env.Api.Snap = Snapshots.Active(1, dayNumber: 5);
        env.Engine.OnSaveLoaded();
        Check.True(env.Engine.SafeModeActive, "active");
        env.Engine.OnDayStarted();
        Check.True(env.Engine.SafeModeActive, "same day: still active");
        env.Api.Snap = Snapshots.Active(1, dayNumber: 6);
        env.Engine.OnDayStarted();
        Check.False(env.Engine.SafeModeActive, "after one clean day: off");
        Check.Equal(1, env.Of(EventTypes.SafeModeExit).Count, "exit event");
    }

    [Test]
    public static void SafeModeDisabledNeverEnters()
    {
        using var env = new Env(c => c.SafeMode.Enabled = false);
        File.WriteAllText(env.Dir.Paths.SafeModeFile, "{\"active\":false,\"pendingAfterRestart\":true,\"l5\":[]}");
        env.Restart();
        env.Engine.OnSaveLoaded();
        env.Tick(3);
        Check.False(env.Engine.SafeModeActive, "not entered");
        Check.Equal(0, env.Of(EventTypes.SafeModeEnter).Count, "no event");
    }

    public static GameSnapshot Festival(int online)
    {
        var s = Snapshots.Active(online, dayNumber: 13);
        s.Date!.Day = 13;
        s.Location = "Town";
        s.EventId = "festival_spring13";
        s.EventCommandIndex = 4;
        s.IsFestivalEvent = true;
        s.IsFestivalDay = true;
        s.FestivalId = "spring13";
        s.InFestival = true;
        return s;
    }

    [Test]
    public static void StaticFestivalWithPlayersNeverRestarts()
    {
        // Batch 1 parks the host and counts down; the clock is frozen. Nothing changes for 10
        // minutes and that is normal.
        using var env = new Env(null, CloseRule);
        env.Api.Snap = Festival(2);
        env.Tick(600);
        Check.Equal(HostState.IN_FESTIVAL, env.Engine.ReportedState, "still IN_FESTIVAL");
        Check.Equal(0, env.Of(EventTypes.RecoveryStart).Count, "no recovery in a normal festival");
        Check.Equal(0, env.Of(EventTypes.RestartRequested).Count, "no restart");
        Check.Equal(0, env.Api.Calls.Count(c => c != "ChatSay"), "no game input");

        // Past the hard cap (FestivalMaxSeconds, default 3000 s) it counts as stuck, but goes
        // no further than L4.
        env.Tick(2500);
        Check.Equal(1, env.Of(EventTypes.RecoveryStart).Count, "stuck after the hard cap");
        Check.Equal("festival", env.Of(EventTypes.RecoveryStart).Single().D("noRestartReason"), "no-restart reason logged");
        env.Tick(300);
        Check.Equal(0, env.Of(EventTypes.RestartRequested).Count, "never restart_requested in a festival");
        Check.False(Levels(env).Any(l => l.Level == "L5"), "never L5");
        Check.Equal(RecoveryLevel.L4, env.Engine.Recovery!.Level, "waits at L4");
        Check.Equal(1, env.Of(EventTypes.Escalate).Count, "admin told once");
        Check.False(env.Api.Calls.Contains("WarpHostToBed"), "no L3 warp in a festival");
        Check.False(env.Engine.SafeMode.PendingAfterRestart, "no safe mode planned");
    }

    [Test]
    public static void FestivalStuckDialogueAtMostL4()
    {
        using var env = new Env(c => c.Autopilot.Enabled = false, CloseRule);
        var s = Festival(2);
        s.DialogueUp = true;
        s.DialogueHash = "abc123";
        env.Api.Snap = s;
        env.Tick(50);
        Check.Equal(0, env.Of(EventTypes.RecoveryStart).Count, "not stuck before FestivalSeconds");
        env.Tick(400);
        Check.Equal(1, env.Of(EventTypes.RecoveryStart).Count, "stuck dialogue in a festival");
        Check.Equal(0, env.Of(EventTypes.RestartRequested).Count, "no restart");
        Check.Seq(new[] { "L0", "L1", "L2", "L3", "L4" }, Levels(env).Select(l => l.Level), "L3 has nothing to do, then L4, never L5");
        Check.True(env.Api.Calls.Contains("AdvanceDialogue"), "L2 tried to advance the dialogue");
        Check.False(env.Api.Calls.Contains("WarpHostToBed"), "no warp");

        // The box goes away: the festival is back to normal and the episode ends.
        env.Api.Snap = Festival(2);
        LadderTests.TickUntil(env, () => !env.Engine.RecoveryActive, 20, "episode ends");
        Check.Equal("recovered", env.Of(EventTypes.RecoveryEnd).Single().D("outcome"), "recovered");
        env.Tick(600);
        Check.Equal(1, env.Of(EventTypes.RecoveryStart).Count, "no new episode afterwards");
    }

    [Test]
    public static void MenuEpisodeThatEndsInFestivalStopsAtL4()
    {
        // An episode started outside a festival: if the host is in a festival by the time L5
        // would come, it stays at L4.
        using var env = new Env(c => c.Autopilot.Enabled = false, CloseRule);
        env.Api.Snap = Snapshots.Menu("StuckMenu", 2);
        TickUntil(env, () => env.Engine.Recovery?.Level == RecoveryLevel.L3, 200, "L3");
        var f = Festival(2);
        f.MenuType = "StuckMenu";
        env.Api.Snap = f;
        env.Tick(120);
        Check.Equal(0, env.Of(EventTypes.RestartRequested).Count, "no restart in a festival");
        Check.Equal(RecoveryLevel.L4, env.Engine.Recovery!.Level, "held at L4");
        Check.Equal("festival", env.Engine.Recovery.NoRestartReason, "reason");
    }

    [Test]
    public static void DayTransitionWaitingOnPlayersNeverRestarts()
    {
        using var env = new Env(c => c.Autopilot.Enabled = false);
        var s = Snapshots.Active(1);
        s.DayTransition = true;
        s.MenuType = "SaveGameMenu";
        env.Api.Snap = s;
        env.Tick(300);
        Check.Equal(HostState.DAY_TRANSITION, env.Engine.ReportedState, "waiting on a farmhand's shipping screen");
        Check.Equal(0, env.Of(EventTypes.RecoveryStart).Count, "not stuck after 5 minutes with a player online");
        env.Tick(400);
        Check.Equal(1, env.Of(EventTypes.RecoveryStart).Count, "stuck after TransitionWithPlayersSeconds");
        Check.Equal("day_transition_players_online", env.Of(EventTypes.RecoveryStart).Single().D("noRestartReason"), "reason");
        env.Tick(200);
        Check.Equal(0, env.Of(EventTypes.RestartRequested).Count, "never loses the day while players are online");
        Check.False(Levels(env).Any(l => l.Level == "L5"), "never L5");
        Check.Equal(1, env.Of(EventTypes.Escalate).Count, "admin told");
    }

    [Test]
    public static void DayTransitionWithNobodyOnlineStillRestarts()
    {
        using var env = new Env(c => c.Autopilot.Enabled = false);
        var s = Snapshots.Active(0);
        s.DayTransition = true;
        env.Api.Snap = s;
        TickUntil(env, () => env.Of(EventTypes.RestartRequested).Count > 0, 300, "restart with nobody online");
        Check.True(env.Of(EventTypes.RecoveryStart).Single().At - env.Events.First().At < TimeSpan.FromSeconds(60), "normal 45 s threshold");
    }

    [Test]
    public static void SafeModeNotEnteredInTheSameProcess()
    {
        using var env = new Env(c => c.Autopilot.Enabled = false, CloseRule);
        env.Api.Snap = Snapshots.Menu("StuckMenu");
        TickUntil(env, () => env.Of(EventTypes.RestartRequested).Count > 0, 200, "L5");
        Check.True(env.Engine.SafeMode.PendingAfterRestart, "pending");

        // The restart has not happened yet (Supervisor slow or refused); this process keeps
        // running and even loads the save again. No safe mode here.
        env.Api.Snap = Snapshots.Active(1);
        env.Tick(10);
        env.Engine.OnSaveLoaded();
        env.Tick(10);
        Check.False(env.Engine.SafeModeActive, "not in the process that asked for the restart");
        Check.Equal(0, env.Of(EventTypes.SafeModeEnter).Count, "no safe_mode_enter");
        Check.True(env.Engine.SafeMode.PendingAfterRestart, "mark kept for the next process");
        using (var doc = System.Text.Json.JsonDocument.Parse(File.ReadAllText(env.Dir.Paths.SafeModeFile)))
        {
            Check.Equal(env.Engine.InstanceId, doc.RootElement.GetProperty("pendingInstance").GetString(), "process mark saved");
            Check.Equal(4321, doc.RootElement.GetProperty("pendingPid").GetInt32(), "pid saved");
        }

        // A new process with the SAME pid (common in containers) still counts as a restart.
        env.Restart();
        env.Engine.OnSaveLoaded();
        Check.True(env.Engine.SafeModeActive, "entered after the real restart");
    }
}

