// Adapted from JunimoServer (https://github.com/stardew-valley-dedicated-server/server)
// file mod/JunimoServer/Services/AlwaysOnServer/AlwaysOn.cs (HandleDialogueBox,
// HandleSkippableEvent) at commit 4e4e4eb.
// Copyright (c) 2024 Stardew Valley Dedicated Server - Team and Contributors; Copyright 2024 junimohost.
// Licensed under the MIT License; see THIRD_PARTY_NOTICES.md at the repository root.
// Changes: split into its own class with config switches; adds a per-event log throttle;
// event skipping is off when the startup self-check did not find Event.eventFinished.
// Copyright (c) 2026 Puppy Stardew Server Contributors.
using StardewModdingAPI;
using StardewValley;
using StardewValley.Menus;

namespace HostGuard.Events;

/// <summary>
/// Keeps the host from sitting in a cutscene or a dialogue box nobody will click. Unlike the
/// bundled AutoHideHost (which only skips events the game marks skippable), this also skips
/// non-skippable events, the ones Puppy's KNOWN_ISSUES lists as freezing the session. Festivals
/// and weddings are never skipped: <see cref="Festivals.FestivalHandler"/> and
/// <see cref="WeddingHandler"/> handle them so players can take part.
/// </summary>
public class EventSkipper
{
    private readonly IModHelper _helper;
    private readonly IMonitor _monitor;
    private readonly ModConfig _config;
    private string _lastLoggedEventId;

    /// <summary>
    /// HostGuard addition: false when the startup self-check did not find <c>Event.eventFinished</c>.
    /// Events are then not skipped (without the flag an event that already ended would be skipped
    /// again every second); dialogue boxes are still clicked.
    /// </summary>
    public bool EventSkippingSupported { get; set; } = true;

    public EventSkipper(IModHelper helper, IMonitor monitor, ModConfig config)
    {
        _helper = helper;
        _monitor = monitor;
        _config = config;
    }

    /// <summary>Call once per second while a world is loaded on the host.</summary>
    public void OnOneSecond()
    {
        if (_config.DismissDialogues)
        {
            HandleDialogueBox();
        }

        if (_config.SkipEvents && EventSkippingSupported)
        {
            HandleEvent();
        }
    }

    /// <summary>Skip random dialogs (e.g. "no mail").</summary>
    private void HandleDialogueBox()
    {
        if (Game1.activeClickableMenu is not DialogueBox)
        {
            return;
        }

        _monitor.Log("[HostGuard] 自动点掉对话框", LogLevel.Trace);
        Game1.activeClickableMenu.receiveLeftClick(10, 10);
    }

    private void HandleEvent()
    {
        var ev = Game1.CurrentEvent;
        if (ev == null || ev.isFestival || ev.isWedding)
        {
            return;
        }

        bool skipped = ev.skipped;
        bool finished = _helper.Reflection.GetField<bool>(ev, "eventFinished").GetValue();
        if (skipped || finished)
        {
            return;
        }

        if (_lastLoggedEventId != ev.id)
        {
            _lastLoggedEventId = ev.id;
            _monitor.Log($"[HostGuard] 跳过房主身上的事件 {ev.id}（skippable={ev.skippable}）", LogLevel.Info);
        }

        ev.skipEvent();
        ev.receiveMouseClick(1, 2);
    }
}
