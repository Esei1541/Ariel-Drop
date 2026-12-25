import type { ServerCapacityDto, StorageDto } from '../types/api';

export const BYTES_PER_GB = 1024 ** 3;
export const STORAGE_NAME_MAX_LENGTH = 10;
export const NEW_STORAGE_GB = 30;

const SELECTED_KEY = 'ariel-drop.storage-id';

/** The desktop app can change its server, and every server has storages of its own. */
function selectedKey(serverUrl: string | undefined): string {
  if (!serverUrl) return SELECTED_KEY;
  try {
    return `${SELECTED_KEY}.${new URL(serverUrl).hostname}`;
  } catch {
    return SELECTED_KEY;
  }
}

/** Storage picked in the lobby of this browser or computer. */
export function readSelectedStorage(serverUrl?: string): string | null {
  try {
    return window.localStorage.getItem(selectedKey(serverUrl));
  } catch {
    return null;
  }
}

export function saveSelectedStorage(id: string, serverUrl?: string): void {
  try {
    window.localStorage.setItem(selectedKey(serverUrl), id);
  } catch {
    // Storage is blocked, so the pick lasts as long as the page.
  }
}

/** Disk use of the server in percent: by files, and with what the storages may still fill. */
export function serverUsage(server: ServerCapacityDto, storages: StorageDto[]) {
  const percent = (bytes: number) =>
    server.totalBytes > 0 ? Math.min(100, Math.max(0, (bytes / server.totalBytes) * 100)) : 0;
  const assigned = storages.reduce((sum, { maxBytes }) => sum + maxBytes, server.otherBytes);
  return {
    usedPercent: percent(server.totalBytes - server.freeBytes),
    assignedPercent: percent(assigned),
  };
}
