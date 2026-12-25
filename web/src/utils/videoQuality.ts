import { useSyncExternalStore } from 'react';
import type { VideoManifestDto, VideoQualityId, VideoQualityOption } from '../types/api';

export type VideoNetwork = 'wifi' | 'cellular';
/** Browsers keep one default per network. The desktop app has a single one. */
export type VideoQualityScope = VideoNetwork | 'desktop';

export const VIDEO_QUALITIES: { id: VideoQualityId; label: string }[] = [
  { id: 'original', label: '원본' },
  { id: '1080p', label: '1080p' },
  { id: '720p', label: '720p' },
  { id: '480p', label: '480p' },
  { id: '360p', label: '360p' },
];

export const VIDEO_RATES: { value: number; label: string }[] = [
  { value: 0.5, label: '0.5x' },
  { value: 0.75, label: '0.75x' },
  { value: 1, label: '1.0x' },
  { value: 1.25, label: '1.25x' },
  { value: 1.5, label: '1.5x' },
  { value: 2, label: '2.0x' },
];

const DEFAULTS: Record<VideoQualityScope, VideoQualityId> = {
  wifi: 'original',
  cellular: '720p',
  desktop: 'original',
};

const storageKey = (scope: VideoQualityScope) => `ariel-drop.video-quality.${scope}`;

export function videoQualityLabel(id: VideoQualityId): string {
  return VIDEO_QUALITIES.find((quality) => quality.id === id)?.label ?? id;
}

const listeners = new Set<() => void>();
/** Used only while the browser refuses to store anything. */
const unsaved = new Map<VideoQualityScope, VideoQualityId>();

export function getDefaultQuality(scope: VideoQualityScope): VideoQualityId {
  let stored: string | null = null;
  try {
    stored = window.localStorage.getItem(storageKey(scope));
  } catch {
    // Storage is blocked.
  }
  const known = VIDEO_QUALITIES.find(({ id }) => id === stored);
  return known?.id ?? unsaved.get(scope) ?? DEFAULTS[scope];
}

export function setDefaultQuality(scope: VideoQualityScope, id: VideoQualityId): void {
  try {
    window.localStorage.setItem(storageKey(scope), id);
    unsaved.delete(scope);
  } catch {
    unsaved.set(scope, id);
  }
  listeners.forEach((listener) => listener());
}

function subscribeDefaults(listener: () => void): () => void {
  listeners.add(listener);
  window.addEventListener('storage', listener);
  return () => {
    listeners.delete(listener);
    window.removeEventListener('storage', listener);
  };
}

export function useDefaultQuality(scope: VideoQualityScope): VideoQualityId {
  return useSyncExternalStore(subscribeDefaults, () => getDefaultQuality(scope));
}

interface NetworkInformation extends EventTarget {
  type?: string;
  saveData?: boolean;
}

function connectionOf(): NetworkInformation | undefined {
  return typeof navigator === 'undefined'
    ? undefined
    : (navigator as Navigator & { connection?: NetworkInformation }).connection;
}

/** Safari and Firefox tell nothing about the network, which then counts as Wi-Fi. */
export function detectVideoNetwork(): VideoNetwork {
  const connection = connectionOf();
  return connection?.type === 'cellular' ? 'cellular' : 'wifi';
}

function subscribeNetwork(listener: () => void): () => void {
  const connection = connectionOf();
  connection?.addEventListener?.('change', listener);
  return () => connection?.removeEventListener?.('change', listener);
}

export function useVideoNetwork(): VideoNetwork {
  return useSyncExternalStore(subscribeNetwork, detectVideoNetwork);
}

const linesOf = (id: VideoQualityId) => (id === 'original' ? Infinity : Number.parseInt(id, 10));

/** Encoded qualities of a video, best first. */
export function hlsQualities(manifest: VideoManifestDto): VideoQualityOption[] {
  return manifest.qualities
    .filter((quality) => quality.id !== 'original' && quality.mode === 'hls')
    .sort((a, b) => linesOf(b.id) - linesOf(a.id));
}

/** The preferred quality, or the closest one below it that this video has. */
export function resolveInitialQuality(
  manifest: VideoManifestDto,
  preferredId: VideoQualityId,
): VideoQualityId {
  if (preferredId === 'original') return 'original';
  const limit = linesOf(preferredId);
  return hlsQualities(manifest).find(({ id }) => linesOf(id) <= limit)?.id ?? 'original';
}

export interface PlaybackTarget {
  /** What to play now. Null when the manifest does not list it. */
  quality: VideoQualityOption | null;
  /** Quality to switch to once the server has it ready. */
  upgradingTo: VideoQualityId | null;
}

/** Starts with a lower quality that is ready while the wanted one is still being encoded. */
export function resolvePlaybackTarget(
  manifest: VideoManifestDto,
  desiredId: VideoQualityId,
): PlaybackTarget {
  const desired = manifest.qualities.find(({ id }) => id === desiredId) ?? null;
  if (desiredId === 'original' || desired?.status === 'ready') {
    return { quality: desired, upgradingTo: null };
  }
  const limit = linesOf(desiredId);
  const lower = hlsQualities(manifest).find(
    ({ id, status }) => status === 'ready' && linesOf(id) < limit,
  );
  return lower
    ? { quality: lower, upgradingTo: desiredId }
    : { quality: desired, upgradingTo: null };
}
