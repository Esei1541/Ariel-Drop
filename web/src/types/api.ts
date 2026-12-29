export type DeviceStatus = 'PENDING' | 'APPROVED' | 'REVOKED';

/** How the document viewer shows a file. The server makes a PDF of `office` files, Hangul among them. */
export type DocumentKind = 'pdf' | 'office' | 'markdown' | 'text';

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
  sortOrder: number;
  createdAt: number;
  downloadUrl: string;
  thumbnailUrl: string | null;
  previewUrl?: string | null;
  /** Only videos have these three. Servers without video preview leave them out. */
  durationSec?: number | null;
  videoManifestUrl?: string | null;
  videoStreamUrl?: string | null;
  /** Only documents have these two. Servers without document preview leave them out. */
  documentKind?: DocumentKind | null;
  documentUrl?: string | null;
}

export type VideoQualityId = 'original' | '1080p' | '720p' | '480p' | '360p';

export type VideoQualityStatus = 'ready' | 'encoding' | 'pending';

export interface VideoQualityOption {
  id: VideoQualityId;
  label: string;
  height: number | null;
  bitrateKbps: number | null;
  mode: 'direct' | 'hls';
  status: VideoQualityStatus;
  url: string;
}

export interface VideoManifestDto {
  fileId: string;
  durationSec: number | null;
  width: number | null;
  height: number | null;
  hasAudio: boolean | null;
  /** Whether the original is in a format browsers usually play. */
  canStreamOriginal: boolean;
  transcodingAvailable: boolean;
  sourceQualityLabel: string | null;
  qualities: VideoQualityOption[];
}

export interface BundleDto {
  id: string;
  title: string | null;
  memo: string | null;
  totalSize: number;
  fileCount: number;
  createdAt: number;
  uploadedByDeviceId: string | null;
  /** Bookmarked bundles are left out of the automatic cleanup. */
  bookmarked: boolean;
  tags: string[];
  archiveUrl: string;
  files: FileDto[];
}

/** Part of a bundle a search looks at. `all` also covers the memo. */
export type BundleSearchCategory = 'all' | 'title' | 'file' | 'tag';

export interface TagCountDto {
  tag: string;
  /** Number of bundles with this tag. */
  count: number;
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
  /** Bundles this browser or device has not seen on its download screen yet. */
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

export interface StorageListResponse {
  /** Oldest first, and never empty. */
  items: StorageDto[];
  server: ServerCapacityDto;
}

/** What an automatic cleanup deletes. */
export interface EvictionSummary {
  bundleCount: number;
  totalBytes: number;
}

export interface UpdateStorageResponse {
  storage: StorageDto;
  evictedBundleIds: string[];
}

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
  directReceiveEnabled?: boolean;
  hasFcmToken?: boolean;
}

export interface DirectTransferTargetDto {
  id: string;
  name: string;
  model: string | null;
  directReceiveEnabled: boolean;
  hasFcmToken: boolean;
  lastUsedAt: number | null;
}

export interface DirectTransferTargetListResponse {
  items: DirectTransferTargetDto[];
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
  sortOrder: number;
  createdAt: number;
  downloadUrl: string;
  thumbnailUrl: string | null;
  previewUrl?: string | null;
  /** Only videos have these three. Servers without video preview leave them out. */
  durationSec?: number | null;
  videoManifestUrl?: string | null;
  videoStreamUrl?: string | null;
  /** Only documents have these two. Servers without document preview leave them out. */
  documentKind?: DocumentKind | null;
  documentUrl?: string | null;
}

export type DirectTransferStatus = 'PENDING' | 'RECEIVED' | 'REJECTED' | 'EXPIRED';

export type PushDispatchStatus = 'sent' | 'no_token' | 'disabled' | 'failed';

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
  completedAt?: number | null;
  files: DirectTransferFileDto[];
}

export interface DirectTransferInboxResponse {
  /** Newest first. */
  pending: DirectTransferDto[];
  /** Answered or expired ones, last completed first. Their files are gone from the server. */
  history: DirectTransferDto[];
  historyLimit: number;
}

export interface DirectTransferStorageStats {
  usedBytes: number;
  maxBytes: number;
  availableBytes: number;
  pendingCount: number;
  ttlSec: number;
}

export interface CreateDirectTransferResponse {
  transfer: DirectTransferDto;
  pushStatus: PushDispatchStatus;
  directStorage: DirectTransferStorageStats;
}

export interface BundleListResponse {
  items: BundleDto[];
  total: number;
  limit: number;
  offset: number;
}

export interface UploadBundleResponse {
  bundle: BundleDto;
  evictedBundleIds: string[];
  storage: StorageStats;
}

export type UpdateBundleResponse = UploadBundleResponse;

export interface TagListResponse {
  tags: TagCountDto[];
}

export interface ToggleBookmarkResponse {
  bundle: BundleDto;
  storage: StorageStats;
}

export interface BatchDeleteBundlesResponse {
  deletedIds: string[];
  deletedCount: number;
  storage: StorageStats;
}

export interface DeviceListResponse {
  items: PublicDeviceDto[];
}

export interface DeviceActionResponse {
  device: PublicDeviceDto;
}

export interface DeleteDeviceResponse {
  deleted: boolean;
  id: string;
}

/** A link with which people outside download a bundle. */
export interface ShareDto {
  id: string;
  code: string;
  /** Null while the server does not know the address of its links. */
  url: string | null;
  bundleId: string;
  title: string | null;
  bundleCreatedAt: number;
  fileCount: number;
  totalSize: number;
  createdAt: number;
  expiresAt: number;
  /** Null without a limit. */
  maxDownloads: number | null;
  usedDownloads: number;
  hasPassword: boolean;
}

export interface ShareListResponse {
  /** Newest first. */
  items: ShareDto[];
  /** The clock of the server. */
  now: number;
}

/** What comes before the code of every link. */
export interface ShareAddressDto {
  /** Address of the server itself, null until it knows it. */
  defaultUrl: string | null;
  mode: 'default' | 'custom';
  /** The saved domain, which stays while the default address is in use. */
  customUrl: string | null;
  /** The server reached itself through the domain. */
  verified: boolean;
  /** The address in use. */
  url: string | null;
  /** Where the domain has to lead on the server. */
  connectTarget: string;
}

export type SnsProvider = 'x' | 'pixiv' | 'bluesky' | 'reddit' | 'youtube' | 'tiktok';

/** An image or video of a post, kept on the server for a while. */
export interface SnsStagedFileDto {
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
  files: SnsStagedFileDto[];
}

/** Services whose login the server can use. */
export type SnsSessionProvider = 'x' | 'pixiv';

/** The cookies of a login never leave the server. */
export interface SnsSessionStatus {
  connected: boolean;
  accountHint: string | null;
  updatedAt: number | null;
}

export type SnsSessionsDto = Record<SnsSessionProvider, SnsSessionStatus>;

/** Extracted media that an upload takes along. */
export interface SnsSource {
  jobId: string;
  fileIds: string[];
}

/** One file of an upload. The order of these is the order of the files. */
export type UploadItemRef =
  | { kind: 'local'; index: number }
  | { kind: 'sns'; jobId: string; fileId: string }
  | { kind: 'bundle'; fileId: string };

export interface ApiErrorBody {
  error?: {
    code?: string;
    message?: string;
    details?: Record<string, unknown>;
  };
}
