// Copyright (c) 2026 Puppy Stardew Server Contributors. MIT License.
using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using HostGuard.Core;

namespace HostGuard.Core.Tests;

/// <summary>
/// Review round 2: shipping-screen wait during the day transition, held recovery episodes,
/// the FestivalMaxSeconds floor, lone surrogates in rules.json, admin commands with IP joining.
/// </summary>
public static class ReviewFixTests
{
    private const string ShipRule = "{\"version\":3,\"rules\":[{\"id\":\"ship\",\"match\":{\"menuType\":\"ShippingMenu\"},\"action\":{\"type\":\"confirm_menu\"}}]}";

    private static GameSnapshot Transition(int online, string? menu = "ShippingMenu")
    {
        var s = Snapshots.Active(online);
        s.DayTransition = true;
        s.MenuType = menu;
        return s;
    }

    private static void Say(Env env, int player, string text) => env.Engine.OnChatMessage(1000 + player, "P" + player, text);

    // ------------------------------------------------------------------ finding 1

    [Test]
    public static void WaitResultIsNotAFailure()
    {
        var w = ActionResult.Wait("not_on_main_page");
        Check.False(w.Ok, "wait is not ok");
        Check.True(w.Waiting, "waiting");
        Check.Equal("wait:not_on_main_page", w.ToString(), "text");
        Check.False(ActionResult.Fail("x").Waiting, "fail is not waiting");
        Check.False(ActionResult.Success().Waiting, "success is not waiting");
    }

    [Test]
    public static void ShippingOutroWaitUsesNoRetries()
    {
        // A farmhand is still on their shipping screen: the host's menu is in its closing part
        // and the game layer answers "wait". That must not run out the autopilot's tries.
        using var env = new Env(null, ShipRule);
        env.Api.Snap = Transition(1);
        env.Api.Result = n => n == "ConfirmMenu" ? ActionResult.Wait("not_on_main_page") : ActionResult.Success();
        env.Tick(300);
        Check.True(env.Api.Calls.Count(c => c == "ConfirmMenu") >= 100, "kept checking the menu");
        Check.Equal(0, env.Of(EventTypes.RecoveryStart).Count, "no recovery while waiting on players");
        Check.Equal(0, env.Of(EventTypes.AutopilotAction).Count(e => (string?)e.D("result") == "retries_exhausted"), "no retries used up");
        var waits = env.Of(EventTypes.RuleHit).Where(e => e.E.Rule == "ship").ToList();
        Check.Equal(1, waits.Count, "the wait is logged once, not every second");
        Check.Equal("waiting", waits[0].D("result"), "logged as waiting");
        Check.Equal(HostState.DAY_TRANSITION, env.Engine.ReportedState, "not shown as stuck");

        // Only Thresholds.TransitionWithPlayersSeconds (600 s) decides that it is stuck.
        env.Tick(310);
        var rs = env.Of(EventTypes.RecoveryStart).Single();
        Check.Equal("no_progress_players_online", rs.D("reason"), "stuck by the players' threshold");
        Check.Equal("day_transition_players_online", rs.D("noRestartReason"), "never restarts with players online");
    }

    [Test]
    public static void RetriesExhaustedInTransitionWithPlayersWaitsForThreshold()
    {
        using var env = new Env(null, ShipRule);
        env.Api.Snap = Transition(1);
        env.Api.Result = n => n == "ConfirmMenu" ? ActionResult.Fail("no_safe_confirm") : ActionResult.Success();
        env.Tick(10);
        Check.Equal(5, env.Api.Calls.Count(c => c == "ConfirmMenu"), "five tries");
        Check.Equal(1, env.Of(EventTypes.AutopilotAction).Count(e => (string?)e.D("result") == "stuck_deferred"), "deferred once");
        env.Tick(500);
        Check.Equal(0, env.Of(EventTypes.RecoveryStart).Count, "no recovery before TransitionWithPlayersSeconds");
        Check.Equal(5, env.Api.Calls.Count(c => c == "ConfirmMenu"), "no more input after the tries ran out");
        env.Tick(100);
        var rs = env.Of(EventTypes.RecoveryStart).Single();
        Check.Equal("no_progress_players_online", rs.D("reason"), "the threshold started it");
        Check.True((rs.At - env.Events.First().At).TotalSeconds >= 599, "not before 600 s");
    }

    [Test]
    public static void RetriesExhaustedInTransitionWithNobodyOnlineStartsAtOnce()
    {
        using var env = new Env(null, ShipRule);
        env.Api.Snap = Transition(0);
        env.Api.Result = n => n == "ConfirmMenu" ? ActionResult.Fail("no_safe_confirm") : ActionResult.Success();
        env.Tick(8);
        Check.Equal("retries_exhausted", env.Of(EventTypes.RecoveryStart).Single().D("reason"), "nobody to wait for");
    }

    [Test]
    public static void NoSafeChoiceInTransitionWithPlayersWaitsForThreshold()
    {
        using var env = new Env(c => c.Policy.DefaultChoice = "safe-list");
        var s = Transition(1, "DialogueBox");
        s.DialogueUp = true;
        s.QuestionChoices = new List<string> { "Buy", "Discard" };
        env.Api.Snap = s;
        env.Tick(300);
        Check.Equal(0, env.Of(EventTypes.RecoveryStart).Count, "deferred while waiting on players");
        env.Tick(320);
        Check.Equal(1, env.Of(EventTypes.RecoveryStart).Count, "stuck after the threshold");
    }

    // ------------------------------------------------------------------ finding 2

    [Test]
    public static void HeldAtL4EndsWhenProgressChanges()
    {
        using var env = new Env(c => { c.Autopilot.Enabled = false; c.Recovery.AllowRestart = false; }, LadderTests.CloseRule);
        env.Api.Snap = Snapshots.Menu("StuckMenu");
        LadderTests.TickUntil(env, () => env.Engine.Recovery?.Level == RecoveryLevel.L4, 200, "L4");
        env.Tick(30);
        Check.True(env.Engine.RecoveryActive, "held at L4");
        Check.True(env.Engine.Recovery!.HoldStartedUtc != null, "hold started");

        // Another menu: something moved. The held episode ends; a new stuck there is new.
        env.Api.Snap = Snapshots.Menu("OtherMenu");
        env.Tick();
        Check.False(env.Engine.RecoveryActive, "episode ended");
        var end = env.Of(EventTypes.RecoveryEnd).Single();
        Check.Equal("situation_changed", end.D("outcome"), "outcome");
        Check.Equal("L4", end.D("heldLevel"), "held level logged");
        env.Tick(15);
        Check.Equal(2, env.Of(EventTypes.RecoveryStart).Count, "the new menu gets its own episode");
    }

    [Test]
    public static void HeldAtL4EndsWhenStateChanges()
    {
        using var env = new Env(c => { c.Autopilot.Enabled = false; c.Recovery.AllowRestart = false; }, LadderTests.CloseRule);
        env.Api.Snap = Snapshots.Menu("StuckMenu");
        LadderTests.TickUntil(env, () => env.Engine.Recovery?.Level == RecoveryLevel.L4, 200, "L4");
        env.Tick(5);
        var ev = Snapshots.Active(1);
        ev.EventId = "someEvent";
        ev.EventCommandIndex = 3;
        env.Api.Snap = ev;
        env.Tick();
        Check.False(env.Engine.RecoveryActive, "ended");
        Check.Equal("situation_changed", env.Of(EventTypes.RecoveryEnd).Single().D("outcome"), "outcome");
        Check.Equal(HostState.IN_EVENT, env.Engine.ReportedState, "back to the base state");
    }

    [Test]
    public static void HoldTimeoutResumesAutopilot()
    {
        using var env = new Env(c => { c.Recovery.AllowRestart = false; c.Recovery.HoldMaxMinutes = 2; }, LadderTests.CloseRule);
        env.Api.Snap = Snapshots.Menu("StuckMenu");
        env.Api.Result = n => n == "CloseMenu" ? ActionResult.Fail("still_open") : ActionResult.Success();
        LadderTests.TickUntil(env, () => env.Engine.Recovery?.Level == RecoveryLevel.L4, 200, "L4");
        int saidBefore = env.Api.Said.Count;
        env.Tick(100);
        Check.True(env.Engine.RecoveryActive, "still held before HoldMaxMinutes");
        LadderTests.TickUntil(env, () => !env.Engine.RecoveryActive, 40, "hold timeout");

        var esc = env.Of(EventTypes.Escalate).Last();
        Check.Equal("hold_timeout", esc.D("reason"), "escalate with hold_timeout");
        Check.Equal("L4", esc.D("level"), "held level");
        Check.Equal("hold_timeout", env.Of(EventTypes.RecoveryEnd).Single().D("outcome"), "episode given up");
        Check.True(env.Api.Said.Skip(saidBefore).Any(t => t.Contains("2 分钟")), "players told");

        // The autopilot runs again with fresh tries; no new episode for the same stuck menu
        // until the hold-off (same length) is over; the host is reported STUCK meanwhile.
        int closes = env.Api.Calls.Count(c => c == "CloseMenu");
        env.Tick(100);
        Check.Equal(closes + 5, env.Api.Calls.Count(c => c == "CloseMenu"), "autopilot tried again, five times");
        Check.Equal(1, env.Of(EventTypes.RecoveryStart).Count, "no new episode during the hold-off");
        Check.Equal(HostState.STUCK, env.Engine.ReportedState, "reported STUCK");
        env.Tick(30);
        Check.Equal(2, env.Of(EventTypes.RecoveryStart).Count, "still stuck after the hold-off: new episode, admin told again");
    }

    [Test]
    public static void HoldWithoutLimitWaitsForAdmin()
    {
        using var env = new Env(c => { c.Autopilot.Enabled = false; c.Recovery.AllowRestart = false; c.Recovery.HoldMaxMinutes = 0; }, LadderTests.CloseRule);
        env.Api.Snap = Snapshots.Menu("StuckMenu");
        env.Tick(4000);
        Check.True(env.Engine.RecoveryActive, "still held");
        Check.Equal(0, env.Of(EventTypes.RecoveryEnd).Count, "never given up");
    }

    [Test]
    public static void FestivalHoldTimeoutDoesNotLoop()
    {
        // festival_too_long is about time, not progress: after the hold times out, a player
        // joining (signature change) must not start a new episode at once.
        using var env = new Env(c => { c.Thresholds.FestivalMaxSeconds = 60; c.Recovery.HoldMaxMinutes = 1; });
        env.Api.Snap = LadderTests.Festival(2);
        LadderTests.TickUntil(env, () => env.Of(EventTypes.RecoveryEnd).Count > 0, 400, "hold timeout");
        Check.Equal("hold_timeout", env.Of(EventTypes.RecoveryEnd).Single().D("outcome"), "given up");
        env.Tick(5);
        env.Api.Snap = LadderTests.Festival(3);
        env.Tick(40);
        Check.Equal(1, env.Of(EventTypes.RecoveryStart).Count, "no new episode during the hold-off");
        Check.Equal(HostState.STUCK, env.Engine.ReportedState, "reported STUCK");
        env.Tick(30);
        Check.Equal(2, env.Of(EventTypes.RecoveryStart).Count, "new episode after the hold-off");
        Check.Equal(0, env.Of(EventTypes.RestartRequested).Count, "still never a restart in a festival");
    }

    [Test]
    public static void CapLiftedWhenPlayersLeaveDuringTransition()
    {
        using var env = new Env(c => c.Autopilot.Enabled = false);
        env.Api.Snap = Transition(1, null);
        LadderTests.TickUntil(env, () => env.Engine.Recovery?.Level == RecoveryLevel.L4, 800, "L4");
        env.Tick(20);
        Check.Equal("day_transition_players_online", env.Engine.Recovery!.NoRestartReason, "capped at L4");
        Check.Equal(0, env.Of(EventTypes.RestartRequested).Count, "no restart with a player online");

        env.Api.Snap = Transition(0, null); // the last player left; the game is not paused
        env.Tick();
        Check.Equal(1, env.Of(EventTypes.AutopilotAction).Count(e => (string?)e.D("result") == "restart_cap_lifted"), "cap lifted");
        Check.Equal(RecoveryLevel.L5, env.Engine.Recovery!.Level, "went on to L5");
        Check.Equal("recovery_l5", env.Of(EventTypes.RestartRequested).Single().D("reason"), "restart requested");
    }

    [Test]
    public static void HoldMaxMinutesNormalized()
    {
        var c = new CoreConfig();
        c.Recovery.HoldMaxMinutes = -5;
        var w = c.Normalize();
        Check.Equal(0, c.Recovery.HoldMaxMinutes, "clamped to 0");
        Check.True(w.Any(x => x.Contains("Recovery.HoldMaxMinutes")), "warned");
        Check.Equal(30, new CoreConfig().Recovery.HoldMaxMinutes, "default 30");
    }

    // ------------------------------------------------------------------ finding 3

    private sealed class FestivalConfig : CoreConfig
    {
        public int Run { get; set; }

        protected override int? LongestFestivalRunSeconds() => Run;
    }

    [Test]
    public static void FestivalMaxSecondsFloor()
    {
        var c = new FestivalConfig { Run = 2600 };
        c.Thresholds.FestivalMaxSeconds = 1000;
        var w = c.Normalize();
        Check.Equal(2600 + CoreConfig.FestivalMaxMarginSeconds, c.Thresholds.FestivalMaxSeconds, "raised above the festival run");
        Check.True(w.Any(x => x.Contains("Thresholds.FestivalMaxSeconds")), "warned");

        var ok = new FestivalConfig { Run = 2300 };
        Check.Equal(0, ok.Normalize().Count, "default 3000 is above 2300 + margin: no warning");
        Check.Equal(3000, ok.Thresholds.FestivalMaxSeconds, "unchanged");

        var plain = new CoreConfig();
        plain.Thresholds.FestivalMaxSeconds = 1000;
        Check.Equal(0, plain.Normalize().Count, "core alone has no festival code: no floor");
        Check.Equal(1000, plain.Thresholds.FestivalMaxSeconds, "kept");

        var huge = new List<string>();
        Check.Equal(86400, CoreConfig.EnsureFestivalMax(100, int.MaxValue, huge), "floor capped at 86400");
        Check.Equal(1, huge.Count, "warned");
    }

    // ------------------------------------------------------------------ finding 4

    [Test]
    public static void LoneSurrogateIsAnInvalidRule()
    {
        // \ud800 alone is valid JSON text but not valid UTF-16; reading it throws InvalidOperationException.
        var inId = RuleTable.Parse("{\"version\":3,\"rules\":[{\"id\":\"\\ud800\",\"match\":{\"menuType\":\"M\"},\"action\":{\"type\":\"close_menu\"}}]}");
        Check.False(inId.Ok, "rejected");
        Check.True(inId.Errors.Any(e => e.Contains("rules[0]")), "error names the rule: " + string.Join("; ", inId.Errors));

        var inMatch = RuleTable.Parse("{\"version\":3,\"rules\":[{\"id\":\"a\",\"match\":{\"menuType\":\"x\\udc00y\"},\"action\":{\"type\":\"close_menu\"}}]}");
        Check.False(inMatch.Ok, "rejected (match value)");

        var inKey = RuleTable.Parse("{\"version\":3,\"\\ud800\":1,\"rules\":[]}");
        Check.False(inKey.Ok, "rejected (top-level key)");
        Check.True(inKey.Errors.Count > 0, "has an error");

        Check.True(RuleTable.Parse("{\"version\":3,\"rules\":[{\"id\":\"\\ud83d\\ude00\",\"match\":{\"menuType\":\"M\"},\"action\":{\"type\":\"close_menu\"}}]}").Ok,
            "a proper surrogate pair is fine");
    }

    [Test]
    public static void LoneSurrogateReloadKeepsOldRules()
    {
        using var env = new Env(null, LadderTests.CloseRule);
        File.WriteAllText(env.Dir.Paths.RulesPath, "{\"version\":4,\"rules\":[{\"id\":\"\\ud800\",\"match\":{},\"action\":{\"type\":\"close_menu\"}}]}");
        var name = env.SendCommand("r1", "reload_rules");
        env.Tick();
        var r = env.Result(name);
        Check.False(r.GetProperty("accepted").GetBoolean(), "rejected");
        Check.Equal("invalid_rules", r.GetProperty("error").GetString(), "error");
        Check.Equal(3, env.Engine.Rules.Version, "old table kept");
    }

    // ------------------------------------------------------------------ finding 5

    [Test]
    public static void ParseIpConnectionsLikeTheDeployScript()
    {
        foreach (var on in new[] { null, "", " ", "true", "TRUE", "1", "yes", "on", "garbage" })
        {
            Check.True(DeployEnvironment.ParseIpConnections(on), "on: '" + on + "'");
        }
        foreach (var off in new[] { "false", "False", " 0 ", "no", "off" })
        {
            Check.False(DeployEnvironment.ParseIpConnections(off), "off: '" + off + "'");
        }
    }

    [Test]
    public static void AdminRefusedWhileIpConnectionsOn()
    {
        using var env = new Env(c => c.Chat.Admins = new[] { "1001" }, ipConnections: true);
        Check.True(env.Config.Chat.AdminRequiresSteam, "default true");
        env.Api.Snap = Snapshots.Active(2);
        env.Tick();
        Say(env, 1, "!admin policy festival skip 30");
        Check.Equal(PolicyValues.Attend, env.Engine.Policy.FestivalPolicy, "policy unchanged");
        Check.True(env.Api.Said.Last().Contains("IP 直连"), "told why: " + env.Api.Said.Last());
        Check.Equal("ip_connections", env.Of(EventTypes.ChatCommand).Last().D("result"), "logged");
        Say(env, 1, "!admin restart");
        Check.Equal(0, env.Of(EventTypes.RestartRequested).Count, "no restart either");
        Say(env, 2, "!admin restart");
        Check.True(env.Api.Said.Last().Contains("只有管理员"), "non-admin still gets the plain denial");
        Check.True(env.LogLines.Any(l => l.Level == "warn" && l.Text.Contains("ALLOW_IP_CONNECTIONS") && l.Text.Contains("一律拒绝")), "startup warning");
    }

    [Test]
    public static void AdminAllowedWhenRiskAcceptedOrIpOff()
    {
        using (var env = new Env(c => { c.Chat.Admins = new[] { "1001" }; c.Chat.AdminRequiresSteam = false; }, ipConnections: true))
        {
            env.Tick();
            Say(env, 1, "!admin policy festival skip 30");
            Check.Equal(PolicyValues.Skip, env.Engine.Policy.FestivalPolicy, "accepted risk: works");
            Check.True(env.LogLines.Any(l => l.Level == "warn" && l.Text.Contains("安全提醒")), "still warned at start");
        }
        using (var env = new Env(c => c.Chat.Admins = new[] { "1001" }, ipConnections: false))
        {
            env.Tick();
            Say(env, 1, "!admin policy festival skip 30");
            Check.Equal(PolicyValues.Skip, env.Engine.Policy.FestivalPolicy, "IP joining off: works");
            Check.False(env.LogLines.Any(l => l.Text.Contains("ALLOW_IP_CONNECTIONS")), "no warning");
        }
        using (var env = new Env(null, ipConnections: true))
        {
            Check.False(env.LogLines.Any(l => l.Text.Contains("ALLOW_IP_CONNECTIONS")), "no admins: no warning");
        }
    }

    // ------------------------------------------------------------------ finding 6

    [Test]
    public static void AdminRestartDoesNotEndInHaltAndSkipsVoteCooldown()
    {
        // The vote cooldown does not block an admin; the request carries reason chat_admin,
        // which the Supervisor never counts toward HALTED.
        using var env = new Env(c => c.Chat.Admins = new[] { "1001" });
        env.Api.Snap = Snapshots.Active(1);
        env.Tick();
        Say(env, 1, "!admin restart");
        env.Restart();
        env.Events.Clear();
        env.Tick();
        Say(env, 2, "!restart");
        Check.Equal(0, env.Of(EventTypes.RestartRequested).Count, "the admin restart started the vote cooldown");
        env.Clock.Advance(130);
        Say(env, 1, "!admin restart");
        var rr = env.Of(EventTypes.RestartRequested).Single();
        Check.Equal("chat_admin", rr.D("reason"), "admin not blocked by the cooldown");
        Check.False(env.Engine.SafeMode.PendingAfterRestart, "a chat restart is not L5: no safe mode");
    }
}
