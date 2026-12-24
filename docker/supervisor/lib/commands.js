'use strict';
// File IPC to HostGuard: write run/commands/<unixMillis>-<id>.json (tmp + rename) and wait for
// run/commands/done/<same name>.json.
// Copyright (c) 2026 Puppy Stardew Server Contributors. MIT License.

const fs = require('fs');
const path = require('path');
const util = require('./util');

const COMMAND_TYPES = ['save_now', 'reload_rules', 'set_policy', 'force_level', 'exit_safe_mode', 'chat_say',
  'dump_snapshot', 'ready_host', 'warp_host_bed', 'start_festival_event', 'test_console', 'test_sleep_host'];

// Validates {type,args} from the API. Returns {ok:true,args} or {ok:false,error}.
function validateCommand(type, args) {
  if (typeof type !== 'string' || COMMAND_TYPES.indexOf(type) < 0) return { ok: false, error: 'command_not_allowed' };
  if (args === undefined || args === null) args = {};
  if (typeof args !== 'object' || Array.isArray(args)) return { ok: false, error: 'invalid_args' };
  if (type === 'chat_say') {
    if (typeof args.text !== 'string' || !args.text.trim()) return { ok: false, error: 'invalid_args' };
    if (args.text.length > 200) return { ok: false, error: 'text_too_long' };
    return { ok: true, args: { text: args.text } };
  }
  if (type === 'set_policy') return validatePolicy(args);
  if (type === 'force_level') {
    if (['L1', 'L2', 'L3', 'L4', 'L5'].indexOf(args.level) < 0) return { ok: false, error: 'invalid_args' };
    return { ok: true, args: { level: args.level } };
  }
  if (type === 'test_console') {
    const allowed = ['world_setday', 'world_setseason', 'world_setyear', 'world_settime', 'world_freezetime'];
    if (allowed.indexOf(args.name) < 0) return { ok: false, error: 'invalid_args' };
    const a = Array.isArray(args.args) ? args.args : [];
    for (let i = 0; i < a.length; i++) {
      if (typeof a[i] !== 'string' || a[i].length > 32) return { ok: false, error: 'invalid_args' };
    }
    return { ok: true, args: { name: args.name, args: a.slice(0, 4) } };
  }
  return { ok: true, args: {} };
}

function validatePolicy(args) {
  const out = {};
  if (args.festivalPolicy !== undefined) {
    if (['attend', 'skip'].indexOf(args.festivalPolicy) < 0) return { ok: false, error: 'invalid_festivalPolicy' };
    out.festivalPolicy = args.festivalPolicy;
  }
  if (args.eventPolicy !== undefined) {
    if (['play', 'skip_private_only'].indexOf(args.eventPolicy) < 0) return { ok: false, error: 'invalid_eventPolicy' };
    out.eventPolicy = args.eventPolicy;
  }
  if (out.festivalPolicy === undefined && out.eventPolicy === undefined) return { ok: false, error: 'invalid_args' };
  let ttl = args.ttlMinutes === undefined ? 60 : args.ttlMinutes;
  if (typeof ttl !== 'number' || !isFinite(ttl) || ttl < 1 || ttl > 10080) return { ok: false, error: 'invalid_ttlMinutes' };
  out.ttlMinutes = Math.floor(ttl);
  return { ok: true, args: out };
}

// Sends a command and waits for its done file. Resolves to
// {id, file, done:true, accepted, error, result} or {id, file, done:false, error:'timeout', delivered}.
function sendCommand(commandsDir, type, args, opts) {
  opts = opts || {};
  const timeoutMs = opts.timeoutMs === undefined ? 10000 : opts.timeoutMs;
  const id = util.randomId(8);
  const name = Date.now() + '-' + id + '.json';
  const file = path.join(commandsDir, name);
  const doneFile = path.join(commandsDir, 'done', name);
  const body = {
    id: id,
    type: type,
    args: args || {},
    source: opts.source || 'supervisor',
    requestedUtc: new Date().toISOString()
  };
  try {
    util.writeFileAtomic(file, JSON.stringify(body) + '\n', 0o644);
  } catch (err) {
    return Promise.resolve({ id: id, file: name, done: false, error: 'write_failed', message: err.message });
  }
  const started = Date.now();
  return new Promise(function (resolve) {
    function check() {
      let text = null;
      try { text = fs.readFileSync(doneFile, 'utf8'); } catch (e) { text = null; }
      if (text !== null) {
        let res = null;
        try { res = JSON.parse(text); } catch (e) { res = null; }
        if (res) {
          try { fs.unlinkSync(doneFile); } catch (e) { /* ignore */ }
          resolve({ id: id, file: name, done: true, accepted: res.accepted === true,
            error: res.error === undefined ? null : res.error, result: res.result === undefined ? null : res.result });
          return;
        }
      }
      if (Date.now() - started >= timeoutMs) {
        // Take the command back if HostGuard never picked it up, so it cannot run much later.
        let delivered = true;
        try { fs.unlinkSync(file); delivered = false; } catch (e) { delivered = !(e && e.code !== 'ENOENT'); }
        resolve({ id: id, file: name, done: false, error: 'timeout', delivered: delivered });
        return;
      }
      setTimeout(check, 100);
    }
    setTimeout(check, 50);
  });
}

module.exports = { COMMAND_TYPES: COMMAND_TYPES, validateCommand: validateCommand, validatePolicy: validatePolicy, sendCommand: sendCommand };
