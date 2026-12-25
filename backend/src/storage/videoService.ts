import { type ChildProcess, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import type { AppConfig } from '../config.js';
import { AppError, NotFoundError } from '../errors.js';
import type { StagedFileInfo } from '../types.js';
import {
  QUALITY_TIERS,
  SEGMENT_SECONDS,
  type VideoQuality,
  availableQualities,
  buildPlaylist,
  buildTranscodeArgs,
  countSegments,
  estimateBytes,
  isVideoQuality,
  lastPictureSegment,
  parseSegmentName,
  preencodeQualities,
  segmentName,
  shortSideOf,
  sourceQualityLabel,
  timestampLeadSec,
} from './videoHls.js';
import { ToolRunner, type VideoMetadata, extractFrame, probeVideo } from './videoProbe.js';

const VIDEO_EXTENSION_TYPES: Readonly<Record<string, string>> = {
  '.mp4': 'video/mp4',
  '.m4v': 'video/mp4',
  '.webm': 'video/webm',
  '.mov': 'video/quicktime',
  '.mkv': 'video/x-matroska',
  '.ogv': 'video/ogg',
  '.3gp': 'video/3gpp',
};

function baseMimeType(mimeType: string): string {
  return mimeType.split(';', 1)[0]?.trim().toLowerCase() ?? '';
}

export function isVideoCandidate(mimeType: string, originalName?: string): boolean {
  const base = baseMimeType(mimeType);
  if (base.startsWith('video/')) return true;
  return (
    base === 'application/octet-stream' &&
    originalName !== undefined &&
    path.extname(originalName).toLowerCase() in VIDEO_EXTENSION_TYPES
  );
}

/** The type to play a video candidate with, also when it was uploaded without a video type. */
export function resolveVideoMimeType(mimeType: string, originalName: string): string {
  const base = baseMimeType(mimeType);
  if (base.startsWith('video/')) return base;
  return VIDEO_EXTENSION_TYPES[path.extname(originalName).toLowerCase()] ?? base;
}

export type VideoOwnerScope = 'bundles' | 'direct-transfers';

export interface VideoSource {
  ownerScope: VideoOwnerScope;
  /** Bundle or direct transfer id. */
  ownerId: string;
  fileId: string;
  inputPath: string;
  mimeType: string;
  originalName: string;
  /** Values from the database, for when the file cannot be probed. */
  durationSec: number | null;
  width: number | null;
  height: number | null;
}

export type VideoQualityStatus = 'ready' | 'encoding' | 'pending';

export interface VideoQualityDto {
  id: 'original' | VideoQuality;
  label: string;
  height: number | null;
  bitrateKbps: number | null;
  mode: 'direct' | 'hls';
  status: VideoQualityStatus;
  url: string;
}

export interface VideoManifestDto {
  fileId: string;
  originalName: string;
  mimeType: string;
  durationSec: number | null;
  width: number | null;
  height: number | null;
  hasAudio: boolean | null;
  videoCodec: string | null;
  audioCodec: string | null;
  canStreamOriginal: boolean;
  transcodingAvailable: boolean;
  sourceQualityLabel: string | null;
  qualities: VideoQualityDto[];
}

export interface OpenedSegment {
  handle: fs.FileHandle;
  size: number;
}

export interface VideoLogger {
  warn(details: object, message: string): void;
}

export interface VideoServiceOptions {
  ffmpegPath?: string;
  ffprobePath?: string;
  /** Behaves as if ffmpeg were not installed. */
  disabled?: boolean;
  /** How long a request waits for a segment that is not encoded yet. */
  segmentWaitTimeoutMs?: number;
}

const COMPLETE_MARKER = '.complete';
const WORK_DIR_PREFIX = '.work-';
const TRASH_PREFIX = '.trash-';
const METADATA_FILE = 'meta.json';
const METADATA_VERSION = 1;

const KILL_GRACE_MS = 1_500;
const BACKGROUND_NICENESS = 15;
const AVAILABILITY_RETRY_MS = 60_000;
const FAILURE_COOLDOWN_MS = 30_000;
const UNREADABLE_COOLDOWN_MS = 10 * 60_000;
const CACHE_CHECK_INTERVAL_MS = 30_000;
const DEFAULT_SEGMENT_WAIT_MS = 60_000;
const MAX_REMEMBERED = 2_000;
/** A segment this close ahead of the encoder is waited for; a farther one restarts it there. */
const MAX_WAIT_AHEAD = 2;
/** Encoded segments in the way are encoded again when jumping over them would save less. */
const MIN_SKIP_SEGMENTS = 3;
/** An idle encoder with no more than this left to do may finish. */
const IDLE_FINISH_SEGMENTS = 2;
const TIMESTAMP_TOLERANCE_SEC = 0.05;

type StopReason = 'preempt' | 'seek' | 'idle' | 'invalidate' | 'shutdown';

/** One quality of one video. */
interface Target {
  key: string;
  source: VideoSource;
  quality: VideoQuality;
  metadata: VideoMetadata;
  durationSec: number;
  segmentCount: number;
  dir: string;
}

interface Job {
  target: Target;
  /** Set while a viewer needs the output. Others give way to any live request. */
  live: boolean;
  fromBackgroundQueue: boolean;
  /** The segment the encoder works on. */
  nextSegment: number;
  existing: Set<number>;
  child: ChildProcess | null;
  stopReason: StopReason | null;
  /** The current ffmpeg run ends early because the next segments already exist. */
  skipping: boolean;
  lastRequestAt: number;
  idleTimer: NodeJS.Timeout | null;
  done: Promise<void>;
}

/** A viewer's need for a segment. Only one with a waiting request can hold up other viewers. */
interface Demand {
  target: Target;
  segment: number;
  waiter: { resolve: () => void; reject: (error: Error) => void } | null;
}

/** Forgets the oldest entries, so that memory does not grow with every video ever seen. */
function remember<V>(map: Map<string, V>, key: string, value: V): void {
  map.delete(key);
  map.set(key, value);
  if (map.size > MAX_REMEMBERED) map.delete(map.keys().next().value!);
}

function isMissingFileError(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException).code;
  return code === 'ENOENT' || code === 'ENOTDIR';
}

function fileKeyOf(source: Pick<VideoSource, 'ownerScope' | 'ownerId' | 'fileId'>): string {
  return `${source.ownerScope}/${source.ownerId}/${source.fileId}`;
}

/**
 * Probes videos, makes their posters and encodes them to HLS. Encoders share a small number of
 * slots: requests of viewers come first, and lower qualities are prepared in the background.
 */
export class VideoService {
  readonly cacheRoot: string;
  private readonly ffmpegPath: string;
  private readonly ffprobePath: string;
  private readonly disabled: boolean;
  private readonly segmentWaitTimeoutMs: number;
  private readonly runner = new ToolRunner();
  private logger: VideoLogger | null = null;

  private availability: Promise<boolean> | null = null;
  private readonly metadataByFile = new Map<string, VideoMetadata>();
  private readonly metadataInFlight = new Map<string, Promise<VideoMetadata | null>>();
  private readonly unreadableUntil = new Map<string, number>();
  private readonly posterFailedUntil = new Map<string, number>();
  private readonly failedUntil = new Map<string, number>();
  /** Deleted files and owners, so that late work does not bring their cache back. */
  private readonly invalidated = new Map<string, true>();

  private readonly active = new Map<string, Job>();
  private demands: Demand[] = [];
  private backgroundQueue: Target[] = [];
  private readonly metadataWrites = new Set<Promise<void>>();
  private cacheCheck: Promise<void> | null = null;
  private lastCacheCheckAt = 0;
  private closed = false;

  constructor(
    private readonly config: AppConfig,
    options: VideoServiceOptions = {},
  ) {
    this.cacheRoot = path.resolve(config.dataDir, 'video-cache');
    this.ffmpegPath = options.ffmpegPath ?? 'ffmpeg';
    this.ffprobePath = options.ffprobePath ?? 'ffprobe';
    this.disabled = options.disabled ?? false;
    this.segmentWaitTimeoutMs = options.segmentWaitTimeoutMs ?? DEFAULT_SEGMENT_WAIT_MS;
  }

  setLogger(logger: VideoLogger): void {
    this.logger = logger;
  }

  // --- Tools, metadata and posters ---

  /** Whether both ffmpeg and ffprobe can be started. A failed check is repeated after a while. */
  isTranscodingAvailable(): Promise<boolean> {
    if (this.disabled || this.closed) return Promise.resolve(false);
    if (this.availability) return this.availability;
    const check = Promise.all(
      [this.ffmpegPath, this.ffprobePath].map((tool) =>
        this.runner.run(tool, ['-version'], { timeoutMs: 10_000 }).then(
          (result) => result.code === 0,
          () => false,
        ),
      ),
    ).then((results) => {
      const available = results.every(Boolean);
      if (!available) {
        setTimeout(() => {
          this.availability = null;
        }, AVAILABILITY_RETRY_MS).unref();
      }
      return available;
    });
    this.availability = check;
    return check;
  }

  /**
   * Reads size and duration of a received video into its record and writes the poster next to it.
   * Returns null when it is not a readable video, which never fails the upload.
   */
  async prepareStagedVideo(file: StagedFileInfo, sessionDir: string): Promise<VideoMetadata | null> {
    if (file.size === 0 || !isVideoCandidate(file.mimeType, file.originalName)) return null;
    const metadata = await this.probe(file.stagedFilePath);
    if (!metadata) return null;
    file.width = metadata.width;
    file.height = metadata.height;
    file.durationSec = metadata.durationSec;
    const posterPath = path.join(sessionDir, `${file.id}.webp`);
    if (await this.writePoster(file.stagedFilePath, posterPath, metadata)) {
      file.stagedThumbPath = posterPath;
    }
    return metadata;
  }

  /** Writes the poster of a stored video. A video that yields none is not tried again for a while. */
  async createPoster(source: VideoSource, outputPath: string): Promise<VideoMetadata | null> {
    const key = fileKeyOf(source);
    if ((this.posterFailedUntil.get(key) ?? 0) > Date.now()) return null;
    if (!(await this.isTranscodingAvailable())) return null;
    const metadata = await this.getMetadata(source);
    if (metadata && (await this.writePoster(source.inputPath, outputPath, metadata))) {
      return metadata;
    }
    remember(this.posterFailedUntil, key, Date.now() + UNREADABLE_COOLDOWN_MS);
    return null;
  }

  private async writePoster(
    inputPath: string,
    outputPath: string,
    metadata: VideoMetadata,
  ): Promise<boolean> {
    const maxDimension = this.config.thumbnailMaxDimension;
    try {
      const frame = await extractFrame(this.runner, this.ffmpegPath, inputPath, {
        durationSec: metadata.durationSec,
        maxDimension,
      });
      if (!frame) return false;
      await sharp(frame)
        .resize({ width: maxDimension, height: maxDimension, fit: 'inside', withoutEnlargement: true })
        .webp({ quality: this.config.thumbnailQuality })
        .toFile(outputPath);
      return true;
    } catch (err) {
      this.logger?.warn({ err }, 'video poster extraction failed');
      await fs.rm(outputPath, { force: true }).catch(() => {});
      return false;
    }
  }

  private async probe(inputPath: string): Promise<VideoMetadata | null> {
    if (!(await this.isTranscodingAvailable())) return null;
    try {
      return await probeVideo(this.runner, this.ffprobePath, inputPath);
    } catch (err) {
      this.logger?.warn({ err }, 'video probe failed');
      return null;
    }
  }

  async getMetadata(source: VideoSource): Promise<VideoMetadata | null> {
    const key = fileKeyOf(source);
    const known = this.metadataByFile.get(key);
    if (known) return known;
    if ((this.unreadableUntil.get(key) ?? 0) > Date.now()) return null;
    const running = this.metadataInFlight.get(key);
    if (running) return running;
    const task = this.loadMetadata(source).finally(() => this.metadataInFlight.delete(key));
    this.metadataInFlight.set(key, task);
    return task;
  }

  private async loadMetadata(source: VideoSource): Promise<VideoMetadata | null> {
    const key = fileKeyOf(source);
    try {
      const stored = JSON.parse(
        await fs.readFile(path.join(this.fileDir(source), METADATA_FILE), 'utf8'),
      ) as { version?: number; metadata?: VideoMetadata };
      if (stored.version === METADATA_VERSION && stored.metadata) {
        remember(this.metadataByFile, key, stored.metadata);
        return stored.metadata;
      }
    } catch {
      // Not cached yet, or damaged: probe the file.
    }
    if (!(await this.isTranscodingAvailable())) return null;
    const metadata = await this.probe(source.inputPath);
    if (metadata) await this.storeMetadata(source, metadata);
    else remember(this.unreadableUntil, key, Date.now() + UNREADABLE_COOLDOWN_MS);
    return metadata;
  }

  private async storeMetadata(source: VideoSource, metadata: VideoMetadata): Promise<void> {
    if (this.isInvalidated(source)) return;
    remember(this.metadataByFile, fileKeyOf(source), metadata);
    const dir = this.fileDir(source);
    const target = path.join(dir, METADATA_FILE);
    const temporary = `${target}.${randomUUID()}.tmp`;
    try {
      await fs.mkdir(dir, { recursive: true });
      await fs.writeFile(temporary, JSON.stringify({ version: METADATA_VERSION, metadata }));
      await fs.rename(temporary, target);
    } catch (err) {
      await fs.rm(temporary, { force: true }).catch(() => {});
      if (!isMissingFileError(err)) this.logger?.warn({ err }, 'video metadata cache write failed');
    }
    // The file may have been deleted during the write.
    if (this.isInvalidated(source)) await this.removeFileCache(source);
  }

  // --- Manifest, playlist and segments ---

  async getManifest(
    source: VideoSource,
    options: { baseUrl: string; prefer?: VideoQuality },
  ): Promise<VideoManifestDto> {
    const [available, metadata] = await Promise.all([
      this.isTranscodingAvailable(),
      this.getMetadata(source),
    ]);
    const mimeType = resolveVideoMimeType(source.mimeType, source.originalName);
    const width = metadata?.width ?? source.width;
    const height = metadata?.height ?? source.height;
    const shortSide = shortSideOf({ width, height });
    const targets = available && metadata ? this.targetsOf(source, metadata) : [];

    const preferred = targets.find((target) => target.quality === options.prefer);
    if (preferred) await this.requestEarlyStart(preferred);

    return {
      fileId: source.fileId,
      originalName: source.originalName,
      mimeType,
      durationSec: metadata?.durationSec ?? source.durationSec,
      width,
      height,
      hasAudio: metadata?.hasAudio ?? null,
      videoCodec: metadata?.videoCodec ?? null,
      audioCodec: metadata?.audioCodec ?? null,
      canStreamOriginal:
        metadata?.canStreamOriginal ?? (mimeType === 'video/mp4' || mimeType === 'video/webm'),
      transcodingAvailable:
        available && metadata !== null && metadata.durationSec !== null && shortSide > 0,
      sourceQualityLabel: sourceQualityLabel(shortSide),
      qualities: [
        {
          id: 'original',
          label: '원본',
          height: shortSide || null,
          bitrateKbps: null,
          mode: 'direct',
          status: 'ready',
          url: `${options.baseUrl}/stream`,
        },
        ...targets.map(
          (target): VideoQualityDto => ({
            id: target.quality,
            label: target.quality,
            height: QUALITY_TIERS[target.quality].height,
            bitrateKbps: QUALITY_TIERS[target.quality].bitrateKbps,
            mode: 'hls',
            status: this.statusOf(target),
            url: `${options.baseUrl}/hls/${target.quality}/index.m3u8`,
          }),
        ),
      ],
    };
  }

  async getPlaylist(source: VideoSource, quality: VideoQuality): Promise<string> {
    const target = await this.requireTarget(source, quality);
    if (!this.active.has(target.key)) await this.requestEarlyStart(target);
    return buildPlaylist(target.durationSec);
  }

  /** Opens a segment, encoding it first when needed. The caller has to close the handle. */
  async openSegment(
    source: VideoSource,
    quality: VideoQuality,
    segment: number,
    signal?: AbortSignal,
  ): Promise<OpenedSegment> {
    const target = await this.requireTarget(source, quality);
    if (segment >= target.segmentCount) {
      throw new NotFoundError('VIDEO_SEGMENT_NOT_FOUND', 'Video segment not found');
    }
    // A cache cleanup can remove a segment right after it was encoded, hence the second try.
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const opened = await this.tryOpenSegment(target, segment);
      if (opened) return opened;
      await this.waitForSegment(target, segment, signal);
    }
    const opened = await this.tryOpenSegment(target, segment);
    if (opened) return opened;
    throw this.transcodeFailedError();
  }

  private async tryOpenSegment(target: Target, segment: number): Promise<OpenedSegment | null> {
    let handle: fs.FileHandle;
    try {
      handle = await fs.open(path.join(target.dir, segmentName(segment)), 'r');
    } catch (error) {
      if (isMissingFileError(error)) return null;
      throw error;
    }
    try {
      const { size } = await handle.stat();
      const job = this.active.get(target.key);
      if (job) job.lastRequestAt = Date.now();
      // The cache cleanup removes the directories with the oldest modification time first.
      const now = new Date();
      await fs.utimes(target.dir, now, now).catch(() => {});
      return { handle, size };
    } catch (error) {
      await handle.close().catch(() => {});
      throw error;
    }
  }

  private async requireTarget(source: VideoSource, quality: VideoQuality): Promise<Target> {
    if (!(await this.isTranscodingAvailable())) {
      throw new NotFoundError('VIDEO_TRANSCODING_UNAVAILABLE', 'Video transcoding is not available');
    }
    const metadata = await this.getMetadata(source);
    const target = metadata
      ? this.targetsOf(source, metadata).find((item) => item.quality === quality)
      : undefined;
    if (!target) {
      throw new NotFoundError('VIDEO_QUALITY_NOT_FOUND', 'Quality is not available for this video');
    }
    return target;
  }

  private targetsOf(source: VideoSource, metadata: VideoMetadata): Target[] {
    const { durationSec } = metadata;
    if (durationSec === null) return [];
    return availableQualities(shortSideOf(metadata)).map((quality) => ({
      key: `${fileKeyOf(source)}/${quality}`,
      source,
      quality,
      metadata,
      durationSec,
      segmentCount: countSegments(durationSec),
      dir: path.join(this.fileDir(source), quality),
    }));
  }

  private statusOf(target: Target): VideoQualityStatus {
    if (existsSync(path.join(target.dir, COMPLETE_MARKER))) return 'ready';
    const job = this.active.get(target.key);
    if (job && job.stopReason === null) return 'encoding';
    return this.demands.some((demand) => demand.target.key === target.key) ? 'encoding' : 'pending';
  }

  private transcodeFailedError(): AppError {
    return new AppError(503, 'VIDEO_TRANSCODE_FAILED', 'Video segment could not be encoded');
  }

  // --- Requests of viewers ---

  /** Starts a quality before its first segment is asked for. Nothing waits for the result. */
  private async requestEarlyStart(target: Target): Promise<void> {
    if (this.closed || (this.failedUntil.get(target.key) ?? 0) > Date.now()) return;
    if (existsSync(path.join(target.dir, COMPLETE_MARKER))) return;
    const segment = this.nextMissing(target, await this.readExisting(target), 0);
    if (segment === null || this.closed || this.isInvalidated(target.source)) return;
    const job = this.active.get(target.key);
    if (job) job.lastRequestAt = Date.now();
    this.dropEarlyStarts(target.source);
    this.demands.push({ target, segment, waiter: null });
    this.schedule();
  }

  /** A viewer watches one quality at a time, so a newer wish for the same file replaces this one. */
  private dropEarlyStarts(source: VideoSource): void {
    const fileKey = fileKeyOf(source);
    this.demands = this.demands.filter(
      (demand) => demand.waiter !== null || fileKeyOf(demand.target.source) !== fileKey,
    );
  }

  private async waitForSegment(
    target: Target,
    segment: number,
    signal: AbortSignal | undefined,
  ): Promise<void> {
    if (this.closed) throw new AppError(503, 'SERVER_STOPPING', 'Server is stopping');
    if (this.isInvalidated(target.source)) throw new NotFoundError('FILE_NOT_FOUND', 'File not found');
    if ((this.failedUntil.get(target.key) ?? 0) > Date.now()) throw this.transcodeFailedError();
    if (signal?.aborted) throw new AppError(499, 'CLIENT_CLOSED_REQUEST', 'Client disconnected');

    let demand: Demand | null = null;
    let timer: NodeJS.Timeout | undefined;
    let onAbort: (() => void) | undefined;
    try {
      await new Promise<void>((resolve, reject) => {
        demand = { target, segment, waiter: { resolve, reject } };
        timer = setTimeout(
          () => reject(new AppError(503, 'VIDEO_SEGMENT_TIMEOUT', 'Video segment is not ready yet')),
          this.segmentWaitTimeoutMs,
        );
        onAbort = () => reject(new AppError(499, 'CLIENT_CLOSED_REQUEST', 'Client disconnected'));
        signal?.addEventListener('abort', onAbort, { once: true });

        this.dropEarlyStarts(target.source);
        const job = this.active.get(target.key);
        if (job) job.lastRequestAt = Date.now();
        // It may have been finished since the caller looked for it.
        if (job?.existing.has(segment)) {
          resolve();
          return;
        }
        this.demands.push(demand);
        this.schedule();
      });
    } finally {
      clearTimeout(timer);
      if (onAbort) signal?.removeEventListener('abort', onAbort);
      const count = this.demands.length;
      this.demands = this.demands.filter((item) => item !== demand);
      // A request that gave up may have been holding up another viewer.
      if (this.demands.length !== count) this.schedule();
    }
  }

  private settleDemands(matches: (demand: Demand) => boolean, error?: Error): void {
    const settled = this.demands.filter(matches);
    if (settled.length === 0) return;
    this.demands = this.demands.filter((demand) => !settled.includes(demand));
    for (const { waiter } of settled) {
      if (error) waiter?.reject(error);
      else waiter?.resolve();
    }
  }

  // --- Scheduling ---

  /**
   * Gives the encoder slots to the requests of viewers in order of arrival, stopping background
   * work and encoders nobody waits for. A stopping encoder keeps its slot until it has exited;
   * then this runs again. Left over slots go to the background queue.
   */
  private schedule(): void {
    if (this.closed) return;
    const slots = this.config.videoTranscodeConcurrency;
    let slotsFreeing = [...this.active.values()].filter((job) => job.stopReason !== null).length;
    const handled = new Set<string>();
    const waiting = this.demands.filter((demand) => demand.waiter !== null);
    const early = this.demands.filter((demand) => demand.waiter === null);

    for (const demand of [...waiting, ...early]) {
      const { target, segment } = demand;
      if (handled.has(target.key)) continue;
      const job = this.active.get(target.key);
      if (job) {
        if (job.stopReason !== null) {
          slotsFreeing -= 1;
          handled.add(target.key);
        } else if (demand.waiter === null || this.willReach(job, segment)) {
          this.makeLive(job);
          handled.add(target.key);
        } else if (!this.hasServedWaiter(job)) {
          this.stopJob(job, 'seek');
          handled.add(target.key);
        }
        continue;
      }
      handled.add(target.key);
      if (this.active.size < slots) {
        this.startJob(target, segment, true);
      } else if (slotsFreeing > 0) {
        slotsFreeing -= 1;
      } else {
        const victim = this.findPreemptible(target, demand.waiter !== null);
        if (victim) this.stopJob(victim, 'preempt');
      }
    }
    // An early start has served its purpose once its encoder runs.
    this.demands = this.demands.filter((demand) => {
      const job = this.active.get(demand.target.key);
      return demand.waiter !== null || job === undefined || job.stopReason !== null;
    });

    while (this.active.size < slots) {
      const index = this.backgroundQueue.findIndex((target) => !this.active.has(target.key));
      if (index < 0) break;
      const [target] = this.backgroundQueue.splice(index, 1);
      this.startJob(target!, 0, false);
    }
  }

  private willReach(job: Job, segment: number): boolean {
    if (segment < job.nextSegment) return false;
    const { metadata, durationSec } = job.target;
    return (
      segment - job.nextSegment <= MAX_WAIT_AHEAD ||
      // Past the last picture an encoder cannot start; it has to come from before that point.
      job.nextSegment >= lastPictureSegment(metadata, durationSec)
    );
  }

  private hasServedWaiter(job: Job): boolean {
    return this.demands.some(
      (demand) =>
        demand.waiter !== null &&
        demand.target.key === job.target.key &&
        this.willReach(job, demand.segment),
    );
  }

  private findPreemptible(target: Target, allowPreemptLive: boolean): Job | null {
    const candidates = [...this.active.values()].filter((job) => {
      if (job.stopReason !== null) return false;
      if (!job.live) return true;
      return allowPreemptLive && !this.hasServedWaiter(job);
    });
    const fileKey = fileKeyOf(target.source);
    const rank = (job: Job) => {
      if (!job.live) return 0;
      // Most likely the quality this viewer just switched away from.
      return fileKeyOf(job.target.source) === fileKey ? 1 : 2;
    };
    candidates.sort((a, b) => rank(a) - rank(b) || a.lastRequestAt - b.lastRequestAt);
    return candidates[0] ?? null;
  }

  private enqueueBackground(target: Target): void {
    if (this.closed || this.isInvalidated(target.source)) return;
    if (this.backgroundQueue.some((item) => item.key === target.key)) return;
    this.backgroundQueue.push(target);
    // Lower qualities of all videos come first. The sort is stable, so equals keep their order.
    this.backgroundQueue.sort(
      (a, b) => QUALITY_TIERS[a.quality].height - QUALITY_TIERS[b.quality].height,
    );
  }

  /** Keeps the metadata of a new upload and queues its lower qualities, without waiting. */
  registerUpload(source: VideoSource, metadata: VideoMetadata): void {
    const write = this.storeMetadata(source, metadata).finally(() => {
      this.metadataWrites.delete(write);
    });
    this.metadataWrites.add(write);
    if (!this.config.videoPreencodeEnabled) return;
    const wanted = preencodeQualities(shortSideOf(metadata));
    for (const target of this.targetsOf(source, metadata)) {
      if (!wanted.includes(target.quality)) continue;
      // It would push itself and everything else out of the cache.
      if (estimateBytes(target.quality, target.durationSec) > this.config.videoCacheMaxBytes) continue;
      this.enqueueBackground(target);
    }
    this.schedule();
  }

  // --- Encoder jobs ---

  private startJob(target: Target, segment: number, live: boolean): void {
    const job: Job = {
      target,
      live: false,
      fromBackgroundQueue: !live,
      nextSegment: segment,
      existing: new Set(),
      child: null,
      stopReason: null,
      skipping: false,
      lastRequestAt: Date.now(),
      idleTimer: null,
      done: Promise.resolve(),
    };
    // A live run also replaces a queued one, which it may leave unfinished.
    const queued = this.backgroundQueue.findIndex((item) => item.key === target.key);
    if (queued >= 0) {
      this.backgroundQueue.splice(queued, 1);
      job.fromBackgroundQueue = true;
    }
    this.active.set(target.key, job);
    if (live) this.makeLive(job);
    job.done = this.runJob(job);
  }

  private makeLive(job: Job): void {
    if (job.live) return;
    job.live = true;
    job.lastRequestAt = Date.now();
    this.setNiceness(job, 0);
    this.armIdleTimer(job, this.config.videoTranscodeIdleTimeoutMs);
  }

  private armIdleTimer(job: Job, delayMs: number): void {
    if (job.idleTimer) clearTimeout(job.idleTimer);
    job.idleTimer = setTimeout(() => {
      job.idleTimer = null;
      if (job.stopReason !== null) return;
      const idleMs = Date.now() - job.lastRequestAt;
      const remainingMs = this.config.videoTranscodeIdleTimeoutMs - idleMs;
      if (remainingMs > 0 || this.hasServedWaiter(job)) {
        this.armIdleTimer(job, Math.max(remainingMs, 250));
      } else if (job.fromBackgroundQueue) {
        job.live = false;
        this.setNiceness(job, BACKGROUND_NICENESS);
      } else if (job.target.segmentCount - job.nextSegment > IDLE_FINISH_SEGMENTS) {
        this.stopJob(job, 'idle');
      }
    }, delayMs);
    job.idleTimer.unref();
  }

  private setNiceness(job: Job, niceness: number): void {
    if (job.child?.pid === undefined) return;
    try {
      os.setPriority(job.child.pid, niceness);
    } catch {
      // Raising the priority again needs a privilege, and the process may have exited.
    }
  }

  private stopJob(job: Job, reason: StopReason): void {
    if (job.stopReason === null || reason === 'invalidate' || reason === 'shutdown') {
      job.stopReason = reason;
    }
    if (job.child) this.terminate(job.child);
  }

  private terminate(child: ChildProcess): void {
    if (child.exitCode !== null || child.signalCode !== null || child.killed) return;
    child.kill('SIGTERM');
    const timer = setTimeout(() => child.kill('SIGKILL'), KILL_GRACE_MS);
    child.once('close', () => clearTimeout(timer));
  }

  private async runJob(job: Job): Promise<void> {
    const { target } = job;
    const workDir = path.join(target.dir, `${WORK_DIR_PREFIX}${randomUUID()}`);
    let failed = false;
    try {
      await fs.mkdir(workDir, { recursive: true });
      job.existing = await this.readExisting(target);
      this.settleDemands(
        (demand) => demand.target.key === target.key && job.existing.has(demand.segment),
      );

      let start = this.nextMissing(target, job.existing, job.nextSegment);
      while (start !== null && job.stopReason === null) {
        const from = Math.min(start, lastPictureSegment(target.metadata, target.durationSec));
        const code = await this.encode(job, from, workDir);
        if (job.stopReason !== null) break;
        if (!job.skipping) {
          // The rest is missing when the file holds less than its header says.
          failed = code !== 0 || !job.existing.has(target.segmentCount - 1);
          if (failed) break;
          // A viewer started in the middle; only the background fills in what was before.
          if (!job.fromBackgroundQueue) break;
        }
        start = this.nextMissing(target, job.existing, job.nextSegment);
      }
    } catch (err) {
      failed = job.stopReason === null;
      if (failed) this.logger?.warn({ err, target: target.key }, 'video transcode failed');
    }

    if (failed) {
      remember(this.failedUntil, target.key, Date.now() + FAILURE_COOLDOWN_MS);
      this.settleDemands(
        (demand) => demand.target.key === target.key,
        this.transcodeFailedError(),
      );
    }
    if (job.idleTimer) clearTimeout(job.idleTimer);
    await fs.rm(workDir, { recursive: true, force: true }).catch(() => {});

    const complete = job.existing.size === target.segmentCount;
    if (complete && !this.isInvalidated(target.source)) {
      try {
        writeFileSync(path.join(target.dir, COMPLETE_MARKER), '');
      } catch (err) {
        this.logger?.warn({ err, target: target.key }, 'video cache marker write failed');
      }
    }
    this.active.delete(target.key);
    if (job.fromBackgroundQueue && !complete && !failed) this.enqueueBackground(target);
    void this.enforceCacheLimit();
    this.schedule();
  }

  /** Runs ffmpeg from a segment on and publishes each segment once it is whole. */
  private encode(job: Job, startSegment: number, workDir: string): Promise<number | null> {
    const { target } = job;
    const { metadata, durationSec, segmentCount } = target;
    const leadSec = timestampLeadSec(metadata.frameRate);
    job.nextSegment = startSegment;
    job.skipping = false;

    const child = spawn(
      this.ffmpegPath,
      buildTranscodeArgs({
        inputPath: target.source.inputPath,
        quality: target.quality,
        metadata,
        durationSec,
        startSegment,
      }),
      { cwd: workDir, stdio: ['ignore', 'pipe', 'pipe'] },
    );
    job.child = child;
    if (!job.live) this.setNiceness(job, BACKGROUND_NICENESS);

    let held: number | null = null;
    let publishError: Error | null = null;
    const publish = (segment: number) => {
      try {
        this.publishSegment(job, segment, workDir);
      } catch (err) {
        publishError = err as Error;
        this.terminate(child);
      }
    };
    const readLine = (line: string) => {
      const [name = '', , endText = ''] = line.trim().split(',');
      const segment = parseSegmentName(name);
      const endSec = Number.parseFloat(endText) - leadSec;
      if (segment === null || segment >= segmentCount || !Number.isFinite(endSec)) return;
      if (job.stopReason !== null || job.skipping || publishError) return;
      // A terminated ffmpeg reports the segment it had to cut short like any other. One that ends
      // before its time, and the last one, therefore only count after a clean exit.
      const dueSec = (segment + 1) * SEGMENT_SECONDS;
      if (segment < segmentCount - 1 && endSec >= dueSec - TIMESTAMP_TOLERANCE_SEC) {
        publish(segment);
      } else if (endSec > segment * SEGMENT_SECONDS + TIMESTAMP_TOLERANCE_SEC) {
        held = segment;
      }
    };

    let rest = '';
    child.stdout.on('data', (chunk: Buffer) => {
      const lines = (rest + chunk.toString('latin1')).split('\n');
      rest = lines.pop() ?? '';
      lines.forEach(readLine);
    });
    let stderr = '';
    child.stderr.on('data', (chunk: Buffer) => {
      stderr = (stderr + chunk.toString('utf8')).slice(-4_000);
    });

    return new Promise((resolve, reject) => {
      child.once('error', (error) => {
        job.child = null;
        reject(error);
      });
      child.once('close', (code) => {
        job.child = null;
        const interrupted = job.stopReason !== null || job.skipping;
        if (code === 0 && held !== null && !interrupted && !publishError) publish(held);
        if (publishError) {
          reject(publishError);
          return;
        }
        if (code !== 0 && !interrupted) {
          this.logger?.warn({ target: target.key, code, stderr }, 'ffmpeg exited with an error');
        }
        resolve(code);
      });
    });
  }

  /** Synchronous, so that a segment, its bookkeeping and its waiting requests never disagree. */
  private publishSegment(job: Job, segment: number, workDir: string): void {
    const { target } = job;
    const name = segmentName(segment);
    if (job.existing.has(segment)) {
      unlinkSync(path.join(workDir, name));
    } else {
      renameSync(path.join(workDir, name), path.join(target.dir, name));
      job.existing.add(segment);
    }
    job.nextSegment = segment + 1;
    this.settleDemands(
      (demand) => demand.target.key === target.key && demand.segment === segment,
    );

    if (job.existing.has(segment + 1)) {
      const next = this.nextMissing(target, job.existing, segment + 1);
      if (next === null || next < segment || next - segment > MIN_SKIP_SEGMENTS) {
        job.skipping = true;
        if (job.child) this.terminate(job.child);
      }
    }
    if (Date.now() - this.lastCacheCheckAt > CACHE_CHECK_INTERVAL_MS) void this.enforceCacheLimit();
    // This viewer has been served; others may be waiting for the slot.
    if (this.demands.length > 0) this.schedule();
  }

  private async readExisting(target: Target): Promise<Set<number>> {
    const names = await fs.readdir(target.dir).catch((error: unknown) => {
      if (isMissingFileError(error)) return [];
      throw error;
    });
    const segments = names.map(parseSegmentName).filter((segment) => segment !== null);
    return new Set(segments.filter((segment) => segment < target.segmentCount));
  }

  /** The first missing segment from a position on, or else the first one before it. */
  private nextMissing(target: Target, existing: Set<number>, from: number): number | null {
    for (let offset = 0; offset < target.segmentCount; offset += 1) {
      const segment = (from + offset) % target.segmentCount;
      if (!existing.has(segment)) return segment;
    }
    return null;
  }

  // --- Cache ---

  private fileDir(source: Pick<VideoSource, 'ownerScope' | 'ownerId' | 'fileId'>): string {
    return path.join(this.cacheRoot, source.ownerScope, source.ownerId, source.fileId);
  }

  /** Removes the least recently used qualities until the cache fits its limit. */
  enforceCacheLimit(): Promise<void> {
    this.cacheCheck ??= this.evictLeastRecentlyUsed()
      .catch((err: unknown) => this.logger?.warn({ err }, 'video cache cleanup failed'))
      .finally(() => {
        this.cacheCheck = null;
      });
    return this.cacheCheck;
  }

  private async evictLeastRecentlyUsed(): Promise<void> {
    this.lastCacheCheckAt = Date.now();
    const entries: Array<{ key: string; dir: string; size: number; usedAt: number }> = [];
    for (const { key, dir } of await this.listQualityDirs()) {
      const stat = await fs.stat(dir).catch(() => null);
      if (stat) entries.push({ key, dir, size: await this.sizeOf(dir), usedAt: stat.mtimeMs });
    }
    let total = entries.reduce((sum, entry) => sum + entry.size, 0);
    entries.sort((a, b) => a.usedAt - b.usedAt);
    for (const entry of entries) {
      if (total <= this.config.videoCacheMaxBytes) break;
      if (this.active.has(entry.key)) continue;
      const trash = path.join(this.cacheRoot, `${TRASH_PREFIX}${randomUUID()}`);
      try {
        // In the same tick as the check above, so no encoder can start on a half removed cache.
        renameSync(entry.dir, trash);
      } catch (error) {
        if (isMissingFileError(error)) continue;
        throw error;
      }
      total -= entry.size;
      await fs.rm(trash, { recursive: true, force: true });
    }
  }

  private async sizeOf(dir: string): Promise<number> {
    let size = 0;
    const entries = await fs.readdir(dir, { recursive: true }).catch(() => []);
    for (const entry of entries) {
      const stat = await fs.stat(path.join(dir, entry)).catch(() => null);
      if (stat?.isFile()) size += stat.size;
    }
    return size;
  }

  private async listQualityDirs(): Promise<Array<{ key: string; dir: string }>> {
    const found: Array<{ key: string; dir: string }> = [];
    const list = (dir: string) => fs.readdir(dir).catch(() => [] as string[]);
    for (const scope of ['bundles', 'direct-transfers']) {
      for (const ownerId of await list(path.join(this.cacheRoot, scope))) {
        for (const fileId of await list(path.join(this.cacheRoot, scope, ownerId))) {
          const fileDir = path.join(this.cacheRoot, scope, ownerId, fileId);
          for (const quality of (await list(fileDir)).filter(isVideoQuality)) {
            found.push({
              key: `${scope}/${ownerId}/${fileId}/${quality}`,
              dir: path.join(fileDir, quality),
            });
          }
        }
      }
    }
    return found;
  }

  private isInvalidated(source: VideoSource): boolean {
    return (
      this.invalidated.has(fileKeyOf(source)) ||
      this.invalidated.has(`${source.ownerScope}/${source.ownerId}`)
    );
  }

  private async removeFileCache(source: VideoSource): Promise<void> {
    await fs.rm(this.fileDir(source), { recursive: true, force: true }).catch(() => {});
    if (this.invalidated.has(`${source.ownerScope}/${source.ownerId}`)) {
      await fs.rmdir(path.dirname(this.fileDir(source))).catch(() => {});
    }
  }

  invalidateOwner(ownerScope: VideoOwnerScope, ownerId: string): Promise<void> {
    return this.invalidate(`${ownerScope}/${ownerId}`);
  }

  invalidateFile(ownerScope: VideoOwnerScope, ownerId: string, fileId: string): Promise<void> {
    return this.invalidate(`${ownerScope}/${ownerId}/${fileId}`);
  }

  /** Stops all work on deleted files, then removes their cache. Best effort, never throws. */
  private async invalidate(prefix: string): Promise<void> {
    remember(this.invalidated, prefix, true);
    const isAffected = (key: string) => key === prefix || key.startsWith(`${prefix}/`);
    this.backgroundQueue = this.backgroundQueue.filter((target) => !isAffected(target.key));
    this.settleDemands(
      (demand) => isAffected(demand.target.key),
      new NotFoundError('FILE_NOT_FOUND', 'File not found'),
    );
    for (const key of this.metadataByFile.keys()) {
      if (isAffected(key)) this.metadataByFile.delete(key);
    }
    const jobs = [...this.active.values()].filter((job) => isAffected(job.target.key));
    for (const job of jobs) this.stopJob(job, 'invalidate');
    await Promise.allSettled(jobs.map((job) => job.done));
    await fs.rm(path.join(this.cacheRoot, prefix), { recursive: true, force: true }).catch(() => {});
  }

  /** Removes what a crash or a deletion while the server was down left behind. */
  async cleanupOrphans(
    activeBundleIds: ReadonlySet<string>,
    activeTransferIds: ReadonlySet<string>,
  ): Promise<number> {
    let removed = 0;
    const remove = (target: string) => fs.rm(target, { recursive: true, force: true });
    const activeIds: Record<VideoOwnerScope, ReadonlySet<string>> = {
      bundles: activeBundleIds,
      'direct-transfers': activeTransferIds,
    };
    for (const [scope, ids] of Object.entries(activeIds)) {
      const scopeDir = path.join(this.cacheRoot, scope);
      await fs.mkdir(scopeDir, { recursive: true });
      for (const ownerId of await fs.readdir(scopeDir)) {
        if (ids.has(ownerId)) continue;
        await remove(path.join(scopeDir, ownerId));
        removed += 1;
      }
    }
    for (const entry of await fs.readdir(this.cacheRoot)) {
      if (entry.startsWith(TRASH_PREFIX)) await remove(path.join(this.cacheRoot, entry));
    }
    for (const { dir } of await this.listQualityDirs()) {
      for (const entry of await fs.readdir(dir)) {
        if (entry.startsWith(WORK_DIR_PREFIX)) await remove(path.join(dir, entry));
      }
    }
    return removed;
  }

  /** Stops every process and timer. Waiting requests fail, so that the listeners can close. */
  async shutdown(): Promise<void> {
    this.closed = true;
    this.backgroundQueue = [];
    this.settleDemands(() => true, new AppError(503, 'SERVER_STOPPING', 'Server is stopping'));
    this.runner.close();
    const jobs = [...this.active.values()];
    for (const job of jobs) this.stopJob(job, 'shutdown');
    await Promise.allSettled(jobs.map((job) => job.done));
    await Promise.allSettled([...this.metadataWrites]);
    await this.cacheCheck;
  }
}
