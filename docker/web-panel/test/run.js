/**
 * Tiny test runner (no dependencies). Usage, from docker/web-panel:
 *   node test/run.js            # all *.test.js files in this folder
 *   node test/run.js rules      # only files whose name contains "rules"
 * Works on Node 12+.
 */

const fs = require('fs');
const path = require('path');

const tests = [];
let currentFile = '';

global.test = function(name, fn) {
  tests.push({ file: currentFile, name: name, fn: fn });
};

const filter = process.argv[2] || '';
const files = fs.readdirSync(__dirname)
  .filter(function(f) { return /\.test\.js$/.test(f) && f.indexOf(filter) !== -1; })
  .sort();

files.forEach(function(f) {
  currentFile = f;
  require(path.join(__dirname, f));
});

function withTimeout(promise, ms, name) {
  let timer;
  return Promise.race([
    promise,
    new Promise(function(resolve, reject) {
      timer = setTimeout(function() { reject(new Error('test timed out after ' + ms + ' ms: ' + name)); }, ms);
    }),
  ]).then(function(v) { clearTimeout(timer); return v; }, function(e) { clearTimeout(timer); throw e; });
}

(async function main() {
  let passed = 0;
  let failed = 0;
  let lastFile = '';
  for (const t of tests) {
    if (t.file !== lastFile) {
      console.log('\n' + t.file);
      lastFile = t.file;
    }
    try {
      await withTimeout(Promise.resolve().then(t.fn), 15000, t.name);
      passed += 1;
      console.log('  ok   ' + t.name);
    } catch (err) {
      failed += 1;
      console.log('  FAIL ' + t.name);
      console.log('       ' + String(err && err.stack ? err.stack : err).split('\n').join('\n       '));
    }
  }
  console.log('\n' + passed + ' passed, ' + failed + ' failed (node ' + process.version + ')');
  if (global.__afterAll) {
    for (const fn of global.__afterAll) {
      try { await fn(); } catch (e) {}
    }
  }
  process.exit(failed > 0 ? 1 : 0);
})();
