// Festival countdown/timeout settings adapted from JunimoServer (https://github.com/stardew-valley-dedicated-server/server)
// file mod/JunimoServer/Services/AlwaysOnServer/AlwaysOnConfig.cs at commit 4e4e4eb.
// Copyright (c) 2024 Stardew Valley Dedicated Server - Team and Contributors; Copyright 2024 junimohost.
// Licensed under the MIT License; see THIRD_PARTY_NOTICES.md at the repository root.
// Changes: HostGuard switches and environment-variable overrides added; the "full version"
// config groups (Monitor, Policy, Autopilot, ...) come from HostGuard.Core's CoreConfig.
// Copyright (c) 2026 Puppy Stardew Server Contributors.
using System;
using HostGuard.Core;

namespace HostGuard;

/// <summary>
/// HostGuard settings. Read from Mods/HostGuard/config.json; the environment variables
/// listed on each property override the file (so docker-compose/.env can drive them).
/// The batch-1 switches are the flat properties below; the new groups (Monitor, Policy,
/// Autopilot, Thresholds, Recovery, SafeMode, Chat, Ipc, Log, TestMode) are inherited from
/// <see cref="CoreConfig"/> so they sit in the same config.json with the contract's defaults.
/// </summary>
public class ModConfig : CoreConfig
{
    /// <summary>Load the save straight into co-op hosting when the title screen appears. Env: HOSTGUARD_AUTOLOAD.</summary>
    public bool AutoLoad { get; set; } = true;

    /// <summary>Save folder to load. The SAVE_NAME env var wins when set; empty = Saves/.selected_save, then newest save.</summary>
    public string SaveName { get; set; } = "";

    /// <summary>Seconds to wait on the title screen before loading (lets other mods finish starting).</summary>
    public int AutoLoadDelaySeconds { get; set; } = 3;

    /// <summary>Also auto-load if the game returns to the title screen later. Off so an admin can use VNC to create a farm.</summary>
    public bool ReloadOnReturnToTitle { get; set; } = false;

    /// <summary>Skip cutscenes on the host, including non-skippable ones (never festivals or weddings). Env: HOSTGUARD_SKIP_EVENTS.</summary>
    public bool SkipEvents { get; set; } = true;

    /// <summary>
    /// Click through plain dialogue boxes on the host once per second. Turned off automatically
    /// (in memory, not in the file) while Monitor.Enabled and Autopilot.Enabled are both on,
    /// because the autopilot then advances dialogue itself (rule R2); two clickers would double the input.
    /// </summary>
    public bool DismissDialogues { get; set; } = true;

    /// <summary>Ready the host for the wedding wait step and end its ceremony copy. Env: HOSTGUARD_WEDDINGS.</summary>
    public bool HandleWeddings { get; set; } = true;

    /// <summary>Run festivals for players (warp in, start main event, leave). Env: HOSTGUARD_FESTIVALS.</summary>
    public bool Festivals { get; set; } = true;

    /// <summary>Chat language for announcements: "zh" or "en". Env: HOSTGUARD_LANG.</summary>
    public string Language { get; set; } = "zh";

    public int EggHuntCountdownSeconds { get; set; } = 300;
    public int FlowerDanceCountdownSeconds { get; set; } = 300;
    public int LuauSoupCountdownSeconds { get; set; } = 300;
    public int JellyDanceCountdownSeconds { get; set; } = 300;
    public int GrangeDisplayCountdownSeconds { get; set; } = 300;
    public int IceFishingCountdownSeconds { get; set; } = 300;

    public int FestivalExitWarningSeconds { get; set; } = 120;

    public int EggFestivalTimeOutSeconds { get; set; } = 2000;
    public int FlowerDanceTimeOutSeconds { get; set; } = 2000;
    public int LuauTimeOutSeconds { get; set; } = 2000;
    public int DanceOfJelliesTimeOutSeconds { get; set; } = 2000;
    public int FairTimeOutSeconds { get; set; } = 2000;
    public int SpiritsEveTimeOutSeconds { get; set; } = 2000;
    public int FestivalOfIceTimeOutSeconds { get; set; } = 2000;
    public int WinterStarTimeOutSeconds { get; set; } = 2000;

    /// <summary>
    /// Longest time the batch-1 festival code may keep a normal festival going: for festivals
    /// whose timeout starts after the main event, countdown plus timeout; for the fair (timeout
    /// from entry) the longer of the two; for festivals with no main event, the timeout. Null
    /// when Festivals is off (then nothing ends a festival by itself, so there is no floor).
    /// CoreConfig.Normalize keeps Thresholds.FestivalMaxSeconds above this plus a margin.
    /// </summary>
    protected override int? LongestFestivalRunSeconds()
    {
        if (!Festivals)
        {
            return null;
        }
        static long N(int v) => Math.Max(0, v);
        long longest = 0;
        void Take(long v) => longest = Math.Max(longest, v);
        Take(N(EggHuntCountdownSeconds) + N(EggFestivalTimeOutSeconds));
        Take(N(FlowerDanceCountdownSeconds) + N(FlowerDanceTimeOutSeconds));
        Take(N(LuauSoupCountdownSeconds) + N(LuauTimeOutSeconds));
        Take(N(JellyDanceCountdownSeconds) + N(DanceOfJelliesTimeOutSeconds));
        Take(N(IceFishingCountdownSeconds) + N(FestivalOfIceTimeOutSeconds));
        Take(Math.Max(N(GrangeDisplayCountdownSeconds), N(FairTimeOutSeconds)));
        Take(N(SpiritsEveTimeOutSeconds));
        Take(N(WinterStarTimeOutSeconds));
        return (int)Math.Min(longest, int.MaxValue);
    }

    /// <summary>Apply environment-variable overrides on top of config.json.</summary>
    public void ApplyEnvironment()
    {
        AutoLoad = EnvBool("HOSTGUARD_AUTOLOAD", AutoLoad);
        SkipEvents = EnvBool("HOSTGUARD_SKIP_EVENTS", SkipEvents);
        HandleWeddings = EnvBool("HOSTGUARD_WEDDINGS", HandleWeddings);
        Festivals = EnvBool("HOSTGUARD_FESTIVALS", Festivals);

        var lang = Environment.GetEnvironmentVariable("HOSTGUARD_LANG");
        if (!string.IsNullOrWhiteSpace(lang))
        {
            Language = lang;
        }
        Language = string.IsNullOrWhiteSpace(Language) ? "zh" : Language.Trim().ToLowerInvariant();

        // SAVE_NAME priority (docs/hostguard v2, README): the SAVE_NAME environment variable,
        // when set and not empty, wins over config.json's SaveName, like every other HOSTGUARD_*
        // variable. An empty or unset SAVE_NAME leaves the config value alone.
        var saveName = Environment.GetEnvironmentVariable("SAVE_NAME");
        if (!string.IsNullOrWhiteSpace(saveName))
        {
            SaveName = saveName.Trim();
        }
        SaveName = (SaveName ?? "").Trim();
    }

    /// <summary>
    /// The batch-1 dialogue clicker would double the autopilot's R2 input; turn it off in memory
    /// while the autopilot runs. Returns true when it was turned off.
    /// </summary>
    public bool ApplyAutopilotOverrides()
    {
        if (DismissDialogues && Monitor != null && Monitor.Enabled && Autopilot != null && Autopilot.Enabled)
        {
            DismissDialogues = false;
            return true;
        }
        return false;
    }

    private static bool EnvBool(string name, bool fallback)
    {
        var raw = Environment.GetEnvironmentVariable(name);
        if (string.IsNullOrWhiteSpace(raw))
        {
            return fallback;
        }

        return raw.Trim().ToLowerInvariant() switch
        {
            "1" or "true" or "yes" or "on" => true,
            "0" or "false" or "no" or "off" => false,
            _ => fallback,
        };
    }
}
