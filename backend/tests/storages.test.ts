import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { type AppConfig, loadConfig } from '../src/config.js';
import { ArielDatabase } from '../src/db/database.js';
import { createArielDropServer } from '../src/server.js';
import { StorageRegistry } from '../src/storage/storageRegistry.js';
import type { BundleDto, StorageDto, StorageListDto } from '../src/types.js';
import {
  buildMultipartPayload,
  createTestContext,
  generateP256KeyPair,
  signRequestHeaders,
  type TestContext,
} from './helpers.js';

const GB = 1024 ** 3;
const VIEWER = crypto.randomUUID();
const cleanups: Array<() => Promise<unknown>> = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function tempDir(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'arieldrop-storages-'));
  cleanups.push(() => fs.rm(dir, { recursive: true, force: true }));
  return dir;
}

/** A server on a disk of 100 GB of which 10 GB hold other things. */
async function setup(overrides: Partial<AppConfig> = {}): Promise<TestContext> {
  const ctx = await createTestContext(overrides, {
    readDisk: async () => ({ usedBytes: 10 * GB, freeBytes: 90 * GB }),
  });
  cleanups.push(ctx.cleanup);
  return ctx;
}

type Method = 'GET' | 'POST' | 'PATCH' | 'DELETE';

async function call<T>(
  ctx: TestContext,
  method: Method,
  url: string,
  options: { body?: object; viewer?: string | null } = {},
): Promise<{ status: number; body: T; code?: string; details?: Record<string, unknown> }> {
  const { body, viewer = VIEWER } = options;
  const res = await ctx.server.internalApp.inject({
    method,
    url,
    headers: viewer === null ? {} : { 'x-ariel-viewer': viewer },
    ...(body === undefined ? {} : { payload: body }),
  });
  const parsed = res.json();
  return {
    status: res.statusCode,
    body: parsed,
    code: parsed.error?.code,
    details: parsed.error?.details,
  };
}

interface SavedBundle {
  bundle: BundleDto;
  evictedBundleIds: string[];
  storage: StorageDto;
}

async function send(
  ctx: TestContext,
  method: 'POST' | 'PATCH',
  url: string,
  fields: Record<string, string>,
  files: Array<{ name: string; size: number }>,
  viewer: string | null = VIEWER,
) {
  const { contentType, payload } = buildMultipartPayload([
    ...Object.entries(fields).map(([name, value]) => ({ type: 'field' as const, name, value })),
    ...files.map(({ name, size }) => ({
      type: 'file' as const,
      filename: name,
      content: Buffer.alloc(size, name[0]),
    })),
  ]);
  const res = await ctx.server.internalApp.inject({
    method,
    url,
    headers: {
      'content-type': contentType,
      ...(viewer === null ? {} : { 'x-ariel-viewer': viewer }),
    },
    payload,
  });
  return {
    status: res.statusCode,
    body: res.json<SavedBundle>(),
    code: res.json().error?.code as string | undefined,
  };
}

const upload = (
  ctx: TestContext,
  title: string,
  size: number,
  options: { storageId?: string; viewer?: string | null; tags?: string } = {},
) =>
  send(
    ctx,
    'POST',
    `/api/v1/bundles${options.storageId ? `?storageId=${options.storageId}` : ''}`,
    { title, ...(options.tags ? { tags: options.tags } : {}) },
    [{ name: `${title}.bin`, size }],
    options.viewer,
  );

const listStorages = async (ctx: TestContext, viewer?: string | null) =>
  (await call<StorageListDto>(ctx, 'GET', '/api/v1/storages', { viewer })).body;

const titles = async (ctx: TestContext, storageId?: string) =>
  (
    await call<{ items: BundleDto[] }>(
      ctx,
      'GET',
      `/api/v1/bundles${storageId ? `?storageId=${storageId}` : ''}`,
    )
  ).body.items.map((item) => item.title);

async function addStorage(ctx: TestContext, name: string, gb = 1): Promise<StorageDto> {
  const res = await call<{ storage: StorageDto }>(ctx, 'POST', '/api/v1/storages', {
    body: { name, maxBytes: gb * GB },
  });
  expect(res.status).toBe(201);
  return res.body.storage;
}

/** Capacities below 1 GB cannot be set through the API. */
function shrinkForTest(ctx: TestContext, storageId: string, maxBytes: number) {
  ctx.server.storages.update(storageId, { maxBytes });
}

const exists = (target: string) =>
  fs.stat(target).then(
    () => true,
    () => false,
  );

describe('Storage list and settings', () => {
  it('starts with one storage of the configured capacity and tells the disk usage', async () => {
    const ctx = await setup();
    const { items, server } = await listStorages(ctx);
    expect(items).toEqual([
      {
        id: 'default',
        name: '기본',
        usedBytes: 0,
        maxBytes: 30 * GB,
        availableBytes: 30 * GB,
        bundleCount: 0,
        fileCount: 0,
        bookmarkedBytes: 0,
        bookmarkedBundleCount: 0,
        unseenCount: 0,
        limitBytes: 90 * GB,
      },
    ]);
    expect(server).toEqual({
      totalBytes: 100 * GB,
      freeBytes: 90 * GB,
      otherBytes: 10 * GB,
      assignableBytes: 60 * GB,
    });
  });

  it('adds, renames, resizes and deletes storages', async () => {
    const ctx = await setup();
    const work = await addStorage(ctx, '  업무  ', 50);
    expect(work).toMatchObject({ name: '업무', maxBytes: 50 * GB, limitBytes: 60 * GB });
    const { items, server } = await listStorages(ctx);
    expect(items.map(({ name, limitBytes }) => [name, limitBytes / GB])).toEqual([
      ['기본', 40],
      ['업무', 60],
    ]);
    expect(server.assignableBytes).toBe(10 * GB);

    const renamed = await call<{ storage: StorageDto }>(ctx, 'PATCH', `/api/v1/storages/${work.id}`, {
      body: { name: '작업실', maxBytes: 60 * GB },
    });
    expect(renamed.body.storage).toMatchObject({ name: '작업실', maxBytes: 60 * GB });

    expect((await call(ctx, 'DELETE', `/api/v1/storages/${work.id}`)).body).toEqual({
      deleted: true,
      id: work.id,
    });
    expect((await listStorages(ctx)).items.map((item) => item.name)).toEqual(['기본']);
    expect(await fs.readdir(path.join(ctx.dataDir, 'storages'))).not.toContain(`${work.id}.db`);
    const last = await call(ctx, 'DELETE', '/api/v1/storages/default');
    expect([last.status, last.code]).toEqual([409, 'LAST_STORAGE']);
  });

  it('refuses bad names and capacities', async () => {
    const ctx = await setup();
    const add = (body: object) => call(ctx, 'POST', '/api/v1/storages', { body });
    for (const name of ['', '   ', '열한글자나되는긴별명임']) {
      expect((await add({ name, maxBytes: GB })).code).toBe('INVALID_STORAGE_NAME');
    }
    for (const maxBytes of [0, -GB, GB / 2, GB + 1]) {
      expect((await add({ name: '업무', maxBytes })).code).toBe('INVALID_STORAGE_CAPACITY');
    }
    const tooBig = await add({ name: '업무', maxBytes: 61 * GB });
    expect([tooBig.status, tooBig.code, tooBig.details]).toEqual([
      409,
      'STORAGE_EXCEEDS_DISK',
      { limitBytes: 60 * GB },
    ]);
    expect((await call(ctx, 'PATCH', '/api/v1/storages/nope', { body: { name: '가' } })).code).toBe(
      'STORAGE_NOT_FOUND',
    );
    expect((await listStorages(ctx)).items).toHaveLength(1);
  });

  it('keeps an odd or no longer fitting capacity while only the name changes', async () => {
    const ctx = await setup({ maxStorageBytes: 95.5 * GB });
    const { items, server } = await listStorages(ctx);
    expect(items[0]!.limitBytes).toBe(95.5 * GB);
    expect(server.assignableBytes).toBe(0);
    const res = await call<{ storage: StorageDto }>(ctx, 'PATCH', '/api/v1/storages/default', {
      body: { name: '보관함' },
    });
    expect(res.body.storage).toMatchObject({ name: '보관함', maxBytes: 95.5 * GB });
  });

  it('asks before a smaller capacity deletes bundles and never goes below the bookmarks', async () => {
    const ctx = await setup();
    const { bundles } = ctx.server.storages.first();
    const add = (id: string, gb: number, bookmarked: boolean, createdAt: number) =>
      bundles.createBundleWithFiles(
        {
          id,
          title: id,
          memo: null,
          totalSize: gb * GB,
          fileCount: 1,
          createdAt,
          uploadedByDeviceId: null,
          bookmarked,
        },
        [],
      );
    add('kept', 4, true, 1);
    add('old', 5, false, 2);
    add('mid', 3, false, 3);
    add('new', 2, false, 4);
    await fs.mkdir(path.join(ctx.dataDir, 'files', 'old'), { recursive: true });
    const resize = (gb: number, confirmEviction?: boolean) =>
      call<{ storage: StorageDto; evictedBundleIds: string[] }>(
        ctx,
        'PATCH',
        '/api/v1/storages/default',
        { body: { maxBytes: gb * GB, ...(confirmEviction ? { confirmEviction } : {}) } },
      );

    const below = await resize(3, true);
    expect([below.status, below.code, below.details]).toEqual([
      409,
      'STORAGE_BELOW_BOOKMARKS',
      { bookmarkedBytes: 4 * GB },
    ]);
    const asked = await resize(7);
    expect([asked.status, asked.code, asked.details]).toEqual([
      409,
      'EVICTION_CONFIRMATION_REQUIRED',
      { bundleCount: 2, totalBytes: 8 * GB },
    ]);
    expect((await listStorages(ctx)).items[0]).toMatchObject({ bundleCount: 4, maxBytes: 30 * GB });

    const confirmed = await resize(7, true);
    expect(confirmed.body.evictedBundleIds).toEqual(['old', 'mid']);
    expect(confirmed.body.storage).toMatchObject({ usedBytes: 6 * GB, maxBytes: 7 * GB });
    expect(await exists(path.join(ctx.dataDir, 'files', 'old'))).toBe(false);
    // Nothing has to go, so nothing is asked.
    expect((await resize(6)).status).toBe(200);
  });

  it('deletes the bundles and files of a deleted storage only', async () => {
    const ctx = await setup();
    const work = await addStorage(ctx, '업무');
    const mine = (await upload(ctx, 'mine', 10)).body.bundle;
    const gone = (await upload(ctx, 'gone', 10, { storageId: work.id })).body.bundle;
    await call(ctx, 'PATCH', `/api/v1/bundles/${gone.id}/bookmark`, { body: { bookmarked: true } });
    expect((await call(ctx, 'DELETE', `/api/v1/storages/${work.id}`)).status).toBe(200);
    expect(await exists(path.join(ctx.dataDir, 'files', gone.id))).toBe(false);
    expect(await exists(path.join(ctx.dataDir, 'files', mine.id))).toBe(true);
    expect((await call(ctx, 'GET', `/api/v1/bundles/${gone.id}`)).code).toBe('BUNDLE_NOT_FOUND');
    expect((await upload(ctx, 'late', 1, { storageId: work.id })).code).toBe('STORAGE_NOT_FOUND');
    expect(await fs.readdir(path.join(ctx.dataDir, 'staging'))).toEqual([]);
  });

  it('answers an edit whose storage is deleted while it is received with 404', async () => {
    const ctx = await setup();
    const work = await addStorage(ctx, '업무');
    const { bundle } = (await upload(ctx, 'doc', 4, { storageId: work.id })).body;
    const create = ctx.server.storage.createStagingSession.bind(ctx.server.storage);
    vi.spyOn(ctx.server.storage, 'createStagingSession').mockImplementationOnce(async (id) => {
      const session = await create(id);
      await ctx.server.storage.deleteStorage(work.id);
      return session;
    });
    const res = await send(
      ctx,
      'PATCH',
      `/api/v1/bundles/${bundle.id}?storageId=default`,
      { keepFileIds: JSON.stringify([bundle.files[0]!.id]) },
      [],
    );
    expect([res.status, res.code]).toEqual([404, 'BUNDLE_NOT_FOUND']);
    expect(await fs.readdir(path.join(ctx.dataDir, 'staging'))).toEqual([]);
  });

  it('refuses an upload whose storage was deleted while it was received', async () => {
    const ctx = await setup();
    const work = await addStorage(ctx, '업무');
    const session = await ctx.server.storage.createStagingSession(work.id);
    const { Readable } = await import('node:stream');
    await session.stageFileStream({
      stream: Readable.from([Buffer.from('data')]),
      originalName: 'a.txt',
      mimeType: 'text/plain',
    });
    await ctx.server.storage.deleteStorage(work.id);
    await expect(
      ctx.server.storage.commitBundle({
        storageId: work.id,
        stagingSession: session,
        title: null,
        memo: null,
        tags: [],
        uploadedByDeviceId: null,
        viewerId: null,
      }),
    ).rejects.toMatchObject({ statusCode: 404, code: 'STORAGE_NOT_FOUND' });
    expect(await fs.readdir(path.join(ctx.dataDir, 'staging'))).toEqual([]);
    expect(await fs.readdir(path.join(ctx.dataDir, 'files'))).toEqual([]);
  });
});

describe('Bundles in several storages', () => {
  it('lists, tags and cleans up every storage by itself', async () => {
    const ctx = await setup();
    const work = await addStorage(ctx, '업무');
    shrinkForTest(ctx, 'default', 100);
    shrinkForTest(ctx, work.id, 100);
    await upload(ctx, 'a1', 60, { tags: '집' });
    const first = await upload(ctx, 'b1', 60, { storageId: work.id, tags: '회사' });
    expect(first.body).toMatchObject({ evictedBundleIds: [], storage: { id: work.id, usedBytes: 60 } });
    const second = await upload(ctx, 'b2', 60, { storageId: work.id });
    expect(second.body.evictedBundleIds).toEqual([first.body.bundle.id]);
    expect(await titles(ctx)).toEqual(['a1']);
    expect(await titles(ctx, work.id)).toEqual(['b2']);
    const tags = await call(ctx, 'GET', `/api/v1/tags?storageId=default`);
    expect(tags.body).toEqual({ tags: [{ tag: '집', count: 1 }] });
    expect((await call(ctx, 'GET', '/api/v1/bundles?storageId=nope')).code).toBe('STORAGE_NOT_FOUND');
    const stats = await call(ctx, 'GET', `/api/v1/storage?storageId=${work.id}`);
    expect(stats.body).toMatchObject({ name: '업무', bundleCount: 1 });
  });

  it('serves and changes a bundle by its id wherever it is', async () => {
    const ctx = await setup();
    const work = await addStorage(ctx, '업무');
    const { bundle } = (await upload(ctx, 'doc', 5, { storageId: work.id })).body;
    const file = await ctx.server.internalApp.inject(bundle.files[0]!.downloadUrl);
    expect(file.body).toBe('ddddd');
    expect((await ctx.server.internalApp.inject(bundle.archiveUrl)).statusCode).toBe(200);
    const marked = await call<SavedBundle>(ctx, 'PATCH', `/api/v1/bundles/${bundle.id}/bookmark`, {
      body: { bookmarked: true },
    });
    expect(marked.body.storage).toMatchObject({ id: work.id, bookmarkedBundleCount: 1 });
    const deleted = await call<{ deletedIds: string[]; storage: StorageDto }>(
      ctx,
      'POST',
      `/api/v1/bundles/batch-delete?storageId=${work.id}`,
      { body: { ids: [bundle.id] } },
    );
    expect(deleted.body).toMatchObject({
      deletedIds: [bundle.id],
      storage: { id: work.id, bundleCount: 0 },
    });
  });

  it('treats requests without a storage as before, even once 기본 is gone', async () => {
    const ctx = await setup();
    const work = await addStorage(ctx, '업무');
    await upload(ctx, 'old-app', 3);
    expect(await titles(ctx, 'default')).toEqual(['old-app']);
    await call(ctx, 'DELETE', '/api/v1/storages/default');
    await upload(ctx, 'old-app-2', 3);
    expect(await titles(ctx, work.id)).toEqual(['old-app-2']);
  });

  it('tells what an upload or an edit would delete', async () => {
    const ctx = await setup();
    const work = await addStorage(ctx, '업무');
    shrinkForTest(ctx, 'default', 100);
    shrinkForTest(ctx, work.id, 100);
    const kept = (await upload(ctx, 'a1', 30)).body.bundle;
    await call(ctx, 'PATCH', `/api/v1/bundles/${kept.id}/bookmark`, { body: { bookmarked: true } });
    const edited = (await upload(ctx, 'a2', 30)).body.bundle;
    await upload(ctx, 'a3', 30);
    const ask = async (storageId: string, addBytes: number, bundleId?: string) =>
      (
        await call(
          ctx,
          'GET',
          `/api/v1/storages/${storageId}/evictions?addBytes=${addBytes}${bundleId ? `&bundleId=${bundleId}` : ''}`,
        )
      ).body;
    expect(await ask('default', 10)).toEqual({ bundleCount: 0, totalBytes: 0 });
    expect(await ask('default', 20)).toEqual({ bundleCount: 1, totalBytes: 30 });
    expect(await ask('default', 40, edited.id)).toEqual({ bundleCount: 0, totalBytes: 0 });
    expect(await ask('default', 60, edited.id)).toEqual({ bundleCount: 1, totalBytes: 30 });
    expect(await ask(work.id, 100, edited.id)).toEqual({ bundleCount: 0, totalBytes: 0 });
    // Nothing makes room beside the bookmark, so nobody is asked about a deletion.
    expect(await ask('default', 80)).toMatchObject({ error: { code: 'BOOKMARK_STORAGE_FULL' } });
    expect(await ask('default', 101)).toMatchObject({
      error: { code: 'BUNDLE_EXCEEDS_MAX_STORAGE' },
    });
  });
});

describe('Moving a bundle to another storage', () => {
  const edit = (ctx: TestContext, bundle: BundleDto, storageId: string, extra = 0) =>
    send(
      ctx,
      'PATCH',
      `/api/v1/bundles/${bundle.id}?storageId=${storageId}`,
      { title: '옮김', keepFileIds: JSON.stringify(bundle.files.map((file) => file.id)) },
      extra > 0 ? [{ name: 'extra.bin', size: extra }] : [],
    );

  it('keeps the bundle, its files and its marks, and cleans up the storage it goes to', async () => {
    const ctx = await setup();
    const work = await addStorage(ctx, '업무');
    shrinkForTest(ctx, work.id, 100);
    const other = crypto.randomUUID();
    const victim = (await upload(ctx, 'victim', 60, { storageId: work.id })).body.bundle;
    const moving = (await upload(ctx, 'moving', 40, { tags: '태그' })).body.bundle;
    await call(ctx, 'PATCH', `/api/v1/bundles/${moving.id}/bookmark`, { body: { bookmarked: true } });
    await call(ctx, 'POST', '/api/v1/storages/default/seen', { body: {}, viewer: other });

    const res = await edit(ctx, moving, work.id, 10);
    expect(res.status).toBe(200);
    expect(res.body.evictedBundleIds).toEqual([victim.id]);
    expect(res.body.storage).toMatchObject({ id: work.id, usedBytes: 50, bundleCount: 1 });
    expect(res.body.bundle).toMatchObject({
      id: moving.id,
      title: '옮김',
      createdAt: moving.createdAt,
      bookmarked: true,
      tags: ['태그'],
      fileCount: 2,
    });
    expect(await titles(ctx, 'default')).toEqual([]);
    expect(await titles(ctx, work.id)).toEqual(['옮김']);
    for (const file of res.body.bundle.files) {
      expect((await ctx.server.internalApp.inject(file.downloadUrl)).statusCode).toBe(200);
    }
    expect(await exists(path.join(ctx.dataDir, 'files', victim.id))).toBe(false);
    expect((await listStorages(ctx, other)).items.map((item) => item.unseenCount)).toEqual([0, 0]);
  });

  it('judges the size by the storage it goes to and changes nothing when it does not fit', async () => {
    const ctx = await setup();
    const work = await addStorage(ctx, '업무');
    shrinkForTest(ctx, 'default', 50);
    shrinkForTest(ctx, work.id, 100);
    const moving = (await upload(ctx, 'moving', 40)).body.bundle;
    const kept = (await upload(ctx, 'kept', 50, { storageId: work.id })).body.bundle;
    await call(ctx, 'PATCH', `/api/v1/bundles/${kept.id}/bookmark`, { body: { bookmarked: true } });
    const blocked = await edit(ctx, moving, work.id, 20);
    expect([blocked.status, blocked.code]).toEqual([413, 'BOOKMARK_STORAGE_FULL']);
    expect((await edit(ctx, moving, 'nope')).code).toBe('STORAGE_NOT_FOUND');
    expect(await titles(ctx, 'default')).toEqual(['moving']);
    expect(await fs.readdir(path.join(ctx.dataDir, 'files', moving.id))).toHaveLength(1);
    // Too much for the storage it is in, but not for the one it goes to.
    await call(ctx, 'PATCH', `/api/v1/bundles/${kept.id}/bookmark`, { body: { bookmarked: false } });
    expect((await edit(ctx, moving, work.id, 50)).status).toBe(200);
  });

  it('never leaves a stored bundle without its files when a step of the move fails', async () => {
    const ctx = await setup();
    const work = await addStorage(ctx, '업무');
    const moving = (await upload(ctx, 'moving', 8)).body.bundle;
    const source = ctx.server.storages.get('default').bundles;
    const target = ctx.server.storages.get(work.id).bundles;
    const fail = () => {
      throw new Error('disk full');
    };
    const files = () => fs.readdir(path.join(ctx.dataDir, 'files', moving.id));

    const forget = vi.spyOn(source, 'forgetMovedBundle').mockImplementationOnce(fail);
    expect((await edit(ctx, moving, work.id, 5)).status).toBe(500);
    expect(forget).toHaveBeenCalledTimes(1);
    expect([source.hasBundle(moving.id), target.hasBundle(moving.id)]).toEqual([true, false]);
    expect(await files()).toHaveLength(1);

    vi.spyOn(target, 'evictOldest').mockImplementationOnce(fail);
    expect((await edit(ctx, moving, work.id, 5)).status).toBe(500);
    expect([source.hasBundle(moving.id), target.hasBundle(moving.id)]).toEqual([false, true]);
    expect((await files()).sort()).toEqual(
      target
        .getBundleById(moving.id)!
        .files.map((file) => file.id)
        .sort(),
    );
  });

  it('finishes a move that was interrupted between the two databases', async () => {
    const ctx = await setup();
    const work = await addStorage(ctx, '업무');
    const { bundle } = (await upload(ctx, 'moving', 8)).body;
    const source = ctx.server.storages.get('default').bundles;
    const { files, tags, ...record } = source.getBundleById(bundle.id)!;
    ctx.server.storages.get(work.id).bundles.receiveMovedBundle({
      bundle: record,
      files,
      tags,
      viewerIds: [],
      movedFrom: 'default',
      maxStorageBytes: GB,
    });
    await ctx.server.stop();

    const restarted = await createArielDropServer(ctx.config);
    cleanups.push(() => restarted.stop());
    expect(restarted.storages.get('default').bundles.hasBundle(bundle.id)).toBe(false);
    const moved = restarted.storages.get(work.id).bundles;
    expect(moved.hasBundle(bundle.id)).toBe(true);
    expect(moved.listUnfinishedMoves()).toEqual([]);
    const file = await restarted.internalApp.inject(bundle.files[0]!.downloadUrl);
    expect(file.body).toBe('mmmmmmmm');
  });
});

describe('Unseen bundles', () => {
  it('counts per viewer and storage until the download screen was opened', async () => {
    const ctx = await setup();
    const work = await addStorage(ctx, '업무');
    const other = crypto.randomUUID();
    await upload(ctx, 'a', 1);
    await upload(ctx, 'b', 1, { storageId: work.id });
    await upload(ctx, 'c', 1, { viewer: null });
    const unseen = async (viewer: string | null) =>
      (await listStorages(ctx, viewer)).items.map((item) => item.unseenCount);
    expect(await unseen(VIEWER)).toEqual([1, 0]);
    expect(await unseen(other)).toEqual([2, 1]);
    expect(await unseen(null)).toEqual([0, 0]);
    expect(await unseen('not a uuid')).toEqual([0, 0]);

    const seen = await call(ctx, 'POST', '/api/v1/storages/default/seen', { body: {}, viewer: other });
    expect(seen.body).toEqual({ id: 'default', unseenCount: 0 });
    expect(await unseen(other)).toEqual([0, 1]);
    expect(await unseen(VIEWER)).toEqual([1, 0]);
    await upload(ctx, 'd', 1);
    expect(await unseen(other)).toEqual([1, 1]);
  });

  it('uses the device of a signed request and forgets it with the device', async () => {
    const ctx = await setup();
    const { privateKey, publicKeyPem } = generateP256KeyPair();
    const registered = await ctx.server.externalApp.inject({
      method: 'POST',
      url: '/api/v1/devices/register',
      payload: { name: 'Phone', publicKey: publicKeyPem },
    });
    const deviceId = registered.json().device.id as string;
    ctx.server.db.approveDevice(deviceId, Date.now());
    const signed = (method: Method, url: string, body?: string) =>
      ctx.server.externalApp.inject({
        method,
        url,
        headers: {
          ...signRequestHeaders({ deviceId, privateKey, method, url, body }),
          ...(body ? { 'content-type': 'application/json' } : {}),
        },
        ...(body ? { payload: body } : {}),
      });
    expect((await ctx.server.externalApp.inject('/api/v1/storages')).statusCode).toBe(401);
    await upload(ctx, 'web', 1);
    const list = await signed('GET', '/api/v1/storages');
    expect(list.json<StorageListDto>().items[0]!.unseenCount).toBe(1);
    await signed('POST', '/api/v1/storages/default/seen', '{}');
    expect((await signed('GET', '/api/v1/storages')).json().items[0].unseenCount).toBe(0);
    const added = await signed(
      'POST',
      '/api/v1/storages',
      JSON.stringify({ name: '폰', maxBytes: GB }),
    );
    expect(added.statusCode).toBe(201);

    const { contentType, payload } = buildMultipartPayload([
      { type: 'file', filename: 'p.txt', content: 'p' },
    ]);
    const url = `/api/v1/bundles?storageId=${added.json().storage.id}`;
    const sent = await ctx.server.externalApp.inject({
      method: 'POST',
      url,
      headers: {
        ...signRequestHeaders({ deviceId, privateKey, method: 'POST', url, unsignedPayload: true }),
        'content-type': contentType,
      },
      payload,
    });
    expect(sent.statusCode).toBe(201);
    expect(sent.json<SavedBundle>().bundle.uploadedByDeviceId).toBe(deviceId);
    expect((await signed('GET', '/api/v1/storages')).json().items[1].unseenCount).toBe(0);

    await ctx.server.internalApp.inject({
      method: 'DELETE',
      url: `/api/v1/admin/devices/${deviceId}`,
      headers: { 'x-ariel-admin': '1' },
    });
    const stored = ctx.server.storages.findByBundle(sent.json<SavedBundle>().bundle.id)!;
    const id = sent.json<SavedBundle>().bundle.id;
    expect(stored.bundles.getBundleById(id)!.uploadedByDeviceId).toBeNull();
    expect(stored.bundles.listViewerIds(id)).toEqual([]);
  });
});

describe('Bundles of versions with a single database', () => {
  const LEGACY = `
    CREATE TABLE devices (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, model TEXT, public_key_pem TEXT NOT NULL,
      fingerprint TEXT NOT NULL UNIQUE, status TEXT NOT NULL, created_at INTEGER NOT NULL,
      approved_at INTEGER, revoked_at INTEGER, last_used_at INTEGER,
      direct_receive_enabled INTEGER NOT NULL DEFAULT 0, fcm_token TEXT, fcm_token_updated_at INTEGER
    );
    CREATE TABLE bundles (
      id TEXT PRIMARY KEY, title TEXT, memo TEXT, total_size INTEGER NOT NULL,
      file_count INTEGER NOT NULL, created_at INTEGER NOT NULL,
      uploaded_by_device_id TEXT REFERENCES devices(id) ON DELETE SET NULL,
      bookmarked INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE files (
      id TEXT PRIMARY KEY, bundle_id TEXT NOT NULL REFERENCES bundles(id) ON DELETE CASCADE,
      original_name TEXT NOT NULL, mime_type TEXT NOT NULL, size INTEGER NOT NULL,
      sha256 TEXT NOT NULL, storage_key TEXT NOT NULL UNIQUE, thumb_key TEXT,
      width INTEGER, height INTEGER, sort_order INTEGER NOT NULL, created_at INTEGER NOT NULL,
      duration_sec REAL
    );
    CREATE TABLE bundle_tags (
      bundle_id TEXT NOT NULL, tag TEXT NOT NULL, sort_order INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (bundle_id, tag), FOREIGN KEY (bundle_id) REFERENCES bundles(id) ON DELETE CASCADE
    );
    INSERT INTO devices (id, name, public_key_pem, fingerprint, status, created_at)
      VALUES ('phone', 'Phone', 'pem', 'fp', 'APPROVED', 1);
    INSERT INTO bundles VALUES ('b1', '첫 묶음', '메모', 3, 1, 1000, 'phone', 1),
                               ('b2', NULL, NULL, 4, 1, 1000, NULL, 0);
    INSERT INTO files VALUES
      ('f1', 'b1', 'a.txt', 'text/plain', 3, 'x', 'b1/f1', NULL, NULL, NULL, 0, 1000, NULL),
      ('f2', 'b2', 'b.mp4', 'video/mp4', 4, 'y', 'b2/f2', 'b2/f2.webp', 640, 360, 0, 1000, 2.5);
    INSERT INTO bundle_tags VALUES ('b1', '나', 0), ('b1', '가', 1);
  `;

  async function legacyConfig(): Promise<AppConfig> {
    const dir = await tempDir();
    const config = {
      ...loadConfig({ DATA_DIR: dir, WEB_DIST_DIR: '', LOG_LEVEL: 'silent' }, dir),
      internalPort: 0,
      externalPort: 0,
      maxStorageBytes: 5 * GB,
      videoPreencodeEnabled: false,
    };
    const old = new DatabaseSync(config.sqlitePath);
    old.exec(LEGACY);
    old.close();
    for (const [key, text] of [
      ['b1/f1', 'abc'],
      ['b2/f2', 'wxyz'],
    ] as const) {
      await fs.mkdir(path.join(dir, 'files', path.dirname(key)), { recursive: true });
      await fs.writeFile(path.join(dir, 'files', key), text);
    }
    return config;
  }

  const start = async (config: AppConfig) => {
    const server = await createArielDropServer(config);
    cleanups.push(() => server.stop());
    return server;
  };

  const tables = (file: string) => {
    const db = new DatabaseSync(file, { readOnly: true });
    const rows = db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table'`).all();
    db.close();
    return rows.map((row) => row.name as string);
  };

  async function expectEverything(config: AppConfig) {
    const server = await start(config);
    const { record, bundles } = server.storages.first();
    expect(record).toMatchObject({ id: 'default', name: '기본', maxBytes: 5 * GB });
    expect(bundles.listBundles().items.map((item) => item.id)).toEqual(['b2', 'b1']);
    expect(bundles.getBundleById('b1')).toMatchObject({
      title: '첫 묶음',
      memo: '메모',
      bookmarked: true,
      uploadedByDeviceId: 'phone',
      tags: ['나', '가'],
    });
    expect(bundles.getFileById('f2')).toMatchObject({ thumbKey: 'b2/f2.webp', durationSec: 2.5 });
    expect(bundles.countUnseen('device:phone')).toBe(1);
    expect((await server.internalApp.inject('/api/v1/files/f1/download')).body).toBe('abc');
    expect((await server.internalApp.inject('/api/v1/files/f2/download')).body).toBe('wxyz');
    expect(server.db.getDeviceById('phone')?.status).toBe('APPROVED');
    await server.stop();
    expect(tables(config.sqlitePath)).not.toContain('bundles');
  }

  it('move into 기본 with everything that belongs to them, once', async () => {
    const config = await legacyConfig();
    await expectEverything(config);
    await expectEverything(config);
  });

  it('are complete after a start that stopped before the old tables were dropped', async () => {
    const config = await legacyConfig();
    const db = new ArielDatabase(config.sqlitePath);
    db.dropLegacyBundles = () => {
      throw new Error('power loss');
    };
    expect(() => new StorageRegistry(config, db)).toThrow('power loss');
    expect(db.listStorages()).toEqual([]);
    db.close();
    expect(tables(config.sqlitePath)).toContain('bundles');
    // Whatever the first try left is not trusted.
    const half = new DatabaseSync(path.join(config.dataDir, 'storages', 'default.db'));
    half.exec(`UPDATE bundles SET title = '깨짐', total_size = 1 WHERE id = 'b1'`);
    half.close();
    await expectEverything(config);
  });

  it('stay in the old database when they cannot be copied', async () => {
    const config = await legacyConfig();
    const old = new DatabaseSync(config.sqlitePath);
    old.exec(`PRAGMA foreign_keys = OFF; PRAGMA ignore_check_constraints = ON;
              UPDATE bundles SET total_size = -1 WHERE id = 'b1';`);
    old.close();
    await expect(createArielDropServer(config)).rejects.toThrow();
    expect(tables(config.sqlitePath)).toContain('bundles');
    expect(await fs.readFile(path.join(config.dataDir, 'files', 'b1', 'f1'), 'utf8')).toBe('abc');
  });
});

describe('Starting on existing data', () => {
  it('refuses to run beside another server and leaves its files alone', async () => {
    const ctx = await setup();
    const staged = path.join(ctx.dataDir, 'staging', 'receiving');
    await fs.mkdir(staged);
    await expect(createArielDropServer(ctx.config)).rejects.toThrow('already using');
    expect(await exists(staged)).toBe(true);
  });

  it('stops instead of deleting the files of a storage whose database is missing', async () => {
    const ctx = await setup();
    const work = await addStorage(ctx, '업무');
    const { bundle } = (await upload(ctx, 'doc', 4, { storageId: work.id })).body;
    await ctx.server.stop();
    const database = path.join(ctx.dataDir, 'storages', `${work.id}.db`);
    await fs.rename(database, `${database}.away`);
    await expect(createArielDropServer(ctx.config)).rejects.toThrow('is missing');
    expect(await exists(path.join(ctx.dataDir, 'files', bundle.id))).toBe(true);
    expect(await exists(database)).toBe(false);

    // Back in its place, everything is there again.
    await fs.rename(`${database}.away`, database);
    const restarted = await createArielDropServer(ctx.config);
    cleanups.push(() => restarted.stop());
    expect(restarted.storages.get(work.id).bundles.hasBundle(bundle.id)).toBe(true);
  });

  it('finishes deleting a storage when only its registration was gone', async () => {
    const ctx = await setup();
    const work = await addStorage(ctx, '업무');
    const mine = (await upload(ctx, 'mine', 4)).body.bundle;
    const gone = (await upload(ctx, 'gone', 4, { storageId: work.id })).body.bundle;
    await ctx.server.stop();
    const db = new DatabaseSync(ctx.config.sqlitePath);
    db.prepare('DELETE FROM storages WHERE id = ?').run(work.id);
    db.close();
    await fs.writeFile(path.join(ctx.dataDir, 'storages', 'stray.db-wal'), 'x');

    const restarted = await createArielDropServer(ctx.config);
    cleanups.push(() => restarted.stop());
    const left = await fs.readdir(path.join(ctx.dataDir, 'storages'));
    expect(left.filter((name) => !name.startsWith('default.db'))).toEqual([]);
    expect(await fs.readdir(path.join(ctx.dataDir, 'files'))).toEqual([mine.id]);
    expect(restarted.storages.findByBundle(gone.id)).toBeNull();
  });

  it('accepts single files above the first capacity once a storage is larger', async () => {
    const ctx = await setup({ maxStorageBytes: 10, directTransferMaxStorageBytes: 10 });
    expect((await upload(ctx, 'big', 40)).code).toBe('BUNDLE_EXCEEDS_MAX_STORAGE');
    shrinkForTest(ctx, 'default', 100);
    expect((await upload(ctx, 'big', 40)).status).toBe(201);
  });
});
