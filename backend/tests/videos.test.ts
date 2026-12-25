import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import sharp from 'sharp';
import { afterEach, describe, expect, it } from 'vitest';
import type { AppConfig } from '../src/config.js';
import type { VideoManifestDto, VideoServiceOptions } from '../src/storage/videoService.js';
import type { DirectTransferDto, FileDto } from '../src/types.js';
import {
  type TestContext,
  buildMultipartPayload,
  createTestContext,
  generateP256KeyPair,
  signRequestHeaders,
} from './helpers.js';
import {
  exists,
  ffmpeg,
  get,
  makeClip,
  packetRange,
  uploadClip,
  uploadFiles,
  videoSize,
  waitUntil,
} from './videoHelpers.js';

const contexts: TestContext[] = [];

afterEach(async () => {
  while (contexts.length > 0) await contexts.pop()!.cleanup();
});

async function createContext(config: Partial<AppConfig> = {}, video?: VideoServiceOptions) {
  const ctx = await createTestContext({ videoPreencodeEnabled: false, ...config }, { video });
  contexts.push(ctx);
  return ctx;
}

async function manifestOf(ctx: TestContext, file: FileDto): Promise<VideoManifestDto> {
  const res = await get(ctx, file.videoManifestUrl!);
  expect(res.statusCode).toBe(200);
  return res.json<VideoManifestDto>();
}

const segmentUrl = (file: FileDto, quality: string, index: number) =>
  `/api/v1/files/${file.id}/video/hls/${quality}/seg_${String(index).padStart(4, '0')}.ts`;

describe('Video uploads and HLS', () => {
  it('describes an upload and serves aligned segments from any starting point', async () => {
    const ctx = await createContext();
    const clip = await makeClip({ size: '1280x720', rate: '30000/1001', seconds: 14.3 });
    const file = await uploadClip(ctx, clip);
    expect(file).toMatchObject({
      hasThumbnail: true,
      width: 1280,
      height: 720,
      thumbnailUrl: `/api/v1/files/${file.id}/thumb`,
      previewUrl: null,
      videoManifestUrl: `/api/v1/files/${file.id}/video/manifest`,
      videoStreamUrl: `/api/v1/files/${file.id}/video/stream`,
    });
    expect(file.durationSec).toBeCloseTo(14.3, 0);
    const thumb = await get(ctx, file.thumbnailUrl!);
    expect(await sharp(thumb.rawPayload).metadata()).toMatchObject({ format: 'webp', width: 480 });

    const res = await get(ctx, file.videoManifestUrl!);
    expect(res.headers['cache-control']).toBe('no-store');
    const manifest = res.json<VideoManifestDto>();
    expect(manifest).toMatchObject({
      width: 1280,
      height: 720,
      hasAudio: true,
      videoCodec: 'h264',
      audioCodec: 'aac',
      canStreamOriginal: true,
      transcodingAvailable: true,
      sourceQualityLabel: '720p',
    });
    expect(manifest.qualities[0]).toEqual({
      id: 'original',
      label: '원본',
      height: 720,
      bitrateKbps: null,
      mode: 'direct',
      status: 'ready',
      url: file.videoStreamUrl,
    });
    expect(manifest.qualities.slice(1).map((q) => [q.id, q.mode, q.status, q.bitrateKbps])).toEqual([
      ['720p', 'hls', 'pending', 2800],
      ['480p', 'hls', 'pending', 1400],
      ['360p', 'hls', 'pending', 800],
    ]);

    // Asked for before anything else, so the encoder really starts in the middle.
    const seeked = await get(ctx, segmentUrl(file, '360p', 2));
    expect(seeked.statusCode).toBe(200);
    expect(seeked.headers['content-type']).toBe('video/mp2t');
    expect(await videoSize(seeked.rawPayload)).toBe('h264,640,360,yuv420p');
    const middle = (await packetRange(seeked.rawPayload, 'v'))!;
    expect(Math.abs(middle.first - 8)).toBeLessThan(0.15);

    const playlist = await get(ctx, manifest.qualities.at(-1)!.url);
    expect(playlist.headers['content-type']).toBe('application/vnd.apple.mpegurl');
    expect(playlist.body.match(/^seg_\d+\.ts$/gm)).toHaveLength(4);

    const ranges = [];
    for (let index = 0; index < 4; index += 1) {
      const segment = await get(ctx, segmentUrl(file, '360p', index));
      expect(segment.statusCode).toBe(200);
      expect(Number(segment.headers['content-length'])).toBe(segment.rawPayload.length);
      const video = (await packetRange(segment.rawPayload, 'v'))!;
      const audio = (await packetRange(segment.rawPayload, 'a'))!;
      expect(Math.abs(video.first - index * 4)).toBeLessThan(0.15);
      expect(Math.abs(audio.first - video.first)).toBeLessThan(0.15);
      ranges.push(video);
    }
    // Segments 2 and 3 come from another run than 0 and 1, and still follow without a gap.
    const frame = 1001 / 30000;
    for (let index = 1; index < 4; index += 1) {
      const gap = ranges[index]!.first - ranges[index - 1]!.last;
      expect(gap).toBeGreaterThan(0);
      expect(gap).toBeLessThan(frame * 2.1);
    }

    await waitUntil(async () => (await manifestOf(ctx, file)).qualities.at(-1)!.status === 'ready');
    const cacheDir = path.join(ctx.dataDir, 'video-cache/bundles', file.bundleId, file.id);
    expect((await fs.readdir(path.join(cacheDir, '360p'))).sort()).toEqual([
      '.complete', 'seg_0000.ts', 'seg_0001.ts', 'seg_0002.ts', 'seg_0003.ts',
    ]);
    expect(await exists(path.join(cacheDir, 'meta.json'))).toBe(true);
  });

  it('turns rotated and silent videos upright', async () => {
    const ctx = await createContext();
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'arieldrop-rotated-'));
    let rotated: Buffer;
    try {
      const flat = path.join(dir, 'flat.mp4');
      await fs.writeFile(flat, await makeClip({ audio: false }));
      const turned = path.join(dir, 'turned.mp4');
      await ffmpeg(['-display_rotation:v:0', '90', '-i', flat, '-c', 'copy', turned]);
      rotated = await fs.readFile(turned);
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
    // Uploaded without a type, as some clients do.
    const file = await uploadClip(ctx, rotated, 'phone.MOV', 'application/octet-stream');
    expect(file).toMatchObject({ width: 360, height: 640, hasThumbnail: true });
    const thumb = await sharp((await get(ctx, file.thumbnailUrl!)).rawPayload).metadata();
    expect(thumb.height).toBeGreaterThan(thumb.width!);

    const manifest = await manifestOf(ctx, file);
    expect(manifest).toMatchObject({ hasAudio: false, audioCodec: null, sourceQualityLabel: '360p' });
    expect(manifest.mimeType).toBe('video/quicktime');
    const segment = await get(ctx, segmentUrl(file, '360p', 0));
    expect(await videoSize(segment.rawPayload)).toBe('h264,360,640,yuv420p');
    expect(await packetRange(segment.rawPayload, 'a')).toBeNull();
  });

  it('finds the length of recordings without a header and converts 10 bit pictures', async () => {
    const ctx = await createContext();
    const recording = await makeClip({
      seconds: 3,
      extension: 'webm',
      output: [
        '-c:v', 'libvpx-vp9', '-deadline', 'realtime', '-cpu-used', '8', '-pix_fmt', 'yuv420p10le',
        '-c:a', 'libopus', '-live', '1',
      ],
    });
    const file = await uploadClip(ctx, recording, 'recording.webm', 'video/webm');
    expect(file.durationSec).toBeGreaterThan(2.8);
    expect(file.durationSec).toBeLessThan(3.2);
    const segment = await get(ctx, segmentUrl(file, '360p', 0));
    expect(await videoSize(segment.rawPayload)).toBe('h264,640,360,yuv420p');
  });

  it('serves every listed segment when the picture ends before the sound', async () => {
    const ctx = await createContext();
    const clip = await makeClip({
      seconds: 14,
      output: [
        '-filter_complex', '[0:v]trim=duration=5[v]', '-map', '[v]', '-map', '1:a',
        '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac',
      ],
    });
    const file = await uploadClip(ctx, clip);
    // The last segment first: there is no picture left to start an encoder from.
    for (const index of [3, 0, 1, 2]) {
      const segment = await get(ctx, segmentUrl(file, '360p', index));
      expect(segment.statusCode).toBe(200);
      const range = (await packetRange(segment.rawPayload, 'v'))!;
      expect(Math.abs(range.first - index * 4)).toBeLessThan(0.15);
    }
  });

  it('streams the original in ranges of a limited size', async () => {
    const ctx = await createContext({ videoStreamChunkBytes: 1000 });
    const clip = await makeClip();
    const file = await uploadClip(ctx, clip, '여행.mp4');
    const url = file.videoStreamUrl!;
    const size = clip.length;

    const whole = await get(ctx, url);
    expect(whole.statusCode).toBe(200);
    expect(whole.rawPayload.equals(clip)).toBe(true);
    expect(whole.headers).toMatchObject({
      'accept-ranges': 'bytes',
      'content-type': 'video/mp4',
      'content-length': String(size),
      'content-security-policy': "default-src 'none'; sandbox",
      'x-content-type-options': 'nosniff',
      'cache-control': 'private, max-age=31536000, immutable',
    });
    expect(whole.headers['content-disposition']).toMatch(/^inline;/);
    const etag = String(whole.headers.etag);

    for (const [range, start, end] of [
      ['bytes=0-', 0, 999],
      ['bytes=500-', 500, 1499],
      ['bytes=10-19', 10, 19],
      ['bytes=0-999999999', 0, 999],
      ['bytes=-10', size - 10, size - 1],
      [`bytes=${size - 5}-`, size - 5, size - 1],
    ] as const) {
      // A matching ETag must not turn an answer to a range into a 304.
      const part = await get(ctx, url, { range, 'if-none-match': etag });
      expect(part.statusCode).toBe(206);
      expect(part.headers['content-range']).toBe(`bytes ${start}-${end}/${size}`);
      expect(part.headers['content-length']).toBe(String(end - start + 1));
      expect(part.rawPayload.equals(clip.subarray(start, end + 1))).toBe(true);
    }

    expect((await get(ctx, url, { 'if-none-match': etag })).statusCode).toBe(304);
    expect((await get(ctx, url, { range: 'bytes=0-9', 'if-range': '"old"' })).statusCode).toBe(200);
    expect((await get(ctx, url, { range: 'bytes=0-9', 'if-range': etag })).statusCode).toBe(206);
    const beyond = await get(ctx, url, { range: `bytes=${size}-` });
    expect(beyond.statusCode).toBe(416);
    expect(beyond.headers['content-range']).toBe(`bytes */${size}`);
    const head = await ctx.server.internalApp.inject({ method: 'HEAD', url });
    expect(head.statusCode).toBe(200);
    expect(head.headers['content-length']).toBe(String(size));
    expect(head.rawPayload).toHaveLength(0);

    // The download contract stays as it was.
    const download = await get(ctx, file.downloadUrl, { range: 'bytes=0-' });
    expect(download.headers['content-range']).toBe(`bytes 0-${size - 1}/${size}`);
    expect(download.headers['content-disposition']).toMatch(/^attachment;/);
  });

  it('refuses unknown qualities, segments and files', async () => {
    const ctx = await createContext();
    const bundle = await uploadFiles(ctx, [
      { content: await makeClip() },
      { content: 'plain', filename: 'a.txt', contentType: 'text/plain' },
    ]);
    const [file, text] = bundle.files as [FileDto, FileDto];
    const base = `/api/v1/files/${file.id}/video`;
    for (const [url, status] of [
      [`${base}/manifest?prefer=4k`, 400],
      [`${base}/hls/original/index.m3u8`, 400],
      [`${base}/hls/..%2f..%2f360p/index.m3u8`, 400],
      [`${base}/hls/360p/seg_0.ts`, 400],
      [`${base}/hls/360p/..%2f..%2fmeta.json`, 400],
      [`${base}/hls/360p/.complete`, 400],
      [`${base}/hls/360p/seg_0001.ts`, 404],
      [`${base}/hls/480p/index.m3u8`, 404],
      [`${base}/hls/480p/seg_0000.ts`, 404],
      ['/api/v1/files/unknown/video/manifest', 404],
      [`/api/v1/files/${text.id}/video/manifest`, 404],
      [`/api/v1/files/${text.id}/video/stream`, 404],
      [`/api/v1/files/${text.id}/video/hls/360p/seg_0000.ts`, 404],
      [`/api/v1/files/${text.id}/thumb`, 404],
    ] as const) {
      expect([url, (await get(ctx, url)).statusCode]).toEqual([url, status]);
    }
    expect(text).toMatchObject({
      hasThumbnail: false,
      thumbnailUrl: null,
      durationSec: null,
      videoManifestUrl: null,
      videoStreamUrl: null,
    });
    const head = await ctx.server.internalApp.inject({
      method: 'HEAD',
      url: `${base}/hls/360p/index.m3u8`,
    });
    expect(head.statusCode).toBe(404);
  });

  it('does not follow playlists disguised as videos', async () => {
    const ctx = await createContext();
    const secret = path.join(ctx.tempDir, 'secret.mp4');
    await fs.writeFile(secret, await makeClip());
    for (const content of [
      `#EXTM3U\n#EXT-X-TARGETDURATION:2\n#EXTINF:2,\nfile://${secret}\n#EXT-X-ENDLIST\n`,
      `ffconcat version 1.0\nfile '${secret}'\n`,
      'not a video at all',
    ]) {
      const file = await uploadClip(ctx, content);
      expect(file).toMatchObject({ width: null, height: null, durationSec: null });
      const manifest = await manifestOf(ctx, file);
      expect(manifest.transcodingAvailable).toBe(false);
      expect(manifest.qualities.map((quality) => quality.id)).toEqual(['original']);
      expect((await get(ctx, file.thumbnailUrl!)).statusCode).toBe(404);
    }
  });

  it('still stores and streams videos when ffmpeg is missing', async () => {
    const clip = await makeClip();
    for (const video of [{ ffmpegPath: '/nonexistent/ffmpeg' }, { disabled: true }]) {
      const ctx = await createContext({ videoPreencodeEnabled: true }, video);
      const file = await uploadClip(ctx, clip);
      expect(file).toMatchObject({ hasThumbnail: true, width: null, durationSec: null });
      const manifest = await manifestOf(ctx, file);
      expect(manifest).toMatchObject({ transcodingAvailable: false, sourceQualityLabel: null });
      expect(manifest.qualities.map((quality) => quality.id)).toEqual(['original']);
      expect((await get(ctx, file.videoStreamUrl!)).rawPayload.equals(clip)).toBe(true);
      expect((await get(ctx, file.thumbnailUrl!)).statusCode).toBe(404);
      expect((await get(ctx, segmentUrl(file, '360p', 0))).statusCode).toBe(404);
    }
  });

  it('makes the thumbnail of an older video on request and deletes it with the file', async () => {
    const ctx = await createContext();
    const bundle = await uploadFiles(ctx, [
      { content: await makeClip() },
      { content: 'keep', filename: 'keep.txt', contentType: 'text/plain' },
    ]);
    const [file, keep] = bundle.files as [FileDto, FileDto];
    const thumbPath = path.join(ctx.dataDir, 'thumbs', bundle.id, `${file.id}.webp`);
    const cacheDir = path.join(ctx.dataDir, 'video-cache/bundles', bundle.id, file.id);
    const raw = new DatabaseSync(path.join(ctx.dataDir, 'storages', 'default.db'));
    raw
      .prepare('UPDATE files SET thumb_key=NULL, width=NULL, height=NULL, duration_sec=NULL WHERE id=?')
      .run(file.id);
    raw.close();
    await fs.rm(path.dirname(thumbPath), { recursive: true });

    const responses = await Promise.all([1, 2, 3].map(() => get(ctx, file.thumbnailUrl!)));
    expect(responses.map((res) => res.statusCode)).toEqual([200, 200, 200]);
    expect(ctx.server.storages.findFile(file.id)!.file).toMatchObject({
      thumbKey: `${bundle.id}/${file.id}.webp`,
      width: 640,
      height: 360,
    });
    expect(ctx.server.storages.findFile(file.id)!.file.durationSec).toBeCloseTo(2, 0);
    expect(await fs.readdir(path.join(ctx.dataDir, 'staging'))).toEqual([]);
    expect((await get(ctx, segmentUrl(file, '360p', 0))).statusCode).toBe(200);
    expect(await exists(cacheDir)).toBe(true);

    const { contentType, payload } = buildMultipartPayload([
      { type: 'field', name: 'keepFileIds', value: JSON.stringify([keep.id]) },
    ]);
    const edited = await ctx.server.internalApp.inject({
      method: 'PATCH',
      url: `/api/v1/bundles/${bundle.id}`,
      headers: { 'content-type': contentType },
      payload,
    });
    expect(edited.statusCode).toBe(200);
    expect(await exists(thumbPath)).toBe(false);
    expect(await exists(cacheDir)).toBe(false);
  });
});

describe('Videos in direct transfers', () => {
  it('are only available to the receiving device and until the transfer is finished', async () => {
    const ctx = await createContext();
    const register = async (name: string) => {
      const keys = generateP256KeyPair();
      const res = await ctx.server.externalApp.inject({
        method: 'POST',
        url: '/api/v1/devices/register',
        payload: { name, model: 'Pixel', publicKey: keys.publicKeyDerBase64 },
      });
      const deviceId = res.json<{ device: { id: string } }>().device.id;
      await ctx.server.internalApp.inject({
        method: 'POST',
        url: `/api/v1/admin/devices/${deviceId}/approve`,
        headers: { 'x-ariel-admin': '1' },
      });
      return { deviceId, privateKey: keys.privateKey };
    };
    type Device = Awaited<ReturnType<typeof register>>;
    const signed = (device: Device, method: 'GET' | 'POST', url: string, body?: string) =>
      ctx.server.externalApp.inject({
        method,
        url,
        headers: {
          ...signRequestHeaders({ ...device, method, url, body }),
          ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        },
        payload: body,
      });
    const receiver = await register('Receiver');
    const other = await register('Other');

    const { contentType, payload } = buildMultipartPayload([
      { type: 'field', name: 'targetDeviceId', value: receiver.deviceId },
      { type: 'file', filename: 'a.mp4', contentType: 'video/mp4', content: await makeClip() },
    ]);
    const sent = await ctx.server.internalApp.inject({
      method: 'POST',
      url: '/api/v1/direct-transfers',
      headers: { 'content-type': contentType },
      payload,
    });
    expect(sent.statusCode).toBe(201);
    const { transfer } = sent.json<{ transfer: DirectTransferDto }>();
    const file = transfer.files[0]!;
    const base = `/api/v1/direct-transfers/${transfer.id}/files/${file.id}`;
    expect(file).toMatchObject({
      hasThumbnail: true,
      width: 640,
      height: 360,
      videoManifestUrl: `${base}/video/manifest`,
      videoStreamUrl: `${base}/video/stream`,
    });
    expect(file.durationSec).toBeCloseTo(2, 0);

    const urls = [
      `${base}/video/manifest?prefer=360p`,
      `${base}/video/stream`,
      `${base}/video/hls/360p/index.m3u8`,
      `${base}/video/hls/360p/seg_0000.ts`,
      `${base}/thumb`,
    ];
    for (const url of urls) {
      expect((await signed(other, 'GET', url)).statusCode).toBe(404);
      expect((await ctx.server.externalApp.inject({ method: 'GET', url })).statusCode).toBe(401);
      expect((await get(ctx, url)).statusCode).toBe(403);
    }
    const cacheDir = path.join(ctx.dataDir, 'video-cache/direct-transfers', transfer.id);
    // Refused requests start nothing when preencoding is disabled.
    expect(await exists(path.join(cacheDir, file.id, '360p'))).toBe(false);

    const manifest = (await signed(receiver, 'GET', urls[0]!)).json<VideoManifestDto>();
    expect(manifest.qualities.map((quality) => [quality.id, quality.status, quality.url])).toEqual([
      ['original', 'ready', `${base}/video/stream`],
      ['360p', 'encoding', `${base}/video/hls/360p/index.m3u8`],
    ]);

    // An older transfer without a thumbnail gets one on request.
    const raw = new DatabaseSync(ctx.config.sqlitePath);
    raw.prepare('UPDATE direct_transfer_files SET thumb_key = NULL WHERE id = ?').run(file.id);
    raw.close();
    for (const url of urls) expect((await signed(receiver, 'GET', url)).statusCode).toBe(200);
    expect(ctx.server.db.getDirectTransferFile(transfer.id, file.id)?.thumbKey).toBe(
      `${transfer.id}/${file.id}.webp`,
    );

    const ack = await signed(
      receiver,
      'POST',
      `/api/v1/direct-transfers/${transfer.id}/ack`,
      JSON.stringify({ verifiedFiles: [{ fileId: file.id, sha256: file.sha256 }] }),
    );
    expect(ack.statusCode).toBe(200);
    for (const url of urls) expect((await signed(receiver, 'GET', url)).statusCode).toBe(410);
    expect(await exists(cacheDir)).toBe(false);
  });
});
