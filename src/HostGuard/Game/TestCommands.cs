// Copyright (c) 2026 Puppy Stardew Server Contributors. MIT License.
// Behaviour modelled on the world_setday / world_setseason / world_setyear / world_settime /
// world_freezetime commands of SMAPI's bundled Console Commands mod (Pathoschild/SMAPI,
// https://github.com/Pathoschild/SMAPI, LGPL-3.0; see THIRD_PARTY_NOTICES.md). This file is
// HostGuard's own code with its own checks and wording; the few statements that set the same
// game fields (date, DaysPlayed, clock) are the plain way to make that change in the game.
using System;
using System.Collections.Generic;
using System.Globalization;
using HostGuard.Core;
using StardewModdingAPI.Utilities;
using StardewValley;

namespace HostGuard.Game;

/// <summary>
/// The whitelisted e2e fixture commands for <c>test_console</c> (TestMode only).
///
/// The contract says these go through <c>helper.ConsoleCommands.Trigger</c>, but SMAPI 4 removed
/// <c>ICommandHelper.Trigger</c> (it only has <c>Add</c>), and SMAPI offers no other public way to
/// run another mod's console command. So HostGuard does the same small date/time changes itself,
/// with the same names, argument ranges and effect as SMAPI's bundled Console Commands mod
/// (world_setday / world_setseason / world_setyear / world_settime / world_freezetime).
/// Differences: world_settime only moves time forward (running the game's ten-minute update for
/// each step); world_freezetime needs its argument (1 = freeze, 0 = resume).
/// </summary>
public sealed class TestCommands
{
    private static readonly string[] Seasons = { "spring", "summer", "fall", "winter" };

    /// <summary>Time of day held by world_freezetime, or null when not frozen.</summary>
    public int? FrozenTime { get; private set; }

    /// <summary>Call every update tick: keeps the clock still while frozen.</summary>
    public void OnUpdateTicked()
    {
        if (FrozenTime != null)
        {
            Game1.timeOfDay = FrozenTime.Value;
        }
    }

    /// <summary>Back to title or a new save: stop holding the clock.</summary>
    public void Reset() => FrozenTime = null;

    public ActionResult Run(string name, IReadOnlyList<string> args)
    {
        if (args == null || args.Count < 1)
        {
            return ActionResult.Fail("bad_args");
        }
        var a0 = (args[0] ?? "").Trim().ToLowerInvariant();
        switch (name)
        {
            case "world_setday":
                if (!TryInt(a0, 1, 28, out var day))
                {
                    return ActionResult.Fail("bad_args");
                }
                Game1.dayOfMonth = day;
                Game1.stats.DaysPlayed = (uint)SDate.Now().DaysSinceStart;
                return ActionResult.Success();

            case "world_setseason":
                if (Array.IndexOf(Seasons, a0) < 0)
                {
                    return ActionResult.Fail("bad_args");
                }
                Game1.currentSeason = a0;
                Game1.setGraphicsForSeason();
                Game1.stats.DaysPlayed = (uint)SDate.Now().DaysSinceStart;
                return ActionResult.Success();

            case "world_setyear":
                if (!TryInt(a0, 1, 1000, out var year))
                {
                    return ActionResult.Fail("bad_args");
                }
                Game1.year = year;
                Game1.stats.DaysPlayed = (uint)SDate.Now().DaysSinceStart;
                return ActionResult.Success();

            case "world_settime":
                if (!TryInt(a0, 600, 2600, out var time) || time % 100 >= 60 || time % 10 != 0)
                {
                    return ActionResult.Fail("bad_args");
                }
                if (time < Game1.timeOfDay)
                {
                    return ActionResult.Fail("backwards_not_supported");
                }
                // One ten-minute update per step, like the game's own clock (NPC schedules move too).
                for (int guard = 0; Game1.timeOfDay < time && guard < 200; guard++)
                {
                    Game1.performTenMinuteClockUpdate();
                }
                if (FrozenTime != null)
                {
                    FrozenTime = Game1.timeOfDay;
                }
                return ActionResult.Success();

            case "world_freezetime":
                if (a0 == "1")
                {
                    FrozenTime = Game1.timeOfDay;
                    return ActionResult.Success();
                }
                if (a0 == "0")
                {
                    FrozenTime = null;
                    return ActionResult.Success();
                }
                return ActionResult.Fail("bad_args");
        }
        return ActionResult.Fail("not_whitelisted");
    }

    private static bool TryInt(string s, int min, int max, out int value) =>
        int.TryParse(s, NumberStyles.Integer, CultureInfo.InvariantCulture, out value) && value >= min && value <= max;
}
