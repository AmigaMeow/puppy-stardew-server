'use strict';
// Small helpers shared by the Supervisor modules. Node 12 compatible, no dependencies.
// Copyright (c) 2026 Puppy Stardew Server Contributors. MIT License.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

function sleep(ms) {
  return new Promise(function (resolve) { setTimeout(resolve, ms); });
}

function mkdirp(dir) {
  fs.mkdirSync(dir, { recursive: true });
}

// Write a file atomically: write <file>.tmp-<pid>-<rand> in the same directory, fsync, rename.
function writeFileAtomic(file, data, mode) {
  const dir = path.dirname(file);
  mkdirp(dir);
  const tmp = path.join(dir, '.' + path.basename(file) + '.tmp-' + process.pid + '-' + crypto.randomBytes(4).toString('hex'));
  const opts = { mode: typeof mode === 'number' ? mode : 0o644 };
  let fd = null;
  try {
    fd = fs.openSync(tmp, 'w', opts.mode);
    fs.writeSync(fd, data);
    try { fs.fsyncSync(fd); } catch (e) { /* fsync may fail on some filesystems */ }
    fs.closeSync(fd);
    fd = null;
    if (typeof mode === 'number') {
      try { fs.chmodSync(tmp, mode); } catch (e) { /* ignore */ }
    }
    fs.renameSync(tmp, file);
  } catch (err) {
    if (fd !== null) { try { fs.closeSync(fd); } catch (e) { /* ignore */ } }
    try { fs.unlinkSync(tmp); } catch (e) { /* ignore */ }
    throw err;
  }
}

function writeJsonAtomic(file, obj, mode) {
  writeFileAtomic(file, JSON.stringify(obj, null, 2) + '\n', mode);
}

// Read and parse a JSON file. Returns `fallback` when the file is missing or unreadable.
function readJsonSafe(file, fallback) {
  try {
    const text = fs.readFileSync(file, 'utf8');
    return JSON.parse(text);
  } catch (e) {
    return fallback === undefined ? null : fallback;
  }
}

function exists(p) {
  try { fs.accessSync(p); return true; } catch (e) { return false; }
}

function isDir(p) {
  try { return fs.statSync(p).isDirectory(); } catch (e) { return false; }
}

function isFile(p) {
  try { return fs.statSync(p).isFile(); } catch (e) { return false; }
}

// Recursive delete without relying on fs.rmSync (Node 14.14+) or the deprecated rmdir recursive.
function rmrf(p) {
  let st;
  try { st = fs.lstatSync(p); } catch (e) { return; }
  if (st.isDirectory()) {
    const names = fs.readdirSync(p);
    for (let i = 0; i < names.length; i++) rmrf(path.join(p, names[i]));
    fs.rmdirSync(p);
  } else {
    fs.unlinkSync(p);
  }
}

// True when `child` (after resolving) is inside `parent` (or equal when allowEqual).
function isInside(parent, child, allowEqual) {
  const rel = path.relative(path.resolve(parent), path.resolve(child));
  if (rel === '') return !!allowEqual;
  return rel !== '..' && rel.indexOf('..' + path.sep) !== 0 && !path.isAbsolute(rel);
}

// Find an executable on PATH (no shell). Returns the full path or null.
function which(bin, envPath) {
  if (!bin) return null;
  if (bin.indexOf('/') >= 0) {
    try { fs.accessSync(bin, fs.constants.X_OK); return bin; } catch (e) { return null; }
  }
  const parts = String(envPath === undefined ? (process.env.PATH || '') : envPath).split(':');
  for (let i = 0; i < parts.length; i++) {
    if (!parts[i]) continue;
    const full = path.join(parts[i], bin);
    try {
      fs.accessSync(full, fs.constants.X_OK);
      if (fs.statSync(full).isFile()) return full;
    } catch (e) { /* next */ }
  }
  return null;
}

function randomId(bytes) {
  return crypto.randomBytes(bytes || 8).toString('hex');
}

function pad2(n) { return (n < 10 ? '0' : '') + n; }

// YYYYmmdd-HHMMSS in local time (same style as the existing backup scripts).
function timestampLocal(date) {
  const d = date || new Date();
  return '' + d.getFullYear() + pad2(d.getMonth() + 1) + pad2(d.getDate()) + '-' +
    pad2(d.getHours()) + pad2(d.getMinutes()) + pad2(d.getSeconds());
}

function parseTimestampLocal(s) {
  const m = /^(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})$/.exec(s || '');
  if (!m) return null;
  const d = new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]);
  return isNaN(d.getTime()) ? null : d;
}

// Append one JSON line to a file, rotating it at maxBytes (keeps `keep` old copies: f.1 .. f.<keep>).
function appendJsonLine(file, obj, maxBytes, keep) {
  mkdirp(path.dirname(file));
  const line = JSON.stringify(obj) + '\n';
  try {
    const st = fs.statSync(file);
    if (maxBytes && st.size + line.length > maxBytes) rotateFile(file, keep || 3);
  } catch (e) { /* missing file */ }
  fs.appendFileSync(file, line, { mode: 0o600 });
}

function rotateFile(file, keep) {
  const ext = path.extname(file);
  const base = file.slice(0, file.length - ext.length);
  for (let i = keep - 1; i >= 1; i--) {
    const from = base + '.' + i + ext;
    const to = base + '.' + (i + 1) + ext;
    try { fs.renameSync(from, to); } catch (e) { /* missing */ }
  }
  try { fs.renameSync(file, base + '.1' + ext); } catch (e) { /* missing */ }
}

function clampInt(v, min, max) {
  if (typeof v !== 'number' || !isFinite(v)) return min;
  v = Math.floor(v);
  if (v < min) return min;
  if (v > max) return max;
  return v;
}

module.exports = {
  sleep: sleep,
  mkdirp: mkdirp,
  writeFileAtomic: writeFileAtomic,
  writeJsonAtomic: writeJsonAtomic,
  readJsonSafe: readJsonSafe,
  exists: exists,
  isDir: isDir,
  isFile: isFile,
  rmrf: rmrf,
  isInside: isInside,
  which: which,
  randomId: randomId,
  timestampLocal: timestampLocal,
  parseTimestampLocal: parseTimestampLocal,
  appendJsonLine: appendJsonLine,
  rotateFile: rotateFile,
  clampInt: clampInt
};
