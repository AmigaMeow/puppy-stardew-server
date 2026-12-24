'use strict';
// Puppy Stardew Server - HostGuard Supervisor (main process).
// Started in the background by the container entrypoint: node /home/steam/supervisor/index.js
// Node 12 compatible, only Node built-ins. See README.md.
// Copyright (c) 2026 Puppy Stardew Server Contributors. MIT License.

const loadConfig = require('./lib/config').loadConfig;
const Supervisor = require('./lib/supervisor').Supervisor;

function main() {
  const cfg = loadConfig(process.env);
  if (!cfg.enabled) {
    process.stdout.write('[Supervisor] SUPERVISOR_ENABLED=false，不启动 / not starting\n');
    process.exit(0);
    return;
  }
  const sup = new Supervisor(cfg);
  let stopping = false;
  function shutdown(sig) {
    if (stopping) return;
    stopping = true;
    sup.logger.info('收到 ' + sig + '，Supervisor 退出（冻结中的游戏会先解冻）', 'Got ' + sig + '; Supervisor exiting (a frozen game is thawed first)');
    const force = setTimeout(function () { process.exit(0); }, 5000);
    sup.stop().then(function () { clearTimeout(force); process.exit(0); }, function () { process.exit(0); });
  }
  process.on('SIGTERM', function () { shutdown('SIGTERM'); });
  process.on('SIGINT', function () { shutdown('SIGINT'); });
  process.on('SIGHUP', function () { shutdown('SIGHUP'); });
  process.on('uncaughtException', function (err) {
    try {
      sup.logger.error('未处理的异常，Supervisor 退出：' + (err && err.stack || err), 'Uncaught exception, exiting: ' + (err && err.stack || err));
      sup.freezer.stop();
    } catch (e) { /* ignore */ }
    process.exit(1);
  });
  process.on('unhandledRejection', function (err) {
    sup.logger.error('未处理的 Promise 错误：' + (err && err.stack || err), 'Unhandled rejection: ' + (err && err.stack || err));
  });
  sup.start().catch(function (err) {
    sup.logger.error('Supervisor 启动失败：' + (err && err.message), 'Supervisor failed to start: ' + (err && err.message));
    try { sup.freezer.stop(); } catch (e) { /* ignore */ }
    process.exit(1);
  });
}

main();
