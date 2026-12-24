/**
 * HostGuard API - "房主状态" page backend.
 *
 * Talks to the Supervisor's localhost REST API (docs/hostguard/architecture.md, "本机 REST API")
 * and, when the Supervisor is not running, reads HostGuard's files directly (read-only view).
 *
 * Access: every route needs the panel login (JWT middleware from auth.js); every action that changes
 * something also needs role "admin" in the login token. The Supervisor token is read server-side
 * (SUPERVISOR_API_TOKEN or run/supervisor-token) and never sent to the browser.
 *
 * rules.json: read-only viewer + "reload" by default. Online editing (validate, history copy,
 * rules.json.bak, atomic write, audit line, reload) only when HOSTGUARD_PANEL_RULES_EDIT=true.
 *
 * Node 12 compatible on purpose: no ?., ??, fetch, AbortController, fs/promises, node: prefixes.
 *
 * Usage (server.js):
 *   app.use('/api/hostguard', hostguardAPI.createRouter({ authMiddleware: auth.verifyMiddleware, auth, ... }));
 */

const fs = require('fs');
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const express = require('express');
const rulesValidator = require('./hostguard-rules');

const DEFAULT_BASE = '/home/steam/.local/share/puppy-stardew';

const MSG = {
  supervisorDown: '监督进程未运行',
  supervisorTimeout: '监督进程没有响应（超时）',
  supervisorNoToken: '监督进程未运行（找不到它的访问令牌）',
  supervisorAuth: '面板和监督进程的访问令牌对不上，请重启容器后再试',
  supervisorBadResponse: '监督进程返回了看不懂的内容',
  supervisorRejected: '监督进程拒绝了这个操作',
  needConfirm: '这个操作需要二次确认',
  internal: '内部错误',
};

// Commands the panel may send through POST /command (subset of the contract whitelist).
const PANEL_COMMANDS = ['force_level', 'dump_snapshot', 'ready_host', 'warp_host_bed', 'start_festival_event', 'chat_say'];
const RECOVERY_LEVELS = ['L1', 'L2', 'L3', 'L4', 'L5'];
const FESTIVAL_POLICIES = ['attend', 'skip'];
const EVENT_POLICIES = ['play', 'skip_private_only'];

const HISTORY_ID_RE = /^\d{8}T\d{9}Z(?:-\d{1,3})?$/;
const SNAPSHOT_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,120}\.json$/;
// Backup id = path relative to backups/hostguard/, e.g. "daily/Farm_123-20261216-050000-spring13y1.tar.gz".
// Save folder names are letters/digits (any script) plus "_"; allow unicode letters.
const BACKUP_SEGMENT_RE = /^[\p{L}\p{N}_-][\p{L}\p{N}_.-]{0,150}$/u;

function defaultSanitize(msg) {
  if (typeof msg !== 'string') return 'Internal error';
  return msg.replace(/\/(?:home|proc|tmp|var|etc|opt|usr)\b\S*/g, '<path>');
}

function pick(opts, key, envName, fallback) {
  if (opts && opts[key] !== undefined && opts[key] !== null && opts[key] !== '') return opts[key];
  if (envName && process.env[envName]) return process.env[envName];
  return fallback;
}

/**
 * Resolve every path / setting once, when the router is created.
 * Options win over environment variables, which win over the contract defaults.
 */
function resolveConfig(opts) {
  opts = opts || {};
  const logDir = pick(opts, 'logDir', 'LOG_DIR', path.join(DEFAULT_BASE, 'logs'));
  const gameDir = pick(opts, 'gameDir', 'GAME_DIR', '/home/steam/stardewvalley');
  const backupsDir = pick(opts, 'backupsDir', 'BACKUPS_DIR', path.join(DEFAULT_BASE, 'backups'));
  const modDir = path.join(gameDir, 'Mods', 'HostGuard');
  const timeoutMs = parseInt(pick(opts, 'timeoutMs', 'SUPERVISOR_API_TIMEOUT_MS', 4000), 10) || 4000;
  return {
    runDir: pick(opts, 'runDir', 'HOSTGUARD_RUN_DIR', path.join(DEFAULT_BASE, 'run')),
    dataDir: pick(opts, 'dataDir', 'HOSTGUARD_DATA_DIR', path.join(logDir, 'hostguard')),
    supervisorDataDir: pick(opts, 'supervisorDataDir', 'SUPERVISOR_DATA_DIR', path.join(logDir, 'supervisor')),
    gameDir: gameDir,
    modDir: modDir,
    disabledModDir: path.join(gameDir, 'Mods', '.HostGuard.disabled'),
    legacyDisabledModDir: path.join(gameDir, 'Mods', '.HostGuard'),
    rulesFile: pick(opts, 'rulesFile', 'HOSTGUARD_RULES_FILE', path.join(modDir, 'rules.json')),
    hostguardBackupsDir: path.join(backupsDir, 'hostguard'),
    host: '127.0.0.1',
    port: parseInt(pick(opts, 'port', 'SUPERVISOR_API_PORT', 18701), 10) || 18701,
    timeoutMs: timeoutMs,
    writeTimeoutMs: parseInt(opts.writeTimeoutMs, 10) || Math.max(timeoutMs, 15000),
    longTimeoutMs: parseInt(opts.longTimeoutMs, 10) || Math.max(timeoutMs, 120000),
    historyKeep: parseInt(opts.historyKeep, 10) || 50,
    sanitize: typeof opts.sanitizeErrorMessage === 'function' ? opts.sanitizeErrorMessage : defaultSanitize,
    auth: opts.auth || null,
    authMiddleware: typeof opts.authMiddleware === 'function' ? opts.authMiddleware : null,
    isAdmin: typeof opts.isAdmin === 'function' ? opts.isAdmin : null,
    tokenFromOptions: typeof opts.token === 'string' ? opts.token : null,
    // Online editing of rules.json is off by default (read-only viewer + reload button).
    // Switch: HOSTGUARD_PANEL_RULES_EDIT=true, or the rulesEditEnabled option.
    rulesEditEnabled: opts.rulesEditEnabled !== undefined
      ? opts.rulesEditEnabled === true
      : envBool('HOSTGUARD_PANEL_RULES_EDIT', false),
  };
}

function envBool(name, fallback) {
  const raw = String(process.env[name] || '').trim().toLowerCase();
  if (raw === 'true' || raw === '1' || raw === 'yes' || raw === 'on') return true;
  if (raw === 'false' || raw === '0' || raw === 'no' || raw === 'off') return false;
  return fallback;
}

// ─── Small helpers ───────────────────────────────────────────────

function wrap(cfg, fn) {
  return function(req, res, next) {
    Promise.resolve()
      .then(function() { return fn(req, res, next); })
      .catch(function(err) {
        console.error('[HostGuard API] ' + (err && err.stack ? err.stack : err));
        if (!res.headersSent) {
          res.status(500).json({ error: MSG.internal, details: cfg.sanitize(err && err.message ? err.message : String(err)) });
        }
      });
  };
}

/**
 * Claims of the panel login for this request. The auth middleware has already verified the JWT
 * signature; it does not attach the payload, so we read the payload part of the (verified) Bearer
 * token here. `req.user`, if some auth layer sets it, wins. Returns {} when nothing can be read.
 */
function getClaims(req) {
  if (req && req.user && typeof req.user === 'object') return req.user;
  const header = req && req.headers ? req.headers.authorization : '';
  if (typeof header !== 'string' || header.indexOf('Bearer ') !== 0) return {};
  const parts = header.slice(7).split('.');
  if (parts.length !== 3) return {};
  try {
    const b64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const payload = JSON.parse(Buffer.from(b64, 'base64').toString('utf-8'));
    return payload && typeof payload === 'object' && !Array.isArray(payload) ? payload : {};
  } catch (e) {
    return {};
  }
}

function cleanName(value) {
  return typeof value === 'string' ? value.replace(/[^A-Za-z0-9_.@-]/g, '').slice(0, 64) : '';
}

/**
 * X-Actor sent to the Supervisor (lands in logs/supervisor/audit.jsonl).
 * The upstream panel has one password and no user names; its tokens carry role "admin",
 * so the actor is "panel:admin" there. A future multi-user panel can put name/username/sub in the token.
 */
function getActor(req) {
  const c = getClaims(req);
  const name = cleanName(c.name) || cleanName(c.username) || cleanName(c.sub) || cleanName(c.role);
  return name ? 'panel:' + name : 'panel';
}

/**
 * Admin check for actions that change something. The upstream panel signs every login token with
 * role "admin" (single admin account), so in practice every logged-in user passes; a token with
 * another role, or without a role (e.g. the 60-second download tokens), does not.
 */
function isAdmin(cfg, req) {
  if (cfg.isAdmin) return !!cfg.isAdmin(req);
  return getClaims(req).role === 'admin';
}

function hasConfirm(req) {
  return !!(req.body && req.body.confirm === true);
}

function sha256(text) {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex');
}

function readJsonFile(file, maxBytes) {
  // Returns { exists, data, error }
  let stat;
  try {
    stat = fs.statSync(file);
  } catch (e) {
    return { exists: false, data: null, error: null };
  }
  if (!stat.isFile()) return { exists: false, data: null, error: null };
  if (stat.size > maxBytes) return { exists: true, data: null, error: '文件太大' };
  try {
    return { exists: true, data: JSON.parse(fs.readFileSync(file, 'utf-8')), error: null, mtimeMs: stat.mtimeMs };
  } catch (e) {
    return { exists: true, data: null, error: '文件内容不是合法的 JSON（可能正在写入）' };
  }
}

/** Read the last `maxLines` non-empty lines of a file, reading at most `maxBytes` from its end. */
function readLastLines(file, maxLines, maxBytes) {
  let fd;
  try {
    fd = fs.openSync(file, 'r');
  } catch (e) {
    return [];
  }
  try {
    const size = fs.fstatSync(fd).size;
    const start = Math.max(0, size - maxBytes);
    const length = size - start;
    if (length <= 0) return [];
    const buf = Buffer.alloc(length);
    fs.readSync(fd, buf, 0, length, start);
    let lines = buf.toString('utf-8').split('\n');
    if (start > 0) lines = lines.slice(1); // first line is probably cut
    lines = lines.filter(function(l) { return l.trim().length > 0; });
    return lines.slice(Math.max(0, lines.length - maxLines));
  } finally {
    fs.closeSync(fd);
  }
}

function isInside(baseDir, target) {
  const base = path.resolve(baseDir);
  const resolved = path.resolve(target);
  return resolved.indexOf(base + path.sep) === 0;
}

function parseIntParam(value, fallback, min, max) {
  if (value === undefined || value === null || value === '') return { value: fallback };
  if (typeof value !== 'string' || !/^\d{1,7}$/.test(value)) return { error: true };
  const n = parseInt(value, 10);
  if (n < min || n > max) return { error: true };
  return { value: n };
}

// ─── Supervisor client ──────────────────────────────────────────

function SupervisorError(code, message, status) {
  this.name = 'SupervisorError';
  this.code = code;
  this.message = message;
  this.status = status || 0;
}
SupervisorError.prototype = Object.create(Error.prototype);
SupervisorError.prototype.constructor = SupervisorError;

function readSupervisorToken(cfg) {
  if (cfg.tokenFromOptions) return cfg.tokenFromOptions;
  const envToken = process.env.SUPERVISOR_API_TOKEN;
  if (envToken && envToken.trim()) return envToken.trim();
  try {
    const raw = fs.readFileSync(path.join(cfg.runDir, 'supervisor-token'), 'utf-8').trim();
    return raw || null;
  } catch (e) {
    return null;
  }
}

/**
 * Call the Supervisor. Resolves { status, data } for any HTTP answer except 401/403,
 * rejects with SupervisorError (code: no_token | down | timeout | auth | bad_response).
 */
function supervisorRequest(cfg, method, apiPath, body, actor, timeoutMs) {
  return new Promise(function(resolve, reject) {
    const token = readSupervisorToken(cfg);
    if (!token) {
      reject(new SupervisorError('no_token', MSG.supervisorNoToken));
      return;
    }
    const payload = body === undefined ? null : Buffer.from(JSON.stringify(body), 'utf-8');
    const headers = {
      'X-Supervisor-Token': token,
      'X-Actor': actor || 'panel',
      'Accept': 'application/json',
    };
    if (payload) {
      headers['Content-Type'] = 'application/json';
      headers['Content-Length'] = payload.length;
    }

    let settled = false;
    function finish(err, value) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (err) reject(err); else resolve(value);
    }

    const req = http.request({
      host: cfg.host,
      port: cfg.port,
      path: apiPath,
      method: method,
      headers: headers,
      agent: false,
    }, function(res) {
      const chunks = [];
      let total = 0;
      res.on('data', function(chunk) {
        total += chunk.length;
        if (total > 5 * 1024 * 1024) {
          finish(new SupervisorError('bad_response', MSG.supervisorBadResponse));
          req.abort();
          return;
        }
        chunks.push(chunk);
      });
      res.on('aborted', function() {
        finish(new SupervisorError('down', MSG.supervisorDown));
      });
      res.on('end', function() {
        if (res.statusCode === 401 || res.statusCode === 403) {
          finish(new SupervisorError('auth', MSG.supervisorAuth, res.statusCode));
          return;
        }
        const text = Buffer.concat(chunks).toString('utf-8');
        let data = null;
        if (text.trim()) {
          try {
            data = JSON.parse(text);
          } catch (e) {
            finish(new SupervisorError('bad_response', MSG.supervisorBadResponse, res.statusCode));
            return;
          }
        }
        finish(null, { status: res.statusCode, data: data });
      });
    });

    const timer = setTimeout(function() {
      finish(new SupervisorError('timeout', MSG.supervisorTimeout));
      req.abort();
    }, timeoutMs || cfg.timeoutMs);

    req.on('error', function() {
      // ECONNREFUSED, ECONNRESET, ... -> treat as not running. Never echo the error (may contain host details).
      finish(new SupervisorError('down', MSG.supervisorDown));
    });

    if (payload) req.write(payload);
    req.end();
  });
}

function supervisorErrorText(data) {
  if (data && typeof data.error === 'string') return data.error.slice(0, 300);
  if (data && typeof data.message === 'string') return data.message.slice(0, 300);
  return '';
}

function sendSupervisorFailure(cfg, res, err) {
  if (err instanceof SupervisorError) {
    const running = err.code === 'auth' || err.code === 'bad_response';
    const status = running ? 502 : 503;
    return res.status(status).json({
      error: err.code === 'no_token' || err.code === 'down'
        ? MSG.supervisorDown + '，现在不能执行这个操作'
        : err.message,
      supervisorRunning: running,
      code: err.code,
    });
  }
  return res.status(500).json({ error: MSG.internal, details: cfg.sanitize(err && err.message ? err.message : String(err)) });
}

/** Forward a write to the Supervisor and translate the answer. */
function forwardWrite(cfg, req, res, apiPath, body, timeoutMs) {
  return supervisorRequest(cfg, 'POST', apiPath, body, getActor(req), timeoutMs || cfg.writeTimeoutMs)
    .then(function(r) {
      if (r.status >= 200 && r.status < 300) {
        return res.json({ success: true, result: r.data });
      }
      const detail = cfg.sanitize(supervisorErrorText(r.data));
      const status = r.status >= 400 && r.status < 600 ? r.status : 502;
      return res.status(status).json({
        error: detail ? MSG.supervisorRejected + '：' + detail : MSG.supervisorRejected,
        supervisorRunning: true,
      });
    })
    .catch(function(err) { return sendSupervisorFailure(cfg, res, err); });
}

// ─── File fallbacks (read-only) ─────────────────────────────────

function detectInstall(cfg) {
  let dll = false;
  let disabled = false;
  try { dll = fs.statSync(path.join(cfg.modDir, 'HostGuard.dll')).isFile(); } catch (e) {}
  try { disabled = fs.statSync(path.join(cfg.disabledModDir, 'HostGuard.dll')).isFile(); } catch (e) {}
  if (!disabled && cfg.legacyDisabledModDir) {
    try { disabled = fs.statSync(path.join(cfg.legacyDisabledModDir, 'HostGuard.dll')).isFile(); } catch (e) {}
  }
  let stateFile = false;
  try { stateFile = fs.statSync(path.join(cfg.runDir, 'hostguard-state.json')).isFile(); } catch (e) {}
  return { dll: dll, disabled: disabled, stateFile: stateFile };
}

function heartbeatAge(state) {
  if (!state || typeof state.wallClockUtc !== 'string') return null;
  const t = Date.parse(state.wallClockUtc);
  if (isNaN(t)) return null;
  return Math.max(0, Math.round((Date.now() - t) / 1000));
}

// IPC schema versions of run/hostguard-state.json this panel understands (spec §13; same list as
// docker/supervisor/lib/hostguard.js SUPPORTED_SCHEMA_VERSIONS).
const SUPPORTED_SCHEMA_VERSIONS = [1];

function schemaStatus(data) {
  const v = data && typeof data === 'object' && data.schemaVersion !== undefined ? data.schemaVersion : null;
  const ok = typeof v === 'number' && isFinite(v) && SUPPORTED_SCHEMA_VERSIONS.indexOf(v) >= 0;
  return { supported: SUPPORTED_SCHEMA_VERSIONS.slice(), ok: ok, found: v === null ? null : String(JSON.stringify(v)).slice(0, 40) };
}

// Watchdog-only mode (contract §5.3 watchdog_only): HostGuard could not use the game APIs it needs
// and only watches. The Supervisor's /api/status has top-level watchdogOnly/degraded; without the
// Supervisor they come from HostGuard's state file. null = not known.
function watchdogFields(top, hostguard) {
  let on = null;
  if (top && typeof top.watchdogOnly === 'boolean') on = top.watchdogOnly;
  else if (hostguard && typeof hostguard.watchdogOnly === 'boolean') on = hostguard.watchdogOnly;
  let list = top && Array.isArray(top.degraded) ? top.degraded
    : (hostguard && Array.isArray(hostguard.degraded) ? hostguard.degraded : []);
  list = list.filter(function(x) { return typeof x === 'string'; }).slice(0, 50).map(function(x) { return x.slice(0, 120); });
  return { watchdogOnly: on, degraded: list };
}

// HostGuard.dll installed but no heartbeat from the current game process for
// SUPERVISOR_HOSTGUARD_FIRST_HEARTBEAT_SEC (Supervisor /api/status supervisor.hostguardNoHeartbeat,
// notification hostguard_no_heartbeat). Only the Supervisor can tell (it knows the game process
// start time), so without it this is null. Returns {sinceUtc, seconds, pid, limitSeconds} or null.
function noHeartbeatField(sup) {
  const n = sup && sup.hostguardNoHeartbeat;
  if (!n || typeof n !== 'object' || Array.isArray(n)) return null;
  const num = function(x) { return typeof x === 'number' && isFinite(x) && x >= 0 ? Math.round(x) : null; };
  const since = typeof n.sinceUtc === 'string' && isFinite(Date.parse(n.sinceUtc)) ? n.sinceUtc.slice(0, 40) : null;
  return { sinceUtc: since, seconds: num(n.seconds), pid: num(n.pid), limitSeconds: num(n.limitSeconds) };
}

function readStatusFromFiles(cfg) {
  const st = readJsonFile(path.join(cfg.runDir, 'hostguard-state.json'), 2 * 1024 * 1024);
  const raw = st.data && typeof st.data === 'object' ? st.data : null;
  // A state file of an unsupported schemaVersion is not shown: its fields may mean other things.
  const schema = raw ? schemaStatus(raw) : null;
  const hostguard = raw && schema.ok ? raw : null;

  // Best effort: the Supervisor's own persistent state may say whether it is HALTED.
  const sup = { running: false, message: MSG.supervisorDown };
  if (schema && !schema.ok) sup.ipcSchema = schema;
  const supState = readJsonFile(path.join(cfg.supervisorDataDir, 'state.json'), 2 * 1024 * 1024);
  const d = supState.data;
  if (d && typeof d === 'object' && !Array.isArray(d)) {
    // Field names as written by docker/supervisor/lib/persist.js. The lifecycle state itself
    // (RUNNING, HUNG, ...) only lives in the running process, so it is unknown here.
    if (typeof d.halted === 'boolean') sup.halted = d.halted;
    if (typeof d.haltedReason === 'string') sup.haltedReason = d.haltedReason.slice(0, 300);
    if (typeof d.haltedSince === 'string') sup.haltedSince = d.haltedSince;
    if (Array.isArray(d.restarts)) sup.restarts = d.restarts.slice(-20);
    if (d.lastBackup && typeof d.lastBackup === 'object') sup.lastBackup = d.lastBackup;
    if (d.frozen && typeof d.frozen === 'object') sup.frozen = true;
    if (typeof d.haltedCode === 'string') sup.haltedCode = d.haltedCode;
    const cl = d.coopLoad;
    if (cl && typeof cl === 'object' && typeof cl.failures === 'number') {
      sup.coopLoad = { failures: cl.failures, afterRollback: cl.afterRollback && typeof cl.afterRollback === 'object' ? cl.afterRollback : null };
    }
  }

  const wd = watchdogFields(null, hostguard);
  return {
    source: 'files',
    supervisor: sup,
    hostguard: hostguard,
    hostguardFileError: st.error || null,
    heartbeatAgeSeconds: heartbeatAge(hostguard),
    watchdogOnly: wd.watchdogOnly,
    degraded: wd.degraded,
    hostguardNoHeartbeat: null,
  };
}

function readEventsFromFiles(cfg, limit) {
  const files = ['events.jsonl', 'events.1.jsonl'];
  let lines = [];
  for (let i = 0; i < files.length && lines.length < limit; i++) {
    const older = readLastLines(path.join(cfg.dataDir, files[i]), limit - lines.length, 4 * 1024 * 1024);
    lines = older.concat(lines);
  }
  const events = [];
  for (let i = lines.length - 1; i >= 0; i--) {
    try {
      const ev = JSON.parse(lines[i]);
      if (ev && typeof ev === 'object') events.push(ev);
    } catch (e) {
      // a half-written last line; skip
    }
  }
  return events.slice(0, limit);
}

function readFingerprintsFromFiles(cfg, offset, limit) {
  const fp = readJsonFile(path.join(cfg.dataDir, 'fingerprints.json'), 16 * 1024 * 1024);
  const items = fp.data && Array.isArray(fp.data.items) ? fp.data.items.slice() : [];
  items.sort(function(a, b) {
    const ta = a && typeof a.lastSeen === 'string' ? Date.parse(a.lastSeen) || 0 : 0;
    const tb = b && typeof b.lastSeen === 'string' ? Date.parse(b.lastSeen) || 0 : 0;
    return tb - ta;
  });
  return { total: items.length, offset: offset, limit: limit, items: items.slice(offset, offset + limit), fileError: fp.error || null };
}

function listBackupsFromFiles(cfg) {
  const root = cfg.hostguardBackupsDir;
  const backups = [];
  function walk(dir, rel, depth) {
    if (depth > 3) return;
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch (e) {
      return;
    }
    entries.forEach(function(entry) {
      if (entry.name.charAt(0) === '.') return;
      const relPath = rel ? rel + '/' + entry.name : entry.name;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full, relPath, depth + 1);
      } else if (entry.isFile() && /\.tar\.gz$/.test(entry.name)) {
        let stat;
        try { stat = fs.statSync(full); } catch (e) { return; }
        const kind = rel.split('/')[0] || 'manual';
        backups.push({
          id: relPath,
          kind: kind,
          file: entry.name,
          size: stat.size,
          createdUtc: new Date(stat.mtimeMs).toISOString(),
          gameDate: null,
        });
      }
    });
  }
  walk(root, '', 0);
  backups.sort(function(a, b) { return b.createdUtc < a.createdUtc ? -1 : (b.createdUtc > a.createdUtc ? 1 : 0); });
  return backups;
}

function validateBackupId(id) {
  if (typeof id !== 'string' || !id || id.length > 400) return false;
  if (!/\.tar\.gz$/.test(id)) return false;
  if (id.indexOf('\\') !== -1 || id.indexOf('\0') !== -1) return false;
  const parts = id.split('/');
  if (parts.length > 4) return false;
  for (let i = 0; i < parts.length; i++) {
    if (!BACKUP_SEGMENT_RE.test(parts[i]) || parts[i] === '.' || parts[i] === '..') return false;
  }
  return true;
}

function resolveBackupFile(cfg, id) {
  if (!validateBackupId(id)) return null;
  const full = path.join(cfg.hostguardBackupsDir, id);
  if (!isInside(cfg.hostguardBackupsDir, full)) return null;
  return full;
}

// ─── Rules file handling ────────────────────────────────────────

function historyDir(cfg) {
  return path.join(cfg.dataDir, 'rules-history');
}

function makeHistoryId(date) {
  // 2026-12-16T05:00:00.123Z -> 20261216T050000123Z
  return date.toISOString().replace(/[-:.]/g, '');
}

function historyIdToIso(id) {
  const m = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(\d{3})Z/.exec(id);
  if (!m) return null;
  return m[1] + '-' + m[2] + '-' + m[3] + 'T' + m[4] + ':' + m[5] + ':' + m[6] + '.' + m[7] + 'Z';
}

function listHistory(cfg) {
  let names;
  try {
    names = fs.readdirSync(historyDir(cfg));
  } catch (e) {
    return [];
  }
  const items = [];
  names.forEach(function(name) {
    if (!/\.json$/.test(name)) return;
    const id = name.slice(0, -5);
    if (!HISTORY_ID_RE.test(id)) return;
    let size = 0;
    try { size = fs.statSync(path.join(historyDir(cfg), name)).size; } catch (e) { return; }
    items.push({ id: id, savedUtc: historyIdToIso(id), size: size });
  });
  // Fixed-width ids sort chronologically; "-N" suffixes sort after their base id.
  items.sort(function(a, b) { return a.id < b.id ? 1 : (a.id > b.id ? -1 : 0); });
  return items;
}

function resolveHistoryFile(cfg, id) {
  if (typeof id !== 'string' || !HISTORY_ID_RE.test(id)) return null;
  const full = path.join(historyDir(cfg), id + '.json');
  if (!isInside(historyDir(cfg), full)) return null;
  return full;
}

function readRulesFile(cfg) {
  let stat;
  try {
    stat = fs.statSync(cfg.rulesFile);
  } catch (e) {
    return { exists: false, text: '', mtime: null, size: 0 };
  }
  if (!stat.isFile()) return { exists: false, text: '', mtime: null, size: 0 };
  if (stat.size > 4 * 1024 * 1024) {
    return { exists: true, text: null, tooLarge: true, mtime: new Date(stat.mtimeMs).toISOString(), size: stat.size };
  }
  return {
    exists: true,
    text: fs.readFileSync(cfg.rulesFile, 'utf-8'),
    mtime: new Date(stat.mtimeMs).toISOString(),
    size: stat.size,
  };
}

function saveHistoryCopy(cfg, text) {
  const dir = historyDir(cfg);
  fs.mkdirSync(dir, { recursive: true });
  const baseId = makeHistoryId(new Date());
  let id = baseId;
  let n = 0;
  // 'wx' fails if the file exists, so two saves in the same millisecond do not overwrite each other.
  for (;;) {
    try {
      fs.writeFileSync(path.join(dir, id + '.json'), text, { encoding: 'utf-8', flag: 'wx' });
      break;
    } catch (e) {
      if (e.code !== 'EEXIST' || n >= 999) throw e;
      n += 1;
      id = baseId + '-' + n;
    }
  }
  pruneHistory(cfg);
  return id;
}

function pruneHistory(cfg) {
  const items = listHistory(cfg); // newest first
  for (let i = cfg.historyKeep; i < items.length; i++) {
    try {
      fs.unlinkSync(path.join(historyDir(cfg), items[i].id + '.json'));
    } catch (e) {}
  }
}

function writeFileAtomic(file, text) {
  const dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = path.join(dir, '.' + path.basename(file) + '.panel-' + process.pid + '-' + crypto.randomBytes(4).toString('hex') + '.tmp');
  let fd = null;
  try {
    fd = fs.openSync(tmp, 'wx');
    fs.writeSync(fd, text, null, 'utf-8');
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = null;
    fs.renameSync(tmp, file);
  } catch (e) {
    if (fd !== null) {
      try { fs.closeSync(fd); } catch (e2) {}
    }
    try { fs.unlinkSync(tmp); } catch (e3) {}
    throw e;
  }
}

/**
 * Write one command for HostGuard into run/commands/ (contract "命令 run/commands/"):
 * <unixMillis>-<id>.json, written as .tmp then renamed. Used only for reload_rules after a rules save
 * while the Supervisor is unreachable. Returns the file name.
 */
function writeCommandFile(cfg, type, args) {
  const dir = path.join(cfg.runDir, 'commands');
  fs.mkdirSync(dir, { recursive: true });
  const id = 'panel-' + crypto.randomBytes(8).toString('hex');
  const name = Date.now() + '-' + id + '.json';
  const body = JSON.stringify({ id: id, type: type, args: args || {}, source: 'panel', requestedUtc: new Date().toISOString() });
  const tmp = path.join(dir, name.slice(0, -5) + '.tmp');
  fs.writeFileSync(tmp, body, { encoding: 'utf-8', flag: 'wx' });
  try {
    fs.renameSync(tmp, path.join(dir, name));
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch (e2) {}
    throw e;
  }
  return name;
}

function appendAudit(cfg, entry) {
  try {
    fs.mkdirSync(cfg.supervisorDataDir, { recursive: true });
    fs.appendFileSync(path.join(cfg.supervisorDataDir, 'audit.jsonl'), JSON.stringify(entry) + '\n', 'utf-8');
    return true;
  } catch (e) {
    console.error('[HostGuard API] Failed to write audit log: ' + cfg.sanitize(e.message));
    return false;
  }
}

function validationSummary(v) {
  return {
    valid: v.valid,
    errors: v.errors,
    warnings: v.warnings,
    ruleCount: v.ruleCount,
    version: v.version,
    bytes: v.bytes,
  };
}

// Serialize rules writes inside this process.
function createLock() {
  let tail = Promise.resolve();
  return function withLock(fn) {
    const run = tail.then(fn, fn);
    tail = run.then(function() {}, function() {});
    return run;
  };
}

// ─── Request body limit ──────────────────────────────────────────

// HostGuard requests are small (the largest is a rules.json text, itself capped at 256 KB), so
// their bodies are limited to 2 MB. server.js parses every other body with a 70 MB limit; that
// global parser runs first and a later express.json() inside the router would never see the body.
// So server.js mounts bodyParser() on /api/hostguard BEFORE its global parsers (the global ones then
// skip an already parsed body), and the router uses it too for stand-alone use.
const BODY_LIMIT_BYTES = 2 * 1024 * 1024;

function bodyParser() {
  const r = express.Router();
  r.use(function(req, res, next) {
    const len = parseInt(req.headers['content-length'], 10);
    if (isFinite(len) && len > BODY_LIMIT_BYTES) {
      res.set('Connection', 'close');
      return res.status(413).json({ error: '请求内容太大（最多 2 MB）' });
    }
    next();
  });
  r.use(express.json({ limit: BODY_LIMIT_BYTES }));
  r.use(express.urlencoded({ extended: false, limit: BODY_LIMIT_BYTES }));
  // eslint-disable-next-line no-unused-vars
  r.use(function(err, req, res, next) {
    if (err && (err.type === 'entity.too.large' || err.status === 413)) {
      res.set('Connection', 'close');
      return res.status(413).json({ error: '请求内容太大（最多 2 MB）' });
    }
    if (err && (err.type === 'entity.parse.failed' || err.status === 400)) {
      return res.status(400).json({ error: '请求内容不是合法的 JSON' });
    }
    return next(err);
  });
  return r;
}

// ─── Router ──────────────────────────────────────────────────────

function createRouter(options) {
  const cfg = resolveConfig(options);
  const router = express.Router();
  const withRulesLock = createLock();

  router.use(bodyParser());

  // Signed download: no Authorization header (browser navigation), the short-lived token is the auth.
  router.get('/backups/download', function(req, res) {
    const id = typeof req.query.id === 'string' ? req.query.id : '';
    const token = typeof req.query.token === 'string' ? req.query.token : '';
    const file = resolveBackupFile(cfg, id);
    if (!file) return res.status(400).json({ error: '备份编号不合法' });
    if (!cfg.auth || typeof cfg.auth.verifyDownloadToken !== 'function') {
      return res.status(501).json({ error: '下载功能没有启用' });
    }
    if (!token || !cfg.auth.verifyDownloadToken(token, 'hostguard/' + id)) {
      return res.status(401).json({ error: '下载链接无效或已过期' });
    }
    let stat;
    try { stat = fs.statSync(file); } catch (e) { stat = null; }
    if (!stat || !stat.isFile()) return res.status(404).json({ error: '找不到这个备份' });
    res.download(file, path.basename(file));
  });

  if (cfg.authMiddleware) {
    router.use(cfg.authMiddleware);
  } else {
    // Refuse to serve anything without a login check rather than silently exposing it.
    console.error('[HostGuard API] No auth middleware given; all HostGuard routes answer 401.');
    router.use(function(req, res) { res.status(401).json({ error: '未登录' }); });
  }

  // The panel's JWT middleware accepts any token signed with its secret, including the 60-second
  // download tokens (purpose:"download"). Those must not open these routes.
  router.use(function(req, res, next) {
    if (getClaims(req).purpose) return res.status(401).json({ error: '登录凭据无效，请重新登录' });
    next();
  });

  function requireAdmin(req, res, next) {
    if (!isAdmin(cfg, req)) {
      return res.status(403).json({ error: '只有管理员可以执行这个操作' });
    }
    next();
  }

  // ── Status / events / fingerprints ──

  function loadStatus(req) {
    const install = detectInstall(cfg);
    return supervisorRequest(cfg, 'GET', '/api/status', undefined, getActor(req))
      .then(function(r) {
        if (r.status < 200 || r.status >= 300 || !r.data || typeof r.data !== 'object') {
          throw new SupervisorError('bad_response', MSG.supervisorBadResponse, r.status);
        }
        const supervisor = Object.assign({}, r.data.supervisor || {}, { running: true });
        const hostguard = r.data.hostguard && typeof r.data.hostguard === 'object' ? r.data.hostguard : null;
        const wd = watchdogFields(r.data, hostguard);
        return {
          source: 'supervisor',
          supervisor: supervisor,
          hostguard: hostguard,
          heartbeatAgeSeconds: typeof r.data.heartbeatAgeSeconds === 'number' ? r.data.heartbeatAgeSeconds : heartbeatAge(hostguard),
          watchdogOnly: wd.watchdogOnly,
          degraded: wd.degraded,
          hostguardNoHeartbeat: noHeartbeatField(supervisor),
        };
      })
      .catch(function(err) {
        const fallback = readStatusFromFiles(cfg);
        if (err instanceof SupervisorError && (err.code === 'auth' || err.code === 'bad_response' || err.code === 'timeout')) {
          fallback.supervisor.message = err.message;
        }
        return fallback;
      })
      .then(function(status) {
        status.install = install;
        status.detected = !!(install.dll || status.hostguard || install.stateFile);
        status.permissions = { admin: isAdmin(cfg, req), rulesEdit: cfg.rulesEditEnabled };
        status.serverTime = new Date().toISOString();
        return status;
      });
  }

  function loadEvents(req, limit) {
    return supervisorRequest(cfg, 'GET', '/api/events?limit=' + limit, undefined, getActor(req))
      .then(function(r) {
        if (r.status < 200 || r.status >= 300) throw new SupervisorError('bad_response', MSG.supervisorBadResponse, r.status);
        const list = Array.isArray(r.data) ? r.data : (r.data && Array.isArray(r.data.events) ? r.data.events : null);
        if (!list) throw new SupervisorError('bad_response', MSG.supervisorBadResponse, r.status);
        return { source: 'supervisor', supervisorRunning: true, events: list.slice(0, limit) };
      })
      .catch(function(err) {
        return {
          source: 'files',
          supervisorRunning: false,
          message: err instanceof SupervisorError ? err.message : MSG.supervisorDown,
          events: readEventsFromFiles(cfg, limit),
        };
      });
  }

  router.get('/status', wrap(cfg, function(req, res) {
    return loadStatus(req).then(function(status) { res.json(status); });
  }));

  // One call for the 5-second auto refresh: status + latest events (keeps us far below the API rate limit).
  router.get('/overview', wrap(cfg, function(req, res) {
    const limit = parseIntParam(req.query.events, 20, 1, 200);
    if (limit.error) return res.status(400).json({ error: 'events 必须是 1 到 200 之间的整数' });
    return Promise.all([loadStatus(req), loadEvents(req, limit.value)]).then(function(parts) {
      const status = parts[0];
      status.events = parts[1].events;
      status.eventsSource = parts[1].source;
      res.json(status);
    });
  }));

  router.get('/events', wrap(cfg, function(req, res) {
    const limit = parseIntParam(req.query.limit, 50, 1, 500);
    if (limit.error) return res.status(400).json({ error: 'limit 必须是 1 到 500 之间的整数' });
    return loadEvents(req, limit.value).then(function(result) { res.json(result); });
  }));

  router.get('/fingerprints', wrap(cfg, function(req, res) {
    const offset = parseIntParam(req.query.offset, 0, 0, 1000000);
    const limit = parseIntParam(req.query.limit, 50, 1, 200);
    if (offset.error) return res.status(400).json({ error: 'offset 必须是不小于 0 的整数' });
    if (limit.error) return res.status(400).json({ error: 'limit 必须是 1 到 200 之间的整数' });
    const qs = '/api/fingerprints?offset=' + offset.value + '&limit=' + limit.value;
    return supervisorRequest(cfg, 'GET', qs, undefined, getActor(req))
      .then(function(r) {
        if (r.status < 200 || r.status >= 300) throw new SupervisorError('bad_response', MSG.supervisorBadResponse, r.status);
        const d = r.data;
        const items = Array.isArray(d) ? d
          : (d && Array.isArray(d.items) ? d.items : (d && Array.isArray(d.fingerprints) ? d.fingerprints : null));
        if (!items) throw new SupervisorError('bad_response', MSG.supervisorBadResponse, r.status);
        res.json({
          source: 'supervisor',
          supervisorRunning: true,
          total: d && typeof d.total === 'number' ? d.total : null,
          offset: offset.value,
          limit: limit.value,
          items: items.slice(0, limit.value),
        });
      })
      .catch(function(err) {
        const result = readFingerprintsFromFiles(cfg, offset.value, limit.value);
        result.source = 'files';
        result.supervisorRunning = false;
        result.message = err instanceof SupervisorError ? err.message : MSG.supervisorDown;
        res.json(result);
      });
  }));

  // ── Snapshots written by dump_snapshot (logs/hostguard/snapshots/) ──

  router.get('/snapshots', wrap(cfg, function(req, res) {
    const dir = path.join(cfg.dataDir, 'snapshots');
    let names = [];
    try { names = fs.readdirSync(dir); } catch (e) { names = []; }
    const items = [];
    names.forEach(function(name) {
      if (!SNAPSHOT_NAME_RE.test(name)) return;
      try {
        const stat = fs.statSync(path.join(dir, name));
        if (stat.isFile()) items.push({ name: name, size: stat.size, mtime: new Date(stat.mtimeMs).toISOString() });
      } catch (e) {}
    });
    items.sort(function(a, b) { return a.mtime < b.mtime ? 1 : (a.mtime > b.mtime ? -1 : 0); });
    res.json({ snapshots: items.slice(0, 50) });
  }));

  router.get('/snapshots/:name', wrap(cfg, function(req, res) {
    const name = req.params.name;
    const dir = path.join(cfg.dataDir, 'snapshots');
    if (!SNAPSHOT_NAME_RE.test(name) || !isInside(dir, path.join(dir, name))) {
      return res.status(400).json({ error: '快照文件名不合法' });
    }
    const r = readJsonFile(path.join(dir, name), 2 * 1024 * 1024);
    if (!r.exists) return res.status(404).json({ error: '找不到这个快照' });
    if (r.error) return res.status(422).json({ error: '快照文件读不了：' + r.error });
    res.json({ name: name, snapshot: r.data });
  }));

  // ── Backups ──

  router.get('/backups', wrap(cfg, function(req, res) {
    return supervisorRequest(cfg, 'GET', '/api/backups', undefined, getActor(req))
      .then(function(r) {
        if (r.status < 200 || r.status >= 300 || !r.data || !Array.isArray(r.data.backups)) {
          throw new SupervisorError('bad_response', MSG.supervisorBadResponse, r.status);
        }
        res.json({ source: 'supervisor', supervisorRunning: true, backups: r.data.backups });
      })
      .catch(function(err) {
        res.json({
          source: 'files',
          supervisorRunning: false,
          message: err instanceof SupervisorError ? err.message : MSG.supervisorDown,
          backups: listBackupsFromFiles(cfg),
        });
      });
  }));

  router.post('/backups/download-token', wrap(cfg, function(req, res) {
    const id = req.body && typeof req.body.id === 'string' ? req.body.id : '';
    const file = resolveBackupFile(cfg, id);
    if (!file) return res.status(400).json({ error: '备份编号不合法' });
    if (!cfg.auth || typeof cfg.auth.signDownloadToken !== 'function') {
      return res.status(501).json({ error: '下载功能没有启用' });
    }
    let stat;
    try { stat = fs.statSync(file); } catch (e) { stat = null; }
    if (!stat || !stat.isFile()) return res.status(404).json({ error: '找不到这个备份' });
    res.json({ token: cfg.auth.signDownloadToken('hostguard/' + id) });
  }));

  router.post('/backup', requireAdmin, wrap(cfg, function(req, res) {
    return forwardWrite(cfg, req, res, '/api/backup', {}, cfg.longTimeoutMs);
  }));

  router.post('/restore', requireAdmin, wrap(cfg, function(req, res) {
    const id = req.body && typeof req.body.id === 'string' ? req.body.id : '';
    const file = resolveBackupFile(cfg, id);
    if (!file) return res.status(400).json({ error: '备份编号不合法' });
    if (!hasConfirm(req)) return res.status(400).json({ error: MSG.needConfirm + '：恢复会停止并重启服务器' });
    let stat;
    try { stat = fs.statSync(file); } catch (e) { stat = null; }
    if (!stat || !stat.isFile()) return res.status(404).json({ error: '找不到这个备份' });
    return forwardWrite(cfg, req, res, '/api/restore', { id: id }, cfg.longTimeoutMs);
  }));

  // ── Control actions ──

  router.post('/restart', requireAdmin, wrap(cfg, function(req, res) {
    if (!hasConfirm(req)) return res.status(400).json({ error: MSG.needConfirm + '：重启会让在线玩家掉线' });
    let reason = req.body && typeof req.body.reason === 'string' ? req.body.reason.trim() : '';
    reason = reason.replace(/[\u0000-\u001f\u007f]/g, ' ');
    if (reason.length > 200) return res.status(400).json({ error: '重启原因最多 200 个字' });
    return forwardWrite(cfg, req, res, '/api/restart', { reason: reason || '面板手动重启' }, cfg.writeTimeoutMs);
  }));

  router.post('/halt/clear', requireAdmin, wrap(cfg, function(req, res) {
    return forwardWrite(cfg, req, res, '/api/halt/clear', {});
  }));

  router.post('/safe-mode/exit', requireAdmin, wrap(cfg, function(req, res) {
    return forwardWrite(cfg, req, res, '/api/safe-mode/exit', {});
  }));

  router.post('/wake', requireAdmin, wrap(cfg, function(req, res) {
    return forwardWrite(cfg, req, res, '/api/wake', {});
  }));

  router.post('/notify/test', requireAdmin, wrap(cfg, function(req, res) {
    return forwardWrite(cfg, req, res, '/api/notify/test', {}, cfg.writeTimeoutMs);
  }));

  router.post('/policy', requireAdmin, wrap(cfg, function(req, res) {
    const b = req.body || {};
    if (FESTIVAL_POLICIES.indexOf(b.festivalPolicy) === -1) {
      return res.status(400).json({ error: 'festivalPolicy 只能是 ' + FESTIVAL_POLICIES.join(' 或 ') });
    }
    if (EVENT_POLICIES.indexOf(b.eventPolicy) === -1) {
      return res.status(400).json({ error: 'eventPolicy 只能是 ' + EVENT_POLICIES.join(' 或 ') });
    }
    const ttl = b.ttlMinutes;
    if (typeof ttl !== 'number' || Math.floor(ttl) !== ttl || ttl < 1 || ttl > 10080) {
      return res.status(400).json({ error: 'ttlMinutes 必须是 1 到 10080 之间的整数（分钟，最多 7 天）' });
    }
    return forwardWrite(cfg, req, res, '/api/policy', {
      festivalPolicy: b.festivalPolicy,
      eventPolicy: b.eventPolicy,
      ttlMinutes: ttl,
    });
  }));

  router.post('/command', requireAdmin, wrap(cfg, function(req, res) {
    const b = req.body || {};
    const type = b.type;
    if (typeof type !== 'string' || PANEL_COMMANDS.indexOf(type) === -1) {
      return res.status(400).json({ error: '不支持的命令，只能是：' + PANEL_COMMANDS.join(' ') });
    }
    const args = b.args && typeof b.args === 'object' && !Array.isArray(b.args) ? b.args : {};
    let cleanArgs = {};
    if (type === 'force_level') {
      if (RECOVERY_LEVELS.indexOf(args.level) === -1) {
        return res.status(400).json({ error: '恢复级别只能是 L1 到 L5' });
      }
      if (!hasConfirm(req)) return res.status(400).json({ error: MSG.needConfirm + '：强制恢复可能打断玩家' });
      cleanArgs = { level: args.level };
    } else if (type === 'chat_say') {
      const text = typeof args.text === 'string' ? args.text.replace(/[\u0000-\u001f\u007f]/g, ' ').trim() : '';
      if (!text) return res.status(400).json({ error: '要说的话不能是空的' });
      if (text.length > 200) return res.status(400).json({ error: '一句话最多 200 个字' });
      cleanArgs = { text: text };
    }
    return forwardWrite(cfg, req, res, '/api/command', { type: type, args: cleanArgs });
  }));

  // ── Rules editor ──

  router.get('/rules', wrap(cfg, function(req, res) {
    const file = readRulesFile(cfg);
    const history = listHistory(cfg);
    const base = {
      file: 'Mods/HostGuard/rules.json',
      exists: file.exists,
      mtime: file.mtime,
      size: file.size,
      history: history,
      editable: cfg.rulesEditEnabled && isAdmin(cfg, req),
      editEnabled: cfg.rulesEditEnabled,
      limits: { maxBytes: rulesValidator.MAX_BYTES, maxRules: rulesValidator.MAX_RULES, historyKeep: cfg.historyKeep },
    };
    if (!file.exists) {
      return res.json(Object.assign(base, { text: '', hash: null, parsed: null, validation: null }));
    }
    if (file.tooLarge) {
      return res.json(Object.assign(base, {
        text: null, hash: null, parsed: null,
        validation: { valid: false, errors: [{ path: '', message: '文件太大，面板不显示' }], warnings: [], ruleCount: 0, version: null, bytes: file.size },
      }));
    }
    const v = rulesValidator.validateRulesText(file.text);
    res.json(Object.assign(base, {
      text: file.text,
      hash: sha256(file.text),
      parsed: v.parsed,
      validation: validationSummary(v),
    }));
  }));

  router.get('/rules/history/:id', wrap(cfg, function(req, res) {
    const file = resolveHistoryFile(cfg, req.params.id);
    if (!file) return res.status(400).json({ error: '历史版本编号不合法' });
    let text;
    try {
      text = fs.readFileSync(file, 'utf-8');
    } catch (e) {
      return res.status(404).json({ error: '找不到这个历史版本' });
    }
    const v = rulesValidator.validateRulesText(text);
    res.json({ id: req.params.id, savedUtc: historyIdToIso(req.params.id), text: text, validation: validationSummary(v) });
  }));

  router.post('/rules/validate', wrap(cfg, function(req, res) {
    const text = req.body ? req.body.text : undefined;
    if (typeof text !== 'string') return res.status(400).json({ error: '缺少 text（规则文件内容）' });
    res.json(validationSummary(rulesValidator.validateRulesText(text)));
  }));

  /**
   * Shared write path for save and rollback: validate -> concurrency check -> history copy of the
   * old file -> atomic write -> audit line -> ask the Supervisor to reload.
   */
  function writeRules(req, res, newText, action, extraArgs) {
    return withRulesLock(function() {
      const v = rulesValidator.validateRulesText(newText);
      if (!v.valid) {
        return res.status(400).json({
          error: action === 'rules_rollback' ? '这个历史版本本身有错误，不能回滚到它' : '规则有错误，没有保存',
          errors: v.errors,
          warnings: v.warnings,
        });
      }

      const current = readRulesFile(cfg);
      const baseHash = req.body && typeof req.body.baseHash === 'string' ? req.body.baseHash : null;
      const currentHash = current.exists && typeof current.text === 'string' ? sha256(current.text) : null;
      if (baseHash && baseHash !== currentHash) {
        return res.status(409).json({ error: '规则文件在你编辑期间被改过了，请先重新载入再保存' });
      }
      if (current.exists && current.text === newText) {
        return res.json({ success: true, unchanged: true, message: '内容没有变化，没有保存' });
      }

      const actor = getActor(req);
      const auditArgs = Object.assign({
        bytes: v.bytes,
        ruleCount: v.ruleCount,
        version: v.version,
        sha256: sha256(newText).slice(0, 16),
      }, extraArgs || {});

      let historyId = null;
      try {
        if (current.exists && typeof current.text === 'string') {
          historyId = saveHistoryCopy(cfg, current.text);
          auditArgs.previousSavedAs = historyId;
          // Plain copy next to the file, so the owner can restore it by hand without the panel.
          writeFileAtomic(cfg.rulesFile + '.bak', current.text);
        }
        writeFileAtomic(cfg.rulesFile, newText);
      } catch (e) {
        const msg = cfg.sanitize(e && e.message ? e.message : String(e));
        appendAudit(cfg, { ts: new Date().toISOString(), actor: actor, action: action, args: auditArgs, result: 'error: ' + msg });
        return res.status(500).json({ error: '保存规则文件失败', details: msg });
      }

      const audited = appendAudit(cfg, { ts: new Date().toISOString(), actor: actor, action: action, args: auditArgs, result: 'ok' });

      return supervisorRequest(cfg, 'POST', '/api/rules/reload', {}, actor, cfg.writeTimeoutMs)
        .then(function(r) {
          if (r.status >= 200 && r.status < 300) {
            return { requested: true, message: '已通知 HostGuard 重新加载规则' };
          }
          const detail = cfg.sanitize(supervisorErrorText(r.data));
          return { requested: false, message: '文件已保存，但监督进程没能转发重新加载' + (detail ? '：' + detail : '') + '。请稍后点“重新加载规则”。' };
        }, function() {
          // Supervisor unreachable: drop the reload_rules command into run/commands/ ourselves
          // (file IPC allows source "panel"). HostGuard picks it up within about a second if it runs.
          try {
            const name = writeCommandFile(cfg, 'reload_rules', {});
            return { requested: true, viaFile: true, command: name, message: MSG.supervisorDown + '，文件已保存，已直接给 HostGuard 发了重新加载命令' };
          } catch (e) {
            return { requested: false, message: MSG.supervisorDown + '，文件已保存，但没能发出重新加载命令。请稍后点“重新加载规则”。' };
          }
        })
        .then(function(reload) {
          res.json({
            success: true,
            historyId: historyId,
            hash: sha256(newText),
            ruleCount: v.ruleCount,
            warnings: v.warnings,
            reload: reload,
            auditWarning: audited ? undefined : '审计日志没写进去',
          });
        });
    });
  }

  function requireRulesEdit(req, res, next) {
    if (!cfg.rulesEditEnabled) {
      return res.status(403).json({
        error: '面板里的规则在线编辑没有打开（只读）。需要时设置环境变量 HOSTGUARD_PANEL_RULES_EDIT=true 后重启容器',
        code: 'rules_edit_disabled',
      });
    }
    next();
  }

  router.post('/rules/reload', requireAdmin, wrap(cfg, function(req, res) {
    return forwardWrite(cfg, req, res, '/api/rules/reload', {});
  }));

  router.put('/rules', requireAdmin, requireRulesEdit, wrap(cfg, function(req, res) {
    const text = req.body ? req.body.text : undefined;
    if (typeof text !== 'string') return res.status(400).json({ error: '缺少 text（规则文件内容）' });
    return writeRules(req, res, text, 'rules_save', null);
  }));

  router.post('/rules/rollback', requireAdmin, requireRulesEdit, wrap(cfg, function(req, res) {
    const historyId = req.body ? req.body.historyId : undefined;
    const file = resolveHistoryFile(cfg, historyId);
    if (!file) return res.status(400).json({ error: '历史版本编号不合法' });
    let text;
    try {
      text = fs.readFileSync(file, 'utf-8');
    } catch (e) {
      return res.status(404).json({ error: '找不到这个历史版本' });
    }
    return writeRules(req, res, text, 'rules_rollback', { historyId: historyId });
  }));

  return router;
}

module.exports = {
  createRouter: createRouter,
  bodyParser: bodyParser,
  BODY_LIMIT_BYTES: BODY_LIMIT_BYTES,
  // exported for tests
  _internal: {
    resolveConfig: resolveConfig,
    validateBackupId: validateBackupId,
    makeHistoryId: makeHistoryId,
    HISTORY_ID_RE: HISTORY_ID_RE,
    readLastLines: readLastLines,
    supervisorRequest: supervisorRequest,
  },
};
