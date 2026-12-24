// Adapted from JunimoServer (https://github.com/stardew-valley-dedicated-server/server)
// files mod/JunimoServer/Services/ChatCommands/ChatWatcher.cs (receiveChatMessage_Postfix) and
// mod/JunimoServer/Services/ChatCommands/ChatCommands.cs (the Harmony patch on
// ChatBox.receiveChatMessage) at commit 4e4e4eb.
// Copyright (c) 2024 Stardew Valley Dedicated Server - Team and Contributors; Copyright 2024 junimohost.
// MIT License; see THIRD_PARTY_NOTICES.md at the repository root.
// Changes: the postfix only queues plain chat lines from other players (never the host's own
// lines) and never throws; HostGuard.Core parses and answers them on the next update tick.
// Copyright (c) 2026 Puppy Stardew Server Contributors.
using System;
using System.Collections.Generic;
using HarmonyLib;
using StardewValley;
using StardewValley.Menus;

namespace HostGuard.Game;

/// <summary>
/// Receives in-game chat on the host. SMAPI has no chat event, so (like JunimoServer) a Harmony
/// postfix on <c>ChatBox.receiveChatMessage</c> sees every chat line the host's chat box
/// receives. Lines are queued and handed to HostGuard.Core from the update loop.
/// </summary>
public static class ChatHook
{
    /// <summary>A queued chat line from another player.</summary>
    public readonly struct Line
    {
        public Line(long playerId, string playerName, string text)
        {
            PlayerId = playerId;
            PlayerName = playerName;
            Text = text;
        }

        public long PlayerId { get; }
        public string PlayerName { get; }
        public string Text { get; }
    }

    /// <summary>More than this many unhandled lines: drop new ones (chat flood protection).</summary>
    private const int MaxQueued = 100;

    /// <summary>Chat kind 0 is an ordinary chat message (1 error, 2 notification, 3 private).</summary>
    private const int ChatKindMessage = 0;

    private static readonly object Sync = new object();
    private static readonly Queue<Line> Pending = new Queue<Line>();

    /// <summary>True once the Harmony patch is in place.</summary>
    public static bool Installed { get; private set; }

    /// <summary>Patch ChatBox.receiveChatMessage. Returns null on success, else the error text.</summary>
    public static string Install(string harmonyId)
    {
        try
        {
            var original = AccessTools.Method(typeof(ChatBox), nameof(ChatBox.receiveChatMessage));
            if (original == null)
            {
                return "ChatBox.receiveChatMessage not found";
            }
            var harmony = new Harmony(harmonyId);
            harmony.Patch(original, postfix: new HarmonyMethod(typeof(ChatHook), nameof(ReceiveChatMessagePostfix)));
            Installed = true;
            return null;
        }
        catch (Exception ex)
        {
            return ex.GetType().Name + ": " + ex.Message;
        }
    }

    /// <summary>Take every queued line (oldest first).</summary>
    public static List<Line> Drain()
    {
        lock (Sync)
        {
            var list = new List<Line>(Pending);
            Pending.Clear();
            return list;
        }
    }

    /// <summary>Forget queued lines (e.g. when returning to the title screen).</summary>
    public static void Clear()
    {
        lock (Sync)
        {
            Pending.Clear();
        }
    }

    /// <summary>
    /// Harmony postfix. The parameter names must equal the original method's parameter names
    /// (Harmony matches them by name); they are the ones JunimoServer uses.
    /// </summary>
    public static void ReceiveChatMessagePostfix(long sourceFarmer, int chatKind, LocalizedContentManager.LanguageCode language, string message)
    {
        try
        {
            if (chatKind != ChatKindMessage || string.IsNullOrWhiteSpace(message) || Game1.player == null)
            {
                return;
            }
            if (sourceFarmer == Game1.player.UniqueMultiplayerID)
            {
                return; // the host's own lines (including HostGuard's replies)
            }
            var sender = Game1.GetPlayer(sourceFarmer, onlyOnline: true);
            if (sender == null)
            {
                return; // ignore lines from offline / synthetic farmer IDs
            }
            var name = sender.Name ?? "";
            lock (Sync)
            {
                if (Pending.Count < MaxQueued)
                {
                    Pending.Enqueue(new Line(sourceFarmer, name, message));
                }
            }
        }
        catch
        {
            // Never break the game's chat handling.
        }
    }
}
