import fs from 'node:fs';
import path from 'node:path';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { ForbiddenError, NotFoundError } from '../errors.js';
import { DEFAULT_SHARE_PATH, type ShareAddressService, VERIFY_SEGMENT } from '../share/shareAddress.js';
import { type ShareService, isShareCode } from '../share/shareService.js';
import { parseRangeHeader } from '../storage/downloadUtils.js';
import type { StorageService } from '../storage/storageService.js';
import { archiveHeaders, findArchivePaths, sendBundleArchive, sendStoredFile } from './bundleHttp.js';

const PAGE_CSP = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "font-src 'self'",
  "img-src 'self' data:",
  "connect-src 'self'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ');

const ASSET_TYPES: Record<string, string> = {
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
};

const MAX_BODY_BYTES = 4096;

const unlockBodySchema = z.object({ password: z.string().max(200) }).strict();

type CodeParams = { Params: { code: string } };
type AssetParams = { Params: { code: string; name: string } };
type TicketParams = { Params: { code: string; ticket: string } };

/** Paths of the server itself, below which only what looks like a link belongs to one. */
const SERVER_PATHS = /^\/(?:api|assets|healthz)(?:\/|$)/;

/**
 * Maps the path of a share page to the one its routes are registered at. A link starts with the
 * path of the owner's address, and proxies may cut a path off before they pass a request on.
 */
export function createShareUrlRewriter(
  addresses: ShareAddressService,
  options: { allowBareCode: boolean },
): (request: { url?: string }) => string {
  return ({ url = '/' }) => {
    // The address that is being checked is not saved yet, so its path is still unknown.
    const nonce = /\/_verify\/([\w-]+)$/.exec(url)?.[1];
    if (nonce !== undefined && addresses.proofFor(nonce) !== null) {
      return `${DEFAULT_SHARE_PATH}/${VERIFY_SEGMENT}/${nonce}`;
    }
    const prefixes = new Set<string>();
    if (addresses.customPath !== null) prefixes.add(addresses.customPath);
    if (options.allowBareCode) prefixes.add('');
    for (const prefix of prefixes) {
      if (prefix === DEFAULT_SHARE_PATH || !url.startsWith(`${prefix}/`)) continue;
      const rest = url.slice(prefix.length + 1);
      const segment = rest.split(/[/?]/, 1)[0]!;
      const ownPath = prefix !== '' && !SERVER_PATHS.test(prefix);
      if (isShareCode(segment) || (ownPath && segment !== '')) return `${DEFAULT_SHARE_PATH}/${rest}`;
    }
    return url;
  };
}

/** How much of a file the answer to a request holds, from 0 to 1. */
function requestedPart(request: FastifyRequest, size: number): number {
  const range = request.headers.range ? parseRangeHeader(request.headers.range, size) : 'ignore';
  if (range === 'unsatisfiable') return 0;
  return range === 'ignore' ? 1 : (range.end - range.start + 1) / size;
}

function accessCookie(code: string): string {
  return `ariel_share_${code}`;
}

function readCookie(request: FastifyRequest, name: string): string | undefined {
  for (const pair of (request.headers.cookie ?? '').split(';')) {
    const split = pair.indexOf('=');
    if (split > 0 && pair.slice(0, split).trim() === name) return pair.slice(split + 1).trim();
  }
  return undefined;
}

/**
 * The pages behind share links. Open to anyone who has a link, so nothing here may tell whether a
 * link ever existed, or what is in a bundle before its password was given.
 */
export async function registerPublicShareRoutes(
  app: FastifyInstance,
  deps: {
    shares: ShareService;
    storage: StorageService;
    pageDir: string | null;
    /** Only the external listener shows that a share address leads to it. */
    addresses: ShareAddressService | null;
  },
): Promise<void> {
  const { shares, storage, pageDir, addresses } = deps;
  const base = `${DEFAULT_SHARE_PATH}/:code`;

  app.addHook('onRequest', async (request, reply) => {
    reply.headers({
      'Cache-Control': 'no-store',
      'Referrer-Policy': 'no-referrer',
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      'X-Robots-Tag': 'noindex, nofollow',
    });
    // Other sites cannot add a header of their own without asking first.
    if (request.method === 'POST' && request.headers['x-ariel-share'] !== '1') {
      throw new ForbiddenError('SHARE_HEADER_REQUIRED', 'Missing X-Ariel-Share header');
    }
  });

  const accessOf = (request: FastifyRequest<CodeParams>) =>
    readCookie(request, accessCookie(request.params.code));

  /** The page finds its files and requests below the link, wherever a proxy has put it. */
  const sendPage = async (request: FastifyRequest<CodeParams>, reply: FastifyReply) => {
    const { code } = request.params;
    const html = code && pageDir && (await readOptional(path.join(pageDir, 'index.html')));
    if (!html) throw new NotFoundError('NOT_FOUND', 'Not Found');
    const pathname = request.url.split('?', 1)[0]!;
    const href = pathname.endsWith('/') ? './' : `./${encodeURIComponent(code)}/`;
    return reply
      .headers({ 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': PAGE_CSP })
      .send(html.toString('utf8').replace('<head>', `<head>\n    <base href="${href}" />`));
  };

  if (addresses) {
    app.get<{ Params: { nonce: string } }>(
      `${DEFAULT_SHARE_PATH}/${VERIFY_SEGMENT}/:nonce`,
      async (request, reply) => {
        const proof = addresses.proofFor(request.params.nonce);
        if (proof === null) throw new NotFoundError('NOT_FOUND', 'Not Found');
        return reply.type('text/plain; charset=utf-8').send(proof);
      },
    );
  }

  app.get<CodeParams>(base, sendPage);
  app.get<CodeParams>(`${base}/`, sendPage);

  app.get<AssetParams>(`${base}/assets/:name`, async (request, reply) => {
    const { name } = request.params;
    const type = ASSET_TYPES[path.extname(name)];
    const content =
      pageDir && type && /^[\w-][\w.-]*$/.test(name)
        ? await readOptional(path.join(pageDir, 'assets', name))
        : null;
    if (!content) throw new NotFoundError('NOT_FOUND', 'Not Found');
    return reply
      .headers({ 'Content-Type': type, 'Cache-Control': 'public, max-age=31536000, immutable' })
      .send(content);
  });

  app.get<CodeParams>(`${base}/info`, async (request) =>
    shares.info(request.params.code, accessOf(request)),
  );

  app.post<CodeParams>(
    `${base}/unlock`,
    { bodyLimit: MAX_BODY_BYTES },
    async (request, reply) => {
      const { code } = request.params;
      const { password } = unlockBodySchema.parse(request.body);
      const { accessToken, info } = await shares.unlock(code, password, request.ip);
      if (accessToken !== null) {
        // Without a path the browser keeps the cookie to this link, as it sees its address.
        reply.header(
          'Set-Cookie',
          `${accessCookie(code)}=${accessToken}; HttpOnly; SameSite=Lax` +
            (request.protocol === 'https' ? '; Secure' : ''),
        );
      }
      return info;
    },
  );

  app.post<CodeParams>(`${base}/download`, { bodyLimit: MAX_BODY_BYTES }, async (request) => {
    const { code } = request.params;
    const access = accessOf(request);
    // A bundle that cannot be sent must not cost the visitor a download.
    await findArchivePaths(storage, shares.getDownloadable(code, access));
    const { ticket, remaining } = shares.startDownload(code, access);
    return { path: `file/${ticket}`, remaining };
  });

  app.route<TicketParams>({
    method: ['GET', 'HEAD'],
    url: `${base}/file/:ticket`,
    handler: async (request, reply) => {
      const { code, ticket } = request.params;
      const { shareId, bundle } = shares.redeem(code, ticket);
      // An uploaded page must not run here, should a browser show it instead of saving it.
      reply.header('Content-Security-Policy', "default-src 'none'; sandbox");

      const single = bundle.files.length === 1 ? bundle.files[0]! : null;
      if (request.method === 'HEAD') {
        if (!single) return reply.headers(archiveHeaders(bundle)).send();
        return sendStoredFile(request, reply, single, storage.resolveFilePath(single.storageKey));
      }

      const paths = await findArchivePaths(storage, bundle);
      // A ZIP is always sent from its beginning.
      const refund = shares.charge(ticket, single ? requestedPart(request, single.size) : 1);
      const { socket } = reply.raw;
      const writtenBefore = socket?.bytesWritten ?? 0;
      reply.raw.once('close', () => {
        if (reply.raw.writableFinished) return;
        refund(((socket?.bytesWritten ?? 0) - writtenBefore) / Math.max(1, bundle.totalSize));
      });
      shares.trackDownload(shareId, reply.raw);
      reply.raw.once('finish', () => {
        const sent = /^bytes \d+-(\d+)\/(\d+)$/.exec(String(reply.getHeader('content-range') ?? ''));
        const complete =
          reply.statusCode === 200 || (sent !== null && Number(sent[1]) + 1 === Number(sent[2]));
        if (complete) shares.finishTicket(ticket);
      });
      return single
        ? sendStoredFile(request, reply, single, paths[0]!)
        : sendBundleArchive(request, reply, bundle, paths);
    },
  });
}

async function readOptional(file: string): Promise<Buffer | null> {
  try {
    return await fs.promises.readFile(file);
  } catch (err) {
    if (['ENOENT', 'ENOTDIR', 'EISDIR'].includes((err as NodeJS.ErrnoException).code ?? '')) {
      return null;
    }
    throw err;
  }
}
