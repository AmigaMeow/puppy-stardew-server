// Copyright (c) 2026 Puppy Stardew Server Contributors. MIT License.
using System;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;

namespace HostGuard.Core;

/// <summary>A chat line from a real player (never the host's own lines).</summary>
public sealed class ChatLine
{
    public ChatLine(long playerId, string playerName, string text)
    {
        PlayerId = playerId;
        PlayerName = playerName ?? "";
        Text = text ?? "";
    }

    public long PlayerId { get; }
    public string PlayerName { get; }
    public string Text { get; }
}

/// <summary>A parsed chat command: <c>!name arg1 arg2</c>.</summary>
public sealed class ParsedCommand
{
    public ParsedCommand(string name, IReadOnlyList<string> args)
    {
        Name = name;
        Args = args;
    }

    /// <summary>Lower-case command name without the prefix.</summary>
    public string Name { get; }

    /// <summary>Lower-case arguments.</summary>
    public IReadOnlyList<string> Args { get; }

    /// <summary>
    /// Parse a chat line. Returns null when the text does not start with the prefix
    /// (ordinary chat) or there is no command name right after it.
    /// </summary>
    public static ParsedCommand? Parse(string? text, string prefix)
    {
        if (string.IsNullOrEmpty(text) || string.IsNullOrEmpty(prefix))
        {
            return null;
        }
        var t = text.Trim();
        if (!t.StartsWith(prefix, StringComparison.Ordinal) || t.Length <= prefix.Length)
        {
            return null;
        }
        var parts = t.Substring(prefix.Length)
            .Split(new[] { ' ', '\t' }, StringSplitOptions.RemoveEmptyEntries)
            .Select(p => p.ToLowerInvariant())
            .ToList();
        if (parts.Count == 0 || t[prefix.Length] == ' ')
        {
            return null;
        }
        // Keep arguments short: chat commands never need long ones.
        if (parts.Count > 8 || parts.Any(p => p.Length > 40))
        {
            return new ParsedCommand(parts[0], Array.Empty<string>());
        }
        return new ParsedCommand(parts[0], parts.Skip(1).ToList());
    }
}

/// <summary>What chat commands may ask the engine to do.</summary>
public interface IChatHost
{
    /// <summary>Base state (STUCK/RECOVERING/SAFE_MODE overlays not applied).</summary>
    HostState BaseState { get; }

    /// <summary>State as reported to the state file.</summary>
    HostState ReportedState { get; }

    /// <summary>Last snapshot read in Tick (may be null).</summary>
    GameSnapshot? LastSnapshot { get; }

    bool RecoveryActive { get; }
    bool SafeModeActive { get; }

    /// <summary>Watchdog-only mode (spec §13): no automatic input, so no !unstick.</summary>
    bool WatchdogOnly { get; }

    /// <summary>Start a recovery episode at L1 that goes no higher than L3. False if it could not start.</summary>
    bool StartUnstick(string requestedBy);

    ActionResult StartFestivalEvent();

    /// <summary>
    /// Write restart_requested. False when restarts are not allowed or a request with the same
    /// reason was written less than 120 s ago. True only means "requested": the Supervisor may refuse.
    /// </summary>
    bool RequestRestart(string reason, string requestedBy);

    /// <summary>When a restart was last asked for from chat (vote or admin), kept across restarts. Null = never.</summary>
    DateTime? LastChatRestartUtc { get; }

    /// <summary>IP direct connections are on (players may join without Steam checking who they are).</summary>
    bool IpConnectionsEnabled { get; }

    bool ExitSafeMode(string by);

    bool SetPolicy(string? festivalPolicy, string? eventPolicy, int ttlMinutes, string by);

    void ResetPolicy(string by);

    /// <summary>Reload rules.json; returns (ok, version, count).</summary>
    (bool Ok, int Version, int Count) ReloadRules(string by);

    void Say(string text);

    void LogChatCommand(ChatLine line, string command, string? sub, string result);
}

/// <summary>
/// Spec §9.2 chat commands: !help !status !whoami !unstick !event !restart !sleep !admin.
/// Per-player rate limit (Chat.CommandRateLimitPerMinute), global !unstick cooldown,
/// restart vote (more than half of the online players and at least 2 when 2 or more are
/// online). Chat.RestartCooldownMinutes blocks a restart vote; !admin restart is not blocked by it
/// but does start it (and the Supervisor's SUPERVISOR_CHAT_RESTART_COOLDOWN skips chat_admin too).
/// Admin list by multiplayer ID only, and no !admin at all while IP direct connections are on
/// and Chat.AdminRequiresSteam is true (an IP player can claim any ID).
/// All state lives here; time comes from the caller, so tests can drive it.
/// </summary>
public sealed class ChatCommands
{
    /// <summary>Restart votes older than this are dropped (spec: repeats within 5 minutes merge).</summary>
    public static readonly TimeSpan VoteWindow = TimeSpan.FromMinutes(5);

    private readonly ChatConfig _chat;
    private readonly RecoveryConfig _recovery;
    private readonly MessageCatalog _messages;
    private readonly IChatHost _host;

    private readonly Dictionary<string, List<DateTime>> _recent = new Dictionary<string, List<DateTime>>(StringComparer.Ordinal);
    private readonly HashSet<string> _rateWarned = new HashSet<string>(StringComparer.Ordinal);
    private readonly Dictionary<string, (string Name, DateTime At)> _restartVotes = new Dictionary<string, (string, DateTime)>(StringComparer.Ordinal);
    private DateTime? _lastUnstick;

    public ChatCommands(ChatConfig chat, RecoveryConfig recovery, MessageCatalog messages, IChatHost host)
    {
        _chat = chat;
        _recovery = recovery;
        _messages = messages;
        _host = host;
    }

    public int RestartVoteCount => _restartVotes.Count;

    /// <summary>Handle one chat line. Returns true when it was a command (prefix matched).</summary>
    public bool Handle(ChatLine line, DateTime now)
    {
        if (!_chat.Enabled)
        {
            return false;
        }
        var cmd = ParsedCommand.Parse(line.Text, _chat.Prefix);
        if (cmd == null)
        {
            return false;
        }

        var key = PlayerKey(line);
        if (!AllowRate(key, now))
        {
            if (_rateWarned.Add(key))
            {
                _host.Say(_messages.Get("rate_limited", line.PlayerName));
            }
            _host.LogChatCommand(line, cmd.Name, null, "rate_limited");
            return true;
        }
        _rateWarned.Remove(key);

        string result;
        switch (cmd.Name)
        {
            case "help":
                _host.Say(_messages.Get("help", string.Join(" ", AvailableCommands())));
                result = "ok";
                break;
            case "status":
                _host.Say(StatusText());
                result = "ok";
                break;
            case "whoami":
                _host.Say(_messages.Get("whoami", line.PlayerName,
                    line.PlayerId != 0 ? line.PlayerId.ToString(CultureInfo.InvariantCulture) : "?"));
                result = "ok";
                break;
            case "unstick":
                result = Unstick(line, now);
                break;
            case "event":
                result = Event(line);
                break;
            case "restart":
                result = RestartVote(line, now);
                break;
            case "sleep":
                result = Sleep(line);
                break;
            case "admin":
                return Admin(line, cmd, now);
            default:
                _host.Say(_messages.Get("unknown_command", _chat.Prefix));
                result = "unknown";
                break;
        }
        _host.LogChatCommand(line, cmd.Name, null, result);
        return true;
    }

    /// <summary>A player left: their restart vote no longer counts.</summary>
    public void OnPlayerLeft(long playerId, string playerName)
    {
        _restartVotes.Remove(PlayerKey(new ChatLine(playerId, playerName, "")));
    }

    /// <summary>New day: old votes are dropped.</summary>
    public void ResetVotes() => _restartVotes.Clear();

    /// <summary>
    /// Admin check by multiplayer ID only. Names are never compared: any joining player can pick
    /// the admin's name. Config.Normalize already dropped entries that are not numbers.
    /// </summary>
    public bool IsAdmin(ChatLine line)
    {
        if (line.PlayerId == 0)
        {
            return false;
        }
        var id = line.PlayerId.ToString(CultureInfo.InvariantCulture);
        foreach (var a in _chat.Admins ?? Array.Empty<string>())
        {
            if (a != null && a.Trim() == id)
            {
                return true;
            }
        }
        return false;
    }

    public IEnumerable<string> AvailableCommands()
    {
        var p = _chat.Prefix;
        yield return p + "help";
        yield return p + "status";
        yield return p + "whoami";
        if (_recovery.Enabled)
        {
            yield return p + "unstick";
        }
        if (_chat.EventCommand)
        {
            yield return p + "event";
        }
        if (_chat.RestartVote && _recovery.AllowRestart)
        {
            yield return p + "restart";
        }
        if (_chat.SleepVote)
        {
            yield return p + "sleep";
        }
        yield return p + "admin";
    }

    public string StatusText()
    {
        var s = _host.LastSnapshot;
        var state = _messages.Get("state_" + _host.ReportedState.Name());
        return _messages.Get("status", state, DateText(s?.Date), s?.OnlinePlayers?.Count.ToString(CultureInfo.InvariantCulture) ?? "?");
    }

    public string DateText(GameDate? d)
    {
        if (d == null || d.Season == null)
        {
            return _messages.Get("date_unknown");
        }
        var season = _messages.Get("season_" + d.Season.ToLowerInvariant());
        var h = (d.Time / 100) % 24;
        var m = d.Time % 100;
        var time = h.ToString("00", CultureInfo.InvariantCulture) + ":" + m.ToString("00", CultureInfo.InvariantCulture);
        return _messages.Get("date_format", d.Year, season, d.Day, time);
    }

    private bool AllowRate(string key, DateTime now)
    {
        if (!_recent.TryGetValue(key, out var list))
        {
            list = new List<DateTime>();
            _recent[key] = list;
        }
        list.RemoveAll(t => now - t >= TimeSpan.FromMinutes(1));
        if (list.Count >= _chat.CommandRateLimitPerMinute)
        {
            return false;
        }
        list.Add(now);
        return true;
    }

    private string Unstick(ChatLine line, DateTime now)
    {
        if (!_recovery.Enabled)
        {
            _host.Say(_messages.Get("unstick_disabled"));
            return "disabled";
        }
        if (_host.WatchdogOnly)
        {
            // Spec §13 watchdog-only mode: L1-L3 are not available; the admin is told at L4.
            _host.Say(_messages.Get("unstick_disabled"));
            return "watchdog_only";
        }
        if (_host.RecoveryActive)
        {
            _host.Say(_messages.Get("unstick_busy"));
            return "busy";
        }
        if (_lastUnstick != null && _chat.UnstickCooldownSeconds > 0)
        {
            var left = _chat.UnstickCooldownSeconds - (now - _lastUnstick.Value).TotalSeconds;
            if (left > 0)
            {
                _host.Say(_messages.Get("unstick_cooldown", (int)Math.Ceiling(left)));
                return "cooldown";
            }
        }
        var b = _host.BaseState;
        if (b == HostState.ACTIVE || b == HostState.IDLE_PAUSED || b == HostState.BOOT || b == HostState.TITLE || b == HostState.LOADING)
        {
            _host.Say(_messages.Get("unstick_not_needed"));
            return "not_needed";
        }
        if (!_host.StartUnstick(line.PlayerName))
        {
            _host.Say(_messages.Get("unstick_busy"));
            return "not_started";
        }
        _lastUnstick = now;
        _host.Say(_messages.Get("unstick_started", line.PlayerName));
        return "started";
    }

    private string Event(ChatLine line)
    {
        if (!_chat.EventCommand)
        {
            _host.Say(_messages.Get("event_disabled"));
            return "disabled";
        }
        var s = _host.LastSnapshot;
        if (_host.BaseState != HostState.IN_FESTIVAL && s?.InFestival != true)
        {
            _host.Say(_messages.Get("event_not_festival"));
            return "not_festival";
        }
        var r = _host.StartFestivalEvent();
        _host.Say(r.Ok ? _messages.Get("event_started", line.PlayerName) : _messages.Get("event_failed"));
        return r.Ok ? "ok" : "failed:" + r.Reason;
    }

    private string RestartVote(ChatLine line, DateTime now)
    {
        if (!_recovery.AllowRestart)
        {
            _host.Say(_messages.Get("restart_disabled"));
            return "disabled";
        }
        if (!_chat.RestartVote)
        {
            _host.Say(_messages.Get("restart_vote_disabled"));
            return "vote_disabled";
        }

        var cooldownLeft = RestartCooldownLeft(now);
        if (cooldownLeft != null)
        {
            _host.Say(_messages.Get("restart_cooldown", cooldownLeft.Value));
            return "cooldown";
        }

        foreach (var old in _restartVotes.Where(v => now - v.Value.At >= VoteWindow).Select(v => v.Key).ToList())
        {
            _restartVotes.Remove(old);
        }
        var key = PlayerKey(line);
        int needed = VotesNeeded(_host.LastSnapshot?.OnlinePlayers?.Count);
        if (_restartVotes.ContainsKey(key))
        {
            _host.Say(_messages.Get("restart_vote_already", _restartVotes.Count, needed));
            return "already_voted";
        }
        _restartVotes[key] = (line.PlayerName, now);
        if (_restartVotes.Count >= needed)
        {
            var voters = string.Join(",", _restartVotes.Values.Select(v => v.Name));
            _restartVotes.Clear();
            if (_host.RequestRestart("chat_vote", voters))
            {
                // Only "requested": the Supervisor decides (limits, HALTED, its own cooldown) and may refuse.
                _host.Say(_messages.Get("restart_vote_requested"));
                return "passed";
            }
            _host.Say(_messages.Get("restart_pending"));
            return "pending";
        }
        _host.Say(_messages.Get("restart_vote_progress", line.PlayerName, _restartVotes.Count, needed, _chat.Prefix + "restart"));
        return "voted";
    }

    /// <summary>
    /// Yes votes a restart needs. <paramref name="online"/> = real players online, host excluded.
    /// More than half of them, and at least 2 when 2 or more are online. A player alone may
    /// restart by themselves (the cooldown limits how often). Unknown count: 2, to be safe.
    /// </summary>
    public static int VotesNeeded(int? online)
    {
        if (online == null)
        {
            return 2;
        }
        if (online.Value <= 1)
        {
            return 1;
        }
        return Math.Max(2, online.Value / 2 + 1);
    }

    /// <summary>Whole minutes left of the chat restart cooldown, or null when a vote may restart now.</summary>
    public int? RestartCooldownLeft(DateTime now)
    {
        var last = _host.LastChatRestartUtc;
        if (last == null || _chat.RestartCooldownMinutes <= 0)
        {
            return null;
        }
        var cooldown = TimeSpan.FromMinutes(_chat.RestartCooldownMinutes);
        if (last.Value > now + cooldown)
        {
            return null; // a time far in the future is not believable (clock was changed); ignore it
        }
        var left = cooldown - (now - last.Value);
        if (left > cooldown)
        {
            left = cooldown;
        }
        return left > TimeSpan.Zero ? (int)Math.Ceiling(left.TotalMinutes) : (int?)null;
    }

    private string Sleep(ChatLine line)
    {
        if (!_chat.SleepVote)
        {
            _host.Say(_messages.Get("sleep_disabled"));
            return "disabled";
        }
        // Hint only: never forces the day to end (spec §9.2).
        var s = _host.LastSnapshot;
        var check = s?.ReadyChecks?.FirstOrDefault(r => r.IsSleep);
        int ready = check?.ReadyCount ?? 0;
        int total = check?.RequiredCount ?? ((s?.OnlinePlayers?.Count ?? 0) + 1);
        _host.Say(_messages.Get("sleep_status", line.PlayerName, ready, total));
        return "ok";
    }

    private bool Admin(ChatLine line, ParsedCommand cmd, DateTime now)
    {
        var sub = cmd.Args.Count > 0 ? cmd.Args[0] : null;
        if (!IsAdmin(line))
        {
            _host.Say(_messages.Get("admin_denied"));
            _host.LogChatCommand(line, "admin", sub, "denied");
            return true;
        }
        if (_chat.AdminRequiresSteam && _host.IpConnectionsEnabled)
        {
            // The ID matched, but with IP joining on anyone can present that ID.
            _host.Say(_messages.Get("admin_ip_blocked"));
            _host.LogChatCommand(line, "admin", sub, "ip_connections");
            return true;
        }
        string result;
        switch (sub)
        {
            case "restart":
                if (!_recovery.AllowRestart)
                {
                    _host.Say(_messages.Get("restart_disabled"));
                    result = "disabled";
                }
                else if (_host.RequestRestart("chat_admin", line.PlayerName))
                {
                    _host.Say(_messages.Get("restart_admin", line.PlayerName));
                    result = "ok";
                }
                else
                {
                    _host.Say(_messages.Get("restart_pending"));
                    result = "pending";
                }
                break;
            case "safemode":
                if (cmd.Args.Count == 2 && cmd.Args[1] == "exit")
                {
                    var exited = _host.ExitSafeMode(line.PlayerName);
                    _host.Say(_messages.Get(exited ? "safemode_exited" : "safemode_not_active"));
                    result = exited ? "ok" : "not_active";
                }
                else
                {
                    _host.Say(_messages.Get("admin_usage", _chat.Prefix));
                    result = "usage";
                }
                break;
            case "policy":
                result = AdminPolicy(line, cmd.Args);
                break;
            case "reload":
                var r = _host.ReloadRules(line.PlayerName);
                _host.Say(r.Ok ? _messages.Get("rules_reloaded", r.Version, r.Count) : _messages.Get("rules_reload_failed"));
                result = r.Ok ? "ok" : "invalid_rules";
                break;
            default:
                _host.Say(_messages.Get("admin_usage", _chat.Prefix));
                result = "usage";
                break;
        }
        _host.LogChatCommand(line, "admin", sub, result);
        return true;
    }

    /// <summary>policy festival attend|skip [min] | policy event play|skip_private_only [min] | policy reset</summary>
    private string AdminPolicy(ChatLine line, IReadOnlyList<string> args)
    {
        if (args.Count == 2 && args[1] == "reset")
        {
            _host.ResetPolicy(line.PlayerName);
            _host.Say(_messages.Get("policy_reset"));
            return "reset";
        }
        if (args.Count < 3 || args.Count > 4)
        {
            _host.Say(_messages.Get("policy_bad", _chat.Prefix));
            return "bad_args";
        }
        int ttl = PolicyState.DefaultTtlMinutes;
        if (args.Count == 4 && (!int.TryParse(args[3], NumberStyles.None, CultureInfo.InvariantCulture, out ttl)
            || ttl < 1 || ttl > PolicyState.MaxTtlMinutes))
        {
            _host.Say(_messages.Get("policy_bad", _chat.Prefix));
            return "bad_args";
        }
        string? festival = null, ev = null;
        if (args[1] == "festival")
        {
            festival = args[2];
        }
        else if (args[1] == "event")
        {
            ev = args[2];
        }
        if ((festival == null && ev == null) || !_host.SetPolicy(festival, ev, ttl, line.PlayerName))
        {
            _host.Say(_messages.Get("policy_bad", _chat.Prefix));
            return "bad_args";
        }
        return "set";
    }

    private static string PlayerKey(ChatLine line) =>
        line.PlayerId != 0 ? "id:" + line.PlayerId.ToString(CultureInfo.InvariantCulture) : "name:" + line.PlayerName.ToLowerInvariant();
}
