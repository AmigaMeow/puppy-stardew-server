// Copyright (c) 2026 Puppy Stardew Server Contributors. MIT License.
using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using HostGuard.Core;

namespace HostGuard.Core.Tests;

/// <summary>
/// Review round 3: autopilot tries after a hold-off, bad command files, the L5 wait and the
/// same-day loop check, unknown player lists, restart de-dupe per reason, IP connections from
/// the game option, "waiting" step results and force_level L5 results.
/// </summary>
public static class ReviewRound3Tests
{
    private static void Say(Env env, int player, string text) => env.Engine.OnChatMessage(1000 + player, "P" + player, text);

    private static string Last(Env env) => env.Api.Said.LastOrDefault() ?? "";

    // ------------------------------------------------------------------ finding 1

    private static GameSnapshot InBedWaiting()
    {
        var s = Snapshots.Active(1);
        s.InBed = true;
        s.ReadyChecks = new List<ReadyCheckInfo>
        {
            new ReadyCheckInfo { Name = "sleep", ReadyCount = 1, RequiredCount = 2, HostReady = false, IsSleep = true },
        };
        return s;
    }

    [Test]
    public static void GiveUpDuringHoldOffStartsEpisodeWhenHoldOffEnds()
    {
        // WAIT_SLEEP has no no-progress threshold: only the autopilot giving up starts an episode.
        using var env = new Env(c => { c.Recovery.AllowRestart = false; c.Recovery.HoldMaxMinutes = 1; });
        env.Api.Snap = InBedWaiting();
        env.Api.Result = n => n.StartsWith("ReadyHost", StringComparison.Ordinal) ? ActionResult.Fail("refused") : ActionResult.Success();
        env.Tick();
        Check.Equal(HostState.WAIT_SLEEP, env.Engine.BaseState, "host in bed waiting");
        LadderTests.TickUntil(env, () => env.Of(EventTypes.RecoveryEnd).Count > 0, 400, "first hold timeout");
        Check.Equal("hold_timeout", env.Of(EventTypes.RecoveryEnd).Single().D("outcome"), "given up after the hold");
        var endAt = env.Clock.UtcNow;

        // Hold-off: the autopilot tries again and gives up; that is remembered, shown as STUCK.
        int readies = env.Api.Calls.Count(c => c.StartsWith("ReadyHost", StringComparison.Ordinal));
        env.Tick(15);
        Check.Equal(readies + 5, env.Api.Calls.Count(c => c.StartsWith("ReadyHost", StringComparison.Ordinal)), "five fresh tries");
        Check.Equal(1, env.Of(EventTypes.RecoveryStart).Count, "no episode during the hold-off");
        Check.Equal(HostState.STUCK, env.Engine.ReportedState, "reported STUCK, not WAIT_SLEEP");

        // After the hold-off: a new episode, and the admin is told again (L4 escalate).
        LadderTests.TickUntil(env, () => env.Of(EventTypes.RecoveryStart).Count == 2, 120, "new episode after the hold-off");
        Check.True((env.Clock.UtcNow - endAt).TotalSeconds <= 62, "starts when the hold-off ends");
        Check.Equal("retries_exhausted", env.Of(EventTypes.RecoveryStart).Last().D("reason"), "reason");
        LadderTests.TickUntil(env, () => env.Engine.Recovery?.Level == RecoveryLevel.L4, 120, "L4 again");
        Check.Equal(2, env.Of(EventTypes.Escalate).Count(e => (string?)e.D("reason") == "retries_exhausted"), "admin told twice");
    }

    [Test]
    public static void HoldOffEndingGivesFreshTries()
    {
        // Over several hold cycles the host never goes quiet: each hold-off ends with fresh tries and a new episode.
        using var env = new Env(c => { c.Recovery.AllowRestart = false; c.Recovery.HoldMaxMinutes = 1; });
        env.Api.Snap = InBedWaiting();
        int calls = 0;
        env.Api.Result = n =>
        {
            if (!n.StartsWith("ReadyHost", StringComparison.Ordinal))
            {
                return ActionResult.Success();
            }
            calls++;
            return ActionResult.Fail("refused");
        };
        LadderTests.TickUntil(env, () => env.Of(EventTypes.RecoveryEnd).Count > 0, 400, "first hold timeout");
        env.Tick(200);
        Check.True(env.Of(EventTypes.RecoveryStart).Count >= 2, "the cycle repeats instead of going quiet");
        Check.True(calls >= 15, "the autopilot kept trying: " + calls);
    }

    // ------------------------------------------------------------------ finding 2

    [Test]
    public static void LoneSurrogateCommandGoesToFailedAndQueueGoesOn()
    {
        using var env = new Env();
        env.Api.Snap = Snapshots.Active(1);
        env.Tick();
        var bad = env.SendCommand("bad1", "chat_say", "{\"text\":\"\\ud800\"}", fileName: "1000-bad1.json");
        Directory.CreateDirectory(env.Dir.Paths.CommandsDir);
        File.WriteAllText(Path.Combine(env.Dir.Paths.CommandsDir, "1001-bad2.json"),
            "{\"id\":\"x\\udc00\",\"type\":\"dump_snapshot\",\"args\":{}}");
        var good = env.SendCommand("good1", "dump_snapshot", fileName: "1002-good1.json");
        env.Tick();

        Check.True(File.Exists(Path.Combine(env.Dir.Paths.CommandsFailedDir, bad)), "bad text moved to failed/");
        Check.True(File.Exists(Path.Combine(env.Dir.Paths.CommandsFailedDir, "1001-bad2.json")), "bad id moved to failed/");
        Check.False(File.Exists(Path.Combine(env.Dir.Paths.CommandsDir, bad)), "not left in the queue");
        Check.True(env.Result(good).GetProperty("accepted").GetBoolean(), "the good command behind it ran");
        Check.Equal(2, env.Of(EventTypes.Error).Count(e => (string?)e.D("reason") == "bad_json"), "logged as bad_json");
        Check.False(env.Api.Calls.Contains("ChatSay"), "nothing said");
    }

    [Test]
    public static void ValidateArgsNeverThrows()
    {
        using var doc = System.Text.Json.JsonDocument.Parse("{\"text\":\"a\\ud800\"}");
        var err = CommandProcessor.ValidateArgs(CommandTypes.ChatSay, doc.RootElement, out _);
        Check.True(err != null, "rejected");
    }

    // ------------------------------------------------------------------ finding 3

    [Test]
    public static void PendingRestartIsNotEndedByPlayersLeaving()
    {
        using var env = new Env(c => c.Autopilot.Enabled = false, LadderTests.CloseRule);
        env.Api.Snap = Snapshots.Menu("StuckMenu", 3);
        LadderTests.TickUntil(env, () => env.Of(EventTypes.RestartRequested).Count > 0, 200, "L5");
        env.Tick(3);
        Check.True(env.Engine.Recovery!.RestartPending, "restart pending");

        // The Supervisor warns the players; some leave: the progress signature changes.
        env.Api.Snap = Snapshots.Menu("StuckMenu", 1);
        env.Tick(10);
        Check.True(env.Engine.RecoveryActive, "still waiting for the restart");
        Check.Equal(RecoveryLevel.L5, env.Engine.Recovery!.Level, "at L5");
        Check.Equal(0, env.Of(EventTypes.RecoveryEnd).Count, "not ended");
        Check.Equal(0, env.Of(EventTypes.Escalate).Count(e => (string?)e.D("reason") == "restart_loop"), "no restart_loop");

        // A base-state change still ends it.
        var ev = Snapshots.Active(1);
        ev.EventId = "someEvent";
        ev.EventCommandIndex = 1;
        env.Api.Snap = ev;
        env.Tick();
        Check.Equal("situation_changed", env.Of(EventTypes.RecoveryEnd).Single().D("outcome"), "ended on the state change");
    }

    [Test]
    public static void SecondL5InSameProcessIsNotARestartLoop()
    {
        using var env = new Env(c => c.Autopilot.Enabled = false, LadderTests.CloseRule);
        env.Api.Snap = Snapshots.Menu("StuckMenu");
        LadderTests.TickUntil(env, () => env.Of(EventTypes.RestartRequested).Count > 0, 200, "first L5");
        env.Tick(130); // the restart never comes (e.g. the Supervisor refused it)

        var ev = Snapshots.Active(1);
        ev.EventId = "someEvent";
        ev.EventCommandIndex = 3;
        env.Api.Snap = ev;
        LadderTests.TickUntil(env, () => env.Of(EventTypes.AutopilotAction).Any(e => (string?)e.D("result") == "restart_already_requested"),
            300, "second L5");
        Check.Equal(0, env.Of(EventTypes.Escalate).Count(e => (string?)e.D("reason") == "restart_loop"), "no false restart_loop");
        Check.Equal(1, env.Of(EventTypes.RestartRequested).Count, "not asked twice (the Supervisor would HALT on l5_repeat)");
        Check.Equal(1, env.Engine.SafeMode.L5History.Count, "one L5 recorded");
        Check.False(env.Engine.Recovery!.RestartPending, "nothing pending: an ordinary hold");

        // force_level L5 now says why no restart was asked for.
        env.Tick(6);
        var name = env.SendCommand("f1", "force_level", "{\"level\":\"L5\"}");
        env.Tick();
        var r = env.Result(name);
        Check.False(r.GetProperty("accepted").GetBoolean(), "not ok");
        Check.Equal("restart_not_requested", r.GetProperty("error").GetString(), "error");
        Check.Equal("already_requested_in_episode", r.GetProperty("result").GetProperty("reason").GetString(), "reason");
    }

    [Test]
    public static void L5RecordsKeepTheirProcess()
    {
        using var dir = new TempDir();
        var now = new DateTime(2026, 12, 16, 5, 0, 0, DateTimeKind.Utc);
        var sm = new SafeModeController(dir.Paths.SafeModeFile);
        sm.RecordL5(now, 5, "Farm_1", true, "procA");
        sm.Save();
        var again = new SafeModeController(dir.Paths.SafeModeFile);
        Check.Equal(null, again.Load(), "loads");
        Check.Equal("procA", again.L5History.Single().Instance, "instance kept");
        Check.False(again.IsSameDayLoop(5, "Farm_1", now, "procA"), "same process: not a loop");
        Check.True(again.HasSameDayL5From(5, "Farm_1", now, "procA"), "same process: already asked");
        Check.True(again.IsSameDayLoop(5, "Farm_1", now, "procB"), "another process: a loop");
        Check.False(again.IsSameDayLoop(6, "Farm_1", now, "procB"), "another day: no loop");

        File.WriteAllText(dir.Paths.SafeModeFile, "{\"active\":false,\"l5\":[{\"utc\":\"2026-12-16T04:00:00.000Z\",\"dayNumber\":5,\"saveName\":\"Farm_1\"}]}");
        var old = new SafeModeController(dir.Paths.SafeModeFile);
        old.Load();
        Check.True(old.IsSameDayLoop(5, "Farm_1", now, "procB"), "a record without an instance counts as another process");
    }

    // ------------------------------------------------------------------ finding 8 (force_level results)

    [Test]
    public static void ForceL5ResultSaysWhetherARestartWasRequested()
    {
        using (var env = new Env(c => c.Autopilot.Enabled = false))
        {
            env.Api.Snap = Snapshots.Active(1);
            env.Tick();
            var name = env.SendCommand("f1", "force_level", "{\"level\":\"L5\"}");
            env.Tick();
            var r = env.Result(name);
            Check.True(r.GetProperty("accepted").GetBoolean(), "accepted");
            Check.True(r.GetProperty("result").GetProperty("restartRequested").GetBoolean(), "restart requested");
            Check.Equal(1, env.Of(EventTypes.RestartRequested).Count, "event written");
        }
        using (var env = new Env(c => c.Autopilot.Enabled = false, start: false))
        {
            // An L5 earlier on this game day, written by another (earlier) game process.
            Directory.CreateDirectory(env.Dir.Paths.DataDir);
            File.WriteAllText(env.Dir.Paths.SafeModeFile,
                "{\"active\":false,\"l5\":[{\"utc\":\"2026-12-16T04:59:00.000Z\",\"dayNumber\":5,\"saveName\":\"Farm_123\",\"instance\":\"earlier\"}]}");
            env.Restart();
            env.Api.Snap = Snapshots.Active(1);
            env.Tick();
            var name = env.SendCommand("f2", "force_level", "{\"level\":\"L5\"}");
            env.Tick();
            var r = env.Result(name);
            Check.False(r.GetProperty("accepted").GetBoolean(), "not ok");
            Check.Equal("restart_not_requested", r.GetProperty("error").GetString(), "error");
            Check.Equal("restart_loop", r.GetProperty("result").GetProperty("reason").GetString(), "reason");
            Check.Equal(0, env.Of(EventTypes.RestartRequested).Count, "no restart asked for");
        }
        using (var env = new Env(c => c.Autopilot.Enabled = false))
        {
            env.Api.Snap = Snapshots.Active(1);
            env.Tick();
            var name = env.SendCommand("f3", "force_level", "{\"level\":\"L3\"}");
            env.Tick();
            var r = env.Result(name);
            Check.True(r.GetProperty("accepted").GetBoolean(), "L3 accepted");
            Check.False(r.GetProperty("result").TryGetProperty("restartRequested", out _), "no restart field below L5");
        }
    }

    // ------------------------------------------------------------------ finding 4

    [Test]
    public static void UnknownPlayerListCountsAsPlayersOnline()
    {
        var s = Snapshots.Active(1);
        s.DayTransition = true;
        s.OnlinePlayers = null;
        Check.True(s.PlayersMayBeOnline, "unknown = maybe online");
        Check.Equal(0, s.OnlineCount, "OnlineCount itself is unchanged");
        Check.Equal("day_transition_players_online", StateTracker.RestartBlockedReason(HostState.DAY_TRANSITION, s), "no restart on a guess");
        Check.Equal(null, StateTracker.RestartBlockedReason(HostState.DAY_TRANSITION, Transition(0)), "known empty: allowed");

        using var env = new Env(c => c.Autopilot.Enabled = false);
        env.Api.Snap = s;
        env.Tick(200);
        Check.Equal(0, env.Of(EventTypes.RecoveryStart).Count, "the players' threshold applies, not TransitionSeconds");
        LadderTests.TickUntil(env, () => env.Engine.Recovery?.Level == RecoveryLevel.L4, 700, "L4");
        var rs = env.Of(EventTypes.RecoveryStart).Single();
        Check.Equal("no_progress_players_online", rs.D("reason"), "reason");
        Check.Equal("day_transition_players_online", rs.D("noRestartReason"), "capped");
        env.Tick(30);
        Check.Equal(0, env.Of(EventTypes.RestartRequested).Count, "no restart");
        Check.Equal(0, env.Of(EventTypes.AutopilotAction).Count(e => (string?)e.D("result") == "restart_cap_lifted"), "cap not lifted");
    }

    [Test]
    public static void UnknownPlayerListWaitsOnPlayersPace()
    {
        var t = new StateTracker(new ThresholdsConfig());
        var now = new DateTime(2026, 12, 16, 5, 0, 0, DateTimeKind.Utc);
        var s = Transition(1);
        s.OnlinePlayers = null;
        t.Update(s, now);
        Check.True(t.WaitingOnPlayersPace(now.AddSeconds(100)), "waits on players' pace");
        t.Update(Transition(0), now.AddSeconds(101));
        Check.False(t.WaitingOnPlayersPace(now.AddSeconds(101)), "known empty: no wait");
    }

    private static GameSnapshot Transition(int online)
    {
        var s = Snapshots.Active(online);
        s.DayTransition = true;
        return s;
    }

    // ------------------------------------------------------------------ finding 5

    [Test]
    public static void AdminRestartNotSwallowedByVote()
    {
        using var env = new Env(c => c.Chat.Admins = new[] { "1001" });
        env.Api.Snap = Snapshots.Active(1);
        env.Tick();
        Say(env, 2, "!restart");
        Check.Equal("chat_vote", env.Of(EventTypes.RestartRequested).Single().D("reason"), "vote request");
        Check.True(Last(env).Contains("已请求重启") && Last(env).Contains("允许"), "vote reply only says requested: " + Last(env));
        Check.Equal(env.Clock.UtcNow, env.Engine.LastChatRestartUtc, "the chat cooldown starts at the request");

        Say(env, 1, "!admin restart");
        var reqs = env.Of(EventTypes.RestartRequested);
        Check.Equal(2, reqs.Count, "admin request written too");
        Check.Equal("chat_admin", reqs.Last().D("reason"), "admin reason");
        Check.True(Last(env).Contains("已请求重启"), "admin reply: " + Last(env));

        env.Clock.Advance(61);
        Say(env, 1, "!admin restart");
        Check.Equal(2, env.Of(EventTypes.RestartRequested).Count, "the same reason within 120 s is merged");
        Check.True(Last(env).Contains("刚刚已经请求过重启"), "pending reply: " + Last(env));
    }

    // ------------------------------------------------------------------ finding 6

    [Test]
    public static void IpConnectionsParseIgnoresAllWhitespace()
    {
        foreach (var off in new[] { "fa lse", "\tfalse\n", " o f f ", "N\tO" })
        {
            Check.False(DeployEnvironment.ParseIpConnections(off), "off: '" + off + "'");
        }
        Check.True(DeployEnvironment.ParseIpConnections(" t r u e "), "on");
    }

    private static Env IpEnv(Func<bool?> live)
    {
        var env = new Env(c => c.Chat.Admins = new[] { "1001" }, start: false, ipConnections: false);
        env.IpLive = live;
        env.Restart();
        env.Api.Snap = Snapshots.Active(1);
        env.Tick();
        return env;
    }

    [Test]
    public static void IpConnectionsFollowTheLiveGameOption()
    {
        using (var env = IpEnv(() => true))
        {
            Check.True(env.Engine.IpConnectionsEnabled, "env off, game on: on");
            Say(env, 1, "!admin policy festival skip 30");
            Check.Equal(PolicyValues.Attend, env.Engine.Policy.FestivalPolicy, "admin refused");
            env.Engine.OnSaveLoaded();
            env.Engine.OnSaveLoaded();
            Check.Equal(1, env.LogLines.Count(l => l.Level == "warn" && l.Text.Contains("游戏里的 IP 直连设置")), "mismatch warned once");
        }
        using (var env = IpEnv(() => null))
        {
            Check.True(env.Engine.IpConnectionsEnabled, "unreadable: on");
        }
        using (var env = IpEnv(() => throw new InvalidOperationException("no options yet")))
        {
            Check.True(env.Engine.IpConnectionsEnabled, "reader throws: on");
        }
        using (var env = IpEnv(() => false))
        {
            Check.False(env.Engine.IpConnectionsEnabled, "both off: off");
            Say(env, 1, "!admin policy festival skip 30");
            Check.Equal(PolicyValues.Skip, env.Engine.Policy.FestivalPolicy, "admin allowed");
            env.Engine.OnSaveLoaded();
            Check.False(env.LogLines.Any(l => l.Text.Contains("游戏里的 IP 直连设置")), "no mismatch warning");
        }
        using (var env = new Env(null, start: false, ipConnections: true))
        {
            env.IpLive = () => false;
            env.Restart();
            Check.True(env.Engine.IpConnectionsEnabled, "env on, game off: on (either says on)");
        }
    }

    // ------------------------------------------------------------------ finding 8 (step log)

    [Test]
    public static void LadderStepWaitIsLoggedAsWaiting()
    {
        using var env = new Env(c => c.Autopilot.Enabled = false, LadderTests.CloseRule);
        env.Api.Snap = Snapshots.Menu("StuckMenu");
        env.Api.Result = n => n == "CloseMenu" ? ActionResult.Wait("busy") : ActionResult.Success();
        LadderTests.TickUntil(env, () => env.Of(EventTypes.RuleHit).Any(e => e.E.Rule == "stuck-close"), 100, "L1 step");
        var hit = env.Of(EventTypes.RuleHit).First(e => e.E.Rule == "stuck-close");
        Check.Equal("waiting", hit.D("result"), "logged as waiting");
        Check.Equal("L1", hit.D("by"), "by L1");
        Check.Equal(EventLevels.Info, hit.E.Level, "info, not warn");
    }
}
