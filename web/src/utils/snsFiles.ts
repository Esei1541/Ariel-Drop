import type { DesktopFile } from '../desktop/bridge';
import type { SnsJobDto, SnsSource, UploadItemRef } from '../types/api';

/** Media of a post that waits on the server until it is uploaded or sent. */
export interface SnsFile {
  snsJobId: string;
  snsFileId: string;
  expiresAt: number;
  name: string;
  type: string;
  size: number;
  lastModified: number;
  hasThumbnail: boolean;
  durationSec: number | null;
}

/** Whatever a list of files to send may hold. */
export type DraftSource = File | DesktopFile | SnsFile;

export function isSnsFile(file: DraftSource): file is SnsFile {
  return 'snsJobId' in file;
}

export function snsFilesOf(job: SnsJobDto): SnsFile[] {
  return [...job.files]
    .sort((a, b) => a.sortOrder - b.sortOrder)
    .map((file) => ({
      snsJobId: job.jobId,
      snsFileId: file.id,
      expiresAt: job.expiresAt,
      name: file.originalName,
      type: file.mimeType,
      size: file.size,
      lastModified: 0,
      hasThumbnail: file.hasThumbnail,
      durationSec: file.durationSec,
    }));
}

export interface UploadItems {
  files: (File | DesktopFile)[];
  snsSources?: SnsSource[];
  itemOrder?: UploadItemRef[];
}

/**
 * Splits a list into what is sent from here and what the server already has. The order is only named
 * when both kinds may be mixed. Files of a bundle come before all others.
 */
export function toUploadItems(
  sources: readonly DraftSource[],
  bundleFileIds: readonly string[] = [],
): UploadItems {
  const files: (File | DesktopFile)[] = [];
  const jobs = new Map<string, string[]>();
  const itemOrder: UploadItemRef[] = bundleFileIds.map((fileId) => ({ kind: 'bundle', fileId }));
  for (const source of sources) {
    if (isSnsFile(source)) {
      const { snsJobId: jobId, snsFileId: fileId } = source;
      jobs.set(jobId, [...(jobs.get(jobId) ?? []), fileId]);
      itemOrder.push({ kind: 'sns', jobId, fileId });
    } else {
      itemOrder.push({ kind: 'local', index: files.length });
      files.push(source);
    }
  }
  if (jobs.size === 0) return { files };
  return {
    files,
    snsSources: [...jobs].map(([jobId, fileIds]) => ({ jobId, fileIds })),
    itemOrder,
  };
}
