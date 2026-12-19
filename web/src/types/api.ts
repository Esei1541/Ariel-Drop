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
