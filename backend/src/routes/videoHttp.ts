import fs from 'node:fs';
import { Readable } from 'node:stream';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { BadRequestError, NotFoundError } from '../errors.js';
import { buildContentDisposition, parseRangeHeader } from '../storage/downloadUtils.js';
import { VIDEO_QUALITIES, parseSegmentName } from '../storage/videoHls.js';
import {
  type VideoService,
  type VideoSource,
  isVideoCandidate,
  resolveVideoMimeType,
} from '../storage/videoService.js';

const manifestQuerySchema = z.object({ prefer: z.enum(VIDEO_QUALITIES).optional() });
const qualitySchema = z.enum(VIDEO_QUALITIES);

type PlayableFile = Pick<VideoSource, 'inputPath' | 'mimeType' | 'originalName'>;

async function requireStoredVideo(source: PlayableFile): Promise<fs.Stats> {
  if (!isVideoCandidate(source.mimeType, source.originalName)) {
    throw new NotFoundError('VIDEO_NOT_FOUND', 'This file is not a video');
  }
  const stat = await fs.promises.stat(source.inputPath).catch((err: NodeJS.ErrnoException) => {
    if (err.code === 'ENOENT' || err.code === 'ENOTDIR') return null;
    throw err;
  });
  if (!stat?.isFile()) throw new NotFoundError('FILE_NOT_FOUND', 'File not found');
  return stat;
}

export async function sendVideoManifest(
  request: FastifyRequest,
  reply: FastifyReply,
  video: VideoService,
  source: VideoSource,
  baseUrl: string,
): Promise<FastifyReply> {
  const { prefer } = manifestQuerySchema.parse(request.query);
  await requireStoredVideo(source);
  const manifest = await video.getManifest(source, { baseUrl, prefer });
  return reply.header('Cache-Control', 'no-store').send(manifest);
}

/**
 * Plays the uploaded bytes. A range answer is limited to chunkBytes, since players ask for
 * everything up to the end and then drop the connection on each seek.
 */
export async function sendVideoStream(
  request: FastifyRequest,
  reply: FastifyReply,
  source: PlayableFile,
  options: { etag: string; cacheControl: string; chunkBytes: number },
): Promise<FastifyReply> {
  const { size } = await requireStoredVideo(source);
  const { etag, cacheControl } = options;
  const { range: rangeHeader, 'if-none-match': ifNoneMatch, 'if-range': ifRange } = request.headers;

  reply.headers({
    'Accept-Ranges': 'bytes',
    ETag: etag,
    'Cache-Control': cacheControl,
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'none'; sandbox",
  });

  // A player that asked for a range cannot use a 304, so only whole file requests get one.
  if (
    rangeHeader === undefined &&
    ifNoneMatch?.split(',').some((tag) => tag.trim().replace(/^W\//, '') === etag)
  ) {
    return reply.code(304).send();
  }

  // If-Range with another version of the file asks for the whole file instead of a part.
  const useRange =
    rangeHeader !== undefined && (ifRange === undefined || String(ifRange).trim() === etag);
  const range = useRange ? parseRangeHeader(rangeHeader, size) : 'ignore';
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
    'Content-Type': resolveVideoMimeType(source.mimeType, source.originalName),
    'Content-Disposition': buildContentDisposition(source.originalName, 'inline'),
  });

  const start = range === 'ignore' ? 0 : range.start;
  let end = size - 1;
  if (range !== 'ignore') {
    end = Math.min(range.end, start + options.chunkBytes - 1);
    reply.code(206).header('Content-Range', `bytes ${start}-${end}/${size}`);
  }
  reply.header('Content-Length', String(size === 0 ? 0 : end - start + 1));
  // Fastify reads the stream of a HEAD answer to its end, which would be the whole video.
  if (request.method === 'HEAD') return reply.send(Readable.from([]));
  if (size === 0) return reply.send(Buffer.alloc(0));
  return reply.send(fs.createReadStream(source.inputPath, { start, end }));
}

export async function sendVideoPlaylist(
  request: FastifyRequest,
  reply: FastifyReply,
  video: VideoService,
  source: VideoSource,
): Promise<FastifyReply> {
  const { quality } = request.params as { quality: string };
  const parsedQuality = qualitySchema.parse(quality);
  await requireStoredVideo(source);
  const playlist = await video.getPlaylist(source, parsedQuality);
  return reply
    .headers({
      'Content-Type': 'application/vnd.apple.mpegurl',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    })
    .send(playlist);
}

export async function sendVideoSegment(
  request: FastifyRequest,
  reply: FastifyReply,
  video: VideoService,
  source: VideoSource,
  cacheControl: string,
): Promise<FastifyReply> {
  const { quality, segment } = request.params as { quality: string; segment: string };
  const parsedQuality = qualitySchema.parse(quality);
  const index = parseSegmentName(segment);
  if (index === null) throw new BadRequestError('INVALID_SEGMENT', 'Invalid video segment name');
  await requireStoredVideo(source);

  // A player that seeks or switches quality drops its request, which frees the encoder.
  const disconnected = new AbortController();
  const onClose = () => {
    if (!reply.raw.writableFinished) disconnected.abort();
  };
  reply.raw.once('close', onClose);
  try {
    const opened = await video.openSegment(source, parsedQuality, index, disconnected.signal);
    if (disconnected.signal.aborted) {
      await opened.handle.close();
      return reply;
    }
    return reply
      .headers({
        'Content-Type': 'video/mp2t',
        'Content-Length': String(opened.size),
        'Cache-Control': cacheControl,
        'X-Content-Type-Options': 'nosniff',
      })
      .send(opened.handle.createReadStream());
  } finally {
    reply.raw.off('close', onClose);
  }
}
