import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { ForbiddenError } from '../errors.js';
import type {
  BundleRecord,
  BundleWithFiles,
  DeviceRecord,
  DeviceStatus,
  FileRecord,
} from '../types.js';

interface BundleRow {
  id: string;
  title: string | null;
  memo: string | null;
  total_size: number;
  file_count: number;
  created_at: number;
  uploaded_by_device_id: string | null;
}

interface FileRow {
  id: string;
  bundle_id: string;
  original_name: string;
  mime_type: string;
  size: number;
  sha256: string;
  storage_key: string;
  thumb_key: string | null;
  width: number | null;
  height: number | null;
  sort_order: number;
  created_at: number;
}

interface DeviceRow {
  id: string;
  name: string;
  model: string | null;
  public_key_pem: string;
  fingerprint: string;
  status: DeviceStatus;
  created_at: number;
  approved_at: number | null;
  revoked_at: number | null;
  last_used_at: number | null;
}

type DeletedBundleKeys = {
  bundleId: string;
  storageKeys: string[];
  thumbKeys: string[];
};

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS devices (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    model TEXT,
    public_key_pem TEXT NOT NULL,
    fingerprint TEXT NOT NULL UNIQUE,
    status TEXT NOT NULL CHECK (status IN ('PENDING', 'APPROVED', 'REVOKED')),
    created_at INTEGER NOT NULL,
    approved_at INTEGER,
    revoked_at INTEGER,
    last_used_at INTEGER
  );
  CREATE INDEX IF NOT EXISTS idx_devices_status ON devices(status);

  CREATE TABLE IF NOT EXISTS bundles (
    id TEXT PRIMARY KEY,
    title TEXT,
    memo TEXT,
    total_size INTEGER NOT NULL CHECK (total_size >= 0),
    file_count INTEGER NOT NULL CHECK (file_count > 0),
    created_at INTEGER NOT NULL,
    uploaded_by_device_id TEXT REFERENCES devices(id) ON DELETE SET NULL
  );
  -- rowid cannot be named in an index expression; SQLite appends it to every
  -- index entry, so this index still serves ORDER BY created_at DESC, rowid DESC.
  CREATE INDEX IF NOT EXISTS idx_bundles_created_at ON bundles(created_at DESC);

  CREATE TABLE IF NOT EXISTS files (
    id TEXT PRIMARY KEY,
    bundle_id TEXT NOT NULL REFERENCES bundles(id) ON DELETE CASCADE,
    original_name TEXT NOT NULL,
    mime_type TEXT NOT NULL,
    size INTEGER NOT NULL CHECK (size >= 0),
    sha256 TEXT NOT NULL,
    storage_key TEXT NOT NULL UNIQUE,
    thumb_key TEXT,
    width INTEGER,
    height INTEGER,
    sort_order INTEGER NOT NULL,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_files_bundle_id ON files(bundle_id, sort_order ASC);
`;

function mapBundle(row: BundleRow): BundleRecord {
  return {
    id: row.id,
    title: row.title,
    memo: row.memo,
    totalSize: row.total_size,
    fileCount: row.file_count,
    createdAt: row.created_at,
    uploadedByDeviceId: row.uploaded_by_device_id,
  };
}

function mapFile(row: FileRow): FileRecord {
  return {
    id: row.id,
    bundleId: row.bundle_id,
    originalName: row.original_name,
    mimeType: row.mime_type,
    size: row.size,
    sha256: row.sha256,
    storageKey: row.storage_key,
    thumbKey: row.thumb_key,
    width: row.width,
    height: row.height,
    sortOrder: row.sort_order,
    createdAt: row.created_at,
  };
}

function mapDevice(row: DeviceRow): DeviceRecord {
  return {
    id: row.id,
    name: row.name,
    model: row.model,
    publicKeyPem: row.public_key_pem,
    fingerprint: row.fingerprint,
    status: row.status,
    createdAt: row.created_at,
    approvedAt: row.approved_at,
    revokedAt: row.revoked_at,
    lastUsedAt: row.last_used_at,
  };
}

export class ArielDatabase {
  private readonly db: DatabaseSync;

  constructor(sqlitePath: string) {
    if (sqlitePath !== ':memory:') {
      fs.mkdirSync(path.dirname(sqlitePath), { recursive: true });
    }
    this.db = new DatabaseSync(sqlitePath);
    try {
      this.db.exec('PRAGMA journal_mode = WAL;');
      this.db.exec('PRAGMA foreign_keys = ON;');
      this.db.exec('PRAGMA synchronous = NORMAL;');
      this.db.exec('PRAGMA busy_timeout = 5000;');
      this.withTransaction(() => this.db.exec(SCHEMA));
    } catch (error) {
      this.db.close();
      throw error;
    }
  }

  close(): void {
    if (this.db.isOpen) this.db.close();
  }

  withTransaction<T>(fn: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      try {
        if (this.db.isTransaction) this.db.exec('ROLLBACK');
      } catch {
        // Preserve the original error.
      }
      throw error;
    }
  }

  createBundleWithFiles(bundle: BundleRecord, files: FileRecord[]): BundleWithFiles {
    return this.withTransaction(() => this.insertBundleUnsafe(bundle, files));
  }

  /**
   * Atomically verifies device approval (if uploaded by a device), inserts the
   * new bundle + files, and evicts oldest bundles FIFO if total size exceeds maxStorageBytes.
   */
  commitBundleAndEvictFifo(input: {
    bundle: BundleRecord;
    files: FileRecord[];
    maxStorageBytes: number;
    requireApprovedDeviceId: string | null;
  }): { bundle: BundleWithFiles; evicted: DeletedBundleKeys[] } {
    return this.withTransaction(() => {
      if (input.requireApprovedDeviceId !== null) {
        const device = this.getDeviceById(input.requireApprovedDeviceId);
        if (!device || device.status !== 'APPROVED') {
          throw new ForbiddenError('DEVICE_REVOKED', 'Device is no longer approved');
        }
      }

      const bundle = this.insertBundleUnsafe(input.bundle, input.files);
      const evicted: DeletedBundleKeys[] = [];

      const currentTotal = this.getTotalStorageBytes();
      if (currentTotal > input.maxStorageBytes) {
        let freed = 0;
        for (const candidate of this.listOldestBundlesExcept(bundle.id)) {
          if (currentTotal - freed <= input.maxStorageBytes) break;
          const deleted = this.deleteBundleUnsafe(candidate.id);
          if (deleted) {
            evicted.push(deleted);
            freed += candidate.totalSize;
          }
        }
      }

      return { bundle, evicted };
    });
  }

  /** Must be called inside an open transaction. */
  private insertBundleUnsafe(bundle: BundleRecord, files: FileRecord[]): BundleWithFiles {
    this.db
      .prepare(
        `INSERT INTO bundles
           (id, title, memo, total_size, file_count, created_at, uploaded_by_device_id)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        bundle.id,
        bundle.title,
        bundle.memo,
        bundle.totalSize,
        bundle.fileCount,
        bundle.createdAt,
        bundle.uploadedByDeviceId,
      );

    const insertFile = this.db.prepare(
      `INSERT INTO files
         (id, bundle_id, original_name, mime_type, size, sha256, storage_key,
          thumb_key, width, height, sort_order, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    for (const file of files) {
      insertFile.run(
        file.id,
        file.bundleId,
        file.originalName,
        file.mimeType,
        file.size,
        file.sha256,
        file.storageKey,
        file.thumbKey,
        file.width,
        file.height,
        file.sortOrder,
        file.createdAt,
      );
    }

    return {
      ...bundle,
      files: files.map((f) => ({ ...f })).sort((a, b) => a.sortOrder - b.sortOrder),
    };
  }

  listBundles(options: { limit?: number; offset?: number } = {}): {
    items: BundleWithFiles[];
    total: number;
  } {
    const rawLimit = Math.trunc(options.limit ?? 50);
    const limit = Number.isNaN(rawLimit) ? 50 : Math.min(200, Math.max(1, rawLimit));
    const rawOffset = Math.trunc(options.offset ?? 0);
    const offset = Number.isSafeInteger(rawOffset) ? Math.max(0, rawOffset) : 0;

    const rows = this.db
      .prepare(
        `SELECT * FROM bundles
         ORDER BY created_at DESC, rowid DESC
         LIMIT ? OFFSET ?`,
      )
      .all(limit, offset) as unknown as BundleRow[];

    const items: BundleWithFiles[] = rows.map((row) => ({ ...mapBundle(row), files: [] }));
    if (items.length > 0) {
      const byId = new Map(items.map((item) => [item.id, item]));
      const placeholders = items.map(() => '?').join(', ');
      const fileRows = this.db
        .prepare(
          `SELECT * FROM files
           WHERE bundle_id IN (${placeholders})
           ORDER BY sort_order ASC, rowid ASC`,
        )
        .all(...items.map((item) => item.id)) as unknown as FileRow[];
      for (const row of fileRows) {
        byId.get(row.bundle_id)?.files.push(mapFile(row));
      }
    }

    return { items, total: this.getBundleCount() };
  }

  getBundleById(id: string): BundleWithFiles | null {
    const row = this.db.prepare('SELECT * FROM bundles WHERE id = ?').get(id) as unknown as
      | BundleRow
      | undefined;
    if (!row) return null;
    const fileRows = this.db
      .prepare('SELECT * FROM files WHERE bundle_id = ? ORDER BY sort_order ASC, rowid ASC')
      .all(id) as unknown as FileRow[];
    return { ...mapBundle(row), files: fileRows.map(mapFile) };
  }

  getFileById(id: string): FileRecord | null {
    const row = this.db.prepare('SELECT * FROM files WHERE id = ?').get(id) as unknown as
      | FileRow
      | undefined;
    return row ? mapFile(row) : null;
  }

  deleteBundleById(id: string): DeletedBundleKeys | null {
    return this.withTransaction(() => this.deleteBundleUnsafe(id));
  }

  /** Must be called inside an open transaction. */
  private deleteBundleUnsafe(id: string): DeletedBundleKeys | null {
    const files = this.db
      .prepare(
        `SELECT storage_key, thumb_key FROM files
         WHERE bundle_id = ? ORDER BY sort_order ASC, rowid ASC`,
      )
      .all(id) as unknown as Array<Pick<FileRow, 'storage_key' | 'thumb_key'>>;
    const result = this.db.prepare('DELETE FROM bundles WHERE id = ?').run(id);
    if (Number(result.changes) === 0) return null;
    return {
      bundleId: id,
      storageKeys: files.map((f) => f.storage_key),
      thumbKeys: files.flatMap((f) => (f.thumb_key === null ? [] : [f.thumb_key])),
    };
  }

  getTotalStorageBytes(): number {
    const row = this.db
      .prepare('SELECT COALESCE(SUM(total_size), 0) AS value FROM bundles')
      .get() as unknown as { value: number };
    return row.value;
  }

  getBundleCount(): number {
    const row = this.db.prepare('SELECT COUNT(*) AS value FROM bundles').get() as unknown as {
      value: number;
    };
    return row.value;
  }

  getFileCount(): number {
    const row = this.db.prepare('SELECT COUNT(*) AS value FROM files').get() as unknown as {
      value: number;
    };
    return row.value;
  }

  listOldestBundlesExcept(excludeBundleId: string): Array<{ id: string; totalSize: number }> {
    const rows = this.db
      .prepare(
        `SELECT id, total_size FROM bundles
         WHERE id <> ?
         ORDER BY created_at ASC, rowid ASC`,
      )
      .all(excludeBundleId) as unknown as Array<Pick<BundleRow, 'id' | 'total_size'>>;
    return rows.map((row) => ({ id: row.id, totalSize: row.total_size }));
  }

  deleteBundlesByIds(ids: string[]): DeletedBundleKeys[] {
    if (ids.length === 0) return [];
    return this.withTransaction(() => {
      const deleted: DeletedBundleKeys[] = [];
      for (const id of ids) {
        const keys = this.deleteBundleUnsafe(id);
        if (keys) deleted.push(keys);
      }
      return deleted;
    });
  }

  listAllActiveBundleIds(): Set<string> {
    const rows = this.db.prepare('SELECT id FROM bundles').all() as unknown as Array<
      Pick<BundleRow, 'id'>
    >;
    return new Set(rows.map((row) => row.id));
  }

  registerDevice(input: {
    id: string;
    name: string;
    model: string | null;
    publicKeyPem: string;
    fingerprint: string;
    createdAt: number;
  }): { device: DeviceRecord; alreadyRegistered: boolean } {
    return this.withTransaction(() => {
      const existing = this.getDeviceByFingerprint(input.fingerprint);
      if (existing) return { device: existing, alreadyRegistered: true };

      this.db
        .prepare(
          `INSERT INTO devices
             (id, name, model, public_key_pem, fingerprint, status, created_at)
           VALUES (?, ?, ?, ?, ?, 'PENDING', ?)`,
        )
        .run(input.id, input.name, input.model, input.publicKeyPem, input.fingerprint, input.createdAt);

      return {
        device: {
          ...input,
          status: 'PENDING',
          approvedAt: null,
          revokedAt: null,
          lastUsedAt: null,
        },
        alreadyRegistered: false,
      };
    });
  }

  getDeviceById(id: string): DeviceRecord | null {
    const row = this.db.prepare('SELECT * FROM devices WHERE id = ?').get(id) as unknown as
      | DeviceRow
      | undefined;
    return row ? mapDevice(row) : null;
  }

  getDeviceByFingerprint(fingerprint: string): DeviceRecord | null {
    const row = this.db
      .prepare('SELECT * FROM devices WHERE fingerprint = ?')
      .get(fingerprint) as unknown as DeviceRow | undefined;
    return row ? mapDevice(row) : null;
  }

  listDevices(): DeviceRecord[] {
    const rows = this.db
      .prepare('SELECT * FROM devices ORDER BY created_at DESC, rowid DESC')
      .all() as unknown as DeviceRow[];
    return rows.map(mapDevice);
  }

  approveDevice(id: string, now: number): DeviceRecord | null {
    const row = this.db
      .prepare(
        `UPDATE devices
         SET status = 'APPROVED', approved_at = ?, revoked_at = NULL
         WHERE id = ?
         RETURNING *`,
      )
      .get(now, id) as unknown as DeviceRow | undefined;
    return row ? mapDevice(row) : null;
  }

  revokeDevice(id: string, now: number): DeviceRecord | null {
    const row = this.db
      .prepare(
        `UPDATE devices
         SET status = 'REVOKED', revoked_at = ?
         WHERE id = ?
         RETURNING *`,
      )
      .get(now, id) as unknown as DeviceRow | undefined;
    return row ? mapDevice(row) : null;
  }

  updateDeviceName(id: string, name: string): DeviceRecord | null {
    const row = this.db
      .prepare(
        `UPDATE devices
         SET name = ?
         WHERE id = ? AND status = 'APPROVED'
         RETURNING *`,
      )
      .get(name, id) as unknown as DeviceRow | undefined;
    return row ? mapDevice(row) : null;
  }

  deleteDevice(id: string): boolean {
    const result = this.db.prepare('DELETE FROM devices WHERE id = ?').run(id);
    return Number(result.changes) > 0;
  }

  touchDeviceLastUsed(id: string, now: number): void {
    this.db.prepare('UPDATE devices SET last_used_at = ? WHERE id = ?').run(now, id);
  }
}
