import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createWriteStream } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { Transform, type Readable, type TransformCallback } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { AppConfig } from '../config.js';
import type { BundleDatabase, EvictionSummary } from '../db/bundleDatabase.js';
import type { ArielDatabase } from '../db/database.js';
import {
  BadRequestError,
  ConflictError,
  ForbiddenError,
  PayloadTooLargeError,
} from '../errors.js';
import type {
  BundleRecord,
  BundleStagingSession,
  BundleWithFiles,
  CommitBundleResult,
  FileRecord,
  OrphanCleanupReport,
  StagedFileInfo,
  StagingSession,
  StorageDto,
  StorageListDto,
  StorageStats,
} from '../types.js';
import { reorderStagedFiles } from '../types.js';
import { type DiskUsageProvider, readDiskUsage } from './diskUsage.js';
import { sanitizeFilename, sanitizeMimeType } from './downloadUtils.js';
import { AsyncMutex } from './mutex.js';
import { type OpenStorage, type StorageRegistry } from './storageRegistry.js';
import { generatePreview, generateThumbnail, isThumbnailCandidate } from './thumbnail.js';
import type { DocumentService, DocumentSource } from './documentService.js';
import type { VideoMetadata } from './videoProbe.js';
import { type VideoService, type VideoSource, isVideoCandidate } from './videoService.js';

const BYTES_PER_GB = 1024 * 1024 * 1024;
const STORAGE_NAME_MAX_LENGTH = 10;

const floorToGb = (bytes: number) => Math.floor(Math.max(0, bytes) / BYTES_PER_GB) * BYTES_PER_GB;

function parseStorageName(value: string): string {
  const name = value.trim();
  if (name.length === 0 || name.length > STORAGE_NAME_MAX_LENGTH) {
    throw new BadRequestError(
      'INVALID_STORAGE_NAME',
      `Storage name must have 1 to ${STORAGE_NAME_MAX_LENGTH} characters`,
    );
  }
  return name;
}

function assertStorageCapacity(maxBytes: number, limitBytes: number): void {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < BYTES_PER_GB || maxBytes % BYTES_PER_GB !== 0) {
    throw new BadRequestError('INVALID_STORAGE_CAPACITY', 'Storage capacity must be whole GB');
  }
  if (maxBytes > limitBytes) {
    throw new ConflictError('STORAGE_EXCEEDS_DISK', 'Storage capacity exceeds the server disk', {
      limitBytes,
    });
  }
}

function exceedsMaxStorageError(maxBytes: number): PayloadTooLargeError {
  return new PayloadTooLargeError(
    'BUNDLE_EXCEEDS_MAX_STORAGE',
    `Bundle size exceeds the maximum storage capacity of ${maxBytes} bytes`,
    { maxBytes },
  );
}

async function moveFile(source: string, destination: string): Promise<void> {
  try {
    await fs.rename(source, destination);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EXDEV') throw error;
    await fs.copyFile(source, destination);
    await fs.unlink(source);
  }
}

function resolveInside(baseDir: string, key: string): string {
  const resolved = path.resolve(baseDir, key);
  const relative = path.relative(baseDir, resolved);
  if (
    key.includes('\0') ||
    relative === '' ||
    relative === '..' ||
    relative.startsWith(`..${path.sep}`) ||
    path.isAbsolute(relative)
  ) {
    throw new BadRequestError('INVALID_STORAGE_KEY', 'Storage key resolves outside its directory');
  }
  return resolved;
}

class FileStagingSession implements BundleStagingSession {
  private readonly staged: StagedFileInfo[] = [];
  private committedBytes = 0;
  // Committed, in-flight and kept bytes, so concurrent stages share one budget.
  private reservedBytes = 0;
  private keptBytes = 0;
  private nextSortOrder = 0;
  private cleanedUp = false;

  constructor(
    readonly stagingId: string,
    readonly sessionDir: string,
    private readonly maxBytes: number,
  ) {}

  get totalBytes(): number {
    return this.committedBytes;
  }

  get files(): readonly StagedFileInfo[] {
    return this.staged;
  }

  reserveKeptBytes(bytes: number): void {
    this.reservedBytes += bytes - this.keptBytes;
    this.keptBytes = bytes;
    if (this.reservedBytes > this.maxBytes) throw exceedsMaxStorageError(this.maxBytes);
  }

  async stageFileStream(input: {
    stream: Readable;
    originalName: string;
    mimeType: string;
  }): Promise<StagedFileInfo> {
    if (this.cleanedUp) {
      input.stream.destroy();
      throw new Error('Staging session has already been cleaned up');
    }
    if (input.stream.destroyed && !input.stream.readableEnded) {
      throw new BadRequestError('INCOMPLETE_UPLOAD', 'Upload stream ended before the file was received');
    }

    const fileId = randomUUID();
    const sortOrder = this.nextSortOrder++;
    const stagedFilePath = path.join(this.sessionDir, fileId);
    const hash = createHash('sha256');
    let fileBytes = 0;

    const meter = new Transform({
      transform: (chunk: Buffer, _encoding, callback: TransformCallback) => {
        if (this.reservedBytes + chunk.length > this.maxBytes) {
          callback(exceedsMaxStorageError(this.maxBytes));
          return;
        }
        this.reservedBytes += chunk.length;
        fileBytes += chunk.length;
        hash.update(chunk);
        callback(null, chunk);
      },
    });
    const output = createWriteStream(stagedFilePath, { flags: 'wx' });

    try {
      // On any failure, pipeline destroys the source, the meter and the write stream.
      await pipeline(input.stream, meter, output);
    } catch (error) {
      input.stream.destroy();
      output.destroy();
      // Wait for the descriptor to close, or a pending open could recreate the file after rm.
      if (!output.closed) await once(output, 'close').catch(() => {});
      await fs.rm(stagedFilePath, { force: true }).catch(() => {});
      this.reservedBytes -= fileBytes;
      throw error;
    }

    const info: StagedFileInfo = {
      id: fileId,
      originalName: sanitizeFilename(input.originalName),
      mimeType: sanitizeMimeType(input.mimeType),
      size: fileBytes,
      sha256: hash.digest('hex'),
      stagedFilePath,
      stagedThumbPath: null,
      width: null,
      height: null,
      durationSec: null,
      sortOrder,
    };
    this.committedBytes += fileBytes;
    this.staged.push(info);
    this.staged.sort((a, b) => a.sortOrder - b.sortOrder);
    return info;
  }

  reorder(fileIds: readonly string[]): void {
    reorderStagedFiles(this.staged, fileIds);
  }

  async cleanup(): Promise<void> {
    this.cleanedUp = true;
    await fs.rm(this.sessionDir, { recursive: true, force: true });
  }
}

export interface ResolvedPreviewFile {
  filePath: string;
  contentType: string;
  size: number;
  isAnimated: boolean;
}

export class StorageService {
  private readonly filesDir: string;
  private readonly thumbsDir: string;
  private readonly stagingDir: string;
  private readonly commitMutex = new AsyncMutex();
  private readonly inFlightPreviews = new Map<string, Promise<ResolvedPreviewFile | null>>();
  private readonly inFlightThumbs = new Map<string, Promise<string | null>>();

  constructor(
    private readonly config: AppConfig,
    private readonly db: ArielDatabase,
    private readonly storages: StorageRegistry,
    /** Without it, videos are stored like any other file. */
    private readonly video: VideoService | null = null,
    private readonly documents: DocumentService | null = null,
    private readonly readDisk: DiskUsageProvider = readDiskUsage,
    /** Hears of every bundle whose files were removed. */
    private readonly onBundleRemoved: (bundleId: string) => void = () => {},
  ) {
    this.filesDir = path.resolve(config.dataDir, 'files');
    this.thumbsDir = path.resolve(config.dataDir, 'thumbs');
    this.stagingDir = path.resolve(config.dataDir, 'staging');
  }

  async ensureDirectories(): Promise<void> {
    for (const dir of [this.config.dataDir, this.filesDir, this.thumbsDir, this.stagingDir]) {
      await fs.mkdir(dir, { recursive: true });
    }
  }

  resolveFilePath(storageKey: string): string {
    return resolveInside(this.filesDir, storageKey);
  }

  resolveThumbPath(thumbKey: string): string {
    return resolveInside(this.thumbsDir, thumbKey);
  }

  async resolveOrCreatePreview(file: FileRecord): Promise<ResolvedPreviewFile | null> {
    const existing = this.inFlightPreviews.get(file.id);
    if (existing) return existing;

    const task = this.resolveOrCreatePreviewInternal(file).finally(() => {
      if (this.inFlightPreviews.get(file.id) === task) {
        this.inFlightPreviews.delete(file.id);
      }
    });
    this.inFlightPreviews.set(file.id, task);
    return task;
  }

  private async resolveOrCreatePreviewInternal(
    file: FileRecord,
  ): Promise<ResolvedPreviewFile | null> {
    const originalPath = this.resolveFilePath(file.storageKey);
    let origStat;
    try {
      origStat = await fs.lstat(originalPath);
      if (!origStat.isFile()) return null;
    } catch {
      return null;
    }

    const originalResult: ResolvedPreviewFile = {
      filePath: originalPath,
      contentType: sanitizeMimeType(file.mimeType),
      size: origStat.size,
      isAnimated: false,
    };

    if (!isThumbnailCandidate(file.mimeType) || origStat.size === 0) {
      return null;
    }

    const previewKey = `${file.bundleId}/${file.id}.preview.webp`;
    const previewPath = this.resolveThumbPath(previewKey);
    try {
      const cachedStat = await fs.lstat(previewPath);
      if (cachedStat.isFile() && cachedStat.size > 0) {
        return {
          filePath: previewPath,
          contentType: 'image/webp',
          size: cachedStat.size,
          isAnimated: false,
        };
      }
    } catch {
      // Cache miss; generate on demand below.
    }

    const bundleThumbsDir = path.join(this.thumbsDir, file.bundleId);
    const generated = await generatePreview(originalPath, previewPath, origStat.size);

    // Guard against concurrent bundle deletion or FIFO eviction while sharp was running.
    if (!this.storages.findFile(file.id)) {
      await fs.rm(previewPath, { force: true }).catch(() => {});
      await fs.rmdir(bundleThumbsDir).catch(() => {});
      return null;
    }

    if (generated.kind === 'blocked' || generated.kind === 'failed') {
      await fs.rmdir(bundleThumbsDir).catch(() => {});
      return null;
    }

    if (generated.kind === 'webp') {
      return {
        filePath: previewPath,
        contentType: 'image/webp',
        size: generated.size,
        isAnimated: false,
      };
    }

    await fs.rmdir(bundleThumbsDir).catch(() => {});
    if (generated.kind === 'animated') {
      return { ...originalResult, isAnimated: true };
    }

    return originalResult;
  }

  /** Makes thumbnails of images and videos. Returns what was read from each readable video. */
  private async prepareStagedMedia(
    stagingSession: StagingSession,
  ): Promise<Map<string, VideoMetadata>> {
    const videos = new Map<string, VideoMetadata>();
    for (const file of stagingSession.files) {
      if (file.size === 0) continue;
      if (!isThumbnailCandidate(file.mimeType)) {
        const metadata = await this.video?.prepareStagedVideo(file, stagingSession.sessionDir);
        if (metadata) videos.set(file.id, metadata);
        continue;
      }
      const thumbPath = path.join(stagingSession.sessionDir, `${file.id}.webp`);
      const thumb = await generateThumbnail(file.stagedFilePath, thumbPath, {
        maxDimension: this.config.thumbnailMaxDimension,
        quality: this.config.thumbnailQuality,
      });
      if (thumb.generated) {
        file.stagedThumbPath = thumbPath;
        file.width = thumb.width;
        file.height = thumb.height;
      }
    }
    return videos;
  }

  /** Hands the videos of a stored upload over, which starts background encoding. */
  private registerVideos(
    files: readonly FileRecord[],
    videos: ReadonlyMap<string, VideoMetadata>,
  ): void {
    for (const file of files) {
      const metadata = videos.get(file.id);
      if (metadata) this.video?.registerUpload(this.videoSourceOf(file), metadata);
    }
  }

  documentSourceOf(file: FileRecord): DocumentSource {
    return {
      ownerScope: 'bundles',
      ownerId: file.bundleId,
      fileId: file.id,
      inputPath: this.resolveFilePath(file.storageKey),
      mimeType: file.mimeType,
      originalName: file.originalName,
    };
  }

  videoSourceOf(file: FileRecord): VideoSource {
    return {
      ownerScope: 'bundles',
      ownerId: file.bundleId,
      fileId: file.id,
      inputPath: this.resolveFilePath(file.storageKey),
      mimeType: file.mimeType,
      originalName: file.originalName,
      durationSec: file.durationSec,
      width: file.width,
      height: file.height,
    };
  }

  /**
   * Returns the thumbnail key of a file. A video stored without one gets it now, together with
   * its size and duration, so that later deletions find the thumbnail.
   */
  async resolveOrCreateThumbKey(file: FileRecord): Promise<string | null> {
    if (file.thumbKey !== null || !this.video) return file.thumbKey;
    if (!isVideoCandidate(file.mimeType, file.originalName)) return null;
    const existing = this.inFlightThumbs.get(file.id);
    if (existing) return existing;
    const task = this.createVideoThumb(file, this.video).finally(() => {
      this.inFlightThumbs.delete(file.id);
    });
    this.inFlightThumbs.set(file.id, task);
    return task;
  }

  private async createVideoThumb(file: FileRecord, video: VideoService): Promise<string | null> {
    const stagedPath = path.join(this.stagingDir, `${randomUUID()}.webp`);
    try {
      const metadata = await video.createPoster(this.videoSourceOf(file), stagedPath);
      if (!metadata) return null;
      // Under the mutex, so that a deletion comes either before or after both steps.
      return await this.commitMutex.runExclusive(async () => {
        const thumbKey = `${file.bundleId}/${file.id}.webp`;
        const stored = this.storages.findFile(file.id);
        if (!stored) return null;
        await this.moveIntoSharedDir(stagedPath, this.resolveThumbPath(thumbKey));
        stored.bundles.updateFileThumbnailMetadata(file.id, {
          thumbKey,
          width: metadata.width,
          height: metadata.height,
          durationSec: metadata.durationSec,
        });
        return thumbKey;
      });
    } finally {
      await fs.rm(stagedPath, { force: true }).catch(() => {});
    }
  }

  async cleanupOrphansOnStartup(): Promise<OrphanCleanupReport> {
    // Held under the commit mutex: a commit has files on disk before its DB row exists.
    return this.commitMutex.runExclusive(async () => {
      await this.ensureDirectories();

      const stagingEntries = await fs.readdir(this.stagingDir);
      for (const entry of stagingEntries) {
        await fs.rm(path.join(this.stagingDir, entry), { recursive: true, force: true });
      }

      const activeIds = this.storages.listAllActiveBundleIds();
      return {
        removedStagingEntries: stagingEntries.length,
        removedOrphanFileDirs: await this.removeInactiveEntries(this.filesDir, activeIds),
        removedOrphanThumbDirs: await this.removeInactiveEntries(this.thumbsDir, activeIds),
      };
    });
  }

  /** Receives files for a bundle of the given storage, up to the capacity of that storage. */
  async createStagingSession(storageId: string): Promise<BundleStagingSession> {
    const { maxBytes } = this.storages.get(storageId).record;
    const stagingId = randomUUID();
    const sessionDir = path.join(this.stagingDir, stagingId);
    await fs.mkdir(sessionDir, { recursive: true });
    return new FileStagingSession(stagingId, sessionDir, maxBytes);
  }

  private assertDeviceApproved(deviceId: string | null): void {
    if (deviceId === null) return;
    if (this.db.getDeviceById(deviceId)?.status !== 'APPROVED') {
      throw new ForbiddenError('DEVICE_REVOKED', 'Device is no longer approved');
    }
  }

  async commitBundle(input: {
    storageId: string;
    stagingSession: StagingSession;
    title: string | null;
    memo: string | null;
    /** Already normalized. */
    tags: readonly string[];
    uploadedByDeviceId: string | null;
    viewerId: string | null;
  }): Promise<CommitBundleResult> {
    const { stagingSession } = input;
    try {
      if (stagingSession.files.length === 0) {
        throw new BadRequestError('EMPTY_BUNDLE', 'At least one file is required');
      }
      // Image and video work happens before taking the mutex to keep the critical section short.
      const videos = await this.prepareStagedMedia(stagingSession);

      const result = await this.commitMutex.runExclusive(async () => {
        this.assertDeviceApproved(input.uploadedByDeviceId);

        const { record: storage, bundles } = this.storages.get(input.storageId);
        // Checked again inside the transaction; here it saves moving files that cannot stay.
        bundles.assertFits(stagingSession.totalBytes, storage.maxBytes);

        const bundleId = randomUUID();
        const now = Date.now();
        const bundleFilesDir = path.join(this.filesDir, bundleId);
        const bundleThumbsDir = path.join(this.thumbsDir, bundleId);

        let bundle: BundleWithFiles;
        let evictedIds: string[];
        try {
          await fs.mkdir(bundleFilesDir, { recursive: true });
          const fileRecords: FileRecord[] = [];
          for (const file of stagingSession.files) {
            await moveFile(file.stagedFilePath, path.join(bundleFilesDir, file.id));
            let thumbKey: string | null = null;
            if (file.stagedThumbPath !== null) {
              await fs.mkdir(bundleThumbsDir, { recursive: true });
              await moveFile(file.stagedThumbPath, path.join(bundleThumbsDir, `${file.id}.webp`));
              thumbKey = `${bundleId}/${file.id}.webp`;
            }
            fileRecords.push({
              id: file.id,
              bundleId,
              originalName: file.originalName,
              mimeType: file.mimeType,
              size: file.size,
              sha256: file.sha256,
              storageKey: `${bundleId}/${file.id}`,
              thumbKey,
              width: file.width,
              height: file.height,
              durationSec: file.durationSec,
              sortOrder: file.sortOrder,
              createdAt: now,
            });
          }

          const record: BundleRecord = {
            id: bundleId,
            title: input.title,
            memo: input.memo,
            totalSize: fileRecords.reduce((sum, file) => sum + file.size, 0),
            fileCount: fileRecords.length,
            createdAt: now,
            uploadedByDeviceId: input.uploadedByDeviceId,
            bookmarked: false,
          };
          this.assertDeviceApproved(input.uploadedByDeviceId);
          const committed = bundles.commitBundleAndEvictFifo({
            bundle: record,
            files: fileRecords,
            tags: input.tags,
            maxStorageBytes: storage.maxBytes,
            viewerId: input.viewerId,
          });
          bundle = committed.bundle;
          evictedIds = committed.evicted.map((item) => item.bundleId);
        } catch (error) {
          await this.removeBundleDirs(bundleId);
          throw error;
        }

        for (const id of evictedIds) {
          await this.removeBundleDirs(id);
        }

        return {
          bundle,
          evictedBundleIds: evictedIds,
          storage: this.getStorageStats(input.storageId),
        };
      });
      this.registerVideos(result.bundle.files, videos);
      return result;
    } finally {
      // A cleanup failure must not mask the outcome; startup cleanup sweeps leftovers.
      await stagingSession.cleanup().catch(() => {});
    }
  }

  /**
   * Keeps the files named in keepFileIds, removes the others and appends the staged ones.
   * An undefined title, memo or tags leaves the stored value as it is. The bundle moves when
   * storageId is not the storage it is in.
   */
  async updateBundle(input: {
    bundleId: string;
    storageId: string;
    stagingSession: StagingSession;
    keepFileIds: readonly string[];
    title: string | null | undefined;
    memo: string | null | undefined;
    /** Already normalized. */
    tags: readonly string[] | undefined;
    /** Device that sends the edit. The bundle keeps its original uploader. */
    uploadedByDeviceId: string | null;
    viewerId: string | null;
  }): Promise<CommitBundleResult> {
    const { bundleId, stagingSession, keepFileIds } = input;
    try {
      // Image and video work happens before taking the mutex to keep the critical section short.
      const videos = await this.prepareStagedMedia(stagingSession);

      const result = await this.commitMutex.runExclusive(async () => {
        this.assertDeviceApproved(input.uploadedByDeviceId);

        const source = this.storages.getByBundle(bundleId);
        const target = this.storages.get(input.storageId);
        const { bundle: existing, keptFiles } = source.bundles.splitBundleFiles(
          bundleId,
          keepFileIds,
        );
        if (keptFiles.length + stagingSession.files.length === 0) {
          throw new BadRequestError('EMPTY_BUNDLE', 'At least one file is required');
        }
        const keptBytes = keptFiles.reduce((sum, file) => sum + file.size, 0);
        // Checked again inside the transaction; here it saves moving files that cannot stay.
        target.bundles.assertFits(
          keptBytes + stagingSession.totalBytes,
          target.record.maxBytes,
          bundleId,
        );

        const now = Date.now();
        const bundleFilesDir = path.join(this.filesDir, bundleId);
        const bundleThumbsDir = path.join(this.thumbsDir, bundleId);
        // The directories hold the current files, so a failure removes only what was moved here.
        const movedPaths = new Map<string, string[]>();

        let updated: ReturnType<BundleDatabase['updateBundleAndEvictFifo']>;
        try {
          await fs.mkdir(bundleFilesDir, { recursive: true });
          const newFiles: FileRecord[] = [];
          for (const file of stagingSession.files) {
            const filePath = path.join(bundleFilesDir, file.id);
            movedPaths.set(file.id, [filePath]);
            await moveFile(file.stagedFilePath, filePath);
            let thumbKey: string | null = null;
            if (file.stagedThumbPath !== null) {
              const thumbPath = path.join(bundleThumbsDir, `${file.id}.webp`);
              movedPaths.set(file.id, [filePath, thumbPath]);
              await this.moveIntoSharedDir(file.stagedThumbPath, thumbPath);
              thumbKey = `${bundleId}/${file.id}.webp`;
            }
            newFiles.push({
              id: file.id,
              bundleId,
              originalName: file.originalName,
              mimeType: file.mimeType,
              size: file.size,
              sha256: file.sha256,
              storageKey: `${bundleId}/${file.id}`,
              thumbKey,
              width: file.width,
              height: file.height,
              durationSec: file.durationSec,
              sortOrder: file.sortOrder,
              createdAt: now,
            });
          }

          const edit = {
            bundleId,
            title: input.title === undefined ? existing.title : input.title,
            memo: input.memo === undefined ? existing.memo : input.memo,
            tags: input.tags ?? existing.tags,
            keepFileIds,
            newFiles,
            maxStorageBytes: target.record.maxBytes,
          };
          this.assertDeviceApproved(input.uploadedByDeviceId);
          updated =
            source === target
              ? source.bundles.updateBundleAndEvictFifo(edit)
              : this.moveEditedBundle(source, target, edit, input.viewerId);
        } catch (error) {
          // A move that fails after its first commit has stored the new files already.
          const unused = [...movedPaths].filter(([id]) => !this.storages.findFile(id));
          await Promise.allSettled(
            unused.flatMap(([, paths]) => paths.map((moved) => fs.rm(moved, { force: true }))),
          );
          throw error;
        }

        await this.removeFileAssets(updated.removedFiles);
        const evictedIds = updated.evicted.map((item) => item.bundleId);
        for (const id of evictedIds) {
          await this.removeBundleDirs(id);
        }

        return {
          bundle: updated.bundle,
          evictedBundleIds: evictedIds,
          storage: this.getStorageStats(input.storageId),
        };
      });
      this.registerVideos(result.bundle.files, videos);
      return result;
    } finally {
      // A cleanup failure must not mask the outcome; startup cleanup sweeps leftovers.
      await stagingSession.cleanup().catch(() => {});
    }
  }

  /**
   * Stores the edited bundle in the target before the source forgets it. The registry finishes a
   * move that gets interrupted in between. The files stay where they are, as their directories
   * belong to the bundle and not to a storage.
   */
  private moveEditedBundle(
    source: OpenStorage,
    target: OpenStorage,
    edit: Parameters<BundleDatabase['updateBundleAndEvictFifo']>[0],
    viewerId: string | null,
  ): ReturnType<BundleDatabase['updateBundleAndEvictFifo']> {
    const { bundleId, maxStorageBytes } = edit;
    const {
      bundle: { files: _files, tags: _tags, ...existing },
      keptFiles,
      removedFiles,
    } = source.bundles.splitBundleFiles(bundleId, edit.keepFileIds);
    const files = [...keptFiles, ...edit.newFiles].map((file, index) => ({
      ...file,
      sortOrder: index,
    }));
    const bundle = target.bundles.receiveMovedBundle({
      bundle: {
        ...existing,
        title: edit.title,
        memo: edit.memo,
        totalSize: files.reduce((sum, file) => sum + file.size, 0),
        fileCount: files.length,
      },
      files,
      tags: edit.tags,
      viewerIds: [
        ...source.bundles.listViewerIds(bundleId),
        ...(viewerId === null ? [] : [viewerId]),
      ],
      movedFrom: source.record.id,
      maxStorageBytes,
    });
    try {
      source.bundles.forgetMovedBundle(bundleId);
    } catch (error) {
      target.bundles.forgetMovedBundle(bundleId);
      throw error;
    }
    target.bundles.finishMove(bundleId);
    return { bundle, removedFiles, evicted: target.bundles.evictOldest(maxStorageBytes, bundleId) };
  }

  /** Returns the storage the bundle was in, or null when there is no such bundle. */
  async deleteBundle(bundleId: string): Promise<StorageStats | null> {
    return this.commitMutex.runExclusive(async () => {
      const storage = this.storages.findByBundle(bundleId);
      if (!storage?.bundles.deleteBundleById(bundleId)) return null;
      await this.removeBundleDirs(bundleId);
      return this.getStorageStats(storage.record.id);
    });
  }

  /**
   * Deletes the bundles that exist, bookmarked or not, and returns their ids. They may be in
   * different storages; the returned one is the storage that was asked for.
   */
  async deleteBundles(
    bundleIds: string[],
    storageId: string,
  ): Promise<{ deletedIds: string[]; storage: StorageStats }> {
    return this.commitMutex.runExclusive(async () => {
      const deletedIds = this.storages
        .list()
        .flatMap(({ bundles }) => bundles.deleteBundlesByIds(bundleIds))
        .map((item) => item.bundleId);
      for (const id of deletedIds) {
        await this.removeBundleDirs(id);
      }
      return { deletedIds, storage: this.getStorageStats(storageId) };
    });
  }

  /** Held under the commit mutex so that a bookmark never lands between a commit's checks. */
  async setBundleBookmark(
    bundleId: string,
    bookmarked: boolean,
  ): Promise<{ bundle: BundleWithFiles; storage: StorageStats } | null> {
    return this.commitMutex.runExclusive(async () => {
      const storage = this.storages.findByBundle(bundleId);
      const bundle = storage?.bundles.setBundleBookmark(bundleId, bookmarked);
      return storage && bundle
        ? { bundle, storage: this.getStorageStats(storage.record.id) }
        : null;
    });
  }

  getStorageStats(storageId: string): StorageStats {
    const { record, bundles } = this.storages.get(storageId);
    const usedBytes = bundles.getTotalStorageBytes();
    return {
      id: record.id,
      name: record.name,
      usedBytes,
      maxBytes: record.maxBytes,
      availableBytes: Math.max(0, record.maxBytes - usedBytes),
      bundleCount: bundles.getBundleCount(),
      fileCount: bundles.getFileCount(),
      bookmarkedBytes: bundles.getBookmarkedStorageBytes(),
      bookmarkedBundleCount: bundles.getBookmarkedBundleCount(),
    };
  }

  /** Disk of the server and how much of it is not yet given to a storage. */
  private async readServerCapacity() {
    const { usedBytes, freeBytes } = await this.readDisk(this.config.dataDir);
    const storages = this.storages.list();
    const bundleBytes = storages.reduce((sum, { bundles }) => sum + bundles.getTotalStorageBytes(), 0);
    const assignedBytes = storages.reduce((sum, { record }) => sum + record.maxBytes, 0);
    const totalBytes = usedBytes + freeBytes;
    const otherBytes = Math.max(0, usedBytes - bundleBytes);
    return { totalBytes, freeBytes, otherBytes, unassignedBytes: totalBytes - otherBytes - assignedBytes };
  }

  /** A storage may always keep its capacity, even when the disk has become too full for it. */
  private limitOf({ record }: OpenStorage, unassignedBytes: number): number {
    return Math.max(record.maxBytes, floorToGb(unassignedBytes + record.maxBytes));
  }

  async listStorages(viewerId: string | null): Promise<StorageListDto> {
    const { unassignedBytes, ...server } = await this.readServerCapacity();
    return {
      items: this.storages
        .list()
        .map((storage) => this.toStorageDto(storage, viewerId, unassignedBytes)),
      server: { ...server, assignableBytes: floorToGb(unassignedBytes) },
    };
  }

  private toStorageDto(
    storage: OpenStorage,
    viewerId: string | null,
    unassignedBytes: number,
  ): StorageDto {
    return {
      ...this.getStorageStats(storage.record.id),
      unseenCount: viewerId === null ? 0 : storage.bundles.countUnseen(viewerId),
      limitBytes: this.limitOf(storage, unassignedBytes),
    };
  }

  async createStorage(
    input: { name: string; maxBytes: number },
    viewerId: string | null,
  ): Promise<StorageDto> {
    const name = parseStorageName(input.name);
    return this.commitMutex.runExclusive(async () => {
      const { unassignedBytes } = await this.readServerCapacity();
      assertStorageCapacity(input.maxBytes, floorToGb(unassignedBytes));
      const storage = this.storages.create(name, input.maxBytes);
      return this.toStorageDto(storage, viewerId, unassignedBytes - input.maxBytes);
    });
  }

  /**
   * Renames a storage or changes its capacity. A smaller one deletes the oldest bundles without a
   * bookmark right away, which the caller has to confirm.
   */
  async updateStorage(
    storageId: string,
    input: { name?: string; maxBytes?: number; confirmEviction?: boolean },
    viewerId: string | null,
  ): Promise<{ storage: StorageDto; evictedBundleIds: string[] }> {
    const name = input.name === undefined ? undefined : parseStorageName(input.name);
    return this.commitMutex.runExclusive(async () => {
      const storage = this.storages.get(storageId);
      const maxBytes = input.maxBytes ?? storage.record.maxBytes;
      const { unassignedBytes } = await this.readServerCapacity();
      if (maxBytes !== storage.record.maxBytes) {
        assertStorageCapacity(maxBytes, this.limitOf(storage, unassignedBytes));
        const bookmarkedBytes = storage.bundles.getBookmarkedStorageBytes();
        if (maxBytes < bookmarkedBytes) {
          throw new ConflictError(
            'STORAGE_BELOW_BOOKMARKS',
            'Storage capacity is smaller than its bookmarked bundles',
            { bookmarkedBytes },
          );
        }
        const eviction = storage.bundles.previewEviction({ maxStorageBytes: maxBytes, addBytes: 0 });
        if (maxBytes < storage.record.maxBytes && eviction.bundleCount > 0 && !input.confirmEviction) {
          throw new ConflictError(
            'EVICTION_CONFIRMATION_REQUIRED',
            'The smaller capacity deletes stored bundles',
            { ...eviction },
          );
        }
      }

      const assignedBefore = storage.record.maxBytes;
      this.storages.update(storageId, { name: name ?? storage.record.name, maxBytes });
      const evictedIds =
        maxBytes < assignedBefore
          ? storage.bundles.evictOldest(maxBytes, null).map((item) => item.bundleId)
          : [];
      for (const id of evictedIds) {
        await this.removeBundleDirs(id);
      }
      return {
        storage: this.toStorageDto(storage, viewerId, unassignedBytes + assignedBefore - maxBytes),
        evictedBundleIds: evictedIds,
      };
    });
  }

  async markStorageSeen(storageId: string, viewerId: string | null): Promise<void> {
    await this.commitMutex.runExclusive(async () => {
      const { bundles } = this.storages.get(storageId);
      if (viewerId !== null) bundles.markAllSeen(viewerId);
    });
  }

  /** Call once the device is deleted. Its bundles stay. */
  async forgetDevice(deviceId: string): Promise<void> {
    await this.commitMutex.runExclusive(async () => this.storages.forgetDevice(deviceId));
  }

  /** Deletes a storage with all its bundles, bookmarked or not. One storage always remains. */
  async deleteStorage(storageId: string): Promise<void> {
    await this.commitMutex.runExclusive(async () => {
      this.storages.get(storageId);
      if (this.storages.list().length === 1) {
        throw new ConflictError('LAST_STORAGE', 'The last storage cannot be deleted');
      }
      for (const id of this.storages.remove(storageId)) {
        await this.removeBundleDirs(id);
      }
    });
  }

  /**
   * What storing a bundle of addBytes would delete, a new one or the edited bundleId. Throws like
   * the upload itself when no deletion makes enough room.
   */
  previewEviction(storageId: string, addBytes: number, bundleId?: string): EvictionSummary {
    const { record, bundles } = this.storages.get(storageId);
    bundles.assertFits(addBytes, record.maxBytes, bundleId);
    return bundles.previewEviction({
      maxStorageBytes: record.maxBytes,
      addBytes,
      replacedBundleId: bundleId,
    });
  }

  /**
   * Best effort: callers have either already changed the DB or are propagating another
   * error. Anything left behind has no DB row and is removed by the startup orphan sweep.
   */
  private async removeBundleDirs(bundleId: string): Promise<void> {
    this.onBundleRemoved(bundleId);
    await Promise.allSettled([
      this.video?.invalidateOwner('bundles', bundleId),
      this.documents?.invalidateOwner('bundles', bundleId),
      fs.rm(path.join(this.filesDir, bundleId), { recursive: true, force: true }),
      fs.rm(path.join(this.thumbsDir, bundleId), { recursive: true, force: true }),
    ]);
  }

  /**
   * A preview request for another file of the bundle may remove the still empty thumbnail
   * directory at any moment, so it is created right before the move and once more if needed.
   */
  private async moveIntoSharedDir(source: string, destination: string): Promise<void> {
    const move = async () => {
      await fs.mkdir(path.dirname(destination), { recursive: true });
      await moveFile(source, destination);
    };
    try {
      await move();
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      await move();
    }
  }

  /** Best effort removal of the original, thumbnail and cached versions of each file. */
  private async removeFileAssets(files: readonly FileRecord[]): Promise<void> {
    await Promise.allSettled(
      files.map(async (file) => {
        const paths = [
          this.resolveFilePath(file.storageKey),
          this.resolveThumbPath(`${file.bundleId}/${file.id}.preview.webp`),
        ];
        if (file.thumbKey !== null) paths.push(this.resolveThumbPath(file.thumbKey));
        await Promise.allSettled([
          this.video?.invalidateFile('bundles', file.bundleId, file.id),
          this.documents?.invalidateFile('bundles', file.bundleId, file.id),
          ...paths.map((target) => fs.rm(target, { force: true })),
        ]);
      }),
    );
  }

  private async removeInactiveEntries(dir: string, activeIds: Set<string>): Promise<number> {
    let removed = 0;
    for (const entry of await fs.readdir(dir)) {
      if (activeIds.has(entry)) continue;
      await fs.rm(path.join(dir, entry), { recursive: true, force: true });
      removed += 1;
    }
    return removed;
  }
}
