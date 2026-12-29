import fs from 'node:fs';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { AppConfig } from '../config.js';
import { NotFoundError } from '../errors.js';
import { SESSION_PROVIDERS, type SnsSessionStore } from '../sns/sessionStore.js';
import type { SnsStagingService } from '../sns/stagingService.js';
import { isVideoCandidate } from '../storage/videoService.js';
import { sendStoredFile, statRegularFile } from './bundleHttp.js';
import { sendVideoStream } from './videoHttp.js';

export interface SnsRoutesDeps {
  sns: SnsStagingService;
  sessions: SnsSessionStore;
  config: AppConfig;
}

type JobParams = { Params: { jobId: string } };
type FileParams = { Params: { jobId: string; fileId: string } };
type ProviderParams = { Params: { provider: string } };

const extractBodySchema = z.object({ url: z.string().min(1).max(4096) });
const providerSchema = z.enum(SESSION_PROVIDERS);

const PRIVATE_CACHE_CONTROL = 'private, max-age=1800';

/** Null stands for the internal listener, as the external one lets nobody in without a device. */
const requesterOf = (request: FastifyRequest) => request.authenticatedDevice?.id ?? null;

export async function registerSnsRoutes(parent: FastifyInstance, deps: SnsRoutesDeps): Promise<void> {
  const { sns, sessions, config } = deps;

  await parent.register(async (app) => {
    const parseJson = app.getDefaultJsonParser('error', 'error');
    // Some clients name a JSON body on every request, also on a DELETE that has none.
    app.addContentTypeParser('application/json', { parseAs: 'string' }, (request, body, done) => {
      if (body === '' && request.method === 'DELETE') done(null, undefined);
      else parseJson(request, body as string, done);
    });

    app.post('/api/v1/sns/extract', async (request, reply) => {
      const { url } = extractBodySchema.parse(request.body);
      const disconnected = new AbortController();
      const onClose = () => {
        if (!reply.raw.writableEnded) disconnected.abort();
      };
      reply.raw.once('close', onClose);
      try {
        const job = await sns.extract({
          url,
          ownerDeviceId: requesterOf(request),
          signal: disconnected.signal,
        });
        return await reply.code(201).header('Cache-Control', 'no-store').send(job);
      } finally {
        reply.raw.off('close', onClose);
      }
    });

    app.get<FileParams>('/api/v1/sns/jobs/:jobId/files/:fileId/thumbnail', async (request, reply) => {
      const file = sns.getFile(request.params.jobId, request.params.fileId, requesterOf(request));
      const stat = file.stagedThumbPath && (await statRegularFile(file.stagedThumbPath));
      if (!file.stagedThumbPath || !stat) {
        throw new NotFoundError('THUMBNAIL_NOT_FOUND', 'Thumbnail not found');
      }
      return reply
        .headers({
          'Content-Type': 'image/webp',
          'Content-Length': String(stat.size),
          ETag: `"snsthumb-${file.sha256}"`,
          'Cache-Control': PRIVATE_CACHE_CONTROL,
          'X-Content-Type-Options': 'nosniff',
        })
        .send(fs.createReadStream(file.stagedThumbPath));
    });

    app.get<FileParams>('/api/v1/sns/jobs/:jobId/files/:fileId/preview', async (request, reply) => {
      const file = sns.getFile(request.params.jobId, request.params.fileId, requesterOf(request));
      const etag = `"snspreview-${file.sha256}"`;
      if (isVideoCandidate(file.mimeType, file.originalName)) {
        return sendVideoStream(
          request,
          reply,
          { ...file, inputPath: file.stagedFilePath },
          { etag, cacheControl: PRIVATE_CACHE_CONTROL, chunkBytes: config.videoStreamChunkBytes },
        );
      }
      const preview = await sns.getImagePreview(file);
      const stat = preview && (await statRegularFile(preview.filePath));
      if (!preview || !stat) {
        throw new NotFoundError('PREVIEW_NOT_FOUND', 'Preview not available for this file');
      }
      return reply
        .headers({
          'Content-Type': preview.mimeType,
          'Content-Length': String(stat.size),
          ETag: etag,
          'Cache-Control': PRIVATE_CACHE_CONTROL,
          'X-Content-Type-Options': 'nosniff',
          'Content-Security-Policy': "default-src 'none'; sandbox",
        })
        .send(fs.createReadStream(preview.filePath));
    });

    app.get<FileParams>('/api/v1/sns/jobs/:jobId/files/:fileId/download', async (request, reply) => {
      const file = sns.getFile(request.params.jobId, request.params.fileId, requesterOf(request));
      reply.headers({ 'X-File-Sha256': file.sha256, 'Cache-Control': 'no-store' });
      return sendStoredFile(request, reply, file, file.stagedFilePath);
    });

    app.delete<JobParams>('/api/v1/sns/jobs/:jobId', async (request) => {
      await sns.deleteJob(request.params.jobId, requesterOf(request));
      return { deleted: true };
    });

    app.get('/api/v1/sns/sessions', async (_request, reply) => {
      reply.header('Cache-Control', 'no-store');
      return sessions.status();
    });

    app.put<ProviderParams>('/api/v1/sns/sessions/:provider', async (request, reply) => {
      const provider = providerSchema.parse(request.params.provider);
      reply.header('Cache-Control', 'no-store');
      return sessions.save(provider, request.body);
    });

    app.delete<ProviderParams>('/api/v1/sns/sessions/:provider', async (request, reply) => {
      const provider = providerSchema.parse(request.params.provider);
      reply.header('Cache-Control', 'no-store');
      return sessions.remove(provider);
    });
  });
}
