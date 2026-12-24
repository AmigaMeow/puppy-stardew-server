'use strict';
// Logger with secret masking. Admin-facing text is Chinese by default (NOTIFY_LANG=en for English).
// Copyright (c) 2026 Puppy Stardew Server Contributors. MIT License.

const fs = require('fs');
const path = require('path');

// Replace the path/query of every http(s) URL with "/***" so webhook tokens never leak.
function maskUrl(url) {
  const m = /^(https?:\/\/)([^\/?#@]*@)?([^\/?#]+)/i.exec(String(url || ''));
  if (!m) return '***';
  return m[1] + m[3] + '/***';
}

function maskText(text, secrets) {
  let s = String(text === undefined || text === null ? '' : text);
  if (secrets && secrets.length) {
    // Longest first so a secret that contains another one is fully masked.
    const sorted = secrets.slice().sort(function (a, b) { return b.length - a.length; });
    for (let i = 0; i < sorted.length; i++) {
      if (!sorted[i]) continue;
      s = s.split(sorted[i]).join('***');
    }
  }
  s = s.replace(/https?:\/\/[^\s"'<>]+/gi, function (u) { return maskUrl(u); });
  s = s.replace(/bot\d{3,}:[A-Za-z0-9_-]{10,}/g, 'bot***');
  return s;
}

function pad(n) { return (n < 10 ? '0' : '') + n; }
function stamp(d) {
  return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + ' ' +
    pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds());
}

function createLogger(opts) {
  opts = opts || {};
  const lang = opts.lang === 'en' ? 'en' : 'zh';
  const secrets = opts.secrets || [];
  const file = opts.file || null;
  const quiet = !!opts.quiet;
  const allToStderr = !!opts.stderr; // cli.js: keep stdout for JSON output
  const maxBytes = opts.maxBytes || 5 * 1024 * 1024;
  const sink = opts.sink || null; // tests: function(level, line)
  let fileBroken = false;

  function write(level, msg) {
    const line = '[Supervisor] ' + stamp(new Date()) + ' [' + level + '] ' + maskText(msg, secrets);
    if (sink) sink(level, line);
    if (!quiet) {
      if (allToStderr || level === 'ERROR' || level === 'WARN') process.stderr.write(line + '\n');
      else process.stdout.write(line + '\n');
    }
    if (file && !fileBroken) {
      try {
        try {
          const st = fs.statSync(file);
          if (st.size > maxBytes) fs.renameSync(file, file + '.1');
        } catch (e) { /* missing */ }
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.appendFileSync(file, line + '\n');
      } catch (e) {
        fileBroken = true;
      }
    }
  }

  function pick(zh, en) { return lang === 'en' && en !== undefined ? en : zh; }

  return {
    lang: lang,
    tr: pick,
    addSecret: function (s) { if (s && secrets.indexOf(s) < 0) secrets.push(s); },
    mask: function (t) { return maskText(t, secrets); },
    debug: function (zh, en) { if (process.env.SUPERVISOR_DEBUG === 'true') write('DEBUG', pick(zh, en)); },
    info: function (zh, en) { write('INFO', pick(zh, en)); },
    warn: function (zh, en) { write('WARN', pick(zh, en)); },
    error: function (zh, en) { write('ERROR', pick(zh, en)); }
  };
}

module.exports = { createLogger: createLogger, maskText: maskText, maskUrl: maskUrl };
