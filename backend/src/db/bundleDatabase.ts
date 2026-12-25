import type { DatabaseSync } from 'node:sqlite';
import { BadRequestError, NotFoundError, PayloadTooLargeError } from '../errors.js';
import type { BundleRecord, BundleWithFiles, FileRecord, TagCountDto } from '../types.js';
import { openSqlite, runDurably, runTransaction } from './sqlite.js';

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

export const THUMBNAIL_METADATA_ASSIGNMENTS = `
  thumb_key = COALESCE(?, thumb_key),
  width = COALESCE(?, width),
  height = COALESCE(?, height),
  duration_sec = COALESCE(?, duration_sec)`;

export type DeletedBundleKeys = {
  bundleId: string;
  storageKeys: string[];
  thumbKeys: string[];
};

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS bundles (
    id TEXT PRIMARY KEY,
    title TEXT,
    memo TEXT,
    total_size INTEGER NOT NULL CHECK (total_size >= 0),
    file_count INTEGER NOT NULL CHECK (file_count > 0),
    created_at INTEGER NOT NULL,
    -- A device of the shared database, so no foreign key is possible.
    uploaded_by_device_id TEXT,
    bookmarked INTEGER NOT NULL DEFAULT 0,
    -- Storage this bundle still has to be deleted from. Set only while a move is under way.
    moved_from TEXT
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

  -- Bundles a device or a browser has already seen on its download screen.
  CREATE TABLE IF NOT EXISTS bundle_views (
    bundle_id TEXT NOT NULL REFERENCES bundles(id) ON DELETE CASCADE,
    viewer_id TEXT NOT NULL,
    PRIMARY KEY (bundle_id, viewer_id)
  ) WITHOUT ROWID;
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

/** What an automatic cleanup deletes. */
export interface EvictionSummary {
  bundleCount: number;
  totalBytes: number;
}

/** Viewer id of an approved device in `bundle_views`. */
export function deviceViewerId(deviceId: string): string {
  return `device:${deviceId}`;
}

/** The bundles of one storage. Every storage has a database file of its own. */
export class BundleDatabase {
  private readonly db: DatabaseSync;

  constructor(sqlitePath: string) {
    this.db = openSqlite(sqlitePath);
    try {
      // LIKE only ignores the case of ASCII letters and treats % and _ as wildcards.
      this.db.function('text_contains', { deterministic: true }, (text, folded) =>
        typeof text === 'string' && foldText(text).includes(String(folded)) ? 1 : 0,
      );
      this.db.function('fold_text', { deterministic: true }, (text) => foldText(String(text)));
      runDurably(this.db, () => this.withTransaction(() => this.db.exec(SCHEMA)));
    } catch (error) {
      this.db.close();
      throw error;
    }
  }

  close(): void {
    if (this.db.isOpen) this.db.close();
  }

  private withTransaction<T>(fn: () => T): T {
    return runTransaction(this.db, fn);
  }

  /**
   * Copies the bundles an earlier version kept in the shared database. Bundles that are here
   * already stay as they are. Throws unless every record has arrived, with the same sizes, and is
   * on disk when it returns.
   */
  importLegacyBundles(sharedDatabasePath: string): void {
    this.db.prepare('ATTACH DATABASE ? AS legacy').run(sharedDatabasePath);
    try {
      runDurably(this.db, () =>
        this.withTransaction(() => {
          this.db.exec(`
            INSERT OR IGNORE INTO main.bundles
              (id, title, memo, total_size, file_count, created_at, uploaded_by_device_id, bookmarked)
            SELECT id, title, memo, total_size, file_count, created_at, uploaded_by_device_id, bookmarked
            FROM legacy.bundles ORDER BY rowid;

            INSERT OR IGNORE INTO main.files
              (id, bundle_id, original_name, mime_type, size, sha256, storage_key,
               thumb_key, width, height, sort_order, created_at, duration_sec)
            SELECT id, bundle_id, original_name, mime_type, size, sha256, storage_key,
                   thumb_key, width, height, sort_order, created_at, duration_sec
            FROM legacy.files ORDER BY rowid;

            INSERT OR IGNORE INTO main.bundle_tags (bundle_id, tag, sort_order)
            SELECT bundle_id, tag, sort_order FROM legacy.bundle_tags ORDER BY rowid;

            INSERT OR IGNORE INTO main.bundle_views (bundle_id, viewer_id)
            SELECT id, 'device:' || uploaded_by_device_id
            FROM legacy.bundles WHERE uploaded_by_device_id IS NOT NULL;
          `);
          this.assertLegacyArrived('bundles', 'total_size', 'm.id = l.id');
          this.assertLegacyArrived('files', 'size', 'm.id = l.id AND m.bundle_id = l.bundle_id');
          this.assertLegacyArrived('bundle_tags', '0', 'm.bundle_id = l.bundle_id AND m.tag = l.tag');
        }),
      );
    } finally {
      this.db.exec('DETACH DATABASE legacy');
    }
    this.db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
  }

  /** Compares the number of legacy records, and the sum of a size, with what is here of them. */
  private assertLegacyArrived(table: string, size: string, sameRecord: string): void {
    const count = (rows: string) =>
      this.db
        .prepare(`SELECT COUNT(*) AS records, COALESCE(SUM(${size}), 0) AS bytes FROM ${rows}`)
        .get() as unknown as { records: number; bytes: number };
    const expected = count(`legacy.${table}`);
    const arrived = count(
      `main.${table} m WHERE EXISTS (SELECT 1 FROM legacy.${table} l WHERE ${sameRecord})`,
    );
    if (arrived.records !== expected.records || arrived.bytes !== expected.bytes) {
      throw new Error(
        `Only ${arrived.records} of ${expected.records} records of ${table} could be moved to their storage`,
      );
    }
  }

  createBundleWithFiles(
    bundle: BundleRecord,
    files: FileRecord[],
    tags: readonly string[] = [],
  ): BundleWithFiles {
    return this.withTransaction(() => this.insertBundleUnsafe(bundle, files, tags));
  }

  /** A bundle has to fit by itself and beside the bookmarked bundles, which are never evicted. */
  assertFits(requiredBytes: number, maxStorageBytes: number, replacedBundleId?: string): void {
    if (requiredBytes > maxStorageBytes) {
      throw new PayloadTooLargeError(
        'BUNDLE_EXCEEDS_MAX_STORAGE',
        `Bundle size exceeds the maximum storage capacity of ${maxStorageBytes} bytes`,
        { maxBytes: maxStorageBytes },
      );
    }
    const bookmarkedBytes = this.getBookmarkedStorageBytes();
    const replaced = replacedBundleId === undefined ? null : this.getBundleSize(replacedBundleId);
    const otherBookmarkedBytes = bookmarkedBytes - (replaced?.bookmarked ? replaced.totalSize : 0);
    if (otherBookmarkedBytes + requiredBytes > maxStorageBytes) {
      throw new PayloadTooLargeError(
        'BOOKMARK_STORAGE_FULL',
        'Bookmarked bundles fill storage capacity; unbookmark or delete bundles to free space',
        { maxBytes: maxStorageBytes, bookmarkedBytes, requiredBytes },
      );
    }
  }

  /**
   * Atomically inserts the new bundle + files + tags, and evicts the oldest bundles without a
   * bookmark FIFO if total size exceeds maxStorageBytes. Throws before any change when bookmarks
   * leave too little room.
   */
  commitBundleAndEvictFifo(input: {
    bundle: BundleRecord;
    files: FileRecord[];
    tags: readonly string[];
    maxStorageBytes: number;
    /** Who uploads the bundle and therefore knows it already. */
    viewerId: string | null;
  }): { bundle: BundleWithFiles; evicted: DeletedBundleKeys[] } {
    return this.withTransaction(() => {
      this.assertFits(input.bundle.totalSize, input.maxStorageBytes);
      const bundle = this.insertBundleUnsafe(input.bundle, input.files, input.tags);
      if (input.viewerId !== null) this.insertViewsUnsafe(bundle.id, [input.viewerId]);
      return { bundle, evicted: this.evictOldestUnsafe(input.maxStorageBytes, bundle.id) };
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

  /**
   * Atomically rewrites the metadata, tags and files of a bundle, and evicts the oldest other
   * bundles without a bookmark FIFO if total size exceeds maxStorageBytes. The id, creation time,
   * uploader and bookmark stay as they are.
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
  }): { bundle: BundleWithFiles; removedFiles: FileRecord[]; evicted: DeletedBundleKeys[] } {
    return this.withTransaction(() => {
      const { bundleId, newFiles } = input;
      const { keptFiles, removedFiles } = this.splitBundleFiles(bundleId, input.keepFileIds);
      const fileCount = keptFiles.length + newFiles.length;
      if (fileCount === 0) {
        throw new BadRequestError('EMPTY_BUNDLE', 'At least one file is required');
      }
      const totalSize = [...keptFiles, ...newFiles].reduce((sum, file) => sum + file.size, 0);
      this.assertFits(totalSize, input.maxStorageBytes, bundleId);

      this.db
        .prepare(
          'UPDATE bundles SET title = ?, memo = ?, total_size = ?, file_count = ? WHERE id = ?',
        )
        .run(input.title, input.memo, totalSize, fileCount, bundleId);

      this.db.prepare('DELETE FROM bundle_tags WHERE bundle_id = ?').run(bundleId);
      this.insertTagsUnsafe(bundleId, input.tags);

      const deleteFile = this.db.prepare('DELETE FROM files WHERE id = ?');
      for (const file of removedFiles) deleteFile.run(file.id);
      const moveKeptFile = this.db.prepare('UPDATE files SET sort_order = ? WHERE id = ?');
      keptFiles.forEach((file, index) => moveKeptFile.run(index, file.id));
      this.insertFilesUnsafe(
        newFiles.map((file, index) => ({
          ...file,
          bundleId,
          sortOrder: keptFiles.length + index,
        })),
      );

      const evicted = this.evictOldestUnsafe(input.maxStorageBytes, bundleId);
      return { bundle: this.getBundleById(bundleId)!, removedFiles, evicted };
    });
  }

  /**
   * First step of a move: stores the bundle here and remembers the storage it still has to leave.
   * The commit is on disk when this returns, so that storage may then forget the bundle.
   */
  receiveMovedBundle(input: {
    bundle: BundleRecord;
    files: FileRecord[];
    tags: readonly string[];
    viewerIds: readonly string[];
    movedFrom: string;
    maxStorageBytes: number;
  }): BundleWithFiles {
    return runDurably(this.db, () =>
      this.withTransaction(() => {
        this.assertFits(input.bundle.totalSize, input.maxStorageBytes);
        const bundle = this.insertBundleUnsafe(input.bundle, input.files, input.tags);
        this.insertViewsUnsafe(bundle.id, input.viewerIds);
        this.db
          .prepare('UPDATE bundles SET moved_from = ? WHERE id = ?')
          .run(input.movedFrom, bundle.id);
        return bundle;
      }),
    );
  }

  /** Second step of a move. Only the records go, as the files belong to the moved bundle. */
  forgetMovedBundle(id: string): void {
    runDurably(this.db, () => this.withTransaction(() => this.deleteBundleUnsafe(id)));
  }

  /** Last step of a move. */
  finishMove(id: string): void {
    this.db.prepare('UPDATE bundles SET moved_from = NULL WHERE id = ?').run(id);
  }

  listUnfinishedMoves(): Array<{ id: string; movedFrom: string }> {
    return this.db
      .prepare('SELECT id, moved_from AS movedFrom FROM bundles WHERE moved_from IS NOT NULL')
      .all() as unknown as Array<{ id: string; movedFrom: string }>;
  }

  /** Deletes the oldest bundles without a bookmark until the rest fits into maxStorageBytes. */
  evictOldest(maxStorageBytes: number, exceptBundleId: string | null): DeletedBundleKeys[] {
    return this.withTransaction(() => this.evictOldestUnsafe(maxStorageBytes, exceptBundleId));
  }

  /**
   * What evictOldest would delete once a bundle of addBytes was stored. A replaced bundle neither
   * counts with its present size nor gets deleted. It may be missing here when it is moved in.
   */
  previewEviction(input: {
    maxStorageBytes: number;
    addBytes: number;
    replacedBundleId?: string;
  }): EvictionSummary {
    const { maxStorageBytes, addBytes, replacedBundleId } = input;
    const replaced = replacedBundleId === undefined ? null : this.getBundleSize(replacedBundleId);
    const total = this.getTotalStorageBytes() - (replaced?.totalSize ?? 0) + addBytes;
    const victims = this.listEvictionVictims(total, maxStorageBytes, replacedBundleId ?? null);
    return {
      bundleCount: victims.length,
      totalBytes: victims.reduce((sum, victim) => sum + victim.totalSize, 0),
    };
  }

  private listEvictionVictims(
    currentTotal: number,
    maxStorageBytes: number,
    exceptBundleId: string | null,
  ): Array<{ id: string; totalSize: number }> {
    if (currentTotal <= maxStorageBytes) return [];
    const victims: Array<{ id: string; totalSize: number }> = [];
    let freed = 0;
    for (const candidate of this.listOldestBundlesExcept(exceptBundleId)) {
      if (currentTotal - freed <= maxStorageBytes) break;
      victims.push(candidate);
      freed += candidate.totalSize;
    }
    return victims;
  }

  /** Must be called inside an open transaction. */
  private evictOldestUnsafe(
    maxStorageBytes: number,
    exceptBundleId: string | null,
  ): DeletedBundleKeys[] {
    return this.listEvictionVictims(
      this.getTotalStorageBytes(),
      maxStorageBytes,
      exceptBundleId,
    ).flatMap(({ id }) => this.deleteBundleUnsafe(id) ?? []);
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
    this.insertFilesUnsafe(files);
    this.insertTagsUnsafe(bundle.id, tags);
    return {
      ...bundle,
      tags: [...tags],
      files: files.map((f) => ({ ...f })).sort((a, b) => a.sortOrder - b.sortOrder),
    };
  }

  /** Must be called inside an open transaction. */
  private insertFilesUnsafe(files: readonly FileRecord[]): void {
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
  }

  /** Must be called inside an open transaction. */
  private insertTagsUnsafe(bundleId: string, tags: readonly string[]): void {
    const insertTag = this.db.prepare(
      'INSERT INTO bundle_tags (bundle_id, tag, sort_order) VALUES (?, ?, ?)',
    );
    tags.forEach((tag, index) => insertTag.run(bundleId, tag, index));
  }

  /** Must be called inside an open transaction. */
  private insertViewsUnsafe(bundleId: string, viewerIds: readonly string[]): void {
    const insertView = this.db.prepare(
      'INSERT OR IGNORE INTO bundle_views (bundle_id, viewer_id) VALUES (?, ?)',
    );
    for (const viewerId of viewerIds) insertView.run(bundleId, viewerId);
  }

  listViewerIds(bundleId: string): string[] {
    const rows = this.db
      .prepare('SELECT viewer_id FROM bundle_views WHERE bundle_id = ?')
      .all(bundleId) as unknown as Array<{ viewer_id: string }>;
    return rows.map((row) => row.viewer_id);
  }

  countUnseen(viewerId: string): number {
    const row = this.db
      .prepare(
        `SELECT COUNT(*) AS value FROM bundles b
         WHERE NOT EXISTS (
           SELECT 1 FROM bundle_views v WHERE v.bundle_id = b.id AND v.viewer_id = ?
         )`,
      )
      .get(viewerId) as unknown as { value: number };
    return row.value;
  }

  markAllSeen(viewerId: string): void {
    this.db
      .prepare(
        'INSERT OR IGNORE INTO bundle_views (bundle_id, viewer_id) SELECT id, ? FROM bundles',
      )
      .run(viewerId);
  }

  /** Bundles outlive the device that uploaded them. */
  forgetDevice(deviceId: string): void {
    this.withTransaction(() => {
      this.db
        .prepare('UPDATE bundles SET uploaded_by_device_id = NULL WHERE uploaded_by_device_id = ?')
        .run(deviceId);
      this.db.prepare('DELETE FROM bundle_views WHERE viewer_id = ?').run(deviceViewerId(deviceId));
    });
  }

  private getBundleSize(id: string): { totalSize: number; bookmarked: boolean } | null {
    const row = this.db
      .prepare('SELECT total_size, bookmarked FROM bundles WHERE id = ?')
      .get(id) as unknown as Pick<BundleRow, 'total_size' | 'bookmarked'> | undefined;
    return row ? { totalSize: row.total_size, bookmarked: row.bookmarked === 1 } : null;
  }

  hasBundle(id: string): boolean {
    return this.getBundleSize(id) !== null;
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
  private listOldestBundlesExcept(
    excludeBundleId: string | null,
  ): Array<{ id: string; totalSize: number }> {
    const rows = this.db
      .prepare(
        `SELECT id, total_size FROM bundles
         WHERE id IS NOT ? AND bookmarked = 0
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

}
