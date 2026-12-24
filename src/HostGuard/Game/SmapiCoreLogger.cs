// Copyright (c) 2026 Puppy Stardew Server Contributors. MIT License.
using HostGuard.Core;
using StardewModdingAPI;

namespace HostGuard.Game;

/// <summary>Sends HostGuard.Core's admin-readable lines to the SMAPI console and log.</summary>
public sealed class SmapiCoreLogger : ICoreLogger
{
    private readonly IMonitor _monitor;

    public SmapiCoreLogger(IMonitor monitor)
    {
        _monitor = monitor;
    }

    public void Info(string message) => _monitor.Log("[HostGuard] " + message, LogLevel.Info);
    public void Warn(string message) => _monitor.Log("[HostGuard] " + message, LogLevel.Warn);
    public void Error(string message) => _monitor.Log("[HostGuard] " + message, LogLevel.Error);
}
