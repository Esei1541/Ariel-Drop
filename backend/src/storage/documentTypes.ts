import path from 'node:path';

/**
 * How a file opens in the document viewer. `office` files, Hangul ones among them, are shown as the
 * PDF this server makes of them.
 */
export type DocumentKind = 'pdf' | 'office' | 'markdown' | 'text';

// web/src/document/documentTypes.ts and DocumentTypes.kt of the Android app hold the same lists.
const OFFICE_EXTENSIONS = new Set(['doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'hwp', 'hwpx']);
const MARKDOWN_EXTENSIONS = new Set(['md', 'markdown']);
const TEXT_EXTENSIONS = new Set(
  (
    'txt log csv tsv json jsonl xml html htm css scss js mjs cjs jsx ts tsx py kt kts java rs go c h ' +
    'cpp hpp cs swift rb php sh bash bat ps1 sql yaml yml toml ini conf cfg properties gradle srt vtt ' +
    'diff patch'
  ).split(' '),
);

export function extensionOf(fileName: string): string {
  return path.extname(fileName.trim()).slice(1).toLowerCase();
}

/** Null for files the viewer does not open. Pictures and videos have viewers of their own. */
export function documentKindOf(mimeType: string, fileName: string): DocumentKind | null {
  const base = mimeType.split(';', 1)[0]?.trim().toLowerCase() ?? '';
  // `.ts` is also a video, and some systems say so of TypeScript. Such a file stays a video.
  if (base.startsWith('image/') || base.startsWith('video/') || base.startsWith('audio/')) return null;
  const extension = extensionOf(fileName);
  if (extension === 'pdf') return 'pdf';
  if (OFFICE_EXTENSIONS.has(extension)) return 'office';
  if (MARKDOWN_EXTENSIONS.has(extension)) return 'markdown';
  if (TEXT_EXTENSIONS.has(extension)) return 'text';
  if (base === 'application/pdf') return 'pdf';
  if (base === 'text/markdown') return 'markdown';
  return base.startsWith('text/') ? 'text' : null;
}
