import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';
import { ArielDatabase } from '../src/db/database.js';
import {
  availableQualities,
  buildPlaylist,
  buildTranscodeArgs,
  countSegments,
  parseSegmentName,
  preencodeQualities,
  sourceQualityLabel,
} from '../src/storage/videoHls.js';
import { type VideoMetadata, chooseFrameRate } from '../src/storage/videoProbe.js';
import { isVideoCandidate } from '../src/storage/videoService.js';

const METADATA: VideoMetadata = {
  durationSec: 20,
  width: 1920,
  height: 1080,
  hasAudio: true,
  videoCodec: 'h264',
  audioCodec: 'aac',
  canStreamOriginal: true,
  frameRate: '30/1',
  videoEndSec: 20,
};

describe('Video configuration', () => {
  it('uses the documented defaults and reads the switch from common spellings', () => {
    expect(loadConfig({})).toMatchObject({
      videoCacheMaxBytes: 4 * 1024 ** 3,
      videoTranscodeConcurrency: 1,
      videoStreamChunkBytes: 4 * 1024 ** 2,
      videoTranscodeIdleTimeoutMs: 30_000,
      videoPreencodeEnabled: true,
    });
    for (const value of ['false', '0', 'no', 'OFF']) {
      expect(loadConfig({ VIDEO_PREENCODE_ENABLED: value }).videoPreencodeEnabled).toBe(false);
    }
    for (const value of ['true', '1', 'yes', '']) {
      expect(loadConfig({ VIDEO_PREENCODE_ENABLED: value }).videoPreencodeEnabled).toBe(true);
    }
    expect(() => loadConfig({ VIDEO_TRANSCODE_CONCURRENCY: '0' })).toThrow();
    expect(() => loadConfig({ VIDEO_TRANSCODE_CONCURRENCY: '5' })).toThrow();
  });
});

describe('Video helpers', () => {
  it('recognizes videos by type, and by extension only for untyped uploads', () => {
    expect(isVideoCandidate('video/mp4')).toBe(true);
    expect(isVideoCandidate('VIDEO/WebM; codecs=vp9')).toBe(true);
    for (const extension of ['mp4', 'm4v', 'webm', 'MOV', 'mkv', 'ogv', '3gp']) {
      expect(isVideoCandidate('application/octet-stream', `a.${extension}`)).toBe(true);
    }
    expect(isVideoCandidate('application/octet-stream', 'a.zip')).toBe(false);
    expect(isVideoCandidate('application/octet-stream')).toBe(false);
    expect(isVideoCandidate('image/png', 'a.mp4')).toBe(false);
  });

  it('never enlarges a source and labels it by its short side', () => {
    expect(availableQualities(2160)).toEqual(['1080p', '720p', '480p', '360p']);
    expect(availableQualities(719)).toEqual(['480p', '360p']);
    expect(availableQualities(359)).toEqual([]);
    expect(preencodeQualities(2160)).toEqual(['360p', '480p', '720p', '1080p']);
    expect(preencodeQualities(1080)).toEqual(['360p', '480p', '720p']);
    expect([2160, 1440, 1080, 720, 480, 240, 0].map(sourceQualityLabel)).toEqual([
      '4K', '1440p', '1080p', '720p', '480p', '240p', null,
    ]);
  });

  it('accepts only the exact names of segments', () => {
    expect(parseSegmentName('seg_0000.ts')).toBe(0);
    expect(parseSegmentName('seg_12345.ts')).toBe(12345);
    for (const name of [
      'seg_000.ts', 'seg_00001.ts', 'seg_1234567.ts', 'seg_0000.ts.tmp', '../seg_0000.ts',
      'seg_0000.ts\n', 'index.m3u8', '.complete',
    ]) {
      expect(parseSegmentName(name)).toBeNull();
    }
  });

  it('builds a playlist of 4 second segments and joins a tiny tail to the last one', () => {
    expect([0.2, 4, 4.3, 4.5, 10.3].map(countSegments)).toEqual([1, 1, 1, 2, 3]);
    const joined = buildPlaylist(8.3);
    expect(joined.match(/#EXTINF:[\d.]+/g)).toEqual(['#EXTINF:4.000000', '#EXTINF:4.300000']);
    expect(joined).toContain('#EXT-X-TARGETDURATION:5\n');
    expect(joined).toContain('#EXT-X-PLAYLIST-TYPE:VOD\n');
    expect(joined.trimEnd().endsWith('seg_0001.ts\n#EXT-X-ENDLIST')).toBe(true);
  });

  it('keeps sane frame rates and replaces nonsense ones', () => {
    expect(chooseFrameRate('30000/1001', '30000/1001')).toBe('30000/1001');
    expect(chooseFrameRate('298741/10000', '30/1')).toBe('30/1');
    expect(chooseFrameRate('24/1', '1000/1')).toBe('24');
    expect(chooseFrameRate('240/1', '240/1')).toBe('60');
    expect(chooseFrameRate('0/0', '0/0')).toBe('30');
  });

  it('limits what ffmpeg may open and leaves out sound that is not there', () => {
    const base = { inputPath: '/in', quality: '720p' as const, durationSec: 20 };
    const args = buildTranscodeArgs({ ...base, metadata: METADATA, startSegment: 2 });
    expect(args[args.indexOf('-protocol_whitelist') + 1]).toBe('file');
    expect(args.indexOf('-ss')).toBeLessThan(args.indexOf('-i'));
    expect(args[args.indexOf('-ss') + 1]).toBe('8');
    expect(args[args.indexOf('-vf') + 1]).toContain('scale=-2:720');
    expect(args).toContain('0:a:0?');

    const portrait = { ...METADATA, width: 1080, height: 1920, hasAudio: false };
    const silent = buildTranscodeArgs({ ...base, metadata: portrait, startSegment: 0 });
    expect(silent[silent.indexOf('-vf') + 1]).toContain('scale=720:-2');
    expect(silent).not.toContain('0:a:0?');
    expect(silent).not.toContain('-ss');
  });
});

describe('Duration column', () => {
  it('is added to existing file tables without losing rows', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'arieldrop-video-mig-'));
    const dbPath = path.join(dir, 'legacy.db');
    try {
      new ArielDatabase(dbPath).close();
      const legacy = new DatabaseSync(dbPath);
      legacy.exec('ALTER TABLE files DROP COLUMN duration_sec');
      legacy.exec('ALTER TABLE direct_transfer_files DROP COLUMN duration_sec');
      legacy.exec(`
        INSERT INTO bundles (id, total_size, file_count, created_at) VALUES ('b', 1, 1, 1);
        INSERT INTO files (id, bundle_id, original_name, mime_type, size, sha256, storage_key,
                           sort_order, created_at)
        VALUES ('f', 'b', 'a.mp4', 'video/mp4', 1, 'x', 'b/f', 0, 1);
      `);
      legacy.close();

      for (let run = 0; run < 2; run += 1) {
        const db = new ArielDatabase(dbPath);
        expect(db.getFileById('f')).toMatchObject({ originalName: 'a.mp4', size: 1 });
        const metadata = { thumbKey: 'b/f.webp', width: 640, height: 360, durationSec: 1.5 };
        expect(db.updateFileThumbnailMetadata('f', metadata)).toBe(true);
        expect(db.getFileById('f')).toMatchObject(metadata);
        expect(db.updateFileThumbnailMetadata('gone', metadata)).toBe(false);
        expect(db.updateDirectTransferFileThumbnailMetadata('t', 'gone', metadata)).toBe(false);
        db.close();
      }
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });
});
