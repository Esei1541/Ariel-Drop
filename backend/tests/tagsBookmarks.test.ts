import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';
import { BundleDatabase } from '../src/db/bundleDatabase.js';
import { ArielDatabase } from '../src/db/database.js';
import { StorageRegistry } from '../src/storage/storageRegistry.js';
import { normalizeTags } from '../src/tags.js';
import type { BundleDto, PublicDeviceDto, StorageStats, TagCountDto } from '../src/types.js';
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
const tempDirs: string[] = [];

async function setupContext(overrides: Parameters<typeof createTestContext>[0] = {}) {
  const ctx = await createTestContext(overrides);
  contexts.push(ctx);
  return ctx;
}

afterEach(async () => {
  while (contexts.length > 0) await contexts.pop()!.cleanup();
  while (tempDirs.length > 0) await fs.rm(tempDirs.pop()!, { recursive: true, force: true });
});

interface UploadInput {
  title?: string;
  memo?: string;
  /** Raw values of the `tags` fields, one field each. */
  tags?: string[];
  files?: Array<{ name: string; content: Buffer | string; type?: string }>;
}

function buildUpload(input: UploadInput) {
  const parts: MultipartPart[] = [];
  if (input.title !== undefined) parts.push({ type: 'field', name: 'title', value: input.title });
  if (input.memo !== undefined) parts.push({ type: 'field', name: 'memo', value: input.memo });
  for (const value of input.tags ?? []) parts.push({ type: 'field', name: 'tags', value });
  for (const file of input.files ?? [{ name: 'a.txt', content: 'hello' }]) {
    parts.push({ type: 'file', filename: file.name, contentType: file.type, content: file.content });
  }
  return buildMultipartPayload(parts);
}

async function tryUpload(ctx: TestContext, input: UploadInput) {
  const mp = buildUpload(input);
  return ctx.server.internalApp.inject({
    method: 'POST',
    url: '/api/v1/bundles',
    headers: { 'content-type': mp.contentType },
    payload: mp.payload,
  });
}

interface UploadBody {
  bundle: BundleDto;
  evictedBundleIds: string[];
  storage: StorageStats;
}

async function upload(ctx: TestContext, input: UploadInput): Promise<UploadBody> {
  const res = await tryUpload(ctx, input);
  expect(res.statusCode).toBe(201);
  return res.json<UploadBody>();
}

const uploadSized = (ctx: TestContext, title: string, size: number) =>
  tryUpload(ctx, { title, files: [{ name: `${title}.bin`, content: Buffer.alloc(size, 65) }] });

async function setBookmark(ctx: TestContext, id: string, bookmarked: boolean) {
  const res = await ctx.server.internalApp.inject({
    method: 'PATCH',
    url: `/api/v1/bundles/${id}/bookmark`,
    payload: { bookmarked },
  });
  expect(res.statusCode).toBe(200);
  return res.json<{ bundle: BundleDto; storage: StorageStats }>();
}

async function list(ctx: TestContext, query: Record<string, string> = {}) {
  const res = await ctx.server.internalApp.inject({ method: 'GET', url: '/api/v1/bundles', query });
  expect(res.statusCode).toBe(200);
  return res.json<{ items: BundleDto[]; total: number }>();
}

/** Titles of the bundles found, in alphabetical order. */
async function search(ctx: TestContext, query: Record<string, string>) {
  const { items, total } = await list(ctx, query);
  expect(total).toBe(items.length);
  return items.map((item) => item.title).sort();
}

async function tagCounts(ctx: TestContext, query: Record<string, string> = {}) {
  const res = await ctx.server.internalApp.inject({ method: 'GET', url: '/api/v1/tags', query });
  expect(res.statusCode).toBe(200);
  return res.json<{ tags: TagCountDto[] }>().tags;
}

const errorCode = (res: { json: <T>() => T }) => res.json<{ error: { code: string } }>().error.code;

describe('normalizeTags', () => {
  it('strips leading #, drops empty or repeated tags, and refuses whitespace inside a tag', () => {
    expect(normalizeTags(['  ##여행 ', '#', '   ', 'Work', '#WORK', 'C#', '여행'])).toEqual([
      '여행',
      'Work',
      'C#',
    ]);
    expect(normalizeTags([])).toEqual([]);
    for (const bad of ['여행 사진', '  ##여행  사진 ', '여름\t휴가', '봄\n소풍']) {
      expect(() => normalizeTags([bad])).toThrow(
        expect.objectContaining({ statusCode: 400, code: 'TAG_CONTAINS_WHITESPACE' }),
      );
    }
  });

  it('joins split letters before it compares and measures tags', () => {
    expect(normalizeTags(['여행'.normalize('NFD'), '여행', 'É'.normalize('NFD'), 'é'])).toEqual(['여행', 'É']);
    expect(normalizeTags(['각'.repeat(50).normalize('NFD')])).toEqual(['각'.repeat(50)]);
  });

  it('enforces the limits after normalizing', () => {
    expect(normalizeTags([`# ${'가'.repeat(50)} `])).toEqual(['가'.repeat(50)]);
    expect(() => normalizeTags(['가'.repeat(51)])).toThrow(
      expect.objectContaining({ statusCode: 400, code: 'TAG_TOO_LONG' }),
    );
    const twenty = Array.from({ length: 20 }, (_, i) => `tag${i}`);
    expect(normalizeTags([...twenty, 'TAG0', ' '])).toEqual(twenty);
    expect(() => normalizeTags([...twenty, 'onemore'])).toThrow(
      expect.objectContaining({ statusCode: 400, code: 'TOO_MANY_TAGS' }),
    );
  });
});

describe('Migration of databases without bookmarks and tags', () => {
  it('keeps existing bundles and files and can run repeatedly', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'arieldrop-migrate-'));
    tempDirs.push(dir);
    const sqlitePath = path.join(dir, 'arieldrop.db');
    const old = new DatabaseSync(sqlitePath);
    old.exec(`
      CREATE TABLE devices (
        id TEXT PRIMARY KEY, name TEXT NOT NULL, model TEXT, public_key_pem TEXT NOT NULL,
        fingerprint TEXT NOT NULL UNIQUE, status TEXT NOT NULL, created_at INTEGER NOT NULL,
        approved_at INTEGER, revoked_at INTEGER, last_used_at INTEGER
      );
      CREATE TABLE bundles (
        id TEXT PRIMARY KEY, title TEXT, memo TEXT,
        total_size INTEGER NOT NULL CHECK (total_size >= 0),
        file_count INTEGER NOT NULL CHECK (file_count > 0),
        created_at INTEGER NOT NULL,
        uploaded_by_device_id TEXT REFERENCES devices(id) ON DELETE SET NULL
      );
      CREATE TABLE files (
        id TEXT PRIMARY KEY, bundle_id TEXT NOT NULL REFERENCES bundles(id) ON DELETE CASCADE,
        original_name TEXT NOT NULL, mime_type TEXT NOT NULL, size INTEGER NOT NULL,
        sha256 TEXT NOT NULL, storage_key TEXT NOT NULL UNIQUE, thumb_key TEXT,
        width INTEGER, height INTEGER, sort_order INTEGER NOT NULL, created_at INTEGER NOT NULL
      );
      INSERT INTO bundles VALUES ('old-1', '예전 묶음', '메모', 3, 1, 1000, NULL);
      INSERT INTO files VALUES
        ('file-1', 'old-1', 'a.txt', 'text/plain', 3, 'abc', 'old-1/file-1', NULL, NULL, NULL, 0, 1000);
    `);
    old.close();

    const config = loadConfig({ DATA_DIR: dir, SQLITE_PATH: sqlitePath }, dir);
    const open = () => {
      const db = new ArielDatabase(sqlitePath);
      const storages = new StorageRegistry(config, db);
      return { bundles: storages.first().bundles, close: () => (storages.close(), db.close()) };
    };
    const { bundles: first, close: closeFirst } = open();
    const migrated = first.getBundleById('old-1')!;
    expect(migrated).toMatchObject({ title: '예전 묶음', memo: '메모', bookmarked: false, tags: [] });
    expect(migrated.files.map((file) => file.originalName)).toEqual(['a.txt']);
    expect(first.getBookmarkedStorageBytes()).toBe(0);
    expect(first.setBundleBookmark('old-1', true)?.bookmarked).toBe(true);
    const { files, ...bundle } = migrated;
    first.createBundleWithFiles(
      { ...bundle, id: 'new-1' },
      [{ ...files[0]!, id: 'file-2', bundleId: 'new-1', storageKey: 'new-1/file-2' }],
      ['나', '가'],
    );
    closeFirst();

    const { bundles: second, close: closeSecond } = open();
    expect(second.getBundleById('old-1')?.bookmarked).toBe(true);
    expect(second.getBundleById('new-1')?.tags).toEqual(['나', '가']);
    expect(second.listBundles().total).toBe(2);
    // Deleting a bundle takes its tags along.
    second.deleteBundleById('new-1');
    expect(second.listTagCounts()).toEqual([]);
    closeSecond();
  });
});

describe('Tags on upload', () => {
  it('stores tags from a JSON array, a comma separated list and repeated fields', async () => {
    const ctx = await setupContext();
    const json = await upload(ctx, { tags: [JSON.stringify(['#여행', ' 여행 ', '쉼표,포함', 'Work'])] });
    expect(json.bundle.tags).toEqual(['여행', '쉼표,포함', 'Work']);
    expect(json.bundle.bookmarked).toBe(false);

    const comma = await upload(ctx, { tags: ['#work, , 여름휴가,WORK'] });
    expect(comma.bundle.tags).toEqual(['work', '여름휴가']);

    const repeated = await upload(ctx, { tags: ['b', '["a","B"]', 'c,a'] });
    expect(repeated.bundle.tags).toEqual(['b', 'a', 'c']);

    for (const tags of [undefined, [''], ['[]']]) {
      expect((await upload(ctx, { tags })).bundle.tags).toEqual([]);
    }

    const { items } = await list(ctx);
    expect(items.find((item) => item.id === repeated.bundle.id)?.tags).toEqual(['b', 'a', 'c']);
    const single = await ctx.server.internalApp.inject({
      method: 'GET',
      url: `/api/v1/bundles/${json.bundle.id}`,
    });
    expect(single.json<{ bundle: BundleDto }>().bundle.tags).toEqual(['여행', '쉼표,포함', 'Work']);
  });

  it('refuses invalid tags without storing anything', async () => {
    const ctx = await setupContext();
    const many = Array.from({ length: 21 }, (_, i) => `t${i}`);
    const cases: Array<[string[], string]> = [
      [['여름 휴가'], 'TAG_CONTAINS_WHITESPACE'],
      [[JSON.stringify(['여행', '여름\t휴가'])], 'TAG_CONTAINS_WHITESPACE'],
      [['가'.repeat(51)], 'TAG_TOO_LONG'],
      [[many.join(',')], 'TOO_MANY_TAGS'],
      // Neither field is too much alone.
      [[many.slice(0, 11).join(','), many.slice(11).join(',')], 'TOO_MANY_TAGS'],
      [['["a"'], 'INVALID_TAGS'],
      [['["a", 1]'], 'INVALID_TAGS'],
      [['x'.repeat(1024 * 1024 + 1)], 'INVALID_TAGS'],
    ];
    for (const [tags, code] of cases) {
      const res = await tryUpload(ctx, { tags });
      expect([res.statusCode, errorCode(res)]).toEqual([400, code]);
    }
    expect((await list(ctx)).total).toBe(0);
    expect(await fs.readdir(path.join(ctx.dataDir, 'staging'))).toEqual([]);
    expect(await fs.readdir(path.join(ctx.dataDir, 'files'))).toEqual([]);
  });
});

describe('Search, bookmark filter and tag counts', () => {
  async function seed() {
    const ctx = await setupContext();
    const add = async (title: string, memo: string, tags: string, ...names: string[]) => {
      const files = names.map((name) => ({ name, content: 'x' }));
      return (await upload(ctx, { title, memo, tags: [tags], files })).bundle.id;
    };
    const ids = {
      alpha: await add('Alpha', '봄 소풍', '여행,Photo', 'Report.PDF', 'other.txt'),
      beta: await add('Beta 100%', 'alpha 참고', '여행', 'under_score.txt'),
      gamma: await add('Gamma', '', 'photo', '여행 계획.txt'),
      // The name as macOS sends it, with every letter split into its parts.
      delta: await add('Éclair', '', '', '보고서.hwp'.normalize('NFD')),
    };
    return { ctx, ids };
  }

  it('matches each category without regard to case', async () => {
    const { ctx } = await seed();
    expect(await search(ctx, { q: 'aLPHa' })).toEqual(['Alpha', 'Beta 100%']);
    expect(await search(ctx, { q: 'alpha', category: 'title' })).toEqual(['Alpha']);
    expect(await search(ctx, { q: 'report.pdf', category: 'file' })).toEqual(['Alpha']);
    expect(await search(ctx, { q: 'PHOTO', category: 'tag' })).toEqual(['Alpha', 'Gamma']);
    expect(await search(ctx, { q: 'éCLAIR', category: 'title' })).toEqual(['Éclair']);
    expect(await search(ctx, { q: '보고서', category: 'file' })).toEqual(['Éclair']);
    expect(await search(ctx, { q: '소풍' })).toEqual(['Alpha']);
    expect(await search(ctx, { q: '소풍', category: 'title' })).toEqual([]);
  });

  it('finds tags with and without a leading # and requires every space separated tag in tag category', async () => {
    const { ctx } = await seed();
    await upload(ctx, { title: 'CSharp', tags: ['C#'] });
    for (const q of ['여행', '#여행', '여', ' ##여행 ']) {
      expect(await search(ctx, { q, category: 'tag' })).toEqual(['Alpha', 'Beta 100%']);
    }
    expect(await search(ctx, { q: '여행 photo', category: 'tag' })).toEqual(['Alpha']);
    expect(await search(ctx, { q: '#여행   #PHOTO', category: 'tag' })).toEqual(['Alpha']);
    expect(await search(ctx, { q: '여행 #', category: 'tag' })).toEqual(['Alpha', 'Beta 100%']);
    expect(await search(ctx, { q: '#', category: 'tag' })).toEqual(['CSharp']);
    expect(await search(ctx, { q: '여행 없는태그', category: 'tag' })).toEqual([]);
    expect(await search(ctx, { q: '여행' })).toEqual(['Alpha', 'Beta 100%', 'Gamma']);
    // With a # only tags can match here, not the file name.
    expect(await search(ctx, { q: '#여행' })).toEqual(['Alpha', 'Beta 100%']);
    expect(await search(ctx, { q: '#여행', category: 'file' })).toEqual([]);
  });

  it('takes %, _ and \\ literally', async () => {
    const { ctx } = await seed();
    expect(await search(ctx, { q: '%' })).toEqual(['Beta 100%']);
    expect(await search(ctx, { q: '_' })).toEqual(['Beta 100%']);
    expect(await search(ctx, { q: 'r_s', category: 'file' })).toEqual(['Beta 100%']);
    expect(await search(ctx, { q: 'a_p' })).toEqual([]);
    expect(await search(ctx, { q: '\\' })).toEqual([]);
    expect(await search(ctx, { q: "' OR 1=1 --" })).toEqual([]);
  });

  it('combines search, bookmarks and pages, and counts what the filter leaves', async () => {
    const { ctx, ids } = await seed();
    await setBookmark(ctx, ids.alpha, true);
    await setBookmark(ctx, ids.gamma, true);
    expect(await search(ctx, { bookmarked: 'true' })).toEqual(['Alpha', 'Gamma']);
    expect(await search(ctx, { bookmarked: '1', q: '여행', category: 'tag' })).toEqual(['Alpha']);
    for (const query of [{ bookmarked: 'false' }, { bookmarked: '0' }, { q: '   ' }, { q: '' }]) {
      expect((await list(ctx, query)).total).toBe(4);
    }

    const first = await list(ctx, { q: '여행', limit: '2' });
    const rest = await list(ctx, { q: '여행', limit: '2', offset: '2' });
    expect([first.total, rest.total]).toEqual([3, 3]);
    expect([...first.items, ...rest.items].map((item) => item.id)).toEqual([ids.gamma, ids.beta, ids.alpha]);
    expect(rest.items[0]!.files).toHaveLength(2);

    for (const url of ['/api/v1/bundles?category=memo', '/api/v1/bundles?bookmarked=yes', '/api/v1/tags?bookmarked=2']) {
      const res = await ctx.server.internalApp.inject({ method: 'GET', url });
      expect([res.statusCode, errorCode(res)]).toEqual([400, 'VALIDATION_ERROR']);
    }
  });

  it('counts tags, the most used first, for all or only bookmarked bundles', async () => {
    const ctx = await setupContext();
    expect(await tagCounts(ctx)).toEqual([]);
    const first = await upload(ctx, { tags: ['zoo,Beta,common'] });
    await upload(ctx, { tags: ['alpha,common'] });
    await upload(ctx, { tags: ['zoo,common'] });
    expect(await tagCounts(ctx)).toEqual([
      { tag: 'common', count: 3 },
      { tag: 'zoo', count: 2 },
      { tag: 'alpha', count: 1 },
      { tag: 'Beta', count: 1 },
    ]);
    expect(await tagCounts(ctx, { bookmarked: 'true' })).toEqual([]);
    await setBookmark(ctx, first.bundle.id, true);
    expect(await tagCounts(ctx, { bookmarked: '1' })).toEqual([
      { tag: 'Beta', count: 1 },
      { tag: 'common', count: 1 },
      { tag: 'zoo', count: 1 },
    ]);
    expect(await tagCounts(ctx, { bookmarked: 'false' })).toHaveLength(4);
  });

  it('counts spellings of a tag that differ only in case as one tag', async () => {
    const ctx = await setupContext();
    const lower = await upload(ctx, { tags: ['travel,École'] });
    await upload(ctx, { tags: ['Travel,apple'] });
    await upload(ctx, { tags: ['école'] });
    expect(await tagCounts(ctx)).toEqual([
      { tag: 'Travel', count: 2 },
      { tag: 'École', count: 2 },
      { tag: 'apple', count: 1 },
    ]);
    await setBookmark(ctx, lower.bundle.id, true);
    expect(await tagCounts(ctx, { bookmarked: 'true' })).toEqual([
      { tag: 'travel', count: 1 },
      { tag: 'École', count: 1 },
    ]);
  });
});

describe('Bookmarks', () => {
  it('toggles a bookmark and keeps the storage numbers in step', async () => {
    const ctx = await setupContext();
    const { bundle, storage } = await upload(ctx, { tags: ['여행'], files: [{ name: 'a', content: '12345' }] });
    await upload(ctx, { files: [{ name: 'b', content: '123' }] });
    expect(storage).toMatchObject({ bookmarkedBytes: 0, bookmarkedBundleCount: 0 });

    // Setting it twice changes nothing more.
    for (let i = 0; i < 2; i += 1) {
      const on = await setBookmark(ctx, bundle.id, true);
      expect(on.bundle).toMatchObject({ id: bundle.id, bookmarked: true, tags: ['여행'] });
      expect(on.storage).toMatchObject({ usedBytes: 8, bookmarkedBytes: 5, bookmarkedBundleCount: 1 });
    }
    const stats = await ctx.server.internalApp.inject({ method: 'GET', url: '/api/v1/storage' });
    expect(stats.json<StorageStats>()).toMatchObject({ bookmarkedBytes: 5, bookmarkedBundleCount: 1 });
    const off = await setBookmark(ctx, bundle.id, false);
    expect(off.bundle.bookmarked).toBe(false);
    expect(off.storage).toMatchObject({ bookmarkedBytes: 0, bookmarkedBundleCount: 0 });
  });

  it('answers 404 for a missing bundle and 400 for an invalid body', async () => {
    const ctx = await setupContext();
    const { bundle } = await upload(ctx, {});
    const patch = (id: string, payload: object) =>
      ctx.server.internalApp.inject({ method: 'PATCH', url: `/api/v1/bundles/${id}/bookmark`, payload });
    const missing = await patch('missing', { bookmarked: true });
    expect([missing.statusCode, errorCode(missing)]).toEqual([404, 'BUNDLE_NOT_FOUND']);
    for (const payload of [{}, { bookmarked: 'true' }, { bookmarked: true, extra: 1 }]) {
      expect((await patch(bundle.id, payload)).statusCode).toBe(400);
    }
    expect((await list(ctx, { bookmarked: 'true' })).total).toBe(0);
  });

  it('evicts the oldest bundles without a bookmark and leaves bookmarked ones', async () => {
    const ctx = await setupContext({ maxStorageBytes: 1000 });
    const ids: string[] = [];
    for (const title of ['b1', 'b2', 'b3']) {
      ids.push((await uploadSized(ctx, title, 300)).json<UploadBody>().bundle.id);
    }
    await setBookmark(ctx, ids[0]!, true);

    const fourth = await uploadSized(ctx, 'b4', 300);
    expect(fourth.statusCode).toBe(201);
    expect(fourth.json<UploadBody>().evictedBundleIds).toEqual([ids[1]]);

    // Exactly what the bookmark leaves free.
    const full = await uploadSized(ctx, 'b5', 700);
    expect(full.statusCode).toBe(201);
    const body = full.json<UploadBody>();
    expect(body.evictedBundleIds).toEqual([ids[2], fourth.json<UploadBody>().bundle.id]);
    expect(body.storage).toMatchObject({ usedBytes: 1000, bookmarkedBytes: 300 });
    expect((await fs.readdir(path.join(ctx.dataDir, 'files'))).sort()).toEqual([ids[0], body.bundle.id].sort());
  });

  it('refuses a bundle that does not fit beside the bookmarks and deletes nothing', async () => {
    const ctx = await setupContext({ maxStorageBytes: 1000 });
    const kept = (await uploadSized(ctx, 'kept', 600)).json<UploadBody>().bundle.id;
    const plain = (await uploadSized(ctx, 'plain', 400)).json<UploadBody>().bundle.id;
    await setBookmark(ctx, kept, true);

    const expectRefused = async (size: number, bookmarkedBytes: number) => {
      const res = await uploadSized(ctx, 'new', size);
      expect(res.statusCode).toBe(413);
      expect(res.headers.connection).toBe('close');
      expect(res.json()).toEqual({
        error: {
          code: 'BOOKMARK_STORAGE_FULL',
          message: 'Bookmarked bundles fill storage capacity; unbookmark or delete bundles to free space',
          details: { maxBytes: 1000, bookmarkedBytes, requiredBytes: size },
        },
      });
      expect((await list(ctx)).items.map((item) => item.id)).toEqual([plain, kept]);
      expect((await fs.readdir(path.join(ctx.dataDir, 'files'))).sort()).toEqual([kept, plain].sort());
      expect(await fs.readdir(path.join(ctx.dataDir, 'staging'))).toEqual([]);
    };
    await expectRefused(401, 600);

    await setBookmark(ctx, plain, true);
    await expectRefused(1, 1000);

    // Larger than the whole storage is still told apart.
    const tooBig = await uploadSized(ctx, 'big', 1001);
    expect([tooBig.statusCode, errorCode(tooBig)]).toEqual([413, 'BUNDLE_EXCEEDS_MAX_STORAGE']);

    await setBookmark(ctx, kept, false);
    const accepted = await uploadSized(ctx, 'new', 600);
    expect(accepted.json<UploadBody>().evictedBundleIds).toEqual([kept]);
  });

  it('checks the bookmarks again inside the transaction', async () => {
    const db = new BundleDatabase(':memory:');
    const make = (id: string, totalSize: number, bookmarked: boolean) => ({
      id,
      title: null,
      memo: null,
      totalSize,
      fileCount: 1,
      createdAt: 1,
      uploadedByDeviceId: null,
      bookmarked,
    });
    db.createBundleWithFiles(make('kept', 6, true), []);
    db.createBundleWithFiles(make('plain', 4, false), []);
    const commit = (id: string, size: number) =>
      db.commitBundleAndEvictFifo({
        bundle: make(id, size, false),
        files: [],
        tags: ['태그'],
        maxStorageBytes: 10,
        viewerId: null,
      });
    expect(() => commit('big', 5)).toThrow(expect.objectContaining({ code: 'BOOKMARK_STORAGE_FULL' }));
    expect([...db.listAllActiveBundleIds()].sort()).toEqual(['kept', 'plain']);
    const { bundle, evicted } = commit('fits', 4);
    expect(bundle).toMatchObject({ bookmarked: false, tags: ['태그'] });
    expect(evicted.map((item) => item.bundleId)).toEqual(['plain']);
    db.close();
  });
});

describe('Batch delete', () => {
  it('deletes the bundles that exist with their files and thumbnails', async () => {
    const ctx = await setupContext();
    const photo = { name: 'p.png', type: 'image/png', content: await createTestPngBuffer() };
    const first = (await upload(ctx, { tags: ['가'], files: [photo] })).bundle;
    const second = (await upload(ctx, { tags: ['나'], files: [photo] })).bundle;
    const third = (await upload(ctx, { tags: ['다'], files: [photo] })).bundle;
    await setBookmark(ctx, second.id, true);
    expect(await fs.readdir(path.join(ctx.dataDir, 'thumbs'))).toHaveLength(3);

    const remove = (payload: object) =>
      ctx.server.internalApp.inject({ method: 'POST', url: '/api/v1/bundles/batch-delete', payload });
    const res = await remove({ ids: [first.id, 'missing', second.id, first.id] });
    expect(res.statusCode).toBe(200);
    const body = res.json<{ deletedIds: string[]; deletedCount: number; storage: StorageStats }>();
    expect(body.deletedIds).toEqual([first.id, second.id]);
    expect(body.deletedCount).toBe(2);
    expect(body.storage).toMatchObject({
      usedBytes: third.totalSize,
      bundleCount: 1,
      fileCount: 1,
      bookmarkedBytes: 0,
      bookmarkedBundleCount: 0,
    });
    expect(await fs.readdir(path.join(ctx.dataDir, 'files'))).toEqual([third.id]);
    expect(await fs.readdir(path.join(ctx.dataDir, 'thumbs'))).toEqual([third.id]);
    expect(await tagCounts(ctx)).toEqual([{ tag: '다', count: 1 }]);

    // Asking again is harmless.
    const again = await remove({ ids: [first.id, second.id] });
    expect([again.statusCode, again.json<{ deletedCount: number }>().deletedCount]).toEqual([200, 0]);

    const tooMany = Array.from({ length: 201 }, (_, i) => `id-${i}`);
    for (const payload of [{}, { ids: [] }, { ids: [''] }, { ids: [1] }, { ids: tooMany }]) {
      expect((await remove(payload)).statusCode).toBe(400);
    }
    expect((await list(ctx)).total).toBe(1);
  });
});

describe('External listener', () => {
  it('serves tags, bookmarks and batch delete to approved devices only', async () => {
    const ctx = await setupContext();
    const kp = generateP256KeyPair();
    const registered = await ctx.server.externalApp.inject({
      method: 'POST',
      url: '/api/v1/devices/register',
      payload: { name: '폰', publicKey: kp.publicKeyDerBase64 },
    });
    const deviceId = registered.json<{ device: PublicDeviceDto }>().device.id;

    const send = (method: 'GET' | 'POST' | 'PATCH', url: string, json?: object, signedJson = json) => {
      const body = json && JSON.stringify(json);
      return ctx.server.externalApp.inject({
        method,
        url,
        payload: body,
        headers: {
          ...signRequestHeaders({
            deviceId,
            privateKey: kp.privateKey,
            method,
            url,
            body: signedJson && JSON.stringify(signedJson),
          }),
          ...(body ? { 'content-type': 'application/json' } : {}),
        },
      });
    };
    const sendBundle = () => {
      const mp = buildUpload({ title: '외부', tags: ['["#여행"]'] });
      const url = '/api/v1/bundles';
      return ctx.server.externalApp.inject({
        method: 'POST',
        url,
        payload: mp.payload,
        headers: {
          ...signRequestHeaders({
            deviceId,
            privateKey: kp.privateKey,
            method: 'POST',
            url,
            unsignedPayload: true,
          }),
          'content-type': mp.contentType,
        },
      });
    };
    const own = (await upload(ctx, { tags: ['여행'] })).bundle.id;
    const everyRoute = () => [
      sendBundle(),
      send('GET', '/api/v1/tags'),
      send('PATCH', `/api/v1/bundles/${own}/bookmark`, { bookmarked: true }),
      send('POST', '/api/v1/bundles/batch-delete', { ids: [own] }),
    ];
    const expectBlocked = async (code: string) => {
      for (const res of await Promise.all(everyRoute())) {
        expect([res.statusCode, errorCode(res)]).toEqual([403, code]);
      }
      expect((await list(ctx)).items.map((item) => [item.id, item.bookmarked])).toEqual([[own, false]]);
    };

    await expectBlocked('DEVICE_PENDING');
    const unsigned = await ctx.server.externalApp.inject({
      method: 'POST',
      url: '/api/v1/bundles/batch-delete',
      payload: { ids: [own] },
    });
    expect(unsigned.statusCode).toBe(401);
    expect((await ctx.server.externalApp.inject({ method: 'GET', url: '/api/v1/tags' })).statusCode).toBe(401);

    const admin = (action: string) =>
      ctx.server.internalApp.inject({
        method: 'POST',
        url: `/api/v1/admin/devices/${deviceId}/${action}`,
        headers: { 'x-ariel-admin': '1' },
      });
    expect((await admin('approve')).statusCode).toBe(200);

    const uploaded = await sendBundle();
    expect(uploaded.statusCode).toBe(201);
    const { bundle } = uploaded.json<UploadBody>();
    expect(bundle).toMatchObject({ tags: ['여행'], uploadedByDeviceId: deviceId, bookmarked: false });
    expect((await send('GET', '/api/v1/tags')).json()).toEqual({ tags: [{ tag: '여행', count: 2 }] });

    // A body other than the signed one is refused.
    const bookmarkUrl = `/api/v1/bundles/${bundle.id}/bookmark`;
    const forged = await send('PATCH', bookmarkUrl, { bookmarked: true }, { bookmarked: false });
    expect([forged.statusCode, errorCode(forged)]).toEqual([401, 'AUTHENTICATION_FAILED']);
    const marked = await send('PATCH', bookmarkUrl, { bookmarked: true });
    expect(marked.statusCode).toBe(200);
    expect(marked.json<{ bundle: BundleDto }>().bundle.bookmarked).toBe(true);
    const found = await send('GET', `/api/v1/bundles?bookmarked=true&q=${encodeURIComponent('#여행')}`);
    expect(found.json<{ total: number }>().total).toBe(1);

    const removed = await send('POST', '/api/v1/bundles/batch-delete', { ids: [bundle.id] });
    expect(removed.statusCode).toBe(200);
    expect(removed.json<{ deletedIds: string[] }>().deletedIds).toEqual([bundle.id]);

    expect((await admin('revoke')).statusCode).toBe(200);
    await expectBlocked('DEVICE_REVOKED');
  });
});
