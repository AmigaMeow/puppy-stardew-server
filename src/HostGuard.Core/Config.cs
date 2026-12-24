// Copyright (c) 2026 Puppy Stardew Server Contributors. MIT License.
using System;
using System.Collections.Generic;
using System.Linq;

namespace HostGuard.Core;

// Config groups for HostGuard's "full version" (docs/hostguard/architecture.md, section
// "HostGuard 新增配置"). Plain POCOs: public get/set properties, parameterless constructors and
// arrays (not lists) for collections, so SMAPI's Newtonsoft.Json and System.Text.Json both
// read them the same way (Newtonsoft appends to pre-filled lists unless told otherwise; arrays
// are always replaced).

/// <summary>All new HostGuard config groups. The mod can embed these properties in its own ModConfig.</summary>
public class CoreConfig
{
    public MonitorConfig Monitor { get; set; } = new MonitorConfig();
    public PolicyConfig Policy { get; set; } = new PolicyConfig();
    public AutopilotConfig Autopilot { get; set; } = new AutopilotConfig();
    public ThresholdsConfig Thresholds { get; set; } = new ThresholdsConfig();
    public RecoveryConfig Recovery { get; set; } = new RecoveryConfig();
    public SafeModeConfig SafeMode { get; set; } = new SafeModeConfig();
    public ChatConfig Chat { get; set; } = new ChatConfig();
    public IpcConfig Ipc { get; set; } = new IpcConfig();
    public LogConfig Log { get; set; } = new LogConfig();

    /// <summary>
    /// Spec §7.7 / §14.1 <c>festival.*</c>: lead entry and the host's standing tile in a festival.
    /// Named "Festival" because the batch-1 on/off switch is already called "Festivals".
    /// </summary>
    public FestivalConfig Festival { get; set; } = new FestivalConfig();

    /// <summary>Accept e2e-only commands (test_console, test_sleep_host). Keep false in production.</summary>
    public bool TestMode { get; set; } = false;

    /// <summary>
    /// Fix missing groups and out-of-range values in place. Returns one plain-Chinese line per
    /// value that was changed, for the SMAPI log. Never throws.
    /// </summary>
    public List<string> Normalize()
    {
        var warnings = new List<string>();
        Monitor ??= new MonitorConfig();
        Policy ??= new PolicyConfig();
        Autopilot ??= new AutopilotConfig();
        Thresholds ??= new ThresholdsConfig();
        Recovery ??= new RecoveryConfig();
        SafeMode ??= new SafeModeConfig();
        Chat ??= new ChatConfig();
        Ipc ??= new IpcConfig();
        Log ??= new LogConfig();
        Festival ??= new FestivalConfig();

        Policy.FestivalPolicy = NormalizeChoice(Policy.FestivalPolicy, PolicyValues.FestivalPolicies, PolicyValues.Attend, "Policy.FestivalPolicy", warnings);
        Policy.EventPolicy = NormalizeChoice(Policy.EventPolicy, PolicyValues.EventPolicies, PolicyValues.Play, "Policy.EventPolicy", warnings);
        Policy.DefaultChoice = NormalizeChoice(Policy.DefaultChoice, PolicyValues.DefaultChoices, PolicyValues.First, "Policy.DefaultChoice", warnings);
        if (Policy.NeverChoose == null)
        {
            Policy.NeverChoose = PolicyConfig.DefaultNeverChoose();
            warnings.Add("Policy.NeverChoose 为空，已用默认关键词");
        }
        Policy.NeverChoose = Policy.NeverChoose
            .Where(s => !string.IsNullOrWhiteSpace(s))
            .Select(s => s.Trim())
            .Distinct(StringComparer.OrdinalIgnoreCase)
            .ToArray();

        Autopilot.InputIntervalMs = Clamp(Autopilot.InputIntervalMs, 100, 60000, "Autopilot.InputIntervalMs", warnings);
        Autopilot.MaxRetriesPerSignature = Clamp(Autopilot.MaxRetriesPerSignature, 1, 100, "Autopilot.MaxRetriesPerSignature", warnings);
        Autopilot.DialogueAdvanceDelayMs = Clamp(Autopilot.DialogueAdvanceDelayMs, 0, 600000, "Autopilot.DialogueAdvanceDelayMs", warnings);

        Thresholds.MenuSeconds = Clamp(Thresholds.MenuSeconds, 3, 86400, "Thresholds.MenuSeconds", warnings);
        Thresholds.EventSeconds = Clamp(Thresholds.EventSeconds, 3, 86400, "Thresholds.EventSeconds", warnings);
        Thresholds.FestivalSeconds = Clamp(Thresholds.FestivalSeconds, 3, 86400, "Thresholds.FestivalSeconds", warnings);
        Thresholds.MinigameSeconds = Clamp(Thresholds.MinigameSeconds, 3, 86400, "Thresholds.MinigameSeconds", warnings);
        Thresholds.TransitionSeconds = Clamp(Thresholds.TransitionSeconds, 3, 86400, "Thresholds.TransitionSeconds", warnings);
        Thresholds.LoadingSeconds = Clamp(Thresholds.LoadingSeconds, 3, 86400, "Thresholds.LoadingSeconds", warnings);
        Thresholds.AllReadySleepSeconds = Clamp(Thresholds.AllReadySleepSeconds, 3, 86400, "Thresholds.AllReadySleepSeconds", warnings);
        Thresholds.FestivalMaxSeconds = Clamp(Thresholds.FestivalMaxSeconds, 60, 86400, "Thresholds.FestivalMaxSeconds", warnings);
        Thresholds.TransitionWithPlayersSeconds = Clamp(Thresholds.TransitionWithPlayersSeconds, 3, 86400, "Thresholds.TransitionWithPlayersSeconds", warnings);
        var festivalRun = LongestFestivalRunSeconds();
        if (festivalRun != null)
        {
            Thresholds.FestivalMaxSeconds = EnsureFestivalMax(Thresholds.FestivalMaxSeconds, festivalRun.Value, warnings);
        }

        if (Recovery.LevelTimeoutsSeconds == null || Recovery.LevelTimeoutsSeconds.Length != 4)
        {
            Recovery.LevelTimeoutsSeconds = RecoveryConfig.DefaultLevelTimeouts();
            warnings.Add("Recovery.LevelTimeoutsSeconds 必须是 4 个数字（L0 到 L3 的等待秒数），已改回默认 [3,10,15,15]");
        }
        for (int i = 0; i < Recovery.LevelTimeoutsSeconds.Length; i++)
        {
            Recovery.LevelTimeoutsSeconds[i] = Clamp(Recovery.LevelTimeoutsSeconds[i], 1, 3600, $"Recovery.LevelTimeoutsSeconds[{i}]", warnings);
        }
        Recovery.RepeatFingerprintThreshold = Clamp(Recovery.RepeatFingerprintThreshold, 1, 1000, "Recovery.RepeatFingerprintThreshold", warnings);
        Recovery.HoldMaxMinutes = Clamp(Recovery.HoldMaxMinutes, 0, 10080, "Recovery.HoldMaxMinutes", warnings);
        Recovery.WatchdogL4HoldMinutes = Clamp(Recovery.WatchdogL4HoldMinutes, 0, 1440, "Recovery.WatchdogL4HoldMinutes", warnings);
        Recovery.RestartWaitMaxMinutes = Clamp(Recovery.RestartWaitMaxMinutes, 1, 1440, "Recovery.RestartWaitMaxMinutes", warnings);

        Chat.Prefix = string.IsNullOrWhiteSpace(Chat.Prefix) ? "!" : Chat.Prefix.Trim();
        Chat.CommandRateLimitPerMinute = Clamp(Chat.CommandRateLimitPerMinute, 1, 60, "Chat.CommandRateLimitPerMinute", warnings);
        Chat.UnstickCooldownSeconds = Clamp(Chat.UnstickCooldownSeconds, 0, 86400, "Chat.UnstickCooldownSeconds", warnings);
        Chat.RestartCooldownMinutes = Clamp(Chat.RestartCooldownMinutes, 0, 10080, "Chat.RestartCooldownMinutes", warnings);
        // Admins are multiplayer IDs only. A player name proves nothing: anyone who joins
        // (IP joining is on by default) can pick the same name as the admin.
        var admins = new List<string>();
        foreach (var raw in Chat.Admins ?? Array.Empty<string>())
        {
            if (string.IsNullOrWhiteSpace(raw))
            {
                continue;
            }
            var t = raw.Trim();
            if (!ChatConfig.IsPlayerId(t))
            {
                warnings.Add($"Chat.Admins 里的“{t}”不是玩家 ID（一串数字），已忽略。管理员只能写玩家 ID，不能写玩家名，"
                    + "因为任何人进服时都可以起一样的名字。查 ID 的办法：让这位玩家在游戏聊天里输入 "
                    + Chat.Prefix + "whoami；或者在 HostGuard 事件日志 events.jsonl 里找这位玩家发过的 chat_command 记录，看 playerId");
                continue;
            }
            if (!admins.Contains(t))
            {
                admins.Add(t);
            }
        }
        Chat.Admins = admins.ToArray();

        Log.MaxFileMB = Clamp(Log.MaxFileMB, 1, 1024, "Log.MaxFileMB", warnings);
        Log.MaxFiles = Clamp(Log.MaxFiles, 1, 100, "Log.MaxFiles", warnings);

        Festival.WarpLeadMinutes = Clamp(Festival.WarpLeadMinutes, 0, FestivalConfig.MaxWarpLeadMinutes, "Festival.WarpLeadMinutes", warnings);
        if (Festival.ParkTile != null && !Festival.ParkTile.IsValid())
        {
            warnings.Add($"Festival.ParkTile={Festival.ParkTile} 不对（X、Y 必须是 0 到 {FestivalTile.MaxCoordinate} 的整数），已改成不设置（房主在节日里不挪位置）");
            Festival.ParkTile = null;
        }
        if (Festival.ParkTileByFestival != null)
        {
            var byId = new Dictionary<string, FestivalTile>(StringComparer.Ordinal);
            foreach (var kv in Festival.ParkTileByFestival)
            {
                var id = (kv.Key ?? "").Trim().ToLowerInvariant();
                if (!FestivalConfig.IsFestivalId(id))
                {
                    warnings.Add($"Festival.ParkTileByFestival 里的“{kv.Key}”不是节日 ID（季节加日期，比如 spring13、fall16），这一项已忽略");
                    continue;
                }
                if (kv.Value == null || !kv.Value.IsValid())
                {
                    warnings.Add($"Festival.ParkTileByFestival.{kv.Key}={kv.Value?.ToString() ?? "null"} 不对（X、Y 必须是 0 到 {FestivalTile.MaxCoordinate} 的整数），这一项已忽略");
                    continue;
                }
                if (byId.ContainsKey(id))
                {
                    warnings.Add($"Festival.ParkTileByFestival 里 {id} 写了不止一次，只用第一项");
                    continue;
                }
                byId[id] = new FestivalTile { X = kv.Value.X, Y = kv.Value.Y };
            }
            Festival.ParkTileByFestival = byId;
        }
        return warnings;
    }

    /// <summary>
    /// Extra seconds on top of the longest normal festival run (countdown plus the festival
    /// code's own timeout) before Thresholds.FestivalMaxSeconds may call a festival stuck: time
    /// for the festival to end, the "leave" dialogue and the warp home.
    /// </summary>
    public const int FestivalMaxMarginSeconds = 300;

    /// <summary>
    /// Longest time, in seconds, the festival code itself may keep the host in a normal festival
    /// (main-event countdown plus its wall-clock timeout), or null when this config has no
    /// festival code (HostGuard.Core alone). The mod's config overrides this from its batch-1
    /// festival settings, so Normalize can keep Thresholds.FestivalMaxSeconds above it.
    /// </summary>
    protected virtual int? LongestFestivalRunSeconds() => null;

    /// <summary>
    /// Thresholds.FestivalMaxSeconds must be longer than a normal festival (else every festival
    /// would look stuck near its end). Raises it to <paramref name="longestRunSeconds"/> +
    /// <see cref="FestivalMaxMarginSeconds"/> (at most 86400) with a warning when it is lower.
    /// </summary>
    public static int EnsureFestivalMax(int festivalMaxSeconds, int longestRunSeconds, List<string> warnings)
    {
        long floor = Math.Max(0L, longestRunSeconds) + FestivalMaxMarginSeconds;
        if (floor > 86400)
        {
            floor = 86400;
        }
        if (festivalMaxSeconds >= floor)
        {
            return festivalMaxSeconds;
        }
        warnings.Add($"Thresholds.FestivalMaxSeconds={festivalMaxSeconds} 比正常节日的最长时间还短（节日倒计时加节日超时，最长 {longestRunSeconds} 秒，"
            + $"再留 {FestivalMaxMarginSeconds} 秒余量），正常的节日也会被当成卡住，已改成 {floor}");
        return (int)floor;
    }

    private static int Clamp(int value, int min, int max, string name, List<string> warnings)
    {
        if (value < min)
        {
            warnings.Add($"{name}={value} 太小，已改成 {min}");
            return min;
        }
        if (value > max)
        {
            warnings.Add($"{name}={value} 太大，已改成 {max}");
            return max;
        }
        return value;
    }

    private static string NormalizeChoice(string? value, IReadOnlyCollection<string> allowed, string fallback, string name, List<string> warnings)
    {
        var v = (value ?? "").Trim().ToLowerInvariant();
        if (allowed.Contains(v))
        {
            return v;
        }
        warnings.Add($"{name}=\"{value}\" 不认识，已改成 \"{fallback}\"（可选：{string.Join("、", allowed)}）");
        return fallback;
    }
}

/// <summary>Allowed policy strings.</summary>
public static class PolicyValues
{
    public const string Attend = "attend";
    public const string Skip = "skip";
    public const string Play = "play";
    public const string SkipPrivateOnly = "skip_private_only";
    public const string First = "first";
    public const string Random = "random";
    public const string SafeList = "safe-list";

    public static readonly IReadOnlyCollection<string> FestivalPolicies = new[] { Attend, Skip };
    public static readonly IReadOnlyCollection<string> EventPolicies = new[] { Play, SkipPrivateOnly };

    /// <summary>
    /// "first": first option that does not hit NeverChoose. "random": a random allowed option.
    /// "safe-list": never pick by default; only a matching "choose" rule in rules.json picks.
    /// </summary>
    public static readonly IReadOnlyCollection<string> DefaultChoices = new[] { First, Random, SafeList };
}

/// <summary>Master switch for the state machine / autopilot / recovery (the whole new part).</summary>
public class MonitorConfig
{
    public bool Enabled { get; set; } = true;
}

public class PolicyConfig
{
    /// <summary>"attend" or "skip".</summary>
    public string FestivalPolicy { get; set; } = PolicyValues.Attend;

    /// <summary>"play" or "skip_private_only". Only about shared events; see architecture.md.</summary>
    public string EventPolicy { get; set; } = PolicyValues.Play;

    /// <summary>"first", "random" or "safe-list".</summary>
    public string DefaultChoice { get; set; } = PolicyValues.First;

    /// <summary>Answer options containing any of these (case-insensitive) are never chosen.</summary>
    public string[] NeverChoose { get; set; } = DefaultNeverChoose();

    public static string[] DefaultNeverChoose() => new[] { "buy", "purchase", "discard", "trash", "购买", "丢弃", "卖" };
}

public class AutopilotConfig
{
    public bool Enabled { get; set; } = true;
    public int InputIntervalMs { get; set; } = 500;
    public int MaxRetriesPerSignature { get; set; } = 5;
    public int DialogueAdvanceDelayMs { get; set; } = 1500;

    /// <summary>Trust the game layer's "this event is private to the host" flag. Off until verified (spec Q5).</summary>
    public bool PrivateEventDetection { get; set; } = false;
}

public class ThresholdsConfig
{
    public int MenuSeconds { get; set; } = 10;
    public int EventSeconds { get; set; } = 30;
    public int FestivalSeconds { get; set; } = 60;
    public int MinigameSeconds { get; set; } = 20;
    public int TransitionSeconds { get; set; } = 45;
    public int LoadingSeconds { get; set; } = 120;
    public int AllReadySleepSeconds { get; set; } = 15;

    /// <summary>
    /// IN_FESTIVAL with no menu or dialogue box up is the normal festival flow (clock frozen,
    /// host parked), so it only counts as stuck after this many seconds in the festival.
    /// Default 3000 s (50 minutes): longer than batch 1's main-event countdown (300 s) plus its
    /// festival timeout backstop (2000 s), so the festival code always gets to end it first.
    /// </summary>
    public int FestivalMaxSeconds { get; set; } = 3000;

    /// <summary>
    /// DAY_TRANSITION while players are online: the host may be waiting for a farmhand who is
    /// still on their shipping screen (players' pace), so this longer threshold applies instead
    /// of TransitionSeconds. Such an episode also never goes to L5.
    /// </summary>
    public int TransitionWithPlayersSeconds { get; set; } = 600;
}

public class RecoveryConfig
{
    public bool Enabled { get; set; } = true;

    /// <summary>Seconds to wait at L0, L1, L2, L3 before going up one level. L4 goes to L5 at once (watchdog-only mode: after WatchdogL4HoldMinutes).</summary>
    public int[] LevelTimeoutsSeconds { get; set; } = DefaultLevelTimeouts();

    public int RepeatFingerprintThreshold { get; set; } = 3;

    /// <summary>Allow L5 (and chat/admin restarts) to ask the Supervisor for a restart.</summary>
    public bool AllowRestart { get; set; } = true;

    /// <summary>
    /// An episode that stops at L4 (restart not allowed, or not allowed in this situation) or
    /// waits at L5 for a restart that does not come holds the autopilot off. After this many
    /// minutes of waiting it is given up (escalate event with reason "hold_timeout", then
    /// recovery_end "hold_timeout") and the autopilot runs again; no new episode starts for the
    /// same stuck state for the same time. 0 = wait for the admin without a time limit.
    /// The held episode also ends as soon as the host's state changes, and on a screen change
    /// (menu, dialogue, event, minigame, location, game day; see StateTracker.ScreenSignature)
    /// while held at L4 or at L5 with no restart pending (restart_loop, or a restart this process
    /// had already asked for that never came); players joining or leaving and ready counts do not
    /// end it there (round 6/7). At L5 with a restart pending only a host-state change ends it.
    /// While held at L4 by the "players online during the day transition" cap, a new highest
    /// ready count restarts this timer (round 7). At L5 RestartWaitMaxMinutes applies as well
    /// (the shorter wins). Not applied to the watchdog-only wait at L4 before a restart (WatchdogL4HoldMinutes is
    /// that wait's own bound), so a watchdog-only host still gets its restart.
    /// </summary>
    public int HoldMaxMinutes { get; set; } = 30;

    /// <summary>
    /// Watchdog-only mode: minutes the ladder waits at L4 (admin told) before it goes on to L5
    /// (restart), so an admin can step in first. 0 = go to L5 on the next tick (old behaviour).
    /// Not used outside watchdog-only mode or for an admin's force_level. If the host's state or
    /// screen (menu, dialogue, event, minigame, location, game day) changes during the wait, the
    /// episode ends and no restart is asked for; players joining or leaving, ready counts and the
    /// clock do not count. HoldMaxMinutes does not end this wait (even when it is shorter).
    /// </summary>
    public int WatchdogL4HoldMinutes { get; set; } = 5;

    /// <summary>
    /// Longest wait at L5 for a restart this game process asked for (or had already asked for)
    /// that does not come (the Supervisor refused it, is HALTED, or automatic restarts are off).
    /// Applies even when HoldMaxMinutes is 0; the shorter of the two wins. When it runs out the
    /// episode ends with outcome "restart_not_done" (escalate "hold_timeout" first) and the
    /// autopilot runs again. The same limit applies at L5 when HostGuard asked for no restart
    /// (restart_loop: second L5 on the same game day), with outcome "restart_refused". Unless a
    /// restart is pending, players joining or leaving and ready counts do not end this wait, nor
    /// the hold-off after it.
    /// 1..1440, cannot be switched off.
    /// </summary>
    public int RestartWaitMaxMinutes { get; set; } = 15;

    public static int[] DefaultLevelTimeouts() => new[] { 3, 10, 15, 15 };
}

public class SafeModeConfig
{
    public bool Enabled { get; set; } = true;

    /// <summary>Still attend festivals while in safe mode.</summary>
    public bool FestivalAttend { get; set; } = false;
}

public class ChatConfig
{
    public bool Enabled { get; set; } = true;
    public string Prefix { get; set; } = "!";
    public int CommandRateLimitPerMinute { get; set; } = 3;

    /// <summary>
    /// Multiplayer IDs (numbers, written as strings) allowed to use !admin. Player names are not
    /// accepted (anyone can join with any name); non-numbers are dropped with a warning at start.
    /// A player sees their own ID with !whoami.
    /// </summary>
    public string[] Admins { get; set; } = Array.Empty<string>();

    /// <summary>
    /// Minutes a !restart vote must wait after the last restart asked for from chat. Remembered
    /// in the data dir, so it also holds across the restart it causes. 0 = no cooldown.
    /// !admin restart is not blocked by it, but does start it; the Supervisor's
    /// SUPERVISOR_CHAT_RESTART_COOLDOWN does not block !admin restart either (its restart
    /// window limit still does). The web panel is not limited by it.
    /// </summary>
    public int RestartCooldownMinutes { get; set; } = 30;

    public int UnstickCooldownSeconds { get; set; } = 300;

    /// <summary>
    /// Refuse !admin commands while IP direct connections are on (ALLOW_IP_CONNECTIONS, default
    /// true in the Docker deploy). A player who joins by IP is not checked by Steam and can claim
    /// any player ID, including an admin's, so the ID list proves nothing then. HostGuard cannot
    /// tell per player how they joined, so this is all or nothing. Default true (safe): admins use
    /// the web panel instead, or turn IP joining off, or set this to false to accept the risk.
    /// </summary>
    public bool AdminRequiresSteam { get; set; } = true;

    public bool RestartVote { get; set; } = true;
    public bool SleepVote { get; set; } = false;
    public bool EventCommand { get; set; } = true;

    /// <summary>A multiplayer ID: a non-zero whole number (the game's IDs are 64-bit, may be negative).</summary>
    public static bool IsPlayerId(string? text) =>
        long.TryParse(text, System.Globalization.NumberStyles.AllowLeadingSign, System.Globalization.CultureInfo.InvariantCulture, out var id) && id != 0;
}

public class IpcConfig
{
    public bool Enabled { get; set; } = true;
}

/// <summary>
/// Spec §7.7 / §14.1 <c>festival.warpLeadMinutes</c> and <c>festival.parkTile</c>. Both are off by
/// default, so the batch-1 festival code behaves as before (see <see cref="WarpLeadMinutes"/>).
/// </summary>
public class FestivalConfig
{
    /// <summary>Upper limit for <see cref="WarpLeadMinutes"/> (game minutes).</summary>
    public const int MaxWarpLeadMinutes = 600;

    /// <summary>
    /// Game minutes before the festival's opening time from which the host goes into the festival
    /// on its own when players are online (spec default 10). 0 (default) = the batch-1 behaviour:
    /// the host goes in only once every other online player is waiting at the festival entrance.
    /// The game does not let anyone in before the opening time (it bounces the warp with "the
    /// festival is being set up"), so the host never enters earlier than the opening time; any
    /// value above 0 therefore means "go in as soon as the festival opens, without waiting for the
    /// players". With nobody online the host does nothing (the game stays paused).
    /// </summary>
    public int WarpLeadMinutes { get; set; } = 0;

    /// <summary>
    /// Tile the host is placed on once, after entering a festival (before the main event, outside
    /// cutscenes, minigames and menus). Null (default) = do not move the host.
    /// </summary>
    public FestivalTile? ParkTile { get; set; }

    /// <summary>Per-festival override of <see cref="ParkTile"/>, keyed by festival ID ("spring13", "fall16", ...).</summary>
    public Dictionary<string, FestivalTile>? ParkTileByFestival { get; set; }

    /// <summary>Season ("spring", "summer", "fall", "winter") followed by a day 1–28, lower case.</summary>
    public static bool IsFestivalId(string? id)
    {
        if (string.IsNullOrEmpty(id))
        {
            return false;
        }
        foreach (var season in new[] { "spring", "summer", "fall", "winter" })
        {
            if (id!.StartsWith(season, StringComparison.Ordinal))
            {
                var rest = id.Substring(season.Length);
                return rest.Length >= 1 && rest.Length <= 2 && rest[0] != '0' && rest.All(c => c >= '0' && c <= '9')
                    && int.Parse(rest, System.Globalization.CultureInfo.InvariantCulture) is >= 1 and <= 28;
            }
        }
        return false;
    }
}

/// <summary>A map tile, written in config.json as <c>{"X": 10, "Y": 20}</c>.</summary>
public class FestivalTile
{
    /// <summary>Same limit as a rules.json tile.</summary>
    public const int MaxCoordinate = 10000;

    public int X { get; set; }
    public int Y { get; set; }

    public bool IsValid() => X >= 0 && Y >= 0 && X <= MaxCoordinate && Y <= MaxCoordinate;

    public override string ToString() => $"{{X:{X},Y:{Y}}}";
}

public class LogConfig
{
    public int MaxFileMB { get; set; } = 10;
    public int MaxFiles { get; set; } = 10;
}
