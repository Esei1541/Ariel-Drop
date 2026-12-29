import type { Readable } from 'node:stream';

import { type DocumentKind, documentKindOf } from './storage/documentTypes.js';
import { isThumbnailCandidate } from './storage/thumbnail.js';
import { isVideoCandidate } from './storage/videoService.js';

export type DeviceStatus = 'PENDING' | 'APPROVED' | 'REVOKED';

export interface FileRecord {
  id: string;
  bundleId: string;
  originalName: string;
  mimeType: string;
  size: number;
  sha256: string;
  storageKey: string;
  thumbKey: string | null;
  width: number | null;
  height: number | null;
  durationSec: number | null;
  sortOrder: number;
  createdAt: number;
}

export interface BundleRecord {
  id: string;
  title: string | null;
  memo: string | null;
  totalSize: number;
  fileCount: number;
  createdAt: number;
  uploadedByDeviceId: string | null;
  bookmarked: boolean;
}

export interface BundleWithFiles extends BundleRecord {
  files: FileRecord[];
  tags: string[];
}

export interface DeviceRecord {
  id: string;
  name: string;
  model: string | null;
  publicKeyPem: string;
  fingerprint: string;
  status: DeviceStatus;
  createdAt: number;
  approvedAt: number | null;
  revokedAt: number | null;
  lastUsedAt: number | null;
  directReceiveEnabled: boolean;
  fcmToken: string | null;
  fcmTokenUpdatedAt: number | null;
}

export interface ShareRecord {
  id: string;
  code: string;
  bundleId: string;
  createdAt: number;
  expiresAt: number;
  /** Null for no limit. */
  maxDownloads: number | null;
  usedDownloads: number;
  passwordHash: string | null;
  passwordSalt: string | null;
}

export interface ShareDto {
  id: string;
  code: string;
  /** Null while the server knows no address for links. */
  url: string | null;
  bundleId: string;
  title: string | null;
  bundleCreatedAt: number;
  fileCount: number;
  totalSize: number;
  createdAt: number;
  expiresAt: number;
  maxDownloads: number | null;
  usedDownloads: number;
  hasPassword: boolean;
}

export interface ShareAddressDto {
  /** Where the apps reach this server from outside. Null until one has. */
  defaultUrl: string | null;
  mode: 'default' | 'custom';
  customUrl: string | null;
  verified: boolean;
  /** The address links start with now. */
  url: string | null;
  /** Where the owner's domain has to lead to. */
  connectTarget: string;
}

/** What the public page of a link gets to know. */
export type ShareInfoDto =
  | { state: 'closed' }
  | { state: 'locked' }
  | {
      state: 'open';
      title: string | null;
      bundleCreatedAt: number;
      files: Array<{ name: string; size: number; mimeType: string }>;
      totalSize: number;
      expiresAt: number;
      /** Null for no limit. */
      remaining: number | null;
      now: number;
    };

export interface PublicDeviceDto {
  id: string;
  name: string;
  model: string | null;
  fingerprint: string;
  status: DeviceStatus;
  createdAt: number;
  approvedAt: number | null;
  revokedAt: number | null;
  lastUsedAt: number | null;
  directReceiveEnabled: boolean;
  hasFcmToken: boolean;
}

export interface RegisteredDeviceMinimalDto {
  id: string;
  name: string;
  fingerprint: string;
  status: DeviceStatus;
  createdAt: number;
}

export type DirectTransferStatus = 'PENDING' | 'RECEIVED' | 'REJECTED' | 'EXPIRED';

export type PushDispatchStatus = 'sent' | 'no_token' | 'disabled' | 'failed';

export interface DirectTransferFileRecord {
  id: string;
  transferId: string;
  originalName: string;
  mimeType: string;
  size: number;
  sha256: string;
  storageKey: string;
  thumbKey: string | null;
  width: number | null;
  height: number | null;
  durationSec: number | null;
  sortOrder: number;
  createdAt: number;
}

export interface DirectTransferRecord {
  id: string;
  senderDeviceId: string | null;
  senderName: string;
  targetDeviceId: string;
  status: DirectTransferStatus;
  totalSize: number;
  fileCount: number;
  createdAt: number;
  expiresAt: number;
  completedAt: number | null;
}

export interface DirectTransferWithFiles extends DirectTransferRecord {
  targetDeviceName: string | null;
  files: DirectTransferFileRecord[];
}

export interface DirectTransferFileDto {
  id: string;
  transferId: string;
  originalName: string;
  mimeType: string;
  size: number;
  sha256: string;
  hasThumbnail: boolean;
  width: number | null;
  height: number | null;
  durationSec: number | null;
  sortOrder: number;
  createdAt: number;
  downloadUrl: string;
  thumbnailUrl: string | null;
  previewUrl: string | null;
  videoManifestUrl: string | null;
  videoStreamUrl: string | null;
  /** How the document viewer shows this file. Null for anything but a document. */
  documentKind: DocumentKind | null;
  documentUrl: string | null;
}

export interface DirectTransferDto {
  id: string;
  senderDeviceId: string | null;
  senderName: string;
  targetDeviceId: string;
  targetDeviceName: string | null;
  status: DirectTransferStatus;
  totalSize: number;
  fileCount: number;
  createdAt: number;
  expiresAt: number;
  completedAt: number | null;
  files: DirectTransferFileDto[];
}

export interface DirectTransferInboxResponse {
  pending: DirectTransferDto[];
  history: DirectTransferDto[];
  historyLimit: number;
}

export interface DirectTransferTargetDto {
  id: string;
  name: string;
  model: string | null;
  directReceiveEnabled: boolean;
  hasFcmToken: boolean;
  lastUsedAt: number | null;
}

export interface DirectTransferStorageStats {
  usedBytes: number;
  maxBytes: number;
  availableBytes: number;
  pendingCount: number;
  ttlSec: number;
}

export interface FileDto {
  id: string;
  bundleId: string;
  originalName: string;
  mimeType: string;
  size: number;
  sha256: string;
  hasThumbnail: boolean;
  width: number | null;
  height: number | null;
  durationSec: number | null;
  sortOrder: number;
  createdAt: number;
  downloadUrl: string;
  thumbnailUrl: string | null;
  previewUrl: string | null;
  videoManifestUrl: string | null;
  videoStreamUrl: string | null;
  /** How the document viewer shows this file. Null for anything but a document. */
  documentKind: DocumentKind | null;
  documentUrl: string | null;
}

export interface BundleDto {
  id: string;
  title: string | null;
  memo: string | null;
  totalSize: number;
  fileCount: number;
  createdAt: number;
  uploadedByDeviceId: string | null;
  bookmarked: boolean;
  tags: string[];
  archiveUrl: string;
  files: FileDto[];
}

export interface TagCountDto {
  tag: string;
  count: number;
}

export interface StorageRecord {
  id: string;
  name: string;
  /** The oldest bundles are deleted to stay below this size. */
  maxBytes: number;
  createdAt: number;
}

export interface StorageStats {
  id: string;
  name: string;
  usedBytes: number;
  maxBytes: number;
  availableBytes: number;
  bundleCount: number;
  fileCount: number;
  bookmarkedBytes: number;
  bookmarkedBundleCount: number;
}

export interface StorageDto extends StorageStats {
  /** Bundles the asking device or browser has not seen on its download screen yet. */
  unseenCount: number;
  /** Largest capacity this storage can be given, at least its present one. */
  limitBytes: number;
}

/** Disk of the server. */
export interface ServerCapacityDto {
  totalBytes: number;
  freeBytes: number;
  /** Used by anything but the stored bundles. */
  otherBytes: number;
  /** Capacity left for one more storage. */
  assignableBytes: number;
}

export interface StorageListDto {
  items: StorageDto[];
  server: ServerCapacityDto;
}

export interface StagedFileInfo {
  id: string;
  originalName: string;
  mimeType: string;
  size: number;
  sha256: string;
  stagedFilePath: string;
  stagedThumbPath: string | null;
  width: number | null;
  height: number | null;
  durationSec: number | null;
  sortOrder: number;
}

/** Sorts staged files by the given ids and numbers them again. */
export function reorderStagedFiles(files: StagedFileInfo[], fileIds: readonly string[]): void {
  const positions = new Map(fileIds.map((id, index) => [id, index]));
  if (positions.size !== files.length || files.some(({ id }) => !positions.has(id))) {
    throw new Error('The order does not name every staged file once');
  }
  for (const file of files) file.sortOrder = positions.get(file.id)!;
  files.sort((a, b) => a.sortOrder - b.sortOrder);
}

export interface StagingSession {
  readonly stagingId: string;
  readonly sessionDir: string;
  readonly totalBytes: number;
  readonly files: readonly StagedFileInfo[];
  stageFileStream(input: {
    stream: Readable;
    originalName: string;
    mimeType: string;
  }): Promise<StagedFileInfo>;
  /** Puts the files in the order of the given ids, which must name every file once. */
  reorder(fileIds: readonly string[]): void;
  cleanup(): Promise<void>;
}

/** A staging session of a shared bundle, which an edit may partly fill with stored files. */
export interface BundleStagingSession extends StagingSession {
  /**
   * Counts bytes already stored for the same bundle against the staging budget, replacing any
   * earlier value. Throws when they no longer fit beside what has been received.
   */
  reserveKeptBytes(bytes: number): void;
}

export interface CommitBundleResult {
  bundle: BundleWithFiles;
  evictedBundleIds: string[];
  storage: StorageStats;
}

export interface OrphanCleanupReport {
  removedStagingEntries: number;
  removedOrphanFileDirs: number;
  removedOrphanThumbDirs: number;
}

export function toFileDto(file: FileRecord): FileDto {
  const isVideo = isVideoCandidate(file.mimeType, file.originalName);
  const documentKind = documentKindOf(file.mimeType, file.originalName);
  // A video without a stored thumbnail gets one on the first thumbnail request.
  const hasThumbnail = file.thumbKey !== null || isVideo;
  return {
    id: file.id,
    bundleId: file.bundleId,
    originalName: file.originalName,
    mimeType: file.mimeType,
    size: file.size,
    sha256: file.sha256,
    hasThumbnail,
    width: file.width,
    height: file.height,
    durationSec: file.durationSec ?? null,
    sortOrder: file.sortOrder,
    createdAt: file.createdAt,
    downloadUrl: `/api/v1/files/${file.id}/download`,
    thumbnailUrl: hasThumbnail ? `/api/v1/files/${file.id}/thumb` : null,
    previewUrl: isThumbnailCandidate(file.mimeType)
      ? `/api/v1/files/${file.id}/preview`
      : null,
    videoManifestUrl: isVideo ? `/api/v1/files/${file.id}/video/manifest` : null,
    videoStreamUrl: isVideo ? `/api/v1/files/${file.id}/video/stream` : null,
    documentKind,
    documentUrl: documentKind ? `/api/v1/files/${file.id}/document` : null,
  };
}

export function toBundleDto(bundle: BundleWithFiles): BundleDto {
  return {
    id: bundle.id,
    title: bundle.title,
    memo: bundle.memo,
    totalSize: bundle.totalSize,
    fileCount: bundle.fileCount,
    createdAt: bundle.createdAt,
    uploadedByDeviceId: bundle.uploadedByDeviceId,
    bookmarked: bundle.bookmarked,
    tags: [...bundle.tags],
    archiveUrl: `/api/v1/bundles/${bundle.id}/archive`,
    files: bundle.files.map(toFileDto),
  };
}

export function toPublicDeviceDto(device: DeviceRecord): PublicDeviceDto {
  return {
    id: device.id,
    name: device.name,
    model: device.model,
    fingerprint: device.fingerprint,
    status: device.status,
    createdAt: device.createdAt,
    approvedAt: device.approvedAt,
    revokedAt: device.revokedAt,
    lastUsedAt: device.lastUsedAt,
    directReceiveEnabled: device.directReceiveEnabled,
    hasFcmToken: device.fcmToken !== null && device.fcmToken.length > 0,
  };
}

export function toRegisteredDeviceMinimalDto(device: DeviceRecord): RegisteredDeviceMinimalDto {
  return {
    id: device.id,
    name: device.name,
    fingerprint: device.fingerprint,
    status: device.status,
    createdAt: device.createdAt,
  };
}

export function toDirectTransferTargetDto(device: DeviceRecord): DirectTransferTargetDto {
  return {
    id: device.id,
    name: device.name,
    model: device.model,
    directReceiveEnabled: device.directReceiveEnabled,
    hasFcmToken: device.fcmToken !== null && device.fcmToken.length > 0,
    lastUsedAt: device.lastUsedAt,
  };
}

export function toDirectTransferFileDto(file: DirectTransferFileRecord): DirectTransferFileDto {
  const isVideo = isVideoCandidate(file.mimeType, file.originalName);
  const documentKind = documentKindOf(file.mimeType, file.originalName);
  const hasThumbnail = file.thumbKey !== null || isVideo;
  const baseUrl = `/api/v1/direct-transfers/${file.transferId}/files/${file.id}`;
  return {
    id: file.id,
    transferId: file.transferId,
    originalName: file.originalName,
    mimeType: file.mimeType,
    size: file.size,
    sha256: file.sha256,
    hasThumbnail,
    width: file.width,
    height: file.height,
    durationSec: file.durationSec ?? null,
    sortOrder: file.sortOrder,
    createdAt: file.createdAt,
    downloadUrl: `${baseUrl}/download`,
    thumbnailUrl: hasThumbnail ? `${baseUrl}/thumb` : null,
    previewUrl: isThumbnailCandidate(file.mimeType) ? `${baseUrl}/preview` : null,
    videoManifestUrl: isVideo ? `${baseUrl}/video/manifest` : null,
    videoStreamUrl: isVideo ? `${baseUrl}/video/stream` : null,
    documentKind,
    documentUrl: documentKind ? `${baseUrl}/document` : null,
  };
}

export function toDirectTransferDto(transfer: DirectTransferWithFiles): DirectTransferDto {
  return {
    id: transfer.id,
    senderDeviceId: transfer.senderDeviceId,
    senderName: transfer.senderName,
    targetDeviceId: transfer.targetDeviceId,
    targetDeviceName: transfer.targetDeviceName,
    status: transfer.status,
    totalSize: transfer.totalSize,
    fileCount: transfer.fileCount,
    createdAt: transfer.createdAt,
    expiresAt: transfer.expiresAt,
    completedAt: transfer.completedAt,
    files: transfer.files.map(toDirectTransferFileDto),
  };
}
