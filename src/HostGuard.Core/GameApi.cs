// Copyright (c) 2026 Puppy Stardew Server Contributors. MIT License.
using System;
using System.Collections.Generic;

namespace HostGuard.Core;

/// <summary>Where the game is in its life cycle. Filled by the game layer.</summary>
public enum GamePhase
{
    /// <summary>Game still starting, title screen not reached yet.</summary>
    Boot,

    /// <summary>Title screen, no save loaded.</summary>
    Title,

    /// <summary>A save is being loaded (or the world is not ready yet).</summary>
    Loading,

    /// <summary>A save is loaded and the world is ready.</summary>
    World,
}

/// <summary>Keys the core may ask the game layer to press. Nothing else is allowed.</summary>
public enum GameKey
{
    Escape,
    Enter,
    Space,
    Y,
    N,
}

/// <summary>In-game date. Field names follow the contract's <c>date</c> object.</summary>
public sealed class GameDate
{
    /// <summary>"spring", "summer", "fall", "winter" (lower case, like the contract example).</summary>
    public string? Season { get; set; }
    public int Day { get; set; }
    public int Year { get; set; }

    /// <summary>Game clock as HHMM (600..2600).</summary>
    public int Time { get; set; }

    /// <summary>Days since the save started (stable across seasons).</summary>
    public int DayNumber { get; set; }
}

/// <summary>A real player online (never the host).</summary>
public sealed class PlayerInfo
{
    public string Name { get; set; } = "";

    /// <summary>Multiplayer ID if known.</summary>
    public long? Id { get; set; }
}

/// <summary>One ready-check the game is running (sleep, festival start, ...).</summary>
public sealed class ReadyCheckInfo
{
    /// <summary>The game's ready-check name, as the game layer reads it.</summary>
    public string Name { get; set; } = "";
    public int ReadyCount { get; set; }
    public int RequiredCount { get; set; }
    public bool HostReady { get; set; }

    /// <summary>
    /// True when this check is the "go to sleep" kind. The game layer decides; the core only
    /// sets the host ready for such checks while the host is in bed.
    /// </summary>
    public bool IsSleep { get; set; }
}

/// <summary>
/// One read of the host's situation. Every field may be null when the game layer could not
/// read it (contract: a failed field is null, it must not stop the tick). Fields marked
/// "core only" are never written to the state file or event log.
/// </summary>
public sealed class GameSnapshot
{
    public GamePhase Phase { get; set; } = GamePhase.Boot;

    /// <summary>Null at the title screen.</summary>
    public GameDate? Date { get; set; }

    /// <summary>Real players online, host excluded. Null = could not read.</summary>
    public List<PlayerInfo>? OnlinePlayers { get; set; }

    public string? Location { get; set; }
    public int? TileX { get; set; }
    public int? TileY { get; set; }
    public bool? InBed { get; set; }
    public bool? IsPaused { get; set; }

    /// <summary>Short class name of the active menu (e.g. "ShippingMenu"), or null.</summary>
    public string? MenuType { get; set; }
    public bool? DialogueUp { get; set; }

    /// <summary>Hash of the dialogue text computed by the game layer. The text itself never reaches the core.</summary>
    public string? DialogueHash { get; set; }

    public string? EventId { get; set; }
    public bool? EventSkippable { get; set; }
    public int? EventCommandIndex { get; set; }
    public bool? IsFestivalEvent { get; set; }
    public bool? IsFestivalDay { get; set; }
    public string? FestivalId { get; set; }
    public bool? InFestival { get; set; }

    /// <summary>Short class name of the current minigame, or null.</summary>
    public string? Minigame { get; set; }
    public List<ReadyCheckInfo>? ReadyChecks { get; set; }
    public bool? NetReady { get; set; }
    public string? SaveName { get; set; }

    /// <summary>
    /// Core only. Answer options of a question dialogue that is up right now, in display order;
    /// null or empty when there is no question. Used only to apply NeverChoose and
    /// "choose textContains"; never logged or written to any file.
    /// </summary>
    public List<string>? QuestionChoices { get; set; }

    /// <summary>
    /// Core only. True when the game layer is sure the current event is only seen by the host.
    /// Only used when Autopilot.PrivateEventDetection is on.
    /// </summary>
    public bool? EventIsPrivate { get; set; }

    /// <summary>Core only. True while the game is ending the day (shipping screen, saving, new day).</summary>
    public bool? DayTransition { get; set; }

    /// <summary>Players online; an unreadable list (null) counts as 0. See <see cref="PlayersMayBeOnline"/>.</summary>
    public int OnlineCount => OnlinePlayers?.Count ?? 0;

    /// <summary>
    /// True when players are online or the list could not be read. Use this, not
    /// <see cref="OnlineCount"/>, wherever "nobody online" would allow something risky (an
    /// automatic restart, skipping the players'-pace wait), like save_now's players_unknown.
    /// </summary>
    public bool PlayersMayBeOnline => OnlinePlayers == null || OnlinePlayers.Count > 0;
    public bool HasQuestion => QuestionChoices != null && QuestionChoices.Count > 0;

    /// <summary>
    /// The host has gone to the festival entrance and waits in the game's own "waiting for the
    /// other players" dialog (its <c>festivalStart</c> check is ready, see
    /// <see cref="FestivalConfig.WarpLeadMinutes"/>). Players'-pace waiting, like the sleep wait:
    /// not a blocking menu, and nothing may close it.
    /// </summary>
    public bool HostWaitingAtFestivalGate => InFestival != true && ReadyChecks != null
        && ReadyChecks.Exists(r => r != null && r.HostReady && r.Name == ReadyCheckNames.FestivalStart);
}

/// <summary>Versions for the state file's <c>versions</c> object.</summary>
public sealed class GameVersions
{
    public string? Game { get; set; }
    public string? Smapi { get; set; }
    public string? HostGuard { get; set; }
}

/// <summary>Outcome of one game action. The game layer must return failures, not throw.</summary>
public readonly struct ActionResult
{
    public ActionResult(bool ok, string? reason)
        : this(ok, reason, false)
    {
    }

    private ActionResult(bool ok, string? reason, bool waiting)
    {
        Ok = ok;
        Reason = reason;
        Waiting = waiting && !ok;
    }

    public bool Ok { get; }

    /// <summary>Short machine-readable reason, e.g. "no_menu", "not_supported".</summary>
    public string? Reason { get; }

    /// <summary>
    /// Nothing was done because the game is busy with something that ends by itself (for
    /// example the shipping menu's closing animation while farmhands are still on their own
    /// shipping screens). Not a failure: the autopilot does not count it as a retry and the
    /// stuck thresholds decide when it is really stuck. Always has <see cref="Ok"/> false.
    /// </summary>
    public bool Waiting { get; }

    public static ActionResult Success(string? reason = null) => new ActionResult(true, reason);
    public static ActionResult Fail(string reason) => new ActionResult(false, reason);

    /// <summary>See <see cref="Waiting"/>.</summary>
    public static ActionResult Wait(string reason) => new ActionResult(false, reason, true);

    public override string ToString() => Ok ? "ok" : (Waiting ? "wait:" : "fail:") + Reason;
}

/// <summary>
/// Everything HostGuard.Core needs from the game. Implemented by the mod's game layer
/// (GameApi). All calls happen on the game thread, from <see cref="HostGuardEngine.Tick"/>.
/// Action methods return <see cref="ActionResult"/> and should not throw; the core still
/// catches anything thrown and treats it as a failure.
/// </summary>
public interface IGameApi
{
    /// <summary>Read the current situation. Return null only if nothing at all could be read.</summary>
    GameSnapshot? GetSnapshot();

    GameVersions GetVersions();

    /// <summary>
    /// Game API names missing at startup (self-check), for the state file's <c>degraded</c> list.
    /// An entry equal to a rule action type (e.g. "skip_event") disables rules using that action.
    /// </summary>
    IReadOnlyList<string> Degraded { get; }

    /// <summary>Confirm the active menu the safe way known for that menu (e.g. OK on ShippingMenu).</summary>
    ActionResult ConfirmMenu();

    /// <summary>Close the active menu without confirming anything.</summary>
    ActionResult CloseMenu();

    ActionResult PressKey(GameKey key);

    /// <summary>Skip the current event. The core never calls this for festival events.</summary>
    ActionResult SkipEvent();

    /// <summary>Advance a plain dialogue box. The core never calls this while a question is up.</summary>
    ActionResult AdvanceDialogue();

    /// <summary>Pick answer <paramref name="index"/> (0-based, same order as QuestionChoices).</summary>
    ActionResult Choose(int index);

    ActionResult Warp(string location, int tileX, int tileY);

    /// <summary>Stand the host still at a tile; null location = the current location.</summary>
    ActionResult Park(string? location, int tileX, int tileY);

    /// <summary>Say a line in public chat as the host.</summary>
    ActionResult ChatSay(string text);

    /// <summary>Save the game now. The core only calls this with nobody online.</summary>
    ActionResult SaveNow();

    /// <summary>Set the host ready for a ready-check (null = every check the game layer thinks is safe).</summary>
    ActionResult ReadyHost(string? readyCheckName);

    ActionResult WarpHostToBed();

    /// <summary>Skip the festival countdown and start the main festival event now (same as chat !event).</summary>
    ActionResult StartFestivalEvent();

    /// <summary>TestMode only. Run one of the whitelisted SMAPI console commands.</summary>
    ActionResult TestConsole(string name, IReadOnlyList<string> args);

    /// <summary>TestMode only. Warp the host to bed and set sleep ready.</summary>
    ActionResult TestSleepHost();
}

/// <summary>Wall clock seam so tests can move time by hand.</summary>
public interface IClock
{
    DateTime UtcNow { get; }
}

public sealed class SystemClock : IClock
{
    public static readonly SystemClock Instance = new SystemClock();
    public DateTime UtcNow => DateTime.UtcNow;
}

/// <summary>Optional sink for admin-readable log lines (the mod forwards them to the SMAPI console).</summary>
public interface ICoreLogger
{
    void Info(string message);
    void Warn(string message);
    void Error(string message);
}

/// <summary>Discards everything.</summary>
public sealed class NullCoreLogger : ICoreLogger
{
    public static readonly NullCoreLogger Instance = new NullCoreLogger();
    public void Info(string message) { }
    public void Warn(string message) { }
    public void Error(string message) { }
}
