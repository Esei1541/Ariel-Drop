import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DraftFileList } from '../src/components/DraftFileList';
import { useDraftFiles } from '../src/hooks/useDraftFiles';

/** Stands in for the desktop app around the page. It has to exist before the page code loads. */
const app = vi.hoisted(() => {
  const requests: { method: string; path: string }[] = [];
  const answer: { manifest: unknown } = { manifest: null };
  Object.assign(globalThis.window, {
    __TAURI_INTERNALS__: {
      transformCallback: () => 1,
      convertFileSrc: (path: string) => `ariel://localhost/${encodeURIComponent(path)}`,
      invoke: async (command: string, args: { method: string; path: string }) => {
        if (command !== 'request') return null;
        requests.push(args);
        return answer.manifest;
      },
    },
  });
  return { requests, answer };
});
const hls = vi.hoisted(() => ({ created: [] as { url: string; config: Record<string, unknown> }[] }));
vi.mock('hls.js', () => ({
  default: class {
    static isSupported = () => true;
    static Events = { ERROR: 'error', MANIFEST_PARSED: 'parsed' };
    static ErrorTypes = { MEDIA_ERROR: 'media' };
    private readonly record;
    constructor(config: Record<string, unknown>) {
      this.record = { url: '', config };
      hls.created.push(this.record);
    }
    on() {}
    loadSource(url: string) {
      this.record.url = url;
    }
    attachMedia() {}
    destroy() {}
  },
}));

import { LightboxModal } from '../src/components/LightboxModal';
import { VideoSettingsContext } from '../src/components/VideoControls';
import {
  imageSrc,
  localImageSrc,
  localVideoSrc,
  mediaProxyBase,
  mediaSrc,
  playlistMediaSrc,
  playlistSrc,
  type DesktopState,
} from '../src/desktop/bridge';
import { ReceivePanel } from '../src/desktop/ReceivePanel';
import { SettingsPanel } from '../src/desktop/SettingsPanel';
import type { FileDto } from '../src/types/api';
import { getDefaultQuality, setDefaultQuality } from '../src/utils/videoQuality';

const VIDEO = {
  id: 'v1',
  bundleId: 'b1',
  originalName: 'clip.mp4',
  mimeType: 'video/mp4',
  size: 3,
  sha256: '',
  hasThumbnail: true,
  width: 1920,
  height: 1080,
  sortOrder: 0,
  createdAt: 1,
  downloadUrl: '/api/v1/direct-transfers/t1/files/v1/download',
  thumbnailUrl: '/api/v1/direct-transfers/t1/files/v1/thumb',
  durationSec: 61,
  videoManifestUrl: '/api/v1/direct-transfers/t1/files/v1/video',
  videoStreamUrl: '/api/v1/direct-transfers/t1/files/v1/video/stream',
} satisfies FileDto;
const PLAYLIST = '/api/v1/direct-transfers/t1/files/v1/video/720p/index.m3u8';

const STATE: DesktopState = {
  appVersion: '1.0.0',
  serverUrl: 'https://drop.example.com',
  status: 'APPROVED',
  online: true,
  deviceName: 'Mac',
  osName: 'macOS',
  fingerprint: null,
  autoReceive: false,
  syncingAutoReceive: false,
  saveFolder: 'Downloads',
  settingsError: null,
  launchAtStartup: false,
  pending: [
    {
      id: 't1',
      senderDeviceId: null,
      senderName: '폰',
      targetDeviceId: 'me',
      targetDeviceName: null,
      status: 'PENDING',
      totalSize: 3,
      fileCount: 1,
      createdAt: 1,
      expiresAt: 2,
      files: [{ ...VIDEO, transferId: 't1' }],
    },
  ],
  pendingKnown: true,
  receiving: null,
  update: { phase: 'idle', release: null, moved: 0, total: 0, error: null },
  downloads: [],
};

beforeEach(() => {
  window.localStorage.clear();
  app.requests.length = 0;
  hls.created.length = 0;
  app.answer.manifest = {
    fileId: 'v1',
    durationSec: 61,
    width: 1920,
    height: 1080,
    hasAudio: true,
    canStreamOriginal: true,
    transcodingAvailable: true,
    sourceQualityLabel: '1080p',
    qualities: [
      { id: 'original', label: '', height: 1080, bitrateKbps: null, mode: 'direct', status: 'ready', url: VIDEO.videoStreamUrl },
      { id: '720p', label: '', height: 720, bitrateKbps: null, mode: 'hls', status: 'ready', url: PLAYLIST },
    ],
  };
  vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {});
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
});
afterEach(() => {
  // Closes the players while the media calls are still replaced.
  cleanup();
  vi.restoreAllMocks();
  delete window.__ARIEL_MEDIA_BASE__;
});

describe('video in the desktop app', () => {
  it('plays a received video through the app, asking it for the manifest', async () => {
    render(
      <ReceivePanel state={STATE} transferId="t1" onBackHome={vi.fn()} onAnswered={vi.fn()} />,
    );
    expect(screen.getByTestId('video-duration-v1')).toHaveTextContent('01:01');
    await act(async () => void fireEvent.click(screen.getByTestId('file-preview-btn-v1')));
    expect(app.requests).toEqual([{ method: 'GET', path: VIDEO.videoManifestUrl }]);
    expect(screen.getByTestId('lightbox-video')).toHaveAttribute(
      'src',
      `ariel://localhost/${encodeURIComponent(VIDEO.videoStreamUrl.slice(1))}`,
    );
  });

  it('loads a stream so that its segments resolve and still go through the app', async () => {
    setDefaultQuality('desktop', '720p');
    render(<LightboxModal files={[VIDEO]} initialIndex={0} onClose={vi.fn()} readOnly />);
    await vi.waitFor(() => expect(hls.created[0]?.url).toBe(`ariel://localhost${PLAYLIST}`));
    expect(app.requests[0]?.path).toBe(`${VIDEO.videoManifestUrl}?prefer=720p`);

    const segment = new URL('seg0.ts?v=1', hls.created[0]!.url).href;
    const xhr = { open: vi.fn() } as unknown as XMLHttpRequest;
    (hls.created[0]!.config.xhrSetup as (xhr: XMLHttpRequest, url: string) => void)(xhr, segment);
    expect(xhr.open).toHaveBeenCalledWith(
      'GET',
      `ariel://localhost/${encodeURIComponent(`${PLAYLIST.slice(1).replace('index.m3u8', 'seg0.ts')}?v=1`)}`,
      true,
    );
    expect(xhr.responseURL).toBe(segment);
  });

  it('shows its single default in the menu and leads to the settings', async () => {
    const openSettings = vi.fn();
    render(
      <VideoSettingsContext value={openSettings}>
        <LightboxModal files={[VIDEO]} initialIndex={0} onClose={vi.fn()} readOnly />
      </VideoSettingsContext>,
    );
    await act(async () => {});
    fireEvent.click(screen.getByTestId('video-quality-btn'));
    expect(screen.getByTestId('video-default-desktop')).toHaveTextContent('기본 스트리밍 화질원본');
    expect(screen.queryByText('셀룰러 기본')).toBeNull();
    fireEvent.click(screen.getByTestId('video-settings-btn'));
    expect(openSettings).toHaveBeenCalledTimes(1);
  });

  it('changes the default between the two other settings cards', () => {
    render(
      <SettingsPanel
        state={STATE}
        onBackHome={vi.fn()}
        storages={null}
        failed={false}
        onChanged={vi.fn()}
      />,
    );
    const card = screen.getByTestId('desk-video-card');
    expect(card.previousElementSibling).toHaveTextContent('DIRECT TRANSFER');
    expect(card.nextElementSibling).toHaveTextContent('시스템 시작 시 실행');
    expect(card).toHaveTextContent('VIDEO STREAMING기본 스트리밍 화질원본1080p720p480p360p');
    expect(screen.getByTestId('desk-quality-original')).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(screen.getByTestId('desk-quality-480p'));
    expect(screen.getByTestId('desk-quality-480p')).toHaveClass('active');
    expect(getDefaultQuality('desktop')).toBe('480p');
  });

  it('sets crossOrigin anonymous when probing a desktop local video for thumbnail and duration', async () => {
    const createdVideos: HTMLVideoElement[] = [];
    const origCreate = document.createElement.bind(document);
    vi.spyOn(document, 'createElement').mockImplementation(((tag: string) => {
      const el = origCreate(tag);
      if (tag === 'video') {
        const videoEl = el as HTMLVideoElement;
        Object.defineProperty(videoEl, 'duration', { configurable: true, value: 65 });
        Object.defineProperty(videoEl, 'videoWidth', { configurable: true, value: 640 });
        Object.defineProperty(videoEl, 'videoHeight', { configurable: true, value: 360 });
        createdVideos.push(videoEl);
      }
      if (tag === 'canvas') {
        const canvasEl = el as HTMLCanvasElement;
        canvasEl.getContext = (() => ({ drawImage: vi.fn() })) as unknown as typeof canvasEl.getContext;
        canvasEl.toDataURL = () => 'data:image/jpeg;base64,AAAA';
      }
      return el;
    }) as typeof document.createElement);

    function Harness() {
      const draft = useDraftFiles();
      return (
        <div>
          <button
            type="button"
            data-testid="pick-local-video"
            onClick={() =>
              draft.add([
                {
                  desktopId: 'local-1',
                  name: 'local.mp4',
                  size: 1024,
                  type: 'video/mp4',
                  lastModified: 1,
                },
              ])
            }
          >
            pick
          </button>
          <DraftFileList
            testIdPrefix="upload-"
            draft={draft}
            onRemove={draft.remove}
            onClear={draft.clear}
          />
        </div>
      );
    }

    render(<Harness />);
    fireEvent.click(screen.getByTestId('pick-local-video'));
    expect(createdVideos).toHaveLength(1);
    const probe = createdVideos[0]!;
    expect(probe.crossOrigin).toBe('anonymous');
    expect(probe.src).toContain('ariel://localhost/');

    await act(async () => {
      probe.onloadedmetadata?.(new Event('loadedmetadata'));
      probe.onseeked?.(new Event('seeked'));
    });
    expect(screen.getByTestId('upload-file-block-1')).toHaveClass('photo', 'video');
    expect(screen.getByTestId('upload-video-badge-1')).toHaveClass('video-play-badge');
    expect(screen.getByTestId('upload-video-duration-1')).toHaveTextContent('01:05');
  });
});

describe('video over the local proxy of the desktop app', () => {
  const BASE = `http://127.0.0.1:49152/m/${'0a'.repeat(32)}`;
  const picked = (desktopId: string, name: string, type: string) => ({
    desktopId,
    name,
    type,
    size: 1024,
    lastModified: 1,
  });

  beforeEach(() => {
    window.__ARIEL_MEDIA_BASE__ = BASE;
  });

  it('sends only videos of the server and picked files there', () => {
    const clip = picked('a/1', 'a.mp4', 'video/mp4');
    expect(mediaProxyBase()).toBe(BASE);
    expect(mediaSrc(VIDEO.videoStreamUrl)).toBe(`${BASE}${VIDEO.videoStreamUrl}`);
    expect(playlistSrc(PLAYLIST)).toBe(`${BASE}${PLAYLIST}`);
    expect(localVideoSrc(clip)).toBe(`${BASE}/local/a%2F1`);
    for (const other of ['blob:x', `${BASE}/local/1`]) {
      expect(mediaSrc(other)).toBe(other);
      expect(playlistSrc(other)).toBe(other);
    }
    expect(imageSrc(VIDEO.thumbnailUrl)).toMatch(/^ariel:/);
    expect(localImageSrc(clip)).toMatch(/^ariel:/);

    delete window.__ARIEL_MEDIA_BASE__;
    expect(mediaProxyBase()).toBeNull();
    expect(mediaSrc(VIDEO.videoStreamUrl)).toBe(imageSrc(VIDEO.videoStreamUrl));
    expect(playlistSrc(PLAYLIST)).toBe(`ariel://localhost${PLAYLIST}`);
    expect(localVideoSrc(clip)).toBe(localImageSrc(clip));
  });

  it('plays the original from the proxy', async () => {
    render(<LightboxModal files={[VIDEO]} initialIndex={0} onClose={vi.fn()} readOnly />);
    await act(async () => {});
    expect(screen.getByTestId('lightbox-video')).toHaveAttribute(
      'src',
      `${BASE}${VIDEO.videoStreamUrl}`,
    );
  });

  it('lets hls.js load a stream and its segments from the proxy without a detour', async () => {
    setDefaultQuality('desktop', '720p');
    render(<LightboxModal files={[VIDEO]} initialIndex={0} onClose={vi.fn()} readOnly />);
    await vi.waitFor(() => expect(hls.created[0]?.url).toBe(`${BASE}${PLAYLIST}`));

    const segment = new URL('seg_0000.ts', hls.created[0]!.url).href;
    expect(segment).toBe(`${BASE}${PLAYLIST.replace('index.m3u8', 'seg_0000.ts')}`);
    expect(playlistMediaSrc(segment)).toBeNull();
    const xhr = { open: vi.fn() } as unknown as XMLHttpRequest;
    (hls.created[0]!.config.xhrSetup as (xhr: XMLHttpRequest, url: string) => void)(xhr, segment);
    expect(xhr.open).not.toHaveBeenCalled();
    expect(xhr.responseURL).toBeUndefined();
  });

  it('previews a picked video from the proxy and a picture through the app', () => {
    const { result } = renderHook(() => useDraftFiles());
    act(() => {
      result.current.add([
        picked('1', 'a.mp4', 'video/mp4'),
        picked('2', 'b.png', 'image/png'),
      ]);
    });
    const [video, image] = result.current.items;
    expect(video?.videoUrl).toBe(`${BASE}/local/1`);
    expect(image?.previewUrl).toBe(`ariel://localhost/${encodeURIComponent('local/2')}`);
  });
});
