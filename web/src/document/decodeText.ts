function encodingFromMark(bytes: Uint8Array): { encoding: string; length: number } | null {
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) return { encoding: 'utf-8', length: 3 };
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return { encoding: 'utf-16le', length: 2 };
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return { encoding: 'utf-16be', length: 2 };
  return null;
}

/** How many bytes a UTF-8 character that starts with this byte takes. 0 when none does. */
function utf8Length(first: number): number {
  if (first < 0x80) return 1;
  if (first >= 0xc2 && first <= 0xdf) return 2;
  if (first >= 0xe0 && first <= 0xef) return 3;
  return first >= 0xf0 && first <= 0xf4 ? 4 : 0;
}

function isUtf8(bytes: Uint8Array): boolean {
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(bytes, { stream: true });
    return true;
  } catch {
    return false;
  }
}

/**
 * Decodes a text that arrives in pieces. Without a byte order mark it is UTF-8 or, failing that,
 * CP949. What it is gets decided at the first character beyond ASCII, however late that comes.
 */
export class TextPieceDecoder {
  private decoder: TextDecoder | null = null;
  private started = false;
  private held = new Uint8Array(0);
  private endedInReturn = false;

  decode(piece: Uint8Array, last: boolean): string {
    let bytes = piece;
    if (this.held.length > 0) {
      bytes = new Uint8Array(this.held.length + piece.length);
      bytes.set(this.held);
      bytes.set(piece, this.held.length);
      this.held = new Uint8Array(0);
    }
    return this.joinLines(this.decodeBytes(bytes, last), last);
  }

  private decodeBytes(bytes: Uint8Array, last: boolean): string {
    if (!this.started) {
      if (bytes.length < 3 && !last) {
        this.held = bytes.slice();
        return '';
      }
      this.started = true;
      const mark = encodingFromMark(bytes);
      if (mark) {
        this.decoder = new TextDecoder(mark.encoding, { ignoreBOM: true });
        bytes = bytes.subarray(mark.length);
      }
    }
    if (this.decoder) return this.decoder.decode(bytes, { stream: !last });

    const ascii = new TextDecoder('utf-8');
    const beyond = bytes.findIndex((byte) => byte >= 0x80);
    if (beyond < 0) return ascii.decode(bytes);
    // A character cut off right here tells nothing yet.
    const missing = utf8Length(bytes[beyond] as number) > bytes.length - beyond;
    if (missing && !last) {
      this.held = bytes.slice(beyond);
      return ascii.decode(bytes.subarray(0, beyond));
    }
    const isUnicode = !(missing && last) && isUtf8(bytes.subarray(beyond));
    this.decoder = new TextDecoder(isUnicode ? 'utf-8' : 'euc-kr');
    return this.decoder.decode(bytes, { stream: !last });
  }

  /** Turns every line ending into `\n`, also one that two pieces share. */
  private joinLines(text: string, last: boolean): string {
    let joined = this.endedInReturn ? `\r${text}` : text;
    this.endedInReturn = !last && joined.endsWith('\r');
    if (this.endedInReturn) joined = joined.slice(0, -1);
    return joined.replace(/\r\n?/g, '\n');
  }
}
