import path from 'node:path';
import { z } from 'zod';

export const DEFAULT_MAX_STORAGE_BYTES = 30 * 1024 * 1024 * 1024; // 30 GiB
export const DEFAULT_DIRECT_TRANSFER_TTL_SEC = 72 * 60 * 60; // 72 hours
export const DEFAULT_DIRECT_TRANSFER_MAX_STORAGE_BYTES = 10 * 1024 * 1024 * 1024; // 10 GiB
export const DEFAULT_DIRECT_TRANSFER_CLEANUP_INTERVAL_MS = 60_000;
export const DEFAULT_DIRECT_TRANSFER_HISTORY_LIMIT = 50;
export const DEFAULT_MAX_PENDING_DEVICES = 50;
export const DEFAULT_VIDEO_CACHE_MAX_BYTES = 4 * 1024 * 1024 * 1024; // 4 GiB
export const DEFAULT_VIDEO_STREAM_CHUNK_BYTES = 4 * 1024 * 1024; // 4 MiB
export const DEFAULT_VIDEO_TRANSCODE_IDLE_TIMEOUT_MS = 30_000;
export const DEFAULT_DOCUMENT_CACHE_MAX_BYTES = 1024 * 1024 * 1024; // 1 GiB
export const DEFAULT_DOCUMENT_CONVERT_TIMEOUT_MS = 120_000;
export const DEFAULT_SNS_STAGING_TTL_SEC = 30 * 60; // 30 minutes
export const DEFAULT_SNS_STAGING_MAX_BYTES = 2 * 1024 * 1024 * 1024; // 2 GiB
export const DEFAULT_SNS_EXTRACT_TIMEOUT_MS = 120_000;

export type TrustProxyConfig = boolean | number | string | string[];

const trustProxyFromEnv = z
  .union([z.boolean(), z.number().int().min(0), z.string()])
  .transform((val): TrustProxyConfig => {
    if (typeof val === 'boolean' || typeof val === 'number') return val;
    const trimmed = val.trim();
    const lower = trimmed.toLowerCase();
    if (lower === '' || lower === 'false' || lower === 'no' || lower === 'off') return false;
    if (lower === 'true' || lower === 'yes' || lower === 'on') return true;
    if (/^\d+$/.test(trimmed)) {
      const hops = Number(trimmed);
      if (Number.isSafeInteger(hops) && hops >= 0) return hops;
    }
    if (trimmed.includes(',')) {
      const entries = trimmed
        .split(',')
        .map((s) => s.trim())
        .filter((s) => s.length > 0);
      if (entries.length > 0) return entries;
    }
    return trimmed;
  });

/** On unless switched off by name, so a typo never silently disables the feature. */
const enabledFromEnv = z
  .union([z.boolean(), z.string()])
  .transform((val) =>
    typeof val === 'boolean' ? val : !['false', '0', 'no', 'off'].includes(val.trim().toLowerCase()),
  );

const envSchema = z.object({
  INTERNAL_HOST: z.string().min(1).default('127.0.0.1'),
  INTERNAL_PORT: z.coerce.number().int().min(0).max(65535).default(8780),
  EXTERNAL_HOST: z.string().min(1).default('127.0.0.1'),
  EXTERNAL_PORT: z.coerce.number().int().min(0).max(65535).default(8781),
  TRUST_PROXY: trustProxyFromEnv.default(1),
  DATA_DIR: z.string().min(1).default('./data'),
  SQLITE_PATH: z.string().optional(),
  APK_RELEASE_DIR: z.string().optional(),
  MAX_STORAGE_BYTES: z.coerce
    .number()
    .int()
    .positive()
    .max(Number.MAX_SAFE_INTEGER)
    .default(DEFAULT_MAX_STORAGE_BYTES),
  DIRECT_TRANSFER_TTL_SEC: z.coerce
    .number()
    .int()
    .positive()
    .max(365 * 24 * 60 * 60)
    .default(DEFAULT_DIRECT_TRANSFER_TTL_SEC),
  DIRECT_TRANSFER_MAX_STORAGE_BYTES: z.coerce
    .number()
    .int()
    .positive()
    .max(Number.MAX_SAFE_INTEGER)
    .default(DEFAULT_DIRECT_TRANSFER_MAX_STORAGE_BYTES),
  DIRECT_TRANSFER_CLEANUP_INTERVAL_MS: z.coerce
    .number()
    .int()
    .min(0)
    .max(24 * 60 * 60 * 1000)
    .default(DEFAULT_DIRECT_TRANSFER_CLEANUP_INTERVAL_MS),
  DIRECT_TRANSFER_HISTORY_LIMIT: z.coerce
    .number()
    .int()
    .positive()
    .max(Number.MAX_SAFE_INTEGER)
    .default(DEFAULT_DIRECT_TRANSFER_HISTORY_LIMIT),
  FCM_SERVICE_ACCOUNT_PATH: z.string().optional(),
  WEB_DIST_DIR: z.string().optional().default('../web/dist'),
  SHARE_PAGE_DIR: z.string().optional().default('../web/dist-share'),
  AUTH_TIMESTAMP_WINDOW_SEC: z.coerce.number().int().positive().default(60),
  AUTH_NONCE_TTL_SEC: z.coerce.number().int().positive().default(180),
  REGISTER_RATE_LIMIT_MAX: z.coerce.number().int().positive().default(10),
  REGISTER_RATE_LIMIT_WINDOW_MS: z.coerce.number().int().positive().default(60_000),
  DEVICE_ME_RATE_LIMIT_MAX: z.coerce.number().int().positive().default(60),
  DEVICE_ME_RATE_LIMIT_WINDOW_MS: z.coerce.number().int().positive().default(60_000),
  MAX_PENDING_DEVICES: z.coerce.number().int().positive().default(DEFAULT_MAX_PENDING_DEVICES),
  AUTH_FAILURE_RATE_LIMIT_MAX: z.coerce.number().int().positive().default(30),
  AUTH_FAILURE_RATE_LIMIT_WINDOW_MS: z.coerce.number().int().positive().default(60_000),
  LOG_LEVEL: z
    .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])
    .default('info'),
  THUMBNAIL_MAX_DIMENSION: z.coerce.number().int().min(32).max(2048).default(480),
  THUMBNAIL_QUALITY: z.coerce.number().int().min(10).max(100).default(80),
  VIDEO_CACHE_MAX_BYTES: z.coerce
    .number()
    .int()
    .positive()
    .max(Number.MAX_SAFE_INTEGER)
    .default(DEFAULT_VIDEO_CACHE_MAX_BYTES),
  VIDEO_TRANSCODE_CONCURRENCY: z.coerce.number().int().min(1).max(4).default(1),
  VIDEO_STREAM_CHUNK_BYTES: z.coerce
    .number()
    .int()
    .positive()
    .max(Number.MAX_SAFE_INTEGER)
    .default(DEFAULT_VIDEO_STREAM_CHUNK_BYTES),
  VIDEO_TRANSCODE_IDLE_TIMEOUT_MS: z.coerce
    .number()
    .int()
    .positive()
    .max(24 * 60 * 60 * 1000)
    .default(DEFAULT_VIDEO_TRANSCODE_IDLE_TIMEOUT_MS),
  VIDEO_PREENCODE_ENABLED: enabledFromEnv.default(true),
  DOCUMENT_CACHE_MAX_BYTES: z.coerce
    .number()
    .int()
    .positive()
    .max(Number.MAX_SAFE_INTEGER)
    .default(DEFAULT_DOCUMENT_CACHE_MAX_BYTES),
  DOCUMENT_CONVERT_TIMEOUT_MS: z.coerce
    .number()
    .int()
    .positive()
    .max(60 * 60 * 1000)
    .default(DEFAULT_DOCUMENT_CONVERT_TIMEOUT_MS),
  SNS_STAGING_TTL_SEC: z.coerce
    .number()
    .int()
    .positive()
    .max(7 * 24 * 60 * 60)
    .default(DEFAULT_SNS_STAGING_TTL_SEC),
  SNS_STAGING_MAX_BYTES: z.coerce
    .number()
    .int()
    .positive()
    .max(Number.MAX_SAFE_INTEGER)
    .default(DEFAULT_SNS_STAGING_MAX_BYTES),
  SNS_EXTRACT_TIMEOUT_MS: z.coerce
    .number()
    .int()
    .positive()
    .max(60 * 60 * 1000)
    .default(DEFAULT_SNS_EXTRACT_TIMEOUT_MS),
  YT_DLP_PATH: z.string().optional(),
});

export interface AppConfig {
  internalHost: string;
  internalPort: number;
  externalHost: string;
  externalPort: number;
  trustProxy: TrustProxyConfig;
  dataDir: string;
  sqlitePath: string;
  apkReleaseDir: string;
  maxStorageBytes: number;
  directTransferTtlSec: number;
  directTransferMaxStorageBytes: number;
  directTransferCleanupIntervalMs: number;
  directTransferHistoryLimit: number;
  fcmServiceAccountPath: string | null;
  webDistDir: string | null;
  sharePageDir: string | null;
  authTimestampWindowSec: number;
  authNonceTtlSec: number;
  registerRateLimitMax: number;
  registerRateLimitWindowMs: number;
  deviceMeRateLimitMax: number;
  deviceMeRateLimitWindowMs: number;
  maxPendingDevices: number;
  authFailureRateLimitMax: number;
  authFailureRateLimitWindowMs: number;
  logLevel: 'fatal' | 'error' | 'warn' | 'info' | 'debug' | 'trace' | 'silent';
  thumbnailMaxDimension: number;
  thumbnailQuality: number;
  videoCacheMaxBytes: number;
  videoTranscodeConcurrency: number;
  videoStreamChunkBytes: number;
  videoTranscodeIdleTimeoutMs: number;
  videoPreencodeEnabled: boolean;
  documentCacheMaxBytes: number;
  documentConvertTimeoutMs: number;
  snsStagingTtlSec: number;
  snsStagingMaxBytes: number;
  snsExtractTimeoutMs: number;
  /** Null looks for yt-dlp in PATH and then in ~/.local/bin, on every use. */
  ytDlpPath: string | null;
}

export function loadConfig(
  env: NodeJS.ProcessEnv = process.env,
  baseDir: string = process.cwd(),
): AppConfig {
  const parsed = envSchema.parse(env);
  const dataDir = path.resolve(baseDir, parsed.DATA_DIR);
  const sqlitePath =
    parsed.SQLITE_PATH && parsed.SQLITE_PATH.trim().length > 0
      ? path.resolve(baseDir, parsed.SQLITE_PATH)
      : path.join(dataDir, 'arieldrop.db');
  const apkReleaseDir =
    parsed.APK_RELEASE_DIR && parsed.APK_RELEASE_DIR.trim().length > 0
      ? path.resolve(baseDir, parsed.APK_RELEASE_DIR)
      : path.join(dataDir, 'releases');
  const webDistDir =
    parsed.WEB_DIST_DIR && parsed.WEB_DIST_DIR.trim().length > 0
      ? path.resolve(baseDir, parsed.WEB_DIST_DIR)
      : null;
  const sharePageDir =
    parsed.SHARE_PAGE_DIR && parsed.SHARE_PAGE_DIR.trim().length > 0
      ? path.resolve(baseDir, parsed.SHARE_PAGE_DIR)
      : null;
  const fcmServiceAccountPath =
    parsed.FCM_SERVICE_ACCOUNT_PATH && parsed.FCM_SERVICE_ACCOUNT_PATH.trim().length > 0
      ? path.resolve(baseDir, parsed.FCM_SERVICE_ACCOUNT_PATH.trim())
      : null;
  const ytDlpPath =
    parsed.YT_DLP_PATH && parsed.YT_DLP_PATH.trim().length > 0
      ? path.resolve(baseDir, parsed.YT_DLP_PATH.trim())
      : null;

  const authNonceTtlSec = Math.max(
    parsed.AUTH_NONCE_TTL_SEC,
    parsed.AUTH_TIMESTAMP_WINDOW_SEC * 2,
  );

  return {
    internalHost: parsed.INTERNAL_HOST,
    internalPort: parsed.INTERNAL_PORT,
    externalHost: parsed.EXTERNAL_HOST,
    externalPort: parsed.EXTERNAL_PORT,
    trustProxy: parsed.TRUST_PROXY,
    dataDir,
    sqlitePath,
    apkReleaseDir,
    maxStorageBytes: parsed.MAX_STORAGE_BYTES,
    directTransferTtlSec: parsed.DIRECT_TRANSFER_TTL_SEC,
    directTransferMaxStorageBytes: parsed.DIRECT_TRANSFER_MAX_STORAGE_BYTES,
    directTransferCleanupIntervalMs: parsed.DIRECT_TRANSFER_CLEANUP_INTERVAL_MS,
    directTransferHistoryLimit: parsed.DIRECT_TRANSFER_HISTORY_LIMIT,
    fcmServiceAccountPath,
    webDistDir,
    sharePageDir,
    authTimestampWindowSec: parsed.AUTH_TIMESTAMP_WINDOW_SEC,
    authNonceTtlSec,
    registerRateLimitMax: parsed.REGISTER_RATE_LIMIT_MAX,
    registerRateLimitWindowMs: parsed.REGISTER_RATE_LIMIT_WINDOW_MS,
    deviceMeRateLimitMax: parsed.DEVICE_ME_RATE_LIMIT_MAX,
    deviceMeRateLimitWindowMs: parsed.DEVICE_ME_RATE_LIMIT_WINDOW_MS,
    maxPendingDevices: parsed.MAX_PENDING_DEVICES,
    authFailureRateLimitMax: parsed.AUTH_FAILURE_RATE_LIMIT_MAX,
    authFailureRateLimitWindowMs: parsed.AUTH_FAILURE_RATE_LIMIT_WINDOW_MS,
    logLevel: parsed.LOG_LEVEL,
    thumbnailMaxDimension: parsed.THUMBNAIL_MAX_DIMENSION,
    thumbnailQuality: parsed.THUMBNAIL_QUALITY,
    videoCacheMaxBytes: parsed.VIDEO_CACHE_MAX_BYTES,
    videoTranscodeConcurrency: parsed.VIDEO_TRANSCODE_CONCURRENCY,
    videoStreamChunkBytes: parsed.VIDEO_STREAM_CHUNK_BYTES,
    videoTranscodeIdleTimeoutMs: parsed.VIDEO_TRANSCODE_IDLE_TIMEOUT_MS,
    videoPreencodeEnabled: parsed.VIDEO_PREENCODE_ENABLED,
    documentCacheMaxBytes: parsed.DOCUMENT_CACHE_MAX_BYTES,
    documentConvertTimeoutMs: parsed.DOCUMENT_CONVERT_TIMEOUT_MS,
    snsStagingTtlSec: parsed.SNS_STAGING_TTL_SEC,
    snsStagingMaxBytes: parsed.SNS_STAGING_MAX_BYTES,
    snsExtractTimeoutMs: parsed.SNS_EXTRACT_TIMEOUT_MS,
    ytDlpPath,
  };
}
