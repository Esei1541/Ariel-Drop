import fs from 'node:fs/promises';
import path from 'node:path';
import { Writable } from 'node:stream';
import sharp from 'sharp';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { AppConfig } from '../src/config.js';
import type { SnsJobDto } from '../src/sns/stagingService.js';
import type { BundleDto, DirectTransferDto } from '../src/types.js';
import {
  type MultipartPart,
  type TestContext,
  buildMultipartPayload,
  createTestContext,
  generateP256KeyPair,
  signRequestHeaders,
} from './helpers.js';
import { FakeWeb } from './snsHelpers.js';
import { exists, makeClip } from './videoHelpers.js';

const contexts: TestContext[] = [];
let web: FakeWeb;
let clip: Buffer;
let images: Buffer[];

beforeAll(async () => {
  clip = await makeClip({ size: '320x240', seconds: 1 });
  images = await Promise.all(
    ['red', 'blue'].map((background) =>
      sharp({ create: { width: 60, height: 40, channels: 3, background } }).jpeg().toBuffer(),
    ),
  );
});

/** Post 1 has two images and post 2 has a video. */
beforeEach(() => {
  web = new FakeWeb();
  web.on('https://cdn.syndication.twimg.com/tweet-result', (url) =>
    Response.json({
      __typename: 'Tweet',
      user: { screen_name: 'sample_artist' },
      mediaDetails:
        url.searchParams.get('id') === '1'
          ? [0, 1].map((index) => ({ type: 'photo', media_url_https: `https://pbs.twimg.com/media/I${index}.jpg` }))
          : [
              {
                type: 'video',
                video_info: { variants: [{ content_type: 'video/mp4', url: 'https://video.twimg.com/v.mp4' }] },
              },
            ],
    }),
  );
  images.forEach((image, index) => web.bytes(`https://pbs.twimg.com/media/I${index}?`, image));
  web.bytes('https://video.twimg.com/v.mp4', clip);
});
afterEach(async () => {
  while (contexts.length > 0) await contexts.pop()!.cleanup();
});

async function setup(overrides: Partial<AppConfig> = {}): Promise<TestContext> {
  const ctx = await createTestContext(overrides, { sns: web.options });
  contexts.push(ctx);
  return ctx;
}

interface Device {
  deviceId: string;
  privateKey: ReturnType<typeof generateP256KeyPair>['privateKey'];
}

async function approveDevice(ctx: TestContext, name: string): Promise<Device> {
  const keys = generateP256KeyPair();
  const registered = await ctx.server.externalApp.inject({
    method: 'POST',
    url: '/api/v1/devices/register',
    payload: { name, model: 'SM-S928N', publicKey: keys.publicKeyDerBase64 },
  });
  const deviceId = registered.json<{ device: { id: string } }>().device.id;
  await ctx.server.internalApp.inject({
    method: 'POST',
    url: `/api/v1/admin/devices/${deviceId}/approve`,
    headers: { 'x-ariel-admin': '1' },
  });
  return { deviceId, privateKey: keys.privateKey };
}

type Method = 'GET' | 'POST' | 'PUT' | 'DELETE';

/** Sends a request to the internal listener, or as a device to the external one. */
function send(
  ctx: TestContext,
  device: Device | null,
  method: Method,
  url: string,
  options: { json?: unknown; parts?: MultipartPart[]; headers?: Record<string, string> } = {},
) {
  const multipart = options.parts && buildMultipartPayload(options.parts);
  const body = multipart?.payload ?? (options.json === undefined ? undefined : JSON.stringify(options.json));
  const headers: Record<string, string> = { ...options.headers };
  if (multipart) headers['content-type'] = multipart.contentType;
  else if (body !== undefined) headers['content-type'] = 'application/json';
  if (device) {
    Object.assign(
      headers,
      signRequestHeaders({
        ...device,
        method,
        url,
        timestampSec: Math.floor(ctx.nowMs() / 1000),
        body: body ?? null,
        unsignedPayload: multipart !== undefined,
      }),
    );
  }
  const app = device ? ctx.server.externalApp : ctx.server.internalApp;
  return app.inject({ method, url, headers, payload: body });
}

async function extract(ctx: TestContext, device: Device | null, postId: number): Promise<SnsJobDto> {
  const res = await send(ctx, device, 'POST', '/api/v1/sns/extract', {
    json: { url: `https://x.com/sample_artist/status/${postId}` },
  });
  expect(res.statusCode).toBe(201);
  return res.json<SnsJobDto>();
}

const field = (name: string, value: unknown): MultipartPart => ({
  type: 'field',
  name,
  value: typeof value === 'string' ? value : JSON.stringify(value),
});
const localFile = (filename: string): MultipartPart => ({
  type: 'file',
  filename,
  contentType: 'text/plain',
  content: filename,
});
const allOf = (job: SnsJobDto) => ({ jobId: job.jobId, fileIds: job.files.map((file) => file.id) });
const fileUrl = (job: SnsJobDto, index: number, kind: string) =>
  `/api/v1/sns/jobs/${job.jobId}/files/${job.files[index]!.id}/${kind}`;
const errorCode = (res: { json: () => unknown }) => (res.json() as { error?: { code: string } }).error?.code;

describe('Sessions API', () => {
  const secrets = ['sample-auth-token-value', 'sample-csrf-value', 'sample-php-session'];

  it('connects and disconnects on both listeners without ever returning a cookie', async () => {
    const ctx = await setup();
    const device = await approveDevice(ctx, 'Phone');
    const disconnected = { connected: false, accountHint: null, updatedAt: null };
    const responses = [
      await send(ctx, null, 'GET', '/api/v1/sns/sessions'),
      await send(ctx, device, 'PUT', '/api/v1/sns/sessions/x', {
        json: { authToken: secrets[0], ct0: secrets[1], accountHint: 'sample_artist' },
      }),
      await send(ctx, null, 'PUT', '/api/v1/sns/sessions/pixiv', {
        json: { cookieHeader: `PHPSESSID=${secrets[2]}` },
      }),
      await send(ctx, device, 'GET', '/api/v1/sns/sessions'),
      await send(ctx, device, 'DELETE', '/api/v1/sns/sessions/x'),
      await send(ctx, null, 'DELETE', '/api/v1/sns/sessions/pixiv', {
        headers: { 'content-type': 'application/json' },
      }),
    ];
    expect(responses.map((res) => res.statusCode)).toEqual([200, 200, 200, 200, 200, 200]);
    expect(responses[0]!.json()).toEqual({ x: disconnected, pixiv: disconnected });
    expect(responses[3]!.json()).toEqual({
      x: { connected: true, accountHint: 'sample_artist', updatedAt: ctx.nowMs() },
      pixiv: { connected: true, accountHint: null, updatedAt: ctx.nowMs() },
    });
    expect(responses[5]!.json()).toEqual({ x: disconnected, pixiv: disconnected });

    responses.push(
      await send(ctx, null, 'PUT', '/api/v1/sns/sessions/x', { json: { authToken: secrets[0] } }),
      await send(ctx, null, 'PUT', '/api/v1/sns/sessions/x', { json: { authToken: [secrets[0]], ct0: 1 } }),
      await send(ctx, null, 'PUT', '/api/v1/sns/sessions/reddit', { json: { authToken: secrets[0] } }),
    );
    expect(responses.slice(-3).map(errorCode)).toEqual([
      'INVALID_SNS_SESSION',
      'INVALID_SNS_SESSION',
      'VALIDATION_ERROR',
    ]);
    for (const res of responses) for (const secret of secrets) expect(res.body).not.toContain(secret);
  });

  it('keeps cookies out of the log', async () => {
    const lines: string[] = [];
    const sink = new Writable({ write: (chunk, _encoding, done) => (lines.push(String(chunk)), done()) });
    // The logger writes straight to a file descriptor, so its stream is what gets replaced.
    const ctx = await setup({ logLevel: 'trace' });
    const { log } = ctx.server.internalApp as unknown as { log: Record<symbol, unknown> };
    const streamSymbol = Object.getOwnPropertySymbols(Object.getPrototypeOf(log)).concat(
      Object.getOwnPropertySymbols(log),
    ).find((symbol) => symbol.description === 'pino.stream')!;
    log[streamSymbol] = sink;
    await send(ctx, null, 'PUT', '/api/v1/sns/sessions/x', { json: { authToken: secrets[0], ct0: secrets[1] } });
    web.on('https://cdn.syndication.twimg.com/', () => Response.json({}, { status: 500 }));
    await send(ctx, null, 'POST', '/api/v1/sns/extract', { json: { url: 'https://x.com/a/status/9' } });
    expect(lines.join('')).toContain('incoming request');
    for (const secret of secrets) expect(lines.join('')).not.toContain(secret);
  });
});

describe('Jobs API', () => {
  it('serves thumbnails, previews and downloads', async () => {
    const ctx = await setup();
    const [photos, video] = [await extract(ctx, null, 1), await extract(ctx, null, 2)];

    const thumbnail = await send(ctx, null, 'GET', fileUrl(photos, 0, 'thumbnail'));
    expect(thumbnail.headers['content-type']).toBe('image/webp');
    expect((await sharp(thumbnail.rawPayload).metadata()).format).toBe('webp');
    expect((await send(ctx, null, 'GET', fileUrl(video, 0, 'thumbnail'))).statusCode).toBe(200);
    const preview = await send(ctx, null, 'GET', fileUrl(photos, 0, 'preview'));
    expect((await sharp(preview.rawPayload).metadata()).width).toBe(60);

    const range = { headers: { range: 'bytes=5-14' } };
    for (const kind of ['preview', 'download']) {
      const part = await send(ctx, null, 'GET', fileUrl(video, 0, kind), range);
      expect(part.statusCode).toBe(206);
      expect(part.headers['content-range']).toBe(`bytes 5-14/${clip.length}`);
      expect(part.rawPayload).toEqual(clip.subarray(5, 15));
    }
    const whole = await send(ctx, null, 'GET', fileUrl(photos, 1, 'download'));
    expect(whole.rawPayload).toEqual(images[1]);
    expect(whole.headers).toMatchObject({
      etag: `"${photos.files[1]!.sha256}"`,
      'x-file-sha256': photos.files[1]!.sha256,
      'accept-ranges': 'bytes',
      'content-type': 'image/jpeg',
    });
    expect(whole.headers['content-disposition']).toContain("filename*=UTF-8''x_sample_artist_1_02.jpg");
  });

  it('lets only the owner and the internal listener use a job', async () => {
    const ctx = await setup();
    const [owner, other] = [await approveDevice(ctx, 'Owner'), await approveDevice(ctx, 'Other')];
    const [owned, internal] = [await extract(ctx, owner, 1), await extract(ctx, null, 1)];
    for (const [device, job, statusCode] of [
      [owner, owned, 200],
      [null, owned, 200],
      [other, owned, 404],
      [owner, internal, 404],
    ] as const) {
      for (const kind of ['thumbnail', 'preview', 'download']) {
        const res = await send(ctx, device, 'GET', fileUrl(job, 0, kind));
        expect(res.statusCode).toBe(statusCode);
        if (statusCode === 404) expect(errorCode(res)).toBe('SNS_JOB_NOT_FOUND');
      }
    }
    expect((await send(ctx, other, 'DELETE', `/api/v1/sns/jobs/${owned.jobId}`)).statusCode).toBe(404);
    const stolen = await send(ctx, other, 'POST', '/api/v1/bundles', { parts: [field('snsSources', [allOf(owned)])] });
    expect([stolen.statusCode, errorCode(stolen)]).toEqual([404, 'SNS_JOB_NOT_FOUND']);

    // A DELETE without a body is fine, whatever content type the client sets.
    const deleted = await send(ctx, owner, 'DELETE', `/api/v1/sns/jobs/${owned.jobId}`, {
      headers: { 'content-type': 'application/json' },
    });
    expect(deleted.json()).toEqual({ deleted: true });
    expect(await exists(path.join(ctx.dataDir, 'sns-staging', owned.jobId))).toBe(false);
    expect((await send(ctx, owner, 'GET', fileUrl(owned, 0, 'download'))).statusCode).toBe(404);
  });

  it('is closed to requests without a device signature on the external listener', async () => {
    const ctx = await setup();
    const job = await extract(ctx, null, 1);
    for (const [method, url] of [
      ['POST', '/api/v1/sns/extract'],
      ['GET', '/api/v1/sns/sessions'],
      ['PUT', '/api/v1/sns/sessions/x'],
      ['DELETE', '/api/v1/sns/sessions/x'],
      ['DELETE', `/api/v1/sns/jobs/${job.jobId}`],
      ['GET', fileUrl(job, 0, 'thumbnail')],
      ['GET', fileUrl(job, 0, 'preview')],
      ['GET', fileUrl(job, 0, 'download')],
    ] as const) {
      const res = await ctx.server.externalApp.inject({ method, url });
      expect([url, res.statusCode]).toEqual([url, 401]);
    }
    const foreign = await send(ctx, null, 'PUT', '/api/v1/sns/sessions/x', {
      json: {},
      headers: { origin: 'https://other.example.com' },
    });
    expect(errorCode(foreign)).toBe('ORIGIN_NOT_ALLOWED');
  });

  it('refuses bad input', async () => {
    const ctx = await setup();
    const post = (json: unknown) => send(ctx, null, 'POST', '/api/v1/sns/extract', { json });
    expect(errorCode(await post({}))).toBe('VALIDATION_ERROR');
    expect(errorCode(await post({ url: 'http://127.0.0.1/' }))).toBe('SNS_UNSUPPORTED_URL');
    web.addresses.set('pbs.twimg.com', '10.0.0.1');
    const res = await post({ url: 'https://x.com/a/status/1' });
    expect([res.statusCode, errorCode(res)]).toEqual([400, 'SNS_URL_BLOCKED']);
  });

  it('removes expired jobs, and leftovers of an earlier run at startup', async () => {
    const ctx = await setup();
    const job = await extract(ctx, null, 1);
    const stagingDir = path.join(ctx.dataDir, 'sns-staging');
    ctx.setNowMs(job.expiresAt - 1);
    expect(await ctx.server.sns.purgeExpired()).toEqual([]);
    ctx.setNowMs(job.expiresAt);
    expect(errorCode(await send(ctx, null, 'GET', fileUrl(job, 0, 'download')))).toBe('SNS_JOB_NOT_FOUND');

    // Files that an upload is using stay until it is done with them.
    ctx.setNowMs(job.expiresAt - 1);
    const lease = ctx.server.sns.lease([allOf(job)], null);
    ctx.setNowMs(job.expiresAt);
    expect(await ctx.server.sns.purgeExpired()).toEqual([]);
    lease.release();
    expect(await ctx.server.sns.purgeExpired()).toEqual([job.jobId]);
    expect(await fs.readdir(stagingDir)).toEqual([]);
    expect(ctx.server.sns.usedBytes).toBe(0);

    await fs.mkdir(path.join(stagingDir, 'orphan'));
    await fs.writeFile(path.join(stagingDir, 'orphan', 'file'), 'x');
    expect(await ctx.server.sns.cleanupOrphansOnStartup()).toBe(1);
    expect(await fs.readdir(stagingDir)).toEqual([]);
  });

  it('shares one size limit between all jobs', async () => {
    const total = images[0]!.length + images[1]!.length;
    const ctx = await setup({ snsStagingMaxBytes: total + 10 });
    const first = await extract(ctx, null, 1);
    const post = (id: number) =>
      send(ctx, null, 'POST', '/api/v1/sns/extract', { json: { url: `https://x.com/a/status/${id}` } });
    expect(errorCode(await post(1))).toBe('SNS_STAGING_FULL');
    expect(ctx.server.sns.usedBytes).toBe(total);
    await send(ctx, null, 'DELETE', `/api/v1/sns/jobs/${first.jobId}`);
    const tooLarge = await post(2);
    expect([tooLarge.statusCode, errorCode(tooLarge)]).toEqual([413, 'SNS_MEDIA_TOO_LARGE']);
    await extract(ctx, null, 1);
  });
});

describe('Uploads with extracted media', () => {
  const upload = (ctx: TestContext, parts: MultipartPart[], device: Device | null = null) =>
    send(ctx, device, 'POST', '/api/v1/bundles', { parts });
  const names = (res: { json: () => unknown }) =>
    (res.json() as { bundle: BundleDto }).bundle.files.map((file) => file.originalName);

  it('stores several jobs without any local file and keeps them for another try', async () => {
    const ctx = await setup();
    const device = await approveDevice(ctx, 'Phone');
    const [photos, video] = [await extract(ctx, device, 1), await extract(ctx, device, 2)];
    const parts = [field('title', 'Sample'), field('snsSources', [allOf(video), allOf(photos)])];
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const res = await upload(ctx, parts, device);
      expect(res.statusCode).toBe(201);
      const { bundle } = res.json<{ bundle: BundleDto }>();
      expect(bundle.files.map((file) => file.sha256)).toEqual(
        [...video.files, ...photos.files].map((file) => file.sha256),
      );
      expect(bundle.files[0]).toMatchObject({ width: 320, height: 240, hasThumbnail: true, sortOrder: 0 });
      expect(bundle.files[1]).toMatchObject({ width: 60, height: 40, hasThumbnail: true, sortOrder: 1 });
      const stored = await send(ctx, null, 'GET', bundle.files[0]!.downloadUrl);
      expect(stored.rawPayload).toEqual(clip);
    }
  });

  it('puts local files first, or everything in the given order', async () => {
    const ctx = await setup();
    const job = await extract(ctx, null, 1);
    const [first, second] = job.files.map((file) => file.id);
    const parts = [field('snsSources', [allOf(job)]), localFile('a.txt'), localFile('b.txt')];
    expect(names(await upload(ctx, parts))).toEqual([
      'a.txt', 'b.txt', 'x_sample_artist_1_01.jpg', 'x_sample_artist_1_02.jpg',
    ]);
    const sns = (fileId: string | undefined) => ({ kind: 'sns', jobId: job.jobId, fileId });
    const order = [sns(second), { kind: 'local', index: 1 }, sns(first), { kind: 'local', index: 0 }];
    const ordered = await upload(ctx, [...parts, field('itemOrder', order)]);
    expect(names(ordered)).toEqual(['x_sample_artist_1_02.jpg', 'b.txt', 'x_sample_artist_1_01.jpg', 'a.txt']);
    const { bundle } = ordered.json<{ bundle: BundleDto }>();
    expect(bundle.files.map((file) => file.sortOrder)).toEqual([0, 1, 2, 3]);
    const reloaded = await send(ctx, null, 'GET', `/api/v1/bundles/${bundle.id}`);
    expect(names(reloaded)).toEqual(names(ordered));

    for (const wrong of [
      order.slice(1),
      [...order, order[0]],
      [order[0], order[0], order[1], order[2]],
      [...order.slice(1), { kind: 'local', index: 9 }],
      [...order.slice(1), { kind: 'bundle', fileId: 'x' }],
      'not json',
    ]) {
      const res = await upload(ctx, [...parts, field('itemOrder', wrong)]);
      expect([res.statusCode, errorCode(res)]).toEqual([400, 'INVALID_ITEM_ORDER']);
    }
    expect(await fs.readdir(path.join(ctx.dataDir, 'staging'))).toEqual([]);
  });

  it('refuses unknown, expired, duplicate and malformed sources', async () => {
    const ctx = await setup();
    const job = await extract(ctx, null, 1);
    const id = job.files[0]!.id;
    const attempt = async (sources: unknown) => {
      const res = await upload(ctx, [localFile('a.txt'), field('snsSources', sources)]);
      return [res.statusCode, errorCode(res)];
    };
    expect(await attempt([{ jobId: 'missing', fileIds: [id] }])).toEqual([404, 'SNS_JOB_NOT_FOUND']);
    expect(await attempt([{ jobId: job.jobId, fileIds: ['missing'] }])).toEqual([404, 'SNS_JOB_NOT_FOUND']);
    expect(await attempt([{ jobId: job.jobId, fileIds: [id, id] }])).toEqual([400, 'INVALID_SNS_SOURCES']);
    expect(await attempt([allOf(job), allOf(job)])).toEqual([400, 'INVALID_SNS_SOURCES']);
    expect(await attempt({ jobId: job.jobId })).toEqual([400, 'INVALID_SNS_SOURCES']);
    const empty = await upload(ctx, [field('snsSources', [])]);
    expect(errorCode(empty)).toBe('EMPTY_BUNDLE');
    ctx.setNowMs(job.expiresAt);
    expect(await attempt([allOf(job)])).toEqual([404, 'SNS_JOB_NOT_FOUND']);
  });

  it('applies the storage limit, bookmarks and automatic deletion as for local files', async () => {
    const size = images[0]!.length + images[1]!.length;
    const ctx = await setup({ maxStorageBytes: size + 10 });
    const [photos, video] = [await extract(ctx, null, 1), await extract(ctx, null, 2)];
    const parts = [field('snsSources', [allOf(photos)])];
    const tooLarge = await upload(ctx, [field('snsSources', [allOf(video)])]);
    expect([tooLarge.statusCode, errorCode(tooLarge)]).toEqual([413, 'BUNDLE_EXCEEDS_MAX_STORAGE']);

    const first = (await upload(ctx, parts)).json<{ bundle: BundleDto }>().bundle;
    const second = (await upload(ctx, parts)).json<{ bundle: BundleDto; evictedBundleIds: string[] }>();
    expect(second.evictedBundleIds).toEqual([first.id]);
    await ctx.server.internalApp.inject({
      method: 'PATCH',
      url: `/api/v1/bundles/${second.bundle.id}/bookmark`,
      payload: { bookmarked: true },
    });
    const full = await upload(ctx, parts);
    expect([full.statusCode, errorCode(full)]).toEqual([413, 'BOOKMARK_STORAGE_FULL']);
    // The extracted files survive every refusal.
    expect((await send(ctx, null, 'GET', fileUrl(photos, 0, 'download'))).statusCode).toBe(200);
  });
});

describe('Direct transfers with extracted media', () => {
  const transfer = (ctx: TestContext, target: Device, parts: MultipartPart[], sender: Device | null = null) =>
    send(ctx, sender, 'POST', '/api/v1/direct-transfers', {
      parts: [field('targetDeviceId', target.deviceId), ...parts],
    });
  const names = (res: { json: () => unknown }) =>
    (res.json() as { transfer: DirectTransferDto }).transfer.files.map((file) => file.originalName);

  it('sends stored, local and extracted files together in any order', async () => {
    const ctx = await setup();
    const [target, sender] = [await approveDevice(ctx, 'Target'), await approveDevice(ctx, 'Sender')];
    const stored = await send(ctx, null, 'POST', '/api/v1/bundles', { parts: [localFile('stored.txt')] });
    const { bundle } = stored.json<{ bundle: BundleDto }>();
    const [photos, video] = [await extract(ctx, sender, 1), await extract(ctx, sender, 2)];
    const parts = [
      field('sourceBundleId', bundle.id),
      field('sourceFileIds', [bundle.files[0]!.id]),
      field('snsSources', [allOf(photos), allOf(video)]),
      localFile('local.txt'),
    ];
    const plain = await transfer(ctx, target, parts, sender);
    expect(plain.statusCode).toBe(201);
    expect(names(plain)).toEqual([
      'stored.txt', 'local.txt', 'x_sample_artist_1_01.jpg', 'x_sample_artist_1_02.jpg', 'x_sample_artist_2_01.mp4',
    ]);

    const ordered = await transfer(
      ctx,
      target,
      [
        ...parts,
        field('itemOrder', [
          { kind: 'sns', jobId: video.jobId, fileId: video.files[0]!.id },
          { kind: 'local', index: 0 },
          { kind: 'sns', jobId: photos.jobId, fileId: photos.files[1]!.id },
          { kind: 'bundle', fileId: bundle.files[0]!.id },
          { kind: 'sns', jobId: photos.jobId, fileId: photos.files[0]!.id },
        ]),
      ],
      sender,
    );
    expect(names(ordered)).toEqual([
      'x_sample_artist_2_01.mp4', 'local.txt', 'x_sample_artist_1_02.jpg', 'stored.txt', 'x_sample_artist_1_01.jpg',
    ]);
    const [sent] = ordered.json<{ transfer: DirectTransferDto }>().transfer.files;
    expect(sent).toMatchObject({ sha256: video.files[0]!.sha256, width: 320, height: 240, hasThumbnail: true });
    const received = await send(ctx, target, 'GET', sent!.downloadUrl);
    expect(received.rawPayload).toEqual(clip);
  });

  it('works without any other file and keeps to the limits', async () => {
    const ctx = await setup({ directTransferMaxStorageBytes: clip.length + 10 });
    const [target, sender] = [await approveDevice(ctx, 'Target'), await approveDevice(ctx, 'Sender')];
    const video = await extract(ctx, sender, 2);
    const parts = [field('snsSources', [allOf(video)])];
    expect((await transfer(ctx, target, parts, sender)).statusCode).toBe(201);
    const full = await transfer(ctx, target, parts, sender);
    expect([full.statusCode, errorCode(full)]).toEqual([413, 'DIRECT_TRANSFER_STORAGE_EXCEEDED']);

    const foreign = await transfer(ctx, sender, parts, target);
    expect([foreign.statusCode, errorCode(foreign)]).toEqual([404, 'SNS_JOB_NOT_FOUND']);
    expect(errorCode(await transfer(ctx, target, [field('snsSources', [])]))).toBe('EMPTY_TRANSFER');
    const wrongOrder = await transfer(ctx, target, [localFile('a.txt'), field('itemOrder', [])]);
    expect(errorCode(wrongOrder)).toBe('INVALID_ITEM_ORDER');
    expect(await fs.readdir(path.join(ctx.dataDir, 'direct-transfers', 'staging'))).toEqual([]);
  });
});
