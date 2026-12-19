import fs from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import sharp from 'sharp';
import { afterEach, describe, expect, it } from 'vitest';
import type { BundleDto, StorageStats } from '../src/types.js';
import {
  type TestContext,
  buildMultipartPayload,
  createTestContext,
  createTestPngBuffer,
  parseZipBuffer,
} from './helpers.js';

const contexts: TestContext[] = [];

async function setupContext(overrides: Parameters<typeof createTestContext>[0] = {}) {
  const ctx = await createTestContext(overrides);
  contexts.push(ctx);
  return ctx;
}

afterEach(async () => {
  while (contexts.length > 0) {
    const ctx = contexts.pop()!;
    await ctx.cleanup();
  }
});

describe('Bundles, storage quota, downloads, thumbnails, and streaming ZIP', () => {
  it('uploads multi-file bundle with UTF-8 names, 0-byte file, valid PNG thumb, corrupt JPEG skip, and SVG skip', async () => {
    const ctx = await setupContext();
    const pngBuf = await createTestPngBuffer(120, 80);
    const svgBuf = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><rect width="10" height="10"/></svg>');

    const mp = buildMultipartPayload([
      { type: 'field', name: 'title', value: '테스트 묶음' },
      { type: 'field', name: 'memo', value: '한글 메모 내용' },
      { type: 'file', filename: '한글 보고서.txt', contentType: 'text/plain', content: '안녕하세요 ArielDrop' },
      { type: 'file', filename: 'empty.bin', contentType: 'application/octet-stream', content: Buffer.alloc(0) },
      { type: 'file', filename: 'photo.png', contentType: 'image/png', content: pngBuf },
      { type: 'file', filename: 'corrupt.jpg', contentType: 'image/jpeg', content: Buffer.from('not-a-jpeg') },
      { type: 'file', filename: 'fake.png', contentType: 'image/png', content: svgBuf },
    ]);

    const res = await ctx.server.internalApp.inject({
      method: 'POST',
      url: '/api/v1/bundles',
      headers: { 'content-type': mp.contentType },
      payload: mp.payload,
    });

    expect(res.statusCode).toBe(201);
    const body = res.json<{
      bundle: BundleDto;
      evictedBundleIds: string[];
      storage: StorageStats;
    }>();
    expect(body.evictedBundleIds).toEqual([]);
    expect(body.bundle.title).toBe('테스트 묶음');
    expect(body.bundle.memo).toBe('한글 메모 내용');
    expect(body.bundle.fileCount).toBe(5);
    expect(body.bundle.files.map((f) => f.originalName)).toEqual([
      '한글 보고서.txt',
      'empty.bin',
      'photo.png',
      'corrupt.jpg',
      'fake.png',
    ]);

    const textFile = body.bundle.files[0]!;
    const emptyFile = body.bundle.files[1]!;
    const pngFile = body.bundle.files[2]!;
    const corruptFile = body.bundle.files[3]!;
    const svgFile = body.bundle.files[4]!;

    // UUID-based disk storage (original filenames do NOT appear in disk filenames)
    const storedNames = await fs.readdir(path.join(ctx.dataDir, 'files', body.bundle.id));
    expect(storedNames).toHaveLength(5);
    expect(storedNames.every((n) => !n.includes('한글') && !n.includes('.txt'))).toBe(true);

    // Thumbnail generated for valid PNG, skipped safely for corrupt JPEG and disguised SVG
    expect(pngFile.hasThumbnail).toBe(true);
    expect(pngFile.width).toBe(120);
    expect(pngFile.height).toBe(80);
    expect(pngFile.thumbnailUrl).toBe(`/api/v1/files/${pngFile.id}/thumb`);
    expect(corruptFile.hasThumbnail).toBe(false);
    expect(corruptFile.thumbnailUrl).toBeNull();
    expect(svgFile.hasThumbnail).toBe(false);

    // Serve WebP thumbnail with Content-Length
    const thumbRes = await ctx.server.internalApp.inject({
      method: 'GET',
      url: pngFile.thumbnailUrl!,
    });
    expect(thumbRes.statusCode).toBe(200);
    expect(thumbRes.headers['content-type']).toBe('image/webp');
    expect(Number(thumbRes.headers['content-length'])).toBe(thumbRes.rawPayload.length);
    expect(thumbRes.rawPayload.subarray(0, 4).toString('ascii')).toBe('RIFF');
    expect(thumbRes.rawPayload.subarray(8, 12).toString('ascii')).toBe('WEBP');

    // Missing thumbnail returns 404
    const missingThumbRes = await ctx.server.internalApp.inject({
      method: 'GET',
      url: `/api/v1/files/${corruptFile.id}/thumb`,
    });
    expect(missingThumbRes.statusCode).toBe(404);

    // Download UTF-8 text file with RFC 5987 Content-Disposition
    const dlRes = await ctx.server.internalApp.inject({
      method: 'GET',
      url: textFile.downloadUrl,
    });
    expect(dlRes.statusCode).toBe(200);
    expect(dlRes.body).toBe('안녕하세요 ArielDrop');
    expect(dlRes.headers['content-disposition']).toContain("filename*=UTF-8''");
    expect(dlRes.headers['content-disposition']).toContain(encodeURIComponent('한글'));
    expect(dlRes.headers['accept-ranges']).toBe('bytes');

    // Download 0-byte file cleanly; Range on 0-byte returns 416
    const emptyDlRes = await ctx.server.internalApp.inject({
      method: 'GET',
      url: emptyFile.downloadUrl,
    });
    expect(emptyDlRes.statusCode).toBe(200);
    expect(emptyDlRes.rawPayload.length).toBe(0);
    expect(emptyDlRes.headers['content-length']).toBe('0');

    const emptyRangeRes = await ctx.server.internalApp.inject({
      method: 'GET',
      url: emptyFile.downloadUrl,
      headers: { range: 'bytes=0-0' },
    });
    expect(emptyRangeRes.statusCode).toBe(416);
    expect(emptyRangeRes.headers['content-range']).toBe('bytes */0');

    // HTTP Range partial download (206) and invalid range (416)
    const expectedTextBytes = Buffer.from('안녕하세요 ArielDrop', 'utf8');
    const partialRes = await ctx.server.internalApp.inject({
      method: 'GET',
      url: textFile.downloadUrl,
      headers: { range: 'bytes=0-5' },
    });
    expect(partialRes.statusCode).toBe(206);
    expect(partialRes.headers['content-range']).toBe(`bytes 0-5/${expectedTextBytes.length}`);
    expect(partialRes.headers['content-length']).toBe('6');
    expect(partialRes.rawPayload).toEqual(expectedTextBytes.subarray(0, 6));

    const suffixRes = await ctx.server.internalApp.inject({
      method: 'GET',
      url: textFile.downloadUrl,
      headers: { range: 'bytes=-4' },
    });
    expect(suffixRes.statusCode).toBe(206);
    expect(suffixRes.rawPayload.toString('utf8')).toBe('Drop');

    const badRangeRes = await ctx.server.internalApp.inject({
      method: 'GET',
      url: textFile.downloadUrl,
      headers: { range: 'bytes=9999-10000' },
    });
    expect(badRangeRes.statusCode).toBe(416);
    expect(badRangeRes.headers['content-range']).toBe(`bytes */${expectedTextBytes.length}`);

    // List and get bundle
    const listRes = await ctx.server.internalApp.inject({ method: 'GET', url: '/api/v1/bundles' });
    expect(listRes.statusCode).toBe(200);
    expect(listRes.json<{ total: number; items: BundleDto[] }>().total).toBe(1);

    const getRes = await ctx.server.internalApp.inject({
      method: 'GET',
      url: `/api/v1/bundles/${body.bundle.id}`,
    });
    expect(getRes.statusCode).toBe(200);
    expect(getRes.json<{ bundle: BundleDto }>().bundle.id).toBe(body.bundle.id);

    // Delete bundle removes DB and disk files/thumbs
    const delRes = await ctx.server.internalApp.inject({
      method: 'DELETE',
      url: `/api/v1/bundles/${body.bundle.id}`,
    });
    expect(delRes.statusCode).toBe(200);
    expect(delRes.json<{ storage: StorageStats }>().storage.usedBytes).toBe(0);
    expect(await fs.readdir(path.join(ctx.dataDir, 'files'))).toEqual([]);
    expect(await fs.readdir(path.join(ctx.dataDir, 'thumbs'))).toEqual([]);
  });

  it('serves resized WebP preview for large static images and preserves original bytes for animated images', async () => {
    const ctx = await setupContext();

    // 2200x1600 static PNG -> preview should resize to <=1600px WebP and be much smaller
    const largeStaticPng = await sharp({
      create: { width: 2200, height: 1600, channels: 4, background: { r: 210, g: 165, b: 80, alpha: 1 } },
    })
      .png({ compressionLevel: 0 })
      .toBuffer();

    // 2-frame animated GIF (4x4 stacked vertically with pages: 2) -> preview must preserve original animated GIF bytes
    const twoFrameRaw = Buffer.alloc(4 * 8 * 4, 255);
    for (let i = 0; i < 4 * 4 * 4; i += 4) {
      twoFrameRaw[i] = 220;
      twoFrameRaw[i + 1] = 170;
      twoFrameRaw[i + 2] = 70;
    }
    const animatedGif = await sharp(twoFrameRaw, {
      raw: { width: 4, height: 8, channels: 4, pageHeight: 4 },
    })
      .gif({ loop: 0, delay: [100, 100] })
      .toBuffer();

    const animatedWebp = await sharp(twoFrameRaw, {
      raw: { width: 4, height: 8, channels: 4, pageHeight: 4 },
    })
      .webp({ loop: 0, delay: [100, 100] })
      .toBuffer();

    const svgBytes = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
    const htmlBytes = Buffer.from('<html><body><script>alert(1)</script></body></html>');

    const mp = buildMultipartPayload([
      { type: 'field', name: 'title', value: '미리보기 테스트' },
      { type: 'file', fieldName: 'files', filename: 'large.png', contentType: 'image/png', content: largeStaticPng },
      { type: 'file', fieldName: 'files', filename: 'loop.gif', contentType: 'image/gif', content: animatedGif },
      { type: 'file', fieldName: 'files', filename: 'loop.webp', contentType: 'image/webp', content: animatedWebp },
      { type: 'file', fieldName: 'files', filename: 'vector.svg', contentType: 'image/svg+xml', content: svgBytes },
      { type: 'file', fieldName: 'files', filename: 'spoof.png', contentType: 'image/png', content: svgBytes },
      { type: 'file', fieldName: 'files', filename: 'page.html', contentType: 'text/html', content: htmlBytes },
    ]);

    const uploadRes = await ctx.server.internalApp.inject({
      method: 'POST',
      url: '/api/v1/bundles',
      headers: { 'content-type': mp.contentType },
      payload: mp.payload,
    });
    expect(uploadRes.statusCode).toBe(201);
    const { bundle } = uploadRes.json<{ bundle: BundleDto }>();
    const largeFile = bundle.files.find((f) => f.originalName === 'large.png')!;
    const gifFile = bundle.files.find((f) => f.originalName === 'loop.gif')!;
    const webpFile = bundle.files.find((f) => f.originalName === 'loop.webp')!;
    const svgFile = bundle.files.find((f) => f.originalName === 'vector.svg')!;
    const spoofFile = bundle.files.find((f) => f.originalName === 'spoof.png')!;
    const htmlFile = bundle.files.find((f) => f.originalName === 'page.html')!;
    expect(largeFile.previewUrl).toBe(`/api/v1/files/${largeFile.id}/preview`);
    expect(gifFile.previewUrl).toBe(`/api/v1/files/${gifFile.id}/preview`);
    expect(webpFile.previewUrl).toBe(`/api/v1/files/${webpFile.id}/preview`);
    expect(svgFile.previewUrl).toBeNull();
    expect(htmlFile.previewUrl).toBeNull();

    // Static large PNG -> resized WebP preview cached on disk + ETag/304 + CSP sandbox
    const previewRes = await ctx.server.internalApp.inject({
      method: 'GET',
      url: largeFile.previewUrl!,
    });
    expect(previewRes.statusCode).toBe(200);
    expect(previewRes.headers['content-type']).toBe('image/webp');
    expect(previewRes.headers['cache-control']).toContain('immutable');
    expect(previewRes.headers['content-security-policy']).toBe("default-src 'none'; sandbox");
    expect(previewRes.rawPayload.length).toBeLessThan(largeStaticPng.length);
    const previewMeta = await sharp(previewRes.rawPayload).metadata();
    expect(Math.max(previewMeta.width ?? 0, previewMeta.height ?? 0)).toBeLessThanOrEqual(1600);

    const notModifiedRes = await ctx.server.internalApp.inject({
      method: 'GET',
      url: largeFile.previewUrl!,
      headers: { 'if-none-match': String(previewRes.headers.etag) },
    });
    expect(notModifiedRes.statusCode).toBe(304);

    // Animated GIF and Animated WebP -> served intact as original bytes so frames are preserved
    const gifPreviewRes = await ctx.server.internalApp.inject({
      method: 'GET',
      url: gifFile.previewUrl!,
    });
    expect(gifPreviewRes.statusCode).toBe(200);
    expect(gifPreviewRes.headers['content-type']).toBe('image/gif');
    expect(gifPreviewRes.rawPayload).toEqual(animatedGif);

    const webpPreviewRes = await ctx.server.internalApp.inject({
      method: 'GET',
      url: webpFile.previewUrl!,
    });
    expect(webpPreviewRes.statusCode).toBe(200);
    expect(webpPreviewRes.headers['content-type']).toBe('image/webp');
    expect(webpPreviewRes.rawPayload).toEqual(animatedWebp);

    // Non-raster files (HTML, SVG) and SVG spoofed as PNG are blocked on /preview
    for (const blocked of [svgFile, spoofFile, htmlFile]) {
      const res = await ctx.server.internalApp.inject({
        method: 'GET',
        url: `/api/v1/files/${blocked.id}/preview`,
      });
      expect(res.statusCode).toBe(404);
    }

    // Deleting bundle removes cached preview file as well
    const delRes = await ctx.server.internalApp.inject({
      method: 'DELETE',
      url: `/api/v1/bundles/${bundle.id}`,
    });
    expect(delRes.statusCode).toBe(200);
    expect(await fs.readdir(path.join(ctx.dataDir, 'thumbs'))).toEqual([]);
  });

  it('rejects 0-file multipart upload with 400 and cleans staging dir', async () => {
    const ctx = await setupContext();
    const mp = buildMultipartPayload([
      { type: 'field', name: 'title', value: '파일 없는 묶음' },
    ]);

    const res = await ctx.server.internalApp.inject({
      method: 'POST',
      url: '/api/v1/bundles',
      headers: { 'content-type': mp.contentType },
      payload: mp.payload,
    });

    expect(res.statusCode).toBe(400);
    expect(res.json<{ error: { code: string } }>().error.code).toBe('EMPTY_BUNDLE');
    expect(await fs.readdir(path.join(ctx.dataDir, 'staging'))).toEqual([]);
  });

  it('streams bundle ZIP archive with deduplicated filenames, no double .zip suffix, and no temporary ZIP on disk', async () => {
    const ctx = await setupContext();
    const mp = buildMultipartPayload([
      { type: 'field', name: 'title', value: '중복 파일 묶음.zip' },
      { type: 'file', filename: 'dup.txt', contentType: 'bad/mime\u0080type', content: 'first' },
      { type: 'file', filename: 'dup.txt', content: 'second' },
      { type: 'file', filename: 'DUP.txt', content: 'third' },
      { type: 'file', filename: '한글.txt', content: '하나' },
      { type: 'file', filename: '한글.txt', content: '둘' },
    ]);

    const uploadRes = await ctx.server.internalApp.inject({
      method: 'POST',
      url: '/api/v1/bundles',
      headers: { 'content-type': mp.contentType },
      payload: mp.payload,
    });
    expect(uploadRes.statusCode).toBe(201);
    const { bundle } = uploadRes.json<{ bundle: BundleDto }>();
    // Malformed mimeType normalized safely to application/octet-stream and downloadable
    expect(bundle.files[0]!.mimeType).toBe('application/octet-stream');
    const safeDl = await ctx.server.internalApp.inject({
      method: 'GET',
      url: bundle.files[0]!.downloadUrl,
    });
    expect(safeDl.statusCode).toBe(200);
    expect(safeDl.headers['content-type']).toBe('application/octet-stream');

    const zipRes = await ctx.server.internalApp.inject({
      method: 'GET',
      url: bundle.archiveUrl,
    });
    expect(zipRes.statusCode).toBe(200);
    expect(zipRes.headers['content-type']).toBe('application/zip');
    expect(zipRes.headers['content-disposition']).toContain('.zip');
    expect(zipRes.headers['content-disposition']).not.toContain('.zip.zip');

    const entries = parseZipBuffer(zipRes.rawPayload);
    expect(entries.map((e) => e.name)).toEqual([
      'dup.txt',
      'dup (1).txt',
      'DUP (2).txt',
      '한글.txt',
      '한글 (1).txt',
    ]);
    expect(entries.map((e) => e.content.toString('utf8'))).toEqual([
      'first',
      'second',
      'third',
      '하나',
      '둘',
    ]);

    // Verify no temporary .zip file was written anywhere under dataDir
    const allFiles: string[] = [];
    async function walk(dir: string) {
      for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) await walk(full);
        else allFiles.push(full);
      }
    }
    await walk(ctx.dataDir);
    expect(allFiles.some((f) => f.endsWith('.zip'))).toBe(false);
  });

  it('evicts oldest bundles FIFO when exceeding quota and rejects >quota single bundle with 413 without deleting existing', async () => {
    const ctx = await setupContext({ maxStorageBytes: 1000 });

    const uploadSized = async (label: string, sizes: number[]) => {
      const mp = buildMultipartPayload([
        { type: 'field', name: 'title', value: label },
        ...sizes.map((size, idx) => ({
          type: 'file' as const,
          filename: `${label}-${idx}.bin`,
          content: Buffer.alloc(size, 65 + idx),
        })),
      ]);
      return ctx.server.internalApp.inject({
        method: 'POST',
        url: '/api/v1/bundles',
        headers: { 'content-type': mp.contentType },
        payload: mp.payload,
      });
    };

    const r1 = await uploadSized('b1', [400]);
    const r2 = await uploadSized('b2', [400]);
    expect(r1.statusCode).toBe(201);
    expect(r2.statusCode).toBe(201);
    const b1Id = r1.json<{ bundle: BundleDto }>().bundle.id;
    const b2Id = r2.json<{ bundle: BundleDto }>().bundle.id;

    // 3rd bundle pushes total to 1200 > 1000 -> b1 evicted FIFO
    const r3 = await uploadSized('b3', [400]);
    expect(r3.statusCode).toBe(201);
    const body3 = r3.json<{ bundle: BundleDto; evictedBundleIds: string[]; storage: StorageStats }>();
    const b3Id = body3.bundle.id;
    expect(body3.evictedBundleIds).toEqual([b1Id]);
    expect(body3.storage.usedBytes).toBe(800);
    expect(body3.storage.bundleCount).toBe(2);

    // b1 removed from both DB and disk
    const getB1 = await ctx.server.internalApp.inject({ method: 'GET', url: `/api/v1/bundles/${b1Id}` });
    expect(getB1.statusCode).toBe(404);
    const diskBundles = await fs.readdir(path.join(ctx.dataDir, 'files'));
    expect(diskBundles.sort()).toEqual([b2Id, b3Id].sort());

    // Oversized single file (1001 bytes > 1000) -> 413 with Connection: close, existing b2 & b3 preserved!
    const rOverSingle = await uploadSized('over-single', [1001]);
    expect(rOverSingle.statusCode).toBe(413);
    expect(rOverSingle.headers.connection).toBe('close');

    // Oversized multi-file bundle (600 + 600 = 1200 > 1000) -> 413 with Connection: close, existing b2 & b3 preserved!
    const rOverMulti = await uploadSized('over-multi', [600, 600]);
    expect(rOverMulti.statusCode).toBe(413);
    expect(rOverMulti.headers.connection).toBe('close');

    // Existing bundles untouched and staging directory clean
    const listAfter = await ctx.server.internalApp.inject({ method: 'GET', url: '/api/v1/bundles' });
    expect(listAfter.json<{ items: BundleDto[] }>().items.map((b) => b.id).sort()).toEqual(
      [b2Id, b3Id].sort(),
    );
    expect(await fs.readdir(path.join(ctx.dataDir, 'staging'))).toEqual([]);
  });

  it('serializes concurrent HTTP uploads with mutex and cleans up aborted TCP uploads', async () => {
    const ctx = await setupContext({ maxStorageBytes: 1000 });
    const { internalAddress } = await ctx.server.start();

    // 5 concurrent uploads of 350 bytes each -> max 2 can fit in 1000 bytes (700 <= 1000)
    const uploadPromises = Array.from({ length: 5 }, (_, idx) => {
      const mp = buildMultipartPayload([
        { type: 'field', name: 'title', value: `concurrent-${idx}` },
        { type: 'file', filename: `c-${idx}.bin`, content: Buffer.alloc(350, idx + 1) },
      ]);
      return fetch(`${internalAddress}/api/v1/bundles`, {
        method: 'POST',
        headers: { 'content-type': mp.contentType },
        body: mp.payload,
      });
    });

    const responses = await Promise.all(uploadPromises);
    expect(responses.every((r) => r.status === 201)).toBe(true);

    const statsRes = await fetch(`${internalAddress}/api/v1/storage`);
    const stats = (await statsRes.json()) as StorageStats;
    expect(stats.usedBytes).toBe(700);
    expect(stats.bundleCount).toBe(2);

    const diskDirs = await fs.readdir(path.join(ctx.dataDir, 'files'));
    expect(diskDirs).toHaveLength(2);
    expect(await fs.readdir(path.join(ctx.dataDir, 'staging'))).toEqual([]);

    // Aborted mid-upload TCP socket: must NOT commit partial bundle and must clean staging!
    const url = new URL(internalAddress);
    const boundary = 'AbortedBoundary12345';
    const partialBody =
      `--${boundary}\r\n` +
      `Content-Disposition: form-data; name="files"; filename="cut.bin"\r\n` +
      `Content-Type: application/octet-stream\r\n\r\n` +
      'partial-data-without-closing-boundary';

    await new Promise<void>((resolve, reject) => {
      const socket = net.createConnection(
        { host: url.hostname, port: Number(url.port) },
        () => {
          socket.write(
            `POST /api/v1/bundles HTTP/1.1\r\n` +
              `Host: ${url.host}\r\n` +
              `Content-Type: multipart/form-data; boundary=${boundary}\r\n` +
              `Content-Length: ${Buffer.byteLength(partialBody) + 200}\r\n\r\n` +
              partialBody,
          );
          setTimeout(() => {
            socket.destroy();
            resolve();
          }, 50);
        },
      );
      socket.once('error', reject);
    });

    // Give server a brief tick to finish socket close cleanup
    await new Promise((r) => setTimeout(r, 150));

    const statsAfterAbort = (await (await fetch(`${internalAddress}/api/v1/storage`)).json()) as StorageStats;
    expect(statsAfterAbort.bundleCount).toBe(2);
    expect(await fs.readdir(path.join(ctx.dataDir, 'staging'))).toEqual([]);
  });
});
