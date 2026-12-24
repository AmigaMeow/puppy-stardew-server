'use strict';
// Readers for HostGuard's files: state (heartbeat), recent events, fingerprints.
// Copyright (c) 2026 Puppy Stardew Server Contributors. MIT License.

const fs = require('fs');
const path = require('path');

const HG_STATES = ['BOOT', 'TITLE', 'LOADING', 'IDLE_PAUSED', 'ACTIVE', 'WAIT_SLEEP', 'DAY_TRANSITION',
  'IN_MENU', 'IN_EVENT', 'IN_FESTIVAL', 'IN_MINIGAME', 'STUCK', 'RECOVERING', 'SAFE_MODE'];
const PRE_WORLD_STATES = ['BOOT', 'TITLE', 'LOADING'];
// IPC schema versions of run/hostguard-state.json this Supervisor understands (spec §13).
const SUPPORTED_SCHEMA_VERSIONS = [1];

// {ok, version}: version is the file's schemaVersion as found (null when missing).
function schemaStatus(data) {
  const v = data && typeof data === 'object' && data.schemaVersion !== undefined ? data.schemaVersion : null;
  const ok = typeof v === 'number' && isFinite(v) && SUPPORTED_SCHEMA_VERSIONS.indexOf(v) >= 0;
  return { ok: ok, version: v };
}

// Returns null when the file is missing/unparseable, otherwise
// {data, pid, wallMs, mtimeMs, state, onlineCount, saveName, date, testMode}.
function readState(file) {
  let st;
  let text;
  try {
    st = fs.statSync(file);
    text = fs.readFileSync(file, 'utf8');
  } catch (e) {
    return null;
  }
  let data;
  try { data = JSON.parse(text); } catch (e) { return { invalid: true, mtimeMs: st.mtimeMs }; }
  if (!data || typeof data !== 'object') return { invalid: true, mtimeMs: st.mtimeMs };
  let wallMs = Date.parse(data.wallClockUtc);
  if (!isFinite(wallMs)) wallMs = st.mtimeMs;
  const snap = data.snapshot && typeof data.snapshot === 'object' ? data.snapshot : null;
  return {
    data: data,
    pid: typeof data.pid === 'number' ? data.pid : parseInt(data.pid, 10) || null,
    wallMs: wallMs,
    mtimeMs: st.mtimeMs,
    state: typeof data.state === 'string' ? data.state : null,
    onlineCount: typeof data.onlineCount === 'number' ? data.onlineCount : null,
    saveName: snap && typeof snap.saveName === 'string' ? snap.saveName : null,
    date: data.date && typeof data.date === 'object' ? data.date : null,
    // Optional; /api/status passes the whole file through unchanged either way.
    testMode: typeof data.testMode === 'boolean' ? data.testMode : null,
    schema: schemaStatus(data)
  };
}

function gameDayKey(date, saveName) {
  if (!date || date.year === undefined || date.season === undefined || date.day === undefined) {
    return (saveName || '?') + '|unknown';
  }
  return (saveName || '?') + '|' + date.year + '-' + date.season + '-' + date.day;
}

// Reads up to maxLines complete lines from the end of a file, newest last.
function readTailLines(file, maxLines, maxBytes) {
  maxBytes = maxBytes || 4 * 1024 * 1024;
  let fd;
  try { fd = fs.openSync(file, 'r'); } catch (e) { return []; }
  try {
    const size = fs.fstatSync(fd).size;
    let pos = size;
    let buf = '';
    let read = 0;
    const chunk = 64 * 1024;
    while (pos > 0 && read < maxBytes) {
      const len = Math.min(chunk, pos);
      pos -= len;
      const b = Buffer.alloc(len);
      fs.readSync(fd, b, 0, len, pos);
      buf = b.toString('utf8') + buf;
      read += len;
      if (buf.split('\n').length > maxLines + 1) break;
    }
    let lines = buf.split('\n');
    if (pos > 0) lines.shift(); // first line may be partial
    lines = lines.filter(function (l) { return l.trim() !== ''; });
    return lines.slice(Math.max(0, lines.length - maxLines));
  } finally {
    fs.closeSync(fd);
  }
}

// Most recent HostGuard events, newest first, across events.jsonl and events.N.jsonl.
function readRecentEvents(dir, limit) {
  const out = [];
  const files = ['events.jsonl'];
  for (let i = 1; i <= 9; i++) files.push('events.' + i + '.jsonl');
  for (let f = 0; f < files.length && out.length < limit; f++) {
    const lines = readTailLines(path.join(dir, files[f]), limit - out.length);
    for (let i = lines.length - 1; i >= 0; i--) {
      try {
        const ev = JSON.parse(lines[i]);
        if (ev && typeof ev === 'object') out.push(ev);
      } catch (e) { /* skip corrupt line */ }
    }
  }
  return out.slice(0, limit);
}

function readFingerprints(file) {
  try {
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (data && Array.isArray(data.items)) return data.items;
  } catch (e) { /* missing */ }
  return [];
}

function listFingerprints(file, offset, limit) {
  const items = readFingerprints(file).slice();
  items.sort(function (a, b) {
    const ta = Date.parse(a && a.lastSeen) || 0;
    const tb = Date.parse(b && b.lastSeen) || 0;
    return tb - ta;
  });
  return { total: items.length, offset: offset, limit: limit, items: items.slice(offset, offset + limit) };
}

module.exports = {
  HG_STATES: HG_STATES,
  PRE_WORLD_STATES: PRE_WORLD_STATES,
  SUPPORTED_SCHEMA_VERSIONS: SUPPORTED_SCHEMA_VERSIONS,
  schemaStatus: schemaStatus,
  readState: readState,
  gameDayKey: gameDayKey,
  readTailLines: readTailLines,
  readRecentEvents: readRecentEvents,
  readFingerprints: readFingerprints,
  listFingerprints: listFingerprints
};
