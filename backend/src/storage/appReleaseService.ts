import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';

const APK_FILENAME_REGEX = /^[A-Za-z0-9._-]+\.apk$/i;

const releaseManifestSchema = z.object({
  versionCode: z.number().int().positive(),
  versionName: z.string().trim().min(1).max(64),
  fileName: z
    .string()
    .trim()
    .min(1)
    .max(255)
    .refine(
      (name) => path.basename(name) === name && !name.includes('..') && APK_FILENAME_REGEX.test(name),
      'Invalid APK fileName',
    ),
  sha256: z
    .string()
    .trim()
    .regex(/^[0-9a-f]{64}$/i, 'Invalid sha256')
    .transform((val) => val.toLowerCase()),
  size: z.number().int().positive(),
  changelog: z
    .string()
    .max(4000)
    .nullable()
    .optional()
    .transform((val) => {
      if (typeof val !== 'string') return null;
      const trimmed = val.trim();
      return trimmed.length > 0 ? trimmed : null;
    }),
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
  logger?: { warn: (obj: Record<string, unknown>, msg: string) => void },
): Promise<LoadedAppRelease | null> {
  const resolvedDir = path.resolve(apkReleaseDir);
  const manifestPath = path.join(resolvedDir, 'latest.json');

  let manifestStat: fs.Stats;
  try {
    manifestStat = await fs.promises.lstat(manifestPath);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR') return null;
    throw err;
  }
  if (!manifestStat.isFile() || manifestStat.isSymbolicLink() || manifestStat.size > 64 * 1024) {
    logger?.warn({ manifestPath }, 'ignoring invalid app release manifest file');
    return null;
  }

  let rawText: string;
  try {
    rawText = await fs.promises.readFile(manifestPath, 'utf8');
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR') return null;
    throw err;
  }

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(rawText);
  } catch (err) {
    logger?.warn({ err, manifestPath }, 'failed to parse app release manifest JSON');
    return null;
  }

  const parsed = releaseManifestSchema.safeParse(parsedJson);
  if (!parsed.success) {
    logger?.warn({ issues: parsed.error.issues, manifestPath }, 'app release manifest failed validation');
    return null;
  }

  const release = parsed.data;
  const apkPath = path.resolve(resolvedDir, release.fileName);
  const relative = path.relative(resolvedDir, apkPath);
  if (relative.startsWith('..') || path.isAbsolute(relative) || relative.includes(path.sep)) {
    logger?.warn({ fileName: release.fileName }, 'app release fileName escaped release directory');
    return null;
  }

  let apkStat: fs.Stats;
  try {
    apkStat = await fs.promises.lstat(apkPath);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR') {
      logger?.warn({ apkPath }, 'app release APK file is missing');
      return null;
    }
    throw err;
  }

  if (!apkStat.isFile() || apkStat.isSymbolicLink()) {
    logger?.warn({ apkPath }, 'app release APK is not a regular file');
    return null;
  }

  if (apkStat.size !== release.size) {
    logger?.warn(
      { apkPath, expectedSize: release.size, actualSize: apkStat.size },
      'app release APK size does not match manifest',
    );
    return null;
  }

  return {
    release,
    filePath: apkPath,
    size: apkStat.size,
  };
}
