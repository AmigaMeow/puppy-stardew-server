'use strict';
// Incremental reading of events.jsonl: start at the end, partial lines, rename rotation (old file
// drained first), copy-truncate, a file that appears later; reading recent events across rotations.
// Copyright (c) 2026 Puppy Stardew Server Contributors. MIT License.

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const h = require('./harness');
const EventTailer = require('../lib/events').EventTailer;
const hostguard = require('../lib/hostguard');

function line(n) { return JSON.stringify({ type: 'state_change', n: n }) + '\n'; }

function mk() {
  const dir = h.tmpDir();
  const file = path.join(dir, 'events.jsonl');
  const got = [];
  const t = new EventTailer(file, function (ev) { got.push(ev.n); });
  h.onCleanup(function () { t.stop(); });
  return { dir: dir, file: file, got: got, t: t };
}

h.test('old events are not replayed; new ones are read once; partial lines wait for the newline', function () {
  const c = mk();
  fs.writeFileSync(c.file, line(1) + line(2));
  c.t.start();
  c.t.poll();
  assert.deepStrictEqual(c.got, []);
  fs.appendFileSync(c.file, line(3) + '{"type":"x","n":4');
  c.t.poll();
  assert.deepStrictEqual(c.got, [3]);
  fs.appendFileSync(c.file, '}\nnot json\n\n' + line(5));
  c.t.poll();
  c.t.poll();
  assert.deepStrictEqual(c.got, [3, 4, 5]);
});

h.test('rename rotation: the rest of the old file is read before the new file', function () {
  const c = mk();
  fs.writeFileSync(c.file, line(1));
  c.t.start();
  fs.appendFileSync(c.file, line(2));
  // HostGuard rotates: events.jsonl -> events.1.jsonl, then writes a fresh events.jsonl.
  fs.renameSync(c.file, path.join(c.dir, 'events.1.jsonl'));
  fs.appendFileSync(path.join(c.dir, 'events.1.jsonl'), line(3));
  fs.writeFileSync(c.file, line(4) + line(5));
  c.t.poll();
  assert.deepStrictEqual(c.got, [2, 3, 4, 5]);
  fs.appendFileSync(c.file, line(6));
  c.t.poll();
  assert.deepStrictEqual(c.got, [2, 3, 4, 5, 6]);
});

h.test('copy-truncate rotation restarts at offset 0; deleted file is picked up when it comes back', function () {
  const c = mk();
  fs.writeFileSync(c.file, line(1) + line(2) + line(3));
  c.t.start();
  fs.truncateSync(c.file, 0);
  fs.appendFileSync(c.file, line(7));
  c.t.poll();
  assert.deepStrictEqual(c.got, [7]);
  fs.unlinkSync(c.file);
  c.t.poll();
  fs.writeFileSync(c.file, line(8));
  c.t.poll();
  assert.deepStrictEqual(c.got, [7, 8]);
});

h.test('a file missing at start is read from its beginning once it appears', function () {
  const c = mk();
  c.t.start();
  c.t.poll();
  fs.writeFileSync(c.file, line(1) + line(2));
  c.t.poll();
  assert.deepStrictEqual(c.got, [1, 2]);
});

h.test('a handler error does not stop reading', function () {
  const dir = h.tmpDir();
  const file = path.join(dir, 'events.jsonl');
  const got = [];
  const t = new EventTailer(file, function (ev) { if (ev.n === 1) throw new Error('boom'); got.push(ev.n); });
  t.start();
  fs.writeFileSync(file, line(1) + line(2));
  t.poll();
  t.stop();
  assert.deepStrictEqual(got, [2]);
});

h.test('readRecentEvents: newest first across events.jsonl and events.N.jsonl, corrupt lines skipped', function () {
  const dir = h.tmpDir();
  fs.writeFileSync(path.join(dir, 'events.2.jsonl'), line(1) + line(2));
  fs.writeFileSync(path.join(dir, 'events.1.jsonl'), line(3) + 'garbage\n' + line(4));
  fs.writeFileSync(path.join(dir, 'events.jsonl'), line(5) + line(6));
  const ev = hostguard.readRecentEvents(dir, 5).map(function (e) { return e.n; });
  assert.deepStrictEqual(ev, [6, 5, 4, 3, 2]);
  assert.deepStrictEqual(hostguard.readRecentEvents(dir, 50).map(function (e) { return e.n; }), [6, 5, 4, 3, 2, 1]);
  assert.deepStrictEqual(hostguard.readRecentEvents(path.join(dir, 'nope'), 5), []);
});

h.test('readTailLines handles big files without reading everything', function () {
  const dir = h.tmpDir();
  const file = path.join(dir, 'events.jsonl');
  let text = '';
  for (let i = 0; i < 20000; i++) text += line(i);
  fs.writeFileSync(file, text);
  const lines = hostguard.readTailLines(file, 3);
  assert.deepStrictEqual(lines.map(function (l) { return JSON.parse(l).n; }), [19997, 19998, 19999]);
});

h.test('HostGuard events become notifications and metrics', function () {
  const root = h.tmpDir();
  const notifier = h.fakeNotifier();
  const s = h.makeSup(root, { notifier: notifier, findGame: function () { return null; } });
  const dir = s.cfg.paths.hostguardDataDir;
  const t0 = Date.now();
  return s.sup.start().then(function () {
    // Episode 1: escalates to L4 (stuck_detected), then gives up (no recovery_succeeded).
    h.appendEvent(dir, { ts: new Date(t0).toISOString(), type: 'recovery_start', state: 'RECOVERING', fingerprintId: 'abc123abc123',
      detail: { level: 'L2', stuckState: 'IN_MENU', reason: 'no_progress' } });
    h.appendEvent(dir, { type: 'escalate', detail: { level: 'L4', stuckState: 'IN_MENU', reason: 'no_progress' } });
    h.appendEvent(dir, { type: 'recovery_end', detail: { outcome: 'gave_up', highestLevel: 'L4', durationSeconds: 30 } });
    // Episode 2: recovers by itself without escalating: no notification at all.
    h.appendEvent(dir, { type: 'recovery_start', detail: { level: 'L1', stuckState: 'IN_EVENT' } });
    h.appendEvent(dir, { type: 'recovery_end', detail: { outcome: 'recovered', highestLevel: 'L1', durationSeconds: 2 } });
    // Episode 3: escalates to L4, then recovers: stuck_detected + recovery_succeeded.
    h.appendEvent(dir, { type: 'recovery_start', detail: { level: 'L1', stuckState: 'IN_FESTIVAL', reason: 'festival_timeout' } });
    h.appendEvent(dir, { type: 'escalate', detail: { level: 'L4', stuckState: 'IN_FESTIVAL' } });
    h.appendEvent(dir, { type: 'recovery_end', detail: { outcome: 'recovered', highestLevel: 'L3', durationSeconds: 12.5 } });
    h.appendEvent(dir, { type: 'fingerprint_repeated', fingerprintId: 'abc123abc123', detail: { count: 17, hitsLast24h: 3 } });
    h.appendEvent(dir, { type: 'safe_mode_enter', detail: { reason: 'repeated_failures' } });
    h.appendEvent(dir, { type: 'escalate', detail: { level: 'L5', reason: 'restart_loop', stuckState: 'IN_MENU' } });
    h.appendEvent(dir, { type: 'day_started', detail: {} });
    return h.waitFor(function () { return notifier.sent.length >= 6; }, 3000, 'notifications');
  }).then(function () {
    return h.sleep(300);
  }).then(function () {
    assert.deepStrictEqual(notifier.types(), ['stuck_detected', 'stuck_detected', 'recovery_succeeded',
      'fingerprint_repeated', 'safe_mode_entered', 'stuck_detected']);
    assert.strictEqual(notifier.sent[0].params.state, 'IN_MENU');
    assert.strictEqual(notifier.sent[0].params.reason, 'no_progress');
    assert.strictEqual(notifier.sent[0].params.level, 'L4');
    assert.strictEqual(notifier.sent[0].params.fingerprintId, 'abc123abc123');
    assert.strictEqual(notifier.sent[1].params.state, 'IN_FESTIVAL');
    assert.strictEqual(notifier.sent[1].params.reason, 'festival_timeout');
    assert.strictEqual(notifier.sent[2].params.level, 'L3');
    assert.strictEqual(notifier.sent[2].params.seconds, 13);
    assert.strictEqual(notifier.sent[3].params.hitsLast24h, 3);
    assert.strictEqual(notifier.sent[3].params.count, undefined);
    assert.ok(/24 小时内出现 3 次/.test(require('../lib/messages').render('fingerprint_repeated', notifier.sent[3].params, 'zh').message));
    assert.ok(/seen 3 times in 24 h/.test(require('../lib/messages').render('fingerprint_repeated', notifier.sent[3].params, 'en').message));
    assert.strictEqual(notifier.sent[5].params.restartLoop, true);
    assert.strictEqual(notifier.sent[5].params.state, 'IN_MENU');
    const text = s.sup.metrics.render({ restartsByReason: {} });
    assert.ok(text.indexOf('hostguard_stuck_total{state="IN_MENU",level="L2"} 1') >= 0, text);
    assert.ok(text.indexOf('hostguard_stuck_total{state="IN_EVENT",level="L1"} 1') >= 0);
    assert.ok(text.indexOf('hostguard_recovery_seconds_count 2') >= 0, text);
    assert.ok(text.indexOf('hostguard_recovery_level_total{level="L4"} 2') >= 0, text);
    assert.ok(text.indexOf('abc123abc123') < 0);
  });
});

h.test('restart_loop escalate is sent as critical (never merged) and says restarts stopped for the game day', function () {
  return h.fakeHttpServer().then(function (srv) {
    const root = h.tmpDir();
    const s = h.makeSup(root, { env: { NOTIFY_WEBHOOK_URL: srv.base + '/hook' }, findGame: function () { return null; } });
    s.sup.notifier.ncfg.retryDelayMs = 10;
    const dir = s.cfg.paths.hostguardDataDir;
    return s.sup.start().then(function () {
      h.appendEvent(dir, { type: 'escalate', detail: { level: 'L4', stuckState: 'IN_MENU', reason: 'no_progress' } });
      h.appendEvent(dir, { type: 'escalate', level: 'critical', detail: { level: 'L5', reason: 'restart_loop', stuckState: 'IN_MENU' } });
      return h.waitFor(function () { return srv.reqs.length >= 2; }, 3000, 'two posts');
    }).then(function () {
      const a = srv.reqs[0].json;
      const b = srv.reqs[1].json;
      assert.strictEqual(a.level, 'warn');
      assert.ok(/原因 no_progress/.test(a.message), a.message);
      assert.ok(/IN_MENU/.test(a.message));
      assert.strictEqual(b.type, 'stuck_detected');
      assert.strictEqual(b.level, 'critical');
      assert.ok(/不再自动重启/.test(b.title + b.message), b.title);
    });
  });
});

h.test('escalate with reason recovery_disabled is notified with the stuck reason', function () {
  const root = h.tmpDir();
  const notifier = h.fakeNotifier();
  const s = h.makeSup(root, { notifier: notifier, findGame: function () { return null; } });
  return s.sup.start().then(function () {
    h.appendEvent(s.cfg.paths.hostguardDataDir, { type: 'escalate', fingerprintId: 'ffeeddccbbaa',
      detail: { reason: 'recovery_disabled', stuckReason: 'menu_timeout', stuckState: 'IN_MENU' } });
    return h.waitFor(function () { return notifier.sent.length >= 1; }, 3000);
  }).then(function () {
    assert.strictEqual(notifier.sent[0].type, 'stuck_detected');
    assert.strictEqual(notifier.sent[0].params.reason, 'recovery_disabled: menu_timeout');
    assert.strictEqual(notifier.sent[0].params.state, 'IN_MENU');
  });
});

h.test('escalate with reason hold_timeout at L5 is notified', function () {
  const root = h.tmpDir();
  const notifier = h.fakeNotifier();
  const s = h.makeSup(root, { notifier: notifier, findGame: function () { return null; } });
  return s.sup.start().then(function () {
    h.appendEvent(s.cfg.paths.hostguardDataDir, { type: 'escalate', fingerprintId: 'ffeeddccbbaa',
      detail: { level: 'L5', reason: 'hold_timeout', stuckState: 'DAY_TRANSITION' } });
    return h.waitFor(function () { return notifier.sent.length >= 1; }, 3000);
  }).then(function () {
    assert.strictEqual(notifier.sent[0].type, 'stuck_detected');
    assert.strictEqual(notifier.sent[0].params.reason, 'hold_timeout');
    assert.strictEqual(notifier.sent[0].params.state, 'DAY_TRANSITION');
  });
});
