import fs from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { BundleDto, PublicDeviceDto, StorageStats } from '../src/types.js';
import {
  type MultipartPart,
  type TestContext,
  buildMultipartPayload,
  createTestContext,
  createTestPngBuffer,
  generateP256KeyPair,
  signRequestHeaders,
} from './helpers.js';

const contexts: TestContext[] = [];

async function setupContext(overrides: Parameters<typeof createTestContext>[0] = {}) {
  const ctx = await createTestContext(overrides);
  contexts.push(ctx);
  return ctx;
}

afterEach(async () => {
  vi.restoreAllMocks();
  while (contexts.length > 0) await contexts.pop()!.cleanup();
});

interface BundleBody {
  bundle: BundleDto;
  evictedBundleIds: string[];
  storage: StorageStats;
}

const field = (name: string, value: string): MultipartPart => ({ type: 'field', name, value });

const file = (filename: string, content: Buffer | string, contentType?: string): MultipartPart => ({
  type: 'file',
  filename,
  content,
  contentType,
});

const sized = (filename: string, size: number) => file(filename, Buffer.alloc(size, 65));

const keep = (...ids: string[]) => field('keepFileIds', JSON.stringify(ids));

async function upload(ctx: TestContext, parts: MultipartPart[]): Promise<BundleBody> {
  const mp = buildMultipartPayload(parts);
  const res = await ctx.server.internalApp.inject({
    method: 'POST',
    url: '/api/v1/bundles',
    headers: { 'content-type': mp.contentType },
    payload: mp.payload,
  });
  expect(res.statusCode).toBe(201);
  return res.json<BundleBody>();
}

async function patch(ctx: TestContext, id: string, parts: MultipartPart[]) {
  const mp = buildMultipartPayload(parts);
  return ctx.server.internalApp.inject({
    method: 'PATCH',
    url: `/api/v1/bundles/${id}`,
    headers: { 'content-type': mp.contentType },
    payload: mp.payload,
  });
}

async function getBundle(ctx: TestContext, id: string): Promise<BundleDto> {
  const res = await ctx.server.internalApp.inject({ method: 'GET', url: `/api/v1/bundles/${id}` });
  expect(res.statusCode).toBe(200);
  return res.json<{ bundle: BundleDto }>().bundle;
}

async function setBookmark(ctx: TestContext, id: string) {
  const res = await ctx.server.internalApp.inject({
    method: 'PATCH',
    url: `/api/v1/bundles/${id}/bookmark`,
    payload: { bookmarked: true },
  });
  expect(res.statusCode).toBe(200);
}

const errorCode = (res: { json: <T>() => T }) => res.json<{ error: { code: string } }>().error.code;

/** Every stored original, thumbnail and staging entry, relative to the data directory. */
async function snapshotDisk(ctx: TestContext): Promise<string[]> {
  const found: string[] = [];
  for (const root of ['files', 'thumbs', 'staging']) {
    const entries = await fs.readdir(path.join(ctx.dataDir, root), {
      recursive: true,
      withFileTypes: true,
    });
    for (const entry of entries) {
      if (entry.isFile()) {
        found.push(path.relative(ctx.dataDir, path.join(entry.parentPath, entry.name)));
      }
    }
  }
  return found.sort();
}

describe('Bundle edit (PATCH /api/v1/bundles/:id)', () => {
  it('edits and clears metadata while keeping files, createdAt and bookmark', async () => {
    const ctx = await setupContext();
    const { bundle } = await upload(ctx, [
      field('title', '원래 제목'),
      field('memo', '원래 메모'),
      field('tags', '["여행"]'),
      file('a.txt', 'hello'),
    ]);
    await setBookmark(ctx, bundle.id);
    const fileId = bundle.files[0]!.id;
    const disk = await snapshotDisk(ctx);

    const res = await patch(ctx, bundle.id, [
      field('title', '  새 제목  '),
      field('memo', '새 메모'),
      field('tags', '["#업무","사진","업무"]'),
      keep(fileId),
    ]);
    expect(res.statusCode).toBe(200);
    const body = res.json<BundleBody>();
    expect(body.evictedBundleIds).toEqual([]);
    expect(body.storage.usedBytes).toBe(5);
    expect(body.bundle).toEqual({
      ...bundle,
      title: '새 제목',
      memo: '새 메모',
      tags: ['업무', '사진'],
      bookmarked: true,
    });
    expect(await getBundle(ctx, bundle.id)).toEqual(body.bundle);

    // Fields that are not sent stay as they are.
    const untouched = await patch(ctx, bundle.id, [keep(fileId)]);
    expect(untouched.statusCode).toBe(200);
    expect(untouched.json<BundleBody>().bundle).toEqual(body.bundle);

    for (const emptyTags of ['', '[]']) {
      await patch(ctx, bundle.id, [field('tags', 'x'), keep(fileId)]);
      const cleared = await patch(ctx, bundle.id, [
        field('title', ''),
        field('memo', '   '),
        field('tags', emptyTags),
        keep(fileId),
      ]);
      expect(cleared.statusCode).toBe(200);
      expect(cleared.json<BundleBody>().bundle).toEqual({
        ...bundle,
        title: null,
        memo: null,
        tags: [],
        bookmarked: true,
      });
    }
    expect(await snapshotDisk(ctx)).toEqual(disk);
  });

  it('removes, reorders and adds files and deletes every asset of the removed ones', async () => {
    const ctx = await setupContext();
    const largePng = await sharp({
      create: { width: 2200, height: 1600, channels: 4, background: { r: 1, g: 2, b: 3, alpha: 1 } },
    })
      .png({ compressionLevel: 0 })
      .toBuffer();
    const { bundle } = await upload(ctx, [
      file('large.png', largePng, 'image/png'),
      file('first.txt', 'first'),
      file('second.txt', 'second'),
    ]);
    const [large, first, second] = bundle.files;
    const previewRes = await ctx.server.internalApp.inject({
      method: 'GET',
      url: large!.previewUrl!,
    });
    expect(previewRes.statusCode).toBe(200);
    const assetsOfLarge = [
      `files/${bundle.id}/${large!.id}`,
      `thumbs/${bundle.id}/${large!.id}.preview.webp`,
      `thumbs/${bundle.id}/${large!.id}.webp`,
    ];
    expect(await snapshotDisk(ctx)).toEqual(expect.arrayContaining(assetsOfLarge));

    const addedPng = await createTestPngBuffer(90, 70);
    // Files may arrive before keepFileIds, and repeated ids count once.
    const res = await patch(ctx, bundle.id, [
      file('new.png', addedPng, 'image/png'),
      keep(second!.id, first!.id, second!.id),
      file('new.txt', 'brand new'),
    ]);
    expect(res.statusCode).toBe(200);
    const updated = res.json<BundleBody>().bundle;
    expect(updated.files.map((f) => f.originalName)).toEqual([
      'second.txt',
      'first.txt',
      'new.png',
      'new.txt',
    ]);
    expect(updated.files.map((f) => f.sortOrder)).toEqual([0, 1, 2, 3]);
    expect(updated.fileCount).toBe(4);
    expect(updated.totalSize).toBe(5 + 6 + addedPng.length + 9);
    expect(await getBundle(ctx, bundle.id)).toEqual(updated);

    const added = updated.files[2]!;
    expect(added).toMatchObject({ hasThumbnail: true, width: 90, height: 70 });
    const thumbRes = await ctx.server.internalApp.inject({ method: 'GET', url: added.thumbnailUrl! });
    expect(thumbRes.statusCode).toBe(200);
    const removedRes = await ctx.server.internalApp.inject({
      method: 'GET',
      url: large!.downloadUrl,
    });
    expect(removedRes.statusCode).toBe(404);

    expect(await snapshotDisk(ctx)).toEqual(
      [
        ...updated.files.map((f) => `files/${bundle.id}/${f.id}`),
        `thumbs/${bundle.id}/${added.id}.webp`,
      ].sort(),
    );
  });

  it('lets an APPROVED device edit over the external listener and rejects the others', async () => {
    const ctx = await setupContext();
    const { bundle } = await upload(ctx, [field('title', 'before'), file('a.txt', 'a')]);
    const kp = generateP256KeyPair();
    const regRes = await ctx.server.externalApp.inject({
      method: 'POST',
      url: '/api/v1/devices/register',
      payload: { name: 'Phone', publicKey: kp.publicKeyDerBase64 },
    });
    const deviceId = regRes.json<{ device: PublicDeviceDto }>().device.id;
    const url = `/api/v1/bundles/${bundle.id}`;
    const signedPatch = (title: string) => {
      const mp = buildMultipartPayload([
        field('title', title),
        keep(bundle.files[0]!.id),
        file('b.txt', 'from-device'),
      ]);
      return ctx.server.externalApp.inject({
        method: 'PATCH',
        url,
        headers: {
          'content-type': mp.contentType,
          ...signRequestHeaders({
            deviceId,
            privateKey: kp.privateKey,
            method: 'PATCH',
            url,
            timestampSec: Math.floor(ctx.nowMs() / 1000),
            unsignedPayload: true,
          }),
        },
        payload: mp.payload,
      });
    };
    const admin = (action: 'approve' | 'revoke') =>
      ctx.server.internalApp.inject({
        method: 'POST',
        url: `/api/v1/admin/devices/${deviceId}/${action}`,
        headers: { 'x-ariel-admin': '1' },
      });

    const pending = await signedPatch('pending');
    expect(pending.statusCode).toBe(403);
    expect(errorCode(pending)).toBe('DEVICE_PENDING');

    await admin('approve');
    const approved = await signedPatch('after');
    expect(approved.statusCode).toBe(200);
    const updated = approved.json<BundleBody>().bundle;
    expect(updated.title).toBe('after');
    expect(updated.fileCount).toBe(2);
    expect(updated.uploadedByDeviceId).toBeNull();

    await admin('revoke');
    const revoked = await signedPatch('revoked');
    expect(revoked.statusCode).toBe(403);
    expect(errorCode(revoked)).toBe('DEVICE_REVOKED');
    expect(await getBundle(ctx, bundle.id)).toEqual(updated);
  });

  it('rejects invalid metadata and keepFileIds and leaves the bundle and disk untouched', async () => {
    const ctx = await setupContext();
    const { bundle } = await upload(ctx, [field('title', 'keep me'), file('a.txt', 'a')]);
    const other = await upload(ctx, [file('other.txt', 'other')]);
    const id = bundle.id;
    const fileId = bundle.files[0]!.id;
    const disk = await snapshotDisk(ctx);
    const added = file('new.txt', 'new');

    const cases: Array<[string, MultipartPart[]]> = [
      ['EMPTY_BUNDLE', [field('title', 'x'), keep()]],
      ['INVALID_KEEP_FILES', [added]],
      ['INVALID_KEEP_FILES', [field('keepFileIds', ''), added]],
      ['INVALID_KEEP_FILES', [field('keepFileIds', fileId), added]],
      ['INVALID_KEEP_FILES', [field('keepFileIds', `"${fileId}"`), added]],
      ['INVALID_KEEP_FILES', [field('keepFileIds', '[1]'), added]],
      ['INVALID_KEEP_FILES', [field('keepFileIds', `["${'a'.repeat(1_100_000)}"]`), added]],
      ['INVALID_KEEP_FILES', [added, keep(fileId, other.bundle.files[0]!.id)]],
      ['TITLE_TOO_LONG', [field('title', 'a'.repeat(201)), keep(fileId)]],
      ['MEMO_TOO_LONG', [field('memo', 'a'.repeat(4001)), keep(fileId)]],
      ['INVALID_TAGS', [field('tags', '[1]'), keep(fileId)]],
    ];
    for (const [code, parts] of cases) {
      const res = await patch(ctx, id, parts);
      expect([res.statusCode, errorCode(res)]).toEqual([400, code]);
    }

    const missing = await patch(ctx, 'no-such-bundle', [keep(), added]);
    expect(missing.statusCode).toBe(404);
    expect(errorCode(missing)).toBe('BUNDLE_NOT_FOUND');

    const json = await ctx.server.internalApp.inject({
      method: 'PATCH',
      url: `/api/v1/bundles/${id}`,
      payload: { title: 'x' },
    });
    expect(json.statusCode).toBe(400);
    expect(errorCode(json)).toBe('INVALID_CONTENT_TYPE');

    expect(await getBundle(ctx, id)).toEqual(bundle);
    expect(await snapshotDisk(ctx)).toEqual(disk);
  });

  it('rejects a truncated multipart edit and leaves the bundle and disk untouched', async () => {
    const ctx = await setupContext();
    const { bundle } = await upload(ctx, [field('title', 'keep me'), file('a.txt', 'a')]);
    const id = bundle.id;
    const fileId = bundle.files[0]!.id;
    const disk = await snapshotDisk(ctx);
    const added = file('new.txt', 'new');

    // The body stops inside the closing boundary, after the new file was fully received.
    const mp = buildMultipartPayload([added, keep(fileId)]);
    const cut = await ctx.server.internalApp.inject({
      method: 'PATCH',
      url: `/api/v1/bundles/${id}`,
      headers: { 'content-type': mp.contentType },
      payload: mp.payload.subarray(0, mp.payload.length - 10),
    });
    expect(cut.statusCode).toBe(400);
    expect(errorCode(cut)).toBe('INCOMPLETE_UPLOAD');

    expect(await getBundle(ctx, id)).toEqual(bundle);
    expect(await snapshotDisk(ctx)).toEqual(disk);
  });

  it('rejects an edit above the single bundle limit whichever part comes first', async () => {
    const ctx = await setupContext({ maxStorageBytes: 1000 });
    const { bundle } = await upload(ctx, [sized('a.bin', 600)]);
    const fileId = bundle.files[0]!.id;
    const disk = await snapshotDisk(ctx);

    for (const parts of [
      [keep(fileId), sized('b.bin', 401)],
      [sized('b.bin', 401), keep(fileId)],
      [keep(), sized('b.bin', 1001)],
    ]) {
      const res = await patch(ctx, bundle.id, parts);
      expect(res.statusCode).toBe(413);
      expect(errorCode(res)).toBe('BUNDLE_EXCEEDS_MAX_STORAGE');
      expect(res.headers.connection).toBe('close');
    }
    expect(await getBundle(ctx, bundle.id)).toEqual(bundle);
    expect(await snapshotDisk(ctx)).toEqual(disk);

    // Removed files do not count: the whole limit is available to their replacement.
    const replaced = await patch(ctx, bundle.id, [keep(), sized('c.bin', 1000)]);
    expect(replaced.statusCode).toBe(200);
    expect(replaced.json<BundleBody>().storage.usedBytes).toBe(1000);
  });

  it.each([
    ['bookmarked', true],
    ['not bookmarked', false],
  ])('rejects an edit that bookmarks leave no room for (target %s)', async (_label, marked) => {
    const ctx = await setupContext({ maxStorageBytes: 1000 });
    const other = await upload(ctx, [sized('other.bin', 600)]);
    const target = await upload(ctx, [sized('target.bin', 300)]);
    await setBookmark(ctx, other.bundle.id);
    if (marked) await setBookmark(ctx, target.bundle.id);
    const before = await getBundle(ctx, target.bundle.id);
    const fileId = before.files[0]!.id;
    const disk = await snapshotDisk(ctx);

    const res = await patch(ctx, before.id, [keep(fileId), sized('more.bin', 101)]);
    expect(res.statusCode).toBe(413);
    expect(res.json()).toMatchObject({
      error: {
        code: 'BOOKMARK_STORAGE_FULL',
        details: { maxBytes: 1000, bookmarkedBytes: marked ? 900 : 600, requiredBytes: 401 },
      },
    });
    expect(await getBundle(ctx, before.id)).toEqual(before);
    expect(await snapshotDisk(ctx)).toEqual(disk);

    // The old size of the edited bundle is not counted twice.
    const fits = await patch(ctx, before.id, [keep(fileId), sized('more.bin', 100)]);
    expect(fits.statusCode).toBe(200);
    expect(fits.json<BundleBody>().evictedBundleIds).toEqual([]);
  });

  it('evicts the oldest unbookmarked bundle other than the edited one', async () => {
    const ctx = await setupContext({ maxStorageBytes: 1000 });
    const marked = await upload(ctx, [sized('marked.bin', 200)]);
    const target = await upload(ctx, [sized('target.bin', 200)]);
    const older = await upload(ctx, [sized('older.bin', 200)]);
    const newer = await upload(ctx, [sized('newer.bin', 200)]);
    await setBookmark(ctx, marked.bundle.id);

    const res = await patch(ctx, target.bundle.id, [
      keep(target.bundle.files[0]!.id),
      sized('more.bin', 400),
    ]);
    expect(res.statusCode).toBe(200);
    const body = res.json<BundleBody>();
    expect(body.evictedBundleIds).toEqual([older.bundle.id]);
    expect(body.storage).toMatchObject({ usedBytes: 1000, bundleCount: 3 });
    const survivors = [marked.bundle.id, target.bundle.id, newer.bundle.id].sort();
    expect((await fs.readdir(path.join(ctx.dataDir, 'files'))).sort()).toEqual(survivors);
  });

  it('removes only the newly moved files when the database update fails', async () => {
    const ctx = await setupContext();
    const png = await createTestPngBuffer();
    const { bundle } = await upload(ctx, [file('a.png', png, 'image/png'), file('b.txt', 'b')]);
    const disk = await snapshotDisk(ctx);
    const update = vi.spyOn(ctx.server.storages.first().bundles, 'updateBundleAndEvictFifo').mockImplementation(() => {
      throw new Error('database failure');
    });

    const res = await patch(ctx, bundle.id, [keep(), file('new.png', png, 'image/png')]);
    expect(res.statusCode).toBe(500);
    expect(update).toHaveBeenCalledOnce();
    expect(await getBundle(ctx, bundle.id)).toEqual(bundle);
    expect(await snapshotDisk(ctx)).toEqual(disk);
  });
});
