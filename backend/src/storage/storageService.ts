import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createWriteStream } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { Transform, type Readable, type TransformCallback } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { AppConfig } from '../config.js';
import type { ArielDatabase } from '../db/database.js';
import { BadRequestError, ForbiddenError, PayloadTooLargeError } from '../errors.js';
import type {
  BundleRecord,
  BundleStagingSession,
  BundleWithFiles,
  CommitBundleResult,
  FileRecord,
  OrphanCleanupReport,
  StagedFileInfo,
  StagingSession,
  StorageStats,
} from '../types.js';
import { sanitizeFilename, sanitizeMimeType } from './downloadUtils.js';
import { AsyncMutex } from './mutex.js';
import { generatePreview, generateThumbnail, isThumbnailCandidate } from './thumbnail.js';
import type { VideoMetadata } from './videoProbe.js';
import { type VideoService, type VideoSource, isVideoCandidate } from './videoService.js';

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
    /** Without it, videos are stored like any other file. */
    private readonly video: VideoService | null = null,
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
    if (!this.db.getFileById(file.id)) {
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
        if (!this.db.getFileById(file.id)) return null;
        await this.moveIntoSharedDir(stagedPath, this.resolveThumbPath(thumbKey));
        this.db.updateFileThumbnailMetadata(file.id, {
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

      const activeIds = this.db.listAllActiveBundleIds();
      return {
        removedStagingEntries: stagingEntries.length,
        removedOrphanFileDirs: await this.removeInactiveEntries(this.filesDir, activeIds),
        removedOrphanThumbDirs: await this.removeInactiveEntries(this.thumbsDir, activeIds),
      };
    });
  }

  async createStagingSession(): Promise<BundleStagingSession> {
    const stagingId = randomUUID();
    const sessionDir = path.join(this.stagingDir, stagingId);
    await fs.mkdir(sessionDir, { recursive: true });
    return new FileStagingSession(stagingId, sessionDir, this.config.maxStorageBytes);
  }

  async commitBundle(input: {
    stagingSession: StagingSession;
    title: string | null;
    memo: string | null;
    /** Already normalized. */
    tags: readonly string[];
    uploadedByDeviceId: string | null;
  }): Promise<CommitBundleResult> {
    const { stagingSession } = input;
    try {
      if (stagingSession.files.length === 0) {
        throw new BadRequestError('EMPTY_BUNDLE', 'At least one file is required');
      }
      if (stagingSession.totalBytes > this.config.maxStorageBytes) {
        throw exceedsMaxStorageError(this.config.maxStorageBytes);
      }

      // Image and video work happens before taking the mutex to keep the critical section short.
      const videos = await this.prepareStagedMedia(stagingSession);

      const result = await this.commitMutex.runExclusive(async () => {
        if (input.uploadedByDeviceId !== null) {
          const device = this.db.getDeviceById(input.uploadedByDeviceId);
          if (!device || device.status !== 'APPROVED') {
            throw new ForbiddenError('DEVICE_REVOKED', 'Device is no longer approved');
          }
        }

        // Checked again inside the transaction; here it saves moving files that cannot stay.
        this.db.assertFitsBesideBookmarks(stagingSession.totalBytes, this.config.maxStorageBytes);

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
          const committed = this.db.commitBundleAndEvictFifo({
            bundle: record,
            files: fileRecords,
            tags: input.tags,
            maxStorageBytes: this.config.maxStorageBytes,
            requireApprovedDeviceId: input.uploadedByDeviceId,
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

        return { bundle, evictedBundleIds: evictedIds, storage: this.getStorageStats() };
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
   * An undefined title, memo or tags leaves the stored value as it is.
   */
  async updateBundle(input: {
    bundleId: string;
    stagingSession: StagingSession;
    keepFileIds: readonly string[];
    title: string | null | undefined;
    memo: string | null | undefined;
    /** Already normalized. */
    tags: readonly string[] | undefined;
    /** Device that sends the edit. The bundle keeps its original uploader. */
    uploadedByDeviceId: string | null;
  }): Promise<CommitBundleResult> {
    const { bundleId, stagingSession, keepFileIds } = input;
    try {
      // Image and video work happens before taking the mutex to keep the critical section short.
      const videos = await this.prepareStagedMedia(stagingSession);

      const result = await this.commitMutex.runExclusive(async () => {
        if (input.uploadedByDeviceId !== null) {
          const device = this.db.getDeviceById(input.uploadedByDeviceId);
          if (!device || device.status !== 'APPROVED') {
            throw new ForbiddenError('DEVICE_REVOKED', 'Device is no longer approved');
          }
        }

        const { bundle: existing, keptFiles } = this.db.splitBundleFiles(bundleId, keepFileIds);
        if (keptFiles.length + stagingSession.files.length === 0) {
          throw new BadRequestError('EMPTY_BUNDLE', 'At least one file is required');
        }
        const keptBytes = keptFiles.reduce((sum, file) => sum + file.size, 0);
        // Checked again inside the transaction; here it saves moving files that cannot stay.
        this.db.assertBundleEditFits(
          existing,
          keptBytes + stagingSession.totalBytes,
          this.config.maxStorageBytes,
        );

        const now = Date.now();
        const bundleFilesDir = path.join(this.filesDir, bundleId);
        const bundleThumbsDir = path.join(this.thumbsDir, bundleId);
        // The directories hold the current files, so a failure removes only what was moved here.
        const movedPaths: string[] = [];

        let updated: ReturnType<ArielDatabase['updateBundleAndEvictFifo']>;
        try {
          await fs.mkdir(bundleFilesDir, { recursive: true });
          const newFiles: FileRecord[] = [];
          for (const file of stagingSession.files) {
            const filePath = path.join(bundleFilesDir, file.id);
            movedPaths.push(filePath);
            await moveFile(file.stagedFilePath, filePath);
            let thumbKey: string | null = null;
            if (file.stagedThumbPath !== null) {
              const thumbPath = path.join(bundleThumbsDir, `${file.id}.webp`);
              movedPaths.push(thumbPath);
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

          updated = this.db.updateBundleAndEvictFifo({
            bundleId,
            title: input.title === undefined ? existing.title : input.title,
            memo: input.memo === undefined ? existing.memo : input.memo,
            tags: input.tags ?? existing.tags,
            keepFileIds,
            newFiles,
            maxStorageBytes: this.config.maxStorageBytes,
            requireApprovedDeviceId: input.uploadedByDeviceId,
          });
        } catch (error) {
          await Promise.allSettled(movedPaths.map((moved) => fs.rm(moved, { force: true })));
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
          storage: this.getStorageStats(),
        };
      });
      this.registerVideos(result.bundle.files, videos);
      return result;
    } finally {
      // A cleanup failure must not mask the outcome; startup cleanup sweeps leftovers.
      await stagingSession.cleanup().catch(() => {});
    }
  }

  async deleteBundle(bundleId: string): Promise<boolean> {
    return this.commitMutex.runExclusive(async () => {
      const deleted = this.db.deleteBundleById(bundleId);
      if (!deleted) return false;
      await this.removeBundleDirs(bundleId);
      return true;
    });
  }

  /** Deletes the bundles that exist, bookmarked or not, and returns their ids. */
  async deleteBundles(bundleIds: string[]): Promise<{ deletedIds: string[]; storage: StorageStats }> {
    return this.commitMutex.runExclusive(async () => {
      const deletedIds = this.db.deleteBundlesByIds(bundleIds).map((item) => item.bundleId);
      for (const id of deletedIds) {
        await this.removeBundleDirs(id);
      }
      return { deletedIds, storage: this.getStorageStats() };
    });
  }

  /** Held under the commit mutex so that a bookmark never lands between a commit's checks. */
  async setBundleBookmark(
    bundleId: string,
    bookmarked: boolean,
  ): Promise<{ bundle: BundleWithFiles; storage: StorageStats } | null> {
    return this.commitMutex.runExclusive(async () => {
      const bundle = this.db.setBundleBookmark(bundleId, bookmarked);
      return bundle ? { bundle, storage: this.getStorageStats() } : null;
    });
  }

  getStorageStats(): StorageStats {
    const usedBytes = this.db.getTotalStorageBytes();
    const maxBytes = this.config.maxStorageBytes;
    return {
      usedBytes,
      maxBytes,
      availableBytes: Math.max(0, maxBytes - usedBytes),
      bundleCount: this.db.getBundleCount(),
      fileCount: this.db.getFileCount(),
      bookmarkedBytes: this.db.getBookmarkedStorageBytes(),
      bookmarkedBundleCount: this.db.getBookmarkedBundleCount(),
    };
  }

  /**
   * Best effort: callers have either already changed the DB or are propagating another
   * error. Anything left behind has no DB row and is removed by the startup orphan sweep.
   */
  private async removeBundleDirs(bundleId: string): Promise<void> {
    await Promise.allSettled([
      this.video?.invalidateOwner('bundles', bundleId),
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
