// Copyright (c) 2026 Puppy Stardew Server Contributors. MIT License.
using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text.Json;
using System.Text.RegularExpressions;
using HostGuard.Core;

namespace HostGuard.Core.Tests;

public static class MiscTests
{
    private static string RepoFile(string relative)
    {
        var dir = new DirectoryInfo(AppContext.BaseDirectory);
        while (dir != null)
        {
            var p = Path.Combine(dir.FullName, relative);
            if (File.Exists(p))
            {
                return p;
            }
            dir = dir.Parent;
        }
        throw new Exception("not found: " + relative);
    }

    [Test]
    public static void EventLogRotationAndFields()
    {
        using var dir = new TempDir();
        var clock = new FakeClock();
        var log = new EventLog(dir.Paths.EventsFile, 1024, 3, clock);
        for (int i = 0; i < 200; i++)
        {
            log.Write(EventLevels.Info, EventTypes.AutopilotAction, new Dictionary<string, object?> { ["i"] = i, ["pad"] = new string('x', 50) });
        }
        Check.True(File.Exists(dir.Paths.EventsFile), "events.jsonl");
        Check.True(File.Exists(Path.Combine(dir.Paths.DataDir, "events.1.jsonl")), "events.1.jsonl");
        Check.True(File.Exists(Path.Combine(dir.Paths.DataDir, "events.2.jsonl")), "events.2.jsonl");
        Check.False(File.Exists(Path.Combine(dir.Paths.DataDir, "events.3.jsonl")), "only 3 files kept");
        foreach (var f in Directory.GetFiles(dir.Paths.DataDir, "events*.jsonl"))
        {
            Check.True(new FileInfo(f).Length <= 1024, "file within limit: " + f);
        }
        var line = File.ReadAllLines(dir.Paths.EventsFile).Last();
        using var doc = JsonDocument.Parse(line);
        Check.Seq(new[] { "ts", "tick", "level", "type", "state", "from", "to", "rule", "action", "fingerprintId", "detail" },
            doc.RootElement.EnumerateObject().Select(p => p.Name), "event fields");
        Check.Equal(199L, doc.RootElement.GetProperty("detail").GetProperty("i").GetInt64(), "newest line last");
        log.Write(EventLevels.Info, "made_up_type");
        using var doc2 = JsonDocument.Parse(File.ReadAllLines(dir.Paths.EventsFile).Last());
        Check.Equal("error", doc2.RootElement.GetProperty("type").GetString(), "unknown type becomes error");
    }

    [Test]
    public static void ConfigDefaultsMatchContract()
    {
        var c = new CoreConfig();
        Check.True(c.Monitor.Enabled, "Monitor.Enabled");
        Check.Equal("attend", c.Policy.FestivalPolicy, "FestivalPolicy");
        Check.Equal("play", c.Policy.EventPolicy, "EventPolicy");
        Check.Equal("first", c.Policy.DefaultChoice, "DefaultChoice");
        Check.Seq(new[] { "buy", "purchase", "discard", "trash", "购买", "丢弃", "卖" }, c.Policy.NeverChoose, "NeverChoose");
        Check.Equal(500, c.Autopilot.InputIntervalMs, "InputIntervalMs");
        Check.Equal(5, c.Autopilot.MaxRetriesPerSignature, "MaxRetries");
        Check.Equal(1500, c.Autopilot.DialogueAdvanceDelayMs, "DialogueAdvanceDelayMs");
        Check.False(c.Autopilot.PrivateEventDetection, "PrivateEventDetection");
        Check.Seq(new[] { 10, 30, 60, 20, 45, 120, 15 }, new[] { c.Thresholds.MenuSeconds, c.Thresholds.EventSeconds, c.Thresholds.FestivalSeconds,
            c.Thresholds.MinigameSeconds, c.Thresholds.TransitionSeconds, c.Thresholds.LoadingSeconds, c.Thresholds.AllReadySleepSeconds }, "thresholds");
        Check.Seq(new[] { 3, 10, 15, 15 }, c.Recovery.LevelTimeoutsSeconds, "LevelTimeoutsSeconds");
        Check.Equal(3, c.Recovery.RepeatFingerprintThreshold, "RepeatFingerprintThreshold");
        Check.True(c.Recovery.AllowRestart, "AllowRestart");
        Check.True(c.SafeMode.Enabled && !c.SafeMode.FestivalAttend, "SafeMode");
        Check.True(c.Chat.Enabled && c.Chat.Prefix == "!" && c.Chat.CommandRateLimitPerMinute == 3 && c.Chat.Admins.Length == 0
            && c.Chat.UnstickCooldownSeconds == 300 && c.Chat.RestartVote && !c.Chat.SleepVote && c.Chat.EventCommand
            && c.Chat.RestartCooldownMinutes == 30, "Chat");
        Check.Equal(3000, c.Thresholds.FestivalMaxSeconds, "FestivalMaxSeconds");
        Check.Equal(600, c.Thresholds.TransitionWithPlayersSeconds, "TransitionWithPlayersSeconds");
        Check.True(c.Ipc.Enabled, "Ipc");
        Check.True(c.Log.MaxFileMB == 10 && c.Log.MaxFiles == 10, "Log");
        Check.False(c.TestMode, "TestMode");
    }

    [Test]
    public static void ConfigReadsFromJsonAndNormalizes()
    {
        var json = "{\"Chat\":{\"Admins\":[\"Alice\"],\"SleepVote\":true},\"Recovery\":{\"LevelTimeoutsSeconds\":[1,2]},\"Policy\":{\"FestivalPolicy\":\"SKIP\"},\"TestMode\":true}";
        var c = JsonSerializer.Deserialize<CoreConfig>(json)!;
        Check.Seq(new[] { "Alice" }, c.Chat.Admins, "admins replaced, not appended");
        Check.True(c.Chat.SleepVote && c.Chat.RestartVote && c.TestMode, "other values");
        var warnings = c.Normalize();
        Check.Seq(new[] { 3, 10, 15, 15 }, c.Recovery.LevelTimeoutsSeconds, "bad timeouts reset");
        Check.Equal("skip", c.Policy.FestivalPolicy, "lower-cased");
        Check.Equal(0, c.Chat.Admins.Length, "a name in Admins is dropped (IDs only)");
        Check.True(warnings.Count >= 1, "warning for the fixed value");
    }

    [Test]
    public static void MessagesFallback()
    {
        var m = new MessageCatalog("zh");
        Check.Equal("可用命令：!a", m.Get("help", "!a"), "built-in zh");
        Check.Equal(null, m.LoadJson("{\"zh\":{\"help\":\"命令：{0}\",\"status\":\"坏的 {9}\"}}"), "load ok");
        Check.Equal("命令：!a", m.Get("help", "!a"), "file wins");
        Check.Equal("房主状态：a。游戏日期：b。在线 c 人。", m.Get("status", "a", "b", "c"), "bad placeholder falls back");
        Check.Equal("现在不在安全模式。", m.Get("safemode_not_active"), "missing key falls back");
        Check.Equal("no_such_key", m.Get("no_such_key"), "unknown key");
        Check.True(m.LoadJson("{broken") != null, "bad json reported");
        Check.Equal("可用命令：x", m.Get("help", "x"), "built-in after bad file");
        Check.Equal("Commands: x", new MessageCatalog("en-US").Get("help", "x"), "english");
        Check.Equal("zh", MessageCatalog.NormalizeLanguage(""), "default zh");
    }

    [Test]
    public static void DefaultRulesJsonLoads()
    {
        var r = RuleTable.LoadFile(RepoFile("src/HostGuard/rules.json"));
        Check.True(r.Ok, "valid: " + string.Join("; ", r.Errors));
        Check.Equal(3, r.Table!.Version, "version 3");
        var t = r.Table;
        Check.Equal("shipping-menu", t.FindMatch(HostState.DAY_TRANSITION, Snapshots.Menu("ShippingMenu"))!.Id, "shipping");
        Check.Equal("level-up-menu", t.FindMatch(HostState.IN_MENU, Snapshots.Menu("LevelUpMenu"))!.Id, "level up");
        Check.Equal("letter-viewer", t.FindMatch(HostState.IN_MENU, Snapshots.Menu("LetterViewerMenu"))!.Id, "letter");
        Check.Equal(null, t.FindMatch(HostState.IN_MENU, Snapshots.Menu("DialogueBox")), "dialogue rule is off by default");
        Check.True(t.Rules.All(x => !string.IsNullOrEmpty(x.Note)), "every rule has a note");
    }

    [Test]
    public static void DefaultMessagesJsonComplete()
    {
        var path = RepoFile("src/HostGuard/messages.json");
        using var doc = JsonDocument.Parse(File.ReadAllText(path));
        var placeholder = new Regex(@"\{(\d+)\}");
        foreach (var lang in new[] { "zh", "en" })
        {
            var file = doc.RootElement.GetProperty(lang).EnumerateObject().ToDictionary(p => p.Name, p => p.Value.GetString()!);
            var builtIn = MessageCatalog.BuiltIn[lang];
            Check.Seq(builtIn.Keys.OrderBy(k => k, StringComparer.Ordinal), file.Keys.OrderBy(k => k, StringComparer.Ordinal), lang + " keys");
            foreach (var kv in builtIn)
            {
                var want = placeholder.Matches(kv.Value).Select(x => x.Value).Distinct().OrderBy(x => x).ToList();
                var got = placeholder.Matches(file[kv.Key]).Select(x => x.Value).Distinct().OrderBy(x => x).ToList();
                Check.Seq(want, got, lang + " placeholders of " + kv.Key);
            }
        }
        var m = new MessageCatalog("zh");
        Check.Equal(null, m.LoadFile(path), "loads without error");
        Check.Seq(MessageCatalog.BuiltIn["zh"].Keys.OrderBy(k => k, StringComparer.Ordinal), MessageCatalog.BuiltIn["en"].Keys.OrderBy(k => k, StringComparer.Ordinal), "zh and en built-ins have the same keys");
    }

    [Test]
    public static void HooksWriteSupervisorEvents()
    {
        using var env = new Env();
        // Night of summer 28: DayEnding still sees the old day, Saved already sees fall 1.
        var s = Snapshots.Active(0, dayNumber: 56);
        s.Date!.Day = 28;
        s.Date.Season = "summer";
        env.Api.Snap = s;
        env.Engine.OnDayEnding();
        var next = Snapshots.Active(0, dayNumber: 57);
        next.Date!.Day = 1;
        next.Date.Season = "fall";
        env.Api.Snap = next;
        env.Engine.OnSaved();
        var saved = env.Of(EventTypes.Saved).Single();
        Check.Equal("Farm_123", saved.D("saveName"), "saveName");
        Check.Equal("fall", saved.D("season"), "season of the saved (new) day");
        Check.Equal(1, saved.D("day"), "day");
        Check.Equal(1, saved.D("year"), "year");
        Check.Equal(true, saved.D("isSeasonEnd"), "the save right after the season ended");

        // A save in the middle of day 28 (no DayEnding before it) is not a season end;
        // neither is a normal night.
        s.Date.Day = 28;
        env.Api.Snap = s;
        env.Engine.OnSaved();
        Check.Equal(false, env.Of(EventTypes.Saved).Last().D("isSeasonEnd"), "mid-day save on day 28");
        var d10 = Snapshots.Active(0, dayNumber: 10);
        env.Api.Snap = d10;
        env.Engine.OnDayEnding();
        env.Api.Snap = Snapshots.Active(0, dayNumber: 11);
        env.Engine.OnSaved();
        Check.Equal(false, env.Of(EventTypes.Saved).Last().D("isSeasonEnd"), "ordinary night");
        env.Engine.OnDayStarted();
        env.Engine.OnSaveLoaded();
        Check.Equal(1, env.Of(EventTypes.DayStarted).Count, "day_started");
        Check.Equal(1, env.Of(EventTypes.SaveLoaded).Count, "save_loaded");
        env.Engine.LogEvent(EventLevels.Info, EventTypes.FestivalStart, new Dictionary<string, object?> { ["festivalId"] = "spring13" });
        Check.Equal(1, env.Of(EventTypes.FestivalStart).Count, "mod events pass through");
    }

    [Test]
    public static void ThrowingGameNeverBreaksTick()
    {
        using var env = new Env(null, "{\"version\":3,\"rules\":[{\"id\":\"m\",\"match\":{\"menuType\":\"M\"},\"action\":{\"type\":\"confirm_menu\"}}]}");
        env.Api.Snap = Snapshots.Menu("M");
        env.Api.Result = _ => throw new InvalidOperationException("game bug");
        env.Tick(80);
        Check.True(env.Api.Calls.Count > 0, "actions were tried");
        Check.True(File.Exists(env.Dir.Paths.StateFile), "state file written");
        Check.True(env.Of(EventTypes.RuleHit).Any(e => ((string?)e.D("reason"))?.StartsWith("exception:", StringComparison.Ordinal) == true), "exception became failure");
    }
}
