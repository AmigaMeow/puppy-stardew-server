const assert = require('assert');
const fs = require('fs');
const path = require('path');
const express = require('express');
const h = require('./helpers');

// Keep the host environment from leaking into the tests.
['SUPERVISOR_API_TOKEN', 'SUPERVISOR_API_PORT', 'SUPERVISOR_API_TIMEOUT_MS', 'HOSTGUARD_RUN_DIR', 'HOSTGUARD_DATA_DIR',
  'SUPERVISOR_DATA_DIR', 'HOSTGUARD_RULES_FILE', 'LOG_DIR', 'GAME_DIR', 'BACKUPS_DIR'].forEach(function(k) {
  delete process.env[k];
});

const hostguard = require('../api/hostguard');

const TOKEN = 'test-supervisor-token-123';

const fakeAuth = {
  signDownloadToken: function(name) { return 'dl.' + Buffer.from(name).toString('base64'); },
  verifyDownloadToken: function(token, name) { return token === 'dl.' + Buffer.from(name).toString('base64'); },
};

function fakeAuthMiddleware(req, res, next) {
  const header = req.headers.authorization || '';
  if (header === 'Bearer good') {
    req.user = { role: 'admin' };
    return next();
  }
  if (header === 'Bearer alice') {
    req.user = { name: 'alice', role: 'admin' };
    return next();
  }
  if (header === 'Bearer viewer') {
    req.user = { name: 'bob', role: 'viewer' };
    return next();
  }
  return res.status(401).json({ error: 'No token provided' });
}

function validRules(version, id) {
  return JSON.stringify({
    version: version || 1,
    rules: [{ id: id || 'ship-menu', match: { menuType: 'ShippingMenu' }, action: { type: 'confirm_menu' } }],
  }, null, 2) + '\n';
}

function stateFile(overrides) {
  return Object.assign({
    schemaVersion: 1,
    tick: 1,
    wallClockUtc: new Date(Date.now() - 3000).toISOString(),
    pid: 42,
    state: 'ACTIVE',
    since: new Date(Date.now() - 60000).toISOString(),
    onlineCount: 2,
    onlinePlayers: ['Alice', 'Bob'],
    date: { season: 'spring', day: 13, year: 1, time: 900, dayNumber: 13 },
    recovery: null,
    safeMode: false,
    policy: { festivalPolicy: 'attend', eventPolicy: 'play', overrideExpiresUtc: null },
    versions: { game: '1.6.15', smapi: '4.5.2', hostguard: '1.0.0', rules: 3 },
    degraded: [],
  }, overrides || {});
}

/**
 * Build an app with the router mounted behind a fake auth middleware.
 * opts.supervisor: false -> no fake Supervisor (port points at nothing).
 */
async function setup(opts) {
  opts = opts || {};
  const layout = h.makeLayout();
  let sup = null;
  let port;
  if (opts.supervisor === false) {
    port = await h.freePort();
  } else {
    sup = await h.startFakeSupervisor(TOKEN);
    port = sup.port;
  }
  if (opts.writeToken !== false) {
    fs.writeFileSync(path.join(layout.runDir, 'supervisor-token'), TOKEN + '\n', { mode: 0o600 });
  }
  if (opts.installDll !== false) {
    fs.writeFileSync(path.join(layout.modDir, 'HostGuard.dll'), 'dll');
  }
  const routerOpts = Object.assign({
    authMiddleware: fakeAuthMiddleware,
    auth: fakeAuth,
    gameDir: layout.gameDir,
    logDir: layout.logDir,
    runDir: layout.runDir,
    backupsDir: layout.backupsDir,
    port: port,
    timeoutMs: 1500,
    rulesEditEnabled: true,
  }, opts.routerOpts || {});
  const app = express();
  app.use('/api/hostguard', hostguard.createRouter(routerOpts));
  const server = require('http').createServer(app);
  const appPort = await h.listen(server);
  const ctx = {
    layout: layout,
    sup: sup,
    supPort: port,
    appPort: appPort,
    call: function(method, url, body, auth) {
      return h.request(appPort, method, '/api/hostguard' + url, body, { Authorization: 'Bearer ' + (auth || 'good') });
    },
    raw: function(method, url, body, headers) {
      return h.request(appPort, method, '/api/hostguard' + url, body, headers || {});
    },
    done: async function() {
      await h.close(server);
      if (sup) await sup.stop();
    },
  };
  return ctx;
}

function readAudit(layout) {
  const file = path.join(layout.supervisorDataDir, 'audit.jsonl');
  if (!fs.existsSync(file)) return [];
  return fs.readFileSync(file, 'utf-8').split('\n').filter(Boolean).map(function(l) { return JSON.parse(l); });
}

// ─── Auth ─────────────────────────────────────────────────────────

test('every route except the signed download requires the panel login', async function() {
  const ctx = await setup();
  try {
    const checks = [
      ['GET', '/status'], ['GET', '/overview'], ['GET', '/events'], ['GET', '/fingerprints'], ['GET', '/backups'],
      ['GET', '/rules'], ['GET', '/snapshots'], ['POST', '/backup'], ['POST', '/restore'], ['POST', '/restart'],
      ['POST', '/halt/clear'], ['POST', '/safe-mode/exit'], ['POST', '/policy'], ['POST', '/command'],
      ['POST', '/notify/test'], ['POST', '/wake'], ['POST', '/rules/validate'], ['PUT', '/rules'],
      ['POST', '/rules/rollback'], ['POST', '/backups/download-token'],
    ];
    for (const c of checks) {
      const r = await ctx.raw(c[0], c[1], c[0] === 'GET' ? undefined : {});
      assert.strictEqual(r.status, 401, c.join(' '));
    }
    assert.strictEqual(ctx.sup.requests.length, 0, 'nothing reached the Supervisor');
  } finally {
    await ctx.done();
  }
});

// ─── Status ───────────────────────────────────────────────────────

test('status goes through the Supervisor with token and X-Actor', async function() {
  const ctx = await setup();
  try {
    ctx.sup.handler = function(req, body, res) {
      h.json(res, 200, {
        supervisor: { state: 'RUNNING', since: '2026-12-16T00:00:00Z', restarts: [], halted: false, haltedReason: null, frozen: false, lastBackup: null },
        hostguard: stateFile(),
        heartbeatAgeSeconds: 1,
      });
    };
    const r = await ctx.call('GET', '/status');
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.body.source, 'supervisor');
    assert.strictEqual(r.body.supervisor.running, true);
    assert.strictEqual(r.body.supervisor.state, 'RUNNING');
    assert.strictEqual(r.body.hostguard.state, 'ACTIVE');
    assert.strictEqual(r.body.heartbeatAgeSeconds, 1);
    assert.strictEqual(r.body.detected, true);
    assert.strictEqual(r.body.install.dll, true);
    const sreq = ctx.sup.requests[0];
    assert.strictEqual(sreq.method, 'GET');
    assert.strictEqual(sreq.url, '/api/status');
    assert.strictEqual(sreq.headers['x-supervisor-token'], TOKEN);
    assert.strictEqual(sreq.headers['x-actor'], 'panel:admin');
    assert.deepStrictEqual(r.body.permissions, { admin: true, rulesEdit: true });
    assert.ok(r.raw.toString().indexOf(TOKEN) === -1, 'token never sent to the browser');
  } finally {
    await ctx.done();
  }
});

test('X-Actor carries the logged-in user name when the auth layer provides one', async function() {
  const ctx = await setup();
  try {
    ctx.sup.handler = function(req, body, res) { h.json(res, 200, { ok: true }); };
    const r = await ctx.call('POST', '/wake', {}, 'alice');
    assert.strictEqual(r.status, 200);
    assert.strictEqual(ctx.sup.requests[0].headers['x-actor'], 'panel:alice');
  } finally {
    await ctx.done();
  }
});

test('SUPERVISOR_API_TOKEN env wins over the token file', async function() {
  const ctx = await setup();
  try {
    fs.writeFileSync(path.join(ctx.layout.runDir, 'supervisor-token'), 'stale-token');
    process.env.SUPERVISOR_API_TOKEN = TOKEN;
    ctx.sup.handler = function(req, body, res) { h.json(res, 200, { supervisor: { state: 'RUNNING' }, hostguard: null }); };
    const r = await ctx.call('GET', '/status');
    assert.strictEqual(r.body.source, 'supervisor');
    assert.strictEqual(ctx.sup.requests[0].headers['x-supervisor-token'], TOKEN);
  } finally {
    delete process.env.SUPERVISOR_API_TOKEN;
    await ctx.done();
  }
});

test('Supervisor down: status falls back to the state file and says so', async function() {
  const ctx = await setup({ supervisor: false });
  try {
    fs.writeFileSync(path.join(ctx.layout.runDir, 'hostguard-state.json'), JSON.stringify(stateFile({ state: 'STUCK' })));
    fs.writeFileSync(path.join(ctx.layout.supervisorDataDir, 'state.json'), JSON.stringify({ halted: true, haltedReason: '同一天重启两次' }));
    const r = await ctx.call('GET', '/status');
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.body.source, 'files');
    assert.strictEqual(r.body.supervisor.running, false);
    assert.strictEqual(r.body.supervisor.message, '监督进程未运行');
    assert.strictEqual(r.body.supervisor.halted, true);
    assert.strictEqual(r.body.supervisor.haltedReason, '同一天重启两次');
    assert.strictEqual(r.body.hostguard.state, 'STUCK');
    assert.ok(r.body.heartbeatAgeSeconds >= 2 && r.body.heartbeatAgeSeconds <= 10, String(r.body.heartbeatAgeSeconds));
    assert.strictEqual(r.body.detected, true);
  } finally {
    await ctx.done();
  }
});

test('Supervisor down, state file of an unsupported schemaVersion: not shown, mismatch reported', async function() {
  const ctx = await setup({ supervisor: false });
  try {
    for (const v of [2, '1', undefined]) {
      fs.writeFileSync(path.join(ctx.layout.runDir, 'hostguard-state.json'), JSON.stringify(stateFile({ state: 'STUCK', schemaVersion: v })));
      fs.writeFileSync(path.join(ctx.layout.supervisorDataDir, 'state.json'), JSON.stringify({ halted: true, haltedCode: 'coop_load_failed',
        coopLoad: { failures: 3, afterRollback: null } }));
      const r = await ctx.call('GET', '/status');
      assert.strictEqual(r.status, 200);
      assert.strictEqual(r.body.source, 'files');
      assert.strictEqual(r.body.hostguard, null, 'schemaVersion ' + v + ': no wrong data shown');
      assert.strictEqual(r.body.supervisor.ipcSchema.ok, false);
      assert.deepStrictEqual(r.body.supervisor.ipcSchema.supported, [1]);
      assert.strictEqual(r.body.supervisor.ipcSchema.found, v === undefined ? null : JSON.stringify(v));
      assert.strictEqual(r.body.supervisor.haltedCode, 'coop_load_failed');
      assert.strictEqual(r.body.supervisor.coopLoad.failures, 3);
    }
    fs.writeFileSync(path.join(ctx.layout.runDir, 'hostguard-state.json'), JSON.stringify(stateFile({ state: 'STUCK', schemaVersion: 1 })));
    const ok = await ctx.call('GET', '/status');
    assert.strictEqual(ok.body.hostguard.state, 'STUCK');
    assert.strictEqual(ok.body.supervisor.ipcSchema, undefined);
  } finally {
    await ctx.done();
  }
});

test('Supervisor running: ipcSchema, udpListening and coopLoad are passed through', async function() {
  const ctx = await setup();
  try {
    ctx.sup.handler = function(req, body, res) {
      h.json(res, 200, { supervisor: { state: 'WAIT_TITLE', udpListening: false, coopLoad: { loaded: false, failures: 1, retries: 2 },
        ipcSchema: { ok: false, found: '2', supported: [1] } }, hostguard: null });
    };
    const r = await ctx.call('GET', '/status');
    assert.strictEqual(r.body.source, 'supervisor');
    assert.strictEqual(r.body.hostguard, null);
    assert.strictEqual(r.body.supervisor.ipcSchema.ok, false);
    assert.strictEqual(r.body.supervisor.udpListening, false);
    assert.strictEqual(r.body.supervisor.coopLoad.failures, 1);
  } finally {
    await ctx.done();
  }
});

test('watchdogOnly and degraded: passed through from the Supervisor, read from the state file without it', async function() {
  const ctx = await setup();
  try {
    ctx.sup.handler = function(req, body, res) {
      h.json(res, 200, { supervisor: { state: 'RUNNING' }, hostguard: { state: 'ACTIVE', watchdogOnly: false, degraded: [] },
        watchdogOnly: true, degraded: ['Game1.CurrentEvent', 42, 'x'.repeat(300)] });
    };
    const r = await ctx.call('GET', '/status');
    assert.strictEqual(r.body.source, 'supervisor');
    assert.strictEqual(r.body.watchdogOnly, true, 'the Supervisor top-level field wins');
    assert.deepStrictEqual(r.body.degraded, ['Game1.CurrentEvent', 'x'.repeat(120)]);
    ctx.sup.handler = function(req, body, res) {
      h.json(res, 200, { supervisor: { state: 'RUNNING' }, hostguard: { state: 'ACTIVE', watchdogOnly: true, degraded: ['a'] } });
    };
    const older = await ctx.call('GET', '/status');
    assert.strictEqual(older.body.watchdogOnly, true, 'an older Supervisor without the field: taken from hostguard');
    assert.deepStrictEqual(older.body.degraded, ['a']);
    ctx.sup.handler = function(req, body, res) { h.json(res, 200, { supervisor: { state: 'RUNNING' }, hostguard: null }); };
    const none = await ctx.call('GET', '/status');
    assert.strictEqual(none.body.watchdogOnly, null);
    assert.deepStrictEqual(none.body.degraded, []);
  } finally {
    await ctx.done();
  }
  const down = await setup({ supervisor: false });
  try {
    fs.writeFileSync(path.join(down.layout.runDir, 'hostguard-state.json'),
      JSON.stringify(stateFile({ watchdogOnly: true, degraded: ['Game1.activeClickableMenu'] })));
    const r = await down.call('GET', '/status');
    assert.strictEqual(r.body.source, 'files');
    assert.strictEqual(r.body.watchdogOnly, true);
    assert.deepStrictEqual(r.body.degraded, ['Game1.activeClickableMenu']);
  } finally {
    await down.done();
  }
});

test('hostguardNoHeartbeat: passed through (checked) from the Supervisor, null without it', async function() {
  const ctx = await setup();
  try {
    ctx.sup.handler = function(req, body, res) {
      h.json(res, 200, { supervisor: { state: 'WAIT_TITLE', hostguardHeartbeatSeen: false,
        hostguardNoHeartbeat: { sinceUtc: '2026-12-20T10:00:00.000Z', seconds: 361.4, pid: 77, limitSeconds: 300, extra: '<x>' } }, hostguard: null });
    };
    const r = await ctx.call('GET', '/status');
    assert.strictEqual(r.body.source, 'supervisor');
    assert.deepStrictEqual(r.body.hostguardNoHeartbeat, { sinceUtc: '2026-12-20T10:00:00.000Z', seconds: 361, pid: 77, limitSeconds: 300 });
    ctx.sup.handler = function(req, body, res) {
      h.json(res, 200, { supervisor: { state: 'WAIT_TITLE', hostguardNoHeartbeat: { sinceUtc: 'nonsense', seconds: 'x', pid: -1 } }, hostguard: null });
    };
    const bad = await ctx.call('GET', '/status');
    assert.deepStrictEqual(bad.body.hostguardNoHeartbeat, { sinceUtc: null, seconds: null, pid: null, limitSeconds: null });
    for (const v of [null, undefined, 'yes', [1]]) {
      ctx.sup.handler = function(req, body, res) { h.json(res, 200, { supervisor: { state: 'RUNNING', hostguardNoHeartbeat: v }, hostguard: null }); };
      const none = await ctx.call('GET', '/status');
      assert.strictEqual(none.body.hostguardNoHeartbeat, null, String(v));
    }
  } finally {
    await ctx.done();
  }
  const down = await setup({ supervisor: false });
  try {
    const r = await down.call('GET', '/status');
    assert.strictEqual(r.body.source, 'files');
    assert.strictEqual(r.body.hostguardNoHeartbeat, null);
  } finally {
    await down.done();
  }
});

test('no token file means the Supervisor is treated as not running', async function() {
  const ctx = await setup({ writeToken: false });
  try {
    const r = await ctx.call('GET', '/status');
    assert.strictEqual(r.body.source, 'files');
    assert.strictEqual(r.body.supervisor.running, false);
    assert.strictEqual(ctx.sup.requests.length, 0);
    const w = await ctx.call('POST', '/backup', {});
    assert.strictEqual(w.status, 503);
    assert.ok(/监督进程未运行/.test(w.body.error));
  } finally {
    await ctx.done();
  }
});

test('HostGuard not installed: detected=false and install flags explain why', async function() {
  const ctx = await setup({ supervisor: false, installDll: false });
  try {
    fs.mkdirSync(path.join(ctx.layout.gameDir, 'Mods', '.HostGuard.disabled'), { recursive: true });
    fs.writeFileSync(path.join(ctx.layout.gameDir, 'Mods', '.HostGuard.disabled', 'HostGuard.dll'), 'x');
    const r = await ctx.call('GET', '/status');
    assert.strictEqual(r.body.detected, false);
    assert.strictEqual(r.body.hostguard, null);
    assert.strictEqual(r.body.install.dll, false);
    assert.strictEqual(r.body.install.disabled, true);
  } finally {
    await ctx.done();
  }
});

test('Supervisor timeout: status falls back quickly with a timeout message', async function() {
  const ctx = await setup({ routerOpts: { timeoutMs: 200 } });
  try {
    ctx.sup.handler = function() { /* never answer */ };
    const started = Date.now();
    const r = await ctx.call('GET', '/status');
    const took = Date.now() - started;
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.body.source, 'files');
    assert.ok(/超时/.test(r.body.supervisor.message), r.body.supervisor.message);
    assert.ok(took < 2000, 'took ' + took + ' ms');
  } finally {
    await ctx.done();
  }
});

test('write timeout returns 503 and never hangs', async function() {
  const ctx = await setup({ routerOpts: { timeoutMs: 200, writeTimeoutMs: 300 } });
  try {
    ctx.sup.handler = function() { /* never answer */ };
    const r = await ctx.call('POST', '/wake', {});
    assert.strictEqual(r.status, 503);
    assert.ok(/超时/.test(r.body.error), r.body.error);
  } finally {
    await ctx.done();
  }
});

test('wrong token: reads fall back, writes return 502 (never 401, which would log the browser out)', async function() {
  const ctx = await setup();
  try {
    ctx.sup.token = 'something-else';
    const r = await ctx.call('GET', '/status');
    assert.strictEqual(r.body.source, 'files');
    assert.ok(/令牌/.test(r.body.supervisor.message));
    const w = await ctx.call('POST', '/halt/clear', {});
    assert.strictEqual(w.status, 502);
    assert.ok(/令牌/.test(w.body.error));
    assert.ok(JSON.stringify(w.body).indexOf(TOKEN) === -1);
  } finally {
    await ctx.done();
  }
});

test('Supervisor returning non-JSON is reported as a bad answer', async function() {
  const ctx = await setup();
  try {
    ctx.sup.handler = function(req, body, res) { res.writeHead(200); res.end('<html>oops</html>'); };
    const w = await ctx.call('POST', '/wake', {});
    assert.strictEqual(w.status, 502);
    const r = await ctx.call('GET', '/status');
    assert.strictEqual(r.body.source, 'files');
  } finally {
    await ctx.done();
  }
});

// ─── Admin / fallback details ─────────────────────────────────────

const WRITE_ROUTES = [
  ['POST', '/backup', {}], ['POST', '/restore', { id: 'daily/x.tar.gz', confirm: true }],
  ['POST', '/restart', { confirm: true }], ['POST', '/halt/clear', {}], ['POST', '/safe-mode/exit', {}],
  ['POST', '/wake', {}], ['POST', '/notify/test', {}], ['POST', '/rules/reload', {}],
  ['POST', '/policy', { festivalPolicy: 'skip', eventPolicy: 'play', ttlMinutes: 60 }],
  ['POST', '/command', { type: 'dump_snapshot' }], ['PUT', '/rules', { text: '{"version":1,"rules":[]}' }],
  ['POST', '/rules/rollback', { historyId: '20261216T050000000Z' }],
];

test('a logged-in user without the admin role can read but not act', async function() {
  const ctx = await setup();
  try {
    for (const w of WRITE_ROUTES) {
      const r = await ctx.call(w[0], w[1], w[2], 'viewer');
      assert.strictEqual(r.status, 403, w[1]);
      assert.ok(/管理员/.test(r.body.error));
    }
    assert.strictEqual(ctx.sup.requests.length, 0, 'nothing reached the Supervisor');
    ctx.sup.handler = function(req, body, res) { h.json(res, 200, { supervisor: { state: 'RUNNING' }, hostguard: null }); };
    const s = await ctx.call('GET', '/status', undefined, 'viewer');
    assert.strictEqual(s.status, 200);
    assert.deepStrictEqual(s.body.permissions, { admin: false, rulesEdit: true });
    assert.strictEqual(ctx.sup.requests[0].headers['x-actor'], 'panel:bob');
    const g = await ctx.call('GET', '/rules', undefined, 'viewer');
    assert.strictEqual(g.status, 200);
    assert.strictEqual(g.body.editable, false);
    assert.strictEqual((await ctx.call('POST', '/rules/validate', { text: '{}' }, 'viewer')).status, 200);
  } finally {
    await ctx.done();
  }
});

test('custom isAdmin option decides the admin check', async function() {
  const ctx = await setup({ routerOpts: { isAdmin: function() { return false; } } });
  try {
    assert.strictEqual((await ctx.call('POST', '/wake', {})).status, 403);
  } finally {
    await ctx.done();
  }
});

test('without an auth middleware every route answers 401', async function() {
  const origErr = console.error;
  const logged = [];
  console.error = function(m) { logged.push(String(m)); };
  let ctx;
  try {
    ctx = await setup({ routerOpts: { authMiddleware: null } });
  } finally {
    console.error = origErr;
  }
  try {
    assert.ok(/No auth middleware/.test(logged.join('\n')));
    assert.strictEqual((await ctx.call('GET', '/status')).status, 401);
    assert.strictEqual((await ctx.call('POST', '/wake', {})).status, 401);
    assert.strictEqual(ctx.sup.requests.length, 0);
  } finally {
    await ctx.done();
  }
});

test('rules editing is off unless switched on; reload still works', async function() {
  const saved = process.env.HOSTGUARD_PANEL_RULES_EDIT;
  delete process.env.HOSTGUARD_PANEL_RULES_EDIT;
  const ctx = await setup({ routerOpts: { rulesEditEnabled: undefined } });
  try {
    ctx.sup.handler = function(req, body, res) { h.json(res, 200, { accepted: true }); };
    fs.writeFileSync(ctx.layout.rulesFile, validRules(1));
    const g = await ctx.call('GET', '/rules');
    assert.strictEqual(g.body.editable, false);
    assert.strictEqual(g.body.editEnabled, false);
    assert.strictEqual(g.body.text, validRules(1));
    const put = await ctx.call('PUT', '/rules', { text: validRules(2) });
    assert.strictEqual(put.status, 403);
    assert.strictEqual(put.body.code, 'rules_edit_disabled');
    assert.ok(/HOSTGUARD_PANEL_RULES_EDIT/.test(put.body.error));
    const rb = await ctx.call('POST', '/rules/rollback', { historyId: '20261216T050000000Z' });
    assert.strictEqual(rb.status, 403);
    assert.strictEqual(fs.readFileSync(ctx.layout.rulesFile, 'utf-8'), validRules(1));
    assert.strictEqual(ctx.sup.requests.length, 0);
    const rl = await ctx.call('POST', '/rules/reload', {});
    assert.strictEqual(rl.status, 200);
    assert.strictEqual(ctx.sup.requests[0].url, '/api/rules/reload');
    assert.strictEqual(ctx.sup.requests[0].method, 'POST');
    assert.strictEqual(ctx.sup.requests[0].headers['x-actor'], 'panel:admin');
  } finally {
    await ctx.done();
  }
  process.env.HOSTGUARD_PANEL_RULES_EDIT = 'true';
  try {
    assert.strictEqual(hostguard._internal.resolveConfig({}).rulesEditEnabled, true);
    process.env.HOSTGUARD_PANEL_RULES_EDIT = 'false';
    assert.strictEqual(hostguard._internal.resolveConfig({}).rulesEditEnabled, false);
  } finally {
    if (saved === undefined) delete process.env.HOSTGUARD_PANEL_RULES_EDIT; else process.env.HOSTGUARD_PANEL_RULES_EDIT = saved;
  }
});

test('status fallback also shows restarts, last backup and HALTED from the Supervisor state file', async function() {
  const ctx = await setup({ supervisor: false });
  try {
    const restarts = [];
    for (let i = 0; i < 30; i++) restarts.push({ ts: '2026-12-16T05:00:' + (i < 10 ? '0' : '') + i + 'Z', reason: 'hung', source: 'auto' });
    fs.writeFileSync(path.join(ctx.layout.supervisorDataDir, 'state.json'), JSON.stringify({
      version: 1, halted: true, haltedReason: 'l5_repeat', haltedSince: '2026-12-16T05:00:00Z',
      restarts: restarts, lastBackup: { id: 'daily/a.tar.gz', kind: 'daily', ts: '2026-12-16T04:00:00Z', ok: true },
      frozen: null,
    }));
    const r = await ctx.call('GET', '/status');
    assert.strictEqual(r.body.source, 'files');
    assert.strictEqual(r.body.supervisor.haltedReason, 'l5_repeat');
    assert.strictEqual(r.body.supervisor.haltedSince, '2026-12-16T05:00:00Z');
    assert.strictEqual(r.body.supervisor.restarts.length, 20);
    assert.strictEqual(r.body.supervisor.restarts[19].ts, restarts[29].ts);
    assert.strictEqual(r.body.supervisor.lastBackup.id, 'daily/a.tar.gz');
    assert.strictEqual(r.body.supervisor.frozen, undefined);
    assert.strictEqual(r.body.supervisor.state, undefined, 'lifecycle state is unknown without the Supervisor');
  } finally {
    await ctx.done();
  }
});

test('real auth.js: login token passes, download token and missing token do not', async function() {
  const auth = require('../auth');
  const jwt = require('jsonwebtoken');
  const dataDir = h.makeTempDir('hg-auth2-');
  const origLog = console.log;
  console.log = function() {};
  try { await auth.initialize(dataDir); } finally { console.log = origLog; }
  const secret = JSON.parse(fs.readFileSync(path.join(dataDir, 'panel.json'), 'utf-8')).jwtSecret;
  // Same claims auth.js signToken() uses.
  const login = jwt.sign({ role: 'admin', iat: Math.floor(Date.now() / 1000) }, secret, { expiresIn: '24h' });
  const other = jwt.sign({ role: 'viewer', name: 'carol' }, secret, { expiresIn: '1h' });
  const dl = auth.signDownloadToken('hostguard/daily/a.tar.gz');
  const ctx = await setup({ routerOpts: { auth: auth, authMiddleware: auth.verifyMiddleware } });
  try {
    ctx.sup.handler = function(req, body, res) { h.json(res, 200, { ok: true }); };
    const bearer = function(tk) { return { Authorization: 'Bearer ' + tk }; };
    assert.strictEqual((await ctx.raw('GET', '/status')).status, 401);
    assert.strictEqual((await ctx.raw('GET', '/status', undefined, bearer('x.y.z'))).status, 401);
    assert.strictEqual((await ctx.raw('GET', '/status', undefined, bearer(dl))).status, 401, 'download token is not a login');
    assert.strictEqual((await ctx.raw('POST', '/wake', {}, bearer(dl))).status, 401);
    const ok = await ctx.raw('POST', '/wake', {}, bearer(login));
    assert.strictEqual(ok.status, 200);
    assert.strictEqual(ctx.sup.requests[ctx.sup.requests.length - 1].headers['x-actor'], 'panel:admin');
    const n = ctx.sup.requests.length;
    assert.strictEqual((await ctx.raw('POST', '/wake', {}, bearer(other))).status, 403);
    assert.strictEqual(ctx.sup.requests.length, n);
    const st = await ctx.raw('GET', '/status', undefined, bearer(other));
    assert.strictEqual(st.status, 200);
    assert.strictEqual(st.body.permissions.admin, false);
  } finally {
    await ctx.done();
  }
});

// ─── Events / fingerprints / overview ─────────────────────────────

test('events: limit is validated and forwarded', async function() {
  const ctx = await setup();
  try {
    ctx.sup.handler = function(req, body, res) {
      h.json(res, 200, { events: [{ ts: '2', type: 'state_change' }, { ts: '1', type: 'saved' }] });
    };
    const r = await ctx.call('GET', '/events?limit=20');
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.body.source, 'supervisor');
    assert.strictEqual(r.body.events.length, 2);
    assert.strictEqual(ctx.sup.requests[0].url, '/api/events?limit=20');
    for (const bad of ['0', '501', 'abc', '-1', '1e3', '5;rm']) {
      const b = await ctx.call('GET', '/events?limit=' + encodeURIComponent(bad));
      assert.strictEqual(b.status, 400, bad);
    }
    const d = await ctx.call('GET', '/events');
    assert.strictEqual(d.status, 200);
    assert.strictEqual(ctx.sup.requests[ctx.sup.requests.length - 1].url, '/api/events?limit=50');
  } finally {
    await ctx.done();
  }
});

test('events fallback reads events.jsonl newest first, skips bad lines, continues into events.1.jsonl', async function() {
  const ctx = await setup({ supervisor: false });
  try {
    const older = [1, 2, 3].map(function(i) { return JSON.stringify({ ts: 'old' + i, type: 'saved' }); }).join('\n') + '\n';
    const newer = [JSON.stringify({ ts: 'new1', type: 'state_change' }), '{broken', JSON.stringify({ ts: 'new2', type: 'escalate' }), ''].join('\n');
    fs.writeFileSync(path.join(ctx.layout.dataDir, 'events.1.jsonl'), older);
    fs.writeFileSync(path.join(ctx.layout.dataDir, 'events.jsonl'), newer);
    const r = await ctx.call('GET', '/events?limit=4');
    assert.strictEqual(r.body.source, 'files');
    assert.strictEqual(r.body.supervisorRunning, false);
    assert.strictEqual(r.body.message, '监督进程未运行');
    assert.deepStrictEqual(r.body.events.map(function(e) { return e.ts; }), ['new2', 'new1', 'old3']);
    const one = await ctx.call('GET', '/events?limit=1');
    assert.deepStrictEqual(one.body.events.map(function(e) { return e.ts; }), ['new2']);
  } finally {
    await ctx.done();
  }
});

test('fingerprints: supervisor pass-through and file fallback with offset/limit', async function() {
  const ctx = await setup();
  try {
    ctx.sup.handler = function(req, body, res) { h.json(res, 200, { items: [{ id: 'abc', count: 2 }], total: 1 }); };
    const r = await ctx.call('GET', '/fingerprints?offset=0&limit=10');
    assert.strictEqual(r.body.source, 'supervisor');
    assert.strictEqual(r.body.items[0].id, 'abc');
    assert.strictEqual(ctx.sup.requests[0].url, '/api/fingerprints?offset=0&limit=10');
    assert.strictEqual((await ctx.call('GET', '/fingerprints?offset=-1')).status, 400);
    assert.strictEqual((await ctx.call('GET', '/fingerprints?limit=1000')).status, 400);
    assert.strictEqual((await ctx.call('GET', '/fingerprints?limit=x')).status, 400);
  } finally {
    await ctx.done();
  }

  const down = await setup({ supervisor: false });
  try {
    const items = [
      { id: 'a', count: 1, lastSeen: '2026-12-10T00:00:00Z' },
      { id: 'b', count: 5, lastSeen: '2026-12-15T00:00:00Z' },
      { id: 'c', count: 3, lastSeen: '2026-12-12T00:00:00Z', ruleHit: 'ship-menu' },
    ];
    fs.writeFileSync(path.join(down.layout.dataDir, 'fingerprints.json'), JSON.stringify({ version: 1, items: items }));
    const r = await down.call('GET', '/fingerprints?offset=1&limit=1');
    assert.strictEqual(r.body.source, 'files');
    assert.strictEqual(r.body.total, 3);
    assert.deepStrictEqual(r.body.items.map(function(i) { return i.id; }), ['c']);
    const all = await down.call('GET', '/fingerprints');
    assert.deepStrictEqual(all.body.items.map(function(i) { return i.id; }), ['b', 'c', 'a']);
  } finally {
    await down.done();
  }
});

test('overview returns status plus the latest events in one call', async function() {
  const ctx = await setup({ supervisor: false });
  try {
    fs.writeFileSync(path.join(ctx.layout.runDir, 'hostguard-state.json'), JSON.stringify(stateFile()));
    const lines = [];
    for (let i = 0; i < 30; i++) lines.push(JSON.stringify({ ts: 't' + i, type: 'state_change' }));
    fs.writeFileSync(path.join(ctx.layout.dataDir, 'events.jsonl'), lines.join('\n') + '\n');
    const r = await ctx.call('GET', '/overview');
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.body.hostguard.state, 'ACTIVE');
    assert.strictEqual(r.body.events.length, 20);
    assert.strictEqual(r.body.events[0].ts, 't29');
    assert.strictEqual((await ctx.call('GET', '/overview?events=0')).status, 400);
  } finally {
    await ctx.done();
  }
});

// ─── Commands and actions ─────────────────────────────────────────

test('command whitelist: only the panel types are forwarded', async function() {
  const ctx = await setup();
  try {
    ctx.sup.handler = function(req, body, res) { h.json(res, 200, { accepted: true }); };
    for (const t of ['save_now', 'reload_rules', 'set_policy', 'exit_safe_mode', 'test_console', 'test_sleep_host', '', 'DUMP_SNAPSHOT']) {
      const r = await ctx.call('POST', '/command', { type: t, args: {} });
      assert.strictEqual(r.status, 400, t);
    }
    assert.strictEqual((await ctx.call('POST', '/command', { args: {} })).status, 400);
    assert.strictEqual(ctx.sup.requests.length, 0);

    for (const t of ['dump_snapshot', 'ready_host', 'warp_host_bed', 'start_festival_event']) {
      const r = await ctx.call('POST', '/command', { type: t, args: { sneaky: 'x' } });
      assert.strictEqual(r.status, 200, t);
      const last = ctx.sup.requests[ctx.sup.requests.length - 1];
      assert.strictEqual(last.url, '/api/command');
      assert.deepStrictEqual(last.body, { type: t, args: {} });
    }
  } finally {
    await ctx.done();
  }
});

test('force_level needs a valid level and confirm:true', async function() {
  const ctx = await setup();
  try {
    ctx.sup.handler = function(req, body, res) { h.json(res, 200, { accepted: true }); };
    assert.strictEqual((await ctx.call('POST', '/command', { type: 'force_level', args: { level: 'L3' } })).status, 400);
    assert.strictEqual((await ctx.call('POST', '/command', { type: 'force_level', args: { level: 'L3' }, confirm: 'true' })).status, 400);
    assert.strictEqual((await ctx.call('POST', '/command', { type: 'force_level', args: { level: 'L6' }, confirm: true })).status, 400);
    assert.strictEqual((await ctx.call('POST', '/command', { type: 'force_level', args: { level: 'l2' }, confirm: true })).status, 400);
    assert.strictEqual(ctx.sup.requests.length, 0);
    const ok = await ctx.call('POST', '/command', { type: 'force_level', args: { level: 'L5' }, confirm: true });
    assert.strictEqual(ok.status, 200);
    assert.deepStrictEqual(ctx.sup.requests[0].body, { type: 'force_level', args: { level: 'L5' } });
  } finally {
    await ctx.done();
  }
});

test('chat_say text must be 1..200 chars; control characters are flattened', async function() {
  const ctx = await setup();
  try {
    ctx.sup.handler = function(req, body, res) { h.json(res, 200, { accepted: true }); };
    assert.strictEqual((await ctx.call('POST', '/command', { type: 'chat_say', args: { text: '' } })).status, 400);
    assert.strictEqual((await ctx.call('POST', '/command', { type: 'chat_say', args: { text: 'x'.repeat(201) } })).status, 400);
    assert.strictEqual((await ctx.call('POST', '/command', { type: 'chat_say', args: { text: 5 } })).status, 400);
    const ok = await ctx.call('POST', '/command', { type: 'chat_say', args: { text: '大家好\n马上重启' } });
    assert.strictEqual(ok.status, 200);
    assert.deepStrictEqual(ctx.sup.requests[0].body, { type: 'chat_say', args: { text: '大家好 马上重启' } });
    const max = await ctx.call('POST', '/command', { type: 'chat_say', args: { text: '好'.repeat(200) } });
    assert.strictEqual(max.status, 200);
  } finally {
    await ctx.done();
  }
});

test('policy: enums and TTL 1..10080 are enforced (contract: API up to 10080, UI 1..1440)', async function() {
  const ctx = await setup();
  try {
    ctx.sup.handler = function(req, body, res) { h.json(res, 200, { accepted: true }); };
    const bad = [
      { festivalPolicy: 'maybe', eventPolicy: 'play', ttlMinutes: 60 },
      { festivalPolicy: 'attend', eventPolicy: 'skip', ttlMinutes: 60 },
      { festivalPolicy: 'attend', eventPolicy: 'play', ttlMinutes: 0 },
      { festivalPolicy: 'attend', eventPolicy: 'play', ttlMinutes: 10081 },
      { festivalPolicy: 'attend', eventPolicy: 'play', ttlMinutes: 1.5 },
      { festivalPolicy: 'attend', eventPolicy: 'play', ttlMinutes: '60' },
      { festivalPolicy: 'attend', eventPolicy: 'play' },
      {},
    ];
    for (const b of bad) {
      assert.strictEqual((await ctx.call('POST', '/policy', b)).status, 400, JSON.stringify(b));
    }
    assert.strictEqual(ctx.sup.requests.length, 0);
    for (const ttl of [1, 1440, 1441, 10080]) {
      const r = await ctx.call('POST', '/policy', { festivalPolicy: 'skip', eventPolicy: 'skip_private_only', ttlMinutes: ttl, extra: 1 });
      assert.strictEqual(r.status, 200);
      assert.deepStrictEqual(ctx.sup.requests[ctx.sup.requests.length - 1].body,
        { festivalPolicy: 'skip', eventPolicy: 'skip_private_only', ttlMinutes: ttl });
      assert.strictEqual(ctx.sup.requests[ctx.sup.requests.length - 1].url, '/api/policy');
    }
  } finally {
    await ctx.done();
  }
});

test('restart needs confirm:true and forwards the reason', async function() {
  const ctx = await setup();
  try {
    ctx.sup.handler = function(req, body, res) { h.json(res, 202, { accepted: true }); };
    assert.strictEqual((await ctx.call('POST', '/restart', { reason: 'x' })).status, 400);
    assert.strictEqual((await ctx.call('POST', '/restart', { reason: 'x'.repeat(201), confirm: true })).status, 400);
    assert.strictEqual(ctx.sup.requests.length, 0);
    const r = await ctx.call('POST', '/restart', { reason: '卡在节日', confirm: true });
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.body.success, true);
    assert.deepStrictEqual(ctx.sup.requests[0].body, { reason: '卡在节日' });
    await ctx.call('POST', '/restart', { confirm: true });
    assert.deepStrictEqual(ctx.sup.requests[1].body, { reason: '面板手动重启' });
  } finally {
    await ctx.done();
  }
});

test('simple actions map to the contract endpoints', async function() {
  const ctx = await setup();
  try {
    ctx.sup.handler = function(req, body, res) { h.json(res, 200, { ok: true }); };
    const map = [['/halt/clear', '/api/halt/clear'], ['/safe-mode/exit', '/api/safe-mode/exit'], ['/wake', '/api/wake'],
      ['/notify/test', '/api/notify/test'], ['/backup', '/api/backup']];
    for (const m of map) {
      const r = await ctx.call('POST', m[0], {});
      assert.strictEqual(r.status, 200, m[0]);
      const last = ctx.sup.requests[ctx.sup.requests.length - 1];
      assert.strictEqual(last.method, 'POST');
      assert.strictEqual(last.url, m[1]);
      assert.strictEqual(last.headers['x-supervisor-token'], TOKEN);
    }
  } finally {
    await ctx.done();
  }
});

test('Supervisor rejections keep their status and message (sanitized)', async function() {
  const ctx = await setup();
  try {
    ctx.sup.handler = function(req, body, res) { h.json(res, 409, { error: 'restart limit reached, see /home/steam/x' }); };
    const r = await ctx.call('POST', '/restart', { confirm: true });
    assert.strictEqual(r.status, 409);
    assert.ok(/监督进程拒绝了这个操作/.test(r.body.error));
    assert.ok(r.body.error.indexOf('/home/steam') === -1, r.body.error);
  } finally {
    await ctx.done();
  }
});

test('writes while the Supervisor is down return 503 with a plain message', async function() {
  const ctx = await setup({ supervisor: false });
  try {
    for (const p of ['/backup', '/halt/clear', '/safe-mode/exit', '/wake', '/notify/test']) {
      const r = await ctx.call('POST', p, {});
      assert.strictEqual(r.status, 503, p);
      assert.strictEqual(r.body.supervisorRunning, false);
      assert.ok(/监督进程未运行/.test(r.body.error));
    }
  } finally {
    await ctx.done();
  }
});

// ─── Backups ──────────────────────────────────────────────────────

function makeBackup(layout, rel) {
  const file = path.join(layout.backupsDir, 'hostguard', rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, 'tar-bytes:' + rel);
  return file;
}

test('backups list: supervisor answer, or files under backups/hostguard/ only', async function() {
  const ctx = await setup();
  try {
    ctx.sup.handler = function(req, body, res) { h.json(res, 200, { backups: [{ id: 'daily/a.tar.gz', kind: 'daily' }] }); };
    const r = await ctx.call('GET', '/backups');
    assert.strictEqual(r.body.source, 'supervisor');
    assert.strictEqual(r.body.backups[0].id, 'daily/a.tar.gz');
  } finally {
    await ctx.done();
  }

  const down = await setup({ supervisor: false });
  try {
    makeBackup(down.layout, 'daily/Farm_1-20261216-050000-spring13y1.tar.gz');
    makeBackup(down.layout, 'season-end/Farm_1-20261216-050000-spring28y1.tar.gz');
    makeBackup(down.layout, 'pre-restore/小明_123-20261216-060000.tar.gz');
    fs.writeFileSync(path.join(down.layout.backupsDir, 'panel-manual.tar.gz'), 'root backup');
    fs.writeFileSync(path.join(down.layout.backupsDir, 'hostguard', 'daily', 'notes.txt'), 'x');
    const r = await down.call('GET', '/backups');
    assert.strictEqual(r.body.source, 'files');
    const ids = r.body.backups.map(function(b) { return b.id; }).sort();
    assert.deepStrictEqual(ids, [
      'daily/Farm_1-20261216-050000-spring13y1.tar.gz',
      'pre-restore/小明_123-20261216-060000.tar.gz',
      'season-end/Farm_1-20261216-050000-spring28y1.tar.gz',
    ]);
    assert.strictEqual(r.body.backups.filter(function(b) { return b.kind === 'season-end'; }).length, 1);
  } finally {
    await down.done();
  }
});

const TRAVERSAL_IDS = [
  '../panel-manual.tar.gz',
  'daily/../../panel-manual.tar.gz',
  '/etc/passwd.tar.gz',
  'daily\\..\\x.tar.gz',
  '.hidden.tar.gz',
  'daily/.x.tar.gz',
  'daily//x.tar.gz',
  'x.txt',
  'daily/x.tar.gz\u0000.txt',
  './daily/x.tar.gz',
  'a/b/c/d/e.tar.gz',
  '',
];

test('restore: id format, traversal, existence and confirm are all checked', async function() {
  const ctx = await setup();
  try {
    ctx.sup.handler = function(req, body, res) { h.json(res, 202, { accepted: true }); };
    fs.writeFileSync(path.join(ctx.layout.backupsDir, 'panel-manual.tar.gz'), 'root');
    makeBackup(ctx.layout, 'daily/Farm_1-20261216-050000-spring13y1.tar.gz');
    for (const id of TRAVERSAL_IDS) {
      const r = await ctx.call('POST', '/restore', { id: id, confirm: true });
      assert.strictEqual(r.status, 400, JSON.stringify(id));
    }
    assert.strictEqual((await ctx.call('POST', '/restore', { id: 5, confirm: true })).status, 400);
    assert.strictEqual((await ctx.call('POST', '/restore', { id: 'daily/Farm_1-20261216-050000-spring13y1.tar.gz' })).status, 400);
    assert.strictEqual((await ctx.call('POST', '/restore', { id: 'daily/missing.tar.gz', confirm: true })).status, 404);
    assert.strictEqual(ctx.sup.requests.length, 0);
    const ok = await ctx.call('POST', '/restore', { id: 'daily/Farm_1-20261216-050000-spring13y1.tar.gz', confirm: true });
    assert.strictEqual(ok.status, 200);
    assert.deepStrictEqual(ctx.sup.requests[0].body, { id: 'daily/Farm_1-20261216-050000-spring13y1.tar.gz' });
    assert.strictEqual(ctx.sup.requests[0].url, '/api/restore');
  } finally {
    await ctx.done();
  }
});

test('backup download: signed short-lived token, no Authorization header needed, no traversal', async function() {
  const ctx = await setup({ supervisor: false });
  try {
    const id = 'daily/Farm_1-20261216-050000-spring13y1.tar.gz';
    makeBackup(ctx.layout, id);
    fs.writeFileSync(path.join(ctx.layout.backupsDir, 'panel-manual.tar.gz'), 'root');
    const t = await ctx.call('POST', '/backups/download-token', { id: id });
    assert.strictEqual(t.status, 200);
    assert.ok(t.body.token);
    const d = await ctx.raw('GET', '/backups/download?id=' + encodeURIComponent(id) + '&token=' + encodeURIComponent(t.body.token));
    assert.strictEqual(d.status, 200);
    assert.strictEqual(d.raw.toString(), 'tar-bytes:' + id);
    assert.ok(/attachment/.test(d.headers['content-disposition']));

    const wrongToken = await ctx.raw('GET', '/backups/download?id=' + encodeURIComponent(id) + '&token=nope');
    assert.strictEqual(wrongToken.status, 401);
    const otherFile = await ctx.raw('GET', '/backups/download?id=' + encodeURIComponent('daily/other.tar.gz') + '&token=' + encodeURIComponent(t.body.token));
    assert.strictEqual(otherFile.status, 401);
    for (const bad of TRAVERSAL_IDS) {
      const r = await ctx.raw('GET', '/backups/download?id=' + encodeURIComponent(bad) + '&token=' + encodeURIComponent(fakeAuth.signDownloadToken('hostguard/' + bad)));
      assert.strictEqual(r.status, 400, JSON.stringify(bad));
      const tk = await ctx.call('POST', '/backups/download-token', { id: bad });
      assert.strictEqual(tk.status, 400, JSON.stringify(bad));
    }
    assert.strictEqual((await ctx.call('POST', '/backups/download-token', { id: 'daily/missing.tar.gz' })).status, 404);
  } finally {
    await ctx.done();
  }
});

test('backup download works with the real auth.js token functions', async function() {
  const auth = require('../auth');
  const dataDir = h.makeTempDir('hg-auth-');
  const origLog = console.log;
  console.log = function() {};
  try {
    await auth.initialize(dataDir);
  } finally {
    console.log = origLog;
  }
  const ctx = await setup({ supervisor: false, routerOpts: { auth: auth } });
  try {
    const id = 'season-end/Farm_1-x.tar.gz';
    makeBackup(ctx.layout, id);
    const t = await ctx.call('POST', '/backups/download-token', { id: id });
    assert.strictEqual(t.status, 200);
    const d = await ctx.raw('GET', '/backups/download?id=' + encodeURIComponent(id) + '&token=' + encodeURIComponent(t.body.token));
    assert.strictEqual(d.status, 200);
    // A token minted by the saves page for a root-level file must not open a HostGuard backup and vice versa.
    const savesToken = auth.signDownloadToken('Farm_1-x.tar.gz');
    const cross = await ctx.raw('GET', '/backups/download?id=' + encodeURIComponent(id) + '&token=' + encodeURIComponent(savesToken));
    assert.strictEqual(cross.status, 401);
    assert.strictEqual(auth.verifyDownloadToken(t.body.token, 'Farm_1-x.tar.gz'), false);
  } finally {
    await ctx.done();
  }
});

// ─── Snapshots ────────────────────────────────────────────────────

test('snapshots: list and read, names validated', async function() {
  const ctx = await setup({ supervisor: false });
  try {
    const dir = path.join(ctx.layout.dataDir, 'snapshots');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, '2026-12-16T05-00-00Z.json'), JSON.stringify({ location: 'Desert' }));
    fs.writeFileSync(path.join(dir, 'notes.txt'), 'x');
    fs.writeFileSync(path.join(ctx.layout.dataDir, 'secret.json'), '{"x":1}');
    const list = await ctx.call('GET', '/snapshots');
    assert.deepStrictEqual(list.body.snapshots.map(function(s) { return s.name; }), ['2026-12-16T05-00-00Z.json']);
    const one = await ctx.call('GET', '/snapshots/2026-12-16T05-00-00Z.json');
    assert.strictEqual(one.body.snapshot.location, 'Desert');
    for (const bad of ['..%2Fsecret.json', '%2E%2E%2Fsecret.json', '.hidden.json', 'notes.txt']) {
      const r = await ctx.call('GET', '/snapshots/' + bad);
      assert.ok(r.status === 400 || r.status === 404, bad + ' -> ' + r.status);
      assert.ok(!(r.body && r.body.snapshot), bad);
    }
    assert.strictEqual((await ctx.call('GET', '/snapshots/missing.json')).status, 404);
  } finally {
    await ctx.done();
  }
});

// ─── Rules editor ─────────────────────────────────────────────────

test('rules: GET when the file is missing', async function() {
  const ctx = await setup();
  try {
    const r = await ctx.call('GET', '/rules');
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.body.exists, false);
    assert.deepStrictEqual(r.body.history, []);
    assert.strictEqual(r.body.limits.maxBytes, 256 * 1024);
    assert.strictEqual(r.body.limits.maxRules, 500);
    assert.ok(r.raw.toString().indexOf(ctx.layout.root) === -1, 'no absolute paths leak');
  } finally {
    await ctx.done();
  }
});

test('rules: validate endpoint returns Chinese errors', async function() {
  const ctx = await setup();
  try {
    const bad = await ctx.call('POST', '/rules/validate', { text: '{"version":1,"rules":[{"id":"a","match":{},"action":{"type":"x"}}]}' });
    assert.strictEqual(bad.status, 200);
    assert.strictEqual(bad.body.valid, false);
    assert.ok(bad.body.errors.length >= 2);
    const good = await ctx.call('POST', '/rules/validate', { text: validRules() });
    assert.strictEqual(good.body.valid, true);
    assert.strictEqual((await ctx.call('POST', '/rules/validate', {})).status, 400);
    assert.strictEqual(ctx.sup.requests.length, 0);
  } finally {
    await ctx.done();
  }
});

test('rules: save validates, writes atomically, keeps history of the old file, audits, asks for reload', async function() {
  const ctx = await setup();
  try {
    ctx.sup.handler = function(req, body, res) { h.json(res, 200, { accepted: true }); };
    const v1 = validRules(1, 'first');
    fs.writeFileSync(ctx.layout.rulesFile, v1);

    // invalid -> 400, file untouched, no history, no audit
    const bad = await ctx.call('PUT', '/rules', { text: '{"version":1,"rules":[{"id":"a"}]}' });
    assert.strictEqual(bad.status, 400);
    assert.ok(bad.body.errors.length > 0);
    assert.strictEqual(fs.readFileSync(ctx.layout.rulesFile, 'utf-8'), v1);
    assert.strictEqual(readAudit(ctx.layout).length, 0);
    assert.strictEqual(ctx.sup.requests.length, 0);
    assert.strictEqual((await ctx.call('PUT', '/rules', { text: 5 })).status, 400);

    const g = await ctx.call('GET', '/rules');
    assert.strictEqual(g.body.text, v1);
    assert.strictEqual(g.body.validation.valid, true);
    assert.strictEqual(g.body.parsed.rules[0].id, 'first');

    const v2 = validRules(2, 'second');
    const r = await ctx.call('PUT', '/rules', { text: v2, baseHash: g.body.hash }, 'alice');
    assert.strictEqual(r.status, 200, JSON.stringify(r.body));
    assert.strictEqual(r.body.success, true);
    assert.strictEqual(r.body.reload.requested, true);
    assert.strictEqual(fs.readFileSync(ctx.layout.rulesFile, 'utf-8'), v2);
    assert.ok(hostguard._internal.HISTORY_ID_RE.test(r.body.historyId));
    const histFile = path.join(ctx.layout.dataDir, 'rules-history', r.body.historyId + '.json');
    assert.strictEqual(fs.readFileSync(histFile, 'utf-8'), v1);
    // a plain .bak copy of the previous file sits next to it; no temp files left behind
    assert.strictEqual(fs.readFileSync(ctx.layout.rulesFile + '.bak', 'utf-8'), v1);
    assert.deepStrictEqual(fs.readdirSync(ctx.layout.modDir).sort(), ['HostGuard.dll', 'rules.json', 'rules.json.bak']);

    const reload = ctx.sup.requests[0];
    assert.strictEqual(reload.method, 'POST');
    assert.strictEqual(reload.url, '/api/rules/reload');
    assert.strictEqual(reload.headers['x-actor'], 'panel:alice');

    const audit = readAudit(ctx.layout);
    assert.strictEqual(audit.length, 1);
    assert.strictEqual(audit[0].action, 'rules_save');
    assert.strictEqual(audit[0].actor, 'panel:alice');
    assert.strictEqual(audit[0].result, 'ok');
    assert.strictEqual(audit[0].args.ruleCount, 1);
    assert.strictEqual(audit[0].args.previousSavedAs, r.body.historyId);
    assert.ok(typeof audit[0].ts === 'string');
    assert.ok(JSON.stringify(audit[0]).indexOf('second') === -1, 'audit line must not contain the rules text');

    // stale baseHash -> 409
    const stale = await ctx.call('PUT', '/rules', { text: validRules(3, 'third'), baseHash: g.body.hash });
    assert.strictEqual(stale.status, 409);
    assert.strictEqual(fs.readFileSync(ctx.layout.rulesFile, 'utf-8'), v2);

    // unchanged -> no history, no audit
    const same = await ctx.call('PUT', '/rules', { text: v2 });
    assert.strictEqual(same.body.unchanged, true);
    assert.strictEqual(readAudit(ctx.layout).length, 1);

    const list = await ctx.call('GET', '/rules');
    assert.strictEqual(list.body.history.length, 1);
    assert.strictEqual(list.body.history[0].id, r.body.historyId);
    const hv = await ctx.call('GET', '/rules/history/' + r.body.historyId);
    assert.strictEqual(hv.body.text, v1);
  } finally {
    await ctx.done();
  }
});

test('rules: first save creates the file without a history entry', async function() {
  const ctx = await setup();
  try {
    ctx.sup.handler = function(req, body, res) { h.json(res, 200, { accepted: true }); };
    const r = await ctx.call('PUT', '/rules', { text: validRules() });
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.body.historyId, null);
    assert.ok(fs.existsSync(ctx.layout.rulesFile));
  } finally {
    await ctx.done();
  }
});

test('rules: saving while the Supervisor is down still works and drops a reload_rules command file', async function() {
  const ctx = await setup({ supervisor: false });
  try {
    fs.writeFileSync(ctx.layout.rulesFile, validRules(1));
    const r = await ctx.call('PUT', '/rules', { text: validRules(2) });
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.body.reload.requested, true);
    assert.strictEqual(r.body.reload.viaFile, true);
    assert.ok(/监督进程未运行/.test(r.body.reload.message));
    assert.strictEqual(readAudit(ctx.layout).length, 1);
    // contract: run/commands/<unixMillis>-<id>.json with {id,type,args,source,requestedUtc}, no .tmp left
    const names = fs.readdirSync(path.join(ctx.layout.runDir, 'commands'));
    assert.strictEqual(names.length, 1, names.join(','));
    assert.ok(/^\d{13}-panel-[0-9a-f]{16}\.json$/.test(names[0]), names[0]);
    const cmd = JSON.parse(fs.readFileSync(path.join(ctx.layout.runDir, 'commands', names[0]), 'utf-8'));
    assert.strictEqual(cmd.type, 'reload_rules');
    assert.strictEqual(cmd.source, 'panel');
    assert.deepStrictEqual(cmd.args, {});
    assert.strictEqual(names[0], cmd.id ? names[0] : '');
    assert.ok(names[0].indexOf(cmd.id) !== -1);
    assert.ok(!isNaN(Date.parse(cmd.requestedUtc)));
  } finally {
    await ctx.done();
  }
});

test('rules: history keeps the newest 50', async function() {
  const ctx = await setup({ supervisor: false });
  try {
    const dir = path.join(ctx.layout.dataDir, 'rules-history');
    fs.mkdirSync(dir, { recursive: true });
    for (let i = 0; i < 55; i++) {
      const id = '2020010' + (1 + Math.floor(i / 10)) + 'T0000000' + String(i % 10) + '0Z';
      assert.ok(hostguard._internal.HISTORY_ID_RE.test(id), id);
      fs.writeFileSync(path.join(dir, id + '.json'), validRules(i));
    }
    fs.writeFileSync(path.join(dir, 'not-a-history-file.json'), 'x');
    fs.writeFileSync(ctx.layout.rulesFile, validRules(100));
    const r = await ctx.call('PUT', '/rules', { text: validRules(101) });
    assert.strictEqual(r.status, 200);
    const g = await ctx.call('GET', '/rules');
    assert.strictEqual(g.body.history.length, 50);
    assert.strictEqual(g.body.history[0].id, r.body.historyId, 'newest first');
    assert.ok(!fs.existsSync(path.join(dir, '20200101T000000000Z.json')), 'oldest pruned');
    assert.ok(fs.existsSync(path.join(dir, 'not-a-history-file.json')), 'unrelated files left alone');
  } finally {
    await ctx.done();
  }
});

test('rules: rollback validates the id strictly and refuses traversal', async function() {
  const ctx = await setup({ supervisor: false });
  try {
    fs.writeFileSync(ctx.layout.rulesFile, validRules(1));
    fs.writeFileSync(path.join(ctx.layout.dataDir, 'secret.json'), validRules(9));
    const badIds = ['../secret', '..%2Fsecret', '20261216T050000123Z/../../secret', '/etc/passwd', '20261216T050000123Z.json',
      '2026-12-16', '', 5, null, '20261216T050000123Z\u0000', ' 20261216T050000123Z'];
    for (const id of badIds) {
      const r = await ctx.call('POST', '/rules/rollback', { historyId: id });
      assert.strictEqual(r.status, 400, JSON.stringify(id));
    }
    for (const id of ['..%2Fsecret', '..', '.%2E%2Fsecret']) {
      const r = await ctx.call('GET', '/rules/history/' + id);
      assert.ok(r.status === 400 || r.status === 404, id + ' -> ' + r.status);
      assert.ok(!(r.body && r.body.text), id);
    }
    assert.strictEqual((await ctx.call('POST', '/rules/rollback', { historyId: '20261216T050000123Z' })).status, 404);
    assert.strictEqual(fs.readFileSync(ctx.layout.rulesFile, 'utf-8'), validRules(1));
  } finally {
    await ctx.done();
  }
});

test('rules: rollback restores an old version, keeps the current one in history, audits', async function() {
  const ctx = await setup();
  try {
    ctx.sup.handler = function(req, body, res) { h.json(res, 200, { accepted: true }); };
    const v1 = validRules(1, 'one');
    const v2 = validRules(2, 'two');
    fs.writeFileSync(ctx.layout.rulesFile, v1);
    const s = await ctx.call('PUT', '/rules', { text: v2 });
    assert.strictEqual(s.status, 200);
    const r = await ctx.call('POST', '/rules/rollback', { historyId: s.body.historyId });
    assert.strictEqual(r.status, 200, JSON.stringify(r.body));
    assert.strictEqual(fs.readFileSync(ctx.layout.rulesFile, 'utf-8'), v1);
    assert.strictEqual(fs.readFileSync(path.join(ctx.layout.dataDir, 'rules-history', r.body.historyId + '.json'), 'utf-8'), v2);
    const audit = readAudit(ctx.layout);
    assert.strictEqual(audit.length, 2);
    assert.strictEqual(audit[1].action, 'rules_rollback');
    assert.strictEqual(audit[1].args.historyId, s.body.historyId);
    assert.strictEqual(ctx.sup.requests.filter(function(q) { return q.url === '/api/rules/reload'; }).length, 2);

    // a history copy that is itself invalid cannot be rolled back to
    const badId = '20200101T000000000Z';
    fs.writeFileSync(path.join(ctx.layout.dataDir, 'rules-history', badId + '.json'), '{"version":1');
    const bad = await ctx.call('POST', '/rules/rollback', { historyId: badId });
    assert.strictEqual(bad.status, 400);
    assert.ok(/历史版本本身有错误/.test(bad.body.error));
    assert.strictEqual(fs.readFileSync(ctx.layout.rulesFile, 'utf-8'), v1);
  } finally {
    await ctx.done();
  }
});

test('rules: write failures are reported without absolute paths and audited as errors', async function() {
  const layoutCtx = await setup({ supervisor: false });
  await layoutCtx.done();
  // rulesFile whose parent "directory" is a regular file -> mkdir/rename fails
  const blocker = path.join(layoutCtx.layout.root, 'blocker');
  fs.writeFileSync(blocker, 'x');
  const ctx = await setup({ supervisor: false, routerOpts: { rulesFile: path.join(blocker, 'rules.json') } });
  try {
    const r = await ctx.call('PUT', '/rules', { text: validRules() });
    assert.strictEqual(r.status, 500);
    assert.strictEqual(r.body.error, '保存规则文件失败');
    assert.ok(r.raw.toString().indexOf(os_tmp()) === -1, r.raw.toString());
    const audit = readAudit(ctx.layout);
    assert.strictEqual(audit.length, 1);
    assert.ok(/^error/.test(audit[0].result));
  } finally {
    await ctx.done();
  }
});

function os_tmp() {
  return require('os').tmpdir();
}

test('rules: concurrent saves are serialized and each gets its own history entry', async function() {
  const ctx = await setup({ supervisor: false });
  try {
    fs.writeFileSync(ctx.layout.rulesFile, validRules(0));
    const results = await Promise.all([1, 2, 3, 4, 5].map(function(i) {
      return ctx.call('PUT', '/rules', { text: validRules(i, 'r' + i) });
    }));
    results.forEach(function(r) { assert.strictEqual(r.status, 200); });
    const ids = results.map(function(r) { return r.body.historyId; });
    assert.strictEqual(new Set(ids).size, 5, JSON.stringify(ids));
    const g = await ctx.call('GET', '/rules');
    assert.strictEqual(g.body.history.length, 5);
    assert.strictEqual(readAudit(ctx.layout).length, 5);
  } finally {
    await ctx.done();
  }
});

// ─── Env-configured paths ─────────────────────────────────────────

test('paths and port can come from environment variables', async function() {
  const layout = h.makeLayout();
  const port = await h.freePort();
  fs.writeFileSync(path.join(layout.runDir, 'hostguard-state.json'), JSON.stringify(stateFile({ state: 'IN_FESTIVAL' })));
  fs.writeFileSync(path.join(layout.dataDir, 'events.jsonl'), JSON.stringify({ ts: 'x', type: 'festival_start' }) + '\n');
  const saved = {};
  const env = {
    HOSTGUARD_RUN_DIR: layout.runDir,
    HOSTGUARD_DATA_DIR: layout.dataDir,
    SUPERVISOR_DATA_DIR: layout.supervisorDataDir,
    GAME_DIR: layout.gameDir,
    BACKUPS_DIR: layout.backupsDir,
    SUPERVISOR_API_PORT: String(port),
    SUPERVISOR_API_TIMEOUT_MS: '500',
  };
  Object.keys(env).forEach(function(k) { saved[k] = process.env[k]; process.env[k] = env[k]; });
  let server;
  try {
    const cfg = hostguard._internal.resolveConfig({});
    assert.strictEqual(cfg.runDir, layout.runDir);
    assert.strictEqual(cfg.port, port);
    assert.strictEqual(cfg.timeoutMs, 500);
    assert.strictEqual(cfg.rulesFile, path.join(layout.gameDir, 'Mods', 'HostGuard', 'rules.json'));
    assert.strictEqual(cfg.hostguardBackupsDir, path.join(layout.backupsDir, 'hostguard'));

    const app = express();
    app.use('/api/hostguard', hostguard.createRouter({ authMiddleware: fakeAuthMiddleware }));
    server = require('http').createServer(app);
    const appPort = await h.listen(server);
    const r = await h.request(appPort, 'GET', '/api/hostguard/overview', undefined, { Authorization: 'Bearer good' });
    assert.strictEqual(r.body.hostguard.state, 'IN_FESTIVAL');
    assert.strictEqual(r.body.events[0].type, 'festival_start');
    assert.strictEqual(r.body.supervisor.running, false);
  } finally {
    Object.keys(env).forEach(function(k) {
      if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k];
    });
    if (server) await h.close(server);
  }
});

test('default paths follow the contract', function() {
  const cfg = hostguard._internal.resolveConfig({});
  assert.strictEqual(cfg.runDir, '/home/steam/.local/share/puppy-stardew/run');
  assert.strictEqual(cfg.dataDir, '/home/steam/.local/share/puppy-stardew/logs/hostguard');
  assert.strictEqual(cfg.supervisorDataDir, '/home/steam/.local/share/puppy-stardew/logs/supervisor');
  assert.strictEqual(cfg.rulesFile, '/home/steam/stardewvalley/Mods/HostGuard/rules.json');
  assert.strictEqual(cfg.hostguardBackupsDir, '/home/steam/.local/share/puppy-stardew/backups/hostguard');
  assert.strictEqual(cfg.host, '127.0.0.1');
  assert.strictEqual(cfg.port, 18701);
  assert.strictEqual(cfg.historyKeep, 50);
});

test('backup id validator', function() {
  const v = hostguard._internal.validateBackupId;
  assert.strictEqual(v('daily/Farm_123-20261216-050000-spring13y1.tar.gz'), true);
  assert.strictEqual(v('pre-restore/小明_1-x.tar.gz'), true);
  assert.strictEqual(v('x.tar.gz'), true);
  TRAVERSAL_IDS.forEach(function(id) { assert.strictEqual(v(id), false, JSON.stringify(id)); });
  assert.strictEqual(v('..'), false);
  assert.strictEqual(v('daily/...tar.gz'), false);
});

// Sends a body without waiting for the server to read it all; a 413 may come back (and the
// socket close) before the upload finished, which is fine here.
function sendBody(port, urlPath, payload, chunked) {
  return new Promise(function(resolve, reject) {
    const headers = { 'Content-Type': 'application/json', Authorization: 'Bearer good' };
    if (!chunked) headers['Content-Length'] = payload.length;
    let done = false;
    const req = require('http').request({ host: '127.0.0.1', port: port, method: 'PUT', path: urlPath, headers: headers, agent: false }, function(res) {
      const chunks = [];
      res.on('data', function(c) { chunks.push(c); });
      res.on('end', function() {
        done = true;
        let body = null;
        try { body = JSON.parse(Buffer.concat(chunks).toString('utf-8')); } catch (e) {}
        resolve({ status: res.statusCode, body: body });
      });
    });
    req.on('error', function(err) { if (!done) setTimeout(function() { if (!done) reject(err); }, 500); });
    if (chunked) {
      for (let i = 0; i < payload.length; i += 256 * 1024) req.write(payload.slice(i, i + 256 * 1024));
    } else {
      req.write(payload);
    }
    req.end();
  });
}

test('2 MB body limit holds even behind a global 70 MB parser (as in server.js)', async function() {
  const layout = h.makeLayout();
  fs.writeFileSync(layout.rulesFile, validRules(1));
  const app = express();
  // Same order as server.js: HostGuard parser first, then the global big parsers.
  app.use('/api/hostguard', hostguard.bodyParser());
  app.use(express.json({ limit: '70mb' }));
  app.use(express.urlencoded({ extended: false, limit: '70mb' }));
  app.use('/api/hostguard', hostguard.createRouter({
    authMiddleware: fakeAuthMiddleware, auth: fakeAuth, gameDir: layout.gameDir, logDir: layout.logDir,
    runDir: layout.runDir, backupsDir: layout.backupsDir, port: await h.freePort(), timeoutMs: 500, rulesEditEnabled: true,
  }));
  let reachedOther = 0;
  app.put('/api/other', function(req, res) { reachedOther = JSON.stringify(req.body).length; res.json({ ok: true }); });
  const server = require('http').createServer(app);
  const port = await h.listen(server);
  try {
    assert.strictEqual(hostguard.BODY_LIMIT_BYTES, 2 * 1024 * 1024);
    const big = Buffer.from(JSON.stringify({ text: 'x'.repeat(3 * 1024 * 1024) }));
    const r1 = await sendBody(port, '/api/hostguard/rules', big, false);
    assert.strictEqual(r1.status, 413);
    assert.ok(/2 MB/.test(r1.body.error));
    const r2 = await sendBody(port, '/api/hostguard/rules', big, true);
    assert.strictEqual(r2.status, 413, 'chunked body without Content-Length is limited too');
    assert.strictEqual(fs.readFileSync(layout.rulesFile, 'utf-8'), validRules(1), 'rules file untouched');
    // Under 2 MB the request reaches the route (which then refuses a rules file over 256 KB).
    const mid = Buffer.from(JSON.stringify({ text: 'x'.repeat(1024 * 1024) }));
    const r3 = await sendBody(port, '/api/hostguard/rules', mid, false);
    assert.strictEqual(r3.status, 400);
    assert.notStrictEqual(r3.status, 413);
    // Bad JSON answers in JSON, not with an HTML error page.
    const r4 = await sendBody(port, '/api/hostguard/rules', Buffer.from('{bad'), false);
    assert.strictEqual(r4.status, 400);
    assert.ok(r4.body && typeof r4.body.error === 'string');
    // Other routes keep the big global limit.
    const r5 = await sendBody(port, '/api/other', big, false);
    assert.strictEqual(r5.status, 200);
    assert.ok(reachedOther > 3 * 1024 * 1024);
  } finally {
    await h.close(server);
  }
});
