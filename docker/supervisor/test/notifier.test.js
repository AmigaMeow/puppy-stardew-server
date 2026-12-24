'use strict';
// Notifications against a local fake HTTP server: payload formats, 5-minute merging (critical never
// merged), zh/en texts, and no tokens / full webhook URLs in logs.
// Copyright (c) 2026 Puppy Stardew Server Contributors. MIT License.

const assert = require('assert');
const path = require('path');
const h = require('./harness');
const Notifier = require('../lib/notifier').Notifier;
const messages = require('../lib/messages');
const logMod = require('../lib/log');

const CLI = path.join(__dirname, '..', 'cli.js');
const SECRET_PATH = '/api/webhooks/123456/SeCrEtWeBhOoKtOkEn';
const BOT_TOKEN = '123456789:AAAbbbCCCdddEEEfffGGG';

function mk(srv, env, nowRef) {
  const root = h.tmpDir();
  const e = Object.assign({
    NOTIFY_WEBHOOK_URL: srv.base + '/generic' + SECRET_PATH,
    NOTIFY_DISCORD_WEBHOOK_URL: srv.base + SECRET_PATH,
    NOTIFY_TELEGRAM_BOT_TOKEN: BOT_TOKEN,
    NOTIFY_TELEGRAM_CHAT_ID: '-100200',
    NOTIFY_TELEGRAM_API_BASE: srv.base,
    NOTIFY_SERVER_NAME: 'test-farm'
  }, env || {});
  const cfg = h.makeCfg(root, e);
  const lines = [];
  const logger = h.quietLogger(lines, cfg.secrets);
  const n = new Notifier(cfg, logger, { now: function () { return nowRef ? nowRef.t : Date.now(); } });
  return { cfg: cfg, n: n, lines: lines, root: root };
}

function byPath(srv, p) { return srv.reqs.filter(function (r) { return r.url.indexOf(p) === 0; }); }

h.test('sends generic JSON, Discord and Telegram payloads to every configured channel', function () {
  return h.fakeHttpServer().then(function (srv) {
    const c = mk(srv);
    assert.deepStrictEqual(c.n.channels().map(function (x) { return x.kind; }), ['webhook', 'discord', 'telegram']);
    return c.n.notify('restart_performed', { reason: 'hung', count: 1, max: 5, windowMinutes: 60 }).then(function (r) {
      assert.strictEqual(r.sent, true);
      assert.strictEqual(srv.reqs.length, 3);
      const g = byPath(srv, '/generic')[0].json;
      assert.strictEqual(g.type, 'restart_performed');
      assert.strictEqual(g.level, 'warn');
      assert.strictEqual(g.server, 'test-farm');
      assert.strictEqual(g.title, '正在重启游戏');
      assert.ok(/游戏卡死/.test(g.message));
      const d = byPath(srv, '/api/webhooks')[0].json;
      assert.ok(Array.isArray(d.embeds) && d.embeds[0].title.indexOf('[WARN]') === 0);
      assert.deepStrictEqual(d.allowed_mentions, { parse: [] });
      const t = byPath(srv, '/bot')[0];
      assert.strictEqual(t.url, '/bot' + BOT_TOKEN + '/sendMessage');
      assert.strictEqual(t.json.chat_id, '-100200');
      assert.ok(/正在重启游戏/.test(t.json.text));
      srv.reqs.forEach(function (x) { assert.strictEqual(x.method, 'POST'); assert.ok(/application\/json/.test(x.headers['content-type'])); });
    });
  });
});

h.test('same type within 5 minutes is merged; the next one carries the count; critical never merged', function () {
  return h.fakeHttpServer().then(function (srv) {
    const clock = { t: Date.now() };
    const c = mk(srv, { NOTIFY_DISCORD_WEBHOOK_URL: '', NOTIFY_TELEGRAM_BOT_TOKEN: '' }, clock);
    return c.n.notify('disk_low', { freeMb: 10, thresholdMb: 1024 }).then(function () {
      clock.t += 60 * 1000;
      return c.n.notify('disk_low', { freeMb: 9, thresholdMb: 1024 });
    }).then(function (r) {
      assert.strictEqual(r.merged, true);
      clock.t += 60 * 1000;
      return c.n.notify('disk_low', { freeMb: 8, thresholdMb: 1024 });
    }).then(function (r) {
      assert.strictEqual(r.merged, true);
      // A different type is not affected.
      return c.n.notify('backup_failed', { saveName: 'Farm_1', kind: 'daily', reason: 'x' });
    }).then(function (r) {
      assert.strictEqual(r.merged, false);
      clock.t += 4 * 60 * 1000; // > 5 min after the first disk_low
      return c.n.notify('disk_low', { freeMb: 7, thresholdMb: 1024 });
    }).then(function (r) {
      assert.strictEqual(r.merged, false);
      assert.strictEqual(srv.reqs.length, 3);
      assert.ok(/另有 2 条同类通知被合并/.test(srv.reqs[2].json.message), srv.reqs[2].json.message);
      return Promise.all([c.n.notify('halted', { reason: 'restart_limit' }), c.n.notify('halted', { reason: 'l5_repeat' })]);
    }).then(function (rs) {
      rs.forEach(function (r) { assert.strictEqual(r.merged, false); });
      assert.strictEqual(srv.reqs.length, 5);
      assert.strictEqual(srv.reqs[4].json.level, 'critical');
    });
  });
});

h.test('NOTIFY_LANG=en switches the texts', function () {
  return h.fakeHttpServer().then(function (srv) {
    const c = mk(srv, { NOTIFY_LANG: 'en', NOTIFY_DISCORD_WEBHOOK_URL: '', NOTIFY_TELEGRAM_BOT_TOKEN: '' });
    return c.n.notify('halted', { reason: 'l5_repeat' }).then(function () {
      const g = srv.reqs[0].json;
      assert.ok(/HALTED/.test(g.title));
      assert.ok(/same game day/.test(g.message));
    });
  });
});

h.test('every notification type has a level and zh/en texts', function () {
  const types = ['stuck_detected', 'recovery_succeeded', 'restart_performed', 'halted', 'fingerprint_repeated', 'backup_failed',
    'offsite_failed', 'disk_low', 'coop_load_failed', 'safe_mode_entered', 'hung_detected', 'test'];
  const levels = { stuck_detected: 'warn', recovery_succeeded: 'info', restart_performed: 'warn', halted: 'critical', fingerprint_repeated: 'warn',
    backup_failed: 'error', offsite_failed: 'error', disk_low: 'warn', coop_load_failed: 'critical', safe_mode_entered: 'warn', hung_detected: 'error', test: 'info' };
  types.forEach(function (t) {
    assert.strictEqual(messages.LEVELS[t], levels[t], t);
    const zh = messages.render(t, {}, 'zh');
    const en = messages.render(t, {}, 'en');
    assert.ok(zh.title && en.title && zh.title !== en.title, t);
  });
  assert.ok(messages.restartChat('zh', 15).length <= 200);
});

h.test('failures are retried once and logged without tokens or full webhook URLs', function () {
  return h.fakeHttpServer(function () { return 500; }).then(function (srv) {
    const c = mk(srv);
    return c.n.notify('test', {}, { force: true }).then(function (r) {
      assert.strictEqual(r.sent, false);
      assert.strictEqual(srv.reqs.length, 6); // 3 channels x (try + 1 retry)
      const text = c.lines.join('\n');
      assert.ok(/通知发送失败/.test(text));
      assert.ok(text.indexOf('SeCrEtWeBhOoKtOkEn') < 0, text);
      assert.ok(text.indexOf(BOT_TOKEN) < 0, text);
      assert.ok(text.indexOf('AAAbbbCCC') < 0, text);
      assert.ok(text.indexOf('/***') >= 0);
    });
  });
});

h.test('a 4xx answer is not retried; unreachable host is reported without the URL', function () {
  return h.fakeHttpServer(function () { return 404; }).then(function (srv) {
    const c = mk(srv, { NOTIFY_DISCORD_WEBHOOK_URL: '', NOTIFY_TELEGRAM_BOT_TOKEN: '' });
    return c.n.notify('test', {}, { force: true }).then(function (r) {
      assert.strictEqual(srv.reqs.length, 1);
      assert.strictEqual(r.results[0].error, 'HTTP 404');
      const c2 = mk({ base: 'http://127.0.0.1:1' }, { NOTIFY_DISCORD_WEBHOOK_URL: '', NOTIFY_TELEGRAM_BOT_TOKEN: '' });
      return c2.n.notify('test', {}, { force: true }).then(function (r2) {
        assert.strictEqual(r2.results[0].ok, false);
        assert.ok(c2.lines.join('\n').indexOf('SeCrEtWeBhOoKtOkEn') < 0);
      });
    });
  });
});

h.test('no channels configured: nothing is sent, the notification is still logged', function () {
  const root = h.tmpDir();
  const cfg = h.makeCfg(root, {});
  const lines = [];
  const n = new Notifier(cfg, h.quietLogger(lines, cfg.secrets));
  return n.notify('hung_detected', { seconds: 70, pid: 1 }).then(function (r) {
    assert.strictEqual(r.sent, false);
    assert.deepStrictEqual(r.results, []);
    assert.ok(/游戏卡死/.test(lines.join('\n')));
  });
});

h.test('maskText hides URLs paths, bot tokens and listed secrets', function () {
  const s = logMod.maskText('see https://discord.com/api/webhooks/1/abc?x=1 and bot123456:ABCDEFGHIJKLMNOP and pw=hunter22', ['hunter22']);
  assert.strictEqual(s, 'see https://discord.com/*** and bot*** and pw=***');
});

h.test('cli.js notify-test sends to every channel; exit code reflects the result', function () {
  return h.fakeHttpServer().then(function (srv) {
    const root = h.tmpDir();
    const env = h.envFor(root, {
      NOTIFY_WEBHOOK_URL: srv.base + '/generic' + SECRET_PATH,
      NOTIFY_TELEGRAM_BOT_TOKEN: BOT_TOKEN,
      NOTIFY_TELEGRAM_CHAT_ID: '5',
      NOTIFY_TELEGRAM_API_BASE: srv.base
    });
    return h.runNode([CLI, 'notify-test'], env, 20000).then(function (r) {
      assert.strictEqual(r.code, 0, r.stdout + r.stderr);
      assert.strictEqual(srv.reqs.length, 2);
      assert.ok(srv.reqs.every(function (x) { return /测试/.test(JSON.stringify(x.json)); }));
      assert.ok((r.stdout + r.stderr).indexOf('SeCrEtWeBhOoKtOkEn') < 0);
      assert.ok((r.stdout + r.stderr).indexOf(BOT_TOKEN) < 0);
      return h.runNode([CLI, 'notify-test'], h.envFor(root), 20000);
    }).then(function (r) {
      assert.strictEqual(r.code, 0);
      assert.ok(/没有配置任何通知渠道/.test(r.stdout));
    });
  });
}, 30000);
