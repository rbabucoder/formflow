import { buildApp } from './app.js';
import { config } from './config.js';
import { startReverifyJob } from './lib/reverify.js';
import { startWebhookWorker } from './lib/webhooks.js';

const app = await buildApp();

try {
  await app.listen({ port: config.PORT, host: config.HOST });
} catch (err) {
  app.log.error(err);
  process.exit(1);
}

const stopReverify = startReverifyJob(app.log);
const stopWebhooks = startWebhookWorker(app.log);

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, async () => {
    app.log.info(`${signal} received, shutting down`);
    stopReverify();
    stopWebhooks();
    await app.close();
    process.exit(0);
  });
}
