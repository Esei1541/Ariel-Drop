// Starts the real backend on free ports for the tests and prints both addresses.
import fs from 'node:fs';
import path from 'node:path';
import { loadConfig } from '../../../../backend/dist/config.js';
import { createArielDropServer } from '../../../../backend/dist/server.js';

const picture = fs.readFileSync(new URL('../../icons/128x128.png', import.meta.url));

/**
 * Stands in for the internet when the server fetches the media of a post, so that no test ever reaches
 * a real service. Knows posts of Bluesky: `two` has two pictures, `none` has none and `slow` never answers.
 */
async function fetchPost(url, { signal }) {
  const { hostname, searchParams } = new URL(url);
  if (hostname === 'cdn.bsky.app') return new Response(picture, { headers: { 'content-type': 'image/png' } });
  const id = hostname === 'public.api.bsky.app' && searchParams.get('uri')?.split('/').at(-1);
  if (id === 'slow') {
    return new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason)));
  }
  if (id !== 'two' && id !== 'none') throw new Error(`no internet in tests: ${hostname}`);
  const images = [1, 2].map((number) => ({ fullsize: `https://cdn.bsky.app/img/${number}` }));
  const post = {
    author: { handle: 'artist.example' },
    record: { text: '그림' },
    ...(id === 'two' && { embed: { images } }),
  };
  return Response.json({ thread: { post } });
}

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
  {
    // An address that counts as public. Nothing connects to it.
    sns: { fetch: fetchPost, lookup: async () => [{ address: '1.1.1.1', family: 4 }] },
  },
);
const { internalAddress, externalAddress } = await server.start();
console.log(JSON.stringify({ internal: internalAddress, external: externalAddress }));
process.stdin.resume();
process.stdin.on('end', () => void server.stop().then(() => process.exit(0)));
