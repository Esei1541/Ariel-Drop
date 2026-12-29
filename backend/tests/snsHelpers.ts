import fs from 'node:fs/promises';
import path from 'node:path';
import type { SnsServiceOptions } from '../src/sns/stagingService.js';
import type { SnsFetchInit } from '../src/sns/ssrf.js';

export interface RecordedRequest {
  url: string;
  headers: Record<string, string>;
  addresses: SnsFetchInit['addresses'];
}

/** Counts as public. Nothing ever connects to it, as the requests end in the fake fetch. */
const PUBLIC_ADDRESS = '1.1.1.1';

type Handler = (url: URL, headers: Record<string, string>) => Response | Promise<Response>;

/** Stands in for the internet: every request that no route answers fails the test. */
export class FakeWeb {
  readonly requests: RecordedRequest[] = [];
  readonly addresses = new Map<string, string>();
  private readonly routes: Array<{ prefix: string; handler: Handler }> = [];

  on(prefix: string, handler: Handler): this {
    // Later routes win, so that a test can replace one of its setup.
    this.routes.unshift({ prefix, handler });
    return this;
  }

  json(prefix: string, body: unknown, status = 200): this {
    return this.on(prefix, () => Response.json(body, { status }));
  }

  bytes(prefix: string, body: Buffer, contentType = 'application/octet-stream'): this {
    return this.on(
      prefix,
      () => new Response(new Uint8Array(body), { headers: { 'content-type': contentType } }),
    );
  }

  to(prefix: string): RecordedRequest[] {
    return this.requests.filter(({ url }) => url.startsWith(prefix));
  }

  get options(): Required<Pick<SnsServiceOptions, 'fetch' | 'lookup'>> {
    return {
      lookup: async (hostname) => [
        { address: this.addresses.get(hostname) ?? PUBLIC_ADDRESS, family: 4 },
      ],
      fetch: async (url, { headers, addresses }) => {
        this.requests.push({ url, headers, addresses });
        const route = this.routes.find(({ prefix }) => url.startsWith(prefix));
        if (!route) throw new Error(`Unexpected request to ${url}`);
        return route.handler(new URL(url), headers);
      },
    };
  }
}

/**
 * Writes a program that takes the place of yt-dlp. `body` is JavaScript that may use `args`,
 * `output` (the folder for the media) and `fs`.
 */
export async function writeFakeYtDlp(dir: string, body: string): Promise<string> {
  const filePath = path.join(dir, 'fake-yt-dlp');
  await fs.writeFile(
    filePath,
    `#!${process.execPath}
const fs = require('node:fs');
const args = process.argv.slice(2);
if (args.includes('--version')) { console.log('2026.12.12'); process.exit(0); }
const output = args[args.indexOf('-P') + 1];
${body}
`,
    { mode: 0o755 },
  );
  return filePath;
}
