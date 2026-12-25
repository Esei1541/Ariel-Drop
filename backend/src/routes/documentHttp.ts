import fs from 'node:fs';
import path from 'node:path';
import type {} from '@fastify/multipart';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { BadRequestError, NotFoundError } from '../errors.js';
import type { DocumentService, DocumentSource, TemporaryDocument } from '../storage/documentService.js';
import { buildContentDisposition, parseRangeHeader } from '../storage/downloadUtils.js';
import { watchMultipartCompletion } from '../storage/multipartWatch.js';
import type { StagingSession } from '../types.js';

const PASSWORD_MAX_LENGTH = 1_000;
const unlockBodySchema = z.object({ password: z.string().min(1).max(PASSWORD_MAX_LENGTH) }).strict();

const DOCUMENT_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Content-Security-Policy': "default-src 'none'; sandbox",
};

/** `name.docx` becomes `name.pdf` once it is one. */
function shownName(originalName: string, contentType: string): string {
  if (contentType !== 'application/pdf' || /\.pdf$/i.test(originalName)) return originalName;
  return `${path.parse(originalName).name}.pdf`;
}

/** Sends the PDF or text to show for a stored document, whole or in part. */
export async function sendDocument(
  request: FastifyRequest,
  reply: FastifyReply,
  documents: DocumentService,
  source: DocumentSource,
  options: { etag: string; cacheControl: string },
): Promise<FastifyReply> {
  const { filePath, contentType } = await documents.open(source);
  const stat = await fs.promises.stat(filePath).catch(() => null);
  if (!stat?.isFile()) throw new NotFoundError('FILE_NOT_FOUND', 'File not found');
  const { size } = stat;
  const { etag, cacheControl } = options;
  const { range: rangeHeader, 'if-none-match': ifNoneMatch } = request.headers;

  reply.headers({
    ...DOCUMENT_HEADERS,
    'Accept-Ranges': 'bytes',
    ETag: etag,
    'Cache-Control': cacheControl,
  });
  if (rangeHeader === undefined && ifNoneMatch?.split(',').some((tag) => tag.trim() === etag)) {
    return reply.code(304).send();
  }

  // An empty text has no range to ask for, and is not an error either.
  const range = rangeHeader && size > 0 ? parseRangeHeader(rangeHeader, size) : 'ignore';
  if (range === 'unsatisfiable') {
    return reply
      .code(416)
      .headers({ 'Content-Range': `bytes */${size}`, 'Cache-Control': 'no-store' })
      .type('application/json; charset=utf-8')
      .send({
        error: { code: 'RANGE_NOT_SATISFIABLE', message: 'Requested range is not satisfiable' },
      });
  }

  reply.headers({
    'Content-Type': contentType,
    'Content-Disposition': buildContentDisposition(shownName(source.originalName, contentType), 'inline'),
  });
  if (size === 0) return reply.header('Content-Length', '0').send(Buffer.alloc(0));
  if (range === 'ignore') {
    return reply.header('Content-Length', String(size)).send(fs.createReadStream(filePath));
  }
  return reply
    .code(206)
    .headers({
      'Content-Range': `bytes ${range.start}-${range.end}/${size}`,
      'Content-Length': String(range.end - range.start + 1),
    })
    .send(fs.createReadStream(filePath, range));
}

/** Makes a PDF for one answer. Nothing of it stays, and it stops when the client leaves. */
async function sendTemporaryPdf(
  reply: FastifyReply,
  make: (signal: AbortSignal) => Promise<TemporaryDocument>,
): Promise<FastifyReply> {
  const disconnected = new AbortController();
  const onClose = () => disconnected.abort();
  reply.raw.once('close', onClose);
  let made: TemporaryDocument;
  try {
    made = await make(disconnected.signal);
  } catch (error) {
    // Nobody is left to read about it.
    if (disconnected.signal.aborted) return reply;
    throw error;
  } finally {
    reply.raw.off('close', onClose);
  }
  if (reply.raw.destroyed) {
    await made.dispose();
    return reply;
  }
  const { size } = await fs.promises.stat(made.filePath);
  const stream = fs.createReadStream(made.filePath);
  stream.once('close', () => void made.dispose());
  return reply
    .headers({
      ...DOCUMENT_HEADERS,
      'Content-Type': 'application/pdf',
      'Content-Length': String(size),
      'Cache-Control': 'no-store',
    })
    .send(stream);
}

export async function sendUnlockedDocument(
  request: FastifyRequest,
  reply: FastifyReply,
  documents: DocumentService,
  source: DocumentSource,
): Promise<FastifyReply> {
  const { password } = unlockBodySchema.parse(request.body);
  return sendTemporaryPdf(reply, (signal) => documents.unlock(source, password, signal));
}

/** Answers one uploaded file, which is not stored, with its PDF. */
export async function sendConvertedUpload(
  request: FastifyRequest,
  reply: FastifyReply,
  documents: DocumentService,
  session: StagingSession,
): Promise<FastifyReply> {
  try {
    if (!request.isMultipart()) {
      throw new BadRequestError('INVALID_CONTENT_TYPE', 'Content-Type must be multipart/form-data');
    }
    const watcher = watchMultipartCompletion(request);
    let password: string | null = null;
    try {
      for await (const part of request.parts()) {
        if (part.type === 'field') {
          if (part.fieldname === 'password') {
            const value = String(part.value ?? '');
            if (part.valueTruncated || value.length > PASSWORD_MAX_LENGTH) {
              throw new BadRequestError('INVALID_PASSWORD', 'The password is too long');
            }
            password = value || null;
          }
          continue;
        }
        if (session.files.length > 0) {
          part.file.destroy();
          throw new BadRequestError('TOO_MANY_FILES', 'Only one file can be converted at a time');
        }
        const staging = session.stageFileStream({
          stream: part.file,
          originalName: part.filename || 'file',
          mimeType: part.mimetype || 'application/octet-stream',
        });
        try {
          await Promise.race([staging, watcher.aborted]);
        } catch (error) {
          if (!part.file.destroyed) part.file.destroy(error as Error);
          await staging.catch(() => {});
          throw error;
        }
      }
      watcher.assertComplete();
    } finally {
      watcher.dispose();
    }
    const [file] = session.files;
    if (!file) throw new BadRequestError('EMPTY_BUNDLE', 'A file must be uploaded');
    return await sendTemporaryPdf(reply, (signal) =>
      documents.convertOnce(file.stagedFilePath, file.mimeType, file.originalName, password, signal),
    );
  } finally {
    await session.cleanup();
  }
}
