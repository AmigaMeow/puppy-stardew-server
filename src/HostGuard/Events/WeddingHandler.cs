// Adapted from JunimoServer (https://github.com/stardew-valley-dedicated-server/server)
// files mod/JunimoServer/Services/AlwaysOnServer/AlwaysOn.cs (HandleWeddingEvent,
// StartNextQueuedWeddingIfIdle, OthersReadyForWedding) and
// mod/JunimoServer.Shared/WeddingEvent.cs (ExtractWaitGate) at commit 4e4e4eb.
// Copyright (c) 2024 Stardew Valley Dedicated Server - Team and Contributors; Copyright 2024 junimohost.
// Licensed under the MIT License; see THIRD_PARTY_NOTICES.md at the repository root.
// Changes: no warp to the Farm park spot after the last wedding (Puppy's AutoHideHost owns
// where the host stands); merged into one class.
// Copyright (c) 2026 Puppy Stardew Server Contributors.
using System;
using StardewModdingAPI;
using StardewValley;

namespace HostGuard.Events;

/// <summary>
/// A wedding is non-skippable and ends with a "wait for all players" step that counts the host.
/// Skipping it jumps the host past that step, so clients hang at "Waiting for players (N/M)".
/// Instead the host readies its slot once the other players are ready (or after a short
/// backstop), then ends its own copy of the ceremony with the game's own end-wedding behaviour.
/// </summary>
public class WeddingHandler
{
    // End the host's ceremony anyway after this long once a co-participant has joined the gate,
    // so a client stuck on its own copy can't hold the server open.
    private const double WeddingEndBackstopSeconds = 20.0;

    private readonly IMonitor _monitor;
    private DateTime? _weddingStartTime;

    // Keyed on the gate id (weddingEnd<farmerId>), not a bool, so the next same-day wedding
    // (a different gate) is still handled.
    private string _handledWeddingGate;

    public WeddingHandler(IMonitor monitor)
    {
        _monitor = monitor;
    }

    /// <summary>Call every tick while a world is loaded on the host (time is frozen during a wedding).</summary>
    public void OnTick()
    {
        var ev = Game1.CurrentEvent;
        if (ev == null || !ev.isWedding)
        {
            _weddingStartTime = null;
            _handledWeddingGate = null;
            StartNextQueuedWeddingIfIdle();
            return;
        }

        var gate = ExtractWaitGate(ev);
        if (gate == null || gate == _handledWeddingGate)
        {
            return;
        }

        _weddingStartTime ??= DateTime.UtcNow;

        // The backstop must not fire until a co-participant has joined the gate (required > 1):
        // readying while the host is the only required farmer would lock the gate at 1/1.
        var othersReady = OthersReadyForWedding(gate);
        var backstopElapsed =
            Game1.netReady.GetNumberRequired(gate) > 1
            && (DateTime.UtcNow - _weddingStartTime.Value).TotalSeconds >= WeddingEndBackstopSeconds;

        if (!othersReady && !backstopElapsed)
        {
            return;
        }

        Game1.netReady.SetLocalReady(gate, true);

        // Runs the real wedding end behaviours (spouse warped home, after-wedding dialogue
        // queued, exitEvent). A bare skipEvent() would skip the spouse warp.
        ev.endBehaviors(new[] { "End", "wedding" }, Game1.currentLocation);

        // Tear the ceremony down the way skipEvent() cleans up an event nobody watches, so the
        // host doesn't strand on the black fade of the ceremony map. Clear the fade before
        // eventFinished() so its warp resolves in place.
        Game1.exitActiveMenu();
        Game1.dialogueUp = false;
        Game1.dialogueTyping = false;
        Game1.pauseTime = 0f;
        Game1.player.Halt();
        Game1.fadeClear();
        if (Game1.eventOver)
        {
            Game1.eventFinished();
        }
        Game1.fadeClear();
        Game1.fadeToBlackAlpha = 0f;

        _handledWeddingGate = gate;
        _weddingStartTime = null;
        _monitor.Log(
            $"[HostGuard] 婚礼等待点 [{gate}] 已就绪（{(othersReady ? "其他玩家已就绪" : "超时兜底")}），房主这边的婚礼已结束。",
            LogLevel.Info
        );
    }

    /// <summary>
    /// Vanilla only starts weddings on location entry, so on a multi-wedding day the next
    /// ceremony can stall unstarted after the first ends. Re-run checkForEvents when idle
    /// (vanilla's own guard makes it a no-op if a wedding is already up).
    /// </summary>
    private static void StartNextQueuedWeddingIfIdle()
    {
        if (
            !Game1.eventUp
            && Game1.weddingsToday is { Count: > 0 }
            && Game1.CurrentEvent == null
            && Game1.currentLocation is { IsTemporary: false }
        )
        {
            Game1.currentLocation.checkForEvents();
        }
    }

    /// <summary>Every other connected player has readied the gate (ready = required − 1).</summary>
    private static bool OthersReadyForWedding(string gate)
    {
        int ready = Game1.netReady.GetNumberReady(gate);
        if (ready <= 0 || Game1.netReady.IsReady(gate))
        {
            return false;
        }

        return ready >= Game1.netReady.GetNumberRequired(gate) - 1;
    }

    /// <summary>Parse the <c>waitForOtherPlayers &lt;gateId&gt;</c> gate from the wedding's commands.</summary>
    private static string ExtractWaitGate(Event ev)
    {
        var commands = ev?.eventCommands;
        if (commands == null)
        {
            return null;
        }

        foreach (var line in commands)
        {
            if (string.IsNullOrWhiteSpace(line))
            {
                continue;
            }

            var tokens = ArgUtility.SplitBySpace(line);
            if (
                tokens.Length >= 2
                && string.Equals(tokens[0], "waitForOtherPlayers", StringComparison.OrdinalIgnoreCase)
                && !string.IsNullOrWhiteSpace(tokens[1])
            )
            {
                return tokens[1];
            }
        }

        return null;
    }
}
