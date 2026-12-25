import type { StorageDto, StorageListResponse } from '../src/types/api';
import { BYTES_PER_GB } from '../src/utils/storages';

export const GB = BYTES_PER_GB;

export function makeStorage(changes: Partial<StorageDto> = {}): StorageDto {
  const { usedBytes = 0, maxBytes = 30 * GB } = changes;
  return {
    id: 'default',
    name: '기본',
    usedBytes,
    maxBytes,
    availableBytes: maxBytes - usedBytes,
    bundleCount: 0,
    fileCount: 0,
    bookmarkedBytes: 0,
    bookmarkedBundleCount: 0,
    unseenCount: 0,
    limitBytes: 100 * GB,
    ...changes,
  };
}

/** Answer for the storages of a server with a disk of 200 GB, of which 20 GB hold other things. */
export function storageList(...items: StorageDto[]): StorageListResponse {
  const used = items.reduce((sum, item) => sum + item.usedBytes, 20 * GB);
  return {
    items,
    server: {
      totalBytes: 200 * GB,
      freeBytes: 200 * GB - used,
      otherBytes: 20 * GB,
      assignableBytes: 60 * GB,
    },
  };
}
