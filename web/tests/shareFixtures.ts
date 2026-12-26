import type { ShareAddressDto, ShareDto } from '../src/types/api';

const HOUR = 3_600_000;

export function makeShare(changes: Partial<ShareDto> = {}): ShareDto {
  const { id = 's1' } = changes;
  return {
    id,
    code: `code-${id}`,
    url: `https://files.example.com/share/code-${id}`,
    bundleId: 'b1',
    title: '여행',
    bundleCreatedAt: Date.parse('2026-12-19T07:40:00Z'),
    fileCount: 6,
    totalSize: 3 * 1024 * 1024,
    createdAt: Date.now(),
    expiresAt: Date.now() + 23 * HOUR + 60_000,
    maxDownloads: 5,
    usedDownloads: 1,
    hasPassword: false,
    ...changes,
  };
}

export function makeShareAddress(changes: Partial<ShareAddressDto> = {}): ShareAddressDto {
  const { defaultUrl = 'https://drop.example.com:10000/share', mode = 'default' } = changes;
  const { customUrl = null } = changes;
  return {
    defaultUrl,
    mode,
    customUrl,
    verified: false,
    url: mode === 'custom' ? customUrl : defaultUrl,
    connectTarget: 'http://127.0.0.1:8781',
    ...changes,
  };
}
