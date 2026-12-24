'use strict';
// Tiny test runner (Node built-ins only). Usage: node test/run.js [filter]
// Runs every test/*.test.js; each file registers tests with require('./harness').test(name, fn).
// Copyright (c) 2026 Puppy Stardew Server Contributors. MIT License.

const fs = require('fs');
const path = require('path');
const harness = require('./harness');

const filter = process.argv[2] || '';
const files = fs.readdirSync(__dirname).filter(function (f) { return /\.test\.js$/.test(f); }).sort();
const all = [];
files.forEach(function (f) {
  harness._setFile(f);
  require(path.join(__dirname, f));
});
harness._tests().forEach(function (t) {
  if (!filter || (t.file + ' ' + t.name).indexOf(filter) >= 0) all.push(t);
});

let passed = 0;
let failed = 0;
const failures = [];
const started = Date.now();

function runOne(t) {
  return new Promise(function (resolve) {
    const limit = t.timeoutMs || 30000;
    let finished = false;
    const timer = setTimeout(function () {
      if (finished) return;
      finished = true;
      resolve(new Error('timeout after ' + limit + ' ms'));
    }, limit);
    Promise.resolve().then(function () { return t.fn(); }).then(function () {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      resolve(null);
    }, function (err) {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      resolve(err || new Error('rejected'));
    });
  }).then(function (err) {
    return harness._cleanup().then(function () { return err; });
  });
}

(function next(i) {
  if (i >= all.length) {
    const secs = ((Date.now() - started) / 1000).toFixed(1);
    process.stdout.write('\n' + passed + ' passed, ' + failed + ' failed (' + all.length + ' tests, ' + secs + ' s, node ' + process.version + ')\n');
    failures.forEach(function (f) { process.stdout.write('\nFAIL ' + f.t.file + ' > ' + f.t.name + '\n' + (f.err && f.err.stack || f.err) + '\n'); });
    process.exit(failed ? 1 : 0);
    return;
  }
  const t = all[i];
  runOne(t).then(function (err) {
    if (err) { failed++; failures.push({ t: t, err: err }); process.stdout.write('  ✗ ' + t.file + ' > ' + t.name + '\n'); }
    else { passed++; process.stdout.write('  ✓ ' + t.file + ' > ' + t.name + '\n'); }
    next(i + 1);
  });
})(0);
