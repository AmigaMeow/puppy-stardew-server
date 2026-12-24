'use strict';
// Environment parsing for the Supervisor. Every value has a production default from
// docs/hostguard/architecture.md; paths can be overridden for tests.
// Copyright (c) 2026 Puppy Stardew Server Contributors. MIT License.

const os = require('os');
const path = require('path');

const BASE = '/home/steam/.local/share/puppy-stardew';
// The game's UDP port (hex 6042 in /proc/net/udp). Not configurable anywhere in this project.
const GAME_UDP_PORT = 24642;

const DEFAULTS = {
  runDir: BASE + '/run',
  hostguardDataDir: BASE + '/logs/hostguard',
  supervisorDataDir: BASE + '/logs/supervisor',
  backupRoot: BASE + '/backups',
  savesDir: '/home/steam/.config/StardewValley/Saves',
  metricsFile: BASE + '/metrics-supervisor.prom'
};

function parseBool(raw, def, name, warnings) {
  if (raw === undefined || raw === null) return def;
  const v = String(raw).trim().toLowerCase();
  if (v === '') return def;
  if (v === '1' || v === 'true' || v === 'yes' || v === 'on') return true;
  if (v === '0' || v === 'false' || v === 'no' || v === 'off') return false;
  warnings.push({ name: name, value: raw, used: def });
  return def;
}

function parseNum(raw, def, min, max, name, warnings, isFloat) {
  if (raw === undefined || raw === null || String(raw).trim() === '') return def;
  const s = String(raw).trim();
  const ok = isFloat ? /^\d+(\.\d+)?$/.test(s) : /^\d+$/.test(s);
  const n = isFloat ? parseFloat(s) : parseInt(s, 10);
  if (!ok || !isFinite(n) || n < min || n > max) {
    warnings.push({ name: name, value: raw, used: def });
    return def;
  }
  return n;
}

// SUPERVISOR_HOSTGUARD_FIRST_HEARTBEAT_SEC: 0 (off) or 60-3600 seconds; default 300.
function parseFirstHeartbeat(raw, warnings) {
  const name = 'SUPERVISOR_HOSTGUARD_FIRST_HEARTBEAT_SEC';
  const n = parseNum(raw, 300, 0, 3600, name, warnings);
  if (n !== 0 && n < 60) {
    warnings.push({ name: name, value: raw, used: 300 });
    return 300;
  }
  return n;
}

function str(raw, def) {
  if (raw === undefined || raw === null) return def;
  const v = String(raw).trim();
  return v === '' ? def : v;
}

function loadConfig(env) {
  env = env || process.env;
  const w = [];
  const lang = str(env.NOTIFY_LANG, 'zh').toLowerCase() === 'en' ? 'en' : 'zh';

  const runDir = path.resolve(str(env.HOSTGUARD_RUN_DIR, DEFAULTS.runDir));
  // BACKUPS_DIR / SAVES_DIR are the names the web panel already uses.
  const backupRoot = path.resolve(str(env.BACKUPS_DIR, str(env.BACKUP_ROOT, DEFAULTS.backupRoot)));
  let offsiteMode = str(env.OFFSITE_BACKUP, 'none').toLowerCase();
  if (['none', 'rclone', 'rsync', 'command'].indexOf(offsiteMode) < 0) {
    w.push({ name: 'OFFSITE_BACKUP', value: env.OFFSITE_BACKUP, used: 'none' });
    offsiteMode = 'none';
  }

  const cfg = {
    enabled: parseBool(env.SUPERVISOR_ENABLED, true, 'SUPERVISOR_ENABLED', w),
    lang: lang,
    heartbeatTimeoutSec: parseNum(env.SUPERVISOR_HEARTBEAT_TIMEOUT, 60, 5, 86400, 'SUPERVISOR_HEARTBEAT_TIMEOUT', w),
    autoRestart: parseBool(env.SUPERVISOR_AUTO_RESTART, true, 'SUPERVISOR_AUTO_RESTART', w),
    restartMax: parseNum(env.SUPERVISOR_RESTART_MAX, 5, 1, 1000, 'SUPERVISOR_RESTART_MAX', w),
    restartWindowSec: parseNum(env.SUPERVISOR_RESTART_WINDOW, 3600, 60, 7 * 86400, 'SUPERVISOR_RESTART_WINDOW', w),
    restartDelaySec: parseNum(env.SUPERVISOR_RESTART_DELAY, 10, 0, 3600, 'SUPERVISOR_RESTART_DELAY', w),
    restartBackoffCapSec: 300,
    // Restarts requested in chat (reason chat_*) are refused for this long after the last one.
    chatRestartCooldownSec: parseNum(env.SUPERVISOR_CHAT_RESTART_COOLDOWN, 1800, 0, 7 * 86400, 'SUPERVISOR_CHAT_RESTART_COOLDOWN', w),
    // A restore marker older than this is set aside instead of being applied.
    restoreMaxAgeSec: parseNum(env.SUPERVISOR_RESTORE_MAX_AGE, 1800, 60, 30 * 86400, 'SUPERVISOR_RESTORE_MAX_AGE', w),
    // ENABLE_CRASH_RESTART=true: crash-monitor.sh restarts only the game. Otherwise the game is the
    // container's main program and stopping it restarts the whole container (Supervisor included).
    crashRestart: parseBool(env.ENABLE_CRASH_RESTART, false, 'ENABLE_CRASH_RESTART', w),
    // Not in the contract table; only for tests and unusual setups.
    killGraceSec: parseNum(env.SUPERVISOR_KILL_GRACE, 10, 1, 600, 'SUPERVISOR_KILL_GRACE', w, true),
    preRestartWaitSec: parseNum(env.SUPERVISOR_PRE_RESTART_WAIT, 15, 0, 600, 'SUPERVISOR_PRE_RESTART_WAIT', w, true),
    gameProcessName: str(env.SUPERVISOR_GAME_PROCESS, 'StardewModdingAPI'),
    coopLoadTimeoutSec: parseNum(env.SUPERVISOR_COOP_LOAD_TIMEOUT, 600, 30, 86400, 'SUPERVISOR_COOP_LOAD_TIMEOUT', w),
    // Spec §8.3: game restarts after a failed co-op load before giving up (HALTED). 0 = the old
    // behaviour: one coop_load_failed notification, no restart, no HALTED.
    coopLoadRetries: parseNum(env.SUPERVISOR_COOP_LOAD_RETRIES, 2, 0, 20, 'SUPERVISOR_COOP_LOAD_RETRIES', w),
    // HostGuard reports co-op running but UDP 24642 is not bound for this long: the load failed.
    coopUdpGraceSec: 60,
    // Check UDP 24642 as part of the co-op success test (spec §8.3). Off with
    // SUPERVISOR_COOP_UDP_CHECK=false, and always off with ALLOW_IP_CONNECTIONS=false: the game
    // only opens its IP (UDP 24642) server when IP connections are on, so with them off the
    // port would never be bound and every load would look failed.
    coopUdpCheck: parseBool(env.SUPERVISOR_COOP_UDP_CHECK, true, 'SUPERVISOR_COOP_UDP_CHECK', w) &&
      parseBool(env.ALLOW_IP_CONNECTIONS, true, 'ALLOW_IP_CONNECTIONS', w),
    // Failed co-op loads older than this no longer count toward SUPERVISOR_COOP_LOAD_RETRIES.
    coopFailureStaleSec: 24 * 3600,
    // HOSTGUARD_AUTOLOAD: true / false, or null when empty (HostGuard then follows AutoLoad in its
    // config.json; see coopload.autoLoadSetting()). Only used for status and the update smoke check:
    // retries are only made when HostGuard itself reported starting a load.
    hostguardAutoLoad: parseBool(env.HOSTGUARD_AUTOLOAD, null, 'HOSTGUARD_AUTOLOAD', w),
    // Live Docker run: HostGuard.dll is installed (so ServerAutoLoad and the Always On Server
    // festival handling are switched off) but this game process has not written a single
    // heartbeat this many seconds after it started: log, notify hostguard_no_heartbeat once per
    // game process, show it in /api/status. Only a notification, never a restart. 0 = off.
    hostguardFirstHeartbeatSec: parseFirstHeartbeat(env.SUPERVISOR_HOSTGUARD_FIRST_HEARTBEAT_SEC, w),
    // Spec §8.4: after the last failed co-op load, when the save itself could not be loaded,
    // restore the newest verified daily/season-end backup of that save (default off).
    autoRollback: parseBool(env.SUPERVISOR_AUTO_ROLLBACK, false, 'SUPERVISOR_AUTO_ROLLBACK', w),
    autoRollbackWindowSec: parseNum(env.SUPERVISOR_AUTO_ROLLBACK_WINDOW, 86400, 3600, 365 * 86400, 'SUPERVISOR_AUTO_ROLLBACK_WINDOW', w),
    // Round 4: refuse the automatic rollback when the software changed since the last good load
    // of a save (image, game, SMAPI, HostGuard, rules, mods), or when no good load is known yet.
    // false = the round-3 behaviour (only for a server whose software never changes on its own).
    autoRollbackSoftwareCheck: parseBool(env.SUPERVISOR_AUTO_ROLLBACK_SOFTWARE_CHECK, true, 'SUPERVISOR_AUTO_ROLLBACK_SOFTWARE_CHECK', w),
    // The game's UDP port. Fixed in this project (docker-compose.yml publishes 24642/udp).
    gameUdpPort: GAME_UDP_PORT,
    commandTimeoutMs: 10000,
    restartNotifyWaitMs: 5000, // longest wait for the "restarting" notification before stopping the game
    stopNotifyWaitMs: 4000,    // on SIGTERM: longest wait for notifications still being sent
    // Internal timings (tests shorten them; not environment variables).
    tickMs: 1000,
    metricsIntervalMs: 15000,
    statusIntervalMs: 5000,
    diskCheckIntervalMs: 10 * 60 * 1000,
    saveWatchIntervalMs: 30000,
    heartbeatFreshSec: 10,

    apiHost: '127.0.0.1',
    apiPort: parseNum(env.SUPERVISOR_API_PORT, 18701, 1, 65535, 'SUPERVISOR_API_PORT', w),
    apiToken: str(env.SUPERVISOR_API_TOKEN, ''),

    backupOnGameDay: parseBool(env.BACKUP_ON_GAME_DAY, true, 'BACKUP_ON_GAME_DAY', w),
    backupDailyKeep: parseNum(env.BACKUP_DAILY_KEEP, 14, 1, 10000, 'BACKUP_DAILY_KEEP', w),
    backupKeepSeasonEnd: parseBool(env.BACKUP_KEEP_SEASON_END, true, 'BACKUP_KEEP_SEASON_END', w),
    backupOtherKeep: 20,          // pre-restart and pre-restore copies kept per save
    backupStableIntervalMs: 1000, // two checks this far apart must agree
    backupStableMaxMs: 30000,     // give up waiting after this long and back up anyway
    backupTimeoutMs: 10 * 60 * 1000,
    dailyDedupeMs: 10 * 60 * 1000,
    tarBin: str(env.SUPERVISOR_TAR, 'tar'),

    offsite: {
      mode: offsiteMode,
      rcloneRemote: str(env.OFFSITE_RCLONE_REMOTE, ''),
      rsyncTarget: str(env.OFFSITE_RSYNC_TARGET, ''),
      command: str(env.OFFSITE_COMMAND, ''),
      timeoutSec: parseNum(env.OFFSITE_TIMEOUT, 1800, 5, 86400, 'OFFSITE_TIMEOUT', w)
    },
    diskLowMb: parseNum(env.DISK_LOW_MB, 1024, 0, 1e9, 'DISK_LOW_MB', w),

    notify: {
      webhookUrl: str(env.NOTIFY_WEBHOOK_URL, ''),
      discordWebhookUrl: str(env.NOTIFY_DISCORD_WEBHOOK_URL, ''),
      telegramBotToken: str(env.NOTIFY_TELEGRAM_BOT_TOKEN, ''),
      telegramChatId: str(env.NOTIFY_TELEGRAM_CHAT_ID, ''),
      telegramApiBase: str(env.NOTIFY_TELEGRAM_API_BASE, 'https://api.telegram.org'),
      serverName: str(env.NOTIFY_SERVER_NAME, str(env.SERVER_NAME, os.hostname())),
      mergeWindowSec: 300,
      timeoutMs: 10000,
      retryDelayMs: 2000
    },

    idleFreeze: {
      enabled: parseBool(env.IDLE_FREEZE, false, 'IDLE_FREEZE', w),
      afterSec: parseNum(env.IDLE_FREEZE_AFTER_SECONDS, 600, 10, 7 * 86400, 'IDLE_FREEZE_AFTER_SECONDS', w),
      maxHours: parseNum(env.IDLE_FREEZE_MAX_HOURS, 24, 0.01, 24 * 30, 'IDLE_FREEZE_MAX_HOURS', w, true),
      pollMs: 200,
      udpPort: GAME_UDP_PORT
    },

    paths: {
      runDir: runDir,
      commandsDir: path.join(runDir, 'commands'),
      stateFile: path.join(runDir, 'hostguard-state.json'),
      hostguardDataDir: path.resolve(str(env.HOSTGUARD_DATA_DIR, DEFAULTS.hostguardDataDir)),
      supervisorRunDir: runDir, // the panel reads run/supervisor-token from HOSTGUARD_RUN_DIR
      supervisorDataDir: path.resolve(str(env.SUPERVISOR_DATA_DIR, DEFAULTS.supervisorDataDir)),
      backupRoot: backupRoot,
      backupDir: path.join(backupRoot, 'hostguard'),
      savesDir: path.resolve(str(env.SAVES_DIR, DEFAULTS.savesDir)),
      hostguardDll: path.resolve(str(env.HOSTGUARD_DLL, '/home/steam/stardewvalley/Mods/HostGuard/HostGuard.dll')),
      metricsFile: path.resolve(str(env.METRICS_FILE, DEFAULTS.metricsFile)),
      procDir: str(env.SUPERVISOR_PROC_DIR, '/proc')
    },
    warnings: w
  };
  // Where /proc/net/udp(6) is read for the co-op success check (tests point it elsewhere).
  cfg.paths.netProcDir = cfg.paths.procDir;
  // Software fingerprint of a game start (lib/software.js): the Mods folder that holds
  // HostGuard, the image's version lock file and the image build id written by the Dockerfile.
  cfg.paths.modsDir = path.dirname(path.dirname(cfg.paths.hostguardDll));
  cfg.paths.versionsFile = path.resolve(str(env.VERSIONS_FILE, '/home/steam/versions.env'));
  cfg.paths.imageIdFile = path.resolve(str(env.SUPERVISOR_IMAGE_ID_FILE, '/home/steam/image-build-id'));
  // Written by run-as-steam.sh (PID 1, root) on docker stop just before it signals the game; the
  // Supervisor only reads it (lib/supervisor.js stopRequested). Tests point it elsewhere.
  cfg.paths.stopMarkerFile = path.resolve(str(env.SUPERVISOR_STOP_MARKER_FILE, '/run/puppy-stardew/stop-requested'));
  cfg.paths.eventsFile = path.join(cfg.paths.hostguardDataDir, 'events.jsonl');
  cfg.paths.fingerprintsFile = path.join(cfg.paths.hostguardDataDir, 'fingerprints.json');
  cfg.paths.persistFile = path.join(cfg.paths.supervisorDataDir, 'state.json');
  cfg.paths.auditFile = path.join(cfg.paths.supervisorDataDir, 'audit.jsonl');
  cfg.paths.restorePendingFile = path.join(cfg.paths.supervisorDataDir, 'restore-pending.json');
  cfg.paths.restoreResultFile = path.join(cfg.paths.supervisorDataDir, 'restore-last.json');
  // Written by `cli.js apply-pending-restore`, read (and removed) by the running Supervisor, so
  // the CLI never writes state.json itself.
  cfg.paths.restoreInboxFile = path.join(cfg.paths.supervisorDataDir, 'restore-result.json');
  // Exists (with the CLI's pid) while `cli.js apply-pending-restore` is working.
  cfg.paths.restoreLockFile = path.join(cfg.paths.supervisorDataDir, 'restore-running.json');
  cfg.paths.logFile = path.join(cfg.paths.supervisorDataDir, 'supervisor.log');
  cfg.paths.tokenFile = path.join(cfg.paths.supervisorRunDir, 'supervisor-token');
  cfg.paths.statusFile = path.join(cfg.paths.supervisorRunDir, 'supervisor-status.json');
  cfg.paths.pidFile = path.join(cfg.paths.supervisorRunDir, 'supervisor.pid');

  // Values that must never show up in logs or notifications.
  cfg.secrets = collectSecrets(env, cfg);
  return cfg;
}

function collectSecrets(env, cfg) {
  const names = ['STEAM_USERNAME', 'STEAM_PASSWORD', 'STEAM_GUARD_CODE', 'VNC_PASSWORD', 'PANEL_PASSWORD',
    'WEB_PANEL_PASSWORD', 'ADMIN_PASSWORD', 'MANAGER_SECRET', 'SUPERVISOR_API_TOKEN',
    'NOTIFY_WEBHOOK_URL', 'NOTIFY_DISCORD_WEBHOOK_URL', 'NOTIFY_TELEGRAM_BOT_TOKEN',
    // Offsite targets can carry user and host names, paths, bucket names or credentials.
    'OFFSITE_RCLONE_REMOTE', 'OFFSITE_RSYNC_TARGET', 'OFFSITE_COMMAND'];
  const out = [];
  for (let i = 0; i < names.length; i++) {
    const v = env[names[i]];
    if (v && String(v).trim().length >= 3) out.push(String(v).trim());
  }
  if (cfg.apiToken && out.indexOf(cfg.apiToken) < 0) out.push(cfg.apiToken);
  // rsync/ssh and rclone write the host and the remote path in their own words (for example
  // `ssh: Could not resolve hostname nas.lan` or `mkdir "/srv/x" failed`): mask the parts too.
  ['OFFSITE_RSYNC_TARGET', 'OFFSITE_RCLONE_REMOTE'].forEach(function (name) {
    offsiteTargetParts(env[name]).forEach(function (p) { if (out.indexOf(p) < 0) out.push(p); });
  });
  return out;
}

// Words that show up in the Supervisor's own messages and identify nobody: never masked alone.
const GENERIC_PATH_PARTS = ['home', 'root', 'srv', 'mnt', 'var', 'tmp', 'opt', 'data', 'backup', 'backups',
  'hostguard', 'daily', 'manual', 'season-end', 'pre-restore', 'pre-restart', 'stardew', 'puppy', 'tar.gz',
  'remote', 'path', 'dir', 'files', 'save', 'saves', 'logs', 'user', 'users', 'local', 'rsync', 'rclone', 'exit'];

// The identifying parts of an rsync / rclone target: "user@host", the user, the host and the
// remote path (3+ characters), and every single path part of 4+ characters (shorter parts and the
// generic words above would mask ordinary words in other messages). Examples:
//   backupuser@nas.lan:/srv/stardew-backups/  -> backupuser@nas.lan, backupuser, nas.lan,
//                                                /srv/stardew-backups/, stardew-backups
//   rsync://user@host/module/dir, host::module/dir, remote:bucket/path (rclone)
function offsiteTargetParts(value) {
  const out = [];
  let v = String(value || '').trim();
  if (!v) return out;
  function add(x, min) {
    x = String(x || '').trim();
    if (x.length >= (min || 3) && out.indexOf(x) < 0 && GENERIC_PATH_PARTS.indexOf(x.toLowerCase()) < 0) out.push(x);
  }
  let hostPart = '';
  let pathPart = v;
  const url = /^[a-z][a-z0-9+.-]*:\/\/([^\/]*)(.*)$/i.exec(v);
  if (url) {
    hostPart = url[1];
    pathPart = url[2];
  } else {
    const i = v.indexOf(':');
    if (i > 0) {
      hostPart = v.slice(0, i);
      pathPart = v.slice(i + 1).replace(/^:/, '');
    }
  }
  if (hostPart) {
    add(hostPart);
    const at = hostPart.lastIndexOf('@');
    const hostOnly = at >= 0 ? hostPart.slice(at + 1) : hostPart;
    if (at >= 0) add(hostPart.slice(0, at));
    add(hostOnly.replace(/:\d+$/, ''));
  }
  add(pathPart);
  add(pathPart.replace(/\/+$/, ''));
  pathPart.split('/').forEach(function (x) { add(x, 4); });
  return out;
}

module.exports = { loadConfig: loadConfig, DEFAULTS: DEFAULTS, GAME_UDP_PORT: GAME_UDP_PORT, parseBool: parseBool, offsiteTargetParts: offsiteTargetParts };
