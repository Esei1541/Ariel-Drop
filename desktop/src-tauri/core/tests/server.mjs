// Starts the real backend on free ports for the tests and prints both addresses.
import path from 'node:path';
import { loadConfig } from '../../../../backend/dist/config.js';
import { createArielDropServer } from '../../../../backend/dist/server.js';

const dataDir = process.argv[2];
const server = await createArielDropServer(
  loadConfig(
    {
      INTERNAL_PORT: '0',
      EXTERNAL_PORT: '0',
      DATA_DIR: dataDir,
      WEB_DIST_DIR: '',
      LOG_LEVEL: 'silent',
      REGISTER_RATE_LIMIT_MAX: '1000',
      DEVICE_ME_RATE_LIMIT_MAX: '10000',
    },
    path.dirname(dataDir),
  ),
);
const { internalAddress, externalAddress } = await server.start();
console.log(JSON.stringify({ internal: internalAddress, external: externalAddress }));
process.stdin.resume();
process.stdin.on('end', () => void server.stop().then(() => process.exit(0)));
