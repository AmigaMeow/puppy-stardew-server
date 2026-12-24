'use strict';
// Free disk space via `df -Pk <dir>` (fs.statfs does not exist in Node 12).
// Copyright (c) 2026 Puppy Stardew Server Contributors. MIT License.

const childProcess = require('child_process');

// Parses POSIX `df -Pk` output. Returns {totalKb, usedKb, availKb, mount} or null.
// Fields are read from the end so a filesystem name containing spaces does not break parsing.
function parseDfOutput(text) {
  const lines = String(text || '').split('\n').filter(function (l) { return l.trim() !== ''; });
  if (lines.length < 2) return null;
  const f = lines[lines.length - 1].trim().split(/\s+/);
  if (f.length < 6) return null;
  const mount = f[f.length - 1];
  const avail = parseInt(f[f.length - 3], 10);
  const used = parseInt(f[f.length - 4], 10);
  const total = parseInt(f[f.length - 5], 10);
  if (!isFinite(avail) || !isFinite(total)) return null;
  return { totalKb: total, usedKb: used, availKb: avail, mount: mount };
}

function freeSpace(dir, timeoutMs) {
  return new Promise(function (resolve) {
    let out = '';
    let done = false;
    let child;
    try {
      child = childProcess.spawn('df', ['-Pk', '--', dir], { stdio: ['ignore', 'pipe', 'ignore'] });
    } catch (e) { resolve(null); return; }
    const timer = setTimeout(function () {
      if (done) return;
      done = true;
      try { child.kill('SIGKILL'); } catch (e) { /* ignore */ }
      resolve(null);
    }, timeoutMs || 10000);
    child.stdout.on('data', function (d) { if (out.length < 65536) out += d.toString('utf8'); });
    child.on('error', function () { if (!done) { done = true; clearTimeout(timer); resolve(null); } });
    child.on('close', function (code) {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(code === 0 ? parseDfOutput(out) : null);
    });
  });
}

module.exports = { parseDfOutput: parseDfOutput, freeSpace: freeSpace };
