'use strict';
// Notifications: generic JSON webhook, Discord webhook, Telegram sendMessage.
// Same type within 5 minutes is merged (sent once, the count rides on the next one); critical never merged.
// Copyright (c) 2026 Puppy Stardew Server Contributors. MIT License.

const http = require('http');
const https = require('https');
const urlMod = require('url');
const messages = require('./messages');
const maskUrl = require('./log').maskUrl;

const COLORS = { info: 0x3498db, warn: 0xf1c40f, error: 0xe67e22, critical: 0xe74c3c };

function httpPostJson(url, obj, timeoutMs) {
  return new Promise(function (resolve, reject) {
    let u;
    try { u = new urlMod.URL(url); } catch (e) { reject(new Error('invalid_url')); return; }
    const mod = u.protocol === 'https:' ? https : (u.protocol === 'http:' ? http : null);
    if (!mod) { reject(new Error('unsupported_protocol')); return; }
    const body = Buffer.from(JSON.stringify(obj), 'utf8');
    let done = false;
    const req = mod.request({
      method: 'POST',
      hostname: u.hostname.replace(/^\[|\]$/g, ''),
      port: u.port || undefined,
      path: u.pathname + u.search,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Length': body.length,
        'User-Agent': 'puppy-stardew-supervisor'
      }
    }, function (res) {
      const chunks = [];
      let size = 0;
      res.on('data', function (c) { if (size < 65536) { chunks.push(c); size += c.length; } });
      res.on('end', function () {
        if (done) return;
        done = true;
        resolve({ status: res.statusCode, body: Buffer.concat(chunks).toString('utf8') });
      });
      res.on('error', function (e) { if (!done) { done = true; reject(e); } });
    });
    req.setTimeout(timeoutMs, function () {
      if (done) return;
      done = true;
      req.destroy();
      reject(new Error('timeout'));
    });
    req.on('error', function (e) { if (!done) { done = true; reject(e); } });
    req.end(body);
  });
}

function genericPayload(n) {
  return { type: n.type, level: n.level, title: n.title, message: n.message, ts: n.ts, server: n.server };
}

function discordPayload(n) {
  return {
    allowed_mentions: { parse: [] },
    embeds: [{
      title: ('[' + n.level.toUpperCase() + '] ' + n.title).slice(0, 256),
      description: n.message.slice(0, 4000),
      color: COLORS[n.level] || COLORS.info,
      timestamp: n.ts,
      footer: { text: (n.server + ' · ' + n.type).slice(0, 2000) }
    }]
  };
}

function telegramPayload(n, chatId) {
  return {
    chat_id: chatId,
    text: ('[' + n.level.toUpperCase() + '] ' + n.title + '\n' + n.message + '\n— ' + n.server).slice(0, 4000),
    disable_web_page_preview: true
  };
}

function Notifier(cfg, logger, opts) {
  opts = opts || {};
  this.cfg = cfg;
  this.ncfg = cfg.notify;
  this.logger = logger;
  this.now = opts.now || function () { return Date.now(); };
  this.post = opts.post || httpPostJson;
  this.state = {}; // type -> {lastSentMs, merged}
  this.history = [];
  this.pending = []; // sends not finished yet (flush() waits for them)
}

// Resolves when every notification still being sent has finished, or after maxMs.
Notifier.prototype.flush = function (maxMs) {
  const list = this.pending.slice();
  if (!list.length) return Promise.resolve(true);
  let timer = null;
  const all = Promise.all(list.map(function (p) { return p.then(null, function () {}); })).then(function () { return true; });
  const limit = new Promise(function (resolve) { timer = setTimeout(function () { resolve(false); }, maxMs || 5000); });
  return Promise.race([all, limit]).then(function (v) { clearTimeout(timer); return v; });
};

Notifier.prototype.channels = function () {
  const n = this.ncfg;
  const out = [];
  if (n.webhookUrl) out.push({ kind: 'webhook', url: n.webhookUrl, label: 'webhook(' + maskUrl(n.webhookUrl) + ')' });
  if (n.discordWebhookUrl) out.push({ kind: 'discord', url: n.discordWebhookUrl, label: 'discord(' + maskUrl(n.discordWebhookUrl) + ')' });
  if (n.telegramBotToken && n.telegramChatId) {
    out.push({ kind: 'telegram', url: n.telegramApiBase.replace(/\/+$/, '') + '/bot' + n.telegramBotToken + '/sendMessage',
      chatId: n.telegramChatId, label: 'telegram(' + maskUrl(n.telegramApiBase) + ')' });
  }
  return out;
};

Notifier.prototype._sendOne = function (ch, n) {
  const self = this;
  const payload = ch.kind === 'discord' ? discordPayload(n) : (ch.kind === 'telegram' ? telegramPayload(n, ch.chatId) : genericPayload(n));
  function attempt() {
    return self.post(ch.url, payload, self.ncfg.timeoutMs).then(function (res) {
      if (res.status >= 200 && res.status < 300) return { ok: true, status: res.status };
      const err = new Error('HTTP ' + res.status);
      err.retry = res.status >= 500 || res.status === 429;
      err.status = res.status;
      throw err;
    });
  }
  return attempt().catch(function (err) {
    if (err && err.retry === false) throw err;
    return new Promise(function (r) { setTimeout(r, self.ncfg.retryDelayMs); }).then(attempt);
  }).then(function (r) {
    return { channel: ch.kind, ok: true, status: r.status };
  }, function (err) {
    const msg = self.logger.mask(err && err.message ? err.message : String(err));
    self.logger.warn('通知发送失败 ' + ch.label + '：' + msg, 'Notification failed ' + ch.label + ': ' + msg);
    return { channel: ch.kind, ok: false, error: msg };
  });
};

// Returns a promise of {sent, merged, results}. opts.force bypasses merging (used by notify-test).
// opts.level raises/lowers the level of this one notification (critical ones are never merged).
Notifier.prototype.notify = function (type, params, opts) {
  opts = opts || {};
  const level = (opts.level && COLORS[opts.level] !== undefined ? opts.level : null) || messages.LEVELS[type] || 'info';
  const now = this.now();
  const windowMs = this.ncfg.mergeWindowSec * 1000;
  const st = this.state[type];
  if (level !== 'critical' && !opts.force && st && now - st.lastSentMs < windowMs) {
    st.merged++;
    return Promise.resolve({ sent: false, merged: true, results: [] });
  }
  const merged = st ? st.merged : 0;
  if (!opts.force) this.state[type] = { lastSentMs: now, merged: 0 };
  const lang = this.cfg.lang;
  const r = messages.render(type, params, lang);
  const n = {
    type: type,
    level: level,
    title: this.logger.mask(r.title),
    message: this.logger.mask(r.message + messages.mergedSuffix(merged, lang)),
    ts: new Date(now).toISOString(),
    server: this.logger.mask(this.ncfg.serverName)
  };
  this.history.push({ ts: n.ts, type: type, level: level, title: n.title });
  if (this.history.length > 50) this.history.shift();
  const logLine = '通知 [' + type + '/' + level + '] ' + n.title + '：' + n.message;
  if (level === 'critical' || level === 'error') this.logger.warn(logLine, 'Notify [' + type + '/' + level + '] ' + n.title + ': ' + n.message);
  else this.logger.info(logLine, 'Notify [' + type + '/' + level + '] ' + n.title + ': ' + n.message);
  const chans = this.channels();
  if (!chans.length) return Promise.resolve({ sent: false, merged: false, results: [], notification: n });
  const self = this;
  const p = Promise.all(chans.map(function (ch) { return self._sendOne(ch, n); })).then(function (results) {
    return { sent: results.some(function (x) { return x.ok; }), merged: false, results: results, notification: n };
  });
  this.pending.push(p);
  function done() { const i = self.pending.indexOf(p); if (i >= 0) self.pending.splice(i, 1); }
  p.then(done, done);
  return p;
};

Notifier.prototype.test = function () {
  return this.notify('test', {}, { force: true });
};

module.exports = {
  Notifier: Notifier,
  httpPostJson: httpPostJson,
  genericPayload: genericPayload,
  discordPayload: discordPayload,
  telegramPayload: telegramPayload
};
