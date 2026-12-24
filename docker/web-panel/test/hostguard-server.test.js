/**
 * Starts the real server.js (child process) and checks the HostGuard wiring end to end:
 * login required, download tokens refused, Supervisor token never reaches the browser,
 * file fallback when the Supervisor is down, the page and its script are served.
 * Needs express/jsonwebtoken from node_modules (they are the panel's own dependencies).
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const childProcess = require('child_process');
const h = require('./helpers');

const SECRET_SUPERVISOR_TOKEN = 'sv-secret-token-should-never-leak-9f8e7d';

function startServer(env) {
  return new Promise(function(resolve, reject) {
    const child = childProcess.spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
      env: env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    const timer = setTimeout(function() {
      child.kill('SIGKILL');
      reject(new Error('server did not start: ' + out));
    }, 10000);
    function onData(d) {
      out += d.toString();
      if (/Management panel running/.test(out)) {
        clearTimeout(timer);
        resolve({ child: child, output: function() { return out; } });
      }
    }
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    child.on('exit', function(code) {
      clearTimeout(timer);
      reject(new Error('server exited early (' + code + '): ' + out));
    });
  });
}

function stop(child) {
  return new Promise(function(resolve) {
    child.removeAllListeners('exit');
    child.on('exit', function() { resolve(); });
    child.kill('SIGTERM');
  });
}

// PUT a large JSON body; resolves with { status } once an answer arrives (an error after that is
// ignored), or with { error: code } when the connection fails before any answer.
function bigBodyRequest(port, urlPath, body, auth) {
  const http = require('http');
  return new Promise(function(resolve) {
    const payload = Buffer.from(JSON.stringify(body));
    let done = false;
    function finish(v) { if (!done) { done = true; resolve(v); } }
    const req = http.request({ host: '127.0.0.1', port: port, method: 'PUT', path: urlPath, agent: false,
      headers: { 'Content-Type': 'application/json', 'Content-Length': payload.length, Authorization: auth } }, function(res) {
      res.on('data', function() {});
      res.on('end', function() { finish({ status: res.statusCode }); });
      res.on('error', function() { finish({ status: res.statusCode }); });
      res.on('aborted', function() { finish({ status: res.statusCode }); });
    });
    req.on('error', function(e) {
      // An answer may already be on its way: give it a moment before reporting the error.
      setTimeout(function() { finish({ error: e.code || String(e) }); }, 200);
    });
    req.end(payload);
  });
}

test('server.js mounts the HostGuard routes behind the panel login', async function() {
  const layout = h.makeLayout();
  const panelData = path.join(layout.root, 'panel-data');
  const port = await h.freePort();
  const deadSupervisorPort = await h.freePort();
  fs.writeFileSync(path.join(layout.runDir, 'hostguard-state.json'), JSON.stringify({
    schemaVersion: 1, wallClockUtc: new Date().toISOString(), state: 'ACTIVE',
    onlineCount: 1, onlinePlayers: ['<img src=x onerror=alert(1)>'],
  }));
  fs.writeFileSync(layout.rulesFile, '{"version":1,"rules":[]}');

  const env = {};
  Object.keys(process.env).forEach(function(k) {
    if (!/^(SUPERVISOR_|HOSTGUARD_|PANEL_|LOG_DIR|GAME_DIR|BACKUPS_DIR|SAVES_DIR|STATUS_FILE)/.test(k)) env[k] = process.env[k];
  });
  Object.assign(env, {
    PANEL_PORT: String(port),
    PANEL_DATA_DIR: panelData,
    LOG_DIR: layout.logDir,
    GAME_DIR: layout.gameDir,
    BACKUPS_DIR: layout.backupsDir,
    SAVES_DIR: path.join(layout.root, 'saves'),
    STATUS_FILE: path.join(layout.root, 'status.json'),
    HOSTGUARD_RUN_DIR: layout.runDir,
    SUPERVISOR_API_PORT: String(deadSupervisorPort),
    SUPERVISOR_API_TOKEN: SECRET_SUPERVISOR_TOKEN,
  });

  const srv = await startServer(env);
  try {
    const jwt = require('jsonwebtoken');
    const secret = JSON.parse(fs.readFileSync(path.join(panelData, 'panel.json'), 'utf-8')).jwtSecret;
    const login = jwt.sign({ role: 'admin', iat: Math.floor(Date.now() / 1000) }, secret, { expiresIn: '24h' });
    const download = jwt.sign({ purpose: 'download', filename: 'x' }, secret, { expiresIn: '60s' });

    const noAuth = await h.request(port, 'GET', '/api/hostguard/status');
    assert.strictEqual(noAuth.status, 401);
    const dl = await h.request(port, 'GET', '/api/hostguard/status', undefined, { Authorization: 'Bearer ' + download });
    assert.strictEqual(dl.status, 401);
    // A 60-second download token is not a login anywhere in the panel (auth.verifyMiddleware).
    const cfgBefore = await h.request(port, 'GET', '/api/config', undefined, { Authorization: 'Bearer ' + login });
    assert.strictEqual(cfgBefore.status, 200);
    const realDl = jwt.sign({ purpose: 'download', filename: 'save.zip', iat: Math.floor(Date.now() / 1000) }, secret, { expiresIn: '60s' });
    for (const tk of [download, realDl]) {
      const putCfg = await h.request(port, 'PUT', '/api/config', { SERVER_NAME: 'x' }, { Authorization: 'Bearer ' + tk });
      assert.strictEqual(putCfg.status, 401, 'download token must not change the config');
      assert.strictEqual((await h.request(port, 'GET', '/api/config', undefined, { Authorization: 'Bearer ' + tk })).status, 401);
      assert.strictEqual((await h.request(port, 'GET', '/api/auth/verify', undefined, { Authorization: 'Bearer ' + tk })).status, 401);
      assert.strictEqual((await h.request(port, 'POST', '/api/saves/download-token', { filename: 'save.zip' }, { Authorization: 'Bearer ' + tk })).status, 401);
    }
    // Any other special-purpose claim is refused too.
    const odd = jwt.sign({ role: 'admin', purpose: 'anything' }, secret, { expiresIn: '60s' });
    assert.strictEqual((await h.request(port, 'GET', '/api/config', undefined, { Authorization: 'Bearer ' + odd })).status, 401);
    // ...while the saves download keeps working with its own token check.
    fs.mkdirSync(layout.backupsDir, { recursive: true });
    fs.writeFileSync(path.join(layout.backupsDir, 'save.zip'), 'zipdata');
    const tok = await h.request(port, 'POST', '/api/saves/download-token', { filename: 'save.zip' }, { Authorization: 'Bearer ' + login });
    assert.strictEqual(tok.status, 200);
    const got = await h.request(port, 'GET', '/api/saves/download/save.zip?token=' + encodeURIComponent(tok.body.token));
    assert.strictEqual(got.status, 200);
    assert.strictEqual(got.raw.toString(), 'zipdata');
    assert.strictEqual((await h.request(port, 'GET', '/api/saves/download/save.zip?token=' + encodeURIComponent(login))).status, 401);

    // HostGuard routes take at most 2 MB even though server.js parses other bodies up to 70 MB.
    // The server answers 413 before it has read the whole body and may close the connection while
    // the client is still writing. Then the write fails with EPIPE/ECONNRESET, sometimes before the
    // answer has been read. Both mean the body was refused; anything else is a failure.
    const big = await bigBodyRequest(port, '/api/hostguard/rules', { text: 'x'.repeat(3 * 1024 * 1024) }, 'Bearer ' + login);
    assert.ok(big.status === 413 || (big.status === undefined && (big.error === 'EPIPE' || big.error === 'ECONNRESET' || big.error === 'ECONNABORTED')),
      'large body refused: ' + JSON.stringify(big));

    const noAuthWrite = await h.request(port, 'POST', '/api/hostguard/restart', { confirm: true });
    assert.strictEqual(noAuthWrite.status, 401);

    const st = await h.request(port, 'GET', '/api/hostguard/overview', undefined, { Authorization: 'Bearer ' + login });
    assert.strictEqual(st.status, 200, st.raw.toString());
    assert.strictEqual(st.body.source, 'files');
    assert.strictEqual(st.body.supervisor.running, false);
    assert.strictEqual(st.body.hostguard.state, 'ACTIVE');
    assert.strictEqual(st.body.permissions.admin, true);
    assert.strictEqual(st.body.permissions.rulesEdit, false, 'rules editing is off by default');
    assert.ok(st.raw.toString().indexOf(SECRET_SUPERVISOR_TOKEN) === -1);

    const w = await h.request(port, 'POST', '/api/hostguard/halt/clear', {}, { Authorization: 'Bearer ' + login });
    assert.strictEqual(w.status, 503);
    assert.ok(w.raw.toString().indexOf(SECRET_SUPERVISOR_TOKEN) === -1);

    const rules = await h.request(port, 'GET', '/api/hostguard/rules', undefined, { Authorization: 'Bearer ' + login });
    assert.strictEqual(rules.status, 200);
    assert.strictEqual(rules.body.editable, false);
    const put = await h.request(port, 'PUT', '/api/hostguard/rules', { text: '{"version":2,"rules":[]}' }, { Authorization: 'Bearer ' + login });
    assert.strictEqual(put.status, 403);
    assert.strictEqual(fs.readFileSync(layout.rulesFile, 'utf-8'), '{"version":1,"rules":[]}');

    const unknown = await h.request(port, 'GET', '/api/hostguard/nope', undefined, { Authorization: 'Bearer ' + login });
    assert.strictEqual(unknown.status, 404);

    const page = await h.request(port, 'GET', '/');
    assert.strictEqual(page.status, 200);
    const html = page.raw.toString();
    assert.ok(html.indexOf('id="page-hostguard"') !== -1, 'page section present');
    assert.ok(html.indexOf('data-page="hostguard"') !== -1, 'nav entry present');
    assert.ok(html.indexOf('/js/hostguard.js') !== -1, 'script included');
    const js = await h.request(port, 'GET', '/js/hostguard.js');
    assert.strictEqual(js.status, 200);
    assert.ok(js.raw.toString().indexOf(SECRET_SUPERVISOR_TOKEN) === -1);
    assert.ok(srv.output().indexOf(SECRET_SUPERVISOR_TOKEN) === -1, 'token not in server output');
  } finally {
    await stop(srv.child);
  }
});
