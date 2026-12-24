'use strict';
// "Software fingerprint" of a game start: which image, version lock, game, SMAPI, HostGuard,
// rules table and mod set were in use. The Supervisor records it when a co-op load succeeds
// (state.json lastGoodLoad) and when a load fails. The automatic save rollback (spec §8.4) is
// refused when the software changed since the last good load: a save that loaded fine before an
// update and fails after it is much more likely broken by the update than by itself.
// Copyright (c) 2026 Puppy Stardew Server Contributors. MIT License.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

// Compared in this order. A part that is unknown (null) on either side is not compared.
const PARTS = ['imageId', 'versionsEnv', 'game', 'smapi', 'hostguard', 'rules', 'mods'];

const PART_NAMES = {
  imageId: { zh: '镜像', en: 'image' },
  versionsEnv: { zh: '版本锁定文件 versions.env', en: 'version lock file versions.env' },
  game: { zh: '游戏版本', en: 'game version' },
  smapi: { zh: 'SMAPI 版本', en: 'SMAPI version' },
  hostguard: { zh: 'HostGuard 版本', en: 'HostGuard version' },
  rules: { zh: '规则表版本', en: 'rules table version' },
  mods: { zh: '模组组合（Mods 里的模组和版本）', en: 'mod set (mods and their versions in Mods/)' }
};

function sha12(text) {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex').slice(0, 12);
}

function readText(file, maxBytes) {
  try {
    const st = fs.statSync(file);
    if (!st.isFile() || st.size > (maxBytes || 1024 * 1024)) return null;
    return fs.readFileSync(file, 'utf8');
  } catch (e) {
    return null;
  }
}

function shortStr(v) {
  if (v === undefined || v === null) return null;
  if (typeof v !== 'string' && typeof v !== 'number') return null;
  const s = String(v).trim();
  return s ? s.slice(0, 80) : null;
}

// "<folder>|<UniqueID>|<Version>" for one mod folder, or null when it has no manifest.json.
// SMAPI manifests may contain comments and trailing commas, so the two fields are picked out
// with a pattern instead of JSON.parse; when that fails, a hash of the file stands in.
function modLine(dir, name) {
  const text = readText(path.join(dir, 'manifest.json'), 256 * 1024);
  if (text === null) return null;
  const id = /"UniqueID"\s*:\s*"([^"]{0,200})"/i.exec(text);
  const ver = /"Version"\s*:\s*"([^"]{0,100})"/.exec(text);
  if (id && ver) return name + '|' + id[1] + '|' + ver[1];
  return name + '|#' + sha12(text);
}

// Sorted lines for every enabled mod in modsDir: folders with a manifest.json, one level of
// grouping folders allowed (SMAPI looks into sub folders). Folders starting with "." are
// disabled (SMAPI skips them; hostguard-setup.sh disables mods as Mods/.<name>.disabled).
function modLines(modsDir) {
  let names;
  try { names = fs.readdirSync(modsDir); } catch (e) { return null; }
  const out = [];
  names.sort().forEach(function (n) {
    if (n.charAt(0) === '.') return;
    const d = path.join(modsDir, n);
    let st;
    try { st = fs.statSync(d); } catch (e) { return; }
    if (!st.isDirectory()) return;
    const l = modLine(d, n);
    if (l !== null) { out.push(l); return; }
    let subs = [];
    try { subs = fs.readdirSync(d); } catch (e) { subs = []; }
    subs.sort().forEach(function (s) {
      if (s.charAt(0) === '.') return;
      const sd = path.join(d, s);
      try { if (!fs.statSync(sd).isDirectory()) return; } catch (e) { return; }
      const sl = modLine(sd, n + '/' + s);
      if (sl !== null) out.push(sl);
    });
  });
  return out;
}

// hgData: the HostGuard state file contents (or null). Never throws.
function fingerprint(cfg, hgData) {
  const v = hgData && typeof hgData === 'object' && hgData.versions && typeof hgData.versions === 'object' ? hgData.versions : {};
  const fp = { imageId: null, versionsEnv: null, game: null, smapi: null, hostguard: null, rules: null, mods: null, modCount: null };
  try {
    const img = readText(cfg.paths.imageIdFile, 4096);
    if (img !== null && img.trim()) fp.imageId = img.trim().slice(0, 100);
    const ve = readText(cfg.paths.versionsFile, 256 * 1024);
    if (ve !== null) fp.versionsEnv = sha12(ve.replace(/\r/g, ''));
    fp.game = shortStr(v.game);
    fp.smapi = shortStr(v.smapi);
    fp.hostguard = shortStr(v.hostguard);
    fp.rules = shortStr(v.rules);
    const lines = modLines(cfg.paths.modsDir);
    if (lines !== null) {
      fp.mods = sha12(lines.join('\n'));
      fp.modCount = lines.length;
    }
  } catch (e) { /* keep what was found */ }
  return fp;
}

// {changed: [part...], compared: n}. Only parts known on both sides are compared.
function compare(a, b) {
  const changed = [];
  let compared = 0;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return { changed: changed, compared: 0 };
  PARTS.forEach(function (k) {
    const x = a[k] === undefined ? null : a[k];
    const y = b[k] === undefined ? null : b[k];
    if (x === null || y === null) return;
    compared++;
    if (String(x) !== String(y)) changed.push(k);
  });
  return { changed: changed, compared: compared };
}

// Readable list of changed parts, for logs and notifications.
function describe(changed, lang) {
  const l = lang === 'en' ? 'en' : 'zh';
  return (changed || []).map(function (k) { return PART_NAMES[k] ? PART_NAMES[k][l] : String(k); }).join(l === 'en' ? ', ' : '、');
}

module.exports = { PARTS: PARTS, PART_NAMES: PART_NAMES, fingerprint: fingerprint, compare: compare, describe: describe, modLines: modLines };
