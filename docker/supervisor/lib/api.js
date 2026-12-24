'use strict';
// Local REST API (127.0.0.1 only). Every request needs X-Supervisor-Token (constant-time compare).
// Writes are recorded in logs/supervisor/audit.jsonl. All answers are JSON.
// Copyright (c) 2026 Puppy Stardew Server Contributors. MIT License.

const http = require('http');
const crypto = require('crypto');
const urlMod = require('url');
const util = require('./util');
const commands = require('./commands');
const hostguard = require('./hostguard');

const MAX_BODY = 64 * 1024;

function tokenEquals(given, expected) {
  if (typeof given !== 'string' || typeof expected !== 'string' || !expected) return false;
  // Hash both sides so lengths match and the compare takes the same time either way.
  const a = crypto.createHash('sha256').update(given, 'utf8').digest();
  const b = crypto.createHash('sha256').update(expected, 'utf8').digest();
  return crypto.timingSafeEqual(a, b);
}

// Token from SUPERVISOR_API_TOKEN, otherwise a random one written to run/supervisor-token (600).
function ensureToken(cfg, logger) {
  if (cfg.apiToken) return cfg.apiToken;
  const token = crypto.randomBytes(32).toString('hex');
  util.writeFileAtomic(cfg.paths.tokenFile, token + '\n', 0o600);
  if (logger) logger.addSecret(token);
  return token;
}

function send(res, status, obj) {
  const body = Buffer.from(JSON.stringify(obj), 'utf8');
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': body.length,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff'
  });
  res.end(body);
}

function readBody(req) {
  return new Promise(function (resolve, reject) {
    const chunks = [];
    let size = 0;
    let failed = false;
    const declared = parseInt(req.headers['content-length'], 10);
    if (isFinite(declared) && declared > MAX_BODY) {
      const e = new Error('body_too_large');
      e.status = 413;
      reject(e);
      req.resume();
      return;
    }
    req.on('data', function (c) {
      if (failed) return;
      size += c.length;
      if (size > MAX_BODY) {
        failed = true;
        const e = new Error('body_too_large');
        e.status = 413;
        reject(e);
        return;
      }
      chunks.push(c);
    });
    req.on('end', function () {
      if (failed) return;
      const text = Buffer.concat(chunks).toString('utf8').trim();
      if (!text) { resolve({}); return; }
      try {
        const v = JSON.parse(text);
        if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error('not an object');
        resolve(v);
      } catch (e) {
        const err = new Error('invalid_json');
        err.status = 400;
        reject(err);
      }
    });
    req.on('error', function (e) { if (!failed) { failed = true; reject(e); } });
  });
}

function intParam(q, name, def, min, max) {
  if (q[name] === undefined || q[name] === '') return def;
  const s = String(q[name]);
  if (!/^\d+$/.test(s)) return null;
  const n = parseInt(s, 10);
  if (n < min || n > max) return null;
  return n;
}

function cleanActor(v) {
  if (typeof v !== 'string') return 'api';
  const s = v.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 64);
  return s || 'api';
}

// Keeps audit args small and free of anything that looks like a secret.
function auditArgs(body) {
  const out = {};
  if (!body || typeof body !== 'object') return out;
  Object.keys(body).slice(0, 10).forEach(function (k) {
    if (/token|secret|password|passwd|key/i.test(k)) { out[k] = '***'; return; }
    const v = body[k];
    if (v === null || typeof v === 'number' || typeof v === 'boolean') out[k] = v;
    else if (typeof v === 'string') out[k] = v.slice(0, 200);
    else out[k] = JSON.stringify(v).slice(0, 300);
  });
  return out;
}

function createApi(sup) {
  const cfg = sup.cfg;
  const log = sup.logger;
  let token = null;
  let lastAuthWarnMs = 0;

  function audit(actor, action, args, status, result) {
    try {
      util.appendJsonLine(cfg.paths.auditFile, {
        ts: new Date().toISOString(),
        actor: actor,
        action: action,
        args: auditArgs(args),
        result: { status: status, ok: status >= 200 && status < 300, error: result && result.error ? String(result.error).slice(0, 200) : null }
      }, 5 * 1024 * 1024, 5);
    } catch (e) {
      log.warn('写审计日志失败：' + e.message, 'Writing the audit log failed: ' + e.message);
    }
  }

  function commandAnswer(r) {
    if (r.error === 'ipc_schema_mismatch') return [409, { id: null, done: false, accepted: false, error: r.error, delivered: false }];
    if (!r.done) return [504, { id: r.id, done: false, accepted: false, error: r.error || 'timeout', delivered: r.delivered === true }];
    return [r.accepted ? 200 : 409, { id: r.id, done: true, accepted: r.accepted, error: r.error, result: r.result }];
  }

  function sendCmd(type, args) {
    return sup.sendCommand(type, args, cfg.commandTimeoutMs, 'panel').then(commandAnswer);
  }

  const writes = {
    '/api/command': function (body) {
      const v = commands.validateCommand(body.type, body.args);
      if (!v.ok) return Promise.resolve([400, { error: v.error }]);
      return sendCmd(body.type, v.args);
    },
    '/api/restart': function (body, actor) {
      const reason = typeof body.reason === 'string' ? body.reason.slice(0, 200) : '';
      const r = sup.restarter.request('api', { source: 'api', detail: reason, actor: actor });
      if (!r.ok) return Promise.resolve([r.status || 409, { error: r.error }]);
      return Promise.resolve([202, { accepted: true, waitSeconds: r.waitSeconds }]);
    },
    '/api/halt/clear': function (body, actor) {
      const changed = sup.clearHalt(actor);
      return Promise.resolve([200, { halted: false, changed: changed }]);
    },
    '/api/backup': function (body) {
      return sup.backups.create('manual', {}).then(function (r) {
        if (!r.ok) return [500, { error: r.error }];
        return [200, { backup: { id: r.id, kind: r.kind, file: r.file, size: r.size, createdUtc: r.createdUtc, gameDate: r.gameDate, save: r.saveName } }];
      });
    },
    '/api/restore': function (body, actor) {
      if (typeof body.id !== 'string') return Promise.resolve([400, { error: 'invalid_id' }]);
      return sup.requestRestore(body.id, actor).then(function (r) {
        if (!r.ok) return [r.status || 400, { error: r.error }];
        return [202, { accepted: true, pending: r.pending, gameStopping: r.gameStopping }];
      });
    },
    '/api/rules/reload': function () { return sendCmd('reload_rules', {}); },
    '/api/policy': function (body) {
      const v = commands.validatePolicy(body);
      if (!v.ok) return Promise.resolve([400, { error: v.error }]);
      return sendCmd('set_policy', v.args);
    },
    '/api/safe-mode/exit': function () { return sendCmd('exit_safe_mode', {}); },
    '/api/wake': function () {
      const was = sup.freezer.thaw('api');
      return Promise.resolve([200, { wasFrozen: was }]);
    },
    '/api/notify/test': function () {
      return sup.notifier.test().then(function (r) {
        const results = (r.results || []).map(function (x) { return { channel: x.channel, ok: x.ok, error: x.error || null }; });
        const ok = results.length === 0 || results.some(function (x) { return x.ok; });
        return [ok ? 200 : 502, { configured: results.length, results: results }];
      });
    }
  };

  const reads = {
    '/api/status': function () { return [200, sup.statusObject()]; },
    '/api/events': function (q) {
      const limit = intParam(q, 'limit', 50, 1, 500);
      if (limit === null) return [400, { error: 'invalid_limit' }];
      return [200, { events: hostguard.readRecentEvents(cfg.paths.hostguardDataDir, limit) }];
    },
    '/api/fingerprints': function (q) {
      const offset = intParam(q, 'offset', 0, 0, 1e9);
      const limit = intParam(q, 'limit', 50, 1, 500);
      if (offset === null || limit === null) return [400, { error: 'invalid_paging' }];
      return [200, hostguard.listFingerprints(cfg.paths.fingerprintsFile, offset, limit)];
    },
    '/api/backups': function () { return [200, { backups: sup.backups.list() }]; }
  };

  function handle(req, res) {
    let u;
    try { u = urlMod.parse(req.url || '/', true); } catch (e) { send(res, 400, { error: 'bad_url' }); return; }
    const p = (u.pathname || '/').replace(/\/+$/, '') || '/';
    const given = req.headers['x-supervisor-token'];
    if (!tokenEquals(typeof given === 'string' ? given : '', token)) {
      const now = Date.now();
      if (now - lastAuthWarnMs > 60000) {
        lastAuthWarnMs = now;
        log.warn('拒绝了一个令牌不对的 API 请求：' + req.method + ' ' + p, 'Rejected an API request with a wrong token: ' + req.method + ' ' + p);
      }
      req.resume();
      send(res, 401, { error: 'unauthorized' });
      return;
    }
    const actor = cleanActor(req.headers['x-actor']);
    if (reads[p]) {
      if (req.method !== 'GET' && req.method !== 'HEAD') { req.resume(); send(res, 405, { error: 'method_not_allowed' }); return; }
      req.resume();
      let out;
      try { out = reads[p](u.query || {}); } catch (e) {
        log.error('API 出错 ' + p + '：' + e.message, 'API error ' + p + ': ' + e.message);
        out = [500, { error: 'internal' }];
      }
      send(res, out[0], out[1]);
      return;
    }
    if (writes[p]) {
      if (req.method !== 'POST') { req.resume(); send(res, 405, { error: 'method_not_allowed' }); return; }
      let body = {};
      readBody(req).then(function (b) {
        body = b;
        return writes[p](b, actor);
      }).then(function (out) {
        audit(actor, p, body, out[0], out[1]);
        send(res, out[0], out[1]);
      }, function (err) {
        const status = err && err.status ? err.status : 500;
        const out = { error: status === 500 ? 'internal' : err.message };
        if (status === 500) log.error('API 出错 ' + p + '：' + (err && err.message), 'API error ' + p + ': ' + (err && err.message));
        audit(actor, p, body, status, out);
        if (status === 413) res.setHeader('Connection', 'close');
        send(res, status, out);
      });
      return;
    }
    req.resume();
    send(res, 404, { error: 'not_found' });
  }

  const server = http.createServer(handle);
  const sockets = new Set();
  server.on('connection', function (s) {
    sockets.add(s);
    s.on('close', function () { sockets.delete(s); });
  });
  server.headersTimeout = 20000;
  server.timeout = 180000; // /api/backup may take a while
  server.on('clientError', function (err, socket) {
    try { socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n'); } catch (e) { /* ignore */ }
  });

  return {
    server: server,
    // Resolves the bound port (port 0 = ephemeral, for tests).
    listen: function (port) {
      token = ensureToken(cfg, log);
      return new Promise(function (resolve, reject) {
        function onErr(e) { reject(e); }
        server.once('error', onErr);
        server.listen(port === undefined ? cfg.apiPort : port, cfg.apiHost, function () {
          server.removeListener('error', onErr);
          resolve(server.address().port);
        });
      });
    },
    token: function () { return token; },
    close: function () {
      return new Promise(function (resolve) {
        server.close(function () { resolve(); });
        sockets.forEach(function (s) { s.destroy(); });
      });
    }
  };
}

module.exports = { createApi: createApi, tokenEquals: tokenEquals, ensureToken: ensureToken, MAX_BODY: MAX_BODY };
