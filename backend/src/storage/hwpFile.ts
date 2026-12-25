import { createDecipheriv, createHash } from 'node:crypto';
import { deflateRawSync, inflateRawSync } from 'node:zlib';
import CFB from 'cfb';

/** Thrown for a password that does not open the document. */
export class WrongPasswordError extends Error {}

const SIGNATURE = 'HWP Document File';
const FLAGS_OFFSET = 36;
const ENCRYPTION_OFFSET = 44;
const FLAG_COMPRESSED = 0x01;
const FLAG_PASSWORD = 0x02;
/** The scheme of Hangul 7.0 and later. Earlier ones are not publicly known. */
const KNOWN_ENCRYPTION = 4;
/** What the password covers. Section streams hold the body, and `ViewText` that of protected copies. */
const ENCRYPTED = /^[^/]+\/(?:DocInfo$|(?:BinData|BodyText|Scripts|ViewText)\/.)/;
const SECTION = /^[^/]+\/BodyText\/Section\d+$/;

const DOCUMENT_PROPERTIES_TAG = 0x10;
const PICTURE_TAG = 0x10 + 69;
/** Hangul before 5.0.2 wrote pictures without the opacity of their border, the last of these bytes. */
const PICTURE_BYTES = 74;
/** Far more than a section unpacks to, so that a crafted one cannot take all memory. */
const MAX_UNPACKED_BYTES = 256 * 1024 * 1024;

interface Hwp {
  container: CFB.CFB$Container;
  header: Buffer;
  /** Streams by their path inside the file. */
  streams: Map<string, CFB.CFB$Entry>;
}

function openHwp(bytes: Buffer): Hwp | null {
  if (bytes.length < 512 || bytes.readUInt32BE(0) !== 0xd0cf11e0) return null;
  const container = CFB.read(bytes, { type: 'buffer' });
  const streams = new Map<string, CFB.CFB$Entry>();
  container.FullPaths.forEach((path, i) => {
    const entry = container.FileIndex[i];
    if (entry?.type === 2) streams.set(path, entry);
  });
  const found = [...streams].find(([path]) => /^[^/]+\/FileHeader$/.test(path))?.[1];
  if (!found) return null;
  const header = Buffer.from(found.content as Uint8Array);
  if (header.length < ENCRYPTION_OFFSET + 4 || !header.toString('latin1').startsWith(SIGNATURE)) return null;
  found.content = header;
  return { container, header, streams };
}

function replace(entry: CFB.CFB$Entry, content: Buffer): void {
  entry.content = content;
  entry.size = content.length;
}

const save = (hwp: Hwp): Buffer => CFB.write(hwp.container, { type: 'buffer' }) as Buffer;

/** Whether this is an HWP 5 document that needs a password. False for anything else. */
export function isHwpLocked(bytes: Buffer): boolean {
  let header: Buffer | undefined;
  try {
    header = openHwp(bytes)?.header;
  } catch {
    return false;
  }
  if (!header || (header.readUInt32LE(FLAGS_OFFSET) & FLAG_PASSWORD) === 0) return false;
  // No password would open it, so nobody should be asked for one.
  if (header.readUInt32LE(ENCRYPTION_OFFSET) !== KNOWN_ENCRYPTION) throw new Error('HWP document locked in an older way');
  return true;
}

/** HWP hashes each byte of the password after the one before it, rotated by a bit. */
function deriveKey(password: string): Buffer {
  const mixed = [...Buffer.from(password, 'utf8')].flatMap((byte, i, all) => {
    const before = i === 0 ? 0xec : (all[i - 1] as number);
    return [((before << 1) | (before >> 7)) & 0xff, byte];
  });
  return createHash('sha1').update(Buffer.from(mixed)).digest().subarray(0, 16);
}

/** Returns the document as it would be without its password. */
export function unlockHwp(locked: Buffer, password: string): Buffer {
  const hwp = openHwp(locked);
  if (!hwp) throw new Error('Not an HWP 5 document');
  const { header, streams } = hwp;
  const flags = header.readUInt32LE(FLAGS_OFFSET);
  const key = deriveKey(password);
  for (const [path, entry] of streams) {
    if (!ENCRYPTED.test(path)) continue;
    const decipher = createDecipheriv('aes-128-cfb1', key, Buffer.alloc(16));
    const content = Buffer.concat([decipher.update(entry.content as Uint8Array), decipher.final()]);
    if (path.endsWith('/DocInfo') && !isDocInfo(content, (flags & FLAG_COMPRESSED) !== 0)) {
      throw new WrongPasswordError();
    }
    replace(entry, content);
  }
  header.writeUInt32LE((flags & ~FLAG_PASSWORD) >>> 0, FLAGS_OFFSET);
  return save(hwp);
}

function isDocInfo(content: Buffer, compressed: boolean): boolean {
  try {
    const records = compressed ? inflateRawSync(content, { maxOutputLength: MAX_UNPACKED_BYTES }) : content;
    return records.length >= 4 && (records.readUInt32LE(0) & 0x3ff) === DOCUMENT_PROPERTIES_TAG;
  } catch {
    return false;
  }
}

/**
 * Gives pictures of documents from before Hangul 5.0.2 the length that the converter expects. It fails
 * on the shorter ones. Null when there is nothing to do, also for a file that only the converter may
 * make sense of.
 */
export function modernizeHwp(bytes: Buffer): Buffer | null {
  try {
    return withModernPictures(bytes);
  } catch {
    return null;
  }
}

function withModernPictures(bytes: Buffer): Buffer | null {
  const hwp = openHwp(bytes);
  if (!hwp) return null;
  const compressed = (hwp.header.readUInt32LE(FLAGS_OFFSET) & FLAG_COMPRESSED) !== 0;
  let changed = false;
  let bytesLeft = MAX_UNPACKED_BYTES;
  for (const [path, entry] of hwp.streams) {
    if (!SECTION.test(path)) continue;
    const stored = Buffer.from(entry.content as Uint8Array);
    const records = compressed ? inflateRawSync(stored, { maxOutputLength: bytesLeft }) : stored;
    bytesLeft -= records.length;
    const section = lengthenPictures(records);
    if (!section) continue;
    replace(entry, compressed ? deflateRawSync(section) : section);
    changed = true;
  }
  return changed ? save(hwp) : null;
}

/** Records are a tag, a level and a size in 4 bytes, or in 8 when the size is large, and their data. */
function lengthenPictures(section: Buffer): Buffer | null {
  const parts: Buffer[] = [];
  let copied = 0;
  for (let at = 0; at + 4 <= section.length; ) {
    const head = section.readUInt32LE(at);
    const isLong = head >>> 20 === 0xfff;
    const start = at + (isLong ? 8 : 4);
    if (start > section.length) break;
    const size = isLong ? section.readUInt32LE(at + 4) : head >>> 20;
    if ((head & 0x3ff) === PICTURE_TAG && size === PICTURE_BYTES - 1) {
      const longer = Buffer.alloc(4);
      longer.writeUInt32LE(((head & 0xfffff) | (PICTURE_BYTES << 20)) >>> 0);
      parts.push(section.subarray(copied, at), longer, section.subarray(start, start + size), Buffer.alloc(1));
      copied = start + size;
    }
    at = start + size;
  }
  if (parts.length === 0) return null;
  return Buffer.concat([...parts, section.subarray(copied)]);
}
