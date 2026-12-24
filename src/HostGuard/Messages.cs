// English announcement text adapted from JunimoServer (https://github.com/stardew-valley-dedicated-server/server)
// file mod/JunimoServer/Services/AlwaysOnServer/AlwaysOnFestivals.cs at commit 4e4e4eb.
// Copyright (c) 2024 Stardew Valley Dedicated Server - Team and Contributors; Copyright 2024 junimohost.
// Licensed under the MIT License; see THIRD_PARTY_NOTICES.md at the repository root.
// Changes: Chinese translations added; English is used only when Language=en.
// Copyright (c) 2026 Puppy Stardew Server Contributors.
namespace HostGuard;

/// <summary>Player-facing chat text. Chinese by default; "en" switches to English.</summary>
public class Messages
{
    private readonly bool _zh;

    public Messages(string language)
    {
        _zh = language != "en";
    }

    // {0} = minutes until the main event starts
    public string EggHunt => _zh ? "寻蛋比赛将在 {0:0.#} 分钟后开始。" : "The Egg Hunt will begin in {0:0.#} minutes.";
    public string FlowerDance => _zh ? "花舞节的舞会将在 {0:0.#} 分钟后开始。" : "The Flower Dance will begin in {0:0.#} minutes.";
    public string LuauSoup => _zh ? "夏威夷宴会的试汤将在 {0:0.#} 分钟后开始。" : "The Soup Tasting will begin in {0:0.#} minutes.";
    public string JellyDance => _zh ? "月光水母起舞将在 {0:0.#} 分钟后开始。" : "The Dance of the Moonlight Jellies will begin in {0:0.#} minutes.";
    public string GrangeJudging => _zh ? "农展评比将在 {0:0.#} 分钟后开始。" : "The Grange Judging will begin in {0:0.#} minutes.";
    public string IceFishing => _zh ? "冰钓比赛将在 {0:0.#} 分钟后开始。" : "The Ice Fishing Contest will begin in {0:0.#} minutes.";

    // {0} = minutes until everyone is sent home
    public string FestivalExitWarning => _zh
        ? "节日还剩 {0:0.#} 分钟，到时没离场的人会被自动送回家。"
        : "{0:0.#} minutes to the exit or everyone will be sent home.";
}
