'use strict';
// Tails HostGuard's events.jsonl. Starts at the end of the file (old events are never replayed),
// follows rename-style rotation (drains the old file first) and copy-truncate (restarts at 0).
// Copyright (c) 2026 Puppy Stardew Server Contributors. MIT License.

const fs = require('fs');

const MAX_LINE = 1024 * 1024;
const CHUNK = 256 * 1024;

function EventTailer(file, onEvent, opts) {
  this.file = file;
  this.onEvent = onEvent;
  this.logger = (opts && opts.logger) || null;
  this.fd = null;
  this.ino = null;
  this.offset = 0;
  this.buf = '';
  this.started = false;
  this.dropping = false;
}

EventTailer.prototype.start = function () {
  this.started = true;
  try {
    this.fd = fs.openSync(this.file, 'r');
    const fst = fs.fstatSync(this.fd);
    this.ino = fst.ino;
    this.offset = fst.size; // skip everything written before we started
  } catch (e) {
    this._close(); // missing now: a file that appears later is read from its start
  }
};

EventTailer.prototype._close = function () {
  if (this.fd !== null) { try { fs.closeSync(this.fd); } catch (e) { /* ignore */ } }
  this.fd = null;
  this.ino = null;
  this.offset = 0;
  this.buf = '';
  this.dropping = false;
};

EventTailer.prototype._drain = function () {
  if (this.fd === null) return;
  let size;
  try { size = fs.fstatSync(this.fd).size; } catch (e) { return; }
  if (size < this.offset) { // truncated in place
    this.offset = 0;
    this.buf = '';
    this.dropping = false;
  }
  let guard = 0;
  while (this.offset < size && guard < 1000) {
    guard++;
    const len = Math.min(CHUNK, size - this.offset);
    const b = Buffer.alloc(len);
    let n;
    try { n = fs.readSync(this.fd, b, 0, len, this.offset); } catch (e) { return; }
    if (n <= 0) break;
    this.offset += n;
    this._feed(b.slice(0, n).toString('utf8'));
  }
};

EventTailer.prototype._feed = function (text) {
  this.buf += text;
  let idx;
  while ((idx = this.buf.indexOf('\n')) >= 0) {
    const line = this.buf.slice(0, idx);
    this.buf = this.buf.slice(idx + 1);
    if (this.dropping) { this.dropping = false; continue; }
    this._line(line);
  }
  if (this.buf.length > MAX_LINE) { // runaway line without newline: drop it
    this.buf = '';
    this.dropping = true;
  }
};

EventTailer.prototype._line = function (line) {
  const s = line.trim();
  if (!s) return;
  let ev;
  try { ev = JSON.parse(s); } catch (e) { return; }
  if (!ev || typeof ev !== 'object') return;
  try {
    this.onEvent(ev);
  } catch (err) {
    if (this.logger) this.logger.error('处理 HostGuard 事件出错：' + (err && err.message), 'Error handling HostGuard event: ' + (err && err.message));
  }
};

EventTailer.prototype.poll = function () {
  if (!this.started) this.start();
  let st = null;
  try { st = fs.statSync(this.file); } catch (e) { st = null; }

  if (this.fd !== null) {
    if (st && st.ino === this.ino) {
      this._drain();
      return;
    }
    // Rotated (renamed away) or deleted: read what is left in the old file, then switch.
    this._drain();
    if (this.buf.trim()) this._line(this.buf);
    this._close();
    if (!st) return;
  }
  if (!st) return;
  try {
    this.fd = fs.openSync(this.file, 'r');
    this.ino = fs.fstatSync(this.fd).ino;
    this.offset = 0; // a file that appeared after we started is all new
    this.buf = '';
  } catch (e) {
    this._close();
    return;
  }
  this._drain();
};

EventTailer.prototype.stop = function () {
  this._close();
  this.started = false;
};

module.exports = { EventTailer: EventTailer };
