import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { AppConfig } from '../config.js';
import { BundleDatabase } from '../db/bundleDatabase.js';
import type { ArielDatabase } from '../db/database.js';
import { NotFoundError } from '../errors.js';
import type { StorageRecord } from '../types.js';

export const DEFAULT_STORAGE_ID = 'default';
export const DEFAULT_STORAGE_NAME = '기본';

export interface OpenStorage {
  record: StorageRecord;
  bundles: BundleDatabase;
}

/**
 * The storages with their open databases. Ids of bundles and files are unique across storages, so
 * what is asked for by id is looked up in all of them.
 */
export class StorageRegistry {
  private readonly dir: string;
  private readonly inMemory: boolean;
  /** Oldest first. */
  private readonly storages = new Map<string, OpenStorage>();

  constructor(
    config: AppConfig,
    private readonly db: ArielDatabase,
  ) {
    this.dir = path.join(config.dataDir, 'storages');
    this.inMemory = config.sqlitePath === ':memory:';
    try {
      const records = db.listStorages();
      for (const record of records) this.open(record);
      this.removeStrayDatabases(records);
      this.adoptLegacyBundles(config.maxStorageBytes);
      this.finishMoves();
    } catch (error) {
      this.close();
      throw error;
    }
  }

  close(): void {
    for (const { bundles } of this.storages.values()) bundles.close();
    this.storages.clear();
  }

  private databasePath(id: string): string {
    return this.inMemory ? ':memory:' : path.join(this.dir, `${id}.db`);
  }

  private open(record: StorageRecord): void {
    const file = this.databasePath(record.id);
    // SQLite would create an empty database, and the cleanup of files without a bundle would then
    // delete everything this storage holds.
    if (!this.inMemory && !fs.existsSync(file)) {
      throw new Error(`The database of storage ${record.id} is missing: ${file}`);
    }
    this.storages.set(record.id, { record, bundles: new BundleDatabase(file) });
  }

  /** Makes the first storage, and moves the bundles of earlier versions into it. */
  private adoptLegacyBundles(maxBytes: number): void {
    const legacyPath = this.db.findLegacyBundles();
    if (this.storages.size > 0) {
      if (legacyPath === null) return;
      // An earlier version has run on this data again.
      this.first().bundles.importLegacyBundles(legacyPath);
      this.db.dropLegacyBundles(null);
      return;
    }

    const record: StorageRecord = {
      id: DEFAULT_STORAGE_ID,
      name: DEFAULT_STORAGE_NAME,
      maxBytes,
      createdAt: Date.now(),
    };
    const bundles = new BundleDatabase(this.databasePath(record.id));
    this.storages.set(record.id, { record, bundles });
    if (legacyPath === null) {
      this.db.insertStorage(record);
      return;
    }
    bundles.importLegacyBundles(legacyPath);
    this.db.dropLegacyBundles(record);
  }

  /** A move that was interrupted has its bundle in both storages. The new one keeps it. */
  private finishMoves(): void {
    for (const { bundles } of this.storages.values()) {
      for (const { id, movedFrom } of bundles.listUnfinishedMoves()) {
        this.storages.get(movedFrom)?.bundles.forgetMovedBundle(id);
        bundles.finishMove(id);
      }
    }
  }

  /**
   * Creating or deleting a storage, or the import of earlier bundles, was interrupted. Only what is
   * registered counts, and an import starts over.
   */
  private removeStrayDatabases(records: readonly StorageRecord[]): void {
    if (this.inMemory || !fs.existsSync(this.dir)) return;
    const known = new Set(records.map(({ id }) => id));
    for (const entry of fs.readdirSync(this.dir)) {
      const id = /^(.+)\.db(?:-wal|-shm)?$/.exec(entry)?.[1];
      if (id !== undefined && !known.has(id)) this.removeDatabaseFiles(id);
    }
  }

  private removeDatabaseFiles(id: string): void {
    if (this.inMemory) return;
    for (const suffix of ['', '-wal', '-shm']) {
      fs.rmSync(`${this.databasePath(id)}${suffix}`, { force: true });
    }
  }

  list(): OpenStorage[] {
    return [...this.storages.values()];
  }

  /** The storage of requests that name none, as earlier versions of the apps send them. */
  first(): OpenStorage {
    return this.list()[0]!;
  }

  get(id: string): OpenStorage {
    const storage = this.storages.get(id);
    if (!storage) throw new NotFoundError('STORAGE_NOT_FOUND', 'Storage not found');
    return storage;
  }

  resolve(id: string | undefined): OpenStorage {
    return id === undefined ? this.first() : this.get(id);
  }

  findByBundle(bundleId: string): OpenStorage | null {
    return this.list().find(({ bundles }) => bundles.hasBundle(bundleId)) ?? null;
  }

  /** Throws when no storage has the bundle. */
  getByBundle(bundleId: string): OpenStorage {
    const storage = this.findByBundle(bundleId);
    if (!storage) throw new NotFoundError('BUNDLE_NOT_FOUND', 'Bundle not found');
    return storage;
  }

  findFile(fileId: string) {
    for (const { bundles } of this.storages.values()) {
      const file = bundles.getFileById(fileId);
      if (file) return { file, bundles };
    }
    return null;
  }

  listAllActiveBundleIds(): Set<string> {
    return new Set(this.list().flatMap(({ bundles }) => [...bundles.listAllActiveBundleIds()]));
  }

  create(name: string, maxBytes: number): OpenStorage {
    const record: StorageRecord = { id: randomUUID(), name, maxBytes, createdAt: Date.now() };
    const storage = { record, bundles: new BundleDatabase(this.databasePath(record.id)) };
    try {
      this.db.insertStorage(record);
    } catch (error) {
      storage.bundles.close();
      this.removeDatabaseFiles(record.id);
      throw error;
    }
    this.storages.set(record.id, storage);
    return storage;
  }

  update(id: string, changes: Partial<Pick<StorageRecord, 'name' | 'maxBytes'>>): void {
    const storage = this.get(id);
    const record = { ...storage.record, ...changes };
    this.db.updateStorage(record);
    storage.record = record;
  }

  /** Deletes a storage together with its bundles and returns their ids. */
  remove(id: string): string[] {
    const { bundles } = this.get(id);
    const bundleIds = [...bundles.listAllActiveBundleIds()];
    // Whatever an interruption leaves after this is cleaned up at the next start.
    this.db.deleteStorage(id);
    this.storages.delete(id);
    bundles.close();
    this.removeDatabaseFiles(id);
    return bundleIds;
  }

  forgetDevice(deviceId: string): void {
    for (const { bundles } of this.storages.values()) bundles.forgetDevice(deviceId);
  }
}
