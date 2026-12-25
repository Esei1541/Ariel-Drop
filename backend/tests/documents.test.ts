import { createCipheriv, createHash, pbkdf2Sync, randomBytes } from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { buffer } from 'node:stream/consumers';
import { fileURLToPath } from 'node:url';
import { deflateRawSync, inflateRawSync } from 'node:zlib';
import archiver from 'archiver';
import CFB from 'cfb';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { AppConfig } from '../src/config.js';
import type { DocumentServiceOptions } from '../src/storage/documentService.js';
import { documentKindOf } from '../src/storage/documentTypes.js';
import { WrongPasswordError, isHwpLocked, modernizeHwp, unlockHwp } from '../src/storage/hwpFile.js';
import { isHwpxLocked, modernizeHwpx, unlockHwpx } from '../src/storage/hwpxFile.js';
import type { BundleDto, DirectTransferDto, FileDto } from '../src/types.js';
import {
  type TestContext,
  buildMultipartPayload,
  createTestContext,
  generateP256KeyPair,
  signRequestHeaders,
} from './helpers.js';
import { exists, get, uploadClip, uploadFiles, waitUntil } from './videoHelpers.js';

const FIXTURES = fileURLToPath(new URL('./fixtures/documents/', import.meta.url));
const fixture = (name: string) => fs.readFile(path.join(FIXTURES, name));
const PASSWORD = 'ariel';

const contexts: TestContext[] = [];

afterEach(async () => {
  while (contexts.length > 0) await contexts.pop()!.cleanup();
});

async function createContext(config: Partial<AppConfig> = {}, documents?: DocumentServiceOptions) {
  const ctx = await createTestContext(config, { documents });
  contexts.push(ctx);
  return ctx;
}

const upload = async (ctx: TestContext, name: string, type = 'application/octet-stream') =>
  uploadClip(ctx, await fixture(name), name, type);

const unlock = (ctx: TestContext, file: FileDto, password: string) =>
  ctx.server.internalApp.inject({
    method: 'POST',
    url: `${file.documentUrl}/unlock`,
    payload: { password },
  });

const convert = async (ctx: TestContext, name: string, password?: string) => {
  const { contentType, payload } = buildMultipartPayload([
    ...(password === undefined ? [] : [{ type: 'field' as const, name: 'password', value: password }]),
    { type: 'file', fieldName: 'file', filename: name, content: await fixture(name) },
  ]);
  return ctx.server.internalApp.inject({
    method: 'POST',
    url: '/api/v1/documents/convert',
    headers: { 'content-type': contentType },
    payload,
  });
};

const isPdf = (bytes: Buffer) => bytes.subarray(0, 5).toString() === '%PDF-';
const workDirs = async (ctx: TestContext) =>
  (await fs.readdir(path.join(ctx.dataDir, 'document-cache'))).filter((name) => name.startsWith('.work-'));
const cachePath = (ctx: TestContext, file: FileDto) =>
  path.join(ctx.dataDir, 'document-cache/bundles', file.bundleId, `${file.id}.pdf`);

describe('Document types', () => {
  it.each([
    ['report.PDF', 'application/octet-stream', 'pdf'],
    ['scan', 'application/pdf', 'pdf'],
    ['회의록.hwp', '', 'office'],
    ['plan.hwpx', 'application/octet-stream', 'office'],
    ['old.xls', 'application/vnd.ms-excel', 'office'],
    ['README.md', 'text/plain', 'markdown'],
    ['page.html', 'text/html', 'text'],
    ['server.log', 'application/octet-stream', 'text'],
    ['notes', 'text/plain; charset=utf-8', 'text'],
    ['main.kt', '', 'text'],
    ['icon.svg', 'image/svg+xml', null],
    ['clip.ts', 'video/mp2t', null],
    ['archive.zip', 'application/zip', null],
    ['noextension', 'application/octet-stream', null],
  ])('opens %s of type "%s" as %s', (name, type, kind) => {
    expect(documentKindOf(type, name)).toBe(kind);
  });
});

type Streams = Map<string, Buffer>;

function streamsOf(bytes: Buffer): Streams {
  const { FullPaths, FileIndex } = CFB.read(bytes, { type: 'buffer' });
  return new Map(
    FullPaths.flatMap((name, i) =>
      // The library leaves an entry of its own in what it writes.
      FileIndex[i]!.type === 2 && !name.endsWith('Sh33tJ5') ? [[name, Buffer.from(FileIndex[i]!.content as Uint8Array)] as const] : [],
    ),
  );
}

/** Returns a copy of a compound file with other content in its streams. */
function changeStreams(bytes: Buffer, change: (name: string, content: Buffer) => Buffer): Buffer {
  const container = CFB.read(bytes, { type: 'buffer' });
  container.FullPaths.forEach((name, i) => {
    const entry = container.FileIndex[i]!;
    if (entry.type !== 2) return;
    const content = change(name, Buffer.from(entry.content as Uint8Array));
    entry.content = content;
    entry.size = content.length;
  });
  return CFB.write(container, { type: 'buffer' }) as Buffer;
}

/** Locks a document the way Hangul 7.0 and later do. Older ones note another scheme. */
function lockHwp(plain: Buffer, password: string, scheme = 4): Buffer {
  const mixed = Buffer.from(
    [...Buffer.from(password)].flatMap((byte, i, all) => {
      const before = i === 0 ? 0xec : all[i - 1]!;
      return [((before << 1) | (before >> 7)) & 0xff, byte];
    }),
  );
  const key = createHash('sha1').update(mixed).digest().subarray(0, 16);
  return changeStreams(plain, (name, content) => {
    if (name.endsWith('/FileHeader')) {
      content.writeUInt32LE(content.readUInt32LE(36) | 0x02, 36);
      content.writeUInt32LE(scheme, 44);
      return content;
    }
    if (!/\/(DocInfo|Section\d+|JScriptVersion|DefaultJScript|BIN[^/]*)$/.test(name)) return content;
    const cipher = createCipheriv('aes-128-cfb1', key, Buffer.alloc(16));
    return Buffer.concat([cipher.update(content), cipher.final()]);
  });
}

/** Writes pictures the way Hangul did before 5.0.2, in sections that are not compressed. */
function shortenPictures(bytes: Buffer): Buffer {
  return changeStreams(bytes, (name, section) => {
    if (!/\/Section\d+$/.test(name)) return section;
    const parts: Buffer[] = [];
    for (let at = 0; at < section.length; ) {
      const head = section.readUInt32LE(at);
      const size = head >>> 20;
      const kept = (head & 0x3ff) === 85 ? 73 : size;
      const newHead = Buffer.alloc(4);
      newHead.writeUInt32LE(((head & 0xfffff) | (kept << 20)) >>> 0);
      parts.push(newHead, section.subarray(at + 4, at + 4 + kept));
      at += 4 + size;
    }
    return Buffer.concat(parts);
  });
}

/** Compresses the sections of a document whose streams are not compressed. */
const compressSections = (bytes: Buffer) =>
  changeStreams(bytes, (name, content) => {
    if (name.endsWith('/FileHeader')) content.writeUInt32LE(content.readUInt32LE(36) | 0x01, 36);
    return /\/Section\d+$/.test(name) ? deflateRawSync(content) : content;
  });

/** The entries of a ZIP file whose sizes lead their content. */
function entriesOf(zip: Buffer): Map<string, Buffer> {
  const entries = new Map<string, Buffer>();
  for (let at = 0; zip.readUInt32LE(at) === 0x04034b50; ) {
    const [method, packed, nameLength] = [zip.readUInt16LE(at + 8), zip.readUInt32LE(at + 18), zip.readUInt16LE(at + 26)];
    const start = at + 30 + nameLength + zip.readUInt16LE(at + 28);
    const content = zip.subarray(start, start + packed);
    entries.set(zip.toString('utf8', at + 30, at + 30 + nameLength), method === 8 ? inflateRawSync(content) : content);
    at = start + packed;
  }
  return entries;
}

/** Packs an HWPX the way other programs do, with sizes after the content, and locks it when asked to. */
async function packHwpx(plain: Buffer, password?: string): Promise<Buffer> {
  const zip = archiver('zip');
  const written = buffer(zip);
  let manifest = '';
  for (const [name, original] of entriesOf(plain)) {
    // Some of them also leave out the line of a strikeout.
    const content =
      name === 'Contents/header.xml'
        ? Buffer.from(original.toString().replace(/(<hh:strikeout) shape="[^"]*"/, '$1'))
        : original;
    if (name === 'META-INF/manifest.xml') continue;
    if (password === undefined || !name.startsWith('Contents/')) {
      zip.append(content, { name });
      continue;
    }
    const [salt, iv] = [randomBytes(16), randomBytes(16)];
    const key = pbkdf2Sync(createHash('sha256').update(password).digest(), salt, 1024, 32, 'sha1');
    const packed = deflateRawSync(content);
    const cipher = createCipheriv('aes-256-cbc', key, iv).setAutoPadding(false);
    const padded = Buffer.concat([packed, Buffer.alloc((16 - (packed.length % 16)) % 16)]);
    zip.append(Buffer.concat([cipher.update(padded), cipher.final()]), { name, store: true });
    manifest +=
      `<odf:file-entry odf:full-path="${name}" odf:size="${content.length}"><odf:encryption-data>` +
      `<odf:algorithm odf:initialisation-vector="${iv.toString('base64')}"/>` +
      `<odf:key-derivation odf:key-size="32" odf:iteration-count="1024" odf:salt="${salt.toString('base64')}"/>` +
      `</odf:encryption-data></odf:file-entry>`;
  }
  const namespace = 'urn:oasis:names:tc:opendocument:xmlns:manifest:1.0';
  zip.append(`<odf:manifest xmlns:odf="${namespace}"><odf:file-entry odf:full-path="version.xml"/>${manifest}</odf:manifest>`, {
    name: 'META-INF/manifest.xml',
  });
  await zip.finalize();
  return written;
}

describe('Hangul documents', () => {
  it('unlocks HWP with its password only', async () => {
    const plain = await fixture('table.hwp');
    const locked = lockHwp(plain, '비밀 1234');
    expect(isHwpLocked(plain)).toBe(false);
    expect(isHwpLocked(locked)).toBe(true);
    expect(() => unlockHwp(locked, 'wrong')).toThrow(WrongPasswordError);

    const unlocked = unlockHwp(locked, '비밀 1234');
    expect(isHwpLocked(unlocked)).toBe(false);
    const [before, after] = [streamsOf(plain), streamsOf(unlocked)];
    expect([...after.keys()].sort()).toEqual([...before.keys()].sort());
    for (const [name, content] of before) {
      if (!name.endsWith('/FileHeader')) expect(after.get(name)!.equals(content), name).toBe(true);
    }
  });

  it('does not take an HWP that was locked in an older way for one that a password opens', async () => {
    const locked = lockHwp(await fixture('table.hwp'), 'a', 0);
    expect(() => isHwpLocked(locked)).toThrow(/older way/);
  });

  /** The picture records of a document, without their size. */
  const pictures = (bytes: Buffer, compressed: boolean) => {
    const found: Buffer[] = [];
    for (const [name, content] of streamsOf(bytes)) {
      if (!/\/Section\d+$/.test(name)) continue;
      const section = compressed ? inflateRawSync(content) : content;
      for (let at = 0; at < section.length; ) {
        const head = section.readUInt32LE(at);
        const size = head >>> 20;
        if ((head & 0x3ff) === 85) found.push(section.subarray(at + 4, at + 4 + size));
        at += 4 + size;
      }
    }
    return found;
  };

  it('lengthens the pictures of an old HWP and leaves others alone', async () => {
    const picture = await fixture('picture.hwp');
    expect(modernizeHwp(picture)).toBeNull();
    expect(modernizeHwp(await fixture('table.hwp'))).toBeNull();
    for (const compressed of [false, true]) {
      const old = compressed ? compressSections(shortenPictures(picture)) : shortenPictures(picture);
      expect(new Set(pictures(old, compressed).map((record) => record.length))).toEqual(new Set([73]));
      const modern = pictures(modernizeHwp(old)!, compressed);
      expect(modern).toEqual(
        pictures(picture, false).map((record) => Buffer.concat([record.subarray(0, 73), Buffer.alloc(1)])),
      );
    }
  });

  it('unlocks HWPX with its password only', async () => {
    const plain = await fixture('table.hwpx');
    const locked = await packHwpx(plain, PASSWORD);
    expect(isHwpxLocked(plain)).toBe(false);
    expect(isHwpxLocked(locked)).toBe(true);
    await expect(unlockHwpx(locked, 'wrong')).rejects.toThrow(WrongPasswordError);
    const unlocked = await unlockHwpx(locked, PASSWORD);
    expect(isHwpxLocked(unlocked)).toBe(false);
    const [before, after] = [entriesOf(plain), entriesOf(unlocked)];
    expect([...after.keys()].sort()).toEqual([...before.keys()].sort());
    for (const [name, content] of before) {
      if (!/manifest\.xml$|header\.xml$/.test(name)) expect(after.get(name)!.equals(content), name).toBe(true);
    }
    expect(after.get('Contents/header.xml')!.toString()).toContain('<hh:strikeout color=');
  });

  it('refuses an HWPX whose password would take hours to check, also in small steps', async () => {
    for (const iterations of [[2_147_483_647], Array<number>(3_000).fill(200_000)]) {
      const zip = archiver('zip');
      const written = buffer(zip);
      zip.append('x', { name: 'Contents/header.xml', store: true });
      const entries = iterations.map(
        (count) =>
          '<file-entry full-path="Contents/header.xml"><encryption-data><key-derivation key-size="32" ' +
          `iteration-count="${count}" salt="AAAA"/></encryption-data></file-entry>`,
      );
      zip.append(`<m>${entries.join('')}</m>`, { name: 'META-INF/manifest.xml' });
      await zip.finalize();
      const locked = await written;
      expect(isHwpxLocked(locked)).toBe(true);
      await expect(unlockHwpx(locked, PASSWORD)).rejects.toThrow(/unknown way/);
    }
  });

  it('leaves an HWPX alone whose entries share their content', async () => {
    const zip = await packHwpx(await fixture('table.hwpx'));
    expect(modernizeHwpx(zip)).not.toBeNull();
    const end = zip.length - 22;
    const start = zip.readUInt32LE(end + 16);
    const directory = zip.subarray(start, end);
    const copies = 200;
    const tail = Buffer.from(zip.subarray(end));
    tail.writeUInt16LE(zip.readUInt16LE(end + 10) * copies, 8);
    tail.writeUInt16LE(zip.readUInt16LE(end + 10) * copies, 10);
    tail.writeUInt32LE(directory.length * copies, 12);
    const crafted = Buffer.concat([zip.subarray(0, start), ...Array<Buffer>(copies).fill(directory), tail]);
    expect(modernizeHwpx(crafted)).toBeNull();
  });

  it('mends an HWPX of another program and leaves others alone', async () => {
    const plain = await fixture('table.hwpx');
    expect(modernizeHwpx(plain)).toBeNull();
    expect(modernizeHwpx(Buffer.from('damaged'))).toBeNull();
    const rewritten = entriesOf(modernizeHwpx(await packHwpx(plain))!);
    expect(rewritten.get('Contents/section0.xml')!.equals(entriesOf(plain).get('Contents/section0.xml')!)).toBe(true);
    const header = rewritten.get('Contents/header.xml')!.toString();
    expect(header).toContain('<hh:strikeout shape="NONE" color=');
    expect(header).not.toContain('<hh:strikeout color=');
  });
});

describe('Documents of bundles', () => {
  it('serves PDF and text as they are, whole or in part', async () => {
    const ctx = await createContext();
    const html = '<script>alert(1)</script>';
    const bundle = await uploadFiles(ctx, [
      { content: await fixture('plan.pdf'), filename: 'plan.pdf', contentType: 'application/pdf' },
      { content: html, filename: 'page.html', contentType: 'text/html' },
      { content: '', filename: 'empty.txt', contentType: 'text/plain' },
      { content: 'x', filename: 'data.zip', contentType: 'application/zip' },
    ]);
    const [pdf, page, empty, zip] = bundle.files as [FileDto, FileDto, FileDto, FileDto];
    expect(pdf).toMatchObject({ documentKind: 'pdf', documentUrl: `/api/v1/files/${pdf.id}/document` });
    expect(page.documentKind).toBe('text');
    expect(zip).toMatchObject({ documentKind: null, documentUrl: null });

    const whole = await get(ctx, pdf.documentUrl!);
    expect(whole.headers['content-type']).toBe('application/pdf');
    expect(whole.rawPayload.equals(await fixture('plan.pdf'))).toBe(true);
    expect((await get(ctx, pdf.documentUrl!, { 'if-none-match': String(whole.headers.etag) })).statusCode).toBe(304);

    const part = await get(ctx, page.documentUrl!, { range: 'bytes=0-7' });
    expect(part.statusCode).toBe(206);
    expect(part.body).toBe('<script>');
    expect(part.headers).toMatchObject({
      'content-type': 'text/plain',
      'content-range': `bytes 0-7/${html.length}`,
      'x-content-type-options': 'nosniff',
      'content-security-policy': "default-src 'none'; sandbox",
    });
    expect((await get(ctx, page.documentUrl!, { range: 'bytes=999-' })).statusCode).toBe(416);

    const nothing = await get(ctx, empty.documentUrl!, { range: 'bytes=0-1023' });
    expect(nothing.statusCode).toBe(200);
    expect(nothing.rawPayload).toHaveLength(0);
    expect((await get(ctx, `/api/v1/files/${zip.id}/document`)).statusCode).toBe(404);
  });

  it('still opens the other documents without LibreOffice', async () => {
    const ctx = await createContext({}, { disabled: true });
    const docx = await upload(ctx, 'plan.docx');
    const res = await get(ctx, docx.documentUrl!);
    expect(res.statusCode).toBe(503);
    expect(res.json().error.code).toBe('DOCUMENT_CONVERSION_UNAVAILABLE');
    expect((await get(ctx, (await upload(ctx, 'plan.pdf')).documentUrl!)).statusCode).toBe(200);
  });

  it('opens a locked PDF with its password only', async () => {
    const ctx = await createContext();
    const file = await upload(ctx, 'locked.pdf', 'application/pdf');
    const wrong = await unlock(ctx, file, 'wrong');
    expect([wrong.statusCode, wrong.json().error.code]).toEqual([422, 'DOCUMENT_PASSWORD_WRONG']);
    const res = await unlock(ctx, file, PASSWORD);
    expect(res.statusCode).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(isPdf(res.rawPayload)).toBe(true);
    expect(res.rawPayload.includes('/Encrypt')).toBe(false);
    await waitUntil(async () => (await workDirs(ctx)).length === 0);

    expect((await convert(ctx, 'locked.pdf')).json().error.code).toBe('DOCUMENT_PASSWORD_REQUIRED');
    expect(isPdf((await convert(ctx, 'locked.pdf', PASSWORD)).rawPayload)).toBe(true);
  });

  it('refuses a picked file that needs no conversion, and more than one', async () => {
    const ctx = await createContext();
    const send = (names: string[]) => {
      const { contentType, payload } = buildMultipartPayload(
        names.map((filename) => ({ type: 'file' as const, filename, content: 'x' })),
      );
      return ctx.server.internalApp.inject({
        method: 'POST',
        url: '/api/v1/documents/convert',
        headers: { 'content-type': contentType },
        payload,
      });
    };
    expect((await send(['notes.txt'])).statusCode).toBe(404);
    expect((await send(['a.docx', 'b.docx'])).json().error.code).toBe('TOO_MANY_FILES');
    expect((await send([])).statusCode).toBe(400);
    expect(await fs.readdir(path.join(ctx.dataDir, 'staging'))).toHaveLength(0);
  });
});

describe('Conversion', { timeout: 60_000 }, () => {
  let available = false;
  beforeAll(async () => {
    const ctx = await createTestContext();
    available = await ctx.server.documents.isConversionAvailable();
    await ctx.cleanup();
    if (!available) console.warn('LibreOffice with python3-uno is missing: conversion tests are skipped');
  });

  it.each(['plan.docx', 'plan.doc', 'budget.xlsx', 'brief.pptx', 'table.hwp', 'table.hwpx', 'equation.hwp'])(
    'converts %s once and keeps the PDF',
    async (name) => {
      if (!available) return;
      const ctx = await createContext();
      const file = await upload(ctx, name);
      expect(file.documentKind).toBe('office');
      const [first, second] = await Promise.all([
        get(ctx, file.documentUrl!),
        get(ctx, file.documentUrl!, { range: 'bytes=0-4' }),
      ]);
      expect(first.statusCode).toBe(200);
      expect(first.headers['content-type']).toBe('application/pdf');
      expect(isPdf(first.rawPayload)).toBe(true);
      expect(second.body).toBe('%PDF-');
      const { mtimeMs } = await fs.stat(cachePath(ctx, file));
      const again = await get(ctx, file.documentUrl!);
      expect(again.rawPayload.equals(first.rawPayload)).toBe(true);
      expect((await fs.stat(cachePath(ctx, file))).mtimeMs).toBeGreaterThanOrEqual(mtimeMs);
      expect(await workDirs(ctx)).toEqual([]);
    },
  );

  it('asks for the password of a locked document and keeps nothing it opened', async () => {
    if (!available) return;
    const ctx = await createContext();
    const file = await upload(ctx, 'locked.docx');
    const locked = await get(ctx, file.documentUrl!);
    expect([locked.statusCode, locked.json().error.code]).toEqual([423, 'DOCUMENT_PASSWORD_REQUIRED']);
    expect((await unlock(ctx, file, 'wrong')).json().error.code).toBe('DOCUMENT_PASSWORD_WRONG');
    expect(isPdf((await unlock(ctx, file, PASSWORD)).rawPayload)).toBe(true);
    expect(isPdf((await convert(ctx, 'locked.docx', PASSWORD)).rawPayload)).toBe(true);
    expect(await exists(cachePath(ctx, file))).toBe(false);
    await waitUntil(async () => (await workDirs(ctx)).length === 0);
  });

  it('opens a locked HWP and a picked one', async () => {
    if (!available) return;
    const ctx = await createContext();
    const file = await uploadClip(ctx, lockHwp(await fixture('table.hwp'), PASSWORD), 'locked.hwp', '');
    expect((await get(ctx, file.documentUrl!)).json().error.code).toBe('DOCUMENT_PASSWORD_REQUIRED');
    expect(isPdf((await unlock(ctx, file, PASSWORD)).rawPayload)).toBe(true);
    expect(isPdf((await convert(ctx, 'table.hwp')).rawPayload)).toBe(true);
    const older = await uploadClip(ctx, lockHwp(await fixture('table.hwp'), PASSWORD, 0), 'older.hwp', '');
    expect((await get(ctx, older.documentUrl!)).json().error.code).toBe('DOCUMENT_UNREADABLE');
  });

  it('opens a locked HWPX', async () => {
    if (!available) return;
    const ctx = await createContext();
    const locked = await packHwpx(await fixture('table.hwpx'), PASSWORD);
    const file = await uploadClip(ctx, locked, 'locked.hwpx', '');
    expect((await get(ctx, file.documentUrl!)).json().error.code).toBe('DOCUMENT_PASSWORD_REQUIRED');
    expect(isPdf((await unlock(ctx, file, PASSWORD)).rawPayload)).toBe(true);
  });

  it('opens Hangul documents that LibreOffice could not read as they are', async () => {
    if (!available) return;
    const ctx = await createContext();
    const old = await uploadClip(ctx, shortenPictures(await fixture('picture.hwp')), 'old.hwp', '');
    expect(isPdf((await get(ctx, old.documentUrl!)).rawPayload)).toBe(true);
    const packed = await uploadClip(ctx, await packHwpx(await fixture('table.hwpx')), 'packed.hwpx', '');
    expect(isPdf((await get(ctx, packed.documentUrl!)).rawPayload)).toBe(true);
  });

  it('reports damaged files and conversions that take too long', async () => {
    if (!available) return;
    const ctx = await createContext();
    const broken = await uploadClip(ctx, Buffer.from('PK\x03\x04 nothing'), 'broken.docx', '');
    expect((await get(ctx, broken.documentUrl!)).json().error.code).toBe('DOCUMENT_UNREADABLE');

    const slow = await createContext({ documentConvertTimeoutMs: 300 });
    const res = await get(slow, (await upload(slow, 'plan.docx')).documentUrl!);
    expect([res.statusCode, res.json().error.code]).toEqual([422, 'DOCUMENT_UNREADABLE']);
  });

  it('loads nothing that a document only links to', async () => {
    if (!available) return;
    const asked: string[] = [];
    const outside = http.createServer((request, response) => {
      asked.push(request.url ?? '');
      response.end();
    });
    await new Promise<void>((resolve) => outside.listen(0, '127.0.0.1', resolve));
    try {
      const { port } = outside.address() as AddressInfo;
      const ctx = await createContext();
      // LibreOffice goes by the content and reads this as a web page.
      const page = `<html><body>text<img src="http://127.0.0.1:${port}/picture.png"></body></html>`;
      const file = await uploadClip(ctx, page, 'page.doc', 'application/msword');
      expect(isPdf((await get(ctx, file.documentUrl!)).rawPayload)).toBe(true);
      expect(asked).toEqual([]);
    } finally {
      outside.close();
    }
  });

  it('drops the PDF with its file, also while it is being made', async () => {
    if (!available) return;
    const ctx = await createContext();
    const kept = await upload(ctx, 'plan.docx');
    await get(ctx, kept.documentUrl!);
    expect(await exists(cachePath(ctx, kept))).toBe(true);
    await ctx.server.storage.deleteBundle(kept.bundleId);
    expect(await exists(cachePath(ctx, kept))).toBe(false);

    const file = await upload(ctx, 'plan.docx');
    const pending = get(ctx, file.documentUrl!);
    await waitUntil(async () => (await workDirs(ctx)).length === 1);
    await ctx.server.storage.deleteBundle(file.bundleId);
    expect((await pending).statusCode).toBe(404);
    expect(await exists(path.dirname(cachePath(ctx, file)))).toBe(false);
    expect(await workDirs(ctx)).toEqual([]);
  });

  it('removes the least recently used PDFs over the limit', async () => {
    if (!available) return;
    const ctx = await createContext({ documentCacheMaxBytes: 1 });
    const [first, second] = [await upload(ctx, 'plan.docx'), await upload(ctx, 'plan.doc')];
    await get(ctx, first.documentUrl!);
    await get(ctx, second.documentUrl!);
    expect(await exists(cachePath(ctx, first))).toBe(false);
    expect(await exists(cachePath(ctx, second))).toBe(true);
  });

  it('ends a conversion when the server stops', async () => {
    if (!available) return;
    const ctx = await createContext();
    const file = await upload(ctx, 'plan.docx');
    const pending = get(ctx, file.documentUrl!);
    await waitUntil(async () => (await workDirs(ctx)).length === 1);
    const stopped = Date.now();
    await ctx.server.stop();
    expect(Date.now() - stopped).toBeLessThan(2_000);
    expect((await pending).statusCode).toBe(503);
  });
});

describe('Documents on the external listener', () => {
  it('are for approved devices, and those of a transfer for its receiver only', async () => {
    const ctx = await createContext();
    const devices = [];
    for (const name of ['Receiver', 'Other']) {
      const keys = generateP256KeyPair();
      const registered = await ctx.server.externalApp.inject({
        method: 'POST',
        url: '/api/v1/devices/register',
        payload: { name, model: 'Pixel', publicKey: keys.publicKeyDerBase64 },
      });
      const { id } = registered.json().device;
      await ctx.server.internalApp.inject({
        method: 'POST',
        url: `/api/v1/admin/devices/${id}/approve`,
        headers: { 'x-ariel-admin': '1' },
      });
      devices.push({ id, privateKey: keys.privateKey });
    }
    const [receiver, other] = devices as [(typeof devices)[0], (typeof devices)[0]];
    const request = (
      device: (typeof devices)[0],
      method: 'GET' | 'POST',
      url: string,
      body?: { payload: Buffer | string; contentType: string; unsigned?: boolean },
    ) =>
      ctx.server.externalApp.inject({
        method,
        url,
        payload: body?.payload,
        headers: {
          ...(body ? { 'content-type': body.contentType } : {}),
          ...signRequestHeaders({
            deviceId: device.id,
            privateKey: device.privateKey,
            method,
            url,
            body: body?.payload,
            unsignedPayload: body?.unsigned,
            timestampSec: Math.floor(ctx.nowMs() / 1000),
          }),
        },
      });

    const stored = (await uploadFiles(ctx, [
      { content: await fixture('plan.pdf'), filename: 'plan.pdf', contentType: 'application/pdf' },
    ])) as BundleDto;
    const storedUrl = stored.files[0]!.documentUrl!;
    expect((await ctx.server.externalApp.inject({ method: 'GET', url: storedUrl })).statusCode).toBe(401);
    expect((await request(other, 'GET', storedUrl)).statusCode).toBe(200);

    const { contentType, payload } = buildMultipartPayload([
      { type: 'field', name: 'targetDeviceId', value: receiver.id },
      { type: 'file', filename: 'locked.pdf', contentType: 'application/pdf', content: await fixture('locked.pdf') },
    ]);
    const sent = await ctx.server.internalApp.inject({
      method: 'POST',
      url: '/api/v1/direct-transfers',
      headers: { 'content-type': contentType },
      payload,
    });
    const { transfer } = sent.json<{ transfer: DirectTransferDto }>();
    const url = transfer.files[0]!.documentUrl!;
    expect(url).toBe(`/api/v1/direct-transfers/${transfer.id}/files/${transfer.files[0]!.id}/document`);
    expect((await request(receiver, 'GET', url)).statusCode).toBe(200);
    expect((await request(other, 'GET', url)).statusCode).toBe(404);
    const body = { payload: JSON.stringify({ password: PASSWORD }), contentType: 'application/json' };
    expect((await request(other, 'POST', `${url}/unlock`, body)).statusCode).toBe(404);
    expect(isPdf((await request(receiver, 'POST', `${url}/unlock`, body)).rawPayload)).toBe(true);

    const picked = buildMultipartPayload([
      { type: 'field', name: 'password', value: PASSWORD },
      { type: 'file', filename: 'locked.pdf', content: await fixture('locked.pdf') },
    ]);
    const converted = await request(other, 'POST', '/api/v1/documents/convert', { ...picked, unsigned: true });
    expect(converted.statusCode).toBe(200);
    expect(isPdf(converted.rawPayload)).toBe(true);

    await request(receiver, 'POST', `/api/v1/direct-transfers/${transfer.id}/reject`);
    expect((await request(receiver, 'GET', url)).statusCode).toBe(410);
  });
});
