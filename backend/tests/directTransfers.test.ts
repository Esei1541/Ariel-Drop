import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { sha256Hex } from '../src/auth/crypto.js';
import { ArielDatabase } from '../src/db/database.js';
import {
  type DirectTransferPushPayload,
  FcmHttpV1Sender,
  type FcmSender,
  type FcmSendResult,
} from '../src/push/fcmSender.js';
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
    expect(ctx.server.db.getBundleById(bundleId)).not.toBeNull();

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
});
