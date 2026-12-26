import fs from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import type { FastifyInstance, LightMyRequestResponse } from 'fastify';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  type ReachabilityProbe,
  isPublicAddress,
  resolvePublicAddresses,
} from '../src/share/reachability.js';
import { parseShareUrl } from '../src/share/shareAddress.js';
import type { ShareAddressDto, ShareDto } from '../src/types.js';
import {
  type TestContext,
  buildMultipartPayload,
  createTestContext,
  generateP256KeyPair,
  parseZipBuffer,
  signRequestHeaders,
} from './helpers.js';

const HOUR = 3600;
const PAGE = '<!doctype html>\n<html>\n  <head>\n    <title>Page</title>\n  </head>\n</html>';
const VISITOR = { 'x-ariel-share': '1' };

const contexts: TestContext[] = [];

async function setup(options?: Parameters<typeof createTestContext>[1]) {
  const pageDir = await fs.mkdtemp(path.join(process.env.TMPDIR ?? '/tmp', 'ariel-share-page-'));
  await fs.mkdir(path.join(pageDir, 'assets'));
  await fs.writeFile(path.join(pageDir, 'index.html'), PAGE);
  await fs.writeFile(path.join(pageDir, 'assets', 'page-1.js'), 'run()');
  await fs.writeFile(path.join(pageDir, 'secret.js'), 'no');
  const ctx = await createTestContext({ sharePageDir: pageDir }, options);
  const { cleanup } = ctx;
  ctx.cleanup = async () => {
    await cleanup();
    await fs.rm(pageDir, { recursive: true, force: true });
  };
  contexts.push(ctx);
  return ctx;
}

afterEach(async () => {
  while (contexts.length > 0) await contexts.pop()!.cleanup();
});

async function upload(
  ctx: TestContext,
  files: Record<string, string | Buffer>,
  title: string | null = '여행 사진',
): Promise<string> {
  const mp = buildMultipartPayload([
    ...(title === null ? [] : [{ type: 'field' as const, name: 'title', value: title }]),
    ...Object.entries(files).map(([filename, content]) => ({
      type: 'file' as const,
      filename,
      content,
    })),
  ]);
  const res = await ctx.server.internalApp.inject({
    method: 'POST',
    url: '/api/v1/bundles',
    headers: { 'content-type': mp.contentType },
    payload: mp.payload,
  });
  expect(res.statusCode).toBe(201);
  return res.json<{ bundle: { id: string } }>().bundle.id;
}

async function useAddress(ctx: TestContext, url: string) {
  const res = await ctx.server.internalApp.inject({
    method: 'PATCH',
    url: '/api/v1/share-address',
    payload: { mode: 'custom', url },
  });
  expect(res.statusCode).toBe(200);
}

function requestShare(ctx: TestContext, bundleId: string, options: Record<string, unknown> = {}) {
  return ctx.server.internalApp.inject({
    method: 'POST',
    url: `/api/v1/bundles/${bundleId}/shares`,
    payload: { expiresInSec: 24 * HOUR, maxDownloads: 1, password: null, ...options },
  });
}

async function share(ctx: TestContext, bundleId: string, options: Record<string, unknown> = {}) {
  const res = await requestShare(ctx, bundleId, options);
  expect(res.statusCode).toBe(201);
  return res.json<{ share: ShareDto }>().share;
}

async function sharedBundle(
  files: Record<string, string | Buffer> = { 'a.txt': 'alpha', 'b.txt': 'beta' },
  options: Record<string, unknown> = {},
) {
  const ctx = await setup();
  await useAddress(ctx, 'https://files.example.com/share');
  const bundleId = await upload(ctx, files);
  const link = await share(ctx, bundleId, options);
  return { ctx, bundleId, link, at: `/share/${link.code}` };
}

const patchShare = (ctx: TestContext, id: string, payload: Record<string, unknown>) =>
  ctx.server.internalApp.inject({ method: 'PATCH', url: `/api/v1/shares/${id}`, payload });

const listShares = async (ctx: TestContext) =>
  (await ctx.server.internalApp.inject({ url: '/api/v1/shares' })).json<{ items: ShareDto[] }>()
    .items;

const post = (
  app: FastifyInstance,
  url: string,
  payload: Record<string, unknown> = {},
  headers: Record<string, string> = {},
): Promise<LightMyRequestResponse> =>
  app.inject({ method: 'POST', url, payload, headers: { ...VISITOR, ...headers } });

const info = async (app: FastifyInstance, at: string, headers: Record<string, string> = {}) =>
  (await app.inject({ url: `${at}/info`, headers })).json<{ state: string; remaining?: number | null }>();

const cookieOf = (res: LightMyRequestResponse) => String(res.headers['set-cookie']).split(';', 1)[0]!;

async function startServer(ctx: TestContext) {
  await ctx.server.start();
  const port = (app: FastifyInstance) => (app.server.address() as AddressInfo).port;
  return { internal: port(ctx.server.internalApp), external: port(ctx.server.externalApp) };
}

async function approvedDevice(ctx: TestContext) {
  const keys = generateP256KeyPair();
  const registered = await ctx.server.externalApp.inject({
    method: 'POST',
    url: '/api/v1/devices/register',
    payload: { name: 'Phone', publicKey: keys.publicKeyPem },
  });
  const { id } = registered.json<{ device: { id: string } }>().device;
  const send = (url: string, headers: Record<string, string> = {}) =>
    ctx.server.externalApp.inject({
      url,
      headers: {
        ...signRequestHeaders({ deviceId: id, privateKey: keys.privateKey, method: 'GET', url }),
        ...headers,
      },
    });
  const approve = () =>
    ctx.server.internalApp.inject({
      method: 'POST',
      url: `/api/v1/admin/devices/${id}/approve`,
      headers: { 'x-ariel-admin': '1' },
    });
  return { send, approve };
}

describe('managing share links', () => {
  it('creates links, several for one bundle, and lists the newest first', async () => {
    const { ctx, bundleId, link } = await sharedBundle();
    expect(link).toMatchObject({
      url: `https://files.example.com/share/${link.code}`,
      bundleId,
      title: '여행 사진',
      fileCount: 2,
      totalSize: 9,
      maxDownloads: 1,
      usedDownloads: 0,
      hasPassword: false,
      expiresAt: link.createdAt + 24 * HOUR * 1000,
    });
    expect(link.code).toMatch(/^[A-HJ-NP-Za-km-np-z2-9]{10}$/);
    expect(link).not.toHaveProperty('passwordHash');

    ctx.setNowMs(ctx.nowMs() + 1000);
    const second = await share(ctx, bundleId, { maxDownloads: null, password: 'open' });
    expect(second).toMatchObject({ maxDownloads: null, hasPassword: true });
    expect((await listShares(ctx)).map(({ id }) => id)).toEqual([second.id, link.id]);
  });

  it('refuses values outside the limits, an unknown bundle and a missing address', async () => {
    const ctx = await setup();
    const bundleId = await upload(ctx, { 'a.txt': 'a' });
    const missing = await requestShare(ctx, bundleId);
    expect([missing.statusCode, missing.json().error.code]).toEqual([409, 'SHARE_ADDRESS_MISSING']);

    await useAddress(ctx, 'https://files.example.com');
    for (const options of [
      { expiresInSec: HOUR - 1 },
      { expiresInSec: 30 * 24 * HOUR + 1 },
      { maxDownloads: 0 },
      { maxDownloads: 100 },
      { maxDownloads: 1.5 },
      { password: '' },
      { password: 'x'.repeat(33) },
      { extra: true },
    ]) {
      expect((await requestShare(ctx, bundleId, options)).statusCode, JSON.stringify(options)).toBe(400);
    }
    expect((await requestShare(ctx, 'nothing')).json().error.code).toBe('BUNDLE_NOT_FOUND');
    expect(await listShares(ctx)).toEqual([]);
  });

  it('changes only what is sent, and keeps a used up link editable', async () => {
    const { ctx, link, at } = await sharedBundle();
    const app = ctx.server.externalApp;
    expect((await post(app, `${at}/download`)).statusCode).toBe(200);
    expect(await info(app, at)).toEqual({ state: 'closed' });
    expect((await listShares(ctx))[0]).toMatchObject({ usedDownloads: 1, maxDownloads: 1 });

    // Expiry and password change although nothing is left.
    const later = await patchShare(ctx, link.id, { expiresInSec: HOUR, password: 'pw' });
    expect(later.json().share).toMatchObject({
      expiresAt: ctx.nowMs() + HOUR * 1000,
      hasPassword: true,
      usedDownloads: 1,
    });
    expect((await patchShare(ctx, link.id, { maxDownloads: 1 })).statusCode).toBe(200);
    expect((await patchShare(ctx, link.id, { password: null })).json().share.hasPassword).toBe(false);

    expect((await patchShare(ctx, link.id, { maxDownloads: 5 })).json().share.maxDownloads).toBe(5);
    expect(await info(app, at)).toMatchObject({ state: 'open', remaining: 4 });
    await post(app, `${at}/download`);
    const below = await patchShare(ctx, link.id, { maxDownloads: 2 });
    expect([below.statusCode, below.json().error.code]).toEqual([409, 'SHARE_LIMIT_BELOW_USED']);
    const reset = await patchShare(ctx, link.id, { maxDownloads: 2, resetDownloads: true });
    expect(reset.json().share).toMatchObject({ maxDownloads: 2, usedDownloads: 0 });
    expect((await patchShare(ctx, link.id, { maxDownloads: null })).json().share.maxDownloads).toBe(null);
    expect((await patchShare(ctx, 'nothing', {})).json().error.code).toBe('SHARE_NOT_FOUND');
  });

  it('needs the signature of an approved device on the external listener', async () => {
    const { ctx, bundleId, link } = await sharedBundle();
    const app = ctx.server.externalApp;
    for (const [method, url] of [
      ['GET', '/api/v1/shares'],
      ['POST', `/api/v1/bundles/${bundleId}/shares`],
      ['PATCH', `/api/v1/shares/${link.id}`],
      ['DELETE', `/api/v1/shares/${link.id}`],
      ['GET', '/api/v1/share-address'],
      ['PATCH', '/api/v1/share-address'],
      ['POST', '/api/v1/share-address/check'],
    ] as const) {
      const res = await app.inject({ method, url, ...(method === 'GET' ? {} : { payload: {} }) });
      expect(res.statusCode, `${method} ${url}`).toBe(401);
    }
    const device = await approvedDevice(ctx);
    expect((await device.send('/api/v1/shares')).statusCode).toBe(403);
    await device.approve();
    expect((await device.send('/api/v1/shares')).json().items).toHaveLength(1);
  });
});

describe('the page of a share link', () => {
  it('shows an open link without counting, also for previews of messengers', async () => {
    const { ctx, at, link } = await sharedBundle();
    for (const app of [ctx.server.externalApp, ctx.server.internalApp]) {
      const page = await app.inject({ url: at });
      expect(page.statusCode).toBe(200);
      expect(page.body).toContain(`<head>\n    <base href="./${link.code}/" />`);
      expect(page.body).not.toContain('여행');
      expect(page.headers).toMatchObject({
        'cache-control': 'no-store',
        'x-frame-options': 'DENY',
        'x-robots-tag': 'noindex, nofollow',
        'x-content-type-options': 'nosniff',
      });
      expect(page.headers['content-security-policy']).toContain("default-src 'none'");
      expect((await app.inject({ url: `${at}/` })).body).toContain('<base href="./" />');
      expect((await app.inject({ method: 'HEAD', url: at })).statusCode).toBe(200);
      expect(await info(app, at)).toMatchObject({
        state: 'open',
        title: '여행 사진',
        files: [
          { name: 'a.txt', size: 5 },
          { name: 'b.txt', size: 4 },
        ],
        totalSize: 9,
        remaining: 1,
        expiresAt: link.expiresAt,
      });
    }
    expect((await listShares(ctx))[0]!.usedDownloads).toBe(0);
  });

  it('serves only built files next to the page', async () => {
    const { ctx, at } = await sharedBundle();
    const app = ctx.server.externalApp;
    const script = await app.inject({ url: `${at}/assets/page-1.js` });
    expect([script.statusCode, script.body]).toEqual([200, 'run()']);
    expect(script.headers['cache-control']).toContain('immutable');
    for (const name of ['none.js', '..%2Fsecret.js', '..%2Findex.html', '.hidden.js', 'page-1.txt']) {
      expect((await app.inject({ url: `${at}/assets/${name}` })).statusCode, name).toBe(404);
    }
  });

  it('answers the same for every link that cannot be used', async () => {
    const { ctx, bundleId, link, at } = await sharedBundle();
    const app = ctx.server.externalApp;
    const revoked = await share(ctx, bundleId);
    await ctx.server.internalApp.inject({ method: 'DELETE', url: `/api/v1/shares/${revoked.id}` });
    const expired = await share(ctx, bundleId, { expiresInSec: HOUR, password: 'pw' });
    await post(app, `${at}/download`);
    ctx.setNowMs(ctx.nowMs() + HOUR * 1000);

    for (const code of [link.code, revoked.code, expired.code, 'AAAAAAAAAA', 'short', '%3Cb%3E']) {
      const page = await app.inject({ url: `/share/${code}` });
      expect([page.statusCode, page.body.includes('<b>')], code).toEqual([200, false]);
      expect((await app.inject({ url: `/share/${code}/info` })).body, code).toBe('{"state":"closed"}');
      for (const action of ['download', 'unlock']) {
        const res = await post(app, `/share/${code}/${action}`, action === 'unlock' ? { password: 'pw' } : {});
        expect([res.statusCode, res.json().error.code], `${code} ${action}`).toEqual([410, 'SHARE_CLOSED']);
      }
    }
    expect((await listShares(ctx)).map(({ id }) => id)).toEqual([link.id]);
  });

  it('closes with its bundle, however that goes', async () => {
    const { ctx, bundleId, at } = await sharedBundle();
    const other = await upload(ctx, { 'c.txt': 'c' });
    const kept = await share(ctx, other);
    await ctx.server.internalApp.inject({
      method: 'POST',
      url: '/api/v1/bundles/batch-delete',
      payload: { ids: [bundleId] },
    });
    expect(await info(ctx.server.externalApp, at)).toEqual({ state: 'closed' });
    expect((await listShares(ctx)).map(({ id }) => id)).toEqual([kept.id]);

    const created = await ctx.server.internalApp.inject({
      method: 'POST',
      url: '/api/v1/storages',
      payload: { name: '둘째', maxBytes: 1024 ** 3 },
    });
    expect(created.statusCode).toBe(201);
    const first = ctx.server.storages.first().record.id;
    await ctx.server.internalApp.inject({ method: 'DELETE', url: `/api/v1/storages/${first}` });
    expect(await listShares(ctx)).toEqual([]);
  });

  it('requires a header of its own for requests that change something', async () => {
    const { ctx, at } = await sharedBundle();
    for (const action of ['download', 'unlock']) {
      const res = await ctx.server.externalApp.inject({ method: 'POST', url: `${at}/${action}`, payload: {} });
      expect(res.statusCode).toBe(403);
    }
    const long = await post(ctx.server.externalApp, `${at}/unlock`, { password: 'x'.repeat(5000) });
    expect(long.statusCode).toBe(413);
  });
});

describe('passwords', () => {
  it('tells nothing before the password and opens only this link after it', async () => {
    const { ctx, bundleId, link, at } = await sharedBundle(undefined, { password: '비밀1225' });
    const app = ctx.server.externalApp;
    expect((await app.inject({ url: `${at}/info` })).body).toBe('{"state":"locked"}');
    const denied = await post(app, `${at}/download`);
    expect([denied.statusCode, denied.json().error.code]).toEqual([401, 'SHARE_PASSWORD_REQUIRED']);
    expect((await post(app, `${at}/unlock`, { password: 'no' })).json().error.code).toBe('SHARE_PASSWORD_WRONG');

    const opened = await post(app, `${at}/unlock`, { password: '비밀1225' }, { 'x-forwarded-proto': 'https' });
    expect(opened.json()).toMatchObject({ state: 'open', title: '여행 사진', remaining: 1 });
    expect(String(opened.headers['set-cookie'])).toMatch(/; HttpOnly; SameSite=Lax; Secure$/);
    const cookie = cookieOf(opened);
    expect(await info(app, at, { cookie: `x=1; ${cookie}` })).toMatchObject({ state: 'open' });

    const other = await share(ctx, bundleId, { password: '비밀1225' });
    const forged = `ariel_share_${other.code}=${cookie.split('=')[1]}`;
    expect(await info(app, `/share/${other.code}`, { cookie: forged })).toEqual({ state: 'locked' });

    await patchShare(ctx, link.id, { password: 'changed' });
    expect(await info(app, at, { cookie })).toEqual({ state: 'locked' });
  });

  it('stops guessing per visitor and per link, also when all guesses come at once', async () => {
    const { ctx, link, at } = await sharedBundle(undefined, { password: 'right' });
    const app = ctx.server.externalApp;
    const guess = (password: string, ip: string) =>
      post(app, `${at}/unlock`, { password }, { 'x-forwarded-for': ip });

    const burst = await Promise.all(Array.from({ length: 14 }, () => guess('wrong', '203.0.113.5')));
    expect(burst.filter((res) => res.statusCode === 401)).toHaveLength(10);
    expect(burst.filter((res) => res.statusCode === 429)).toHaveLength(4);
    expect((await guess('right', '203.0.113.5')).statusCode).toBe(429);
    // A right password does not use up tries.
    for (let i = 0; i < 12; i += 1) expect((await guess('right', '203.0.113.6')).statusCode).toBe(200);

    for (let i = 0; i < 40; i += 1) await guess('wrong', `198.51.100.${i}`);
    expect((await guess('right', '203.0.113.7')).statusCode).toBe(429);
    ctx.setNowMs(ctx.nowMs() + 10 * 60_000);
    expect((await guess('right', '203.0.113.5')).statusCode).toBe(200);
    expect((await listShares(ctx))[0]).toMatchObject({ id: link.id, usedDownloads: 0 });
  });
});

describe('downloads', () => {
  const fetchFile = (app: FastifyInstance, at: string, started: LightMyRequestResponse, headers = {}) =>
    app.inject({ url: `${at}/${started.json<{ path: string }>().path}`, headers });

  it('sends a ZIP of several files and lets an interrupted download start over', async () => {
    const { ctx, at } = await sharedBundle();
    const app = ctx.server.externalApp;
    const started = await post(app, `${at}/download`);
    expect(started.json()).toMatchObject({ remaining: 0 });

    const url = `${at}/${started.json().path}`;
    const head = await app.inject({ method: 'HEAD', url });
    expect([head.statusCode, head.headers['content-type'], head.body]).toEqual([200, 'application/zip', '']);
    for (let i = 0; i < 2; i += 1) {
      const file = await app.inject({ url });
      expect(file.headers['content-disposition']).toContain(encodeURIComponent('여행 사진.zip'));
      expect(file.headers['content-security-policy']).toBe("default-src 'none'; sandbox");
      expect(parseZipBuffer(file.rawPayload).map((e) => [e.name, String(e.content)])).toEqual([
        ['a.txt', 'alpha'],
        ['b.txt', 'beta'],
      ]);
    }
    expect((await post(app, `${at}/download`)).statusCode).toBe(410);
    expect((await listShares(ctx))[0]!.usedDownloads).toBe(1);

    // Finished, so the ticket ends soon.
    ctx.setNowMs(ctx.nowMs() + 10 * 60_000);
    expect((await app.inject({ url })).statusCode).toBe(410);
  });

  it('sends a single file as it is, in parts too, and never runs it in the browser', async () => {
    const { ctx, at } = await sharedBundle({ 'page.html': '<script>1</script>' });
    const app = ctx.server.externalApp;
    const started = await post(app, `${at}/download`);
    const part = await fetchFile(app, at, started, { range: 'bytes=0-7' });
    expect([part.statusCode, part.body, part.headers['content-range']]).toEqual([
      206,
      '<script>',
      'bytes 0-7/18',
    ]);
    // Only a part was sent, so it can go on hours later, even after the link has expired.
    ctx.setNowMs(ctx.nowMs() + 5 * HOUR * 1000);
    const rest = await fetchFile(app, at, started, { range: 'bytes=8-' });
    expect(rest.body).toBe('1</script>');
    expect(rest.headers['content-disposition']).toMatch(/^attachment; filename="page.html"/);
    expect(rest.headers['content-security-policy']).toBe("default-src 'none'; sandbox");
    ctx.setNowMs(ctx.nowMs() + 10 * 60_000);
    expect((await fetchFile(app, at, started)).statusCode).toBe(410);
  });

  it('never gives out more downloads than allowed', async () => {
    const { ctx, at } = await sharedBundle(undefined, { maxDownloads: 5 });
    const results = await Promise.all(
      Array.from({ length: 12 }, (_, i) =>
        post(i % 2 ? ctx.server.externalApp : ctx.server.internalApp, `${at}/download`),
      ),
    );
    expect(results.filter((res) => res.statusCode === 200)).toHaveLength(5);
    expect(results.filter((res) => res.statusCode === 410)).toHaveLength(7);
    expect((await listShares(ctx))[0]!.usedDownloads).toBe(5);
  });

  it('sends no more than ten times the size for one counted download, however it is asked', async () => {
    const times = async (files: Record<string, string>, range: string | undefined, limit = 60) => {
      const { ctx, at } = await sharedBundle(files, { maxDownloads: null });
      const app = ctx.server.externalApp;
      const started = await post(app, `${at}/download`);
      await app.inject({ method: 'HEAD', url: `${at}/${started.json().path}` });
      let sent = 0;
      while (sent < limit) {
        const res = await fetchFile(app, at, started, range === undefined ? {} : { range });
        if (res.statusCode === 410) break;
        expect(res.statusCode).toBeLessThan(300);
        sent += 1;
      }
      return sent;
    };
    const one = { 'a.txt': '0123456789' };
    for (const range of [undefined, 'bytes=0-', 'bytes= 0-', 'invalid', 'bytes=1-2, 3-4']) {
      expect(await times(one, range), String(range)).toBe(10);
    }
    expect(await times(one, 'bytes=1-')).toBe(11);
    expect(await times(one, 'bytes=5-')).toBe(20);
    expect(await times({ ...one, 'b.txt': 'b' }, 'bytes=1-')).toBe(10);
  });

  it('does not charge an interrupted download for what was not sent', async () => {
    const { ctx, at } = await sharedBundle({ 'big.bin': Buffer.alloc(24 * 1024 * 1024, 7) });
    const { external } = await startServer(ctx);
    const started = await post(ctx.server.externalApp, `${at}/download`);
    const path = `${at}/${started.json().path}`;
    for (let i = 0; i < 25; i += 1) {
      await new Promise<void>((resolve, reject) => {
        const request = http.get({ port: external, path, agent: false }, (response) => {
          expect(response.statusCode).toBe(200);
          response.once('data', () => response.destroy());
          response.once('close', resolve);
        });
        request.on('error', reject);
      });
    }
    await vi.waitFor(async () => {
      const whole = await ctx.server.externalApp.inject({ url: path });
      expect([whole.statusCode, whole.rawPayload.length]).toEqual([200, 24 * 1024 * 1024]);
    });
  });

  it('keeps the interrupted downloads of other links when one is used very often', async () => {
    const { ctx, bundleId, at } = await sharedBundle(undefined, { maxDownloads: null });
    const app = ctx.server.externalApp;
    const other = await share(ctx, bundleId);
    const interrupted = await post(app, `/share/${other.code}/download`);
    const first = await post(app, `${at}/download`);
    for (let i = 0; i < 200; i += 1) await post(app, `${at}/download`);
    expect((await fetchFile(app, at, first)).statusCode).toBe(410);
    expect((await fetchFile(app, `/share/${other.code}`, interrupted)).statusCode).toBe(200);
  });

  it('counts nothing when a file is missing', async () => {
    const { ctx, at } = await sharedBundle();
    await fs.rm(path.join(ctx.dataDir, 'files'), { recursive: true });
    expect((await post(ctx.server.externalApp, `${at}/download`)).statusCode).toBe(404);
    expect((await listShares(ctx))[0]!.usedDownloads).toBe(0);
  });

  it('ends a ticket with the link, a new password or changed files', async () => {
    const { ctx, bundleId, link, at } = await sharedBundle(undefined, { maxDownloads: null });
    const app = ctx.server.externalApp;
    const other = await share(ctx, bundleId);

    const first = await post(app, `${at}/download`);
    expect(first.json().remaining).toBe(null);
    expect((await fetchFile(app, `/share/${other.code}`, first)).statusCode).toBe(410);
    await patchShare(ctx, link.id, { password: 'new' });
    expect((await fetchFile(app, at, first)).statusCode).toBe(410);

    await patchShare(ctx, link.id, { password: null });
    const second = await post(app, `${at}/download`);
    const files = ctx.server.storages.findByBundle(bundleId)!.bundles.getBundleById(bundleId)!.files;
    const mp = buildMultipartPayload([
      { type: 'field', name: 'keepFileIds', value: JSON.stringify([files[0]!.id]) },
    ]);
    const edited = await ctx.server.internalApp.inject({
      method: 'PATCH',
      url: `/api/v1/bundles/${bundleId}`,
      headers: { 'content-type': mp.contentType },
      payload: mp.payload,
    });
    expect(edited.statusCode).toBe(200);
    expect((await fetchFile(app, at, second)).statusCode).toBe(410);

    // The link itself shows what the bundle holds now.
    const third = await post(app, `${at}/download`);
    expect((await fetchFile(app, at, third)).body).toBe('alpha');
    await ctx.server.internalApp.inject({ method: 'DELETE', url: `/api/v1/shares/${link.id}` });
    expect((await fetchFile(app, at, third)).statusCode).toBe(410);
  });

  it('cuts off a running download when the link is revoked', async () => {
    const { ctx, link, at } = await sharedBundle({ 'big.bin': Buffer.alloc(32 * 1024 * 1024, 7) });
    const { external } = await startServer(ctx);
    const started = await post(ctx.server.externalApp, `${at}/download`);
    const outcome = await new Promise<string>((resolve, reject) => {
      const request = http.get(
        { port: external, path: `${at}/${started.json().path}` },
        (response) => {
          response.once('data', () => {
            response.pause();
            void ctx.server.internalApp
              .inject({ method: 'DELETE', url: `/api/v1/shares/${link.id}` })
              .then(() => response.resume());
          });
          response.on('end', () => resolve('complete'));
          response.on('error', () => resolve('cut'));
        },
      );
      request.on('error', reject);
    });
    expect(outcome).toBe('cut');
  });

  it('keeps links and counts over a restart', async () => {
    const { ctx, at } = await sharedBundle(undefined, { maxDownloads: 2, password: 'pw' });
    const opened = await post(ctx.server.externalApp, `${at}/unlock`, { password: 'pw' });
    await post(ctx.server.externalApp, `${at}/download`, {}, { cookie: cookieOf(opened) });
    await ctx.server.stop();
    const again = await createTestContext({ dataDir: ctx.dataDir, sharePageDir: null });
    contexts.push(again);
    expect(await info(again.server.externalApp, at, { cookie: cookieOf(opened) })).toMatchObject({
      state: 'open',
      remaining: 1,
    });
    expect((await again.server.externalApp.inject({ url: at })).statusCode).toBe(404);
  });
});

describe('where links are found', () => {
  it('opens nothing else on the external listener', async () => {
    const { ctx, link } = await sharedBundle();
    const app = ctx.server.externalApp;
    for (const url of [
      '/',
      '/share',
      '/share/',
      '/download',
      '/index.html',
      '/assets/page-1.js',
      `/other/${link.code}`,
      `/a/b/${link.code}/info`,
      '/api',
      `/api/${link.code}`,
      '/api/v1/admin/devices',
      '/share/_verify/unknown',
    ]) {
      expect((await app.inject({ url })).statusCode, url).toBe(404);
    }
    expect((await app.inject({ url: '/api/v1/bundles' })).statusCode).toBe(401);
    // For proxies that cut off the path they are set up for.
    expect(await info(app, `/${link.code}`)).toMatchObject({ state: 'open' });
  });

  it('follows the path of the own domain and keeps the default one', async () => {
    const { ctx, link } = await sharedBundle();
    for (const [url, prefix] of [
      ['https://files.example.com/a/b/', '/a/b'],
      ['https://files.example.com', ''],
    ] as const) {
      await useAddress(ctx, url);
      expect((await listShares(ctx))[0]!.url).toBe(`https://files.example.com${prefix}/${link.code}`);
      for (const app of [ctx.server.externalApp, ctx.server.internalApp]) {
        expect(await info(app, `${prefix}/${link.code}`), url).toMatchObject({ state: 'open' });
        expect(await info(app, `/share/${link.code}`)).toMatchObject({ state: 'open' });
        expect((await app.inject({ url: `${prefix}/AAAAAAAAAA` })).body).toContain('<base');
        // A link that lost its end still leads to the page, unless every path is one of links.
        const cut = await app.inject({ url: `${prefix}/${link.code.slice(1)}` });
        expect(cut.statusCode, `${prefix} cut`).toBe(prefix === '' ? 404 : 200);
      }
    }
  });

  it('leaves the paths of the server alone, whatever the own domain is', async () => {
    const { ctx, link } = await sharedBundle();
    for (const path of ['/api', '/api/v1', '/assets', '/healthz']) {
      await useAddress(ctx, `https://files.example.com${path}`);
      const app = ctx.server.internalApp;
      expect((await app.inject({ url: '/api/v1/shares' })).json().items, path).toHaveLength(1);
      expect((await app.inject({ url: '/healthz' })).json().ok).toBe(true);
      expect(await info(app, `${path}/${link.code}`)).toMatchObject({ state: 'open' });
    }
  });

  it('learns the default address only from approved apps that came over https', async () => {
    const ctx = await setup();
    const address = async () =>
      (await ctx.server.internalApp.inject({ url: '/api/v1/share-address' })).json<ShareAddressDto>();
    expect(await address()).toEqual({
      defaultUrl: null,
      mode: 'default',
      customUrl: null,
      verified: false,
      url: null,
      connectTarget: `http://127.0.0.1:${ctx.config.externalPort}`,
    });
    const device = await approvedDevice(ctx);
    const over = (host: string, proto = 'https') =>
      device.send('/api/v1/storages', { 'x-forwarded-proto': proto, 'x-forwarded-host': host });

    await over('early.example.com');
    expect((await address()).defaultUrl).toBe(null);
    await device.approve();
    await over('plain.example.com', 'http');
    for (const host of ['203.0.113.9:8443', 'localhost', 'a.example.com/x', 'u@a.example.com', '[::1]:1']) {
      await over(host);
    }
    expect((await address()).defaultUrl).toBe(null);
    await over('ariel.example.com:10000');
    expect(await address()).toMatchObject({
      defaultUrl: 'https://ariel.example.com:10000/share',
      url: 'https://ariel.example.com:10000/share',
    });
    await ctx.server.externalApp.inject({
      url: '/share/AAAAAAAAAA',
      headers: { 'x-forwarded-proto': 'https', 'x-forwarded-host': 'evil.example.com' },
    });
    expect((await address()).defaultUrl).toBe('https://ariel.example.com:10000/share');
  });
});

describe('the own domain', () => {
  const change = (ctx: TestContext, payload: Record<string, unknown>) =>
    ctx.server.internalApp.inject({ method: 'PATCH', url: '/api/v1/share-address', payload });
  const check = (ctx: TestContext, url: string) =>
    ctx.server.internalApp.inject({ method: 'POST', url: '/api/v1/share-address/check', payload: { url } });

  it('is verified by a request that arrives at the external listener', async () => {
    let ctx: TestContext;
    const seen: string[] = [];
    // Stands in for the way through the internet, up to the proxy of the owner.
    const shareProbe: ReachabilityProbe = async (url, proof) => {
      seen.push(url.href);
      const app = url.hostname.startsWith('inside') ? ctx.server.internalApp : ctx.server.externalApp;
      const res = await app.inject({ url: url.pathname });
      return res.statusCode === 200 && res.body === proof ? null : 'other';
    };
    ctx = await setup({ shareProbe });

    const good = await check(ctx, ' https://Files.example.com/share/ ');
    expect(good.json().url).toBe('https://files.example.com/share');
    expect(seen[0]).toMatch(/^https:\/\/files\.example\.com\/share\/_verify\/[\w-]{32}$/);
    // Checking alone changes nothing, and what was asked is not answered twice.
    expect((await ctx.server.internalApp.inject({ url: '/api/v1/share-address' })).json().mode).toBe('default');
    expect((await ctx.server.externalApp.inject({ url: new URL(seen[0]!).pathname })).statusCode).toBe(404);

    const { checkId } = good.json();
    const wrongUrl = await change(ctx, { mode: 'custom', url: 'https://b.example.com', checkId });
    expect(wrongUrl.json().error.code).toBe('SHARE_ADDRESS_CHECK_EXPIRED');
    const renewed = (await check(ctx, 'https://files.example.com/share')).json().checkId;
    const saved = await change(ctx, { mode: 'custom', url: 'https://files.example.com/share', checkId: renewed });
    expect(saved.json()).toMatchObject({ mode: 'custom', verified: true, url: 'https://files.example.com/share' });

    const bad = await check(ctx, 'https://inside.example.com/share');
    expect([bad.statusCode, bad.json().error.code]).toEqual([422, 'SHARE_ADDRESS_UNREACHABLE']);
    expect(bad.json().error.details).toMatchObject({
      reason: 'other',
      address: { url: 'https://files.example.com/share', verified: true },
    });
    const forced = await change(ctx, { mode: 'custom', url: 'https://inside.example.com/share' });
    expect(forced.json()).toMatchObject({ customUrl: 'https://inside.example.com/share', verified: false });
  });

  it('is verified at any path, also before it was ever saved', async () => {
    let ctx: TestContext;
    const answer = async (app: FastifyInstance, url: URL, proof: string) =>
      (await app.inject({ url: url.pathname })).body === proof;
    const internal: boolean[] = [];
    const shareProbe: ReachabilityProbe = async (url, proof) => {
      internal.push(await answer(ctx.server.internalApp, url, proof));
      return (await answer(ctx.server.externalApp, url, proof)) ? null : 'other';
    };
    ctx = await setup({ shareProbe });
    for (const url of ['https://example.com/files', 'https://files.example.com', 'https://example.com/a/b']) {
      const checked = await check(ctx, url);
      expect(checked.statusCode, url).toBe(200);
      const saved = await change(ctx, { mode: 'custom', url, checkId: checked.json().checkId });
      expect(saved.json()).toMatchObject({ url, verified: true });
    }
    expect(internal).toEqual([false, false, false]);
  });

  it('loses its mark when a later check fails, but stays in use', async () => {
    let answer: 'private' | null = null;
    const ctx = await setup({ shareProbe: async () => answer });
    const { checkId } = (await check(ctx, 'https://files.example.com')).json();
    await change(ctx, { mode: 'custom', url: 'https://files.example.com', checkId });
    answer = 'private';
    const failed = await check(ctx, 'https://files.example.com');
    expect(failed.json().error.details).toMatchObject({
      reason: 'private',
      address: { mode: 'custom', url: 'https://files.example.com', verified: false },
    });
  });

  it('gives way to the default address and is remembered or forgotten', async () => {
    const ctx = await setup();
    await useAddress(ctx, 'https://files.example.com');
    expect((await change(ctx, { mode: 'default' })).json()).toMatchObject({
      mode: 'default',
      customUrl: 'https://files.example.com',
      url: null,
    });
    expect((await change(ctx, { mode: 'default', forgetCustom: true })).json().customUrl).toBe(null);
  });

  it('limits checks and refuses anything but https addresses', async () => {
    const shareProbe = vi.fn<ReachabilityProbe>(async () => 'other');
    const ctx = await setup({ shareProbe });
    for (const url of ['', 'http://a.example.com', 'https://', 'https://u:p@a.example.com', 'https://a.example.com?x', 'https://a.example.com/#x', 'https://a b.com', 'https://a.example.com:99999', 'https://a.example.com\\@b']) {
      expect((await check(ctx, url)).json().error.code, url).toBe('INVALID_SHARE_ADDRESS');
    }
    expect(shareProbe).not.toHaveBeenCalled();
    for (let i = 0; i < 10; i += 1) expect((await check(ctx, 'https://a.example.com')).statusCode).toBe(422);
    expect((await check(ctx, 'https://a.example.com')).json().error.code).toBe('SHARE_ADDRESS_CHECK_LIMIT');
    expect(shareProbe).toHaveBeenCalledTimes(10);
    expect(parseShareUrl('HTTPS://A.example.com:8443/x//')).toBe('https://a.example.com:8443/x');
  });

  it('never sends the check to an address inside a network', async () => {
    for (const address of ['8.8.8.8', '2606:4700::1111']) expect(isPublicAddress(address), address).toBe(true);
    for (const address of ['0.0.0.0', '10.1.2.3', '100.64.0.1', '127.0.0.1', '169.254.169.254', '172.31.0.1', '192.168.0.1', '198.18.0.1', '224.0.0.1', '255.255.255.255', '::', '::1', '::ffff:10.0.0.1', '::ffff:8.8.8.8', '64:ff9b::a00:1', 'fc00::1', 'fe80::1', '2002:a00:1::', '2001:db8::1', 'ff02::1', 'nonsense']) {
      expect(isPublicAddress(address), address).toBe(false);
    }
    const dns = (open: string[] | null, system: string[] = []) => ({
      publicDns: async () => open,
      systemDns: async () => system,
    });
    expect(await resolvePublicAddresses('a.example.com', dns(['8.8.8.8', '10.0.0.1']))).toBe('private');
    expect(await resolvePublicAddresses('a.example.com', dns(['8.8.8.8']))).toEqual(['8.8.8.8']);
    expect(await resolvePublicAddresses('a.example.com', dns([]))).toBe('other');
    expect(await resolvePublicAddresses('a.example.com', dns(null, ['8.8.8.8']))).toEqual(['8.8.8.8']);
    expect(await resolvePublicAddresses('a.example.com', dns(null, ['100.64.0.1']))).toBe('other');
    expect(await resolvePublicAddresses('127.0.0.1')).toBe('private');
    expect(await resolvePublicAddresses('[::1]')).toBe('private');
  });
});
