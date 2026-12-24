// Copyright (c) 2026 Puppy Stardew Server Contributors. MIT License.
using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Linq;

namespace HostGuard.Core;

/// <summary>
/// Ties HostGuard.Core together. The mod creates one engine after loading its config, calls
/// <see cref="Start"/> once, <see cref="Tick"/> once per second on the game thread, and the
/// On* hooks from SMAPI events (also on the game thread). The engine starts no threads or
/// timers and never throws out of a public method.
///
/// Per tick: read the snapshot, classify the state, run the recovery ladder or (when nothing
/// is stuck) the autopilot, handle run/commands/, then write the state file.
///
/// Switches: Monitor.Enabled (stuck detection, autopilot, recovery, fingerprints; the state is
/// still classified and the state file still written), Autopilot.Enabled, Recovery.Enabled,
/// Recovery.AllowRestart, SafeMode.Enabled, Chat.Enabled (chat commands and chat notices),
/// Ipc.Enabled (state file and commands).
///
/// Watchdog-only mode (spec §13 "兼容自检"): when the game layer's startup self-check finds that
/// essential game members are missing, it calls <see cref="SetWatchdogOnly"/>. The engine then
/// sends no automatic input at all (no autopilot, no recovery levels L0–L3): a stuck host goes
/// straight to L4 (tell the admin) and L5 (ask the Supervisor for a restart, under the usual
/// limits). Commands and chat commands that would drive the game are refused with
/// <c>watchdog_only</c>. The state file reports <c>watchdogOnly: true</c>.
/// </summary>
public sealed class HostGuardEngine : ILadderHost, IChatHost, ICommandExecutor
{
    /// <summary>Restart requests closer together than this are merged into the first one.</summary>
    public static readonly TimeSpan RestartDedupe = TimeSpan.FromSeconds(120);

    /// <summary>The same error is written to the event log at most once per this period.</summary>
    public static readonly TimeSpan ErrorThrottle = TimeSpan.FromSeconds(60);

    private readonly CoreConfig _config;
    private readonly IGameApi _api;
    private readonly CorePaths _paths;
    private readonly IClock _clock;
    private readonly ICoreLogger _logger;
    private readonly int? _pid;
    private readonly InputGate _gate;
    private readonly ActionRunner _runner;
    private readonly StateTracker _tracker;
    private readonly Autopilot _autopilot;
    private readonly RecoveryLadder _ladder;
    private readonly ChatCommands _chat;
    private readonly CommandProcessor _commands;
    private readonly Dictionary<string, DateTime> _errorTimes = new Dictionary<string, DateTime>(StringComparer.Ordinal);
    private readonly HashSet<string> _disabledActions = new HashSet<string>(StringComparer.Ordinal);

    private GameSnapshot? _snapshot;
    private GameSnapshot? _lastGood;
    private GameVersions _versions = new GameVersions();
    private List<string> _degraded = new List<string>();
    private bool _stuckHandled;
    private bool _stuckWithoutRecovery;

    // After a held episode is given up (hold_timeout), or ends because the situation changed
    // while a time-based stuck reason still holds, no new automatic episode starts for the same
    // stuck situation until this time; the autopilot runs instead (see Guard). The hold-off ends
    // early when the base state changes, or when the progress signature changes and the stuck
    // reason is not a time-based one (see HoldOffActive). After an episode that ended while
    // waiting at L4, or while waiting at L5 without the restart (restart_loop, already_requested,
    // restart_not_done), the screen signature is used instead of the progress signature (_holdOffScreenOnly), so players joining or leaving
    // and ready counts do not end it.
    private HostState? _holdOffState;
    private string? _holdOffSignature;
    private string? _holdOffScreen;
    private bool _holdOffScreenOnly;
    private DateTime? _holdOffUntil;

    // The autopilot gave up (retries exhausted, no safe answer, escalate rule) during the
    // hold-off. That outcome cannot start an episode then; it is kept here, the host is reported
    // STUCK, and when the hold-off runs out while the host is still in the same state the episode
    // starts at once (the admin is told again). Cleared with the hold-off.
    private string? _heldOffGiveUpReason;
    private RecoveryLevel? _heldOffGiveUpStart;
    private bool _stuckHeldOff;
    private bool _recoveryNoticeSent;

    // Last restart_requested per reason (recovery_l5, chat_vote, chat_admin): a request only
    // merges with an earlier one of the same reason (see RestartDedupe).
    private readonly Dictionary<string, DateTime> _lastRestartRequest = new Dictionary<string, DateTime>(StringComparer.Ordinal);

    // What the last L5 step did (OnRestartLevel), for force_level's result: "requested",
    // "pending" (merged into a request made less than RestartDedupe ago), "restart_loop",
    // "already_requested" (this game process asked already today; the restart never came),
    // "restart_not_allowed". Null = no L5 step ran.
    private string? _restartOutcome;

    // This game process wrote an L5 restart_requested (finding: one process must never ask twice
    // for the same, or an unknown, game day). Never cleared while the process runs.
    private bool _l5RequestedHere;
    private int? _l5RequestedDay;
    private string? _l5RequestedSave;

    // Game day + save (see RestartLoopKey) for which this game process already wrote the critical
    // restart_loop escalate and its chat notices. Later restart_loop L5 steps for the same day and
    // save only write an info autopilot_action (result restart_loop_repeat). Never cleared while the
    // process runs.
    private readonly HashSet<string> _restartLoopReported = new HashSet<string>(StringComparer.Ordinal);

    // Game day + save (see RestartLoopKey) for which this game process already said the L4
    // "escalated" chat notice while the L5 step would find a restart already asked for by this
    // process (already_requested). Later such escalates for the same day and save say nothing in
    // chat. Never cleared while the process runs.
    private readonly HashSet<string> _alreadyRequestedNoticed = new HashSet<string>(StringComparer.Ordinal);
    private bool _ipMismatchWarned;
    private GameDate? _endingDate;
    private bool _started;
    private bool _commandsReady;
    private bool _watchdogLogged;
    private readonly List<string> _watchdogMissing = new List<string>();

    public HostGuardEngine(CoreConfig config, IGameApi api, CorePaths paths, IClock? clock = null, ICoreLogger? logger = null,
        string? language = null, int? processId = null, int? randomSeed = null, bool? ipConnectionsEnabled = null,
        Func<bool?>? ipConnectionsLive = null)
    {
        IpConnectionsFromEnvironment = ipConnectionsEnabled ?? DeployEnvironment.IpConnectionsEnabled();
        _ipConnectionsLive = ipConnectionsLive;
        _config = config ?? new CoreConfig();
        ConfigWarnings = _config.Normalize();
        _api = api;
        _paths = paths;
        _clock = clock ?? SystemClock.Instance;
        _logger = logger ?? NullCoreLogger.Instance;
        _pid = processId;

        Log = new EventLog(paths.EventsFile, (long)_config.Log.MaxFileMB * 1024 * 1024, _config.Log.MaxFiles, _clock);
        Messages = new MessageCatalog(language);
        Policy = new PolicyState(_config.Policy);
        Fingerprints = new FingerprintStore(paths.FingerprintsFile);
        SafeMode = new SafeModeController(paths.SafeModeFile);
        _gate = new InputGate(_config.Autopilot);
        _runner = new ActionRunner(api, _config.Policy);
        _tracker = new StateTracker(_config.Thresholds);
        _autopilot = new Autopilot(_config, api, _runner, _gate, Log, randomSeed == null ? new Random() : new Random(randomSeed.Value));
        _autopilot.Notify = msg => Notice(NotifyText(msg));
        _ladder = new RecoveryLadder(_config, api, _runner, _gate, Log, this);
        _chat = new ChatCommands(_config.Chat, _config.Recovery, Messages, this);
        _commands = new CommandProcessor(paths, _config, _clock, Log, this);
        ReportedSince = _clock.UtcNow;
    }

    public CoreConfig Config => _config;

    private readonly Func<bool?>? _ipConnectionsLive;

    /// <summary>
    /// IP direct connections may be on. Players joining by IP are not checked by Steam, so
    /// admin-by-ID is not trustworthy then (Chat.AdminRequiresSteam). True when the environment
    /// (ALLOW_IP_CONNECTIONS; unset = on) says on, or when the game layer's live reading of the
    /// game option says on or cannot be read: the deploy script may have failed to change
    /// startup_preferences, so the environment alone is not proof that IP joining is off.
    /// </summary>
    public bool IpConnectionsEnabled => IpConnectionsFromEnvironment || IpConnectionsLive() != false;

    /// <summary>ALLOW_IP_CONNECTIONS as read at start (or the value a test passed in).</summary>
    public bool IpConnectionsFromEnvironment { get; }

    /// <summary>
    /// The game's own setting from the game layer: true/false, null = could not be read (counts
    /// as on). False when the game layer gave no reader (tests, or a build without the game).
    /// </summary>
    private bool? IpConnectionsLive()
    {
        if (_ipConnectionsLive == null)
        {
            return false;
        }
        try
        {
            return _ipConnectionsLive();
        }
        catch
        {
            return null;
        }
    }

    /// <summary>Random id of this engine; the mod builds one engine per game process (see SafeModeController.PendingInstance).</summary>
    public string InstanceId { get; } = Guid.NewGuid().ToString("N");
    public EventLog Log { get; }
    public MessageCatalog Messages { get; }
    public PolicyState Policy { get; }
    public FingerprintStore Fingerprints { get; }
    public SafeModeController SafeMode { get; }
    public RuleTable Rules { get; private set; } = RuleTable.Empty;

    /// <summary>True once a valid rules.json was loaded (state file versions.rules is null until then).</summary>
    public bool RulesLoaded { get; private set; }

    /// <summary>Plain-Chinese notes about config values that were fixed by Normalize().</summary>
    public IReadOnlyList<string> ConfigWarnings { get; }

    public long TickCount { get; private set; }
    public HostState ReportedState { get; private set; } = HostState.BOOT;
    public DateTime ReportedSince { get; private set; }
    public HostState BaseState => _tracker.BaseState;
    public GameSnapshot? LastSnapshot => _lastGood;
    public string? LastFingerprintId { get; private set; }
    public RecoveryEpisode? Recovery => _ladder.Current;
    public bool RecoveryActive => _ladder.Active;
    public bool SafeModeActive => SafeMode.Active;
    public double NoProgressSeconds => _tracker.NoProgressSeconds(_clock.UtcNow);
    public ChatCommands Chat => _chat;

    /// <summary>
    /// Festival policy the mod's festival code should follow now: "skip" while in safe mode
    /// (unless SafeMode.FestivalAttend), else the config value or a temporary override.
    /// </summary>
    public string EffectiveFestivalPolicy =>
        SafeMode.Active && !_config.SafeMode.FestivalAttend ? PolicyValues.Skip : Policy.FestivalPolicy;

    public string EffectiveEventPolicy => Policy.EventPolicy;

    /// <summary>
    /// Watchdog-only mode (see the class summary): set by the game layer's self-check through
    /// <see cref="SetWatchdogOnly"/>, never cleared while the game runs.
    /// </summary>
    public bool WatchdogOnly { get; private set; }

    /// <summary>Why watchdog-only mode is on ("missing_game_api", "self_check_failed", ...), or null.</summary>
    public string? WatchdogOnlyReason { get; private set; }

    /// <summary>
    /// Switch to watchdog-only mode. <paramref name="missing"/> names what the self-check could
    /// not find (for the log and the event). May be called before or after <see cref="Start"/>;
    /// the first call wins, later calls only add names. Stops a running recovery episode, since
    /// its lower levels would press keys.
    /// </summary>
    public void SetWatchdogOnly(string reason, IEnumerable<string>? missing = null)
    {
        Guarded("watchdog_only", () =>
        {
            foreach (var m in missing ?? Array.Empty<string>())
            {
                if (!string.IsNullOrWhiteSpace(m) && !_watchdogMissing.Contains(m))
                {
                    _watchdogMissing.Add(m);
                }
                if (!string.IsNullOrWhiteSpace(m) && !_degraded.Contains(m))
                {
                    _degraded.Add(m); // the state file's degraded list names them too
                }
            }
            if (WatchdogOnly)
            {
                return;
            }
            WatchdogOnly = true;
            WatchdogOnlyReason = string.IsNullOrWhiteSpace(reason) ? "unknown" : reason.Trim();
            if (_ladder.Active && _ladder.Current!.Level < RecoveryLevel.L4)
            {
                _ladder.Stop("watchdog_only", _clock.UtcNow);
            }
            else if (_ladder.Active && _ladder.Current!.Level == RecoveryLevel.L4 && !_ladder.Current.Forced)
            {
                _ladder.Current.L4HoldBeforeRestart = WatchdogL4Hold();
            }
            if (_started)
            {
                ReportWatchdogOnly();
            }
        });
    }

    private void ReportWatchdogOnly()
    {
        if (!WatchdogOnly || _watchdogLogged)
        {
            return;
        }
        _watchdogLogged = true;
        _logger.Error("兼容自检：缺少关键的游戏接口（" + (_watchdogMissing.Count > 0 ? string.Join(", ", _watchdogMissing) : WatchdogOnlyReason)
            + "），HostGuard 进入“仅看门狗模式”：自动驾驶和 L0–L3 恢复都不做，房主卡住时只通知管理员（L4）并请求重启（L5，限制照旧）。"
            + "第一批功能（自动加载存档、节日、婚礼、跳过剧情）按各自的开关照常运行。"
            + "游戏或 SMAPI 版本可能和 HostGuard 不配套，请检查 docker/versions.env。");
        Log.Write(EventLevels.Critical, EventTypes.Error, new Dictionary<string, object?>
        {
            ["where"] = "self_check",
            ["watchdogOnly"] = true,
            ["reason"] = WatchdogOnlyReason,
            ["missing"] = _watchdogMissing.ToList(),
        });
        // A dedicated event the Supervisor can notify on (the error event above stays for
        // existing readers). Written once per game process.
        Log.Write(EventLevels.Critical, EventTypes.WatchdogOnly, new Dictionary<string, object?>
        {
            ["reason"] = WatchdogOnlyReason,
            ["missing"] = _watchdogMissing.ToList(),
        });
    }

    // ------------------------------------------------------------------ life cycle

    /// <summary>Load rules, messages, fingerprints and safe-mode state; prepare run/commands/. Call once.</summary>
    public void Start()
    {
        if (_started)
        {
            return;
        }
        _started = true;
        foreach (var w in ConfigWarnings)
        {
            _logger.Warn("配置已修正：" + w);
        }
        if (_config.Chat.Enabled && (_config.Chat.Admins?.Length ?? 0) > 0 && IpConnectionsEnabled)
        {
            if (_config.Chat.AdminRequiresSteam)
            {
                _logger.Warn("IP 直连开着（ALLOW_IP_CONNECTIONS 或游戏里的设置），用 IP 加入的玩家不经过 Steam 核对身份，可以冒用管理员的玩家 ID。"
                    + "所以聊天里的 " + _config.Chat.Prefix + "admin 命令现在一律拒绝（Chat.AdminRequiresSteam=true）。"
                    + "管理员请用网页面板；或者关掉 IP 直连（ALLOW_IP_CONNECTIONS=false）；"
                    + "确实要在聊天里用管理员命令、并且接受被冒用的风险，才把 Chat.AdminRequiresSteam 改成 false。");
            }
            else
            {
                _logger.Warn("安全提醒：IP 直连开着（ALLOW_IP_CONNECTIONS 或游戏里的设置），Chat.AdminRequiresSteam=false。用 IP 加入的玩家不经过 Steam 核对身份，"
                    + "可以冒用 Chat.Admins 里的玩家 ID，用管理员命令（重启、退出安全模式、改策略、重新加载规则）。"
                    + "不需要聊天管理员命令时，请清空 Chat.Admins 或把 Chat.AdminRequiresSteam 改回 true。");
            }
        }
        Guarded("start_dirs", () => Directory.CreateDirectory(_paths.DataDir));
        Guarded("start_versions", () => _versions = _api.GetVersions() ?? new GameVersions());
        Guarded("start_degraded", () =>
        {
            _degraded = (_api.Degraded ?? Array.Empty<string>()).Where(d => !string.IsNullOrWhiteSpace(d))
                .Concat(_watchdogMissing).Distinct(StringComparer.Ordinal).ToList();
            _disabledActions.Clear();
            foreach (var d in _degraded.Where(d => RuleActionTypes.All.Contains(d)))
            {
                _disabledActions.Add(d);
            }
            if (_degraded.Count > 0)
            {
                _logger.Warn("缺少这些游戏接口，相关规则已停用：" + string.Join(", ", _degraded));
                Log.Write(EventLevels.Warn, EventTypes.Error, new Dictionary<string, object?>
                {
                    ["where"] = "self_check",
                    ["watchdogOnly"] = WatchdogOnly,
                    ["degraded"] = _degraded.ToList(),
                });
            }
        });
        Guarded("start_watchdog", ReportWatchdogOnly);
        Guarded("start_rules", () => LoadRules("start"));
        Guarded("start_messages", () =>
        {
            var err = Messages.LoadFile(_paths.MessagesPath);
            if (err != null)
            {
                _logger.Warn(err);
                WriteError("messages", err);
            }
        });
        Guarded("start_fingerprints", () =>
        {
            var err = Fingerprints.Load();
            if (err != null)
            {
                _logger.Warn(err);
                WriteError("fingerprints", err);
            }
        });
        Guarded("start_chat_restart", () => LastChatRestartUtc = LoadChatRestart());
        Guarded("start_safe_mode", () =>
        {
            var err = SafeMode.Load();
            if (err != null)
            {
                _logger.Warn(err);
                WriteError("safe_mode", err);
            }
            if (!_config.SafeMode.Enabled && (SafeMode.Active || SafeMode.PendingAfterRestart))
            {
                SafeMode.ClearPending();
                if (SafeMode.Exit())
                {
                    Log.Write(EventLevels.Info, EventTypes.SafeModeExit, new Dictionary<string, object?> { ["by"] = "config_disabled" });
                }
                SafeMode.Save();
            }
        });
        if (_config.Ipc.Enabled)
        {
            Guarded("start_commands", () =>
            {
                _commands.Init();
                _commandsReady = true;
            });
        }
        _logger.Info($"HostGuard.Core 已启动：规则 {Rules.Rules.Count} 条（版本 {Rules.Version}），指纹 {Fingerprints.Items.Count} 个，"
            + $"安全模式={(SafeMode.Active ? "开" : "关")}，监控={(_config.Monitor.Enabled ? "开" : "关")}");
    }

    /// <summary>Call once per second on the game thread.</summary>
    public void Tick()
    {
        if (!_started)
        {
            Start();
        }
        var now = _clock.UtcNow;
        TickCount++;
        Log.Tick = TickCount;

        GameSnapshot? snap = null;
        try
        {
            snap = _api.GetSnapshot();
        }
        catch (Exception ex)
        {
            ReportError("snapshot", ex);
        }
        _snapshot = snap;
        if (snap != null)
        {
            _lastGood = snap;
        }

        Guarded("tracker", () => _tracker.Update(snap, now));
        Guarded("policy", () =>
        {
            if (Policy.Expire(now))
            {
                _logger.Info("临时策略已到期，恢复配置里的设置");
            }
        });
        if (_config.Monitor.Enabled)
        {
            Guarded("guard", () => Guard(snap, now));
        }
        else
        {
            _stuckHeldOff = false;
            ClearHoldOff();
            if (_ladder.Active)
            {
                Guarded("guard_off", () => _ladder.Stop("monitor_disabled", now));
            }
        }
        Guarded("state", () => UpdateReportedState(now));

        if (_config.Ipc.Enabled)
        {
            if (!_commandsReady)
            {
                Guarded("commands_init", () =>
                {
                    _commands.Init();
                    _commandsReady = true;
                });
            }
            if (_commandsReady)
            {
                Guarded("commands", () => _commands.ProcessPending());
                Guarded("state_after_commands", () => UpdateReportedState(now));
            }
            Guarded("state_file", () => StateFile.Write(_paths.StateFile, BuildStateData(now)));
        }
    }

    /// <summary>
    /// SMAPI DayEnding (raised before the game sets up the next day and before Saving): remember
    /// which day is ending, for <see cref="OnSaved"/>'s isSeasonEnd.
    /// </summary>
    public void OnDayEnding()
    {
        Guarded("on_day_ending", () => _endingDate = FreshSnapshot()?.Date);
    }

    /// <summary>
    /// SMAPI Saved: writes the <c>saved</c> event the Supervisor uses for daily backups.
    ///
    /// isSeasonEnd: the end-of-night save is written after the game has already moved the date
    /// to the new morning (a save always loads into the start of a day, so after sleeping on
    /// spring 28 the saved date reads summer 1). Testing "day == 28" at Saved time therefore
    /// never matches the save that closes a season. Instead the date is taken at DayEnding
    /// (still the old day) and isSeasonEnd = "the day that just ended was day 28". A save with
    /// no DayEnding before it (e.g. save_now in the middle of a day) is never a season end.
    /// season/day/year in the event stay the saved (new) date, as before.
    /// </summary>
    public void OnSaved()
    {
        Guarded("on_saved", () =>
        {
            var s = FreshSnapshot();
            var d = s?.Date;
            var ended = _endingDate;
            _endingDate = null;
            Log.Write(EventLevels.Info, EventTypes.Saved, new Dictionary<string, object?>
            {
                ["saveName"] = s?.SaveName,
                ["season"] = d?.Season,
                ["day"] = d?.Day,
                ["year"] = d?.Year,
                ["isSeasonEnd"] = ended != null && ended.Day == 28,
            });
        });
    }

    /// <summary>SMAPI DayStarted.</summary>
    public void OnDayStarted()
    {
        Guarded("on_day_started", () =>
        {
            var s = FreshSnapshot();
            var d = s?.Date;
            Log.Write(EventLevels.Info, EventTypes.DayStarted, new Dictionary<string, object?>
            {
                ["saveName"] = s?.SaveName,
                ["season"] = d?.Season,
                ["day"] = d?.Day,
                ["year"] = d?.Year,
                ["dayNumber"] = d?.DayNumber,
                ["safeMode"] = SafeMode.Active,
            });
            _chat.ResetVotes();
            if (SafeMode.Active)
            {
                if (SafeMode.ShouldExit(d?.DayNumber))
                {
                    SafeMode.Exit();
                    Log.Write(EventLevels.Info, EventTypes.SafeModeExit, new Dictionary<string, object?> { ["by"] = "clean_day" });
                    _logger.Info("安全模式已结束：满一个游戏日没有卡住");
                }
                SafeMode.Save();
            }
            if (s?.IsFestivalDay == true && EffectiveFestivalPolicy == PolicyValues.Skip)
            {
                Notice(Messages.Get("notice_festival_skip",
                    Messages.Get(SafeMode.Active ? "festival_skip_reason_safe_mode" : "festival_skip_reason_policy")));
            }
        });
    }

    /// <summary>SMAPI SaveLoaded. Starts safe mode when the last run ended with an L5 restart.</summary>
    public void OnSaveLoaded()
    {
        Guarded("on_save_loaded", () =>
        {
            _endingDate = null;
            var s = FreshSnapshot();
            Log.Write(EventLevels.Info, EventTypes.SaveLoaded, new Dictionary<string, object?>
            {
                ["saveName"] = s?.SaveName,
                ["safeModePending"] = SafeMode.PendingAfterRestart,
                ["safeModePendingFromOtherProcess"] = SafeMode.PendingFromOtherProcess(InstanceId),
            });
            // Only a save loaded by a new game process: the L5 restart has really happened.
            // In the process that asked for the restart (e.g. the restart was refused or is
            // still waiting) the mark stays for the next process.
            if (SafeMode.PendingFromOtherProcess(InstanceId))
            {
                EnterSafeMode("after_l5_restart", s);
            }
            WarnIpConnectionsMismatch();
        });
    }

    /// <summary>
    /// ALLOW_IP_CONNECTIONS=false, but the game's own setting is on or unreadable (e.g.
    /// ip-connections.sh could not change startup_preferences): say so once in the SMAPI log.
    /// </summary>
    private void WarnIpConnectionsMismatch()
    {
        if (_ipMismatchWarned || IpConnectionsFromEnvironment)
        {
            return;
        }
        var live = IpConnectionsLive();
        if (live == false)
        {
            return;
        }
        _ipMismatchWarned = true;
        _logger.Warn(live == true
            ? "ALLOW_IP_CONNECTIONS=false，但游戏里的 IP 直连设置还是开着的（可能 startup_preferences 没改成功），玩家仍然可以用 IP 加入。"
                + "HostGuard 按“IP 直连开着”处理（Chat.AdminRequiresSteam）。请看容器日志里 [IP-Connections] 的提示。"
            : "ALLOW_IP_CONNECTIONS=false，但读不到游戏里的 IP 直连设置，HostGuard 按“IP 直连开着”处理（Chat.AdminRequiresSteam）。");
    }

    /// <summary>A chat line from a real player. Do not pass the host's own lines.</summary>
    public void OnChatMessage(long playerId, string playerName, string text)
    {
        Guarded("on_chat", () => _chat.Handle(new ChatLine(playerId, playerName ?? "", text ?? ""), _clock.UtcNow));
    }

    public void OnPlayerConnected(long playerId, string playerName)
    {
        Guarded("on_connect", () =>
        {
            if (SafeMode.Active && _config.Chat.Enabled)
            {
                Say(Messages.Get("notice_safe_mode"));
            }
        });
    }

    public void OnPlayerDisconnected(long playerId, string playerName)
    {
        Guarded("on_disconnect", () => _chat.OnPlayerLeft(playerId, playerName ?? ""));
    }

    /// <summary>
    /// For the mod's other features (festival_start, festival_end, autoload, ...). Unknown types
    /// are written as "error". Never put dialogue text or credentials in <paramref name="detail"/>.
    /// </summary>
    public void LogEvent(string level, string type, Dictionary<string, object?>? detail = null, string? action = null)
    {
        Guarded("log_event", () => Log.Write(level, type, detail, action: action));
    }

    // ------------------------------------------------------------------ core loop

    private void Guard(GameSnapshot? snap, DateTime now)
    {
        if (snap == null)
        {
            return;
        }
        var baseState = _tracker.BaseState;
        if (_ladder.Active)
        {
            _stuckHeldOff = false;
            if (baseState == HostState.IDLE_PAUSED)
            {
                _ladder.Stop("nobody_online", now); // the game is paused; nothing to recover
                return;
            }
            _ladder.Tick(snap, baseState, _tracker.ProgressChanged, now, Rules, _disabledActions);
            return;
        }

        var stuck = _tracker.StuckReason(now);
        bool heldOff = HoldOffActive(baseState, stuck, snap, now, out var dueReason, out var dueStart);
        if (stuck == null && dueReason != null)
        {
            // The hold-off ran out, the host is still in the same state, and the autopilot had
            // already given up during it: start the episode now (the admin is told again).
            _stuckHeldOff = false;
            BeginStuck(dueReason, snap, now, dueStart);
            return;
        }
        _stuckHeldOff = (stuck != null || _heldOffGiveUpReason != null) && heldOff;
        if (stuck != null && !heldOff)
        {
            if (!_stuckHandled)
            {
                BeginStuck(stuck, snap, now, null);
            }
            return; // no autopilot input while stuck
        }
        _stuckHandled = false;
        _stuckWithoutRecovery = false;

        if (WatchdogOnly)
        {
            return; // no automatic input at all; only stuck detection (above) and L4/L5
        }

        var outcome = _autopilot.Tick(snap, baseState, _tracker.ProgressSignature ?? "", now, Rules, _disabledActions,
            EffectiveFestivalPolicy, EffectiveEventPolicy, SafeMode.Active);
        var giveUp = GiveUpReason(outcome, now, out var forcedStart);
        if (giveUp == null)
        {
            return;
        }
        if (heldOff)
        {
            // A held episode for this situation was given up a short while ago: the autopilot may
            // try again, but its own "give up" does not start a new episode until the hold-off
            // ends. Remember it (the autopilot reports it only once), so the episode starts when
            // the hold-off ends and the admin is told again; until then the host shows as STUCK.
            if (_heldOffGiveUpReason == null)
            {
                _heldOffGiveUpReason = giveUp;
                _heldOffGiveUpStart = forcedStart;
            }
            _stuckHeldOff = true;
            return;
        }
        BeginStuck(giveUp, snap, now, forcedStart);
    }

    /// <summary>
    /// The stuck reason for an autopilot outcome that hands over to the recovery ladder, or null.
    /// <paramref name="forcedStart"/> is the level to start at (L4 for an escalate rule).
    /// </summary>
    private string? GiveUpReason(AutopilotOutcome outcome, DateTime now, out RecoveryLevel? forcedStart)
    {
        forcedStart = null;
        switch (outcome.Kind)
        {
            case AutopilotOutcomeKind.RetriesExhausted:
                if (_tracker.BaseState == HostState.ACTIVE && SafeMode.Active)
                {
                    // Safe mode's WarpHostToBed failed while the host is otherwise healthy/ACTIVE:
                    // do not escalate a healthy host to recovery / L5 restart.
                    Log.Write(EventLevels.Info, EventTypes.AutopilotAction, new Dictionary<string, object?>
                    {
                        ["result"] = "safe_mode_warp_deferred",
                        ["reason"] = "retries_exhausted",
                    });
                    return null;
                }
                if (_tracker.WaitingOnPlayersPace(now))
                {
                    // Day transition with players online: a farmhand may still be on their
                    // shipping screen. Only Thresholds.TransitionWithPlayersSeconds decides when
                    // that is stuck (StuckReason); the autopilot running out of tries does not.
                    Log.Write(EventLevels.Info, EventTypes.AutopilotAction, new Dictionary<string, object?>
                    {
                        ["result"] = "stuck_deferred",
                        ["reason"] = "retries_exhausted",
                        ["waitSeconds"] = _config.Thresholds.TransitionWithPlayersSeconds,
                    });
                    return null;
                }
                return "retries_exhausted";
            case AutopilotOutcomeKind.NoSafeChoice:
                // Same as above; no_safe_choice was already logged once by the autopilot.
                return _tracker.WaitingOnPlayersPace(now) ? null : "no_safe_choice";
            case AutopilotOutcomeKind.EscalateRequested:
                forcedStart = RecoveryLevel.L4;
                return "rule_escalate";
        }
        return null;
    }

    /// <summary>
    /// Whether the hold-off after a given-up held episode still applies. It ends (and is cleared)
    /// when its time is up (or the clock went back), when the base state is no longer the stuck
    /// one, or when the progress signature changed and the current stuck reason (if any) is not
    /// time-based: then the host moved on, and a new stuck there is a new situation. After an
    /// episode that ended while waiting at L4 (restarts not allowed, festival / day-transition
    /// cap, watchdog-only wait) or while waiting at L5 without the restart (restart_loop,
    /// already_requested, restart_not_done) only a screen change counts
    /// (<see cref="StateTracker.ScreenSignature"/>), not players joining or leaving or ready counts (<see cref="RecoveryEpisode.ScreenOnlyHold"/>): nothing automatic beyond
    /// the autopilot can help there, and a player who comes and goes must not start the escalate
    /// cycle again.
    ///
    /// When it ends, the autopilot gets a fresh set of tries: it may have used them up during the
    /// hold-off, and without new tries it would never give up again, so in a state with no
    /// no-progress threshold (WAIT_SLEEP, IN_FESTIVAL with nothing blocking) no new episode would
    /// ever start. When the autopilot had already given up during the hold-off and the hold-off
    /// ran out with the host still in the same state, <paramref name="dueReason"/> is that give-up
    /// (the caller starts the episode at once).
    /// </summary>
    private bool HoldOffActive(HostState baseState, string? stuckReason, GameSnapshot snap, DateTime now,
        out string? dueReason, out RecoveryLevel? dueStart)
    {
        dueReason = null;
        dueStart = null;
        if (_holdOffUntil == null)
        {
            return false;
        }
        bool timeUp = now >= _holdOffUntil.Value;
        bool moved = _holdOffScreenOnly
            ? _holdOffScreen != null && StateTracker.ScreenSignature(snap) != _holdOffScreen
            : _tracker.ProgressSignature != _holdOffSignature;
        if (timeUp || now < _holdOffUntil.Value - HoldOffLength() || baseState != _holdOffState
            || (moved && !StateTracker.IsTimeBasedReason(stuckReason)))
        {
            if (timeUp && baseState == _holdOffState)
            {
                dueReason = _heldOffGiveUpReason;
                dueStart = _heldOffGiveUpStart;
            }
            ClearHoldOff();
            _autopilot.ResetRetries();
            return false;
        }
        return true;
    }

    private void ClearHoldOff()
    {
        _holdOffState = null;
        _holdOffSignature = null;
        _holdOffScreen = null;
        _holdOffScreenOnly = false;
        _holdOffUntil = null;
        _heldOffGiveUpReason = null;
        _heldOffGiveUpStart = null;
    }

    /// <param name="screenOnly">End early on a screen change only, not on any progress-signature
    /// change (after an episode that waited at L4, or at L5 without the restart).</param>
    private void StartHoldOff(HostState state, bool screenOnly = false)
    {
        _holdOffState = state;
        _holdOffSignature = _tracker.ProgressSignature;
        _holdOffScreen = _lastGood == null ? null : StateTracker.ScreenSignature(_lastGood);
        _holdOffScreenOnly = screenOnly;
        _holdOffUntil = _clock.UtcNow + HoldOffLength();
    }

    /// <summary>Recovery.HoldMaxMinutes, or 30 minutes when that is 0 (no hold limit).</summary>
    private TimeSpan HoldOffLength() =>
        TimeSpan.FromMinutes(_config.Recovery.HoldMaxMinutes > 0 ? _config.Recovery.HoldMaxMinutes : 30);

    private void BeginStuck(string reason, GameSnapshot snap, DateTime now, RecoveryLevel? forcedStart)
    {
        _stuckHandled = true;
        var baseState = _tracker.BaseState;
        var key = FingerprintKey.From(baseState, snap);
        var ruleHit = Rules.FindMatch(baseState, snap, _disabledActions)?.Id;
        var hit = Fingerprints.Record(key, now, _config.Recovery.RepeatFingerprintThreshold, _versions.Game, _versions.HostGuard, ruleHit);
        Guarded("fingerprints_save", () => Fingerprints.Save());
        LastFingerprintId = hit.Item.Id;
        var fpDetail = new Dictionary<string, object?>
        {
            ["reason"] = reason,
            ["state"] = baseState.Name(),
            ["menuType"] = snap.MenuType,
            ["eventId"] = snap.EventId,
            ["festivalId"] = snap.FestivalId,
            ["location"] = snap.Location,
            ["hitsLast24h"] = hit.HitsLast24h,
            ["count"] = hit.Item.Count,
            ["ruleHit"] = ruleHit,
        };
        if (hit.IsNew)
        {
            Log.Write(EventLevels.Info, EventTypes.FingerprintNew, fpDetail, fingerprintId: hit.Item.Id);
        }
        if (hit.Repeated)
        {
            var d = new Dictionary<string, object?>(fpDetail)
            {
                ["threshold"] = _config.Recovery.RepeatFingerprintThreshold,
                ["levelRaise"] = hit.LevelRaise,
            };
            Log.Write(EventLevels.Warn, EventTypes.FingerprintRepeated, d, fingerprintId: hit.Item.Id);
        }
        if (SafeMode.Active)
        {
            SafeMode.OnStuck(snap.Date?.DayNumber);
            Guarded("safe_mode_save", () => SafeMode.Save());
        }

        if (!_config.Recovery.Enabled)
        {
            _stuckWithoutRecovery = true;
            Log.Write(EventLevels.Error, EventTypes.Escalate, new Dictionary<string, object?>
            {
                ["reason"] = "recovery_disabled",
                ["stuckReason"] = reason,
                ["stuckState"] = baseState.Name(),
            }, fingerprintId: hit.Item.Id);
            Notice(Messages.Get("notice_escalated"));
            return;
        }

        var start = forcedStart ?? (RecoveryLevel)Math.Min(3, Math.Max(0, hit.LevelRaise));
        if (WatchdogOnly && start < RecoveryLevel.L4)
        {
            // Watchdog-only: no L0–L3 (they press keys or warp). L4 tells the admin; the ladder
            // waits there Recovery.WatchdogL4HoldMinutes (so the admin can step in) and then goes
            // on to L5 where a restart is allowed (not in a festival, not during a day transition
            // with players online).
            start = RecoveryLevel.L4;
        }
        _recoveryNoticeSent = false;
        _ladder.Start(start, _ladder.ConfigMax, reason, null, hit.Item.Id, baseState, snap, now, Rules, _disabledActions,
            l4HoldBeforeRestart: WatchdogOnly ? WatchdogL4Hold() : TimeSpan.Zero);
        if (_ladder.Active && !_recoveryNoticeSent && start < RecoveryLevel.L4)
        {
            _recoveryNoticeSent = true;
            Notice(Messages.Get("notice_recovering"));
        }
    }

    /// <summary>Recovery.WatchdogL4HoldMinutes as a time span (zero = go on to L5 at once).</summary>
    private TimeSpan WatchdogL4Hold() => TimeSpan.FromMinutes(Math.Max(0, _config.Recovery.WatchdogL4HoldMinutes));

    private void UpdateReportedState(DateTime now)
    {
        HostState next;
        var b = _tracker.BaseState;
        if (_ladder.Active)
        {
            next = _ladder.Current!.Level == RecoveryLevel.L0 ? HostState.STUCK : HostState.RECOVERING;
        }
        else if (_stuckWithoutRecovery || _stuckHeldOff)
        {
            next = HostState.STUCK;
        }
        else if (SafeMode.Active && _config.Monitor.Enabled && b != HostState.BOOT && b != HostState.TITLE && b != HostState.LOADING)
        {
            next = HostState.SAFE_MODE;
        }
        else
        {
            next = b;
        }
        Log.CurrentState = next.Name();
        if (next != ReportedState)
        {
            var from = ReportedState;
            ReportedState = next;
            ReportedSince = now;
            Log.Write(EventLevels.Info, EventTypes.StateChange, new Dictionary<string, object?>
            {
                ["baseState"] = b.Name(),
                ["noProgressSeconds"] = (int)_tracker.NoProgressSeconds(now),
            }, from: from.Name(), to: next.Name(), fingerprintId: _ladder.Current?.FingerprintId);
        }
    }

    private StateFileData BuildStateData(DateTime now) => new StateFileData
    {
        Tick = TickCount,
        WallClockUtc = now,
        Pid = _pid,
        State = ReportedState,
        Since = ReportedSince,
        Snapshot = _snapshot,
        NoProgressSeconds = (int)_tracker.NoProgressSeconds(now),
        LastFingerprintId = LastFingerprintId,
        Recovery = _ladder.Current,
        SafeMode = SafeMode.Active,
        FestivalPolicy = Policy.FestivalPolicy,
        EventPolicy = Policy.EventPolicy,
        OverrideExpiresUtc = Policy.OverrideExpiresUtc,
        Versions = _versions,
        RulesVersion = RulesLoaded ? Rules.Version : (int?)null,
        Degraded = _degraded,
        WatchdogOnly = WatchdogOnly,
        TestMode = _config.TestMode,
    };

    private void EnterSafeMode(string reason, GameSnapshot? s)
    {
        if (!_config.SafeMode.Enabled)
        {
            SafeMode.ClearPending();
            SafeMode.Save();
            return;
        }
        if (SafeMode.Enter(_clock.UtcNow, s?.Date?.DayNumber, reason))
        {
            Log.Write(EventLevels.Warn, EventTypes.SafeModeEnter, new Dictionary<string, object?>
            {
                ["reason"] = reason,
                ["festivalAttend"] = _config.SafeMode.FestivalAttend,
            });
            _logger.Warn("进入安全模式：房主只睡觉，" + (_config.SafeMode.FestivalAttend ? "仍参加节日" : "不参加节日"));
            Notice(Messages.Get("notice_safe_mode"));
        }
        SafeMode.Save();
    }

    /// <summary>
    /// Write restart_requested. False when restarts are not allowed, or when a request with the
    /// same reason was written less than <see cref="RestartDedupe"/> ago (merged into that one).
    /// Requests with other reasons are not merged: an admin's restart is not swallowed by a vote.
    /// The Supervisor may still refuse a request; HostGuard does not hear about that. A chat
    /// request starts Chat.RestartCooldownMinutes here, at the request.
    /// </summary>
    private bool RequestRestartInternal(string reason, string requestedBy, string? fingerprintId)
    {
        if (!_config.Recovery.AllowRestart)
        {
            return false;
        }
        var now = _clock.UtcNow;
        if (_lastRestartRequest.TryGetValue(reason, out var last) && now - last < RestartDedupe && now >= last)
        {
            return false;
        }
        _lastRestartRequest[reason] = now;
        if (reason.StartsWith("chat", StringComparison.Ordinal))
        {
            LastChatRestartUtc = now;
            Guarded("chat_restart_save", () => CoreJson.WriteAtomic(_paths.ChatRestartFile, CoreJson.Build(w =>
            {
                w.WriteStartObject();
                w.WriteString("lastChatRestartUtc", CoreJson.Iso(now));
                w.WriteString("reason", reason);
                w.WriteEndObject();
            }, indented: true)));
        }
        Log.Write(EventLevels.Warn, EventTypes.RestartRequested, new Dictionary<string, object?>
        {
            ["reason"] = reason,
            ["requestedBy"] = requestedBy,
            ["saveName"] = _lastGood?.SaveName,
            ["dayNumber"] = _lastGood?.Date?.DayNumber,
        }, fingerprintId: fingerprintId);
        _logger.Warn($"已请求 Supervisor 重启游戏：原因 {reason}，发起者 {requestedBy}");
        return true;
    }

    // ------------------------------------------------------------------ ILadderHost

    void ILadderHost.OnEscalate(RecoveryEpisode episode, GameSnapshot snapshot)
    {
        var now = _clock.UtcNow;
        // Will the L5 step refuse (or not ask again)? Then no restart follows this L4, whatever
        // the watchdog-only wait says, and restartAfterMinutes must not promise one.
        var refusal = episode.MaxLevel >= RecoveryLevel.L5 ? L5Refusal(episode, snapshot, now) : null;
        bool restartAfterHold = episode.MaxLevel >= RecoveryLevel.L5 && episode.L4HoldBeforeRestart > TimeSpan.Zero && refusal == null;
        // restart_loop already reported for this game day and save by this process: the admin and
        // the players were told; do not repeat the chat notice every cycle. The same for
        // already_requested (this process asked for a restart that never came): the chat notice
        // is said once per game day and save; the escalate event is still written every time.
        var noticeKey = RestartLoopKey(snapshot.Date?.DayNumber, snapshot.SaveName);
        bool loopReported = (refusal == "restart_loop" && _restartLoopReported.Contains(noticeKey))
            || (refusal == "already_requested" && !_alreadyRequestedNoticed.Add(noticeKey));
        Log.Write(EventLevels.Error, EventTypes.Escalate, new Dictionary<string, object?>
        {
            ["level"] = "L4",
            ["reason"] = episode.Reason,
            ["requestedBy"] = episode.RequestedBy,
            ["stuckState"] = episode.StuckState.Name(),
            ["menuType"] = snapshot.MenuType,
            ["eventId"] = snapshot.EventId,
            ["festivalId"] = snapshot.FestivalId,
            ["location"] = snapshot.Location,
            ["restartAllowed"] = episode.MaxLevel >= RecoveryLevel.L5,
            ["noRestartReason"] = episode.NoRestartReason,
            ["restartRefusal"] = refusal,
            ["restartAfterMinutes"] = restartAfterHold ? Math.Round(episode.L4HoldBeforeRestart.TotalMinutes, 1) : (double?)null,
        }, fingerprintId: episode.FingerprintId);
        if (restartAfterHold)
        {
            _logger.Warn($"房主没能自己恢复（L4），已通知管理员。仅看门狗模式：{episode.L4HoldBeforeRestart.TotalMinutes:0.#} 分钟内房主状态和画面没变"
                + "（玩家进出不算），就请求重启（Recovery.WatchdogL4HoldMinutes）");
        }
        else if (refusal == "restart_loop")
        {
            _logger.Warn("房主没能自己恢复（L4），已通知管理员。同一个游戏日已经重启过一次，这次不会再请求重启，等管理员处理");
        }
        else if (refusal != null)
        {
            _logger.Warn("房主没能自己恢复（L4），已通知管理员。这个游戏进程已经请求过重启，不会再请求，等 Supervisor 或管理员处理");
        }
        else
        {
            _logger.Warn("房主没能自己恢复（L4），已通知管理员");
        }
        _recoveryNoticeSent = true;
        if (!loopReported)
        {
            Notice(Messages.Get("notice_escalated"));
        }
    }

    /// <summary>
    /// Why the L5 step would not write a new restart_requested for this episode now (same checks
    /// as <see cref="ILadderHost.OnRestartLevel"/>), or null when it would ask: "restart_not_allowed",
    /// "already_requested_in_episode", "restart_loop", "already_requested" (this game process asked
    /// already, or a request is still pending). A prediction at L4: the game day may change before L5.
    /// </summary>
    private string? L5Refusal(RecoveryEpisode episode, GameSnapshot snapshot, DateTime now)
    {
        var day = snapshot.Date?.DayNumber;
        if (!_config.Recovery.AllowRestart)
        {
            return "restart_not_allowed";
        }
        if (episode.RestartStepDone)
        {
            return "already_requested_in_episode";
        }
        if (SafeMode.IsSameDayLoop(day, snapshot.SaveName, now, InstanceId))
        {
            return "restart_loop";
        }
        if (SafeMode.HasSameDayL5From(day, snapshot.SaveName, now, InstanceId) || L5AlreadyRequestedHere(day, snapshot.SaveName))
        {
            return "already_requested";
        }
        return null;
    }

    private static string RestartLoopKey(int? day, string? saveName) =>
        (saveName ?? "~") + "|" + (day?.ToString(CultureInfo.InvariantCulture) ?? "~");

    void ILadderHost.OnRestartLevel(RecoveryEpisode episode, GameSnapshot snapshot)
    {
        _recoveryNoticeSent = true;
        var now = _clock.UtcNow;
        var day = snapshot.Date?.DayNumber;
        if (!_config.Recovery.AllowRestart)
        {
            _restartOutcome = "restart_not_allowed";
            return;
        }
        if (SafeMode.IsSameDayLoop(day, snapshot.SaveName, now, InstanceId))
        {
            // Spec §7.10: a second L5 on the same game day (after a restart that really
            // happened: the earlier L5 was written by another game process) stops automatic restarts.
            _restartOutcome = "restart_loop";
            if (!_restartLoopReported.Add(RestartLoopKey(day, snapshot.SaveName)))
            {
                // Already reported (critical escalate, chat notice) for this game day and save by
                // this process: the admin knows. Do not send it again every cycle.
                Log.Write(EventLevels.Info, EventTypes.AutopilotAction, new Dictionary<string, object?>
                {
                    ["result"] = "restart_loop_repeat",
                    ["level"] = "L5",
                    ["stuckState"] = episode.StuckState.Name(),
                    ["dayNumber"] = day,
                }, action: "recovery_level", fingerprintId: episode.FingerprintId);
                _logger.Info("同一个游戏日又需要重启，自动重启已经停止，管理员已经收到过通知，这次不再重复通知");
                return;
            }
            Log.Write(EventLevels.Critical, EventTypes.Escalate, new Dictionary<string, object?>
            {
                ["level"] = "L5",
                ["reason"] = "restart_loop",
                ["stuckState"] = episode.StuckState.Name(),
                ["dayNumber"] = day,
            }, fingerprintId: episode.FingerprintId);
            _logger.Error("同一个游戏日第二次需要重启，已停止自动重启，等管理员处理");
            Notice(Messages.Get("notice_restart_loop"));
            return;
        }
        if (SafeMode.HasSameDayL5From(day, snapshot.SaveName, now, InstanceId) || L5AlreadyRequestedHere(day, snapshot.SaveName))
        {
            // This game process already asked for a restart today and is still running, so that
            // restart never happened (the Supervisor refused it, or is still about to do it). That
            // is not a restart loop. Asking again would count as a second L5 of the day at the
            // Supervisor (HALTED, l5_repeat), so do not: the episode waits at L5, and
            // Recovery.RestartWaitMaxMinutes (or a shorter HoldMaxMinutes) tells the admin if nothing happens.
            _restartOutcome = _lastRestartRequest.TryGetValue("recovery_l5", out var last) && now - last < RestartDedupe && now >= last
                ? "pending" : "already_requested";
            episode.RestartPending = _restartOutcome == "pending";
            episode.RestartAsked = true;
            Log.Write(EventLevels.Warn, EventTypes.AutopilotAction, new Dictionary<string, object?>
            {
                ["result"] = "restart_already_requested",
                ["level"] = "L5",
                ["dayNumber"] = day,
            }, action: "recovery_level", fingerprintId: episode.FingerprintId);
            _logger.Warn("这个游戏进程今天已经请求过一次重启，重启没有发生；不再重复请求，等 Supervisor 或管理员处理");
            return;
        }
        SafeMode.RecordL5(now, day, snapshot.SaveName, _config.SafeMode.Enabled, InstanceId, _pid, ProcessStartUtc());
        Guarded("safe_mode_save", () => SafeMode.Save());
        _l5RequestedHere = true;
        _l5RequestedDay = day;
        _l5RequestedSave = snapshot.SaveName;
        episode.RestartAsked = true;
        if (RequestRestartInternal("recovery_l5", episode.RequestedBy ?? "hostguard", episode.FingerprintId))
        {
            _restartOutcome = "requested";
            Notice(Messages.Get("notice_restart_requested"));
        }
        else
        {
            _restartOutcome = "pending";
        }
        episode.RestartPending = true;
    }

    /// <summary>
    /// This game process already asked for an L5 restart that never happened (it is still
    /// running), for this game day, or when either game day is unknown. The date check in
    /// safe-mode.json cannot tell when the date could not be read, and a second request would
    /// make the Supervisor count a second L5 for the same (unknown) day and go HALTED (l5_repeat).
    /// A request on a known earlier day of a known save does not block a known later day.
    /// </summary>
    private bool L5AlreadyRequestedHere(int? day, string? saveName)
    {
        if (!_l5RequestedHere)
        {
            return false;
        }
        bool knownOtherDay = day != null && _l5RequestedDay != null && saveName != null && _l5RequestedSave != null
            && (day != _l5RequestedDay || !string.Equals(saveName, _l5RequestedSave, StringComparison.Ordinal));
        return !knownOtherDay;
    }

    void ILadderHost.OnNotify(string message) => Notice(NotifyText(message));

    void ILadderHost.OnHoldTimeout(RecoveryEpisode episode, GameSnapshot snapshot, int minutes, string outcome)
    {
        // Level L4 for an L4 hold, so the Supervisor sends stuck_detected again (with reason
        // hold_timeout); an L5 hold (restart asked for but it never came, or refused by HostGuard
        // itself) says L5. Both the Recovery.HoldMaxMinutes and the Recovery.RestartWaitMaxMinutes
        // limits use reason hold_timeout (the Supervisor already notifies on it); detail.outcome
        // tells them apart ("hold_timeout", "restart_not_done", "restart_refused").
        Log.Write(EventLevels.Error, EventTypes.Escalate, new Dictionary<string, object?>
        {
            ["level"] = episode.Level.ToString(),
            ["reason"] = "hold_timeout",
            ["outcome"] = outcome,
            ["stuckReason"] = episode.Reason,
            ["stuckState"] = episode.StuckState.Name(),
            ["holdMinutes"] = minutes,
            ["noRestartReason"] = episode.NoRestartReason,
            ["menuType"] = snapshot.MenuType,
            ["eventId"] = snapshot.EventId,
            ["festivalId"] = snapshot.FestivalId,
            ["location"] = snapshot.Location,
        }, fingerprintId: episode.FingerprintId);
        var holdOff = (int)HoldOffLength().TotalMinutes;
        if (outcome == "restart_not_done")
        {
            _logger.Warn($"已经请求重启 {minutes} 分钟了，重启没有发生（Supervisor 可能拒绝了、处于 HALTED 或关了自动重启）。"
                + "这个游戏进程不会再请求重启。先结束这次恢复，自动操作重新开始；"
                + $"同样的卡住状态 {holdOff} 分钟内不会再开始新的恢复，之后如果还卡着会再通知管理员");
        }
        else if (outcome == "restart_refused")
        {
            var why = _restartOutcome == "restart_loop" ? "同一个游戏日第二次需要重启，自动重启已停止"
                // Defensive only: with Recovery.AllowRestart = false the ladder stops at L4
                // (ConfigMax) and never reaches the L5 step, so restart_refused never says this.
                : _restartOutcome == "restart_not_allowed" ? "配置不允许重启（Recovery.AllowRestart）"
                : "这次没有请求重启";
            _logger.Warn($"恢复到了 L5，但 HostGuard 没有请求重启（{why}），等了 {minutes} 分钟没有人处理。"
                + "先结束这次恢复，自动操作重新开始；"
                + $"同样的卡住状态 {holdOff} 分钟内不会再开始新的恢复，之后如果还卡着会再通知管理员");
        }
        else
        {
            _logger.Warn($"房主卡住后在 {episode.Level} 等了 {minutes} 分钟，没有人处理。先结束这次恢复，自动操作重新开始；"
                + $"同样的卡住状态 {holdOff} 分钟内不会再开始新的恢复，之后如果还卡着会再通知管理员");
        }
        Notice(Messages.Get("notice_hold_timeout", minutes));
    }

    void ILadderHost.OnEnded(RecoveryEpisode episode, string outcome)
    {
        _stuckHandled = false;
        _recoveryNoticeSent = false;
        if (outcome == "hold_timeout" || outcome == "restart_not_done" || outcome == "restart_refused" || outcome == "situation_changed")
        {
            // Let the autopilot try again (fresh retries).
            _autopilot.ResetRetries();
            ClearHoldOff();
            if (_tracker.BaseState == episode.StuckState
                && (outcome != "situation_changed" || StateTracker.IsTimeBasedReason(_tracker.StuckReason(_clock.UtcNow))))
            {
                // Still the same situation: do not start another episode right away, or it would
                // loop escalate -> wait -> escalate. After hold_timeout that is always so; after
                // situation_changed only when time, not the lack of progress, makes it "stuck"
                // (e.g. a festival that is simply long). A changed base state, or a fresh no-
                // progress stuck after the signature changed, is a new situation and gets none.
                // After a held L4, or any wait at L5 that ended without the restart (restart_loop,
                // already_requested, or a requested restart that never came: restart_not_done),
                // the hold-off ends early only on a screen change, not on players joining or
                // leaving (see HoldOffActive): the next episode could not get a restart either.
                bool screenOnly = episode.ScreenOnlyHold
                    || (episode.Level == RecoveryLevel.L5 && episode.RestartStepDone);
                StartHoldOff(episode.StuckState, screenOnly: screenOnly);
            }
        }
    }

    // ------------------------------------------------------------------ IChatHost

    bool IChatHost.StartUnstick(string requestedBy)
    {
        var s = _lastGood;
        if (_ladder.Active || s == null || !_config.Monitor.Enabled || !_config.Recovery.Enabled || WatchdogOnly)
        {
            return false;
        }
        var max = RecoveryLevel.L3;
        _ladder.Start(RecoveryLevel.L1, max, "unstick", requestedBy, null, _tracker.BaseState, s, _clock.UtcNow, Rules, _disabledActions);
        return _ladder.Active;
    }

    ActionResult IChatHost.StartFestivalEvent() =>
        WatchdogOnly ? ActionResult.Fail("watchdog_only") : ActionRunner.Safe(() => _api.StartFestivalEvent());

    bool IChatHost.RequestRestart(string reason, string requestedBy) => RequestRestartInternal(reason, requestedBy, null);

    bool IChatHost.IpConnectionsEnabled => IpConnectionsEnabled;

    /// <summary>Last restart asked for from chat (logs/hostguard/chat-restart.json), for Chat.RestartCooldownMinutes.</summary>
    public DateTime? LastChatRestartUtc { get; private set; }

    bool IChatHost.ExitSafeMode(string by) => ExitSafeModeInternal(by);

    bool IChatHost.SetPolicy(string? festivalPolicy, string? eventPolicy, int ttlMinutes, string by) =>
        SetPolicyInternal(festivalPolicy, eventPolicy, ttlMinutes, by);

    void IChatHost.ResetPolicy(string by)
    {
        Policy.ClearOverride();
        _logger.Info($"临时策略已被 {by} 取消");
    }

    (bool Ok, int Version, int Count) IChatHost.ReloadRules(string by)
    {
        var ok = LoadRules(by);
        return (ok, Rules.Version, Rules.Rules.Count);
    }

    /// <summary>Say a line in chat as the host (chat command replies).</summary>
    public void Say(string text)
    {
        if (string.IsNullOrWhiteSpace(text))
        {
            return;
        }
        var r = ActionRunner.Safe(() => _api.ChatSay(text.Length > 200 ? text.Substring(0, 200) : text));
        if (!r.Ok)
        {
            _logger.Warn("聊天消息没发出去：" + r.Reason);
        }
    }

    void IChatHost.LogChatCommand(ChatLine line, string command, string? sub, string result)
    {
        Log.Write(EventLevels.Info, EventTypes.ChatCommand, new Dictionary<string, object?>
        {
            ["command"] = command,
            ["sub"] = sub,
            ["playerId"] = line.PlayerId,
            ["player"] = line.PlayerName,
            ["result"] = result,
        }, action: command);
    }

    // ------------------------------------------------------------------ ICommandExecutor

    CommandResult ICommandExecutor.Execute(CommandRequest req)
    {
        var s = _snapshot;
        var now = _clock.UtcNow;
        var a = req.Args;
        if (WatchdogOnly && WatchdogRefuses(req))
        {
            return CommandResult.Fail("watchdog_only", new Dictionary<string, object?> { ["reason"] = WatchdogOnlyReason });
        }
        switch (req.Type)
        {
            case CommandTypes.SaveNow:
                if (s == null || s.OnlinePlayers == null)
                {
                    return CommandResult.Fail("players_unknown");
                }
                if (s.OnlinePlayers.Count > 0)
                {
                    return CommandResult.Fail("players_online", new Dictionary<string, object?> { ["onlineCount"] = s.OnlinePlayers.Count });
                }
                if (s.Phase != GamePhase.World)
                {
                    return CommandResult.Fail("not_loaded");
                }
                return FromAction(ActionRunner.Safe(() => _api.SaveNow()));

            case CommandTypes.ReloadRules:
                if (LoadRules(req.Source ?? "command"))
                {
                    return CommandResult.Ok(new Dictionary<string, object?> { ["version"] = Rules.Version, ["count"] = Rules.Rules.Count });
                }
                return CommandResult.Fail("invalid_rules", new Dictionary<string, object?> { ["errors"] = _lastRuleErrors.Take(20).ToList() });

            case CommandTypes.SetPolicy:
                if (!SetPolicyInternal(a.FestivalPolicy, a.EventPolicy, a.TtlMinutes, req.Source ?? "command"))
                {
                    return CommandResult.Fail("bad_args");
                }
                return CommandResult.Ok(new Dictionary<string, object?>
                {
                    ["festivalPolicy"] = Policy.FestivalPolicy,
                    ["eventPolicy"] = Policy.EventPolicy,
                    ["overrideExpiresUtc"] = Policy.OverrideExpiresUtc,
                });

            case CommandTypes.ForceLevel:
                var level = a.Level ?? RecoveryLevel.L1;
                if (!_config.Monitor.Enabled || !_config.Recovery.Enabled)
                {
                    return CommandResult.Fail("recovery_disabled");
                }
                if (level == RecoveryLevel.L5 && !_config.Recovery.AllowRestart)
                {
                    return CommandResult.Fail("restart_not_allowed");
                }
                if (s == null || s.Phase != GamePhase.World)
                {
                    return CommandResult.Fail("not_loaded");
                }
                _restartOutcome = null;
                if (_ladder.Active)
                {
                    _ladder.JumpTo(level, s, now, Rules, _disabledActions);
                    _ladder.Current!.Forced = true;
                }
                else
                {
                    _ladder.Start(level, level, "command", req.Source ?? "command", null, _tracker.BaseState, s, now, Rules,
                        _disabledActions, forced: true);
                }
                var reached = _ladder.Current?.Level ?? level;
                if (level == RecoveryLevel.L5 && reached == RecoveryLevel.L5 && _restartOutcome != "requested")
                {
                    // The episode is at L5, but no new restart_requested was written. Say why, so
                    // the panel does not show "ok" for a restart that was not asked for:
                    // already_requested_in_episode (this episode did its L5 step before),
                    // already_requested (this game process asked today; it never came),
                    // pending (merged into a request made less than 120 s ago), restart_loop.
                    return CommandResult.Fail("restart_not_requested", new Dictionary<string, object?>
                    {
                        ["level"] = reached.ToString(),
                        ["reason"] = _restartOutcome ?? "already_requested_in_episode",
                    });
                }
                var forced = new Dictionary<string, object?> { ["level"] = reached.ToString() };
                if (level == RecoveryLevel.L5)
                {
                    forced["restartRequested"] = _restartOutcome == "requested";
                }
                return CommandResult.Ok(forced);

            case CommandTypes.ExitSafeMode:
                return CommandResult.Ok(new Dictionary<string, object?> { ["wasActive"] = ExitSafeModeInternal(req.Source ?? "command") });

            case CommandTypes.ChatSay:
                return FromAction(ActionRunner.Safe(() => _api.ChatSay(a.Text!)));

            case CommandTypes.DumpSnapshot:
                Directory.CreateDirectory(_paths.SnapshotsDir);
                var name = now.ToString("yyyyMMdd-HHmmss-fff", CultureInfo.InvariantCulture) + ".json";
                CoreJson.WriteAtomic(Path.Combine(_paths.SnapshotsDir, name), StateFile.Build(BuildStateData(now)));
                return CommandResult.Ok(new Dictionary<string, object?> { ["file"] = "snapshots/" + name });

            case CommandTypes.ReadyHost:
                if (s == null || s.Phase != GamePhase.World)
                {
                    return CommandResult.Fail("not_loaded");
                }
                var checks = (s.ReadyChecks ?? new List<ReadyCheckInfo>())
                    .Where(r => r != null && !r.HostReady && r.RequiredCount > 0 && (!r.IsSleep || s.InBed == true))
                    .ToList();
                if (checks.Count == 0)
                {
                    return CommandResult.Fail(s.ReadyChecks != null && s.ReadyChecks.Any(r => r.IsSleep && !r.HostReady) ? "host_not_in_bed" : "no_ready_check");
                }
                var done = new List<object?>();
                foreach (var c in checks)
                {
                    var name2 = c.Name;
                    var r = ActionRunner.Safe(() => _api.ReadyHost(name2));
                    done.Add(new Dictionary<string, object?> { ["name"] = c.Name, ["ok"] = r.Ok, ["reason"] = r.Reason });
                }
                return CommandResult.Ok(new Dictionary<string, object?> { ["checks"] = done });

            case CommandTypes.WarpHostBed:
                if (s == null || s.Phase != GamePhase.World)
                {
                    return CommandResult.Fail("not_loaded");
                }
                return FromAction(ActionRunner.Safe(() => _api.WarpHostToBed()));

            case CommandTypes.StartFestivalEvent:
                if (s == null || (s.InFestival != true && _tracker.BaseState != HostState.IN_FESTIVAL))
                {
                    return CommandResult.Fail("not_in_festival");
                }
                return FromAction(ActionRunner.Safe(() => _api.StartFestivalEvent()));

            case CommandTypes.TestConsole:
                return FromAction(ActionRunner.Safe(() => _api.TestConsole(a.ConsoleName!, a.ConsoleArgs)));

            case CommandTypes.TestSleepHost:
                return FromAction(ActionRunner.Safe(() => _api.TestSleepHost()));
        }
        return CommandResult.Fail("unknown_type");
    }

    /// <summary>
    /// Commands refused in watchdog-only mode: those that drive the game (force_level L1–L3,
    /// ready_host, warp_host_bed, start_festival_event and the test commands). save_now and
    /// chat_say stay: the Supervisor uses them right before a restart, and both fail safely.
    /// </summary>
    private static bool WatchdogRefuses(CommandRequest req)
    {
        switch (req.Type)
        {
            case CommandTypes.ForceLevel:
                return (req.Args.Level ?? RecoveryLevel.L1) < RecoveryLevel.L4;
            case CommandTypes.ReadyHost:
            case CommandTypes.WarpHostBed:
            case CommandTypes.StartFestivalEvent:
            case CommandTypes.TestConsole:
            case CommandTypes.TestSleepHost:
                return true;
        }
        return false;
    }

    private static CommandResult FromAction(ActionResult r) =>
        r.Ok ? CommandResult.Ok() : CommandResult.Fail("action_failed", new Dictionary<string, object?> { ["reason"] = r.Reason });

    // ------------------------------------------------------------------ helpers

    private List<string> _lastRuleErrors = new List<string>();

    /// <summary>Load rules.json; on any error keep the old table and write an error event.</summary>
    private bool LoadRules(string by)
    {
        var result = RuleTable.LoadFile(_paths.RulesPath);
        if (result.Ok)
        {
            Rules = result.Table!;
            RulesLoaded = true;
            _lastRuleErrors = new List<string>();
            _logger.Info($"规则表已加载：版本 {Rules.Version}，{Rules.Rules.Count} 条（{by}）");
            return true;
        }
        _lastRuleErrors = result.Errors.ToList();
        Log.Write(EventLevels.Error, EventTypes.Error, new Dictionary<string, object?>
        {
            ["where"] = "rules",
            ["by"] = by,
            ["keptVersion"] = RulesLoaded ? Rules.Version : (int?)null,
            ["errors"] = result.Errors.Take(20).ToList(),
        });
        _logger.Error($"rules.json 有 {result.Errors.Count} 处错误，没有生效，继续用旧规则：" + string.Join("；", result.Errors.Take(5)));
        return false;
    }

    private bool SetPolicyInternal(string? festival, string? ev, int ttl, string by)
    {
        if (!Policy.SetOverride(festival, ev, ttl, _clock.UtcNow))
        {
            return false;
        }
        _logger.Info($"临时策略：节日 {Policy.FestivalPolicy}，事件 {Policy.EventPolicy}，{ttl} 分钟（{by}）");
        Notice(Messages.Get("policy_set", Policy.FestivalPolicy, Policy.EventPolicy, ttl));
        if (festival == PolicyValues.Skip && _lastGood?.IsFestivalDay == true)
        {
            Notice(Messages.Get("notice_festival_skip", Messages.Get("festival_skip_reason_policy")));
        }
        return true;
    }

    private bool ExitSafeModeInternal(string by)
    {
        if (!SafeMode.Exit())
        {
            return false;
        }
        Log.Write(EventLevels.Info, EventTypes.SafeModeExit, new Dictionary<string, object?> { ["by"] = by });
        Guarded("safe_mode_save", () => SafeMode.Save());
        _logger.Info($"安全模式已由 {by} 关闭");
        return true;
    }

    /// <summary>A notify rule's message: a messages.json key when one exists, else the text itself.</summary>
    private string NotifyText(string message) => Messages.Has(message) ? Messages.Get(message) : message;

    /// <summary>Broadcast to players, only when chat is on and someone is online.</summary>
    private void Notice(string text)
    {
        if (!_config.Chat.Enabled || (_lastGood?.OnlinePlayers?.Count ?? 0) == 0)
        {
            return;
        }
        Say(text);
    }

    private DateTime? LoadChatRestart()
    {
        if (!File.Exists(_paths.ChatRestartFile))
        {
            return null;
        }
        try
        {
            using var doc = System.Text.Json.JsonDocument.Parse(File.ReadAllText(_paths.ChatRestartFile));
            var r = doc.RootElement;
            if (r.ValueKind == System.Text.Json.JsonValueKind.Object && r.TryGetProperty("lastChatRestartUtc", out var v)
                && v.ValueKind == System.Text.Json.JsonValueKind.String && CoreJson.TryParseIso(v.GetString(), out var t))
            {
                return t;
            }
        }
        catch (Exception ex)
        {
            _logger.Warn("chat-restart.json 读取失败，聊天重启冷却从现在开始重新计算：" + ex.GetType().Name);
            return _clock.UtcNow; // broken file: be safe, start the cooldown now
        }
        return null;
    }

    private static DateTime? ProcessStartUtc()
    {
        try
        {
            using var p = System.Diagnostics.Process.GetCurrentProcess();
            return p.StartTime.ToUniversalTime();
        }
        catch
        {
            return null; // only informational
        }
    }

    private GameSnapshot? FreshSnapshot()
    {
        try
        {
            var s = _api.GetSnapshot();
            if (s != null)
            {
                _lastGood = s;
            }
            return s ?? _lastGood;
        }
        catch (Exception ex)
        {
            ReportError("snapshot", ex);
            return _lastGood;
        }
    }

    private void Guarded(string where, Action action)
    {
        try
        {
            action();
        }
        catch (Exception ex)
        {
            ReportError(where, ex);
        }
    }

    private void ReportError(string where, Exception ex)
    {
        var key = where + "|" + ex.GetType().FullName;
        var now = _clock.UtcNow;
        if (_errorTimes.TryGetValue(key, out var last) && now - last < ErrorThrottle && now >= last)
        {
            return;
        }
        _errorTimes[key] = now;
        _logger.Error($"HostGuard 内部错误（{where}）：{ex.GetType().Name}: {ex.Message}");
        try
        {
            Log.Write(EventLevels.Error, EventTypes.Error, new Dictionary<string, object?>
            {
                ["where"] = where,
                ["error"] = ex.GetType().Name,
            });
        }
        catch
        {
            // the event log never throws, but stay safe
        }
    }

    private void WriteError(string where, string message)
    {
        Log.Write(EventLevels.Error, EventTypes.Error, new Dictionary<string, object?>
        {
            ["where"] = where,
            ["error"] = message.Length > 300 ? message.Substring(0, 300) : message,
        });
    }
}
