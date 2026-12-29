import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import sharp from 'sharp';
import {
  EMPTY_BODY_SHA256,
  UNSIGNED_PAYLOAD_MARKER,
  buildCanonicalSigningString,
  sha256Hex,
} from '../src/auth/crypto.js';
import { type AppConfig, loadConfig } from '../src/config.js';
import type { FcmSender } from '../src/push/fcmSender.js';
import { type ArielDropServer, createArielDropServer } from '../src/server.js';
import type { ReachabilityProbe } from '../src/share/reachability.js';
import type { DiskUsageProvider } from '../src/storage/diskUsage.js';
import type { DocumentServiceOptions } from '../src/storage/documentService.js';
import type { SnsServiceOptions } from '../src/sns/stagingService.js';
import type { VideoServiceOptions } from '../src/storage/videoService.js';

export interface TestContext {
  tempDir: string;
  dataDir: string;
  config: AppConfig;
  server: ArielDropServer;
  nowMs: () => number;
  setNowMs: (ms: number) => void;
  cleanup: () => Promise<void>;
}

export async function createTestContext(
  configOverrides: Partial<AppConfig> = {},
  options?: {
    fcmSender?: FcmSender;
    video?: VideoServiceOptions;
    documents?: DocumentServiceOptions;
    sns?: SnsServiceOptions;
    readDisk?: DiskUsageProvider;
    shareProbe?: ReachabilityProbe;
  },
): Promise<TestContext> {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'arieldrop-test-'));
  const dataDir = path.join(tempDir, 'data');
  let currentNow = Date.now();
  const nowMs = () => currentNow;
  const setNowMs = (ms: number) => {
    currentNow = ms;
  };

  const baseConfig = loadConfig(
    {
      INTERNAL_HOST: '127.0.0.1',
      INTERNAL_PORT: '0',
      EXTERNAL_HOST: '127.0.0.1',
      EXTERNAL_PORT: '0',
      DATA_DIR: dataDir,
      WEB_DIST_DIR: '',
      LOG_LEVEL: 'silent',
      // An installed yt-dlp would send real requests, so tests that need one bring their own.
      YT_DLP_PATH: path.join(tempDir, 'no-yt-dlp'),
    },
    tempDir,
  );

  const config: AppConfig = {
    ...baseConfig,
    ...configOverrides,
    dataDir: configOverrides.dataDir ?? dataDir,
    sqlitePath: configOverrides.sqlitePath ?? path.join(configOverrides.dataDir ?? dataDir, 'arieldrop.db'),
    apkReleaseDir:
      configOverrides.apkReleaseDir ?? path.join(configOverrides.dataDir ?? dataDir, 'releases'),
  };

  const server = await createArielDropServer(config, {
    nowProvider: nowMs,
    fcmSender: options?.fcmSender,
    video: options?.video,
    documents: options?.documents,
    sns: options?.sns,
    readDisk: options?.readDisk,
    shareProbe: options?.shareProbe,
  });

  return {
    tempDir,
    dataDir: config.dataDir,
    config,
    server,
    nowMs,
    setNowMs,
    async cleanup() {
      await server.stop();
      await fs.rm(tempDir, { recursive: true, force: true });
    },
  };
}

export function generateP256KeyPair() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', {
    namedCurve: 'prime256v1',
  });
  const publicKeyPem = publicKey.export({ type: 'spki', format: 'pem' }).toString();
  const publicKeyDerBase64 = publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
  return { publicKey, privateKey, publicKeyPem, publicKeyDerBase64 };
}

export function signRequestHeaders(input: {
  deviceId: string;
  privateKey: crypto.KeyObject;
  method: string;
  url: string;
  timestampSec?: number;
  nonce?: string;
  body?: Buffer | string | null;
  unsignedPayload?: boolean;
}): Record<string, string> {
  const timestamp = String(input.timestampSec ?? Math.floor(Date.now() / 1000));
  const nonce = input.nonce ?? crypto.randomUUID();
  let bodySha256: string;
  if (input.unsignedPayload) {
    bodySha256 = UNSIGNED_PAYLOAD_MARKER;
  } else if (input.body === undefined || input.body === null) {
    bodySha256 = EMPTY_BODY_SHA256;
  } else {
    bodySha256 = sha256Hex(input.body);
  }

  const canonical = buildCanonicalSigningString({
    method: input.method,
    url: input.url,
    timestamp,
    nonce,
    bodySha256,
  });

  const signature = crypto
    .sign('sha256', Buffer.from(canonical, 'utf8'), {
      key: input.privateKey,
      dsaEncoding: 'der',
    })
    .toString('base64');

  return {
    'x-device-id': input.deviceId,
    'x-timestamp': timestamp,
    'x-nonce': nonce,
    'x-signature': signature,
  };
}

export type MultipartPart =
  | { type: 'field'; name: string; value: string }
  | { type: 'file'; fieldName?: string; filename: string; contentType?: string; content: Buffer | string };

export function buildMultipartPayload(
  parts: MultipartPart[],
  boundary = `----ArielDropTestBoundary${crypto.randomBytes(6).toString('hex')}`,
): { contentType: string; payload: Buffer; boundary: string } {
  const chunks: Buffer[] = [];
  for (const part of parts) {
    chunks.push(Buffer.from(`--${boundary}\r\n`, 'utf8'));
    if (part.type === 'field') {
      chunks.push(
        Buffer.from(`Content-Disposition: form-data; name="${part.name}"\r\n\r\n`, 'utf8'),
      );
      chunks.push(Buffer.from(part.value, 'utf8'));
      chunks.push(Buffer.from('\r\n', 'utf8'));
    } else {
      const fieldName = part.fieldName ?? 'files';
      const contentType = part.contentType ?? 'application/octet-stream';
      chunks.push(
        Buffer.from(
          `Content-Disposition: form-data; name="${fieldName}"; filename="${part.filename}"\r\n` +
            `Content-Type: ${contentType}\r\n\r\n`,
          'utf8',
        ),
      );
      chunks.push(typeof part.content === 'string' ? Buffer.from(part.content, 'utf8') : part.content);
      chunks.push(Buffer.from('\r\n', 'utf8'));
    }
  }
  chunks.push(Buffer.from(`--${boundary}--\r\n`, 'utf8'));
  return {
    boundary,
    contentType: `multipart/form-data; boundary=${boundary}`,
    payload: Buffer.concat(chunks),
  };
}

export async function createTestPngBuffer(width = 64, height = 48): Promise<Buffer> {
  return sharp({
    create: {
      width,
      height,
      channels: 4,
      background: { r: 42, g: 130, b: 220, alpha: 1 },
    },
  })
    .png()
    .toBuffer();
}

export interface ParsedZipEntry {
  name: string;
  content: Buffer;
}

/**
 * Minimal ZIP reader supporting stored (0) and deflated (8) entries plus data descriptors,
 * reading from the End-of-Central-Directory record so streaming ZIPs created by archiver
 * are verified without external binaries.
 */
export function parseZipBuffer(zip: Buffer): ParsedZipEntry[] {
  // Locate EOCD signature 0x06054b50 from the tail.
  let eocdOffset = -1;
  for (let i = zip.length - 22; i >= Math.max(0, zip.length - 65557); i -= 1) {
    if (zip.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) {
    throw new Error('Invalid ZIP buffer: EOCD record not found');
  }

  const entryCount = zip.readUInt16LE(eocdOffset + 10);
  const centralDirOffset = zip.readUInt32LE(eocdOffset + 16);

  const entries: ParsedZipEntry[] = [];
  let cursor = centralDirOffset;
  for (let i = 0; i < entryCount; i += 1) {
    if (zip.readUInt32LE(cursor) !== 0x02014b50) {
      throw new Error(`Invalid central directory header at offset ${cursor}`);
    }
    const compressionMethod = zip.readUInt16LE(cursor + 10);
    const compressedSize = zip.readUInt32LE(cursor + 20);
    const fileNameLen = zip.readUInt16LE(cursor + 28);
    const extraLen = zip.readUInt16LE(cursor + 30);
    const commentLen = zip.readUInt16LE(cursor + 32);
    const localHeaderOffset = zip.readUInt32LE(cursor + 42);
    const name = zip.subarray(cursor + 46, cursor + 46 + fileNameLen).toString('utf8');

    if (zip.readUInt32LE(localHeaderOffset) !== 0x04034b50) {
      throw new Error(`Invalid local file header at offset ${localHeaderOffset}`);
    }
    const localNameLen = zip.readUInt16LE(localHeaderOffset + 26);
    const localExtraLen = zip.readUInt16LE(localHeaderOffset + 28);
    const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
    const rawData = zip.subarray(dataStart, dataStart + compressedSize);

    let content: Buffer;
    if (compressionMethod === 0) {
      content = Buffer.from(rawData);
    } else if (compressionMethod === 8) {
      content = zlib.inflateRawSync(rawData);
    } else {
      throw new Error(`Unsupported ZIP compression method: ${compressionMethod}`);
    }

    entries.push({ name, content });
    cursor += 46 + fileNameLen + extraLen + commentLen;
  }

  return entries;
}
