// Copyright (c) 2026 Puppy Stardew Server Contributors. MIT License.
using System.Linq;
using HostGuard.Core;

namespace HostGuard.Core.Tests;

public static class ChatTests
{
    private static string Last(Env env) => env.Api.Said.Last();

    private static void Say(Env env, int player, string text) => env.Engine.OnChatMessage(1000 + player, "P" + player, text);

    [Test]
    public static void Parse()
    {
        Check.Equal(null, ParsedCommand.Parse("hello", "!"), "plain chat");
        Check.Equal(null, ParsedCommand.Parse("!", "!"), "prefix only");
        Check.Equal(null, ParsedCommand.Parse("! status", "!"), "space after prefix");
        var c = ParsedCommand.Parse("  !STATUS Foo  bar ", "!")!;
        Check.Equal("status", c.Name, "lower-case name");
        Check.Seq(new[] { "foo", "bar" }, c.Args, "args");
        Check.Equal("help", ParsedCommand.Parse("#help", "#")!.Name, "custom prefix");
    }

    [Test]
    public static void HelpAndStatus()
    {
        using var env = new Env();
        env.Api.Snap = Snapshots.Active(2);
        env.Tick();
        Say(env, 1, "!help");
        Check.True(Last(env).Contains("!status") && Last(env).Contains("!restart") && !Last(env).Contains("!sleep"), "help lists enabled commands");
        Say(env, 1, "!status");
        Check.True(Last(env).Contains("正常运行") && Last(env).Contains("2"), "status: " + Last(env));
        Check.True(Last(env).Contains("第 1 年春季第 5 天 09:00"), "date text: " + Last(env));
        Say(env, 1, "!nope");
        Check.True(Last(env).Contains("!help"), "unknown command hint");
        Check.Equal(3, env.Of(EventTypes.ChatCommand).Count, "chat_command events");
        Say(env, 1, "just talking");
        Check.Equal(3, env.Of(EventTypes.ChatCommand).Count, "plain chat ignored");
    }

    [Test]
    public static void RateLimitPerPlayer()
    {
        using var env = new Env();
        env.Tick();
        for (int i = 0; i < 3; i++)
        {
            Say(env, 1, "!status");
        }
        int said = env.Api.Said.Count;
        Say(env, 1, "!status");
        Check.Equal(said + 1, env.Api.Said.Count, "one warning");
        Check.True(Last(env).Contains("太快"), "rate limited text");
        Say(env, 1, "!status");
        Check.Equal(said + 1, env.Api.Said.Count, "no second warning");
        Say(env, 2, "!status");
        Check.Equal(said + 2, env.Api.Said.Count, "other player unaffected");
        env.Clock.Advance(61);
        Say(env, 1, "!status");
        Check.Equal(said + 3, env.Api.Said.Count, "allowed again after a minute");
        Check.Equal(2, env.Of(EventTypes.ChatCommand).Count(e => (string?)e.D("result") == "rate_limited"), "logged");
    }

    [Test]
    public static void AdminCommands()
    {
        using var env = new Env(c => c.Chat.Admins = new[] { "1001", " 1002 " });
        env.Api.Snap = Snapshots.Active(3);
        env.Tick();
        Say(env, 3, "!admin restart");
        Check.True(Last(env).Contains("管理员"), "denied");
        Check.Equal(0, env.Of(EventTypes.RestartRequested).Count, "no restart from non-admin");

        Say(env, 1, "!admin policy festival skip 30");
        Check.Equal(PolicyValues.Skip, env.Engine.Policy.FestivalPolicy, "admin by id");
        Check.Equal(env.Clock.UtcNow.AddMinutes(30), env.Engine.Policy.OverrideExpiresUtc, "ttl");
        Say(env, 2, "!admin policy reset");
        Check.Equal(PolicyValues.Attend, env.Engine.Policy.FestivalPolicy, "admin by id (trimmed)");
        Say(env, 2, "!admin policy event bogus");
        Check.Equal(PolicyValues.Play, env.Engine.Policy.EventPolicy, "bad value ignored");

        Say(env, 1, "!admin reload");
        Check.True(Last(env).Contains("重新加载"), "reload reply");
        env.Clock.Advance(61);
        Say(env, 1, "!admin safemode exit");
        Check.True(Last(env).Contains("不在安全模式"), "safemode not active");
        Say(env, 1, "!admin restart");
        var rr = env.Of(EventTypes.RestartRequested).Single();
        Check.Equal("chat_admin", rr.D("reason"), "reason");
        Check.Equal("P1", rr.D("requestedBy"), "requested by");
        Say(env, 2, "!admin restart");
        Check.Equal(1, env.Of(EventTypes.RestartRequested).Count, "merged within 2 minutes");
        Check.True(Last(env).Contains("刚刚已经请求过重启"), "pending reply");
    }

    [Test]
    public static void RestartVoteNeedsMajority()
    {
        using var env = new Env();
        env.Api.Snap = Snapshots.Active(3);
        env.Tick();
        Say(env, 1, "!restart");
        Check.True(Last(env).Contains("1/2"), "progress: " + Last(env));
        Say(env, 1, "!restart");
        Check.True(Last(env).Contains("已经投过"), "already voted");
        Check.Equal(0, env.Of(EventTypes.RestartRequested).Count, "not yet");
        Say(env, 2, "!restart");
        var rr = env.Of(EventTypes.RestartRequested).Single();
        Check.Equal("chat_vote", rr.D("reason"), "vote reason");
        Check.Equal("P1,P2", rr.D("requestedBy"), "voters");
    }

    [Test]
    public static void RestartVoteLeaverAndExpiry()
    {
        using var env = new Env();
        env.Api.Snap = Snapshots.Active(4);
        env.Tick();
        Say(env, 1, "!restart");
        env.Engine.OnPlayerDisconnected(1001, "P1");
        Say(env, 2, "!restart");
        Check.Equal(1, env.Engine.Chat.RestartVoteCount, "leaver's vote dropped");
        env.Clock.Advance(301);
        Say(env, 3, "!restart");
        Check.Equal(1, env.Engine.Chat.RestartVoteCount, "old vote expired");
        Check.Equal(0, env.Of(EventTypes.RestartRequested).Count, "no restart");
    }

    [Test]
    public static void RestartSwitches()
    {
        using (var env = new Env(c => c.Chat.RestartVote = false))
        {
            env.Tick();
            Say(env, 1, "!restart");
            Check.True(Last(env).Contains("投票已关闭"), "vote off");
        }
        using (var env = new Env(c => { c.Recovery.AllowRestart = false; c.Chat.Admins = new[] { "1001" }; }))
        {
            env.Tick();
            Say(env, 1, "!restart");
            Check.True(Last(env).Contains("不允许重启"), "restart not allowed");
            Say(env, 1, "!admin restart");
            Check.Equal(0, env.Of(EventTypes.RestartRequested).Count, "admin cannot either");
        }
    }

    [Test]
    public static void SleepVoteOffByDefault()
    {
        using (var env = new Env())
        {
            env.Tick();
            Say(env, 1, "!sleep");
            Check.True(Last(env).Contains("已关闭"), "off");
        }
        using (var env = new Env(c => c.Chat.SleepVote = true))
        {
            var s = Snapshots.Active(2);
            s.ReadyChecks!.Add(new ReadyCheckInfo { Name = "sleep", IsSleep = true, ReadyCount = 1, RequiredCount = 3 });
            env.Api.Snap = s;
            env.Tick();
            Say(env, 1, "!sleep");
            Check.True(Last(env).Contains("1/3"), "count: " + Last(env));
            Check.False(env.Api.Calls.Any(c => c.StartsWith("ReadyHost", System.StringComparison.Ordinal)), "only a hint");
        }
    }

    [Test]
    public static void EventOnlyInFestival()
    {
        using (var env = new Env())
        {
            env.Tick();
            Say(env, 1, "!event");
            Check.True(Last(env).Contains("不在节日"), "not festival");
            Check.False(env.Api.Calls.Contains("StartFestivalEvent"), "not called");
            var s = Snapshots.Active(1);
            s.InFestival = true;
            s.FestivalId = "spring13";
            env.Api.Snap = s;
            env.Tick();
            Say(env, 1, "!event");
            Check.True(env.Api.Calls.Contains("StartFestivalEvent"), "called");
        }
        using (var env = new Env(c => c.Chat.EventCommand = false))
        {
            var s = Snapshots.Active(1);
            s.InFestival = true;
            env.Api.Snap = s;
            env.Tick();
            Say(env, 1, "!event");
            Check.False(env.Api.Calls.Contains("StartFestivalEvent"), "switch off");
        }
    }

    [Test]
    public static void UnstickAndCooldown()
    {
        using var env = new Env(c => { c.Autopilot.Enabled = false; c.Chat.CommandRateLimitPerMinute = 10; });
        env.Tick();
        Say(env, 1, "!unstick");
        Check.True(Last(env).Contains("没有卡住"), "not needed when ACTIVE");
        env.Api.Snap = Snapshots.Menu("Odd");
        env.Tick();
        Say(env, 1, "!unstick");
        Check.True(env.Engine.RecoveryActive, "recovery started");
        Check.Equal("unstick", env.Engine.Recovery!.Reason, "reason");
        Check.Equal(RecoveryLevel.L1, env.Engine.Recovery.Level, "starts at L1");
        Check.Equal(RecoveryLevel.L3, env.Engine.Recovery.MaxLevel, "at most L3");
        Say(env, 2, "!unstick");
        Check.True(Last(env).Contains("正在恢复"), "busy");
        env.Api.Snap = Snapshots.Active(1);
        LadderTests.TickUntil(env, () => !env.Engine.RecoveryActive, 30, "episode end");
        env.Api.Snap = Snapshots.Menu("Odd");
        env.Tick();
        Say(env, 2, "!unstick");
        Check.True(Last(env).Contains("秒后再试"), "cooldown: " + Last(env));
        env.Clock.Advance(300);
        env.Tick();
        Say(env, 2, "!unstick");
        Check.True(env.Engine.RecoveryActive, "allowed after cooldown");
    }

    [Test]
    public static void ChatOffIgnoresEverything()
    {
        using var env = new Env(c => c.Chat.Enabled = false);
        env.Tick();
        Say(env, 1, "!status");
        Check.Equal(0, env.Api.Said.Count, "no reply");
        Check.Equal(0, env.Of(EventTypes.ChatCommand).Count, "no event");
    }

    [Test]
    public static void AdminByNameIsRejected()
    {
        // A name in Admins is dropped at start (with a warning); a player who joins with the
        // admin's name gets nothing. Only the multiplayer ID counts.
        using var env = new Env(c => c.Chat.Admins = new[] { "P1", "Alice", "0", "-77" });
        Check.Seq(new[] { "-77" }, env.Config.Chat.Admins, "only numbers kept");
        Check.True(env.Engine.ConfigWarnings.Any(w => w.Contains("Alice") && w.Contains("whoami")), "warning explains how to find the id");
        env.Api.Snap = Snapshots.Active(2);
        env.Tick();
        Say(env, 1, "!admin restart");
        Check.True(Last(env).Contains("只有管理员"), "name P1 is not an admin");
        env.Engine.OnChatMessage(1009, "Alice", "!admin restart");
        Check.Equal(0, env.Of(EventTypes.RestartRequested).Count, "no restart by name");
        env.Engine.OnChatMessage(-77, "Someone", "!admin reload");
        Check.True(Last(env).Contains("重新加载"), "negative id works");
        Check.False(env.Engine.Chat.IsAdmin(new ChatLine(0, "P1", "")), "id 0 never admin");
    }

    [Test]
    public static void WhoAmI()
    {
        using var env = new Env();
        env.Api.Snap = Snapshots.Active(1);
        env.Tick();
        Say(env, 1, "!whoami");
        Check.True(Last(env).Contains("1001") && Last(env).Contains("P1"), "own id: " + Last(env));
        Say(env, 1, "!help");
        Check.True(Last(env).Contains("!whoami"), "listed in help");
    }

    [Test]
    public static void RestartVoteNeedsTwoWhenTwoOnline()
    {
        Check.Equal(1, ChatCommands.VotesNeeded(1), "alone");
        Check.Equal(1, ChatCommands.VotesNeeded(0), "zero");
        Check.Equal(2, ChatCommands.VotesNeeded(2), "two online");
        Check.Equal(2, ChatCommands.VotesNeeded(3), "three online");
        Check.Equal(3, ChatCommands.VotesNeeded(4), "four online");
        Check.Equal(2, ChatCommands.VotesNeeded(null), "unknown: 2");

        using var env = new Env();
        env.Api.Snap = Snapshots.Active(2);
        env.Tick();
        Say(env, 1, "!restart");
        Check.Equal(0, env.Of(EventTypes.RestartRequested).Count, "one vote of two players is not enough");
        Say(env, 2, "!restart");
        Check.Equal(1, env.Of(EventTypes.RestartRequested).Count, "two votes pass");

        using var env2 = new Env();
        env2.Api.Snap = Snapshots.Active(1);
        env2.Api.Snap.OnlinePlayers = null;
        env2.Tick();
        Say(env2, 1, "!restart");
        Check.Equal(0, env2.Of(EventTypes.RestartRequested).Count, "unknown player count needs 2 votes");
    }

    [Test]
    public static void RestartCooldownSurvivesRestart()
    {
        using var env = new Env(c => c.Chat.CommandRateLimitPerMinute = 10);
        env.Api.Snap = Snapshots.Active(1);
        env.Tick();
        Say(env, 1, "!restart");
        Check.Equal(1, env.Of(EventTypes.RestartRequested).Count, "a lone player may restart once");
        Check.True(System.IO.File.Exists(env.Dir.Paths.ChatRestartFile), "time saved in the data dir");

        // The game restarts (new engine, same folders). The cooldown still holds.
        env.Restart();
        env.Events.Clear();
        env.Tick();
        env.Clock.Advance(5 * 60);
        Say(env, 1, "!restart");
        Check.Equal(0, env.Of(EventTypes.RestartRequested).Count, "blocked by the cooldown after the restart");
        Check.True(Last(env).Contains("25 分钟后"), "cooldown text: " + Last(env));
        Check.Equal(0, env.Engine.Chat.RestartVoteCount, "no vote recorded during cooldown");

        env.Clock.Advance(31 * 60);
        Say(env, 1, "!restart");
        Check.Equal(1, env.Of(EventTypes.RestartRequested).Count, "allowed again after 30 minutes");
    }

    [Test]
    public static void AdminRestartIgnoresCooldown()
    {
        using var env = new Env(c => c.Chat.Admins = new[] { "1001" });
        env.Api.Snap = Snapshots.Active(1);
        env.Tick();
        Say(env, 2, "!restart");
        Check.Equal(1, env.Of(EventTypes.RestartRequested).Count, "vote restart");
        env.Restart();
        env.Events.Clear();
        env.Tick();
        env.Clock.Advance(3 * 60);
        Say(env, 1, "!admin restart");
        Check.Equal("chat_admin", env.Of(EventTypes.RestartRequested).Single().D("reason"), "admin restart during cooldown");
    }
}
