// Copyright (c) 2026 Puppy Stardew Server Contributors. MIT License.
// HAND-WRITTEN COMPILE STUB. Not game code (nothing here comes from the game or a decompile):
// only the names and signatures HostGuard uses, written from SMAPI's public source, the
// Stardew Valley wiki and JunimoServer's (MIT) call sites. Bodies never run. Members marked
// "unconfirmed" are listed in ../README.md.
using System.Collections.Generic;
using Netcode;
using StardewValley.Menus;
using StardewValley.Minigames;
using StardewValley.Network;
using StardewValley.Network.NetReady;

namespace StardewValley
{
    public enum Season
    {
        Spring = 0,
        Summer = 1,
        Fall = 2,
        Winter = 3,
    }

    public class Game1
    {
        // ---- versions and modes
        public static string version;                          // confirmed (JunimoServer ApiService)
        public static byte gameMode;                           // unconfirmed type (compared with 3)
        public static byte multiplayerMode;                    // unconfirmed type (set to 2)
        public static bool IsServer => throw null;
        public static bool IsMasterGame => throw null;
        public static Options options;
        public static Stats stats;                             // unconfirmed: field vs property

        // ---- players and multiplayer
        public static Farmer player { get => throw null; set => throw null; }
        public static Dictionary<long, Farmer> otherFarmers;   // unconfirmed type (only .Count used)
        public static Multiplayer Multiplayer => throw null;   // confirmed (JunimoServer)
        public static IGameServer server;
        public static ReadySynchronizer netReady;              // confirmed member names (JunimoServer)
        public static NewDaySynchronizer newDaySync;
        public static NetRoot<NetWorldState> netWorldState;
        public static IEnumerable<Farmer> getOnlineFarmers() => throw null;    // real type: FarmerCollection
        public static Farmer GetPlayer(long id, bool onlyOnline = false) => throw null;

        // ---- date and time
        public static string currentSeason { get => throw null; set => throw null; } // unconfirmed setter
        public static int dayOfMonth;
        public static int year;
        public static int timeOfDay;
        public static void performTenMinuteClockUpdate() => throw null;       // unconfirmed
        public static void setGraphicsForSeason(bool onLoad = false) => throw null; // unconfirmed params

        // ---- locations and warps
        public static GameLocation currentLocation { get => throw null; set => throw null; }
        public static string whereIsTodaysFest;
        public static List<long> weddingsToday;                // unconfirmed type (only .Count used)
        public static GameLocation getLocationFromName(string name) => throw null;
        public static LocationRequest getLocationRequest(string locationName, bool isStructure = false) => throw null;
        public static void warpFarmer(string locationName, int tileX, int tileY, bool flip) => throw null;
        public static void warpFarmer(LocationRequest locationRequest, int tileX, int tileY, int facingDirectionAfterWarp) => throw null;

        // ---- menus, events, dialogue, fades
        public static IClickableMenu activeClickableMenu { get => throw null; set => throw null; }
        public static Event CurrentEvent => throw null;
        public static IMinigame currentMinigame;
        public static bool eventUp;
        public static bool eventOver;
        public static bool dialogueUp;
        public static bool dialogueTyping;
        public static bool displayHUD;
        public static bool paused;
        public static float pauseTime;
        public static float fadeToBlackAlpha;
        public static void exitActiveMenu() => throw null;
        public static void fadeClear() => throw null;
        public static void eventFinished() => throw null;
    }

    public class Options
    {
        public bool pauseWhenOutOfFocus;
        public bool ipConnectionsEnabled; // confirmed: JunimoServer IpConnectionService / ApiService.TestEndpoints assign it
    }

    public class Stats
    {
        public uint DaysPlayed { get => throw null; set => throw null; } // unconfirmed (uint property in 1.6)
    }

    public class NewDaySynchronizer
    {
        public bool hasInstance() => throw null;
        public bool hasFinished() => throw null;
    }

    public class Multiplayer
    {
        public const long AllPlayers = 0;
        public virtual void sendChatMessage(LocalizedContentManager.LanguageCode language, string message, long recipientID) => throw null;
        public virtual bool isDisconnecting(Farmer farmer) => throw null;
        public virtual bool isDisconnecting(long uid) => throw null;
        public virtual void saveFarmhands() => throw null;
        public virtual void StartServer() => throw null;
    }

    public class LocalizedContentManager
    {
        public enum LanguageCode
        {
            en,
            ja,
            ru,
            zh,
            pt,
            es,
            de,
            th,
            fr,
            ko,
            it,
            tr,
            hu,
            mod,
        }
    }
}

namespace StardewValley.Network
{
    public interface IGameServer
    {
    }

    public class NetWorldState
    {
        public bool IsPaused { get => throw null; set => throw null; }
    }
}

namespace StardewValley.Network.NetReady
{
    public class ReadySynchronizer
    {
        public int GetNumberReady(string id) => throw null;
        public int GetNumberRequired(string id) => throw null;
        public bool IsReady(string id) => throw null;
        public void SetLocalReady(string id, bool ready) => throw null;
    }
}

namespace StardewValley.Minigames
{
    public interface IMinigame
    {
    }
}
