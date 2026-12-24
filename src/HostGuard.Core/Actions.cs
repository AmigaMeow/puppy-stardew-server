// Copyright (c) 2026 Puppy Stardew Server Contributors. MIT License.
using System;
using System.Collections.Generic;

namespace HostGuard.Core;

/// <summary>Minimum gap between two automatic inputs (Autopilot.InputIntervalMs), shared by autopilot and recovery.</summary>
public sealed class InputGate
{
    private readonly AutopilotConfig _config;
    private DateTime? _last;

    public InputGate(AutopilotConfig config)
    {
        _config = config;
    }

    public bool CanInput(DateTime now) => _last == null || (now - _last.Value).TotalMilliseconds >= _config.InputIntervalMs;

    public void Mark(DateTime now) => _last = now;
}

/// <summary>Picks an answer option while honouring Policy.NeverChoose.</summary>
public static class ChoicePicker
{
    public static bool IsForbidden(string option, IEnumerable<string> neverChoose)
    {
        foreach (var word in neverChoose)
        {
            if (!string.IsNullOrEmpty(word) && option.IndexOf(word, StringComparison.OrdinalIgnoreCase) >= 0)
            {
                return true;
            }
        }
        return false;
    }

    /// <summary>Allowed option indexes, in display order.</summary>
    public static List<int> Allowed(IReadOnlyList<string> choices, IEnumerable<string> neverChoose)
    {
        var list = new List<int>();
        for (int i = 0; i < choices.Count; i++)
        {
            if (!IsForbidden(choices[i] ?? "", neverChoose))
            {
                list.Add(i);
            }
        }
        return list;
    }

    /// <summary>Default pick per Policy.DefaultChoice; null when nothing may be picked.</summary>
    public static int? PickDefault(IReadOnlyList<string> choices, PolicyConfig policy, Random random)
    {
        var allowed = Allowed(choices, policy.NeverChoose);
        if (allowed.Count == 0)
        {
            return null;
        }
        return policy.DefaultChoice switch
        {
            PolicyValues.Random => allowed[random.Next(allowed.Count)],
            PolicyValues.SafeList => null,
            _ => allowed[0],
        };
    }

    /// <summary>Resolve a rule's choose action to an index; null if it does not apply or hits NeverChoose.</summary>
    public static int? Resolve(RuleAction action, IReadOnlyList<string> choices, IEnumerable<string> neverChoose)
    {
        int? idx = null;
        if (action.Index != null)
        {
            idx = action.Index.Value < choices.Count ? action.Index : null;
        }
        else if (!string.IsNullOrEmpty(action.TextContains))
        {
            for (int i = 0; i < choices.Count; i++)
            {
                if ((choices[i] ?? "").IndexOf(action.TextContains, StringComparison.OrdinalIgnoreCase) >= 0)
                {
                    idx = i;
                    break;
                }
            }
        }
        if (idx == null || IsForbidden(choices[idx.Value] ?? "", neverChoose))
        {
            return null;
        }
        return idx;
    }
}

/// <summary>
/// Runs one input action against the game with the core's safety guards:
/// no confirm/advance/key press while a question is up (only "choose" answers questions),
/// never a NeverChoose option, never skip a festival event. Exceptions become failures.
/// </summary>
public sealed class ActionRunner
{
    private readonly IGameApi _api;
    private readonly PolicyConfig _policy;

    public ActionRunner(IGameApi api, PolicyConfig policy)
    {
        _api = api;
        _policy = policy;
    }

    /// <summary>Input actions: the ones that touch the game and count against the input gate.</summary>
    public static bool IsInput(string type) =>
        type == RuleActionTypes.ConfirmMenu || type == RuleActionTypes.CloseMenu || type == RuleActionTypes.PressKey
        || type == RuleActionTypes.SkipEvent || type == RuleActionTypes.AdvanceDialogue || type == RuleActionTypes.Choose
        || type == RuleActionTypes.Warp || type == RuleActionTypes.Park;

    public ActionResult Run(RuleAction a, GameSnapshot s)
    {
        if (s.HasQuestion && a.Type != RuleActionTypes.Choose
            && (a.Type == RuleActionTypes.ConfirmMenu || a.Type == RuleActionTypes.AdvanceDialogue || a.Type == RuleActionTypes.PressKey))
        {
            return ActionResult.Fail("question_up");
        }

        switch (a.Type)
        {
            case RuleActionTypes.ConfirmMenu:
                return Safe(() => _api.ConfirmMenu());
            case RuleActionTypes.CloseMenu:
                return Safe(() => _api.CloseMenu());
            case RuleActionTypes.PressKey:
                return a.Key == null ? ActionResult.Fail("bad_args") : Safe(() => _api.PressKey(a.Key.Value));
            case RuleActionTypes.SkipEvent:
                if (s.IsFestivalEvent == true || s.InFestival == true)
                {
                    return ActionResult.Fail("festival_event");
                }
                if (string.IsNullOrEmpty(s.EventId))
                {
                    return ActionResult.Fail("no_event");
                }
                return Safe(() => _api.SkipEvent());
            case RuleActionTypes.AdvanceDialogue:
                return Safe(() => _api.AdvanceDialogue());
            case RuleActionTypes.Choose:
                if (!s.HasQuestion)
                {
                    return ActionResult.Fail("no_question");
                }
                var idx = ChoicePicker.Resolve(a, s.QuestionChoices!, _policy.NeverChoose);
                return idx == null ? ActionResult.Fail("no_allowed_choice") : Safe(() => _api.Choose(idx.Value));
            case RuleActionTypes.Warp:
                if (a.Location == null || a.Tile == null || a.Tile.Length != 2)
                {
                    return ActionResult.Fail("bad_args");
                }
                return Safe(() => _api.Warp(a.Location, a.Tile[0], a.Tile[1]));
            case RuleActionTypes.Park:
                if (a.Tile == null || a.Tile.Length != 2)
                {
                    return ActionResult.Fail("bad_args");
                }
                return Safe(() => _api.Park(a.Location, a.Tile[0], a.Tile[1]));
            default:
                return ActionResult.Fail("not_input_action");
        }
    }

    /// <summary>Call the game; a thrown exception becomes a failure.</summary>
    public static ActionResult Safe(Func<ActionResult> call)
    {
        try
        {
            return call();
        }
        catch (Exception ex)
        {
            return ActionResult.Fail("exception:" + ex.GetType().Name);
        }
    }
}
