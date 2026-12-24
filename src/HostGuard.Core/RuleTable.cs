// Copyright (c) 2026 Puppy Stardew Server Contributors. MIT License.
using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Text.Json;

namespace HostGuard.Core;

/// <summary>Rule action types allowed in rules.json.</summary>
public static class RuleActionTypes
{
    public const string ConfirmMenu = "confirm_menu";
    public const string CloseMenu = "close_menu";
    public const string PressKey = "press_key";
    public const string SkipEvent = "skip_event";
    public const string AdvanceDialogue = "advance_dialogue";
    public const string Choose = "choose";
    public const string Warp = "warp";
    public const string Park = "park";
    public const string Wait = "wait";
    public const string Escalate = "escalate";
    public const string Notify = "notify";

    public static readonly IReadOnlyList<string> All = new[]
    {
        ConfirmMenu, CloseMenu, PressKey, SkipEvent, AdvanceDialogue, Choose, Warp, Park, Wait, Escalate, Notify,
    };
}

/// <summary>Fields a rule's <c>match</c> may use.</summary>
public static class RuleMatchFields
{
    public static readonly IReadOnlyList<string> All = new[]
    {
        "state", "menuType", "eventId", "festivalId", "location", "minigame", "dialogueUp",
    };
}

public sealed class RuleMatch
{
    public string? State { get; set; }
    public string? MenuType { get; set; }
    public string? EventId { get; set; }
    public string? FestivalId { get; set; }
    public string? Location { get; set; }
    public string? Minigame { get; set; }
    public bool? DialogueUp { get; set; }

    public int FieldCount =>
        (State != null ? 1 : 0) + (MenuType != null ? 1 : 0) + (EventId != null ? 1 : 0) + (FestivalId != null ? 1 : 0)
        + (Location != null ? 1 : 0) + (Minigame != null ? 1 : 0) + (DialogueUp != null ? 1 : 0);

    /// <summary>All given fields must equal (strings compared case-sensitively).</summary>
    public bool Matches(HostState baseState, GameSnapshot s)
    {
        return (State == null || State == baseState.Name())
            && (MenuType == null || string.Equals(MenuType, s.MenuType, StringComparison.Ordinal))
            && (EventId == null || string.Equals(EventId, s.EventId, StringComparison.Ordinal))
            && (FestivalId == null || string.Equals(FestivalId, s.FestivalId, StringComparison.Ordinal))
            && (Location == null || string.Equals(Location, s.Location, StringComparison.Ordinal))
            && (Minigame == null || string.Equals(Minigame, s.Minigame, StringComparison.Ordinal))
            && (DialogueUp == null || DialogueUp == s.DialogueUp);
    }
}

public sealed class RuleAction
{
    public string Type { get; set; } = "";
    public GameKey? Key { get; set; }
    public int? Index { get; set; }
    public string? TextContains { get; set; }
    public string? Location { get; set; }
    public int[]? Tile { get; set; }
    public int? Seconds { get; set; }
    public string? Message { get; set; }

    public static RuleAction Of(string type) => new RuleAction { Type = type };
}

public sealed class Rule
{
    public string Id { get; set; } = "";
    public RuleMatch Match { get; set; } = new RuleMatch();
    public RuleAction Action { get; set; } = new RuleAction();
    public string? Note { get; set; }
    public bool Enabled { get; set; } = true;

    /// <summary>Position in the file (0-based), used to break ties.</summary>
    public int FileIndex { get; set; }
}

public sealed class RuleLoadResult
{
    public bool Ok => Errors.Count == 0 && Table != null;
    public RuleTable? Table { get; set; }
    public List<string> Errors { get; } = new List<string>();
}

/// <summary>A validated, immutable rule table.</summary>
public sealed class RuleTable
{
    private readonly List<Rule> _ordered;

    public RuleTable(int version, IEnumerable<Rule> rules)
    {
        Version = version;
        Rules = rules.ToList();
        // More match fields first; same count keeps file order (OrderBy is stable).
        _ordered = Rules.OrderByDescending(r => r.Match.FieldCount).ThenBy(r => r.FileIndex).ToList();
    }

    public int Version { get; }
    public IReadOnlyList<Rule> Rules { get; }

    public static RuleTable Empty => new RuleTable(0, Array.Empty<Rule>());

    /// <summary>
    /// Best matching enabled rule, skipping rules whose action type is in <paramref name="disabledActions"/>
    /// (game APIs missing at startup).
    /// </summary>
    public Rule? FindMatch(HostState baseState, GameSnapshot snapshot, ICollection<string>? disabledActions = null)
    {
        foreach (var r in _ordered)
        {
            if (!r.Enabled)
            {
                continue;
            }
            if (disabledActions != null && disabledActions.Contains(r.Action.Type))
            {
                continue;
            }
            if (r.Match.Matches(baseState, snapshot))
            {
                return r;
            }
        }
        return null;
    }

    public static RuleLoadResult LoadFile(string path)
    {
        string text;
        try
        {
            text = File.ReadAllText(path);
        }
        catch (Exception ex)
        {
            var r = new RuleLoadResult();
            r.Errors.Add($"读不到规则文件：{ex.GetType().Name}: {ex.Message}");
            return r;
        }
        return Parse(text);
    }

    /// <summary>Parse and validate. Any error rejects the whole file.</summary>
    public static RuleLoadResult Parse(string json)
    {
        var result = new RuleLoadResult();
        JsonDocument doc;
        try
        {
            doc = JsonDocument.Parse(json, new JsonDocumentOptions { CommentHandling = JsonCommentHandling.Skip, AllowTrailingCommas = true });
        }
        catch (JsonException ex)
        {
            result.Errors.Add($"JSON 格式错误：{ex.Message}");
            return result;
        }

        using (doc)
        {
            try
            {
                return ParseRoot(doc.RootElement, result);
            }
            catch (InvalidOperationException)
            {
                // Same as in the rule loop: invalid UTF-16 text (lone surrogate) outside a rule,
                // e.g. in a top-level field name.
                result.Errors.Add("规则文件里有读不出来的文字（例如单独的 \\ud800 这种不成对的代理字符），请改掉");
                result.Table = null;
                return result;
            }
        }
    }

    private static RuleLoadResult ParseRoot(JsonElement root, RuleLoadResult result)
    {
        if (root.ValueKind != JsonValueKind.Object)
        {
            result.Errors.Add("最外层必须是对象 {\"version\":..., \"rules\":[...]}");
            return result;
        }

        int version = 0;
        if (!root.TryGetProperty("version", out var ver) || ver.ValueKind != JsonValueKind.Number || !ver.TryGetInt32(out version) || version < 1)
        {
            result.Errors.Add("version 必须是正整数");
        }
        foreach (var p in root.EnumerateObject())
        {
            if (p.Name != "version" && p.Name != "rules" && p.Name != "note")
            {
                result.Errors.Add($"不认识的顶层字段 \"{p.Name}\"");
            }
        }
        if (!root.TryGetProperty("rules", out var rulesEl) || rulesEl.ValueKind != JsonValueKind.Array)
        {
            result.Errors.Add("rules 必须是数组");
            return result;
        }

        var rules = new List<Rule>();
        var ids = new HashSet<string>(StringComparer.Ordinal);
        int index = 0;
        foreach (var el in rulesEl.EnumerateArray())
        {
            var path = $"rules[{index}]";
            Rule? rule;
            try
            {
                rule = ParseRule(el, path, index, result.Errors);
            }
            catch (InvalidOperationException)
            {
                // JsonElement.GetString (and JsonProperty.Name) throw this for text that is
                // not valid UTF-16, e.g. a lone surrogate escape like "\ud800".
                result.Errors.Add($"{path} 里有读不出来的文字（例如单独的 \\ud800 这种不成对的代理字符），请改掉");
                rule = null;
            }
            if (rule != null)
            {
                if (!ids.Add(rule.Id))
                {
                    result.Errors.Add($"{path}.id \"{rule.Id}\" 重复");
                }
                rules.Add(rule);
            }
            index++;
        }

        if (result.Errors.Count == 0)
        {
            result.Table = new RuleTable(version, rules);
        }
        return result;
    }

    private static Rule? ParseRule(JsonElement el, string path, int index, List<string> errors)
    {
        if (el.ValueKind != JsonValueKind.Object)
        {
            errors.Add($"{path} 必须是对象");
            return null;
        }
        int before = errors.Count;
        var rule = new Rule { FileIndex = index, Id = $"rule-{index}" };
        foreach (var p in el.EnumerateObject())
        {
            switch (p.Name)
            {
                case "id":
                    if (p.Value.ValueKind != JsonValueKind.String || string.IsNullOrWhiteSpace(p.Value.GetString()))
                    {
                        errors.Add($"{path}.id 必须是非空字符串");
                    }
                    else
                    {
                        rule.Id = p.Value.GetString()!;
                    }
                    break;
                case "note":
                    if (p.Value.ValueKind != JsonValueKind.String)
                    {
                        errors.Add($"{path}.note 必须是字符串");
                    }
                    else
                    {
                        rule.Note = p.Value.GetString();
                    }
                    break;
                case "enabled":
                    if (p.Value.ValueKind != JsonValueKind.True && p.Value.ValueKind != JsonValueKind.False)
                    {
                        errors.Add($"{path}.enabled 必须是 true 或 false");
                    }
                    else
                    {
                        rule.Enabled = p.Value.GetBoolean();
                    }
                    break;
                case "match":
                case "action":
                    break;
                default:
                    errors.Add($"{path} 有不认识的字段 \"{p.Name}\"");
                    break;
            }
        }

        if (!el.TryGetProperty("match", out var matchEl))
        {
            errors.Add($"{path}.match 缺失");
        }
        else
        {
            rule.Match = ParseMatch(matchEl, path + ".match", errors) ?? new RuleMatch();
        }

        if (!el.TryGetProperty("action", out var actionEl))
        {
            errors.Add($"{path}.action 缺失");
        }
        else
        {
            rule.Action = ParseAction(actionEl, path + ".action", errors) ?? new RuleAction();
        }

        return errors.Count == before ? rule : null;
    }

    private static RuleMatch? ParseMatch(JsonElement el, string path, List<string> errors)
    {
        if (el.ValueKind != JsonValueKind.Object)
        {
            errors.Add($"{path} 必须是对象");
            return null;
        }
        var m = new RuleMatch();
        foreach (var p in el.EnumerateObject())
        {
            if (p.Name == "dialogueUp")
            {
                if (p.Value.ValueKind != JsonValueKind.True && p.Value.ValueKind != JsonValueKind.False)
                {
                    errors.Add($"{path}.dialogueUp 必须是 true 或 false");
                }
                else
                {
                    m.DialogueUp = p.Value.GetBoolean();
                }
                continue;
            }
            if (!RuleMatchFields.All.Contains(p.Name))
            {
                errors.Add($"{path} 有不认识的字段 \"{p.Name}\"（可用：{string.Join(" ", RuleMatchFields.All)}）");
                continue;
            }
            if (p.Value.ValueKind != JsonValueKind.String || string.IsNullOrEmpty(p.Value.GetString()))
            {
                errors.Add($"{path}.{p.Name} 必须是非空字符串");
                continue;
            }
            var v = p.Value.GetString()!;
            switch (p.Name)
            {
                case "state":
                    if (!HostStates.TryParse(v, out _))
                    {
                        errors.Add($"{path}.state \"{v}\" 不是有效状态名");
                    }
                    m.State = v;
                    break;
                case "menuType": m.MenuType = v; break;
                case "eventId": m.EventId = v; break;
                case "festivalId": m.FestivalId = v; break;
                case "location": m.Location = v; break;
                case "minigame": m.Minigame = v; break;
            }
        }
        if (m.FieldCount == 0)
        {
            errors.Add($"{path} 至少要有一个字段");
        }
        return m;
    }

    private static RuleAction? ParseAction(JsonElement el, string path, List<string> errors)
    {
        if (el.ValueKind != JsonValueKind.Object)
        {
            errors.Add($"{path} 必须是对象");
            return null;
        }
        if (!el.TryGetProperty("type", out var typeEl) || typeEl.ValueKind != JsonValueKind.String)
        {
            errors.Add($"{path}.type 缺失或不是字符串");
            return null;
        }
        var type = typeEl.GetString()!;
        if (!RuleActionTypes.All.Contains(type))
        {
            errors.Add($"{path}.type \"{type}\" 不是已知动作（可用：{string.Join(" ", RuleActionTypes.All)}）");
            return null;
        }

        var a = new RuleAction { Type = type };
        var allowed = new HashSet<string> { "type" };
        switch (type)
        {
            case RuleActionTypes.PressKey:
                allowed.Add("key");
                if (!el.TryGetProperty("key", out var keyEl) || keyEl.ValueKind != JsonValueKind.String)
                {
                    errors.Add($"{path}.key 缺失（press_key 需要 key：Escape Enter Space Y N）");
                }
                else if (!Enum.TryParse<GameKey>(keyEl.GetString(), false, out var key) || !Enum.IsDefined(typeof(GameKey), key)
                         || keyEl.GetString() != key.ToString())
                {
                    errors.Add($"{path}.key \"{keyEl.GetString()}\" 不允许（只能是 Escape Enter Space Y N）");
                }
                else
                {
                    a.Key = key;
                }
                break;

            case RuleActionTypes.Choose:
                allowed.Add("index");
                allowed.Add("textContains");
                bool hasIndex = el.TryGetProperty("index", out var idxEl);
                bool hasText = el.TryGetProperty("textContains", out var txtEl);
                if (hasIndex == hasText)
                {
                    errors.Add($"{path} choose 需要 index 或 textContains（二选一）");
                }
                else if (hasIndex)
                {
                    if (idxEl.ValueKind != JsonValueKind.Number || !idxEl.TryGetInt32(out var idx) || idx < 0 || idx > 20)
                    {
                        errors.Add($"{path}.index 必须是 0 到 20 的整数");
                    }
                    else
                    {
                        a.Index = idx;
                    }
                }
                else
                {
                    if (txtEl.ValueKind != JsonValueKind.String || string.IsNullOrWhiteSpace(txtEl.GetString()))
                    {
                        errors.Add($"{path}.textContains 必须是非空字符串");
                    }
                    else
                    {
                        a.TextContains = txtEl.GetString();
                    }
                }
                break;

            case RuleActionTypes.Warp:
            case RuleActionTypes.Park:
                allowed.Add("location");
                allowed.Add("tile");
                if (el.TryGetProperty("location", out var locEl))
                {
                    if (locEl.ValueKind != JsonValueKind.String || string.IsNullOrWhiteSpace(locEl.GetString()))
                    {
                        errors.Add($"{path}.location 必须是非空字符串");
                    }
                    else
                    {
                        a.Location = locEl.GetString();
                    }
                }
                else if (type == RuleActionTypes.Warp)
                {
                    errors.Add($"{path}.location 缺失（warp 需要 location）");
                }
                if (!el.TryGetProperty("tile", out var tileEl))
                {
                    errors.Add($"{path}.tile 缺失（需要 [x, y]）");
                }
                else if (tileEl.ValueKind != JsonValueKind.Array || tileEl.GetArrayLength() != 2
                         || tileEl.EnumerateArray().Any(t => t.ValueKind != JsonValueKind.Number || !t.TryGetInt32(out var n) || n < 0 || n > 10000))
                {
                    errors.Add($"{path}.tile 必须是两个非负整数 [x, y]");
                }
                else
                {
                    a.Tile = tileEl.EnumerateArray().Select(t => t.GetInt32()).ToArray();
                }
                break;

            case RuleActionTypes.Wait:
                allowed.Add("seconds");
                if (!el.TryGetProperty("seconds", out var secEl) || secEl.ValueKind != JsonValueKind.Number
                    || !secEl.TryGetInt32(out var sec) || sec < 1 || sec > 3600)
                {
                    errors.Add($"{path}.seconds 缺失或不在 1 到 3600 之间");
                }
                else
                {
                    a.Seconds = sec;
                }
                break;

            case RuleActionTypes.Notify:
                allowed.Add("message");
                if (!el.TryGetProperty("message", out var msgEl) || msgEl.ValueKind != JsonValueKind.String
                    || string.IsNullOrWhiteSpace(msgEl.GetString()))
                {
                    errors.Add($"{path}.message 缺失（notify 需要 message）");
                }
                else if (msgEl.GetString()!.Length > 200)
                {
                    errors.Add($"{path}.message 太长（最多 200 个字符）");
                }
                else
                {
                    a.Message = msgEl.GetString();
                }
                break;
        }

        foreach (var p in el.EnumerateObject())
        {
            if (!allowed.Contains(p.Name))
            {
                errors.Add($"{path} 有 {type} 用不到的字段 \"{p.Name}\"");
            }
        }
        return a;
    }

    /// <summary>Short text of an action for logs (no dialogue text).</summary>
    public static string Describe(RuleAction a)
    {
        return a.Type switch
        {
            RuleActionTypes.PressKey => $"press_key:{a.Key}",
            RuleActionTypes.Choose => a.Index != null ? $"choose:index={a.Index}" : "choose:textContains",
            RuleActionTypes.Warp or RuleActionTypes.Park =>
                $"{a.Type}:{a.Location ?? "-"}:{(a.Tile != null ? string.Join(",", a.Tile.Select(t => t.ToString(CultureInfo.InvariantCulture))) : "-")}",
            RuleActionTypes.Wait => $"wait:{a.Seconds}",
            _ => a.Type,
        };
    }
}
