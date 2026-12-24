'use strict';
// Fallback for running without HostGuard (no `saved` events): watch the main file of every save
// folder; when its mtime changes (the game saved at the end of a day) and then stays the same for
// one more poll, report it so a daily backup can be made.
// Copyright (c) 2026 Puppy Stardew Server Contributors. MIT License.

const backup = require('./backup');

function SaveWatcher(savesDir) {
  this.savesDir = savesDir;
  this.known = {};    // save -> last mtime that was reported or was the baseline
  this.pending = {};  // save -> mtime seen changed, waiting one more poll
}

// Returns the list of save names whose main file changed and is now stable.
SaveWatcher.prototype.poll = function () {
  const list = backup.listSaveDirs(this.savesDir);
  const out = [];
  const seen = {};
  for (let i = 0; i < list.length; i++) {
    const s = list[i];
    seen[s.name] = true;
    if (this.known[s.name] === undefined) { this.known[s.name] = s.mainMtimeMs; continue; } // baseline
    if (s.mainMtimeMs === this.known[s.name]) { delete this.pending[s.name]; continue; }
    if (this.pending[s.name] === s.mainMtimeMs) {
      this.known[s.name] = s.mainMtimeMs;
      delete this.pending[s.name];
      out.push(s.name);
    } else {
      this.pending[s.name] = s.mainMtimeMs;
    }
  }
  const self = this;
  Object.keys(this.known).forEach(function (k) { if (!seen[k]) { delete self.known[k]; delete self.pending[k]; } });
  return out;
};

// Marks everything as seen without reporting (used while HostGuard handles backups).
SaveWatcher.prototype.baseline = function () {
  const list = backup.listSaveDirs(this.savesDir);
  this.known = {};
  this.pending = {};
  for (let i = 0; i < list.length; i++) this.known[list[i].name] = list[i].mainMtimeMs;
};

module.exports = { SaveWatcher: SaveWatcher };
