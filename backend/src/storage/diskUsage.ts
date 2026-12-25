import fs from 'node:fs/promises';

export interface DiskUsage {
  usedBytes: number;
  /** Space the server may still use, without the blocks reserved for root. */
  freeBytes: number;
}

export type DiskUsageProvider = (dir: string) => Promise<DiskUsage>;

export const readDiskUsage: DiskUsageProvider = async (dir) => {
  const { blocks, bfree, bavail, bsize } = await fs.statfs(dir);
  return { usedBytes: (blocks - bfree) * bsize, freeBytes: bavail * bsize };
};
