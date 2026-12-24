'use strict';
// Game process finder: scans /proc for the SMAPI process run by the current user and reads its
// state and start time. Also sends signals with an identity re-check (pid + start time) so a
// recycled pid is never signalled.
// Copyright (c) 2026 Puppy Stardew Server Contributors. MIT License.

const fs = require('fs');
const path = require('path');

const CLK_TCK = 100; // USER_HZ on every Linux build we care about
const SHELLS = ['sh', 'bash', 'dash', 'ash', 'zsh'];

function readCmdline(procDir, pid) {
  try {
    const raw = fs.readFileSync(path.join(procDir, String(pid), 'cmdline'), 'utf8');
    if (!raw) return [];
    const parts = raw.split('\0');
    if (parts.length && parts[parts.length - 1] === '') parts.pop();
    return parts;
  } catch (e) {
    return null;
  }
}

// Parses /proc/<pid>/stat. The comm field may contain spaces and ')', so split after the last ')'.
function parseStat(text) {
  if (!text) return null;
  const close = text.lastIndexOf(')');
  if (close < 0) return null;
  const rest = text.slice(close + 2).split(' ');
  // rest[0] = state (field 3), rest[1] = ppid (4), starttime is field 22 => rest[19]
  const startTicks = parseInt(rest[19], 10);
  return {
    state: rest[0],
    ppid: parseInt(rest[1], 10),
    startTicks: isFinite(startTicks) ? startTicks : null
  };
}

function readStat(procDir, pid) {
  try {
    return parseStat(fs.readFileSync(path.join(procDir, String(pid), 'stat'), 'utf8'));
  } catch (e) {
    return null;
  }
}

// Real uid of a process from /proc/<pid>/status ("Uid:\treal\teffective\t...").
function readUid(procDir, pid) {
  try {
    const text = fs.readFileSync(path.join(procDir, String(pid), 'status'), 'utf8');
    const m = /^Uid:\s+(\d+)/m.exec(text);
    return m ? parseInt(m[1], 10) : null;
  } catch (e) {
    return null;
  }
}

const btimeCache = {};
function bootTimeMs(procDir) {
  if (btimeCache[procDir] !== undefined) return btimeCache[procDir];
  try {
    const text = fs.readFileSync(path.join(procDir, 'stat'), 'utf8');
    const m = /^btime\s+(\d+)/m.exec(text);
    if (m) {
      btimeCache[procDir] = parseInt(m[1], 10) * 1000;
      return btimeCache[procDir];
    }
  } catch (e) { /* ignore */ }
  return null;
}

function processStartMs(procDir, pid, stat) {
  const st = stat || readStat(procDir, pid);
  const bt = bootTimeMs(procDir);
  if (!st || st.startTicks === null || bt === null) return null;
  return bt + Math.round(st.startTicks * 1000 / CLK_TCK);
}

// 2 = the game itself (apphost, or dotnet/mono running the dll), 1 = a shell running a launcher
// script with that name (only used when nothing better exists), 0 = not the game.
function gameScore(argv, name) {
  if (!argv || !argv.length || !name) return 0;
  const a0 = path.basename(argv[0]);
  if (a0 === name || a0.indexOf(name) === 0) return 2;
  if (argv.length > 1 && /^(dotnet|mono)/.test(a0) && path.basename(argv[1]).indexOf(name) === 0) return 2;
  if (argv.length > 1 && SHELLS.indexOf(a0) >= 0 && path.basename(argv[1]).indexOf(name) === 0) return 1;
  return 0;
}

function matchesGame(argv, name) {
  return gameScore(argv, name) === 2;
}

function pidAlive(pid) {
  if (!pid || typeof pid !== 'number' || pid <= 1) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === 'EPERM';
  }
}

// Returns {pid, alive, isGame, startMs, state, uid} for one pid.
function describe(procDir, pid, name) {
  const out = { pid: pid, alive: false, isGame: false, startMs: null, state: null, uid: null };
  if (!pid || typeof pid !== 'number' || pid < 1 || pid === process.pid) return out;
  const st = readStat(procDir, pid);
  if (!st || st.state === 'Z' || st.state === 'X') return out;
  out.alive = true;
  out.state = st.state;
  out.startMs = processStartMs(procDir, pid, st);
  out.uid = readUid(procDir, pid);
  out.isGame = gameScore(readCmdline(procDir, pid), name) > 0;
  return out;
}

function currentUid() {
  return typeof process.getuid === 'function' ? process.getuid() : null;
}

// All live game candidates owned by `uid` (null = any owner), best first.
function findGameProcesses(procDir, name, uid) {
  let names;
  try { names = fs.readdirSync(procDir); } catch (e) { return []; }
  const out = [];
  for (let i = 0; i < names.length; i++) {
    if (!/^\d+$/.test(names[i])) continue;
    const pid = parseInt(names[i], 10);
    if (pid === process.pid) continue;
    const score = gameScore(readCmdline(procDir, pid), name);
    if (!score) continue;
    const d = describe(procDir, pid, name);
    if (!d.alive) continue;
    if (uid !== null && uid !== undefined && d.uid !== null && d.uid !== uid) continue;
    d.score = score;
    out.push(d);
  }
  // Real game before launcher scripts; then oldest first (the real game, not a short-lived helper).
  out.sort(function (a, b) {
    if (a.score !== b.score) return b.score - a.score;
    return (a.startMs || 0) - (b.startMs || 0);
  });
  return out;
}

// Picks the game process. `hintPid` (from HostGuard's state file) wins when it is alive, owned by
// us and looks like the game. Returns {pid, startMs, state} or null.
function findGame(procDir, name, opts) {
  opts = opts || {};
  const uid = opts.uid === undefined ? currentUid() : opts.uid;
  if (opts.hintPid) {
    const d = describe(procDir, opts.hintPid, name);
    if (d.alive && d.isGame && (uid === null || d.uid === null || d.uid === uid)) {
      return { pid: d.pid, startMs: d.startMs, state: d.state };
    }
  }
  const list = findGameProcesses(procDir, name, uid);
  if (!list.length) return null;
  return { pid: list[0].pid, startMs: list[0].startMs, state: list[0].state };
}

// True when `pid` is still the same process (same start time when known).
function sameProcess(procDir, pid, startMs) {
  const st = readStat(procDir, pid);
  if (!st || st.state === 'Z' || st.state === 'X') return false;
  if (startMs === null || startMs === undefined) return true;
  const now = processStartMs(procDir, pid, st);
  return now === null || Math.abs(now - startMs) < 2000;
}

// Sends `signal` only when pid still is the same process. Returns true when sent.
function signalIfSame(procDir, pid, startMs, signal) {
  if (!pid || pid <= 0 || pid === process.pid) return false;
  if (!sameProcess(procDir, pid, startMs)) return false;
  try {
    process.kill(pid, signal);
    return true;
  } catch (e) {
    return false;
  }
}

// SIGTERM, wait up to graceMs, then SIGKILL and wait up to 5 s more.
// Resolves {result: 'gone'|'term'|'kill'|'failed', pid1: bool}.
function terminate(procDir, pid, startMs, graceMs, pollMs) {
  pollMs = pollMs || 200;
  return new Promise(function (resolve) {
    if (!sameProcess(procDir, pid, startMs)) { resolve({ result: 'gone' }); return; }
    if (pid === 1) { resolve({ result: 'failed', pid1: true }); return; }
    signalIfSame(procDir, pid, startMs, 'SIGTERM');
    // A stopped process only acts on SIGTERM once it runs again.
    signalIfSame(procDir, pid, startMs, 'SIGCONT');
    const started = Date.now();
    let killedAt = null;
    function check() {
      if (!sameProcess(procDir, pid, startMs)) {
        resolve({ result: killedAt === null ? 'term' : 'kill' });
        return;
      }
      const now = Date.now();
      if (killedAt === null && now - started >= graceMs) {
        killedAt = now;
        signalIfSame(procDir, pid, startMs, 'SIGKILL');
      } else if (killedAt !== null && now - killedAt >= 5000) {
        resolve({ result: 'failed' });
        return;
      }
      setTimeout(check, pollMs);
    }
    setTimeout(check, pollMs);
  });
}

// Identity of the current container run: the kernel boot ID plus the start time (clock ticks
// since boot) of PID 1 in this PID namespace. Every container start gets a new PID 1, so the
// value changes with each container run and stays the same while the container runs (a
// Supervisor restart inside the container keeps it). Null when either part cannot be read.
function containerRunId(procDir) {
  let boot = null;
  try {
    boot = fs.readFileSync(path.join(procDir, 'sys', 'kernel', 'random', 'boot_id'), 'utf8').trim().slice(0, 64);
  } catch (e) { boot = null; }
  const st = readStat(procDir, 1);
  if (!boot || !st || st.startTicks === null) return null;
  return boot + '/' + st.startTicks;
}

module.exports = {
  containerRunId: containerRunId,
  readCmdline: readCmdline,
  parseStat: parseStat,
  readStat: readStat,
  readUid: readUid,
  processStartMs: processStartMs,
  gameScore: gameScore,
  matchesGame: matchesGame,
  pidAlive: pidAlive,
  describe: describe,
  findGameProcesses: findGameProcesses,
  findGame: findGame,
  sameProcess: sameProcess,
  signalIfSame: signalIfSame,
  terminate: terminate,
  currentUid: currentUid
};
