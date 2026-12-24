// Copyright (c) 2026 Puppy Stardew Server Contributors. MIT License.
using System;
using System.Collections;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;
using System.IO;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;

namespace HostGuard.Core;

/// <summary>Host states. Names are exactly the contract's list.</summary>
public enum HostState
{
    BOOT,
    TITLE,
    LOADING,
    IDLE_PAUSED,
    ACTIVE,
    WAIT_SLEEP,
    DAY_TRANSITION,
    IN_MENU,
    IN_EVENT,
    IN_FESTIVAL,
    IN_MINIGAME,
    STUCK,
    RECOVERING,
    SAFE_MODE,
}

public static class HostStates
{
    public static readonly IReadOnlyList<string> AllNames = Enum.GetNames(typeof(HostState));

    public static string Name(this HostState s) => s.ToString();

    public static bool TryParse(string? name, out HostState state)
    {
        state = HostState.BOOT;
        if (name == null)
        {
            return false;
        }
        foreach (HostState s in Enum.GetValues(typeof(HostState)))
        {
            if (string.Equals(s.ToString(), name, StringComparison.Ordinal))
            {
                state = s;
                return true;
            }
        }
        return false;
    }

    /// <summary>IN_MENU, IN_EVENT, IN_FESTIVAL, IN_MINIGAME.</summary>
    public static bool IsIn(this HostState s) =>
        s == HostState.IN_MENU || s == HostState.IN_EVENT || s == HostState.IN_FESTIVAL || s == HostState.IN_MINIGAME;
}

/// <summary>Recovery ladder levels.</summary>
public enum RecoveryLevel
{
    L0 = 0,
    L1 = 1,
    L2 = 2,
    L3 = 3,
    L4 = 4,
    L5 = 5,
}

public static class RecoveryLevels
{
    public static bool TryParse(string? s, out RecoveryLevel level)
    {
        level = RecoveryLevel.L0;
        if (s == null || s.Length != 2 || s[0] != 'L' || s[1] < '0' || s[1] > '5')
        {
            return false;
        }
        level = (RecoveryLevel)(s[1] - '0');
        return true;
    }
}

/// <summary>Where HostGuard reads and writes files.</summary>
public sealed class CorePaths
{
    public const string DefaultRunDir = "/home/steam/.local/share/puppy-stardew/run";
    public const string DefaultDataDir = "/home/steam/.local/share/puppy-stardew/logs/hostguard";

    public CorePaths(string runDir, string dataDir, string rulesPath, string messagesPath)
    {
        RunDir = runDir;
        DataDir = dataDir;
        RulesPath = rulesPath;
        MessagesPath = messagesPath;
    }

    /// <summary>Non-persistent runtime dir (state file, commands). Env HOSTGUARD_RUN_DIR.</summary>
    public string RunDir { get; }

    /// <summary>Persistent data dir (events, fingerprints, snapshots). Env HOSTGUARD_DATA_DIR.</summary>
    public string DataDir { get; }

    /// <summary>Mods/HostGuard/rules.json.</summary>
    public string RulesPath { get; }

    /// <summary>Mods/HostGuard/messages.json.</summary>
    public string MessagesPath { get; }

    public string StateFile => Path.Combine(RunDir, "hostguard-state.json");
    public string CommandsDir => Path.Combine(RunDir, "commands");
    public string CommandsDoneDir => Path.Combine(CommandsDir, "done");
    public string CommandsFailedDir => Path.Combine(CommandsDir, "failed");
    public string EventsFile => Path.Combine(DataDir, "events.jsonl");
    public string FingerprintsFile => Path.Combine(DataDir, "fingerprints.json");
    public string SnapshotsDir => Path.Combine(DataDir, "snapshots");

    /// <summary>Not in the contract: remembers "enter safe mode after the L5 restart" across the restart.</summary>
    public string SafeModeFile => Path.Combine(DataDir, "safe-mode.json");

    /// <summary>Not in the contract: time of the last restart asked for from chat, so the cooldown survives that restart.</summary>
    public string ChatRestartFile => Path.Combine(DataDir, "chat-restart.json");

    /// <summary>Paths for the container: env vars HOSTGUARD_RUN_DIR / HOSTGUARD_DATA_DIR, rules/messages in the mod folder.</summary>
    public static CorePaths FromEnvironment(string modDirectory)
    {
        var run = Environment.GetEnvironmentVariable("HOSTGUARD_RUN_DIR");
        var data = Environment.GetEnvironmentVariable("HOSTGUARD_DATA_DIR");
        return new CorePaths(
            string.IsNullOrWhiteSpace(run) ? DefaultRunDir : run.Trim(),
            string.IsNullOrWhiteSpace(data) ? DefaultDataDir : data.Trim(),
            Path.Combine(modDirectory, "rules.json"),
            Path.Combine(modDirectory, "messages.json"));
    }
}

/// <summary>Deployment settings HostGuard reads from the environment (not from config.json).</summary>
public static class DeployEnvironment
{
    /// <summary>The variable the Docker deploy uses for IP direct connections (docker/scripts/ip-connections.sh).</summary>
    public const string IpConnectionsVariable = "ALLOW_IP_CONNECTIONS";

    /// <summary>
    /// Whether IP direct connections are on, read like docker/scripts/ip-connections.sh does:
    /// empty, unset or unknown means on (the deploy's default), only 0/false/no/off means off.
    /// Outside Docker the variable is normally unset, so this says "on", which is the safe
    /// assumption for the admin check.
    /// </summary>
    public static bool IpConnectionsEnabled() => ParseIpConnections(Environment.GetEnvironmentVariable(IpConnectionsVariable));

    /// <summary>
    /// Every whitespace character is removed first, anywhere in the value, the same as the
    /// script's <c>tr -d '[:space:]'</c> (so "fa lse" is false there and here).
    /// </summary>
    public static bool ParseIpConnections(string? raw)
    {
        var compact = new string((raw ?? "").Where(c => !char.IsWhiteSpace(c)).ToArray());
        switch (compact.ToLowerInvariant())
        {
            case "0":
            case "false":
            case "no":
            case "off":
                return false;
            default:
                return true;
        }
    }
}

/// <summary>Small JSON/file helpers.</summary>
public static class CoreJson
{
    /// <summary>ISO-8601 UTC with milliseconds and Z, like the contract example.</summary>
    public static string Iso(DateTime utc) =>
        DateTime.SpecifyKind(utc, DateTimeKind.Utc).ToString("yyyy-MM-dd'T'HH:mm:ss.fff'Z'", CultureInfo.InvariantCulture);

    public static bool TryParseIso(string? s, out DateTime utc)
    {
        utc = default;
        if (string.IsNullOrEmpty(s))
        {
            return false;
        }
        if (DateTime.TryParse(s, CultureInfo.InvariantCulture, DateTimeStyles.AdjustToUniversal | DateTimeStyles.AssumeUniversal, out var d))
        {
            utc = DateTime.SpecifyKind(d, DateTimeKind.Utc);
            return true;
        }
        return false;
    }

    /// <summary>Lower-case hex SHA-256 of UTF-8 text.</summary>
    public static string Sha256Hex(string text)
    {
        using var sha = SHA256.Create();
        var bytes = sha.ComputeHash(Encoding.UTF8.GetBytes(text));
        var sb = new StringBuilder(bytes.Length * 2);
        foreach (var b in bytes)
        {
            sb.Append(b.ToString("x2", CultureInfo.InvariantCulture));
        }
        return sb.ToString();
    }

    /// <summary>Write text to path.tmp then rename over path, so readers never see half a file.</summary>
    public static void WriteAtomic(string path, string content)
    {
        var dir = Path.GetDirectoryName(path);
        if (!string.IsNullOrEmpty(dir))
        {
            Directory.CreateDirectory(dir);
        }
        var tmp = path + ".tmp";
        File.WriteAllText(tmp, content, new UTF8Encoding(false));
        File.Move(tmp, path, true);
    }

    public static JsonWriterOptions WriterOptions(bool indented = false) => new JsonWriterOptions
    {
        Indented = indented,
        // Keep Chinese text readable in files; JSON stays valid.
        Encoder = System.Text.Encodings.Web.JavaScriptEncoder.UnsafeRelaxedJsonEscaping,
    };

    /// <summary>Build a JSON string with a Utf8JsonWriter.</summary>
    public static string Build(Action<Utf8JsonWriter> write, bool indented = false)
    {
        using var ms = new MemoryStream();
        using (var w = new Utf8JsonWriter(ms, WriterOptions(indented)))
        {
            write(w);
        }
        return Encoding.UTF8.GetString(ms.ToArray());
    }

    /// <summary>
    /// Write a simple object graph: null, string, bool, integer and floating types, DateTime,
    /// IDictionary&lt;string, object?&gt; (keys in insertion order) and IEnumerable.
    /// Anything else is written as its ToString().
    /// </summary>
    public static void WriteValue(Utf8JsonWriter w, object? value)
    {
        switch (value)
        {
            case null:
                w.WriteNullValue();
                break;
            case string s:
                w.WriteStringValue(s);
                break;
            case bool b:
                w.WriteBooleanValue(b);
                break;
            case int i:
                w.WriteNumberValue(i);
                break;
            case long l:
                w.WriteNumberValue(l);
                break;
            case double d:
                w.WriteNumberValue(d);
                break;
            case float f:
                w.WriteNumberValue(f);
                break;
            case DateTime dt:
                w.WriteStringValue(Iso(dt));
                break;
            case Enum e:
                w.WriteStringValue(e.ToString());
                break;
            case JsonElement je:
                je.WriteTo(w);
                break;
            case IDictionary<string, object?> dict:
                w.WriteStartObject();
                foreach (var kv in dict)
                {
                    w.WritePropertyName(kv.Key);
                    WriteValue(w, kv.Value);
                }
                w.WriteEndObject();
                break;
            case IEnumerable seq:
                w.WriteStartArray();
                foreach (var item in seq)
                {
                    WriteValue(w, item);
                }
                w.WriteEndArray();
                break;
            default:
                w.WriteStringValue(Convert.ToString(value, CultureInfo.InvariantCulture));
                break;
        }
    }

    /// <summary>Convert a JsonElement into plain .NET values (Dictionary / List / string / long / double / bool / null).</summary>
    public static object? ToPlain(JsonElement e)
    {
        switch (e.ValueKind)
        {
            case JsonValueKind.Object:
                var d = new Dictionary<string, object?>();
                foreach (var p in e.EnumerateObject())
                {
                    d[p.Name] = ToPlain(p.Value);
                }
                return d;
            case JsonValueKind.Array:
                var list = new List<object?>();
                foreach (var item in e.EnumerateArray())
                {
                    list.Add(ToPlain(item));
                }
                return list;
            case JsonValueKind.String:
                return e.GetString();
            case JsonValueKind.Number:
                return e.TryGetInt64(out var l) ? l : e.GetDouble();
            case JsonValueKind.True:
                return true;
            case JsonValueKind.False:
                return false;
            default:
                return null;
        }
    }
}
