// Copyright (c) 2026 Puppy Stardew Server Contributors. MIT License.
using System;
using System.Collections.Generic;

namespace HostGuard.Core;

/// <summary>One run of the recovery ladder.</summary>
public sealed class RecoveryEpisode
{
    public RecoveryLevel Level { get; internal set; }
    public RecoveryLevel StartLevel { get; internal set; }
    public RecoveryLevel MaxLevel { get; internal set; }

    /// <summary>
    /// Highest level asked for before the "no restart in this situation" cap
    /// (<see cref="NoRestartReason"/>) was applied. When that reason goes away while the episode
    /// waits at L4 (e.g. the last player leaves during a day transition), MaxLevel goes back to this.
    /// </summary>
    public RecoveryLevel RequestedMaxLevel { get; internal set; }
    public RecoveryLevel HighestReached { get; internal set; }
    public DateTime StartedUtc { get; internal set; }
    public DateTime LevelStartedUtc { get; internal set; }
    public string? FingerprintId { get; internal set; }

    /// <summary>"stuck", "unstick", "command", "retries_exhausted", "rule_escalate", "no_safe_choice".</summary>
    public string Reason { get; internal set; } = "";
    public string? RequestedBy { get; internal set; }

    /// <summary>Base state when the episode started.</summary>
    public HostState StuckState { get; internal set; }

    public bool Escalated { get; internal set; }

    /// <summary>
    /// Why this episode may not go up to L5 on its own ("festival", "day_transition_players_online"),
    /// or null. See <see cref="StateTracker.RestartBlockedReason"/>.
    /// </summary>
    public string? NoRestartReason { get; internal set; }

    /// <summary>Started by force_level: keep running the level's steps even while the host looks healthy.</summary>
    public bool Forced { get; internal set; }
    public bool RestartStepDone { get; internal set; }

    /// <summary>
    /// The L5 step wrote restart_requested (or merged into one written less than 120 s before),
    /// so the Supervisor is expected to restart the game: the held episode then ends only on a
    /// base-state change or Recovery.HoldMaxMinutes, not on a progress change (players leaving
    /// after the Supervisor's pre-restart warning is not the host getting unstuck).
    /// </summary>
    public bool RestartPending { get; internal set; }

    /// <summary>
    /// The L5 step found a restart asked for by this game process (written now, merged into a
    /// recent one, or written earlier and never done). The wait at L5 is then also bounded by
    /// Recovery.RestartWaitMaxMinutes, even when HoldMaxMinutes is 0 (outcome "restart_not_done").
    /// When the L5 step asked for no restart (restart_loop) the wait at L5 is bounded the same
    /// way, with outcome "restart_refused". (Recovery.AllowRestart = false never gets here: the
    /// ladder then stops at L4, see <see cref="RecoveryLadder.ConfigMax"/>.)
    /// </summary>
    public bool RestartAsked { get; internal set; }

    /// <summary>
    /// The episode is at L5 and its L5 step asked for no restart (restart_loop), so no restart is
    /// coming. The wait there ends with outcome "restart_refused" (not "restart_not_done").
    /// </summary>
    public bool RestartRefused => Level == RecoveryLevel.L5 && RestartStepDone && !RestartPending && !RestartAsked;

    /// <summary>
    /// The wait at the top ends early only on a base-state or screen change
    /// (<see cref="StateTracker.ScreenSignature"/>), not on players joining or leaving, ready
    /// counts, the clock or the host's tile: every wait at L4 (Recovery.AllowRestart = false, a
    /// festival or day-transition-with-players cap, the watchdog-only wait before a restart) and
    /// every wait at L5 with no restart pending: the L5 step refused the restart
    /// (<see cref="RestartRefused"/>, restart_loop) or found that this game process had already
    /// asked for one that never came (already_requested). None of these waits presses anything
    /// and no restart is coming, so a player coming and going is not the host getting unstuck and
    /// must not end the wait and start a new episode (with a new escalate and chat notices) every
    /// few minutes. The hold-off after such an episode ends ignores those changes too
    /// (HostGuardEngine.OnEnded; also after any wait at L5 that ended without the restart).
    /// The normal climb L0..L3 still treats any progress-signature change as progress.
    /// Exception: while held at L4 by the "day_transition_players_online" cap, a new highest
    /// ready count restarts the Recovery.HoldMaxMinutes timer (players getting ready one by one
    /// is the transition moving), but does not end the wait or move <see cref="HoldStartedUtc"/>.
    /// </summary>
    public bool ScreenOnlyHold => Level == RecoveryLevel.L4
        || (Level == RecoveryLevel.L5 && RestartStepDone && !RestartPending);

    /// <summary>
    /// Watchdog-only mode: how long to wait at L4 before going on to L5 (Recovery.WatchdogL4HoldMinutes),
    /// so an admin can step in before a restart. Zero = at once. Not used for forced episodes.
    /// </summary>
    public TimeSpan L4HoldBeforeRestart { get; internal set; }

    internal List<RecoveryStep> Steps { get; } = new List<RecoveryStep>();
    internal int StepIndex { get; set; }
    internal bool ProgressSinceLevelStart { get; set; }
    internal DateTime? HealthySince { get; set; }

    /// <summary>
    /// When the episode started waiting at L4 (cap) or L5 (restart asked for); null while it still
    /// climbs. Never moved during the wait: the watchdog-only wait at L4 before a restart
    /// (<see cref="L4HoldBeforeRestart"/>) counts from here.
    /// </summary>
    public DateTime? HoldStartedUtc { get; internal set; }

    /// <summary>
    /// Start of the Recovery.HoldMaxMinutes / Recovery.RestartWaitMaxMinutes timer. Set together
    /// with <see cref="HoldStartedUtc"/>; unlike it, a new highest ready count while held at L4 by
    /// the "day_transition_players_online" cap moves it to now (see <see cref="HoldBestReady"/>).
    /// </summary>
    internal DateTime? HoldTimerStartedUtc { get; set; }

    /// <summary><see cref="StateTracker.ScreenSignature"/> when the wait started (watchdog-only L4 wait).</summary>
    internal string? HoldScreenSignature { get; set; }

    /// <summary>
    /// Highest total ready count (<see cref="RecoveryLadder.ReadyTotal"/>) seen in this wait, for
    /// the "day_transition_players_online" cap at L4: a count above it restarts the hold timer.
    /// </summary>
    internal int HoldBestReady { get; set; }
}

internal sealed class RecoveryStep
{
    public RecoveryStep(string name, RuleAction? action, Func<ActionResult>? call, Rule? rule)
    {
        Name = name;
        Action = action;
        Call = call;
        Rule = rule;
    }

    public string Name { get; }
    public RuleAction? Action { get; }
    public Func<ActionResult>? Call { get; }
    public Rule? Rule { get; }
}

/// <summary>Engine callbacks for the levels that are not plain game inputs.</summary>
public interface ILadderHost
{
    /// <summary>L4: write the escalate event, tell players in chat, let the Supervisor notify the admin.</summary>
    void OnEscalate(RecoveryEpisode episode, GameSnapshot snapshot);

    /// <summary>L5: ask the Supervisor for a restart (restart_requested), unless a same-day loop is detected.</summary>
    void OnRestartLevel(RecoveryEpisode episode, GameSnapshot snapshot);

    /// <summary>A notify rule fired during L1.</summary>
    void OnNotify(string message);

    /// <summary>
    /// The episode waited at L4/L5 for <paramref name="minutes"/> without anything changing: write
    /// the event and tell players. The ladder ends the episode right after with outcome
    /// <paramref name="outcome"/>: "hold_timeout" (Recovery.HoldMaxMinutes), "restart_not_done"
    /// (Recovery.RestartWaitMaxMinutes: the restart this process asked for did not come) or
    /// "restart_refused" (Recovery.RestartWaitMaxMinutes: the L5 step asked for no restart, e.g.
    /// restart_loop, so nothing will come).
    /// </summary>
    void OnHoldTimeout(RecoveryEpisode episode, GameSnapshot snapshot, int minutes, string outcome);

    void OnEnded(RecoveryEpisode episode, string outcome);
}

/// <summary>
/// Spec §7.8. L0 re-check only; L1 the rules.json action for this situation; L2 generic
/// close / advance / Escape / Enter (never while a question is up; skip_event only for events
/// known to be private); L3 warp the host to bed (not in festivals, day transition or loading);
/// L4 escalate and notify; L5 ask the Supervisor for a restart (core never kills the process).
/// Recovery.LevelTimeoutsSeconds are the waits at L0..L3; L4 goes to L5 at once when allowed
/// (in watchdog-only mode after <see cref="RecoveryEpisode.L4HoldBeforeRestart"/>, waiting like a held L4).
/// An episode in a festival, or in a day transition with players online, stops at L4 and never
/// asks for a restart by itself (spec §7.7 item 8); only an admin's force_level can go to L5 there.
/// A level with nothing to try goes up at once. Any progress resets the level timer and stops
/// the remaining steps of that level. The episode ends when the host is healthy for 5 seconds.
///
/// Waiting at the top (L4 when L5 is not allowed, or L5 while the restart does not come) keeps
/// the autopilot off, so that wait is bounded: it ends with outcome "situation_changed" as soon
/// as the base state differs from the stuck state or the progress signature changes (at L5 with
/// a restart pending only on a base-state change; at L4 and at an L5 with no restart pending only
/// on a base-state or screen change, see <see cref="RecoveryEpisode.ScreenOnlyHold"/>), and with "hold_timeout" after
/// Recovery.HoldMaxMinutes (0 = no limit). Every wait at L5 is also bounded by
/// Recovery.RestartWaitMaxMinutes: outcome "restart_not_done" when this process asked for the
/// restart, "restart_refused" when the L5 step asked for none (restart_loop), so neither a restart
/// the Supervisor never does nor one HostGuard refused can keep the autopilot off for good.
/// The watchdog-only wait at L4 before a restart is different: it ends early only on a base-state
/// change or a screen change (<see cref="StateTracker.ScreenSignature"/>: not players joining or
/// leaving, ready counts or the clock), and Recovery.HoldMaxMinutes does not end it (its own
/// length, at most 1440 minutes, is the bound), so a watchdog-only host does get its restart.
/// Every wait at L5 with no restart pending (the L5 step refused the restart, restart_loop, or
/// found that this game process had already asked for one that never came, already_requested)
/// and the held wait at L4 (Recovery.AllowRestart = false, or the festival /
/// day-transition-with-players cap) also end early only on a base-state or screen change:
/// otherwise players coming and going would end them within seconds and start a new episode
/// (and a new escalate with chat notices) every cycle. While held at L4 by the
/// day-transition-with-players cap, a new highest ready count (players getting ready one by one)
/// restarts the Recovery.HoldMaxMinutes timer instead, so slow players do not cause a false
/// hold_timeout; players joining or leaving alone do not. Only that timer moves: the start of the
/// wait (<see cref="RecoveryEpisode.HoldStartedUtc"/>), which the watchdog-only wait at L4 counts
/// from once the cap is lifted, does not. (Unverified in a real game: the players online in a day
/// transition are probably all sleep-ready already, so this may never fire.)
/// While it waits at L4 because of
/// "day_transition_players_online" and the players have all left, the cap is checked again and
/// the episode goes on to L5 when restarts are allowed.
/// </summary>
public sealed class RecoveryLadder
{
    public static readonly TimeSpan HealthyHold = TimeSpan.FromSeconds(5);

    private readonly CoreConfig _config;
    private readonly IGameApi _api;
    private readonly ActionRunner _runner;
    private readonly InputGate _gate;
    private readonly EventLog _log;
    private readonly ILadderHost _host;

    public RecoveryLadder(CoreConfig config, IGameApi api, ActionRunner runner, InputGate gate, EventLog log, ILadderHost host)
    {
        _config = config;
        _api = api;
        _runner = runner;
        _gate = gate;
        _log = log;
        _host = host;
    }

    public RecoveryEpisode? Current { get; private set; }

    public bool Active => Current != null;

    /// <summary>Highest level this config allows (L4 when AllowRestart is off).</summary>
    public RecoveryLevel ConfigMax => _config.Recovery.AllowRestart ? RecoveryLevel.L5 : RecoveryLevel.L4;

    public RecoveryEpisode Start(RecoveryLevel startLevel, RecoveryLevel maxLevel, string reason, string? requestedBy,
        string? fingerprintId, HostState stuckState, GameSnapshot s, DateTime now, RuleTable rules, ICollection<string> disabled,
        bool forced = false, TimeSpan l4HoldBeforeRestart = default)
    {
        if (maxLevel > ConfigMax)
        {
            maxLevel = ConfigMax;
        }
        string? noRestart = forced ? null : StateTracker.RestartBlockedReason(stuckState, s);
        var requestedMax = maxLevel;
        if (noRestart != null && maxLevel > RecoveryLevel.L4)
        {
            maxLevel = RecoveryLevel.L4;
        }
        if (startLevel > maxLevel)
        {
            startLevel = maxLevel;
        }
        var ep = new RecoveryEpisode
        {
            StartedUtc = now,
            StartLevel = startLevel,
            MaxLevel = maxLevel,
            RequestedMaxLevel = requestedMax,
            Reason = reason,
            RequestedBy = requestedBy,
            FingerprintId = fingerprintId,
            StuckState = stuckState,
            Forced = forced,
            NoRestartReason = noRestart,
            L4HoldBeforeRestart = forced || l4HoldBeforeRestart < TimeSpan.Zero ? TimeSpan.Zero : l4HoldBeforeRestart,
        };
        Current = ep;
        _log.Write(EventLevels.Warn, EventTypes.RecoveryStart, new Dictionary<string, object?>
        {
            ["level"] = startLevel.ToString(),
            ["maxLevel"] = maxLevel.ToString(),
            ["reason"] = reason,
            ["requestedBy"] = requestedBy,
            ["stuckState"] = stuckState.Name(),
            ["noRestartReason"] = noRestart,
        }, fingerprintId: fingerprintId);
        EnterLevel(ep, startLevel, s, now, rules, disabled);
        return ep;
    }

    /// <summary>force_level: jump the running episode to a level (L5 allowed only if AllowRestart).</summary>
    public void JumpTo(RecoveryLevel level, GameSnapshot s, DateTime now, RuleTable rules, ICollection<string> disabled)
    {
        var ep = Current;
        if (ep == null)
        {
            return;
        }
        var cap = level > ConfigMax ? ConfigMax : level;
        ep.MaxLevel = cap;
        ep.RequestedMaxLevel = cap;
        ep.Forced = true;
        EnterLevel(ep, cap, s, now, rules, disabled);
    }

    /// <summary>Stop the episode (e.g. the admin exits by hand). Writes recovery_end.</summary>
    public void Stop(string outcome, DateTime now) => End(outcome, now);

    public void Tick(GameSnapshot s, HostState baseState, bool progressChanged, DateTime now, RuleTable rules, ICollection<string> disabled)
    {
        var ep = Current;
        if (ep == null)
        {
            return;
        }

        if (baseState == HostState.TITLE || baseState == HostState.BOOT)
        {
            End("left_world", now);
            return;
        }

        bool healthy = (baseState == HostState.ACTIVE && (ep.StuckState != HostState.ACTIVE || ep.Forced))
            || baseState == HostState.IDLE_PAUSED
            || (baseState == HostState.WAIT_SLEEP && ep.StuckState != HostState.WAIT_SLEEP)
            // In a festival the host stays IN_FESTIVAL after the blocking box is gone; with no
            // menu or dialogue up the festival is back to its normal flow.
            || (baseState == HostState.IN_FESTIVAL && ep.StuckState == HostState.IN_FESTIVAL
                && ep.Reason != "festival_too_long" && string.IsNullOrEmpty(s.MenuType) && s.DialogueUp != true);
        if (healthy)
        {
            ep.HealthySince ??= now;
            if (now - ep.HealthySince.Value >= HealthyHold)
            {
                End("recovered", now);
                return;
            }
        }
        else
        {
            ep.HealthySince = null;
        }
        if (healthy && !ep.Forced)
        {
            return; // never press anything while the host is fine; just wait for the hold to pass
        }

        if (progressChanged)
        {
            ep.LevelStartedUtc = now;
            ep.ProgressSinceLevelStart = true;
        }

        switch (ep.Level)
        {
            case RecoveryLevel.L4:
                if (ep.MaxLevel < RecoveryLevel.L5 && !ep.Forced
                    && ep.NoRestartReason != null && ep.RequestedMaxLevel >= RecoveryLevel.L5 && baseState == ep.StuckState
                    && StateTracker.RestartBlockedReason(baseState, s) == null)
                {
                    // Held at L4 only because of the situation (players online during the day
                    // transition), and that is over now: the ladder may go on to L5.
                    _log.Write(EventLevels.Info, EventTypes.AutopilotAction, new Dictionary<string, object?>
                    {
                        ["result"] = "restart_cap_lifted",
                        ["noRestartReason"] = ep.NoRestartReason,
                        ["maxLevel"] = ep.RequestedMaxLevel.ToString(),
                    }, action: "recovery_level", fingerprintId: ep.FingerprintId);
                    ep.NoRestartReason = null;
                    ep.MaxLevel = ep.RequestedMaxLevel > ConfigMax ? ConfigMax : ep.RequestedMaxLevel;
                }
                if (ep.MaxLevel >= RecoveryLevel.L5 && !ep.Forced)
                {
                    // The situation may have changed since the episode started (e.g. the host
                    // is now in a festival): check again right before asking for a restart.
                    var blocked = StateTracker.RestartBlockedReason(baseState, s);
                    if (blocked != null)
                    {
                        ep.NoRestartReason = blocked;
                        ep.MaxLevel = RecoveryLevel.L4;
                    }
                }
                if (ep.MaxLevel >= RecoveryLevel.L5 && !ep.Forced && ep.L4HoldBeforeRestart > TimeSpan.Zero
                    && (ep.HoldStartedUtc == null || now - ep.HoldStartedUtc.Value < ep.L4HoldBeforeRestart))
                {
                    // Watchdog-only mode: the admin was told at L4; give them time to step in
                    // before the restart. A changed base state or screen ends the episode (no
                    // restart); players joining or leaving and ready counts do not, and neither
                    // does Recovery.HoldMaxMinutes (this wait is its own bound).
                    Hold(ep, s, baseState, progressChanged, now, watchdogWait: true);
                    return;
                }
                if (ep.MaxLevel >= RecoveryLevel.L5)
                {
                    EnterLevel(ep, RecoveryLevel.L5, s, now, rules, disabled);
                    return;
                }
                Hold(ep, s, baseState, progressChanged, now); // stay at L4 when restarts are not allowed
                return;
            case RecoveryLevel.L5:
                Hold(ep, s, baseState, progressChanged, now); // waiting for the Supervisor
                return;
        }

        // L0..L3: run pending steps one by one (only while nothing has moved).
        if (!ep.ProgressSinceLevelStart && ep.StepIndex < ep.Steps.Count)
        {
            if (!_gate.CanInput(now))
            {
                return;
            }
            var step = ep.Steps[ep.StepIndex++];
            RunStep(ep, step, s, now);
            if (ep.Level >= RecoveryLevel.L4)
            {
                return; // an escalate rule jumped levels
            }
            ep.LevelStartedUtc = now; // the level timeout counts from the last step
            return;
        }

        bool nothingToTry = ep.Level != RecoveryLevel.L0 && ep.Steps.Count == 0;
        var timeout = _config.Recovery.LevelTimeoutsSeconds[(int)ep.Level];
        if (nothingToTry || (now - ep.LevelStartedUtc).TotalSeconds >= timeout)
        {
            if (ep.Level >= ep.MaxLevel)
            {
                End("gave_up", now);
                return;
            }
            EnterLevel(ep, ep.Level + 1, s, now, rules, disabled);
        }
    }

    /// <summary>
    /// One tick of waiting at the top of the ladder. Ends the episode when the situation changed
    /// (base state or progress signature; base state or screen at L4 and at an L5 with no restart
    /// pending) or after
    /// Recovery.HoldMaxMinutes / Recovery.RestartWaitMaxMinutes, so a held episode never keeps the
    /// autopilot off for good.
    /// <paramref name="watchdogWait"/>: the watchdog-only wait at L4 before a restart, which ends
    /// early only on a base-state or screen change and is bounded by its own length instead.
    /// </summary>
    private void Hold(RecoveryEpisode ep, GameSnapshot s, HostState baseState, bool progressChanged, DateTime now,
        bool watchdogWait = false)
    {
        if (ep.HoldStartedUtc == null)
        {
            ep.HoldStartedUtc = now; // the first waiting tick; changes before it were part of climbing
            ep.HoldTimerStartedUtc = now;
            ep.HoldScreenSignature = StateTracker.ScreenSignature(s);
            ep.HoldBestReady = ReadyTotal(s);
            if (baseState == ep.StuckState)
            {
                return;
            }
        }
        ep.HoldScreenSignature ??= StateTracker.ScreenSignature(s);
        bool screenChanged = StateTracker.ScreenSignature(s) != ep.HoldScreenSignature;
        // A pending restart: the Supervisor warns the players and waits before it restarts, and
        // players leaving then changes the progress signature. That is not the host getting
        // unstuck, so only a base-state change ends this wait (or the hold timeout below).
        // The watchdog-only wait at L4 is the same for players joining or leaving (and ready
        // counts): otherwise a player who comes and goes every few minutes would put the restart
        // off for good. There a real screen change (menu, dialogue, event, minigame, location,
        // day) still ends it, since the admin may have fixed it.
        // Any L5 wait with no restart pending (restart_loop, or already_requested: this process
        // asked earlier and the restart never came, so none is coming now) and a held L4
        // (restarts not allowed, or the festival / day-transition-with-players cap) are the same: players joining or
        // leaving there would otherwise end the wait within seconds, a new episode would start
        // and write another escalate (and chat notices) every cycle. A healthy host still ends
        // the episode as "recovered" (see Tick), whatever the wait.
        bool restartPending = ep.Level == RecoveryLevel.L5 && ep.RestartStepDone && ep.RestartPending;
        bool screenOnly = watchdogWait || ep.ScreenOnlyHold;
        bool changed = screenOnly
            ? baseState != ep.StuckState || screenChanged
            : baseState != ep.StuckState || (progressChanged && !restartPending);
        if (changed)
        {
            End("situation_changed", now, new Dictionary<string, object?>
            {
                ["heldLevel"] = ep.Level.ToString(),
                ["baseState"] = baseState.Name(),
                ["progressChanged"] = progressChanged,
                ["screenChanged"] = screenChanged,
            });
            return;
        }
        if (!watchdogWait && ep.Level == RecoveryLevel.L4 && ep.NoRestartReason == "day_transition_players_online")
        {
            // Farmhands getting ready one by one during the day transition is the transition
            // moving, not "nobody handled it": a new highest ready count restarts the hold timer
            // (it does not end the wait, so no new episode or escalate). Only a new high counts,
            // so a player who joins, gets ready and leaves again and again cannot keep this going
            // for longer than a few rounds. Only the hold-timeout timer moves; HoldStartedUtc stays
            // the wait's real start, because the watchdog-only wait at L4 (after this cap is lifted)
            // counts from it.
            // UNVERIFIED in a real game: during the day transition the players online are
            // probably all sleep-ready already, so the ready count may never rise here and this
            // may never fire. It is kept because it is harmless; a day transition that is still
            // stuck after Recovery.HoldMaxMinutes is reported as hold_timeout either way.
            var ready = ReadyTotal(s);
            if (ready > ep.HoldBestReady)
            {
                ep.HoldBestReady = ready;
                ep.HoldTimerStartedUtc = now;
            }
        }
        if (watchdogWait)
        {
            // Bounded by Recovery.WatchdogL4HoldMinutes (the caller goes on to L5 when it is
            // over), not by Recovery.HoldMaxMinutes: a shorter HoldMaxMinutes would otherwise
            // always end the wait first and a watchdog-only host would never be restarted.
            return;
        }
        var held = (now - (ep.HoldTimerStartedUtc ?? ep.HoldStartedUtc.Value)).TotalMinutes;
        var max = _config.Recovery.HoldMaxMinutes;
        var restartMax = Math.Max(1, _config.Recovery.RestartWaitMaxMinutes);
        // Every wait at L5 is bounded by RestartWaitMaxMinutes: either the restart this process
        // asked for did not come, or the L5 step asked for none (restart_loop: HostGuard stopped
        // automatic restarts for this game day), so nothing is coming and only the admin can help.
        bool atL5 = ep.Level == RecoveryLevel.L5;
        string? outcome = null;
        int minutes = 0;
        if (max > 0 && held >= max && (!atL5 || max <= restartMax))
        {
            outcome = "hold_timeout";
            minutes = max;
        }
        else if (atL5 && held >= restartMax)
        {
            // Do not wait for good, even with HoldMaxMinutes = 0; no second request is written
            // (the engine keeps a per-process guard).
            outcome = ep.RestartAsked ? "restart_not_done" : "restart_refused";
            minutes = restartMax;
        }
        if (outcome != null)
        {
            var o = outcome;
            var m = minutes;
            SafeHost(() => _host.OnHoldTimeout(ep, s, m, o));
            End(o, now, new Dictionary<string, object?>
            {
                ["heldLevel"] = ep.Level.ToString(),
                ["holdMinutes"] = m,
            });
        }
    }

    /// <summary>Sum of the ready counts of all ready checks on screen (0 when none or unknown).</summary>
    internal static int ReadyTotal(GameSnapshot s)
    {
        int total = 0;
        if (s.ReadyChecks != null)
        {
            foreach (var r in s.ReadyChecks)
            {
                if (r != null && r.ReadyCount > 0)
                {
                    total += r.ReadyCount;
                }
            }
        }
        return total;
    }

    private void EnterLevel(RecoveryEpisode ep, RecoveryLevel level, GameSnapshot s, DateTime now, RuleTable rules, ICollection<string> disabled)
    {
        ep.Level = level;
        ep.HoldStartedUtc = null;
        ep.HoldTimerStartedUtc = null;
        ep.HoldScreenSignature = null;
        if (level > ep.HighestReached)
        {
            ep.HighestReached = level;
        }
        ep.LevelStartedUtc = now;
        ep.ProgressSinceLevelStart = false;
        ep.Steps.Clear();
        ep.StepIndex = 0;
        _log.Write(EventLevels.Info, EventTypes.AutopilotAction, new Dictionary<string, object?>
        {
            ["level"] = level.ToString(),
            ["reason"] = ep.Reason,
        }, action: "recovery_level", fingerprintId: ep.FingerprintId);

        switch (level)
        {
            case RecoveryLevel.L1:
                BuildL1(ep, s, rules, disabled);
                break;
            case RecoveryLevel.L2:
                BuildL2(ep, s);
                break;
            case RecoveryLevel.L3:
                BuildL3(ep, s);
                break;
            case RecoveryLevel.L4:
                ep.Escalated = true;
                SafeHost(() => _host.OnEscalate(ep, s));
                break;
            case RecoveryLevel.L5:
                if (!ep.RestartStepDone)
                {
                    ep.RestartStepDone = true;
                    SafeHost(() => _host.OnRestartLevel(ep, s));
                }
                break;
        }
    }

    private void BuildL1(RecoveryEpisode ep, GameSnapshot s, RuleTable rules, ICollection<string> disabled)
    {
        var baseState = ep.StuckState;
        var rule = rules.FindMatch(baseState, s, disabled);
        if (rule == null)
        {
            return;
        }
        switch (rule.Action.Type)
        {
            case RuleActionTypes.Wait:
                // Nothing to press; the step only logs, then the level waits its timeout.
                ep.Steps.Add(new RecoveryStep("wait", rule.Action, null, rule));
                return;
            case RuleActionTypes.Escalate:
                ep.Steps.Add(new RecoveryStep("escalate", rule.Action, null, rule));
                return;
            case RuleActionTypes.Notify:
                ep.Steps.Add(new RecoveryStep("notify", rule.Action, null, rule));
                return;
            default:
                ep.Steps.Add(new RecoveryStep(RuleTable.Describe(rule.Action), rule.Action, null, rule));
                return;
        }
    }

    private void BuildL2(RecoveryEpisode ep, GameSnapshot s)
    {
        if (s.HasQuestion)
        {
            return; // never press generic keys on a question: it could pick an answer
        }
        bool menuOrDialogue = !string.IsNullOrEmpty(s.MenuType) || s.DialogueUp == true;
        if (!string.IsNullOrEmpty(s.MenuType))
        {
            ep.Steps.Add(new RecoveryStep(RuleActionTypes.CloseMenu, RuleAction.Of(RuleActionTypes.CloseMenu), null, null));
        }
        if (s.DialogueUp == true)
        {
            ep.Steps.Add(new RecoveryStep(RuleActionTypes.AdvanceDialogue, RuleAction.Of(RuleActionTypes.AdvanceDialogue), null, null));
        }
        if (!string.IsNullOrEmpty(s.EventId) && s.IsFestivalEvent != true && s.InFestival != true
            && _config.Autopilot.PrivateEventDetection && s.EventIsPrivate == true)
        {
            ep.Steps.Add(new RecoveryStep(RuleActionTypes.SkipEvent, RuleAction.Of(RuleActionTypes.SkipEvent), null, null));
        }
        if (menuOrDialogue)
        {
            ep.Steps.Add(new RecoveryStep("press_key:Escape", new RuleAction { Type = RuleActionTypes.PressKey, Key = GameKey.Escape }, null, null));
            ep.Steps.Add(new RecoveryStep("press_key:Enter", new RuleAction { Type = RuleActionTypes.PressKey, Key = GameKey.Enter }, null, null));
        }
    }

    private void BuildL3(RecoveryEpisode ep, GameSnapshot s)
    {
        var st = ep.StuckState;
        if (s.Phase != GamePhase.World || st == HostState.IN_FESTIVAL || st == HostState.DAY_TRANSITION
            || st == HostState.LOADING || s.InFestival == true || s.IsFestivalEvent == true)
        {
            return;
        }
        ep.Steps.Add(new RecoveryStep("warp_host_bed", null, () => _api.WarpHostToBed(), null));
    }

    private void RunStep(RecoveryEpisode ep, RecoveryStep step, GameSnapshot s, DateTime now)
    {
        if (step.Action?.Type == RuleActionTypes.Escalate)
        {
            _log.Write(EventLevels.Warn, EventTypes.RuleHit, null, rule: step.Rule?.Id, action: "escalate", fingerprintId: ep.FingerprintId);
            if (ep.MaxLevel < RecoveryLevel.L4)
            {
                ep.MaxLevel = RecoveryLevel.L4;
            }
            EnterLevel(ep, RecoveryLevel.L4, s, now, RuleTable.Empty, Array.Empty<string>());
            return;
        }
        if (step.Action?.Type == RuleActionTypes.Wait)
        {
            _log.Write(EventLevels.Info, EventTypes.RuleHit, null, rule: step.Rule?.Id, action: "wait", fingerprintId: ep.FingerprintId);
            return;
        }
        if (step.Action?.Type == RuleActionTypes.Notify)
        {
            _log.Write(EventLevels.Info, EventTypes.RuleHit, null, rule: step.Rule?.Id, action: "notify", fingerprintId: ep.FingerprintId);
            SafeHost(() => _host.OnNotify(step.Action.Message ?? ""));
            return;
        }

        var result = step.Call != null ? ActionRunner.Safe(step.Call) : _runner.Run(step.Action!, s);
        _gate.Mark(now);
        _log.Write(result.Ok || result.Waiting ? EventLevels.Info : EventLevels.Warn,
            step.Rule != null ? EventTypes.RuleHit : EventTypes.AutopilotAction,
            new Dictionary<string, object?>
            {
                ["by"] = ep.Level.ToString(),
                ["result"] = result.Ok ? "ok" : (result.Waiting ? "waiting" : "fail"),
                ["reason"] = result.Reason,
            }, rule: step.Rule?.Id, action: step.Name, fingerprintId: ep.FingerprintId);
    }

    private void End(string outcome, DateTime now, Dictionary<string, object?>? extra = null)
    {
        var ep = Current;
        if (ep == null)
        {
            return;
        }
        Current = null;
        var detail = new Dictionary<string, object?>
        {
            ["outcome"] = outcome,
            ["reason"] = ep.Reason,
            ["startLevel"] = ep.StartLevel.ToString(),
            ["highestLevel"] = ep.HighestReached.ToString(),
            ["durationSeconds"] = Math.Round((now - ep.StartedUtc).TotalSeconds, 1),
        };
        if (extra != null)
        {
            foreach (var kv in extra)
            {
                detail[kv.Key] = kv.Value;
            }
        }
        _log.Write(outcome == "recovered" ? EventLevels.Info : EventLevels.Warn, EventTypes.RecoveryEnd, detail, fingerprintId: ep.FingerprintId);
        SafeHost(() => _host.OnEnded(ep, outcome));
    }

    private void SafeHost(Action a)
    {
        try
        {
            a();
        }
        catch (Exception ex)
        {
            _log.Write(EventLevels.Error, EventTypes.Error, new Dictionary<string, object?>
            {
                ["where"] = "recovery",
                ["error"] = ex.GetType().Name + ": " + ex.Message,
            });
        }
    }
}
