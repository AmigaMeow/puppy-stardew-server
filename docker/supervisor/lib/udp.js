'use strict';
// /proc/net/udp(6) parsing: is the game's UDP port bound, and is anything waiting in its rx_queue?
// Copyright (c) 2026 Puppy Stardew Server Contributors. MIT License.

const fs = require('fs');
const path = require('path');

// Returns one entry per socket bound to `port`: {localAddress, port, txQueue, rxQueue, state, inode}.
function parseProcNetUdp(text, port) {
  const out = [];
  const lines = String(text || '').split('\n');
  for (let i = 0; i < lines.length; i++) {
    const f = lines[i].trim().split(/\s+/);
    // sl local_address rem_address st tx_queue:rx_queue tr:tm->when retrnsmt uid timeout inode ...
    if (f.length < 10 || !/^\d+:$/.test(f[0])) continue;
    const local = f[1].split(':');
    if (local.length !== 2) continue;
    const p = parseInt(local[1], 16);
    if (!isFinite(p) || (port !== undefined && p !== port)) continue;
    const q = f[4].split(':');
    const tx = parseInt(q[0], 16);
    const rx = parseInt(q[1], 16);
    out.push({
      localAddress: local[0],
      port: p,
      txQueue: isFinite(tx) ? tx : 0,
      rxQueue: isFinite(rx) ? rx : 0,
      state: f[3],
      inode: f[9]
    });
  }
  return out;
}

function readSockets(procDir, port) {
  let out = [];
  const files = ['udp', 'udp6'];
  for (let i = 0; i < files.length; i++) {
    let text;
    try { text = fs.readFileSync(path.join(procDir || '/proc', 'net', files[i]), 'utf8'); } catch (e) { continue; }
    out = out.concat(parseProcNetUdp(text, port));
  }
  return out;
}

function isListening(procDir, port) {
  return readSockets(procDir, port).length > 0;
}

// Whether a socket is bound to the local UDP `port` and not connected (state 07, which is how an
// unconnected UDP socket shows in /proc/net/udp and udp6). Returns true / false, or null when
// neither table can be read (then nobody can tell).
function listeningState(procDir, port) {
  let readAny = false;
  const files = ['udp', 'udp6'];
  for (let i = 0; i < files.length; i++) {
    let text;
    try { text = fs.readFileSync(path.join(procDir || '/proc', 'net', files[i]), 'utf8'); } catch (e) { continue; }
    readAny = true;
    const s = parseProcNetUdp(text, port);
    for (let j = 0; j < s.length; j++) if (s[j].state === '07') return true;
  }
  return readAny ? false : null;
}

function rxPending(procDir, port) {
  const s = readSockets(procDir, port);
  let total = 0;
  for (let i = 0; i < s.length; i++) total += s[i].rxQueue;
  return total;
}

module.exports = { parseProcNetUdp: parseProcNetUdp, readSockets: readSockets, isListening: isListening, listeningState: listeningState, rxPending: rxPending };
