// Copyright (c) 2026 Puppy Stardew Server Contributors. MIT License.
// HAND-WRITTEN COMPILE STUB. Not game code (nothing here comes from the game or a decompile):
// only the names and signatures HostGuard uses, written from SMAPI's public source, the
// Stardew Valley wiki and JunimoServer's (MIT) call sites. Bodies never run. Members marked
// "unconfirmed" are listed in ../README.md.
using System.Collections.Generic;
using Microsoft.Xna.Framework;
using Netcode;

namespace StardewValley
{
    public class Character
    {
        public readonly NetPosition position = new NetPosition();
        public virtual string Name { get => throw null; set => throw null; }
        public int FacingDirection { get => throw null; set => throw null; }
        public Point TilePoint => throw null;                 // confirmed (JunimoServer)
        public virtual void Halt() => throw null;
    }

    public class Farmer : Character
    {
        public readonly NetBool isInBed = new NetBool();
        public readonly NetString homeLocation = new NetString();
        public long UniqueMultiplayerID { get => throw null; set => throw null; }
    }

    public class NPC : Character
    {
    }

    public class GameLocation
    {
        public string NameOrUniqueName => throw null;
        public bool IsTemporary { get => throw null; set => throw null; }    // unconfirmed
        public virtual void checkForEvents() => throw null;                   // unconfirmed
        public virtual bool answerDialogueAction(string questionAndAnswer, string[] questionParams) => throw null;
    }

    public class LocationRequest
    {
        public delegate void Callback();
        public event Callback OnWarp;
    }

    public class Event
    {
        public string id;
        public bool isFestival;
        public bool isWedding;
        public bool skippable;
        public bool skipped;
        public string[] eventCommands;
        public void skipEvent() => throw null;
        public void receiveMouseClick(int x, int y) => throw null;
        public void endBehaviors(string[] args, GameLocation location) => throw null;   // unconfirmed params
        public void answerDialogueQuestion(NPC who, string answerKey) => throw null;
        public void forceEndFestival(Farmer who) => throw null;
        public void TryStartEndFestivalDialogue(Farmer who) => throw null;   // unconfirmed return type
    }

    public class Object
    {
        public Object(string itemId, int initialStack, bool isRecipe = false, int price = -1, int quality = 0) => throw null;
    }

    public class Response
    {
        public string responseText;                           // unconfirmed (a public field in 1.6, as far as known)
    }

    public class SaveGame
    {
        public static void Load(string filename) => throw null;
        public static IEnumerator<int> getSaveEnumerator() => throw null;
    }

    public class Utility
    {
        public static bool getDefaultWarpLocation(string location_name, ref int x, ref int y) => throw null;
        public static Vector2 PointToVector2(Point p) => throw null;
    }

    public static class ArgUtility
    {
        public static string[] SplitBySpace(string value) => throw null;   // unconfirmed (1.6 may add an optional limit)
    }
}

namespace StardewValley.Locations
{
    public class FarmHouse : GameLocation
    {
        public Point GetPlayerBedSpot() => throw null;
    }
}
