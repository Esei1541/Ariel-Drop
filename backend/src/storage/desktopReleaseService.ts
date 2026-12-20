import path from 'node:path';
import { z } from 'zod';
import { releaseChangelogSchema, releaseSha256Schema } from './appReleaseService.js';
import {
  type ReleaseLogger,
  isPlainFileName,
  readReleaseManifest,
  resolveReleaseFile,
} from './releaseFiles.js';

/** `{os}-{arch}` names of the desktop app's updater. */
export const DESKTOP_TARGETS = ['darwin-aarch64', 'windows-x86_64'] as const;
export type DesktopTarget = (typeof DESKTOP_TARGETS)[number];

const DESKTOP_FILENAME_REGEX = /^[A-Za-z0-9._-]+\.(?:app\.tar\.gz|exe)$/i;

const platformSchema = z.object({
  fileName: z
    .string()
    .trim()
    .min(1)
    .max(255)
    .refine((name) => isPlainFileName(name, DESKTOP_FILENAME_REGEX), 'Invalid desktop fileName'),
  sha256: releaseSha256Schema,
  size: z.number().int().positive(),
  /** Base64 updater signature. The app verifies it before installing. */
  signature: z.string().trim().min(1).max(4096),
});

const desktopManifestSchema = z.object({
  version: z.string().trim().regex(/^\d+\.\d+\.\d+$/, 'Invalid version'),
  changelog: releaseChangelogSchema,
  publishedAt: z.number().int().nonnegative(),
  platforms: z.object({
    'darwin-aarch64': platformSchema.optional(),
    'windows-x86_64': platformSchema.optional(),
  }),
});

export interface DesktopReleaseDto extends z.infer<typeof platformSchema> {
  version: string;
  changelog: string | null;
  publishedAt: number;
  target: DesktopTarget;
}

export interface LoadedDesktopRelease {
  release: DesktopReleaseDto;
  filePath: string;
  size: number;
}

export async function loadLatestDesktopRelease(
  appReleaseDir: string,
  target: DesktopTarget,
  logger?: ReleaseLogger,
): Promise<LoadedDesktopRelease | null> {
  const dir = path.join(appReleaseDir, 'desktop');
  const manifest = await readReleaseManifest(dir, desktopManifestSchema, logger);
  const platform = manifest?.platforms[target];
  if (!manifest || !platform) return null;
  const file = await resolveReleaseFile(dir, platform, logger);
  if (!file) return null;
  const { version, changelog, publishedAt } = manifest;
  return { release: { version, changelog, publishedAt, target, ...platform }, ...file };
}
