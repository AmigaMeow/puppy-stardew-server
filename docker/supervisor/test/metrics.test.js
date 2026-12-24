'use strict';
// Metrics file: exact metric names from the contract, histogram math, no fingerprint ids as labels.
// Copyright (c) 2026 Puppy Stardew Server Contributors. MIT License.

const assert = require('assert');
const fs = require('fs');
const h = require('./harness');
const metricsMod = require('../lib/metrics');

const NAMES = ['hostguard_state', 'hostguard_stuck_total', 'hostguard_recovery_seconds', 'hostguard_recovery_level_total',
  'hostguard_fingerprints', 'supervisor_restarts_total', 'supervisor_backup_last_success_timestamp',
  'supervisor_coop_load_seconds', 'game_day_number', 'idle_frozen'];
// Added for spec §8.3 / §13 (not in §8.7): co-op load failures, UDP 24642 bound, IPC schema ok;
// after the live Docker run: HostGuard heartbeat seen / missing for this game process.
const EXTRA = ['supervisor_coop_load_failures', 'supervisor_ipc_schema_ok', 'supervisor_game_udp_listening',
  'supervisor_hostguard_heartbeat_seen', 'supervisor_hostguard_no_heartbeat'];

function typesOf(text) {
  const out = {};
  text.split('\n').forEach(function (l) {
    const m = /^# TYPE (\S+) (\S+)$/.exec(l);
    if (m) out[m[1]] = m[2];
  });
  return out;
}

h.test('render: every contract metric with the right type; one-hot state', function () {
  const m = new metricsMod.Metrics();
  m.stuckDetected('IN_MENU', 'L2');
  m.stuckDetected('IN_MENU', 'L2');
  m.stuckDetected('weird', 'L9');
  m.recoveryLevelUsed('L3');
  m.recoverySeconds.observe(4);
  m.recoverySeconds.observe(700);
  m.coopLoadSeconds.observe(42);
  const text = m.render({ hgState: 'ACTIVE', fingerprints: 7, restartsByReason: { hung: 2, l5: 1 }, lastBackupMs: 1700000000123, dayNumber: 33, frozen: true,
    udpListening: true, coopLoadFailures: 2, ipcSchemaOk: false });
  const types = typesOf(text);
  assert.deepStrictEqual(Object.keys(types).sort(), NAMES.concat(EXTRA).sort());
  assert.ok(text.indexOf('supervisor_coop_load_failures 2\n') >= 0);
  assert.ok(text.indexOf('supervisor_ipc_schema_ok 0\n') >= 0);
  assert.ok(text.indexOf('supervisor_game_udp_listening 1\n') >= 0);
  // Port tables unreadable: the UDP gauge is left out rather than guessed.
  assert.ok(m.render({ udpListening: null }).indexOf('supervisor_game_udp_listening') < 0);
  assert.strictEqual(types.hostguard_state, 'gauge');
  assert.strictEqual(types.hostguard_stuck_total, 'counter');
  assert.strictEqual(types.hostguard_recovery_seconds, 'histogram');
  assert.strictEqual(types.hostguard_recovery_level_total, 'counter');
  assert.strictEqual(types.supervisor_restarts_total, 'counter');
  assert.strictEqual(types.supervisor_coop_load_seconds, 'histogram');
  assert.ok(text.indexOf('hostguard_state{state="ACTIVE"} 1\n') >= 0);
  assert.ok(text.indexOf('hostguard_state{state="IN_MENU"} 0\n') >= 0);
  assert.strictEqual((text.match(/^hostguard_state\{.*\} 1$/mg) || []).length, 1);
  assert.ok(text.indexOf('hostguard_stuck_total{state="IN_MENU",level="L2"} 2\n') >= 0);
  assert.ok(text.indexOf('hostguard_stuck_total{state="unknown",level="unknown"} 1\n') >= 0);
  assert.ok(text.indexOf('hostguard_recovery_level_total{level="L3"} 1\n') >= 0);
  assert.ok(text.indexOf('hostguard_recovery_seconds_bucket{le="5"} 1\n') >= 0);
  assert.ok(text.indexOf('hostguard_recovery_seconds_bucket{le="+Inf"} 2\n') >= 0);
  assert.ok(text.indexOf('hostguard_recovery_seconds_sum 704\n') >= 0);
  assert.ok(text.indexOf('hostguard_recovery_seconds_count 2\n') >= 0);
  assert.ok(text.indexOf('supervisor_coop_load_seconds_bucket{le="60"} 1\n') >= 0);
  assert.ok(text.indexOf('hostguard_fingerprints 7\n') >= 0);
  assert.ok(text.indexOf('supervisor_restarts_total{reason="hung"} 2\n') >= 0);
  assert.ok(text.indexOf('supervisor_backup_last_success_timestamp 1700000000\n') >= 0);
  assert.ok(text.indexOf('game_day_number 33\n') >= 0);
  assert.ok(text.indexOf('idle_frozen 1\n') >= 0);
  assert.ok(!/fingerprint(_?id)?=/.test(text));
});

h.test('render without a heartbeat: all states 0, idle_frozen 0, game_day_number left out', function () {
  const text = new metricsMod.Metrics().render({ hgState: null, fingerprints: null, restartsByReason: {}, lastBackupMs: 0, dayNumber: null, frozen: false });
  assert.strictEqual((text.match(/^hostguard_state\{.*\} 1$/mg) || []).length, 0);
  assert.ok(text.indexOf('idle_frozen 0\n') >= 0);
  assert.ok(text.indexOf('supervisor_backup_last_success_timestamp 0\n') >= 0);
  assert.ok(!/^game_day_number /m.test(text));
});

h.test('Supervisor writes the metrics file (atomically) with state, fingerprints and restarts', function () {
  const root = h.tmpDir();
  const s = h.makeSup(root, { notifier: h.fakeNotifier(), findGame: function () { return null; } });
  fs.mkdirSync(s.cfg.paths.hostguardDataDir, { recursive: true });
  fs.writeFileSync(s.cfg.paths.fingerprintsFile, JSON.stringify({ version: 1, items: [{ id: 'abcdef123456' }, { id: 'bbb' }] }));
  s.sup.persist.data.restartsByReason = { api: 3 };
  return s.sup.start().then(function () {
    return h.waitFor(function () { return fs.existsSync(s.cfg.paths.metricsFile); }, 2000);
  }).then(function () {
    const text = fs.readFileSync(s.cfg.paths.metricsFile, 'utf8');
    assert.ok(text.indexOf('hostguard_fingerprints 2\n') >= 0);
    assert.ok(text.indexOf('supervisor_restarts_total{reason="api"} 3\n') >= 0);
    assert.ok(text.indexOf('abcdef123456') < 0);
    assert.strictEqual(s.cfg.metricsIntervalMs, 200); // tests shorten the 15 s production interval
  });
});

h.test('production metrics interval is 15 s and the default file path matches the contract', function () {
  const cfg = require('../lib/config').loadConfig({});
  assert.strictEqual(cfg.metricsIntervalMs, 15000);
  assert.strictEqual(cfg.paths.metricsFile, '/home/steam/.local/share/puppy-stardew/metrics-supervisor.prom');
});
