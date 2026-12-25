import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export interface InstanceLock {
  release(): void;
}

/**
 * Keeps a second server off the same data directory, whose startup cleanup would delete the files
 * the running one is still receiving. The system frees the lock when the process ends, however it
 * ends.
 */
export function acquireInstanceLock(dataDir: string): InstanceLock {
  fs.mkdirSync(dataDir, { recursive: true });
  const lock = new DatabaseSync(path.join(dataDir, 'server.lock'));
  try {
    // A server that is just shutting down gets a moment to finish.
    lock.exec('PRAGMA busy_timeout = 3000;');
    lock.exec('BEGIN EXCLUSIVE');
  } catch (error) {
    lock.close();
    throw new Error(`Another server is already using the data directory ${dataDir}`, {
      cause: error,
    });
  }
  return {
    release() {
      if (lock.isOpen) lock.close();
    },
  };
}
