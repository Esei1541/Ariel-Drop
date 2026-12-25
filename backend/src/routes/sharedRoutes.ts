import fs from 'node:fs';
import { PassThrough } from 'node:stream';
import type {} from '@fastify/multipart';
import archiver from 'archiver';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { viewerIdOf } from '../auth/viewer.js';
import type { AppConfig } from '../config.js';
import { BadRequestError, NotFoundError, PayloadTooLargeError } from '../errors.js';
import { loadLatestAppRelease } from '../storage/appReleaseService.js';
import { DESKTOP_TARGETS, loadLatestDesktopRelease } from '../storage/desktopReleaseService.js';
import {
  buildContentDisposition,
  deduplicateZipNames,
  parseRangeHeader,
  sanitizeFilename,
  sanitizeMimeType,
} from '../storage/downloadUtils.js';
import { watchMultipartCompletion } from '../storage/multipartWatch.js';
import type { DocumentService } from '../storage/documentService.js';
import type { StorageRegistry } from '../storage/storageRegistry.js';
import type { StorageService } from '../storage/storageService.js';
import { isThumbnailCandidate } from '../storage/thumbnail.js';
import type { VideoService } from '../storage/videoService.js';
import { normalizeTags, parseTagsField } from '../tags.js';
import { type BundleStagingSession, type StagingSession, toBundleDto } from '../types.js';
import { sendConvertedUpload, sendDocument, sendUnlockedDocument } from './documentHttp.js';
import {
  sendVideoManifest,
  sendVideoPlaylist,
  sendVideoSegment,
  sendVideoStream,
} from './videoHttp.js';

export interface SharedRoutesDeps {
  storage: StorageService;
  storages: StorageRegistry;
  video: VideoService;
  documents: DocumentService;
  config: AppConfig;
}

const TITLE_MAX_LENGTH = 200;
const MEMO_MAX_LENGTH = 4000;
const IMMUTABLE_CACHE_CONTROL = 'private, max-age=31536000, immutable';

const keepFileIdsSchema = z.array(z.string());

const bookmarkedQuerySchema = z
  .enum(['true', 'false', '1', '0'])
  .optional()
  .transform((value) => value === 'true' || value === '1');

/** Requests of earlier app versions name no storage and mean the first one. */
const storageQuerySchema = z.object({ storageId: z.string().min(1).optional() });

const listQuerySchema = storageQuerySchema.extend({
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).max(Number.MAX_SAFE_INTEGER).default(0),
  q: z.string().trim().optional(),
  category: z.enum(['all', 'title', 'file', 'tag']).default('all'),
  bookmarked: bookmarkedQuerySchema,
});

const tagsQuerySchema = storageQuerySchema.extend({ bookmarked: bookmarkedQuerySchema });

const bookmarkBodySchema = z.object({ bookmarked: z.boolean() }).strict();

const batchDeleteBodySchema = z.object({
  ids: z.array(z.string().min(1)).min(1).max(200),
});

const desktopTargetSchema = z.enum(DESKTOP_TARGETS);

type IdParams = { Params: { id: string } };
type DesktopTargetParams = { Params: { target: string } };

async function statRegularFile(filePath: string): Promise<fs.Stats | null> {
  try {
    const stat = await fs.promises.stat(filePath);
    return stat.isFile() ? stat : null;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR') return null;
    throw err;
  }
}

function parseTextField(
  name: 'title' | 'memo',
  value: string,
  maxLength: number,
  truncated: boolean,
): string | null {
  const trimmed = value.trim();
  if (truncated || trimmed.length > maxLength) {
    throw new BadRequestError(
      name === 'title' ? 'TITLE_TOO_LONG' : 'MEMO_TOO_LONG',
      `${name} must be at most ${maxLength} characters`,
    );
  }
  return trimmed.length > 0 ? trimmed : null;
}

function parseKeepFileIds(value: string, truncated: boolean): string[] {
  const invalid = () =>
    new BadRequestError('INVALID_KEEP_FILES', 'keepFileIds must be a JSON array of file ids');
  if (truncated) throw invalid();
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    throw invalid();
  }
  const result = keepFileIdsSchema.safeParse(parsed);
  if (!result.success) throw invalid();
  return [...new Set(result.data)];
}

function sendReleaseFile(
  request: FastifyRequest,
  reply: FastifyReply,
  loaded: { release: { fileName: string; sha256: string }; filePath: string; size: number },
  contentType: string,
): FastifyReply {
  const { release, filePath, size } = loaded;
  const rangeHeader = request.headers.range;
  const range = rangeHeader ? parseRangeHeader(rangeHeader, size) : 'ignore';

  reply.headers({
    'Accept-Ranges': 'bytes',
    ETag: `"${release.sha256}"`,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });

  if (range === 'unsatisfiable') {
    return reply
      .code(416)
      .header('Content-Range', `bytes */${size}`)
      .type('application/json; charset=utf-8')
      .send({
        error: { code: 'RANGE_NOT_SATISFIABLE', message: 'Requested range is not satisfiable' },
      });
  }

  reply.headers({
    'Content-Type': contentType,
    'Content-Disposition': buildContentDisposition(release.fileName, 'attachment'),
  });

  if (range !== 'ignore') {
    const { start, end } = range;
    return reply
      .code(206)
      .headers({
        'Content-Range': `bytes ${start}-${end}/${size}`,
        'Content-Length': String(end - start + 1),
      })
      .send(fs.createReadStream(filePath, { start, end }));
  }

  return reply
    .code(200)
    .header('Content-Length', String(size))
    .send(fs.createReadStream(filePath));
}

export async function registerSharedRoutes(
  app: FastifyInstance,
  deps: SharedRoutesDeps,
): Promise<void> {
  const { storage, storages, video, documents, config } = deps;

  const findFile = (id: string) => storages.findFile(id)?.file ?? null;

  const findBundle = (id: string) => {
    const bundle = storages.getByBundle(id).bundles.getBundleById(id);
    if (!bundle) throw new NotFoundError('BUNDLE_NOT_FOUND', 'Bundle not found');
    return bundle;
  };

  const requestedStorage = (request: FastifyRequest) =>
    storages.resolve(storageQuerySchema.parse(request.query).storageId);

  app.get('/api/v1/storage', async (request) =>
    storage.getStorageStats(requestedStorage(request).record.id),
  );

  app.get('/api/v1/app/update', async (request, reply) => {
    const loaded = await loadLatestAppRelease(config.apkReleaseDir, request.log);
    reply.header('Cache-Control', 'no-store');
    if (!loaded) {
      return { available: false, release: null };
    }
    return { available: true, release: loaded.release };
  });

  app.get('/api/v1/app/update/apk', async (request, reply) => {
    const loaded = await loadLatestAppRelease(config.apkReleaseDir, request.log);
    if (!loaded) {
      throw new NotFoundError('APP_UPDATE_NOT_FOUND', 'No app update APK is available');
    }
    return sendReleaseFile(request, reply, loaded, 'application/vnd.android.package-archive');
  });

  app.get<DesktopTargetParams>('/api/v1/app/update/desktop/:target', async (request, reply) => {
    const target = desktopTargetSchema.parse(request.params.target);
    const loaded = await loadLatestDesktopRelease(config.apkReleaseDir, target, request.log);
    reply.header('Cache-Control', 'no-store');
    return { available: loaded !== null, release: loaded?.release ?? null };
  });

  app.get<DesktopTargetParams>(
    '/api/v1/app/update/desktop/:target/file',
    async (request, reply) => {
      const target = desktopTargetSchema.parse(request.params.target);
      const loaded = await loadLatestDesktopRelease(config.apkReleaseDir, target, request.log);
      if (!loaded) {
        throw new NotFoundError('APP_UPDATE_NOT_FOUND', 'No desktop app update is available');
      }
      return sendReleaseFile(request, reply, loaded, 'application/octet-stream');
    },
  );

  app.post(
    '/api/v1/bundles',
    { config: { allowUnsignedMultipart: true } },
    async (request, reply) => {
    if (!request.isMultipart()) {
      throw new BadRequestError('INVALID_CONTENT_TYPE', 'Content-Type must be multipart/form-data');
    }

    const storageId = requestedStorage(request).record.id;
    const stagingSession: StagingSession = await storage.createStagingSession(storageId);
    let watcher: ReturnType<typeof watchMultipartCompletion> | null = null;

    try {
      if (request.raw.destroyed && !request.raw.readableEnded) {
        throw new BadRequestError('INCOMPLETE_UPLOAD', 'Client disconnected before upload started');
      }
      watcher = watchMultipartCompletion(request);

      let title: string | null = null;
      let memo: string | null = null;
      let rawTags: string[] = [];

      for await (const part of request.parts()) {
        if (part.type === 'field') {
          const value = String(part.value ?? '');
          if (part.fieldname === 'title') {
            title = parseTextField('title', value, TITLE_MAX_LENGTH, part.valueTruncated);
          } else if (part.fieldname === 'memo') {
            memo = parseTextField('memo', value, MEMO_MAX_LENGTH, part.valueTruncated);
          } else if (part.fieldname === 'tags') {
            const fieldTags = parseTagsField(value, part.valueTruncated);
            // Refuses bad tags right away instead of after all the files that follow.
            normalizeTags(fieldTags);
            rawTags = rawTags.concat(fieldTags);
          }
        } else {
          const staging = stagingSession.stageFileStream({
            stream: part.file,
            originalName: part.filename || 'file',
            mimeType: part.mimetype || 'application/octet-stream',
          });
          try {
            await Promise.race([staging, watcher.aborted]);
          } catch (err) {
            // Unblock the consumer and let it settle before the session is removed.
            if (!part.file.destroyed) part.file.destroy(err as Error);
            let timer: NodeJS.Timeout | undefined;
            await Promise.race([
              staging.catch(() => {}),
              new Promise<void>((resolve) => {
                timer = setTimeout(resolve, 5_000);
              }),
            ]);
            clearTimeout(timer);
            throw err;
          }
          if (part.file.truncated) {
            throw new PayloadTooLargeError(
              'BUNDLE_EXCEEDS_MAX_STORAGE',
              'Upload exceeds the maximum storage size',
            );
          }
        }
      }

      watcher.assertComplete();

      if (stagingSession.files.length === 0) {
        throw new BadRequestError('EMPTY_BUNDLE', 'At least one file must be uploaded');
      }

      const result = await storage.commitBundle({
        storageId,
        stagingSession,
        title,
        memo,
        tags: normalizeTags(rawTags),
        uploadedByDeviceId: request.authenticatedDevice?.id ?? null,
        viewerId: viewerIdOf(request),
      });

      return reply.code(201).send({
        bundle: toBundleDto(result.bundle),
        evictedBundleIds: result.evictedBundleIds,
        storage: result.storage,
      });
    } catch (err) {
      // Discard whatever the client is still sending so it can read the error response.
      request.raw.unpipe();
      request.raw.resume();
      if (
        err instanceof PayloadTooLargeError ||
        (typeof (err as { statusCode?: unknown })?.statusCode === 'number' &&
          (err as { statusCode: number }).statusCode === 413)
      ) {
        reply.header('Connection', 'close');
      }
      await stagingSession.cleanup();
      throw err;
    } finally {
      watcher?.dispose();
    }
  });

  app.patch<IdParams>(
    '/api/v1/bundles/:id',
    { config: { allowUnsignedMultipart: true } },
    async (request, reply) => {
      if (!request.isMultipart()) {
        throw new BadRequestError('INVALID_CONTENT_TYPE', 'Content-Type must be multipart/form-data');
      }

      const bundleId = request.params.id;
      // Refuses an unknown bundle or storage before any file is received.
      const { record: source } = storages.getByBundle(bundleId);
      const { storageId: requestedId } = storageQuerySchema.parse(request.query);
      const storageId = storages.get(requestedId ?? source.id).record.id;
      const stagingSession: BundleStagingSession = await storage.createStagingSession(storageId);
      let watcher: ReturnType<typeof watchMultipartCompletion> | null = null;

      try {
        if (request.raw.destroyed && !request.raw.readableEnded) {
          throw new BadRequestError('INCOMPLETE_UPLOAD', 'Client disconnected before upload started');
        }
        watcher = watchMultipartCompletion(request);

        // Fields that are not sent stay undefined and leave the stored value as it is.
        let title: string | null | undefined;
        let memo: string | null | undefined;
        let rawTags: string[] | undefined;
        let keepFileIds: string[] | undefined;

        for await (const part of request.parts()) {
          if (part.type === 'field') {
            const value = String(part.value ?? '');
            if (part.fieldname === 'title') {
              title = parseTextField('title', value, TITLE_MAX_LENGTH, part.valueTruncated);
            } else if (part.fieldname === 'memo') {
              memo = parseTextField('memo', value, MEMO_MAX_LENGTH, part.valueTruncated);
            } else if (part.fieldname === 'tags') {
              const fieldTags = parseTagsField(value, part.valueTruncated);
              normalizeTags(fieldTags);
              rawTags = (rawTags ?? []).concat(fieldTags);
            } else if (part.fieldname === 'keepFileIds') {
              keepFileIds = parseKeepFileIds(value, part.valueTruncated);
              // Looked up again, as the storage may have been deleted since the request began.
              const { keptFiles } = storages
                .getByBundle(bundleId)
                .bundles.splitBundleFiles(bundleId, keepFileIds);
              // Kept files use up part of the size limit of the files still to come.
              stagingSession.reserveKeptBytes(keptFiles.reduce((sum, file) => sum + file.size, 0));
            }
          } else {
            const staging = stagingSession.stageFileStream({
              stream: part.file,
              originalName: part.filename || 'file',
              mimeType: part.mimetype || 'application/octet-stream',
            });
            try {
              await Promise.race([staging, watcher.aborted]);
            } catch (err) {
              // Unblock the consumer and let it settle before the session is removed.
              if (!part.file.destroyed) part.file.destroy(err as Error);
              let timer: NodeJS.Timeout | undefined;
              await Promise.race([
                staging.catch(() => {}),
                new Promise<void>((resolve) => {
                  timer = setTimeout(resolve, 5_000);
                }),
              ]);
              clearTimeout(timer);
              throw err;
            }
            if (part.file.truncated) {
              throw new PayloadTooLargeError(
                'BUNDLE_EXCEEDS_MAX_STORAGE',
                'Upload exceeds the maximum storage size',
              );
            }
          }
        }

        watcher.assertComplete();

        if (keepFileIds === undefined) {
          throw new BadRequestError('INVALID_KEEP_FILES', 'keepFileIds is required');
        }
        if (keepFileIds.length + stagingSession.files.length === 0) {
          throw new BadRequestError('EMPTY_BUNDLE', 'A bundle must keep or add at least one file');
        }

        const result = await storage.updateBundle({
          bundleId,
          storageId,
          stagingSession,
          keepFileIds,
          title,
          memo,
          tags: rawTags === undefined ? undefined : normalizeTags(rawTags),
          uploadedByDeviceId: request.authenticatedDevice?.id ?? null,
          viewerId: viewerIdOf(request),
        });

        return reply.code(200).send({
          bundle: toBundleDto(result.bundle),
          evictedBundleIds: result.evictedBundleIds,
          storage: result.storage,
        });
      } catch (err) {
        // Discard whatever the client is still sending so it can read the error response.
        request.raw.unpipe();
        request.raw.resume();
        if (
          err instanceof PayloadTooLargeError ||
          (typeof (err as { statusCode?: unknown })?.statusCode === 'number' &&
            (err as { statusCode: number }).statusCode === 413)
        ) {
          reply.header('Connection', 'close');
        }
        await stagingSession.cleanup();
        throw err;
      } finally {
        watcher?.dispose();
      }
    },
  );

  app.get('/api/v1/bundles', async (request) => {
    const { storageId, limit, offset, q, category, bookmarked } = listQuerySchema.parse(
      request.query,
    );
    const { bundles } = storages.resolve(storageId);
    const result = bundles.listBundles({ limit, offset, q, category, bookmarkedOnly: bookmarked });
    return { items: result.items.map(toBundleDto), total: result.total, limit, offset };
  });

  app.get('/api/v1/tags', async (request) => {
    const { storageId, bookmarked } = tagsQuerySchema.parse(request.query);
    const { bundles } = storages.resolve(storageId);
    return { tags: bundles.listTagCounts({ bookmarkedOnly: bookmarked }) };
  });

  app.post('/api/v1/bundles/batch-delete', async (request) => {
    const { ids } = batchDeleteBodySchema.parse(request.body);
    const { deletedIds, storage: stats } = await storage.deleteBundles(
      [...new Set(ids)],
      requestedStorage(request).record.id,
    );
    return { deletedIds, deletedCount: deletedIds.length, storage: stats };
  });

  app.patch<IdParams>('/api/v1/bundles/:id/bookmark', async (request) => {
    const { bookmarked } = bookmarkBodySchema.parse(request.body);
    const result = await storage.setBundleBookmark(request.params.id, bookmarked);
    if (!result) throw new NotFoundError('BUNDLE_NOT_FOUND', 'Bundle not found');
    return { bundle: toBundleDto(result.bundle), storage: result.storage };
  });

  app.get<IdParams>('/api/v1/bundles/:id', async (request) => {
    const bundle = findBundle(request.params.id);
    return { bundle: toBundleDto(bundle) };
  });

  app.delete<IdParams>('/api/v1/bundles/:id', async (request) => {
    const { id } = request.params;
    const stats = await storage.deleteBundle(id);
    if (!stats) throw new NotFoundError('BUNDLE_NOT_FOUND', 'Bundle not found');
    return { deleted: true, id, storage: stats };
  });

  app.get<IdParams>('/api/v1/files/:id/download', async (request, reply) => {
    const file = findFile(request.params.id);
    if (!file) throw new NotFoundError('FILE_NOT_FOUND', 'File not found');

    const filePath = storage.resolveFilePath(file.storageKey);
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
  });

  app.get<IdParams>('/api/v1/files/:id/thumb', async (request, reply) => {
    const file = findFile(request.params.id);
    const thumbKey = file ? await storage.resolveOrCreateThumbKey(file) : null;
    if (!file || !thumbKey) {
      throw new NotFoundError('THUMBNAIL_NOT_FOUND', 'Thumbnail not found');
    }

    const thumbPath = storage.resolveThumbPath(thumbKey);
    const thumbStat = await statRegularFile(thumbPath);
    if (!thumbStat) {
      throw new NotFoundError('THUMBNAIL_NOT_FOUND', 'Thumbnail not found');
    }

    return reply
      .code(200)
      .headers({
        'Content-Type': 'image/webp',
        'Content-Length': String(thumbStat.size),
        ETag: `"thumb-${file.sha256}"`,
        'Cache-Control': 'private, max-age=31536000, immutable',
        'X-Content-Type-Options': 'nosniff',
      })
      .send(fs.createReadStream(thumbPath));
  });

  app.get<IdParams>('/api/v1/files/:id/preview', async (request, reply) => {
    const file = findFile(request.params.id);
    if (!file) throw new NotFoundError('FILE_NOT_FOUND', 'File not found');
    if (!isThumbnailCandidate(file.mimeType)) {
      throw new NotFoundError('PREVIEW_NOT_FOUND', 'Preview not available for this file');
    }

    const resolved = await storage.resolveOrCreatePreview(file);
    if (!resolved) throw new NotFoundError('PREVIEW_NOT_FOUND', 'Preview not available for this file');

    const etag = `"preview-${file.sha256}"`;
    const ifNoneMatch = request.headers['if-none-match'];
    if (typeof ifNoneMatch === 'string' && ifNoneMatch.split(',').some((t) => t.trim() === etag)) {
      return reply
        .code(304)
        .headers({
          ETag: etag,
          'Cache-Control': 'private, max-age=31536000, immutable',
        })
        .send();
    }

    reply.code(200).headers({
      'Content-Type': resolved.contentType,
      'Content-Length': String(resolved.size),
      ETag: etag,
      'Cache-Control': 'private, max-age=31536000, immutable',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; sandbox",
    });
    if (resolved.size === 0) return reply.send(Buffer.alloc(0));
    return reply.send(fs.createReadStream(resolved.filePath));
  });

  const findDocument = (fileId: string) => {
    const file = findFile(fileId);
    if (!file) throw new NotFoundError('FILE_NOT_FOUND', 'File not found');
    return { file, source: storage.documentSourceOf(file) };
  };

  // A HEAD request would convert a document only to discard it.
  app.get<IdParams>(
    '/api/v1/files/:id/document',
    { exposeHeadRoute: false },
    async (request, reply) => {
      const { file, source } = findDocument(request.params.id);
      return sendDocument(request, reply, documents, source, {
        etag: `"document-${file.sha256}"`,
        cacheControl: IMMUTABLE_CACHE_CONTROL,
      });
    },
  );

  app.post<IdParams>('/api/v1/files/:id/document/unlock', async (request, reply) =>
    sendUnlockedDocument(request, reply, documents, findDocument(request.params.id).source),
  );

  // Previews an office or locked file that was picked but not uploaded yet.
  app.post(
    '/api/v1/documents/convert',
    { config: { allowUnsignedMultipart: true } },
    async (request, reply) => {
      const session = await storage.createStagingSession(requestedStorage(request).record.id);
      return sendConvertedUpload(request, reply, documents, session);
    },
  );

  const findVideo = (fileId: string) => {
    const file = findFile(fileId);
    if (!file) throw new NotFoundError('FILE_NOT_FOUND', 'File not found');
    return { file, source: storage.videoSourceOf(file) };
  };

  app.get<IdParams>('/api/v1/files/:id/video/manifest', async (request, reply) => {
    const { file, source } = findVideo(request.params.id);
    return sendVideoManifest(request, reply, video, source, `/api/v1/files/${file.id}/video`);
  });

  app.get<IdParams>('/api/v1/files/:id/video/stream', async (request, reply) => {
    const { file, source } = findVideo(request.params.id);
    return sendVideoStream(request, reply, source, {
      etag: `"video-${file.sha256}"`,
      cacheControl: IMMUTABLE_CACHE_CONTROL,
      chunkBytes: config.videoStreamChunkBytes,
    });
  });

  // A HEAD request would start an encoder only to discard its output.
  app.get<IdParams>(
    '/api/v1/files/:id/video/hls/:quality/index.m3u8',
    { exposeHeadRoute: false },
    async (request, reply) =>
      sendVideoPlaylist(request, reply, video, findVideo(request.params.id).source),
  );

  app.get<IdParams>(
    '/api/v1/files/:id/video/hls/:quality/:segment',
    { exposeHeadRoute: false },
    async (request, reply) =>
      sendVideoSegment(
        request,
        reply,
        video,
        findVideo(request.params.id).source,
        IMMUTABLE_CACHE_CONTROL,
      ),
  );

  app.get<IdParams>(
    '/api/v1/bundles/:id/archive',
    // An auto-generated HEAD route would compress the whole bundle only to discard it.
    { exposeHeadRoute: false },
    async (request, reply) => {
      const bundle = findBundle(request.params.id);

      const paths = bundle.files.map((f) => storage.resolveFilePath(f.storageKey));
      for (const filePath of paths) {
        if (!(await statRegularFile(filePath))) {
          throw new NotFoundError('FILE_NOT_FOUND', 'One or more files in the bundle are missing');
        }
      }

      const names = deduplicateZipNames(bundle.files.map((f) => f.originalName));
      const baseArchiveName =
        sanitizeFilename(bundle.title || `bundle-${bundle.id.slice(0, 8)}`).replace(/\.zip$/i, '') ||
        `bundle-${bundle.id.slice(0, 8)}`;
      const archiveName = `${baseArchiveName}.zip`;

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
        .headers({
          'Content-Type': 'application/zip',
          'Content-Disposition': buildContentDisposition(archiveName, 'attachment'),
          'X-Content-Type-Options': 'nosniff',
        })
        .send(passThrough);
    },
  );
}
