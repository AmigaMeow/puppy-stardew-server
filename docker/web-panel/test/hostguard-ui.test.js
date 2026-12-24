/**
 * Offline checks of public/js/hostguard.js (browser script) without a browser:
 * it runs in a vm sandbox with a tiny fake DOM, gets hostile data from "the server",
 * and every HTML string it produces must have that data escaped.
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const PUBLIC = path.join(__dirname, '..', 'public');
const SCRIPT = fs.readFileSync(path.join(PUBLIC, 'js', 'hostguard.js'), 'utf-8');
const HTML = fs.readFileSync(path.join(PUBLIC, 'index.html'), 'utf-8');

const EVIL = '<img src=x onerror=alert(1)>"\'`<script>alert(2)</script>';
const EVIL_ATTR = 'x" onmouseover="alert(3)';

function makeSandbox(lang) {
  const elements = {};
  const htmlWrites = [];
  function el(id) {
    if (!elements[id]) {
      const node = { id: id, textContent: '', className: '', title: '', style: {}, value: '', readOnly: false, disabled: false };
      let inner = '';
      Object.defineProperty(node, 'innerHTML', {
        get: function() { return inner; },
        set: function(v) { inner = String(v); htmlWrites.push({ id: id, html: inner }); },
      });
      node.addEventListener = function() {};
      elements[id] = node;
    }
    return elements[id];
  }
  const sandbox = {
    translations: { zh: {}, en: {} },
    currentLang: lang || 'zh',
    currentPage: 'hostguard',
    showToast: function() {},
    formatSize: function(n) { return String(n) + ' B'; },
    confirm: function() { return false; },
    setInterval: function() { return 1; },
    setTimeout: function() { return 1; },
    API: { fetch: function() { return Promise.resolve(null); } },
    window: { location: { href: '' } },
    document: {
      hidden: false,
      getElementById: el,
      querySelectorAll: function() { return []; },
      addEventListener: function() {},
    },
    console: console,
    Date: Date,
    JSON: JSON,
  };
  sandbox.t = function(key) {
    const table = sandbox.translations[sandbox.currentLang] || {};
    return table[key] || key;
  };
  vm.createContext(sandbox);
  vm.runInContext(SCRIPT, sandbox, { filename: 'hostguard.js' });
  return { sandbox: sandbox, elements: elements, htmlWrites: htmlWrites };
}

function evilStatus() {
  return {
    source: 'files',
    serverTime: new Date().toISOString(),
    detected: true,
    install: { dll: true, disabled: false, stateFile: true },
    permissions: { admin: true, rulesEdit: true },
    hostguardFileError: EVIL,
    heartbeatAgeSeconds: 120,
    supervisor: {
      running: false, message: EVIL, state: EVIL, since: EVIL, halted: true, haltedReason: EVIL, haltedSince: EVIL,
      restarts: [{ ts: EVIL, reason: EVIL, detail: { x: EVIL } }, EVIL],
      lastBackup: { id: EVIL, kind: EVIL, ts: EVIL, ok: false, error: EVIL }, frozen: EVIL,
      ipcSchema: { ok: false, found: EVIL, supported: [EVIL] }, udpListening: false,
      coopLoad: { loaded: false, failures: 2, retries: EVIL, afterRollback: { id: EVIL, ts: EVIL } },
    },
    hostguard: {
      state: EVIL, since: EVIL, onlineCount: 1, onlinePlayers: [EVIL, EVIL_ATTR],
      date: { season: EVIL, day: EVIL, year: EVIL, time: 900 },
      snapshot: { location: EVIL, tileX: 1, tileY: 2, menuType: EVIL, eventId: EVIL, festivalId: EVIL, minigame: EVIL, saveName: EVIL },
      noProgressSeconds: 5, lastFingerprintId: EVIL,
      recovery: { level: EVIL, startedUtc: EVIL, fingerprintId: EVIL },
      safeMode: true,
      policy: { festivalPolicy: EVIL, eventPolicy: EVIL, overrideExpiresUtc: EVIL },
      versions: { game: EVIL, smapi: EVIL, hostguard: EVIL, rules: EVIL },
      degraded: [EVIL],
    },
    events: [
      { ts: EVIL, level: EVIL, type: EVIL, state: EVIL, from: EVIL, to: EVIL, rule: EVIL, action: EVIL, fingerprintId: EVIL, detail: { m: EVIL } },
      EVIL,
    ],
    eventsSource: 'files',
  };
}

function assertNoRawMarkup(writes) {
  assert.ok(writes.length > 0, 'something was rendered');
  writes.forEach(function(w) {
    assert.ok(w.html.indexOf('<img') === -1, w.id + ' has raw <img: ' + w.html.slice(0, 300));
    assert.ok(w.html.indexOf('<script') === -1, w.id + ' has raw <script');
    assert.ok(w.html.indexOf('" onmouseover="') === -1, w.id + ' attribute breakout: ' + w.html.slice(0, 300));
  });
}

test('hgEsc escapes everything that matters in text and attributes', function() {
  const s = makeSandbox().sandbox;
  assert.strictEqual(s.hgEsc('<a href="x" onclick=\'y\'>`&'), '&lt;a href=&quot;x&quot; onclick=&#39;y&#39;&gt;&#96;&amp;');
  assert.strictEqual(s.hgEsc(null), '');
  assert.strictEqual(s.hgEsc(undefined), '');
  assert.strictEqual(s.hgEsc(0), '0');
});

test('status, supervisor, events and banners escape hostile state/event data', function() {
  for (const lang of ['zh', 'en']) {
    const box = makeSandbox(lang);
    vm.runInContext('hg.status = __status; hgRenderStatus();', Object.assign(box.sandbox, { __status: evilStatus() }));
    assertNoRawMarkup(box.htmlWrites);
    const ids = box.htmlWrites.map(function(w) { return w.id; });
    ['hg-banners', 'hg-details', 'hg-supervisor', 'hg-events'].forEach(function(id) {
      assert.ok(ids.indexOf(id) !== -1, id + ' rendered');
    });
    const all = box.htmlWrites.map(function(w) { return w.html; }).join('\n');
    assert.ok(all.indexOf('&lt;img src=x onerror=alert(1)&gt;') !== -1, 'escaped text is shown');
  }
});

test('banners: unsupported IPC schemaVersion, co-op load failures and an automatic rollback are shown', function() {
  for (const lang of ['zh', 'en']) {
    const box = makeSandbox(lang);
    const st = {
      source: 'supervisor', detected: true, install: { dll: true, disabled: false, stateFile: true },
      permissions: { admin: true, rulesEdit: false }, hostguard: null, heartbeatAgeSeconds: null,
      supervisor: { running: true, state: 'WAIT_TITLE', halted: false, udpListening: false,
        ipcSchema: { ok: false, found: '2', supported: [1] },
        coopLoad: { loaded: false, failures: 1, retries: 2, afterRollback: { id: 'daily/Farm_1-x.tar.gz', ts: '2026-12-17T01:00:00.000Z' } } },
      events: [], eventsSource: 'supervisor',
    };
    vm.runInContext('hg.status = __status; hgRenderStatus();', Object.assign(box.sandbox, { __status: st }));
    const banners = box.htmlWrites.filter(function(w) { return w.id === 'hg-banners'; }).map(function(w) { return w.html; }).join('\n');
    assert.ok(banners.indexOf('schemaVersion 2') !== -1, lang + ': schema banner');
    assert.ok(banners.indexOf('daily/Farm_1-x.tar.gz') !== -1, lang + ': rollback banner');
    assert.ok(/hg-banner-warn/.test(banners));
    const sup = box.htmlWrites.filter(function(w) { return w.id === 'hg-supervisor'; }).map(function(w) { return w.html; }).join('\n');
    assert.ok(sup.indexOf('UDP 24642') !== -1, lang + ': UDP row');
  }
});

test('banners: watchdog-only mode is a red banner with the degraded list, only while watchdogOnly is true', function() {
  for (const lang of ['zh', 'en']) {
    for (const on of [true, false, null]) {
      const box = makeSandbox(lang);
      const st = {
        source: 'supervisor', detected: true, install: { dll: true, disabled: false, stateFile: true },
        permissions: { admin: true, rulesEdit: false }, heartbeatAgeSeconds: 3,
        hostguard: { state: 'ACTIVE', degraded: ['Game1.CurrentEvent'], watchdogOnly: on },
        supervisor: { running: true, state: 'RUNNING', halted: false },
        watchdogOnly: on, degraded: ['Game1.CurrentEvent', EVIL],
        events: [], eventsSource: 'supervisor',
      };
      vm.runInContext('hg.status = __status; hgRenderStatus();', Object.assign(box.sandbox, { __status: st }));
      assertNoRawMarkup(box.htmlWrites);
      const banners = box.htmlWrites.filter(function(w) { return w.id === 'hg-banners'; }).map(function(w) { return w.html; }).join('\n');
      const word = lang === 'zh' ? '只在看门' : 'watchdog-only';
      if (on === true) {
        assert.ok(/hg-banner-error[^>]*>[^<]*/.test(banners) && banners.indexOf(word) !== -1, lang + ': red watchdog banner');
        assert.ok(banners.indexOf('Game1.CurrentEvent') !== -1, lang + ': degraded list shown');
        assert.ok(banners.indexOf('&lt;img') !== -1, lang + ': list escaped');
      } else {
        assert.ok(banners.indexOf(word) === -1, lang + ' ' + on + ': no watchdog banner');
      }
    }
  }
});

test('banners: HostGuard has not reported (hostguardNoHeartbeat) is a red banner, zh/en, only while set', function() {
  for (const lang of ['zh', 'en']) {
    for (const nh of [{ sinceUtc: '2026-12-20T10:00:00.000Z', seconds: 361, pid: 77, limitSeconds: 300 }, null, undefined]) {
      const box = makeSandbox(lang);
      const st = {
        source: 'supervisor', detected: true, install: { dll: true, disabled: false, stateFile: false },
        permissions: { admin: true, rulesEdit: false }, heartbeatAgeSeconds: null, hostguard: null,
        supervisor: { running: true, state: 'WAIT_TITLE', halted: false, hostguardHeartbeatSeen: false },
        hostguardNoHeartbeat: nh, events: [], eventsSource: 'supervisor',
      };
      vm.runInContext('hg.status = __status; hgRenderStatus();', Object.assign(box.sandbox, { __status: st }));
      assertNoRawMarkup(box.htmlWrites);
      const banners = box.htmlWrites.filter(function(w) { return w.id === 'hg-banners'; }).map(function(w) { return w.html; }).join('\n');
      const word = lang === 'zh' ? 'HostGuard 没有上报状态' : 'HostGuard has not reported';
      if (nh) {
        assert.ok(new RegExp('hg-banner-error[^>]*>' + word).test(banners), lang + ': red banner: ' + banners);
        assert.ok(banners.indexOf(lang === 'zh' ? '启动 6 分钟' : 'started 6 min ago') !== -1, lang + ': minutes');
        assert.ok(banners.indexOf('77') !== -1 && banners.indexOf('SMAPI-latest.txt') !== -1 && banners.indexOf('HOSTGUARD_ENABLED=false') !== -1, lang);
      } else {
        assert.ok(banners.indexOf(word) === -1, lang + ': no banner');
      }
    }
  }
});

test('banners: no-heartbeat text follows supervisor.hostguardAutoLoad and says "probably" (zh/en)', function() {
  const nh = { sinceUtc: '2026-12-20T10:00:00.000Z', seconds: 361, pid: 77, limitSeconds: 300 };
  for (const lang of ['zh', 'en']) {
    for (const al of [true, false, undefined]) {
      const box = makeSandbox(lang);
      const sup = { running: true, state: 'WAIT_TITLE', halted: false, hostguardHeartbeatSeen: false };
      if (al !== undefined) sup.hostguardAutoLoad = al;
      const st = {
        source: 'supervisor', detected: true, install: { dll: true, disabled: false, stateFile: false },
        permissions: { admin: true, rulesEdit: false }, heartbeatAgeSeconds: null, hostguard: null,
        supervisor: sup, hostguardNoHeartbeat: nh, events: [], eventsSource: 'supervisor',
      };
      vm.runInContext('hg.status = __status; hgRenderStatus();', Object.assign(box.sandbox, { __status: st }));
      const banners = box.htmlWrites.filter(function(w) { return w.id === 'hg-banners'; }).map(function(w) { return w.html; }).join('\n');
      const parked = lang === 'zh' ? 'ServerAutoLoad 是停用的' : 'ServerAutoLoad is parked';
      const probably = lang === 'zh' ? '存档多半不会自己加载' : 'will probably not load by itself';
      const core = lang === 'zh' ? 'HostGuard.Core 没有启动成功' : 'HostGuard.Core failed to start';
      assert.ok(banners.indexOf('{load}') === -1, lang + ': placeholder filled');
      assert.ok(banners.indexOf(core) !== -1, lang + ': names HostGuard.Core: ' + banners);
      assert.ok(!/will not load by itself|所以存档不会自己加载/.test(banners), lang + ': no flat "will not load"');
      if (al === false) {
        assert.ok(banners.indexOf(parked) === -1 && banners.indexOf(probably) === -1, lang + ': HOSTGUARD_AUTOLOAD=false keeps ServerAutoLoad: ' + banners);
      } else {
        assert.ok(banners.indexOf(parked) !== -1 && banners.indexOf(probably) !== -1, lang + ' autoLoad=' + al + ': ' + banners);
      }
    }
  }
});

test('fingerprints, snapshots, backups and rules escape hostile data, including attribute values', function() {
  const box = makeSandbox('zh');
  const data = {
    __fps: { source: 'files', items: [{ id: EVIL_ATTR, state: EVIL, menuType: EVIL, eventId: EVIL, festivalId: EVIL, location: EVIL, count: 3, lastSeen: EVIL, ruleHit: EVIL }] },
    __snaps: { snapshots: [{ name: EVIL_ATTR, size: 1, mtime: EVIL }] },
    __backups: { source: 'files', backups: [{ id: EVIL_ATTR, kind: EVIL, file: EVIL, size: 5, createdUtc: EVIL, gameDate: EVIL }] },
    __rules: {
      exists: true, file: EVIL, size: 1, mtime: EVIL, text: EVIL, editable: true, editEnabled: true,
      validation: { valid: false, errors: [{ path: EVIL, message: EVIL }], warnings: [{ path: EVIL, message: EVIL }], ruleCount: 1, version: EVIL },
      history: [{ id: EVIL_ATTR, savedUtc: EVIL, size: 2 }],
    },
  };
  vm.runInContext(
    'hg.fingerprints = __fps; hgRenderFingerprints();' +
    'hg.snapshots = __snaps; hgRenderSnapshots();' +
    'hg.backups = __backups; hgRenderBackups();' +
    'hg.rules = __rules; hgRenderRules();',
    Object.assign(box.sandbox, data));
  assertNoRawMarkup(box.htmlWrites);
  const all = box.htmlWrites.map(function(w) { return w.html; }).join('\n');
  assert.ok(all.indexOf('data-hg-restore="x&quot; onmouseover=&quot;alert(3)"') !== -1, 'attribute value escaped');
  assert.ok(all.indexOf('data-hg-rollback="x&quot;') !== -1);
  // the rules text goes into textarea.value / textContent, never into innerHTML
  // the rules file name/mtime go into the meta line with textContent (shown literally, not parsed)
  assert.ok(box.elements['hg-rules-meta'].textContent.indexOf('<img') !== -1);
});

test('error answers are rendered escaped too', function() {
  const box = makeSandbox('zh');
  vm.runInContext(
    'hg.statusError = __e; hg.status = null; hgRenderStatus();' +
    'hg.fingerprints = { error: __e }; hgRenderFingerprints();' +
    'hg.backups = { error: __e }; hgRenderBackups();' +
    'hg.rules = { error: __e }; hgRenderRules();',
    Object.assign(box.sandbox, { __e: EVIL }));
  assertNoRawMarkup(box.htmlWrites);
});

test('game date and durations read naturally in both languages', function() {
  const zh = makeSandbox('zh').sandbox;
  assert.strictEqual(zh.hgGameDate({ season: 'spring', day: 13, year: 1, time: 900 }), '第 1 年 春 13 日 9:00');
  assert.strictEqual(zh.hgGameDate({ season: 'fall', day: 2, year: 3, time: 2610 }), '第 3 年 秋 2 日 26:10');
  assert.strictEqual(zh.hgDuration(59), '59 秒');
  assert.strictEqual(zh.hgDuration(3725), '1 小时 2 分');
  const en = makeSandbox('en').sandbox;
  assert.strictEqual(en.hgGameDate({ season: 'winter', day: 28, year: 2, time: 1200 }), 'Y2 Winter 28, 12:00');
  assert.strictEqual(en.hgDuration(90061), '1d 1h');
});

test('every hg.* / nav.hostguard text key used by the page exists in both languages', function() {
  const box = makeSandbox('zh').sandbox;
  const keys = {};
  const re = /(?:\bt|hgTf)\('((?:hg|nav)\.[A-Za-z0-9_.-]+)'/g;
  let m;
  while ((m = re.exec(SCRIPT))) keys[m[1]] = true;
  const reHtml = /data-i18n(?:-placeholder|-title)?="((?:hg|nav\.hostguard)[A-Za-z0-9_.-]*)"/g;
  while ((m = reHtml.exec(HTML))) keys[m[1]] = true;
  // keys built at runtime
  ['daily', 'season-end', 'manual', 'pre-restore', 'pre-restart'].forEach(function(k) { keys['hg.kind.' + k] = true; });
  const list = Object.keys(keys);
  assert.ok(list.length > 60, 'found ' + list.length + ' keys');
  list.forEach(function(k) {
    assert.ok(box.translations.zh[k], 'zh missing ' + k);
    assert.ok(box.translations.en[k], 'en missing ' + k);
    const zhText = box.translations.zh[k];
    const templateOnly = !/[A-Za-z\u4e00-\u9fff]/.test(zhText.replace(/\{[a-z]+\}/g, ''));
    assert.ok(templateOnly || /[\u4e00-\u9fff]|HALTED|rules\.json/.test(zhText), 'zh text is not Chinese: ' + k);
  });
});

test('index.html wires the page: nav, mobile nav, section, modal and script after app.js', function() {
  assert.ok(/<li class="nav-item" data-page="hostguard">/.test(HTML));
  assert.ok(/<button class="mob-nav-item" type="button" data-page="hostguard">/.test(HTML));
  assert.ok(HTML.indexOf('<section id="page-hostguard" class="page">') !== -1);
  assert.ok(HTML.indexOf('id="hgModal"') !== -1);
  assert.ok(HTML.indexOf('<symbol id="icon-shield"') !== -1);
  assert.ok(HTML.indexOf('/js/app.js') < HTML.indexOf('/js/hostguard.js'));
  const app = fs.readFileSync(path.join(PUBLIC, 'js', 'app.js'), 'utf-8');
  assert.ok(app.indexOf("case 'hostguard': if (typeof hgEnterPage === 'function') hgEnterPage(); break;") !== -1);
  assert.ok(app.indexOf("hostguard: t('nav.hostguard')") !== -1);
  // every element id the script looks up exists in the page
  const ids = {};
  const re = /(?:hgSetHtml|hgSetText|getElementById)\('([a-zA-Z0-9-]+)'/g;
  let m;
  while ((m = re.exec(SCRIPT))) ids[m[1]] = true;
  Object.keys(ids).forEach(function(id) {
    assert.ok(HTML.indexOf('id="' + id + '"') !== -1, 'missing element #' + id);
  });
  // every data-hg-action button has a handler
  const actRe = /data-hg-action="([a-zA-Z]+)"/g;
  while ((m = actRe.exec(HTML))) {
    assert.ok(new RegExp('\\n  ' + m[1] + ': function').test(SCRIPT), 'no handler for ' + m[1]);
  }
});
