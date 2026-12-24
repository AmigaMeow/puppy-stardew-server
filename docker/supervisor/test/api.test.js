'use strict';
// REST API: 127.0.0.1 binding, token auth, audit log, body limit, every contract endpoint.
// Copyright (c) 2026 Puppy Stardew Server Contributors. MIT License.

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const h = require('./harness');
const api = require('../lib/api');

function startSup(env) {
  const root = h.tmpDir();
  const notifier = h.fakeNotifier();
  const s = h.makeSup(root, { env: env, notifier: notifier, findGame: function () { return null; } });
  return s.sup.start().then(function (port) {
    const token = s.sup.api.token();
    return { root: root, sup: s.sup, cfg: s.cfg, port: port, token: token, notifier: notifier, lines: s.lines };
  });
}

function readAudit(cfg) {
  try {
    return fs.readFileSync(cfg.paths.auditFile, 'utf8').split('\n').filter(Boolean).map(function (l) { return JSON.parse(l); });
  } catch (e) { return []; }
}

h.test('tokenEquals: constant-time compare of different lengths', function () {
  assert.strictEqual(api.tokenEquals('abc', 'abc'), true);
  assert.strictEqual(api.tokenEquals('abc', 'abcd'), false);
  assert.strictEqual(api.tokenEquals('', 'abc'), false);
  assert.strictEqual(api.tokenEquals('abc', ''), false);
  assert.strictEqual(api.tokenEquals(undefined, 'abc'), false);
});

h.test('binds 127.0.0.1 only; generated token in run/supervisor-token with mode 600', function () {
  return startSup().then(function (c) {
    const addr = c.sup.api.server.address();
    assert.strictEqual(addr.address, '127.0.0.1');
    assert.ok(c.port > 0);
    const st = fs.statSync(c.cfg.paths.tokenFile);
    assert.strictEqual(st.mode & 0o777, 0o600);
    const fileToken = fs.readFileSync(c.cfg.paths.tokenFile, 'utf8').trim();
    assert.ok(/^[0-9a-f]{64}$/.test(fileToken));
    assert.strictEqual(fileToken, c.token);
  });
});

h.test('token from SUPERVISOR_API_TOKEN is used and no token file is written', function () {
  return startSup({ SUPERVISOR_API_TOKEN: 'env-token-123456' }).then(function (c) {
    assert.strictEqual(c.token, 'env-token-123456');
    assert.ok(!fs.existsSync(c.cfg.paths.tokenFile));
    return h.request(c.port, 'GET', '/api/status', { token: 'env-token-123456' }).then(function (r) {
      assert.strictEqual(r.status, 200);
    });
  });
});

h.test('requests without or with a wrong token get 401 and are not executed', function () {
  return startSup().then(function (c) {
    return h.request(c.port, 'GET', '/api/status').then(function (r) {
      assert.strictEqual(r.status, 401);
      assert.deepStrictEqual(r.json, { error: 'unauthorized' });
      return h.request(c.port, 'POST', '/api/backup', { token: c.token + 'x', body: {} });
    }).then(function (r) {
      assert.strictEqual(r.status, 401);
      assert.strictEqual(c.sup.backups.list().length, 0);
      return h.request(c.port, 'GET', '/api/status', { token: c.token.slice(0, 10) });
    }).then(function (r) {
      assert.strictEqual(r.status, 401);
      // The rejected token never shows up in the log.
      c.lines.forEach(function (l) { assert.ok(l.indexOf(c.token) < 0); });
    });
  });
});

h.test('GET /api/status has the contract shape', function () {
  return startSup().then(function (c) {
    h.writeState(c.cfg.paths.runDir, { pid: 4321, state: 'ACTIVE' });
    return h.request(c.port, 'GET', '/api/status', { token: c.token }).then(function (r) {
      assert.strictEqual(r.status, 200);
      const s = r.json.supervisor;
      ['state', 'since', 'restarts', 'halted', 'haltedReason', 'frozen', 'lastBackup'].forEach(function (k) {
        assert.ok(Object.prototype.hasOwnProperty.call(s, k), 'supervisor.' + k);
      });
      assert.ok(Array.isArray(s.restarts));
      assert.strictEqual(s.halted, false);
      assert.strictEqual(s.frozen, false);
      assert.strictEqual(typeof s.state, 'string');
      assert.ok(Object.prototype.hasOwnProperty.call(r.json, 'hostguard'));
      assert.ok(Object.prototype.hasOwnProperty.call(r.json, 'heartbeatAgeSeconds'));
      return h.waitFor(function () { return c.sup.hgRaw; }, 2000, 'state read');
    }).then(function () {
      return h.request(c.port, 'GET', '/api/status', { token: c.token });
    }).then(function (r) {
      assert.strictEqual(r.json.hostguard.pid, 4321);
      assert.strictEqual(typeof r.json.heartbeatAgeSeconds, 'number');
    });
  });
});

h.test('GET /api/events (newest first, limit), /api/fingerprints (paging), /api/backups', function () {
  return startSup().then(function (c) {
    const dir = c.cfg.paths.hostguardDataDir;
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'events.1.jsonl'), JSON.stringify({ type: 'old', n: 0 }) + '\n');
    for (let i = 1; i <= 5; i++) h.appendEvent(dir, { type: 'state_change', n: i });
    const items = [];
    for (let i = 0; i < 7; i++) items.push({ id: 'fp' + i, lastSeen: new Date(Date.UTC(2026, 0, 1 + i)).toISOString(), count: i });
    fs.writeFileSync(path.join(dir, 'fingerprints.json'), JSON.stringify({ version: 1, items: items }));
    return h.request(c.port, 'GET', '/api/events?limit=3', { token: c.token }).then(function (r) {
      assert.strictEqual(r.status, 200);
      assert.deepStrictEqual(r.json.events.map(function (e) { return e.n; }), [5, 4, 3]);
      return h.request(c.port, 'GET', '/api/events?limit=50', { token: c.token });
    }).then(function (r) {
      assert.deepStrictEqual(r.json.events.map(function (e) { return e.n; }), [5, 4, 3, 2, 1, 0]);
      return h.request(c.port, 'GET', '/api/events?limit=abc', { token: c.token });
    }).then(function (r) {
      assert.strictEqual(r.status, 400);
      return h.request(c.port, 'GET', '/api/fingerprints?offset=2&limit=2', { token: c.token });
    }).then(function (r) {
      assert.strictEqual(r.status, 200);
      assert.strictEqual(r.json.total, 7);
      assert.deepStrictEqual(r.json.items.map(function (x) { return x.id; }), ['fp4', 'fp3']);
      return h.request(c.port, 'GET', '/api/backups', { token: c.token });
    }).then(function (r) {
      assert.strictEqual(r.status, 200);
      assert.deepStrictEqual(r.json, { backups: [] });
    });
  });
});

h.test('POST /api/command: whitelist, validation, pass-through, audit with X-Actor', function () {
  return startSup().then(function (c) {
    const hg = h.fakeHostGuard(c.cfg.paths.commandsDir, function (cmd) {
      return cmd.type === 'save_now' ? { accepted: false, error: 'players_online' } : { accepted: true, result: { echoed: cmd.args } };
    });
    const hdr = { 'X-Actor': 'alice' };
    return h.request(c.port, 'POST', '/api/command', { token: c.token, headers: hdr, body: { type: 'rm_rf', args: {} } }).then(function (r) {
      assert.strictEqual(r.status, 400);
      assert.strictEqual(r.json.error, 'command_not_allowed');
      return h.request(c.port, 'POST', '/api/command', { token: c.token, headers: hdr, body: { type: 'chat_say', args: { text: new Array(202).join('x') } } });
    }).then(function (r) {
      assert.strictEqual(r.status, 400);
      return h.request(c.port, 'POST', '/api/command', { token: c.token, headers: hdr, body: { type: 'chat_say', args: { text: '你好' } } });
    }).then(function (r) {
      assert.strictEqual(r.status, 200);
      assert.strictEqual(r.json.accepted, true);
      assert.deepStrictEqual(r.json.result, { echoed: { text: '你好' } });
      const cmd = hg.got.filter(function (x) { return x.type === 'chat_say'; })[0];
      assert.strictEqual(cmd.source, 'panel');
      assert.ok(cmd.id && cmd.requestedUtc);
      return h.request(c.port, 'POST', '/api/command', { token: c.token, headers: hdr, body: { type: 'save_now' } });
    }).then(function (r) {
      assert.strictEqual(r.status, 409);
      assert.strictEqual(r.json.error, 'players_online');
      const audit = readAudit(c.cfg);
      assert.strictEqual(audit.length, 4);
      audit.forEach(function (a) {
        assert.strictEqual(a.actor, 'alice');
        assert.strictEqual(a.action, '/api/command');
        assert.ok(a.ts && a.args && a.result);
      });
      assert.strictEqual(audit[2].result.ok, true);
      assert.strictEqual(audit[3].result.error, 'players_online');
      assert.strictEqual(fs.statSync(c.cfg.paths.auditFile).mode & 0o777, 0o600);
    });
  });
});

h.test('POST /api/policy, /api/rules/reload, /api/safe-mode/exit send the matching commands', function () {
  return startSup().then(function (c) {
    const hg = h.fakeHostGuard(c.cfg.paths.commandsDir);
    return h.request(c.port, 'POST', '/api/policy', { token: c.token, body: { festivalPolicy: 'skip', eventPolicy: 'play', ttlMinutes: 30 } }).then(function (r) {
      assert.strictEqual(r.status, 200);
      return h.request(c.port, 'POST', '/api/policy', { token: c.token, body: { festivalPolicy: 'bogus' } });
    }).then(function (r) {
      assert.strictEqual(r.status, 400);
      return h.request(c.port, 'POST', '/api/rules/reload', { token: c.token });
    }).then(function (r) {
      assert.strictEqual(r.status, 200);
      return h.request(c.port, 'POST', '/api/safe-mode/exit', { token: c.token, body: {} });
    }).then(function (r) {
      assert.strictEqual(r.status, 200);
      assert.deepStrictEqual(hg.types(), ['set_policy', 'reload_rules', 'exit_safe_mode']);
      assert.deepStrictEqual(hg.got[0].args, { festivalPolicy: 'skip', eventPolicy: 'play', ttlMinutes: 30 });
      assert.deepStrictEqual(readAudit(c.cfg).map(function (a) { return a.actor; }), ['api', 'api', 'api', 'api']);
    });
  });
});

h.test('command not picked up by HostGuard: 504 and the command file is taken back', function () {
  return startSup().then(function (c) {
    c.cfg.commandTimeoutMs = 300;
    return h.request(c.port, 'POST', '/api/rules/reload', { token: c.token }).then(function (r) {
      assert.strictEqual(r.status, 504);
      assert.strictEqual(r.json.done, false);
      const left = fs.readdirSync(c.cfg.paths.commandsDir).filter(function (n) { return /\.json$/.test(n); });
      assert.deepStrictEqual(left, []);
    });
  });
});

h.test('POST /api/halt/clear, /api/wake, /api/notify/test, /api/restart without a game', function () {
  return startSup().then(function (c) {
    c.sup.persist.data.halted = true;
    c.sup.persist.data.haltedReason = 'x';
    c.sup.persist.save();
    return h.request(c.port, 'POST', '/api/halt/clear', { token: c.token, body: {} }).then(function (r) {
      assert.strictEqual(r.status, 200);
      assert.deepStrictEqual(r.json, { halted: false, changed: true });
      const saved = JSON.parse(fs.readFileSync(c.cfg.paths.persistFile, 'utf8'));
      assert.strictEqual(saved.halted, false);
      return h.request(c.port, 'POST', '/api/wake', { token: c.token });
    }).then(function (r) {
      assert.deepStrictEqual(r.json, { wasFrozen: false });
      return h.request(c.port, 'POST', '/api/notify/test', { token: c.token });
    }).then(function (r) {
      assert.strictEqual(r.status, 200);
      assert.deepStrictEqual(c.notifier.types(), ['test']);
      return h.request(c.port, 'POST', '/api/restart', { token: c.token, body: { reason: 'manual' } });
    }).then(function (r) {
      assert.strictEqual(r.status, 409);
      assert.strictEqual(r.json.error, 'game_not_running');
      const actions = readAudit(c.cfg).map(function (a) { return a.action; });
      assert.deepStrictEqual(actions, ['/api/halt/clear', '/api/wake', '/api/notify/test', '/api/restart']);
    });
  });
});

h.test('body limit (413), invalid JSON (400), wrong method (405), unknown path (404)', function () {
  return startSup().then(function (c) {
    const big = JSON.stringify({ reason: new Array(api.MAX_BODY + 10).join('a') });
    return h.request(c.port, 'POST', '/api/restart', { token: c.token, raw: big }).then(function (r) {
      assert.strictEqual(r.status, 413);
      return h.request(c.port, 'POST', '/api/restart', { token: c.token, raw: '{not json' });
    }).then(function (r) {
      assert.strictEqual(r.status, 400);
      assert.strictEqual(r.json.error, 'invalid_json');
      return h.request(c.port, 'POST', '/api/restart', { token: c.token, raw: '[1,2]' });
    }).then(function (r) {
      assert.strictEqual(r.status, 400);
      return h.request(c.port, 'GET', '/api/backup', { token: c.token });
    }).then(function (r) {
      assert.strictEqual(r.status, 405);
      return h.request(c.port, 'POST', '/api/status', { token: c.token });
    }).then(function (r) {
      assert.strictEqual(r.status, 405);
      return h.request(c.port, 'GET', '/api/nope', { token: c.token });
    }).then(function (r) {
      assert.strictEqual(r.status, 404);
    });
  });
});

h.test('audit args hide token-like fields and never contain the API token', function () {
  return startSup().then(function (c) {
    return h.request(c.port, 'POST', '/api/restart', { token: c.token, body: { reason: 'r', token: c.token, password: 'pw123' } }).then(function () {
      const text = fs.readFileSync(c.cfg.paths.auditFile, 'utf8');
      assert.ok(text.indexOf(c.token) < 0);
      assert.ok(text.indexOf('pw123') < 0);
      const a = readAudit(c.cfg)[0];
      assert.strictEqual(a.args.token, '***');
      assert.strictEqual(a.args.reason, 'r');
    });
  });
});

h.test('POST /api/backup makes a manual backup; POST /api/restore registers it', function () {
  return startSup().then(function (c) {
    h.fakeSave(c.cfg.paths.savesDir, 'Farm_1');
    let id;
    return h.request(c.port, 'POST', '/api/backup', { token: c.token, headers: { 'X-Actor': 'bob' } }).then(function (r) {
      assert.strictEqual(r.status, 200);
      const b = r.json.backup;
      id = b.id;
      assert.ok(/^manual\/Farm_1-\d{8}-\d{6}\.tar\.gz$/.test(b.id), b.id);
      assert.ok(b.size > 0);
      return h.request(c.port, 'GET', '/api/backups', { token: c.token });
    }).then(function (r) {
      const b = r.json.backups[0];
      ['id', 'kind', 'file', 'size', 'createdUtc', 'gameDate'].forEach(function (k) { assert.ok(Object.prototype.hasOwnProperty.call(b, k), k); });
      assert.strictEqual(b.kind, 'manual');
      return h.request(c.port, 'POST', '/api/restore', { token: c.token, body: { id: '../../etc/passwd' } });
    }).then(function (r) {
      assert.strictEqual(r.status, 404);
      return h.request(c.port, 'POST', '/api/restore', { token: c.token, body: { id: id } });
    }).then(function (r) {
      assert.strictEqual(r.status, 202);
      assert.strictEqual(r.json.gameStopping, false);
      const pending = JSON.parse(fs.readFileSync(c.cfg.paths.restorePendingFile, 'utf8'));
      assert.strictEqual(pending.id, id);
      assert.strictEqual(pending.saveName, 'Farm_1');
      assert.strictEqual(pending.actor, 'api');
      assert.strictEqual(readAudit(c.cfg)[0].actor, 'bob');
    });
  });
}, 20000);

h.test('GET /api/status passes the optional top-level testMode of the state file through unchanged', function () {
  return startSup().then(function (c) {
    h.writeState(c.cfg.paths.runDir, { pid: 4321, state: 'ACTIVE', testMode: true });
    return h.waitFor(function () { return c.sup.hgRaw && c.sup.hgRaw.testMode === true; }, 2000, 'state read').then(function () {
      return h.request(c.port, 'GET', '/api/status', { token: c.token });
    }).then(function (r) {
      assert.strictEqual(r.status, 200);
      assert.strictEqual(r.json.hostguard.testMode, true);
      h.writeState(c.cfg.paths.runDir, { pid: 4321, state: 'ACTIVE' });
      return h.waitFor(function () { return c.sup.hgRaw && c.sup.hgRaw.testMode === null; }, 2000, 'state without testMode');
    }).then(function () {
      return h.request(c.port, 'GET', '/api/status', { token: c.token });
    }).then(function (r) {
      assert.strictEqual(r.status, 200);
      assert.ok(!Object.prototype.hasOwnProperty.call(r.json.hostguard, 'testMode'));
    });
  });
});

h.test('a SUPERVISOR_API_TOKEN shorter than 16 characters is warned about at start (and never logged)', function () {
  return startSup({ SUPERVISOR_API_TOKEN: 'short-token' }).then(function (c) {
    const text = c.lines.join('\n');
    assert.ok(/SUPERVISOR_API_TOKEN 太短/.test(text), text);
    assert.ok(text.indexOf('short-token') < 0);
    return startSup({ SUPERVISOR_API_TOKEN: 'a-long-enough-token-1234' });
  }).then(function (c) {
    assert.ok(!/SUPERVISOR_API_TOKEN 太短/.test(c.lines.join('\n')));
  });
});
