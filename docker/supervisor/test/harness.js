'use strict';
// Shared test helpers: registration, temp dirs, config, fake HostGuard, fake notifier, fake game.
// Copyright (c) 2026 Puppy Stardew Server Contributors. MIT License.

const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const childProcess = require('child_process');
const loadConfig = require('../lib/config').loadConfig;
const logMod = require('../lib/log');
const util = require('../lib/util');

const tests = [];
let currentFile = '';
let cleanups = [];

function test(name, fn, timeoutMs) { tests.push({ file: currentFile, name: name, fn: fn, timeoutMs: timeoutMs }); }
function onCleanup(fn) { cleanups.push(fn); }

function runCleanups() {
  const list = cleanups.reverse();
  cleanups = [];
  return list.reduce(function (p, fn) {
    return p.then(function () { return Promise.resolve().then(fn).then(null, function () {}); });
  }, Promise.resolve());
}

function tmpDir() {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'sup-test-'));
  onCleanup(function () { util.rmrf(d); });
  return d;
}

// Config whose every path is inside `root`; timings shortened for tests.
function makeCfg(root, env) {
  const e = {
    PATH: process.env.PATH,
    HOSTGUARD_RUN_DIR: path.join(root, 'run'),
    HOSTGUARD_DATA_DIR: path.join(root, 'logs', 'hostguard'),
    SUPERVISOR_DATA_DIR: path.join(root, 'logs', 'supervisor'),
    BACKUPS_DIR: path.join(root, 'backups'),
    SAVES_DIR: path.join(root, 'Saves'),
    METRICS_FILE: path.join(root, 'metrics-supervisor.prom'),
    HOSTGUARD_DLL: path.join(root, 'Mods', 'HostGuard', 'HostGuard.dll'),
    SUPERVISOR_STOP_MARKER_FILE: path.join(root, 'stop-marker', 'stop-requested')
  };
  Object.keys(env || {}).forEach(function (k) { e[k] = env[k]; });
  const cfg = loadConfig(e);
  cfg.backupStableIntervalMs = 50;
  cfg.backupStableMaxMs = 1000;
  cfg.tickMs = 100;
  cfg.metricsIntervalMs = 200;
  cfg.statusIntervalMs = 200;
  cfg.saveWatchIntervalMs = 100;
  cfg.notify.retryDelayMs = 50;
  cfg.notify.timeoutMs = 2000;
  // UDP 24642 bound by default, so RUNNING is reached (tests of the co-op check rewrite it).
  cfg.paths.netProcDir = netProc(root, true).dir;
  return cfg;
}

const UDP_HEADER = '  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode ref pointer drops\n';
const UDP6_HEADER = '  sl  local_address                         remote_address                        st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode ref pointer drops\n';

// <root>/netproc/net/udp and udp6 for the co-op UDP check. set(where): 'udp' (IPv4 table),
// 'udp6' (IPv6 table, dual stack), false (not bound; another port only), or 'connected' (a
// connected socket on 24642, state 01, which is not a listener).
function netProc(root, listening) {
  const d = path.join(root, 'netproc');
  util.mkdirp(path.join(d, 'net'));
  function set(where) {
    const other4 = '   5: 0100007F:0035 00000000:0000 07 00000000:00000000 00:00000000 00000000   101        0 111 2 0000000000000000 0\n';
    const l4 = '  12: 00000000:6042 00000000:0000 07 00000000:00000000 00:00000000 00000000  1000        0 12345 2 0000000000000000 0\n';
    const c4 = '  13: 0100007F:6042 0100007F:9C40 01 00000000:00000000 00:00000000 00000000  1000        0 12346 2 0000000000000000 0\n';
    const l6 = '  40: 00000000000000000000000000000000:6042 00000000000000000000000000000000:0000 07 00000000:00000000 00:00000000 00000000  1000        0 22345 2 0000000000000000 0\n';
    fs.writeFileSync(path.join(d, 'net', 'udp'), UDP_HEADER + other4 + (where === 'udp' || where === true ? l4 : '') + (where === 'connected' ? c4 : ''));
    fs.writeFileSync(path.join(d, 'net', 'udp6'), UDP6_HEADER + (where === 'udp6' ? l6 : ''));
  }
  set(listening);
  return { dir: d, set: set, remove: function () { util.rmrf(path.join(d, 'net')); } };
}

function envFor(root, extra) {
  const e = {};
  Object.keys(process.env).forEach(function (k) { if (!/^(NOTIFY_|SUPERVISOR_|OFFSITE_|IDLE_FREEZE|BACKUP)/.test(k)) e[k] = process.env[k]; });
  e.HOSTGUARD_RUN_DIR = path.join(root, 'run');
  e.HOSTGUARD_DATA_DIR = path.join(root, 'logs', 'hostguard');
  e.SUPERVISOR_DATA_DIR = path.join(root, 'logs', 'supervisor');
  e.BACKUPS_DIR = path.join(root, 'backups');
  e.SAVES_DIR = path.join(root, 'Saves');
  e.METRICS_FILE = path.join(root, 'metrics-supervisor.prom');
  e.HOSTGUARD_DLL = path.join(root, 'Mods', 'HostGuard', 'HostGuard.dll');
  Object.keys(extra || {}).forEach(function (k) { e[k] = extra[k]; });
  return e;
}

function quietLogger(lines, secrets) {
  return logMod.createLogger({ quiet: true, secrets: secrets || [], sink: function (lvl, l) { if (lines) lines.push(l); } });
}

function fakeNotifier() {
  const sent = [];
  return {
    sent: sent,
    notify: function (type, params, opts) { sent.push({ type: type, params: params || {}, opts: opts || {} }); return Promise.resolve({ sent: true }); },
    channels: function () { return []; },
    test: function () { sent.push({ type: 'test', params: {} }); return Promise.resolve({ results: [] }); },
    types: function () { return sent.map(function (s) { return s.type; }); }
  };
}

// Creates Saves/<name>/<name> + SaveGameInfo (+ a sub folder) and returns the folder path.
function fakeSave(savesDir, name, content) {
  const dir = path.join(savesDir, name);
  util.mkdirp(path.join(dir, 'extra'));
  fs.writeFileSync(path.join(dir, name), content || '<SaveGame>main</SaveGame>');
  fs.writeFileSync(path.join(dir, 'SaveGameInfo'),
    '<Farmer><dayOfMonthForSaveGame>5</dayOfMonthForSaveGame><seasonForSaveGame>1</seasonForSaveGame><yearForSaveGame>2</yearForSaveGame></Farmer>');
  fs.writeFileSync(path.join(dir, 'extra', 'note.txt'), 'x');
  return dir;
}

// Answers HostGuard commands: handler(cmd) -> {accepted, error, result} (default: accept).
function fakeHostGuard(commandsDir, handler) {
  const got = [];
  util.mkdirp(path.join(commandsDir, 'done'));
  const t = setInterval(function () {
    let names = [];
    try { names = fs.readdirSync(commandsDir); } catch (e) { return; }
    names.forEach(function (n) {
      if (!/\.json$/.test(n) || n.charAt(0) === '.') return;
      const f = path.join(commandsDir, n);
      let cmd;
      try { cmd = JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { return; }
      got.push(cmd);
      const r = handler ? handler(cmd) : { accepted: true };
      if (r === null) return; // leave it unanswered
      fs.writeFileSync(path.join(commandsDir, 'done', n), JSON.stringify({ id: cmd.id, accepted: r.accepted !== false, error: r.error || null, result: r.result || {}, finishedUtc: new Date().toISOString() }));
      try { fs.unlinkSync(f); } catch (e) { /* ignore */ }
    });
  }, 30);
  onCleanup(function () { clearInterval(t); });
  return { got: got, stop: function () { clearInterval(t); }, types: function () { return got.map(function (c) { return c.type; }); } };
}

// A fake game: a copy of `sleep` named FakeSMAPI<random> (so /proc scanning finds exactly it).
// opts.ignoreTerm: the process ignores SIGTERM.
function fakeGame(root, opts) {
  opts = opts || {};
  const name = opts.name || ('FakeSMAPI' + util.randomId(3));
  const binDir = path.join(root, 'bin');
  util.mkdirp(binDir);
  const bin = path.join(binDir, name);
  if (!util.exists(bin)) {
    const sleepBin = util.which('sleep');
    fs.copyFileSync(sleepBin, bin);
    fs.chmodSync(bin, 0o755);
  }
  let child;
  if (opts.ignoreTerm) {
    child = childProcess.spawn('sh', ['-c', 'trap "" TERM; exec "$0" 300', bin], { stdio: 'ignore' });
  } else {
    child = childProcess.spawn(bin, ['300'], { stdio: 'ignore' });
  }
  let exited = false;
  const exitP = new Promise(function (resolve) { child.on('exit', function (code, sig) { exited = true; resolve({ code: code, signal: sig }); }); });
  onCleanup(function () { try { process.kill(child.pid, 'SIGCONT'); process.kill(child.pid, 'SIGKILL'); } catch (e) { /* gone */ } });
  return { name: name, child: child, pid: child.pid, exited: function () { return exited; }, exitP: exitP };
}

function writeState(runDir, obj) {
  const base = {
    schemaVersion: 1, tick: 1, wallClockUtc: new Date().toISOString(), pid: 0, state: 'ACTIVE', since: new Date().toISOString(),
    onlineCount: 0, onlinePlayers: [], date: { season: 'spring', day: 13, year: 1, time: 900, dayNumber: 13 },
    snapshot: { netReady: true, saveName: 'Farm_1' }, noProgressSeconds: 0, safeMode: false, degraded: []
  };
  Object.keys(obj || {}).forEach(function (k) { base[k] = obj[k]; });
  util.writeJsonAtomic(path.join(runDir, 'hostguard-state.json'), base);
  return base;
}

function appendEvent(dataDir, ev) {
  util.mkdirp(dataDir);
  const e = Object.assign({ ts: new Date().toISOString(), tick: 1, level: 'info' }, ev);
  fs.appendFileSync(path.join(dataDir, 'events.jsonl'), JSON.stringify(e) + '\n');
}

function waitFor(fn, timeoutMs, label) {
  timeoutMs = timeoutMs || 5000;
  const started = Date.now();
  return new Promise(function (resolve, reject) {
    function step() {
      let v;
      try { v = fn(); } catch (e) { v = false; }
      if (v) { resolve(v); return; }
      if (Date.now() - started > timeoutMs) { reject(new Error('waitFor timed out: ' + (label || fn.toString().slice(0, 120)))); return; }
      setTimeout(step, 25);
    }
    step();
  });
}

// HTTP server recording requests; respond(req, body) -> status code (default 200).
function fakeHttpServer(respond) {
  const reqs = [];
  const server = http.createServer(function (req, res) {
    const chunks = [];
    req.on('data', function (c) { chunks.push(c); });
    req.on('end', function () {
      const body = Buffer.concat(chunks).toString('utf8');
      let json = null;
      try { json = JSON.parse(body); } catch (e) { json = null; }
      const r = { method: req.method, url: req.url, headers: req.headers, body: body, json: json };
      reqs.push(r);
      const status = respond ? respond(r) : 200;
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end('{"ok":true}');
    });
  });
  return new Promise(function (resolve) {
    server.listen(0, '127.0.0.1', function () {
      onCleanup(function () { return new Promise(function (r) { server.close(function () { r(); }); }); });
      resolve({ reqs: reqs, port: server.address().port, base: 'http://127.0.0.1:' + server.address().port });
    });
  });
}

// Plain HTTP call to the Supervisor API.
function request(port, method, p, opts) {
  opts = opts || {};
  return new Promise(function (resolve, reject) {
    const headers = Object.assign({}, opts.headers || {});
    let payload = null;
    if (opts.raw !== undefined) payload = Buffer.from(opts.raw);
    else if (opts.body !== undefined) payload = Buffer.from(JSON.stringify(opts.body));
    if (payload) { headers['Content-Type'] = 'application/json'; headers['Content-Length'] = payload.length; }
    if (opts.token) headers['X-Supervisor-Token'] = opts.token;
    const req = http.request({ host: '127.0.0.1', port: port, method: method, path: p, headers: headers, agent: false }, function (res) {
      const chunks = [];
      res.on('data', function (c) { chunks.push(c); });
      res.on('end', function () {
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try { json = JSON.parse(text); } catch (e) { json = null; }
        resolve({ status: res.statusCode, json: json, text: text, headers: res.headers });
      });
    });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

function runNode(args, env, timeoutMs) {
  return new Promise(function (resolve) {
    const child = childProcess.spawn(process.execPath, args, { env: env, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    child.stdout.on('data', function (d) { out += d; });
    child.stderr.on('data', function (d) { err += d; });
    const t = setTimeout(function () { child.kill('SIGKILL'); }, timeoutMs || 30000);
    child.on('close', function (code, sig) { clearTimeout(t); resolve({ code: code, signal: sig, stdout: out, stderr: err }); });
  });
}

// Fake /proc: btime from the real one, symlinks to real /proc/<pid>, and editable net/udp files.
function fakeProc(root, pids) {
  const d = path.join(root, 'proc');
  util.mkdirp(path.join(d, 'net'));
  fs.writeFileSync(path.join(d, 'stat'), fs.readFileSync('/proc/stat', 'utf8'));
  (pids || []).forEach(function (pid) { fs.symlinkSync('/proc/' + pid, path.join(d, String(pid))); });
  const header = '  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode ref pointer drops\n';
  function setUdp(rx) {
    const line = '  12: 00000000:6042 00000000:0000 07 00000000:' + ('00000000' + rx.toString(16).toUpperCase()).slice(-8) + ' 00:00000000 00000000  1000        0 12345 2 0000000000000000 0\n';
    fs.writeFileSync(path.join(d, 'net', 'udp'), header + line);
    fs.writeFileSync(path.join(d, 'net', 'udp6'), header);
  }
  setUdp(0);
  return { dir: d, setUdp: setUdp };
}

function procState(pid) {
  try {
    const t = fs.readFileSync('/proc/' + pid + '/stat', 'utf8');
    return t.slice(t.lastIndexOf(')') + 2).split(' ')[0];
  } catch (e) { return null; }
}

// Builds a Supervisor whose paths all live in `root` (not started). opts: env, cfg (function to
// tweak the config), notifier, findGame, lines (log sink array).
function makeSup(root, opts) {
  opts = opts || {};
  const Supervisor = require('../lib/supervisor').Supervisor;
  const cfg = makeCfg(root, opts.env);
  if (opts.cfg) opts.cfg(cfg);
  const lines = opts.lines || [];
  const sup = new Supervisor(cfg, {
    quiet: true,
    logger: quietLogger(lines, cfg.secrets),
    notifier: opts.notifier,
    findGame: opts.findGame,
    apiPort: 0
  });
  onCleanup(function () { return sup.stop(); });
  return { sup: sup, cfg: cfg, lines: lines };
}

// Keeps rewriting the HostGuard state file (a live heartbeat) until stopped.
function heartbeat(runDir, fields, intervalMs) {
  let cur = Object.assign({}, fields || {});
  let stopped = false;
  function beat() { if (!stopped) writeState(runDir, Object.assign({}, cur, { wallClockUtc: new Date().toISOString() })); }
  beat();
  const t = setInterval(beat, intervalMs || 100);
  function stop() { stopped = true; clearInterval(t); }
  onCleanup(stop);
  return { set: function (f) { cur = Object.assign(cur, f); beat(); }, stop: stop };
}

module.exports = {
  makeSup: makeSup,
  heartbeat: heartbeat,
  test: test,
  onCleanup: onCleanup,
  tmpDir: tmpDir,
  makeCfg: makeCfg,
  envFor: envFor,
  quietLogger: quietLogger,
  fakeNotifier: fakeNotifier,
  fakeSave: fakeSave,
  fakeHostGuard: fakeHostGuard,
  fakeGame: fakeGame,
  writeState: writeState,
  appendEvent: appendEvent,
  waitFor: waitFor,
  fakeHttpServer: fakeHttpServer,
  request: request,
  runNode: runNode,
  fakeProc: fakeProc,
  netProc: netProc,
  procState: procState,
  sleep: util.sleep,
  _setFile: function (f) { currentFile = f; },
  _tests: function () { return tests; },
  _cleanup: runCleanups
};
