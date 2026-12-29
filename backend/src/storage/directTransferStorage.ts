import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createReadStream, createWriteStream } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { Transform, type Readable, type TransformCallback } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { AppConfig } from '../config.js';
import type { ArielDatabase } from '../db/database.js';
import {
  AppError,
  BadRequestError,
  ForbiddenError,
  NotFoundError,
  PayloadTooLargeError,
} from '../errors.js';
import type {
  DeviceRecord,
  DirectTransferFileRecord,
  DirectTransferRecord,
  DirectTransferStorageStats,
  DirectTransferWithFiles,
  StagedFileInfo,
  StagingSession,
} from '../types.js';
import { reorderStagedFiles } from '../types.js';
import type { DocumentService, DocumentSource } from './documentService.js';
import { sanitizeFilename, sanitizeMimeType } from './downloadUtils.js';
import { AsyncMutex } from './mutex.js';
import type { ResolvedPreviewFile } from './storageService.js';
import { generatePreview, generateThumbnail, isThumbnailCandidate } from './thumbnail.js';
import type { VideoMetadata } from './videoProbe.js';
import { type VideoService, type VideoSource, isVideoCandidate } from './videoService.js';

function exceedsDirectStorageError(maxBytes: number): PayloadTooLargeError {
  return new PayloadTooLargeError(
    'DIRECT_TRANSFER_STORAGE_EXCEEDED',
    `Direct transfer temporary storage capacity of ${maxBytes} bytes exceeded`,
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

export class DirectStagingSession implements StagingSession {
  private readonly staged: StagedFileInfo[] = [];
  private committedBytes = 0;
  private reservedBytes = 0;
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

  async stageFileStream(input: {
    stream: Readable;
    originalName: string;
    mimeType: string;
    signal?: AbortSignal;
  }): Promise<StagedFileInfo> {
    if (this.cleanedUp) {
      input.stream.destroy();
      throw new Error('Staging session has already been cleaned up');
    }
    if (input.signal?.aborted) {
      input.stream.destroy();
      throw new BadRequestError('INCOMPLETE_UPLOAD', 'Client disconnected during transfer');
    }

    const fileId = randomUUID();
    const sortOrder = this.nextSortOrder++;
    const stagedFilePath = path.join(this.sessionDir, fileId);
    const hash = createHash('sha256');
    let fileBytes = 0;

    const meter = new Transform({
      transform: (chunk: Buffer, _encoding, callback: TransformCallback) => {
        if (this.reservedBytes + chunk.length > this.maxBytes) {
          callback(exceedsDirectStorageError(this.maxBytes));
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
      if (input.signal) {
        await pipeline(input.stream, meter, output, { signal: input.signal });
      } else {
        await pipeline(input.stream, meter, output);
      }
    } catch (error) {
      input.stream.destroy();
      output.destroy();
      if (!output.closed) await once(output, 'close').catch(() => {});
      await fs.rm(stagedFilePath, { force: true }).catch(() => {});
      this.reservedBytes -= fileBytes;
      if (input.signal?.aborted || (error as { name?: string })?.name === 'AbortError') {
        throw new BadRequestError('INCOMPLETE_UPLOAD', 'Client disconnected during transfer');
      }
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

  async prependLocalFiles(
    items: ReadonlyArray<{ filePath: string; originalName: string; mimeType: string }>,
    options?: { signal?: AbortSignal },
  ): Promise<StagedFileInfo[]> {
    if (items.length === 0) return [];
    const signal = options?.signal;
    const existing = [...this.staged];
    const added: StagedFileInfo[] = [];
    for (const item of items) {
      if (signal?.aborted) {
        throw new BadRequestError('INCOMPLETE_UPLOAD', 'Client disconnected during transfer');
      }
      let stat;
      try {
        stat = await fs.stat(item.filePath);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
          throw new NotFoundError('FILE_NOT_FOUND', 'Source file not found');
        }
        throw error;
      }
      if (!stat.isFile()) {
        throw new NotFoundError('FILE_NOT_FOUND', 'Source file not found');
      }
      const stream = createReadStream(item.filePath);
      try {
        const staged = await this.stageFileStream({
          stream,
          originalName: item.originalName,
          mimeType: item.mimeType,
          signal,
        });
        added.push(staged);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
          throw new NotFoundError('FILE_NOT_FOUND', 'Source file not found');
        }
        throw error;
      }
    }
    const ordered = [...added, ...existing];
    ordered.forEach((entry, index) => {
      entry.sortOrder = index;
    });
    this.staged.sort((a, b) => a.sortOrder - b.sortOrder);
    return added;
  }

  reorder(fileIds: readonly string[]): void {
    reorderStagedFiles(this.staged, fileIds);
  }

  async cleanup(): Promise<void> {
    this.cleanedUp = true;
    await fs.rm(this.sessionDir, { recursive: true, force: true });
  }
}

export interface VerifiedFileInput {
  fileId: string;
  sha256: string;
}

export class DirectTransferStorageService {
  private readonly rootDir: string;
  private readonly filesDir: string;
  private readonly thumbsDir: string;
  private readonly stagingDir: string;
  private readonly mutex = new AsyncMutex();
  private readonly inFlightPreviews = new Map<string, Promise<ResolvedPreviewFile | null>>();
  private readonly inFlightThumbs = new Map<string, Promise<string | null>>();
  private readonly video: VideoService | null;
  private readonly documents: DocumentService | null;
  private readonly now: () => number;

  constructor(
    private readonly config: AppConfig,
    private readonly db: ArielDatabase,
    /** Without a video service, videos are stored like any other file. */
    options?: { nowProvider?: () => number; video?: VideoService; documents?: DocumentService },
  ) {
    this.rootDir = path.resolve(config.dataDir, 'direct-transfers');
    this.filesDir = path.join(this.rootDir, 'files');
    this.thumbsDir = path.join(this.rootDir, 'thumbs');
    this.stagingDir = path.join(this.rootDir, 'staging');
    this.now = options?.nowProvider ?? Date.now;
    this.video = options?.video ?? null;
    this.documents = options?.documents ?? null;
  }

  async ensureDirectories(): Promise<void> {
    for (const dir of [this.rootDir, this.filesDir, this.thumbsDir, this.stagingDir]) {
      await fs.mkdir(dir, { recursive: true });
    }
  }

  resolveFilePath(storageKey: string): string {
    return resolveInside(this.filesDir, storageKey);
  }

  resolveThumbPath(thumbKey: string): string {
    return resolveInside(this.thumbsDir, thumbKey);
  }

  async createStagingSession(): Promise<DirectStagingSession> {
    const stagingId = randomUUID();
    const sessionDir = path.join(this.stagingDir, stagingId);
    await fs.mkdir(sessionDir, { recursive: true });
    return new DirectStagingSession(
      stagingId,
      sessionDir,
      this.config.directTransferMaxStorageBytes,
    );
  }

  async cleanupOrphansOnStartup(): Promise<{
    removedStagingEntries: number;
    removedOrphanFileDirs: number;
    removedOrphanThumbDirs: number;
    expiredTransfers: number;
  }> {
    return this.mutex.runExclusive(async () => {
      await this.ensureDirectories();
      const expiredIds = await this.purgeExpiredUnsafe();

      const stagingEntries = await fs.readdir(this.stagingDir);
      for (const entry of stagingEntries) {
        await fs.rm(path.join(this.stagingDir, entry), { recursive: true, force: true });
      }

      const activeIds = this.db.listAllPendingDirectTransferIds();
      return {
        removedStagingEntries: stagingEntries.length,
        removedOrphanFileDirs: await this.removeInactiveEntries(this.filesDir, activeIds),
        removedOrphanThumbDirs: await this.removeInactiveEntries(this.thumbsDir, activeIds),
        expiredTransfers: expiredIds.length,
      };
    });
  }

  async purgeExpired(): Promise<string[]> {
    return this.mutex.runExclusive(async () => this.purgeExpiredUnsafe());
  }

  private async purgeExpiredUnsafe(): Promise<string[]> {
    const expiredIds = this.db.expirePendingDirectTransfers(this.now());
    for (const id of expiredIds) {
      await this.removeTransferDirs(id);
    }
    this.trimHistoryUnsafe();
    return expiredIds;
  }

  private trimHistoryUnsafe(): void {
    this.db.trimDirectTransferHistory(this.config.directTransferHistoryLimit);
  }

  async cleanupPendingForDevice(deviceId: string): Promise<string[]> {
    return this.mutex.runExclusive(async () => {
      const ids = this.db.expirePendingDirectTransfersForDevice(deviceId, this.now());
      for (const id of ids) {
        await this.removeTransferDirs(id);
      }
      this.trimHistoryUnsafe();
      return ids;
    });
  }

  async revokeDeviceAndCleanup(deviceId: string): Promise<DeviceRecord | null> {
    return this.mutex.runExclusive(async () => {
      const nowMs = this.now();
      const device = this.db.revokeDevice(deviceId, nowMs);
      if (!device) return null;
      const ids = this.db.expirePendingDirectTransfersForDevice(device.id, nowMs);
      for (const id of ids) {
        await this.removeTransferDirs(id);
      }
      this.trimHistoryUnsafe();
      return device;
    });
  }

  async deleteDeviceAndCleanup(deviceId: string): Promise<boolean> {
    return this.mutex.runExclusive(async () => {
      const nowMs = this.now();
      const ids = this.db.expirePendingDirectTransfersForDevice(deviceId, nowMs);
      const deleted = this.db.deleteDevice(deviceId);
      for (const id of ids) {
        await this.removeTransferDirs(id);
      }
      return deleted;
    });
  }

  async commitDirectTransfer(input: {
    stagingSession: StagingSession;
    targetDeviceId: string;
    senderDeviceId: string | null;
    senderName: string;
  }): Promise<{ transfer: DirectTransferWithFiles; storage: DirectTransferStorageStats }> {
    const { stagingSession } = input;
    try {
      if (stagingSession.files.length === 0) {
        throw new BadRequestError('EMPTY_TRANSFER', 'At least one file is required');
      }
      if (stagingSession.totalBytes > this.config.directTransferMaxStorageBytes) {
        throw exceedsDirectStorageError(this.config.directTransferMaxStorageBytes);
      }

      const videos = await this.prepareStagedMedia(stagingSession);

      const result = await this.mutex.runExclusive(async () => {
        await this.purgeExpiredUnsafe();

        if (input.senderDeviceId !== null) {
          const sender = this.db.getDeviceById(input.senderDeviceId);
          if (!sender || sender.status !== 'APPROVED') {
            throw new ForbiddenError('DEVICE_REVOKED', 'Sender device is no longer approved');
          }
          if (input.senderDeviceId === input.targetDeviceId) {
            throw new BadRequestError('CANNOT_SEND_TO_SELF', 'Cannot send direct transfer to the same device');
          }
        }

        const target = this.db.getDeviceById(input.targetDeviceId);
        if (!target) {
          throw new NotFoundError('TARGET_DEVICE_NOT_FOUND', 'Target device not found');
        }
        if (target.status !== 'APPROVED') {
          throw new BadRequestError('TARGET_DEVICE_NOT_APPROVED', 'Target device is not approved');
        }

        const currentPendingBytes = this.db.getPendingDirectTransferStorageBytes();
        if (currentPendingBytes + stagingSession.totalBytes > this.config.directTransferMaxStorageBytes) {
          throw exceedsDirectStorageError(this.config.directTransferMaxStorageBytes);
        }

        const transferId = randomUUID();
        const nowMs = this.now();
        const expiresAt = nowMs + this.config.directTransferTtlSec * 1000;
        const transferFilesDir = path.join(this.filesDir, transferId);
        const transferThumbsDir = path.join(this.thumbsDir, transferId);

        let transfer: DirectTransferWithFiles;
        try {
          await fs.mkdir(transferFilesDir, { recursive: true });
          const fileRecords: DirectTransferFileRecord[] = [];
          for (const file of stagingSession.files) {
            await moveFile(file.stagedFilePath, path.join(transferFilesDir, file.id));
            let thumbKey: string | null = null;
            if (file.stagedThumbPath !== null) {
              await fs.mkdir(transferThumbsDir, { recursive: true });
              await moveFile(file.stagedThumbPath, path.join(transferThumbsDir, `${file.id}.webp`));
              thumbKey = `${transferId}/${file.id}.webp`;
            }
            fileRecords.push({
              id: file.id,
              transferId,
              originalName: file.originalName,
              mimeType: file.mimeType,
              size: file.size,
              sha256: file.sha256,
              storageKey: `${transferId}/${file.id}`,
              thumbKey,
              width: file.width,
              height: file.height,
              durationSec: file.durationSec,
              sortOrder: file.sortOrder,
              createdAt: nowMs,
            });
          }

          const record: DirectTransferRecord = {
            id: transferId,
            senderDeviceId: input.senderDeviceId,
            senderName: input.senderName,
            targetDeviceId: target.id,
            status: 'PENDING',
            totalSize: fileRecords.reduce((sum, f) => sum + f.size, 0),
            fileCount: fileRecords.length,
            createdAt: nowMs,
            expiresAt,
            completedAt: null,
          };
          transfer = this.db.createDirectTransferWithFiles(record, fileRecords, target.name);
        } catch (error) {
          await this.removeTransferDirs(transferId);
          throw error;
        }

        return { transfer, storage: this.getStorageStatsUnsafe() };
      });
      this.registerVideos(result.transfer.files, videos);
      return result;
    } finally {
      await stagingSession.cleanup().catch(() => {});
    }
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
    files: readonly DirectTransferFileRecord[],
    videos: ReadonlyMap<string, VideoMetadata>,
  ): void {
    for (const file of files) {
      const metadata = videos.get(file.id);
      if (metadata) this.video?.registerUpload(this.videoSourceOf(file), metadata);
    }
  }

  documentSourceOf(file: DirectTransferFileRecord): DocumentSource {
    return {
      ownerScope: 'direct-transfers',
      ownerId: file.transferId,
      fileId: file.id,
      inputPath: this.resolveFilePath(file.storageKey),
      mimeType: file.mimeType,
      originalName: file.originalName,
    };
  }

  videoSourceOf(file: DirectTransferFileRecord): VideoSource {
    return {
      ownerScope: 'direct-transfers',
      ownerId: file.transferId,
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
  async resolveOrCreateThumbKey(file: DirectTransferFileRecord): Promise<string | null> {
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

  private async createVideoThumb(file: DirectTransferFileRecord, video: VideoService): Promise<string | null> {
    const stagedPath = path.join(this.stagingDir, `${randomUUID()}.webp`);
    try {
      const metadata = await video.createPoster(this.videoSourceOf(file), stagedPath);
      if (!metadata) return null;
      // Under the mutex, so that a deletion comes either before or after both steps.
      return await this.mutex.runExclusive(async () => {
        const thumbKey = `${file.transferId}/${file.id}.webp`;
        if (this.db.getDirectTransferById(file.transferId)?.status !== 'PENDING') return null;
        await this.moveIntoSharedDir(stagedPath, this.resolveThumbPath(thumbKey));
        this.db.updateDirectTransferFileThumbnailMetadata(file.transferId, file.id, {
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

  /** The still empty thumbnail directory may be removed at any moment by a preview request. */
  private async moveIntoSharedDir(source: string, destination: string): Promise<void> {
    const move = async () => {
      await fs.mkdir(path.dirname(destination), { recursive: true });
      await moveFile(source, destination);
    };
    await move().catch(async (error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error;
      await move();
    });
  }

  async ackDirectTransfer(input: {
    transferId: string;
    targetDeviceId: string;
    verifiedFiles: VerifiedFileInput[];
  }): Promise<{ status: 'RECEIVED'; alreadyCompleted: boolean }> {
    return this.mutex.runExclusive(async () => {
      await this.purgeExpiredUnsafe();

      const transfer = this.db.getDirectTransferById(input.transferId);
      if (!transfer || transfer.targetDeviceId !== input.targetDeviceId) {
        throw new NotFoundError('DIRECT_TRANSFER_NOT_FOUND', 'Direct transfer not found');
      }
      if (transfer.status === 'RECEIVED') {
        return { status: 'RECEIVED', alreadyCompleted: true };
      }
      if (transfer.status !== 'PENDING') {
        throw new AppError(
          410,
          'DIRECT_TRANSFER_UNAVAILABLE',
          `Direct transfer is no longer pending (${transfer.status})`,
        );
      }

      const providedMap = new Map<string, string>();
      for (const item of input.verifiedFiles) {
        if (providedMap.has(item.fileId)) {
          throw new AppError(409, 'HASH_MISMATCH', 'Duplicate fileId in verification payload');
        }
        providedMap.set(item.fileId, item.sha256.trim().toLowerCase());
      }

      if (providedMap.size !== transfer.files.length) {
        throw new AppError(
          409,
          'HASH_MISMATCH',
          'Verified file count does not match transfer file count',
        );
      }

      for (const file of transfer.files) {
        const providedHash = providedMap.get(file.id);
        if (!providedHash || providedHash !== file.sha256.toLowerCase()) {
          throw new AppError(
            409,
            'HASH_MISMATCH',
            `SHA-256 verification failed for file ${file.id}`,
            { fileId: file.id },
          );
        }
      }

      this.db.markDirectTransferStatus(transfer.id, 'RECEIVED', this.now());
      await this.removeTransferDirs(transfer.id);
      this.trimHistoryUnsafe();
      return { status: 'RECEIVED', alreadyCompleted: false };
    });
  }

  async rejectDirectTransfer(input: {
    transferId: string;
    targetDeviceId: string;
  }): Promise<{ status: 'REJECTED'; alreadyCompleted: boolean }> {
    return this.mutex.runExclusive(async () => {
      await this.purgeExpiredUnsafe();

      const transfer = this.db.getDirectTransferById(input.transferId);
      if (!transfer || transfer.targetDeviceId !== input.targetDeviceId) {
        throw new NotFoundError('DIRECT_TRANSFER_NOT_FOUND', 'Direct transfer not found');
      }
      if (transfer.status === 'REJECTED') {
        return { status: 'REJECTED', alreadyCompleted: true };
      }
      if (transfer.status !== 'PENDING') {
        throw new AppError(
          410,
          'DIRECT_TRANSFER_UNAVAILABLE',
          `Direct transfer is no longer pending (${transfer.status})`,
        );
      }

      this.db.markDirectTransferStatus(transfer.id, 'REJECTED', this.now());
      await this.removeTransferDirs(transfer.id);
      this.trimHistoryUnsafe();
      return { status: 'REJECTED', alreadyCompleted: false };
    });
  }

  async resolveOrCreatePreview(
    file: DirectTransferFileRecord,
  ): Promise<ResolvedPreviewFile | null> {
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
    file: DirectTransferFileRecord,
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

    const previewKey = `${file.transferId}/${file.id}.preview.webp`;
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
      // Cache miss; generate on demand.
    }

    const transferThumbsDir = path.join(this.thumbsDir, file.transferId);
    const generated = await generatePreview(originalPath, previewPath, origStat.size);

    const parent = this.db.getDirectTransferById(file.transferId);
    if (!parent || parent.status !== 'PENDING') {
      await fs.rm(previewPath, { force: true }).catch(() => {});
      await fs.rmdir(transferThumbsDir).catch(() => {});
      return null;
    }

    if (generated.kind === 'blocked' || generated.kind === 'failed') {
      await fs.rmdir(transferThumbsDir).catch(() => {});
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

    await fs.rmdir(transferThumbsDir).catch(() => {});
    if (generated.kind === 'animated') {
      return { ...originalResult, isAnimated: true };
    }

    return originalResult;
  }

  async getStorageStats(): Promise<DirectTransferStorageStats> {
    return this.mutex.runExclusive(async () => {
      await this.purgeExpiredUnsafe();
      return this.getStorageStatsUnsafe();
    });
  }

  private getStorageStatsUnsafe(): DirectTransferStorageStats {
    const usedBytes = this.db.getPendingDirectTransferStorageBytes();
    const maxBytes = this.config.directTransferMaxStorageBytes;
    return {
      usedBytes,
      maxBytes,
      availableBytes: Math.max(0, maxBytes - usedBytes),
      pendingCount: this.db.getPendingDirectTransferCount(),
      ttlSec: this.config.directTransferTtlSec,
    };
  }

  private async removeTransferDirs(transferId: string): Promise<void> {
    await Promise.allSettled([
      this.video?.invalidateOwner('direct-transfers', transferId),
      this.documents?.invalidateOwner('direct-transfers', transferId),
      fs.rm(path.join(this.filesDir, transferId), { recursive: true, force: true }),
      fs.rm(path.join(this.thumbsDir, transferId), { recursive: true, force: true }),
    ]);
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
