import fs from 'node:fs/promises';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { sha256Hex } from '../src/auth/crypto.js';
import type { PublicDeviceDto } from '../src/types.js';
import {
  type TestContext,
  createTestContext,
  generateP256KeyPair,
  signRequestHeaders,
} from './helpers.js';

const contexts: TestContext[] = [];

async function setupContext(overrides: Parameters<typeof createTestContext>[0] = {}) {
  const ctx = await createTestContext(overrides);
  contexts.push(ctx);
  return ctx;
}

async function writeRelease(
  releaseDir: string,
  options: {
    versionCode?: number;
    versionName?: string;
    fileName?: string;
    content?: Buffer;
    changelog?: string | null;
    publishedAt?: number;
    manifestOverride?: Record<string, unknown>;
  } = {},
) {
  const content = options.content ?? Buffer.from('PK\x03\x04fake-apk-payload-0123456789');
  const fileName = options.fileName ?? 'arieldrop-v2.apk';
  const sha256 = sha256Hex(content);
  await fs.mkdir(releaseDir, { recursive: true });
  await fs.writeFile(path.join(releaseDir, fileName), content);
  const manifest = {
    versionCode: options.versionCode ?? 2,
    versionName: options.versionName ?? '1.1.0',
    fileName,
    sha256,
    size: content.length,
    changelog: options.changelog === undefined ? '자동 업데이트 지원' : options.changelog,
    publishedAt: options.publishedAt ?? 1_766_000_000_000,
    ...options.manifestOverride,
  };
  await fs.writeFile(path.join(releaseDir, 'latest.json'), JSON.stringify(manifest, null, 2));
  return { content, sha256, manifest };
}

afterEach(async () => {
  while (contexts.length > 0) {
    const ctx = contexts.pop()!;
    await ctx.cleanup();
  }
});

describe('App update metadata and APK download routes', () => {
  it('returns available=false and 404 when no APK release has been published', async () => {
    const ctx = await setupContext();

    const metaRes = await ctx.server.internalApp.inject({
      method: 'GET',
      url: '/api/v1/app/update',
    });
    expect(metaRes.statusCode).toBe(200);
    expect(metaRes.headers['cache-control']).toBe('no-store');
    expect(metaRes.json()).toEqual({ available: false, release: null });

    const apkRes = await ctx.server.internalApp.inject({
      method: 'GET',
      url: '/api/v1/app/update/apk',
    });
    expect(apkRes.statusCode).toBe(404);
    expect(apkRes.json().error.code).toBe('APP_UPDATE_NOT_FOUND');
  });

  it('serves release metadata and full/range APK downloads on internal listener', async () => {
    const ctx = await setupContext();
    const apkContent = Buffer.from('PK\x03\x04ariel-drop-release-apk-binary-content');
    const { sha256 } = await writeRelease(ctx.config.apkReleaseDir, {
      versionCode: 5,
      versionName: '1.2.3',
      fileName: 'arieldrop-1.2.3.apk',
      content: apkContent,
      changelog: '성능 개선',
      manifestOverride: { sha256: sha256Hex(apkContent).toUpperCase() },
    });

    const metaRes = await ctx.server.internalApp.inject({
      method: 'GET',
      url: '/api/v1/app/update',
    });
    expect(metaRes.statusCode).toBe(200);
    expect(metaRes.headers['cache-control']).toBe('no-store');
    expect(metaRes.json()).toEqual({
      available: true,
      release: {
        versionCode: 5,
        versionName: '1.2.3',
        fileName: 'arieldrop-1.2.3.apk',
        sha256,
        size: apkContent.length,
        changelog: '성능 개선',
        publishedAt: 1_766_000_000_000,
      },
    });

    const apkRes = await ctx.server.internalApp.inject({
      method: 'GET',
      url: '/api/v1/app/update/apk',
    });
    expect(apkRes.statusCode).toBe(200);
    expect(apkRes.headers['content-type']).toBe('application/vnd.android.package-archive');
    expect(apkRes.headers['content-length']).toBe(String(apkContent.length));
    expect(apkRes.headers.etag).toBe(`"${sha256}"`);
    expect(apkRes.headers['cache-control']).toBe('no-store');
    expect(apkRes.headers['accept-ranges']).toBe('bytes');
    expect(apkRes.headers['content-disposition']).toContain('arieldrop-1.2.3.apk');
    expect(apkRes.rawPayload.equals(apkContent)).toBe(true);

    const rangeRes = await ctx.server.internalApp.inject({
      method: 'GET',
      url: '/api/v1/app/update/apk',
      headers: { range: 'bytes=4-15' },
    });
    expect(rangeRes.statusCode).toBe(206);
    expect(rangeRes.headers['content-range']).toBe(`bytes 4-15/${apkContent.length}`);
    expect(rangeRes.rawPayload.equals(apkContent.subarray(4, 16))).toBe(true);

    const badRangeRes = await ctx.server.internalApp.inject({
      method: 'GET',
      url: '/api/v1/app/update/apk',
      headers: { range: 'bytes=99999-' },
    });
    expect(badRangeRes.statusCode).toBe(416);
  });

  it('requires an APPROVED signed device on the external listener', async () => {
    const ctx = await setupContext();
    const apkContent = Buffer.from('PK\x03\x04signed-external-apk');
    await writeRelease(ctx.config.apkReleaseDir, { content: apkContent });

    expect(
      (await ctx.server.externalApp.inject({ method: 'GET', url: '/api/v1/app/update' })).statusCode,
    ).toBe(401);
    expect(
      (await ctx.server.externalApp.inject({ method: 'GET', url: '/api/v1/app/update/apk' }))
        .statusCode,
    ).toBe(401);

    const kp = generateP256KeyPair();
    const regRes = await ctx.server.externalApp.inject({
      method: 'POST',
      url: '/api/v1/devices/register',
      payload: { name: 'My Phone', model: 'Pixel', publicKey: kp.publicKeyDerBase64 },
    });
    const device = regRes.json().device as PublicDeviceDto;
    const nowSec = () => Math.floor(ctx.nowMs() / 1000);

    // PENDING device is rejected with 403
    const pendingRes = await ctx.server.externalApp.inject({
      method: 'GET',
      url: '/api/v1/app/update',
      headers: signRequestHeaders({
        deviceId: device.id,
        privateKey: kp.privateKey,
        method: 'GET',
        url: '/api/v1/app/update',
        timestampSec: nowSec(),
      }),
    });
    expect(pendingRes.statusCode).toBe(403);

    // Approve device on internal listener
    const approveRes = await ctx.server.internalApp.inject({
      method: 'POST',
      url: `/api/v1/admin/devices/${device.id}/approve`,
      headers: { 'x-ariel-admin': '1' },
    });
    expect(approveRes.statusCode).toBe(200);

    // APPROVED device can check metadata and download APK
    const approvedMeta = await ctx.server.externalApp.inject({
      method: 'GET',
      url: '/api/v1/app/update',
      headers: signRequestHeaders({
        deviceId: device.id,
        privateKey: kp.privateKey,
        method: 'GET',
        url: '/api/v1/app/update',
        timestampSec: nowSec(),
      }),
    });
    expect(approvedMeta.statusCode).toBe(200);
    expect(approvedMeta.json().available).toBe(true);

    const approvedApk = await ctx.server.externalApp.inject({
      method: 'GET',
      url: '/api/v1/app/update/apk',
      headers: signRequestHeaders({
        deviceId: device.id,
        privateKey: kp.privateKey,
        method: 'GET',
        url: '/api/v1/app/update/apk',
        timestampSec: nowSec(),
      }),
    });
    expect(approvedApk.statusCode).toBe(200);
    expect(approvedApk.rawPayload.equals(apkContent)).toBe(true);

    // Revoked device is immediately blocked
    await ctx.server.internalApp.inject({
      method: 'POST',
      url: `/api/v1/admin/devices/${device.id}/revoke`,
      headers: { 'x-ariel-admin': '1' },
    });
    const revokedRes = await ctx.server.externalApp.inject({
      method: 'GET',
      url: '/api/v1/app/update/apk',
      headers: signRequestHeaders({
        deviceId: device.id,
        privateKey: kp.privateKey,
        method: 'GET',
        url: '/api/v1/app/update/apk',
        timestampSec: nowSec(),
      }),
    });
    expect(revokedRes.statusCode).toBe(403);
  });

  it('rejects malformed manifest, path traversal, size mismatch, missing file, and symlink APK', async () => {
    const ctx = await setupContext();
    await fs.mkdir(ctx.config.apkReleaseDir, { recursive: true });

    // 1. Malformed JSON
    await fs.writeFile(path.join(ctx.config.apkReleaseDir, 'latest.json'), '{bad json');
    expect(
      (await ctx.server.internalApp.inject({ method: 'GET', url: '/api/v1/app/update' })).json(),
    ).toEqual({ available: false, release: null });

    // 2. Path traversal in fileName
    const outsideApk = path.join(ctx.tempDir, 'outside.apk');
    const outsideContent = Buffer.from('outside-content');
    await fs.writeFile(outsideApk, outsideContent);
    await fs.writeFile(
      path.join(ctx.config.apkReleaseDir, 'latest.json'),
      JSON.stringify({
        versionCode: 2,
        versionName: '1.1.0',
        fileName: '../../outside.apk',
        sha256: sha256Hex(outsideContent),
        size: outsideContent.length,
        publishedAt: Date.now(),
      }),
    );
    expect(
      (await ctx.server.internalApp.inject({ method: 'GET', url: '/api/v1/app/update' })).json(),
    ).toEqual({ available: false, release: null });

    // 3. Size mismatch
    await writeRelease(ctx.config.apkReleaseDir, {
      fileName: 'mismatch.apk',
      content: Buffer.from('short'),
      manifestOverride: { size: 999 },
    });
    expect(
      (await ctx.server.internalApp.inject({ method: 'GET', url: '/api/v1/app/update' })).json(),
    ).toEqual({ available: false, release: null });

    // 4. Missing APK file
    await fs.rm(path.join(ctx.config.apkReleaseDir, 'mismatch.apk'));
    expect(
      (await ctx.server.internalApp.inject({ method: 'GET', url: '/api/v1/app/update/apk' }))
        .statusCode,
    ).toBe(404);

    // 5. Symlink APK
    const symlinkApk = path.join(ctx.config.apkReleaseDir, 'linked.apk');
    await fs.symlink(outsideApk, symlinkApk);
    await fs.writeFile(
      path.join(ctx.config.apkReleaseDir, 'latest.json'),
      JSON.stringify({
        versionCode: 3,
        versionName: '1.2.0',
        fileName: 'linked.apk',
        sha256: sha256Hex(outsideContent),
        size: outsideContent.length,
        publishedAt: Date.now(),
      }),
    );
    expect(
      (await ctx.server.internalApp.inject({ method: 'GET', url: '/api/v1/app/update' })).json(),
    ).toEqual({ available: false, release: null });
  });
});
