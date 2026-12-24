'use strict';
// Save backups for the Supervisor: stability wait, tar.gz via the system `tar`, naming, season-end
// copies, retention, `tar -tzf` verification, offsite upload, low-disk warning, listing, and the
// restore flow (request -> marker file -> applied by `cli.js apply-pending-restore` before the
// next game start).
// Copyright (c) 2026 Puppy Stardew Server Contributors. MIT License.

const fs = require('fs');
const path = require('path');
const util = require('./util');
const runMod = require('./run');
const disk = require('./disk');

const KINDS = ['daily', 'season-end', 'manual', 'pre-restore', 'pre-restart'];
const SEASONS = ['spring', 'summer', 'fall', 'winter'];
const NAME_RE = /^(.+)-(\d{8}-\d{6})(?:-([a-z]+)(\d{1,2})y(\d{1,5}))?(?:-(\d+))?\.tar\.gz$/;

// A save folder name as Stardew writes it: "<farmer name>_<id>". Anything that could escape the
// Saves folder is refused.
function isValidSaveName(name) {
  if (typeof name !== 'string' || !name || name.length > 200) return false;
  if (name === '.' || name === '..' || name.charAt(0) === '.') return false;
  if (/[\/\\\0\n\r]/.test(name)) return false;
  return true;
}

// File-name-safe version of a save name (the web panel accepts [letters digits _ . -]).
function fileSafe(name) {
  let s = String(name).replace(/[^\p{L}\p{N}_.-]/gu, '_').replace(/^[._]+/, '');
  if (!s) s = 'save';
  return s.slice(0, 80);
}

function normSeason(s) {
  if (typeof s === 'number' && s >= 0 && s <= 3) return SEASONS[s];
  if (typeof s !== 'string') return null;
  const v = s.trim().toLowerCase();
  return SEASONS.indexOf(v) >= 0 ? v : null;
}

// {season, day, year} with valid values, or null.
function normGameDate(d) {
  if (!d || typeof d !== 'object') return null;
  const season = normSeason(d.season);
  const day = parseInt(d.day, 10);
  const year = parseInt(d.year, 10);
  if (!season || !(day >= 1 && day <= 28) || !(year >= 1 && year < 100000)) return null;
  return { season: season, day: day, year: year };
}

// Season end judged from a save's own date (used only without HostGuard's isSeasonEnd flag).
// The game saves overnight, after the date has already moved to the next morning: sleeping on
// spring 28 writes a save dated summer 1. So a save dated day 1 closes the previous season,
// except spring 1 of year 1 (a brand-new farm, no season has ended yet).
// 按存档里的日期判断季末（只在没有 HostGuard 的 isSeasonEnd 时用）：过夜存档时日期已经是第二天，
// 所以存档日期是 1 日，就是上一季刚结束；第 1 年春 1 日是新农场，不算。
function isSeasonEndBySaveDate(gameDate) {
  const gd = normGameDate(gameDate);
  if (!gd || gd.day !== 1) return false;
  return !(gd.season === 'spring' && gd.year === 1);
}

function buildFileName(saveName, date, gameDate) {
  let n = fileSafe(saveName) + '-' + util.timestampLocal(date);
  const gd = normGameDate(gameDate);
  if (gd) n += '-' + gd.season + gd.day + 'y' + gd.year;
  return n + '.tar.gz';
}

function parseFileName(file) {
  const m = NAME_RE.exec(file);
  if (!m) return null;
  const ts = util.parseTimestampLocal(m[2]);
  return {
    save: m[1],
    createdMs: ts ? ts.getTime() : null,
    gameDate: m[3] ? normGameDate({ season: m[3], day: m[4], year: m[5] }) : null
  };
}

// Total size and newest mtime of everything under dir (not following symlinks).
function dirSignature(dir) {
  let size = 0;
  let mtime = 0;
  let count = 0;
  function walk(p, depth) {
    if (depth > 8) return;
    let names;
    try { names = fs.readdirSync(p); } catch (e) { return; }
    for (let i = 0; i < names.length; i++) {
      const full = path.join(p, names[i]);
      let st;
      try { st = fs.lstatSync(full); } catch (e) { continue; }
      count++;
      if (st.mtimeMs > mtime) mtime = st.mtimeMs;
      if (st.isDirectory()) walk(full, depth + 1);
      else size += st.size;
    }
  }
  walk(dir, 0);
  return size + ':' + mtime + ':' + count;
}

// Waits until two checks `intervalMs` apart see the same size+mtime. Resolves {stable, waitedMs}.
function waitStable(dir, intervalMs, maxMs) {
  const started = Date.now();
  let prev = dirSignature(dir);
  return new Promise(function (resolve) {
    function step() {
      const cur = dirSignature(dir);
      if (cur === prev) { resolve({ stable: true, waitedMs: Date.now() - started }); return; }
      prev = cur;
      if (Date.now() - started >= maxMs) { resolve({ stable: false, waitedMs: Date.now() - started }); return; }
      setTimeout(step, intervalMs);
    }
    setTimeout(step, intervalMs);
  });
}

// Best-effort game date from Saves/<save>/SaveGameInfo (only used when HostGuard is absent).
// The element names below are what the save XML is believed to contain; if they are not found
// the backup is simply named without a game date.
function readSaveGameInfoDate(saveDir) {
  let text;
  try {
    const fd = fs.openSync(path.join(saveDir, 'SaveGameInfo'), 'r');
    try {
      const b = Buffer.alloc(256 * 1024);
      const n = fs.readSync(fd, b, 0, b.length, 0);
      text = b.slice(0, n).toString('utf8');
    } finally { fs.closeSync(fd); }
  } catch (e) { return null; }
  function tag(name) {
    const m = new RegExp('<' + name + '>([^<]{1,20})</' + name + '>').exec(text);
    return m ? m[1].trim() : null;
  }
  const season = tag('seasonForSaveGame');
  const s = season !== null && /^\d+$/.test(season) ? parseInt(season, 10) : season;
  return normGameDate({ season: s, day: tag('dayOfMonthForSaveGame'), year: tag('yearForSaveGame') });
}

function listSaveDirs(savesDir) {
  let names;
  try { names = fs.readdirSync(savesDir); } catch (e) { return []; }
  const out = [];
  for (let i = 0; i < names.length; i++) {
    if (!isValidSaveName(names[i])) continue;
    const main = path.join(savesDir, names[i], names[i]);
    let st;
    try { st = fs.statSync(main); } catch (e) { continue; }
    if (!st.isFile()) continue;
    out.push({ name: names[i], mainMtimeMs: st.mtimeMs });
  }
  out.sort(function (a, b) { return b.mainMtimeMs - a.mainMtimeMs; });
  return out;
}

// --------------------------------------------------------------------------------------------

function BackupManager(cfg, logger, notifier, persist, opts) {
  opts = opts || {};
  this.cfg = cfg;
  this.logger = logger;
  this.notifier = notifier;
  this.persist = persist;
  this.root = cfg.paths.backupDir;
  this.chain = Promise.resolve();
  this.offsiteChain = Promise.resolve();
  this.currentSave = opts.currentSave || function () { return null; };
  this.onSuccess = opts.onSuccess || function () {};
  this.lastDiskWarnMs = 0;
  this.lastDaily = { key: null, ms: 0 };
  this.running = 0;
}

BackupManager.prototype._t = function (zh, en) { return this.logger.tr(zh, en); };

// Picks the save to back up: explicit name, HostGuard's saveName, else the newest save folder.
BackupManager.prototype.resolveSaveName = function (name) {
  if (name) return name;
  const cur = this.currentSave();
  if (cur && isValidSaveName(cur) && util.isFile(path.join(this.cfg.paths.savesDir, cur, cur))) return cur;
  const list = listSaveDirs(this.cfg.paths.savesDir);
  return list.length ? list[0].name : null;
};

// Queues a backup. kind: daily|manual|pre-restart|pre-restore. Resolves a result object, never rejects.
BackupManager.prototype.create = function (kind, opts) {
  const self = this;
  const p = this.chain.then(function () {
    self.running++;
    return self._create(kind, opts || {}).then(function (r) { self.running--; return r; }, function (err) {
      self.running--;
      return self._fail(kind, (opts && opts.saveName) || null, 'internal: ' + (err && err.message), opts || {});
    });
  });
  this.chain = p.then(function () {}, function () {});
  return p;
};

// Daily backup after HostGuard's `saved` event (or a save change seen on disk without HostGuard).
// Skips a repeat of the same game day within cfg.dailyDedupeMs (duplicate events).
BackupManager.prototype.daily = function (saveName, gameDate, key, isSeasonEnd) {
  const now = Date.now();
  if (key && this.lastDaily.key === key && now - this.lastDaily.ms < this.cfg.dailyDedupeMs) {
    this.logger.info('同一个游戏日的备份刚做过，跳过：' + key, 'Backup for this game day was just made, skipping: ' + key);
    return Promise.resolve({ ok: false, skipped: true, error: 'duplicate' });
  }
  this.lastDaily = { key: key, ms: now };
  return this.create('daily', { saveName: saveName, gameDate: gameDate, isSeasonEnd: isSeasonEnd });
};

BackupManager.prototype._fail = function (kind, saveName, reason, opts) {
  const res = { ok: false, kind: kind, saveName: saveName, error: reason };
  this.logger.error('备份失败（' + kind + '，存档 ' + (saveName || '-') + '）：' + reason,
    'Backup failed (' + kind + ', save ' + (saveName || '-') + '): ' + reason);
  this.persist.data.lastBackup = { ok: false, kind: kind, saveName: saveName, error: reason, ts: new Date().toISOString() };
  this.persist.save();
  if (!opts || !opts.noNotify) this.notifier.notify('backup_failed', { saveName: saveName, kind: kind, reason: reason });
  return res;
};

BackupManager.prototype._tar = function (args, timeoutMs) {
  return runMod.runProcess(this.cfg.tarBin, args, { timeoutMs: timeoutMs || this.cfg.backupTimeoutMs, env: tarEnv() });
};

function tarEnv() {
  const env = {};
  Object.keys(process.env).forEach(function (k) {
    if (k === 'GZIP' || k === 'TAR_OPTIONS') return;
    env[k] = process.env[k];
  });
  env.LC_ALL = 'C.UTF-8';
  return env;
}

// Lists entry names in an archive. Resolves {ok, names, types, error}.
BackupManager.prototype.listArchive = function (file) {
  const self = this;
  return this._tar(['--quoting-style=literal', '-tzf', file], 5 * 60 * 1000).then(function (r) {
    if (r.error === 'not_found') return { ok: false, error: 'tar_not_found' };
    if (r.code !== 0) return { ok: false, error: 'tar_list_failed: ' + runMod.lastLine(r.stderr || r.error) };
    const names = r.stdout.split('\n').filter(function (l) { return l !== ''; });
    return self._tar(['--quoting-style=literal', '-tvzf', file], 5 * 60 * 1000).then(function (v) {
      if (v.code !== 0) return { ok: false, error: 'tar_list_failed: ' + runMod.lastLine(v.stderr || v.error) };
      const types = v.stdout.split('\n').filter(function (l) { return l !== ''; }).map(function (l) { return l.charAt(0); });
      return { ok: true, names: names, types: types };
    });
  });
};

// Checks an archive made by us: every entry is inside <save>/, the main file <save>/<save> is
// there, nothing absolute or "..", only plain files and folders. Resolves {ok, saveName, error}.
BackupManager.prototype.inspectArchive = function (file, expectSave) {
  return this.listArchive(file).then(function (l) {
    if (!l.ok) return l;
    if (!l.names.length) return { ok: false, error: 'archive_empty' };
    if (l.types.length !== l.names.length) return { ok: false, error: 'archive_unusual_names' };
    for (let i = 0; i < l.types.length; i++) {
      if (l.types[i] !== '-' && l.types[i] !== 'd') return { ok: false, error: 'archive_has_links_or_devices' };
    }
    let top = null;
    let hasMain = false;
    for (let i = 0; i < l.names.length; i++) {
      const n = l.names[i].replace(/^\.\//, '');
      if (n.charAt(0) === '/' || /(^|\/)\.\.(\/|$)/.test(n)) return { ok: false, error: 'archive_unsafe_path' };
      const seg = n.split('/')[0];
      if (top === null) top = seg;
      if (seg !== top) return { ok: false, error: 'archive_multiple_folders' };
      if (n === seg + '/' + seg) hasMain = true;
    }
    if (!isValidSaveName(top)) return { ok: false, error: 'archive_bad_save_name' };
    if (expectSave && top !== expectSave) return { ok: false, error: 'archive_wrong_save' };
    if (!hasMain) return { ok: false, error: 'archive_missing_main_file' };
    return { ok: true, saveName: top, entries: l.names.length };
  });
};

BackupManager.prototype._create = function (kind, opts) {
  const self = this;
  const cfg = this.cfg;
  if (KINDS.indexOf(kind) < 0 || kind === 'season-end') return Promise.resolve(this._fail(kind, null, 'bad_kind', opts));
  const saveName = this.resolveSaveName(opts.saveName);
  if (!saveName) return Promise.resolve(this._fail(kind, null, this._t('找不到存档文件夹', 'no save folder found'), opts));
  if (!isValidSaveName(saveName)) return Promise.resolve(this._fail(kind, saveName, 'bad_save_name', opts));
  const saveDir = path.join(cfg.paths.savesDir, saveName);
  if (!util.isFile(path.join(saveDir, saveName))) {
    return Promise.resolve(this._fail(kind, saveName, this._t('存档主文件不存在', 'main save file missing'), opts));
  }
  const gameDate = normGameDate(opts.gameDate);
  const dir = path.join(this.root, kind);
  const now = new Date();
  const baseName = buildFileName(saveName, now, gameDate).replace(/\.tar\.gz$/, '');
  let fileName = baseName + '.tar.gz';
  for (let n = 2; util.exists(path.join(dir, fileName)) && n < 1000; n++) fileName = baseName + '-' + n + '.tar.gz';
  const finalFile = path.join(dir, fileName);
  const tmpFile = path.join(dir, '.tmp-' + process.pid + '-' + util.randomId(4) + '-' + fileName);
  const started = Date.now();
  try { util.mkdirp(dir); } catch (e) { return Promise.resolve(this._fail(kind, saveName, 'mkdir: ' + e.message, opts)); }

  function cleanupTmp() { try { fs.unlinkSync(tmpFile); } catch (e) { /* ignore */ } }

  function attempt(left) {
    return waitStable(saveDir, cfg.backupStableIntervalMs, cfg.backupStableMaxMs).then(function (w) {
      if (!w.stable) {
        self.logger.warn('存档在 ' + Math.round(w.waitedMs / 1000) + ' 秒内一直在变，照常打包并校验',
          'Save kept changing for ' + Math.round(w.waitedMs / 1000) + ' s; archiving anyway and verifying');
      }
      return self._tar(['-czf', tmpFile, '-C', cfg.paths.savesDir, '--', saveName]);
    }).then(function (r) {
      if (r.error === 'not_found') return { ok: false, error: self._t('找不到 tar 命令', 'tar command not found') };
      if (r.timedOut) return { ok: false, error: 'tar_timeout' };
      // GNU tar exits 1 when a file changed while it was read: wait and try once more.
      if (r.code === 1 && left > 0) { cleanupTmp(); return attempt(left - 1); }
      if (r.code !== 0) return { ok: false, error: 'tar_failed(' + r.code + '): ' + runMod.lastLine(r.stderr || r.error) };
      return { ok: true };
    });
  }

  return attempt(1).then(function (r) {
    if (!r.ok) { cleanupTmp(); return self._fail(kind, saveName, r.error, opts); }
    return self.inspectArchive(tmpFile, saveName).then(function (v) {
      if (!v.ok) { cleanupTmp(); return self._fail(kind, saveName, self._t('校验失败：', 'verification failed: ') + v.error, opts); }
      try {
        fs.chmodSync(tmpFile, 0o644);
        fs.renameSync(tmpFile, finalFile);
      } catch (e) { cleanupTmp(); return self._fail(kind, saveName, 'rename: ' + e.message, opts); }
      const size = fs.statSync(finalFile).size;
      const result = {
        ok: true, kind: kind, id: kind + '/' + fileName, file: fileName, path: finalFile, size: size,
        saveName: saveName, gameDate: gameDate, createdUtc: now.toISOString(), seconds: (Date.now() - started) / 1000
      };
      // Season end: also keep a copy in season-end/. When the caller passes isSeasonEnd (HostGuard's
      // `saved` event: "the day that just ended was day 28") only that flag counts; the saved date is
      // already the next morning, so day === 28 in it would be wrong. Without a flag the save's own
      // date decides: day 1 (but not spring 1 of year 1) means the previous season just ended.
      const seasonEnd = kind === 'daily' && (typeof opts.isSeasonEnd === 'boolean'
        ? opts.isSeasonEnd : isSeasonEndBySaveDate(gameDate));
      if (seasonEnd) {
        const seDir = path.join(self.root, 'season-end');
        try {
          util.mkdirp(seDir);
          const seTmp = path.join(seDir, '.tmp-' + process.pid + '-' + fileName);
          fs.copyFileSync(finalFile, seTmp);
          if (fs.statSync(seTmp).size !== size) throw new Error('size mismatch');
          fs.renameSync(seTmp, path.join(seDir, fileName));
          result.seasonEndId = 'season-end/' + fileName;
        } catch (e) {
          self.logger.error('复制季末备份失败：' + e.message, 'Copying the season-end backup failed: ' + e.message);
          self.notifier.notify('backup_failed', { saveName: saveName, kind: 'season-end', reason: e.message });
        }
      }
      self.prune();
      self.logger.info('备份完成：' + result.id + '（' + Math.round(size / 1024) + ' KB，' + result.seconds.toFixed(1) + ' 秒）',
        'Backup done: ' + result.id + ' (' + Math.round(size / 1024) + ' KB, ' + result.seconds.toFixed(1) + ' s)');
      self.persist.data.lastBackup = { ok: true, id: result.id, kind: kind, saveName: saveName, size: size, ts: result.createdUtc, gameDate: gameDate };
      self.persist.data.lastSuccessfulBackupUtc = result.createdUtc;
      self.persist.save();
      try { self.onSuccess(result); } catch (e) { /* ignore */ }
      if (!opts.noOffsite) self.offsite(finalFile);
      self.checkDisk();
      return result;
    });
  });
};

// Retention: daily keeps BACKUP_DAILY_KEEP per save; season-end forever (or like daily when
// BACKUP_KEEP_SEASON_END=false); pre-restart / pre-restore keep cfg.backupOtherKeep per save;
// manual backups are never deleted automatically. Only files with our naming are touched.
BackupManager.prototype.prune = function () {
  const cfg = this.cfg;
  const limits = { daily: cfg.backupDailyKeep, 'pre-restart': cfg.backupOtherKeep, 'pre-restore': cfg.backupOtherKeep };
  if (!cfg.backupKeepSeasonEnd) limits['season-end'] = cfg.backupDailyKeep;
  const self = this;
  Object.keys(limits).forEach(function (kind) {
    const dir = path.join(self.root, kind);
    let names;
    try { names = fs.readdirSync(dir); } catch (e) { return; }
    const groups = {};
    names.forEach(function (f) {
      if (f.charAt(0) === '.') return;
      const p = parseFileName(f);
      if (!p) return;
      let mtime = 0;
      try { mtime = fs.statSync(path.join(dir, f)).mtimeMs; } catch (e) { return; }
      (groups[p.save] = groups[p.save] || []).push({ f: f, t: p.createdMs || mtime, m: mtime });
    });
    Object.keys(groups).forEach(function (save) {
      const list = groups[save].sort(function (a, b) { return (b.t - a.t) || (b.m - a.m) || (a.f < b.f ? 1 : -1); });
      list.slice(limits[kind]).forEach(function (x) {
        try {
          fs.unlinkSync(path.join(dir, x.f));
          self.logger.info('按保留规则删除旧备份：' + kind + '/' + x.f, 'Removed old backup (retention): ' + kind + '/' + x.f);
        } catch (e) { /* ignore */ }
      });
    });
  });
};

BackupManager.prototype.list = function () {
  const out = [];
  const self = this;
  KINDS.forEach(function (kind) {
    const dir = path.join(self.root, kind);
    let names;
    try { names = fs.readdirSync(dir); } catch (e) { return; }
    names.forEach(function (f) {
      if (f.charAt(0) === '.' || !/\.tar\.gz$/.test(f)) return;
      let st;
      try { st = fs.statSync(path.join(dir, f)); } catch (e) { return; }
      if (!st.isFile()) return;
      const p = parseFileName(f);
      out.push({
        id: kind + '/' + f,
        kind: kind,
        file: f,
        size: st.size,
        createdUtc: new Date(p && p.createdMs ? p.createdMs : st.mtimeMs).toISOString(),
        gameDate: p ? p.gameDate : null,
        save: p ? p.save : null
      });
    });
  });
  out.sort(function (a, b) { return a.createdUtc < b.createdUtc ? 1 : (a.createdUtc > b.createdUtc ? -1 : 0); });
  return out;
};

// Maps an API id ("daily/<file>.tar.gz") to a full path, or null when invalid / missing.
BackupManager.prototype.resolveId = function (id) {
  if (typeof id !== 'string' || id.length > 400 || /[\\\0\n\r]/.test(id)) return null;
  const parts = id.split('/');
  if (parts.length !== 2 || KINDS.indexOf(parts[0]) < 0) return null;
  const f = parts[1];
  if (!f || f.charAt(0) === '.' || !/\.tar\.gz$/.test(f) || f === '..') return null;
  const full = path.join(this.root, parts[0], f);
  if (!util.isInside(this.root, full)) return null;
  return util.isFile(full) ? full : null;
};

// ---- leftover temp files ------------------------------------------------------------------

const TMP_MAX_AGE_MS = 3600 * 1000;

function pidAlive(pid) {
  if (!(pid > 0)) return false;
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
}

// Removes ".tmp-*" files that a backup cut off by a stop or crash left in the backup folders
// (listing and retention skip hidden files, so nothing else would ever remove them).
// A file ".tmp-<pid>-..." (or a ".tmp-*" file with no pid, as older versions named the
// season-end copy) is removed when that process no longer runs or the file is older than one
// hour. ownToo: also remove this process's own files (used on stop).
// Only plain files are removed; symlinks and folders are left alone. Returns the removed names.
BackupManager.prototype.removeStaleTmpFiles = function (ownToo, nowMs) {
  const self = this;
  const now = typeof nowMs === 'number' ? nowMs : Date.now();
  const removed = [];
  KINDS.forEach(function (kind) {
    const dir = path.join(self.root, kind);
    let names;
    try { names = fs.readdirSync(dir); } catch (e) { return; }
    names.forEach(function (f) {
      if (f.indexOf('.tmp-') !== 0) return;
      const full = path.join(dir, f);
      let st;
      try { st = fs.lstatSync(full); } catch (e) { return; }
      if (!st.isFile()) return;
      const m = /^\.tmp-(\d+)-/.exec(f);
      const pid = m ? parseInt(m[1], 10) : 0;
      let stale;
      if (pid === process.pid) stale = !!ownToo;
      else stale = now - st.mtimeMs > TMP_MAX_AGE_MS || !pidAlive(pid);
      if (!stale) return;
      try {
        fs.unlinkSync(full);
        removed.push(kind + '/' + f);
      } catch (e) { /* ignore */ }
    });
  });
  if (removed.length) {
    self.logger.info('删除了中断的备份留下的临时文件：' + removed.join(', '),
      'Removed temp files left by an interrupted backup: ' + removed.join(', '));
  }
  return removed;
};

// ---- offsite ------------------------------------------------------------------------------

BackupManager.prototype.offsite = function (file) {
  const self = this;
  const o = this.cfg.offsite;
  if (o.mode === 'none') return Promise.resolve({ ok: true, skipped: true });
  const p = this.offsiteChain.then(function () { return self._offsite(file); });
  this.offsiteChain = p.then(function () {}, function () {});
  return p;
};

// reason goes into the log and the notification; detail (the tool's own error output, which can
// name hosts and paths) only into the local log, masked. 工具自己的错误输出只写本地日志（已打码），不发通知。
BackupManager.prototype._offsiteFail = function (reason, detail) {
  const mode = this.cfg.offsite.mode;
  const msg = this.logger.mask(reason);
  const full = detail ? msg + ': ' + this.logger.mask(detail) : msg;
  this.logger.warn('异地备份失败（' + mode + '）：' + full + '。本地备份不受影响。',
    'Offsite backup failed (' + mode + '): ' + full + '. The local backup is fine.');
  this.notifier.notify('offsite_failed', {
    mode: mode,
    reason: detail ? msg + this._t('（详情见 Supervisor 日志）', ' (details in the Supervisor log)') : msg
  });
  return { ok: false, error: full };
};

BackupManager.prototype._offsite = function (file) {
  const o = this.cfg.offsite;
  const self = this;
  let cmd;
  let args;
  if (o.mode === 'rclone') {
    if (!o.rcloneRemote || o.rcloneRemote.charAt(0) === '-') return Promise.resolve(this._offsiteFail(this._t('没有设置 OFFSITE_RCLONE_REMOTE', 'OFFSITE_RCLONE_REMOTE is not set')));
    cmd = util.which('rclone');
    if (!cmd) return Promise.resolve(this._offsiteFail(this._t('镜像里没有 rclone，请自己安装并配置', 'rclone is not installed in the image; install and configure it yourself')));
    args = ['copy', file, o.rcloneRemote];
  } else if (o.mode === 'rsync') {
    if (!o.rsyncTarget || o.rsyncTarget.charAt(0) === '-') return Promise.resolve(this._offsiteFail(this._t('没有设置 OFFSITE_RSYNC_TARGET', 'OFFSITE_RSYNC_TARGET is not set')));
    cmd = util.which('rsync');
    if (!cmd) return Promise.resolve(this._offsiteFail(this._t('找不到 rsync 命令', 'rsync command not found')));
    args = ['-a', '--timeout=600', file, o.rsyncTarget];
  } else if (o.mode === 'command') {
    if (!o.command) return Promise.resolve(this._offsiteFail(this._t('没有设置 OFFSITE_COMMAND', 'OFFSITE_COMMAND is not set')));
    cmd = util.which(o.command);
    if (!cmd) return Promise.resolve(this._offsiteFail(this._t('OFFSITE_COMMAND 指向的程序不存在或不能执行', 'OFFSITE_COMMAND is missing or not executable')));
    args = [file];
  } else {
    return Promise.resolve({ ok: true, skipped: true });
  }
  return runMod.runProcess(cmd, args, { timeoutMs: o.timeoutSec * 1000 }).then(function (r) {
    if (r.timedOut) return self._offsiteFail('timeout');
    if (r.error) return self._offsiteFail(r.error);
    if (r.code !== 0) return self._offsiteFail('exit ' + r.code, runMod.lastLine(r.stderr || r.stdout));
    self.logger.info('异地备份完成（' + o.mode + '）：' + path.basename(file), 'Offsite backup done (' + o.mode + '): ' + path.basename(file));
    return { ok: true };
  });
};

// ---- disk ---------------------------------------------------------------------------------

// Sends disk_low at most once an hour while free space stays under DISK_LOW_MB.
BackupManager.prototype.checkDisk = function () {
  const self = this;
  const limit = this.cfg.diskLowMb;
  if (!limit) return Promise.resolve(null);
  let dir = this.root;
  while (!util.isDir(dir) && path.dirname(dir) !== dir) dir = path.dirname(dir);
  return disk.freeSpace(dir).then(function (d) {
    if (!d) return null;
    const freeMb = Math.floor(d.availKb / 1024);
    if (freeMb < limit) {
      if (Date.now() - self.lastDiskWarnMs >= 3600 * 1000) {
        self.lastDiskWarnMs = Date.now();
        self.notifier.notify('disk_low', { freeMb: freeMb, thresholdMb: limit });
      }
    } else {
      self.lastDiskWarnMs = 0;
    }
    return { freeMb: freeMb, low: freeMb < limit };
  });
};

// ---- restore ------------------------------------------------------------------------------

// Validates the backup and writes logs/supervisor/restore-pending.json. Resolves {ok, pending, error}.
BackupManager.prototype.requestRestore = function (id, actor) {
  const self = this;
  const file = this.resolveId(id);
  if (!file) return Promise.resolve({ ok: false, status: 404, error: 'backup_not_found' });
  return this.inspectArchive(file).then(function (v) {
    if (!v.ok) return { ok: false, status: 422, error: v.error };
    const pending = {
      id: id,
      saveName: v.saveName,
      requestedUtc: new Date().toISOString(),
      actor: actor || 'api'
    };
    try {
      util.writeJsonAtomic(self.cfg.paths.restorePendingFile, pending, 0o600);
    } catch (e) {
      return { ok: false, status: 500, error: 'write_failed: ' + e.message };
    }
    self.logger.warn('已登记恢复备份 ' + id + '（存档 ' + v.saveName + '），下次启动游戏前执行',
      'Restore of ' + id + ' (save ' + v.saveName + ') registered; it runs before the next game start');
    return { ok: true, pending: pending };
  });
};

// ---- restore lock and repair of an interrupted restore --------------------------------------

const RESTORE_TMP_RE = /^\.puppy-restore-([0-9a-f]{8})$/;
// New names carry the save name: .puppy-restore-old-<8 hex>-<save>. Older ones end after the hex.
const RESTORE_OLD_RE = /^\.puppy-restore-old-([0-9a-f]{8})(?:-(.+))?$/;
const RESTORE_LOCK_STALE_MS = 60 * 60 * 1000;

// True while `cli.js apply-pending-restore` is working (lock file with a live pid, not older than
// an hour; after a container restart a pid in an old lock may belong to another process).
function restoreLockAlive(cfg, nowMs) {
  const l = util.readJsonSafe(cfg.paths.restoreLockFile, null);
  if (!l || typeof l !== 'object' || typeof l.pid !== 'number') return false;
  const started = Date.parse(l.startedUtc);
  if (!isFinite(started) || (nowMs || Date.now()) - started > RESTORE_LOCK_STALE_MS) return false;
  if (l.pid === process.pid) return true;
  try { process.kill(l.pid, 0); return true; } catch (e) { return !!(e && e.code === 'EPERM'); }
}

// Busy with a restore: a marker waits to be applied, or the CLI is applying one right now.
function restoreBusy(cfg) {
  return util.exists(cfg.paths.restorePendingFile) || restoreLockAlive(cfg);
}

// Save name of an old-style ".puppy-restore-old-<hex>" folder: the one main file in it
// ("<farmer>_<id>"), or null when that is not clear.
function guessSaveName(dir) {
  let names;
  try { names = fs.readdirSync(dir); } catch (e) { return null; }
  const c = names.filter(function (n) {
    return isValidSaveName(n) && n !== 'SaveGameInfo' && !/_old$/.test(n) && /_\d+$/.test(n) && util.isFile(path.join(dir, n));
  });
  return c.length === 1 ? c[0] : null;
}

function hasPreRestoreBackup(root, saveName) {
  let names;
  try { names = fs.readdirSync(path.join(root, 'pre-restore')); } catch (e) { return false; }
  const safe = fileSafe(saveName);
  return names.some(function (f) { const p = parseFileName(f); return !!p && p.save === safe; });
}

// Looks for folders an interrupted restore left in Saves/ (the restore swap is two renames; a
// timeout or SIGKILL between them leaves the save folder missing). An old save folder whose save
// folder is missing is renamed back; an old folder next to a complete save is removed when a
// pre-restore backup of that save exists; extraction folders are removed. Skipped while a restore
// runs. Returns {skipped, repaired:[save], removed:[folder], left:[folder]}.
function repairInterruptedRestore(cfg, logger, notifier) {
  const out = { skipped: false, repaired: [], removed: [], left: [] };
  if (restoreLockAlive(cfg)) { out.skipped = true; return out; }
  const savesDir = cfg.paths.savesDir;
  const root = cfg.paths.backupDir;
  let names;
  try { names = fs.readdirSync(savesDir); } catch (e) { return out; }
  function t(zh, en) { return logger.tr(zh, en); }
  names.forEach(function (n) {
    const m = RESTORE_OLD_RE.exec(n);
    if (!m) return;
    const full = path.join(savesDir, n);
    if (!util.isDir(full)) return;
    const save = m[2] && isValidSaveName(m[2]) ? m[2] : guessSaveName(full);
    if (!save) {
      out.left.push(n);
      logger.error('发现中断的恢复留下的文件夹 ' + n + '，但看不出它属于哪个存档，没有动它，请手动检查',
        'Found folder ' + n + ' left by an interrupted restore, but cannot tell which save it belongs to; left as is, please check by hand');
      notifier.notify('backup_failed', { op: 'restore_interrupted', saveName: '?', note: t('请手动检查存档目录里的 ' + n + '。', 'Please check ' + n + ' in the Saves folder by hand.') });
      return;
    }
    const target = path.join(savesDir, save);
    if (!util.exists(target)) {
      try {
        fs.renameSync(full, target);
      } catch (e) {
        out.left.push(n);
        logger.error('把 ' + n + ' 改回存档 ' + save + ' 失败：' + e.message, 'Renaming ' + n + ' back to save ' + save + ' failed: ' + e.message);
        return;
      }
      out.repaired.push(save);
      logger.warn('上次恢复备份被中断，存档文件夹 ' + save + ' 不见了：已经把原来的文件夹放回原处',
        'A restore was interrupted and save folder ' + save + ' was missing: the previous folder was put back');
      notifier.notify('backup_failed', { op: 'restore_interrupted', saveName: save });
      return;
    }
    if (hasPreRestoreBackup(root, save)) {
      try {
        util.rmrf(full);
        out.removed.push(n);
        logger.info('删除了上次恢复留下的旧存档文件夹 ' + n + '（恢复前已备份到 pre-restore/）',
          'Removed ' + n + ' left by an earlier restore (it was backed up to pre-restore/ first)');
      } catch (e) {
        out.left.push(n);
      }
    } else {
      out.left.push(n);
      logger.warn('存档目录里有上次恢复留下的 ' + n + '，没有找到对应的 pre-restore 备份，没有删除，请手动检查',
        'Saves folder holds ' + n + ' from an earlier restore and no matching pre-restore backup was found; not removed, please check');
    }
  });
  names.forEach(function (n) {
    if (!RESTORE_TMP_RE.test(n)) return;
    const full = path.join(savesDir, n);
    // Only an extracted copy of a backup archive; the archive itself is still there.
    try { util.rmrf(full); out.removed.push(n); } catch (e) { out.left.push(n); }
  });
  if (out.removed.length || out.repaired.length) {
    logger.info('清理恢复留下的文件夹：放回 ' + out.repaired.length + ' 个，删除 ' + out.removed.length + ' 个',
      'Cleaned up after restores: ' + out.repaired.length + ' put back, ' + out.removed.length + ' removed');
  }
  return out;
}

BackupManager.prototype.repairInterruptedRestore = function () {
  return repairInterruptedRestore(this.cfg, this.logger, this.notifier);
};

// Runs from cli.js while the game is stopped: pre-restore backup, extract, swap, remove marker.
// Never writes state.json (the Supervisor may be running and saving it at the same time): the
// result goes to restore-last.json (shown on the panel) and restore-result.json, which the running
// Supervisor takes over into its state. A marker older than SUPERVISOR_RESTORE_MAX_AGE is set aside
// as restore-pending.expired.json instead of being applied.
// Resolves {ok, nothing, error, ...}.
BackupManager.prototype.applyPendingRestore = function (opts) {
  opts = opts || {};
  const self = this;
  const cfg = this.cfg;
  const markerFile = cfg.paths.restorePendingFile;
  if (!util.exists(markerFile)) return Promise.resolve({ ok: true, nothing: true });
  const pending = util.readJsonSafe(markerFile, null);
  const nowMs = opts.nowMs || Date.now();
  let locked = false;

  function finish(res) {
    res.finishedUtc = new Date().toISOString();
    res.id = pending && typeof pending.id === 'string' ? pending.id : null;
    try { util.writeJsonAtomic(cfg.paths.restoreResultFile, res, 0o644); } catch (e) { /* ignore */ }
    // A failed restore must not loop on every game start: park the marker.
    try {
      if (res.ok) fs.unlinkSync(markerFile);
      else fs.renameSync(markerFile, markerFile.replace(/\.json$/, '') + (res.error === 'marker_expired' ? '.expired.json' : '.failed.json'));
    } catch (e) { /* ignore */ }
    if (locked) { try { fs.unlinkSync(cfg.paths.restoreLockFile); } catch (e) { /* ignore */ } }
    let notified = Promise.resolve(true);
    if (res.ok) {
      self.logger.info('恢复完成：' + res.id + ' → 存档 ' + res.saveName, 'Restore done: ' + res.id + ' -> save ' + res.saveName);
    } else {
      self.logger.error('恢复失败：' + (res.reasonText || res.error) + '（当前存档保持原样）', 'Restore failed: ' + (res.reasonText || res.error) + ' (current save left unchanged)');
      notified = Promise.resolve(self.notifier.notify('backup_failed', { op: 'restore', id: res.id, reason: res.reasonText || res.error })).then(function (n) {
        // Nothing configured, or at least one channel took it: the Supervisor need not send it again.
        return !n || n.sent || !(n.results && n.results.length);
      }, function () { return false; });
    }
    return notified.then(function (wasNotified) {
      const inbox = { ok: !!res.ok, id: res.id, saveName: res.saveName || null, error: res.error || null, reasonText: res.reasonText || null,
        finishedUtc: res.finishedUtc, preRestore: res.preRestore || null, notified: wasNotified };
      try { util.writeJsonAtomic(cfg.paths.restoreInboxFile, inbox, 0o644); } catch (e) { /* ignore */ }
      return res;
    });
  }

  if (!pending || typeof pending.id !== 'string') return finish({ ok: false, error: 'marker_invalid' });
  if (opts.gameRunning) return Promise.resolve({ ok: false, error: 'game_running', keptMarker: true });
  const reqMs = Date.parse(pending.requestedUtc);
  if (!isFinite(reqMs)) return finish({ ok: false, error: 'marker_invalid' });
  const ageMs = nowMs - reqMs;
  // Also refuse a marker dated far in the future (clock trouble): it could otherwise never expire.
  if (ageMs > cfg.restoreMaxAgeSec * 1000 || ageMs < -10 * 60 * 1000) {
    const mins = Math.round(cfg.restoreMaxAgeSec / 60);
    return finish({ ok: false, error: 'marker_expired', requestedUtc: pending.requestedUtc,
      reasonText: self._t('恢复请求登记于 ' + pending.requestedUtc + '，超过 ' + mins + ' 分钟没有执行，已作废。需要的话请重新发起恢复',
        'the restore was requested at ' + pending.requestedUtc + ' and not applied within ' + mins + ' min, so it was dropped. Request it again if still needed') });
  }
  const file = this.resolveId(pending.id);
  if (!file) return finish({ ok: false, error: 'backup_not_found' });
  try {
    util.writeJsonAtomic(cfg.paths.restoreLockFile, { pid: process.pid, startedUtc: new Date().toISOString(), id: pending.id }, 0o644);
    locked = true;
  } catch (e) { /* the restore still runs; only the pause of the save-watch backup is lost */ }

  return this.inspectArchive(file).then(function (v) {
    if (!v.ok) return finish({ ok: false, error: v.error });
    const saveName = v.saveName;
    const savesDir = cfg.paths.savesDir;
    const target = path.join(savesDir, saveName);
    const step1 = util.isDir(target)
      ? self.create('pre-restore', { saveName: saveName, noNotify: true, noOffsite: true })
      : Promise.resolve({ ok: true, none: true });
    return step1.then(function (pre) {
      if (!pre.ok) return finish({ ok: false, error: 'pre_restore_backup_failed: ' + pre.error, saveName: saveName });
      const preInfo = pre.none ? null : { id: pre.id, kind: pre.kind, saveName: pre.saveName, size: pre.size, createdUtc: pre.createdUtc };
      try { util.mkdirp(savesDir); } catch (e) { return finish({ ok: false, error: 'mkdir: ' + e.message, preRestore: preInfo }); }
      // Extract next to the real folder (same filesystem, so the swap is a rename).
      const tmp = path.join(savesDir, '.puppy-restore-' + util.randomId(4));
      try { fs.mkdirSync(tmp, { mode: 0o700 }); } catch (e) { return finish({ ok: false, error: 'mkdir: ' + e.message, preRestore: preInfo }); }
      return self._tar(['-xzf', file, '-C', tmp, '--no-same-owner']).then(function (r) {
        let res;
        try {
          if (r.code !== 0) throw new Error('tar_extract_failed: ' + runMod.lastLine(r.stderr || r.error));
          const extracted = path.join(tmp, saveName);
          if (!util.isFile(path.join(extracted, saveName))) throw new Error('extracted_main_file_missing');
          // The save name is part of the name so an interrupted swap can be undone later
          // (repairInterruptedRestore).
          const old = path.join(savesDir, '.puppy-restore-old-' + util.randomId(4) + '-' + saveName);
          const hadOld = util.exists(target);
          if (hadOld) fs.renameSync(target, old);
          try {
            fs.renameSync(extracted, target);
          } catch (e) {
            if (hadOld) { try { fs.renameSync(old, target); } catch (e2) { /* left in old; repaired on the next start */ } }
            throw e;
          }
          if (hadOld) { try { util.rmrf(old); } catch (e) { /* ignore */ } }
          res = { ok: true, saveName: saveName, preRestoreBackup: pre.id || null, preRestore: preInfo };
        } catch (e) {
          res = { ok: false, error: e.message, saveName: saveName, preRestoreBackup: pre.id || null, preRestore: preInfo };
        } finally {
          try { util.rmrf(tmp); } catch (e) { /* ignore */ }
        }
        return finish(res);
      });
    });
  }).then(null, function (err) {
    return finish({ ok: false, error: 'internal: ' + (err && err.message) });
  });
};

module.exports = {
  BackupManager: BackupManager,
  KINDS: KINDS,
  tarEnv: tarEnv,
  isValidSaveName: isValidSaveName,
  fileSafe: fileSafe,
  normGameDate: normGameDate,
  isSeasonEndBySaveDate: isSeasonEndBySaveDate,
  buildFileName: buildFileName,
  parseFileName: parseFileName,
  dirSignature: dirSignature,
  waitStable: waitStable,
  readSaveGameInfoDate: readSaveGameInfoDate,
  listSaveDirs: listSaveDirs,
  restoreLockAlive: restoreLockAlive,
  restoreBusy: restoreBusy,
  repairInterruptedRestore: repairInterruptedRestore,
  guessSaveName: guessSaveName
};
