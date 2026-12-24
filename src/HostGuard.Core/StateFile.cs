// Copyright (c) 2026 Puppy Stardew Server Contributors. MIT License.
using System;
using System.Collections.Generic;
using System.Text.Json;

namespace HostGuard.Core;

/// <summary>Everything that goes into run/hostguard-state.json.</summary>
public sealed class StateFileData
{
    public long Tick { get; set; }
    public DateTime WallClockUtc { get; set; }
    public int? Pid { get; set; }
    public HostState State { get; set; }
    public DateTime Since { get; set; }

    /// <summary>Null when the snapshot could not be read at all.</summary>
    public GameSnapshot? Snapshot { get; set; }

    public int NoProgressSeconds { get; set; }
    public string? LastFingerprintId { get; set; }
    public RecoveryEpisode? Recovery { get; set; }
    public bool SafeMode { get; set; }
    public string FestivalPolicy { get; set; } = PolicyValues.Attend;
    public string EventPolicy { get; set; } = PolicyValues.Play;
    public DateTime? OverrideExpiresUtc { get; set; }
    public GameVersions? Versions { get; set; }

    /// <summary>Version of the active rule table; null when no valid table was ever loaded.</summary>
    public int? RulesVersion { get; set; }

    public IReadOnlyList<string>? Degraded { get; set; }

    /// <summary>Watchdog-only mode (spec §13): no automatic input, only L4/L5. Added field; schemaVersion stays 1.</summary>
    public bool WatchdogOnly { get; set; }

    /// <summary>Config TestMode: the e2e bench reads it to know the test commands are accepted.</summary>
    public bool TestMode { get; set; }
}

/// <summary>
/// Writes run/hostguard-state.json (schemaVersion 1) exactly with the contract's field names.
/// Fields the game layer could not read are written as null.
/// </summary>
public static class StateFile
{
    public const int SchemaVersion = 1;

    public static void Write(string path, StateFileData d) => CoreJson.WriteAtomic(path, Build(d));

    public static string Build(StateFileData d) => CoreJson.Build(w =>
    {
        var s = d.Snapshot;
        w.WriteStartObject();
        w.WriteNumber("schemaVersion", SchemaVersion);
        w.WriteNumber("tick", d.Tick);
        w.WriteString("wallClockUtc", CoreJson.Iso(d.WallClockUtc));
        Int(w, "pid", d.Pid);
        w.WriteString("state", d.State.Name());
        w.WriteString("since", CoreJson.Iso(d.Since));
        Int(w, "onlineCount", s?.OnlinePlayers?.Count);

        w.WritePropertyName("onlinePlayers");
        if (s?.OnlinePlayers == null)
        {
            w.WriteNullValue();
        }
        else
        {
            w.WriteStartArray();
            foreach (var p in s.OnlinePlayers)
            {
                w.WriteStringValue(p?.Name ?? "");
            }
            w.WriteEndArray();
        }

        w.WritePropertyName("date");
        WriteDate(w, s?.Date);

        w.WritePropertyName("snapshot");
        if (s == null)
        {
            w.WriteNullValue();
        }
        else
        {
            WriteSnapshot(w, s);
        }

        w.WriteNumber("noProgressSeconds", d.NoProgressSeconds);
        Str(w, "lastFingerprintId", d.LastFingerprintId);

        w.WritePropertyName("recovery");
        if (d.Recovery == null)
        {
            w.WriteNullValue();
        }
        else
        {
            w.WriteStartObject();
            w.WriteString("level", d.Recovery.Level.ToString());
            w.WriteString("startedUtc", CoreJson.Iso(d.Recovery.StartedUtc));
            Str(w, "fingerprintId", d.Recovery.FingerprintId);
            w.WriteEndObject();
        }

        w.WriteBoolean("safeMode", d.SafeMode);

        w.WritePropertyName("policy");
        w.WriteStartObject();
        w.WriteString("festivalPolicy", d.FestivalPolicy);
        w.WriteString("eventPolicy", d.EventPolicy);
        if (d.OverrideExpiresUtc == null) w.WriteNull("overrideExpiresUtc"); else w.WriteString("overrideExpiresUtc", CoreJson.Iso(d.OverrideExpiresUtc.Value));
        w.WriteEndObject();

        w.WritePropertyName("versions");
        w.WriteStartObject();
        Str(w, "game", d.Versions?.Game);
        Str(w, "smapi", d.Versions?.Smapi);
        Str(w, "hostguard", d.Versions?.HostGuard);
        Int(w, "rules", d.RulesVersion);
        w.WriteEndObject();

        w.WritePropertyName("degraded");
        w.WriteStartArray();
        foreach (var x in d.Degraded ?? Array.Empty<string>())
        {
            w.WriteStringValue(x);
        }
        w.WriteEndArray();
        w.WriteBoolean("watchdogOnly", d.WatchdogOnly);
        w.WriteBoolean("testMode", d.TestMode);
        w.WriteEndObject();
    }, indented: true);

    /// <summary>The contract's <c>date</c> object, or null.</summary>
    public static void WriteDate(Utf8JsonWriter w, GameDate? d)
    {
        if (d == null)
        {
            w.WriteNullValue();
            return;
        }
        w.WriteStartObject();
        Str(w, "season", d.Season);
        w.WriteNumber("day", d.Day);
        w.WriteNumber("year", d.Year);
        w.WriteNumber("time", d.Time);
        w.WriteNumber("dayNumber", d.DayNumber);
        w.WriteEndObject();
    }

    /// <summary>The contract's <c>snapshot</c> object. Core-only fields (question options etc.) are never written.</summary>
    public static void WriteSnapshot(Utf8JsonWriter w, GameSnapshot s)
    {
        w.WriteStartObject();
        Str(w, "location", s.Location);
        Int(w, "tileX", s.TileX);
        Int(w, "tileY", s.TileY);
        Bool(w, "inBed", s.InBed);
        Bool(w, "isPaused", s.IsPaused);
        Str(w, "menuType", s.MenuType);
        Bool(w, "dialogueUp", s.DialogueUp);
        Str(w, "dialogueHash", s.DialogueHash);
        Str(w, "eventId", s.EventId);
        Bool(w, "eventSkippable", s.EventSkippable);
        Int(w, "eventCommandIndex", s.EventCommandIndex);
        Bool(w, "isFestivalEvent", s.IsFestivalEvent);
        Bool(w, "isFestivalDay", s.IsFestivalDay);
        Str(w, "festivalId", s.FestivalId);
        Bool(w, "inFestival", s.InFestival);
        Str(w, "minigame", s.Minigame);
        w.WritePropertyName("readyChecks");
        if (s.ReadyChecks == null)
        {
            w.WriteNullValue();
        }
        else
        {
            w.WriteStartArray();
            foreach (var r in s.ReadyChecks)
            {
                if (r == null)
                {
                    continue;
                }
                w.WriteStartObject();
                w.WriteString("name", r.Name);
                w.WriteNumber("readyCount", r.ReadyCount);
                w.WriteNumber("requiredCount", r.RequiredCount);
                w.WriteBoolean("hostReady", r.HostReady);
                w.WriteBoolean("isSleep", r.IsSleep);
                w.WriteEndObject();
            }
            w.WriteEndArray();
        }
        Bool(w, "netReady", s.NetReady);
        Str(w, "saveName", s.SaveName);
        w.WriteEndObject();
    }

    private static void Str(Utf8JsonWriter w, string name, string? v)
    {
        if (v == null) w.WriteNull(name); else w.WriteString(name, v);
    }

    private static void Int(Utf8JsonWriter w, string name, int? v)
    {
        if (v == null) w.WriteNull(name); else w.WriteNumber(name, v.Value);
    }

    private static void Bool(Utf8JsonWriter w, string name, bool? v)
    {
        if (v == null) w.WriteNull(name); else w.WriteBoolean(name, v.Value);
    }
}
