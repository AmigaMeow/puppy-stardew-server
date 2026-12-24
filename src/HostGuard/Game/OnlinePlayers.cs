// Copyright (c) 2026 Puppy Stardew Server Contributors. MIT License.
// The "online, not disconnecting" filter follows JunimoServer's mod/JunimoServer/Util/OnlineFarmers.cs
// at commit 4e4e4eb (Copyright (c) 2024 Stardew Valley Dedicated Server - Team and Contributors;
// Copyright 2024 junimohost; MIT, see THIRD_PARTY_NOTICES.md); the peer-event tracking is new.
using System.Collections.Generic;
using System.Linq;
using HostGuard.Core;
using StardewValley;

namespace HostGuard.Game;

/// <summary>
/// Who is really online besides the host. A farmhand that disconnects during an event stays in
/// <c>Game1.getOnlineFarmers()</c> until the event ends, only marked as disconnecting; some
/// disconnects are not even marked right away. So a player is left out when the game marks them
/// as disconnecting, or when SMAPI raised PeerDisconnected for them and no PeerConnected since.
/// </summary>
public sealed class OnlinePlayers
{
    private readonly HashSet<long> _left = new HashSet<long>();

    /// <summary>SMAPI PeerConnected (game thread).</summary>
    public void OnConnected(long playerId) => _left.Remove(playerId);

    /// <summary>SMAPI PeerDisconnected (game thread).</summary>
    public void OnDisconnected(long playerId) => _left.Add(playerId);

    /// <summary>New save or back to title: nobody is connected.</summary>
    public void Reset() => _left.Clear();

    /// <summary>Real players online, host excluded. Game thread only.</summary>
    public List<PlayerInfo> Read()
    {
        var hostId = Game1.player.UniqueMultiplayerID;
        return Game1.getOnlineFarmers()
            .Where(f => f != null
                && f.UniqueMultiplayerID != hostId
                && !_left.Contains(f.UniqueMultiplayerID)
                && !Game1.Multiplayer.isDisconnecting(f))
            .Select(f => new PlayerInfo { Name = f.Name ?? "", Id = f.UniqueMultiplayerID })
            .ToList();
    }

    /// <summary>Count of <see cref="Read"/>, for the batch-1 festival code.</summary>
    public int Count() => Read().Count;
}
