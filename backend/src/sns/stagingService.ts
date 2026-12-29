import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { FastifyBaseLogger } from 'fastify';
import type { AppConfig } from '../config.js';
import { AppError } from '../errors.js';
import { sanitizeMimeType } from '../storage/downloadUtils.js';
import { generatePreview, generateThumbnail } from '../storage/thumbnail.js';
import type { VideoService } from '../storage/videoService.js';
import type { StagedFileInfo } from '../types.js';
import { type CommandRunner, spawnRunner } from './commandRunner.js';
import { isSnsError, snsError } from './errors.js';
import { extractBluesky } from './extractors/bluesky.js';
import { extractPixiv } from './extractors/pixiv.js';
import { extractReddit } from './extractors/reddit.js';
import type {
  ExtractContext,
  ExtractedMedia,
  ExtractedPost,
  JobBudget,
  MediaKind,
} from './extractors/types.js';
import { XExtractor } from './extractors/x.js';
import { extractWithYtDlp } from './extractors/youtubeDl.js';
import type { SnsSessionStore } from './sessionStore.js';
import { GuardedHttp, type SnsFetch, type SnsLookup } from './ssrf.js';
import { type SnsPostUrl, type SnsProvider, parseSnsUrl } from './urlParser.js';
import { YtDlp } from './ytDlp.js';

export interface SnsFileDto {
  id: string;
  originalName: string;
  mimeType: string;
  size: number;
  sha256: string;
  width: number | null;
  height: number | null;
  durationSec: number | null;
  hasThumbnail: boolean;
  sortOrder: number;
}

export interface SnsJobDto {
  jobId: string;
  provider: SnsProvider;
  sourceUrl: string;
  title: string | null;
  author: string | null;
  expiresAt: number;
  files: SnsFileDto[];
}

export interface SnsServiceOptions {
  fetch?: SnsFetch;
  lookup?: SnsLookup;
  runner?: CommandRunner;
  ffmpegPath?: string;
}

export interface SnsFileSource {
  jobId: string;
  fileIds: readonly string[];
}

interface Job {
  id: string;
  dir: string;
  /** Device that asked for the extraction, or null for the internal listener. */
  ownerDeviceId: string | null;
  provider: SnsProvider;
  sourceUrl: string;
  title: string | null;
  author: string | null;
  expiresAt: number;
  files: StagedFileInfo[];
  budget: StagingBudget;
  /** Uploads that are using the files. The job does not expire under them. */
  leases: number;
}

/** Bytes of one job, which count against the limit that all jobs share. */
class StagingBudget implements JobBudget {
  usedBytes = 0;

  constructor(
    private readonly shared: { usedBytes: number },
    private readonly maxBytes: number,
  ) {}

  get remainingBytes(): number {
    return Math.max(0, this.maxBytes - this.shared.usedBytes);
  }

  add(bytes: number): void {
    if (bytes > this.remainingBytes) {
      const isAlone = this.shared.usedBytes === this.usedBytes;
      throw snsError(isAlone ? 'SNS_MEDIA_TOO_LARGE' : 'SNS_STAGING_FULL', {
        maxBytes: this.maxBytes,
      });
    }
    this.usedBytes += bytes;
    this.shared.usedBytes += bytes;
  }

  release(bytes: number): void {
    this.usedBytes -= bytes;
    this.shared.usedBytes -= bytes;
  }

  set(bytes: number): void {
    if (bytes > this.usedBytes) this.add(bytes - this.usedBytes);
    else this.release(this.usedBytes - bytes);
  }
}

const EXTENSIONS: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'image/avif': 'avif',
  'video/mp4': 'mp4',
};

/** Tells the type by the content, as an error page may come with any header. */
async function detectMimeType(filePath: string, kind: MediaKind): Promise<string | null> {
  const file = await fs.open(filePath);
  const head = Buffer.alloc(16);
  try {
    await file.read(head, 0, head.length, 0);
  } finally {
    await file.close();
  }
  const text = head.toString('latin1');
  if (kind === 'video') return text.slice(4, 8) === 'ftyp' ? 'video/mp4' : null;
  if (text.startsWith('\xff\xd8\xff')) return 'image/jpeg';
  if (text.startsWith('\x89PNG')) return 'image/png';
  if (text.startsWith('GIF8')) return 'image/gif';
  if (text.startsWith('RIFF') && text.slice(8, 12) === 'WEBP') return 'image/webp';
  if (/^ftypavi[fs]$/.test(text.slice(4, 12))) return 'image/avif';
  return null;
}

async function hashFile(filePath: string, signal: AbortSignal): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(filePath, { signal })) hash.update(chunk as Buffer);
  return hash.digest('hex');
}

function fileNameOf(
  { provider, author, postId }: { provider: string; author: string | null; postId: string },
  index: number,
  extension: string,
): string {
  const safeAuthor = [...(author ?? '').normalize('NFC').replace(/[^\p{L}\p{N}_-]+/gu, '_')]
    .slice(0, 40)
    .join('')
    .replace(/^_+|_+$/g, '');
  const number = String(index + 1).padStart(2, '0');
  return `${[provider, safeAuthor, postId, number].filter(Boolean).join('_')}.${extension}`;
}

function toSnsJobDto(job: Job): SnsJobDto {
  return {
    jobId: job.id,
    provider: job.provider,
    sourceUrl: job.sourceUrl,
    title: job.title,
    author: job.author,
    expiresAt: job.expiresAt,
    files: job.files.map((file) => ({
      id: file.id,
      originalName: file.originalName,
      mimeType: file.mimeType,
      size: file.size,
      sha256: file.sha256,
      width: file.width,
      height: file.height,
      durationSec: file.durationSec,
      hasThumbnail: file.stagedThumbPath !== null,
      sortOrder: file.sortOrder,
    })),
  };
}

/**
 * Extracts the media of posts and keeps them for a while, until they are uploaded or sent.
 * Jobs live in memory only, so whatever is on disk at startup belongs to nobody.
 */
export class SnsStagingService {
  private readonly rootDir: string;
  private readonly jobs = new Map<string, Job>();
  private readonly running = new Map<AbortController, Promise<unknown>>();
  private readonly shared = { usedBytes: 0 };
  private readonly http: GuardedHttp;
  private readonly runner: CommandRunner;
  private readonly ffmpegPath: string;
  private readonly ytDlp: YtDlp;
  private readonly x = new XExtractor();
  private readonly now: () => number;
  private logger: FastifyBaseLogger | null = null;
  private closed = false;

  constructor(
    private readonly config: AppConfig,
    private readonly sessions: SnsSessionStore,
    private readonly video: VideoService,
    options: SnsServiceOptions & { nowProvider?: () => number } = {},
  ) {
    this.rootDir = path.resolve(config.dataDir, 'sns-staging');
    this.http = new GuardedHttp(options);
    this.runner = options.runner ?? spawnRunner;
    this.ffmpegPath = options.ffmpegPath ?? 'ffmpeg';
    this.now = options.nowProvider ?? Date.now;
    this.ytDlp = new YtDlp({
      configuredPath: config.ytDlpPath,
      runner: this.runner,
      ffmpegPath: this.ffmpegPath,
      onRefusedHosts: (provider, hosts) =>
        this.logger?.warn({ provider, hosts }, 'yt-dlp asked for hosts that are not allowed'),
    });
  }

  setLogger(logger: FastifyBaseLogger): void {
    this.logger = logger;
  }

  get usedBytes(): number {
    return this.shared.usedBytes;
  }

  async cleanupOrphansOnStartup(): Promise<number> {
    await fs.mkdir(this.rootDir, { recursive: true });
    const entries = await fs.readdir(this.rootDir);
    for (const entry of entries) {
      await fs.rm(path.join(this.rootDir, entry), { recursive: true, force: true });
    }
    return entries.length;
  }

  async purgeExpired(): Promise<string[]> {
    const expired = [...this.jobs.values()].filter(
      (job) => job.leases === 0 && job.expiresAt <= this.now(),
    );
    for (const job of expired) await this.removeJob(job);
    return expired.map((job) => job.id);
  }

  /** Stops running extractions and waits until their programs and files are gone. */
  async shutdown(): Promise<void> {
    this.closed = true;
    for (const controller of this.running.keys()) controller.abort(snsError('SNS_EXTRACT_CANCELLED'));
    await Promise.allSettled(this.running.values());
  }

  async extract(input: {
    url: string;
    ownerDeviceId: string | null;
    signal?: AbortSignal;
  }): Promise<SnsJobDto> {
    const post = parseSnsUrl(input.url);
    if (this.closed) throw snsError('SNS_EXTRACT_CANCELLED');
    const controller = new AbortController();
    const timer = setTimeout(
      () => controller.abort(snsError('SNS_EXTRACT_TIMEOUT')),
      this.config.snsExtractTimeoutMs,
    );
    const onAbort = () => controller.abort(snsError('SNS_EXTRACT_CANCELLED'));
    if (input.signal?.aborted) onAbort();
    input.signal?.addEventListener('abort', onAbort, { once: true });
    const task = this.runExtraction(post, input.ownerDeviceId, controller.signal);
    this.running.set(controller, task);
    try {
      return await task;
    } catch (error) {
      if (error instanceof AppError && error.statusCode >= 500) {
        this.logger?.warn({ provider: post.provider, code: error.code }, 'SNS extraction failed');
      }
      throw error;
    } finally {
      clearTimeout(timer);
      input.signal?.removeEventListener('abort', onAbort);
      this.running.delete(controller);
    }
  }

  private async runExtraction(
    post: SnsPostUrl,
    ownerDeviceId: string | null,
    signal: AbortSignal,
  ): Promise<SnsJobDto> {
    await this.purgeExpired();
    const id = randomUUID();
    const dir = path.join(this.rootDir, id);
    const workDir = path.join(dir, 'work');
    const budget = new StagingBudget(this.shared, this.config.snsStagingMaxBytes);
    try {
      await fs.mkdir(workDir, { recursive: true });
      const context: ExtractContext = {
        http: this.http,
        runner: this.runner,
        ytDlp: this.ytDlp,
        sessions: this.sessions,
        ffmpegPath: this.ffmpegPath,
        workDir,
        budget,
        signal,
      };
      const found = await this.runExtractor(post, context);
      if (found.media.length === 0) throw snsError('SNS_NO_MEDIA');

      const naming = {
        provider: post.provider,
        author: found.author,
        postId: found.postId ?? post.postId,
      };
      const files: StagedFileInfo[] = [];
      for (const [index, media] of found.media.entries()) {
        files.push(await this.stageMedia(media, index, naming, dir, context));
      }
      await fs.rm(workDir, { recursive: true, force: true });
      signal.throwIfAborted();
      budget.set(files.reduce((sum, file) => sum + file.size, 0));

      const job: Job = {
        id,
        dir,
        ownerDeviceId,
        provider: post.provider,
        sourceUrl: found.sourceUrl ?? post.sourceUrl,
        title: found.title,
        author: found.author,
        expiresAt: this.now() + this.config.snsStagingTtlSec * 1000,
        files,
        budget,
        leases: 0,
      };
      this.jobs.set(id, job);
      return toSnsJobDto(job);
    } catch (error) {
      await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
      budget.set(0);
      // Whatever an aborted step reported, the reason for the abort is what happened.
      throw signal.aborted ? signal.reason : error;
    }
  }

  private runExtractor(
    post: SnsPostUrl,
    context: ExtractContext,
  ): Promise<ExtractedPost & { sourceUrl?: string; postId?: string }> {
    switch (post.provider) {
      case 'x':
        return this.x.extract(post, context);
      case 'pixiv':
        return extractPixiv(post, context);
      case 'bluesky':
        return extractBluesky(post, context);
      case 'reddit':
        return extractReddit(post, context);
      case 'youtube':
      case 'tiktok':
        return extractWithYtDlp(post, context);
    }
  }

  private async stageMedia(
    media: ExtractedMedia,
    index: number,
    naming: Parameters<typeof fileNameOf>[0],
    dir: string,
    context: ExtractContext,
  ): Promise<StagedFileInfo> {
    const { signal } = context;
    const id = randomUUID();
    const filePath = path.join(dir, id);
    let size: number;
    let sha256: string;
    if (media.source === 'remote') {
      ({ size, sha256 } = await this.downloadFirst(media, filePath, context));
    } else {
      await fs.rename(media.filePath, filePath);
      ({ size } = await fs.stat(filePath));
      sha256 = await hashFile(filePath, signal);
    }
    const mimeType = await detectMimeType(filePath, media.kind);
    if (!mimeType) throw snsError('SNS_UPSTREAM_ERROR');

    const file: StagedFileInfo = {
      id,
      originalName: fileNameOf(naming, index, EXTENSIONS[mimeType]!),
      mimeType: sanitizeMimeType(mimeType),
      size,
      sha256,
      stagedFilePath: filePath,
      stagedThumbPath: null,
      width: null,
      height: null,
      durationSec: null,
      sortOrder: index,
    };
    signal.throwIfAborted();
    if (media.kind === 'video') {
      await this.video.prepareStagedVideo(file, dir);
      return file;
    }
    const thumbPath = path.join(dir, `${id}.webp`);
    const thumb = await generateThumbnail(filePath, thumbPath, {
      maxDimension: this.config.thumbnailMaxDimension,
      quality: this.config.thumbnailQuality,
    });
    if (thumb.generated) {
      Object.assign(file, { stagedThumbPath: thumbPath, width: thumb.width, height: thumb.height });
    }
    return file;
  }

  private async downloadFirst(
    media: Extract<ExtractedMedia, { source: 'remote' }>,
    filePath: string,
    { budget, signal }: ExtractContext,
  ): Promise<{ size: number; sha256: string }> {
    const { allowedHosts, headers } = media;
    let failure: unknown = snsError('SNS_NO_MEDIA');
    for (const url of media.urls) {
      try {
        return await this.http.download(url, filePath, { allowedHosts, headers, signal, budget });
      } catch (error) {
        // Another size of the same picture may exist, but it would not fit any better.
        if (!isSnsError(error, 'SNS_POST_NOT_FOUND', 'SNS_IP_BLOCKED', 'SNS_UPSTREAM_ERROR')) throw error;
        failure = isSnsError(error, 'SNS_POST_NOT_FOUND') ? snsError('SNS_EXTRACTION_FAILED') : error;
      }
    }
    throw failure;
  }

  /** Every reason to refuse looks the same, so that ids of other devices cannot be guessed. */
  private requireJob(jobId: string, requesterDeviceId: string | null): Job {
    const job = this.jobs.get(jobId);
    const isVisible = requesterDeviceId === null || job?.ownerDeviceId === requesterDeviceId;
    if (!job || !isVisible || (job.leases === 0 && job.expiresAt <= this.now())) {
      throw snsError('SNS_JOB_NOT_FOUND');
    }
    return job;
  }

  /** `requesterDeviceId` is null for the internal listener, which may use every job. */
  getFile(jobId: string, fileId: string, requesterDeviceId: string | null): StagedFileInfo {
    const file = this.requireJob(jobId, requesterDeviceId).files.find(({ id }) => id === fileId);
    if (!file) throw snsError('SNS_JOB_NOT_FOUND');
    return file;
  }

  /** A version of an image that browsers can show. Null when there is none. */
  async getImagePreview(file: StagedFileInfo): Promise<{ filePath: string; mimeType: string } | null> {
    const filePath = `${file.stagedFilePath}.preview.webp`;
    const isCached = await fs.stat(filePath).then(
      () => true,
      () => false,
    );
    if (isCached) return { filePath, mimeType: 'image/webp' };
    const result = await generatePreview(file.stagedFilePath, filePath, file.size);
    if (result.kind === 'webp') return { filePath, mimeType: 'image/webp' };
    if (result.kind === 'blocked' || result.kind === 'failed') return null;
    return { filePath: file.stagedFilePath, mimeType: file.mimeType };
  }

  /** Reserves files for an upload. They stay until the returned function is called. */
  lease(
    sources: readonly SnsFileSource[],
    requesterDeviceId: string | null,
  ): { files: Array<{ jobId: string; file: StagedFileInfo }>; release: () => void } {
    const files = sources.flatMap(({ jobId, fileIds }) =>
      fileIds.map((fileId) => ({ jobId, file: this.getFile(jobId, fileId, requesterDeviceId) })),
    );
    const jobs = [...new Set(sources.map(({ jobId }) => this.requireJob(jobId, requesterDeviceId)))];
    for (const job of jobs) job.leases += 1;
    let released = false;
    return {
      files,
      release: () => {
        if (released) return;
        released = true;
        for (const job of jobs) job.leases -= 1;
      },
    };
  }

  async deleteJob(jobId: string, requesterDeviceId: string | null): Promise<void> {
    await this.removeJob(this.requireJob(jobId, requesterDeviceId));
  }

  private async removeJob(job: Job): Promise<void> {
    if (!this.jobs.delete(job.id)) return;
    await fs.rm(job.dir, { recursive: true, force: true });
    job.budget.set(0);
  }
}
