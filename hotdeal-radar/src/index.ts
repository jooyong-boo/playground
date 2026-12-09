import { createApp, createSender } from './app.js';
import { loadConfig } from './config.js';
import { createLogger } from './log.js';
import { buildSources } from './registry.js';

function fail(error: unknown): never {
  process.stderr.write(`${(error as Error).message}\n`);
  process.exit(1);
}

let config;
try {
  config = loadConfig(process.env);
} catch (error) {
  fail(error);
}
const log = createLogger({ level: config.LOG_LEVEL, secrets: [config.TELEGRAM_BOT_TOKEN] });
let sender;
try {
  sender = createSender(config, !config.DRY_RUN, log);
} catch (error) {
  fail(error);
}
const { sources, http } = buildSources(config);
const app = createApp({ config, log, sources, http, sender });
const { host, port } = await app.start();
log.info({ host, port, dryRun: config.DRY_RUN, sources: sources.map((s) => s.id) }, 'ready');

let shuttingDown = false;
for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.once(signal, () => {
    if (shuttingDown) return;
    shuttingDown = true;
    log.info({ signal }, 'shutting down');
    app
      .stop()
      .then(() => {
        log.info('shutdown complete');
        process.exit(0);
      })
      .catch((error: unknown) => {
        log.error({ error }, 'shutdown failed');
        process.exit(1);
      });
  });
}
