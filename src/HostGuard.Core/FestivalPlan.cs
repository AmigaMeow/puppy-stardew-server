// Copyright (c) 2026 Puppy Stardew Server Contributors. MIT License.
using System;
using System.Globalization;

namespace HostGuard.Core;

/// <summary>Ready-check names the core knows by name.</summary>
public static class ReadyCheckNames
{
    public const string Sleep = "sleep";

    /// <summary>The game's "everyone at the festival entrance" check.</summary>
    public const string FestivalStart = "festivalStart";
}

/// <summary>
/// A festival's time window from the game's festival data (<c>Data/Festivals/&lt;season&gt;&lt;day&gt;</c>,
/// key <c>conditions</c>, e.g. <c>Town/900 1400</c>): players can go in from <see cref="Open"/> to
/// <see cref="Close"/> (game clock, HHMM).
/// </summary>
public sealed class FestivalWindow
{
    public FestivalWindow(string location, int open, int close)
    {
        Location = location;
        Open = open;
        Close = close;
    }

    public string Location { get; }
    public int Open { get; }
    public int Close { get; }

    public override string ToString() => $"{Location}/{Open} {Close}";
}

/// <summary>What the festival code should do about going in, from <see cref="FestivalPlan.DecideEntry"/>.</summary>
public enum FestivalEntryDecision
{
    /// <summary>Lead entry is off or cannot be worked out: keep the batch-1 rule (go in once the others are ready).</summary>
    Default,

    /// <summary>Festival policy is "skip": stay out.</summary>
    Skip,

    /// <summary>Already in the festival (or on the way): nothing to do.</summary>
    AlreadyIn,

    /// <summary>Nobody online (or the list cannot be read): do nothing, the game stays paused.</summary>
    NobodyOnline,

    /// <summary>Before the lead time: wait.</summary>
    TooEarly,

    /// <summary>
    /// The lead time has come, but the festival has not opened yet. The game turns away anyone who
    /// tries to go in now, so the host waits for the opening time.
    /// </summary>
    WaitForOpen,

    /// <summary>Players are online and the festival is open: the host goes in now.</summary>
    Enter,

    /// <summary>Past the closing time: going in no longer starts the festival.</summary>
    Closed,
}

/// <summary>
/// Pure festival timing and standing-tile logic (spec §7.7 items 2 and 4). The game layer reads
/// the clock, the festival data and the players; the decisions are made here so they can be tested.
/// </summary>
public static class FestivalPlan
{
    /// <summary>The game day starts at 6:00; nothing is earlier.</summary>
    public const int DayStart = 600;

    /// <summary>
    /// Parse a festival's <c>conditions</c> value: <c>&lt;location&gt;/&lt;open&gt; &lt;close&gt;</c>, e.g.
    /// <c>Town/900 1400</c>. Returns null when it does not have that shape or the times are not
    /// valid clock times with open before close.
    /// </summary>
    public static FestivalWindow? ParseConditions(string? conditions)
    {
        if (string.IsNullOrWhiteSpace(conditions))
        {
            return null;
        }
        var slash = conditions!.IndexOf('/');
        if (slash <= 0)
        {
            return null;
        }
        var location = conditions.Substring(0, slash).Trim();
        var times = conditions.Substring(slash + 1).Split(new[] { ' ' }, StringSplitOptions.RemoveEmptyEntries);
        if (location.Length == 0 || times.Length < 2
            || !int.TryParse(times[0], NumberStyles.None, CultureInfo.InvariantCulture, out var open)
            || !int.TryParse(times[1], NumberStyles.None, CultureInfo.InvariantCulture, out var close)
            || !IsClockTime(open) || !IsClockTime(close) || open >= close)
        {
            return null;
        }
        return new FestivalWindow(location, open, close);
    }

    /// <summary>HHMM with minutes 00–59, from 0000 to 2600 (the game's clock runs past midnight to 2:00).</summary>
    public static bool IsClockTime(int hhmm) => hhmm >= 0 && hhmm <= 2600 && hhmm % 100 < 60;

    /// <summary>Add game minutes to an HHMM clock time (negative = earlier). Never earlier than 6:00.</summary>
    public static int AddMinutes(int hhmm, int minutes)
    {
        int total = hhmm / 100 * 60 + hhmm % 100 + minutes;
        int min = DayStart / 100 * 60;
        if (total < min)
        {
            total = min;
        }
        return total / 60 * 100 + total % 60;
    }

    /// <summary>The clock time from which the host may go in: <paramref name="leadMinutes"/> before the opening time.</summary>
    public static int LeadStart(FestivalWindow window, int leadMinutes) => AddMinutes(window.Open, -Math.Max(0, leadMinutes));

    /// <summary>
    /// Spec §7.7 item 2: whether the host should go into today's festival on its own now.
    /// <paramref name="othersOnline"/> null = the player list could not be read (counts as nobody,
    /// so nothing is done on a guess). <paramref name="window"/> null = the festival data could not
    /// be read: <see cref="FestivalEntryDecision.Default"/>, the batch-1 rule still applies.
    /// </summary>
    public static FestivalEntryDecision DecideEntry(int leadMinutes, int? timeOfDay, FestivalWindow? window, int? othersOnline,
        string? festivalPolicy, bool inFestivalOrWarping)
    {
        if (leadMinutes <= 0 || window == null || timeOfDay == null)
        {
            return FestivalEntryDecision.Default;
        }
        if (festivalPolicy == PolicyValues.Skip)
        {
            return FestivalEntryDecision.Skip;
        }
        if (inFestivalOrWarping)
        {
            return FestivalEntryDecision.AlreadyIn;
        }
        if (othersOnline == null || othersOnline.Value <= 0)
        {
            return FestivalEntryDecision.NobodyOnline;
        }
        var now = timeOfDay.Value;
        if (now > window.Close)
        {
            return FestivalEntryDecision.Closed;
        }
        if (now < LeadStart(window, leadMinutes))
        {
            return FestivalEntryDecision.TooEarly;
        }
        if (now < window.Open)
        {
            return FestivalEntryDecision.WaitForOpen;
        }
        return FestivalEntryDecision.Enter;
    }

    /// <summary>
    /// Spec §7.7 item 4: the tile the host should stand on in this festival, or null (do not move
    /// the host). A per-festival entry wins over <see cref="FestivalConfig.ParkTile"/>. Expects a
    /// config that went through <see cref="CoreConfig.Normalize"/> (lower-case IDs, valid tiles).
    /// </summary>
    public static FestivalTile? ParkTileFor(FestivalConfig? config, string? festivalId)
    {
        if (config == null)
        {
            return null;
        }
        var id = (festivalId ?? "").Trim().ToLowerInvariant();
        if (id.Length > 0 && config.ParkTileByFestival != null && config.ParkTileByFestival.TryGetValue(id, out var tile)
            && tile != null && tile.IsValid())
        {
            return tile;
        }
        return config.ParkTile != null && config.ParkTile.IsValid() ? config.ParkTile : null;
    }
}
