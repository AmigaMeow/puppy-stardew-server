// Copyright (c) 2026 Puppy Stardew Server Contributors. MIT License.
using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text.Json;

namespace HostGuard.Core;

/// <summary>
/// Spec §7.10 safe mode. Entered after an L5 restart (the L5 step leaves a "pending" mark in
/// logs/hostguard/safe-mode.json because the process is restarted in between). Left after one
/// full game day with no stuck, or by hand (exit_safe_mode / !admin safemode exit). Also keeps
/// the L5 history used to stop restart loops (a second L5 on the same game day).
/// </summary>
public sealed class SafeModeController
{
    private readonly string _path;
    private readonly List<L5Record> _l5 = new List<L5Record>();

    public SafeModeController(string path)
    {
        _path = path;
    }

    public bool Active { get; private set; }
    public DateTime? EnteredUtc { get; private set; }
    public string? Reason { get; private set; }

    /// <summary>Safe mode may end once this game day number has fully passed with no stuck.</summary>
    public int? CleanSinceDayNumber { get; private set; }

    /// <summary>Set at L5; turned into Active after the restart once the world is loaded.</summary>
    public bool PendingAfterRestart { get; private set; }

    /// <summary>
    /// Which game process wrote the pending mark: a random id made once per engine (the mod
    /// builds one engine per game process). Safe mode starts only when a save is loaded by a
    /// different process, i.e. after the restart really happened. The process id alone is not
    /// enough: inside a container the restarted game often gets the same pid again.
    /// Null for files written before this field existed (treated as "another process").
    /// </summary>
    public string? PendingInstance { get; private set; }

    /// <summary>Process id and start time of the process that wrote the pending mark (for people reading the file).</summary>
    public int? PendingPid { get; private set; }
    public DateTime? PendingProcessStartUtc { get; private set; }

    public IReadOnlyList<L5Record> L5History => _l5;

    public sealed class L5Record
    {
        public DateTime Utc { get; set; }
        public int? DayNumber { get; set; }
        public string? SaveName { get; set; }

        /// <summary>Engine instance (game process) that wrote it; null in files from before this field.</summary>
        public string? Instance { get; set; }
    }

    /// <summary>Load state. Returns an error text when the file is broken (state then starts clean).</summary>
    public string? Load()
    {
        Active = false;
        PendingAfterRestart = false;
        PendingInstance = null;
        PendingPid = null;
        PendingProcessStartUtc = null;
        _l5.Clear();
        if (!File.Exists(_path))
        {
            return null;
        }
        try
        {
            using var doc = JsonDocument.Parse(File.ReadAllText(_path));
            var r = doc.RootElement;
            Active = r.TryGetProperty("active", out var a) && a.ValueKind == JsonValueKind.True;
            PendingAfterRestart = r.TryGetProperty("pendingAfterRestart", out var p) && p.ValueKind == JsonValueKind.True;
            PendingInstance = r.TryGetProperty("pendingInstance", out var pi) && pi.ValueKind == JsonValueKind.String ? pi.GetString() : null;
            PendingPid = r.TryGetProperty("pendingPid", out var pp) && pp.ValueKind == JsonValueKind.Number && pp.TryGetInt32(out var ppi) ? ppi : (int?)null;
            PendingProcessStartUtc = r.TryGetProperty("pendingProcessStartUtc", out var ps) && CoreJson.TryParseIso(ps.ValueKind == JsonValueKind.String ? ps.GetString() : null, out var psu) ? psu : (DateTime?)null;
            Reason = r.TryGetProperty("reason", out var rs) && rs.ValueKind == JsonValueKind.String ? rs.GetString() : null;
            EnteredUtc = r.TryGetProperty("enteredUtc", out var e) && CoreJson.TryParseIso(e.ValueKind == JsonValueKind.String ? e.GetString() : null, out var eu) ? eu : (DateTime?)null;
            CleanSinceDayNumber = r.TryGetProperty("cleanSinceDayNumber", out var c) && c.ValueKind == JsonValueKind.Number && c.TryGetInt32(out var ci) ? ci : (int?)null;
            if (r.TryGetProperty("l5", out var l5) && l5.ValueKind == JsonValueKind.Array)
            {
                foreach (var it in l5.EnumerateArray())
                {
                    if (it.ValueKind != JsonValueKind.Object)
                    {
                        continue;
                    }
                    var rec = new L5Record();
                    if (it.TryGetProperty("utc", out var u) && u.ValueKind == JsonValueKind.String && CoreJson.TryParseIso(u.GetString(), out var uu))
                    {
                        rec.Utc = uu;
                    }
                    if (it.TryGetProperty("dayNumber", out var d) && d.ValueKind == JsonValueKind.Number && d.TryGetInt32(out var di))
                    {
                        rec.DayNumber = di;
                    }
                    if (it.TryGetProperty("saveName", out var sn) && sn.ValueKind == JsonValueKind.String)
                    {
                        rec.SaveName = sn.GetString();
                    }
                    if (it.TryGetProperty("instance", out var ins) && ins.ValueKind == JsonValueKind.String)
                    {
                        rec.Instance = ins.GetString();
                    }
                    _l5.Add(rec);
                }
            }
            return null;
        }
        catch (Exception ex)
        {
            return $"safe-mode.json 读取失败，按“不在安全模式”处理：{ex.GetType().Name}: {ex.Message}";
        }
    }

    public void Save()
    {
        var json = CoreJson.Build(w =>
        {
            w.WriteStartObject();
            w.WriteBoolean("active", Active);
            if (EnteredUtc == null) w.WriteNull("enteredUtc"); else w.WriteString("enteredUtc", CoreJson.Iso(EnteredUtc.Value));
            if (Reason == null) w.WriteNull("reason"); else w.WriteString("reason", Reason);
            if (CleanSinceDayNumber == null) w.WriteNull("cleanSinceDayNumber"); else w.WriteNumber("cleanSinceDayNumber", CleanSinceDayNumber.Value);
            w.WriteBoolean("pendingAfterRestart", PendingAfterRestart);
            if (PendingInstance == null) w.WriteNull("pendingInstance"); else w.WriteString("pendingInstance", PendingInstance);
            if (PendingPid == null) w.WriteNull("pendingPid"); else w.WriteNumber("pendingPid", PendingPid.Value);
            if (PendingProcessStartUtc == null) w.WriteNull("pendingProcessStartUtc"); else w.WriteString("pendingProcessStartUtc", CoreJson.Iso(PendingProcessStartUtc.Value));
            w.WritePropertyName("l5");
            w.WriteStartArray();
            foreach (var r in _l5)
            {
                w.WriteStartObject();
                w.WriteString("utc", CoreJson.Iso(r.Utc));
                if (r.DayNumber == null) w.WriteNull("dayNumber"); else w.WriteNumber("dayNumber", r.DayNumber.Value);
                if (r.SaveName == null) w.WriteNull("saveName"); else w.WriteString("saveName", r.SaveName);
                if (r.Instance == null) w.WriteNull("instance"); else w.WriteString("instance", r.Instance);
                w.WriteEndObject();
            }
            w.WriteEndArray();
            w.WriteEndObject();
        }, indented: true);
        CoreJson.WriteAtomic(_path, json);
    }

    /// <summary>
    /// True when an earlier L5 happened on this same game day of this save in another game
    /// process (restart loop: the restart happened and the host is stuck again). L5 records
    /// written by <paramref name="currentInstance"/> are not counted: this process is still
    /// running, so that restart never happened (see <see cref="HasSameDayL5From"/>).
    /// Records without an instance (older files) count as another process.
    /// </summary>
    public bool IsSameDayLoop(int? dayNumber, string? saveName, DateTime now, string? currentInstance = null)
    {
        if (dayNumber == null)
        {
            return false;
        }
        return _l5.Any(r => SameDay(r, dayNumber, saveName, now)
            && (currentInstance == null || !string.Equals(r.Instance, currentInstance, StringComparison.Ordinal)));
    }

    /// <summary>True when <paramref name="instance"/> itself recorded an L5 on this game day of this save.</summary>
    public bool HasSameDayL5From(int? dayNumber, string? saveName, DateTime now, string instance) =>
        dayNumber != null && _l5.Any(r => SameDay(r, dayNumber, saveName, now) && string.Equals(r.Instance, instance, StringComparison.Ordinal));

    private static bool SameDay(L5Record r, int? dayNumber, string? saveName, DateTime now) =>
        r.DayNumber == dayNumber && string.Equals(r.SaveName, saveName, StringComparison.Ordinal) && now - r.Utc < TimeSpan.FromDays(2);

    /// <summary>
    /// Remember an L5 and that safe mode should start after the restart.
    /// <paramref name="instanceId"/> identifies this game process (see <see cref="PendingInstance"/>).
    /// </summary>
    public void RecordL5(DateTime now, int? dayNumber, string? saveName, bool enterSafeModeAfterRestart,
        string? instanceId = null, int? pid = null, DateTime? processStartUtc = null)
    {
        _l5.Add(new L5Record { Utc = now, DayNumber = dayNumber, SaveName = saveName, Instance = instanceId });
        _l5.RemoveAll(r => now - r.Utc > TimeSpan.FromDays(7));
        while (_l5.Count > 20)
        {
            _l5.RemoveAt(0);
        }
        PendingAfterRestart = enterSafeModeAfterRestart;
        PendingInstance = enterSafeModeAfterRestart ? instanceId : null;
        PendingPid = enterSafeModeAfterRestart ? pid : null;
        PendingProcessStartUtc = enterSafeModeAfterRestart ? processStartUtc : null;
    }

    /// <summary>
    /// True when an L5 asked for safe mode and the mark was written by another game process
    /// (so the restart has happened). False in the process that asked for the restart.
    /// </summary>
    public bool PendingFromOtherProcess(string instanceId) =>
        PendingAfterRestart && !string.Equals(PendingInstance, instanceId, StringComparison.Ordinal);

    public void ClearPending()
    {
        PendingAfterRestart = false;
        PendingInstance = null;
        PendingPid = null;
        PendingProcessStartUtc = null;
    }

    /// <summary>Enter safe mode. Returns false when already active.</summary>
    public bool Enter(DateTime now, int? dayNumber, string reason)
    {
        ClearPending();
        if (Active)
        {
            return false;
        }
        Active = true;
        EnteredUtc = now;
        Reason = reason;
        CleanSinceDayNumber = dayNumber;
        return true;
    }

    /// <summary>Leave safe mode. Returns false when it was not active.</summary>
    public bool Exit()
    {
        if (!Active)
        {
            return false;
        }
        Active = false;
        EnteredUtc = null;
        Reason = null;
        CleanSinceDayNumber = null;
        return true;
    }

    /// <summary>A stuck happened: the clean full day has to start again from the next day.</summary>
    public void OnStuck(int? dayNumber)
    {
        if (Active && dayNumber != null)
        {
            CleanSinceDayNumber = dayNumber.Value + 1;
        }
    }

    /// <summary>True when a full clean day has passed and safe mode may end.</summary>
    public bool ShouldExit(int? dayNumber)
    {
        if (!Active || dayNumber == null)
        {
            return false;
        }
        if (CleanSinceDayNumber == null)
        {
            CleanSinceDayNumber = dayNumber;
            return false;
        }
        return dayNumber.Value >= CleanSinceDayNumber.Value + 1;
    }
}
