import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { AuthFailureRateLimiter } from '../src/auth/authFailureRateLimiter.js';
import type { BundleDto, PublicDeviceDto } from '../src/types.js';
import {
  type TestContext,
  buildMultipartPayload,
  createTestContext,
  generateP256KeyPair,
  signRequestHeaders,
} from './helpers.js';
import { DEFAULT_STORAGE_ID } from '../src/storage/storageRegistry.js';

const contexts: TestContext[] = [];

async function setupContext(overrides: Parameters<typeof createTestContext>[0] = {}) {
  const ctx = await createTestContext(overrides);
  contexts.push(ctx);
  return ctx;
}

afterEach(async () => {
  while (contexts.length > 0) {
    const ctx = contexts.pop()!;
    await ctx.cleanup();
  }
});

describe('Physical listener isolation, ECDSA device whitelist, signature/replay checks, and rate limit', () => {
  it('physically separates internal (web static + admin + shared) and external (register + signed shared only) listeners', async () => {
    const tmpCtx = await setupContext();
    const webDir = path.join(tmpCtx.tempDir, 'web-dist');
    await fs.mkdir(webDir, { recursive: true });
    await fs.writeFile(path.join(webDir, 'index.html'), '<html><body>ArielDrop Web</body></html>');
    await fs.writeFile(path.join(webDir, 'app.js'), 'console.log("arieldrop");');

    const ctx = await setupContext({ webDistDir: webDir });

    // Internal listener exposes healthz, web static + SPA fallback, admin API, and unauthenticated shared API
    expect((await ctx.server.internalApp.inject({ method: 'GET', url: '/healthz' })).json()).toEqual({
      ok: true,
      listener: 'internal',
    });

    const webIndex = await ctx.server.internalApp.inject({ method: 'GET', url: '/' });
    expect(webIndex.statusCode).toBe(200);
    expect(webIndex.body).toContain('ArielDrop Web');

    const spaRoute = await ctx.server.internalApp.inject({ method: 'GET', url: '/bundles/123' });
    expect(spaRoute.statusCode).toBe(200);
    expect(spaRoute.body).toContain('ArielDrop Web');

    const webAsset = await ctx.server.internalApp.inject({ method: 'GET', url: '/app.js' });
    expect(webAsset.statusCode).toBe(200);
    expect(webAsset.body).toContain('arieldrop');

    // Missing static assets or /assets/* must return 404 JSON rather than SPA index.html
    const missingAsset = await ctx.server.internalApp.inject({
      method: 'GET',
      url: '/assets/missing-chunk.js',
    });
    expect(missingAsset.statusCode).toBe(404);
    expect(
      (await ctx.server.internalApp.inject({ method: 'GET', url: '/favicon.ico' })).statusCode,
    ).toBe(404);
    expect((await ctx.server.internalApp.inject({ method: 'GET', url: '/api' })).statusCode).toBe(
      404,
    );

    const internalAdmin = await ctx.server.internalApp.inject({
      method: 'GET',
      url: '/api/v1/admin/devices',
    });
    expect(internalAdmin.statusCode).toBe(200);

    const internalShared = await ctx.server.internalApp.inject({
      method: 'GET',
      url: '/api/v1/bundles',
    });
    expect(internalShared.statusCode).toBe(200);

    // External listener NEVER exposes web static files or admin API (returns 404)
    expect((await ctx.server.externalApp.inject({ method: 'GET', url: '/healthz' })).json()).toEqual({
      ok: true,
      listener: 'external',
    });
    expect((await ctx.server.externalApp.inject({ method: 'GET', url: '/' })).statusCode).toBe(404);
    expect((await ctx.server.externalApp.inject({ method: 'GET', url: '/index.html' })).statusCode).toBe(
      404,
    );
    expect((await ctx.server.externalApp.inject({ method: 'GET', url: '/app.js' })).statusCode).toBe(404);
    expect(
      (await ctx.server.externalApp.inject({ method: 'GET', url: '/api/v1/admin/devices' })).statusCode,
    ).toBe(404);
    expect(
      (
        await ctx.server.externalApp.inject({
          method: 'POST',
          url: '/api/v1/admin/devices/fake/approve',
        })
      ).statusCode,
    ).toBe(404);
    expect(
      (
        await ctx.server.externalApp.inject({
          method: 'POST',
          url: '/api/v1/admin/devices/fake/revoke',
        })
      ).statusCode,
    ).toBe(404);

    // External shared API blocks unauthenticated callers with 401
    const extUnauth = await ctx.server.externalApp.inject({ method: 'GET', url: '/api/v1/bundles' });
    expect(extUnauth.statusCode).toBe(401);
  });

  it('enforces full device lifecycle: PENDING -> APPROVED -> REVOKED and preserves REVOKED on re-register', async () => {
    const ctx = await setupContext();
    const kp = generateP256KeyPair();
    const nowSec = () => Math.floor(ctx.nowMs() / 1000);

    // 1. Register via external listener -> 201 PENDING
    const regRes = await ctx.server.externalApp.inject({
      method: 'POST',
      url: '/api/v1/devices/register',
      payload: { name: 'Galaxy S25', model: 'SM-S931N', publicKey: kp.publicKeyDerBase64 },
    });
    expect(regRes.statusCode).toBe(201);
    const regBody = regRes.json<{ device: PublicDeviceDto; alreadyRegistered: boolean }>();
    expect(regBody.alreadyRegistered).toBe(false);
    expect(regBody.device.status).toBe('PENDING');
    const deviceId = regBody.device.id;

    // Re-registering same key (in PEM format) returns existing device without duplicate
    const reRegRes = await ctx.server.externalApp.inject({
      method: 'POST',
      url: '/api/v1/devices/register',
      payload: { name: 'Other Name', publicKey: kp.publicKeyPem },
    });
    expect(reRegRes.statusCode).toBe(200);
    expect(reRegRes.json<{ device: PublicDeviceDto; alreadyRegistered: boolean }>().alreadyRegistered).toBe(
      true,
    );
    expect(reRegRes.json<{ device: PublicDeviceDto }>().device.id).toBe(deviceId);

    // 2. PENDING device can check /devices/me, but is blocked (403) from shared APIs
    const mePendingRes = await ctx.server.externalApp.inject({
      method: 'GET',
      url: '/api/v1/devices/me',
      headers: signRequestHeaders({
        deviceId,
        privateKey: kp.privateKey,
        method: 'GET',
        url: '/api/v1/devices/me',
        timestampSec: nowSec(),
      }),
    });
    expect(mePendingRes.statusCode).toBe(200);
    expect(mePendingRes.json<{ device: PublicDeviceDto }>().device.status).toBe('PENDING');

    const pendingBundlesRes = await ctx.server.externalApp.inject({
      method: 'GET',
      url: '/api/v1/bundles',
      headers: signRequestHeaders({
        deviceId,
        privateKey: kp.privateKey,
        method: 'GET',
        url: '/api/v1/bundles',
        timestampSec: nowSec(),
      }),
    });
    expect(pendingBundlesRes.statusCode).toBe(403);
    expect(pendingBundlesRes.json<{ error: { code: string } }>().error.code).toBe('DEVICE_PENDING');

    // 3. Approve on internal admin API
    const approveRes = await ctx.server.internalApp.inject({
      method: 'POST',
      url: `/api/v1/admin/devices/${deviceId}/approve`,
      headers: { 'x-ariel-admin': '1' },
    });
    expect(approveRes.statusCode).toBe(200);
    expect(approveRes.json<{ device: PublicDeviceDto }>().device.status).toBe('APPROVED');

    // 4. APPROVED device uploads multipart bundle with UNSIGNED-PAYLOAD signature and downloads/deletes
    const mp = buildMultipartPayload([
      { type: 'field', name: 'title', value: '앱 업로드 묶음' },
      { type: 'file', filename: 'mobile.txt', content: 'from-android' },
    ]);
    const uploadRes = await ctx.server.externalApp.inject({
      method: 'POST',
      url: '/api/v1/bundles',
      headers: {
        'content-type': mp.contentType,
        ...signRequestHeaders({
          deviceId,
          privateKey: kp.privateKey,
          method: 'POST',
          url: '/api/v1/bundles',
          timestampSec: nowSec(),
          unsignedPayload: true,
        }),
      },
      payload: mp.payload,
    });
    expect(uploadRes.statusCode).toBe(201);
    const uploadedBundle = uploadRes.json<{ bundle: BundleDto }>().bundle;
    expect(uploadedBundle.uploadedByDeviceId).toBe(deviceId);

    // Query bundles with query string signed accurately
    const listUrl = '/api/v1/bundles?limit=10&offset=0';
    const listRes = await ctx.server.externalApp.inject({
      method: 'GET',
      url: listUrl,
      headers: signRequestHeaders({
        deviceId,
        privateKey: kp.privateKey,
        method: 'GET',
        url: listUrl,
        timestampSec: nowSec(),
      }),
    });
    expect(listRes.statusCode).toBe(200);
    expect(listRes.json<{ total: number }>().total).toBe(1);

    // Non-multipart JSON body signed with exact preParsing raw bytes SHA-256
    const rawJsonBody = '{  "reason" :  "cleanup"  }';
    const deleteUrl = `/api/v1/bundles/${uploadedBundle.id}`;

    // Reject UNSIGNED-PAYLOAD on non-multipart request (application/json)
    const badUnsignedDel = await ctx.server.externalApp.inject({
      method: 'DELETE',
      url: deleteUrl,
      headers: {
        'content-type': 'application/json',
        ...signRequestHeaders({
          deviceId,
          privateKey: kp.privateKey,
          method: 'DELETE',
          url: deleteUrl,
          timestampSec: nowSec(),
          unsignedPayload: true,
        }),
      },
      payload: rawJsonBody,
    });
    expect(badUnsignedDel.statusCode).toBe(401);
    expect(badUnsignedDel.json<{ error: { code: string } }>().error.code).toBe('AUTHENTICATION_FAILED');

    // Reject UNSIGNED-PAYLOAD on non-multipart route even with spoofed multipart/form-data Content-Type
    const spoofedMultipartDel = await ctx.server.externalApp.inject({
      method: 'DELETE',
      url: deleteUrl,
      headers: {
        'content-type': 'multipart/form-data; boundary=fake',
        ...signRequestHeaders({
          deviceId,
          privateKey: kp.privateKey,
          method: 'DELETE',
          url: deleteUrl,
          timestampSec: nowSec(),
          unsignedPayload: true,
        }),
      },
      payload: '--fake--\r\n',
    });
    expect(spoofedMultipartDel.statusCode).toBe(401);

    // Reject malformed Content-Type prefix (multipart/form-data-evil) on POST /api/v1/bundles
    const malformedCtUpload = await ctx.server.externalApp.inject({
      method: 'POST',
      url: '/api/v1/bundles',
      headers: {
        'content-type': 'multipart/form-data-evil; boundary=fake',
        ...signRequestHeaders({
          deviceId,
          privateKey: kp.privateKey,
          method: 'POST',
          url: '/api/v1/bundles',
          timestampSec: nowSec(),
          unsignedPayload: true,
        }),
      },
      payload: '--fake--\r\n',
    });
    expect(malformedCtUpload.statusCode).toBe(415);

    // Reject signature computed over re-serialized JSON instead of raw bytes
    const resigMismatch = await ctx.server.externalApp.inject({
      method: 'DELETE',
      url: deleteUrl,
      headers: {
        'content-type': 'application/json',
        ...signRequestHeaders({
          deviceId,
          privateKey: kp.privateKey,
          method: 'DELETE',
          url: deleteUrl,
          timestampSec: nowSec(),
          body: JSON.stringify(JSON.parse(rawJsonBody)),
        }),
      },
      payload: rawJsonBody,
    });
    expect(resigMismatch.statusCode).toBe(401);

    // Accept signature computed over exact raw bytes
    const validRawDel = await ctx.server.externalApp.inject({
      method: 'DELETE',
      url: deleteUrl,
      headers: {
        'content-type': 'application/json',
        ...signRequestHeaders({
          deviceId,
          privateKey: kp.privateKey,
          method: 'DELETE',
          url: deleteUrl,
          timestampSec: nowSec(),
          body: rawJsonBody,
        }),
      },
      payload: rawJsonBody,
    });
    expect(validRawDel.statusCode).toBe(200);

    // 5. Revoke on internal admin API -> immediately blocked on next request
    const revokeRes = await ctx.server.internalApp.inject({
      method: 'POST',
      url: `/api/v1/admin/devices/${deviceId}/revoke`,
      headers: { 'x-ariel-admin': '1' },
    });
    expect(revokeRes.statusCode).toBe(200);
    expect(revokeRes.json<{ device: PublicDeviceDto }>().device.status).toBe('REVOKED');

    const revokedReq = await ctx.server.externalApp.inject({
      method: 'GET',
      url: '/api/v1/storage',
      headers: signRequestHeaders({
        deviceId,
        privateKey: kp.privateKey,
        method: 'GET',
        url: '/api/v1/storage',
        timestampSec: nowSec(),
      }),
    });
    expect(revokedReq.statusCode).toBe(403);
    expect(revokedReq.json<{ error: { code: string } }>().error.code).toBe('DEVICE_REVOKED');

    const revokedMe = await ctx.server.externalApp.inject({
      method: 'GET',
      url: '/api/v1/devices/me',
      headers: signRequestHeaders({
        deviceId,
        privateKey: kp.privateKey,
        method: 'GET',
        url: '/api/v1/devices/me',
        timestampSec: nowSec(),
      }),
    });
    expect(revokedMe.statusCode).toBe(403);

    // Re-registering revoked key MUST NOT reset status to PENDING
    const reRegRevoked = await ctx.server.externalApp.inject({
      method: 'POST',
      url: '/api/v1/devices/register',
      payload: { name: 'Sneaky Re-register', publicKey: kp.publicKeyPem },
    });
    expect(reRegRevoked.statusCode).toBe(200);
    expect(reRegRevoked.json<{ device: PublicDeviceDto }>().device.status).toBe('REVOKED');
  });

  it('rejects expired timestamps (>60s), nonce reuse, invalid signatures, and does not burn nonces on bad signatures', async () => {
    const ctx = await setupContext();
    const kp = generateP256KeyPair();
    const nowSec = () => Math.floor(ctx.nowMs() / 1000);

    const reg = await ctx.server.externalApp.inject({
      method: 'POST',
      url: '/api/v1/devices/register',
      payload: { name: 'Pixel', publicKey: kp.publicKeyPem },
    });
    const deviceId = reg.json<{ device: PublicDeviceDto }>().device.id;
    await ctx.server.internalApp.inject({
      method: 'POST',
      url: `/api/v1/admin/devices/${deviceId}/approve`,
      headers: { 'x-ariel-admin': '1' },
    });

    // -61s and +61s rejected
    for (const delta of [-61, 61]) {
      const res = await ctx.server.externalApp.inject({
        method: 'GET',
        url: '/api/v1/storage',
        headers: signRequestHeaders({
          deviceId,
          privateKey: kp.privateKey,
          method: 'GET',
          url: '/api/v1/storage',
          timestampSec: nowSec() + delta,
        }),
      });
      expect(res.statusCode).toBe(401);
      expect(res.json<{ error: { code: string } }>().error.code).toBe('TIMESTAMP_EXPIRED');
    }

    // Exact boundary +60s and -60s accepted
    for (const delta of [-60, 60]) {
      const res = await ctx.server.externalApp.inject({
        method: 'GET',
        url: '/api/v1/storage',
        headers: signRequestHeaders({
          deviceId,
          privateKey: kp.privateKey,
          method: 'GET',
          url: '/api/v1/storage',
          timestampSec: nowSec() + delta,
        }),
      });
      expect(res.statusCode).toBe(200);
    }

    // Bad signature with a chosen nonce MUST NOT burn that nonce
    const sharedNonce = 'reusable-until-verified-1234';
    const badSigHeaders = signRequestHeaders({
      deviceId,
      privateKey: kp.privateKey,
      method: 'GET',
      url: '/api/v1/storage',
      timestampSec: nowSec(),
      nonce: sharedNonce,
    });
    badSigHeaders['x-signature'] = Buffer.from('corrupted-signature').toString('base64');

    const badRes = await ctx.server.externalApp.inject({
      method: 'GET',
      url: '/api/v1/storage',
      headers: badSigHeaders,
    });
    expect(badRes.statusCode).toBe(401);
    expect(badRes.json<{ error: { code: string } }>().error.code).toBe('AUTHENTICATION_FAILED');

    // Valid signature with same nonce succeeds once
    const goodHeaders = signRequestHeaders({
      deviceId,
      privateKey: kp.privateKey,
      method: 'GET',
      url: '/api/v1/storage',
      timestampSec: nowSec(),
      nonce: sharedNonce,
    });
    const firstGood = await ctx.server.externalApp.inject({
      method: 'GET',
      url: '/api/v1/storage',
      headers: goodHeaders,
    });
    expect(firstGood.statusCode).toBe(200);

    // Replaying exact same signed request fails with NONCE_REUSED
    const replayRes = await ctx.server.externalApp.inject({
      method: 'GET',
      url: '/api/v1/storage',
      headers: goodHeaders,
    });
    expect(replayRes.statusCode).toBe(401);
    expect(replayRes.json<{ error: { code: string } }>().error.code).toBe('NONCE_REUSED');
  });

  it('rate-limits device registration API without affecting authenticated shared endpoints', async () => {
    const ctx = await setupContext({
      registerRateLimitMax: 3,
      registerRateLimitWindowMs: 60_000,
    });

    const firstKp = generateP256KeyPair();
    const firstReg = await ctx.server.externalApp.inject({
      method: 'POST',
      url: '/api/v1/devices/register',
      payload: { name: 'Dev 1', publicKey: firstKp.publicKeyPem },
    });
    expect(firstReg.statusCode).toBe(201);
    const deviceId = firstReg.json<{ device: PublicDeviceDto }>().device.id;

    // 2nd and 3rd registration calls succeed
    for (let i = 2; i <= 3; i += 1) {
      const kp = generateP256KeyPair();
      const res = await ctx.server.externalApp.inject({
        method: 'POST',
        url: '/api/v1/devices/register',
        payload: { name: `Dev ${i}`, publicKey: kp.publicKeyPem },
      });
      expect(res.statusCode).toBe(201);
    }

    // 4th registration call hits 429 rate limit
    const fourthKp = generateP256KeyPair();
    const rateLimited = await ctx.server.externalApp.inject({
      method: 'POST',
      url: '/api/v1/devices/register',
      payload: { name: 'Dev 4', publicKey: fourthKp.publicKeyPem },
    });
    expect(rateLimited.statusCode).toBe(429);

    // Shared authenticated endpoint is unaffected by registration rate limit
    await ctx.server.internalApp.inject({
      method: 'POST',
      url: `/api/v1/admin/devices/${deviceId}/approve`,
      headers: { 'x-ariel-admin': '1' },
    });
    const storageRes = await ctx.server.externalApp.inject({
      method: 'GET',
      url: '/api/v1/storage',
      headers: signRequestHeaders({
        deviceId,
        privateKey: firstKp.privateKey,
        method: 'GET',
        url: '/api/v1/storage',
        timestampSec: Math.floor(ctx.nowMs() / 1000),
      }),
    });
    expect(storageRes.statusCode).toBe(200);
  });

  it('prevents X-Forwarded-For spoofing bypass of registration rate limit under TRUST_PROXY=1', async () => {
    const ctx = await setupContext({
      trustProxy: 1,
      registerRateLimitMax: 2,
      registerRateLimitWindowMs: 60_000,
    });

    // Attacker spoofs leftmost X-Forwarded-For on every request while reverse proxy appends real IP 198.51.100.7
    for (let i = 1; i <= 2; i += 1) {
      const kp = generateP256KeyPair();
      const res = await ctx.server.externalApp.inject({
        method: 'POST',
        url: '/api/v1/devices/register',
        headers: { 'x-forwarded-for': `203.0.113.${i}, 198.51.100.7` },
        payload: { name: `Spoof ${i}`, publicKey: kp.publicKeyPem },
      });
      expect(res.statusCode).toBe(201);
    }

    const blocked = await ctx.server.externalApp.inject({
      method: 'POST',
      url: '/api/v1/devices/register',
      headers: { 'x-forwarded-for': '203.0.113.99, 198.51.100.7' },
      payload: { name: 'Spoof 3', publicKey: generateP256KeyPair().publicKeyPem },
    });
    expect(blocked.statusCode).toBe(429);
  });

  it('rate-limits /devices/me, isolates its NonceStore, hides device status from unsigned callers, and blocks mid-upload revocation/deletion', async () => {
    const ctx = await setupContext({
      deviceMeRateLimitMax: 2,
      deviceMeRateLimitWindowMs: 60_000,
    });
    const pendingKp = generateP256KeyPair();
    const approvedKp = generateP256KeyPair();
    const revokedKp = generateP256KeyPair();
    const nowSec = () => Math.floor(ctx.nowMs() / 1000);

    const regPending = (
      await ctx.server.externalApp.inject({
        method: 'POST',
        url: '/api/v1/devices/register',
        payload: { name: 'Pending', publicKey: pendingKp.publicKeyPem },
      })
    ).json<{ device: PublicDeviceDto }>().device;

    const regApproved = (
      await ctx.server.externalApp.inject({
        method: 'POST',
        url: '/api/v1/devices/register',
        payload: { name: 'Approved', publicKey: approvedKp.publicKeyPem },
      })
    ).json<{ device: PublicDeviceDto }>().device;
    await ctx.server.internalApp.inject({
      method: 'POST',
      url: `/api/v1/admin/devices/${regApproved.id}/approve`,
      headers: { 'x-ariel-admin': '1' },
    });

    const regRevoked = (
      await ctx.server.externalApp.inject({
        method: 'POST',
        url: '/api/v1/devices/register',
        payload: { name: 'Revoked', publicKey: revokedKp.publicKeyPem },
      })
    ).json<{ device: PublicDeviceDto }>().device;
    await ctx.server.internalApp.inject({
      method: 'POST',
      url: `/api/v1/admin/devices/${regRevoked.id}/revoke`,
      headers: { 'x-ariel-admin': '1' },
    });

    // Unauthenticated fake signature MUST return identical 401 AUTHENTICATION_FAILED across unknown/PENDING/APPROVED/REVOKED
    for (const targetId of ['non-existent-id', regPending.id, regApproved.id, regRevoked.id]) {
      const probe = await ctx.server.externalApp.inject({
        method: 'GET',
        url: '/api/v1/storage',
        headers: {
          'x-device-id': targetId,
          'x-timestamp': String(nowSec()),
          'x-nonce': `probe-nonce-${targetId.slice(0, 8)}`,
          'x-signature': Buffer.from('fake-sig').toString('base64'),
        },
      });
      expect(probe.statusCode).toBe(401);
      expect(probe.json<{ error: { code: string } }>().error.code).toBe('AUTHENTICATION_FAILED');
    }

    // /devices/me uses its own NonceStore (isolated from approved shared API NonceStore) and enforces rate limit
    for (let i = 0; i < 2; i += 1) {
      const meRes = await ctx.server.externalApp.inject({
        method: 'GET',
        url: '/api/v1/devices/me',
        headers: signRequestHeaders({
          deviceId: regPending.id,
          privateKey: pendingKp.privateKey,
          method: 'GET',
          url: '/api/v1/devices/me',
          timestampSec: nowSec(),
        }),
      });
      expect(meRes.statusCode).toBe(200);
    }
    expect(ctx.server.deviceMeNonceStore.size()).toBe(2);
    expect(ctx.server.nonceStore.size()).toBe(0);

    const meLimited = await ctx.server.externalApp.inject({
      method: 'GET',
      url: '/api/v1/devices/me',
      headers: signRequestHeaders({
        deviceId: regPending.id,
        privateKey: pendingKp.privateKey,
        method: 'GET',
        url: '/api/v1/devices/me',
        timestampSec: nowSec(),
      }),
    });
    expect(meLimited.statusCode).toBe(429);

    // Mid-upload revocation and deletion MUST reject commit with 403 DEVICE_REVOKED (not 201 and not 500 FK error)
    const { Readable } = await import('node:stream');
    const session1 = await ctx.server.storage.createStagingSession(DEFAULT_STORAGE_ID);
    await session1.stageFileStream({
      stream: Readable.from([Buffer.from('in-flight-data')]),
      originalName: 'flight.txt',
      mimeType: 'text/plain',
    });
    ctx.server.db.revokeDevice(regApproved.id, Date.now());
    await expect(
      ctx.server.storage.commitBundle({
        stagingSession: session1,
        storageId: DEFAULT_STORAGE_ID,
        title: 'should-fail',
        memo: null,
        tags: [],
        uploadedByDeviceId: regApproved.id,
        viewerId: null,
      }),
    ).rejects.toMatchObject({ statusCode: 403, code: 'DEVICE_REVOKED' });

    const session2 = await ctx.server.storage.createStagingSession(DEFAULT_STORAGE_ID);
    await session2.stageFileStream({
      stream: Readable.from([Buffer.from('in-flight-deleted')]),
      originalName: 'flight2.txt',
      mimeType: 'text/plain',
    });
    ctx.server.db.deleteDevice(regApproved.id);
    await expect(
      ctx.server.storage.commitBundle({
        stagingSession: session2,
        storageId: DEFAULT_STORAGE_ID,
        title: 'should-fail-deleted',
        memo: null,
        tags: [],
        uploadedByDeviceId: regApproved.id,
        viewerId: null,
      }),
    ).rejects.toMatchObject({ statusCode: 403, code: 'DEVICE_REVOKED' });

    expect(ctx.server.storages.first().bundles.getBundleCount()).toBe(0);
    expect(await fs.readdir(path.join(ctx.dataDir, 'staging'))).toEqual([]);
  });

  it('allows APPROVED devices to rename themselves via PATCH /api/v1/devices/me without re-approval and blocks PENDING/REVOKED/invalid calls', async () => {
    const ctx = await setupContext();
    const kp = generateP256KeyPair();
    const nowSec = () => Math.floor(ctx.nowMs() / 1000);

    const regRes = await ctx.server.externalApp.inject({
      method: 'POST',
      url: '/api/v1/devices/register',
      payload: { name: 'Old Phone', model: 'SM-S931N', publicKey: kp.publicKeyPem },
    });
    expect(regRes.statusCode).toBe(201);
    const deviceId = regRes.json<{ device: PublicDeviceDto }>().device.id;

    // PENDING device cannot rename itself
    const pendingBody = JSON.stringify({ name: 'Should Fail' });
    const pendingRename = await ctx.server.externalApp.inject({
      method: 'PATCH',
      url: '/api/v1/devices/me',
      headers: {
        'content-type': 'application/json',
        ...signRequestHeaders({
          deviceId,
          privateKey: kp.privateKey,
          method: 'PATCH',
          url: '/api/v1/devices/me',
          timestampSec: nowSec(),
          body: pendingBody,
        }),
      },
      payload: pendingBody,
    });
    expect(pendingRename.statusCode).toBe(403);
    expect(pendingRename.json<{ error: { code: string } }>().error.code).toBe('DEVICE_PENDING');

    // Approve device
    const approveRes = await ctx.server.internalApp.inject({
      method: 'POST',
      url: `/api/v1/admin/devices/${deviceId}/approve`,
      headers: { 'x-ariel-admin': '1' },
    });
    expect(approveRes.statusCode).toBe(200);
    const approvedAt = approveRes.json<{ device: PublicDeviceDto }>().device.approvedAt;

    // Unauthenticated call rejected with 401
    const unauthRename = await ctx.server.externalApp.inject({
      method: 'PATCH',
      url: '/api/v1/devices/me',
      payload: { name: 'No Auth' },
    });
    expect(unauthRename.statusCode).toBe(401);

    // Body hash mismatch rejected with 401
    const rawBody = JSON.stringify({ name: 'Tampered Name' });
    const badBodySig = await ctx.server.externalApp.inject({
      method: 'PATCH',
      url: '/api/v1/devices/me',
      headers: {
        'content-type': 'application/json',
        ...signRequestHeaders({
          deviceId,
          privateKey: kp.privateKey,
          method: 'PATCH',
          url: '/api/v1/devices/me',
          timestampSec: nowSec(),
          body: JSON.stringify({ name: 'Different Name' }),
        }),
      },
      payload: rawBody,
    });
    expect(badBodySig.statusCode).toBe(401);

    // Blank and overly long names rejected with 400
    for (const invalidName of ['   ', 'a'.repeat(101)]) {
      const invalidPayload = JSON.stringify({ name: invalidName });
      const res = await ctx.server.externalApp.inject({
        method: 'PATCH',
        url: '/api/v1/devices/me',
        headers: {
          'content-type': 'application/json',
          ...signRequestHeaders({
            deviceId,
            privateKey: kp.privateKey,
            method: 'PATCH',
            url: '/api/v1/devices/me',
            timestampSec: nowSec(),
            body: invalidPayload,
          }),
        },
        payload: invalidPayload,
      });
      expect(res.statusCode).toBe(400);
      expect(res.json<{ error: { code: string } }>().error.code).toBe('VALIDATION_ERROR');
    }

    // APPROVED device renames itself without losing approval
    const validPayload = JSON.stringify({ name: '  내 갤럭시 S25  ' });
    const renameRes = await ctx.server.externalApp.inject({
      method: 'PATCH',
      url: '/api/v1/devices/me',
      headers: {
        'content-type': 'application/json',
        ...signRequestHeaders({
          deviceId,
          privateKey: kp.privateKey,
          method: 'PATCH',
          url: '/api/v1/devices/me',
          timestampSec: nowSec(),
          body: validPayload,
        }),
      },
      payload: validPayload,
    });
    expect(renameRes.statusCode).toBe(200);
    const renamed = renameRes.json<{ device: PublicDeviceDto }>().device;
    expect(renamed.id).toBe(deviceId);
    expect(renamed.name).toBe('내 갤럭시 S25');
    expect(renamed.status).toBe('APPROVED');
    expect(renamed.approvedAt).toBe(approvedAt);

    // Persisted in GET /api/v1/devices/me and admin device list
    const meRes = await ctx.server.externalApp.inject({
      method: 'GET',
      url: '/api/v1/devices/me',
      headers: signRequestHeaders({
        deviceId,
        privateKey: kp.privateKey,
        method: 'GET',
        url: '/api/v1/devices/me',
        timestampSec: nowSec(),
      }),
    });
    expect(meRes.statusCode).toBe(200);
    expect(meRes.json<{ device: PublicDeviceDto }>().device.name).toBe('내 갤럭시 S25');

    const adminList = await ctx.server.internalApp.inject({
      method: 'GET',
      url: '/api/v1/admin/devices',
    });
    expect(adminList.json<{ items: PublicDeviceDto[] }>().items[0]?.name).toBe('내 갤럭시 S25');

    // Internal listener does not expose PATCH /api/v1/devices/me
    const internalPatch = await ctx.server.internalApp.inject({
      method: 'PATCH',
      url: '/api/v1/devices/me',
      payload: { name: 'Internal' },
    });
    expect(internalPatch.statusCode).toBe(404);

    // Revoked device cannot rename itself
    await ctx.server.internalApp.inject({
      method: 'POST',
      url: `/api/v1/admin/devices/${deviceId}/revoke`,
      headers: { 'x-ariel-admin': '1' },
    });
    const revokedPayload = JSON.stringify({ name: 'Revoked Name' });
    const revokedRename = await ctx.server.externalApp.inject({
      method: 'PATCH',
      url: '/api/v1/devices/me',
      headers: {
        'content-type': 'application/json',
        ...signRequestHeaders({
          deviceId,
          privateKey: kp.privateKey,
          method: 'PATCH',
          url: '/api/v1/devices/me',
          timestampSec: nowSec(),
          body: revokedPayload,
        }),
      },
      payload: revokedPayload,
    });
    expect(revokedRename.statusCode).toBe(403);
    expect(revokedRename.json<{ error: { code: string } }>().error.code).toBe('DEVICE_REVOKED');
  });
});

type TestHeaders = Record<string, string | string[]>;
type ErrorBody = { error: { code: string } };

/** Uses a real socket, where Node exposes repeated header lines through headersDistinct. */
function sendOverSocket(
  baseUrl: string,
  method: string,
  url: string,
  headers: TestHeaders,
): Promise<{ statusCode: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request(new URL(url, baseUrl), { method, headers, agent: false }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (chunk: Buffer) => chunks.push(chunk));
      res.on('end', () =>
        resolve({
          statusCode: res.statusCode ?? 0,
          body: Buffer.concat(chunks).toString('utf8'),
        }),
      );
      res.on('error', reject);
    });
    req.on('error', reject);
    req.end();
  });
}

function registerDevice(ctx: TestContext, name: string, publicKey: string) {
  return ctx.server.externalApp.inject({
    method: 'POST',
    url: '/api/v1/devices/register',
    payload: { name, model: 'SM-S931N', publicKey },
  });
}

describe('Internal listener request origin validation', () => {
  const HOST = '127.0.0.1:8780';
  const mutations = [
    {
      method: 'POST',
      url: '/api/v1/bundles/batch-delete',
      payload: { ids: ['missing'] },
      allowedStatus: 200,
    },
    {
      method: 'PATCH',
      url: '/api/v1/bundles/missing/bookmark',
      payload: { bookmarked: true },
      allowedStatus: 404,
    },
    { method: 'DELETE', url: '/api/v1/bundles/missing', payload: undefined, allowedStatus: 404 },
  ] as const;

  async function expectMutations(ctx: TestContext, headers: TestHeaders, allowed: boolean) {
    for (const { method, url, payload, allowedStatus } of mutations) {
      const res = await ctx.server.internalApp.inject({
        method,
        url,
        headers: { host: HOST, ...headers },
        payload,
      });
      const label = `${method} ${JSON.stringify(headers)}`;
      expect(res.statusCode, label).toBe(allowed ? allowedStatus : 403);
      if (!allowed) {
        expect(res.json<ErrorBody>().error.code, label).toBe('ORIGIN_NOT_ALLOWED');
      }
    }
  }

  it('blocks state-changing requests with a disallowed, empty, or duplicated Sec-Fetch-Site', async () => {
    const ctx = await setupContext();
    for (const value of ['cross-site', 'same-site', '', ['same-origin', 'same-origin']]) {
      await expectMutations(ctx, { 'sec-fetch-site': value }, false);
    }
    // A matching Origin does not override a cross-site signal
    await expectMutations(
      ctx,
      { origin: `http://${HOST}`, 'sec-fetch-site': 'cross-site' },
      false,
    );
    for (const value of ['same-origin', 'none', ' Same-Origin ']) {
      await expectMutations(ctx, { 'sec-fetch-site': value }, true);
    }
  });

  it('blocks state-changing requests with an invalid, mismatched, or duplicated Origin', async () => {
    const ctx = await setupContext();
    for (const origin of [
      'null',
      '',
      'not a url',
      'https://other.example',
      'http://127.0.0.1:9999',
      'http://127.0.0.1',
      `http://${HOST}/path`,
      `http://user@${HOST}`,
      `http://${HOST}?a=1`,
      `http://${HOST}#frag`,
      `http://${HOST}\\evil`,
      'file://local',
      [`http://${HOST}`, `http://${HOST}`],
    ]) {
      await expectMutations(ctx, { origin }, false);
    }
    // Origin is still validated when Sec-Fetch-Site is acceptable
    await expectMutations(
      ctx,
      { origin: 'https://other.example', 'sec-fetch-site': 'same-origin' },
      false,
    );
    await expectMutations(ctx, { origin: `http://${HOST}` }, true);

    for (const host of [
      'user@127.0.0.1:8780',
      '127.0.0.1:8780/path',
      '127.0.0.1:8780\\evil',
      '127.0.0.1:8780 x',
    ]) {
      await expectMutations(ctx, { host, origin: `http://${HOST}` }, false);
    }
  });

  it('compares Origin against the proxied scheme and host, normalizing only default ports', async () => {
    const ctx = await setupContext({ trustProxy: 1 });
    const proxied = {
      'x-forwarded-proto': 'https',
      'x-forwarded-host': 'drop.example.com',
      'sec-fetch-site': 'same-origin',
    };
    await expectMutations(ctx, { ...proxied, origin: 'http://drop.example.com' }, false);
    await expectMutations(
      ctx,
      { ...proxied, 'x-forwarded-proto': 'HTTPS', origin: 'http://drop.example.com' },
      false,
    );
    await expectMutations(ctx, { ...proxied, origin: 'https://drop.example.com:8443' }, false);
    await expectMutations(ctx, { ...proxied, origin: 'https://drop.example.com' }, true);
    await expectMutations(ctx, { ...proxied, origin: 'https://drop.example.com:443' }, true);

    const tailnet = {
      'x-forwarded-proto': 'https',
      'x-forwarded-host': 'tailnet.example.com:8443',
    };
    await expectMutations(
      ctx,
      { ...tailnet, origin: 'https://tailnet.example.com:8443' },
      true,
    );
    await expectMutations(
      ctx,
      { ...tailnet, origin: 'https://tailnet.example.com' },
      false,
    );
  });

  it('allows native clients without browser headers and never restricts GET', async () => {
    const ctx = await setupContext();
    await expectMutations(ctx, {}, true);

    const crossOriginGet = await ctx.server.internalApp.inject({
      method: 'GET',
      url: '/api/v1/bundles',
      headers: { host: HOST, origin: 'https://other.example', 'sec-fetch-site': 'cross-site' },
    });
    expect(crossOriginGet.statusCode).toBe(200);
  });

  it('rejects repeated header lines received over a real connection', async () => {
    const ctx = await setupContext();
    const { internalAddress } = await ctx.server.start();
    const send = (headers: TestHeaders) =>
      sendOverSocket(internalAddress, 'DELETE', '/api/v1/bundles/missing', headers);

    const single = await send({ origin: internalAddress, 'sec-fetch-site': 'same-origin' });
    expect(single.statusCode).toBe(404);

    const duplicates: TestHeaders[] = [
      { origin: [internalAddress, internalAddress] },
      { 'sec-fetch-site': ['same-origin', 'same-origin'] },
    ];
    for (const headers of duplicates) {
      const res = await send(headers);
      expect(res.statusCode).toBe(403);
      expect((JSON.parse(res.body) as ErrorBody).error.code).toBe('ORIGIN_NOT_ALLOWED');
    }
  });
});

describe('Admin API custom header validation', () => {
  it('requires exactly one X-Ariel-Admin: 1 header on approve, revoke, and delete', async () => {
    const ctx = await setupContext();
    const { internalAddress } = await ctx.server.start();
    const registered = await registerDevice(ctx, 'Phone', generateP256KeyPair().publicKeyPem);
    const deviceId = registered.json<{ device: PublicDeviceDto }>().device.id;
    const base = `/api/v1/admin/devices/${deviceId}`;
    const actions = [
      { method: 'POST', url: `${base}/approve` },
      { method: 'POST', url: `${base}/revoke` },
      { method: 'DELETE', url: base },
    ] as const;

    const invalidHeaders: TestHeaders[] = [
      {},
      { 'x-ariel-admin': '0' },
      { 'x-ariel-admin': 'true' },
      { 'x-ariel-admin': '' },
      { 'x-ariel-admin': ['1', '1'] },
    ];
    for (const { method, url } of actions) {
      for (const headers of invalidHeaders) {
        const res = await ctx.server.internalApp.inject({ method, url, headers });
        const label = `${method} ${url} ${JSON.stringify(headers)}`;
        expect(res.statusCode, label).toBe(403);
        expect(res.json<ErrorBody>().error.code, label).toBe('ADMIN_HEADER_REQUIRED');
      }
      const repeated = await sendOverSocket(internalAddress, method, url, {
        'x-ariel-admin': ['1', '1'],
      });
      expect(repeated.statusCode).toBe(403);
      expect((JSON.parse(repeated.body) as ErrorBody).error.code).toBe('ADMIN_HEADER_REQUIRED');
    }

    const listStatuses = async () => {
      const res = await ctx.server.internalApp.inject({
        method: 'GET',
        url: '/api/v1/admin/devices',
      });
      expect(res.statusCode).toBe(200);
      return res.json<{ items: PublicDeviceDto[] }>().items.map((item) => item.status);
    };
    expect(await listStatuses()).toEqual(['PENDING']);

    const expectedStatuses = [['APPROVED'], ['REVOKED'], []];
    for (const [index, { method, url }] of actions.entries()) {
      const res = await ctx.server.internalApp.inject({
        method,
        url,
        headers: { 'x-ariel-admin': '1' },
      });
      expect(res.statusCode).toBe(200);
      expect(await listStatuses()).toEqual(expectedStatuses[index]);
    }
  });
});

describe('Pending device limit and minimal re-registration response', () => {
  it('caps PENDING devices while still allowing re-registration and freeing a slot on approval', async () => {
    const ctx = await setupContext({ maxPendingDevices: 2, registerRateLimitMax: 100 });
    const firstKp = generateP256KeyPair();
    const first = await registerDevice(ctx, 'Dev 1', firstKp.publicKeyPem);
    expect(first.statusCode).toBe(201);
    const second = await registerDevice(ctx, 'Dev 2', generateP256KeyPair().publicKeyPem);
    expect(second.statusCode).toBe(201);

    const thirdKp = generateP256KeyPair();
    const expectLimited = async (publicKey: string) => {
      const res = await registerDevice(ctx, 'Over Limit', publicKey);
      expect(res.statusCode).toBe(429);
      expect(res.json<ErrorBody>().error.code).toBe('PENDING_DEVICES_LIMIT_REACHED');
    };
    await expectLimited(thirdKp.publicKeyPem);
    expect(ctx.server.db.listDevices()).toHaveLength(2);

    const reRegistered = await registerDevice(ctx, 'Dev 1', firstKp.publicKeyPem);
    expect(reRegistered.statusCode).toBe(200);

    const approved = await ctx.server.internalApp.inject({
      method: 'POST',
      url: `/api/v1/admin/devices/${first.json<{ device: PublicDeviceDto }>().device.id}/approve`,
      headers: { 'x-ariel-admin': '1' },
    });
    expect(approved.statusCode).toBe(200);

    expect((await registerDevice(ctx, 'Dev 3', thirdKp.publicKeyPem)).statusCode).toBe(201);
    await expectLimited(generateP256KeyPair().publicKeyPem);
  });

  it('returns the full device on first registration and only five fields on re-registration', async () => {
    const ctx = await setupContext();
    const kp = generateP256KeyPair();
    const created = await registerDevice(ctx, 'Galaxy', kp.publicKeyPem);
    expect(created.statusCode).toBe(201);
    const { device: full } = created.json<{ device: PublicDeviceDto }>();
    expect(Object.keys(full).sort()).toEqual(
      [
        'id',
        'name',
        'model',
        'fingerprint',
        'status',
        'createdAt',
        'approvedAt',
        'revokedAt',
        'lastUsedAt',
        'directReceiveEnabled',
        'hasFcmToken',
      ].sort(),
    );

    const repeated = await registerDevice(ctx, 'Renamed', kp.publicKeyPem);
    expect(repeated.statusCode).toBe(200);
    const body = repeated.json<{ device: Record<string, unknown>; alreadyRegistered: boolean }>();
    expect(body.alreadyRegistered).toBe(true);
    expect(Object.keys(body.device).sort()).toEqual(
      ['id', 'name', 'fingerprint', 'status', 'createdAt'].sort(),
    );
    for (const key of [
      'model',
      'approvedAt',
      'revokedAt',
      'lastUsedAt',
      'directReceiveEnabled',
      'hasFcmToken',
    ]) {
      expect(body.device).not.toHaveProperty(key);
    }
    expect(body.device).toEqual({
      id: full.id,
      name: 'Galaxy',
      fingerprint: full.fingerprint,
      status: 'PENDING',
      createdAt: full.createdAt,
    });
  });
});

describe('Per-IP authentication failure rate limit on the external listener', () => {
  const STORAGE_URL = '/api/v1/storage';
  const limits = { authFailureRateLimitMax: 3, authFailureRateLimitWindowMs: 60_000 };

  async function setupDevice(ctx: TestContext, approve: boolean) {
    const kp = generateP256KeyPair();
    const registered = await registerDevice(ctx, 'Phone', kp.publicKeyPem);
    expect(registered.statusCode).toBe(201);
    const deviceId = registered.json<{ device: PublicDeviceDto }>().device.id;
    if (approve) {
      const approved = await ctx.server.internalApp.inject({
        method: 'POST',
        url: `/api/v1/admin/devices/${deviceId}/approve`,
        headers: { 'x-ariel-admin': '1' },
      });
      expect(approved.statusCode).toBe(200);
    }
    return (url: string) =>
      ctx.server.externalApp.inject({
        method: 'GET',
        url,
        headers: signRequestHeaders({
          deviceId,
          privateKey: kp.privateKey,
          method: 'GET',
          url,
          timestampSec: Math.floor(ctx.nowMs() / 1000),
        }),
      });
  }

  function sendUnsigned(ctx: TestContext, headers: TestHeaders = {}) {
    return ctx.server.externalApp.inject({ method: 'GET', url: STORAGE_URL, headers });
  }

  it('blocks after repeated 401/403 failures without extending the window', async () => {
    const ctx = await setupContext(limits);
    const sendPending = await setupDevice(ctx, false);
    const sendApproved = await setupDevice(ctx, true);
    const startMs = ctx.nowMs();

    expect((await sendUnsigned(ctx)).statusCode).toBe(401);
    expect((await sendPending(STORAGE_URL)).statusCode).toBe(403);
    expect((await sendUnsigned(ctx)).statusCode).toBe(401);

    const expectBlocked = async (retryAfter: string) => {
      const res = await sendUnsigned(ctx);
      expect(res.statusCode).toBe(429);
      expect(res.json<ErrorBody>().error.code).toBe('AUTH_FAILURE_RATE_LIMIT_EXCEEDED');
      expect(res.headers['retry-after']).toBe(retryAfter);
    };
    await expectBlocked('60');
    // Blocked IP is rejected in onRequest before preParsing / JSON body parsing runs
    const blockedPost = await ctx.server.externalApp.inject({
      method: 'POST',
      url: '/api/v1/bundles/batch-delete',
      headers: { 'content-type': 'application/json' },
      payload: '{malformed-json',
    });
    expect(blockedPost.statusCode).toBe(429);
    expect(blockedPost.json<ErrorBody>().error.code).toBe('AUTH_FAILURE_RATE_LIMIT_EXCEEDED');
    ctx.setNowMs(startMs + 30_000);
    await expectBlocked('30');
    ctx.setNowMs(startMs + 59_999);
    await expectBlocked('1');

    ctx.setNowMs(startMs + 60_000);
    expect((await sendApproved(STORAGE_URL)).statusCode).toBe(200);
    expect((await sendUnsigned(ctx)).statusCode).toBe(401);
  });

  it('keys the limit on the proxy-appended address, ignoring spoofed X-Forwarded-For entries', async () => {
    const ctx = await setupContext({ ...limits, trustProxy: 1 });
    for (let i = 1; i <= 3; i += 1) {
      const res = await sendUnsigned(ctx, { 'x-forwarded-for': `203.0.113.${i}, 198.51.100.7` });
      expect(res.statusCode).toBe(401);
    }

    const blocked = await sendUnsigned(ctx, { 'x-forwarded-for': '203.0.113.99, 198.51.100.7' });
    expect(blocked.statusCode).toBe(429);
    expect(blocked.json<ErrorBody>().error.code).toBe('AUTH_FAILURE_RATE_LIMIT_EXCEEDED');

    const otherClient = await sendUnsigned(ctx, { 'x-forwarded-for': '203.0.113.1, 198.51.100.8' });
    expect(otherClient.statusCode).toBe(401);
  });

  it('does not count successful requests or route errors as authentication failures', async () => {
    const ctx = await setupContext(limits);
    const send = await setupDevice(ctx, true);

    for (let i = 0; i < 12; i += 1) {
      expect((await send(STORAGE_URL)).statusCode).toBe(200);
    }
    for (let i = 0; i < 5; i += 1) {
      const missing = await send('/api/v1/bundles/missing');
      expect(missing.statusCode).toBe(404);
      expect(missing.json<ErrorBody>().error.code).toBe('BUNDLE_NOT_FOUND');
    }
    expect(ctx.server.authFailureRateLimiter.size()).toBe(0);
    expect((await send(STORAGE_URL)).statusCode).toBe(200);
  });

  it('bounds tracked keys by pruning expired records before evicting the oldest', () => {
    let now = 0;
    const limiter = new AuthFailureRateLimiter({
      maxFailures: 1,
      windowMs: 1_000,
      maxEntries: 2,
      nowProvider: () => now,
    });
    limiter.recordFailure('a');
    now = 500;
    limiter.recordFailure('b');
    limiter.recordFailure('c');
    expect(limiter.size()).toBe(2);
    expect(limiter.check('a')).toEqual({ allowed: true });
    expect(limiter.check('b')).toEqual({ allowed: false, retryAfterSec: 1 });
    expect(limiter.check('c')).toEqual({ allowed: false, retryAfterSec: 1 });

    now = 1_500;
    limiter.recordFailure('d');
    expect(limiter.size()).toBe(1);
    limiter.clear();
    expect(limiter.size()).toBe(0);
  });
});
