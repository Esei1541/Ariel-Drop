import fs from 'node:fs/promises';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { sha256Hex } from '../src/auth/crypto.js';
import {
  type TestContext,
  createTestContext,
  generateP256KeyPair,
  signRequestHeaders,
} from './helpers.js';

const contexts: TestContext[] = [];
const MAC_URL = '/api/v1/app/update/desktop/darwin-aarch64';
const WINDOWS_URL = '/api/v1/app/update/desktop/windows-x86_64';
const CONTENT = Buffer.from('mac-app-archive-0123456789');

async function setup() {
  const ctx = await createTestContext();
  contexts.push(ctx);
  return ctx;
}

async function publish(ctx: TestContext, override: Record<string, unknown> = {}) {
  const dir = path.join(ctx.config.apkReleaseDir, 'desktop');
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(path.join(dir, 'ArielDrop-1.1.0.app.tar.gz'), CONTENT);
  const mac = {
    fileName: 'ArielDrop-1.1.0.app.tar.gz',
    sha256: sha256Hex(CONTENT),
    size: CONTENT.length,
    signature: 'c2lnbmF0dXJl',
    ...override,
  };
  await fs.writeFile(
    path.join(dir, 'latest.json'),
    JSON.stringify({
      version: '1.1.0',
      changelog: '수신 화면 개선',
      publishedAt: 1_766_000_000_000,
      platforms: { 'darwin-aarch64': mac },
    }),
  );
  return mac;
}

afterEach(async () => {
  while (contexts.length > 0) await contexts.pop()!.cleanup();
});

describe('Desktop app update routes', () => {
  it('reports no release until one is published and rejects unknown targets', async () => {
    const { server } = await setup();
    const meta = await server.internalApp.inject({ method: 'GET', url: MAC_URL });
    expect(meta.json()).toEqual({ available: false, release: null });
    const file = await server.internalApp.inject({ method: 'GET', url: `${MAC_URL}/file` });
    expect(file.statusCode).toBe(404);
    const unknown = await server.internalApp.inject({
      method: 'GET',
      url: '/api/v1/app/update/desktop/linux-x86_64',
    });
    expect(unknown.statusCode).toBe(400);
  });

  it('serves the release of the requested platform only, without touching the Android release', async () => {
    const ctx = await setup();
    const mac = await publish(ctx);
    const meta = await ctx.server.internalApp.inject({ method: 'GET', url: MAC_URL });
    expect(meta.headers['cache-control']).toBe('no-store');
    expect(meta.json()).toEqual({
      available: true,
      release: {
        version: '1.1.0',
        changelog: '수신 화면 개선',
        publishedAt: 1_766_000_000_000,
        target: 'darwin-aarch64',
        ...mac,
      },
    });
    const windows = await ctx.server.internalApp.inject({ method: 'GET', url: WINDOWS_URL });
    expect(windows.json()).toEqual({ available: false, release: null });
    const android = await ctx.server.internalApp.inject({ method: 'GET', url: '/api/v1/app/update' });
    expect(android.json()).toEqual({ available: false, release: null });

    const file = await ctx.server.internalApp.inject({ method: 'GET', url: `${MAC_URL}/file` });
    expect(file.statusCode).toBe(200);
    expect(file.rawPayload.equals(CONTENT)).toBe(true);
    const range = await ctx.server.internalApp.inject({
      method: 'GET',
      url: `${MAC_URL}/file`,
      headers: { range: 'bytes=4-' },
    });
    expect(range.statusCode).toBe(206);
    expect(range.rawPayload.equals(CONTENT.subarray(4))).toBe(true);
  });

  it('ignores a truncated file and a file name that leaves the release directory', async () => {
    const ctx = await setup();
    await publish(ctx, { size: CONTENT.length + 1 });
    const truncated = await ctx.server.internalApp.inject({ method: 'GET', url: MAC_URL });
    expect(truncated.json().available).toBe(false);
    await publish(ctx, { fileName: '../ArielDrop-1.1.0.app.tar.gz' });
    const escaped = await ctx.server.internalApp.inject({ method: 'GET', url: MAC_URL });
    expect(escaped.json().available).toBe(false);
  });

  it('serves approved devices only on the external listener', async () => {
    const ctx = await setup();
    await publish(ctx);
    const anonymous = await ctx.server.externalApp.inject({ method: 'GET', url: MAC_URL });
    expect(anonymous.statusCode).toBe(401);

    const keys = generateP256KeyPair();
    const registered = await ctx.server.externalApp.inject({
      method: 'POST',
      url: '/api/v1/devices/register',
      payload: { name: 'MacBook Pro', model: 'macOS 26', publicKey: keys.publicKeyDerBase64 },
    });
    const deviceId = registered.json().device.id as string;
    const get = (url: string) =>
      ctx.server.externalApp.inject({
        method: 'GET',
        url,
        headers: signRequestHeaders({ deviceId, privateKey: keys.privateKey, method: 'GET', url }),
      });

    expect((await get(MAC_URL)).json().error.code).toBe('DEVICE_PENDING');
    await ctx.server.internalApp.inject({
      method: 'POST',
      url: `/api/v1/admin/devices/${deviceId}/approve`,
      headers: { 'x-ariel-admin': '1' },
    });
    expect((await get(MAC_URL)).json().available).toBe(true);
    expect((await get(`${MAC_URL}/file`)).rawPayload.equals(CONTENT)).toBe(true);
  });
});
