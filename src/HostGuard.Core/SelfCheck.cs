// Copyright (c) 2026 Puppy Stardew Server Contributors. MIT License.
using System;
using System.Collections.Generic;
using System.Linq;

namespace HostGuard.Core;

/// <summary>
/// Spec §13 "兼容自检": names and reasons the game layer's startup self-check uses, and the
/// rule that decides when HostGuard.Core falls back to watchdog-only mode
/// (<see cref="HostGuardEngine.SetWatchdogOnly"/>).
/// </summary>
public static class SelfCheck
{
    /// <summary>Watchdog-only reason: an essential game member was not found at startup.</summary>
    public const string ReasonMissingEssential = "missing_game_api";

    /// <summary>Watchdog-only reason: the self-check itself failed (threw), so nothing it checks can be trusted.</summary>
    public const string ReasonSelfCheckFailed = "self_check_failed";

    /// <summary>Watchdog-only reason: the essential game state could not be read for a while in a loaded world.</summary>
    public const string ReasonEssentialReadsFailing = "essential_reads_failing";

    /// <summary>
    /// Degraded-list prefix for an essential snapshot read that kept failing (e.g. "read:menu").
    /// </summary>
    public const string ReadPrefix = "read:";

    /// <summary>
    /// The watchdog-only reason for a startup self-check result, or null when the engine may run
    /// normally. <paramref name="missingEssentials"/> are the essential members the self-check
    /// did not find; <paramref name="selfCheckFailed"/> is true when the self-check threw.
    /// </summary>
    public static string? WatchdogReason(IEnumerable<string>? missingEssentials, bool selfCheckFailed)
    {
        if (selfCheckFailed)
        {
            return ReasonSelfCheckFailed;
        }
        return missingEssentials != null && missingEssentials.Any(m => !string.IsNullOrWhiteSpace(m))
            ? ReasonMissingEssential
            : null;
    }
}

/// <summary>
/// Spec §13 "整体失效": watches the game layer's essential reads (the parts of the snapshot the
/// state machine cannot do without, such as the active menu, the event, the date and the
/// location). When at least one of them failed in every snapshot of a loaded world for
/// <see cref="Limit"/> snapshots in a row, it trips once; the game layer then switches the
/// engine to watchdog-only mode. Snapshots outside a loaded world (title, loading) neither count
/// nor reset the run. A snapshot with no failed essential read resets it.
/// </summary>
public sealed class EssentialReadWatch
{
    /// <summary>Default: 60 snapshots (the engine reads one per second), so one minute.</summary>
    public const int DefaultLimit = 60;

    private readonly List<string> _failing = new List<string>();
    private int _run;

    public EssentialReadWatch(int limit = DefaultLimit)
    {
        Limit = Math.Max(1, limit);
    }

    public int Limit { get; }

    /// <summary>True once tripped; stays true.</summary>
    public bool Tripped { get; private set; }

    /// <summary>Essential reads that failed during the run that tripped (sorted, no duplicates).</summary>
    public IReadOnlyList<string> Failing => _failing;

    /// <summary>
    /// One snapshot. <paramref name="inWorld"/>: a loaded world (only then is every essential
    /// read expected to work). <paramref name="failedEssentials"/>: the essential reads that threw
    /// in this snapshot. Returns true only on the snapshot that trips.
    /// </summary>
    public bool Observe(bool inWorld, IEnumerable<string>? failedEssentials)
    {
        if (Tripped || !inWorld)
        {
            return false;
        }
        var failed = (failedEssentials ?? Array.Empty<string>()).Where(f => !string.IsNullOrWhiteSpace(f)).ToList();
        if (failed.Count == 0)
        {
            _run = 0;
            _failing.Clear();
            return false;
        }
        _run++;
        foreach (var f in failed)
        {
            if (!_failing.Contains(f))
            {
                _failing.Add(f);
            }
        }
        if (_run < Limit)
        {
            return false;
        }
        _failing.Sort(StringComparer.Ordinal);
        Tripped = true;
        return true;
    }
}
