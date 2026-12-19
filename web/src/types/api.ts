export type DeviceStatus = 'PENDING' | 'APPROVED' | 'REVOKED';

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
}

export interface BundleDto {
  id: string;
  title: string | null;
  memo: string | null;
  totalSize: number;
  fileCount: number;
  createdAt: number;
  uploadedByDeviceId: string | null;
  archiveUrl: string;
  files: FileDto[];
}

export interface StorageStats {
  usedBytes: number;
  maxBytes: number;
  availableBytes: number;
  bundleCount: number;
  fileCount: number;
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
  files: DirectTransferFileDto[];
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

export interface DeleteBundleResponse {
  deleted: boolean;
  id: string;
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

export interface ApiErrorBody {
  error?: {
    code?: string;
    message?: string;
    details?: Record<string, unknown>;
  };
}
