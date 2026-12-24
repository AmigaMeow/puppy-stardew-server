// Copyright (c) 2026 Puppy Stardew Server Contributors. MIT License.
// HAND-WRITTEN COMPILE STUB. Not game code (nothing here comes from the game or a decompile):
// only the names and signatures HostGuard uses, written from SMAPI's public source, the
// Stardew Valley wiki and JunimoServer's (MIT) call sites. Bodies never run. Members marked
// "unconfirmed" are listed in ../README.md.
using Microsoft.Xna.Framework.Input;

namespace StardewValley.Menus
{
    public abstract class IClickableMenu
    {
        public abstract void receiveLeftClick(int x, int y, bool playSound = true);
        public virtual void receiveKeyPress(Keys key) => throw null;
        public void exitThisMenu(bool playSound = true) => throw null;
        public virtual bool readyToClose() => throw null;
    }

    // isQuestion, responses, selectedResponse and getCurrentString() are read by reflection
    // (startup self-check), so they are not declared here.
    public class DialogueBox : IClickableMenu
    {
        public override void receiveLeftClick(int x, int y, bool playSound = true) => throw null;
    }

    public class ReadyCheckDialog : IClickableMenu
    {
        public override void receiveLeftClick(int x, int y, bool playSound = true) => throw null;
    }

    public class ShippingMenu : IClickableMenu
    {
        public override void receiveLeftClick(int x, int y, bool playSound = true) => throw null;
    }

    public class SaveGameMenu : IClickableMenu
    {
        public override void receiveLeftClick(int x, int y, bool playSound = true) => throw null;
    }

    public class LevelUpMenu : IClickableMenu
    {
        public bool isActive;
        public bool informationUp;
        public bool isProfessionChooser;
        public void RemoveLevelFromLevelList() => throw null;
        public override void receiveLeftClick(int x, int y, bool playSound = true) => throw null;
    }

    public class TitleMenu : IClickableMenu
    {
        public static IClickableMenu subMenu;
        public override void receiveLeftClick(int x, int y, bool playSound = true) => throw null;
    }

    public class ChatBox : IClickableMenu
    {
        public virtual void receiveChatMessage(long sourceFarmer, int chatKind, LocalizedContentManager.LanguageCode language, string message) => throw null;
        public override void receiveLeftClick(int x, int y, bool playSound = true) => throw null;
    }
}
