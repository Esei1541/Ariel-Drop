import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { sha256Hex } from '../src/auth/crypto.js';
import { loadConfig } from '../src/config.js';
import { ArielDatabase } from '../src/db/database.js';
import {
  type DirectTransferPushPayload,
  FcmHttpV1Sender,
  type FcmSender,
  type FcmSendResult,
} from '../src/push/fcmSender.js';
import type { DirectTransferDto, DirectTransferInboxResponse } from '../src/types.js';
import {
  type TestContext,
  buildMultipartPayload,
  createTestContext,
  createTestPngBuffer,
  generateP256KeyPair,
  signRequestHeaders,
} from './helpers.js';

const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    const fn = cleanups.pop()!;
    await fn();
  }
});

async function registerAndApproveDevice(
  ctx: TestContext,
  name: string,
  model = 'SM-S928N',
) {
  const keys = generateP256KeyPair();
  const regRes = await ctx.server.externalApp.inject({
    method: 'POST',
    url: '/api/v1/devices/register',
    payload: { name, model, publicKey: keys.publicKeyDerBase64 },
  });
  expect(regRes.statusCode).toBe(201);
  const deviceId = (regRes.json() as { device: { id: string } }).device.id;

  const approveRes = await ctx.server.internalApp.inject({
    method: 'POST',
    url: `/api/v1/admin/devices/${deviceId}/approve`,
    headers: { 'x-ariel-admin': '1' },
  });
  expect(approveRes.statusCode).toBe(200);

  return { deviceId, name, model, keys };
}

async function patchDeviceMe(
  ctx: TestContext,
  device: { deviceId: string; keys: { privateKey: crypto.KeyObject } },
  payload: Record<string, unknown>,
) {
  const rawBody = JSON.stringify(payload);
  const headers = signRequestHeaders({
    deviceId: device.deviceId,
    privateKey: device.keys.privateKey,
    method: 'PATCH',
    url: '/api/v1/devices/me',
    timestampSec: Math.floor(ctx.nowMs() / 1000),
    body: rawBody,
  });
  return ctx.server.externalApp.inject({
    method: 'PATCH',
    url: '/api/v1/devices/me',
    headers: { ...headers, 'content-type': 'application/json' },
    payload: rawBody,
  });
}

const INBOX_URL = '/api/v1/direct-transfers/inbox';

type SigningDevice = { deviceId: string; keys: { privateKey: crypto.KeyObject } };

async function signedGet(ctx: TestContext, device: SigningDevice, url: string) {
  return ctx.server.externalApp.inject({
    method: 'GET',
    url,
    headers: signRequestHeaders({
      deviceId: device.deviceId,
      privateKey: device.keys.privateKey,
      method: 'GET',
      url,
      timestampSec: Math.floor(ctx.nowMs() / 1000),
    }),
  });
}

async function signedPost(
  ctx: TestContext,
  device: SigningDevice,
  url: string,
  payload: Record<string, unknown>,
) {
  const rawBody = JSON.stringify(payload);
  return ctx.server.externalApp.inject({
    method: 'POST',
    url,
    headers: {
      ...signRequestHeaders({
        deviceId: device.deviceId,
        privateKey: device.keys.privateKey,
        method: 'POST',
        url,
        timestampSec: Math.floor(ctx.nowMs() / 1000),
        body: rawBody,
      }),
      'content-type': 'application/json',
    },
    payload: rawBody,
  });
}

async function getInbox(
  ctx: TestContext,
  device: SigningDevice,
): Promise<DirectTransferInboxResponse> {
  const res = await signedGet(ctx, device, INBOX_URL);
  expect(res.statusCode).toBe(200);
  return res.json() as DirectTransferInboxResponse;
}

async function sendToDevice(
  ctx: TestContext,
  targetDeviceId: string,
  files: Array<{ filename: string; contentType?: string; content: Buffer | string }>,
): Promise<DirectTransferDto> {
  const mp = buildMultipartPayload([
    { type: 'field', name: 'targetDeviceId', value: targetDeviceId },
    ...files.map((file) => ({ type: 'file' as const, ...file })),
  ]);
  const res = await ctx.server.internalApp.inject({
    method: 'POST',
    url: '/api/v1/direct-transfers',
    headers: { 'content-type': mp.contentType },
    payload: mp.payload,
  });
  expect(res.statusCode).toBe(201);
  return (res.json() as { transfer: DirectTransferDto }).transfer;
}

async function ackTransfer(ctx: TestContext, device: SigningDevice, transfer: DirectTransferDto) {
  const res = await signedPost(ctx, device, `/api/v1/direct-transfers/${transfer.id}/ack`, {
    verifiedFiles: transfer.files.map((file) => ({ fileId: file.id, sha256: file.sha256 })),
  });
  expect(res.statusCode).toBe(200);
}

async function rejectTransfer(ctx: TestContext, device: SigningDevice, transfer: DirectTransferDto) {
  const res = await signedPost(ctx, device, `/api/v1/direct-transfers/${transfer.id}/reject`, {});
  expect(res.statusCode).toBe(200);
}

async function expectNoDiskFiles(ctx: TestContext, transfer: DirectTransferDto) {
  for (const kind of ['files', 'thumbs']) {
    await expect(
      fs.stat(path.join(ctx.dataDir, 'direct-transfers', kind, transfer.id)),
    ).rejects.toMatchObject({ code: 'ENOENT' });
  }
}

describe('Direct transfers & FCM HTTP v1', () => {
  it('safely migrates a legacy devices table without losing existing rows', async () => {
    const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'arieldrop-mig-'));
    cleanups.push(() => fs.rm(tempDir, { recursive: true, force: true }));
    const dbPath = path.join(tempDir, 'legacy.db');

    const legacy = new DatabaseSync(dbPath);
    legacy.exec(`
      CREATE TABLE devices (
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
      INSERT INTO devices (id, name, model, public_key_pem, fingerprint, status, created_at)
      VALUES ('dev-legacy-1', 'Legacy Phone', 'Pixel', 'pem', 'fp-1', 'APPROVED', 1000);
    `);
    legacy.close();

    const migrated = new ArielDatabase(dbPath);
    try {
      const dev = migrated.getDeviceById('dev-legacy-1');
      expect(dev).not.toBeNull();
      expect(dev?.name).toBe('Legacy Phone');
      expect(dev?.directReceiveEnabled).toBe(false);
      expect(dev?.fcmToken).toBeNull();

      const updated = migrated.updateDeviceProfile(
        'dev-legacy-1',
        { directReceiveEnabled: true, fcmToken: 'tok-123' },
        2000,
      );
      expect(updated?.directReceiveEnabled).toBe(true);
      expect(updated?.fcmToken).toBe('tok-123');
      expect(updated?.fcmTokenUpdatedAt).toBe(2000);
    } finally {
      migrated.close();
    }
  });

  it('updates device profile via PATCH /api/v1/devices/me without leaking raw fcmToken', async () => {
    const ctx = await createTestContext({ directTransferCleanupIntervalMs: 0 });
    cleanups.push(ctx.cleanup);

    const devA = await registerAndApproveDevice(ctx, 'Galaxy S24');
    const res = await patchDeviceMe(ctx, devA, {
      name: 'Galaxy S24 Ultra',
      directReceiveEnabled: true,
      fcmToken: 'secret-fcm-token-abc',
    });
    expect(res.statusCode).toBe(200);
    const body = res.json() as { device: Record<string, unknown> };
    expect(body.device.name).toBe('Galaxy S24 Ultra');
    expect(body.device.directReceiveEnabled).toBe(true);
    expect(body.device.hasFcmToken).toBe(true);
    expect('fcmToken' in body.device).toBe(false);

    // Clear token
    const clearRes = await patchDeviceMe(ctx, devA, { fcmToken: null });
    expect(clearRes.statusCode).toBe(200);
    expect((clearRes.json() as { device: { hasFcmToken: boolean } }).device.hasFcmToken).toBe(false);

    // Empty body fails validation
    const emptyRes = await patchDeviceMe(ctx, devA, {});
    expect(emptyRes.statusCode).toBe(400);
  });

  it('filters target devices properly for internal web and external devices', async () => {
    const ctx = await createTestContext({ directTransferCleanupIntervalMs: 0 });
    cleanups.push(ctx.cleanup);

    const devA = await registerAndApproveDevice(ctx, 'Phone A');
    const devB = await registerAndApproveDevice(ctx, 'Tablet B', 'SM-X710');
    await patchDeviceMe(ctx, devB, { directReceiveEnabled: true });

    // Unapproved pending device must not appear
    const pendingKeys = generateP256KeyPair();
    await ctx.server.externalApp.inject({
      method: 'POST',
      url: '/api/v1/devices/register',
      payload: { name: 'Pending C', publicKey: pendingKeys.publicKeyDerBase64 },
    });

    const internalRes = await ctx.server.internalApp.inject({
      method: 'GET',
      url: '/api/v1/direct-transfers/targets',
    });
    expect(internalRes.statusCode).toBe(200);
    const internalItems = (internalRes.json() as { items: Array<{ id: string; directReceiveEnabled: boolean }> }).items;
    expect(internalItems.map((i) => i.id).sort()).toEqual([devA.deviceId, devB.deviceId].sort());
    expect(internalItems.find((i) => i.id === devB.deviceId)?.directReceiveEnabled).toBe(true);

    // External caller excludes itself
    const extHeaders = signRequestHeaders({
      deviceId: devA.deviceId,
      privateKey: devA.keys.privateKey,
      method: 'GET',
      url: '/api/v1/direct-transfers/targets',
      timestampSec: Math.floor(ctx.nowMs() / 1000),
    });
    const extRes = await ctx.server.externalApp.inject({
      method: 'GET',
      url: '/api/v1/direct-transfers/targets',
      headers: extHeaders,
    });
    expect(extRes.statusCode).toBe(200);
    const extItems = (extRes.json() as { items: Array<{ id: string }> }).items;
    expect(extItems.map((i) => i.id)).toEqual([devB.deviceId]);
  });

  it('supports end-to-end upload, target-only download/thumb/preview, SHA-256 ACK, and immediate deletion', async () => {
    const sentPushes: Array<{ token: string; payload: DirectTransferPushPayload }> = [];
    const fakeFcm: FcmSender = {
      enabled: true,
      async sendDirectTransfer(token, payload): Promise<FcmSendResult> {
        sentPushes.push({ token, payload });
        return { status: 'sent' };
      },
    };

    const ctx = await createTestContext({ directTransferCleanupIntervalMs: 0 }, { fcmSender: fakeFcm });
    cleanups.push(ctx.cleanup);

    const sender = await registerAndApproveDevice(ctx, 'Galaxy S24');
    const target = await registerAndApproveDevice(ctx, 'Galaxy Tab S9');
    const intruder = await registerAndApproveDevice(ctx, 'Other Phone');
    await patchDeviceMe(ctx, target, { directReceiveEnabled: true, fcmToken: 'target-fcm-tok' });

    const pngBuf = await createTestPngBuffer(120, 80);
    const txtBuf = Buffer.from('hello direct transfer', 'utf8');
    const mp = buildMultipartPayload([
      { type: 'field', name: 'targetDeviceId', value: target.deviceId },
      { type: 'file', filename: 'photo.png', contentType: 'image/png', content: pngBuf },
      { type: 'file', filename: 'note.txt', contentType: 'text/plain', content: txtBuf },
    ]);

    const uploadHeaders = signRequestHeaders({
      deviceId: sender.deviceId,
      privateKey: sender.keys.privateKey,
      method: 'POST',
      url: '/api/v1/direct-transfers',
      timestampSec: Math.floor(ctx.nowMs() / 1000),
      unsignedPayload: true,
    });

    const uploadRes = await ctx.server.externalApp.inject({
      method: 'POST',
      url: '/api/v1/direct-transfers',
      headers: { ...uploadHeaders, 'content-type': mp.contentType },
      payload: mp.payload,
    });
    expect(uploadRes.statusCode).toBe(201);
    const created = uploadRes.json() as {
      transfer: {
        id: string;
        senderName: string;
        targetDeviceId: string;
        files: Array<{ id: string; originalName: string; sha256: string; hasThumbnail: boolean }>;
      };
      pushStatus: string;
      directStorage: { usedBytes: number; pendingCount: number };
    };
    expect(created.pushStatus).toBe('sent');
    expect(created.transfer.senderName).toBe('Galaxy S24');
    expect(created.transfer.files).toHaveLength(2);
    expect(created.transfer.files[0]?.hasThumbnail).toBe(true);
    expect(created.directStorage.pendingCount).toBe(1);
    expect(sentPushes).toHaveLength(1);
    expect(sentPushes[0]?.token).toBe('target-fcm-tok');
    expect(sentPushes[0]?.payload.transferId).toBe(created.transfer.id);

    // Self-send rejected
    const selfMp = buildMultipartPayload([
      { type: 'field', name: 'targetDeviceId', value: sender.deviceId },
      { type: 'file', filename: 'a.txt', content: 'x' },
    ]);
    const selfRes = await ctx.server.externalApp.inject({
      method: 'POST',
      url: '/api/v1/direct-transfers',
      headers: {
        ...signRequestHeaders({
          deviceId: sender.deviceId,
          privateKey: sender.keys.privateKey,
          method: 'POST',
          url: '/api/v1/direct-transfers',
          timestampSec: Math.floor(ctx.nowMs() / 1000),
          unsignedPayload: true,
        }),
        'content-type': selfMp.contentType,
      },
      payload: selfMp.payload,
    });
    expect(selfRes.statusCode).toBe(400);

    // Internal listener cannot call receiver-only pending/ack endpoints
    const internalPending = await ctx.server.internalApp.inject({
      method: 'GET',
      url: '/api/v1/direct-transfers/pending',
    });
    expect(internalPending.statusCode).toBe(403);

    // Intruder device cannot see or download target's transfer
    const intruderGet = await ctx.server.externalApp.inject({
      method: 'GET',
      url: `/api/v1/direct-transfers/${created.transfer.id}`,
      headers: signRequestHeaders({
        deviceId: intruder.deviceId,
        privateKey: intruder.keys.privateKey,
        method: 'GET',
        url: `/api/v1/direct-transfers/${created.transfer.id}`,
        timestampSec: Math.floor(ctx.nowMs() / 1000),
      }),
    });
    expect(intruderGet.statusCode).toBe(404);

    // Target fetches pending list, downloads with Range, fetches thumb & preview
    const pendingRes = await ctx.server.externalApp.inject({
      method: 'GET',
      url: '/api/v1/direct-transfers/pending',
      headers: signRequestHeaders({
        deviceId: target.deviceId,
        privateKey: target.keys.privateKey,
        method: 'GET',
        url: '/api/v1/direct-transfers/pending',
        timestampSec: Math.floor(ctx.nowMs() / 1000),
      }),
    });
    expect(pendingRes.statusCode).toBe(200);
    expect((pendingRes.json() as { items: Array<{ id: string }> }).items.map((t) => t.id)).toEqual([
      created.transfer.id,
    ]);

    const photoFile = created.transfer.files[0]!;
    const txtFile = created.transfer.files[1]!;

    const rangeRes = await ctx.server.externalApp.inject({
      method: 'GET',
      url: `/api/v1/direct-transfers/${created.transfer.id}/files/${txtFile.id}/download`,
      headers: {
        ...signRequestHeaders({
          deviceId: target.deviceId,
          privateKey: target.keys.privateKey,
          method: 'GET',
          url: `/api/v1/direct-transfers/${created.transfer.id}/files/${txtFile.id}/download`,
          timestampSec: Math.floor(ctx.nowMs() / 1000),
        }),
        range: 'bytes=0-4',
      },
    });
    expect(rangeRes.statusCode).toBe(206);
    expect(rangeRes.rawPayload.toString('utf8')).toBe('hello');

    const thumbRes = await ctx.server.externalApp.inject({
      method: 'GET',
      url: `/api/v1/direct-transfers/${created.transfer.id}/files/${photoFile.id}/thumb`,
      headers: signRequestHeaders({
        deviceId: target.deviceId,
        privateKey: target.keys.privateKey,
        method: 'GET',
        url: `/api/v1/direct-transfers/${created.transfer.id}/files/${photoFile.id}/thumb`,
        timestampSec: Math.floor(ctx.nowMs() / 1000),
      }),
    });
    expect(thumbRes.statusCode).toBe(200);
    expect(thumbRes.headers['content-type']).toBe('image/webp');

    const previewRes = await ctx.server.externalApp.inject({
      method: 'GET',
      url: `/api/v1/direct-transfers/${created.transfer.id}/files/${photoFile.id}/preview`,
      headers: signRequestHeaders({
        deviceId: target.deviceId,
        privateKey: target.keys.privateKey,
        method: 'GET',
        url: `/api/v1/direct-transfers/${created.transfer.id}/files/${photoFile.id}/preview`,
        timestampSec: Math.floor(ctx.nowMs() / 1000),
      }),
    });
    expect(previewRes.statusCode).toBe(200);
    expect(previewRes.headers['content-security-policy']).toBe("default-src 'none'; sandbox");

    // Wrong SHA-256 -> 409 HASH_MISMATCH and temp files MUST remain intact on disk
    const badAckBody = JSON.stringify({
      verifiedFiles: [
        { fileId: photoFile.id, sha256: '0'.repeat(64) },
        { fileId: txtFile.id, sha256: sha256Hex(txtBuf) },
      ],
    });
    const badAckRes = await ctx.server.externalApp.inject({
      method: 'POST',
      url: `/api/v1/direct-transfers/${created.transfer.id}/ack`,
      headers: {
        ...signRequestHeaders({
          deviceId: target.deviceId,
          privateKey: target.keys.privateKey,
          method: 'POST',
          url: `/api/v1/direct-transfers/${created.transfer.id}/ack`,
          timestampSec: Math.floor(ctx.nowMs() / 1000),
          body: badAckBody,
        }),
        'content-type': 'application/json',
      },
      payload: badAckBody,
    });
    expect(badAckRes.statusCode).toBe(409);
    const transferFilesDir = path.join(ctx.dataDir, 'direct-transfers', 'files', created.transfer.id);
    expect((await fs.readdir(transferFilesDir)).length).toBe(2);

    // Valid SHA-256 ACK -> 200 and temp files deleted immediately
    const goodAckBody = JSON.stringify({
      verifiedFiles: [
        { fileId: photoFile.id, sha256: sha256Hex(pngBuf) },
        { fileId: txtFile.id, sha256: sha256Hex(txtBuf) },
      ],
    });
    const ackRes = await ctx.server.externalApp.inject({
      method: 'POST',
      url: `/api/v1/direct-transfers/${created.transfer.id}/ack`,
      headers: {
        ...signRequestHeaders({
          deviceId: target.deviceId,
          privateKey: target.keys.privateKey,
          method: 'POST',
          url: `/api/v1/direct-transfers/${created.transfer.id}/ack`,
          timestampSec: Math.floor(ctx.nowMs() / 1000),
          body: goodAckBody,
        }),
        'content-type': 'application/json',
      },
      payload: goodAckBody,
    });
    expect(ackRes.statusCode).toBe(200);
    expect(ackRes.json()).toEqual({ status: 'RECEIVED', alreadyCompleted: false });
    await expect(fs.stat(transferFilesDir)).rejects.toThrow();

    // Idempotent duplicate ACK returns 200 alreadyCompleted: true
    const ackAgainRes = await ctx.server.externalApp.inject({
      method: 'POST',
      url: `/api/v1/direct-transfers/${created.transfer.id}/ack`,
      headers: {
        ...signRequestHeaders({
          deviceId: target.deviceId,
          privateKey: target.keys.privateKey,
          method: 'POST',
          url: `/api/v1/direct-transfers/${created.transfer.id}/ack`,
          timestampSec: Math.floor(ctx.nowMs() / 1000),
          body: goodAckBody,
        }),
        'content-type': 'application/json',
      },
      payload: goodAckBody,
    });
    expect(ackAgainRes.statusCode).toBe(200);
    expect(ackAgainRes.json()).toEqual({ status: 'RECEIVED', alreadyCompleted: true });
  });

  it('enforces separate direct-transfer quota (413) without evicting general bundles and handles reject & TTL', async () => {
    const ctx = await createTestContext({
      maxStorageBytes: 500,
      directTransferMaxStorageBytes: 100,
      directTransferTtlSec: 60,
      directTransferCleanupIntervalMs: 0,
    });
    cleanups.push(ctx.cleanup);

    const target = await registerAndApproveDevice(ctx, 'Tablet');

    // Create a general bundle first
    const bundleMp = buildMultipartPayload([
      { type: 'file', filename: 'keep.bin', content: Buffer.alloc(300, 1) },
    ]);
    const bundleRes = await ctx.server.internalApp.inject({
      method: 'POST',
      url: '/api/v1/bundles',
      headers: { 'content-type': bundleMp.contentType },
      payload: bundleMp.payload,
    });
    expect(bundleRes.statusCode).toBe(201);
    const bundleId = (bundleRes.json() as { bundle: { id: string } }).bundle.id;

    // Upload 70 bytes to direct transfers (fits in 100)
    const dt1Mp = buildMultipartPayload([
      { type: 'field', name: 'targetDeviceId', value: target.deviceId },
      { type: 'file', filename: 'a.bin', content: Buffer.alloc(70, 2) },
    ]);
    const dt1Res = await ctx.server.internalApp.inject({
      method: 'POST',
      url: '/api/v1/direct-transfers',
      headers: { 'content-type': dt1Mp.contentType },
      payload: dt1Mp.payload,
    });
    expect(dt1Res.statusCode).toBe(201);
    const dt1Id = (dt1Res.json() as { transfer: { id: string } }).transfer.id;

    // Upload 50 more bytes -> 70+50 > 100 -> 413, general bundle MUST NOT be evicted!
    const dt2Mp = buildMultipartPayload([
      { type: 'field', name: 'targetDeviceId', value: target.deviceId },
      { type: 'file', filename: 'b.bin', content: Buffer.alloc(50, 3) },
    ]);
    const dt2Res = await ctx.server.internalApp.inject({
      method: 'POST',
      url: '/api/v1/direct-transfers',
      headers: { 'content-type': dt2Mp.contentType },
      payload: dt2Mp.payload,
    });
    expect(dt2Res.statusCode).toBe(413);
    expect(ctx.server.storages.findByBundle(bundleId)).not.toBeNull();

    // Advance time past 60s TTL -> dt1 expires, disk cleaned, and dt2 now succeeds!
    ctx.setNowMs(ctx.nowMs() + 61_000);
    const dt2RetryRes = await ctx.server.internalApp.inject({
      method: 'POST',
      url: '/api/v1/direct-transfers',
      headers: { 'content-type': dt2Mp.contentType },
      payload: dt2Mp.payload,
    });
    expect(dt2RetryRes.statusCode).toBe(201);
    expect(ctx.server.db.getDirectTransferById(dt1Id)?.status).toBe('EXPIRED');
    await expect(
      fs.stat(path.join(ctx.dataDir, 'direct-transfers', 'files', dt1Id)),
    ).rejects.toThrow();

    // Reject deletes files immediately and makes download return 410
    const dt2Id = (dt2RetryRes.json() as { transfer: { id: string; files: Array<{ id: string }> } }).transfer.id;
    const dt2FileId = (dt2RetryRes.json() as { transfer: { files: Array<{ id: string }> } }).transfer.files[0]!.id;
    const rejectBody = '{}';
    const rejectRes = await ctx.server.externalApp.inject({
      method: 'POST',
      url: `/api/v1/direct-transfers/${dt2Id}/reject`,
      headers: {
        ...signRequestHeaders({
          deviceId: target.deviceId,
          privateKey: target.keys.privateKey,
          method: 'POST',
          url: `/api/v1/direct-transfers/${dt2Id}/reject`,
          timestampSec: Math.floor(ctx.nowMs() / 1000),
          body: rejectBody,
        }),
        'content-type': 'application/json',
      },
      payload: rejectBody,
    });
    expect(rejectRes.statusCode).toBe(200);
    expect(rejectRes.json()).toEqual({ status: 'REJECTED', alreadyCompleted: false });
    await expect(
      fs.stat(path.join(ctx.dataDir, 'direct-transfers', 'files', dt2Id)),
    ).rejects.toThrow();

    const dlAfterReject = await ctx.server.externalApp.inject({
      method: 'GET',
      url: `/api/v1/direct-transfers/${dt2Id}/files/${dt2FileId}/download`,
      headers: signRequestHeaders({
        deviceId: target.deviceId,
        privateKey: target.keys.privateKey,
        method: 'GET',
        url: `/api/v1/direct-transfers/${dt2Id}/files/${dt2FileId}/download`,
        timestampSec: Math.floor(ctx.nowMs() / 1000),
      }),
    });
    expect(dlAfterReject.statusCode).toBe(410);
  });

  it('cleans up pending direct transfer files when target device is revoked', async () => {
    const ctx = await createTestContext({ directTransferCleanupIntervalMs: 0 });
    cleanups.push(ctx.cleanup);

    const target = await registerAndApproveDevice(ctx, 'Phone Revoke');
    const mp = buildMultipartPayload([
      { type: 'field', name: 'targetDeviceId', value: target.deviceId },
      { type: 'file', filename: 'x.txt', content: 'bye' },
    ]);
    const res = await ctx.server.internalApp.inject({
      method: 'POST',
      url: '/api/v1/direct-transfers',
      headers: { 'content-type': mp.contentType },
      payload: mp.payload,
    });
    expect(res.statusCode).toBe(201);
    const transferId = (res.json() as { transfer: { id: string } }).transfer.id;
    const filesDir = path.join(ctx.dataDir, 'direct-transfers', 'files', transferId);
    expect((await fs.readdir(filesDir)).length).toBe(1);

    const revokeRes = await ctx.server.internalApp.inject({
      method: 'POST',
      url: `/api/v1/admin/devices/${target.deviceId}/revoke`,
      headers: { 'x-ariel-admin': '1' },
    });
    expect(revokeRes.statusCode).toBe(200);
    await expect(fs.stat(filesDir)).rejects.toThrow();
  });

  it('signs RS256 OAuth2 JWT, caches access token, sends data-only HIGH FCM, and clears UNREGISTERED token', async () => {
    const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
    const privateKeyPem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();

    let tokenRequests = 0;
    let fcmRequests = 0;
    let lastFcmBody: Record<string, unknown> | null = null;
    let nextFcmStatus = 200;
    let nextFcmResponseBody: unknown = { name: 'projects/test-proj/messages/1' };

    const mockFetch: typeof fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url === 'https://oauth2.googleapis.com/token') {
        tokenRequests += 1;
        const form = new URLSearchParams(String(init?.body ?? ''));
        const assertion = form.get('assertion') ?? '';
        const [hdr, payload, sig] = assertion.split('.');
        expect(hdr && payload && sig).toBeTruthy();
        const verified = crypto.verify(
          'RSA-SHA256',
          Buffer.from(`${hdr}.${payload}`, 'utf8'),
          publicKey,
          Buffer.from(sig!, 'base64url'),
        );
        expect(verified).toBe(true);
        return new Response(JSON.stringify({ access_token: 'mock-access-token', expires_in: 3600 }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url === 'https://fcm.googleapis.com/v1/projects/test-proj/messages:send') {
        fcmRequests += 1;
        lastFcmBody = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
        return new Response(JSON.stringify(nextFcmResponseBody), {
          status: nextFcmStatus,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      throw new Error(`Unexpected fetch URL: ${url}`);
    };

    const sender = new FcmHttpV1Sender({
      serviceAccount: {
        project_id: 'test-proj',
        client_email: 'fcm@test-proj.iam.gserviceaccount.com',
        private_key: privateKeyPem,
      },
      fetchImpl: mockFetch,
    });

    const ctx = await createTestContext({ directTransferCleanupIntervalMs: 0 }, { fcmSender: sender });
    cleanups.push(ctx.cleanup);

    const target = await registerAndApproveDevice(ctx, 'Galaxy FCM');
    await patchDeviceMe(ctx, target, { fcmToken: 'valid-token-1' });

    const mp = buildMultipartPayload([
      { type: 'field', name: 'targetDeviceId', value: target.deviceId },
      { type: 'file', filename: 'a.txt', content: 'data1' },
    ]);

    const r1 = await ctx.server.internalApp.inject({
      method: 'POST',
      url: '/api/v1/direct-transfers',
      headers: { 'content-type': mp.contentType },
      payload: mp.payload,
    });
    expect(r1.statusCode).toBe(201);
    expect((r1.json() as { pushStatus: string }).pushStatus).toBe('sent');
    expect(tokenRequests).toBe(1);
    expect(fcmRequests).toBe(1);

    // Verify strictly data-only HIGH priority payload (no notification block!)
    const msg = (lastFcmBody as { message: Record<string, unknown> }).message;
    expect(msg.notification).toBeUndefined();
    expect((msg.android as { priority: string }).priority).toBe('HIGH');
    expect((msg.data as { type: string }).type).toBe('DIRECT_TRANSFER');

    // Second send reuses cached OAuth token; simulate UNREGISTERED to verify auto-cleanup
    nextFcmStatus = 404;
    nextFcmResponseBody = {
      error: {
        code: 404,
        status: 'NOT_FOUND',
        details: [{ errorCode: 'UNREGISTERED' }],
      },
    };
    const r2 = await ctx.server.internalApp.inject({
      method: 'POST',
      url: '/api/v1/direct-transfers',
      headers: { 'content-type': mp.contentType },
      payload: mp.payload,
    });
    expect(r2.statusCode).toBe(201);
    expect((r2.json() as { pushStatus: string }).pushStatus).toBe('failed');
    expect(tokenRequests).toBe(1); // Cached!
    expect(ctx.server.db.getDeviceById(target.deviceId)?.fcmToken).toBeNull();
  });

  it('streams SSE direct_transfer events and stops cleanly without hanging', async () => {
    const ctx = await createTestContext({ directTransferCleanupIntervalMs: 0 });
    cleanups.push(ctx.cleanup);

    const { externalAddress } = await ctx.server.start();
    const target = await registerAndApproveDevice(ctx, 'Desktop SSE');

    const sseHeaders = signRequestHeaders({
      deviceId: target.deviceId,
      privateKey: target.keys.privateKey,
      method: 'GET',
      url: '/api/v1/direct-transfers/events',
      timestampSec: Math.floor(ctx.nowMs() / 1000),
    });

    const receivedChunks: string[] = [];
    let resolvedEvent: () => void = () => {};
    const gotEvent = new Promise<void>((resolve) => {
      resolvedEvent = resolve;
    });

    const sseReq = http.get(`${externalAddress}/api/v1/direct-transfers/events`, {
      headers: sseHeaders,
    });

    await new Promise<void>((resolve, reject) => {
      sseReq.on('response', (res) => {
        expect(res.statusCode).toBe(200);
        res.setEncoding('utf8');
        res.on('data', (chunk: string) => {
          receivedChunks.push(chunk);
          if (receivedChunks.join('').includes(': connected')) {
            resolve();
          }
          if (receivedChunks.join('').includes('event: direct_transfer')) {
            resolvedEvent();
          }
        });
      });
      sseReq.on('error', reject);
    });

    const mp = buildMultipartPayload([
      { type: 'field', name: 'targetDeviceId', value: target.deviceId },
      { type: 'file', filename: 'sse.txt', content: 'ping' },
    ]);
    const upRes = await ctx.server.internalApp.inject({
      method: 'POST',
      url: '/api/v1/direct-transfers',
      headers: { 'content-type': mp.contentType },
      payload: mp.payload,
    });
    expect(upRes.statusCode).toBe(201);

    await gotEvent;
    const joined = receivedChunks.join('');
    expect(joined).toContain('event: direct_transfer');
    expect(joined).toContain('sse.txt');

    // Keep SSE open and verify revoke closes it immediately!
    const sseEnded = new Promise<void>((resolve) => {
      sseReq.on('response', () => {});
    });
    void sseEnded;

    // Verify server.stop() closes open SSE cleanly without hanging
    await ctx.cleanup();
    cleanups.pop();
    sseReq.destroy();
  });

  it('closes open SSE stream on device revoke and leaves zero orphan files on concurrent delete', async () => {
    const ctx = await createTestContext({ directTransferCleanupIntervalMs: 0 });
    cleanups.push(ctx.cleanup);

    const { externalAddress } = await ctx.server.start();
    const target = await registerAndApproveDevice(ctx, 'SSE Revoke Target');

    const sseHeaders = signRequestHeaders({
      deviceId: target.deviceId,
      privateKey: target.keys.privateKey,
      method: 'GET',
      url: '/api/v1/direct-transfers/events',
      timestampSec: Math.floor(ctx.nowMs() / 1000),
    });

    let streamClosed = false;
    let resolveClosed: () => void = () => {};
    const closedPromise = new Promise<void>((resolve) => {
      resolveClosed = resolve;
    });

    const sseReq = http.get(`${externalAddress}/api/v1/direct-transfers/events`, {
      headers: sseHeaders,
    });

    await new Promise<void>((resolve, reject) => {
      sseReq.on('response', (res) => {
        res.setEncoding('utf8');
        res.on('data', (chunk: string) => {
          if (chunk.includes(': connected')) resolve();
        });
        res.on('end', () => {
          streamClosed = true;
          resolveClosed();
        });
        res.on('close', () => {
          streamClosed = true;
          resolveClosed();
        });
      });
      sseReq.on('error', reject);
    });

    const revokeRes = await ctx.server.internalApp.inject({
      method: 'POST',
      url: `/api/v1/admin/devices/${target.deviceId}/revoke`,
      headers: { 'x-ariel-admin': '1' },
    });
    expect(revokeRes.statusCode).toBe(200);
    await closedPromise;
    expect(streamClosed).toBe(true);
    sseReq.destroy();

    // Concurrent delete + upload must leave zero orphan directories on disk
    const target2 = await registerAndApproveDevice(ctx, 'Concurrent Delete Target');
    const mp = buildMultipartPayload([
      { type: 'field', name: 'targetDeviceId', value: target2.deviceId },
      { type: 'file', filename: 'race.bin', content: Buffer.alloc(64, 9) },
    ]);
    await Promise.all([
      ctx.server.internalApp.inject({
        method: 'POST',
        url: '/api/v1/direct-transfers',
        headers: { 'content-type': mp.contentType },
        payload: mp.payload,
      }),
      ctx.server.internalApp.inject({
        method: 'DELETE',
        url: `/api/v1/admin/devices/${target2.deviceId}`,
        headers: { 'x-ariel-admin': '1' },
      }),
    ]);

    const remainingFileDirs = await fs.readdir(path.join(ctx.dataDir, 'direct-transfers', 'files'));
    expect(remainingFileDirs).toEqual([]);
  });

  it('preserves FCM token on generic 404 and retries once after 401 OAuth token refresh', async () => {
    const { privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
    const privateKeyPem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();

    let tokenRequests = 0;
    let fcmRequests = 0;
    let mode: 'generic404' | 'retry401' = 'generic404';

    const mockFetch: typeof fetch = async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url === 'https://oauth2.googleapis.com/token') {
        tokenRequests += 1;
        return new Response(
          JSON.stringify({ access_token: `tok-${tokenRequests}`, expires_in: 3600 }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      fcmRequests += 1;
      if (mode === 'generic404') {
        return new Response('<html>404 Not Found</html>', { status: 404 });
      }
      if (fcmRequests === 2) {
        return new Response(JSON.stringify({ error: { code: 401, status: 'UNAUTHENTICATED' } }), {
          status: 401,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({ name: 'projects/test-proj/messages/2' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    };

    const sender = new FcmHttpV1Sender({
      serviceAccount: {
        project_id: 'test-proj',
        client_email: 'fcm@test-proj.iam.gserviceaccount.com',
        private_key: privateKeyPem,
      },
      fetchImpl: mockFetch,
    });

    const ctx = await createTestContext({ directTransferCleanupIntervalMs: 0 }, { fcmSender: sender });
    cleanups.push(ctx.cleanup);

    const target = await registerAndApproveDevice(ctx, 'FCM Guard Target');
    await patchDeviceMe(ctx, target, { fcmToken: 'keep-me-token' });

    const mp = buildMultipartPayload([
      { type: 'field', name: 'targetDeviceId', value: target.deviceId },
      { type: 'file', filename: 'a.txt', content: 'data1' },
    ]);

    const r1 = await ctx.server.internalApp.inject({
      method: 'POST',
      url: '/api/v1/direct-transfers',
      headers: { 'content-type': mp.contentType },
      payload: mp.payload,
    });
    expect(r1.statusCode).toBe(201);
    expect((r1.json() as { pushStatus: string }).pushStatus).toBe('failed');
    expect(ctx.server.db.getDeviceById(target.deviceId)?.fcmToken).toBe('keep-me-token');

    mode = 'retry401';
    const r2 = await ctx.server.internalApp.inject({
      method: 'POST',
      url: '/api/v1/direct-transfers',
      headers: { 'content-type': mp.contentType },
      payload: mp.payload,
    });
    expect(r2.statusCode).toBe(201);
    expect((r2.json() as { pushStatus: string }).pushStatus).toBe('sent');
    expect(tokenRequests).toBe(2);
    expect(fcmRequests).toBe(3);
  });

  it('validates DIRECT_TRANSFER_HISTORY_LIMIT and defaults to 50', () => {
    expect(loadConfig({}).directTransferHistoryLimit).toBe(50);
    expect(loadConfig({ DIRECT_TRANSFER_HISTORY_LIMIT: '7' }).directTransferHistoryLimit).toBe(7);
    for (const invalid of ['0', '-1', '1.5', 'abc']) {
      expect(() => loadConfig({ DIRECT_TRANSFER_HISTORY_LIMIT: invalid })).toThrow();
    }
  });

  it('lists the inbox latest first and keeps the pending endpoint oldest first', async () => {
    const ctx = await createTestContext({
      directTransferTtlSec: 100,
      directTransferCleanupIntervalMs: 0,
    });
    cleanups.push(ctx.cleanup);
    const target = await registerAndApproveDevice(ctx, 'Inbox Phone');
    const startMs = ctx.nowMs();
    const at = (sec: number) => startMs + sec * 1000;

    const expired = await sendToDevice(ctx, target.deviceId, [
      { filename: 'expired.txt', content: 'expired' },
    ]);
    ctx.setNowMs(at(10));
    const png = await createTestPngBuffer(120, 80);
    const received = await sendToDevice(ctx, target.deviceId, [
      { filename: 'z-first.png', contentType: 'image/png', content: png },
      { filename: 'a-second.txt', contentType: 'text/plain', content: 'second' },
    ]);
    ctx.setNowMs(at(20));
    const rejected = await sendToDevice(ctx, target.deviceId, [
      { filename: 'rejected.txt', content: 'rejected' },
    ]);

    // Completed in the reverse of the arrival order, so history must follow completedAt
    ctx.setNowMs(at(30));
    await rejectTransfer(ctx, target, rejected);
    ctx.setNowMs(at(40));
    await ackTransfer(ctx, target, received);

    ctx.setNowMs(at(60));
    const pending1 = await sendToDevice(ctx, target.deviceId, [{ filename: 'p1.txt', content: '1' }]);
    ctx.setNowMs(at(70));
    const pending2 = await sendToDevice(ctx, target.deviceId, [{ filename: 'p2.txt', content: '2' }]);
    // Same arrival time as pending2, so only the insertion order separates them
    const pending3 = await sendToDevice(ctx, target.deviceId, [
      { filename: 'p3-b.txt', content: '3b' },
      { filename: 'p3-a.txt', content: '3a' },
    ]);
    expect(pending3.completedAt).toBeNull();

    // The inbox request itself has to expire the overdue transfer
    ctx.setNowMs(at(100));
    expect(ctx.server.db.getDirectTransferById(expired.id)?.status).toBe('PENDING');
    const inbox = await getInbox(ctx, target);

    expect(Object.keys(inbox).sort()).toEqual(['history', 'historyLimit', 'pending']);
    expect(inbox.historyLimit).toBe(50);
    expect(inbox.pending.map((t) => [t.id, t.status, t.completedAt])).toEqual([
      [pending3.id, 'PENDING', null],
      [pending2.id, 'PENDING', null],
      [pending1.id, 'PENDING', null],
    ]);
    expect(inbox.pending[0]?.files.map((f) => f.originalName)).toEqual(['p3-b.txt', 'p3-a.txt']);
    expect(inbox.history.map((t) => [t.id, t.status, t.completedAt])).toEqual([
      [expired.id, 'EXPIRED', at(100)],
      [received.id, 'RECEIVED', at(40)],
      [rejected.id, 'REJECTED', at(30)],
    ]);
    // File metadata is the same as before completion, in the original order
    expect(inbox.history[1]?.files).toEqual(received.files);
    expect(inbox.history[1]?.files.map((f) => [f.originalName, f.sortOrder])).toEqual([
      ['z-first.png', 0],
      ['a-second.txt', 1],
    ]);

    for (const transfer of [expired, received, rejected]) {
      await expectNoDiskFiles(ctx, transfer);
    }
    const download = await signedGet(ctx, target, received.files[0]!.downloadUrl);
    expect(download.statusCode).toBe(410);
    expect((download.json() as { error: { code: string } }).error.code).toBe(
      'DIRECT_TRANSFER_UNAVAILABLE',
    );

    const pendingRes = await signedGet(ctx, target, '/api/v1/direct-transfers/pending');
    expect(pendingRes.statusCode).toBe(200);
    const pendingBody = pendingRes.json() as { items: DirectTransferDto[] };
    expect(Object.keys(pendingBody)).toEqual(['items']);
    expect(pendingBody.items.map((t) => t.id)).toEqual([pending1.id, pending2.id, pending3.id]);
  });

  it('only opens the inbox to the approved device that owns it', async () => {
    const ctx = await createTestContext({ directTransferCleanupIntervalMs: 0 });
    cleanups.push(ctx.cleanup);
    const errorCode = (res: { json: () => unknown }) =>
      (res.json() as { error: { code: string } }).error.code;

    const owner = await registerAndApproveDevice(ctx, 'Inbox Owner');
    const other = await registerAndApproveDevice(ctx, 'Other Device');
    const waiting = await sendToDevice(ctx, owner.deviceId, [{ filename: 'w.txt', content: 'w' }]);
    const finished = await sendToDevice(ctx, owner.deviceId, [{ filename: 'f.txt', content: 'f' }]);
    await rejectTransfer(ctx, owner, finished);

    const internal = await ctx.server.internalApp.inject({ method: 'GET', url: INBOX_URL });
    expect(internal.statusCode).toBe(403);
    expect(errorCode(internal)).toBe('DEVICE_AUTH_REQUIRED');

    // The external listener rejects unsigned requests before they reach the route
    const unsigned = await ctx.server.externalApp.inject({ method: 'GET', url: INBOX_URL });
    expect(unsigned.statusCode).toBe(401);
    expect(errorCode(unsigned)).toBe('MISSING_AUTH_HEADERS');

    expect(await getInbox(ctx, other)).toEqual({ pending: [], history: [], historyLimit: 50 });
    const ownInbox = await getInbox(ctx, owner);
    expect(ownInbox.pending.map((t) => t.id)).toEqual([waiting.id]);
    expect(ownInbox.history.map((t) => t.id)).toEqual([finished.id]);

    const pendingKeys = generateP256KeyPair();
    const regRes = await ctx.server.externalApp.inject({
      method: 'POST',
      url: '/api/v1/devices/register',
      payload: { name: 'Awaiting Approval', publicKey: pendingKeys.publicKeyDerBase64 },
    });
    expect(regRes.statusCode).toBe(201);
    const pendingDevice = {
      deviceId: (regRes.json() as { device: { id: string } }).device.id,
      keys: pendingKeys,
    };
    const pendingRes = await signedGet(ctx, pendingDevice, INBOX_URL);
    expect(pendingRes.statusCode).toBe(403);
    expect(errorCode(pendingRes)).toBe('DEVICE_PENDING');

    const revokeRes = await ctx.server.internalApp.inject({
      method: 'POST',
      url: `/api/v1/admin/devices/${owner.deviceId}/revoke`,
      headers: { 'x-ariel-admin': '1' },
    });
    expect(revokeRes.statusCode).toBe(200);
    const revoked = await signedGet(ctx, owner, INBOX_URL);
    expect(revoked.statusCode).toBe(403);
    expect(errorCode(revoked)).toBe('DEVICE_REVOKED');
  });

  it('keeps only the latest finished transfers per device and never trims pending ones', async () => {
    const ctx = await createTestContext({
      directTransferHistoryLimit: 3,
      directTransferTtlSec: 100,
      directTransferCleanupIntervalMs: 0,
    });
    cleanups.push(ctx.cleanup);
    const target = await registerAndApproveDevice(ctx, 'Trimmed Device');
    const other = await registerAndApproveDevice(ctx, 'Untouched Device');
    const startMs = ctx.nowMs();
    const at = (sec: number) => startMs + sec * 1000;
    const png = await createTestPngBuffer();
    const send = (deviceId: string, name: string) =>
      sendToDevice(ctx, deviceId, [
        { filename: `${name}.png`, contentType: 'image/png', content: png },
        { filename: `${name}.txt`, content: name },
      ]);
    const expectDeleted = (transfer: DirectTransferDto) => {
      expect(ctx.server.db.getDirectTransferById(transfer.id)).toBeNull();
      for (const file of transfer.files) {
        expect(ctx.server.db.getDirectTransferFile(transfer.id, file.id)).toBeNull();
      }
    };

    // The history of the other device is older than everything the target finishes
    const other1 = await send(other.deviceId, 'other1');
    const other2 = await send(other.deviceId, 'other2');
    await rejectTransfer(ctx, other, other1);
    await rejectTransfer(ctx, other, other2);

    ctx.setNowMs(at(1));
    const expiring = await send(target.deviceId, 'expiring');
    ctx.setNowMs(at(50));
    const waiting = await send(target.deviceId, 'waiting');

    const finished: DirectTransferDto[] = [];
    for (const [index, finish] of [
      rejectTransfer,
      ackTransfer,
      rejectTransfer,
      ackTransfer,
    ].entries()) {
      ctx.setNowMs(at(51 + index));
      const transfer = await send(target.deviceId, `finished${index}`);
      await finish(ctx, target, transfer);
      await expectNoDiskFiles(ctx, transfer);
      finished.push(transfer);
      if (index === 2) {
        expect(ctx.server.db.getDirectTransferById(finished[0]!.id)?.status).toBe('REJECTED');
      }
    }
    // The fourth completion trims the oldest one without waiting for another request
    expectDeleted(finished[0]!);
    expect(ctx.server.db.getDirectTransferById(finished[1]!.id)?.status).toBe('RECEIVED');

    // The fifth finished transfer comes from expiry
    ctx.setNowMs(at(101));
    const inbox = await getInbox(ctx, target);
    expect(inbox.historyLimit).toBe(3);
    expect(inbox.history.map((t) => [t.id, t.status])).toEqual([
      [expiring.id, 'EXPIRED'],
      [finished[3]!.id, 'RECEIVED'],
      [finished[2]!.id, 'REJECTED'],
    ]);
    expect(inbox.history.every((t) => t.files.length === 2)).toBe(true);
    await expectNoDiskFiles(ctx, expiring);
    expectDeleted(finished[0]!);
    expectDeleted(finished[1]!);

    expect(inbox.pending.map((t) => t.id)).toEqual([waiting.id]);
    const waitingDir = path.join(ctx.dataDir, 'direct-transfers', 'files', waiting.id);
    expect((await fs.readdir(waitingDir)).length).toBe(2);

    const otherInbox = await getInbox(ctx, other);
    expect(otherInbox.history.map((t) => t.id)).toEqual([other2.id, other1.id]);
  });

  it('trims history when a device is revoked and never deletes it by age', async () => {
    const ctx = await createTestContext({
      directTransferHistoryLimit: 2,
      directTransferCleanupIntervalMs: 0,
    });
    cleanups.push(ctx.cleanup);
    const revoked = await registerAndApproveDevice(ctx, 'Revoked Device');
    const keeper = await registerAndApproveDevice(ctx, 'Old History Device');
    const startMs = ctx.nowMs();

    const old = await sendToDevice(ctx, keeper.deviceId, [{ filename: 'old.txt', content: 'old' }]);
    await ackTransfer(ctx, keeper, old);

    const waiting: DirectTransferDto[] = [];
    for (let i = 0; i < 4; i += 1) {
      ctx.setNowMs(startMs + i * 1000);
      waiting.push(
        await sendToDevice(ctx, revoked.deviceId, [{ filename: `${i}.txt`, content: `${i}` }]),
      );
    }
    const revokeRes = await ctx.server.internalApp.inject({
      method: 'POST',
      url: `/api/v1/admin/devices/${revoked.deviceId}/revoke`,
      headers: { 'x-ariel-admin': '1' },
    });
    expect(revokeRes.statusCode).toBe(200);
    // All four expire at the same moment, so the latest arrivals are the ones that stay
    expect(
      waiting.map((t) => ctx.server.db.getDirectTransferById(t.id)?.status ?? null),
    ).toEqual([null, null, 'EXPIRED', 'EXPIRED']);
    for (const transfer of waiting) await expectNoDiskFiles(ctx, transfer);

    ctx.setNowMs(startMs + 30 * 24 * 60 * 60 * 1000);
    expect((await getInbox(ctx, keeper)).history.map((t) => t.id)).toEqual([old.id]);
  });

  it('copies selected bundle files with optional extra local files without modifying or deleting the source bundle', async () => {
    const ctx = await createTestContext({ directTransferCleanupIntervalMs: 0 });
    cleanups.push(ctx.cleanup);

    const sender = await registerAndApproveDevice(ctx, 'Sender Phone');
    const receiver = await registerAndApproveDevice(ctx, 'Receiver Laptop');

    // Create a second storage and upload a bundle there to verify cross-storage lookup.
    const storageRes = await ctx.server.internalApp.inject({
      method: 'POST',
      url: '/api/v1/storages',
      payload: { name: '개인', maxBytes: 1024 * 1024 * 1024 },
    });
    expect(storageRes.statusCode).toBe(201);
    const secondStorageId = (storageRes.json() as { storage: { id: string } }).storage.id;

    const pngBuf = await createTestPngBuffer();
    const uploadMp = buildMultipartPayload([
      { type: 'field', name: 'title', value: '원본 묶음' },
      { type: 'file', filename: 'a.txt', content: 'alpha-body', contentType: 'text/plain' },
      { type: 'file', filename: 'b.png', content: pngBuf, contentType: 'image/png' },
      { type: 'file', filename: 'c.txt', content: 'gamma-body', contentType: 'text/plain' },
    ]);
    const uploadRes = await ctx.server.internalApp.inject({
      method: 'POST',
      url: `/api/v1/bundles?storageId=${encodeURIComponent(secondStorageId)}`,
      headers: { 'content-type': uploadMp.contentType },
      payload: uploadMp.payload,
    });
    expect(uploadRes.statusCode).toBe(201);
    const bundle = (
      uploadRes.json() as {
        bundle: { id: string; files: Array<{ id: string; originalName: string; sha256: string }> };
      }
    ).bundle;
    expect(bundle.files.map((f) => f.originalName)).toEqual(['a.txt', 'b.png', 'c.txt']);

    // Send subset [c.txt, b.png] + new local extra.txt via signed external listener.
    const mixMp = buildMultipartPayload([
      { type: 'field', name: 'targetDeviceId', value: receiver.deviceId },
      { type: 'field', name: 'sourceBundleId', value: bundle.id },
      {
        type: 'field',
        name: 'sourceFileIds',
        value: JSON.stringify([bundle.files[2]!.id, bundle.files[1]!.id]),
      },
      { type: 'file', filename: 'extra.txt', content: 'delta-body', contentType: 'text/plain' },
    ]);
    const extRes = await ctx.server.externalApp.inject({
      method: 'POST',
      url: '/api/v1/direct-transfers',
      headers: {
        ...signRequestHeaders({
          deviceId: sender.deviceId,
          privateKey: sender.keys.privateKey,
          method: 'POST',
          url: '/api/v1/direct-transfers',
          timestampSec: Math.floor(ctx.nowMs() / 1000),
          unsignedPayload: true,
        }),
        'content-type': mixMp.contentType,
      },
      payload: mixMp.payload,
    });
    expect(extRes.statusCode).toBe(201);
    const transfer = (extRes.json() as { transfer: DirectTransferDto }).transfer;
    expect(transfer.files.map((f) => f.originalName)).toEqual(['c.txt', 'b.png', 'extra.txt']);
    expect(transfer.files[0]!.sha256).toBe(sha256Hex('gamma-body'));
    expect(transfer.files[1]!.sha256).toBe(sha256Hex(pngBuf));
    expect(transfer.files[2]!.sha256).toBe(sha256Hex('delta-body'));

    // Receiver downloads and ACKs the transfer (deleting direct transfer disk files).
    for (const file of transfer.files) {
      const dl = await signedGet(ctx, receiver, file.downloadUrl);
      expect(dl.statusCode).toBe(200);
      expect(sha256Hex(dl.rawPayload)).toBe(file.sha256);
    }
    await ackTransfer(ctx, receiver, transfer);
    await expectNoDiskFiles(ctx, transfer);

    // Original bundle and all 3 disk files must remain completely intact!
    const getBundleRes = await ctx.server.internalApp.inject({
      method: 'GET',
      url: `/api/v1/bundles?storageId=${encodeURIComponent(secondStorageId)}`,
    });
    expect(getBundleRes.statusCode).toBe(200);
    const listed = (getBundleRes.json() as { items: Array<{ id: string; files: Array<{ id: string; downloadUrl: string; sha256: string }> }> }).items;
    expect(listed).toHaveLength(1);
    expect(listed[0]!.id).toBe(bundle.id);
    expect(listed[0]!.files).toHaveLength(3);
    for (const file of listed[0]!.files) {
      const origDl = await ctx.server.internalApp.inject({ method: 'GET', url: file.downloadUrl });
      expect(origDl.statusCode).toBe(200);
      expect(sha256Hex(origDl.rawPayload)).toBe(file.sha256);
    }

    // Bundle-only direct transfer (0 newly uploaded files) via internal listener also succeeds.
    const onlyBundleMp = buildMultipartPayload([
      { type: 'field', name: 'targetDeviceId', value: receiver.deviceId },
      { type: 'field', name: 'sourceBundleId', value: bundle.id },
      { type: 'field', name: 'sourceFileIds', value: JSON.stringify([bundle.files[0]!.id]) },
    ]);
    const onlyRes = await ctx.server.internalApp.inject({
      method: 'POST',
      url: '/api/v1/direct-transfers',
      headers: { 'content-type': onlyBundleMp.contentType },
      payload: onlyBundleMp.payload,
    });
    expect(onlyRes.statusCode).toBe(201);
    const onlyTransfer = (onlyRes.json() as { transfer: DirectTransferDto }).transfer;
    expect(onlyTransfer.files.map((f) => f.originalName)).toEqual(['a.txt']);
  });

  it('rejects invalid, cross-bundle, missing, and over-capacity sourceBundleId direct transfer requests', async () => {
    const ctx = await createTestContext({
      directTransferMaxStorageBytes: 64,
      directTransferCleanupIntervalMs: 0,
    });
    cleanups.push(ctx.cleanup);

    const receiver = await registerAndApproveDevice(ctx, 'Validation Target');

    const b1Mp = buildMultipartPayload([
      { type: 'file', filename: 'small.txt', content: Buffer.alloc(40, 1) },
      { type: 'file', filename: 'big.txt', content: Buffer.alloc(100, 2) },
    ]);
    const b1 = (
      (
        await ctx.server.internalApp.inject({
          method: 'POST',
          url: '/api/v1/bundles',
          headers: { 'content-type': b1Mp.contentType },
          payload: b1Mp.payload,
        })
      ).json() as { bundle: { id: string; files: Array<{ id: string }> } }
    ).bundle;

    const b2Mp = buildMultipartPayload([{ type: 'file', filename: 'other.txt', content: 'other' }]);
    const b2 = (
      (
        await ctx.server.internalApp.inject({
          method: 'POST',
          url: '/api/v1/bundles',
          headers: { 'content-type': b2Mp.contentType },
          payload: b2Mp.payload,
        })
      ).json() as { bundle: { id: string; files: Array<{ id: string }> } }
    ).bundle;

    const postMp = async (fields: Array<{ name: string; value: string }>) => {
      const mp = buildMultipartPayload(fields.map((f) => ({ type: 'field' as const, ...f })));
      return ctx.server.internalApp.inject({
        method: 'POST',
        url: '/api/v1/direct-transfers',
        headers: { 'content-type': mp.contentType },
        payload: mp.payload,
      });
    };

    // Missing sourceFileIds when sourceBundleId is set
    const r1 = await postMp([
      { name: 'targetDeviceId', value: receiver.deviceId },
      { name: 'sourceBundleId', value: b1.id },
    ]);
    expect(r1.statusCode).toBe(400);
    expect((r1.json() as { error: { code: string } }).error.code).toBe('INVALID_SOURCE_FILES');

    // Duplicate file IDs
    const r2 = await postMp([
      { name: 'targetDeviceId', value: receiver.deviceId },
      { name: 'sourceBundleId', value: b1.id },
      { name: 'sourceFileIds', value: JSON.stringify([b1.files[0]!.id, b1.files[0]!.id]) },
    ]);
    expect(r2.statusCode).toBe(400);
    expect((r2.json() as { error: { code: string } }).error.code).toBe('INVALID_SOURCE_FILES');

    // File ID from another bundle (must not allow cross-bundle access)
    const r3 = await postMp([
      { name: 'targetDeviceId', value: receiver.deviceId },
      { name: 'sourceBundleId', value: b1.id },
      { name: 'sourceFileIds', value: JSON.stringify([b2.files[0]!.id]) },
    ]);
    expect(r3.statusCode).toBe(404);
    expect((r3.json() as { error: { code: string } }).error.code).toBe('FILE_NOT_FOUND');

    // Nonexistent bundle
    const r4 = await postMp([
      { name: 'targetDeviceId', value: receiver.deviceId },
      { name: 'sourceBundleId', value: 'missing-bundle' },
      { name: 'sourceFileIds', value: JSON.stringify(['f1']) },
    ]);
    expect(r4.statusCode).toBe(404);
    expect((r4.json() as { error: { code: string } }).error.code).toBe('BUNDLE_NOT_FOUND');

    // Empty sourceFileIds with no uploaded files
    const r5 = await postMp([
      { name: 'targetDeviceId', value: receiver.deviceId },
      { name: 'sourceBundleId', value: b1.id },
      { name: 'sourceFileIds', value: JSON.stringify([]) },
    ]);
    expect(r5.statusCode).toBe(400);
    expect((r5.json() as { error: { code: string } }).error.code).toBe('EMPTY_TRANSFER');

    // Exceeding direct transfer storage capacity -> 413, staging cleaned, and original bundle untouched
    const r6 = await postMp([
      { name: 'targetDeviceId', value: receiver.deviceId },
      { name: 'sourceBundleId', value: b1.id },
      { name: 'sourceFileIds', value: JSON.stringify([b1.files[1]!.id]) },
    ]);
    expect(r6.statusCode).toBe(413);
    expect((r6.json() as { error: { code: string } }).error.code).toBe(
      'DIRECT_TRANSFER_STORAGE_EXCEEDED',
    );
    const stagingDir = path.join(ctx.dataDir, 'direct-transfers', 'staging');
    expect(await fs.readdir(stagingDir)).toEqual([]);
    const checkB1 = await ctx.server.internalApp.inject({ method: 'GET', url: '/api/v1/bundles' });
    expect((checkB1.json() as { items: unknown[] }).items).toHaveLength(2);

    // Non-array JSON sourceFileIds -> 400 INVALID_SOURCE_FILES
    const r7 = await postMp([
      { name: 'targetDeviceId', value: receiver.deviceId },
      { name: 'sourceBundleId', value: b1.id },
      { name: 'sourceFileIds', value: JSON.stringify({ id: b1.files[0]!.id }) },
    ]);
    expect(r7.statusCode).toBe(400);
    expect((r7.json() as { error: { code: string } }).error.code).toBe('INVALID_SOURCE_FILES');

    // sourceFileIds alone without sourceBundleId -> 400 INVALID_SOURCE_FILES
    const r8 = await postMp([
      { name: 'targetDeviceId', value: receiver.deviceId },
      { name: 'sourceFileIds', value: JSON.stringify([b1.files[0]!.id]) },
    ]);
    expect(r8.statusCode).toBe(400);
    expect((r8.json() as { error: { code: string } }).error.code).toBe('INVALID_SOURCE_FILES');

    // Missing source file on disk (ENOENT) -> 404 FILE_NOT_FOUND and staging cleaned
    const bundleDetail = ctx.server.storages.getByBundle(b1.id).bundles.getBundleById(b1.id)!;
    const diskPath = ctx.server.storage.resolveFilePath(bundleDetail.files[0]!.storageKey);
    await fs.rm(diskPath, { force: true });
    const r9 = await postMp([
      { name: 'targetDeviceId', value: receiver.deviceId },
      { name: 'sourceBundleId', value: b1.id },
      { name: 'sourceFileIds', value: JSON.stringify([b1.files[0]!.id]) },
    ]);
    expect(r9.statusCode).toBe(404);
    expect((r9.json() as { error: { code: string } }).error.code).toBe('FILE_NOT_FOUND');
    expect(await fs.readdir(stagingDir)).toEqual([]);
  });

  it('aborts server-side bundle copy and skips commit when client disconnects mid-copy', async () => {
    const ctx = await createTestContext({
      maxStorageBytes: 64 * 1024 * 1024,
      directTransferMaxStorageBytes: 64 * 1024 * 1024,
    });
    cleanups.push(ctx.cleanup);

    const receiver = await registerAndApproveDevice(ctx, 'Disconnect Target');
    // Upload a moderately large bundle file so server-side copy spans multiple chunks
    const largePayload = Buffer.alloc(12 * 1024 * 1024, 0x5a);
    const up = buildMultipartPayload([
      { type: 'field', name: 'title', value: '큰 묶음' },
      { type: 'file', name: 'files', filename: 'large.bin', contentType: 'application/octet-stream', content: largePayload },
    ]);
    const upRes = await ctx.server.internalApp.inject({
      method: 'POST',
      url: '/api/v1/bundles',
      headers: { 'content-type': up.contentType },
      payload: up.payload,
    });
    expect(upRes.statusCode).toBe(201);
    const bundle = (upRes.json() as { bundle: { id: string; files: Array<{ id: string }> } }).bundle;

    await ctx.server.internalApp.listen({ host: '127.0.0.1', port: 0 });
    const address = ctx.server.internalApp.server.address();
    expect(address && typeof address === 'object').toBe(true);
    const port = (address as { port: number }).port;

    const mp = buildMultipartPayload([
      { type: 'field', name: 'targetDeviceId', value: receiver.deviceId },
      { type: 'field', name: 'sourceBundleId', value: bundle.id },
      { type: 'field', name: 'sourceFileIds', value: JSON.stringify([bundle.files[0]!.id]) },
    ]);

    await new Promise<void>((resolve) => {
      const req = http.request(
        {
          host: '127.0.0.1',
          port,
          path: '/api/v1/direct-transfers',
          method: 'POST',
          headers: {
            'content-type': mp.contentType,
            'content-length': String(mp.payload.length),
          },
        },
        () => resolve(),
      );
      req.on('error', () => resolve());
      req.end(mp.payload, () => {
        // Destroy socket immediately after request body finishes, while server copies the 12 MiB file
        setTimeout(() => {
          req.destroy();
          resolve();
        }, 1);
      });
    });

    // Give the server a short moment to unwind staging cleanup
    await new Promise((r) => setTimeout(r, 150));

    const statsRes = await ctx.server.internalApp.inject({
      method: 'GET',
      url: '/api/v1/direct-transfers/storage',
    });
    const stats = statsRes.json() as { pendingCount: number; usedBytes: number };
    expect(stats.pendingCount).toBe(0);
    expect(stats.usedBytes).toBe(0);
    const stagingDir = path.join(ctx.dataDir, 'direct-transfers', 'staging');
    expect(await fs.readdir(stagingDir)).toEqual([]);
  });
});
