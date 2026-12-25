import { describe, expect, it } from 'vitest';
import { TextPieceDecoder } from '../src/document/decodeText';
import { documentKindOf } from '../src/document/documentTypes';

const utf8 = (text: string) => new TextEncoder().encode(text);
/** 가나다 in CP949. */
const CP949 = Uint8Array.from([0xb0, 0xa1, 0xb3, 0xaa, 0xb4, 0xd9]);

function decodeIn(bytes: Uint8Array, size: number): string {
  const decoder = new TextPieceDecoder();
  let text = '';
  for (let at = 0; at < bytes.length || at === 0; at += size) {
    text += decoder.decode(bytes.slice(at, at + size), at + size >= bytes.length);
  }
  return text;
}
const join = (...parts: Uint8Array[]) => Uint8Array.from(parts.flatMap((part) => [...part]));

describe('decodeText', () => {
  it.each([1, 2, 3, 5, 7, 1000])('reads every encoding in pieces of %i bytes', (size) => {
    expect(decodeIn(utf8('abc 가나다 😀\r\n끝\r'), size)).toBe('abc 가나다 😀\n끝\n');
    expect(decodeIn(join(utf8('plain ascii first\r\n'), CP949, utf8('\r\nend')), size)).toBe('plain ascii first\n가나다\nend');
    expect(decodeIn(join(Uint8Array.from([0xef, 0xbb, 0xbf]), utf8('가')), size)).toBe('가');
    expect(decodeIn(Uint8Array.from([0xff, 0xfe, 0x00, 0xac, 0x0a, 0x00]), size)).toBe('가\n');
    expect(decodeIn(Uint8Array.from([0xfe, 0xff, 0xac, 0x00]), size)).toBe('가');
    expect(decodeIn(new Uint8Array(0), size)).toBe('');
  });

  it('survives a file cut off within a character', () => {
    expect(decodeIn(utf8('가').slice(0, 2), 10)).not.toBe('');
    expect(decodeIn(join(utf8('가나'), Uint8Array.from([0xea])), 10)).toBe('가나\ufffd');
  });
});

describe('documentKindOf', () => {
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
