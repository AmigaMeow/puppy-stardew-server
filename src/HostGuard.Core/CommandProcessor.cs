// Copyright (c) 2026 Puppy Stardew Server Contributors. MIT License.
using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Text.Json;
using System.Text.RegularExpressions;

namespace HostGuard.Core;

/// <summary>Command types allowed in run/commands/ (contract whitelist).</summary>
public static class CommandTypes
{
    public const string SaveNow = "save_now";
    public const string ReloadRules = "reload_rules";
    public const string SetPolicy = "set_policy";
    public const string ForceLevel = "force_level";
    public const string ExitSafeMode = "exit_safe_mode";
    public const string ChatSay = "chat_say";
    public const string DumpSnapshot = "dump_snapshot";
    public const string ReadyHost = "ready_host";
    public const string WarpHostBed = "warp_host_bed";
    public const string StartFestivalEvent = "start_festival_event";
    public const string TestConsole = "test_console";
    public const string TestSleepHost = "test_sleep_host";

    public static readonly IReadOnlyList<string> All = new[]
    {
        SaveNow, ReloadRules, SetPolicy, ForceLevel, ExitSafeMode, ChatSay, DumpSnapshot,
        ReadyHost, WarpHostBed, StartFestivalEvent, TestConsole, TestSleepHost,
    };

    /// <summary>Accepted only when TestMode=true.</summary>
    public static readonly IReadOnlyList<string> TestOnly = new[] { TestConsole, TestSleepHost };

    /// <summary>SMAPI console commands test_console may run.</summary>
    public static readonly IReadOnlyList<string> TestConsoleWhitelist = new[]
    {
        "world_setday", "world_setseason", "world_setyear", "world_settime", "world_freezetime",
    };
}

/// <summary>Validated arguments of one command.</summary>
public sealed class CommandArgs
{
    public string? FestivalPolicy { get; set; }
    public string? EventPolicy { get; set; }
    public int TtlMinutes { get; set; } = PolicyState.DefaultTtlMinutes;
    public RecoveryLevel? Level { get; set; }
    public string? Text { get; set; }
    public string? ConsoleName { get; set; }
    public List<string> ConsoleArgs { get; set; } = new List<string>();
}

public sealed class CommandRequest
{
    public string FileName { get; set; } = "";
    public string Id { get; set; } = "";
    public string Type { get; set; } = "";
    public string? Source { get; set; }
    public string? RequestedUtc { get; set; }
    public CommandArgs Args { get; set; } = new CommandArgs();
}

public sealed class CommandResult
{
    public bool Accepted { get; set; }
    public string? Error { get; set; }
    public Dictionary<string, object?>? Result { get; set; }

    public static CommandResult Ok(Dictionary<string, object?>? result = null) => new CommandResult { Accepted = true, Result = result };

    public static CommandResult Fail(string error, Dictionary<string, object?>? result = null) =>
        new CommandResult { Accepted = false, Error = error, Result = result };
}

/// <summary>Runs a validated, rate-checked command (the engine).</summary>
public interface ICommandExecutor
{
    CommandResult Execute(CommandRequest request);
}

/// <summary>
/// File IPC commands (contract "命令 run/commands/"). Called once per tick on the game thread.
/// Reads run/commands/*.json in name order, writes the result to run/commands/done/&lt;same name&gt;
/// and deletes the request. Unreadable files go to run/commands/failed/. Same id runs once;
/// a repeat gets the first result again. Each type runs at most once per 5 seconds.
/// </summary>
public sealed class CommandProcessor
{
    public static readonly TimeSpan RateWindow = TimeSpan.FromSeconds(5);
    public const int MaxPerTick = 10;
    public const int MaxFileBytes = 64 * 1024;
    public const int MaxRememberedIds = 1000;
    public static readonly TimeSpan KeepResults = TimeSpan.FromHours(24);

    private static readonly Regex ConsoleArg = new Regex("^[0-9A-Za-z_-]{1,20}$", RegexOptions.CultureInvariant);

    private readonly CorePaths _paths;
    private readonly CoreConfig _config;
    private readonly IClock _clock;
    private readonly EventLog _log;
    private readonly ICommandExecutor _executor;
    private readonly Dictionary<string, CommandResult> _done = new Dictionary<string, CommandResult>(StringComparer.Ordinal);
    private readonly Queue<string> _doneOrder = new Queue<string>();
    private readonly Dictionary<string, DateTime> _lastRun = new Dictionary<string, DateTime>(StringComparer.Ordinal);

    public CommandProcessor(CorePaths paths, CoreConfig config, IClock clock, EventLog log, ICommandExecutor executor)
    {
        _paths = paths;
        _config = config;
        _clock = clock;
        _log = log;
        _executor = executor;
    }

    /// <summary>
    /// Create the folders, forget results older than 24 hours, and remember the ids of the
    /// results that are left (so a command re-sent after a game restart is not run twice).
    /// </summary>
    public void Init()
    {
        Directory.CreateDirectory(_paths.CommandsDir);
        Directory.CreateDirectory(_paths.CommandsDoneDir);
        Directory.CreateDirectory(_paths.CommandsFailedDir);
        var now = _clock.UtcNow;
        foreach (var dir in new[] { _paths.CommandsDoneDir, _paths.CommandsFailedDir })
        {
            foreach (var f in Directory.GetFiles(dir))
            {
                try
                {
                    if (now - File.GetLastWriteTimeUtc(f) > KeepResults)
                    {
                        File.Delete(f);
                    }
                }
                catch (IOException)
                {
                }
                catch (UnauthorizedAccessException)
                {
                }
            }
        }
        foreach (var f in Directory.GetFiles(_paths.CommandsDoneDir, "*.json").OrderBy(f => f, StringComparer.Ordinal))
        {
            try
            {
                using var doc = JsonDocument.Parse(File.ReadAllText(f));
                var r = doc.RootElement;
                if (r.ValueKind != JsonValueKind.Object || !r.TryGetProperty("id", out var id) || id.ValueKind != JsonValueKind.String)
                {
                    continue;
                }
                var res = new CommandResult
                {
                    Accepted = r.TryGetProperty("accepted", out var a) && a.ValueKind == JsonValueKind.True,
                    Error = r.TryGetProperty("error", out var e) && e.ValueKind == JsonValueKind.String ? e.GetString() : null,
                    Result = r.TryGetProperty("result", out var rr) && rr.ValueKind == JsonValueKind.Object
                        ? CoreJson.ToPlain(rr) as Dictionary<string, object?> : null,
                };
                Remember(id.GetString()!, res);
            }
            catch (Exception)
            {
                // a broken result file only means its id is not remembered
            }
        }
    }

    /// <summary>Handle up to <see cref="MaxPerTick"/> waiting commands.</summary>
    public void ProcessPending()
    {
        if (!Directory.Exists(_paths.CommandsDir))
        {
            Directory.CreateDirectory(_paths.CommandsDir);
        }
        var files = Directory.GetFiles(_paths.CommandsDir, "*.json")
            .OrderBy(f => Path.GetFileName(f), StringComparer.Ordinal)
            .Take(MaxPerTick)
            .ToList();
        foreach (var file in files)
        {
            try
            {
                ProcessFile(file);
            }
            catch (Exception ex)
            {
                // One bad file must never stop the queue: the files are handled oldest first, so a
                // file that throws every time would block every command behind it for good.
                MoveToFailed(file, Path.GetFileName(file), "exception", ex.GetType().Name);
            }
        }
    }

    private void ProcessFile(string file)
    {
        var name = Path.GetFileName(file);
        string text;
        try
        {
            var info = new FileInfo(file);
            if (info.Length > MaxFileBytes)
            {
                MoveToFailed(file, name, "too_large");
                return;
            }
            text = File.ReadAllText(file);
        }
        catch (IOException)
        {
            return; // still being written or locked; try again next tick
        }
        catch (UnauthorizedAccessException)
        {
            MoveToFailed(file, name, "unreadable");
            return;
        }

        CommandRequest req;
        JsonElement argsEl;
        try
        {
            using var doc = JsonDocument.Parse(text);
            var r = doc.RootElement;
            if (r.ValueKind != JsonValueKind.Object
                || !r.TryGetProperty("id", out var id) || id.ValueKind != JsonValueKind.String
                || string.IsNullOrWhiteSpace(id.GetString()) || id.GetString()!.Length > 128
                || !r.TryGetProperty("type", out var type) || type.ValueKind != JsonValueKind.String)
            {
                MoveToFailed(file, name, "missing_id_or_type");
                return;
            }
            req = new CommandRequest
            {
                FileName = name,
                Id = id.GetString()!,
                Type = type.GetString()!,
                Source = r.TryGetProperty("source", out var src) && src.ValueKind == JsonValueKind.String ? Short(src.GetString()) : null,
                RequestedUtc = r.TryGetProperty("requestedUtc", out var ru) && ru.ValueKind == JsonValueKind.String ? Short(ru.GetString()) : null,
            };
            argsEl = r.TryGetProperty("args", out var ae) ? ae.Clone() : default;
            CheckText(r);
        }
        catch (Exception ex) when (ex is JsonException || ex is InvalidOperationException || ex is ArgumentException)
        {
            // InvalidOperationException: valid JSON whose text is not valid UTF-16, e.g. a lone
            // surrogate escape like "\ud800" (System.Text.Json throws when the string is read).
            MoveToFailed(file, name, "bad_json");
            return;
        }

        bool duplicate = false;
        CommandResult result;
        if (_done.TryGetValue(req.Id, out var earlier))
        {
            duplicate = true;
            result = earlier;
        }
        else
        {
            result = Run(req, argsEl);
            Remember(req.Id, result);
        }

        _log.Write(result.Accepted ? EventLevels.Info : EventLevels.Warn, EventTypes.CommandReceived, new Dictionary<string, object?>
        {
            ["id"] = req.Id,
            ["type"] = Short(req.Type),
            ["source"] = req.Source,
            ["accepted"] = result.Accepted,
            ["error"] = result.Error,
            ["duplicate"] = duplicate,
        }, action: CommandTypes.All.Contains(req.Type) ? req.Type : null);

        try
        {
            WriteResult(name, req.Id, result);
            File.Delete(file);
        }
        catch (Exception ex)
        {
            // The id is remembered, so a retry next tick only rewrites the result.
            _log.Write(EventLevels.Error, EventTypes.Error, new Dictionary<string, object?>
            {
                ["where"] = "commands",
                ["file"] = name,
                ["error"] = ex.GetType().Name,
            });
        }
    }

    private CommandResult Run(CommandRequest req, JsonElement argsEl)
    {
        if (!CommandTypes.All.Contains(req.Type))
        {
            return CommandResult.Fail("unknown_type");
        }
        if (CommandTypes.TestOnly.Contains(req.Type) && !_config.TestMode)
        {
            return CommandResult.Fail("test_mode_off");
        }
        var err = ValidateArgs(req.Type, argsEl, out var args);
        if (err != null)
        {
            return CommandResult.Fail("bad_args", new Dictionary<string, object?> { ["reason"] = err });
        }
        req.Args = args;

        var now = _clock.UtcNow;
        if (_lastRun.TryGetValue(req.Type, out var last) && now - last < RateWindow && now >= last)
        {
            return CommandResult.Fail("rate_limited");
        }
        _lastRun[req.Type] = now;

        try
        {
            return _executor.Execute(req) ?? CommandResult.Fail("no_result");
        }
        catch (Exception ex)
        {
            return CommandResult.Fail("exception", new Dictionary<string, object?> { ["type"] = ex.GetType().Name });
        }
    }

    /// <summary>
    /// Check a command's args. Returns null when fine, else a short reason. Never throws: text
    /// that is not valid UTF-16 (a lone surrogate) gives "unreadable_text" (ProcessFile already
    /// moves such files to failed/ before this runs).
    /// </summary>
    public static string? ValidateArgs(string type, JsonElement argsEl, out CommandArgs args)
    {
        try
        {
            return ValidateArgsCore(type, argsEl, out args);
        }
        catch (Exception ex) when (ex is InvalidOperationException || ex is ArgumentException)
        {
            args = new CommandArgs();
            return "unreadable_text";
        }
    }

    private static string? ValidateArgsCore(string type, JsonElement argsEl, out CommandArgs args)
    {
        args = new CommandArgs();
        var props = new Dictionary<string, JsonElement>(StringComparer.Ordinal);
        if (argsEl.ValueKind == JsonValueKind.Object)
        {
            foreach (var p in argsEl.EnumerateObject())
            {
                props[p.Name] = p.Value;
            }
        }
        else if (argsEl.ValueKind != JsonValueKind.Undefined && argsEl.ValueKind != JsonValueKind.Null)
        {
            return "args_not_object";
        }

        string[] allowed;
        switch (type)
        {
            case CommandTypes.SetPolicy:
                allowed = new[] { "festivalPolicy", "eventPolicy", "ttlMinutes" };
                if (props.TryGetValue("festivalPolicy", out var fp))
                {
                    if (fp.ValueKind != JsonValueKind.String || !PolicyValues.FestivalPolicies.Contains(fp.GetString()!))
                    {
                        return "festivalPolicy";
                    }
                    args.FestivalPolicy = fp.GetString();
                }
                if (props.TryGetValue("eventPolicy", out var ep))
                {
                    if (ep.ValueKind != JsonValueKind.String || !PolicyValues.EventPolicies.Contains(ep.GetString()!))
                    {
                        return "eventPolicy";
                    }
                    args.EventPolicy = ep.GetString();
                }
                if (args.FestivalPolicy == null && args.EventPolicy == null)
                {
                    return "nothing_to_set";
                }
                if (props.TryGetValue("ttlMinutes", out var ttl))
                {
                    if (ttl.ValueKind != JsonValueKind.Number || !ttl.TryGetInt32(out var t) || t < 1 || t > PolicyState.MaxTtlMinutes)
                    {
                        return "ttlMinutes";
                    }
                    args.TtlMinutes = t;
                }
                break;

            case CommandTypes.ForceLevel:
                allowed = new[] { "level" };
                if (!props.TryGetValue("level", out var lv) || lv.ValueKind != JsonValueKind.String
                    || !RecoveryLevels.TryParse(lv.GetString(), out var level) || level == RecoveryLevel.L0)
                {
                    return "level";
                }
                args.Level = level;
                break;

            case CommandTypes.ChatSay:
                allowed = new[] { "text" };
                if (!props.TryGetValue("text", out var tx) || tx.ValueKind != JsonValueKind.String)
                {
                    return "text";
                }
                var text = tx.GetString()!;
                if (string.IsNullOrWhiteSpace(text) || text.Length > 200 || text.Any(c => char.IsControl(c)))
                {
                    return "text";
                }
                args.Text = text;
                break;

            case CommandTypes.TestConsole:
                allowed = new[] { "name", "args" };
                if (!props.TryGetValue("name", out var nm) || nm.ValueKind != JsonValueKind.String
                    || !CommandTypes.TestConsoleWhitelist.Contains(nm.GetString()!))
                {
                    return "name";
                }
                args.ConsoleName = nm.GetString();
                if (props.TryGetValue("args", out var ca))
                {
                    if (ca.ValueKind != JsonValueKind.Array || ca.GetArrayLength() > 4)
                    {
                        return "args";
                    }
                    foreach (var a in ca.EnumerateArray())
                    {
                        if (a.ValueKind != JsonValueKind.String || !ConsoleArg.IsMatch(a.GetString()!))
                        {
                            return "args";
                        }
                        args.ConsoleArgs.Add(a.GetString()!);
                    }
                }
                break;

            default:
                allowed = Array.Empty<string>();
                break;
        }
        foreach (var k in props.Keys)
        {
            if (!allowed.Contains(k))
            {
                return "unknown_arg:" + Short(k);
            }
        }
        return null;
    }

    private void WriteResult(string name, string id, CommandResult r)
    {
        var json = CoreJson.Build(w =>
        {
            w.WriteStartObject();
            w.WriteString("id", id);
            w.WriteBoolean("accepted", r.Accepted);
            if (r.Error == null) w.WriteNull("error"); else w.WriteString("error", r.Error);
            w.WritePropertyName("result");
            if (r.Result == null)
            {
                w.WriteStartObject();
                w.WriteEndObject();
            }
            else
            {
                CoreJson.WriteValue(w, r.Result);
            }
            w.WriteString("finishedUtc", CoreJson.Iso(_clock.UtcNow));
            w.WriteEndObject();
        });
        CoreJson.WriteAtomic(Path.Combine(_paths.CommandsDoneDir, name), json);
    }

    /// <summary>
    /// Reads every property name and string in the document once, so text that is not valid
    /// UTF-16 (a lone surrogate) throws here, inside the parse step, and not later while the
    /// command runs. Depth is bounded by JsonDocument's own limit (64).
    /// </summary>
    private static void CheckText(JsonElement e)
    {
        switch (e.ValueKind)
        {
            case JsonValueKind.Object:
                foreach (var p in e.EnumerateObject())
                {
                    _ = p.Name;
                    CheckText(p.Value);
                }
                break;
            case JsonValueKind.Array:
                foreach (var it in e.EnumerateArray())
                {
                    CheckText(it);
                }
                break;
            case JsonValueKind.String:
                _ = e.GetString();
                break;
        }
    }

    private void MoveToFailed(string file, string name, string reason, string? error = null)
    {
        try
        {
            Directory.CreateDirectory(_paths.CommandsFailedDir);
            File.Move(file, Path.Combine(_paths.CommandsFailedDir, name), true);
        }
        catch (Exception)
        {
            try
            {
                File.Delete(file);
            }
            catch (Exception)
            {
                // nothing more to do
            }
        }
        _log.Write(EventLevels.Warn, EventTypes.Error, new Dictionary<string, object?>
        {
            ["where"] = "commands",
            ["file"] = Short(name),
            ["reason"] = reason,
            ["error"] = error,
        });
    }

    private void Remember(string id, CommandResult r)
    {
        if (!_done.ContainsKey(id))
        {
            _doneOrder.Enqueue(id);
        }
        _done[id] = r;
        while (_doneOrder.Count > MaxRememberedIds)
        {
            _done.Remove(_doneOrder.Dequeue());
        }
    }

    private static string? Short(string? s) => s == null ? null : (s.Length > 64 ? s.Substring(0, 64) : s);
}
