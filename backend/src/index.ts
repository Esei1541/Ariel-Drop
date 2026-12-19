import 'dotenv/config';
import { loadConfig } from './config.js';
import { createArielDropServer } from './server.js';

async function main(): Promise<void> {
  const config = loadConfig();
  const server = await createArielDropServer(config);

  let shuttingDown = false;
  const shutdown = (signal: NodeJS.Signals) => {
    if (shuttingDown) return;
    shuttingDown = true;
    server.internalApp.log.info({ signal }, 'shutting down');
    server.stop().then(
      () => process.exit(0),
      (err: unknown) => {
        server.internalApp.log.error({ err }, 'error during shutdown');
        process.exit(1);
      },
    );
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);

  await server.start();
}

main().catch((err: unknown) => {
  console.error(err);
  process.exit(1);
});
