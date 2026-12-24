// Copyright (c) 2026 Puppy Stardew Server Contributors. MIT License.
using System;

namespace HostGuard.Core;

/// <summary>
/// Festival/event policy: config defaults plus a temporary override (set_policy, !admin policy)
/// that ends by itself after its TTL.
/// </summary>
public sealed class PolicyState
{
    public const int DefaultTtlMinutes = 60;
    public const int MaxTtlMinutes = 7 * 24 * 60;

    private readonly PolicyConfig _config;
    private string? _festivalOverride;
    private string? _eventOverride;

    public PolicyState(PolicyConfig config)
    {
        _config = config;
    }

    public DateTime? OverrideExpiresUtc { get; private set; }

    public bool HasOverride => OverrideExpiresUtc != null;

    /// <summary>Festival policy from config/override (safe mode is applied by the engine on top).</summary>
    public string FestivalPolicy => _festivalOverride ?? _config.FestivalPolicy;

    public string EventPolicy => _eventOverride ?? _config.EventPolicy;

    /// <summary>
    /// Set a temporary override. Null leaves that part at its config value. Returns false when a
    /// value is not allowed or nothing is given.
    /// </summary>
    public bool SetOverride(string? festivalPolicy, string? eventPolicy, int ttlMinutes, DateTime now)
    {
        if (festivalPolicy == null && eventPolicy == null)
        {
            return false;
        }
        if (festivalPolicy != null && !PolicyValues.FestivalPolicies.Contains(festivalPolicy))
        {
            return false;
        }
        if (eventPolicy != null && !PolicyValues.EventPolicies.Contains(eventPolicy))
        {
            return false;
        }
        if (ttlMinutes < 1 || ttlMinutes > MaxTtlMinutes)
        {
            return false;
        }
        if (festivalPolicy != null)
        {
            _festivalOverride = festivalPolicy;
        }
        if (eventPolicy != null)
        {
            _eventOverride = eventPolicy;
        }
        OverrideExpiresUtc = now.AddMinutes(ttlMinutes);
        return true;
    }

    public void ClearOverride()
    {
        _festivalOverride = null;
        _eventOverride = null;
        OverrideExpiresUtc = null;
    }

    /// <summary>Drop the override when its time is up. Returns true if it just expired.</summary>
    public bool Expire(DateTime now)
    {
        if (OverrideExpiresUtc != null && now >= OverrideExpiresUtc.Value)
        {
            ClearOverride();
            return true;
        }
        return false;
    }
}

internal static class CollectionExtensions
{
    public static bool Contains(this System.Collections.Generic.IReadOnlyCollection<string> c, string value)
    {
        foreach (var s in c)
        {
            if (string.Equals(s, value, StringComparison.Ordinal))
            {
                return true;
            }
        }
        return false;
    }
}
