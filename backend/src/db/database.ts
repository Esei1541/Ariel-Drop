import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { DEFAULT_MAX_PENDING_DEVICES } from '../config.js';
import {
  AppError,
  BadRequestError,
  ForbiddenError,
  NotFoundError,
  PayloadTooLargeError,
} from '../errors.js';
import type {
  BundleRecord,
  BundleWithFiles,
  DeviceRecord,
  DeviceStatus,
  DirectTransferFileRecord,
  DirectTransferRecord,
  DirectTransferStatus,
  DirectTransferWithFiles,
  FileRecord,
  TagCountDto,
} from '../types.js';

interface BundleRow {
  id: string;
  title: string | null;
  memo: string | null;
  total_size: number;
  file_count: number;
  created_at: number;
  uploaded_by_device_id: string | null;
  bookmarked: number;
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
  duration_sec: number | null;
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
  direct_receive_enabled: number;
  fcm_token: string | null;
  fcm_token_updated_at: number | null;
}

interface DirectTransferRow {
  id: string;
  sender_device_id: string | null;
  sender_name: string;
  target_device_id: string;
  target_device_name?: string | null;
  status: DirectTransferStatus;
  total_size: number;
  file_count: number;
  created_at: number;
  expires_at: number;
  completed_at: number | null;
}

interface DirectTransferFileRow {
  id: string;
  transfer_id: string;
  original_name: string;
  mime_type: string;
  size: number;
  sha256: string;
  storage_key: string;
  thumb_key: string | null;
  width: number | null;
  height: number | null;
  duration_sec: number | null;
  sort_order: number;
  created_at: number;
}

export type BundleSearchCategory = 'all' | 'title' | 'file' | 'tag';

export interface BundleFilter {
  /** Text to look for. Empty or missing means no search. */
  q?: string;
  category?: BundleSearchCategory;
  bookmarkedOnly?: boolean;
}

export interface FileThumbnailMetadata {
  thumbKey: string | null;
  width: number | null;
  height: number | null;
  durationSec: number | null;
}

const THUMBNAIL_METADATA_ASSIGNMENTS = `
  thumb_key = COALESCE(?, thumb_key),
  width = COALESCE(?, width),
  height = COALESCE(?, height),
  duration_sec = COALESCE(?, duration_sec)`;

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
    last_used_at INTEGER,
    direct_receive_enabled INTEGER NOT NULL DEFAULT 0,
    fcm_token TEXT,
    fcm_token_updated_at INTEGER
  );
  CREATE INDEX IF NOT EXISTS idx_devices_status ON devices(status);

  CREATE TABLE IF NOT EXISTS direct_transfers (
    id TEXT PRIMARY KEY,
    sender_device_id TEXT REFERENCES devices(id) ON DELETE SET NULL,
    sender_name TEXT NOT NULL,
    target_device_id TEXT NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
    status TEXT NOT NULL CHECK (status IN ('PENDING', 'RECEIVED', 'REJECTED', 'EXPIRED')),
    total_size INTEGER NOT NULL CHECK (total_size >= 0),
    file_count INTEGER NOT NULL CHECK (file_count > 0),
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    completed_at INTEGER
  );
  CREATE INDEX IF NOT EXISTS idx_direct_transfers_target_status
    ON direct_transfers(target_device_id, status, created_at ASC);
  CREATE INDEX IF NOT EXISTS idx_direct_transfers_expires
    ON direct_transfers(status, expires_at ASC);
  CREATE INDEX IF NOT EXISTS idx_direct_transfers_target_history
    ON direct_transfers(target_device_id, status, completed_at DESC, created_at DESC);

  CREATE TABLE IF NOT EXISTS direct_transfer_files (
    id TEXT PRIMARY KEY,
    transfer_id TEXT NOT NULL REFERENCES direct_transfers(id) ON DELETE CASCADE,
    original_name TEXT NOT NULL,
    mime_type TEXT NOT NULL,
    size INTEGER NOT NULL CHECK (size >= 0),
    sha256 TEXT NOT NULL,
    storage_key TEXT NOT NULL UNIQUE,
    thumb_key TEXT,
    width INTEGER,
    height INTEGER,
    sort_order INTEGER NOT NULL,
    created_at INTEGER NOT NULL,
    duration_sec REAL
  );
  CREATE INDEX IF NOT EXISTS idx_direct_transfer_files_transfer
    ON direct_transfer_files(transfer_id, sort_order ASC);

  CREATE TABLE IF NOT EXISTS bundles (
    id TEXT PRIMARY KEY,
    title TEXT,
    memo TEXT,
    total_size INTEGER NOT NULL CHECK (total_size >= 0),
    file_count INTEGER NOT NULL CHECK (file_count > 0),
    created_at INTEGER NOT NULL,
    uploaded_by_device_id TEXT REFERENCES devices(id) ON DELETE SET NULL,
    bookmarked INTEGER NOT NULL DEFAULT 0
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
    created_at INTEGER NOT NULL,
    duration_sec REAL
  );
  CREATE INDEX IF NOT EXISTS idx_files_bundle_id ON files(bundle_id, sort_order ASC);

  CREATE TABLE IF NOT EXISTS bundle_tags (
    bundle_id TEXT NOT NULL,
    tag TEXT NOT NULL,
    sort_order INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (bundle_id, tag),
    FOREIGN KEY (bundle_id) REFERENCES bundles(id) ON DELETE CASCADE
  );
  CREATE INDEX IF NOT EXISTS idx_bundle_tags_tag ON bundle_tags(tag);
`;

/** Folds case for every script, and joins the split letters that macOS uses in file names. */
function foldText(text: string): string {
  return text.normalize('NFC').toLowerCase();
}

/** Builds the WHERE clause shared by a page of bundles and its total. */
function buildBundleFilter(filter: BundleFilter): { where: string; params: string[] } {
  const conditions: string[] = [];
  const params: string[] = [];
  if (filter.bookmarkedOnly) conditions.push('b.bookmarked = 1');

  const text = foldText(filter.q?.trim() ?? '');
  if (text.length > 0) {
    const category = filter.category ?? 'all';
    const matches: string[] = [];
    if (category === 'title' || category === 'all') {
      matches.push('text_contains(b.title, ?)');
      params.push(text);
    }
    if (category === 'all') {
      matches.push('text_contains(b.memo, ?)');
      params.push(text);
    }
    if (category === 'file' || category === 'all') {
      matches.push(
        'EXISTS (SELECT 1 FROM files f WHERE f.bundle_id = b.id AND text_contains(f.original_name, ?))',
      );
      params.push(text);
    }
    if (category === 'tag') {
      const cleaned = text
        .split(/\s+/)
        .map((token) => token.replace(/^#+/, ''))
        .filter((token) => token.length > 0);
      // Tags are stored without a leading #. Fall back to literal text when only `#` was typed.
      const terms = cleaned.length > 0 ? cleaned : [text];
      const tagChecks = terms.map((term) => {
        params.push(term);
        return 'EXISTS (SELECT 1 FROM bundle_tags t WHERE t.bundle_id = b.id AND text_contains(t.tag, ?))';
      });
      matches.push(`(${tagChecks.join(' AND ')})`);
    } else if (category === 'all') {
      const tagQuery = text.replace(/^#+\s*/, '');
      matches.push(
        'EXISTS (SELECT 1 FROM bundle_tags t WHERE t.bundle_id = b.id AND text_contains(t.tag, ?))',
      );
      // Tags are stored without a leading #. Fall back to literal text when only `#` was typed.
      params.push(tagQuery.length > 0 ? tagQuery : text);
    }
    conditions.push(`(${matches.join(' OR ')})`);
  }

  return { where: conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '', params };
}

function mapBundle(row: BundleRow): BundleRecord {
  return {
    id: row.id,
    title: row.title,
    memo: row.memo,
    totalSize: row.total_size,
    fileCount: row.file_count,
    createdAt: row.created_at,
    uploadedByDeviceId: row.uploaded_by_device_id,
    bookmarked: row.bookmarked === 1,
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
    durationSec: row.duration_sec,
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
    directReceiveEnabled: Boolean(row.direct_receive_enabled),
    fcmToken: row.fcm_token ?? null,
    fcmTokenUpdatedAt: row.fcm_token_updated_at ?? null,
  };
}

function mapDirectTransfer(row: DirectTransferRow): DirectTransferRecord {
  return {
    id: row.id,
    senderDeviceId: row.sender_device_id,
    senderName: row.sender_name,
    targetDeviceId: row.target_device_id,
    status: row.status,
    totalSize: row.total_size,
    fileCount: row.file_count,
    createdAt: row.created_at,
    expiresAt: row.expires_at,
    completedAt: row.completed_at,
  };
}

function mapDirectTransferFile(row: DirectTransferFileRow): DirectTransferFileRecord {
  return {
    id: row.id,
    transferId: row.transfer_id,
    originalName: row.original_name,
    mimeType: row.mime_type,
    size: row.size,
    sha256: row.sha256,
    storageKey: row.storage_key,
    thumbKey: row.thumb_key,
    width: row.width,
    height: row.height,
    durationSec: row.duration_sec,
    sortOrder: row.sort_order,
    createdAt: row.created_at,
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
      // LIKE only ignores the case of ASCII letters and treats % and _ as wildcards.
      this.db.function('text_contains', { deterministic: true }, (text, folded) =>
        typeof text === 'string' && foldText(text).includes(String(folded)) ? 1 : 0,
      );
      this.db.function('fold_text', { deterministic: true }, (text) => foldText(String(text)));
      this.withTransaction(() => {
        this.db.exec(SCHEMA);
        this.migrateDevicesTableUnsafe();
        this.migrateBundlesTableUnsafe();
        this.migrateFileDurationUnsafe('files');
        this.migrateFileDurationUnsafe('direct_transfer_files');
      });
    } catch (error) {
      this.db.close();
      throw error;
    }
  }

  close(): void {
    if (this.db.isOpen) this.db.close();
  }

  /** Idempotently adds direct transfer columns to pre-existing devices tables. */
  private migrateDevicesTableUnsafe(): void {
    const columns = this.db.prepare('PRAGMA table_info(devices)').all() as unknown as Array<{
      name: string;
    }>;
    const names = new Set(columns.map((c) => c.name));
    if (!names.has('direct_receive_enabled')) {
      this.db.exec('ALTER TABLE devices ADD COLUMN direct_receive_enabled INTEGER NOT NULL DEFAULT 0');
    }
    if (!names.has('fcm_token')) {
      this.db.exec('ALTER TABLE devices ADD COLUMN fcm_token TEXT');
    }
    if (!names.has('fcm_token_updated_at')) {
      this.db.exec('ALTER TABLE devices ADD COLUMN fcm_token_updated_at INTEGER');
    }
  }

  /** Idempotently adds the bookmark column to pre-existing bundles tables. */
  private migrateBundlesTableUnsafe(): void {
    const columns = this.db.prepare('PRAGMA table_info(bundles)').all() as unknown as Array<{
      name: string;
    }>;
    if (!columns.some((column) => column.name === 'bookmarked')) {
      this.db.exec('ALTER TABLE bundles ADD COLUMN bookmarked INTEGER NOT NULL DEFAULT 0');
    }
  }

  /** Idempotently adds the video duration column to pre-existing file tables. */
  private migrateFileDurationUnsafe(table: 'files' | 'direct_transfer_files'): void {
    const columns = this.db.prepare(`PRAGMA table_info(${table})`).all() as unknown as Array<{
      name: string;
    }>;
    if (!columns.some((column) => column.name === 'duration_sec')) {
      this.db.exec(`ALTER TABLE ${table} ADD COLUMN duration_sec REAL`);
    }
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

  createBundleWithFiles(
    bundle: BundleRecord,
    files: FileRecord[],
    tags: readonly string[] = [],
  ): BundleWithFiles {
    return this.withTransaction(() => this.insertBundleUnsafe(bundle, files, tags));
  }

  /** Bookmarked bundles are never evicted, so a new bundle has to fit beside all of them. */
  assertFitsBesideBookmarks(requiredBytes: number, maxStorageBytes: number): void {
    const bookmarkedBytes = this.getBookmarkedStorageBytes();
    if (bookmarkedBytes + requiredBytes > maxStorageBytes) {
      throw new PayloadTooLargeError(
        'BOOKMARK_STORAGE_FULL',
        'Bookmarked bundles fill storage capacity; unbookmark or delete bundles to free space',
        { maxBytes: maxStorageBytes, bookmarkedBytes, requiredBytes },
      );
    }
  }

  /**
   * Atomically verifies device approval (if uploaded by a device), inserts the
   * new bundle + files + tags, and evicts the oldest bundles without a bookmark FIFO if total
   * size exceeds maxStorageBytes. Throws before any change when bookmarks leave too little room.
   */
  commitBundleAndEvictFifo(input: {
    bundle: BundleRecord;
    files: FileRecord[];
    tags: readonly string[];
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

      this.assertFitsBesideBookmarks(input.bundle.totalSize, input.maxStorageBytes);

      const bundle = this.insertBundleUnsafe(input.bundle, input.files, input.tags);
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

  /**
   * Splits the files of a bundle into the ones an edit keeps, in the order of keepFileIds, and
   * the ones it removes. keepFileIds must not repeat an id.
   */
  splitBundleFiles(
    bundleId: string,
    keepFileIds: readonly string[],
  ): { bundle: BundleWithFiles; keptFiles: FileRecord[]; removedFiles: FileRecord[] } {
    const bundle = this.getBundleById(bundleId);
    if (!bundle) throw new NotFoundError('BUNDLE_NOT_FOUND', 'Bundle not found');
    const byId = new Map(bundle.files.map((file) => [file.id, file]));
    const keptFiles = keepFileIds.map((id) => {
      const file = byId.get(id);
      if (!file) {
        throw new BadRequestError('INVALID_KEEP_FILES', 'keepFileIds has a file not in this bundle');
      }
      return file;
    });
    const keep = new Set(keepFileIds);
    return { bundle, keptFiles, removedFiles: bundle.files.filter((file) => !keep.has(file.id)) };
  }

  /** An edited bundle has to fit by itself and beside every other bookmarked bundle. */
  assertBundleEditFits(
    existing: BundleRecord,
    finalTotalSize: number,
    maxStorageBytes: number,
  ): void {
    if (finalTotalSize > maxStorageBytes) {
      throw new PayloadTooLargeError(
        'BUNDLE_EXCEEDS_MAX_STORAGE',
        `Bundle size exceeds the maximum storage capacity of ${maxStorageBytes} bytes`,
        { maxBytes: maxStorageBytes },
      );
    }
    const bookmarkedBytes = this.getBookmarkedStorageBytes();
    const otherBookmarkedBytes = bookmarkedBytes - (existing.bookmarked ? existing.totalSize : 0);
    if (otherBookmarkedBytes + finalTotalSize > maxStorageBytes) {
      throw new PayloadTooLargeError(
        'BOOKMARK_STORAGE_FULL',
        'Bookmarked bundles fill storage capacity; unbookmark or delete bundles to free space',
        { maxBytes: maxStorageBytes, bookmarkedBytes, requiredBytes: finalTotalSize },
      );
    }
  }

  /**
   * Atomically verifies device approval (if edited by a device), rewrites the metadata, tags and
   * files of a bundle, and evicts the oldest other bundles without a bookmark FIFO if total size
   * exceeds maxStorageBytes. The id, creation time, uploader and bookmark stay as they are.
   */
  updateBundleAndEvictFifo(input: {
    bundleId: string;
    title: string | null;
    memo: string | null;
    tags: readonly string[];
    keepFileIds: readonly string[];
    /** Appended after the kept files in this order; their sortOrder is assigned here. */
    newFiles: FileRecord[];
    maxStorageBytes: number;
    requireApprovedDeviceId: string | null;
  }): { bundle: BundleWithFiles; removedFiles: FileRecord[]; evicted: DeletedBundleKeys[] } {
    return this.withTransaction(() => {
      if (input.requireApprovedDeviceId !== null) {
        const device = this.getDeviceById(input.requireApprovedDeviceId);
        if (!device || device.status !== 'APPROVED') {
          throw new ForbiddenError('DEVICE_REVOKED', 'Device is no longer approved');
        }
      }

      const { bundleId, newFiles } = input;
      const { bundle: existing, keptFiles, removedFiles } = this.splitBundleFiles(
        bundleId,
        input.keepFileIds,
      );
      const fileCount = keptFiles.length + newFiles.length;
      if (fileCount === 0) {
        throw new BadRequestError('EMPTY_BUNDLE', 'At least one file is required');
      }
      const totalSize = [...keptFiles, ...newFiles].reduce((sum, file) => sum + file.size, 0);
      this.assertBundleEditFits(existing, totalSize, input.maxStorageBytes);

      this.db
        .prepare(
          'UPDATE bundles SET title = ?, memo = ?, total_size = ?, file_count = ? WHERE id = ?',
        )
        .run(input.title, input.memo, totalSize, fileCount, bundleId);

      this.db.prepare('DELETE FROM bundle_tags WHERE bundle_id = ?').run(bundleId);
      const insertTag = this.db.prepare(
        'INSERT INTO bundle_tags (bundle_id, tag, sort_order) VALUES (?, ?, ?)',
      );
      input.tags.forEach((tag, index) => insertTag.run(bundleId, tag, index));

      const deleteFile = this.db.prepare('DELETE FROM files WHERE id = ?');
      for (const file of removedFiles) deleteFile.run(file.id);
      const moveKeptFile = this.db.prepare('UPDATE files SET sort_order = ? WHERE id = ?');
      keptFiles.forEach((file, index) => moveKeptFile.run(index, file.id));
      const insertFile = this.db.prepare(
        `INSERT INTO files
           (id, bundle_id, original_name, mime_type, size, sha256, storage_key,
            thumb_key, width, height, sort_order, created_at, duration_sec)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      newFiles.forEach((file, index) => {
        insertFile.run(
          file.id,
          bundleId,
          file.originalName,
          file.mimeType,
          file.size,
          file.sha256,
          file.storageKey,
          file.thumbKey,
          file.width,
          file.height,
          keptFiles.length + index,
          file.createdAt,
          file.durationSec ?? null,
        );
      });

      const evicted: DeletedBundleKeys[] = [];
      const currentTotal = this.getTotalStorageBytes();
      if (currentTotal > input.maxStorageBytes) {
        let freed = 0;
        for (const candidate of this.listOldestBundlesExcept(bundleId)) {
          if (currentTotal - freed <= input.maxStorageBytes) break;
          const deleted = this.deleteBundleUnsafe(candidate.id);
          if (deleted) {
            evicted.push(deleted);
            freed += candidate.totalSize;
          }
        }
      }

      return { bundle: this.getBundleById(bundleId)!, removedFiles, evicted };
    });
  }

  /** Must be called inside an open transaction. */
  private insertBundleUnsafe(
    bundle: BundleRecord,
    files: FileRecord[],
    tags: readonly string[],
  ): BundleWithFiles {
    this.db
      .prepare(
        `INSERT INTO bundles
           (id, title, memo, total_size, file_count, created_at, uploaded_by_device_id, bookmarked)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        bundle.id,
        bundle.title,
        bundle.memo,
        bundle.totalSize,
        bundle.fileCount,
        bundle.createdAt,
        bundle.uploadedByDeviceId,
        bundle.bookmarked ? 1 : 0,
      );

    const insertFile = this.db.prepare(
      `INSERT INTO files
         (id, bundle_id, original_name, mime_type, size, sha256, storage_key,
          thumb_key, width, height, sort_order, created_at, duration_sec)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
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
        file.durationSec ?? null,
      );
    }

    const insertTag = this.db.prepare(
      'INSERT INTO bundle_tags (bundle_id, tag, sort_order) VALUES (?, ?, ?)',
    );
    tags.forEach((tag, index) => insertTag.run(bundle.id, tag, index));

    return {
      ...bundle,
      tags: [...tags],
      files: files.map((f) => ({ ...f })).sort((a, b) => a.sortOrder - b.sortOrder),
    };
  }

  listBundles(options: { limit?: number; offset?: number } & BundleFilter = {}): {
    items: BundleWithFiles[];
    total: number;
  } {
    const rawLimit = Math.trunc(options.limit ?? 50);
    const limit = Number.isNaN(rawLimit) ? 50 : Math.min(200, Math.max(1, rawLimit));
    const rawOffset = Math.trunc(options.offset ?? 0);
    const offset = Number.isSafeInteger(rawOffset) ? Math.max(0, rawOffset) : 0;

    const { where, params } = buildBundleFilter(options);

    const rows = this.db
      .prepare(
        `SELECT b.* FROM bundles b
         ${where}
         ORDER BY b.created_at DESC, b.rowid DESC
         LIMIT ? OFFSET ?`,
      )
      .all(...params, limit, offset) as unknown as BundleRow[];

    const items: BundleWithFiles[] = rows.map((row) => ({ ...mapBundle(row), files: [], tags: [] }));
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
      const tagRows = this.db
        .prepare(
          `SELECT bundle_id, tag FROM bundle_tags
           WHERE bundle_id IN (${placeholders})
           ORDER BY sort_order ASC, rowid ASC`,
        )
        .all(...items.map((item) => item.id)) as unknown as Array<{ bundle_id: string; tag: string }>;
      for (const row of tagRows) {
        byId.get(row.bundle_id)?.tags.push(row.tag);
      }
    }

    const count = this.db
      .prepare(`SELECT COUNT(*) AS value FROM bundles b ${where}`)
      .get(...params) as unknown as { value: number };
    return { items, total: count.value };
  }

  getBundleById(id: string): BundleWithFiles | null {
    const row = this.db.prepare('SELECT * FROM bundles WHERE id = ?').get(id) as unknown as
      | BundleRow
      | undefined;
    if (!row) return null;
    const fileRows = this.db
      .prepare('SELECT * FROM files WHERE bundle_id = ? ORDER BY sort_order ASC, rowid ASC')
      .all(id) as unknown as FileRow[];
    const tagRows = this.db
      .prepare('SELECT tag FROM bundle_tags WHERE bundle_id = ? ORDER BY sort_order ASC, rowid ASC')
      .all(id) as unknown as Array<{ tag: string }>;
    return { ...mapBundle(row), files: fileRows.map(mapFile), tags: tagRows.map((t) => t.tag) };
  }

  setBundleBookmark(id: string, bookmarked: boolean): BundleWithFiles | null {
    this.db.prepare('UPDATE bundles SET bookmarked = ? WHERE id = ?').run(bookmarked ? 1 : 0, id);
    return this.getBundleById(id);
  }

  /**
   * Counts the bundles of every tag, the most used first. Spellings that differ only in case count
   * as one tag, shown the way that sorts first.
   */
  listTagCounts(options: { bookmarkedOnly?: boolean } = {}): TagCountDto[] {
    const rows = this.db
      .prepare(
        `SELECT MIN(t.tag) AS tag, COUNT(DISTINCT t.bundle_id) AS count
         FROM bundle_tags t
         JOIN bundles b ON b.id = t.bundle_id
         ${options.bookmarkedOnly ? 'WHERE b.bookmarked = 1' : ''}
         GROUP BY fold_text(t.tag)
         ORDER BY count DESC, fold_text(t.tag) ASC`,
      )
      .all() as unknown as TagCountDto[];
    return rows.map((row) => ({ tag: row.tag, count: row.count }));
  }

  getFileById(id: string): FileRecord | null {
    const row = this.db.prepare('SELECT * FROM files WHERE id = ?').get(id) as unknown as
      | FileRow
      | undefined;
    return row ? mapFile(row) : null;
  }

  /**
   * Stores what was learned about a video after its upload. A null leaves the stored value as it
   * is. Returns false when the file no longer exists.
   */
  updateFileThumbnailMetadata(id: string, metadata: FileThumbnailMetadata): boolean {
    const result = this.db
      .prepare(`UPDATE files SET ${THUMBNAIL_METADATA_ASSIGNMENTS} WHERE id = ?`)
      .run(metadata.thumbKey, metadata.width, metadata.height, metadata.durationSec, id);
    return Number(result.changes) > 0;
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

  getBookmarkedStorageBytes(): number {
    const row = this.db
      .prepare('SELECT COALESCE(SUM(total_size), 0) AS value FROM bundles WHERE bookmarked = 1')
      .get() as unknown as { value: number };
    return row.value;
  }

  getBookmarkedBundleCount(): number {
    const row = this.db
      .prepare('SELECT COUNT(*) AS value FROM bundles WHERE bookmarked = 1')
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

  /** Candidates for automatic deletion. Bookmarked bundles are never among them. */
  listOldestBundlesExcept(excludeBundleId: string): Array<{ id: string; totalSize: number }> {
    const rows = this.db
      .prepare(
        `SELECT id, total_size FROM bundles
         WHERE id <> ? AND bookmarked = 0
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
    maxPendingDevices?: number;
  }): { device: DeviceRecord; alreadyRegistered: boolean } {
    const { maxPendingDevices = DEFAULT_MAX_PENDING_DEVICES, ...newDevice } = input;
    return this.withTransaction(() => {
      const existing = this.getDeviceByFingerprint(input.fingerprint);
      if (existing) return { device: existing, alreadyRegistered: true };

      const pending = this.db
        .prepare(`SELECT COUNT(*) AS value FROM devices WHERE status = 'PENDING'`)
        .get() as unknown as { value: number };
      if (pending.value >= maxPendingDevices) {
        throw new AppError(
          429,
          'PENDING_DEVICES_LIMIT_REACHED',
          'Too many pending devices awaiting approval',
        );
      }

      this.db
        .prepare(
          `INSERT INTO devices
             (id, name, model, public_key_pem, fingerprint, status, created_at)
           VALUES (?, ?, ?, ?, ?, 'PENDING', ?)`,
        )
        .run(input.id, input.name, input.model, input.publicKeyPem, input.fingerprint, input.createdAt);

      return {
        device: {
          ...newDevice,
          status: 'PENDING',
          approvedAt: null,
          revokedAt: null,
          lastUsedAt: null,
          directReceiveEnabled: false,
          fcmToken: null,
          fcmTokenUpdatedAt: null,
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

  updateDeviceProfile(
    id: string,
    patch: {
      name?: string;
      directReceiveEnabled?: boolean;
      fcmToken?: string | null;
    },
    now: number,
  ): DeviceRecord | null {
    const setClauses: string[] = [];
    const params: Array<string | number | null> = [];

    if (patch.name !== undefined) {
      setClauses.push('name = ?');
      params.push(patch.name);
    }
    if (patch.directReceiveEnabled !== undefined) {
      setClauses.push('direct_receive_enabled = ?');
      params.push(patch.directReceiveEnabled ? 1 : 0);
    }
    if (patch.fcmToken !== undefined) {
      setClauses.push('fcm_token = ?', 'fcm_token_updated_at = ?');
      params.push(patch.fcmToken, patch.fcmToken ? now : null);
    }
    if (setClauses.length === 0) {
      const existing = this.getDeviceById(id);
      return existing && existing.status === 'APPROVED' ? existing : null;
    }

    params.push(id);
    const row = this.db
      .prepare(
        `UPDATE devices
         SET ${setClauses.join(', ')}
         WHERE id = ? AND status = 'APPROVED'
         RETURNING *`,
      )
      .get(...params) as unknown as DeviceRow | undefined;
    return row ? mapDevice(row) : null;
  }

  clearDeviceFcmToken(id: string, expectedToken?: string): boolean {
    const result =
      expectedToken !== undefined
        ? this.db
            .prepare(
              `UPDATE devices
               SET fcm_token = NULL, fcm_token_updated_at = NULL
               WHERE id = ? AND fcm_token = ?`,
            )
            .run(id, expectedToken)
        : this.db
            .prepare(
              `UPDATE devices
               SET fcm_token = NULL, fcm_token_updated_at = NULL
               WHERE id = ?`,
            )
            .run(id);
    return Number(result.changes) > 0;
  }

  listApprovedDevices(excludeDeviceId?: string | null): DeviceRecord[] {
    const rows =
      excludeDeviceId
        ? (this.db
            .prepare(
              `SELECT * FROM devices
               WHERE status = 'APPROVED' AND id <> ?
               ORDER BY COALESCE(last_used_at, approved_at, created_at) DESC, rowid DESC`,
            )
            .all(excludeDeviceId) as unknown as DeviceRow[])
        : (this.db
            .prepare(
              `SELECT * FROM devices
               WHERE status = 'APPROVED'
               ORDER BY COALESCE(last_used_at, approved_at, created_at) DESC, rowid DESC`,
            )
            .all() as unknown as DeviceRow[]);
    return rows.map(mapDevice);
  }

  createDirectTransferWithFiles(
    transfer: DirectTransferRecord,
    files: DirectTransferFileRecord[],
    targetDeviceName: string | null,
  ): DirectTransferWithFiles {
    return this.withTransaction(() => {
      this.db
        .prepare(
          `INSERT INTO direct_transfers
             (id, sender_device_id, sender_name, target_device_id, status,
              total_size, file_count, created_at, expires_at, completed_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          transfer.id,
          transfer.senderDeviceId,
          transfer.senderName,
          transfer.targetDeviceId,
          transfer.status,
          transfer.totalSize,
          transfer.fileCount,
          transfer.createdAt,
          transfer.expiresAt,
          transfer.completedAt,
        );

      const insertFile = this.db.prepare(
        `INSERT INTO direct_transfer_files
           (id, transfer_id, original_name, mime_type, size, sha256, storage_key,
            thumb_key, width, height, sort_order, created_at, duration_sec)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const file of files) {
        insertFile.run(
          file.id,
          file.transferId,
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
          file.durationSec ?? null,
        );
      }

      return {
        ...transfer,
        targetDeviceName,
        files: files.map((f) => ({ ...f })).sort((a, b) => a.sortOrder - b.sortOrder),
      };
    });
  }

  getDirectTransferById(id: string): DirectTransferWithFiles | null {
    const row = this.db
      .prepare(
        `SELECT dt.*, d.name AS target_device_name
         FROM direct_transfers dt
         LEFT JOIN devices d ON d.id = dt.target_device_id
         WHERE dt.id = ?`,
      )
      .get(id) as unknown as DirectTransferRow | undefined;
    if (!row) return null;
    const fileRows = this.db
      .prepare(
        `SELECT * FROM direct_transfer_files
         WHERE transfer_id = ?
         ORDER BY sort_order ASC, rowid ASC`,
      )
      .all(id) as unknown as DirectTransferFileRow[];
    return {
      ...mapDirectTransfer(row),
      targetDeviceName: row.target_device_name ?? null,
      files: fileRows.map(mapDirectTransferFile),
    };
  }

  getDirectTransferFile(transferId: string, fileId: string): DirectTransferFileRecord | null {
    const row = this.db
      .prepare(
        `SELECT * FROM direct_transfer_files
         WHERE id = ? AND transfer_id = ?`,
      )
      .get(fileId, transferId) as unknown as DirectTransferFileRow | undefined;
    return row ? mapDirectTransferFile(row) : null;
  }

  /** Same as updateFileThumbnailMetadata; only files of a pending transfer still have content. */
  updateDirectTransferFileThumbnailMetadata(
    transferId: string,
    fileId: string,
    metadata: FileThumbnailMetadata,
  ): boolean {
    const result = this.db
      .prepare(
        `UPDATE direct_transfer_files SET ${THUMBNAIL_METADATA_ASSIGNMENTS}
         WHERE id = ? AND transfer_id = ?
           AND EXISTS (SELECT 1 FROM direct_transfers WHERE id = ? AND status = 'PENDING')`,
      )
      .run(
        metadata.thumbKey,
        metadata.width,
        metadata.height,
        metadata.durationSec,
        fileId,
        transferId,
        transferId,
      );
    return Number(result.changes) > 0;
  }

  listPendingDirectTransfersForDevice(targetDeviceId: string, now: number): DirectTransferWithFiles[] {
    const rows = this.db
      .prepare(
        `SELECT dt.*, d.name AS target_device_name
         FROM direct_transfers dt
         LEFT JOIN devices d ON d.id = dt.target_device_id
         WHERE dt.target_device_id = ? AND dt.status = 'PENDING' AND dt.expires_at > ?
         ORDER BY dt.created_at ASC, dt.rowid ASC`,
      )
      .all(targetDeviceId, now) as unknown as DirectTransferRow[];
    return this.loadDirectTransferFiles(rows);
  }

  /** Same transfers as listPendingDirectTransfersForDevice, but the latest arrival first. */
  listInboxPendingDirectTransfers(targetDeviceId: string, now: number): DirectTransferWithFiles[] {
    const rows = this.db
      .prepare(
        `SELECT dt.*, d.name AS target_device_name
         FROM direct_transfers dt
         LEFT JOIN devices d ON d.id = dt.target_device_id
         WHERE dt.target_device_id = ? AND dt.status = 'PENDING' AND dt.expires_at > ?
         ORDER BY dt.created_at DESC, dt.rowid DESC`,
      )
      .all(targetDeviceId, now) as unknown as DirectTransferRow[];
    return this.loadDirectTransferFiles(rows);
  }

  /** Lists the finished transfers of a device, the latest completion first. */
  listDirectTransferHistory(targetDeviceId: string, limit: number): DirectTransferWithFiles[] {
    const rows = this.db
      .prepare(
        `SELECT dt.*, d.name AS target_device_name
         FROM direct_transfers dt
         LEFT JOIN devices d ON d.id = dt.target_device_id
         WHERE dt.target_device_id = ? AND dt.status <> 'PENDING'
         ORDER BY COALESCE(dt.completed_at, dt.created_at) DESC, dt.created_at DESC, dt.rowid DESC
         LIMIT ?`,
      )
      .all(targetDeviceId, limit) as unknown as DirectTransferRow[];
    return this.loadDirectTransferFiles(rows);
  }

  /** Maps transfer rows in their given order and attaches the files of each one. */
  private loadDirectTransferFiles(rows: DirectTransferRow[]): DirectTransferWithFiles[] {
    const items: DirectTransferWithFiles[] = rows.map((row) => ({
      ...mapDirectTransfer(row),
      targetDeviceName: row.target_device_name ?? null,
      files: [],
    }));
    if (items.length > 0) {
      const byId = new Map(items.map((item) => [item.id, item]));
      const placeholders = items.map(() => '?').join(', ');
      const fileRows = this.db
        .prepare(
          `SELECT * FROM direct_transfer_files
           WHERE transfer_id IN (${placeholders})
           ORDER BY sort_order ASC, rowid ASC`,
        )
        .all(...items.map((item) => item.id)) as unknown as DirectTransferFileRow[];
      for (const row of fileRows) {
        byId.get(row.transfer_id)?.files.push(mapDirectTransferFile(row));
      }
    }
    return items;
  }

  getPendingDirectTransferStorageBytes(): number {
    const row = this.db
      .prepare(`SELECT COALESCE(SUM(total_size), 0) AS value FROM direct_transfers WHERE status = 'PENDING'`)
      .get() as unknown as { value: number };
    return row.value;
  }

  getPendingDirectTransferCount(): number {
    const row = this.db
      .prepare(`SELECT COUNT(*) AS value FROM direct_transfers WHERE status = 'PENDING'`)
      .get() as unknown as { value: number };
    return row.value;
  }

  listAllPendingDirectTransferIds(): Set<string> {
    const rows = this.db
      .prepare(`SELECT id FROM direct_transfers WHERE status = 'PENDING'`)
      .all() as unknown as Array<{ id: string }>;
    return new Set(rows.map((r) => r.id));
  }

  markDirectTransferStatus(
    id: string,
    status: Exclude<DirectTransferStatus, 'PENDING'>,
    completedAt: number,
  ): boolean {
    const result = this.db
      .prepare(
        `UPDATE direct_transfers
         SET status = ?, completed_at = ?
         WHERE id = ? AND status = 'PENDING'`,
      )
      .run(status, completedAt, id);
    return Number(result.changes) > 0;
  }

  expirePendingDirectTransfers(now: number): string[] {
    return this.withTransaction(() => {
      const rows = this.db
        .prepare(
          `SELECT id FROM direct_transfers
           WHERE status = 'PENDING' AND expires_at <= ?`,
        )
        .all(now) as unknown as Array<{ id: string }>;
      if (rows.length === 0) return [];
      this.db
        .prepare(
          `UPDATE direct_transfers
           SET status = 'EXPIRED', completed_at = ?
           WHERE status = 'PENDING' AND expires_at <= ?`,
        )
        .run(now, now);
      return rows.map((r) => r.id);
    });
  }

  expirePendingDirectTransfersForDevice(targetDeviceId: string, now: number): string[] {
    return this.withTransaction(() => {
      const rows = this.db
        .prepare(
          `SELECT id FROM direct_transfers
           WHERE target_device_id = ? AND status = 'PENDING'`,
        )
        .all(targetDeviceId) as unknown as Array<{ id: string }>;
      if (rows.length === 0) return [];
      this.db
        .prepare(
          `UPDATE direct_transfers
           SET status = 'EXPIRED', completed_at = ?
           WHERE target_device_id = ? AND status = 'PENDING'`,
        )
        .run(now, targetDeviceId);
      return rows.map((r) => r.id);
    });
  }

  /**
   * Keeps the latest historyLimit finished transfers of every target device and deletes the older
   * ones with their file rows. Pending transfers are neither counted nor deleted.
   */
  trimDirectTransferHistory(historyLimit: number): number {
    const result = this.db
      .prepare(
        `DELETE FROM direct_transfers
         WHERE status <> 'PENDING' AND id IN (
           SELECT id FROM (
             SELECT id, ROW_NUMBER() OVER (
               PARTITION BY target_device_id
               ORDER BY COALESCE(completed_at, created_at) DESC, created_at DESC, rowid DESC
             ) AS position
             FROM direct_transfers
             WHERE status <> 'PENDING'
           )
           WHERE position > ?
         )`,
      )
      .run(historyLimit);
    return Number(result.changes);
  }

  deleteDevice(id: string): boolean {
    const result = this.db.prepare('DELETE FROM devices WHERE id = ?').run(id);
    return Number(result.changes) > 0;
  }

  touchDeviceLastUsed(id: string, now: number): void {
    this.db.prepare('UPDATE devices SET last_used_at = ? WHERE id = ?').run(now, id);
  }
}
