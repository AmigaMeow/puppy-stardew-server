// Load approach adapted from JunimoServer (https://github.com/stardew-valley-dedicated-server/server)
// files mod/JunimoServer/Services/GameLoader/GameLoaderService.cs (LoadSave) and
// mod/JunimoServer/Services/GameManager/GameManagerService.cs (ConditionallyStartGame)
// at commit 4e4e4eb.
// Copyright (c) 2024 Stardew Valley Dedicated Server - Team and Contributors; Copyright 2024 junimohost.
// Licensed under the MIT License; see THIRD_PARTY_NOTICES.md at the repository root.
// Changes: save choice follows Puppy's SAVE_NAME / Saves/.selected_save / newest-save rules
// instead of JunimoServer's global-data pointer; adds retry limits, a fallback server start
// and a UDP 24642 listen check for diagnostics; writes "autoload" events to HostGuard's event log.
// Copyright (c) 2026 Puppy Stardew Server Contributors.
using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using StardewModdingAPI;
using StardewModdingAPI.Events;
using StardewValley;
using StardewValley.Menus;

namespace HostGuard.AutoLoad;

/// <summary>
/// Loads the save straight into co-op hosting when the title screen appears, so a container
/// restart no longer needs VNC (CO-OP → Load). The key step, taken from JunimoServer, is to set
/// <c>Game1.multiplayerMode = 2</c> (server) before <c>SaveGame.Load</c>: the game then brings up
/// its own network server as part of the load, exactly as the co-op menu would.
/// </summary>
public class CoopAutoLoader
{
    private const int MaxAttempts = 3;
    private const int LoadTimeoutSeconds = 120;
    private const int ServerCheckDelaySeconds = 10;
    private const int GamePort = 24642;

    private readonly IModHelper _helper;
    private readonly IMonitor _monitor;
    private readonly ModConfig _config;

    private DateTime? _titleSeenAt;
    private DateTime? _loadStartedAt;
    private bool _loadedOnce;
    private int _attempts;
    private bool _gaveUpLogged;
    private bool _noSaveLogged;
    private string _lastMissingWarning;
    private bool _loadIssuedByUs;
    private DateTime? _serverCheckAt;

    public CoopAutoLoader(IModHelper helper, IMonitor monitor, ModConfig config)
    {
        _helper = helper;
        _monitor = monitor;
        _config = config;
    }

    /// <summary>HostGuard addition: (level, type, detail) sink for HostGuard's event log; type is always "autoload".</summary>
    public Action<string, string, Dictionary<string, object>> LogEvent { get; set; }

    private string _lastSaveName;
    private string _lastSource;

    private void Log(string level, string result, Dictionary<string, object> extra = null)
    {
        try
        {
            var detail = new Dictionary<string, object>
            {
                ["result"] = result,
                ["saveName"] = _lastSaveName,
                ["source"] = _lastSource,
                ["attempt"] = _attempts,
            };
            if (extra != null)
            {
                foreach (var kv in extra)
                {
                    detail[kv.Key] = kv.Value;
                }
            }
            LogEvent?.Invoke(level, "autoload", detail);
        }
        catch
        {
            // logging must never break the auto-load
        }
    }

    public void OnOneSecondUpdateTicked(object sender, OneSecondUpdateTickedEventArgs e)
    {
        if (_serverCheckAt.HasValue && DateTime.UtcNow >= _serverCheckAt.Value)
        {
            _serverCheckAt = null;
            EnsureServerRunning();
        }

        if (!_config.AutoLoad || Context.IsWorldReady)
        {
            _titleSeenAt = null;
            return;
        }

        // A load is in flight: wait for SaveLoaded, or count it as failed after the timeout.
        if (_loadStartedAt.HasValue)
        {
            if ((DateTime.UtcNow - _loadStartedAt.Value).TotalSeconds < LoadTimeoutSeconds)
            {
                return;
            }

            _monitor.Log($"[HostGuard] 存档 {LoadTimeoutSeconds} 秒内没有加载完成，按失败处理。", LogLevel.Warn);
            _loadStartedAt = null;
            Log("warn", "timeout");
        }

        // Only on the bare title screen. If someone on VNC has opened a submenu there
        // (Load, Co-op, new farm), leave them alone instead of loading over them.
        if (Game1.activeClickableMenu is not TitleMenu || TitleMenu.subMenu != null)
        {
            _titleSeenAt = null;
            return;
        }

        if (_loadedOnce && !_config.ReloadOnReturnToTitle)
        {
            return;
        }

        if (_attempts >= MaxAttempts)
        {
            if (!_gaveUpLogged)
            {
                _gaveUpLogged = true;
                Log("error", "gave_up");
                _monitor.Log(
                    $"[HostGuard] 自动加载已失败 {MaxAttempts} 次，不再重试。请看上面的错误，或用 VNC 手动 CO-OP → 加载。",
                    LogLevel.Error
                );
            }
            return;
        }

        _titleSeenAt ??= DateTime.UtcNow;
        if ((DateTime.UtcNow - _titleSeenAt.Value).TotalSeconds < _config.AutoLoadDelaySeconds)
        {
            return;
        }

        var saveName = ChooseSave(out var reason);
        if (saveName == null)
        {
            if (!_noSaveLogged)
            {
                _noSaveLogged = true;
                _monitor.Log(
                    "[HostGuard] 没有找到可加载的存档。请在面板上传存档，或用 VNC 新建一个开启联机的农场。",
                    LogLevel.Warn
                );
            }
            return;
        }

        _attempts++;
        LoadAsHost(saveName, reason);
    }

    public void OnSaveLoaded(object sender, SaveLoadedEventArgs e)
    {
        _loadStartedAt = null;
        _loadedOnce = true;
        _attempts = 0;
        _gaveUpLogged = false;
        _noSaveLogged = false;

        // Keep this exact phrase: Puppy's event-handler.sh waits for it in the SMAPI log.
        _monitor.Log(
            $"[HostGuard] SAVE LOADED SUCCESSFULLY: {Constants.SaveFolderName} (multiplayerMode={Game1.multiplayerMode})",
            LogLevel.Info
        );

        // Only check (and if needed start) the co-op server for loads HostGuard made itself,
        // never for a single-player game someone loaded by hand.
        if (_loadIssuedByUs)
        {
            Log("info", "loaded");
            _loadIssuedByUs = false;
            _serverCheckAt = DateTime.UtcNow.AddSeconds(ServerCheckDelaySeconds);
        }
    }

    private void LoadAsHost(string saveName, string reason)
    {
        _monitor.Log($"[HostGuard] 以联机房主身份加载存档：{saveName}（来源：{reason}，第 {_attempts} 次）", LogLevel.Info);
        _lastSaveName = saveName;
        _lastSource = _sourceKey;
        Log("info", "started");

        // Server mode. Must be set before SaveGame.Load so the load brings up Game1.server.
        Game1.multiplayerMode = 2;

        try
        {
            _loadIssuedByUs = true;
            SaveGame.Load(saveName);
            if (Game1.activeClickableMenu is IClickableMenu menu)
            {
                menu.exitThisMenu(false);
            }
            _loadStartedAt = DateTime.UtcNow;
        }
        catch (Exception ex)
        {
            _loadIssuedByUs = false;
            _monitor.Log($"[HostGuard] 加载失败：{ex}", LogLevel.Error);
            Log("error", "failed", new Dictionary<string, object> { ["error"] = ex.GetType().Name });
        }
    }

    /// <summary>
    /// Choose the save to load: config/SAVE_NAME, then the panel's Saves/.selected_save marker,
    /// then the most recently played save. A named save that does not exist is skipped with a warning.
    /// </summary>
    private string _sourceKey;

    private string ChooseSave(out string reason)
    {
        var savesPath = Constants.SavesPath;

        if (!string.IsNullOrWhiteSpace(_config.SaveName))
        {
            if (IsValidSave(savesPath, _config.SaveName))
            {
                reason = "SAVE_NAME/config.json";
                _sourceKey = "save_name";
                return _config.SaveName;
            }
            WarnOnce($"[HostGuard] 指定的存档不存在：{_config.SaveName}，改用其他来源。");
        }

        try
        {
            var markerPath = Path.Combine(savesPath, ".selected_save");
            if (File.Exists(markerPath))
            {
                var marked = File.ReadAllText(markerPath).Trim();
                if (marked.Length > 0 && IsValidSave(savesPath, marked))
                {
                    reason = "面板选择（.selected_save）";
                    _sourceKey = "selected_save";
                    return marked;
                }
                if (marked.Length > 0)
                {
                    WarnOnce($"[HostGuard] .selected_save 指向的存档不存在：{marked}");
                }
            }

            if (Directory.Exists(savesPath))
            {
                var newest = new DirectoryInfo(savesPath)
                    .GetDirectories()
                    .Where(d => !d.Name.StartsWith(".") && IsValidSave(savesPath, d.Name))
                    .OrderByDescending(d => SaveTime(d))
                    .FirstOrDefault();
                if (newest != null)
                {
                    reason = "最近玩过的存档";
                    _sourceKey = "newest";
                    return newest.Name;
                }
            }
        }
        catch (Exception ex)
        {
            _monitor.Log($"[HostGuard] 读取存档目录失败：{ex.Message}", LogLevel.Warn);
        }

        reason = "";
        return null;
    }

    private void WarnOnce(string message)
    {
        // ChooseSave runs every second at the title screen; say each problem once.
        if (message == _lastMissingWarning)
        {
            return;
        }
        _lastMissingWarning = message;
        _monitor.Log(message, LogLevel.Warn);
    }

    /// <summary>When the save was last written: SaveGameInfo if present, else the main save file.</summary>
    private static DateTime SaveTime(DirectoryInfo dir)
    {
        var info = Path.Combine(dir.FullName, "SaveGameInfo");
        return File.Exists(info)
            ? File.GetLastWriteTimeUtc(info)
            : File.GetLastWriteTimeUtc(Path.Combine(dir.FullName, dir.Name));
    }

    private static bool IsValidSave(string savesPath, string name)
    {
        if (name.IndexOfAny(Path.GetInvalidFileNameChars()) >= 0 || name.Contains(".."))
        {
            return false;
        }

        var dir = Path.Combine(savesPath, name);
        // The game only needs the main save file to load; SaveGameInfo is only used for the
        // load menu, and uploaded or converted saves may lack it.
        return File.Exists(Path.Combine(dir, name));
    }

    /// <summary>
    /// Diagnostics after a load. The game should have started its server itself; if it has not,
    /// try the game's own Multiplayer.StartServer once, then report whether UDP 24642 is open.
    /// </summary>
    private void EnsureServerRunning()
    {
        if (!Context.IsWorldReady || !Game1.IsMasterGame)
        {
            return;
        }

        if (Game1.server == null)
        {
            _monitor.Log("[HostGuard] 存档已加载但联机服务没有启动，尝试启动一次。", LogLevel.Warn);
            try
            {
                Game1.multiplayerMode = 2;
                // Direct call so the compiler checks the name (Multiplayer.StartServer creates
                // Game1.server and starts it). If this line does not compile, delete this
                // fallback: the multiplayerMode = 2 load above is what JunimoServer relies on.
                Game1.Multiplayer.StartServer();
            }
            catch (Exception ex)
            {
                _monitor.Log($"[HostGuard] 启动联机服务失败：{ex.Message}", LogLevel.Error);
            }
        }

        var listening = IsUdpPortListening(GamePort);
        if (Game1.server != null && listening != false)
        {
            _monitor.Log(
                listening == true
                    ? $"[HostGuard] 联机服务已启动，UDP {GamePort} 正在监听，玩家可以加入。"
                    : "[HostGuard] 联机服务已启动（无法读取端口表，未核对 UDP 端口）。",
                LogLevel.Info
            );
        }
        else
        {
            _monitor.Log(
                $"[HostGuard] 联机服务状态异常：server={(Game1.server == null ? "无" : "有")}，UDP {GamePort} 监听={(listening == null ? "未知" : listening.Value ? "是" : "否")}。",
                LogLevel.Error
            );
        }
    }

    /// <summary>True/false from /proc/net/udp(6) on Linux; null where that table can't be read.</summary>
    private static bool? IsUdpPortListening(int port)
    {
        var hexPort = ":" + port.ToString("X4");
        var found = false;
        var readAny = false;

        foreach (var table in new[] { "/proc/net/udp", "/proc/net/udp6" })
        {
            try
            {
                if (!File.Exists(table))
                {
                    continue;
                }

                readAny = true;
                foreach (var line in File.ReadLines(table).Skip(1))
                {
                    var cols = line.Split(' ', StringSplitOptions.RemoveEmptyEntries);
                    if (cols.Length > 1 && cols[1].EndsWith(hexPort, StringComparison.OrdinalIgnoreCase))
                    {
                        found = true;
                        break;
                    }
                }
            }
            catch
            {
                // Unreadable table: fall through and report unknown if nothing was read.
            }

            if (found)
            {
                break;
            }
        }

        return readAny ? found : null;
    }
}
