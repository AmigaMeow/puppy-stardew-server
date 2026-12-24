// Copyright (c) 2026 Puppy Stardew Server Contributors. MIT License.
// HAND-WRITTEN COMPILE STUB of the SMAPI 4.x API surface HostGuard uses. Signatures follow
// SMAPI's public source (github.com/Pathoschild/SMAPI, 4.5.2); nothing is copied, bodies never
// run. IManifest and ISemanticVersion really live in SMAPI.Toolkit.CoreInterfaces.dll (same
// namespace); here they share one assembly, which does not change how mod code compiles.
using System;
using StardewModdingAPI.Enums;
using StardewModdingAPI.Events;
using StardewValley;

namespace StardewModdingAPI
{
    public enum LogLevel
    {
        Trace,
        Debug,
        Info,
        Warn,
        Error,
        Alert,
    }

    public interface IMonitor
    {
        void Log(string message, LogLevel level = LogLevel.Trace);
    }

    public interface ISemanticVersion
    {
        string ToString();
    }

    public interface IManifest
    {
        string Name { get; }
        string UniqueID { get; }
        ISemanticVersion Version { get; }
    }

    public interface IReflectedField<TValue>
    {
        TValue GetValue();
        void SetValue(TValue value);
    }

    public interface IReflectedProperty<TValue>
    {
        TValue GetValue();
        void SetValue(TValue value);
    }

    public interface IReflectedMethod
    {
        TValue Invoke<TValue>(params object[] arguments);
        void Invoke(params object[] arguments);
    }

    public interface IGameContentHelper
    {
        T Load<T>(string assetName) where T : notnull;
    }

    public interface IReflectionHelper
    {
        IReflectedField<TValue> GetField<TValue>(object obj, string name, bool required = true);
        IReflectedProperty<TValue> GetProperty<TValue>(object obj, string name, bool required = true);
        IReflectedMethod GetMethod(object obj, string name, bool required = true);
    }

    public interface IModHelper
    {
        string DirectoryPath { get; }
        IModEvents Events { get; }
        IReflectionHelper Reflection { get; }
        IGameContentHelper GameContent { get; }
        TConfig ReadConfig<TConfig>() where TConfig : class, new();
    }

    public interface IMultiplayerPeer
    {
        long PlayerID { get; }
    }

    public abstract class Mod
    {
        public IModHelper Helper { get; }
        public IMonitor Monitor { get; }
        public IManifest ModManifest { get; }
        public abstract void Entry(IModHelper helper);
    }

    public static class Context
    {
        public static bool IsGameLaunched { get; }
        public static bool IsWorldReady { get; }
        public static bool IsMainPlayer => throw null;
    }

    public static class Constants
    {
        public static ISemanticVersion ApiVersion { get; }
        public static string SavesPath { get; }
        public static string SaveFolderName => throw null;
    }
}

namespace StardewModdingAPI.Enums
{
    public enum LoadStage
    {
        None = 0,
        CreatedBasicInfo = 1,
        CreatedInitialLocations = 10,
        CreatedLocations = 2,
        CreatedSaveFile = 3,
        SaveParsed = 4,
        SaveLoadedBasicInfo = 5,
        SaveAddedLocations = 11,
        SaveLoadedLocations = 6,
        Preloaded = 7,
        Loaded = 8,
        Ready = 9,
        ReturningToTitle = 12,
    }
}

namespace StardewModdingAPI.Utilities
{
    public class SDate
    {
        public SDate(int day, string season) => throw null;
        public SDate(int day, Season season) => throw null;
        public int Day { get; }
        public Season Season { get; }
        public int DaysSinceStart { get; }
        public static SDate Now() => throw null;
    }
}

namespace StardewModdingAPI.Events
{
    public interface IModEvents
    {
        IGameLoopEvents GameLoop { get; }
        IMultiplayerEvents Multiplayer { get; }
        ISpecializedEvents Specialized { get; }
    }

    public interface IGameLoopEvents
    {
        event EventHandler<GameLaunchedEventArgs> GameLaunched;
        event EventHandler<UpdateTickingEventArgs> UpdateTicking;
        event EventHandler<UpdateTickedEventArgs> UpdateTicked;
        event EventHandler<OneSecondUpdateTickedEventArgs> OneSecondUpdateTicked;
        event EventHandler<SavedEventArgs> Saved;
        event EventHandler<SaveLoadedEventArgs> SaveLoaded;
        event EventHandler<DayStartedEventArgs> DayStarted;
        event EventHandler<DayEndingEventArgs> DayEnding;
        event EventHandler<TimeChangedEventArgs> TimeChanged;
        event EventHandler<ReturnedToTitleEventArgs> ReturnedToTitle;
    }

    public interface IMultiplayerEvents
    {
        event EventHandler<PeerConnectedEventArgs> PeerConnected;
        event EventHandler<PeerDisconnectedEventArgs> PeerDisconnected;
    }

    public interface ISpecializedEvents
    {
        event EventHandler<LoadStageChangedEventArgs> LoadStageChanged;
    }

    public class GameLaunchedEventArgs : EventArgs { }
    public class SavedEventArgs : EventArgs { }
    public class SaveLoadedEventArgs : EventArgs { }
    public class DayStartedEventArgs : EventArgs { }
    public class DayEndingEventArgs : EventArgs { }
    public class ReturnedToTitleEventArgs : EventArgs { }

    public enum EventPriority
    {
        High = 1000,
        Normal = 0,
        Low = -1000,
    }

    [AttributeUsage(AttributeTargets.Method)]
    public class EventPriorityAttribute : Attribute
    {
        public EventPriority Priority { get; }
        public EventPriorityAttribute(EventPriority priority) { Priority = priority; }
    }

    public class UpdateTickingEventArgs : EventArgs
    {
        public uint Ticks { get; }
        public bool IsOneSecond { get; }
    }

    public class UpdateTickedEventArgs : EventArgs
    {
        public uint Ticks { get; }
        public bool IsOneSecond { get; }
    }

    public class OneSecondUpdateTickedEventArgs : EventArgs
    {
        public uint Ticks { get; }
    }

    public class TimeChangedEventArgs : EventArgs
    {
        public int OldTime { get; }
        public int NewTime { get; }
    }

    public class PeerConnectedEventArgs : EventArgs
    {
        public IMultiplayerPeer Peer { get; }
    }

    public class PeerDisconnectedEventArgs : EventArgs
    {
        public IMultiplayerPeer Peer { get; }
    }

    public class LoadStageChangedEventArgs : EventArgs
    {
        public LoadStage OldStage { get; }
        public LoadStage NewStage { get; }
    }
}
