// Adapted from JunimoServer (https://github.com/stardew-valley-dedicated-server/server)
// file mod/JunimoServer/Util/SaveNow.cs at commit 4e4e4eb.
// Copyright (c) 2024 Stardew Valley Dedicated Server - Team and Contributors; Copyright 2024 junimohost.
// MIT License; see THIRD_PARTY_NOTICES.md at the repository root.
// Changes: uses Game1.Multiplayer instead of a reflection accessor; adds HostGuard's own
// safety checks (no event, no day transition, no ready-check dialog) and returns a short
// machine-readable reason instead of a log string.
// Copyright (c) 2026 Puppy Stardew Server Contributors.
using StardewValley;
using StardewValley.Menus;

namespace HostGuard.Util;

/// <summary>
/// Synchronous, day-preserving save (the same two steps the end-of-day save takes:
/// <c>saveFarmhands()</c>, then run <c>SaveGame.getSaveEnumerator()</c> to the end on the game
/// thread). Callers must only use it with nobody online: with farmhands connected,
/// <c>saveFarmhands</c> resets their state outside the sleep handshake (JunimoServer's note).
/// HostGuard.Core already refuses <c>save_now</c> while players are online.
/// </summary>
public static class SaveNow
{
    /// <summary>Must run on the game thread. Returns null on success, else a short reason.</summary>
    public static string TrySave()
    {
        // 3 = the game's "playing" mode (JunimoServer compares with the literal too).
        if (Game1.gameMode != 3 || !Game1.IsMasterGame)
        {
            return "not_loaded";
        }
        if (Game1.CurrentEvent != null || Game1.eventUp)
        {
            return "in_event";
        }
        if (Game1.activeClickableMenu is ReadyCheckDialog or ShippingMenu or SaveGameMenu)
        {
            return "day_transition";
        }
        if (Game1.newDaySync != null && Game1.newDaySync.hasInstance() && !Game1.newDaySync.hasFinished())
        {
            return "day_transition";
        }

        Game1.Multiplayer.saveFarmhands();
        var save = SaveGame.getSaveEnumerator();
        while (save.MoveNext())
        {
        }
        return null;
    }
}
