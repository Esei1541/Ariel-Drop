import path from 'node:path';

const LONE_SURROGATES = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;

export function sanitizeFilename(name: string): string {
  const basename = name.split(/[/\\]/).pop() ?? '';
  const cleaned = basename
    .replace(/[\x00-\x1F\x7F]/g, '')
    // Unpaired surrogates would make encodeURIComponent throw a URIError.
    .replace(LONE_SURROGATES, '\uFFFD')
    .trim();
  if (cleaned === '' || cleaned === '.' || cleaned === '..') return 'file';
  return cleaned;
}

const MIME_TYPE_PATTERN = /^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/i;

export function sanitizeMimeType(raw: string | undefined): string {
  const base = raw?.split(';', 1)[0]?.trim().toLowerCase() ?? '';
  if (base.length === 0 || base.length > 128 || !MIME_TYPE_PATTERN.test(base)) {
    return 'application/octet-stream';
  }
  return base;
}

export function buildContentDisposition(
  filename: string,
  disposition: 'attachment' | 'inline' = 'attachment',
): string {
  const safeName = sanitizeFilename(filename);
  const asciiFallback = safeName.replace(/[^\x20-\x7E]|["\\]/gu, '_') || 'file';
  const encoded = encodeURIComponent(safeName).replace(
    /[!'()*]/g,
    (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `${disposition}; filename="${asciiFallback}"; filename*=UTF-8''${encoded}`;
}

export function parseRangeHeader(
  rangeHeader: string,
  fileSize: number,
): { start: number; end: number } | 'unsatisfiable' | 'ignore' {
  const header = rangeHeader.trim();
  if (!/^bytes=/i.test(header)) return 'ignore';
  if (header.includes(',')) return 'ignore';
  if (fileSize === 0) return 'unsatisfiable';

  // Digits are matched explicitly: Number() alone accepts '', '1e3', '0x10', etc.
  const match = /^(\d*)-(\d*)$/.exec(header.slice('bytes='.length).trim());
  if (!match) return 'unsatisfiable';
  const startStr = match[1] ?? '';
  const endStr = match[2] ?? '';

  if (startStr === '') {
    if (endStr === '') return 'unsatisfiable';
    const suffixLength = Number(endStr);
    if (!Number.isInteger(suffixLength) || suffixLength <= 0) return 'unsatisfiable';
    return { start: Math.max(0, fileSize - suffixLength), end: fileSize - 1 };
  }

  const start = Number(startStr);
  if (!Number.isInteger(start) || start < 0 || start >= fileSize) return 'unsatisfiable';
  if (endStr === '') return { start, end: fileSize - 1 };

  const end = Number(endStr);
  if (!Number.isInteger(end) || end < start) return 'unsatisfiable';
  return { start, end: Math.min(end, fileSize - 1) };
}

export function deduplicateZipNames(names: string[]): string[] {
  const usedLower = new Set<string>();
  const result: string[] = [];

  for (const name of names) {
    const safeName = sanitizeFilename(name);
    let candidate = safeName;
    if (usedLower.has(candidate.toLowerCase())) {
      const isBareDotfile = safeName.startsWith('.') && !safeName.includes('.', 1);
      const ext = isBareDotfile ? '' : path.extname(safeName);
      const base = safeName.slice(0, safeName.length - ext.length);
      let counter = 1;
      do {
        candidate = `${base} (${counter})${ext}`;
        counter += 1;
      } while (usedLower.has(candidate.toLowerCase()));
    }
    usedLower.add(candidate.toLowerCase());
    result.push(candidate);
  }

  return result;
}
