import type { DatabaseSync } from 'node:sqlite';
import { DEFAULT_MAX_PENDING_DEVICES } from '../config.js';
import { AppError } from '../errors.js';
import type {
  DeviceRecord,
  DeviceStatus,
  DirectTransferFileRecord,
  DirectTransferRecord,
  DirectTransferStatus,
  DirectTransferWithFiles,
  ShareRecord,
  StorageRecord,
} from '../types.js';
import { type FileThumbnailMetadata, THUMBNAIL_METADATA_ASSIGNMENTS } from './bundleDatabase.js';
import { addColumnIfMissing, hasTable, openSqlite, runDurably, runTransaction } from './sqlite.js';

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

interface StorageRow {
  id: string;
  name: string;
  max_bytes: number;
  created_at: number;
}

interface ShareRow {
  id: string;
  code: string;
  bundle_id: string;
  created_at: number;
  expires_at: number;
  max_downloads: number | null;
  used_downloads: number;
  password_hash: string | null;
  password_salt: string | null;
}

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

  -- Bundles are in the databases of their storages, so nothing here can refer to them.
  CREATE TABLE IF NOT EXISTS shares (
    id TEXT PRIMARY KEY,
    code TEXT NOT NULL UNIQUE,
    bundle_id TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    max_downloads INTEGER CHECK (max_downloads > 0),
    used_downloads INTEGER NOT NULL DEFAULT 0,
    password_hash TEXT,
    password_salt TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_shares_bundle ON shares(bundle_id);

  CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );

  -- The bundles of a storage are in a database file of their own.
  CREATE TABLE IF NOT EXISTS storages (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    max_bytes INTEGER NOT NULL CHECK (max_bytes > 0),
    created_at INTEGER NOT NULL
  );
`;

/** Missing when the bundles come from a version without tags. */
const LEGACY_BUNDLE_TAGS = `
  CREATE TABLE IF NOT EXISTS bundle_tags (
    bundle_id TEXT NOT NULL,
    tag TEXT NOT NULL,
    sort_order INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (bundle_id, tag),
    FOREIGN KEY (bundle_id) REFERENCES bundles(id) ON DELETE CASCADE
  );
`;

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

function mapShare(row: ShareRow): ShareRecord {
  return {
    id: row.id,
    code: row.code,
    bundleId: row.bundle_id,
    createdAt: row.created_at,
    expiresAt: row.expires_at,
    maxDownloads: row.max_downloads,
    usedDownloads: row.used_downloads,
    passwordHash: row.password_hash,
    passwordSalt: row.password_salt,
  };
}

/** Devices, direct transfers, share links and the list of storages, which all storages share. */
export class ArielDatabase {
  private readonly db: DatabaseSync;

  constructor(private readonly sqlitePath: string) {
    this.db = openSqlite(sqlitePath);
    try {
      this.withTransaction(() => {
        this.db.exec(SCHEMA);
        addColumnIfMissing(
          this.db,
          'devices',
          'direct_receive_enabled',
          'INTEGER NOT NULL DEFAULT 0',
        );
        addColumnIfMissing(this.db, 'devices', 'fcm_token', 'TEXT');
        addColumnIfMissing(this.db, 'devices', 'fcm_token_updated_at', 'INTEGER');
        addColumnIfMissing(this.db, 'direct_transfer_files', 'duration_sec', 'REAL');
      });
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
   * Earlier versions kept all bundles in this database. Returns its path for
   * BundleDatabase.importLegacyBundles while they are still here, otherwise null.
   */
  findLegacyBundles(): string | null {
    if (!hasTable(this.db, 'bundles')) return null;
    this.withTransaction(() => {
      this.db.exec(LEGACY_BUNDLE_TAGS);
      addColumnIfMissing(this.db, 'bundles', 'bookmarked', 'INTEGER NOT NULL DEFAULT 0');
      addColumnIfMissing(this.db, 'files', 'duration_sec', 'REAL');
    });
    return this.sqlitePath;
  }

  /**
   * Drops the tables of the bundles once these are safe in the database of their storage, which
   * is registered in the same transaction when it is new.
   */
  dropLegacyBundles(newStorage: StorageRecord | null): void {
    runDurably(this.db, () =>
      this.withTransaction(() => {
        if (newStorage !== null) this.insertStorage(newStorage);
        this.db.exec(`
          DROP TABLE IF EXISTS bundle_tags;
          DROP TABLE IF EXISTS files;
          DROP TABLE IF EXISTS bundles;
        `);
      }),
    );
  }

  /** Oldest first. */
  listStorages(): StorageRecord[] {
    const rows = this.db
      .prepare('SELECT * FROM storages ORDER BY created_at ASC, rowid ASC')
      .all() as unknown as StorageRow[];
    return rows.map((row) => ({
      id: row.id,
      name: row.name,
      maxBytes: row.max_bytes,
      createdAt: row.created_at,
    }));
  }

  insertStorage(storage: StorageRecord): void {
    this.db
      .prepare('INSERT INTO storages (id, name, max_bytes, created_at) VALUES (?, ?, ?, ?)')
      .run(storage.id, storage.name, storage.maxBytes, storage.createdAt);
  }

  updateStorage(storage: StorageRecord): void {
    this.db
      .prepare('UPDATE storages SET name = ?, max_bytes = ? WHERE id = ?')
      .run(storage.name, storage.maxBytes, storage.id);
  }

  /** On disk when it returns, so that the database of the storage may be deleted. */
  deleteStorage(id: string): void {
    runDurably(this.db, () => this.db.prepare('DELETE FROM storages WHERE id = ?').run(id));
  }

  getSetting(key: string): string | null {
    const row = this.db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as unknown as
      | { value: string }
      | undefined;
    return row?.value ?? null;
  }

  setSetting(key: string, value: string): void {
    this.db
      .prepare(
        `INSERT INTO settings (key, value) VALUES (?, ?)
         ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
      )
      .run(key, value);
  }

  insertShare(share: ShareRecord): void {
    this.db
      .prepare(
        `INSERT INTO shares
           (id, code, bundle_id, created_at, expires_at, max_downloads, used_downloads,
            password_hash, password_salt)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        share.id,
        share.code,
        share.bundleId,
        share.createdAt,
        share.expiresAt,
        share.maxDownloads,
        share.usedDownloads,
        share.passwordHash,
        share.passwordSalt,
      );
  }

  updateShare(share: ShareRecord): void {
    this.db
      .prepare(
        `UPDATE shares
         SET expires_at = ?, max_downloads = ?, used_downloads = ?, password_hash = ?, password_salt = ?
         WHERE id = ?`,
      )
      .run(
        share.expiresAt,
        share.maxDownloads,
        share.usedDownloads,
        share.passwordHash,
        share.passwordSalt,
        share.id,
      );
  }

  /** Links that expire after the given time, newest first. */
  listShares(expiresAfter: number): ShareRecord[] {
    const rows = this.db
      .prepare('SELECT * FROM shares WHERE expires_at > ? ORDER BY created_at DESC, rowid DESC')
      .all(expiresAfter) as unknown as ShareRow[];
    return rows.map(mapShare);
  }

  listShareIdsOfBundle(bundleId: string): string[] {
    const rows = this.db
      .prepare('SELECT id FROM shares WHERE bundle_id = ?')
      .all(bundleId) as unknown as Array<{ id: string }>;
    return rows.map(({ id }) => id);
  }

  getShareById(id: string): ShareRecord | null {
    const row = this.db.prepare('SELECT * FROM shares WHERE id = ?').get(id) as unknown as
      | ShareRow
      | undefined;
    return row ? mapShare(row) : null;
  }

  getShareByCode(code: string): ShareRecord | null {
    const row = this.db.prepare('SELECT * FROM shares WHERE code = ?').get(code) as unknown as
      | ShareRow
      | undefined;
    return row ? mapShare(row) : null;
  }

  /** Counts a download unless the link has expired or is used up, in which case it returns null. */
  countShareDownload(code: string, now: number): ShareRecord | null {
    const row = this.db
      .prepare(
        `UPDATE shares
         SET used_downloads = used_downloads + 1
         WHERE code = ? AND expires_at > ?
           AND (max_downloads IS NULL OR used_downloads < max_downloads)
         RETURNING *`,
      )
      .get(code, now) as unknown as ShareRow | undefined;
    return row ? mapShare(row) : null;
  }

  deleteShare(id: string): void {
    this.db.prepare('DELETE FROM shares WHERE id = ?').run(id);
  }

  deleteExpiredShares(now: number): void {
    this.db.prepare('DELETE FROM shares WHERE expires_at <= ?').run(now);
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
