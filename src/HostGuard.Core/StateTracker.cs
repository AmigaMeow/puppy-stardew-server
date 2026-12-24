// Copyright (c) 2026 Puppy Stardew Server Contributors. MIT License.
using System;
using System.Globalization;
using System.Linq;
using System.Text;

namespace HostGuard.Core;

/// <summary>
/// Classifies snapshots into the base state (spec §7.3/§7.4) and tracks progress (spec §7.5).
/// The overlay states STUCK, RECOVERING and SAFE_MODE are decided by the engine on top.
/// </summary>
public sealed class StateTracker
{
    /// <summary>IN_* -> ACTIVE/IDLE_PAUSED/WAIT_SLEEP only after the probe has been false this long.</summary>
    public static readonly TimeSpan InExitHold = TimeSpan.FromSeconds(2);

    private readonly ThresholdsConfig _thresholds;
    private DateTime? _rawLeftInSince;
    private string? _progressSig;
    private DateTime _lastProgressUtc;
    private DateTime? _allReadySince;
    private bool _started;
    private bool _festivalBlocked;
    private bool _playersMayBeOnline;

    public StateTracker(ThresholdsConfig thresholds)
    {
        _thresholds = thresholds;
    }

    public HostState BaseState { get; private set; } = HostState.BOOT;
    public DateTime BaseSince { get; private set; }

    /// <summary>True when the progress signature changed in the last <see cref="Update"/>.</summary>
    public bool ProgressChanged { get; private set; }

    /// <summary>Current progress signature (hash), null before the first readable snapshot.</summary>
    public string? ProgressSignature => _progressSig;

    public DateTime LastProgressUtc => _lastProgressUtc;

    public double NoProgressSeconds(DateTime now) => _started ? Math.Max(0, (now - _lastProgressUtc).TotalSeconds) : 0;

    /// <summary>Raw classification without hysteresis. Null snapshot = unknown.</summary>
    public static HostState? Classify(GameSnapshot? s)
    {
        if (s == null)
        {
            return null;
        }
        switch (s.Phase)
        {
            case GamePhase.Boot:
                return HostState.BOOT;
            case GamePhase.Title:
                return HostState.TITLE;
            case GamePhase.Loading:
                return HostState.LOADING;
        }
        if (s.NetReady == false)
        {
            return HostState.LOADING;
        }
        if (s.OnlineCount == 0 && s.IsPaused == true)
        {
            return HostState.IDLE_PAUSED;
        }
        if (!string.IsNullOrEmpty(s.Minigame))
        {
            return HostState.IN_MINIGAME;
        }
        if (s.InFestival == true || s.IsFestivalEvent == true)
        {
            return HostState.IN_FESTIVAL;
        }
        if (!string.IsNullOrEmpty(s.EventId))
        {
            return HostState.IN_EVENT;
        }
        if (s.DayTransition == true)
        {
            return HostState.DAY_TRANSITION;
        }
        // The host has said "sleep" and waits for the others. The game shows its own waiting
        // dialog then, which must not count as IN_MENU: closing it would cancel the host's ready.
        if (s.OnlineCount > 0 && s.ReadyChecks != null && s.ReadyChecks.Any(r => r != null && r.IsSleep && r.HostReady))
        {
            return HostState.WAIT_SLEEP;
        }
        // The host waits at the festival entrance for the players (Festival.WarpLeadMinutes): the
        // game's waiting dialog is up. That is the festival under way at the players' pace, not a
        // menu to close (closing it would take the host out of the festival again).
        if (s.HostWaitingAtFestivalGate)
        {
            return HostState.IN_FESTIVAL;
        }
        if (!string.IsNullOrEmpty(s.MenuType) || s.DialogueUp == true)
        {
            return HostState.IN_MENU;
        }
        if (s.InBed == true && s.OnlineCount > 0)
        {
            return HostState.WAIT_SLEEP;
        }
        if (s.OnlineCount == 0)
        {
            return HostState.IDLE_PAUSED;
        }
        return HostState.ACTIVE;
    }

    /// <summary>Hash of what counts as progress (spec §7.5).</summary>
    public static string Signature(HostState baseState, GameSnapshot s)
    {
        var sb = new StringBuilder();
        void Add(object? v) => sb.Append(Convert.ToString(v, CultureInfo.InvariantCulture) ?? "~").Append('|');
        Add(baseState);
        Add(s.MenuType);
        Add(s.DialogueHash);
        Add(s.DialogueUp);
        Add(s.EventId);
        Add(s.EventCommandIndex);
        Add(s.Location);
        Add(s.TileX);
        Add(s.TileY);
        // Deviation from spec §7.5 (which lists the game time): in multiplayer the clock keeps
        // running while the host sits in a menu, event or minigame, so the clock moving is not
        // progress there. Otherwise a host stuck in a menu would never count as stuck.
        Add(ClockIsProgress(baseState) ? s.Date?.Time : null);
        Add(s.Date?.DayNumber);
        Add(s.Date?.Season);
        Add(s.Date?.Day);
        Add(s.Date?.Year);
        Add(s.Minigame);
        Add(s.OnlineCount);
        Add(s.QuestionChoices?.Count);
        if (s.ReadyChecks != null)
        {
            foreach (var r in s.ReadyChecks.OrderBy(r => r.Name, StringComparer.Ordinal))
            {
                Add($"{r.Name}:{r.ReadyCount}/{r.RequiredCount}:{r.HostReady}");
            }
        }
        return CoreJson.Sha256Hex(sb.ToString()).Substring(0, 16);
    }

    /// <summary>
    /// Hash of what is on the host's screen: menu, dialogue (shown, text hash, number of answers),
    /// event and its command index, minigame, the host's location and the game day. Unlike
    /// <see cref="Signature"/> it leaves out the players online, ready-check counts, the clock and
    /// the host's tile, so players joining or leaving do not count as a change. Used by the
    /// watchdog-only wait at L4 (see <see cref="RecoveryLadder"/>).
    /// </summary>
    public static string ScreenSignature(GameSnapshot s)
    {
        var sb = new StringBuilder();
        void Add(object? v) => sb.Append(Convert.ToString(v, CultureInfo.InvariantCulture) ?? "~").Append('|');
        Add(s.Phase);
        Add(s.MenuType);
        Add(s.DialogueUp);
        Add(s.DialogueHash);
        Add(s.QuestionChoices?.Count);
        Add(s.EventId);
        Add(s.EventCommandIndex);
        Add(s.Minigame);
        Add(s.Location);
        Add(s.Date?.DayNumber);
        return CoreJson.Sha256Hex(sb.ToString()).Substring(0, 16);
    }

    /// <summary>False for IN_MENU, IN_EVENT and IN_MINIGAME (see <see cref="Signature"/>).</summary>
    public static bool ClockIsProgress(HostState baseState) =>
        baseState != HostState.IN_MENU && baseState != HostState.IN_EVENT && baseState != HostState.IN_MINIGAME;

    /// <summary>Update from a new snapshot (null = unreadable: keep everything as is).</summary>
    public void Update(GameSnapshot? s, DateTime now)
    {
        ProgressChanged = false;
        if (!_started)
        {
            _started = true;
            BaseSince = now;
            _lastProgressUtc = now;
        }
        var raw = Classify(s);
        if (raw == null || s == null)
        {
            return;
        }

        var next = raw.Value;
        bool holding = false;
        if (BaseState.IsIn()
            && (next == HostState.ACTIVE || next == HostState.IDLE_PAUSED || next == HostState.WAIT_SLEEP))
        {
            _rawLeftInSince ??= now;
            if (now - _rawLeftInSince.Value < InExitHold)
            {
                next = BaseState;
                holding = true;
            }
        }
        if (!holding)
        {
            _rawLeftInSince = null;
        }

        if (next != BaseState)
        {
            BaseState = next;
            BaseSince = now;
        }

        var sig = Signature(BaseState, s);
        if (sig != _progressSig)
        {
            _progressSig = sig;
            _lastProgressUtc = now;
            ProgressChanged = true;
        }

        // Only "stuck-able" states keep a no-progress clock (spec §7.5).
        if (BaseState == HostState.ACTIVE || BaseState == HostState.IDLE_PAUSED
            || BaseState == HostState.TITLE || BaseState == HostState.BOOT)
        {
            _lastProgressUtc = now;
        }

        // Remembered for StuckReason (see there).
        // The festival entrance's waiting dialog is not a blocking box (see Classify).
        _festivalBlocked = (!string.IsNullOrEmpty(s.MenuType) || s.DialogueUp == true) && !s.HostWaitingAtFestivalGate;
        _playersMayBeOnline = s.PlayersMayBeOnline;

        var sleep = s.ReadyChecks?.FirstOrDefault(r => r.IsSleep);
        if (BaseState == HostState.WAIT_SLEEP && sleep != null && sleep.RequiredCount > 0 && sleep.ReadyCount >= sleep.RequiredCount)
        {
            _allReadySince ??= now;
        }
        else
        {
            _allReadySince = null;
        }
    }

    /// <summary>No-progress threshold for a base state, null = never stuck by the no-progress rule.</summary>
    public int? ThresholdSeconds(HostState baseState) => baseState switch
    {
        HostState.IN_MENU => _thresholds.MenuSeconds,
        HostState.IN_EVENT => _thresholds.EventSeconds,
        HostState.IN_FESTIVAL => _thresholds.FestivalSeconds,
        HostState.IN_MINIGAME => _thresholds.MinigameSeconds,
        HostState.DAY_TRANSITION => _thresholds.TransitionSeconds,
        HostState.LOADING => _thresholds.LoadingSeconds,
        _ => null,
    };

    /// <summary>
    /// Stuck test for the current base state. Returns the reason, or null when not stuck.
    ///
    /// Players'-pace exceptions (spec §7.5 says WAIT_SLEEP depends on real players):
    /// - WAIT_SLEEP is never stuck by itself, except when every player is ready and the date
    ///   has not moved for AllReadySleepSeconds.
    /// - IN_FESTIVAL: the clock is frozen and the host stands still while players walk around
    ///   (or while the festival code counts down to the main event), so "nothing changed" is the
    ///   normal festival flow. Only a menu or dialogue box that stays unchanged for
    ///   FestivalSeconds counts as stuck; with nothing blocking, only a festival that has run
    ///   longer than FestivalMaxSeconds counts (a backstop beyond the festival code's own
    ///   wall-clock timeout).
    /// - DAY_TRANSITION with players online: the host may be waiting for a farmhand who is
    ///   still on their shipping screen, so the longer TransitionWithPlayersSeconds applies.
    /// </summary>
    public string? StuckReason(DateTime now)
    {
        if (BaseState == HostState.WAIT_SLEEP)
        {
            if (_allReadySince != null && (now - _allReadySince.Value).TotalSeconds >= _thresholds.AllReadySleepSeconds)
            {
                return "all_ready_no_new_day";
            }
            return null;
        }
        if (BaseState == HostState.IN_FESTIVAL)
        {
            if (_festivalBlocked && NoProgressSeconds(now) >= _thresholds.FestivalSeconds)
            {
                return "no_progress";
            }
            if ((now - BaseSince).TotalSeconds >= _thresholds.FestivalMaxSeconds)
            {
                return "festival_too_long";
            }
            return null;
        }
        if (BaseState == HostState.DAY_TRANSITION && _playersMayBeOnline)
        {
            return NoProgressSeconds(now) >= _thresholds.TransitionWithPlayersSeconds ? "no_progress_players_online" : null;
        }
        var t = ThresholdSeconds(BaseState);
        if (t != null && NoProgressSeconds(now) >= t.Value)
        {
            return "no_progress";
        }
        return null;
    }

    /// <summary>
    /// Stuck reasons from <see cref="StuckReason"/> that come from time spent, not from a lack of
    /// progress, so a change of the progress signature does not end them.
    /// </summary>
    public static bool IsTimeBasedReason(string? reason) => reason == "festival_too_long" || reason == "all_ready_no_new_day";

    /// <summary>
    /// True while the host is in a day transition with players online and the players'-pace
    /// threshold (TransitionWithPlayersSeconds) has not passed yet. The autopilot running out of
    /// retries (or finding no safe answer) must not start a recovery then: the host may just be
    /// waiting for a farmhand on their shipping screen, and the threshold is the rule for how long
    /// that may take. Once it has passed, <see cref="StuckReason"/> reports the stuck as usual.
    /// </summary>
    public bool WaitingOnPlayersPace(DateTime now) =>
        BaseState == HostState.DAY_TRANSITION && _playersMayBeOnline
        && NoProgressSeconds(now) < _thresholds.TransitionWithPlayersSeconds;

    /// <summary>
    /// Why a recovery episode in this situation must not go up to L5 (an automatic restart),
    /// or null when L5 is allowed. Spec §7.7 item 8: a stuck festival gets L1/L2 then L4,
    /// never a restart (players are at the festival; a restart would throw them out and lose
    /// the day). A day transition with players online may be a farmhand still on their
    /// shipping screen; restarting there would lose the day for everyone, so it stops at L4
    /// (the admin is told) as well. A player list that could not be read counts as "players
    /// online" here (no restart on a guess).
    /// </summary>
    public static string? RestartBlockedReason(HostState baseState, GameSnapshot? s)
    {
        if (baseState == HostState.IN_FESTIVAL || s?.InFestival == true || s?.IsFestivalEvent == true)
        {
            return "festival";
        }
        if (baseState == HostState.DAY_TRANSITION && (s == null || s.PlayersMayBeOnline))
        {
            return "day_transition_players_online";
        }
        return null;
    }
}
