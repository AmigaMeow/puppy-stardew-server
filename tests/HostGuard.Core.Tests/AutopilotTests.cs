// Copyright (c) 2026 Puppy Stardew Server Contributors. MIT License.
using System.Collections.Generic;
using System.Linq;
using HostGuard.Core;

namespace HostGuard.Core.Tests;

public static class AutopilotTests
{
    private const string ConfirmM = "{\"version\":3,\"rules\":[{\"id\":\"m\",\"match\":{\"menuType\":\"M\"},\"action\":{\"type\":\"confirm_menu\"}}]}";

    [Test]
    public static void RuleActionAndRetryLimit()
    {
        using var env = new Env(null, ConfirmM);
        env.Api.Snap = Snapshots.Menu("M");
        env.Tick(5);
        Check.Equal(5, env.Api.Calls.Count(c => c == "ConfirmMenu"), "one try per tick, 5 tries");
        Check.Equal(0, env.Of(EventTypes.RecoveryStart).Count, "not yet escalated");
        env.Tick();
        var rs = env.Of(EventTypes.RecoveryStart).Single();
        Check.Equal("retries_exhausted", rs.D("reason"), "escalated after MaxRetriesPerSignature");
        Check.Equal(5, env.Of(EventTypes.RuleHit).Count(e => e.E.Rule == "m"), "every input logged");
    }

    [Test]
    public static void InputInterval()
    {
        using var env = new Env(c => { c.Autopilot.InputIntervalMs = 1500; c.Autopilot.MaxRetriesPerSignature = 50; }, ConfirmM);
        env.Api.Snap = Snapshots.Menu("M");
        env.Tick(6);
        Check.Equal(3, env.Api.Calls.Count(c => c == "ConfirmMenu"), "every other tick");
    }

    [Test]
    public static void DialogueAdvanceDelay()
    {
        using var env = new Env();
        var s = Snapshots.Menu("DialogueBox");
        s.DialogueUp = true;
        s.DialogueHash = "h1";
        env.Api.Snap = s;
        env.Tick(2);
        Check.False(env.Api.Calls.Contains("AdvanceDialogue"), "not before 1500 ms");
        env.Tick();
        Check.Equal(1, env.Api.Calls.Count(c => c == "AdvanceDialogue"), "after 1500 ms");
        Check.Equal("R2", env.Of(EventTypes.AutopilotAction).Last(e => e.E.Action == "advance_dialogue").D("by"), "built-in rule R2");
    }

    [Test]
    public static void NeverChooseAndNoSafeChoice()
    {
        using (var env = new Env())
        {
            var s = Snapshots.Menu("DialogueBox");
            s.DialogueUp = true;
            s.QuestionChoices = new List<string> { "Buy seeds", "No thanks" };
            env.Api.Snap = s;
            env.Tick();
            Check.Seq(new[] { "Choose:1" }, env.Api.Calls, "skips the buy option, never advances on a question");
        }
        using (var env = new Env())
        {
            var s = Snapshots.Menu("DialogueBox");
            s.DialogueUp = true;
            s.QuestionChoices = new List<string> { "Buy", "购买种子" };
            env.Api.Snap = s;
            env.Tick();
            Check.Equal(0, env.Api.Calls.Count(c => c != "ChatSay"), "nothing chosen");
            Check.Equal("no_safe_choice", env.Of(EventTypes.RecoveryStart).Single().D("reason"), "escalated");
        }
    }

    [Test]
    public static void ChooseRuleTextContains()
    {
        using var env = new Env(null, "{\"version\":3,\"rules\":[{\"id\":\"q\",\"match\":{\"eventId\":\"e1\"},\"action\":{\"type\":\"choose\",\"textContains\":\"stay\"}}]}");
        var s = Snapshots.Active(1);
        s.EventId = "e1";
        s.DialogueUp = true;
        s.QuestionChoices = new List<string> { "Leave", "Stay here" };
        env.Api.Snap = s;
        env.Tick();
        Check.Seq(new[] { "Choose:1" }, env.Api.Calls, "rule picked by text");
    }

    [Test]
    public static void ReadyChecks()
    {
        using var env = new Env();
        var s = Snapshots.Active(1);
        var sleep = new ReadyCheckInfo { Name = "sleep", IsSleep = true, ReadyCount = 1, RequiredCount = 2 };
        s.ReadyChecks!.Add(sleep);
        env.Api.Snap = s;
        env.Tick(2);
        Check.False(env.Api.Calls.Any(c => c.StartsWith("ReadyHost", System.StringComparison.Ordinal)), "not in bed: no sleep ready");
        s.InBed = true;
        env.Tick();
        Check.True(env.Api.Calls.Contains("ReadyHost:sleep"), "in bed: ready");
    }

    [Test]
    public static void FestivalSkipDoesNotReadyFestival()
    {
        using var env = new Env(c => c.Policy.FestivalPolicy = "skip");
        var s = Snapshots.Active(1);
        s.IsFestivalDay = true;
        s.ReadyChecks!.Add(new ReadyCheckInfo { Name = "festivalStart", ReadyCount = 0, RequiredCount = 2 });
        env.Api.Snap = s;
        env.Tick(3);
        Check.Equal(0, env.Api.Calls.Count, "festival ready-check left alone");
        env.Config.Policy.FestivalPolicy = "attend";
        env.Tick();
        Check.True(env.Api.Calls.Contains("ReadyHost:festivalStart"), "answered when attending");
    }

    [Test]
    public static void NoInputWhilePausedAlone()
    {
        using var env = new Env(null, ConfirmM);
        var s = Snapshots.Menu("M", 0);
        s.IsPaused = true;
        env.Api.Snap = s;
        env.Tick(200);
        Check.Equal(0, env.Api.Calls.Count, "nothing pressed");
        Check.Equal(HostState.IDLE_PAUSED, env.Engine.ReportedState, "idle");
    }

    [Test]
    public static void PrivateEventSkipOnlyWhenAllowed()
    {
        GameSnapshot Ev()
        {
            var s = Snapshots.Active(1);
            s.EventId = "e9";
            s.EventIsPrivate = true;
            return s;
        }
        using (var env = new Env(c => c.Policy.EventPolicy = "skip_private_only"))
        {
            env.Api.Snap = Ev();
            env.Tick(3);
            Check.False(env.Api.Calls.Contains("SkipEvent"), "detection off by default: no skip");
        }
        using (var env = new Env(c => { c.Policy.EventPolicy = "skip_private_only"; c.Autopilot.PrivateEventDetection = true; }))
        {
            env.Api.Snap = Ev();
            env.Tick();
            Check.True(env.Api.Calls.Contains("SkipEvent"), "skipped");
        }
        using (var env = new Env(c => { c.Policy.EventPolicy = "skip_private_only"; c.Autopilot.PrivateEventDetection = true; }))
        {
            var s = Ev();
            s.IsFestivalEvent = true;
            env.Api.Snap = s;
            env.Tick(3);
            Check.False(env.Api.Calls.Contains("SkipEvent"), "festival events never skipped");
        }
    }

    [Test]
    public static void SetPolicyOverridesAutopilotPolicy()
    {
        using var env = new Env(c => c.Autopilot.PrivateEventDetection = true);
        var s = Snapshots.Active(1);
        s.EventId = "e9";
        s.EventIsPrivate = true;
        env.Api.Snap = s;
        env.Tick(2);
        Check.False(env.Api.Calls.Contains("SkipEvent"), "play: no skip");
        env.SendCommand("p", "set_policy", "{\"eventPolicy\":\"skip_private_only\",\"ttlMinutes\":5}");
        env.Tick(2);
        Check.True(env.Api.Calls.Contains("SkipEvent"), "override applies");
    }
}
