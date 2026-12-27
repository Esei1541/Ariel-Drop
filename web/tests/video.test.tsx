import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as apiClient from '../src/api/client';
import { BundleEditPanel } from '../src/components/BundleEditPanel';
import { DownloadPanel } from '../src/components/DownloadPanel';
import { FileCard } from '../src/components/FileCard';
import { LightboxModal } from '../src/components/LightboxModal';
import { UploadPanel } from '../src/components/UploadPanel';
import { FINE_POINTER_MEDIA_QUERY, MOBILE_MEDIA_QUERY } from '../src/utils/viewport';
import type {
  BundleDto,
  FileDto,
  VideoManifestDto,
  VideoQualityId,
  VideoQualityOption,
  VideoQualityStatus,
} from '../src/types/api';
import { formatVideoDuration, isPreviewableMedia, isVideoMimeType } from '../src/utils/format';
import {
  detectVideoNetwork,
  getDefaultQuality,
  resolveInitialQuality,
  resolvePlaybackTarget,
  setDefaultQuality,
} from '../src/utils/videoQuality';
import { makeStorage } from './storageFixtures';

/** Stands in for hls.js. The tests trigger its events by hand. */
const hls = vi.hoisted(() => {
  const instances: {
    url: string;
    config: Record<string, unknown>;
    destroyed: boolean;
    emit: (event: string, data?: unknown) => void;
  }[] = [];
  class FakeHls {
    static supported = true;
    static isSupported = () => FakeHls.supported;
    static Events = { ERROR: 'error', MANIFEST_PARSED: 'parsed' };
    static ErrorTypes = { MEDIA_ERROR: 'media', NETWORK_ERROR: 'network' };
    private readonly handlers = new Map<string, (event: string, data: unknown) => void>();
    private readonly record;
    constructor(config: Record<string, unknown>) {
      this.record = {
        url: '',
        config,
        destroyed: false,
        emit: (event: string, data: unknown = {}) => this.handlers.get(event)?.(event, data),
      };
      instances.push(this.record);
    }
    on(event: string, handler: (event: string, data: unknown) => void) {
      this.handlers.set(event, handler);
    }
    loadSource(url: string) {
      this.record.url = url;
    }
    attachMedia() {}
    recoverMediaError() {}
    destroy() {
      this.record.destroyed = true;
    }
  }
  return { instances, FakeHls };
});
vi.mock('hls.js', () => ({ default: hls.FakeHls }));

const VIDEO: FileDto = {
  id: 'v1',
  bundleId: 'b1',
  originalName: 'clip.mp4',
  mimeType: 'video/mp4',
  size: 1024,
  sha256: '',
  hasThumbnail: true,
  width: 1920,
  height: 1080,
  sortOrder: 1,
  createdAt: 1,
  downloadUrl: '/api/v1/files/v1/download',
  thumbnailUrl: '/api/v1/files/v1/thumb',
  durationSec: 225,
  videoManifestUrl: '/api/v1/files/v1/video',
  videoStreamUrl: '/api/v1/files/v1/video/stream',
};
const photo = (id: string, sortOrder: number): FileDto => ({
  ...VIDEO,
  id,
  originalName: `${id}.png`,
  mimeType: 'image/png',
  sortOrder,
  downloadUrl: `/api/v1/files/${id}/download`,
  thumbnailUrl: `/api/v1/files/${id}/thumb`,
  previewUrl: `/api/v1/files/${id}/preview`,
  durationSec: null,
  videoManifestUrl: null,
  videoStreamUrl: null,
});
const FILES = [photo('p1', 0), VIDEO, photo('p2', 2)];

const option = (id: VideoQualityId, status: VideoQualityStatus = 'ready'): VideoQualityOption => ({
  id,
  label: id,
  height: null,
  bitrateKbps: null,
  mode: id === 'original' ? 'direct' : 'hls',
  status,
  url: id === 'original' ? VIDEO.videoStreamUrl! : `/api/v1/files/v1/video/${id}/index.m3u8`,
});
const makeManifest = (
  qualities: VideoQualityOption[],
  changes: Partial<VideoManifestDto> = {},
): VideoManifestDto => ({
  fileId: 'v1',
  durationSec: 225,
  width: 1920,
  height: 1080,
  hasAudio: true,
  canStreamOriginal: true,
  transcodingAvailable: true,
  sourceQualityLabel: '1080p',
  qualities,
  ...changes,
});
const ALL_READY = makeManifest([
  option('original'),
  option('1080p'),
  option('720p'),
  option('480p'),
  option('360p'),
]);

const STORAGE = makeStorage({
  usedBytes: 0,
  maxBytes: 1000,
  availableBytes: 1000,
  bundleCount: 1,
  fileCount: 1,
  bookmarkedBytes: 0,
  bookmarkedBundleCount: 0,
});
const BUNDLE: BundleDto = {
  id: 'b1',
  title: '영상 묶음',
  memo: null,
  totalSize: 1024,
  fileCount: 3,
  createdAt: 1,
  uploadedByDeviceId: null,
  bookmarked: false,
  tags: [],
  archiveUrl: '/api/v1/bundles/b1/archive',
  files: FILES,
};

const video = () => screen.getByTestId<HTMLVideoElement>('lightbox-video');
const press = (key: string, init: KeyboardEventInit = {}) =>
  fireEvent.keyDown(document.body, { key, ...init });
const pointer = (target: Element, type: string, x: number, y: number) =>
  fireEvent(target, new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y }));

/** Playing state and position of the media elements, which jsdom does not have. */
const media = new WeakMap<Element, { paused: boolean; time: number }>();
const mediaOf = (element: Element) => {
  const found = media.get(element) ?? { paused: true, time: 0 };
  media.set(element, found);
  return found;
};
const loaded = () => act(async () => void fireEvent.loadedMetadata(video()));
const failWith = (code: number) =>
  act(async () => {
    Object.defineProperty(video(), 'error', { configurable: true, value: { code } });
    fireEvent.error(video());
  });

async function openLightbox(
  manifest: VideoManifestDto | null = ALL_READY,
  props: Partial<Parameters<typeof LightboxModal>[0]> = {},
) {
  const fetchManifest = vi.spyOn(apiClient, 'fetchVideoManifest');
  if (manifest) fetchManifest.mockResolvedValue(manifest);
  else fetchManifest.mockRejectedValue(new Error('offline'));
  const onClose = vi.fn();
  const view = render(
    <LightboxModal files={FILES} initialIndex={1} onClose={onClose} {...props} />,
  );
  await act(async () => {});
  return { ...view, onClose, fetchManifest };
}
/** Waits until the player module arrived and its stream was started. */
const streamStarted = (count: number) =>
  vi.waitFor(() => {
    expect(hls.instances.length).toBe(count);
    expect(hls.instances.at(-1)?.url).not.toBe('');
  });
async function openFull() {
  await act(async () => void fireEvent.click(screen.getByTestId('video-fullscreen-btn')));
  const layer = screen.getByTestId('video-gesture');
  layer.getBoundingClientRect = () => new DOMRect(0, 0, 1000, 500);
  return layer;
}
const tap = (layer: Element, x: number) => {
  pointer(layer, 'pointerdown', x, 200);
  pointer(layer, 'pointerup', x, 200);
};

beforeEach(() => {
  window.localStorage.clear();
  hls.instances.length = 0;
  hls.FakeHls.supported = true;
  const proto = HTMLMediaElement.prototype;
  vi.spyOn(proto, 'load').mockImplementation(() => {});
  vi.spyOn(proto, 'play').mockImplementation(async function play(this: HTMLMediaElement) {
    mediaOf(this).paused = false;
    fireEvent.play(this);
  });
  vi.spyOn(proto, 'pause').mockImplementation(function pause(this: HTMLMediaElement) {
    if (mediaOf(this).paused) return;
    mediaOf(this).paused = true;
    fireEvent.pause(this);
  });
  vi.spyOn(proto, 'paused', 'get').mockImplementation(function paused(this: HTMLMediaElement) {
    return mediaOf(this).paused;
  });
  vi.spyOn(proto, 'currentTime', 'get').mockImplementation(function get(this: HTMLMediaElement) {
    return mediaOf(this).time;
  });
  vi.spyOn(proto, 'currentTime', 'set').mockImplementation(function set(this: HTMLMediaElement, to) {
    mediaOf(this).time = to;
    fireEvent.timeUpdate(this);
  });
});
afterEach(() => {
  // Closes the players while the media calls are still replaced.
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  Reflect.deleteProperty(navigator, 'connection');
  Reflect.deleteProperty(HTMLElement.prototype, 'requestFullscreen');
  Reflect.deleteProperty(document, 'fullscreenElement');
  Reflect.deleteProperty(document, 'exitFullscreen');
});

describe('video helpers', () => {
  it('tells videos by type, and by name when the type says nothing', () => {
    expect(isVideoMimeType('video/quicktime')).toBe(true);
    expect(isVideoMimeType('VIDEO/MP4; codecs=avc1')).toBe(true);
    for (const ext of ['mp4', 'm4v', 'webm', 'MOV', 'mkv', 'ogv', '3gp']) {
      expect(isVideoMimeType('application/octet-stream', `a.${ext}`)).toBe(true);
    }
    expect(isVideoMimeType('application/octet-stream', 'a.zip')).toBe(false);
    expect(isVideoMimeType('application/pdf', 'a.mp4')).toBe(false);
    expect(isPreviewableMedia('image/png')).toBe(true);
    expect(isPreviewableMedia('application/octet-stream', 'a.mkv')).toBe(true);
    expect(isPreviewableMedia('text/plain', 'a.txt')).toBe(false);
  });

  it('writes the length with hours only when there are any', () => {
    expect(formatVideoDuration(225)).toBe('03:45');
    expect(formatVideoDuration(9.9)).toBe('00:09');
    expect(formatVideoDuration(3723)).toBe('1:02:03');
    expect(formatVideoDuration(null)).toBeNull();
    expect(formatVideoDuration(undefined)).toBeNull();
    expect(formatVideoDuration(NaN)).toBeNull();
  });

  it('keeps one default quality per place and ignores unknown stored values', () => {
    expect(['wifi', 'cellular', 'desktop'].map((scope) => getDefaultQuality(scope as 'wifi'))).toEqual(
      ['original', '720p', 'original'],
    );
    setDefaultQuality('cellular', '360p');
    expect(getDefaultQuality('cellular')).toBe('360p');
    expect(getDefaultQuality('wifi')).toBe('original');
    for (const key of Object.keys(window.localStorage)) window.localStorage.setItem(key, '4320p');
    expect(getDefaultQuality('cellular')).toBe('720p');
  });

  it('takes the network for Wi-Fi unless the browser says otherwise', () => {
    const connect = (value: unknown) =>
      Object.defineProperty(navigator, 'connection', { configurable: true, value });
    expect(detectVideoNetwork()).toBe('wifi');
    connect({ type: 'cellular' });
    expect(detectVideoNetwork()).toBe('cellular');
    connect({ type: 'wifi' });
    expect(detectVideoNetwork()).toBe('wifi');
    connect({ saveData: true });
    expect(detectVideoNetwork()).toBe('wifi');
  });

  it('picks the closest quality below the preferred one', () => {
    const small = makeManifest([option('original'), option('360p'), option('480p')]);
    expect(resolveInitialQuality(small, '1080p')).toBe('480p');
    expect(resolveInitialQuality(small, '360p')).toBe('360p');
    expect(resolveInitialQuality(small, 'original')).toBe('original');
    expect(resolveInitialQuality(makeManifest([option('original')]), '720p')).toBe('original');
  });

  it('plays the best lower quality that is ready until the wanted one is', () => {
    const encoding = makeManifest([
      option('original'),
      option('1080p', 'encoding'),
      option('720p', 'pending'),
      option('480p'),
      option('360p'),
    ]);
    expect(resolvePlaybackTarget(encoding, '1080p')).toMatchObject({
      quality: { id: '480p' },
      upgradingTo: '1080p',
    });
    expect(resolvePlaybackTarget(encoding, '480p')).toMatchObject({
      quality: { id: '480p' },
      upgradingTo: null,
    });
    expect(resolvePlaybackTarget(encoding, 'original').quality?.id).toBe('original');
    const nothing = makeManifest([option('original'), option('720p', 'pending')]);
    expect(resolvePlaybackTarget(nothing, '720p')).toMatchObject({
      quality: { id: '720p' },
      upgradingTo: null,
    });
  });
});

describe('video file card', () => {
  const card = (changes: Partial<Parameters<typeof FileCard>[0]> = {}) => (
    <ul>
      <FileCard
        id="v1"
        name="clip.mp4"
        size={10}
        mimeType="video/mp4"
        thumbnailUrl="/thumb"
        durationSec={225}
        onPreview={vi.fn()}
        {...changes}
      />
    </ul>
  );

  it('marks a video picture with a play badge and its length', () => {
    const { rerender } = render(card());
    expect(screen.getByTestId('file-block-v1')).toHaveClass('photo', 'video');
    expect(screen.getByTestId('video-badge-v1')).toHaveClass('video-play-badge');
    expect(screen.getByTestId('video-duration-v1')).toHaveTextContent('03:45');
    rerender(card({ durationSec: null }));
    expect(screen.queryByTestId('video-duration-v1')).toBeNull();
    rerender(card({ name: 'a.png', mimeType: 'image/png' }));
    expect(screen.getByTestId('file-block-v1')).not.toHaveClass('video');
    expect(screen.queryByTestId('video-badge-v1')).toBeNull();
  });

  it('falls back to a file card that still opens the preview', () => {
    const onPreview = vi.fn();
    render(card({ onPreview }));
    fireEvent.error(screen.getByAltText('clip.mp4'));
    expect(screen.getByTestId('file-block-v1')).toHaveClass('doc');
    fireEvent.click(screen.getByRole('button', { name: 'clip.mp4 미리보기' }));
    expect(onPreview).toHaveBeenCalledTimes(1);
  });

  it('opens pictures and videos in one lightbox and keeps both pictures while picking', async () => {
    vi.spyOn(apiClient, 'fetchVideoManifest').mockResolvedValue(ALL_READY);
    render(
      <DownloadPanel
        bundles={[BUNDLE]}
        totalBundles={1}
        loading={false}
        loadingMore={false}
        errorMessage={null}
        onBackHome={vi.fn()}
        onTriggerDialogue={vi.fn()}
        onTapAmbient={vi.fn()}
        onAnnounceStatus={vi.fn()}
        onRefresh={vi.fn().mockResolvedValue(undefined)}
        onLoadMore={vi.fn().mockResolvedValue(undefined)}
        onBundlesDeleted={vi.fn()}
      />,
    );
    await act(async () => void fireEvent.click(screen.getByTestId('file-preview-btn-v1')));
    expect(screen.getByTestId('lightbox-counter')).toHaveTextContent('2 / 3');
    expect(video()).toHaveAttribute('src', VIDEO.videoStreamUrl);
    fireEvent.click(screen.getByTestId('lightbox-close-btn'));

    fireEvent.click(screen.getByTestId('bulk-delete-mode-btn'));
    expect(screen.getByTestId('file-block-p1')).toHaveClass('photo');
    expect(screen.getByTestId('file-block-v1')).toHaveClass('photo', 'video');
    expect(screen.queryByTestId('file-preview-btn-v1')).toBeNull();
  });
});

describe('turning a phone', () => {
  it('keeps the video of the download screen open and playing in full screen', async () => {
    let isMobile = true;
    const listeners = new Set<() => void>();
    vi.stubGlobal('matchMedia', (query: string) => ({
      get matches() {
        return query === MOBILE_MEDIA_QUERY && isMobile;
      },
      addEventListener: (_event: string, listener: () => void) => listeners.add(listener),
      removeEventListener: (_event: string, listener: () => void) => listeners.delete(listener),
    }));
    vi.spyOn(apiClient, 'fetchVideoManifest').mockResolvedValue(ALL_READY);
    render(
      <DownloadPanel
        bundles={[BUNDLE]}
        totalBundles={1}
        loading={false}
        loadingMore={false}
        errorMessage={null}
        onBackHome={vi.fn()}
        onTriggerDialogue={vi.fn()}
        onTapAmbient={vi.fn()}
        onAnnounceStatus={vi.fn()}
        onRefresh={vi.fn().mockResolvedValue(undefined)}
        onLoadMore={vi.fn().mockResolvedValue(undefined)}
        onBundlesDeleted={vi.fn()}
      />,
    );
    await act(async () => void fireEvent.click(screen.getByTestId('file-preview-btn-v1')));
    await loaded();
    const element = video();
    fireEvent.click(screen.getByTestId('video-big-play-btn'));
    await openFull();
    act(() => {
      isMobile = false;
      [...listeners].forEach((listener) => listener());
    });
    expect(video()).toBe(element);
    expect(element.paused).toBe(false);
    expect(screen.getByTestId('video-fullscreen')).toBeInTheDocument();
    vi.unstubAllGlobals();
  });
});

describe('a video taller than wide', () => {
  const TALL = { ...VIDEO, width: 1080, height: 1920 };
  const lock = vi.fn(async () => {});

  /** `shown` is what the media queries of the page find. */
  const stubPhone = (shown: string[]) => {
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: shown.includes(query),
      addEventListener: () => {},
      removeEventListener: () => {},
    }));
    vi.stubGlobal('screen', { orientation: { lock, unlock: () => {} } });
    Object.defineProperty(HTMLElement.prototype, 'requestFullscreen', {
      configurable: true,
      value: vi.fn(async () => {}),
    });
  };
  beforeEach(() => lock.mockClear());
  afterEach(() => vi.unstubAllGlobals());

  it('gets a stage of its own shape and an upright full screen on a phone', async () => {
    stubPhone([MOBILE_MEDIA_QUERY, '(orientation: portrait)']);
    await openLightbox(ALL_READY, { files: [TALL], initialIndex: 0 });
    const player = screen.getByTestId('video-player');
    expect(player).toHaveClass('tall');
    expect(player.style.getPropertyValue('--ratio')).toBe('0.5625');
    await openFull();
    expect(player).not.toHaveClass('tall');
    expect(lock.mock.calls).toEqual([['portrait']]);
    fireEvent.click(screen.getByTestId('video-rotate-btn'));
    expect(lock).toHaveBeenLastCalledWith('landscape');
  });

  it('keeps wide videos as they are', async () => {
    stubPhone([MOBILE_MEDIA_QUERY]);
    await openLightbox();
    expect(screen.getByTestId('video-player')).not.toHaveClass('tall');
    await openFull();
    expect(lock.mock.calls).toEqual([['landscape']]);
  });

  it('changes nothing on a PC', async () => {
    stubPhone([]);
    await openLightbox(ALL_READY, { files: [TALL], initialIndex: 0 });
    expect(screen.getByTestId('video-player')).not.toHaveClass('tall');
    await openFull();
    expect(lock).not.toHaveBeenCalled();
  });

  it('is recognized by its picture before it is sent', async () => {
    stubPhone([MOBILE_MEDIA_QUERY]);
    await openLightbox(null, { files: [{ ...VIDEO, width: null, height: null }], initialIndex: 0 });
    expect(screen.getByTestId('video-player')).not.toHaveClass('tall');
    Object.defineProperty(video(), 'videoWidth', { configurable: true, value: 720 });
    Object.defineProperty(video(), 'videoHeight', { configurable: true, value: 1280 });
    await loaded();
    expect(screen.getByTestId('video-player')).toHaveClass('tall');
  });

  it('turns the full screen upright when its size only arrives there', async () => {
    stubPhone([MOBILE_MEDIA_QUERY]);
    await openLightbox(null, { files: [{ ...VIDEO, width: null, height: null }], initialIndex: 0 });
    await openFull();
    expect(lock.mock.calls).toEqual([['landscape']]);
    Object.defineProperty(video(), 'videoWidth', { configurable: true, value: 720 });
    Object.defineProperty(video(), 'videoHeight', { configurable: true, value: 1280 });
    await loaded();
    expect(lock.mock.calls).toEqual([['landscape'], ['portrait']]);
  });
});

describe('videos picked on this device', () => {
  it('play from their own address, which never lands in a picture', async () => {
    const create = vi.fn(() => 'blob:clip');
    const revoke = vi.fn();
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: create, revokeObjectURL: revoke }));
    const fetchManifest = vi.spyOn(apiClient, 'fetchVideoManifest');
    render(
      <UploadPanel
        storages={[]}
        storage={STORAGE}
        onBackHome={vi.fn()}
        onTriggerDialogue={vi.fn()}
        onTapAmbient={vi.fn()}
        onAnnounceStatus={vi.fn()}
        onUploadComplete={vi.fn()}
      />,
    );
    // Chrome gives no type for this one.
    const file = new File(['x'], 'trip.mkv', { type: '' });
    fireEvent.change(screen.getByTestId('upload-file-input'), { target: { files: [file] } });
    expect(screen.queryByAltText('trip.mkv')).toBeNull();
    await act(async () =>
      void fireEvent.click(screen.getByRole('button', { name: 'trip.mkv 미리보기' })),
    );
    expect(video()).toHaveAttribute('src', 'blob:clip');
    expect(video()).not.toHaveAttribute('poster');
    expect(fetchManifest).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId('upload-lightbox-remove-btn'));
    expect(screen.queryByTestId('lightbox-modal')).toBeNull();
    expect(revoke).toHaveBeenCalledWith('blob:clip');
    vi.unstubAllGlobals();
  });

  it('asks for the manifest by the address of the file on the edit screen', async () => {
    const fetchManifest = vi.spyOn(apiClient, 'fetchVideoManifest').mockResolvedValue(ALL_READY);
    render(
      <BundleEditPanel
        bundle={BUNDLE}
        storages={[]}
        storage={STORAGE}
        onBackHome={vi.fn()}
        onCancel={vi.fn()}
        onTriggerDialogue={vi.fn()}
        onTapAmbient={vi.fn()}
        onSaveComplete={vi.fn()}
      />,
    );
    await act(async () =>
      void fireEvent.click(screen.getByTestId('edit-existing-file-preview-btn-v1')),
    );
    expect(fetchManifest.mock.calls[0]?.[0]).toBe(VIDEO.videoManifestUrl);
    expect(video()).toHaveAttribute('src', VIDEO.videoStreamUrl);
    fireEvent.click(screen.getByTestId('edit-lightbox-mark-delete-btn'));
    expect(screen.getByTestId('lightbox-removed-badge')).toBeInTheDocument();
  });
});

describe('video in the lightbox', () => {
  it('fetches no neighbouring video ahead', async () => {
    const fetched: string[] = [];
    class FakeImage {
      decoding = '';
      set src(url: string) {
        fetched.push(url);
      }
    }
    vi.stubGlobal('Image', FakeImage);
    render(<LightboxModal files={FILES} initialIndex={0} onClose={vi.fn()} />);
    expect(fetched).toEqual([]);
    await act(async () => void fireEvent.click(screen.getByTestId('lightbox-next-btn')));
    expect(fetched).toEqual(['/api/v1/files/p1/preview', '/api/v1/files/p2/preview']);
    vi.unstubAllGlobals();
  });

  it('plays, seeks, mutes and stops when another file is opened', async () => {
    await openLightbox();
    await loaded();
    expect(screen.getByTestId('video-time')).toHaveTextContent('00:00 / 03:45');
    fireEvent.click(screen.getByTestId('video-big-play-btn'));
    expect(video().paused).toBe(false);
    expect(screen.queryByTestId('video-big-play-btn')).toBeNull();
    expect(screen.getByTestId('video-play-btn')).toHaveAttribute('aria-label', '일시정지');
    fireEvent.click(screen.getByTestId('video-frame'));
    expect(video().paused).toBe(true);

    const track = screen.getByTestId('video-track');
    track.getBoundingClientRect = () => new DOMRect(0, 0, 225, 20);
    pointer(track, 'pointerdown', 45, 5);
    pointer(track, 'pointermove', 90, 5);
    expect(screen.getByTestId('video-time')).toHaveTextContent('01:30 / 03:45');
    expect(video().currentTime).toBe(0);
    pointer(track, 'pointerup', 90, 5);
    expect(video().currentTime).toBe(90);
    // The drag belongs to the bar and turns no slide.
    expect(screen.getByTestId('lightbox-counter')).toHaveTextContent('2 / 3');

    fireEvent.click(screen.getByTestId('video-mute-btn'));
    expect(video().muted).toBe(true);
    fireEvent.click(screen.getByTestId('video-play-btn'));
    const element = video();
    fireEvent.keyDown(document.body, { key: 'ArrowRight' });
    expect(screen.getByTestId('lightbox-filename')).toHaveTextContent('p2.png');
    expect(mediaOf(element).paused).toBe(true);
    expect(element).not.toHaveAttribute('src');
  });

  it('turns the slide with a finger on the picture but not with a mouse on it', async () => {
    await openLightbox();
    const swipe = (init: Record<string, unknown>) => {
      const at = (type: string, x: number) => {
        const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x });
        Object.assign(event, init);
        fireEvent(screen.getByTestId('video-frame'), event);
      };
      at('pointerdown', 300);
      at('pointermove', 100);
      at('pointerup', 100);
    };
    swipe({ pointerType: 'mouse', pointerId: 1 });
    expect(screen.getByTestId('lightbox-counter')).toHaveTextContent('2 / 3');
    swipe({ pointerType: 'touch', pointerId: 2 });
    expect(screen.getByTestId('lightbox-counter')).toHaveTextContent('3 / 3');
  });

  it('streams the picked quality from the same place and lets go of it on closing', async () => {
    const { unmount } = await openLightbox();
    await loaded();
    fireEvent.click(screen.getByTestId('video-big-play-btn'));
    video().currentTime = 84;
    fireEvent.click(screen.getByTestId('video-quality-btn'));
    expect(screen.getByTestId('video-quality-original')).toHaveTextContent('원본 (1080p)');
    expect(screen.getByTestId('video-quality-original')).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(screen.getByTestId('video-quality-480p'));
    expect(screen.queryByTestId('video-menus')).toBeNull();
    expect(screen.getByTestId('video-quality-btn')).toHaveTextContent('480p');

    await streamStarted(1);
    expect(hls.instances[0]).toMatchObject({
      url: '/api/v1/files/v1/video/480p/index.m3u8',
      config: { enableWorker: true, startPosition: 84 },
    });
    mediaOf(video()).time = 0;
    act(() => hls.instances[0]!.emit('parsed'));
    await loaded();
    expect(video().currentTime).toBe(84);
    expect(video().paused).toBe(false);
    unmount();
    expect(hls.instances[0]!.destroyed).toBe(true);
  });

  it('uses the player of the browser for HLS when hls.js cannot run', async () => {
    hls.FakeHls.supported = false;
    vi.spyOn(HTMLMediaElement.prototype, 'canPlayType').mockReturnValue('maybe');
    setDefaultQuality('wifi', '720p');
    await openLightbox();
    await vi.waitFor(() =>
      expect(video()).toHaveAttribute('src', '/api/v1/files/v1/video/720p/index.m3u8'),
    );
  });

  it('starts low, polls, and moves up at the same moment and speed', async () => {
    setDefaultQuality('wifi', '1080p');
    const low = makeManifest([
      option('original'),
      option('1080p', 'encoding'),
      option('720p', 'pending'),
      option('480p'),
    ]);
    const { fetchManifest } = await openLightbox(low);
    expect(fetchManifest).toHaveBeenCalledTimes(1);
    expect(fetchManifest.mock.calls[0]?.[1]).toBe('1080p');
    await streamStarted(1);
    expect(hls.instances[0]!.url).toContain('/480p/');
    expect(screen.getByRole('status', { name: '준비 중' })).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('video-big-play-btn'));
    act(() => hls.instances[0]!.emit('parsed'));
    await loaded();
    await openFull();
    fireEvent.click(screen.getByTestId('video-rate-btn'));
    fireEvent.click(screen.getByTestId('video-rate-1.5'));
    video().currentTime = 42;

    fetchManifest.mockResolvedValue(ALL_READY);
    await vi.waitFor(() => expect(fetchManifest).toHaveBeenCalledTimes(2), { timeout: 4000 });
    expect(fetchManifest.mock.calls[1]?.[1]).toBe('1080p');
    await streamStarted(2);
    expect(hls.instances[0]!.destroyed).toBe(true);
    expect(hls.instances[1]).toMatchObject({
      url: '/api/v1/files/v1/video/1080p/index.m3u8',
      config: { startPosition: 42 },
    });
    act(() => hls.instances[1]!.emit('parsed'));
    await loaded();
    expect(video().paused).toBe(false);
    expect(video().playbackRate).toBe(1.5);
    expect(screen.queryByRole('status', { name: '준비 중' })).toBeNull();
  }, 10_000);

  it('falls back to the best stream when the browser cannot decode the original', async () => {
    await openLightbox();
    fireEvent.click(screen.getByTestId('video-big-play-btn'));
    await failWith(4);
    await streamStarted(1);
    expect(hls.instances[0]!.url).toContain('/1080p/');
    expect(screen.getByTestId('video-play-btn')).toHaveAttribute('aria-label', '일시정지');

    // Nothing is left once the stream fails too, and it does not go round in circles.
    await act(async () => hls.instances[0]!.emit('error', { fatal: true, type: 'network' }));
    expect(screen.getByRole('status')).toHaveTextContent('재생할 수 없는 동영상입니다.');
    expect(hls.instances).toHaveLength(1);
  });

  it('skips an original that no browser plays, and waits for a stream that is not there yet', async () => {
    const waiting = makeManifest([option('original'), option('720p', 'pending')], {
      canStreamOriginal: false,
    });
    const { fetchManifest } = await openLightbox(waiting);
    await streamStarted(1);
    await act(async () => hls.instances[0]!.emit('error', { fatal: true, type: 'network' }));
    expect(screen.queryByText('재생할 수 없는 동영상입니다.')).toBeNull();
    fetchManifest.mockResolvedValue(
      makeManifest([option('original'), option('720p')], { canStreamOriginal: false }),
    );
    await vi.waitFor(() => expect(hls.instances).toHaveLength(2), { timeout: 4000 });
  }, 10_000);

  it('plays the original from its own address when the manifest does not come', async () => {
    await openLightbox(null);
    expect(video()).toHaveAttribute('src', VIDEO.videoStreamUrl);
    await failWith(3);
    expect(screen.getByRole('status')).toHaveTextContent('재생할 수 없는 동영상입니다.');
  });

  it('starts on mobile data with its own default, which the menu changes', async () => {
    Object.defineProperty(navigator, 'connection', {
      configurable: true,
      value: Object.assign(new EventTarget(), { type: 'cellular' }),
    });
    await openLightbox();
    await streamStarted(1);
    expect(hls.instances[0]!.url).toContain('/720p/');
    fireEvent.click(screen.getByTestId('video-quality-btn'));
    expect(screen.getByRole('group', { name: 'Wi-Fi / 유선 기본' })).toBeInTheDocument();
    expect(screen.getByRole('group', { name: '셀룰러 기본' })).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('video-default-cellular-360p'));
    expect(getDefaultQuality('cellular')).toBe('360p');
    await streamStarted(2);
    expect(hls.instances[1]!.url).toContain('/360p/');
  });
});

describe('video in full screen', () => {
  it('covers the page without the browser call, and Escape closes only that', async () => {
    const { onClose } = await openLightbox();
    await loaded();
    const element = video();
    press('f');
    expect(screen.getByTestId('video-player')).toHaveClass('vid-player');
    expect(video()).toBe(element);
    press('ArrowRight');
    press('ArrowRight');
    press('ArrowLeft');
    expect(video().currentTime).toBe(10);
    expect(screen.getByTestId('lightbox-counter')).toHaveTextContent('2 / 3');
    press('Escape');
    expect(screen.getByTestId('video-player')).toHaveClass('video-inline-stage');
    expect(onClose).not.toHaveBeenCalled();
    await new Promise((resolve) => setTimeout(resolve, 320));
    press('Escape');
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('asks the browser first and follows it when it leaves full screen', async () => {
    let current: Element | null = null;
    Object.defineProperty(document, 'fullscreenElement', { configurable: true, get: () => current });
    Object.defineProperty(HTMLElement.prototype, 'requestFullscreen', {
      configurable: true,
      value: vi.fn(async function request(this: Element) {
        current = this;
      }),
    });
    const exit = vi.fn(async () => {
      current = null;
    });
    Object.defineProperty(document, 'exitFullscreen', { configurable: true, value: exit });
    await openLightbox();
    await openFull();
    expect(current).toBe(screen.getByTestId('video-player'));
    current = null;
    act(() => void document.dispatchEvent(new Event('fullscreenchange')));
    expect(screen.queryByTestId('video-fullscreen')).toBeNull();
    expect(exit).not.toHaveBeenCalled();
    await openFull();
    fireEvent.click(screen.getByTestId('video-exit-fullscreen-btn'));
    expect(exit).toHaveBeenCalledTimes(1);
  });

  it('knows the shortcuts, also while the keyboard types Korean', async () => {
    await openLightbox();
    await loaded();
    await openFull();
    press('ㅏ', { code: 'KeyK' });
    expect(video().paused).toBe(false);
    press(' ');
    expect(video().paused).toBe(true);
    press('l');
    press('l');
    press('j');
    expect(video().currentTime).toBe(10);
    press('ArrowDown');
    expect(video().volume).toBeCloseTo(0.9);
    expect(screen.getByTestId('video-volume-level')).toHaveTextContent('90%');
    press('m');
    expect(video().muted).toBe(true);
    press('ArrowUp');
    expect(video().muted).toBe(false);
    press('f', { ctrlKey: true });
    expect(screen.getByTestId('video-fullscreen')).toBeInTheDocument();
    press('f');
    expect(screen.queryByTestId('video-fullscreen')).toBeNull();
  });

  it('shows where a sideways drag leads and goes there on letting go', async () => {
    await openLightbox();
    await loaded();
    video().currentTime = 84;
    const layer = await openFull();
    pointer(layer, 'pointerdown', 500, 200);
    pointer(layer, 'pointermove', 508, 200);
    expect(screen.queryByTestId('video-seek-card')).toBeNull();
    pointer(layer, 'pointermove', 625, 205);
    expect(screen.getByTestId('video-seek-card')).toHaveTextContent('+15초01:39 / 03:45');
    expect(video().currentTime).toBe(84);
    pointer(layer, 'pointerup', 625, 205);
    expect(video().currentTime).toBe(99);
    expect(screen.queryByTestId('video-seek-card')).toBeNull();

    pointer(layer, 'pointerdown', 500, 200);
    pointer(layer, 'pointermove', 100, 200);
    pointer(layer, 'pointercancel', 100, 200);
    expect(video().currentTime).toBe(99);
  });

  it('changes the volume with an upright drag on either half', async () => {
    await openLightbox();
    const layer = await openFull();
    for (const [x, volume] of [
      [200, 0.76],
      [800, 0.52],
    ] as const) {
      pointer(layer, 'pointerdown', x, 100);
      pointer(layer, 'pointermove', x, 200);
      expect(video().volume).toBeCloseTo(volume);
      pointer(layer, 'pointerup', x, 200);
    }
    expect(screen.getByTestId('video-volume-level')).toHaveTextContent('52%');
  });

  it('tells single, double and repeated taps apart', async () => {
    await openLightbox();
    await loaded();
    const layer = await openFull();
    vi.useFakeTimers();
    const hud = () => !screen.getByTestId('video-fullscreen').classList.contains('hud-off');

    tap(layer, 900);
    tap(layer, 900);
    expect(video().currentTime).toBe(10);
    tap(layer, 900);
    expect(video().currentTime).toBe(20);
    expect(screen.getByTestId('video-ripple-right')).toHaveTextContent('+20초');
    act(() => void vi.advanceTimersByTime(1000));
    expect(screen.queryByTestId('video-ripple-right')).toBeNull();
    expect(hud()).toBe(true);
    tap(layer, 100);
    tap(layer, 100);
    expect(video().currentTime).toBe(10);
    expect(screen.getByTestId('video-ripple-left')).toHaveTextContent('-10초');
    act(() => void vi.advanceTimersByTime(1000));

    tap(layer, 100);
    act(() => void vi.advanceTimersByTime(400));
    expect(hud()).toBe(false);
    tap(layer, 500);
    expect(hud()).toBe(true);
    act(() => void vi.advanceTimersByTime(400));

    tap(layer, 500);
    tap(layer, 500);
    expect(video().paused).toBe(false);
    expect(hud()).toBe(true);
    act(() => void vi.advanceTimersByTime(3100));
    expect(hud()).toBe(false);
  });

  it('keeps the skip handle in place while taps go on, and slides a new one in after a turn', async () => {
    await openLightbox();
    await loaded();
    video().currentTime = 100;
    const layer = await openFull();
    vi.useFakeTimers();

    tap(layer, 100);
    expect(screen.queryByTestId('video-ripple-left')).toBeNull();
    tap(layer, 100);
    const left = screen.getByTestId('video-ripple-left');
    const firstText = left.querySelector('span');
    expect(left).toHaveClass('vid-ripple', 'left');
    expect(left).not.toHaveClass('is-repeat');
    expect(left).toHaveTextContent('-10초');

    tap(layer, 100);
    expect(screen.getByTestId('video-ripple-left')).toBe(left);
    expect(left).toHaveClass('is-repeat');
    expect(left).toHaveTextContent('-20초');
    // Only a new element plays the bounce of the number again.
    const secondText = left.querySelector('span');
    expect(secondText).not.toBe(firstText);
    tap(layer, 100);
    expect(screen.getByTestId('video-ripple-left')).toBe(left);
    expect(left).toHaveClass('is-repeat');
    expect(left).toHaveTextContent('-30초');
    expect(left.querySelector('span')).not.toBe(secondText);
    expect(video().currentTime).toBe(70);

    tap(layer, 900);
    tap(layer, 900);
    expect(screen.queryByTestId('video-ripple-left')).toBeNull();
    const right = screen.getByTestId('video-ripple-right');
    expect(right).toHaveClass('vid-ripple', 'right');
    expect(right).not.toHaveClass('is-repeat');
    expect(right).toHaveTextContent('+10초');
    tap(layer, 900);
    expect(screen.getByTestId('video-ripple-right')).toBe(right);
    expect(right).toHaveClass('is-repeat');
    expect(right).toHaveTextContent('+20초');

    act(() => void vi.advanceTimersByTime(1000));
    expect(screen.queryByTestId('video-ripple-right')).toBeNull();
    tap(layer, 900);
    tap(layer, 900);
    expect(screen.getByTestId('video-ripple-right')).not.toHaveClass('is-repeat');
    expect(screen.getByTestId('video-ripple-right')).toHaveTextContent('+10초');
  });

  it('leaves only the unlock button while locked, and changes speed and fit', async () => {
    const { onClose } = await openLightbox();
    await loaded();
    const layer = await openFull();
    fireEvent.click(screen.getByTestId('video-rate-btn'));
    fireEvent.click(screen.getByTestId('video-rate-2'));
    expect(video().playbackRate).toBe(2);
    expect(screen.getByTestId('video-rate-btn')).toHaveTextContent('2.0x');
    expect(screen.getByTestId('video-fit-btn')).toHaveTextContent('맞춤');
    fireEvent.click(screen.getByTestId('video-fit-btn'));
    expect(screen.getByTestId('video-fit-btn')).toHaveTextContent('채우기');
    expect(screen.getByTestId('video-player')).toHaveClass('is-cover');

    fireEvent.click(screen.getByTestId('video-lock-btn'));
    expect(screen.getByTestId('video-fullscreen').querySelectorAll('button')).toHaveLength(1);
    pointer(layer, 'pointerdown', 500, 200);
    pointer(layer, 'pointermove', 900, 200);
    pointer(layer, 'pointerup', 900, 200);
    press('ArrowRight');
    press('Escape');
    expect(video().currentTime).toBe(0);
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId('video-unlock-btn'));
    expect(screen.getByTestId('video-lock-btn')).toBeInTheDocument();
  });

  it('keeps PC volume slider on wide portrait fine-pointer screens and hides it on narrow windows', async () => {
    const stubQueries = (active: string[]) =>
      vi.stubGlobal('matchMedia', (query: string) => ({
        matches: active.includes(query),
        media: query,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      }));

    stubQueries([MOBILE_MEDIA_QUERY, FINE_POINTER_MEDIA_QUERY]);
    const wide = await openLightbox();
    expect(screen.getByTestId('video-player')).toHaveClass('wide');
    expect(screen.getByTestId('video-volume')).toBeInTheDocument();
    wide.unmount();

    stubQueries([MOBILE_MEDIA_QUERY, FINE_POINTER_MEDIA_QUERY, '(max-width: 599px)']);
    await openLightbox();
    expect(screen.getByTestId('video-player')).toHaveClass('mobile');
    expect(screen.queryByTestId('video-volume')).toBeNull();
  });
});
