import fs from 'node:fs';
import { PassThrough } from 'node:stream';
import archiver from 'archiver';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { NotFoundError } from '../errors.js';
import {
  buildContentDisposition,
  deduplicateZipNames,
  parseRangeHeader,
  sanitizeFilename,
  sanitizeMimeType,
} from '../storage/downloadUtils.js';
import type { StorageService } from '../storage/storageService.js';
import type { BundleWithFiles, FileRecord } from '../types.js';

export async function statRegularFile(filePath: string): Promise<fs.Stats | null> {
  try {
    const stat = await fs.promises.stat(filePath);
    return stat.isFile() ? stat : null;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR') return null;
    throw err;
  }
}

/** Sends a file as it was uploaded, or the part of it that was asked for. */
export async function sendStoredFile(
  request: FastifyRequest,
  reply: FastifyReply,
  file: Pick<FileRecord, 'originalName' | 'mimeType' | 'sha256'>,
  filePath: string,
): Promise<FastifyReply> {
  const stat = await statRegularFile(filePath);
  if (!stat) throw new NotFoundError('FILE_NOT_FOUND', 'File not found');

  const rangeHeader = request.headers.range;
  const range = rangeHeader ? parseRangeHeader(rangeHeader, stat.size) : 'ignore';

  reply.headers({
    'Accept-Ranges': 'bytes',
    ETag: `"${file.sha256}"`,
    'X-Content-Type-Options': 'nosniff',
  });

  if (range === 'unsatisfiable') {
    return reply
      .code(416)
      .header('Content-Range', `bytes */${stat.size}`)
      .type('application/json; charset=utf-8')
      .send({
        error: { code: 'RANGE_NOT_SATISFIABLE', message: 'Requested range is not satisfiable' },
      });
  }

  reply.headers({
    'Content-Type': sanitizeMimeType(file.mimeType),
    'Content-Disposition': buildContentDisposition(file.originalName, 'attachment'),
  });

  if (range !== 'ignore') {
    const { start, end } = range;
    return reply
      .code(206)
      .headers({
        'Content-Range': `bytes ${start}-${end}/${stat.size}`,
        'Content-Length': String(end - start + 1),
      })
      .send(fs.createReadStream(filePath, { start, end }));
  }

  reply.code(200).header('Content-Length', String(stat.size));
  if (stat.size === 0) return reply.send(Buffer.alloc(0));
  return reply.send(fs.createReadStream(filePath));
}

/** Where the files of a bundle are. Throws when one is missing. */
export async function findArchivePaths(
  storage: StorageService,
  bundle: BundleWithFiles,
): Promise<string[]> {
  const paths = bundle.files.map((f) => storage.resolveFilePath(f.storageKey));
  for (const filePath of paths) {
    if (!(await statRegularFile(filePath))) {
      throw new NotFoundError('FILE_NOT_FOUND', 'One or more files in the bundle are missing');
    }
  }
  return paths;
}

export function archiveHeaders(bundle: BundleWithFiles): Record<string, string> {
  const fallback = `bundle-${bundle.id.slice(0, 8)}`;
  const baseName = sanitizeFilename(bundle.title || fallback).replace(/\.zip$/i, '') || fallback;
  return {
    'Content-Type': 'application/zip',
    'Content-Disposition': buildContentDisposition(`${baseName}.zip`, 'attachment'),
    'X-Content-Type-Options': 'nosniff',
  };
}

/** Sends the files as a ZIP that is made while it is sent. */
export function sendBundleArchive(
  request: FastifyRequest,
  reply: FastifyReply,
  bundle: BundleWithFiles,
  paths: string[],
): FastifyReply {
  const names = deduplicateZipNames(bundle.files.map((f) => f.originalName));
  const archive = archiver('zip', { zlib: { level: 1 } });
  const passThrough = new PassThrough();

  let stopped = false;
  const stopArchive = () => {
    if (stopped) return;
    stopped = true;
    archive.abort();
    // abort() only takes effect once the in-flight entry finishes, so keep the
    // output draining; otherwise it stalls on backpressure with a file open.
    archive.unpipe(passThrough);
    archive.resume();
  };
  const fail = (err: Error) => {
    request.log.error({ err, bundleId: bundle.id }, 'archive stream failed');
    stopArchive();
    if (passThrough.listenerCount('error') > 0) {
      passThrough.destroy(err);
    } else {
      passThrough.destroy();
    }
  };

  archive.on('error', fail);
  // archiver reports an unreadable entry as a warning and would otherwise skip it,
  // producing a valid-looking ZIP with files missing.
  archive.on('warning', fail);
  passThrough.once('close', () => {
    if (!passThrough.readableEnded) stopArchive();
  });

  // IncomingMessage can emit 'close' as soon as its (empty) body is consumed, so
  // only treat it as a disconnect when the connection itself is gone.
  request.raw.once('close', () => {
    if (!reply.raw.writableFinished && (reply.raw.destroyed || request.raw.socket?.destroyed)) {
      passThrough.destroy();
      stopArchive();
    }
  });
  reply.raw.once('close', () => {
    if (!reply.raw.writableFinished) {
      passThrough.destroy();
      stopArchive();
    }
  });

  archive.pipe(passThrough);
  paths.forEach((filePath, index) => {
    archive.file(filePath, { name: names[index] ?? `file-${index + 1}` });
  });

  // Defer finalize until the next tick so Fastify attaches error listeners to passThrough first.
  setImmediate(() => {
    if (!stopped) {
      void archive.finalize().catch(fail);
    }
  });

  return reply
    .headers(archiveHeaders(bundle))
    .send(passThrough);
}
