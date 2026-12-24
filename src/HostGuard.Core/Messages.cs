// Copyright (c) 2026 Puppy Stardew Server Contributors. MIT License.
using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Text.Json;

namespace HostGuard.Core;

/// <summary>
/// Player-facing chat text. Reads Mods/HostGuard/messages.json
/// (<c>{"zh":{"key":"文本 {0}"},"en":{...}}</c>); any missing key falls back to the built-in
/// text below (Chinese and English). Placeholders are <c>{0}</c>, <c>{1}</c>, ...
/// </summary>
public sealed class MessageCatalog
{
    private readonly Dictionary<string, Dictionary<string, string>> _file = new Dictionary<string, Dictionary<string, string>>(StringComparer.Ordinal);

    public MessageCatalog(string? language)
    {
        Language = NormalizeLanguage(language);
    }

    /// <summary>"zh" or "en".</summary>
    public string Language { get; }

    /// <summary>"en", "en-US" -> "en"; anything else (including empty) -> "zh".</summary>
    public static string NormalizeLanguage(string? language)
    {
        var l = (language ?? "").Trim().ToLowerInvariant();
        return l.StartsWith("en", StringComparison.Ordinal) ? "en" : "zh";
    }

    /// <summary>Config value, overridden by env HOSTGUARD_LANG when set (same rule as the mod's ModConfig).</summary>
    public static string ResolveLanguage(string? configValue)
    {
        var env = Environment.GetEnvironmentVariable("HOSTGUARD_LANG");
        return NormalizeLanguage(string.IsNullOrWhiteSpace(env) ? configValue : env);
    }

    /// <summary>Load messages.json. Returns null on success (or missing file), else a plain-Chinese error; built-ins stay usable.</summary>
    public string? LoadFile(string path)
    {
        if (!File.Exists(path))
        {
            return null;
        }
        try
        {
            return LoadJson(File.ReadAllText(path));
        }
        catch (Exception ex)
        {
            return $"读不到 messages.json：{ex.GetType().Name}: {ex.Message}";
        }
    }

    public string? LoadJson(string json)
    {
        _file.Clear();
        try
        {
            using var doc = JsonDocument.Parse(json, new JsonDocumentOptions { CommentHandling = JsonCommentHandling.Skip, AllowTrailingCommas = true });
            if (doc.RootElement.ValueKind != JsonValueKind.Object)
            {
                return "messages.json 最外层必须是对象，已改用内置文案";
            }
            var skipped = 0;
            foreach (var lang in doc.RootElement.EnumerateObject())
            {
                if (lang.Value.ValueKind != JsonValueKind.Object)
                {
                    skipped++;
                    continue;
                }
                var dict = new Dictionary<string, string>(StringComparer.Ordinal);
                foreach (var kv in lang.Value.EnumerateObject())
                {
                    if (kv.Value.ValueKind == JsonValueKind.String)
                    {
                        dict[kv.Name] = kv.Value.GetString()!;
                    }
                    else
                    {
                        skipped++;
                    }
                }
                _file[lang.Name] = dict;
            }
            return skipped > 0 ? $"messages.json 里有 {skipped} 项不是文字，已忽略" : null;
        }
        catch (JsonException ex)
        {
            _file.Clear();
            return $"messages.json 格式错误，已改用内置文案：{ex.Message}";
        }
    }

    /// <summary>True when the key exists in the file (current language) or in the built-in text.</summary>
    public bool Has(string key)
    {
        foreach (var _ in Candidates(key))
        {
            return true;
        }
        return false;
    }

    /// <summary>Text for key in the current language, formatted with args. Never throws.</summary>
    public string Get(string key, params object?[] args)
    {
        foreach (var template in Candidates(key))
        {
            try
            {
                return args.Length == 0 ? template : string.Format(CultureInfo.InvariantCulture, template, args);
            }
            catch (FormatException)
            {
                // try the next candidate (e.g. a bad placeholder in messages.json)
            }
        }
        return key;
    }

    private IEnumerable<string> Candidates(string key)
    {
        if (_file.TryGetValue(Language, out var f) && f.TryGetValue(key, out var a))
        {
            yield return a;
        }
        if (BuiltIn.TryGetValue(Language, out var b) && b.TryGetValue(key, out var bt))
        {
            yield return bt;
        }
        if (BuiltIn["en"].TryGetValue(key, out var e))
        {
            yield return e;
        }
    }

    /// <summary>Built-in text. src/HostGuard/messages.json has the same keys.</summary>
    public static readonly IReadOnlyDictionary<string, Dictionary<string, string>> BuiltIn = new Dictionary<string, Dictionary<string, string>>
    {
        ["zh"] = new Dictionary<string, string>(StringComparer.Ordinal)
        {
            ["help"] = "可用命令：{0}",
            ["unknown_command"] = "没有这个命令，输入 {0}help 查看可用命令。",
            ["restart_pending"] = "刚刚已经请求过重启，请稍候。",
            ["status"] = "房主状态：{0}。游戏日期：{1}。在线 {2} 人。",
            ["rate_limited"] = "{0}，命令发得太快了，请过一分钟再试。",
            ["unstick_started"] = "收到 {0} 的求助，房主开始自己恢复，请稍等。",
            ["unstick_cooldown"] = "刚刚已经恢复过一次，请 {0} 秒后再试。",
            ["unstick_not_needed"] = "房主现在没有卡住，不需要恢复。",
            ["unstick_disabled"] = "自动恢复已关闭，请联系管理员。",
            ["unstick_busy"] = "房主正在恢复中，请稍等。",
            ["event_disabled"] = "!event 命令已关闭。",
            ["event_not_festival"] = "现在不在节日里，不能用这个命令。",
            ["event_started"] = "{0} 让节日活动马上开始。",
            ["event_failed"] = "节日活动没能开始，请稍后再试。",
            ["restart_disabled"] = "服务器不允许重启，请联系管理员。",
            ["restart_vote_disabled"] = "重启投票已关闭，只有管理员可以重启。",
            ["restart_vote_progress"] = "{0} 同意重启服务器（{1}/{2}）。同意的人请输入 {3}。",
            ["restart_vote_already"] = "你已经投过票了（{0}/{1}）。",
            ["restart_vote_requested"] = "重启投票通过，已请求重启服务器。管理程序允许的话，服务器会重启，请做好准备。",
            ["restart_cooldown"] = "服务器刚因为聊天命令重启过，请 {0} 分钟后再投票。如果真的卡住了，请联系管理员。",
            ["whoami"] = "{0}，你的玩家 ID 是 {1}。服务器管理员把这个数字写进 Chat.Admins，你就能用管理员命令。",
            ["restart_admin"] = "管理员 {0} 已请求重启服务器。管理程序允许的话，服务器会重启，请做好准备。",
            ["sleep_disabled"] = "!sleep 命令已关闭。",
            ["sleep_status"] = "{0} 想睡觉了。已准备睡觉：{1}/{2} 人。",
            ["admin_denied"] = "只有管理员可以用这个命令。",
            ["admin_ip_blocked"] = "服务器开着 IP 直连，玩家 ID 可能被冒用，所以聊天里的管理员命令已停用。请用网页面板操作。",
            ["admin_usage"] = "管理员命令：{0}admin restart | safemode exit | policy festival attend或skip [分钟] | policy event play或skip_private_only [分钟] | policy reset | reload",
            ["safemode_exited"] = "已退出安全模式。",
            ["safemode_not_active"] = "现在不在安全模式。",
            ["policy_set"] = "策略已临时改为：节日 {0}，事件 {1}，{2} 分钟后恢复。",
            ["policy_reset"] = "临时策略已取消，恢复默认设置。",
            ["policy_bad"] = "策略参数不对，请看 {0}admin 的用法。",
            ["rules_reloaded"] = "规则表已重新加载（版本 {0}，共 {1} 条）。",
            ["rules_reload_failed"] = "规则表有错误，没有生效，还在用旧规则。详情看服务器日志。",
            ["notice_recovering"] = "房主好像卡住了，服务器正在尝试恢复，请稍候。",
            ["notice_escalated"] = "房主没能自己恢复，已经通知管理员。",
            ["notice_restart_requested"] = "房主无法恢复，已请求重启服务器，重启前会再提醒一次。",
            ["notice_restart_loop"] = "今天已经重启过一次，还是卡住了。自动重启已停止，等管理员处理。",
            ["notice_hold_timeout"] = "房主卡住后等了 {0} 分钟，没有人处理。自动操作重新开始，管理员会再收到通知。",
            ["notice_safe_mode"] = "服务器刚重启过，现在是安全模式：房主只睡觉，不参加节日。",
            ["notice_festival_skip"] = "今天的节日房主不参加（{0}）。",
            ["festival_skip_reason_policy"] = "管理员设置了不参加节日",
            ["festival_skip_reason_safe_mode"] = "安全模式",
            ["state_BOOT"] = "游戏启动中",
            ["state_TITLE"] = "在标题画面",
            ["state_LOADING"] = "正在加载存档",
            ["state_IDLE_PAUSED"] = "没人在线，已暂停",
            ["state_ACTIVE"] = "正常运行",
            ["state_WAIT_SLEEP"] = "在床上等大家睡觉",
            ["state_DAY_TRANSITION"] = "正在过夜结算",
            ["state_IN_MENU"] = "有菜单打开",
            ["state_IN_EVENT"] = "在过场剧情中",
            ["state_IN_FESTIVAL"] = "在节日里",
            ["state_IN_MINIGAME"] = "在小游戏里",
            ["state_STUCK"] = "卡住了",
            ["state_RECOVERING"] = "正在恢复",
            ["state_SAFE_MODE"] = "安全模式",
            ["season_spring"] = "春",
            ["season_summer"] = "夏",
            ["season_fall"] = "秋",
            ["season_winter"] = "冬",
            ["date_format"] = "第 {0} 年{1}季第 {2} 天 {3}",
            ["date_unknown"] = "未知",
        },
        ["en"] = new Dictionary<string, string>(StringComparer.Ordinal)
        {
            ["help"] = "Commands: {0}",
            ["unknown_command"] = "Unknown command. Type {0}help to see the commands.",
            ["restart_pending"] = "A restart was just requested, please wait.",
            ["status"] = "Host: {0}. Date: {1}. Players online: {2}.",
            ["rate_limited"] = "{0}, too many commands. Please wait a minute.",
            ["unstick_started"] = "{0} asked for help. The host is trying to recover, please wait.",
            ["unstick_cooldown"] = "The host just tried to recover. Try again in {0} seconds.",
            ["unstick_not_needed"] = "The host is not stuck right now.",
            ["unstick_disabled"] = "Automatic recovery is turned off. Please contact the admin.",
            ["unstick_busy"] = "The host is already recovering, please wait.",
            ["event_disabled"] = "The !event command is turned off.",
            ["event_not_festival"] = "This only works during a festival.",
            ["event_started"] = "{0} started the festival event.",
            ["event_failed"] = "Could not start the festival event. Try again later.",
            ["restart_disabled"] = "Restarting is not allowed. Please contact the admin.",
            ["restart_vote_disabled"] = "Restart voting is off. Only an admin can restart.",
            ["restart_vote_progress"] = "{0} voted to restart the server ({1}/{2}). Type {3} to agree.",
            ["restart_vote_already"] = "You already voted ({0}/{1}).",
            ["restart_vote_requested"] = "Restart vote passed and a restart was requested. The server restarts if the supervisor allows it, so get ready.",
            ["restart_cooldown"] = "The server was restarted from chat a short while ago. Vote again in {0} minutes, or contact the admin if it is really stuck.",
            ["whoami"] = "{0}, your player ID is {1}. The server admin can put this number in Chat.Admins to give you admin commands.",
            ["restart_admin"] = "Admin {0} requested a server restart. The server restarts if the supervisor allows it, so get ready.",
            ["sleep_disabled"] = "The !sleep command is turned off.",
            ["sleep_status"] = "{0} wants to sleep. Ready to sleep: {1}/{2}.",
            ["admin_denied"] = "Only admins can use this command.",
            ["admin_ip_blocked"] = "IP direct connections are on, so a player ID can be faked. Admin chat commands are turned off; please use the web panel.",
            ["admin_usage"] = "Admin commands: {0}admin restart | safemode exit | policy festival attend|skip [minutes] | policy event play|skip_private_only [minutes] | policy reset | reload",
            ["safemode_exited"] = "Safe mode is off.",
            ["safemode_not_active"] = "Safe mode is not on.",
            ["policy_set"] = "Policy changed for now: festivals {0}, events {1}, back to normal in {2} minutes.",
            ["policy_reset"] = "Temporary policy removed, back to the defaults.",
            ["policy_bad"] = "Wrong policy arguments. See {0}admin for usage.",
            ["rules_reloaded"] = "Rule table reloaded (version {0}, {1} rules).",
            ["rules_reload_failed"] = "The rule table has errors and was not used; the old rules stay. See the server log.",
            ["notice_recovering"] = "The host seems stuck. The server is trying to recover, please wait.",
            ["notice_escalated"] = "The host could not recover by itself. The admin has been told.",
            ["notice_restart_requested"] = "The host cannot recover. A server restart was requested; you will be warned again before it happens.",
            ["notice_restart_loop"] = "The server already restarted today and is stuck again. Automatic restarts are stopped until the admin checks.",
            ["notice_hold_timeout"] = "The host has been stuck for {0} minutes with no fix. Automatic actions start again and the admin will be told again.",
            ["notice_safe_mode"] = "The server just restarted and is in safe mode: the host only sleeps and skips festivals.",
            ["notice_festival_skip"] = "The host will not attend today's festival ({0}).",
            ["festival_skip_reason_policy"] = "the admin turned festivals off",
            ["festival_skip_reason_safe_mode"] = "safe mode",
            ["state_BOOT"] = "starting",
            ["state_TITLE"] = "at the title screen",
            ["state_LOADING"] = "loading the save",
            ["state_IDLE_PAUSED"] = "paused, nobody online",
            ["state_ACTIVE"] = "running normally",
            ["state_WAIT_SLEEP"] = "in bed, waiting for everyone to sleep",
            ["state_DAY_TRANSITION"] = "ending the day",
            ["state_IN_MENU"] = "a menu is open",
            ["state_IN_EVENT"] = "in a cutscene",
            ["state_IN_FESTIVAL"] = "at a festival",
            ["state_IN_MINIGAME"] = "in a minigame",
            ["state_STUCK"] = "stuck",
            ["state_RECOVERING"] = "recovering",
            ["state_SAFE_MODE"] = "safe mode",
            ["season_spring"] = "Spring",
            ["season_summer"] = "Summer",
            ["season_fall"] = "Fall",
            ["season_winter"] = "Winter",
            ["date_format"] = "Year {0}, {1} {2}, {3}",
            ["date_unknown"] = "unknown",
        },
    };
}
