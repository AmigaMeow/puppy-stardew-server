// Copyright (c) 2026 Puppy Stardew Server Contributors. MIT License.
using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text.Json;

namespace HostGuard.Core;

/// <summary>The describing fields of a stuck situation (no counters, no versions).</summary>
public sealed class FingerprintKey
{
    public string State { get; set; } = "";
    public string? MenuType { get; set; }
    public string? EventId { get; set; }
    public string? FestivalId { get; set; }
    public string? Location { get; set; }
    public string? Season { get; set; }
    public int? Day { get; set; }
    public int? Year { get; set; }
    public string? DialogueHash { get; set; }

    public static FingerprintKey From(HostState baseState, GameSnapshot s) => new FingerprintKey
    {
        State = baseState.Name(),
        MenuType = s.MenuType,
        EventId = s.EventId,
        FestivalId = s.FestivalId,
        Location = s.Location,
        Season = s.Date?.Season,
        Day = s.Date?.Day,
        Year = s.Date?.Year,
        DialogueHash = s.DialogueHash,
    };

    /// <summary>
    /// Stable canonical JSON: keys sorted by ordinal name at every level, no whitespace,
    /// date always an object (fields null when unknown).
    /// </summary>
    public string CanonicalJson() => CoreJson.Build(w =>
    {
        w.WriteStartObject();
        w.WritePropertyName("date");
        w.WriteStartObject();
        WriteInt(w, "day", Day);
        WriteStr(w, "season", Season);
        WriteInt(w, "year", Year);
        w.WriteEndObject();
        WriteStr(w, "dialogueHash", DialogueHash);
        WriteStr(w, "eventId", EventId);
        WriteStr(w, "festivalId", FestivalId);
        WriteStr(w, "location", Location);
        WriteStr(w, "menuType", MenuType);
        WriteStr(w, "state", State);
        w.WriteEndObject();
    });

    /// <summary>First 12 lower-case hex chars of SHA-256 of <see cref="CanonicalJson"/>.</summary>
    public string Id() => CoreJson.Sha256Hex(CanonicalJson()).Substring(0, 12);

    /// <summary>
    /// Key for counting repeats: the same fields without the game date. The id keeps the date
    /// (contract), so the same situation on another game day is another fingerprint; but
    /// "repeated within 24 hours" must count it across game days (one real day can pass many
    /// game days), so repeats are counted over every fingerprint with the same repeat key.
    /// </summary>
    public string RepeatKey() => CoreJson.Sha256Hex(CoreJson.Build(w =>
    {
        w.WriteStartObject();
        WriteStr(w, "dialogueHash", DialogueHash);
        WriteStr(w, "eventId", EventId);
        WriteStr(w, "festivalId", FestivalId);
        WriteStr(w, "location", Location);
        WriteStr(w, "menuType", MenuType);
        WriteStr(w, "state", State);
        w.WriteEndObject();
    })).Substring(0, 12);

    private static void WriteStr(Utf8JsonWriter w, string name, string? v)
    {
        if (v == null) w.WriteNull(name); else w.WriteString(name, v);
    }

    private static void WriteInt(Utf8JsonWriter w, string name, int? v)
    {
        if (v == null) w.WriteNull(name); else w.WriteNumber(name, v.Value);
    }
}

public sealed class FingerprintItem
{
    public string Id { get; set; } = "";
    public FingerprintKey Key { get; set; } = new FingerprintKey();
    public DateTime FirstSeen { get; set; }
    public DateTime LastSeen { get; set; }
    public long Count { get; set; }
    public List<DateTime> RecentHits { get; set; } = new List<DateTime>();
    public string? GameVersion { get; set; }
    public string? ModVersion { get; set; }
    public string? RuleHit { get; set; }
}

public sealed class FingerprintHit
{
    public FingerprintItem Item { get; set; } = new FingerprintItem();
    public bool IsNew { get; set; }

    /// <summary>
    /// Hits in the last 24 hours, this one included, over every fingerprint with the same
    /// <see cref="FingerprintKey.RepeatKey"/> (that is, ignoring the game date).
    /// </summary>
    public int HitsLast24h { get; set; }

    /// <summary>True when HitsLast24h reached the repeat threshold.</summary>
    public bool Repeated { get; set; }

    /// <summary>How many levels to raise the starting recovery level: 1 when repeated, else 0 (contract: "raise one level").</summary>
    public int LevelRaise { get; set; }
}

/// <summary>
/// logs/hostguard/fingerprints.json:
/// {"version":1,"items":[{"id","state","menuType","eventId","festivalId","location","date":{"season","day","year"},
/// "dialogueHash","firstSeen","lastSeen","count","recentHits":[...],"gameVersion","modVersion","ruleHit"}]}
/// </summary>
public sealed class FingerprintStore
{
    public const int MaxItems = 1000;
    public const int MaxRecentHits = 50;

    private readonly string _path;
    private readonly Dictionary<string, FingerprintItem> _items = new Dictionary<string, FingerprintItem>(StringComparer.Ordinal);

    public FingerprintStore(string path)
    {
        _path = path;
    }

    public IReadOnlyCollection<FingerprintItem> Items => _items.Values;

    public FingerprintItem? Get(string id) => _items.TryGetValue(id, out var it) ? it : null;

    /// <summary>Load the file. A missing file is fine; a broken file is renamed to .corrupt and an error string returned.</summary>
    public string? Load()
    {
        _items.Clear();
        if (!File.Exists(_path))
        {
            return null;
        }
        try
        {
            using var doc = JsonDocument.Parse(File.ReadAllText(_path));
            if (!doc.RootElement.TryGetProperty("items", out var items) || items.ValueKind != JsonValueKind.Array)
            {
                throw new JsonException("items missing");
            }
            foreach (var el in items.EnumerateArray())
            {
                var it = ReadItem(el);
                if (it != null)
                {
                    _items[it.Id] = it;
                }
            }
            return null;
        }
        catch (Exception ex)
        {
            try
            {
                File.Move(_path, _path + ".corrupt", true);
            }
            catch
            {
                // ignore
            }
            return $"指纹库读取失败，已改名为 fingerprints.json.corrupt 并重新开始：{ex.GetType().Name}: {ex.Message}";
        }
    }

    /// <summary>Record one stuck hit and save. <paramref name="threshold"/> = RepeatFingerprintThreshold.</summary>
    public FingerprintHit Record(FingerprintKey key, DateTime now, int threshold, string? gameVersion, string? modVersion, string? ruleHit)
    {
        var id = key.Id();
        bool isNew = !_items.TryGetValue(id, out var item);
        if (item == null)
        {
            item = new FingerprintItem { Id = id, Key = key, FirstSeen = now };
            _items[id] = item;
        }
        item.LastSeen = now;
        item.Count++;
        item.GameVersion = gameVersion;
        item.ModVersion = modVersion;
        if (ruleHit != null)
        {
            item.RuleHit = ruleHit;
        }
        item.RecentHits.Add(now);
        item.RecentHits = item.RecentHits.Where(t => now - t < TimeSpan.FromHours(24)).OrderBy(t => t).ToList();
        if (item.RecentHits.Count > MaxRecentHits)
        {
            item.RecentHits = item.RecentHits.Skip(item.RecentHits.Count - MaxRecentHits).ToList();
        }

        Trim();
        var repeatKey = key.RepeatKey();
        int hits = _items.Values
            .Where(i => i.Key.RepeatKey() == repeatKey)
            .Sum(i => i.RecentHits.Count(t => now - t < TimeSpan.FromHours(24)));
        threshold = Math.Max(1, threshold);
        bool repeated = hits >= threshold;
        return new FingerprintHit
        {
            Item = item,
            IsNew = isNew,
            HitsLast24h = hits,
            Repeated = repeated,
            // Contract: a repeated fingerprint starts one level higher (L0 -> L1).
            LevelRaise = repeated ? 1 : 0,
        };
    }

    public void Save()
    {
        var json = CoreJson.Build(w =>
        {
            w.WriteStartObject();
            w.WriteNumber("version", 1);
            w.WritePropertyName("items");
            w.WriteStartArray();
            foreach (var it in _items.Values.OrderByDescending(i => i.LastSeen))
            {
                WriteItem(w, it);
            }
            w.WriteEndArray();
            w.WriteEndObject();
        }, indented: true);
        CoreJson.WriteAtomic(_path, json);
    }

    private void Trim()
    {
        if (_items.Count <= MaxItems)
        {
            return;
        }
        foreach (var old in _items.Values.OrderBy(i => i.LastSeen).Take(_items.Count - MaxItems).ToList())
        {
            _items.Remove(old.Id);
        }
    }

    private static void WriteItem(Utf8JsonWriter w, FingerprintItem it)
    {
        w.WriteStartObject();
        w.WriteString("id", it.Id);
        w.WriteString("state", it.Key.State);
        Str(w, "menuType", it.Key.MenuType);
        Str(w, "eventId", it.Key.EventId);
        Str(w, "festivalId", it.Key.FestivalId);
        Str(w, "location", it.Key.Location);
        w.WritePropertyName("date");
        w.WriteStartObject();
        Str(w, "season", it.Key.Season);
        Int(w, "day", it.Key.Day);
        Int(w, "year", it.Key.Year);
        w.WriteEndObject();
        Str(w, "dialogueHash", it.Key.DialogueHash);
        w.WriteString("firstSeen", CoreJson.Iso(it.FirstSeen));
        w.WriteString("lastSeen", CoreJson.Iso(it.LastSeen));
        w.WriteNumber("count", it.Count);
        w.WritePropertyName("recentHits");
        w.WriteStartArray();
        foreach (var t in it.RecentHits)
        {
            w.WriteStringValue(CoreJson.Iso(t));
        }
        w.WriteEndArray();
        Str(w, "gameVersion", it.GameVersion);
        Str(w, "modVersion", it.ModVersion);
        Str(w, "ruleHit", it.RuleHit);
        w.WriteEndObject();
    }

    private static FingerprintItem? ReadItem(JsonElement el)
    {
        if (el.ValueKind != JsonValueKind.Object)
        {
            return null;
        }
        var key = new FingerprintKey
        {
            State = S(el, "state") ?? "",
            MenuType = S(el, "menuType"),
            EventId = S(el, "eventId"),
            FestivalId = S(el, "festivalId"),
            Location = S(el, "location"),
            DialogueHash = S(el, "dialogueHash"),
        };
        if (el.TryGetProperty("date", out var d) && d.ValueKind == JsonValueKind.Object)
        {
            key.Season = S(d, "season");
            key.Day = I(d, "day");
            key.Year = I(d, "year");
        }
        var it = new FingerprintItem
        {
            // Recompute the id so a hand-edited file cannot desync id and fields.
            Id = key.Id(),
            Key = key,
            Count = el.TryGetProperty("count", out var c) && c.TryGetInt64(out var cv) ? cv : 0,
            GameVersion = S(el, "gameVersion"),
            ModVersion = S(el, "modVersion"),
            RuleHit = S(el, "ruleHit"),
        };
        it.FirstSeen = CoreJson.TryParseIso(S(el, "firstSeen"), out var fs) ? fs : DateTime.UtcNow;
        it.LastSeen = CoreJson.TryParseIso(S(el, "lastSeen"), out var ls) ? ls : it.FirstSeen;
        if (el.TryGetProperty("recentHits", out var rh) && rh.ValueKind == JsonValueKind.Array)
        {
            foreach (var h in rh.EnumerateArray())
            {
                if (h.ValueKind == JsonValueKind.String && CoreJson.TryParseIso(h.GetString(), out var t))
                {
                    it.RecentHits.Add(t);
                }
            }
        }
        return it;
    }

    private static string? S(JsonElement el, string name) =>
        el.TryGetProperty(name, out var v) && v.ValueKind == JsonValueKind.String ? v.GetString() : null;

    private static int? I(JsonElement el, string name) =>
        el.TryGetProperty(name, out var v) && v.ValueKind == JsonValueKind.Number && v.TryGetInt32(out var n) ? n : (int?)null;

    private static void Str(Utf8JsonWriter w, string name, string? v)
    {
        if (v == null) w.WriteNull(name); else w.WriteString(name, v);
    }

    private static void Int(Utf8JsonWriter w, string name, int? v)
    {
        if (v == null) w.WriteNull(name); else w.WriteNumber(name, v.Value);
    }
}
