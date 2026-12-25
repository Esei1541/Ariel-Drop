import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import {
  buildCanonicalSigningString,
  parseAndValidateEcdsaP256PublicKey,
  verifyEcdsaSignature,
} from '../src/auth/crypto.js';
import { NonceStore } from '../src/auth/nonceStore.js';
import { loadConfig } from '../src/config.js';
import { ArielDatabase } from '../src/db/database.js';
import {
  buildContentDisposition,
  deduplicateZipNames,
  parseRangeHeader,
  sanitizeFilename,
  sanitizeMimeType,
} from '../src/storage/downloadUtils.js';
import { AsyncMutex } from '../src/storage/mutex.js';
import { StorageRegistry } from '../src/storage/storageRegistry.js';
import { StorageService } from '../src/storage/storageService.js';
import { generateP256KeyPair } from './helpers.js';

const tempDirs: string[] = [];

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await fs.rm(dir, { recursive: true, force: true });
  }
});

describe('downloadUtils', () => {
  it('sanitizes traversal paths, control characters, and lone surrogates', () => {
    expect(sanitizeFilename('../../etc/passwd')).toBe('passwd');
    expect(sanitizeFilename('C:\\Users\\test\\보고서.pdf')).toBe('보고서.pdf');
    expect(sanitizeFilename('bad\r\n\0name.txt')).toBe('badname.txt');
    expect(sanitizeFilename('..')).toBe('file');
    expect(sanitizeFilename('   ')).toBe('file');
    expect(sanitizeFilename('hello\uD800world.txt')).toBe('hello\uFFFDworld.txt');
  });

  it('builds RFC 5987 Content-Disposition with UTF-8 filename* and ASCII fallback', () => {
    const header = buildContentDisposition("한글 보고서 (최종) 'v1'.pdf");
    expect(header).toContain('attachment; filename="');
    expect(header).toContain("filename*=UTF-8''");
    expect(header).toContain(encodeURIComponent('한글'));
    expect(header).not.toContain('\r');
    expect(header).not.toContain('\n');
    expect(header).toContain('%28');
    expect(header).toContain('%29');
    expect(header).toContain('%27');
  });

  it('parses HTTP Range headers and rejects unsatisfiable ranges', () => {
    expect(parseRangeHeader('bytes=0-9', 100)).toEqual({ start: 0, end: 9 });
    expect(parseRangeHeader('BYTES=0-9', 100)).toEqual({ start: 0, end: 9 });
    expect(parseRangeHeader('Bytes=90-200', 100)).toEqual({ start: 90, end: 99 });
    expect(parseRangeHeader('bytes=50-', 100)).toEqual({ start: 50, end: 99 });
    expect(parseRangeHeader('bytes=-10', 100)).toEqual({ start: 90, end: 99 });
    expect(parseRangeHeader('bytes=-500', 100)).toEqual({ start: 0, end: 99 });

    expect(parseRangeHeader('bytes=100-110', 100)).toBe('unsatisfiable');
    expect(parseRangeHeader('bytes=20-10', 100)).toBe('unsatisfiable');
    expect(parseRangeHeader('bytes=0-0', 0)).toBe('unsatisfiable');
    expect(parseRangeHeader('bytes=-0', 100)).toBe('unsatisfiable');
    expect(parseRangeHeader('bytes=1e2-200', 300)).toBe('unsatisfiable');
    expect(parseRangeHeader('bytes=abc-def', 100)).toBe('unsatisfiable');

    expect(parseRangeHeader('bytes=0-1,2-3', 100)).toBe('ignore');
    expect(parseRangeHeader('items=0-5', 100)).toBe('ignore');
  });

  it('normalizes valid and malformed MIME types safely', () => {
    expect(sanitizeMimeType('Image/PNG; charset=binary')).toBe('image/png');
    expect(sanitizeMimeType('application/vnd.ms-excel')).toBe('application/vnd.ms-excel');
    expect(sanitizeMimeType('text/plain\r\nX-Injected: 1')).toBe('application/octet-stream');
    expect(sanitizeMimeType('한글/타입')).toBe('application/octet-stream');
    expect(sanitizeMimeType('')).toBe('application/octet-stream');
    expect(sanitizeMimeType(undefined)).toBe('application/octet-stream');
  });

  it('deduplicates ZIP entry names case-insensitively without collisions', () => {
    expect(
      deduplicateZipNames([
        'photo.jpg',
        'photo.jpg',
        'photo (1).jpg',
        'PHOTO.JPG',
        '.gitignore',
        '.gitignore',
        'README',
        'README',
      ]),
    ).toEqual([
      'photo.jpg',
      'photo (1).jpg',
      'photo (1) (1).jpg',
      'PHOTO (2).JPG',
      '.gitignore',
      '.gitignore (1)',
      'README',
      'README (1)',
    ]);
  });
});

describe('auth crypto and NonceStore', () => {
  it('accepts P-256 PEM and raw Base64 DER with identical normalized fingerprint', () => {
    const kp = generateP256KeyPair();
    const fromPem = parseAndValidateEcdsaP256PublicKey(kp.publicKeyPem);
    const fromDer = parseAndValidateEcdsaP256PublicKey(kp.publicKeyDerBase64);
    expect(fromPem.fingerprint).toBe(fromDer.fingerprint);
    expect(fromPem.publicKeyPem).toBe(fromDer.publicKeyPem);
    expect(fromPem.fingerprint).toMatch(/^[0-9a-f]{64}$/);
  });

  it('rejects non-P-256 public keys (P-384, RSA, Ed25519, invalid)', () => {
    const p384 = crypto.generateKeyPairSync('ec', { namedCurve: 'secp384r1' });
    const ed25519 = crypto.generateKeyPairSync('ed25519');
    const rsa = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });

    expect(() =>
      parseAndValidateEcdsaP256PublicKey(p384.publicKey.export({ type: 'spki', format: 'pem' }).toString()),
    ).toThrow(/P-256/);
    expect(() =>
      parseAndValidateEcdsaP256PublicKey(
        ed25519.publicKey.export({ type: 'spki', format: 'pem' }).toString(),
      ),
    ).toThrow(/P-256/);
    expect(() =>
      parseAndValidateEcdsaP256PublicKey(rsa.publicKey.export({ type: 'spki', format: 'pem' }).toString()),
    ).toThrow(/P-256/);
    expect(() => parseAndValidateEcdsaP256PublicKey('not-a-valid-key!')).toThrow();
  });

  it('verifies ECDSA DER signatures and rejects tampered payloads', () => {
    const kp = generateP256KeyPair();
    const canonical = buildCanonicalSigningString({
      method: 'POST',
      url: '/api/v1/bundles',
      timestamp: '1700000000',
      nonce: 'nonce-12345678',
      bodySha256: 'UNSIGNED-PAYLOAD',
    });
    const sig = crypto
      .sign('sha256', Buffer.from(canonical, 'utf8'), { key: kp.privateKey, dsaEncoding: 'der' })
      .toString('base64');

    expect(verifyEcdsaSignature(kp.publicKeyPem, canonical, sig)).toBe(true);
    expect(verifyEcdsaSignature(kp.publicKeyPem, `${canonical}x`, sig)).toBe(false);
    expect(verifyEcdsaSignature(kp.publicKeyPem, canonical, 'invalid-base64!!!')).toBe(false);
  });

  it('enforces NonceStore replay protection, TTL expiration, and fail-closed capacity cap', () => {
    let now = 1_000_000;
    const store = new NonceStore({ ttlSec: 60, maxEntries: 3, nowProvider: () => now });

    expect(store.consume('dev-1', 'n1')).toBe('accepted');
    expect(store.consume('dev-1', 'n1')).toBe('reused');
    expect(store.consume('dev-2', 'n1')).toBe('accepted');

    now += 61_000;
    expect(store.consume('dev-1', 'n1')).toBe('accepted');
    expect(store.consume('dev-1', 'n2')).toBe('accepted');
    expect(store.consume('dev-1', 'n3')).toBe('accepted');
    // Capacity is full with 3 live nonces: must fail closed without evicting n1/n2/n3!
    expect(store.consume('dev-1', 'n4')).toBe('capacity_exceeded');
    expect(store.consume('dev-1', 'n1')).toBe('reused');
    expect(store.size()).toBe(3);

    // After TTL passes, expired entries are pruned and new nonces succeed.
    now += 61_000;
    expect(store.consume('dev-1', 'n4')).toBe('accepted');
  });
});

describe('AsyncMutex', () => {
  it('serializes critical sections and recovers from rejected tasks', async () => {
    const mutex = new AsyncMutex();
    const events: string[] = [];

    const p1 = mutex.runExclusive(async () => {
      events.push('start-1');
      await new Promise((r) => setTimeout(r, 20));
      events.push('end-1');
      return 1;
    });
    const p2 = mutex
      .runExclusive(async () => {
        events.push('start-2');
        throw new Error('boom');
      })
      .catch((err: Error) => err.message);
    const p3 = mutex.runExclusive(async () => {
      events.push('start-3');
      events.push('end-3');
      return 3;
    });

    expect(await Promise.all([p1, p2, p3])).toEqual([1, 'boom', 3]);
    expect(events).toEqual(['start-1', 'end-1', 'start-2', 'start-3', 'end-3']);
  });
});

describe('ArielDatabase WAL/FK and StorageService orphan cleanup', () => {
  it('enables SQLite WAL mode and foreign_keys pragma and cleans up orphan dirs on startup', async () => {
    const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'arieldrop-unit-'));
    tempDirs.push(tempDir);
    const dataDir = path.join(tempDir, 'data');
    const sqlitePath = path.join(dataDir, 'arieldrop.db');

    const config = loadConfig({ DATA_DIR: dataDir, LOG_LEVEL: 'silent' }, tempDir);
    const db = new ArielDatabase(sqlitePath);
    const storages = new StorageRegistry(config, db);
    const { bundles } = storages.first();
    for (const file of [sqlitePath, path.join(dataDir, 'storages', 'default.db')]) {
      const rawCheck = new DatabaseSync(file);
      const journalMode = rawCheck.prepare('PRAGMA journal_mode;').get() as { journal_mode: string };
      expect(journalMode.journal_mode.toLowerCase()).toBe('wal');
      rawCheck.close();
    }

    // Bundles forget a deleted device, and foreign_keys = ON cascades from bundles to files.
    const kp = generateP256KeyPair();
    const { publicKeyPem, fingerprint } = parseAndValidateEcdsaP256PublicKey(kp.publicKeyPem);
    const { device } = db.registerDevice({
      id: 'fk-dev-1',
      name: 'FK Test Device',
      model: null,
      publicKeyPem,
      fingerprint,
      createdAt: Date.now(),
    });
    bundles.createBundleWithFiles(
      {
        id: 'fk-bundle-1',
        title: 'fk',
        memo: null,
        totalSize: 1,
        fileCount: 1,
        createdAt: Date.now(),
        uploadedByDeviceId: device.id,
        bookmarked: false,
      },
      [
        {
          id: 'fk-file-1',
          bundleId: 'fk-bundle-1',
          originalName: 'fk.txt',
          mimeType: 'text/plain',
          size: 1,
          sha256: 'def',
          storageKey: 'fk-bundle-1/fk-file-1',
          thumbKey: null,
          width: null,
          height: null,
          sortOrder: 0,
          createdAt: Date.now(),
        },
      ],
    );
    expect(db.deleteDevice(device.id)).toBe(true);
    storages.forgetDevice(device.id);
    expect(bundles.getBundleById('fk-bundle-1')?.uploadedByDeviceId).toBeNull();
    expect(bundles.deleteBundleById('fk-bundle-1')).not.toBeNull();
    expect(bundles.getFileById('fk-file-1')).toBeNull();

    const storage = new StorageService(config, db, storages);
    await storage.ensureDirectories();

    // Seed an active bundle in DB + disk, plus orphan staging/files/thumbs entries.
    const activeId = 'active-bundle-1';
    bundles.createBundleWithFiles(
      {
        id: activeId,
        title: 'active',
        memo: null,
        totalSize: 3,
        fileCount: 1,
        createdAt: Date.now(),
        uploadedByDeviceId: null,
        bookmarked: false,
      },
      [
        {
          id: 'file-1',
          bundleId: activeId,
          originalName: 'a.txt',
          mimeType: 'text/plain',
          size: 3,
          sha256: 'abc',
          storageKey: `${activeId}/file-1`,
          thumbKey: null,
          width: null,
          height: null,
          sortOrder: 0,
          createdAt: Date.now(),
        },
      ],
    );
    await fs.mkdir(path.join(dataDir, 'files', activeId), { recursive: true });
    await fs.writeFile(path.join(dataDir, 'files', activeId, 'file-1'), 'abc');

    await fs.mkdir(path.join(dataDir, 'staging', 'crashed-upload'), { recursive: true });
    await fs.writeFile(path.join(dataDir, 'staging', 'crashed-upload', 'partial'), '123');
    await fs.mkdir(path.join(dataDir, 'files', 'orphan-bundle'), { recursive: true });
    await fs.mkdir(path.join(dataDir, 'thumbs', 'orphan-thumb'), { recursive: true });

    const report = await storage.cleanupOrphansOnStartup();
    expect(report).toEqual({
      removedStagingEntries: 1,
      removedOrphanFileDirs: 1,
      removedOrphanThumbDirs: 1,
    });

    // Active bundle file remains untouched.
    expect(await fs.readFile(path.join(dataDir, 'files', activeId, 'file-1'), 'utf8')).toBe('abc');
    expect(await fs.readdir(path.join(dataDir, 'staging'))).toEqual([]);

    storages.close();
    db.close();
  });
});
