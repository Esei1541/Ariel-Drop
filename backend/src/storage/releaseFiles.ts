import fs from 'node:fs';
import path from 'node:path';
import type { z } from 'zod';

export interface ReleaseLogger {
  warn: (obj: Record<string, unknown>, msg: string) => void;
}

const MAX_MANIFEST_BYTES = 64 * 1024;

function isMissing(err: unknown): boolean {
  const code = (err as NodeJS.ErrnoException).code;
  return code === 'ENOENT' || code === 'ENOTDIR';
}

/** Accepts a bare file name with the given extensions, never a path. */
export function isPlainFileName(name: string, pattern: RegExp): boolean {
  return path.basename(name) === name && !name.includes('..') && pattern.test(name);
}

/** Reads and validates `latest.json` of a release directory. Anything unusable counts as no release. */
export async function readReleaseManifest<T extends z.ZodTypeAny>(
  releaseDir: string,
  schema: T,
  logger?: ReleaseLogger,
): Promise<z.output<T> | null> {
  const manifestPath = path.join(path.resolve(releaseDir), 'latest.json');

  let rawText: string;
  try {
    const stat = await fs.promises.lstat(manifestPath);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > MAX_MANIFEST_BYTES) {
      logger?.warn({ manifestPath }, 'ignoring invalid app release manifest file');
      return null;
    }
    rawText = await fs.promises.readFile(manifestPath, 'utf8');
  } catch (err) {
    if (isMissing(err)) return null;
    throw err;
  }

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(rawText);
  } catch (err) {
    logger?.warn({ err, manifestPath }, 'failed to parse app release manifest JSON');
    return null;
  }

  const parsed = schema.safeParse(parsedJson);
  if (!parsed.success) {
    logger?.warn({ issues: parsed.error.issues, manifestPath }, 'app release manifest failed validation');
    return null;
  }
  return parsed.data;
}

/** Resolves a file the manifest names, or null when it is missing, not a regular file or truncated. */
export async function resolveReleaseFile(
  releaseDir: string,
  file: { fileName: string; size: number },
  logger?: ReleaseLogger,
): Promise<{ filePath: string; size: number } | null> {
  const resolvedDir = path.resolve(releaseDir);
  const filePath = path.resolve(resolvedDir, file.fileName);
  const relative = path.relative(resolvedDir, filePath);
  if (relative.startsWith('..') || path.isAbsolute(relative) || relative.includes(path.sep)) {
    logger?.warn({ fileName: file.fileName }, 'app release fileName escaped release directory');
    return null;
  }

  let stat: fs.Stats;
  try {
    stat = await fs.promises.lstat(filePath);
  } catch (err) {
    if (!isMissing(err)) throw err;
    logger?.warn({ filePath }, 'app release file is missing');
    return null;
  }
  if (!stat.isFile() || stat.isSymbolicLink()) {
    logger?.warn({ filePath }, 'app release is not a regular file');
    return null;
  }
  if (stat.size !== file.size) {
    logger?.warn(
      { filePath, expectedSize: file.size, actualSize: stat.size },
      'app release file size does not match manifest',
    );
    return null;
  }
  return { filePath, size: stat.size };
}
