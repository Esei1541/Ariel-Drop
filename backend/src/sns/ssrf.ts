import { createHash } from 'node:crypto';
import type { LookupAddress } from 'node:dns';
import { lookup as dnsLookup } from 'node:dns/promises';
import { createWriteStream } from 'node:fs';
import fs from 'node:fs/promises';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import { Readable, Transform, type TransformCallback } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ReadableStream } from 'node:stream/web';
import { createBrotliDecompress, createGunzip, createInflate } from 'node:zlib';
import { AppError } from '../errors.js';
import { snsError } from './errors.js';

const MAX_REDIRECTS = 5;
const MAX_TEXT_BYTES = 16 * 1024 * 1024;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

export const BROWSER_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36';

const blockedV4 = new net.BlockList();
for (const [network, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.88.99.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
] as const) {
  blockedV4.addSubnet(network, prefix, 'ipv4');
}

/** The eight groups of an IPv6 address, or null when it is not one. */
function ipv6Groups(address: string): number[] | null {
  if (!net.isIPv6(address) || address.includes('%')) return null;
  // The URL parser also writes a dotted IPv4 ending as two groups.
  const text = new URL(`http://[${address}]/`).hostname.slice(1, -1);
  const [head = '', tail] = text.split('::');
  const read = (part: string) =>
    part === '' ? [] : part.split(':').map((group) => Number.parseInt(group, 16));
  if (tail === undefined) return read(head);
  const [start, end] = [read(head), read(tail)];
  return [...start, ...Array<number>(8 - start.length - end.length).fill(0), ...end];
}

/** Whether an address belongs to this machine, a private network or any other special range. */
export function isBlockedAddress(address: string): boolean {
  if (net.isIPv4(address)) return blockedV4.check(address, 'ipv4');
  const groups = ipv6Groups(address);
  if (!groups) return true;
  const [first = 0, second = 0] = groups;
  const isMapped = groups.slice(0, 5).every((group) => group === 0) && groups[5] === 0xffff;
  const isNat64 =
    first === 0x64 && second === 0xff9b && groups.slice(2, 6).every((group) => group === 0);
  if (isMapped || isNat64) {
    const [high = 0, low = 0] = groups.slice(6);
    return isBlockedAddress([high >> 8, high & 0xff, low >> 8, low & 0xff].join('.'));
  }
  // Only global unicast addresses are left, without tunnels and the documentation range.
  if ((first & 0xe000) !== 0x2000) return true;
  return (first === 0x2001 && (second < 0x200 || second === 0xdb8)) || first === 0x2002;
}

export type SnsLookup = (hostname: string) => Promise<LookupAddress[]>;

export interface SnsFetchInit {
  method: 'GET';
  redirect: 'manual';
  headers: Record<string, string>;
  signal?: AbortSignal;
  /** The checked addresses of the host. Connecting to any other one would undo the check. */
  addresses: readonly LookupAddress[];
}

export type SnsFetch = (url: string, init: SnsFetchInit) => Promise<Response>;

/** An entry that starts with a dot also allows every subdomain. */
export function isAllowedHost(hostname: string, allowedHosts: readonly string[]): boolean {
  const host = hostname.toLowerCase();
  return allowedHosts.some((allowed) =>
    allowed.startsWith('.') ? host === allowed.slice(1) || host.endsWith(allowed) : host === allowed,
  );
}

const defaultLookup: SnsLookup = (hostname) => dnsLookup(hostname, { all: true, verbatim: true });

/** Resolves a host once and refuses it when any of its addresses is a blocked one. */
export async function resolvePublicAddresses(
  hostname: string,
  lookup: SnsLookup = defaultLookup,
): Promise<LookupAddress[]> {
  const literal = hostname.replace(/^\[|\]$/g, '');
  const family = net.isIP(literal);
  let addresses: LookupAddress[];
  if (family !== 0) {
    addresses = [{ address: literal, family }];
  } else {
    try {
      addresses = await lookup(hostname);
    } catch {
      throw snsError('SNS_UPSTREAM_ERROR');
    }
  }
  if (addresses.length === 0) throw snsError('SNS_UPSTREAM_ERROR');
  if (addresses.some(({ address }) => isBlockedAddress(address))) throw snsError('SNS_URL_BLOCKED');
  return addresses;
}

/** A lookup for net.connect() that answers with addresses that were checked before. */
export function pinnedLookup(addresses: readonly LookupAddress[]): net.LookupFunction {
  return (_hostname, options, callback) => {
    if (options.all) callback(null, [...addresses]);
    else callback(null, addresses[0]!.address, addresses[0]!.family);
  };
}

/** Fetches over a connection to one of the checked addresses, which fetch() cannot promise. */
export const pinnedFetch: SnsFetch = (url, init) =>
  new Promise((resolve, reject) => {
    const client = url.startsWith('https:') ? https : http;
    const request = client.request(
      url,
      {
        method: init.method,
        headers: init.headers,
        signal: init.signal,
        lookup: pinnedLookup(init.addresses),
      },
      (incoming) => {
        const headers = new Headers();
        for (const [name, value] of Object.entries(incoming.headersDistinct)) {
          for (const entry of value ?? []) headers.append(name, entry);
        }
        let body: Readable = incoming;
        const encoding = headers.get('content-encoding')?.trim().toLowerCase();
        const decoder =
          encoding === 'gzip'
            ? createGunzip()
            : encoding === 'br'
              ? createBrotliDecompress()
              : encoding === 'deflate'
                ? createInflate()
                : null;
        if (decoder) {
          pipeline(incoming, decoder).catch(() => {});
          body = decoder;
          headers.delete('content-encoding');
          headers.delete('content-length');
        }
        const status = incoming.statusCode ?? 502;
        const hasNoBody = status === 204 || status === 205 || status === 304;
        if (hasNoBody) incoming.resume();
        try {
          resolve(
            new Response(hasNoBody ? null : (Readable.toWeb(body) as globalThis.ReadableStream), {
              status,
              headers,
            }),
          );
        } catch (error) {
          incoming.destroy();
          reject(error as Error);
        }
      },
    );
    request.once('error', reject);
    request.end();
  });

/** Counts what is written against the staging limit. Throws when it does not fit. */
export interface ByteBudget {
  add(bytes: number): void;
  release(bytes: number): void;
}

export interface HttpRequestOptions {
  allowedHosts: readonly string[];
  headers?: Record<string, string>;
  /** Only sent to the host of the first request. */
  cookie?: string;
  signal?: AbortSignal;
}

export interface TextResponse {
  status: number;
  headers: Headers;
  text: string;
  /** The parsed text, or undefined when it is not JSON. */
  json: unknown;
}

export interface DownloadedFile {
  size: number;
  sha256: string;
  contentType: string | null;
}

/** Stops waiting at an abort, for work that cannot be interrupted, such as a DNS query. */
async function untilAborted<T>(work: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  if (!signal) return work;
  let onAbort = () => {};
  const aborted = new Promise<never>((_resolve, reject) => {
    onAbort = () => reject(signal.reason as Error);
    if (signal.aborted) onAbort();
    else signal.addEventListener('abort', onAbort, { once: true });
  });
  try {
    return await Promise.race([work, aborted]);
  } finally {
    signal.removeEventListener('abort', onAbort);
  }
}

/** Turns a refusal into its error. A page instead of data means that a firewall answered. */
export function statusError(status: number): AppError {
  if (status === 404 || status === 410) return snsError('SNS_POST_NOT_FOUND');
  if (status === 403 || status === 451) return snsError('SNS_IP_BLOCKED');
  if (status === 429) return snsError('SNS_RATE_LIMITED');
  return snsError('SNS_UPSTREAM_ERROR');
}

/** The only way out for requests of the extractors. Checks every hop before connecting. */
export class GuardedHttp {
  private readonly fetchImpl: SnsFetch;
  private readonly lookup: SnsLookup;

  constructor(options: { fetch?: SnsFetch; lookup?: SnsLookup } = {}) {
    this.fetchImpl = options.fetch ?? pinnedFetch;
    this.lookup = options.lookup ?? defaultLookup;
  }

  resolve(hostname: string): Promise<LookupAddress[]> {
    return resolvePublicAddresses(hostname, this.lookup);
  }

  /** Follows redirects by hand. `onRedirect` may end that early by returning true. */
  async request(
    startUrl: string,
    options: HttpRequestOptions,
    onRedirect: (url: URL) => boolean = () => false,
  ): Promise<{ response: Response; url: URL }> {
    let url = new URL(startUrl);
    const { host: firstHost } = url;
    for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
      if (
        (url.protocol !== 'https:' && url.protocol !== 'http:') ||
        url.username !== '' ||
        url.password !== '' ||
        url.port !== '' ||
        !isAllowedHost(url.hostname, options.allowedHosts)
      ) {
        throw snsError('SNS_URL_BLOCKED');
      }
      const addresses = await untilAborted(this.resolve(url.hostname), options.signal);

      const headers: Record<string, string> = {
        'user-agent': BROWSER_USER_AGENT,
        'accept-encoding': 'identity',
        ...options.headers,
      };
      if (options.cookie && url.protocol === 'https:' && url.host === firstHost) {
        headers.cookie = options.cookie;
      }
      let response: Response;
      try {
        response = await this.fetchImpl(url.href, {
          method: 'GET',
          redirect: 'manual',
          headers,
          signal: options.signal,
          addresses,
        });
      } catch {
        options.signal?.throwIfAborted();
        throw snsError('SNS_UPSTREAM_ERROR');
      }

      const location = response.headers.get('location');
      if (!REDIRECT_STATUSES.has(response.status) || location === null) return { response, url };
      await response.body?.cancel().catch(() => {});
      if (!URL.canParse(location, url.href)) throw snsError('SNS_UPSTREAM_ERROR');
      url = new URL(location, url);
      if (onRedirect(url)) return { response, url };
    }
    throw snsError('SNS_UPSTREAM_ERROR');
  }

  /** Reads an answer into memory, whatever its status is. */
  async getText(url: string, options: HttpRequestOptions): Promise<TextResponse> {
    const { response } = await this.request(url, options);
    const chunks: Uint8Array[] = [];
    let bytes = 0;
    try {
      for await (const chunk of (response.body ?? []) as AsyncIterable<Uint8Array>) {
        bytes += chunk.length;
        if (bytes > MAX_TEXT_BYTES) throw new Error('Answer is too long');
        chunks.push(chunk);
      }
    } catch {
      options.signal?.throwIfAborted();
      throw snsError('SNS_UPSTREAM_ERROR');
    }
    const text = Buffer.concat(chunks).toString('utf8');
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      json = undefined;
    }
    return { status: response.status, headers: response.headers, text, json };
  }

  /** Writes a media file and hashes it on the way. Leaves nothing behind when it fails. */
  async download(
    url: string,
    filePath: string,
    options: HttpRequestOptions & { budget: ByteBudget },
  ): Promise<DownloadedFile> {
    const { response } = await this.request(url, options);
    if (response.status !== 200 || !response.body) {
      await response.body?.cancel().catch(() => {});
      throw statusError(response.status);
    }
    const { budget, signal } = options;
    const hash = createHash('sha256');
    let size = 0;
    const meter = new Transform({
      transform(chunk: Buffer, _encoding, callback: TransformCallback) {
        try {
          budget.add(chunk.length);
        } catch (error) {
          callback(error as Error);
          return;
        }
        size += chunk.length;
        hash.update(chunk);
        callback(null, chunk);
      },
    });
    try {
      await pipeline(
        Readable.fromWeb(response.body as ReadableStream<Uint8Array>),
        meter,
        createWriteStream(filePath, { flags: 'wx' }),
        { signal },
      );
    } catch (error) {
      await fs.rm(filePath, { force: true }).catch(() => {});
      budget.release(size);
      signal?.throwIfAborted();
      throw error instanceof AppError ? error : snsError('SNS_UPSTREAM_ERROR');
    }
    return { size, sha256: hash.digest('hex'), contentType: response.headers.get('content-type') };
  }
}
