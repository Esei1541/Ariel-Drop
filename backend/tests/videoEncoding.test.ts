import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { AppConfig } from '../src/config.js';
import type { VideoManifestDto } from '../src/storage/videoService.js';
import type { FileDto } from '../src/types.js';
import { type TestContext, createTestContext } from './helpers.js';
import {
  exists,
  get,
  makeClip,
  packetRange,
  repeatClip,
  uploadClip,
  waitUntil,
} from './videoHelpers.js';

const contexts: TestContext[] = [];
/** Long enough that its 720p version cannot be finished during a test step. */
let longClip: Buffer;
let shortClip: Buffer;

beforeAll(async () => {
  longClip = await repeatClip(await makeClip({ size: '1280x720', seconds: 4, audio: false }), 30);
  shortClip = await makeClip({ size: '640x480', seconds: 6 });
});

afterEach(async () => {
  while (contexts.length > 0) await contexts.pop()!.cleanup();
});

async function createContext(config: Partial<AppConfig> = {}): Promise<TestContext> {
  const ctx = await createTestContext({ videoPreencodeEnabled: false, ...config });
  contexts.push(ctx);
  return ctx;
}

interface RunningJob {
  live: boolean;
  target: { quality: string };
  child: { pid?: number } | null;
}

/** Looks inside the service, since processes are not visible through the API. */
function jobsOf(ctx: TestContext): RunningJob[] {
  return [...(ctx.server.video as unknown as { active: Map<string, RunningJob> }).active.values()];
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function runningPid(ctx: TestContext): Promise<number> {
  await waitUntil(() => jobsOf(ctx)[0]?.child?.pid !== undefined);
  return jobsOf(ctx)[0]!.child!.pid!;
}

async function statuses(ctx: TestContext, file: FileDto): Promise<Record<string, string>> {
  const manifest = (await get(ctx, file.videoManifestUrl!)).json<VideoManifestDto>();
  return Object.fromEntries(manifest.qualities.map((quality) => [quality.id, quality.status]));
}

const cacheDirOf = (ctx: TestContext, file: FileDto) =>
  path.join(ctx.dataDir, 'video-cache/bundles', file.bundleId, file.id);

const segmentUrl = (file: FileDto, quality: string, index: number) =>
  `/api/v1/files/${file.id}/video/hls/${quality}/seg_${String(index).padStart(4, '0')}.ts`;

describe('Video encoder scheduling', () => {
  it('prepares uploads in the background, the lowest quality of every video first', async () => {
    const ctx = await createContext({ videoPreencodeEnabled: true });
    const files = [await uploadClip(ctx, shortClip), await uploadClip(ctx, shortClip)];
    const finished: string[] = [];
    let mostJobs = 0;
    await waitUntil(async () => {
      mostJobs = Math.max(mostJobs, jobsOf(ctx).length);
      for (const [index, file] of files.entries()) {
        for (const quality of ['360p', '480p']) {
          const label = `${quality}/${index}`;
          const marker = path.join(cacheDirOf(ctx, file), quality, '.complete');
          if (!finished.includes(label) && (await exists(marker))) finished.push(label);
        }
      }
      return finished.length === 4;
    });
    expect(finished).toEqual(['360p/0', '360p/1', '480p/0', '480p/1']);
    expect(mostJobs).toBe(1);
    expect(await statuses(ctx, files[0]!)).toEqual({
      original: 'ready',
      '480p': 'ready',
      '360p': 'ready',
    });
  });

  it('interrupts background work for a viewer and publishes only whole segments', async () => {
    const ctx = await createContext({ videoPreencodeEnabled: true });
    const file = await uploadClip(ctx, longClip);
    const background = await runningPid(ctx);
    expect(jobsOf(ctx)[0]).toMatchObject({ live: false, target: { quality: '360p' } });
    expect(os.getPriority(background)).toBe(15);
    const dir360 = path.join(cacheDirOf(ctx, file), '360p');
    await waitUntil(() => exists(path.join(dir360, 'seg_0001.ts')));

    const manifest = await get(ctx, `${file.videoManifestUrl}?prefer=720p`);
    const preferred = manifest.json<VideoManifestDto>().qualities.find((q) => q.id === '720p');
    expect(preferred?.status).toBe('encoding');
    // In the middle of the video, far from where the encoder would be.
    const segment = await get(ctx, segmentUrl(file, '720p', 20));
    expect(segment.statusCode).toBe(200);
    expect(Math.abs((await packetRange(segment.rawPayload, 'v'))!.first - 80)).toBeLessThan(0.15);
    expect(isAlive(background)).toBe(false);
    expect(jobsOf(ctx)).toMatchObject([{ live: true, target: { quality: '720p' } }]);

    // What the interrupted encoder had finished stays, without the segment it was cut off in.
    const kept = (await fs.readdir(dir360)).sort();
    expect(kept.length).toBeGreaterThanOrEqual(2);
    expect(kept).not.toContain('.complete');
    for (const name of kept) {
      const range = (await packetRange(await fs.readFile(path.join(dir360, name)), 'v'))!;
      expect(range.count).toBe(120);
    }

    // It goes on where it was as soon as the encoder is free again.
    process.kill(await runningPid(ctx), 'SIGTERM');
    await waitUntil(() => jobsOf(ctx)[0]?.target.quality === '360p');
    await waitUntil(() => exists(path.join(dir360, `seg_${String(kept.length).padStart(4, '0')}.ts`)));
    expect(jobsOf(ctx)[0]?.live).toBe(false);
  });

  it('does not publish the segment in which ffmpeg was killed by something else', async () => {
    const ctx = await createContext();
    const file = await uploadClip(ctx, longClip);
    expect((await get(ctx, segmentUrl(file, '720p', 0))).statusCode).toBe(200);
    const pending = get(ctx, segmentUrl(file, '720p', 2));
    process.kill(await runningPid(ctx), 'SIGTERM');
    expect((await pending).statusCode).toBe(503);
    await waitUntil(() => jobsOf(ctx).length === 0);
    const dir = path.join(cacheDirOf(ctx, file), '720p');
    const names = await fs.readdir(dir);
    expect(names).toContain('seg_0000.ts');
    for (const name of names) {
      expect((await packetRange(await fs.readFile(path.join(dir, name)), 'v'))!.count).toBe(120);
    }
  });

  it('stops for a viewer who left, keeps the segments and resumes later', async () => {
    const ctx = await createContext({ videoTranscodeIdleTimeoutMs: 400 });
    const file = await uploadClip(ctx, longClip);
    expect((await get(ctx, segmentUrl(file, '720p', 0))).statusCode).toBe(200);
    const pid = await runningPid(ctx);
    await waitUntil(() => jobsOf(ctx).length === 0);
    expect(isAlive(pid)).toBe(false);
    expect((await statuses(ctx, file))['720p']).toBe('pending');
    const kept = await fs.readdir(path.join(cacheDirOf(ctx, file), '720p'));
    expect(kept).toContain('seg_0000.ts');
    expect(kept.every((name) => /^seg_\d{4}\.ts$/.test(name))).toBe(true);
    expect((await get(ctx, segmentUrl(file, '720p', kept.length))).statusCode).toBe(200);
  });

  it('lets two viewers share a single encoder', async () => {
    const ctx = await createContext();
    const [first, second] = [await uploadClip(ctx, longClip), await uploadClip(ctx, longClip)];
    const watch = async (file: FileDto, quality: string, from: number) => {
      for (let index = from; index < from + 3; index += 1) {
        expect((await get(ctx, segmentUrl(file, quality, index))).statusCode).toBe(200);
        expect(jobsOf(ctx).length).toBeLessThanOrEqual(1);
      }
    };
    await Promise.all([watch(first, '360p', 0), watch(second, '360p', 10)]);
  });

  it('ends the encoder and removes the cache when the bundle is deleted', async () => {
    const ctx = await createContext({ videoPreencodeEnabled: true });
    const file = await uploadClip(ctx, longClip);
    const pid = await runningPid(ctx);
    const pending = get(ctx, segmentUrl(file, '360p', 29));
    await waitUntil(() => jobsOf(ctx)[0]?.live === true);
    const deleted = await ctx.server.internalApp.inject({
      method: 'DELETE',
      url: `/api/v1/bundles/${file.bundleId}`,
    });
    expect(deleted.statusCode).toBe(200);
    expect((await pending).statusCode).toBe(404);
    expect(isAlive(pid)).toBe(false);
    expect(jobsOf(ctx)).toEqual([]);
    expect(await exists(path.dirname(cacheDirOf(ctx, file)))).toBe(false);
  });

  it('fails waiting requests and ends all processes when the server stops', async () => {
    const ctx = await createContext();
    const file = await uploadClip(ctx, longClip);
    const pending = get(ctx, segmentUrl(file, '720p', 15));
    const pid = await runningPid(ctx);
    await ctx.server.stop();
    expect((await pending).statusCode).toBe(503);
    expect(isAlive(pid)).toBe(false);
  });

  it('removes the least recently watched quality when the cache is full', async () => {
    const ctx = await createContext();
    const file = await uploadClip(ctx, shortClip);
    const dir = cacheDirOf(ctx, file);
    for (const quality of ['480p', '360p']) {
      for (const index of [0, 1]) await get(ctx, segmentUrl(file, quality, index));
      await waitUntil(() => exists(path.join(dir, quality, '.complete')));
      await waitUntil(() => jobsOf(ctx).length === 0);
    }
    // Watched again, which makes 360p the older one.
    await fs.utimes(path.join(dir, '360p'), new Date(1000), new Date(1000));
    await get(ctx, segmentUrl(file, '480p', 0));

    await ctx.server.video.enforceCacheLimit();
    expect(await statuses(ctx, file)).toMatchObject({ '480p': 'ready', '360p': 'ready' });
    const names = await fs.readdir(path.join(dir, '480p'));
    const sizes = await Promise.all(
      names.map(async (name) => (await fs.stat(path.join(dir, '480p', name))).size),
    );
    ctx.config.videoCacheMaxBytes = sizes.reduce((sum, size) => sum + size, 0);
    await ctx.server.video.enforceCacheLimit();
    expect(await statuses(ctx, file)).toMatchObject({ '480p': 'ready', '360p': 'pending' });
    expect((await fs.readdir(path.join(ctx.dataDir, 'video-cache'))).sort()).toEqual([
      'bundles',
      'direct-transfers',
    ]);
    // A removed segment is encoded again on request.
    expect((await get(ctx, segmentUrl(file, '360p', 0))).statusCode).toBe(200);
  });

  it('removes caches without an owner and unfinished work at startup', async () => {
    const ctx = await createContext();
    const file = await uploadClip(ctx, shortClip);
    await get(ctx, segmentUrl(file, '360p', 0));
    const root = path.join(ctx.dataDir, 'video-cache');
    const { db, storages, video } = ctx.server;
    await waitUntil(() => jobsOf(ctx).length === 0);
    const work = path.join(cacheDirOf(ctx, file), '360p', '.work-crashed');
    for (const dir of ['bundles/gone/f/360p', 'direct-transfers/gone/f', '.trash-x']) {
      await fs.mkdir(path.join(root, dir), { recursive: true });
    }
    await fs.mkdir(work);
    const removed = await video.cleanupOrphans(
      storages.listAllActiveBundleIds(),
      db.listAllPendingDirectTransferIds(),
    );
    expect(removed).toBe(2);
    expect((await fs.readdir(root)).sort()).toEqual(['bundles', 'direct-transfers']);
    expect(await fs.readdir(path.join(root, 'bundles'))).toEqual([file.bundleId]);
    expect(await exists(work)).toBe(false);
    expect(await exists(path.join(cacheDirOf(ctx, file), '360p', 'seg_0000.ts'))).toBe(true);
  });

  it('encodes a short-tail video whose last segment merges with the one before', async () => {
    const ctx = await createContext();
    const tailClip = await makeClip({ size: '640x360', rate: '30', seconds: 8.3 });
    const file = await uploadClip(ctx, tailClip);
    const playlist = await get(ctx, `/api/v1/files/${file.id}/video/hls/360p/index.m3u8`);
    expect(playlist.statusCode).toBe(200);
    expect(playlist.body).toContain('seg_0000.ts');
    expect(playlist.body).toContain('seg_0001.ts');
    expect(playlist.body).not.toContain('seg_0002.ts');

    expect((await get(ctx, segmentUrl(file, '360p', 0))).statusCode).toBe(200);
    expect((await get(ctx, segmentUrl(file, '360p', 1))).statusCode).toBe(200);
    await waitUntil(() => exists(path.join(cacheDirOf(ctx, file), '360p', '.complete')));
    expect((await statuses(ctx, file))['360p']).toBe('ready');
  });

  it('does not let concurrent manifest prefer polls preempt an active live encoder', async () => {
    const ctx = await createContext();
    const [first, second] = [await uploadClip(ctx, longClip), await uploadClip(ctx, longClip)];

    expect((await get(ctx, `${first.videoManifestUrl}?prefer=720p`)).statusCode).toBe(200);
    const firstPid = await runningPid(ctx);
    expect(jobsOf(ctx)[0]).toMatchObject({ live: true, target: { quality: '720p' } });

    // A second device polling prefer for another video queues behind the live job instead of killing it.
    const secondManifest = await get(ctx, `${second.videoManifestUrl}?prefer=720p`);
    expect(secondManifest.statusCode).toBe(200);
    expect(jobsOf(ctx)[0]?.child?.pid).toBe(firstPid);
    expect(isAlive(firstPid)).toBe(true);

    // The first live encoder continues undisturbed and produces its first segment.
    await waitUntil(() => exists(path.join(cacheDirOf(ctx, first), '720p', 'seg_0000.ts')));
    expect(jobsOf(ctx)[0]?.child?.pid).toBe(firstPid);
  });

  it('prepares direct-transfer videos in the background when preencoding is enabled', async () => {
    const ctx = await createContext({ videoPreencodeEnabled: true });
    const helpers = await import('./helpers.js');
    const reg = await ctx.server.externalApp.inject({
      method: 'POST',
      url: '/api/v1/devices/register',
      payload: { name: 'Receiver', publicKey: helpers.generateP256KeyPair().publicKeyPem },
    });
    const deviceId = reg.json<{ device: { id: string } }>().device.id;
    await ctx.server.internalApp.inject({
      method: 'POST',
      url: `/api/v1/admin/devices/${deviceId}/approve`,
      headers: { 'x-ariel-admin': '1' },
    });
    const mp = helpers.buildMultipartPayload([
      { type: 'field', name: 'targetDeviceId', value: deviceId },
      { type: 'file', filename: 'direct.mp4', contentType: 'video/mp4', content: shortClip },
    ]);
    const sent = await ctx.server.internalApp.inject({
      method: 'POST',
      url: '/api/v1/direct-transfers',
      headers: { 'content-type': mp.contentType },
      payload: mp.payload,
    });
    expect(sent.statusCode).toBe(201);
    const { transfer } = sent.json<{ transfer: { id: string; files: { id: string }[] } }>();
    const fileId = transfer.files[0]!.id;
    const marker = path.join(ctx.dataDir, 'video-cache/direct-transfers', transfer.id, fileId, '360p', '.complete');
    await waitUntil(() => exists(marker));
    expect(await exists(marker)).toBe(true);
  });
});
