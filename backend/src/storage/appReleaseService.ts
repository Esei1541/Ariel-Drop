import { z } from 'zod';
import {
  type ReleaseLogger,
  isPlainFileName,
  readReleaseManifest,
  resolveReleaseFile,
} from './releaseFiles.js';

const APK_FILENAME_REGEX = /^[A-Za-z0-9._-]+\.apk$/i;

export const releaseSha256Schema = z
  .string()
  .trim()
  .regex(/^[0-9a-f]{64}$/i, 'Invalid sha256')
  .transform((val) => val.toLowerCase());

export const releaseChangelogSchema = z
  .string()
  .max(4000)
  .nullable()
  .optional()
  .transform((val) => {
    if (typeof val !== 'string') return null;
    const trimmed = val.trim();
    return trimmed.length > 0 ? trimmed : null;
  });

const releaseManifestSchema = z.object({
  versionCode: z.number().int().positive(),
  versionName: z.string().trim().min(1).max(64),
  fileName: z
    .string()
    .trim()
    .min(1)
    .max(255)
    .refine((name) => isPlainFileName(name, APK_FILENAME_REGEX), 'Invalid APK fileName'),
  sha256: releaseSha256Schema,
  size: z.number().int().positive(),
  changelog: releaseChangelogSchema,
  publishedAt: z.number().int().nonnegative(),
});

export type AppReleaseDto = z.infer<typeof releaseManifestSchema>;

export interface LoadedAppRelease {
  release: AppReleaseDto;
  filePath: string;
  size: number;
}

export async function loadLatestAppRelease(
  apkReleaseDir: string,
  logger?: ReleaseLogger,
): Promise<LoadedAppRelease | null> {
  const release = await readReleaseManifest(apkReleaseDir, releaseManifestSchema, logger);
  if (!release) return null;
  const file = await resolveReleaseFile(apkReleaseDir, release, logger);
  return file && { release, ...file };
}
