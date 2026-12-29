import fs from 'node:fs';
import type {} from '@fastify/multipart';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { AppConfig } from '../config.js';
import type { ArielDatabase } from '../db/database.js';
import {
  AppError,
  BadRequestError,
  ForbiddenError,
  NotFoundError,
  PayloadTooLargeError,
} from '../errors.js';
import type { DirectEventHub } from '../push/directEventHub.js';
import type { FcmSender } from '../push/fcmSender.js';
import type { DirectTransferStorageService } from '../storage/directTransferStorage.js';
import type { StorageRegistry } from '../storage/storageRegistry.js';
import type { StorageService } from '../storage/storageService.js';
import {
  buildContentDisposition,
  parseRangeHeader,
  sanitizeMimeType,
} from '../storage/downloadUtils.js';
import { watchMultipartCompletion } from '../storage/multipartWatch.js';
import type { DocumentService } from '../storage/documentService.js';
import { isThumbnailCandidate } from '../storage/thumbnail.js';
import type { VideoService } from '../storage/videoService.js';
import type { SnsStagingService } from '../sns/stagingService.js';
import { UploadSources } from '../sns/uploadSources.js';
import {
  type DirectTransferInboxResponse,
  type PushDispatchStatus,
  type StagedFileInfo,
  toDirectTransferDto,
  toDirectTransferTargetDto,
} from '../types.js';
import { sendDocument, sendUnlockedDocument } from './documentHttp.js';
import {
  sendVideoManifest,
  sendVideoPlaylist,
  sendVideoSegment,
  sendVideoStream,
} from './videoHttp.js';

export interface DirectTransferRoutesDeps {
  db: ArielDatabase;
  storages: StorageRegistry;
  storage: StorageService;
  directStorage: DirectTransferStorageService;
  video: VideoService;
  documents: DocumentService;
  sns: SnsStagingService;
  fcmSender: FcmSender;
  eventHub: DirectEventHub;
  config: AppConfig;
  nowProvider?: () => number;
}

type IdParams = { Params: { id: string } };
type FileParams = { Params: { id: string; fileId: string } };

const ackBodySchema = z.object({
  verifiedFiles: z
    .array(
      z.object({
        fileId: z.string().trim().min(1).max(128),
        sha256: z
          .string()
          .trim()
          .regex(/^[0-9a-fA-F]{64}$/, 'sha256 must be a 64-character hex string'),
      }),
    )
    .min(1),
});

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

function requireAuthenticatedDevice(request: FastifyRequest) {
  const device = request.authenticatedDevice;
  if (!device) {
    throw new ForbiddenError(
      'DEVICE_AUTH_REQUIRED',
      'This endpoint requires authenticated device credentials',
    );
  }
  return device;
}

const sourceFileIdsSchema = z.array(z.string().trim().min(1).max(128));

function parseSourceFileIds(value: string, truncated: boolean): string[] {
  const invalid = () =>
    new BadRequestError('INVALID_SOURCE_FILES', 'sourceFileIds must be a JSON array of unique file ids');
  if (truncated) throw invalid();
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    throw invalid();
  }
  const result = sourceFileIdsSchema.safeParse(parsed);
  if (!result.success) throw invalid();
  const unique = new Set(result.data);
  if (unique.size !== result.data.length) throw invalid();
  return result.data;
}

export async function registerDirectTransferRoutes(
  app: FastifyInstance,
  deps: DirectTransferRoutesDeps,
): Promise<void> {
  const { db, storages, storage, directStorage, video, documents, sns, fcmSender, eventHub, config } =
    deps;
  const now = deps.nowProvider ?? Date.now;

  app.get('/api/v1/direct-transfers/targets', async (request) => {
    const excludeId = request.authenticatedDevice?.id ?? null;
    const devices = db.listApprovedDevices(excludeId);
    return {
      items: devices.map(toDirectTransferTargetDto),
    };
  });

  app.get('/api/v1/direct-transfers/storage', async () => directStorage.getStorageStats());

  app.get('/api/v1/direct-transfers/pending', async (request) => {
    const device = requireAuthenticatedDevice(request);
    await directStorage.purgeExpired();
    const items = db.listPendingDirectTransfersForDevice(device.id, now());
    return { items: items.map(toDirectTransferDto) };
  });

  app.get(
    '/api/v1/direct-transfers/inbox',
    async (request): Promise<DirectTransferInboxResponse> => {
      const device = requireAuthenticatedDevice(request);
      await directStorage.purgeExpired();
      const historyLimit = config.directTransferHistoryLimit;
      return {
        pending: db.listInboxPendingDirectTransfers(device.id, now()).map(toDirectTransferDto),
        history: db.listDirectTransferHistory(device.id, historyLimit).map(toDirectTransferDto),
        historyLimit,
      };
    },
  );

  app.get(
    '/api/v1/direct-transfers/events',
    { exposeHeadRoute: false },
    async (request, reply) => {
      const device = requireAuthenticatedDevice(request);
      reply.hijack();
      reply.raw.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
      });
      const cleanup = eventHub.subscribe(device.id, reply.raw);
      reply.raw.once('close', cleanup);
      request.raw.once('close', () => {
        if (reply.raw.destroyed || reply.raw.writableEnded || request.raw.socket?.destroyed) {
          cleanup();
        }
      });
    },
  );

  app.post(
    '/api/v1/direct-transfers',
    { config: { allowUnsignedMultipart: true } },
    async (request, reply) => {
      if (!request.isMultipart()) {
        throw new BadRequestError(
          'INVALID_CONTENT_TYPE',
          'Content-Type must be multipart/form-data',
        );
      }

      const stagingSession = await directStorage.createStagingSession();
      const sources = new UploadSources(sns, request.authenticatedDevice?.id ?? null);
      let watcher: ReturnType<typeof watchMultipartCompletion> | null = null;
      const disconnectController = new AbortController();
      const onReplyClose = () => {
        if (!reply.raw.writableEnded) {
          disconnectController.abort();
        }
      };
      reply.raw.on('close', onReplyClose);

      try {
        if (request.raw.destroyed && !request.raw.readableEnded) {
          throw new BadRequestError('INCOMPLETE_UPLOAD', 'Client disconnected before upload started');
        }
        watcher = watchMultipartCompletion(request);

        let targetDeviceId: string | null = null;
        let sourceBundleId: string | null = null;
        let sourceFileIds: string[] | null = null;

        for await (const part of request.parts()) {
          if (part.type === 'field') {
            if (part.fieldname === 'targetDeviceId') {
              const value = String(part.value ?? '').trim();
              if (part.valueTruncated || value.length === 0 || value.length > 128) {
                throw new BadRequestError('INVALID_TARGET_DEVICE', 'Invalid targetDeviceId');
              }
              targetDeviceId = value;
            } else if (part.fieldname === 'sourceBundleId') {
              const value = String(part.value ?? '').trim();
              if (part.valueTruncated || value.length === 0 || value.length > 128) {
                throw new BadRequestError('INVALID_SOURCE_FILES', 'Invalid sourceBundleId');
              }
              sourceBundleId = value;
            } else if (part.fieldname === 'sourceFileIds') {
              sourceFileIds = parseSourceFileIds(String(part.value ?? ''), part.valueTruncated);
            } else {
              sources.readField(part.fieldname, String(part.value ?? ''), part.valueTruncated);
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
                'DIRECT_TRANSFER_STORAGE_EXCEEDED',
                'Upload exceeds the direct transfer maximum storage size',
              );
            }
          }
        }

        watcher.assertComplete();

        if (!targetDeviceId) {
          throw new BadRequestError('MISSING_TARGET_DEVICE', 'targetDeviceId is required');
        }
        if ((sourceBundleId === null) !== (sourceFileIds === null)) {
          throw new BadRequestError(
            'INVALID_SOURCE_FILES',
            'sourceBundleId and sourceFileIds must be provided together',
          );
        }
        const local = [...stagingSession.files];
        const bundle = new Map<string, StagedFileInfo>();
        const assertFits = async (addedBytes: number) => {
          const { usedBytes } = await directStorage.getStorageStats();
          if (
            usedBytes + stagingSession.totalBytes + addedBytes >
            config.directTransferMaxStorageBytes
          ) {
            throw new PayloadTooLargeError(
              'DIRECT_TRANSFER_STORAGE_EXCEEDED',
              'Upload exceeds the direct transfer maximum storage size',
            );
          }
        };
        if (sourceBundleId !== null && sourceFileIds !== null && sourceFileIds.length > 0) {
          const openStorage = storages.getByBundle(sourceBundleId);
          const sourceBundle = openStorage.bundles.getBundleById(sourceBundleId);
          if (!sourceBundle) {
            throw new NotFoundError('BUNDLE_NOT_FOUND', 'Bundle not found');
          }
          const byId = new Map(sourceBundle.files.map((file) => [file.id, file]));
          let selectedBytes = 0;
          const selected = sourceFileIds.map((fileId) => {
            const found = byId.get(fileId);
            if (!found) {
              throw new NotFoundError('FILE_NOT_FOUND', 'Source file not found in bundle');
            }
            selectedBytes += found.size;
            return {
              filePath: storage.resolveFilePath(found.storageKey),
              originalName: found.originalName,
              mimeType: found.mimeType,
            };
          });
          await assertFits(selectedBytes + sources.totalBytes);
          const added = await stagingSession.prependLocalFiles(selected, {
            signal: disconnectController.signal,
          });
          sourceFileIds.forEach((fileId, index) => bundle.set(fileId, added[index]!));
        } else if (sources.totalBytes > 0) {
          await assertFits(sources.totalBytes);
        }
        await sources.addTo(stagingSession, { local, bundle }, disconnectController.signal);
        if (disconnectController.signal.aborted) {
          throw new BadRequestError('INCOMPLETE_UPLOAD', 'Client disconnected before commit');
        }
        if (stagingSession.files.length === 0) {
          throw new BadRequestError('EMPTY_TRANSFER', 'At least one file must be uploaded');
        }

        const senderDevice = request.authenticatedDevice ?? null;
        const senderName = senderDevice ? senderDevice.name : 'Web';

        const committed = await directStorage.commitDirectTransfer({
          stagingSession,
          targetDeviceId,
          senderDeviceId: senderDevice?.id ?? null,
          senderName,
        });

        const transferDto = toDirectTransferDto(committed.transfer);
        eventHub.emitDirectTransfer(targetDeviceId, transferDto);

        let pushStatus: PushDispatchStatus;
        const targetDevice = db.getDeviceById(targetDeviceId);
        const fcmToken = targetDevice?.fcmToken ?? null;

        if (!fcmSender.enabled) {
          pushStatus = 'disabled';
        } else if (!fcmToken) {
          pushStatus = 'no_token';
        } else {
          const remainingTtlSec = Math.max(
            60,
            Math.floor((committed.transfer.expiresAt - now()) / 1000),
          );
          const fcmResult = await fcmSender.sendDirectTransfer(fcmToken, {
            transferId: committed.transfer.id,
            senderName: committed.transfer.senderName,
            fileCount: committed.transfer.fileCount,
            totalSize: committed.transfer.totalSize,
            firstFileName: committed.transfer.files[0]?.originalName ?? 'file',
            ttlSec: Math.min(config.directTransferTtlSec, remainingTtlSec),
          });
          if (fcmResult.status === 'sent') {
            pushStatus = 'sent';
          } else if (fcmResult.status === 'disabled') {
            pushStatus = 'disabled';
          } else {
            pushStatus = 'failed';
            if (fcmResult.invalidToken) {
              db.clearDeviceFcmToken(targetDeviceId, fcmToken);
            }
            request.log.warn(
              {
                transferId: committed.transfer.id,
                targetDeviceId,
                invalidToken: Boolean(fcmResult.invalidToken),
                errorMessage: fcmResult.errorMessage,
              },
              'direct transfer FCM dispatch failed',
            );
          }
        }

        return reply.code(201).send({
          transfer: transferDto,
          pushStatus,
          directStorage: committed.storage,
        });
      } catch (err) {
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
        reply.raw.off('close', onReplyClose);
        sources.release();
        watcher?.dispose();
      }
    },
  );

  app.get<IdParams>('/api/v1/direct-transfers/:id', async (request) => {
    const device = requireAuthenticatedDevice(request);
    await directStorage.purgeExpired();
    const transfer = db.getDirectTransferById(request.params.id);
    if (!transfer || transfer.targetDeviceId !== device.id) {
      throw new NotFoundError('DIRECT_TRANSFER_NOT_FOUND', 'Direct transfer not found');
    }
    return { transfer: toDirectTransferDto(transfer) };
  });

  app.get<FileParams>('/api/v1/direct-transfers/:id/files/:fileId/download', async (request, reply) => {
    const device = requireAuthenticatedDevice(request);
    await directStorage.purgeExpired();

    const transfer = db.getDirectTransferById(request.params.id);
    if (!transfer || transfer.targetDeviceId !== device.id) {
      throw new NotFoundError('DIRECT_TRANSFER_NOT_FOUND', 'Direct transfer not found');
    }
    if (transfer.status !== 'PENDING') {
      throw new AppError(
        410,
        'DIRECT_TRANSFER_UNAVAILABLE',
        `Direct transfer is no longer pending (${transfer.status})`,
      );
    }

    const file = db.getDirectTransferFile(transfer.id, request.params.fileId);
    if (!file) throw new NotFoundError('FILE_NOT_FOUND', 'File not found');

    const filePath = directStorage.resolveFilePath(file.storageKey);
    const stat = await statRegularFile(filePath);
    if (!stat) throw new NotFoundError('FILE_NOT_FOUND', 'File not found');

    const rangeHeader = request.headers.range;
    const range = rangeHeader ? parseRangeHeader(rangeHeader, stat.size) : 'ignore';

    reply.headers({
      'Accept-Ranges': 'bytes',
      ETag: `"${file.sha256}"`,
      'Cache-Control': 'no-store',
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

  app.get<FileParams>('/api/v1/direct-transfers/:id/files/:fileId/thumb', async (request, reply) => {
    const device = requireAuthenticatedDevice(request);
    await directStorage.purgeExpired();

    const transfer = db.getDirectTransferById(request.params.id);
    if (!transfer || transfer.targetDeviceId !== device.id) {
      throw new NotFoundError('DIRECT_TRANSFER_NOT_FOUND', 'Direct transfer not found');
    }
    if (transfer.status !== 'PENDING') {
      throw new AppError(
        410,
        'DIRECT_TRANSFER_UNAVAILABLE',
        `Direct transfer is no longer pending (${transfer.status})`,
      );
    }

    const file = db.getDirectTransferFile(transfer.id, request.params.fileId);
    const thumbKey = file ? await directStorage.resolveOrCreateThumbKey(file) : null;
    if (!file || !thumbKey) {
      throw new NotFoundError('THUMBNAIL_NOT_FOUND', 'Thumbnail not found');
    }

    const thumbPath = directStorage.resolveThumbPath(thumbKey);
    const thumbStat = await statRegularFile(thumbPath);
    if (!thumbStat) {
      throw new NotFoundError('THUMBNAIL_NOT_FOUND', 'Thumbnail not found');
    }

    return reply
      .code(200)
      .headers({
        'Content-Type': 'image/webp',
        'Content-Length': String(thumbStat.size),
        ETag: `"dthumb-${file.sha256}"`,
        'Cache-Control': 'private, max-age=3600',
        'X-Content-Type-Options': 'nosniff',
      })
      .send(fs.createReadStream(thumbPath));
  });

  app.get<FileParams>('/api/v1/direct-transfers/:id/files/:fileId/preview', async (request, reply) => {
    const device = requireAuthenticatedDevice(request);
    await directStorage.purgeExpired();

    const transfer = db.getDirectTransferById(request.params.id);
    if (!transfer || transfer.targetDeviceId !== device.id) {
      throw new NotFoundError('DIRECT_TRANSFER_NOT_FOUND', 'Direct transfer not found');
    }
    if (transfer.status !== 'PENDING') {
      throw new AppError(
        410,
        'DIRECT_TRANSFER_UNAVAILABLE',
        `Direct transfer is no longer pending (${transfer.status})`,
      );
    }

    const file = db.getDirectTransferFile(transfer.id, request.params.fileId);
    if (!file) throw new NotFoundError('FILE_NOT_FOUND', 'File not found');
    if (!isThumbnailCandidate(file.mimeType)) {
      throw new NotFoundError('PREVIEW_NOT_FOUND', 'Preview not available for this file');
    }

    const resolved = await directStorage.resolveOrCreatePreview(file);
    if (!resolved) {
      throw new NotFoundError('PREVIEW_NOT_FOUND', 'Preview not available for this file');
    }

    const etag = `"dpreview-${file.sha256}"`;
    const ifNoneMatch = request.headers['if-none-match'];
    if (typeof ifNoneMatch === 'string' && ifNoneMatch.split(',').some((t) => t.trim() === etag)) {
      return reply
        .code(304)
        .headers({
          ETag: etag,
          'Cache-Control': 'private, max-age=3600',
        })
        .send();
    }

    reply.code(200).headers({
      'Content-Type': resolved.contentType,
      'Content-Length': String(resolved.size),
      ETag: etag,
      'Cache-Control': 'private, max-age=3600',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; sandbox",
    });
    if (resolved.size === 0) return reply.send(Buffer.alloc(0));
    return reply.send(fs.createReadStream(resolved.filePath));
  });

  /** Only the receiving device may open a file, and only until the transfer is finished. */
  const findPendingFile = async (request: FastifyRequest<FileParams>) => {
    const device = requireAuthenticatedDevice(request);
    await directStorage.purgeExpired();

    const transfer = db.getDirectTransferById(request.params.id);
    if (!transfer || transfer.targetDeviceId !== device.id) {
      throw new NotFoundError('DIRECT_TRANSFER_NOT_FOUND', 'Direct transfer not found');
    }
    if (transfer.status !== 'PENDING') {
      throw new AppError(
        410,
        'DIRECT_TRANSFER_UNAVAILABLE',
        `Direct transfer is no longer pending (${transfer.status})`,
      );
    }
    const file = db.getDirectTransferFile(transfer.id, request.params.fileId);
    if (!file) throw new NotFoundError('FILE_NOT_FOUND', 'File not found');
    return file;
  };

  const findVideo = async (request: FastifyRequest<FileParams>) => {
    const file = await findPendingFile(request);
    return { file, source: directStorage.videoSourceOf(file) };
  };

  // A HEAD request would convert a document only to discard it.
  app.get<FileParams>(
    '/api/v1/direct-transfers/:id/files/:fileId/document',
    { exposeHeadRoute: false },
    async (request, reply) => {
      const file = await findPendingFile(request);
      return sendDocument(request, reply, documents, directStorage.documentSourceOf(file), {
        etag: `"ddocument-${file.sha256}"`,
        cacheControl: 'private, max-age=3600',
      });
    },
  );

  app.post<FileParams>(
    '/api/v1/direct-transfers/:id/files/:fileId/document/unlock',
    async (request, reply) => {
      const file = await findPendingFile(request);
      return sendUnlockedDocument(request, reply, documents, directStorage.documentSourceOf(file));
    },
  );

  app.get<FileParams>(
    '/api/v1/direct-transfers/:id/files/:fileId/video/manifest',
    async (request, reply) => {
      const { file, source } = await findVideo(request);
      const baseUrl = `/api/v1/direct-transfers/${file.transferId}/files/${file.id}/video`;
      return sendVideoManifest(request, reply, video, source, baseUrl);
    },
  );

  app.get<FileParams>(
    '/api/v1/direct-transfers/:id/files/:fileId/video/stream',
    async (request, reply) => {
      const { file, source } = await findVideo(request);
      return sendVideoStream(request, reply, source, {
        etag: `"dvideo-${file.sha256}"`,
        cacheControl: 'private, max-age=3600',
        chunkBytes: config.videoStreamChunkBytes,
      });
    },
  );

  // A HEAD request would start an encoder only to discard its output.
  app.get<FileParams>(
    '/api/v1/direct-transfers/:id/files/:fileId/video/hls/:quality/index.m3u8',
    { exposeHeadRoute: false },
    async (request, reply) =>
      sendVideoPlaylist(request, reply, video, (await findVideo(request)).source),
  );

  app.get<FileParams>(
    '/api/v1/direct-transfers/:id/files/:fileId/video/hls/:quality/:segment',
    { exposeHeadRoute: false },
    async (request, reply) =>
      sendVideoSegment(
        request,
        reply,
        video,
        (await findVideo(request)).source,
        'private, max-age=3600',
      ),
  );

  app.post<IdParams>('/api/v1/direct-transfers/:id/ack', async (request) => {
    const device = requireAuthenticatedDevice(request);
    const body = ackBodySchema.parse(request.body);
    return directStorage.ackDirectTransfer({
      transferId: request.params.id,
      targetDeviceId: device.id,
      verifiedFiles: body.verifiedFiles,
    });
  });

  app.post<IdParams>('/api/v1/direct-transfers/:id/reject', async (request) => {
    const device = requireAuthenticatedDevice(request);
    return directStorage.rejectDirectTransfer({
      transferId: request.params.id,
      targetDeviceId: device.id,
    });
  });
}
