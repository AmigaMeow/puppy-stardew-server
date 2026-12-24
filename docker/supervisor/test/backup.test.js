'use strict';
// Backups and restore with a fake save in temp dirs: naming, season-end copy, retention, tar -tzf
// verification, offsite, disk_low, restore marker + `cli.js apply-pending-restore`.
// Copyright (c) 2026 Puppy Stardew Server Contributors. MIT License.

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const childProcess = require('child_process');
const h = require('./harness');
const backup = require('../lib/backup');
const BackupManager = backup.BackupManager;
const Persist = require('../lib/persist').Persist;

const CLI = path.join(__dirname, '..', 'cli.js');

function mk(env, tweak) {
  const root = h.tmpDir();
  const cfg = h.makeCfg(root, env);
  if (tweak) tweak(cfg);
  const notifier = h.fakeNotifier();
  const lines = [];
  const logger = h.quietLogger(lines, cfg.secrets);
  const persist = new Persist(cfg.paths.persistFile, logger);
  const bm = new BackupManager(cfg, logger, notifier, persist);
  return { root: root, cfg: cfg, notifier: notifier, lines: lines, persist: persist, bm: bm };
}

function tarList(file) {
  return childProcess.execFileSync('tar', ['-tzf', file], { encoding: 'utf8' }).split('\n').filter(Boolean);
}

h.test('file names follow the contract and parse back', function () {
  const d = new Date(2026, 11, 16, 5, 4, 3);
  assert.strictEqual(backup.buildFileName('Farm_123', d, { season: 'spring', day: 13, year: 1 }), 'Farm_123-20261216-050403-spring13y1.tar.gz');
  assert.strictEqual(backup.buildFileName('Farm_123', d, { season: 2, day: 28, year: 3 }), 'Farm_123-20261216-050403-fall28y3.tar.gz');
  assert.strictEqual(backup.buildFileName('Farm_123', d, null), 'Farm_123-20261216-050403.tar.gz');
  const p = backup.parseFileName('Farm_123-20261216-050403-spring13y1-2.tar.gz');
  assert.strictEqual(p.save, 'Farm_123');
  assert.deepStrictEqual(p.gameDate, { season: 'spring', day: 13, year: 1 });
  assert.strictEqual(p.createdMs, d.getTime());
  assert.strictEqual(backup.isValidSaveName('../x'), false);
  assert.strictEqual(backup.isValidSaveName('a/b'), false);
  assert.strictEqual(backup.isValidSaveName('.hidden'), false);
  assert.strictEqual(backup.isValidSaveName('Farm_1'), true);
});

h.test('daily backup: hostguard/daily/<save>-<ts>-<season><day>y<year>.tar.gz, tar paths <save>/..., verified', function () {
  const c = mk();
  h.fakeSave(c.cfg.paths.savesDir, 'Farm_1');
  return c.bm.daily('Farm_1', { season: 'spring', day: 13, year: 1 }, 'k1', false).then(function (r) {
    assert.strictEqual(r.ok, true, r.error);
    assert.ok(/^daily\/Farm_1-\d{8}-\d{6}-spring13y1\.tar\.gz$/.test(r.id), r.id);
    assert.strictEqual(path.dirname(r.path), path.join(c.cfg.paths.backupRoot, 'hostguard', 'daily'));
    const names = tarList(r.path);
    assert.ok(names.indexOf('Farm_1/Farm_1') >= 0, names.join(','));
    names.forEach(function (n) { assert.strictEqual(n.indexOf('Farm_1/'), 0); });
    assert.ok(!fs.existsSync(path.join(c.cfg.paths.backupDir, 'season-end')));
    assert.strictEqual(c.persist.data.lastBackup.ok, true);
    assert.strictEqual(c.persist.data.lastBackup.id, r.id);
    assert.ok(c.persist.data.lastSuccessfulBackupUtc);
    // The same game day again within the dedupe window is skipped.
    return c.bm.daily('Farm_1', { season: 'spring', day: 13, year: 1 }, 'k1', false);
  }).then(function (r2) {
    assert.strictEqual(r2.skipped, true);
    assert.strictEqual(c.bm.list().length, 1);
  });
});

h.test('day 28 also goes to season-end/; list() shows both kinds', function () {
  const c = mk();
  h.fakeSave(c.cfg.paths.savesDir, 'Farm_1');
  return c.bm.daily('Farm_1', { season: 'winter', day: 28, year: 2 }, null, true).then(function (r) {
    assert.strictEqual(r.ok, true);
    assert.strictEqual(r.seasonEndId, 'season-end/' + r.file);
    const kinds = c.bm.list().map(function (b) { return b.kind; }).sort();
    assert.deepStrictEqual(kinds, ['daily', 'season-end']);
    const b = c.bm.list()[0];
    assert.deepStrictEqual(b.gameDate, { season: 'winter', day: 28, year: 2 });
    assert.ok(b.size > 0 && b.createdUtc && b.file);
  });
});

function fakeArchive(dir, name) {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, name), 'x');
}

h.test('retention: BACKUP_DAILY_KEEP per save; season-end kept forever unless BACKUP_KEEP_SEASON_END=false', function () {
  const c = mk({ BACKUP_DAILY_KEEP: '3' });
  const daily = path.join(c.cfg.paths.backupDir, 'daily');
  const se = path.join(c.cfg.paths.backupDir, 'season-end');
  for (let i = 1; i <= 5; i++) {
    fakeArchive(daily, 'Farm_1-2026010' + i + '-000000-spring' + i + 'y1.tar.gz');
    fakeArchive(se, 'Farm_1-2026010' + i + '-000000-spring28y' + i + '.tar.gz');
  }
  fakeArchive(daily, 'Other_2-20250101-000000.tar.gz');
  fakeArchive(daily, 'not-ours.tar.gz');
  c.bm.prune();
  const left = fs.readdirSync(daily).sort();
  assert.deepStrictEqual(left, [
    'Farm_1-20260103-000000-spring3y1.tar.gz',
    'Farm_1-20260104-000000-spring4y1.tar.gz',
    'Farm_1-20260105-000000-spring5y1.tar.gz',
    'Other_2-20250101-000000.tar.gz',
    'not-ours.tar.gz'
  ]);
  assert.strictEqual(fs.readdirSync(se).length, 5);
  c.cfg.backupKeepSeasonEnd = false;
  c.bm.prune();
  assert.strictEqual(fs.readdirSync(se).length, 3);
});

h.test('verification: archive without <save>/<save> or with unsafe paths is refused', function () {
  const c = mk();
  const work = path.join(c.root, 'w');
  fs.mkdirSync(path.join(work, 'Farm_1'), { recursive: true });
  fs.writeFileSync(path.join(work, 'Farm_1', 'SaveGameInfo'), 'x');
  const bad = path.join(c.root, 'bad.tar.gz');
  childProcess.execFileSync('tar', ['-czf', bad, '-C', work, 'Farm_1']);
  fs.mkdirSync(path.join(work, 'Other'), { recursive: true });
  fs.writeFileSync(path.join(work, 'Farm_1', 'Farm_1'), 'main');
  fs.writeFileSync(path.join(work, 'Other', 'f'), 'x');
  const two = path.join(c.root, 'two.tar.gz');
  childProcess.execFileSync('tar', ['-czf', two, '-C', work, 'Farm_1', 'Other']);
  const good = path.join(c.root, 'good.tar.gz');
  childProcess.execFileSync('tar', ['-czf', good, '-C', work, 'Farm_1']);
  return c.bm.inspectArchive(bad).then(function (r) {
    assert.strictEqual(r.error, 'archive_missing_main_file');
    return c.bm.inspectArchive(two);
  }).then(function (r) {
    assert.strictEqual(r.error, 'archive_multiple_folders');
    return c.bm.inspectArchive(good, 'Farm_2');
  }).then(function (r) {
    assert.strictEqual(r.error, 'archive_wrong_save');
    return c.bm.inspectArchive(good);
  }).then(function (r) {
    assert.strictEqual(r.ok, true);
    assert.strictEqual(r.saveName, 'Farm_1');
  });
});

h.test('failed backups notify backup_failed and leave no partial file', function () {
  const c = mk();
  h.fakeSave(c.cfg.paths.savesDir, 'Farm_1');
  const badTar = path.join(c.root, 'badtar.sh');
  fs.writeFileSync(badTar, '#!/bin/sh\necho "disk exploded" >&2\nexit 2\n', { mode: 0o755 });
  return c.bm.create('manual', { saveName: 'Missing_9' }).then(function (r) {
    assert.strictEqual(r.ok, false);
    c.cfg.tarBin = badTar;
    return c.bm.create('manual', {});
  }).then(function (r) {
    assert.strictEqual(r.ok, false);
    assert.ok(/disk exploded/.test(r.error), r.error);
    assert.deepStrictEqual(c.notifier.types(), ['backup_failed', 'backup_failed']);
    assert.strictEqual(c.persist.data.lastBackup.ok, false);
    const dir = path.join(c.cfg.paths.backupDir, 'manual');
    assert.deepStrictEqual(fs.existsSync(dir) ? fs.readdirSync(dir) : [], []);
  });
});

h.test('waitStable waits until size and mtime stop changing', function () {
  const root = h.tmpDir();
  const dir = path.join(root, 's');
  fs.mkdirSync(dir);
  let n = 0;
  const t = setInterval(function () { if (n < 4) fs.appendFileSync(path.join(dir, 'f'), 'x' + (n++)); }, 30);
  h.onCleanup(function () { clearInterval(t); });
  return backup.waitStable(dir, 100, 3000).then(function (r) {
    assert.strictEqual(r.stable, true);
    assert.ok(r.waitedMs >= 100);
    return backup.waitStable(dir, 50, 0);
  }).then(function (r) { assert.strictEqual(r.stable, true); });
});

h.test('offsite command gets the backup path; a failing offsite only warns', function () {
  const root = h.tmpDir();
  const outDir = path.join(root, 'offsite');
  fs.mkdirSync(outDir);
  const script = path.join(root, 'upload.sh');
  fs.writeFileSync(script, '#!/bin/sh\ncp "$1" "' + outDir + '/"\n', { mode: 0o755 });
  const c = mk({ OFFSITE_BACKUP: 'command', OFFSITE_COMMAND: script });
  h.fakeSave(c.cfg.paths.savesDir, 'Farm_1');
  return c.bm.create('manual', {}).then(function (r) {
    assert.strictEqual(r.ok, true);
    return c.bm.offsiteChain;
  }).then(function () {
    assert.strictEqual(fs.readdirSync(outDir).length, 1);
    fs.writeFileSync(script, '#!/bin/sh\necho "remote said no" >&2\nexit 3\n', { mode: 0o755 });
    return c.bm.offsite(path.join(outDir, fs.readdirSync(outDir)[0]));
  }).then(function (r) {
    assert.strictEqual(r.ok, false);
    assert.ok(/remote said no/.test(r.error));
    assert.deepStrictEqual(c.notifier.types(), ['offsite_failed']);
  });
});

h.test('offsite rclone/rsync without a target or binary -> offsite_failed; none does nothing', function () {
  const c = mk({ OFFSITE_BACKUP: 'rclone', OFFSITE_RCLONE_REMOTE: 'remote:bk' }, function (cfg) { void cfg; });
  const savedPath = process.env.PATH;
  process.env.PATH = '/nonexistent';
  h.onCleanup(function () { process.env.PATH = savedPath; });
  return c.bm.offsite('/tmp/x.tar.gz').then(function (r) {
    process.env.PATH = savedPath;
    assert.strictEqual(r.ok, false);
    assert.ok(/rclone/.test(r.error));
    c.cfg.offsite.mode = 'rsync';
    c.cfg.offsite.rsyncTarget = '';
    return c.bm.offsite('/tmp/x.tar.gz');
  }).then(function (r) {
    assert.strictEqual(r.ok, false);
    c.cfg.offsite.mode = 'none';
    return c.bm.offsite('/tmp/x.tar.gz');
  }).then(function (r) {
    assert.strictEqual(r.skipped, true);
    assert.deepStrictEqual(c.notifier.types(), ['offsite_failed', 'offsite_failed']);
  });
});

h.test('disk_low when free space is under DISK_LOW_MB (at most once an hour)', function () {
  const c = mk({ DISK_LOW_MB: '999999999' });
  return c.bm.checkDisk().then(function (r) {
    assert.strictEqual(r.low, true);
    return c.bm.checkDisk();
  }).then(function () {
    assert.deepStrictEqual(c.notifier.types(), ['disk_low']);
    const c2 = mk({ DISK_LOW_MB: '1' });
    return c2.bm.checkDisk().then(function (r) {
      assert.strictEqual(r.low, false);
      assert.deepStrictEqual(c2.notifier.types(), []);
    });
  });
});

h.test('resolveId refuses path tricks', function () {
  const c = mk();
  fakeArchive(path.join(c.cfg.paths.backupDir, 'daily'), 'Farm_1-20260101-000000.tar.gz');
  assert.ok(c.bm.resolveId('daily/Farm_1-20260101-000000.tar.gz'));
  ['../daily/Farm_1-20260101-000000.tar.gz', 'daily/../daily/x.tar.gz', 'other/x.tar.gz', '/etc/passwd', 'daily/.x.tar.gz', 'daily', 5]
    .forEach(function (id) { assert.strictEqual(c.bm.resolveId(id), null, String(id)); });
});

h.test('restore: marker -> cli.js apply-pending-restore backs up the current save to pre-restore, extracts, removes marker', function () {
  const c = mk();
  const saveDir = h.fakeSave(c.cfg.paths.savesDir, 'Farm_1', '<SaveGame>OLD</SaveGame>');
  let id;
  return c.bm.create('manual', {}).then(function (r) {
    assert.strictEqual(r.ok, true);
    id = r.id;
    fs.writeFileSync(path.join(saveDir, 'Farm_1'), '<SaveGame>NEW-BROKEN</SaveGame>');
    fs.writeFileSync(path.join(saveDir, 'added-later.txt'), 'x');
    return c.bm.requestRestore(id, 'tester');
  }).then(function (r) {
    assert.strictEqual(r.ok, true);
    assert.strictEqual(fs.statSync(c.cfg.paths.restorePendingFile).mode & 0o777, 0o600);
    const env = h.envFor(c.root, { SUPERVISOR_GAME_PROCESS: 'NoSuchGame' + Date.now() });
    return h.runNode([CLI, 'apply-pending-restore'], env, 30000);
  }).then(function (r) {
    assert.strictEqual(r.code, 0, r.stdout + r.stderr);
    assert.strictEqual(fs.readFileSync(path.join(saveDir, 'Farm_1'), 'utf8'), '<SaveGame>OLD</SaveGame>');
    assert.ok(!fs.existsSync(path.join(saveDir, 'added-later.txt')));
    assert.ok(!fs.existsSync(c.cfg.paths.restorePendingFile));
    const result = JSON.parse(fs.readFileSync(c.cfg.paths.restoreResultFile, 'utf8'));
    assert.strictEqual(result.ok, true);
    assert.strictEqual(result.id, id);
    assert.ok(/^pre-restore\//.test(result.preRestoreBackup));
    const pre = path.join(c.cfg.paths.backupDir, result.preRestoreBackup);
    const tmp = path.join(c.root, 'check');
    fs.mkdirSync(tmp);
    childProcess.execFileSync('tar', ['-xzf', pre, '-C', tmp]);
    assert.strictEqual(fs.readFileSync(path.join(tmp, 'Farm_1', 'Farm_1'), 'utf8'), '<SaveGame>NEW-BROKEN</SaveGame>');
    // No leftovers next to the save.
    assert.deepStrictEqual(fs.readdirSync(c.cfg.paths.savesDir), ['Farm_1']);
    return h.runNode([CLI, 'apply-pending-restore'], h.envFor(c.root), 30000);
  }).then(function (r) {
    assert.strictEqual(r.code, 0);
    assert.ok(/没有待恢复/.test(r.stdout), r.stdout);
  });
}, 40000);

h.test('restore refuses while the game runs and parks a broken marker', function () {
  const c = mk();
  const game = h.fakeGame(c.root);
  h.fakeSave(c.cfg.paths.savesDir, 'Farm_1');
  return c.bm.create('manual', {}).then(function (r) {
    return c.bm.requestRestore(r.id, 'tester');
  }).then(function () {
    return h.runNode([CLI, 'apply-pending-restore'], h.envFor(c.root, { SUPERVISOR_GAME_PROCESS: game.name }), 30000);
  }).then(function (r) {
    assert.strictEqual(r.code, 2, r.stdout + r.stderr);
    assert.ok(fs.existsSync(c.cfg.paths.restorePendingFile));
    fs.writeFileSync(c.cfg.paths.restorePendingFile, JSON.stringify({ id: 'daily/does-not-exist.tar.gz', requestedUtc: new Date().toISOString() }));
    return c.bm.applyPendingRestore({});
  }).then(function (r) {
    assert.strictEqual(r.ok, false);
    assert.strictEqual(r.error, 'backup_not_found');
    assert.ok(!fs.existsSync(c.cfg.paths.restorePendingFile));
    assert.ok(fs.existsSync(c.cfg.paths.restorePendingFile.replace(/\.json$/, '.failed.json')));
  });
}, 40000);

h.test('saved event triggers the daily backup; BACKUP_ON_GAME_DAY=false turns it off', function () {
  const root = h.tmpDir();
  h.fakeSave(path.join(root, 'Saves'), 'Farm_1');
  const s = h.makeSup(root, { notifier: h.fakeNotifier(), findGame: function () { return null; } });
  return s.sup.start().then(function () {
    h.appendEvent(s.cfg.paths.hostguardDataDir, { type: 'saved', detail: { saveName: 'Farm_1', season: 'fall', day: 28, year: 1, isSeasonEnd: true } });
    return h.waitFor(function () { return s.sup.backups.list().length === 2; }, 5000, 'daily + season-end');
  }).then(function () {
    const ids = s.sup.backups.list().map(function (b) { return b.id; });
    ids.forEach(function (id) { assert.ok(/-fall28y1\.tar\.gz$/.test(id), id); });
    const root2 = h.tmpDir();
    h.fakeSave(path.join(root2, 'Saves'), 'Farm_1');
    const s2 = h.makeSup(root2, { env: { BACKUP_ON_GAME_DAY: 'false' }, notifier: h.fakeNotifier(), findGame: function () { return null; } });
    return s2.sup.start().then(function () {
      h.appendEvent(s2.cfg.paths.hostguardDataDir, { type: 'saved', detail: { saveName: 'Farm_1', season: 'fall', day: 3, year: 1 } });
      return h.sleep(800);
    }).then(function () {
      assert.strictEqual(s2.sup.backups.list().length, 0);
    });
  });
}, 15000);

h.test('season-end with HostGuard follows only saved.isSeasonEnd, not the saved date (day 28)', function () {
  const root = h.tmpDir();
  h.fakeSave(path.join(root, 'Saves'), 'Farm_1');
  const s = h.makeSup(root, { notifier: h.fakeNotifier(), findGame: function () { return null; }, cfg: function (cfg) { cfg.dailyDedupeMs = 0; } });
  function kinds() { return s.sup.backups.list().map(function (b) { return b.kind + ':' + b.id.replace(/^.*-(\w+?\d+y\d+)(-\d+)?\.tar\.gz$/, '$1'); }).sort(); }
  return s.sup.start().then(function () {
    // Saved on the morning of day 28 (day 27 just ended): not a season end.
    h.appendEvent(s.cfg.paths.hostguardDataDir, { type: 'saved', detail: { saveName: 'Farm_1', season: 'spring', day: 28, year: 1, isSeasonEnd: false } });
    return h.waitFor(function () { return s.sup.backups.list().length === 1; }, 5000, 'daily only');
  }).then(function () {
    return h.sleep(1100); // distinct file name second
  }).then(function () {
    // An event without the flag (older HostGuard) is not a season end either.
    h.appendEvent(s.cfg.paths.hostguardDataDir, { type: 'saved', detail: { saveName: 'Farm_1', season: 'spring', day: 28, year: 2 } });
    return h.waitFor(function () { return s.sup.backups.list().length === 2; }, 5000, 'second daily');
  }).then(function () {
    return h.sleep(300);
  }).then(function () {
    assert.deepStrictEqual(kinds(), ['daily:spring28y1', 'daily:spring28y2']);
    // Saved on summer 1 after sleeping through spring 28: season end.
    h.appendEvent(s.cfg.paths.hostguardDataDir, { type: 'saved', detail: { saveName: 'Farm_1', season: 'summer', day: 1, year: 1, isSeasonEnd: true } });
    return h.waitFor(function () { return s.sup.backups.list().length === 4; }, 5000, 'daily + season-end');
  }).then(function () {
    assert.deepStrictEqual(kinds(), ['daily:spring28y1', 'daily:spring28y2', 'daily:summer1y1', 'season-end:summer1y1']);
  });
}, 20000);

h.test('season-end without a HostGuard flag: the save date is day 1 (not year 1 spring 1)', function () {
  // The overnight save already carries the next morning's date.
  assert.strictEqual(backup.isSeasonEndBySaveDate({ season: 'summer', day: 1, year: 1 }), true);
  assert.strictEqual(backup.isSeasonEndBySaveDate({ season: 'spring', day: 1, year: 2 }), true);
  assert.strictEqual(backup.isSeasonEndBySaveDate({ season: 'spring', day: 1, year: 1 }), false);
  assert.strictEqual(backup.isSeasonEndBySaveDate({ season: 'fall', day: 28, year: 1 }), false);
  assert.strictEqual(backup.isSeasonEndBySaveDate(null), false);
  const c = mk();
  h.fakeSave(c.cfg.paths.savesDir, 'Farm_1');
  return c.bm.create('daily', { saveName: 'Farm_1', gameDate: { season: 'fall', day: 28, year: 1 } }).then(function (r) {
    assert.strictEqual(r.ok, true);
    assert.strictEqual(r.seasonEndId, undefined, 'saved on the morning of day 28: day 27 just ended');
    return c.bm.create('daily', { saveName: 'Farm_1', gameDate: { season: 'winter', day: 1, year: 1 } });
  }).then(function (r) {
    assert.strictEqual(r.ok, true);
    assert.strictEqual(r.seasonEndId, 'season-end/' + r.file);
    return c.bm.create('daily', { saveName: 'Farm_1', gameDate: { season: 'winter', day: 1, year: 1 }, isSeasonEnd: false });
  }).then(function (r) {
    assert.strictEqual(r.ok, true);
    assert.strictEqual(r.seasonEndId, undefined);
  });
});

h.test('no HostGuard: a save written on day 28 is not a season end, one dated day 1 is', function () {
  const root = h.tmpDir();
  const savesDir = path.join(root, 'Saves');
  const dir = h.fakeSave(savesDir, 'Farm_1');
  function info(season, day, year) {
    fs.writeFileSync(path.join(dir, 'SaveGameInfo'), '<Farmer><dayOfMonthForSaveGame>' + day + '</dayOfMonthForSaveGame><seasonForSaveGame>' +
      season + '</seasonForSaveGame><yearForSaveGame>' + year + '</yearForSaveGame></Farmer>');
    fs.writeFileSync(path.join(dir, 'Farm_1'), '<SaveGame>' + season + day + year + '</SaveGame>');
    const t = new Date(Date.now() + Math.floor(Math.random() * 100000));
    fs.utimesSync(path.join(dir, 'Farm_1'), t, t);
  }
  const s = h.makeSup(root, { notifier: h.fakeNotifier(), findGame: function () { return null; }, cfg: function (cfg) { cfg.dailyDedupeMs = 0; } });
  function kinds() { return s.sup.backups.list().map(function (b) { return b.kind + ':' + b.id.replace(/^.*-(\w+?\d+y\d+)(-\d+)?\.tar\.gz$/, '$1'); }).sort(); }
  return s.sup.start().then(function () {
    info(0, 28, 1); // the 27 -> 28 night: saved as spring 28
    return h.waitFor(function () { return s.sup.backups.list().length === 1; }, 5000, 'daily for spring 28');
  }).then(function () {
    return h.sleep(1100);
  }).then(function () {
    info(1, 1, 1); // the 28 -> summer 1 night
    return h.waitFor(function () { return s.sup.backups.list().length === 3; }, 5000, 'daily + season-end for summer 1');
  }).then(function () {
    assert.deepStrictEqual(kinds(), ['daily:spring28y1', 'daily:summer1y1', 'season-end:summer1y1']);
  });
}, 20000);

h.test('leftover .tmp-* backup files: removed when their process is gone or older than an hour', function () {
  const c = mk();
  const daily = path.join(c.cfg.paths.backupDir, 'daily');
  const se = path.join(c.cfg.paths.backupDir, 'season-end');
  util().mkdirp(daily);
  util().mkdirp(se);
  // A pid that does not run: spawn a short process and wait for it to end.
  const dead = childProcess.spawnSync('sh', ['-c', 'echo $$'], { encoding: 'utf8' });
  const deadPid = parseInt(dead.stdout, 10);
  const live = childProcess.spawn('sleep', ['30']);
  h.onCleanup(function () { try { live.kill('SIGKILL'); } catch (e) { /* ignore */ } });
  const files = {
    dead: path.join(daily, '.tmp-' + deadPid + '-abcd-Farm_1-20260101-000000.tar.gz'),
    liveNew: path.join(daily, '.tmp-' + live.pid + '-abcd-Farm_1-20260101-000001.tar.gz'),
    liveOld: path.join(daily, '.tmp-' + live.pid + '-efgh-Farm_1-20260101-000002.tar.gz'),
    own: path.join(se, '.tmp-' + process.pid + '-Farm_1-20260101-000003.tar.gz'),
    oldStyle: path.join(se, '.tmp-Farm_1-20260101-000004.tar.gz'),
    normal: path.join(daily, 'Farm_1-20260101-000005.tar.gz')
  };
  Object.keys(files).forEach(function (k) { fs.writeFileSync(files[k], 'x'); });
  const old = new Date(Date.now() - 2 * 3600 * 1000);
  fs.utimesSync(files.liveOld, old, old);
  // A symlink named like a temp file is left alone.
  fs.symlinkSync(files.normal, path.join(daily, '.tmp-1-link.tar.gz'));
  let removed = c.bm.removeStaleTmpFiles(false);
  assert.ok(!fs.existsSync(files.dead), 'dead pid removed');
  assert.ok(fs.existsSync(files.liveNew), 'running pid, new file kept');
  assert.ok(!fs.existsSync(files.liveOld), 'running pid but older than an hour removed');
  assert.ok(fs.existsSync(files.own), 'own file kept at start');
  assert.ok(!fs.existsSync(files.oldStyle), 'old name without a pid removed');
  assert.ok(fs.existsSync(files.normal), 'finished backup kept');
  assert.ok(fs.lstatSync(path.join(daily, '.tmp-1-link.tar.gz')).isSymbolicLink(), 'symlink kept');
  assert.strictEqual(removed.length, 3, JSON.stringify(removed));
  assert.ok(c.lines.join('\n').indexOf('临时文件') >= 0);
  removed = c.bm.removeStaleTmpFiles(true);
  assert.ok(!fs.existsSync(files.own), 'own file removed on stop');
  assert.ok(fs.existsSync(files.liveNew));
});

h.test('Supervisor start removes leftover backup temp files', function () {
  const root = h.tmpDir();
  h.fakeSave(path.join(root, 'Saves'), 'Farm_1');
  const s = h.makeSup(root, { notifier: h.fakeNotifier(), findGame: function () { return null; } });
  const dir = path.join(s.cfg.paths.backupDir, 'pre-restart');
  util().mkdirp(dir);
  const f = path.join(dir, '.tmp-999999999-zz-Farm_1-20260101-000000.tar.gz');
  fs.writeFileSync(f, 'partial');
  return s.sup.start().then(function () {
    assert.ok(!fs.existsSync(f));
  });
});

h.test('offsite failure: rsync/ssh error output stays out of the notification, masked in the log', function () {
  const root = h.tmpDir();
  const bin = path.join(root, 'bin');
  fs.mkdirSync(bin);
  // Fake rsync that fails like ssh does, naming the host and the remote path.
  fs.writeFileSync(path.join(bin, 'rsync'), '#!/bin/sh\n' +
    'echo "ssh: connect to host nas.example.lan port 22: Connection refused" >&2\n' +
    'echo "rsync: [Receiver] mkdir \\"/srv/stardew-backups/farm\\" failed: No such file or directory" >&2\n' +
    'echo "rsync error: unexplained error (code 255) at io.c(232) [sender=3.2.7] for backupuser@nas.example.lan" >&2\n' +
    'exit 255\n', { mode: 0o755 });
  const savedPath = process.env.PATH;
  process.env.PATH = bin + ':' + savedPath;
  h.onCleanup(function () { process.env.PATH = savedPath; });
  const target = 'backupuser@nas.example.lan:/srv/stardew-backups/';
  const c = mk({ OFFSITE_BACKUP: 'rsync', OFFSITE_RSYNC_TARGET: target });
  ['backupuser@nas.example.lan', 'backupuser', 'nas.example.lan', '/srv/stardew-backups', 'stardew-backups'].forEach(function (p) {
    assert.ok(c.cfg.secrets.indexOf(p) >= 0, p);
  });
  assert.strictEqual(h.quietLogger([], c.cfg.secrets).mask('ssh: Could not resolve hostname nas.example.lan'), 'ssh: Could not resolve hostname ***');
  assert.strictEqual(h.quietLogger([], c.cfg.secrets).mask('mkdir "/srv/stardew-backups/farm" failed'), 'mkdir "***farm" failed');
  return c.bm.offsite(path.join(root, 'x.tar.gz')).then(function (r) {
    process.env.PATH = savedPath;
    assert.strictEqual(r.ok, false);
    const n = c.notifier.sent.filter(function (x) { return x.type === 'offsite_failed'; });
    assert.strictEqual(n.length, 1);
    const reason = n[0].params.reason;
    assert.ok(/^exit 255/.test(reason), reason);
    assert.ok(!/nas|backupuser|stardew-backups|rsync error/.test(reason), reason);
    const text = c.lines.join('\n');
    assert.ok(/exit 255: rsync error/.test(text), text);
    assert.ok(!/nas\.example|backupuser|stardew-backups/.test(text), text);
  });
});

h.test('restore marker older than SUPERVISOR_RESTORE_MAX_AGE is set aside, not applied', function () {
  const c = mk({ SUPERVISOR_RESTORE_MAX_AGE: '1800' });
  const saveDir = h.fakeSave(c.cfg.paths.savesDir, 'Farm_1', '<SaveGame>OLD</SaveGame>');
  return c.bm.create('manual', {}).then(function (r) {
    fs.writeFileSync(path.join(saveDir, 'Farm_1'), '<SaveGame>CURRENT</SaveGame>');
    return c.bm.requestRestore(r.id, 'tester');
  }).then(function (r) {
    assert.strictEqual(r.ok, true);
    // Pretend it was registered 31 minutes ago.
    const m = JSON.parse(fs.readFileSync(c.cfg.paths.restorePendingFile, 'utf8'));
    m.requestedUtc = new Date(Date.now() - 31 * 60 * 1000).toISOString();
    fs.writeFileSync(c.cfg.paths.restorePendingFile, JSON.stringify(m));
    return c.bm.applyPendingRestore({});
  }).then(function (r) {
    assert.strictEqual(r.ok, false);
    assert.strictEqual(r.error, 'marker_expired');
    assert.strictEqual(fs.readFileSync(path.join(saveDir, 'Farm_1'), 'utf8'), '<SaveGame>CURRENT</SaveGame>');
    assert.ok(!fs.existsSync(c.cfg.paths.restorePendingFile));
    assert.ok(fs.existsSync(c.cfg.paths.restorePendingFile.replace(/\.json$/, '.expired.json')));
    const n = c.notifier.sent.filter(function (x) { return x.type === 'backup_failed'; })[0];
    assert.strictEqual(n.params.op, 'restore');
    assert.ok(/作废/.test(n.params.reason), n.params.reason);
    // A marker without a time is refused too.
    fs.writeFileSync(c.cfg.paths.restorePendingFile, JSON.stringify({ id: 'manual/x.tar.gz' }));
    return c.bm.applyPendingRestore({});
  }).then(function (r) {
    assert.strictEqual(r.error, 'marker_invalid');
  });
}, 30000);

h.test('cli.js apply-pending-restore never writes state.json; the running Supervisor takes over restore-result.json', function () {
  const root = h.tmpDir();
  const notifier = h.fakeNotifier();
  const s = h.makeSup(root, { notifier: notifier, findGame: function () { return null; } });
  const saveDir = h.fakeSave(s.cfg.paths.savesDir, 'Farm_1', '<SaveGame>OLD</SaveGame>');
  let id;
  return s.sup.backups.create('manual', {}).then(function (r) {
    id = r.id;
    fs.writeFileSync(path.join(saveDir, 'Farm_1'), '<SaveGame>NEW</SaveGame>');
    return s.sup.backups.requestRestore(id, 'tester');
  }).then(function () {
    // The Supervisor's state.json as it is now; the CLI must leave it alone.
    s.sup.persist.data.restartsByReason.marker = 42;
    s.sup.persist.save();
    const before = fs.readFileSync(s.cfg.paths.persistFile, 'utf8');
    const env = h.envFor(root, { SUPERVISOR_GAME_PROCESS: 'NoSuchGame' + Date.now() });
    return h.runNode([CLI, 'apply-pending-restore'], env, 30000).then(function (r) {
      assert.strictEqual(r.code, 0, r.stdout + r.stderr);
      assert.strictEqual(fs.readFileSync(s.cfg.paths.persistFile, 'utf8'), before);
      assert.ok(!fs.existsSync(s.cfg.paths.restoreLockFile));
      const inbox = JSON.parse(fs.readFileSync(s.cfg.paths.restoreInboxFile, 'utf8'));
      assert.strictEqual(inbox.ok, true);
      assert.ok(/^pre-restore\//.test(inbox.preRestore.id));
      return s.sup.start();
    });
  }).then(function () {
    return h.waitFor(function () { return !fs.existsSync(s.cfg.paths.restoreInboxFile); }, 3000, 'inbox taken over');
  }).then(function () {
    const p = JSON.parse(fs.readFileSync(s.cfg.paths.persistFile, 'utf8'));
    assert.strictEqual(p.restartsByReason.marker, 42);
    assert.strictEqual(p.restores.length, 1);
    assert.strictEqual(p.restores[0].ok, true);
    assert.strictEqual(p.restores[0].id, id);
    assert.strictEqual(p.lastBackup.kind, 'pre-restore');
    assert.deepStrictEqual(notifier.types(), []);
  });
}, 40000);

h.test('a failed restore whose notification could not be sent is notified by the Supervisor on take-over', function () {
  const root = h.tmpDir();
  const notifier = h.fakeNotifier();
  const s = h.makeSup(root, { notifier: notifier, findGame: function () { return null; } });
  require('../lib/util').writeJsonAtomic(s.cfg.paths.restoreInboxFile,
    { ok: false, id: 'daily/x.tar.gz', error: 'tar_extract_failed', reasonText: null, finishedUtc: new Date().toISOString(), notified: false });
  return s.sup.start().then(function () {
    assert.ok(!fs.existsSync(s.cfg.paths.restoreInboxFile));
    assert.deepStrictEqual(notifier.types(), ['backup_failed']);
    assert.strictEqual(notifier.sent[0].params.op, 'restore');
    assert.strictEqual(s.sup.persist.data.restores[0].ok, false);
  });
});

h.test('save-watch fallback backup pauses while a restore marker exists or a restore runs', function () {
  const root = h.tmpDir();
  const s = h.makeSup(root, { notifier: h.fakeNotifier(), findGame: function () { return null; } });
  const saveDir = h.fakeSave(s.cfg.paths.savesDir, 'Farm_1');
  require('../lib/util').writeJsonAtomic(s.cfg.paths.restorePendingFile, { id: 'manual/x.tar.gz', requestedUtc: new Date().toISOString() });
  return s.sup.start().then(function () {
    return h.sleep(300);
  }).then(function () {
    fs.writeFileSync(path.join(saveDir, 'Farm_1'), '<SaveGame>changed</SaveGame>');
    return h.sleep(800);
  }).then(function () {
    assert.strictEqual(s.sup.backups.list().length, 0);
    // Marker gone but the CLI is still working (lock with a live pid): still paused.
    fs.unlinkSync(s.cfg.paths.restorePendingFile);
    require('../lib/util').writeJsonAtomic(s.cfg.paths.restoreLockFile, { pid: process.pid, startedUtc: new Date().toISOString() });
    fs.writeFileSync(path.join(saveDir, 'Farm_1'), '<SaveGame>changed again</SaveGame>');
    return h.sleep(800);
  }).then(function () {
    assert.strictEqual(s.sup.backups.list().length, 0);
    // A stale lock (dead pid) no longer pauses it.
    require('../lib/util').writeJsonAtomic(s.cfg.paths.restoreLockFile, { pid: 999999, startedUtc: new Date().toISOString() });
    assert.strictEqual(backup.restoreLockAlive(s.cfg), false);
    fs.unlinkSync(s.cfg.paths.restoreLockFile);
    fs.writeFileSync(path.join(saveDir, 'Farm_1'), '<SaveGame>changed a third time</SaveGame>');
    return h.waitFor(function () { return s.sup.backups.list().length === 1; }, 5000, 'save-watch backup');
  });
}, 20000);

h.test('interrupted restore swap: the old save folder is renamed back (CLI start and Supervisor start)', function () {
  const c = mk();
  const saves = c.cfg.paths.savesDir;
  h.fakeSave(saves, 'Farm_1', '<SaveGame>KEEP</SaveGame>');
  // State after the first rename: Saves/Farm_1 moved to the old folder, extraction folder left.
  fs.renameSync(path.join(saves, 'Farm_1'), path.join(saves, '.puppy-restore-old-0a1b2c3d-Farm_1'));
  h.fakeSave(path.join(saves, '.puppy-restore-1a2b3c4d'), 'Farm_1', '<SaveGame>HALF</SaveGame>');
  const env = h.envFor(c.root, { SUPERVISOR_GAME_PROCESS: 'NoSuchGame' + Date.now() });
  return h.runNode([CLI, 'apply-pending-restore'], env, 30000).then(function (r) {
    assert.strictEqual(r.code, 0, r.stdout + r.stderr);
    assert.deepStrictEqual(fs.readdirSync(saves), ['Farm_1']);
    assert.strictEqual(fs.readFileSync(path.join(saves, 'Farm_1', 'Farm_1'), 'utf8'), '<SaveGame>KEEP</SaveGame>');
    assert.ok(/放回原处/.test(r.stderr), r.stderr);
    // Old-style name (no save name): the save name is read from the main file inside.
    fs.renameSync(path.join(saves, 'Farm_1'), path.join(saves, '.puppy-restore-old-99887766'));
    const notifier = h.fakeNotifier();
    const s = h.makeSup(c.root, { notifier: notifier, findGame: function () { return null; } });
    return s.sup.start().then(function () {
      assert.deepStrictEqual(fs.readdirSync(saves), ['Farm_1']);
      assert.strictEqual(fs.readFileSync(path.join(saves, 'Farm_1', 'Farm_1'), 'utf8'), '<SaveGame>KEEP</SaveGame>');
      assert.deepStrictEqual(notifier.types(), ['backup_failed']);
      assert.strictEqual(notifier.sent[0].params.op, 'restore_interrupted');
      assert.strictEqual(notifier.sent[0].params.saveName, 'Farm_1');
    });
  });
}, 30000);

h.test('interrupted restore repair: completed swap leftovers, unknown folders, and a running restore', function () {
  const c = mk();
  const saves = c.cfg.paths.savesDir;
  h.fakeSave(saves, 'Farm_1', '<SaveGame>NEW</SaveGame>');
  // The swap finished but removing the old folder did not; no pre-restore backup: kept.
  h.fakeSave(path.join(saves, '.puppy-restore-old-11112222-Farm_1'), 'Farm_1', '<SaveGame>PREV</SaveGame>');
  fs.renameSync(path.join(saves, '.puppy-restore-old-11112222-Farm_1', 'Farm_1'), path.join(saves, '.puppy-restore-old-11112222-Farm_1', 'x'));
  // Folder whose save cannot be told.
  util().mkdirp(path.join(saves, '.puppy-restore-old-33334444'));
  // While a restore runs nothing is touched.
  util().writeJsonAtomic(c.cfg.paths.restoreLockFile, { pid: process.pid, startedUtc: new Date().toISOString() });
  let r = c.bm.repairInterruptedRestore();
  assert.strictEqual(r.skipped, true);
  fs.unlinkSync(c.cfg.paths.restoreLockFile);
  r = c.bm.repairInterruptedRestore();
  assert.deepStrictEqual(r.repaired, []);
  assert.deepStrictEqual(r.left.sort(), ['.puppy-restore-old-11112222-Farm_1', '.puppy-restore-old-33334444']);
  assert.ok(c.notifier.types().indexOf('backup_failed') >= 0);
  // With a pre-restore backup of Farm_1 the leftover old folder is removed.
  return c.bm.create('pre-restore', { saveName: 'Farm_1' }).then(function (b) {
    assert.strictEqual(b.ok, true);
    r = c.bm.repairInterruptedRestore();
    assert.deepStrictEqual(r.removed, ['.puppy-restore-old-11112222-Farm_1']);
    assert.ok(fs.existsSync(path.join(saves, 'Farm_1', 'Farm_1')));
  });
}, 20000);

function util() { return require('../lib/util'); }

h.test('offsite targets and commands are masked in logs and notifications', function () {
  const c = mk({ OFFSITE_BACKUP: 'command', OFFSITE_COMMAND: '/opt/secret-uploader/push-to-bucket-xyz', OFFSITE_RCLONE_REMOTE: 'mys3:private-bucket-abc' });
  assert.ok(c.cfg.secrets.indexOf('/opt/secret-uploader/push-to-bucket-xyz') >= 0);
  assert.ok(c.cfg.secrets.indexOf('mys3:private-bucket-abc') >= 0);
  return c.bm.offsite(path.join(c.root, 'x.tar.gz')).then(function (r) {
    assert.strictEqual(r.ok, false);
    const text = c.lines.join('\n');
    assert.ok(text.indexOf('push-to-bucket-xyz') < 0, text);
    assert.ok(c.lines.length > 0);
    const logger = h.quietLogger([], c.cfg.secrets);
    assert.strictEqual(logger.mask('rclone copy f mys3:private-bucket-abc failed'), 'rclone copy f *** failed');
  });
});

h.test('OFFSITE_RSYNC_TARGET (user@host:path) is masked in logs and notification text', function () {
  const target = 'backupuser@nas.example.lan:/srv/stardew-backups/';
  const c = mk({ OFFSITE_BACKUP: 'rsync', OFFSITE_RSYNC_TARGET: target });
  assert.ok(c.cfg.secrets.indexOf(target) >= 0);
  assert.strictEqual(c.cfg.offsite.rsyncTarget, target);
  const logger = h.quietLogger([], c.cfg.secrets);
  assert.strictEqual(logger.mask('rsync -a f ' + target + ' failed: Permission denied'), 'rsync -a f *** failed: Permission denied');
  // The notifier masks title and message (and its own log line) with the same logger.
  const lines = [];
  const Notifier = require('../lib/notifier').Notifier;
  const n = new Notifier(c.cfg, h.quietLogger(lines, c.cfg.secrets));
  return n.notify('offsite_failed', { mode: 'rsync', reason: 'exit 12: rsync to ' + target + ' failed' }).then(function (r) {
    assert.ok(r.notification);
    assert.ok(JSON.stringify(r.notification).indexOf('nas.example.lan') < 0, JSON.stringify(r.notification));
    assert.ok(r.notification.message.indexOf('***') >= 0, r.notification.message);
    assert.ok(lines.join('\n').indexOf('backupuser') < 0, lines.join('\n'));
  });
});
