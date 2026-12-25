import type { DocumentKind, FileDto } from '../types/api';
import { isPreviewableMedia } from '../utils/format';

// backend/src/storage/documentTypes.ts and DocumentTypes.kt of the Android app hold the same lists.
const OFFICE_EXTENSIONS = new Set(['doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'hwp', 'hwpx']);
const MARKDOWN_EXTENSIONS = new Set(['md', 'markdown']);
const TEXT_EXTENSIONS = new Set(
  (
    'txt log csv tsv json jsonl xml html htm css scss js mjs cjs jsx ts tsx py kt kts java rs go c h ' +
    'cpp hpp cs swift rb php sh bash bat ps1 sql yaml yml toml ini conf cfg properties gradle srt vtt ' +
    'diff patch'
  ).split(' '),
);
/** Their pages are wider than tall, so they get a wider frame in the lightbox. */
const WIDE_EXTENSIONS = new Set(['xls', 'xlsx', 'ppt', 'pptx']);

export function extensionOf(fileName: string): string {
  const name = fileName.trim();
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
}

/** Null for files the document viewer does not open. */
export function documentKindOf(mimeType: string, fileName: string): DocumentKind | null {
  const base = mimeType.split(';', 1)[0]?.trim().toLowerCase() ?? '';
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

type StoredFile = Pick<FileDto, 'mimeType' | 'originalName' | 'documentKind' | 'documentUrl'>;

/** Files the lightbox can show. Servers without document preview name no address for a document. */
export function isPreviewableFile(file: StoredFile): boolean {
  return (
    isPreviewableMedia(file.mimeType, file.originalName) || Boolean(file.documentKind && file.documentUrl)
  );
}

export function isWideDocument(kind: DocumentKind, fileName: string): boolean {
  return kind === 'text' || WIDE_EXTENSIONS.has(extensionOf(fileName));
}
