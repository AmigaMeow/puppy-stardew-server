// Adapted from JunimoServer (https://github.com/stardew-valley-dedicated-server/server)
// files mod/JunimoServer/Util/ChatLanguageDetector.cs and ModHelperExtensions.cs
// (SendPublicMessage) at commit 4e4e4eb.
// Copyright (c) 2024 Stardew Valley Dedicated Server - Team and Contributors; Copyright 2024 junimohost.
// Licensed under the MIT License; see THIRD_PARTY_NOTICES.md at the repository root.
// Changes: merged into one helper; uses Game1.Multiplayer directly.
using StardewValley;

namespace HostGuard.Util;

public static class Chat
{
    /// <summary>Send a chat line to every player, tagged with a language whose font can draw it.</summary>
    public static void SendPublic(string message)
    {
        Game1.Multiplayer.sendChatMessage(DetectLanguage(message), message, Multiplayer.AllPlayers);
    }

    /// <summary>
    /// Pick the chat LanguageCode whose baked font covers the message's script, so the receiving
    /// client renders CJK text instead of boxes. Latin text resolves to en.
    /// </summary>
    public static LocalizedContentManager.LanguageCode DetectLanguage(string text)
    {
        if (string.IsNullOrEmpty(text))
        {
            return LocalizedContentManager.LanguageCode.en;
        }

        bool hasCyrillic = false, hasHangul = false, hasKana = false, hasHan = false, hasThai = false;

        foreach (var c in text)
        {
            if (c >= 0x0400 && c <= 0x04FF)
            {
                hasCyrillic = true;
            }
            else if ((c >= 0xAC00 && c <= 0xD7A3) || (c >= 0x1100 && c <= 0x11FF))
            {
                hasHangul = true;
            }
            else if ((c >= 0x3040 && c <= 0x309F) || (c >= 0x30A0 && c <= 0x30FF))
            {
                hasKana = true;
            }
            else if (c >= 0x4E00 && c <= 0x9FFF)
            {
                hasHan = true;
            }
            else if (c >= 0x0E00 && c <= 0x0E7F)
            {
                hasThai = true;
            }
        }

        // Kana outranks Han: Han is shared by Japanese and Chinese.
        if (hasKana) return LocalizedContentManager.LanguageCode.ja;
        if (hasHangul) return LocalizedContentManager.LanguageCode.ko;
        if (hasCyrillic) return LocalizedContentManager.LanguageCode.ru;
        if (hasThai) return LocalizedContentManager.LanguageCode.th;
        if (hasHan) return LocalizedContentManager.LanguageCode.zh;
        return LocalizedContentManager.LanguageCode.en;
    }
}
