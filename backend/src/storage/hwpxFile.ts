import { createDecipheriv, createHash, pbkdf2 } from 'node:crypto';
import { promisify } from 'node:util';
import { crc32, deflateRawSync, inflateRawSync } from 'node:zlib';
import { WrongPasswordError } from './hwpFile.js';

const MANIFEST = 'META-INF/manifest.xml';
const HEADER = 'Contents/header.xml';
/** Far more than a document unpacks to, so that a crafted one cannot take all memory. */
const MAX_UNPACKED_BYTES = 256 * 1024 * 1024;
/** For all entries together, which are some seconds of work. Hangul asks for 1024 an entry. */
const MAX_KEY_ITERATIONS = 10_000_000;
const AES_KEY_BYTES = [16, 24, 32];
const ZIP_END_BYTES = 22;
const MAX_ZIP_COMMENT_BYTES = 0xffff;

const DEFLATED = 8;
/** Set when the size of an entry follows its content instead of leading it. */
const FLAG_SIZE_FOLLOWS = 0x08;
const FLAG_UTF8 = 0x800;

const deriveKey = promisify(pbkdf2);

export interface ZipEntry {
  name: string;
  flags: number;
  method: number;
  crc: number;
  size: number;
  packed: Buffer;
}

export function readZip(bytes: Buffer): ZipEntry[] {
  let end = bytes.length - ZIP_END_BYTES;
  const first = Math.max(0, end - MAX_ZIP_COMMENT_BYTES);
  while (end >= first && bytes.readUInt32LE(end) !== 0x06054b50) end -= 1;
  if (end < first) throw new Error('Not a ZIP file');
  const entries: ZipEntry[] = [];
  let packedBytes = 0;
  let at = bytes.readUInt32LE(end + 16);
  for (let count = bytes.readUInt16LE(end + 10); count > 0; count -= 1) {
    if (bytes.readUInt32LE(at) !== 0x02014b50) throw new Error('Damaged ZIP file');
    const nameLength = bytes.readUInt16LE(at + 28);
    const header = bytes.readUInt32LE(at + 42);
    const start = header + 30 + bytes.readUInt16LE(header + 26) + bytes.readUInt16LE(header + 28);
    entries.push({
      name: bytes.toString('utf8', at + 46, at + 46 + nameLength),
      flags: bytes.readUInt16LE(at + 8),
      method: bytes.readUInt16LE(at + 10),
      crc: bytes.readUInt32LE(at + 16),
      size: bytes.readUInt32LE(at + 24),
      packed: bytes.subarray(start, start + bytes.readUInt32LE(at + 20)),
    });
    packedBytes += bytes.readUInt32LE(at + 20);
    // Entries that share their content would grow to many times the file when they are written.
    if (packedBytes > bytes.length) throw new Error('Damaged ZIP file');
    at += 46 + nameLength + bytes.readUInt16LE(at + 30) + bytes.readUInt16LE(at + 32);
  }
  return entries;
}

/** Writes sizes ahead of the content, which is where the converter looks for them. */
function writeZip(entries: ZipEntry[]): Buffer {
  const parts: Buffer[] = [];
  const directory: Buffer[] = [];
  let offset = 0;
  for (const { name, method, crc, size, packed } of entries) {
    const path = Buffer.from(name, 'utf8');
    const common = Buffer.alloc(26);
    common.writeUInt16LE(20, 0);
    common.writeUInt16LE(FLAG_UTF8, 2);
    common.writeUInt16LE(method, 4);
    common.writeUInt16LE(0x21, 8); // The first day that ZIP can express.
    common.writeUInt32LE(crc, 10);
    common.writeUInt32LE(packed.length, 14);
    common.writeUInt32LE(size, 18);
    common.writeUInt16LE(path.length, 22);

    const local = Buffer.concat([Buffer.from([0x50, 0x4b, 3, 4]), common, path, packed]);
    const place = Buffer.alloc(14);
    place.writeUInt32LE(offset, 10);
    directory.push(Buffer.from([0x50, 0x4b, 1, 2, 20, 0]), common, place, path);
    parts.push(local);
    offset += local.length;
  }
  const listed = Buffer.concat(directory);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(listed.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, listed, end]);
}

function pack(name: string, content: Buffer): ZipEntry {
  const packed = deflateRawSync(content);
  return { name, flags: 0, method: DEFLATED, crc: crc32(content), size: content.length, packed };
}

export function unpack(entry: ZipEntry): Buffer {
  return entry.method === DEFLATED
    ? inflateRawSync(entry.packed, { maxOutputLength: MAX_UNPACKED_BYTES })
    : entry.packed;
}

function attribute(xml: string, name: string): string {
  return new RegExp(`[\\s:]${name}\\s*=\\s*"([^"]*)"`).exec(xml)?.[1] ?? '';
}

const iterationsOf = (xml: string) => Math.abs(Number(attribute(xml, 'iteration-count'))) || 1024;

function encryptedParts(manifest: string): Array<{ path: string; xml: string }> {
  return [...manifest.matchAll(/<(?:\w+:)?file-entry\b[^>]*?(?<!\/)>[\s\S]*?<\/(?:\w+:)?file-entry>/g)]
    .map(([xml]) => ({ path: attribute(xml, 'full-path'), xml }))
    .filter(({ xml }) => /<(?:\w+:)?encryption-data\b/.test(xml));
}

/** Whether this is an HWPX document that needs a password. False for anything else. */
export function isHwpxLocked(bytes: Buffer): boolean {
  try {
    const manifest = readZip(bytes).find((entry) => entry.name === MANIFEST);
    return manifest !== undefined && encryptedParts(unpack(manifest).toString('utf8')).length > 0;
  } catch {
    return false;
  }
}

/** Returns the document as it would be without its password. HWPX encrypts the way ODF does. */
export async function unlockHwpx(bytes: Buffer, password: string): Promise<Buffer> {
  const entries = new Map(readZip(bytes).map((entry) => [entry.name, entry]));
  const manifestEntry = entries.get(MANIFEST);
  if (!manifestEntry) throw new Error('Not a locked HWPX document');
  const manifest = unpack(manifestEntry).toString('utf8');
  const startKey = createHash('sha256').update(password, 'utf8').digest();

  const parts = encryptedParts(manifest);
  const work = parts.reduce((sum, { xml }) => sum + iterationsOf(xml), 0);
  if (work > MAX_KEY_ITERATIONS) throw new Error('HWPX document locked in an unknown way');

  let bytesLeft = MAX_UNPACKED_BYTES;
  for (const { path, xml } of parts) {
    const entry = entries.get(path);
    if (!entry) continue;
    const keyBytes = Number(attribute(xml, 'key-size')) || 32;
    if (bytesLeft <= 0 || !AES_KEY_BYTES.includes(keyBytes)) {
      throw new Error('HWPX document locked in an unknown way');
    }
    const salt = Buffer.from(attribute(xml, 'salt'), 'base64');
    const key = await deriveKey(startKey, salt, iterationsOf(xml), keyBytes, 'sha1');
    const decipher = createDecipheriv(
      `aes-${key.length * 8}-cbc`,
      key,
      Buffer.from(attribute(xml, 'initialisation-vector'), 'base64'),
    );
    decipher.setAutoPadding(false);
    try {
      const locked = unpack(entry);
      const packed = Buffer.concat([decipher.update(locked), decipher.final()]);
      const content = inflateRawSync(packed, { maxOutputLength: bytesLeft });
      bytesLeft -= Math.max(locked.length, content.length);
      entries.set(path, pack(path, content));
    } catch {
      throw new WrongPasswordError();
    }
  }
  const unlocked = manifest.replace(/<(\w+:)?encryption-data\b[\s\S]*?<\/(?:\w+:)?encryption-data>/g, '');
  entries.set(MANIFEST, pack(MANIFEST, Buffer.from(unlocked)));
  return writeZip([...entries.values()]);
}

/**
 * Mends what the converter fails on in documents that other programs wrote: sizes that follow the
 * content of an entry, and a strikeout that does not name its line. Null when there is nothing to do,
 * also for a file that only the converter may make sense of.
 */
export function modernizeHwpx(bytes: Buffer): Buffer | null {
  try {
    const entries = readZip(bytes);
    let changed = entries.some((entry) => entry.flags & FLAG_SIZE_FOLLOWS);
    const mended = entries.map((entry) => {
      if (entry.name !== HEADER) return entry;
      const header = unpack(entry).toString('utf8');
      const complete = header.replace(/<(\w+:)?strikeout\b(?![^>]*\sshape\s*=)/g, '$& shape="NONE"');
      if (complete === header) return entry;
      changed = true;
      return pack(HEADER, Buffer.from(complete));
    });
    return changed ? writeZip(mended) : null;
  } catch {
    return null;
  }
}
