/**
 * Test helpers: temp directories, a fake Supervisor, and a tiny HTTP client.
 * Node 12 compatible.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');

const cleanups = [];
global.__afterAll = global.__afterAll || [];
global.__afterAll.push(function() {
  cleanups.forEach(function(fn) { try { fn(); } catch (e) {} });
});

function rmrf(target) {
  if (!fs.existsSync(target)) return;
  const stat = fs.lstatSync(target);
  if (stat.isDirectory()) {
    fs.readdirSync(target).forEach(function(name) { rmrf(path.join(target, name)); });
    fs.rmdirSync(target);
  } else {
    fs.unlinkSync(target);
  }
}

function makeTempDir(prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix || 'hg-test-'));
  cleanups.push(function() { rmrf(dir); });
  return dir;
}

/** Layout that mirrors the container: game/Mods/HostGuard, logs/{hostguard,supervisor}, run, backups. */
function makeLayout() {
  const root = makeTempDir('hg-layout-');
  const layout = {
    root: root,
    gameDir: path.join(root, 'game'),
    modDir: path.join(root, 'game', 'Mods', 'HostGuard'),
    logDir: path.join(root, 'logs'),
    dataDir: path.join(root, 'logs', 'hostguard'),
    supervisorDataDir: path.join(root, 'logs', 'supervisor'),
    runDir: path.join(root, 'run'),
    backupsDir: path.join(root, 'backups'),
  };
  [layout.modDir, layout.dataDir, layout.supervisorDataDir, layout.runDir, layout.backupsDir].forEach(function(d) {
    fs.mkdirSync(d, { recursive: true });
  });
  layout.rulesFile = path.join(layout.modDir, 'rules.json');
  return layout;
}

function listen(server) {
  return new Promise(function(resolve) {
    server.listen(0, '127.0.0.1', function() { resolve(server.address().port); });
  });
}

function close(server) {
  return new Promise(function(resolve) { server.close(function() { resolve(); }); });
}

/** A port nothing listens on (bind, read the port, close). */
function freePort() {
  const s = http.createServer();
  return listen(s).then(function(port) { return close(s).then(function() { return port; }); });
}

/**
 * Fake Supervisor. `sup.handler(req, bodyObj, res)` can be replaced per test;
 * every request is recorded in `sup.requests`.
 */
function startFakeSupervisor(token) {
  const sup = {
    token: token,
    requests: [],
    handler: null,
    port: 0,
    server: null,
  };
  sup.server = http.createServer(function(req, res) {
    const chunks = [];
    req.on('data', function(c) { chunks.push(c); });
    req.on('end', function() {
      const raw = Buffer.concat(chunks).toString('utf-8');
      let body = null;
      try { body = raw ? JSON.parse(raw) : null; } catch (e) { body = raw; }
      sup.requests.push({ method: req.method, url: req.url, headers: req.headers, body: body });
      if (req.headers['x-supervisor-token'] !== sup.token) {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'bad token' }));
        return;
      }
      if (sup.handler) {
        sup.handler(req, body, res);
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
    });
  });
  // keep sockets from hanging the process at exit
  sup.sockets = [];
  sup.server.on('connection', function(s) { sup.sockets.push(s); });
  return listen(sup.server).then(function(port) {
    sup.port = port;
    sup.stop = function() {
      sup.sockets.forEach(function(s) { s.destroy(); });
      return close(sup.server);
    };
    cleanups.push(function() { try { sup.sockets.forEach(function(s) { s.destroy(); }); sup.server.close(); } catch (e) {} });
    return sup;
  });
}

function json(res, status, data) {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(data));
}

/** Minimal HTTP client returning { status, headers, body (parsed JSON when possible), raw }. */
function request(port, method, urlPath, body, headers) {
  return new Promise(function(resolve, reject) {
    const payload = body === undefined ? null : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body));
    const h = Object.assign({}, headers || {});
    if (payload) {
      h['Content-Type'] = h['Content-Type'] || 'application/json';
      h['Content-Length'] = payload.length;
    }
    const req = http.request({ host: '127.0.0.1', port: port, method: method, path: urlPath, headers: h, agent: false }, function(res) {
      const chunks = [];
      res.on('data', function(c) { chunks.push(c); });
      res.on('end', function() {
        const raw = Buffer.concat(chunks);
        let parsed = null;
        try { parsed = JSON.parse(raw.toString('utf-8')); } catch (e) {}
        resolve({ status: res.statusCode, headers: res.headers, body: parsed, raw: raw });
      });
    });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

module.exports = {
  makeTempDir: makeTempDir,
  makeLayout: makeLayout,
  listen: listen,
  close: close,
  freePort: freePort,
  startFakeSupervisor: startFakeSupervisor,
  json: json,
  request: request,
  rmrf: rmrf,
};
