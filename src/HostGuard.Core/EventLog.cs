// Copyright (c) 2026 Puppy Stardew Server Contributors. MIT License.
using System;
using System.Collections.Generic;
using System.IO;
using System.Text;

namespace HostGuard.Core;

/// <summary>Event <c>type</c> values allowed by the contract.</summary>
public static class EventTypes
{
    public const string StateChange = "state_change";
    public const string AutopilotAction = "autopilot_action";
    public const string Escalate = "escalate";
    public const string RecoveryStart = "recovery_start";
    public const string RecoveryEnd = "recovery_end";
    public const string FingerprintNew = "fingerprint_new";
    public const string FingerprintRepeated = "fingerprint_repeated";
    public const string RuleHit = "rule_hit";
    public const string SafeModeEnter = "safe_mode_enter";
    public const string SafeModeExit = "safe_mode_exit";
    public const string CommandReceived = "command_received";
    public const string ChatCommand = "chat_command";
    public const string Error = "error";
    public const string Saved = "saved";
    public const string DayStarted = "day_started";
    public const string SaveLoaded = "save_loaded";
    public const string RestartRequested = "restart_requested";
    public const string FestivalStart = "festival_start";
    public const string FestivalEnd = "festival_end";
    public const string Autoload = "autoload";

    /// <summary>
    /// Watchdog-only mode started (critical; detail: reason, missing). Once per game process,
    /// written right after the matching "error" event (detail.where "self_check").
    /// </summary>
    public const string WatchdogOnly = "watchdog_only";

    public static readonly HashSet<string> All = new HashSet<string>(StringComparer.Ordinal)
    {
        StateChange, AutopilotAction, Escalate, RecoveryStart, RecoveryEnd, FingerprintNew,
        FingerprintRepeated, RuleHit, SafeModeEnter, SafeModeExit, CommandReceived, ChatCommand,
        Error, Saved, DayStarted, SaveLoaded, RestartRequested, FestivalStart, FestivalEnd, Autoload,
        WatchdogOnly,
    };
}

/// <summary>Event <c>level</c> values.</summary>
public static class EventLevels
{
    public const string Debug = "debug";
    public const string Info = "info";
    public const string Warn = "warn";
    public const string Error = "error";
    public const string Critical = "critical";

    public static readonly HashSet<string> All = new HashSet<string>(StringComparer.Ordinal) { Debug, Info, Warn, Error, Critical };
}

/// <summary>One event line. Never put dialogue text or credentials in <see cref="Detail"/>.</summary>
public sealed class HostEvent
{
    public string Level { get; set; } = EventLevels.Info;
    public string Type { get; set; } = EventTypes.Error;
    public string? State { get; set; }
    public string? From { get; set; }
    public string? To { get; set; }
    public string? Rule { get; set; }
    public string? Action { get; set; }
    public string? FingerprintId { get; set; }
    public Dictionary<string, object?>? Detail { get; set; }
}

/// <summary>
/// Appends events to logs/hostguard/events.jsonl, one JSON object per line, rotating to
/// events.1.jsonl ... events.(MaxFiles-1).jsonl. Write errors are counted, never thrown.
/// </summary>
public sealed class EventLog
{
    private readonly string _path;
    private readonly long _maxBytes;
    private readonly int _maxFiles;
    private readonly IClock _clock;
    private long _currentSize = -1;

    public EventLog(string path, long maxBytes, int maxFiles, IClock clock)
    {
        _path = path;
        _maxBytes = Math.Max(1024, maxBytes);
        _maxFiles = Math.Max(1, maxFiles);
        _clock = clock;
    }

    public string Path => _path;

    /// <summary>Current tick (set by the engine each tick).</summary>
    public long Tick { get; set; }

    /// <summary>Current reported state (set by the engine each tick).</summary>
    public string? CurrentState { get; set; }

    public int WriteErrors { get; private set; }

    /// <summary>Called for every event written (e.g. to mirror important ones to the SMAPI log).</summary>
    public Action<HostEvent>? Observer { get; set; }

    public void Write(HostEvent ev)
    {
        if (!EventTypes.All.Contains(ev.Type))
        {
            // Unknown types are a programming error; keep the line but mark it.
            ev.Detail ??= new Dictionary<string, object?>();
            ev.Detail["badType"] = ev.Type;
            ev.Type = EventTypes.Error;
        }
        if (!EventLevels.All.Contains(ev.Level))
        {
            ev.Level = EventLevels.Info;
        }
        ev.State ??= CurrentState;

        string line;
        try
        {
            line = CoreJson.Build(w =>
            {
                w.WriteStartObject();
                w.WriteString("ts", CoreJson.Iso(_clock.UtcNow));
                w.WriteNumber("tick", Tick);
                w.WriteString("level", ev.Level);
                w.WriteString("type", ev.Type);
                WriteNullable(w, "state", ev.State);
                WriteNullable(w, "from", ev.From);
                WriteNullable(w, "to", ev.To);
                WriteNullable(w, "rule", ev.Rule);
                WriteNullable(w, "action", ev.Action);
                WriteNullable(w, "fingerprintId", ev.FingerprintId);
                w.WritePropertyName("detail");
                if (ev.Detail == null)
                {
                    w.WriteStartObject();
                    w.WriteEndObject();
                }
                else
                {
                    CoreJson.WriteValue(w, ev.Detail);
                }
                w.WriteEndObject();
            }) + "\n";
        }
        catch
        {
            WriteErrors++;
            return;
        }

        try
        {
            var bytes = Encoding.UTF8.GetByteCount(line);
            var dir = System.IO.Path.GetDirectoryName(_path);
            if (!string.IsNullOrEmpty(dir))
            {
                Directory.CreateDirectory(dir);
            }
            if (_currentSize < 0)
            {
                _currentSize = File.Exists(_path) ? new FileInfo(_path).Length : 0;
            }
            if (_currentSize > 0 && _currentSize + bytes > _maxBytes)
            {
                Rotate();
                _currentSize = 0;
            }
            File.AppendAllText(_path, line, new UTF8Encoding(false));
            _currentSize += bytes;
        }
        catch
        {
            WriteErrors++;
            _currentSize = -1;
        }

        try
        {
            Observer?.Invoke(ev);
        }
        catch
        {
            // observers must not break logging
        }
    }

    public void Write(string level, string type, Dictionary<string, object?>? detail = null,
        string? rule = null, string? action = null, string? fingerprintId = null, string? from = null, string? to = null)
    {
        Write(new HostEvent
        {
            Level = level,
            Type = type,
            Detail = detail,
            Rule = rule,
            Action = action,
            FingerprintId = fingerprintId,
            From = from,
            To = to,
        });
    }

    /// <summary>Rotated file name: index 0 = events.jsonl, 1 = events.1.jsonl, ...</summary>
    public string RotatedPath(int index)
    {
        if (index == 0)
        {
            return _path;
        }
        var dir = System.IO.Path.GetDirectoryName(_path) ?? "";
        var name = System.IO.Path.GetFileNameWithoutExtension(_path);
        var ext = System.IO.Path.GetExtension(_path);
        return System.IO.Path.Combine(dir, $"{name}.{index}{ext}");
    }

    private void Rotate()
    {
        if (_maxFiles <= 1)
        {
            File.Delete(_path);
            return;
        }
        var oldest = RotatedPath(_maxFiles - 1);
        if (File.Exists(oldest))
        {
            File.Delete(oldest);
        }
        for (int i = _maxFiles - 2; i >= 0; i--)
        {
            var src = RotatedPath(i);
            if (File.Exists(src))
            {
                File.Move(src, RotatedPath(i + 1), true);
            }
        }
    }

    private static void WriteNullable(System.Text.Json.Utf8JsonWriter w, string name, string? value)
    {
        if (value == null)
        {
            w.WriteNull(name);
        }
        else
        {
            w.WriteString(name, value);
        }
    }
}
