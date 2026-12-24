// Copyright (c) 2026 Puppy Stardew Server Contributors. MIT License.
using System;
using System.IO;
using System.Linq;
using System.Text.Json;
using HostGuard.Core;

namespace HostGuard.Core.Tests;

public static class IpcTests
{
    [Test]
    public static void StateFileExactFields()
    {
        using var env = new Env();
        var s = Snapshots.Active(2);
        s.ReadyChecks!.Add(new ReadyCheckInfo { Name = "festivalStart", ReadyCount = 1, RequiredCount = 3 });
        s.QuestionChoices = new System.Collections.Generic.List<string> { "SECRET_OPTION_TEXT" };
        env.Api.Snap = s;
        env.Tick();
        Check.False(File.Exists(env.Dir.Paths.StateFile + ".tmp"), "no leftover tmp");
        var text = File.ReadAllText(env.Dir.Paths.StateFile);
        Check.False(text.Contains("SECRET_OPTION_TEXT"), "question text never written");
        using var doc = JsonDocument.Parse(text);
        var r = doc.RootElement;
        Check.Seq(new[] { "schemaVersion", "tick", "wallClockUtc", "pid", "state", "since", "onlineCount", "onlinePlayers", "date", "snapshot",
                "noProgressSeconds", "lastFingerprintId", "recovery", "safeMode", "policy", "versions", "degraded", "watchdogOnly", "testMode" },
            r.EnumerateObject().Select(p => p.Name), "top-level fields");
        Check.Seq(new[] { "location", "tileX", "tileY", "inBed", "isPaused", "menuType", "dialogueUp", "dialogueHash", "eventId", "eventSkippable",
                "eventCommandIndex", "isFestivalEvent", "isFestivalDay", "festivalId", "inFestival", "minigame", "readyChecks", "netReady", "saveName" },
            r.GetProperty("snapshot").EnumerateObject().Select(p => p.Name), "snapshot fields");
        Check.Seq(new[] { "season", "day", "year", "time", "dayNumber" }, r.GetProperty("date").EnumerateObject().Select(p => p.Name), "date fields");
        Check.Seq(new[] { "festivalPolicy", "eventPolicy", "overrideExpiresUtc" }, r.GetProperty("policy").EnumerateObject().Select(p => p.Name), "policy fields");
        Check.Seq(new[] { "game", "smapi", "hostguard", "rules" }, r.GetProperty("versions").EnumerateObject().Select(p => p.Name), "versions fields");
        Check.Equal(1, r.GetProperty("schemaVersion").GetInt32(), "schema");
        Check.Equal(1L, r.GetProperty("tick").GetInt64(), "tick");
        Check.Equal(4321, r.GetProperty("pid").GetInt32(), "pid");
        Check.Equal("ACTIVE", r.GetProperty("state").GetString(), "state");
        Check.Equal(2, r.GetProperty("onlineCount").GetInt32(), "online");
        Check.Seq(new[] { "P1", "P2" }, r.GetProperty("onlinePlayers").EnumerateArray().Select(e => e.GetString()), "names");
        Check.Equal("2026-12-16T05:00:01.000Z", r.GetProperty("wallClockUtc").GetString(), "iso time");
        Check.Equal(JsonValueKind.Null, r.GetProperty("recovery").ValueKind, "recovery null");
        Check.Equal(JsonValueKind.Null, r.GetProperty("snapshot").GetProperty("menuType").ValueKind, "null field");
        Check.Equal("festivalStart", r.GetProperty("snapshot").GetProperty("readyChecks")[0].GetProperty("name").GetString(), "ready check");
        Check.Equal(3, r.GetProperty("versions").GetProperty("rules").GetInt32(), "rules version");
        Check.Equal("attend", r.GetProperty("policy").GetProperty("festivalPolicy").GetString(), "policy");
    }

    [Test]
    public static void StateFileOnTitleAndFailure()
    {
        using var env = new Env();
        env.Api.Snap = Snapshots.Title();
        env.Tick();
        using (var doc = env.StateJson())
        {
            Check.Equal("TITLE", doc.RootElement.GetProperty("state").GetString(), "title state");
            Check.Equal(JsonValueKind.Null, doc.RootElement.GetProperty("date").ValueKind, "date null at title");
        }
        env.Api.ThrowOnSnapshot = true;
        env.Tick();
        using (var doc = env.StateJson())
        {
            Check.Equal(2L, doc.RootElement.GetProperty("tick").GetInt64(), "still written");
            Check.Equal(JsonValueKind.Null, doc.RootElement.GetProperty("snapshot").ValueKind, "snapshot null");
            Check.Equal(JsonValueKind.Null, doc.RootElement.GetProperty("onlineCount").ValueKind, "online null");
        }
        Check.True(env.Of(EventTypes.Error).Any(e => (string?)e.D("where") == "snapshot"), "error event");
        env.Tick(5);
        Check.Equal(1, env.Of(EventTypes.Error).Count(e => (string?)e.D("where") == "snapshot"), "error throttled");
    }

    [Test]
    public static void IpcOffWritesNothing()
    {
        using var env = new Env(c => c.Ipc.Enabled = false);
        env.Tick(3);
        Check.False(File.Exists(env.Dir.Paths.StateFile), "no state file");
        Check.False(Directory.Exists(env.Dir.Paths.CommandsDir), "no command dir");
    }

    [Test]
    public static void CommandResultAndCleanup()
    {
        using var env = new Env();
        env.Api.Snap = Snapshots.Active(1);
        var name = env.SendCommand("c1", "chat_say", "{\"text\":\"你好\"}");
        env.Tick();
        Check.False(File.Exists(Path.Combine(env.Dir.Paths.CommandsDir, name)), "request deleted");
        var r = env.Result(name);
        Check.Seq(new[] { "id", "accepted", "error", "result", "finishedUtc" }, r.EnumerateObject().Select(p => p.Name), "result fields");
        Check.Equal("c1", r.GetProperty("id").GetString(), "id");
        Check.True(r.GetProperty("accepted").GetBoolean(), "accepted");
        Check.Equal(JsonValueKind.Null, r.GetProperty("error").ValueKind, "no error");
        Check.Equal("你好", env.Api.Said.Single(), "said");
        var ev = env.Of(EventTypes.CommandReceived).Single();
        Check.Equal("chat_say", ev.D("type"), "event type");
        Check.False(File.ReadAllText(env.Dir.Paths.EventsFile).Contains("你好"), "chat text not logged");
    }

    [Test]
    public static void Whitelist()
    {
        using var env = new Env();
        var n = env.SendCommand("w1", "rm_rf");
        env.Tick();
        Check.Equal("unknown_type", env.Result(n).GetProperty("error").GetString(), "unknown type");
    }

    [Test]
    public static void Idempotent()
    {
        using var env = new Env();
        var a = env.SendCommand("same", "chat_say", "{\"text\":\"hi\"}", "1-a.json");
        env.Tick();
        env.Clock.Advance(10);
        var b = env.SendCommand("same", "chat_say", "{\"text\":\"hi\"}", "2-a.json");
        env.Tick();
        Check.Equal(1, env.Api.Said.Count, "ran once");
        Check.True(env.Result(b).GetProperty("accepted").GetBoolean(), "repeat gets the first result");
        Check.Equal(true, env.Of(EventTypes.CommandReceived).Last().D("duplicate"), "marked duplicate in log");

        // After a game restart the id is still known from done/.
        env.Restart();
        env.SendCommand("same", "chat_say", "{\"text\":\"hi\"}", "3-a.json");
        env.Tick();
        Check.Equal(1, env.Api.Said.Count, "still once after restart");
    }

    [Test]
    public static void RateLimitPerType()
    {
        using var env = new Env();
        var a = env.SendCommand("r1", "chat_say", "{\"text\":\"a\"}", "1-r1.json");
        var b = env.SendCommand("r2", "chat_say", "{\"text\":\"b\"}", "2-r2.json");
        var c = env.SendCommand("r3", "dump_snapshot", "{}", "3-r3.json");
        env.Tick();
        Check.True(env.Result(a).GetProperty("accepted").GetBoolean(), "first ok");
        Check.Equal("rate_limited", env.Result(b).GetProperty("error").GetString(), "second rate limited");
        Check.True(env.Result(c).GetProperty("accepted").GetBoolean(), "other type ok");
        env.Clock.Advance(5);
        var d = env.SendCommand("r4", "chat_say", "{\"text\":\"d\"}", "4-r4.json");
        env.Tick();
        Check.True(env.Result(d).GetProperty("accepted").GetBoolean(), "ok after 5 s");
        var file = env.Result(c).GetProperty("result").GetProperty("file").GetString()!;
        Check.True(File.Exists(Path.Combine(env.Dir.Paths.DataDir, file)), "snapshot dumped");
        using var dump = JsonDocument.Parse(File.ReadAllText(Path.Combine(env.Dir.Paths.DataDir, file)));
        Check.False(dump.RootElement.GetProperty("testMode").GetBoolean(), "snapshot has testMode");
    }

    [Test]
    public static void StateFileTestModeFlag()
    {
        using (var env = new Env())
        {
            env.Tick();
            using var doc = env.StateJson();
            Check.Equal(JsonValueKind.False, doc.RootElement.GetProperty("testMode").ValueKind, "false by default");
        }
        using (var env = new Env(c => c.TestMode = true))
        {
            env.Tick();
            using var doc = env.StateJson();
            Check.True(doc.RootElement.GetProperty("testMode").GetBoolean(), "true when TestMode is on");
        }
    }

    [Test]
    public static void SaveNowOnlyWhenNobodyOnline()
    {
        using var env = new Env();
        env.Api.Snap = Snapshots.Active(1);
        var a = env.SendCommand("s1", "save_now");
        env.Tick();
        Check.Equal("players_online", env.Result(a).GetProperty("error").GetString(), "refused");
        Check.False(env.Api.Calls.Contains("SaveNow"), "not saved");
        env.Api.Snap = Snapshots.Active(0);
        env.Clock.Advance(5);
        var b = env.SendCommand("s2", "save_now");
        env.Tick();
        Check.True(env.Result(b).GetProperty("accepted").GetBoolean(), "accepted");
        Check.True(env.Api.Calls.Contains("SaveNow"), "saved");
    }

    [Test]
    public static void TestModeCommands()
    {
        using (var env = new Env())
        {
            var a = env.SendCommand("t1", "test_console", "{\"name\":\"world_setday\",\"args\":[\"12\"]}");
            var b = env.SendCommand("t2", "test_sleep_host");
            env.Tick();
            Check.Equal("test_mode_off", env.Result(a).GetProperty("error").GetString(), "refused");
            Check.Equal("test_mode_off", env.Result(b).GetProperty("error").GetString(), "refused");
            Check.Equal(0, env.Api.Calls.Count, "nothing ran");
        }
        using (var env = new Env(c => c.TestMode = true))
        {
            var a = env.SendCommand("t1", "test_console", "{\"name\":\"world_setday\",\"args\":[\"12\"]}");
            var b = env.SendCommand("t2", "test_console", "{\"name\":\"debug\",\"args\":[]}", "zz-t2.json");
            env.Tick();
            Check.True(env.Result(a).GetProperty("accepted").GetBoolean(), "accepted");
            Check.True(env.Api.Calls.Contains("TestConsole:world_setday:12"), "ran");
            Check.Equal("bad_args", env.Result(b).GetProperty("error").GetString(), "only whitelisted console commands");
        }
    }

    [Test]
    public static void ArgValidation()
    {
        using var env = new Env(c => c.Recovery.AllowRestart = false);
        var long201 = new string('x', 201);
        var a = env.SendCommand("v1", "chat_say", "{\"text\":\"" + long201 + "\"}", "1.json");
        var b = env.SendCommand("v2", "set_policy", "{\"festivalPolicy\":\"maybe\"}", "2.json");
        var c = env.SendCommand("v3", "force_level", "{\"level\":\"L9\"}", "3.json");
        var d = env.SendCommand("v4", "force_level", "{\"level\":\"L5\"}", "4.json");
        var e = env.SendCommand("v5", "set_policy", "{\"festivalPolicy\":\"skip\",\"ttlMinutes\":2,\"extra\":1}", "5.json");
        env.Tick();
        Check.Equal("bad_args", env.Result(a).GetProperty("error").GetString(), "text too long");
        Check.Equal("bad_args", env.Result(b).GetProperty("error").GetString(), "bad policy");
        Check.Equal("bad_args", env.Result(c).GetProperty("error").GetString(), "bad level");
        Check.Equal("restart_not_allowed", env.Result(d).GetProperty("error").GetString(), "L5 needs AllowRestart");
        Check.Equal("bad_args", env.Result(e).GetProperty("error").GetString(), "unknown arg");
    }

    [Test]
    public static void BadFilesGoToFailed()
    {
        using var env = new Env();
        Directory.CreateDirectory(env.Dir.Paths.CommandsDir);
        File.WriteAllText(Path.Combine(env.Dir.Paths.CommandsDir, "1-bad.json"), "{not json");
        File.WriteAllText(Path.Combine(env.Dir.Paths.CommandsDir, "2-noid.json"), "{\"type\":\"save_now\"}");
        File.WriteAllText(Path.Combine(env.Dir.Paths.CommandsDir, "3-wip.json.tmp"), "{");
        env.Tick();
        Check.True(File.Exists(Path.Combine(env.Dir.Paths.CommandsFailedDir, "1-bad.json")), "bad json moved");
        Check.True(File.Exists(Path.Combine(env.Dir.Paths.CommandsFailedDir, "2-noid.json")), "no id moved");
        Check.True(File.Exists(Path.Combine(env.Dir.Paths.CommandsDir, "3-wip.json.tmp")), "tmp left alone");
        Check.Equal(2, env.Of(EventTypes.Error).Count(x => (string?)x.D("where") == "commands"), "error events");
    }

    [Test]
    public static void SetPolicyWithTtl()
    {
        using var env = new Env();
        var n = env.SendCommand("p1", "set_policy", "{\"festivalPolicy\":\"skip\",\"eventPolicy\":\"skip_private_only\",\"ttlMinutes\":2}");
        env.Tick();
        Check.True(env.Result(n).GetProperty("accepted").GetBoolean(), "accepted");
        using (var doc = env.StateJson())
        {
            var p = doc.RootElement.GetProperty("policy");
            Check.Equal("skip", p.GetProperty("festivalPolicy").GetString(), "festival");
            Check.Equal("skip_private_only", p.GetProperty("eventPolicy").GetString(), "event");
            Check.Equal(CoreJson.Iso(env.Clock.UtcNow.AddMinutes(2)), p.GetProperty("overrideExpiresUtc").GetString(), "expiry");
        }
        env.Tick(119);
        Check.Equal("skip", env.Engine.Policy.FestivalPolicy, "still on before expiry");
        env.Tick();
        Check.Equal("attend", env.Engine.Policy.FestivalPolicy, "back to config");
        Check.Equal("play", env.Engine.Policy.EventPolicy, "event back");
        using (var doc = env.StateJson())
        {
            Check.Equal(JsonValueKind.Null, doc.RootElement.GetProperty("policy").GetProperty("overrideExpiresUtc").ValueKind, "expiry cleared");
        }
    }

    [Test]
    public static void PolicyStateRules()
    {
        var cfg = new PolicyConfig();
        var p = new PolicyState(cfg);
        var now = new DateTime(2026, 1, 1, 0, 0, 0, DateTimeKind.Utc);
        Check.False(p.SetOverride(null, null, 10, now), "nothing given");
        Check.False(p.SetOverride("never", null, 10, now), "bad festival");
        Check.False(p.SetOverride(null, "skip", 10, now), "bad event");
        Check.False(p.SetOverride("skip", null, 0, now), "ttl 0");
        Check.True(p.SetOverride("skip", null, 1, now), "ok");
        Check.False(p.Expire(now.AddSeconds(59)), "not yet");
        Check.True(p.Expire(now.AddSeconds(60)), "expired");
        Check.Equal("attend", p.FestivalPolicy, "config again");
    }

    [Test]
    public static void ReadyHostAndExitSafeMode()
    {
        using var env = new Env();
        var s = Snapshots.Active(1);
        s.ReadyChecks!.Add(new ReadyCheckInfo { Name = "sleep", IsSleep = true, ReadyCount = 1, RequiredCount = 2 });
        env.Api.Snap = s;
        var a = env.SendCommand("h1", "ready_host", "{}", "1.json");
        var b = env.SendCommand("h2", "exit_safe_mode", "{}", "2.json");
        env.Tick();
        Check.Equal("host_not_in_bed", env.Result(a).GetProperty("error").GetString(), "sleep only in bed");
        Check.False(env.Result(b).GetProperty("result").GetProperty("wasActive").GetBoolean(), "was not active");
    }
}
