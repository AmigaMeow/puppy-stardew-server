// Copyright (c) 2026 Puppy Stardew Server Contributors. MIT License.
using System;
using System.Collections.Generic;
using System.Linq;

namespace HostGuard.Core;

public enum AutopilotOutcomeKind
{
    /// <summary>Nothing to do (or not allowed to act now).</summary>
    None,

    /// <summary>One action was taken.</summary>
    Acted,

    /// <summary>
    /// A "wait" rule is holding the autopilot for this signature, or the game answered an input
    /// with <see cref="ActionResult.Waiting"/> (busy with something that ends by itself). Never
    /// counts as a retry.
    /// </summary>
    Waiting,

    /// <summary>A question is up and every option hits NeverChoose (or DefaultChoice=safe-list without a rule).</summary>
    NoSafeChoice,

    /// <summary>MaxRetriesPerSignature reached for the current signature: hand over to the recovery ladder.</summary>
    RetriesExhausted,

    /// <summary>A rule with action "escalate" matched.</summary>
    EscalateRequested,
}

public sealed class AutopilotOutcome
{
    public AutopilotOutcomeKind Kind { get; set; }
    public Rule? Rule { get; set; }
    public string? Action { get; set; }
    public ActionResult? Result { get; set; }

    public static readonly AutopilotOutcome None = new AutopilotOutcome { Kind = AutopilotOutcomeKind.None };
}

/// <summary>
/// Spec §7.6 rules R1–R6 plus rules.json actions. At most one input per call, with
/// Autopilot.InputIntervalMs between inputs and at most MaxRetriesPerSignature inputs per
/// progress signature. Every input is logged.
/// </summary>
public sealed class Autopilot
{
    private readonly CoreConfig _config;
    private readonly IGameApi _api;
    private readonly ActionRunner _runner;
    private readonly InputGate _gate;
    private readonly EventLog _log;
    private readonly Random _random;

    private string? _sig;
    private int _retries;
    private DateTime? _waitUntil;
    private bool _notified;
    private bool _noChoiceReported;
    private bool _exhaustedReported;
    private bool _gameWaitReported;
    private string? _dialogueHash;
    private DateTime _dialogueSince;

    public Autopilot(CoreConfig config, IGameApi api, ActionRunner runner, InputGate gate, EventLog log, Random random)
    {
        _config = config;
        _api = api;
        _runner = runner;
        _gate = gate;
        _log = log;
        _random = random;
    }

    /// <summary>Resolves a notify rule's message (a messages.json key, or literal text) and says it. Set by the engine.</summary>
    public Action<string>? Notify { get; set; }

    public int RetriesForCurrentSignature => _retries;

    /// <summary>
    /// Forget the retries used for the current signature, so the autopilot gets a fresh set of
    /// tries (used when a recovery episode that waited for an admin is given up).
    /// </summary>
    public void ResetRetries()
    {
        _retries = 0;
        _waitUntil = null;
        _notified = false;
        _noChoiceReported = false;
        _exhaustedReported = false;
        _gameWaitReported = false;
    }

    /// <summary>
    /// One autopilot step. <paramref name="festivalPolicy"/> is the effective policy (safe mode applied).
    /// </summary>
    public AutopilotOutcome Tick(GameSnapshot s, HostState baseState, string signature, DateTime now,
        RuleTable rules, ICollection<string> disabledActions, string festivalPolicy, string eventPolicy, bool safeMode)
    {
        TrackDialogue(s, now);
        if (signature != _sig)
        {
            _sig = signature;
            _retries = 0;
            _waitUntil = null;
            _notified = false;
            _noChoiceReported = false;
            _exhaustedReported = false;
            _gameWaitReported = false;
        }

        if (!_config.Autopilot.Enabled)
        {
            return AutopilotOutcome.None;
        }
        // Spec §7.4: no automatic input while paused with nobody online.
        if (baseState == HostState.BOOT || baseState == HostState.TITLE || baseState == HostState.LOADING
            || baseState == HostState.IDLE_PAUSED || (s.OnlineCount == 0 && s.IsPaused == true))
        {
            return AutopilotOutcome.None;
        }
        if (_waitUntil != null && now < _waitUntil.Value)
        {
            return new AutopilotOutcome { Kind = AutopilotOutcomeKind.Waiting };
        }
        if (_retries >= _config.Autopilot.MaxRetriesPerSignature)
        {
            if (_exhaustedReported)
            {
                return AutopilotOutcome.None;
            }
            _exhaustedReported = true;
            _log.Write(EventLevels.Warn, EventTypes.AutopilotAction, new Dictionary<string, object?>
            {
                ["result"] = "retries_exhausted",
                ["retries"] = _retries,
            });
            return new AutopilotOutcome { Kind = AutopilotOutcomeKind.RetriesExhausted };
        }
        if (!_gate.CanInput(now))
        {
            return AutopilotOutcome.None;
        }

        var rule = rules.FindMatch(baseState, s, disabledActions);

        // R3: a question is up. Only "choose" may answer it.
        if (s.HasQuestion)
        {
            int? idx = null;
            Rule? used = null;
            if (rule != null && rule.Action.Type == RuleActionTypes.Choose)
            {
                idx = ChoicePicker.Resolve(rule.Action, s.QuestionChoices!, _config.Policy.NeverChoose);
                used = idx != null ? rule : null;
            }
            idx ??= ChoicePicker.PickDefault(s.QuestionChoices!, _config.Policy, _random);
            if (idx == null)
            {
                if (!_noChoiceReported)
                {
                    _noChoiceReported = true;
                    _log.Write(EventLevels.Warn, EventTypes.AutopilotAction, new Dictionary<string, object?>
                    {
                        ["result"] = "no_safe_choice",
                        ["options"] = s.QuestionChoices!.Count,
                        ["defaultChoice"] = _config.Policy.DefaultChoice,
                    }, action: RuleActionTypes.Choose);
                }
                return new AutopilotOutcome { Kind = AutopilotOutcomeKind.NoSafeChoice };
            }
            var chooseAction = new RuleAction { Type = RuleActionTypes.Choose, Index = idx };
            return DoInput(chooseAction, s, now, used, used == null ? "R3" : null);
        }

        // Safe mode: the host only sleeps (spec §7.10).
        if (safeMode && baseState == HostState.ACTIVE && s.InBed != true)
        {
            return DoCall("warp_host_bed", () => _api.WarpHostToBed(), now, "safe_mode");
        }

        // R6: ready-checks. Sleep-type only while the host is in bed; while festivals are
        // skipped, only sleep-type checks are answered on a festival day.
        var ready = s.ReadyChecks?.FirstOrDefault(r => !r.HostReady && r.RequiredCount > 0
            && (r.IsSleep ? s.InBed == true : !(festivalPolicy == PolicyValues.Skip && s.IsFestivalDay == true)));
        if (ready != null)
        {
            var name = ready.Name;
            return DoCall("ready_host", () => _api.ReadyHost(name), now, "R6");
        }

        // R4/R5 by rules.json.
        if (rule != null)
        {
            var outcome = RunRule(rule, s, now);
            if (outcome != null)
            {
                return outcome;
            }
        }

        // R2: advance a plain dialogue after it has stayed DialogueAdvanceDelayMs.
        if (s.DialogueUp == true && (now - _dialogueSince).TotalMilliseconds >= _config.Autopilot.DialogueAdvanceDelayMs)
        {
            return DoInput(RuleAction.Of(RuleActionTypes.AdvanceDialogue), s, now, null, "R2");
        }

        // R5: skip only events known to be private, only when asked to.
        if (!string.IsNullOrEmpty(s.EventId) && s.IsFestivalEvent != true && s.InFestival != true
            && eventPolicy == PolicyValues.SkipPrivateOnly && _config.Autopilot.PrivateEventDetection && s.EventIsPrivate == true)
        {
            return DoInput(RuleAction.Of(RuleActionTypes.SkipEvent), s, now, null, "R5");
        }

        return AutopilotOutcome.None;
    }

    private AutopilotOutcome? RunRule(Rule rule, GameSnapshot s, DateTime now)
    {
        var a = rule.Action;
        switch (a.Type)
        {
            case RuleActionTypes.Wait:
                _waitUntil = now.AddSeconds(a.Seconds ?? 1);
                _log.Write(EventLevels.Info, EventTypes.RuleHit, new Dictionary<string, object?> { ["seconds"] = a.Seconds }, rule: rule.Id, action: RuleTable.Describe(a));
                return new AutopilotOutcome { Kind = AutopilotOutcomeKind.Waiting, Rule = rule };
            case RuleActionTypes.Escalate:
                _log.Write(EventLevels.Warn, EventTypes.RuleHit, null, rule: rule.Id, action: a.Type);
                return new AutopilotOutcome { Kind = AutopilotOutcomeKind.EscalateRequested, Rule = rule };
            case RuleActionTypes.Notify:
                if (_notified)
                {
                    return null;
                }
                _notified = true;
                _log.Write(EventLevels.Info, EventTypes.RuleHit, null, rule: rule.Id, action: a.Type);
                Notify?.Invoke(a.Message ?? "");
                return new AutopilotOutcome { Kind = AutopilotOutcomeKind.Acted, Rule = rule, Action = a.Type };
            case RuleActionTypes.Choose:
                return null; // no question up
            case RuleActionTypes.Park:
                if (a.Tile != null && s.TileX == a.Tile[0] && s.TileY == a.Tile[1] && (a.Location == null || a.Location == s.Location))
                {
                    return null; // already there
                }
                break;
            case RuleActionTypes.Warp:
                if (a.Tile != null && s.TileX == a.Tile[0] && s.TileY == a.Tile[1] && a.Location == s.Location)
                {
                    return null;
                }
                break;
        }
        return DoInput(a, s, now, rule, null);
    }

    private AutopilotOutcome DoInput(RuleAction a, GameSnapshot s, DateTime now, Rule? rule, string? builtIn)
    {
        var result = _runner.Run(a, s);
        _gate.Mark(now);
        if (result.Waiting)
        {
            return GameWaiting(RuleTable.Describe(a), result, rule, builtIn);
        }
        _retries++;
        var detail = new Dictionary<string, object?>
        {
            ["result"] = result.Ok ? "ok" : "fail",
            ["reason"] = result.Reason,
            ["retries"] = _retries,
        };
        if (builtIn != null)
        {
            detail["by"] = builtIn;
        }
        _log.Write(result.Ok ? EventLevels.Info : EventLevels.Warn,
            rule != null ? EventTypes.RuleHit : EventTypes.AutopilotAction,
            detail, rule: rule?.Id, action: RuleTable.Describe(a));
        return new AutopilotOutcome { Kind = AutopilotOutcomeKind.Acted, Rule = rule, Action = a.Type, Result = result };
    }

    private AutopilotOutcome DoCall(string action, Func<ActionResult> call, DateTime now, string by)
    {
        var result = ActionRunner.Safe(call);
        _gate.Mark(now);
        if (result.Waiting)
        {
            return GameWaiting(action, result, null, by);
        }
        _retries++;
        _log.Write(result.Ok ? EventLevels.Info : EventLevels.Warn, EventTypes.AutopilotAction, new Dictionary<string, object?>
        {
            ["result"] = result.Ok ? "ok" : "fail",
            ["reason"] = result.Reason,
            ["retries"] = _retries,
            ["by"] = by,
        }, action: action);
        return new AutopilotOutcome { Kind = AutopilotOutcomeKind.Acted, Action = action, Result = result };
    }

    /// <summary>
    /// The game said "busy, this ends by itself" (<see cref="ActionResult.Waiting"/>): no retry is
    /// used, and only the first such answer per signature is written to the event log (it can
    /// repeat every second for minutes, e.g. while farmhands are on their shipping screens).
    /// </summary>
    private AutopilotOutcome GameWaiting(string action, ActionResult result, Rule? rule, string? by)
    {
        if (!_gameWaitReported)
        {
            _gameWaitReported = true;
            var detail = new Dictionary<string, object?>
            {
                ["result"] = "waiting",
                ["reason"] = result.Reason,
                ["retries"] = _retries,
            };
            if (by != null)
            {
                detail["by"] = by;
            }
            _log.Write(EventLevels.Info, rule != null ? EventTypes.RuleHit : EventTypes.AutopilotAction, detail,
                rule: rule?.Id, action: action);
        }
        return new AutopilotOutcome { Kind = AutopilotOutcomeKind.Waiting, Rule = rule, Action = action, Result = result };
    }

    private void TrackDialogue(GameSnapshot s, DateTime now)
    {
        if (s.DialogueUp == true)
        {
            var h = s.DialogueHash ?? "";
            if (h != _dialogueHash)
            {
                _dialogueHash = h;
                _dialogueSince = now;
            }
        }
        else
        {
            _dialogueHash = null;
            _dialogueSince = now;
        }
    }
}
