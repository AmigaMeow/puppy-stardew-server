// Parts adapted from JunimoServer (https://github.com/stardew-valley-dedicated-server/server)
// at commit 4e4e4eb:
//   mod/JunimoServer/Services/AlwaysOnServer/AlwaysOn.cs (HandleShippingMenu, HandleLevelUpMenu,
//     SleepHostNow / HostSleepInBed, HandleSkippableEvent),
//   mod/JunimoServer/Services/GameManager/GameManagerService.cs (IsDayTransitionComplete),
//   mod/JunimoServer/Services/Api/ApiService.cs (reading IsPaused, players and the date).
// Copyright (c) 2024 Stardew Valley Dedicated Server - Team and Contributors; Copyright 2024 junimohost.
// MIT License; see THIRD_PARTY_NOTICES.md at the repository root.
// Changes: rewritten as HostGuard.Core's IGameApi: every read is guarded and becomes null on
// failure; every action returns a short result instead of throwing; ready-check dialogs,
// festivals and weddings are never touched by generic actions; uncertain game members are read
// through SMAPI reflection with required=false and listed in Degraded when missing; the startup
// self-check also covers the batch-1 reflection targets and the essentials that decide
// watchdog-only mode, and essential reads that keep failing switch to it at run time (spec §13).
// Copyright (c) 2026 Puppy Stardew Server Contributors.
using System;
using System.Collections;
using System.Collections.Generic;
using System.Linq;
using System.Reflection;
using System.Security.Cryptography;
using System.Text;
using HostGuard.Core;
using HostGuard.Festivals;
using HostGuard.Util;
using Microsoft.Xna.Framework;
using Microsoft.Xna.Framework.Input;
using StardewModdingAPI;
using StardewModdingAPI.Enums;
using StardewModdingAPI.Utilities;
using StardewValley;
using StardewValley.Locations;
using StardewValley.Menus;

namespace HostGuard.Game;

/// <summary>
/// HostGuard.Core's view of the game. Game thread only (SMAPI events and HostGuardEngine.Tick).
/// Reads never change the game. Actions return <see cref="ActionResult"/> and never throw.
/// </summary>
public sealed class GameApi : IGameApi
{
    /// <summary>The ready-check names the core may answer. Only "sleep"; see <see cref="ReadReadyChecks"/>.</summary>
    public const string SleepCheck = "sleep";

    private readonly IModHelper _helper;
    private readonly IMonitor _monitor;
    private readonly ModConfig _config;
    private readonly IManifest _manifest;
    private readonly OnlinePlayers _players;
    private readonly FestivalHandler _festivals;
    private readonly TestCommands _test;
    private readonly List<string> _degraded = new List<string>();
    private readonly List<string> _missingEssentials = new List<string>();
    private readonly HashSet<string> _failedReads = new HashSet<string>(StringComparer.Ordinal);

    // Spec §13: essential reads that threw in the snapshot being built, and the watch that
    // switches HostGuard.Core to watchdog-only mode when they keep failing.
    private readonly HashSet<string> _snapshotFailures = new HashSet<string>(StringComparer.Ordinal);
    private readonly EssentialReadWatch _essentialWatch = new EssentialReadWatch();
    private bool _watchdogTripPending;

    /// <summary>
    /// Snapshot reads the state machine cannot do without (spec §13 "整体失效"). When one of them
    /// throws in every snapshot for a minute, HostGuard.Core goes to watchdog-only mode.
    /// </summary>
    private static readonly HashSet<string> EssentialReads = new HashSet<string>(StringComparer.Ordinal)
    {
        "menu", "event", "date", "location", "tile", "paused", "inFestival", "festivalDay", "readyChecks", "dayTransition",
    };

    private bool _gameLaunched;
    private bool _titleSeen;
    private LoadStage _loadStage = LoadStage.None;

    // Short-lived unpause lease: Always On Server sets Game1.netWorldState.Value.IsPaused=true
    // every tick when 0 players are online, which freezes Game1.warpFarmer fades, bed sleep, and
    // festival exit warps. Clearing pause right before Game1._update (UpdateTicking, Low priority)
    // lets these host transitions complete; cleared by OnDayStarted / warp completion / timeout.
    private DateTime? _unpauseUntilUtc;
    private bool _unpauseUntilDayStarted;
    private bool _unpauseUntilWarpDone;
    private LevelUpMenu _lastClosedLevelUp;

    public GameApi(IModHelper helper, IMonitor monitor, ModConfig config, IManifest manifest, OnlinePlayers players,
        FestivalHandler festivals, TestCommands test)
    {
        _helper = helper;
        _monitor = monitor;
        _config = config;
        _manifest = manifest;
        _players = players;
        _festivals = festivals;
        _test = test;
    }

    public IReadOnlyList<string> Degraded => _degraded;

    /// <summary>Essential game members the startup self-check did not find (see <see cref="SelfCheck"/>).</summary>
    public IReadOnlyList<string> MissingEssentials => _missingEssentials;

    /// <summary>True when the self-check did not find <paramref name="name"/> (as written in <see cref="Degraded"/>).</summary>
    public bool IsDegraded(string name) => _degraded.Contains(name);

    /// <summary>
    /// The essential reads kept failing (spec §13): true once, with their names for
    /// <see cref="HostGuardEngine.SetWatchdogOnly"/> ("read:menu", ...). Call after each engine tick.
    /// </summary>
    public bool TakeWatchdogTrip(out IReadOnlyList<string> failing)
    {
        failing = _essentialWatch.Failing.Select(f => Core.SelfCheck.ReadPrefix + f).ToList();
        if (!_watchdogTripPending)
        {
            return false;
        }
        _watchdogTripPending = false;
        return true;
    }

    /// <summary>
    /// The game's own IP direct connection switch, <c>Game1.options.ipConnectionsEnabled</c>
    /// (the same member JunimoServer's IpConnectionService sets; the game loads it from
    /// startup_preferences). Null when it cannot be read (options not created yet, or the member
    /// is missing in this game version); HostGuard.Core then treats IP joining as on. Given to
    /// the engine as its live reader, so the admin check does not rely on ALLOW_IP_CONNECTIONS
    /// alone (ip-connections.sh can fail to change startup_preferences).
    /// </summary>
    public static bool? ReadIpConnectionsOption()
    {
        try
        {
            return ReadIpConnectionsOptionUnguarded();
        }
        catch (Exception)
        {
            return null;
        }
    }

    // Kept apart so a missing member (MissingFieldException when this method is compiled) is
    // caught by the caller above.
    private static bool? ReadIpConnectionsOptionUnguarded()
    {
        var options = Game1.options;
        return options == null ? (bool?)null : options.ipConnectionsEnabled;
    }

    /// <summary>Add a missing piece to Degraded (call before HostGuardEngine.Start).</summary>
    public void AddDegraded(string name)
    {
        if (!string.IsNullOrWhiteSpace(name) && !_degraded.Contains(name))
        {
            _degraded.Add(name);
        }
    }

    /// <summary>SMAPI GameLaunched.</summary>
    public void OnGameLaunched() => _gameLaunched = true;

    /// <summary>SMAPI Specialized.LoadStageChanged.</summary>
    public void OnLoadStageChanged(LoadStage stage) => _loadStage = stage;

    /// <summary>Temporarily hold the world unpaused so a host warp, sleep, or festival exit can finish.</summary>
    public void HoldUnpaused(double seconds, bool untilNextDay = false, bool untilWarpDone = false)
    {
        var until = DateTime.UtcNow.AddSeconds(seconds);
        if (!_unpauseUntilUtc.HasValue || until > _unpauseUntilUtc.Value)
        {
            _unpauseUntilUtc = until;
        }
        if (untilNextDay)
        {
            _unpauseUntilDayStarted = true;
        }
        if (untilWarpDone)
        {
            _unpauseUntilWarpDone = true;
        }
        TryUnpauseOnce();
    }

    /// <summary>End any active unpause lease (called on day start, save load, return to title).</summary>
    public void ClearUnpauseLease()
    {
        _unpauseUntilUtc = null;
        _unpauseUntilDayStarted = false;
        _unpauseUntilWarpDone = false;
        _lastClosedLevelUp = null;
    }

    /// <summary>Call in UpdateTicking (Low priority) right before Game1._update.</summary>
    public void TickUnpauseLease()
    {
        if (!_unpauseUntilUtc.HasValue)
        {
            return;
        }
        if (DateTime.UtcNow >= _unpauseUntilUtc.Value)
        {
            ClearUnpauseLease();
            return;
        }
        TryUnpauseOnce();
    }

    private static void TryUnpauseOnce()
    {
        if (Game1.netWorldState?.Value != null && Game1.netWorldState.Value.IsPaused)
        {
            Game1.netWorldState.Value.IsPaused = false;
        }
        if (Game1.paused)
        {
            Game1.paused = false;
        }
    }

    // ------------------------------------------------------------------ self-check

    /// <summary>
    /// Startup self-check (spec §13 "兼容自检") for the game members HostGuard reaches by name:
    /// SMAPI reflection, the Harmony target (checked when the patch is installed, see
    /// <see cref="ChatHook"/>), and the batch-1 festival and event code. A missing member disables
    /// only what needs it (logged, listed in <see cref="Degraded"/>). Missing essentials (the game
    /// state the core's state machine reads) are listed in <see cref="MissingEssentials"/>; the
    /// mod then switches HostGuard.Core to watchdog-only mode. Throws only on an unexpected error
    /// (the caller treats that as "self-check failed").
    /// </summary>
    public void SelfCheck()
    {
        bool Need(Type type, string member, string degradedName, string effect)
        {
            if (HasMember(type, member))
            {
                return true;
            }
            AddDegraded(degradedName);
            _monitor.Log($"[HostGuard] 自检：找不到 {type.Name}.{member}，{effect}（{degradedName}）", LogLevel.Warn);
            return false;
        }

        // Essentials: what the state machine reads every second. They are compiled against, so
        // SMAPI normally refuses to load the mod when one is gone; checked by name anyway, since a
        // game update could turn a member into something the state reads cannot use.
        foreach (var member in new[]
        {
            "activeClickableMenu", "CurrentEvent", "player", "currentLocation", "timeOfDay", "dayOfMonth",
            "currentSeason", "netReady", "netWorldState", "newDaySync", "whereIsTodaysFest", "currentMinigame",
        })
        {
            if (!HasMember(typeof(Game1), member))
            {
                var name = "Game1." + member;
                AddDegraded(name);
                if (!_missingEssentials.Contains(name))
                {
                    _missingEssentials.Add(name);
                }
                _monitor.Log($"[HostGuard] 自检：找不到 Game1.{member}，这是读取房主状态必需的", LogLevel.Error);
            }
        }

        // Answering questions needs the question flag, the options and the selected option.
        Need(typeof(DialogueBox), "isQuestion", RuleActionTypes.Choose, "不能自动回答问题");
        Need(typeof(DialogueBox), "responses", RuleActionTypes.Choose, "不能自动回答问题");
        Need(typeof(DialogueBox), "selectedResponse", RuleActionTypes.Choose, "不能自动回答问题");
        Need(typeof(Response), "responseText", RuleActionTypes.Choose, "不能自动回答问题");
        // Informational only (snapshot fields stay null without them).
        Need(typeof(DialogueBox), "getCurrentString", "DialogueBox.getCurrentString", "dialogueHash 会是 null");
        // Without the check name every ready-check dialog outside a festival counts as the sleep
        // dialog (never closed), and the festival entrance cannot be recognised: no lead entry.
        if (!Need(typeof(ReadyCheckDialog), "checkName", "ReadyCheckDialog.checkName",
                "分不清是哪种“等待其他玩家”框，按睡觉确认框处理；Festival.WarpLeadMinutes 停用"))
        {
            _festivals.LeadEntrySupported = false;
        }
        if (!HasMember(typeof(Event), "CurrentCommand") && !HasMember(typeof(Event), "currentCommand"))
        {
            AddDegraded("Event.CurrentCommand");
            _monitor.Log("[HostGuard] 自检：找不到 Event.CurrentCommand，eventCommandIndex 会是 null", LogLevel.Warn);
        }
        // ShippingMenu OK button (confirm_menu on other menus still works).
        foreach (var m in new[] { "introTimer", "currentPage", "outro", "okClicked" })
        {
            Need(typeof(ShippingMenu), m, "ShippingMenu.okClicked", "不能自动点出货画面的 OK");
        }

        // Batch-1 code (read by name through SMAPI reflection).
        Need(typeof(Event), "eventFinished", "Event.eventFinished", "第一批“跳过房主身上的剧情”（SkipEvents）停用");
        if (!Need(typeof(Event), "festivalHost", "Event.festivalHost", "节日主活动不能自动开始，节日只靠超时兜底结束"))
        {
            _festivals.MainEventSupported = false;
        }
        if (!Need(typeof(Event), "addItemToLuauSoup", "Event.addItemToLuauSoup", "夏威夷宴会不再往汤里加东西"))
        {
            _festivals.LuauSoupSupported = false;
        }
    }

    private static bool HasMember(Type type, string name)
    {
        const BindingFlags all = BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.Instance | BindingFlags.Static;
        for (var t = type; t != null; t = t.BaseType)
        {
            if (t.GetField(name, all) != null || t.GetProperty(name, all) != null
                || t.GetMethods(all).Any(m => m.Name == name))
            {
                return true;
            }
        }
        return false;
    }

    // ------------------------------------------------------------------ reads

    public GameVersions GetVersions() => new GameVersions
    {
        Game = Read("version.game", () => Game1.version),
        Smapi = Read("version.smapi", () => Constants.ApiVersion?.ToString()),
        HostGuard = Read("version.hostguard", () => _manifest.Version?.ToString()),
    };

    public GameSnapshot GetSnapshot()
    {
        _snapshotFailures.Clear();
        var s = new GameSnapshot { Phase = ReadPhase() };
        if (s.Phase != GamePhase.World)
        {
            s.NetReady = s.Phase == GamePhase.Title ? null : false;
            return s;
        }

        var menu = Read("menu", () => Game1.activeClickableMenu);
        var ev = Read("event", () => Game1.CurrentEvent);

        s.Date = Read("date", () => new GameDate
        {
            Season = Game1.currentSeason?.ToLowerInvariant(),
            Day = Game1.dayOfMonth,
            Year = Game1.year,
            Time = Game1.timeOfDay,
            DayNumber = SDate.Now().DaysSinceStart,
        });
        s.OnlinePlayers = Read("players", () => _players.Read());
        s.Location = Read("location", () => Game1.currentLocation?.NameOrUniqueName);
        s.TileX = ReadStruct("tile", () => Game1.player.TilePoint.X);
        s.TileY = ReadStruct("tile", () => Game1.player.TilePoint.Y);
        s.InBed = ReadStruct("inBed", HostInBed);
        s.IsPaused = ReadStruct("paused", () => Game1.netWorldState.Value?.IsPaused ?? false);
        s.MenuType = menu?.GetType().Name;
        s.DialogueUp = ReadStruct("dialogueUp", () => Game1.dialogueUp || menu is DialogueBox);
        if (menu is DialogueBox box)
        {
            s.DialogueHash = Read("dialogueHash", () => DialogueHash(box));
            var question = IsQuestion(box);
            s.QuestionChoices = question == true ? Read("choices", () => ReadChoices(box)) : null;
        }

        if (ev != null)
        {
            s.EventId = Read("eventId", () => ev.id);
            s.EventSkippable = ReadStruct("eventSkippable", () => ev.skippable);
            s.EventCommandIndex = EventCommandIndex(ev);
            s.IsFestivalEvent = ReadStruct("festivalEvent", () => ev.isFestival);
            // Same assumption as batch-1 SkipEvents: on the host, an event that is neither a
            // festival nor a wedding is seen only by the host. Only used when
            // Autopilot.PrivateEventDetection is on (off by default, spec Q5).
            s.EventIsPrivate = ReadStruct("eventPrivate", () => !ev.isFestival && !ev.isWedding);
        }
        else
        {
            s.IsFestivalEvent = false;
        }
        s.InFestival = ReadStruct("inFestival", () => ev != null && ev.isFestival);
        var festivalDay = ReadStruct("festivalDay", () => Game1.whereIsTodaysFest != null);
        s.IsFestivalDay = festivalDay;
        s.FestivalId = festivalDay == true && s.Date != null ? s.Date.Season + s.Date.Day : null;
        s.Minigame = Read("minigame", () => Game1.currentMinigame?.GetType().Name);
        s.ReadyChecks = Read("readyChecks", () => ReadReadyChecks(menu));
        s.NetReady = ReadStruct("netReady", () => Game1.IsServer);
        s.SaveName = Read("saveName", () => Constants.SaveFolderName);
        s.DayTransition = ReadStruct("dayTransition", () => InDayTransition(menu));
        if (_essentialWatch.Observe(true, _snapshotFailures.Where(EssentialReads.Contains)))
        {
            _watchdogTripPending = true;
        }
        return s;
    }

    private GamePhase ReadPhase()
    {
        try
        {
            if (!_gameLaunched || !Context.IsGameLaunched)
            {
                return GamePhase.Boot;
            }
            if (Context.IsWorldReady)
            {
                return GamePhase.World;
            }
            if (_loadStage != LoadStage.None && _loadStage != LoadStage.ReturningToTitle)
            {
                return GamePhase.Loading;
            }
            if (Game1.activeClickableMenu is TitleMenu)
            {
                _titleSeen = true;
                return GamePhase.Title;
            }
            return _titleSeen ? GamePhase.Title : GamePhase.Boot;
        }
        catch (Exception ex)
        {
            ReadFailed("phase", ex);
            return _titleSeen ? GamePhase.Title : GamePhase.Boot;
        }
    }

    /// <summary>
    /// Host in bed: the game's own flag, or standing on the bed spot of a farmhouse, or the
    /// host's own sleep ready-check dialog is up.
    /// </summary>
    private bool HostInBed()
    {
        if (Game1.player.isInBed.Value || HostSleepDialogUp(Game1.activeClickableMenu))
        {
            return true;
        }
        return Game1.currentLocation is FarmHouse fh && Game1.player.TilePoint == fh.GetPlayerBedSpot();
    }

    /// <summary>
    /// Ready checks the core may answer. Only "sleep", and only while a sleep check is going on
    /// (someone said they are ready, or the host's own sleep dialog is up). Festival and wedding
    /// ready checks are owned by the batch-1 festival and wedding code (or Always On Server when
    /// HostGuard festivals are off), so they are not offered to the core: answering them without
    /// the matching warp would leave players waiting. The one exception is the festival entrance
    /// check while the host itself waits in it (Festival.WarpLeadMinutes): it is listed with
    /// <c>hostReady: true</c>, which the core never answers.
    /// </summary>
    private List<ReadyCheckInfo> ReadReadyChecks(IClickableMenu menu)
    {
        var list = new List<ReadyCheckInfo>();
        if (HostFestivalGateDialogUp(menu))
        {
            // Reported (never answered: the host is already ready) so the core sees the host
            // waiting at the festival entrance as the festival under way, not a menu to close.
            list.Add(new ReadyCheckInfo
            {
                Name = ReadyCheckNames.FestivalStart,
                ReadyCount = Game1.netReady.GetNumberReady(ReadyCheckNames.FestivalStart),
                RequiredCount = Game1.netReady.GetNumberRequired(ReadyCheckNames.FestivalStart),
                HostReady = true,
                IsSleep = false,
            });
        }
        var ready = Game1.netReady.GetNumberReady(SleepCheck);
        var hostReady = HostSleepDialogUp(menu);
        if (ready > 0 || hostReady)
        {
            list.Add(new ReadyCheckInfo
            {
                Name = SleepCheck,
                ReadyCount = ready,
                RequiredCount = Game1.netReady.GetNumberRequired(SleepCheck),
                HostReady = hostReady,
                IsSleep = true,
            });
        }
        return list;
    }

    /// <summary>
    /// The host's own sleep ready-check dialog is open (that dialog is what sets the host ready
    /// and later runs the new day). When the dialog's check name cannot be read, any ready-check
    /// dialog outside a festival counts, to stay on the safe side (never close it).
    /// </summary>
    private bool HostSleepDialogUp(IClickableMenu menu)
    {
        if (menu is not ReadyCheckDialog dialog)
        {
            return false;
        }
        var name = TryGetField<string>(dialog, "checkName");
        if (name != null)
        {
            return name == SleepCheck;
        }
        return Game1.CurrentEvent?.isFestival != true;
    }

    /// <summary>
    /// The host's own "waiting for the other players" dialog for the festival entrance is open
    /// (outside the festival). Needs <c>ReadyCheckDialog.checkName</c>; false when it cannot be read.
    /// </summary>
    private bool HostFestivalGateDialogUp(IClickableMenu menu)
    {
        if (menu is not ReadyCheckDialog dialog || Game1.CurrentEvent?.isFestival == true)
        {
            return false;
        }
        return TryGetField<string>(dialog, "checkName") == ReadyCheckNames.FestivalStart;
    }

    /// <summary>Day transition: the new-day handshake is running, or the shipping or save screen is up.</summary>
    private static bool InDayTransition(IClickableMenu menu)
    {
        if (menu is ShippingMenu || menu is SaveGameMenu)
        {
            return true;
        }
        return Game1.newDaySync != null && Game1.newDaySync.hasInstance() && !Game1.newDaySync.hasFinished();
    }

    private int? EventCommandIndex(Event ev)
    {
        try
        {
            var prop = _helper.Reflection.GetProperty<int>(ev, "CurrentCommand", required: false);
            if (prop != null)
            {
                return prop.GetValue();
            }
            var field = _helper.Reflection.GetField<int>(ev, "currentCommand", required: false);
            return field?.GetValue();
        }
        catch (Exception ex)
        {
            ReadFailed("eventCommandIndex", ex);
            return null;
        }
    }

    /// <summary>SHA-256 (first 12 hex chars) of the current dialogue text. The text never leaves this method.</summary>
    private string DialogueHash(DialogueBox box)
    {
        var text = _helper.Reflection.GetMethod(box, "getCurrentString", required: false)?.Invoke<string>();
        if (text == null)
        {
            return null;
        }
        using var sha = SHA256.Create();
        var bytes = sha.ComputeHash(Encoding.UTF8.GetBytes(text));
        var sb = new StringBuilder();
        for (int i = 0; i < 6; i++)
        {
            sb.Append(bytes[i].ToString("x2"));
        }
        return sb.ToString();
    }

    /// <summary>True/false when the box says whether it is a question; null when that cannot be read.</summary>
    private bool? IsQuestion(DialogueBox box)
    {
        try
        {
            var field = _helper.Reflection.GetField<bool>(box, "isQuestion", required: false);
            return field?.GetValue();
        }
        catch (Exception ex)
        {
            ReadFailed("isQuestion", ex);
            return null;
        }
    }

    /// <summary>The question's answer texts in display order (kept in memory only, never logged).</summary>
    private List<string> ReadChoices(DialogueBox box)
    {
        var raw = _helper.Reflection.GetField<object>(box, "responses", required: false)?.GetValue();
        if (raw is not IEnumerable items)
        {
            return null;
        }
        var list = new List<string>();
        foreach (var item in items)
        {
            list.Add(item is Response r ? r.responseText ?? "" : "");
        }
        return list;
    }

    // ------------------------------------------------------------------ actions

    public ActionResult ConfirmMenu() => Act(() =>
    {
        var menu = Game1.activeClickableMenu;
        switch (menu)
        {
            case null:
                return ActionResult.Fail("no_menu");
            case ReadyCheckDialog:
            case TitleMenu:
            case SaveGameMenu:
                return ActionResult.Fail("protected_menu");
            case ShippingMenu shipping:
                return ConfirmShipping(shipping);
            case LevelUpMenu levelUp:
                // JunimoServer's HandleLevelUpMenu: close the level-up screen without choosing a
                // profession (the host's skills do not matter on a dedicated server).
                // When multiple LevelUpMenus are queued back-to-back in endOfNightMenus (e.g.
                // Always On Server levelling all 5 skills), each distinct menu instance is real
                // progress so it returns Wait instead of burning MaxRetriesPerSignature; if the
                // same menu instance fails to close on the next tick, return Success so retries
                // count up and escalate normally.
                var isNewMenu = !ReferenceEquals(levelUp, _lastClosedLevelUp);
                _lastClosedLevelUp = levelUp;
                levelUp.isActive = false;
                levelUp.informationUp = false;
                levelUp.isProfessionChooser = false;
                levelUp.RemoveLevelFromLevelList();
                return isNewMenu
                    ? ActionResult.Wait("level_up_closed")
                    : ActionResult.Success("level_up_closed");
            case DialogueBox box:
                return AdvanceBox(box);
            default:
                return ActionResult.Fail("no_safe_confirm");
        }
    });

    /// <summary>JunimoServer's HandleShippingMenu: skip the intro animation, then press OK on the main page.</summary>
    private ActionResult ConfirmShipping(ShippingMenu menu)
    {
        var intro = _helper.Reflection.GetField<int>(menu, "introTimer", required: false);
        var page = _helper.Reflection.GetField<int>(menu, "currentPage", required: false);
        var outro = _helper.Reflection.GetField<bool>(menu, "outro", required: false);
        var ok = _helper.Reflection.GetMethod(menu, "okClicked", required: false);
        if (intro == null || page == null || outro == null || ok == null)
        {
            return ActionResult.Fail("not_supported");
        }
        if (intro.GetValue() > 0)
        {
            intro.SetValue(0);
            return ActionResult.Success("intro_skipped");
        }
        if (page.GetValue() != -1 || outro.GetValue())
        {
            // The closing animation (outro) runs by itself, and in multiplayer the menu then
            // waits for the farmhands' shipping screens. Pressing OK again does nothing, so this
            // is "wait", not a failed try: it must not use up the autopilot's retries (that
            // would start a recovery long before Thresholds.TransitionWithPlayersSeconds).
            return ActionResult.Wait("not_on_main_page");
        }
        ok.Invoke();
        return ActionResult.Success();
    }

    public ActionResult CloseMenu() => Act(() =>
    {
        var menu = Game1.activeClickableMenu;
        if (menu == null)
        {
            return ActionResult.Fail("no_menu");
        }
        if (IsProtected(menu))
        {
            return ActionResult.Fail("protected_menu");
        }
        if (menu is DialogueBox box && IsQuestion(box) != false)
        {
            return ActionResult.Fail("question_up");
        }
        if (menu.readyToClose())
        {
            menu.exitThisMenu(false);
        }
        else
        {
            Game1.exitActiveMenu();
        }
        return ActionResult.Success();
    });

    public ActionResult PressKey(GameKey key) => Act(() =>
    {
        var menu = Game1.activeClickableMenu;
        if (menu == null)
        {
            return ActionResult.Fail("no_menu");
        }
        if (IsProtected(menu))
        {
            return ActionResult.Fail("protected_menu");
        }
        if (menu is DialogueBox box && IsQuestion(box) != false)
        {
            return ActionResult.Fail("question_up");
        }
        menu.receiveKeyPress(ToXnaKey(key));
        return ActionResult.Success();
    });

    private static Keys ToXnaKey(GameKey key) => key switch
    {
        GameKey.Escape => Keys.Escape,
        GameKey.Enter => Keys.Enter,
        GameKey.Space => Keys.Space,
        GameKey.Y => Keys.Y,
        _ => Keys.N,
    };

    public ActionResult SkipEvent() => Act(() =>
    {
        var ev = Game1.CurrentEvent;
        if (ev == null)
        {
            return ActionResult.Fail("no_event");
        }
        if (ev.isFestival || ev.isWedding)
        {
            return ActionResult.Fail("festival_or_wedding");
        }
        if (ev.skipped)
        {
            return ActionResult.Success("already_skipped");
        }
        // Same two calls as batch-1 EventSkipper / JunimoServer's HandleSkippableEvent.
        ev.skipEvent();
        ev.receiveMouseClick(1, 2);
        return ActionResult.Success();
    });

    public ActionResult AdvanceDialogue() => Act(() =>
    {
        if (Game1.activeClickableMenu is not DialogueBox box)
        {
            return ActionResult.Fail("no_dialogue_box");
        }
        return AdvanceBox(box);
    });

    private ActionResult AdvanceBox(DialogueBox box)
    {
        // Unknown counts as a question: a click on a question could pick an answer.
        if (IsQuestion(box) != false)
        {
            return ActionResult.Fail("question_up");
        }
        box.receiveLeftClick(10, 10); // same click as batch-1 DismissDialogues
        return ActionResult.Success();
    }

    public ActionResult Choose(int index) => Act(() =>
    {
        if (Game1.activeClickableMenu is not DialogueBox box)
        {
            return ActionResult.Fail("no_dialogue_box");
        }
        if (IsQuestion(box) != true)
        {
            return ActionResult.Fail("no_question");
        }
        var choices = ReadChoices(box);
        if (choices == null || index < 0 || index >= choices.Count)
        {
            return ActionResult.Fail("bad_index");
        }
        var selected = _helper.Reflection.GetField<int>(box, "selectedResponse", required: false);
        if (selected == null)
        {
            return ActionResult.Fail("not_supported");
        }
        // Select the option the way the mouse hover would, then click: the box answers the
        // selected option itself (location question, NPC dialogue or event question alike).
        // Not verified in the game yet; if the click is ignored (text still typing, safety
        // timer), the core retries and finally escalates.
        selected.SetValue(index);
        box.receiveLeftClick(0, 0);
        return ActionResult.Success();
    });

    public ActionResult Warp(string location, int tileX, int tileY) => Act(() =>
    {
        if (string.IsNullOrWhiteSpace(location))
        {
            return ActionResult.Fail("bad_args");
        }
        var blocked = MovementBlocked();
        if (blocked != null)
        {
            return ActionResult.Fail(blocked);
        }
        if (Game1.getLocationFromName(location) == null)
        {
            return ActionResult.Fail("unknown_location");
        }
        Game1.warpFarmer(location, tileX, tileY, false);
        return ActionResult.Success();
    });

    public ActionResult Park(string location, int tileX, int tileY) => Act(() =>
    {
        if (Game1.activeClickableMenu is ReadyCheckDialog)
        {
            return ActionResult.Fail("ready_check_active");
        }
        var here = Game1.currentLocation?.NameOrUniqueName;
        if (!string.IsNullOrEmpty(location) && !string.Equals(location, here, StringComparison.Ordinal))
        {
            return Warp(location, tileX, tileY);
        }
        // Stand still on a tile of the current location (also inside a festival).
        Game1.player.position.Set(new Vector2(tileX * 64f, tileY * 64f));
        Game1.player.Halt();
        return ActionResult.Success();
    });

    public ActionResult ChatSay(string text) => Act(() =>
    {
        if (string.IsNullOrWhiteSpace(text))
        {
            return ActionResult.Fail("empty");
        }
        if (!Context.IsWorldReady || !Game1.IsServer)
        {
            return ActionResult.Fail("not_loaded");
        }
        Chat.SendPublic(text);
        return ActionResult.Success();
    });

    public ActionResult SaveNow() => Act(() =>
    {
        if (!Context.IsWorldReady)
        {
            return ActionResult.Fail("not_loaded");
        }
        if (_players.Count() > 0)
        {
            return ActionResult.Fail("players_online");
        }
        var error = Util.SaveNow.TrySave();
        if (error != null)
        {
            return ActionResult.Fail(error);
        }
        _monitor.Log("[HostGuard] 已立即存档（没有玩家在线）", LogLevel.Info);
        return ActionResult.Success();
    });

    public ActionResult ReadyHost(string readyCheckName) => Act(() =>
    {
        var name = string.IsNullOrEmpty(readyCheckName) ? SleepCheck : readyCheckName;
        if (name != SleepCheck)
        {
            // Festival and wedding checks are answered by the batch-1 code together with the
            // matching warp; see ReadReadyChecks.
            return ActionResult.Fail("not_supported");
        }
        if (HostSleepDialogUp(Game1.activeClickableMenu))
        {
            return ActionResult.Success("already_ready");
        }
        if (Game1.activeClickableMenu != null || Game1.CurrentEvent != null)
        {
            return ActionResult.Fail("busy");
        }
        if (Game1.currentLocation is not FarmHouse fh)
        {
            return ActionResult.Fail("not_in_farmhouse");
        }
        if (!HostInBed())
        {
            return ActionResult.Fail("host_not_in_bed");
        }
        HostSleepInBed(fh);
        return ActionResult.Success();
    });

    public ActionResult WarpHostToBed() => Act(() => GoToBed(sleep: false));

    public ActionResult StartFestivalEvent() => Act(() =>
    {
        if (!_config.Festivals)
        {
            return ActionResult.Fail("festivals_disabled");
        }
        var error = _festivals.RequestStartNow();
        return error == null ? ActionResult.Success() : ActionResult.Fail(error);
    });

    public ActionResult TestConsole(string name, IReadOnlyList<string> args) => Act(() =>
    {
        if (!_config.TestMode)
        {
            return ActionResult.Fail("test_mode_off");
        }
        if (!CommandTypes.TestConsoleWhitelist.Contains(name ?? ""))
        {
            return ActionResult.Fail("not_whitelisted");
        }
        if (!Context.IsWorldReady)
        {
            return ActionResult.Fail("not_loaded");
        }
        var r = _test.Run(name, args ?? Array.Empty<string>());
        _monitor.Log($"[HostGuard] 测试命令 {name} {string.Join(" ", args ?? Array.Empty<string>())}：{r}", LogLevel.Info);
        return r;
    });

    public ActionResult TestSleepHost() => Act(() =>
    {
        if (!_config.TestMode)
        {
            return ActionResult.Fail("test_mode_off");
        }
        return GoToBed(sleep: true);
    });

    // ------------------------------------------------------------------ bed and sleep

    /// <summary>
    /// JunimoServer's SleepHostNow: warp the host home (any tile in the farmhouse), then stand on
    /// the bed spot; with <paramref name="sleep"/>, also say "go to sleep" (Sleep_Yes), which opens
    /// the game's own sleep ready-check dialog.
    /// </summary>
    private ActionResult GoToBed(bool sleep)
    {
        if (!Context.IsWorldReady)
        {
            return ActionResult.Fail("not_loaded");
        }
        var blocked = MovementBlocked();
        if (blocked != null)
        {
            return ActionResult.Fail(blocked);
        }
        var home = Game1.player.homeLocation.Value;
        if (string.IsNullOrEmpty(home))
        {
            return ActionResult.Fail("no_home");
        }
        if (Game1.currentLocation is FarmHouse here
            && string.Equals(here.NameOrUniqueName, home, StringComparison.OrdinalIgnoreCase))
        {
            if (sleep)
            {
                HoldUnpaused(90, untilNextDay: true);
            }
            StandOnBed(here, sleep);
            return ActionResult.Success("in_place");
        }
        HoldUnpaused(sleep ? 90 : 15, untilNextDay: sleep, untilWarpDone: !sleep);
        var request = Game1.getLocationRequest(home);
        request.OnWarp += () =>
        {
            try
            {
                if (Game1.currentLocation is FarmHouse fh)
                {
                    StandOnBed(fh, sleep);
                }
            }
            catch (Exception ex)
            {
                _monitor.Log($"[HostGuard] 传送回床后出错：{ex.Message}", LogLevel.Warn);
            }
            finally
            {
                if (!sleep && _unpauseUntilWarpDone && !_unpauseUntilDayStarted)
                {
                    ClearUnpauseLease();
                }
            }
        };
        Game1.warpFarmer(request, 5, 9, Game1.player.FacingDirection);
        return ActionResult.Success("warp_started");
    }

    private void StandOnBed(FarmHouse fh, bool sleep)
    {
        Game1.player.position.Set(Utility.PointToVector2(fh.GetPlayerBedSpot()) * 64f);
        Game1.player.Halt();
        if (sleep)
        {
            fh.answerDialogueAction("Sleep_Yes", null);
        }
    }

    private void HostSleepInBed(FarmHouse fh) => StandOnBed(fh, sleep: true);

    /// <summary>Why the host must not be moved now, or null.</summary>
    private static string MovementBlocked()
    {
        if (Game1.activeClickableMenu is ReadyCheckDialog)
        {
            return "ready_check_active"; // replacing it would stall the day (JunimoServer's note)
        }
        if (Game1.CurrentEvent != null || Game1.eventUp)
        {
            return "in_event"; // never warp out of an event, festival or wedding
        }
        if (Game1.activeClickableMenu is ShippingMenu or SaveGameMenu)
        {
            return "day_transition";
        }
        return null;
    }

    /// <summary>Menus generic actions must never close or press keys on.</summary>
    private static bool IsProtected(IClickableMenu menu) =>
        menu is ReadyCheckDialog || menu is TitleMenu || menu is ShippingMenu || menu is SaveGameMenu;

    // ------------------------------------------------------------------ helpers

    private ActionResult Act(Func<ActionResult> action)
    {
        try
        {
            return action();
        }
        catch (Exception ex)
        {
            return ActionResult.Fail("exception:" + ex.GetType().Name);
        }
    }

    private T Read<T>(string field, Func<T> read) where T : class
    {
        try
        {
            return read();
        }
        catch (Exception ex)
        {
            ReadFailed(field, ex);
            return null;
        }
    }

    private T? ReadStruct<T>(string field, Func<T> read) where T : struct
    {
        try
        {
            return read();
        }
        catch (Exception ex)
        {
            ReadFailed(field, ex);
            return null;
        }
    }

    private TValue TryGetField<TValue>(object obj, string name) where TValue : class
    {
        try
        {
            return _helper.Reflection.GetField<TValue>(obj, name, required: false)?.GetValue();
        }
        catch (Exception ex)
        {
            ReadFailed(name, ex);
            return null;
        }
    }

    /// <summary>A failed read becomes null; log each field once (SMAPI log only).</summary>
    private void ReadFailed(string field, Exception ex)
    {
        _snapshotFailures.Add(field);
        if (_failedReads.Add(field))
        {
            _monitor.Log($"[HostGuard] 读取 {field} 失败，这一项先记为 null：{ex.GetType().Name}: {ex.Message}", LogLevel.Debug);
        }
    }
}
