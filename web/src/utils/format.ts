export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let value = bytes;
  let unitIndex = 0;
  while (value >= 1024 && unitIndex < units.length - 1) {
    value /= 1024;
    unitIndex += 1;
  }
  const formatted =
    unitIndex === 0 ? String(Math.round(value)) : value >= 100 ? value.toFixed(0) : value.toFixed(1);
  return `${formatted} ${units[unitIndex]}`;
}

/** Drops a trailing ".0" so round limits read as "30 GB". */
export function formatCapacity(bytes: number): string {
  return formatBytes(bytes).replace('.0 ', ' ');
}

export function formatStorageUsage(usedBytes: number, maxBytes: number): string {
  return `${formatCapacity(usedBytes)} / ${formatCapacity(maxBytes)}`;
}

export function formatDateTime(epochMs: number | null): string {
  if (epochMs === null || !Number.isFinite(epochMs)) return '';
  const date = new Date(epochMs);
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Seoul',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(date);
  const map = new Map(parts.map((p) => [p.type, p.value]));
  const hour = String(Number(map.get('hour') ?? '0') % 24).padStart(2, '0');
  return `${map.get('year')}-${map.get('month')}-${map.get('day')} ${hour}:${map.get('minute')}`;
}

export function getStoragePercent(usedBytes: number, maxBytes: number): number {
  if (!Number.isFinite(maxBytes) || maxBytes <= 0) return 0;
  return Math.min(100, Math.max(0, (usedBytes / maxBytes) * 100));
}

export function isImageMimeType(mimeType: string): boolean {
  return mimeType.toLowerCase().startsWith('image/');
}

const VIDEO_FILE_NAME = /\.(mp4|m4v|webm|mov|mkv|ogv|3gp)$/i;

/** Some browsers and systems report videos they do not know as plain binary data. */
export function isVideoMimeType(mimeType: string, fileName = ''): boolean {
  const normalized = mimeType.split(';', 1)[0]?.trim().toLowerCase() ?? '';
  if (normalized.startsWith('video/')) return true;
  return normalized === 'application/octet-stream' && VIDEO_FILE_NAME.test(fileName.trim());
}

/** Files the lightbox can show. */
export function isPreviewableMedia(mimeType: string, fileName = ''): boolean {
  return isImageMimeType(mimeType) || isVideoMimeType(mimeType, fileName);
}

/** `MM:SS`, or `H:MM:SS` from one hour on. Null while the length is unknown. */
export function formatVideoDuration(durationSec: number | null | undefined): string | null {
  if (typeof durationSec !== 'number' || !Number.isFinite(durationSec) || durationSec < 0) {
    return null;
  }
  const total = Math.floor(durationSec + 0.001);
  const hours = Math.floor(total / 3600);
  const minutes = String(Math.floor((total % 3600) / 60)).padStart(2, '0');
  const seconds = String(total % 60).padStart(2, '0');
  return hours > 0 ? `${hours}:${minutes}:${seconds}` : `${minutes}:${seconds}`;
}

const BROWSER_DIRECT_IMAGE_MIMES = new Set([
  'image/png',
  'image/jpeg',
  'image/jpg',
  'image/webp',
  'image/gif',
  'image/avif',
  'image/bmp',
  'image/svg+xml',
  'image/x-icon',
  'image/vnd.microsoft.icon',
]);

export function canBrowserRenderImageDirectly(mimeType: string): boolean {
  const normalized = mimeType.split(';', 1)[0]?.trim().toLowerCase() ?? '';
  return BROWSER_DIRECT_IMAGE_MIMES.has(normalized);
}

export function extractExtensionLabel(fileName: string): string {
  const dotIndex = fileName.lastIndexOf('.');
  if (dotIndex <= 0 || dotIndex === fileName.length - 1) return 'FILE';
  const ext = fileName.slice(dotIndex + 1).trim();
  if (ext.length === 0 || ext.length > 5 || !/^[a-zA-Z0-9]+$/.test(ext)) return 'FILE';
  return ext.toUpperCase();
}

export function formatShortFingerprint(fingerprint: string): string {
  if (fingerprint.length <= 16) return fingerprint;
  return `${fingerprint.slice(0, 8)}...${fingerprint.slice(-8)}`;
}

/** Appends Korean directional particle ('로' / '으로') respecting Hangul final consonant and 'ㄹ' exception. */
export function withRo(name: string): string {
  const s = (name || '기기').trim();
  if (s.length === 0) return '기기로';
  const last = s[s.length - 1]!;
  const code = last.charCodeAt(0);
  if (code >= 0xac00 && code <= 0xd7a3) {
    const jong = (code - 0xac00) % 28;
    return jong === 0 || jong === 8 ? `${s}로` : `${s}으로`;
  }
  if (/[036mnMN]$/.test(s) || /(phone|tab|book|mac)$/i.test(s)) {
    return `${s}으로`;
  }
  return `${s}로`;
}
