// Copyright (c) 2026 Puppy Stardew Server Contributors. MIT License.
using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text.Json;
using HostGuard.Core;

namespace HostGuard.Core.Tests;

/// <summary>Tiny assertion helper.</summary>
public static class Check
{
    public static void True(bool cond, string message)
    {
        if (!cond)
        {
            throw new Exception("expected true: " + message);
        }
    }

    public static void False(bool cond, string message) => True(!cond, message);

    public static void Equal<T>(T expected, T actual, string message)
    {
        if (!EqualityComparer<T>.Default.Equals(expected, actual))
        {
            throw new Exception($"{message}: expected <{expected}> but got <{actual}>");
        }
    }

    public static void Seq<T>(IEnumerable<T> expected, IEnumerable<T> actual, string message)
    {
        var e = expected.ToList();
        var a = actual.ToList();
        if (!e.SequenceEqual(a))
        {
            throw new Exception($"{message}: expected [{string.Join(", ", e)}] but got [{string.Join(", ", a)}]");
        }
    }
}

public sealed class FakeClock : IClock
{
    public DateTime UtcNow { get; set; } = new DateTime(2026, 12, 16, 5, 0, 0, DateTimeKind.Utc);
    public void Advance(double seconds) => UtcNow = UtcNow.AddSeconds(seconds);
}

/// <summary>Scripted game: returns <see cref="Snap"/> and records every action.</summary>
public sealed class FakeGameApi : IGameApi
{
    public GameSnapshot? Snap { get; set; } = Snapshots.Active(1);
    public bool ThrowOnSnapshot { get; set; }
    public List<string> Calls { get; } = new List<string>();
    public List<string> Said { get; } = new List<string>();
    public List<string> DegradedList { get; } = new List<string>();
    public Func<string, ActionResult>? Result { get; set; }

    /// <summary>Runs after each action with the call name, e.g. to close the menu.</summary>
    public Action<string>? After { get; set; }

    public GameSnapshot? GetSnapshot()
    {
        if (ThrowOnSnapshot)
        {
            throw new InvalidOperationException("boom");
        }
        return Snap;
    }

    public GameVersions GetVersions() => new GameVersions { Game = "1.6.15", Smapi = "4.1.10", HostGuard = "1.0.0" };
    public IReadOnlyList<string> Degraded => DegradedList;

    private ActionResult Do(string name)
    {
        Calls.Add(name);
        var r = Result?.Invoke(name) ?? ActionResult.Success();
        After?.Invoke(name);
        return r;
    }

    public ActionResult ConfirmMenu() => Do("ConfirmMenu");
    public ActionResult CloseMenu() => Do("CloseMenu");
    public ActionResult PressKey(GameKey key) => Do("PressKey:" + key);
    public ActionResult SkipEvent() => Do("SkipEvent");
    public ActionResult AdvanceDialogue() => Do("AdvanceDialogue");
    public ActionResult Choose(int index) => Do("Choose:" + index);
    public ActionResult Warp(string location, int tileX, int tileY) => Do($"Warp:{location}:{tileX}:{tileY}");
    public ActionResult Park(string? location, int tileX, int tileY) => Do($"Park:{location}:{tileX}:{tileY}");

    public ActionResult ChatSay(string text)
    {
        Said.Add(text);
        return Do("ChatSay");
    }

    public ActionResult SaveNow() => Do("SaveNow");
    public ActionResult ReadyHost(string? readyCheckName) => Do("ReadyHost:" + readyCheckName);
    public ActionResult WarpHostToBed() => Do("WarpHostToBed");
    public ActionResult StartFestivalEvent() => Do("StartFestivalEvent");
    public ActionResult TestConsole(string name, IReadOnlyList<string> args) => Do("TestConsole:" + name + ":" + string.Join(",", args));
    public ActionResult TestSleepHost() => Do("TestSleepHost");
}

public static class Snapshots
{
    public static List<PlayerInfo> Players(int n) =>
        Enumerable.Range(1, n).Select(i => new PlayerInfo { Name = "P" + i, Id = 1000 + i }).ToList();

    public static GameSnapshot Active(int online, int dayNumber = 5) => new GameSnapshot
    {
        Phase = GamePhase.World,
        Date = new GameDate { Season = "spring", Day = dayNumber, Year = 1, Time = 900, DayNumber = dayNumber },
        OnlinePlayers = Players(online),
        Location = "Farm",
        TileX = 10,
        TileY = 12,
        InBed = false,
        IsPaused = false,
        DialogueUp = false,
        NetReady = true,
        IsFestivalDay = false,
        InFestival = false,
        IsFestivalEvent = false,
        ReadyChecks = new List<ReadyCheckInfo>(),
        SaveName = "Farm_123",
    };

    public static GameSnapshot Menu(string menu, int online = 1)
    {
        var s = Active(online);
        s.MenuType = menu;
        return s;
    }

    public static GameSnapshot Title() => new GameSnapshot { Phase = GamePhase.Title };
}

/// <summary>A temp folder with run/, data/ and a rules.json; deleted on Dispose.</summary>
public sealed class TempDir : IDisposable
{
    public TempDir()
    {
        Root = Path.Combine(Path.GetTempPath(), "hg-core-tests-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(Root);
        Paths = new CorePaths(Path.Combine(Root, "run"), Path.Combine(Root, "data"), Path.Combine(Root, "rules.json"), Path.Combine(Root, "messages.json"));
    }

    public string Root { get; }
    public CorePaths Paths { get; }

    public void Dispose()
    {
        try
        {
            Directory.Delete(Root, true);
        }
        catch (IOException)
        {
        }
    }
}

public sealed class Ev
{
    public DateTime At { get; set; }
    public HostEvent E { get; set; } = new HostEvent();
    public string Type => E.Type;
    public object? D(string key) => E.Detail != null && E.Detail.TryGetValue(key, out var v) ? v : null;
}

/// <summary>Engine + fakes + temp dir.</summary>
public sealed class Env : IDisposable
{
    public Env(Action<CoreConfig>? configure = null, string rulesJson = DefaultRules, bool start = true, bool ipConnections = false)
    {
        IpConnections = ipConnections;
        Dir = new TempDir();
        File.WriteAllText(Dir.Paths.RulesPath, rulesJson);
        Config = new CoreConfig();
        configure?.Invoke(Config);
        Engine = MakeEngine();
        if (start)
        {
            Engine.Start();
        }
    }

    public const string DefaultRules = "{\"version\":3,\"rules\":[]}";

    public TempDir Dir { get; }
    public CoreConfig Config { get; }
    public FakeClock Clock { get; } = new FakeClock();
    public FakeGameApi Api { get; } = new FakeGameApi();
    public HostGuardEngine Engine { get; private set; }

    /// <summary>What the engine is told about IP direct connections (tests default to off, unlike the deploy).</summary>
    public bool IpConnections { get; set; }

    /// <summary>The game layer's live reading of the game's IP option; null = no reader (env only).</summary>
    public Func<bool?>? IpLive { get; set; }

    /// <summary>Lines the engine wrote to the SMAPI log (level, text).</summary>
    public List<(string Level, string Text)> LogLines { get; } = new List<(string, string)>();
    public List<Ev> Events { get; } = new List<Ev>();

    public HostGuardEngine MakeEngine()
    {
        var e = new HostGuardEngine(Config, Api, Dir.Paths, Clock, new ListLogger(LogLines), "zh", 4321, 7, IpConnections,
            IpLive == null ? null : () => IpLive());
        e.Log.Observer = ev => Events.Add(new Ev { At = Clock.UtcNow, E = ev });
        return e;
    }

    /// <summary>Simulate a game restart: a new engine on the same folders.</summary>
    public void Restart()
    {
        Engine = MakeEngine();
        Engine.Start();
    }

    public void Tick(int n = 1, double seconds = 1)
    {
        for (int i = 0; i < n; i++)
        {
            Clock.Advance(seconds);
            Engine.Tick();
        }
    }

    public List<Ev> Of(string type) => Events.Where(e => e.Type == type).ToList();

    public JsonDocument StateJson() => JsonDocument.Parse(File.ReadAllText(Dir.Paths.StateFile));

    /// <summary>Drop a command file the way the Supervisor does (.tmp then rename).</summary>
    public string SendCommand(string id, string type, string argsJson = "{}", string? fileName = null)
    {
        Directory.CreateDirectory(Dir.Paths.CommandsDir);
        var name = fileName ?? $"{new DateTimeOffset(Clock.UtcNow).ToUnixTimeMilliseconds()}-{id}.json";
        var path = Path.Combine(Dir.Paths.CommandsDir, name);
        File.WriteAllText(path + ".tmp", $"{{\"id\":\"{id}\",\"type\":\"{type}\",\"args\":{argsJson},\"source\":\"panel\",\"requestedUtc\":\"2026-12-16T05:00:00.000Z\"}}");
        File.Move(path + ".tmp", path);
        return name;
    }

    public JsonElement Result(string name)
    {
        var path = Path.Combine(Dir.Paths.CommandsDoneDir, name);
        Check.True(File.Exists(path), "result file exists: " + name);
        using var doc = JsonDocument.Parse(File.ReadAllText(path));
        return doc.RootElement.Clone();
    }

    public void Dispose() => Dir.Dispose();
}

/// <summary>Keeps every SMAPI log line the engine writes.</summary>
public sealed class ListLogger : ICoreLogger
{
    private readonly List<(string Level, string Text)> _lines;

    public ListLogger(List<(string Level, string Text)> lines)
    {
        _lines = lines;
    }

    public void Info(string message) => _lines.Add(("info", message));
    public void Warn(string message) => _lines.Add(("warn", message));
    public void Error(string message) => _lines.Add(("error", message));
}
