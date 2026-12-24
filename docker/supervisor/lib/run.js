'use strict';
// Run an external program with an argument array (never through a shell), with a timeout.
// Copyright (c) 2026 Puppy Stardew Server Contributors. MIT License.

const childProcess = require('child_process');

const OUT_CAP = 256 * 1024;

// Resolves {code, signal, stdout, stderr, timedOut, error}. Never rejects.
function runProcess(cmd, args, opts) {
  opts = opts || {};
  return new Promise(function (resolve) {
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let finished = false;
    let child;
    try {
      child = childProcess.spawn(cmd, args, {
        cwd: opts.cwd,
        env: opts.env || process.env,
        stdio: ['ignore', 'pipe', 'pipe']
      });
    } catch (err) {
      resolve({ code: null, signal: null, stdout: '', stderr: '', timedOut: false, error: err.message });
      return;
    }
    let killTimer = null;
    const timer = opts.timeoutMs ? setTimeout(function () {
      timedOut = true;
      try { child.kill('SIGTERM'); } catch (e) { /* ignore */ }
      killTimer = setTimeout(function () { try { child.kill('SIGKILL'); } catch (e) { /* ignore */ } }, 5000);
    }, opts.timeoutMs) : null;
    child.stdout.on('data', function (d) { if (stdout.length < OUT_CAP) stdout += d.toString('utf8'); });
    child.stderr.on('data', function (d) { if (stderr.length < OUT_CAP) stderr += d.toString('utf8'); });
    function finish(res) {
      if (finished) return;
      finished = true;
      if (timer) clearTimeout(timer);
      if (killTimer) clearTimeout(killTimer);
      resolve(res);
    }
    child.on('error', function (err) {
      finish({ code: null, signal: null, stdout: stdout, stderr: stderr, timedOut: timedOut, error: err.code === 'ENOENT' ? 'not_found' : err.message });
    });
    child.on('close', function (code, signal) {
      finish({ code: code, signal: signal, stdout: stdout, stderr: stderr, timedOut: timedOut, error: null });
    });
  });
}

function lastLine(text, max) {
  const lines = String(text || '').split('\n').map(function (l) { return l.trim(); }).filter(Boolean);
  const s = lines.length ? lines[lines.length - 1] : '';
  return s.slice(0, max || 300);
}

module.exports = { runProcess: runProcess, lastLine: lastLine };
