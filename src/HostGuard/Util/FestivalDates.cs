// Adapted from JunimoServer (https://github.com/stardew-valley-dedicated-server/server)
// files mod/JunimoServer/Util/SDateHelper.cs and SDateExtensions.cs at commit 4e4e4eb.
// Copyright (c) 2024 Stardew Valley Dedicated Server - Team and Contributors; Copyright 2024 junimohost.
// Licensed under the MIT License; see THIRD_PARTY_NOTICES.md at the repository root.
// Changes: merged the two files, kept only the festival-day checks.
using StardewModdingAPI.Utilities;

namespace HostGuard.Util;

public static class FestivalDates
{
    private static readonly SDate EggFestival = new(13, "spring");
    private static readonly SDate FlowerDance = new(24, "spring");
    private static readonly SDate Luau = new(11, "summer");
    private static readonly SDate DanceOfJellies = new(28, "summer");
    private static readonly SDate StardewValleyFair = new(16, "fall");
    private static readonly SDate SpiritsEve = new(27, "fall");
    private static readonly SDate FestivalOfIce = new(8, "winter");
    private static readonly SDate FeastOfWinterStar = new(25, "winter");

    private static bool IsToday(SDate festival)
    {
        var now = SDate.Now();
        return now.Day == festival.Day && now.Season == festival.Season;
    }

    public static bool IsEggFestivalToday() => IsToday(EggFestival);
    public static bool IsFlowerDanceToday() => IsToday(FlowerDance);
    public static bool IsLuauToday() => IsToday(Luau);
    public static bool IsDanceOfJelliesToday() => IsToday(DanceOfJellies);
    public static bool IsStardewValleyFairToday() => IsToday(StardewValleyFair);
    public static bool IsSpiritsEveToday() => IsToday(SpiritsEve);
    public static bool IsFestivalOfIceToday() => IsToday(FestivalOfIce);
    public static bool IsFeastOfWinterStarToday() => IsToday(FeastOfWinterStar);
}
