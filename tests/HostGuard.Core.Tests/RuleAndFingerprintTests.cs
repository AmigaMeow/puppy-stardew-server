// Copyright (c) 2026 Puppy Stardew Server Contributors. MIT License.
using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text.Json;
using HostGuard.Core;

namespace HostGuard.Core.Tests;

public static class RuleAndFingerprintTests
{
    private static string R(string rule) => "{\"version\":3,\"rules\":[" + rule + "]}";

    [Test]
    public static void ValidRuleTableParses()
    {
        var r = RuleTable.Parse(R(
            "{\"id\":\"a\",\"match\":{\"menuType\":\"M\"},\"action\":{\"type\":\"confirm_menu\"}}," +
            "{\"id\":\"b\",\"match\":{\"state\":\"IN_MENU\",\"dialogueUp\":true},\"action\":{\"type\":\"press_key\",\"key\":\"Escape\"}}," +
            "{\"id\":\"c\",\"match\":{\"eventId\":\"e\"},\"action\":{\"type\":\"choose\",\"textContains\":\"ok\"}}," +
            "{\"id\":\"d\",\"match\":{\"festivalId\":\"f\"},\"action\":{\"type\":\"park\",\"tile\":[1,2]}}," +
            "{\"id\":\"e\",\"match\":{\"location\":\"L\"},\"action\":{\"type\":\"warp\",\"location\":\"Farm\",\"tile\":[3,4]}}," +
            "{\"id\":\"f\",\"match\":{\"minigame\":\"G\"},\"action\":{\"type\":\"wait\",\"seconds\":5}}," +
            "{\"id\":\"g\",\"match\":{\"menuType\":\"N\"},\"action\":{\"type\":\"notify\",\"message\":\"hi\"}}," +
            "{\"id\":\"h\",\"match\":{\"menuType\":\"O\"},\"action\":{\"type\":\"escalate\"}}," +
            "{\"id\":\"i\",\"match\":{\"menuType\":\"P\"},\"action\":{\"type\":\"choose\",\"index\":1}}," +
            "{\"id\":\"j\",\"match\":{\"menuType\":\"Q\"},\"action\":{\"type\":\"skip_event\"}}," +
            "{\"id\":\"k\",\"match\":{\"menuType\":\"S\"},\"action\":{\"type\":\"advance_dialogue\"}}," +
            "{\"id\":\"l\",\"match\":{\"menuType\":\"T\"},\"action\":{\"type\":\"close_menu\"}}"));
        Check.True(r.Ok, "valid: " + string.Join("; ", r.Errors));
        Check.Equal(12, r.Table!.Rules.Count, "count");
        Check.Equal(3, r.Table.Version, "version");
    }

    [Test]
    public static void EachBadCaseRejectsWholeFile()
    {
        var good = "{\"id\":\"ok\",\"match\":{\"menuType\":\"M\"},\"action\":{\"type\":\"confirm_menu\"}}";
        var bad = new Dictionary<string, string>
        {
            ["broken json"] = "{\"version\":3,\"rules\":[",
            ["root not object"] = "[]",
            ["missing version"] = "{\"rules\":[]}",
            ["version zero"] = "{\"version\":0,\"rules\":[]}",
            ["rules not array"] = "{\"version\":3,\"rules\":{}}",
            ["unknown top field"] = "{\"version\":3,\"rules\":[],\"x\":1}",
            ["rule not object"] = R("1"),
            ["missing match"] = R("{\"id\":\"x\",\"action\":{\"type\":\"confirm_menu\"}}"),
            ["missing action"] = R("{\"id\":\"x\",\"match\":{\"menuType\":\"M\"}}"),
            ["unknown action"] = R("{\"id\":\"x\",\"match\":{\"menuType\":\"M\"},\"action\":{\"type\":\"explode\"}}"),
            ["action without type"] = R("{\"id\":\"x\",\"match\":{\"menuType\":\"M\"},\"action\":{}}"),
            ["press_key no key"] = R("{\"id\":\"x\",\"match\":{\"menuType\":\"M\"},\"action\":{\"type\":\"press_key\"}}"),
            ["press_key bad key"] = R("{\"id\":\"x\",\"match\":{\"menuType\":\"M\"},\"action\":{\"type\":\"press_key\",\"key\":\"F1\"}}"),
            ["press_key wrong case"] = R("{\"id\":\"x\",\"match\":{\"menuType\":\"M\"},\"action\":{\"type\":\"press_key\",\"key\":\"escape\"}}"),
            ["choose neither"] = R("{\"id\":\"x\",\"match\":{\"menuType\":\"M\"},\"action\":{\"type\":\"choose\"}}"),
            ["choose both"] = R("{\"id\":\"x\",\"match\":{\"menuType\":\"M\"},\"action\":{\"type\":\"choose\",\"index\":0,\"textContains\":\"a\"}}"),
            ["choose negative"] = R("{\"id\":\"x\",\"match\":{\"menuType\":\"M\"},\"action\":{\"type\":\"choose\",\"index\":-1}}"),
            ["warp no location"] = R("{\"id\":\"x\",\"match\":{\"menuType\":\"M\"},\"action\":{\"type\":\"warp\",\"tile\":[1,2]}}"),
            ["warp bad tile"] = R("{\"id\":\"x\",\"match\":{\"menuType\":\"M\"},\"action\":{\"type\":\"warp\",\"location\":\"Farm\",\"tile\":[1]}}"),
            ["park no tile"] = R("{\"id\":\"x\",\"match\":{\"menuType\":\"M\"},\"action\":{\"type\":\"park\"}}"),
            ["wait no seconds"] = R("{\"id\":\"x\",\"match\":{\"menuType\":\"M\"},\"action\":{\"type\":\"wait\"}}"),
            ["wait zero"] = R("{\"id\":\"x\",\"match\":{\"menuType\":\"M\"},\"action\":{\"type\":\"wait\",\"seconds\":0}}"),
            ["notify no message"] = R("{\"id\":\"x\",\"match\":{\"menuType\":\"M\"},\"action\":{\"type\":\"notify\"}}"),
            ["extra action field"] = R("{\"id\":\"x\",\"match\":{\"menuType\":\"M\"},\"action\":{\"type\":\"confirm_menu\",\"key\":\"Y\"}}"),
            ["unknown match field"] = R("{\"id\":\"x\",\"match\":{\"menu\":\"M\"},\"action\":{\"type\":\"confirm_menu\"}}"),
            ["empty match"] = R("{\"id\":\"x\",\"match\":{},\"action\":{\"type\":\"confirm_menu\"}}"),
            ["bad state"] = R("{\"id\":\"x\",\"match\":{\"state\":\"in_menu\"},\"action\":{\"type\":\"confirm_menu\"}}"),
            ["dialogueUp not bool"] = R("{\"id\":\"x\",\"match\":{\"dialogueUp\":\"yes\"},\"action\":{\"type\":\"confirm_menu\"}}"),
            ["duplicate id"] = R(good + "," + good),
            ["unknown rule field"] = R("{\"id\":\"x\",\"when\":1,\"match\":{\"menuType\":\"M\"},\"action\":{\"type\":\"confirm_menu\"}}"),
        };
        foreach (var kv in bad)
        {
            // Put one good rule next to the bad one where possible: the whole file must still fail.
            var r = RuleTable.Parse(kv.Value);
            Check.False(r.Ok, "rejected: " + kv.Key);
            Check.True(r.Table == null, "no table: " + kv.Key);
            Check.True(r.Errors.Count > 0, "has errors: " + kv.Key);
        }
        var mixed = RuleTable.Parse(R(good + ",{\"id\":\"y\",\"match\":{\"menuType\":\"M\"},\"action\":{\"type\":\"explode\"}}"));
        Check.False(mixed.Ok, "one bad rule rejects the good one too");
    }

    [Test]
    public static void MatchOrder()
    {
        var r = RuleTable.Parse(R(
            "{\"id\":\"one-field\",\"match\":{\"menuType\":\"M\"},\"action\":{\"type\":\"confirm_menu\"}}," +
            "{\"id\":\"one-field-later\",\"match\":{\"location\":\"Farm\"},\"action\":{\"type\":\"close_menu\"}}," +
            "{\"id\":\"two-fields\",\"match\":{\"menuType\":\"M\",\"state\":\"IN_MENU\"},\"action\":{\"type\":\"close_menu\"}}," +
            "{\"id\":\"off\",\"enabled\":false,\"match\":{\"menuType\":\"M\",\"state\":\"IN_MENU\",\"location\":\"Farm\"},\"action\":{\"type\":\"close_menu\"}}," +
            "{\"id\":\"skip\",\"match\":{\"menuType\":\"Z\"},\"action\":{\"type\":\"skip_event\"}}")).Table!;
        var s = Snapshots.Menu("M");
        Check.Equal("two-fields", r.FindMatch(HostState.IN_MENU, s)!.Id, "more fields first, disabled skipped");
        Check.Equal("one-field", r.FindMatch(HostState.DAY_TRANSITION, s)!.Id, "same count: file order");
        Check.Equal("one-field-later", r.FindMatch(HostState.ACTIVE, Snapshots.Active(1))!.Id, "location only");
        s.MenuType = "m";
        Check.Equal("one-field-later", r.FindMatch(HostState.ACTIVE, s)!.Id, "case-sensitive menu match");
        var z = Snapshots.Menu("Z");
        z.Location = "Town";
        Check.Equal("skip", r.FindMatch(HostState.IN_MENU, z)!.Id, "skip rule matches");
        Check.Equal(null, r.FindMatch(HostState.IN_MENU, z, new[] { "skip_event" }), "degraded action skipped");
    }

    [Test]
    public static void ReloadKeepsOldTableOnError()
    {
        using var env = new Env(null, LadderTests.CloseRule);
        Check.Equal(1, env.Engine.Rules.Rules.Count, "loaded");
        File.WriteAllText(env.Dir.Paths.RulesPath, "{\"version\":4,\"rules\":[{\"id\":\"x\"}]}");
        var name = env.SendCommand("r1", "reload_rules");
        env.Tick();
        var res = env.Result(name);
        Check.False(res.GetProperty("accepted").GetBoolean(), "not accepted");
        Check.Equal("invalid_rules", res.GetProperty("error").GetString(), "error");
        Check.Equal(3, env.Engine.Rules.Version, "old table kept");
        Check.True(env.Of(EventTypes.Error).Any(e => (string?)e.D("where") == "rules"), "error event");
        Check.Equal(3, env.StateJson().RootElement.GetProperty("versions").GetProperty("rules").GetInt32(), "state file still says 3");
    }

    [Test]
    public static void FingerprintIdStable()
    {
        var k = FingerprintKey.From(HostState.IN_MENU, Snapshots.Menu("ShippingMenu"));
        Check.Equal("{\"date\":{\"day\":5,\"season\":\"spring\",\"year\":1},\"dialogueHash\":null,\"eventId\":null,\"festivalId\":null,\"location\":\"Farm\",\"menuType\":\"ShippingMenu\",\"state\":\"IN_MENU\"}",
            k.CanonicalJson(), "canonical json");
        var id = k.Id();
        Check.Equal(12, id.Length, "12 chars");
        Check.True(id.All(c => (c >= '0' && c <= '9') || (c >= 'a' && c <= 'f')), "lower hex");
        Check.Equal(CoreJson.Sha256Hex(k.CanonicalJson()).Substring(0, 12), id, "sha-256 prefix");
        var s2 = Snapshots.Menu("ShippingMenu");
        s2.TileX = 99; // not part of the fingerprint
        s2.Date!.Time = 2000;
        Check.Equal(id, FingerprintKey.From(HostState.IN_MENU, s2).Id(), "same situation, same id");
        Check.True(id != FingerprintKey.From(HostState.IN_MENU, Snapshots.Menu("LevelUpMenu")).Id(), "other menu, other id");
    }

    [Test]
    public static void FingerprintRepeatsAndFile()
    {
        using var dir = new TempDir();
        var store = new FingerprintStore(dir.Paths.FingerprintsFile);
        var k = FingerprintKey.From(HostState.IN_EVENT, Snapshots.Menu("M"));
        var t = new DateTime(2026, 1, 2, 0, 0, 0, DateTimeKind.Utc);
        var h1 = store.Record(k, t.AddHours(-30), 3, "1.6", "1.0", null);
        Check.True(h1.IsNew, "new");
        var h2 = store.Record(k, t.AddHours(-1), 3, "1.6", "1.0", null);
        Check.Equal(1, h2.HitsLast24h, "old hit outside 24 h dropped");
        store.Record(k, t.AddMinutes(-30), 3, "1.6", "1.0", null);
        var h4 = store.Record(k, t, 3, "1.6", "1.0", "rule-x");
        Check.Equal(3, h4.HitsLast24h, "3 in 24 h");
        Check.True(h4.Repeated, "repeated");
        Check.Equal(1, h4.LevelRaise, "raise one level");
        Check.Equal(4L, h4.Item.Count, "total count");
        for (int i = 0; i < 20; i++)
        {
            store.Record(k, t.AddSeconds(i + 1), 3, null, null, null);
        }
        Check.Equal(1, store.Record(k, t.AddSeconds(30), 3, null, null, null).LevelRaise, "still one level (contract), however many repeats");
        store.Save();

        using var doc = JsonDocument.Parse(File.ReadAllText(dir.Paths.FingerprintsFile));
        Check.Equal(1, doc.RootElement.GetProperty("version").GetInt32(), "version 1");
        var item = doc.RootElement.GetProperty("items")[0];
        Check.Seq(new[] { "id", "state", "menuType", "eventId", "festivalId", "location", "date", "dialogueHash", "firstSeen", "lastSeen", "count", "recentHits", "gameVersion", "modVersion", "ruleHit" },
            item.EnumerateObject().Select(p => p.Name), "item fields");
        Check.Seq(new[] { "season", "day", "year" }, item.GetProperty("date").EnumerateObject().Select(p => p.Name), "date fields");
        Check.Equal("rule-x", item.GetProperty("ruleHit").GetString(), "rule hit kept");

        var again = new FingerprintStore(dir.Paths.FingerprintsFile);
        Check.Equal(null, again.Load(), "reload ok");
        Check.Equal(k.Id(), again.Items.Single().Id, "same id after reload");
    }

    [Test]
    public static void FingerprintRepeatsCountAcrossGameDays()
    {
        using var dir = new TempDir();
        var store = new FingerprintStore(dir.Paths.FingerprintsFile);
        var t = new DateTime(2026, 1, 2, 0, 0, 0, DateTimeKind.Utc);
        FingerprintHit? last = null;
        var ids = new HashSet<string>();
        for (int day = 1; day <= 3; day++)
        {
            var s = Snapshots.Menu("StuckMenu");
            s.Date = new GameDate { Season = "spring", Day = day, Year = 1, Time = 900, DayNumber = day };
            var key = FingerprintKey.From(HostState.IN_MENU, s);
            ids.Add(key.Id());
            last = store.Record(key, t.AddMinutes(day * 20), 3, null, null, null);
        }
        Check.Equal(3, ids.Count, "the id still includes the date: three fingerprints");
        Check.Equal(3, last!.HitsLast24h, "repeats counted without the date");
        Check.True(last.Repeated, "repeated across game days");
        Check.Equal(1, last.LevelRaise, "one level up");

        var other = Snapshots.Menu("OtherMenu");
        var h = store.Record(FingerprintKey.From(HostState.IN_MENU, other), t.AddHours(2), 3, null, null, null);
        Check.Equal(1, h.HitsLast24h, "another situation counts on its own");
        var late = Snapshots.Menu("StuckMenu");
        late.Date = new GameDate { Season = "spring", Day = 9, Year = 1, Time = 900, DayNumber = 9 };
        Check.Equal(1, store.Record(FingerprintKey.From(HostState.IN_MENU, late), t.AddHours(30), 3, null, null, null).HitsLast24h,
            "hits older than 24 h are not counted");
    }
}
