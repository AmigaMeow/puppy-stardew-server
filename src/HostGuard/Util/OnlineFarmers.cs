// Adapted from JunimoServer (https://github.com/stardew-valley-dedicated-server/server)
// file mod/JunimoServer/Util/OnlineFarmers.cs at commit 4e4e4eb.
// Copyright (c) 2024 Stardew Valley Dedicated Server - Team and Contributors; Copyright 2024 junimohost.
// Licensed under the MIT License; see THIRD_PARTY_NOTICES.md at the repository root.
// Changes: namespace only.
using System.Linq;
using StardewValley;

namespace HostGuard.Util;

/// <summary>
/// "Players online besides the host". Do NOT use <c>Game1.otherFarmers.Count</c> for emptiness:
/// a disconnect during an active event only sets the isDisconnecting mark and the farmer is not
/// removed until the event ends, so the count never drops mid-event.
/// </summary>
public static class OnlineFarmers
{
    public static int CountOthers() =>
        Game1
            .getOnlineFarmers()
            .Count(f =>
                f.UniqueMultiplayerID != Game1.player.UniqueMultiplayerID
                && !Game1.Multiplayer.isDisconnecting(f)
            );
}
