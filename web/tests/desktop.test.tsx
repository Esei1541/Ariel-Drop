import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type Handler = (args: Record<string, unknown>) => unknown;

/** Stands in for the desktop app around the page. It has to exist before the page code loads. */
const app = vi.hoisted(() => {
  const callbacks = new Map<number, (event: unknown) => void>();
  const listeners = new Map<string, number[]>();
  const commands: Record<string, Handler> = {};
  const calls: [string, Record<string, unknown>][] = [];
  let last = 0;
  Object.assign(globalThis.window, {
    __TAURI_EVENT_PLUGIN_INTERNALS__: {
      unregisterListener: (event: string, id: number) =>
        listeners.set(event, (listeners.get(event) ?? []).filter((item) => item !== id)),
    },
    __TAURI_INTERNALS__: {
      transformCallback: (callback: (event: unknown) => void) => {
        last += 1;
        callbacks.set(last, callback);
        return last;
      },
      unregisterCallback: (id: number) => callbacks.delete(id),
      convertFileSrc: (path: string) => `ariel://localhost/${encodeURIComponent(path)}`,
      invoke: async (command: string, args: Record<string, unknown> = {}) => {
        if (command === 'plugin:event|listen') {
          const event = args.event as string;
          listeners.set(event, [...(listeners.get(event) ?? []), args.handler as number]);
          return args.handler;
        }
        if (command.startsWith('plugin:')) return null;
        calls.push([command, args]);
        return commands[command]?.(args) ?? null;
      },
    },
  });
  return {
    commands,
    calls,
    emit: (event: string, payload: unknown) =>
      [...(listeners.get(event) ?? [])].forEach((id) => callbacks.get(id)?.({ event, id, payload })),
  };
});

import { App } from '../src/App';
import {
  isChoosingPlace,
  type DesktopDownload,
  type DesktopQuickSend,
  type DesktopState,
} from '../src/desktop/bridge';
import { eventToAccelerator, formatShortcutLabel, isSameShortcut } from '../src/desktop/shortcut';
import { MOBILE_MEDIA_QUERY } from '../src/utils/viewport';
import type { DirectTransferDto } from '../src/types/api';
import { makeShare, makeShareAddress } from './shareFixtures';
import { makeStorage, storageList } from './storageFixtures';

const IDLE = { phase: 'idle', release: null, moved: 0, total: 0, error: null } as const;

function makeState(changes: Partial<DesktopState> = {}): DesktopState {
  return {
    appVersion: '1.0.0',
    serverUrl: 'https://drop.example.com:10000',
    status: 'APPROVED',
    online: true,
    deviceName: 'MacBook Pro',
    osName: 'macOS 26',
    fingerprint: 'abcd'.repeat(16),
    autoReceive: false,
    syncingAutoReceive: false,
    saveFolder: 'Downloads / ArielDrop',
    settingsError: null,
    launchAtStartup: false,
    pending: [],
    pendingKnown: true,
    receiving: null,
    update: IDLE,
    downloads: [],
    ...changes,
  };
}

function makeQuickSend(changes: Partial<DesktopQuickSend> = {}): DesktopQuickSend {
  return {
    enabled: false,
    shortcut: 'CommandOrControl+Alt+O',
    saveShortcut: 'CommandOrControl+Alt+P',
    browserSendShortcut: 'CommandOrControl+Alt+G',
    browserSaveShortcut: 'CommandOrControl+Alt+Y',
    targetDeviceId: null,
    targetDeviceName: null,
    ...changes,
  };
}

function makeDownload(changes: Partial<DesktopDownload> = {}): DesktopDownload {
  return {
    id: 'd1',
    bundleId: 'b1',
    kind: 'file',
    source: '/api/v1/files/f1/download',
    name: '내 사진.png',
    fileCount: 1,
    running: true,
    moved: 0,
    total: 3,
    savedCount: 0,
    failedCount: 0,
    error: null,
    ...changes,
  };
}

function makeTransfer(id: string): DirectTransferDto {
  return {
    id,
    senderDeviceId: null,
    senderName: `보낸 기기 ${id}`,
    targetDeviceId: 'me',
    targetDeviceName: null,
    status: 'PENDING',
    totalSize: 3,
    fileCount: 1,
    createdAt: 1,
    expiresAt: 2,
    files: [
      {
        id: `file-${id}`,
        transferId: id,
        originalName: `${id}.txt`,
        mimeType: 'text/plain',
        size: 3,
        sha256: '',
        hasThumbnail: false,
        width: null,
        height: null,
        sortOrder: 0,
        createdAt: 1,
        downloadUrl: '',
        thumbnailUrl: null,
      },
    ],
  };
}

const FILE = {
  id: 'f1',
  bundleId: 'b1',
  originalName: '사진.png',
  mimeType: 'image/png',
  size: 3,
  sha256: '',
  hasThumbnail: true,
  width: 1,
  height: 1,
  sortOrder: 0,
  createdAt: 1,
  downloadUrl: '/api/v1/files/f1/download',
  thumbnailUrl: '/api/v1/files/f1/thumb',
  previewUrl: '/api/v1/files/f1/preview',
};
const BUNDLE = {
  id: 'b1',
  title: '여행',
  memo: null,
  totalSize: 3,
  fileCount: 1,
  createdAt: 1,
  uploadedByDeviceId: null,
  bookmarked: false,
  tags: ['바다'],
  archiveUrl: '/api/v1/bundles/b1/archive',
  files: [FILE],
};
const STORAGE = makeStorage({ usedBytes: 3, maxBytes: 100, bundleCount: 1, fileCount: 1 });

const called = (command: string) =>
  app.calls.filter(([name]) => name === command).map(([, args]) => args);

async function open(state: DesktopState) {
  // A dialog of the test before may count for a moment longer.
  await waitFor(() => expect(isChoosingPlace()).toBe(false));
  app.commands.get_state = () => state;
  render(<App />);
  await act(async () => {});
}
const emit = (event: string, payload: unknown) => act(async () => app.emit(event, payload));
const click = (element: HTMLElement) =>
  act(async () => {
    fireEvent.click(element);
  });

const openTab = (tab: 'general' | 'shortcuts' | 'server') =>
  click(screen.getByTestId(`settings-tab-${tab}`));

/** Has the app keep the quick send settings it is given, and offer one device to send to. */
function keepQuickSend(initial: DesktopState) {
  let current = initial;
  const request = app.commands.request;
  app.commands.request = (args) =>
    String(args.path).includes('/direct-transfers/targets')
      ? {
          items: [
            {
              id: 'dev-phone',
              name: '내 갤럭시',
              deviceType: 'mobile',
              model: 'SM-S928N',
              directReceiveEnabled: true,
            },
          ],
        }
      : request?.(args);
  const change = (changes: Partial<DesktopState>) => {
    current = { ...current, ...changes };
    app.commands.get_state = () => current;
    app.emit('state', current);
  };
  app.commands.set_quick_send = (args) =>
    change({ quickSend: { ...(args as unknown as DesktopQuickSend) } });
  return change;
}

beforeEach(() => {
  window.history.replaceState({}, '', '/');
  app.calls.length = 0;
  for (const name of Object.keys(app.commands)) delete app.commands[name];
  app.commands.request = ({ path }) => {
    if (String(path).startsWith('/api/v1/bundles')) {
      return { items: [BUNDLE], total: 1, limit: 50, offset: 0 };
    }
    if (String(path).startsWith('/api/v1/tags')) return { tags: [{ tag: '바다', count: 1 }] };
    if (String(path).includes('/direct-transfers/inbox')) {
      return { pending: [], history: [], historyLimit: 50 };
    }
    if (String(path).includes('targets')) {
      return {
        items: [
          { id: 'tab', name: 'Tab', model: null, directReceiveEnabled: true, hasFcmToken: true, lastUsedAt: 1 },
        ],
      };
    }
    return storageList(STORAGE);
  };
});
afterEach(() => vi.restoreAllMocks());

describe('desktop app lobby', () => {
  it('replaces device management with settings and shows the connection state', async () => {
    await open(makeState());
    expect(screen.getByTestId('desk-status-pill')).toHaveTextContent('연결됨');
    expect(screen.queryByTestId('pc-nav-devices')).toBeNull();
    expect(screen.queryByTestId('pc-update-dot')).toBeNull();
    expect(screen.getByTestId('pc-storage-gauge')).toHaveTextContent('3 B / 100 B');
    expect(called('request').some(({ path }) => String(path).includes('admin'))).toBe(false);

    const release = { version: '1.1.0', changelog: null, size: 5 };
    await emit('state', makeState({ online: false, update: { ...IDLE, release } }));
    expect(screen.getByTestId('desk-status-pill')).toHaveTextContent('미연결');
    expect(screen.getByTestId('pc-update-dot')).toBeInTheDocument();
  });

  it('asks the server for nothing until the device is approved', async () => {
    await open(makeState({ status: 'PENDING' }));
    expect(screen.getByTestId('desk-connection-panel')).toBeInTheDocument();
    expect(called('request')).toEqual([]);
    await click(screen.getByTestId('panel-back-home-btn'));
    expect(screen.getByTestId('pc-lobby-panel')).toBeInTheDocument();
    expect(called('request')).toEqual([]);

    await emit('state', makeState());
    expect(called('request').length).toBeGreaterThan(0);

    await emit('state', makeState({ status: 'REVOKED' }));
    expect(screen.getByTestId('desk-connection-panel')).toHaveTextContent('차단된 기기입니다');
    expect(screen.getByTestId('pc-storage-gauge')).toHaveTextContent('용량 확인 중');
  });
});

describe('desktop app lobby without an approval', () => {
  const release = { version: '1.1.0', changelog: null, size: 5 };
  const waiting = (changes: Partial<DesktopState> = {}) =>
    makeState({
      status: 'PENDING',
      pending: [makeTransfer('a')],
      update: { ...IDLE, release },
      ...changes,
    });
  const lobby = () => screen.getByTestId('pc-lobby-panel');
  const back = () =>
    act(async () => {
      window.history.back();
      await new Promise((resolve) => window.setTimeout(resolve, 20));
    });
  const BUTTONS = ['upload', 'download', 'direct', 'transfers', 'settings'];
  const OFFLINE = '내 도움이 필요해요? 그럼 먼저 서버에 연결해둬요.';

  it('locks everything but the connection state and hides the badges', async () => {
    const previous = app.commands.request;
    app.commands.request = (args) =>
      args.path === '/api/v1/storages'
        ? storageList({ ...STORAGE, unseenCount: 2 })
        : previous?.(args);
    await open(waiting({ status: 'APPROVED', pending: [] }));
    await emit('state', waiting({ status: 'APPROVED' }));
    const badges = ['pc-download-badge', 'pc-inbox-badge', 'pc-update-dot'];
    for (const id of badges) expect(screen.getByTestId(id)).toBeInTheDocument();
    for (const name of BUTTONS) {
      expect(screen.getByTestId(`pc-nav-${name}`)).toBeEnabled();
      expect(screen.getByTestId(`pc-nav-${name}`)).not.toHaveClass('lobby-locked');
    }

    await emit('state', waiting());
    for (const id of badges) expect(screen.queryByTestId(id)).toBeNull();
    for (const name of BUTTONS) {
      const button = screen.getByTestId(`pc-nav-${name}`);
      expect(button).toBeDisabled();
      expect(button).toHaveClass('lobby-locked');
      await click(button);
      expect(lobby()).toBeInTheDocument();
    }
    expect(screen.getByTestId('pc-storage-gauge').closest('.lobby-locked')).not.toBeNull();
    const pill = screen.getByTestId('desk-status-pill');
    expect(pill.closest('.lobby-locked')).toBeNull();
    expect(pill).toHaveTextContent('승인 대기');
    await click(pill);
    expect(screen.getByTestId('desk-connection-panel')).toBeInTheDocument();
  });

  it('says what is missing and does not chat', async () => {
    await open(waiting());
    await click(screen.getByTestId('panel-back-home-btn'));
    const bubble = () => screen.getByTestId('pc-speech-bubble');
    const says = (text: string) =>
      expect(bubble().querySelector('.speech-bubble-text')).toHaveTextContent(
        new RegExp(`^${text.replace(/[.?]/g, '\\$&')}$`),
      );
    const PENDING = '어라, 아직 통과가 안 됐네요. 먼저 기기 승인부터 해 둬요.';
    says(PENDING);
    expect(bubble()).not.toHaveAttribute('role');
    expect(screen.getByTestId('pc-ariel-standing-btn')).toBeDisabled();
    await click(bubble());
    await click(screen.getByTestId('pc-ariel-standing-btn'));
    says(PENDING);

    await emit('state', waiting({ status: 'UNREGISTERED' }));
    says(OFFLINE);
    await emit('state', waiting({ online: false }));
    says(OFFLINE);
    await emit('state', waiting({ status: 'REVOKED' }));
    await click(screen.getByTestId('panel-back-home-btn'));
    says('차단된 기기인데요. ...내가 아는 당신 맞나요?');

    // An approved computer that only lost its connection keeps its lobby.
    await emit('state', waiting({ status: 'APPROVED', online: false }));
    expect(screen.getByTestId('pc-nav-upload')).toBeEnabled();
    expect(bubble()).toHaveAttribute('role', 'button');
    expect(bubble()).not.toHaveTextContent(OFFLINE);
  });

  it('does not change its line by itself', async () => {
    const timers = vi.spyOn(window, 'setTimeout');
    const automatic = () => timers.mock.calls.filter(([, delay]) => delay === 10_000).length;
    await open(waiting());
    await click(screen.getByTestId('panel-back-home-btn'));
    expect(screen.getByTestId('pc-speech-bubble')).toHaveTextContent('어라, 아직 통과가');
    timers.mockClear();
    await emit('state', waiting({ status: 'UNREGISTERED' }));
    await emit('state', waiting());
    expect(automatic()).toBe(0);
    await emit('state', makeState());
    expect(automatic()).toBeGreaterThan(0);
  });

  it.each(['/upload', '/download', '/direct', '/transfers', '/settings', '/receive'])(
    'does not open %s from its address',
    async (path) => {
      window.history.replaceState({}, '', path);
      await open(waiting());
      expect(lobby()).toBeInTheDocument();
      expect(window.location.pathname).toBe('/');
      expect(called('request')).toEqual([]);
    },
  );

  it.each(['upload', 'download', 'direct', 'transfers', 'settings'])(
    'leaves the %s screen for the lobby, and going back does not open it again',
    async (name) => {
      await open(makeState());
      await click(screen.getByTestId(`pc-nav-${name}`));
      expect(screen.queryByTestId('pc-lobby-panel')).toBeNull();
      await emit('state', makeState({ status: 'REVOKED' }));
      expect(lobby()).toBeInTheDocument();
      expect(window.location.pathname).toBe('/');
      await back();
      expect(lobby()).toBeInTheDocument();
      expect(window.location.pathname).toBe('/');
    },
  );

  it('leaves the edit screen and a running direct transfer, too', async () => {
    await open(makeState());
    await click(screen.getByTestId('pc-nav-download'));
    await click(screen.getByTestId('bundle-more-btn-b1'));
    await click(screen.getByTestId('bundle-edit-btn-b1'));
    expect(screen.getByTestId('bundle-edit-panel')).toBeInTheDocument();
    await emit('state', makeState({ status: 'REVOKED' }));
    expect(lobby()).toBeInTheDocument();

    await emit('state', makeState());
    app.commands.send_direct = () => new Promise(() => {});
    await click(screen.getByTestId('pc-nav-direct'));
    await emit('files-dropped', [{ id: '7', name: 'a.pdf', mimeType: 'application/pdf', size: 6 }]);
    await click(screen.getByTestId('direct-next-step-btn'));
    await click(screen.getByTestId('direct-send-btn'));
    expect(called('send_direct')).toHaveLength(1);
    await emit('state', makeState({ status: 'REVOKED' }));
    expect(lobby()).toBeInTheDocument();
    await click(screen.getByTestId('desk-status-pill'));
    expect(screen.getByTestId('desk-connection-panel')).toBeInTheDocument();
  });

  it('leads files of the context menu to the connection and opens them once approved', async () => {
    await open(waiting({ pending: [] }));
    await click(screen.getByTestId('panel-back-home-btn'));
    const file = { id: 'e1', name: '우클릭.txt', mimeType: 'text/plain', size: 5 };
    await emit('external-files', { mode: 'upload', files: [file] });
    expect(screen.getByTestId('desk-connection-panel')).toBeInTheDocument();
    await emit('state', makeState());
    expect(screen.getByTestId('upload-panel')).toHaveTextContent('우클릭.txt');
  });

  it('does not open a transfer from a notification', async () => {
    await open(waiting());
    await click(screen.getByTestId('panel-back-home-btn'));
    await emit('window-opened', 'a');
    await emit('window-focused', null);
    expect(lobby()).toBeInTheDocument();
  });

  it('locks the portrait lobby as well', async () => {
    const original = window.matchMedia;
    window.matchMedia = vi.fn().mockImplementation((query: string) => ({
      matches: query === MOBILE_MEDIA_QUERY,
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }));
    try {
      await open(waiting());
      await click(screen.getByTestId('panel-back-home-btn'));
      for (const name of BUTTONS) {
        const button = screen.getByTestId(`mobile-nav-${name}`);
        expect(button).toBeDisabled();
        expect(button).toHaveClass('lobby-locked');
      }
      expect(screen.getByTestId('mobile-storage-gauge').closest('.lobby-locked')).not.toBeNull();
      for (const id of ['mobile-download-badge', 'mobile-inbox-badge', 'mobile-update-dot']) {
        expect(screen.queryByTestId(id)).toBeNull();
      }
      expect(screen.getByTestId('mobile-lobby-bubble')).toHaveTextContent('어라, 아직 통과가');
      expect(screen.getByTestId('mobile-ariel-standing-btn')).toBeDisabled();
      await click(screen.getByTestId('desk-status-pill'));
      expect(screen.getByTestId('desk-connection-panel')).toBeInTheDocument();
    } finally {
      window.matchMedia = original;
    }
  });
});

describe('desktop app connection', () => {
  it('registers with the typed address on the first run and shows why it failed', async () => {
    await open(makeState({ status: 'UNREGISTERED', serverUrl: '', fingerprint: null }));
    fireEvent.change(screen.getByLabelText('서버 주소'), { target: { value: 'drop.example.com' } });
    fireEvent.change(screen.getByLabelText('기기 이름'), { target: { value: '거실 맥' } });
    app.commands.register = () =>
      Promise.reject({ status: 0, code: 'INVALID_URL', message: 'https:// 주소를 입력하세요' });
    await click(screen.getByText('기기 등록'));
    expect(called('register')).toEqual([{ server: 'drop.example.com', name: '거실 맥' }]);
    expect(screen.getByRole('alert')).toHaveTextContent('https:// 주소를 입력하세요');
  });

  it('follows the address when the app finds the server on another port', async () => {
    await open(makeState());
    await click(screen.getByTestId('desk-status-pill'));
    await click(screen.getByText('고급 설정 (서버 주소)'));
    expect(screen.getByLabelText('서버 주소')).toHaveValue('https://drop.example.com:10000');
    await emit('state', makeState({ serverUrl: 'https://drop.example.com:8443' }));
    expect(screen.getByLabelText('서버 주소')).toHaveValue('https://drop.example.com:8443');
  });
});

describe('desktop app files', () => {
  it('uploads dropped files by id, cancels, and lets go of them', async () => {
    await open(makeState());
    await click(screen.getByTestId('pc-nav-upload'));
    await emit('files-dropped', [
      { id: '7', name: '사진.png', mimeType: 'image/png', size: 60 },
      { id: '8', name: '문서.pdf', mimeType: 'application/pdf', size: 10 },
    ]);
    expect(screen.getByAltText('사진.png')).toHaveAttribute('src', 'ariel://localhost/local%2F7');

    let fail: (error: unknown) => void = () => {};
    app.commands.upload_bundle = () => new Promise((_, reject) => (fail = reject));
    fireEvent.change(screen.getByTestId('upload-tag-input'), { target: { value: '바다,여름,' } });
    await click(screen.getByTestId('upload-submit-btn'));
    const [upload] = called('upload_bundle');
    expect(upload).toMatchObject({
      title: '',
      memo: '',
      tags: ['바다', '여름'],
      files: ['7', '8'],
    });
    await emit('job-progress', { job: upload!.job, moved: 35, total: 70 });
    expect(screen.getByTestId('upload-progress-bar')).toHaveAttribute('aria-valuenow', '50');
    await click(screen.getByTestId('upload-cancel-btn'));
    expect(called('cancel_job')).toEqual([{ job: upload!.job }]);
    await act(async () => fail({ status: 0, code: 'UPLOAD_ABORTED', message: '취소했습니다' }));
    expect(screen.getByTestId('upload-submit-btn')).toBeEnabled();

    await click(screen.getByTestId('upload-clear-btn'));
    expect(called('forget_files').flatMap(({ ids }) => ids)).toEqual(['7', '8']);
  });

  it('sends bookmarks, searches and deletions through the app with their body as a value', async () => {
    let deleted = false;
    app.commands.request = ({ method, path, body }) => {
      const url = String(path);
      if (url === '/api/v1/bundles/b1/bookmark') {
        const { bookmarked } = body as { bookmarked: boolean };
        return { bundle: { ...BUNDLE, bookmarked }, storage: STORAGE };
      }
      if (method === 'POST' && url.startsWith('/api/v1/bundles/batch-delete')) {
        deleted = true;
        return { deletedIds: ['b1'], deletedCount: 1, storage: { ...STORAGE, bundleCount: 0 } };
      }
      if (url.startsWith('/api/v1/bundles')) {
        const items = deleted ? [] : [BUNDLE];
        return { items, total: items.length, limit: 50, offset: 0 };
      }
      if (url.startsWith('/api/v1/tags')) return { tags: [{ tag: '바다', count: 1 }] };
      return storageList({ ...STORAGE, bundleCount: deleted ? 0 : 1 });
    };
    await open(makeState());
    await click(screen.getByTestId('pc-nav-download'));
    const listing = called('request').find(({ path }) => String(path).startsWith('/api/v1/bundles'));
    expect(listing).toEqual({
      method: 'GET',
      path: '/api/v1/bundles?storageId=default&limit=50&offset=0',
    });

    await click(screen.getByTestId('bundle-bookmark-btn-b1'));
    expect(called('request')).toContainEqual({
      method: 'PATCH',
      path: '/api/v1/bundles/b1/bookmark',
      body: { bookmarked: true },
    });
    expect(screen.getByTestId('bundle-bookmark-btn-b1')).toHaveAttribute('aria-pressed', 'true');

    fireEvent.change(screen.getByTestId('download-search-input'), { target: { value: '여행' } });
    await waitFor(() => {
      const paths = called('request').map((request) => String(request.path));
      const path = paths.findLast((item) => item.startsWith('/api/v1/bundles?'))!;
      const query = new URL(path, 'http://localhost').searchParams;
      expect([query.get('q'), query.get('category')]).toEqual(['여행', 'all']);
    });

    await click(screen.getByTestId('bulk-delete-mode-btn'));
    await click(screen.getByTestId('bundle-card-b1'));
    await click(screen.getByTestId('bulk-delete-confirm-btn'));
    expect(called('request')).toContainEqual({
      method: 'POST',
      path: '/api/v1/bundles/batch-delete?storageId=default',
      body: { ids: ['b1'] },
    });
    expect(screen.getByTestId('download-empty')).toHaveTextContent('저장된 파일 묶음이 없어요');
  });

  it('opens the system picker of the app', async () => {
    await open(makeState());
    await click(screen.getByTestId('pc-nav-direct'));
    app.commands.pick_files = () => [{ id: '9', name: 'a.zip', mimeType: 'application/zip', size: 5 }];
    await click(screen.getByTestId('direct-pick-files-btn'));
    await waitFor(() => expect(screen.getByText('a.zip')).toBeInTheDocument());
    await click(screen.getByTestId('direct-next-step-btn'));
    await click(screen.getByTestId('direct-send-btn'));
    expect(called('send_direct')).toMatchObject([{ target: 'tab', files: ['9'] }]);
  });

  it('asks for the place of every download and waits for the app to start it', async () => {
    await open(makeState());
    await click(screen.getByTestId('pc-nav-download'));
    expect(screen.getByAltText('사진.png')).toHaveAttribute(
      'src',
      'ariel://localhost/api%2Fv1%2Ffiles%2Ff1%2Fthumb',
    );
    const line = screen.getByTestId('pc-speech-bubble').textContent;
    await click(screen.getByTestId('file-download-link-f1'));
    await click(screen.getByTestId('bundle-zip-link-b1'));
    await click(screen.getByTestId('bundle-save-all-btn-b1'));
    const file = { path: FILE.downloadUrl, name: '사진.png', size: 3 };
    expect(called('download')).toEqual([
      { bundle: 'b1', files: [file], all: false },
      {
        bundle: 'b1',
        files: [{ path: BUNDLE.archiveUrl, name: '여행.zip', size: null }],
        all: false,
      },
      { bundle: 'b1', files: [file], all: true },
    ]);
    // Closing the dialog is no download to talk about.
    expect(screen.getByTestId('pc-speech-bubble').textContent).toBe(line);
    app.commands.download = () =>
      Promise.reject({ status: 0, code: 'SYSTEM_ERROR', message: '요청을 처리하지 못했습니다' });
    await click(screen.getByTestId('bundle-save-all-btn-b1'));
    expect(screen.getByRole('alert')).toHaveTextContent('요청을 처리하지 못했습니다');
  });

  it('shows how a download goes on its bundle, also after leaving the screen', async () => {
    await open(makeState());
    await click(screen.getByTestId('pc-nav-download'));
    const card = () => within(screen.getByTestId('bundle-card-b1'));
    await emit('state', makeState({ downloads: [makeDownload({ moved: 1.26, total: 3 })] }));
    expect(card().getByText('내 사진.png')).toBeInTheDocument();
    expect(card().getByText('42%')).toBeInTheDocument();
    expect(screen.getByText('내 사진.png 다운로드를 시작했어요.')).toBeInTheDocument();
    await click(card().getByText('취소'));
    expect(called('cancel_download')).toEqual([{ id: 'd1' }]);

    await click(screen.getByTestId('panel-back-home-btn'));
    const saved = makeDownload({ running: false, moved: 3, savedCount: 1 });
    await emit('state', makeState({ downloads: [saved] }));
    expect(screen.getByText('내 사진.png 저장했어요.')).toBeInTheDocument();
    await click(screen.getByTestId('pc-nav-download'));
    expect(card().queryByTestId('download-status-d1')).not.toBeInTheDocument();
  });

  it('tells apart ZIP, several files, failures and bundles that left the list', async () => {
    await open(makeState());
    await click(screen.getByTestId('pc-nav-download'));
    const zip = makeDownload({ kind: 'zip', name: '여행.zip', moved: 2048, total: 0 });
    await emit('state', makeState({ downloads: [zip] }));
    expect(screen.getByText('2.0 KB')).toBeInTheDocument();
    expect(screen.queryByText('0%')).not.toBeInTheDocument();
    expect(screen.getByRole('progressbar', { name: '여행.zip 다운로드 진행률' })).not.toHaveAttribute('aria-valuenow');

    const partly = makeDownload({
      id: 'd2',
      bundleId: 'gone',
      kind: 'all',
      fileCount: 3,
      running: false,
      savedCount: 2,
      failedCount: 1,
      error: '대상을 찾을 수 없습니다 (404)',
    });
    await emit('state', makeState({ downloads: [partly] }));
    expect(screen.getByRole('alert')).toHaveTextContent('파일 1개대상을 찾을 수 없습니다 (404)');
    expect(screen.getByText('2개의 파일을 저장했어요.')).toBeInTheDocument();
  });

  it('shows the download of the picture that is open in the preview', async () => {
    await open(makeState());
    await click(screen.getByTestId('pc-nav-download'));
    await click(screen.getByTestId('file-preview-btn-f1'));
    await click(screen.getByTestId('lightbox-download-link'));
    expect(called('download')).toHaveLength(1);
    const preview = () => within(screen.getByTestId('lightbox-download-link').parentElement!);
    const zip = makeDownload({ id: 'z', kind: 'zip', name: '여행.zip', source: 'archive' });
    await emit('state', makeState({ downloads: [zip, makeDownload()] }));
    expect(preview().getByText('내 사진.png')).toBeInTheDocument();
    expect(preview().queryByText('여행.zip')).not.toBeInTheDocument();
  });

  it('stays on the downloads when the window gets its focus back from the dialog', async () => {
    const waiting = makeState({ pending: [makeTransfer('a')] });
    await open(makeState());
    await click(screen.getByTestId('pc-nav-download'));
    await emit('state', waiting);
    let choose: (id: string | null) => void = () => {};
    app.commands.download = () => new Promise((resolve) => (choose = resolve));
    await click(screen.getByTestId('file-download-link-f1'));
    await emit('window-focused', null);
    expect(screen.getByTestId('download-panel')).toBeInTheDocument();
    await act(async () => choose('d1'));
    await emit('window-focused', null);
    expect(screen.getByTestId('download-panel')).toBeInTheDocument();
  });
});

describe('desktop app receiving', () => {
  it('offers waiting transfers one after another, oldest first', async () => {
    const [first, second] = [makeTransfer('a'), makeTransfer('b')];
    await open(makeState({ pendingKnown: false }));
    expect(screen.getByTestId('pc-lobby-panel')).toBeInTheDocument();
    await emit('state', makeState({ pending: [first, second] }));
    const panel = screen.getByTestId('desk-receive-panel');
    expect(panel).toHaveTextContent('보낸 기기 a');

    app.commands.accept_transfer = () => {
      // The app drops the transfer from its list before the command returns.
      app.emit('state', makeState({ pending: [second] }));
      return 1;
    };
    await click(within(panel).getByText('수신하기'));
    expect(called('accept_transfer')).toEqual([{ id: 'a' }]);
    expect(screen.getByTestId('desk-receive-panel')).toHaveTextContent('보낸 기기 b');

    app.commands.reject_transfer = () => {
      app.emit('state', makeState());
      return null;
    };
    await click(screen.getByText('거절'));
    expect(screen.getByTestId('pc-lobby-panel')).toBeInTheDocument();
    expect(screen.getByTestId('pc-speech-bubble')).toHaveTextContent('거절하고 서버 임시 파일도');
  });

  it('opens the transfer of a clicked notification, or says it is gone', async () => {
    await open(makeState({ pendingKnown: false }));
    await emit('window-opened', 'a');
    expect(screen.getByTestId('desk-receive-panel')).toHaveTextContent('불러오는 중이에요');
    await emit('state', makeState({ pending: [makeTransfer('b')] }));
    expect(screen.getByTestId('desk-receive-panel')).toHaveTextContent('찾을 수 없어요');
  });

  it('keeps picked files on the screen and answers the notification after them', async () => {
    await open(makeState());
    await click(screen.getByTestId('pc-nav-upload'));
    await emit('files-dropped', [{ id: '7', name: 'a.pdf', mimeType: 'application/pdf', size: 6 }]);
    await emit('state', makeState({ pending: [makeTransfer('a')] }));
    await emit('window-opened', null);
    await emit('window-opened', 'a');
    expect(screen.getByText('a.pdf')).toBeInTheDocument();
    expect(called('forget_files')).toEqual([]);
    await click(screen.getByTestId('upload-clear-btn'));
    expect(screen.getByTestId('desk-receive-panel')).toHaveTextContent('보낸 기기 a');
  });

  it('brings up a missed transfer once when the window is focused again', async () => {
    await open(makeState());
    await emit('state', makeState({ pending: [makeTransfer('a')] }));
    expect(screen.getByTestId('pc-lobby-panel')).toBeInTheDocument();
    await emit('window-focused', null);
    expect(screen.getByTestId('desk-receive-panel')).toHaveTextContent('보낸 기기 a');
    await click(screen.getByTestId('panel-back-home-btn'));
    await emit('window-focused', null);
    expect(screen.getByTestId('pc-lobby-panel')).toBeInTheDocument();

    await click(screen.getByTestId('pc-nav-upload'));
    await emit('state', makeState({ pending: [makeTransfer('a'), makeTransfer('b')] }));
    await emit('window-focused', null);
    expect(screen.queryByTestId('desk-receive-panel')).not.toBeInTheDocument();
    await click(screen.getByTestId('panel-back-home-btn'));
    await click(screen.getByTestId('pc-nav-download'));
    await emit('window-focused', null);
    expect(screen.getByTestId('desk-receive-panel')).toBeInTheDocument();
  });

  it('opens the clicked transfer although the window gets the focus right after', async () => {
    await open(makeState());
    await emit('state', makeState({ pending: [makeTransfer('a'), makeTransfer('b')] }));
    await act(async () => {
      app.emit('window-opened', 'b');
      app.emit('window-focused', null);
    });
    expect(screen.getByTestId('desk-receive-panel')).toHaveTextContent('보낸 기기 b');
  });

  it('answers a clicked notification once a direct transfer was sent', async () => {
    let finish = () => {};
    app.commands.send_direct = () => new Promise((resolve) => (finish = () => resolve({})));
    await open(makeState());
    await click(screen.getByTestId('pc-nav-direct'));
    await emit('files-dropped', [{ id: '7', name: 'a.pdf', mimeType: 'application/pdf', size: 6 }]);
    await click(screen.getByTestId('direct-next-step-btn'));
    await click(screen.getByTestId('direct-send-btn'));
    await emit('state', makeState({ pending: [makeTransfer('a')] }));
    await emit('window-opened', 'a');
    expect(screen.queryByTestId('desk-receive-panel')).not.toBeInTheDocument();
    await act(async () => finish());
    expect(screen.getByTestId('desk-receive-panel')).toHaveTextContent('보낸 기기 a');
  });
});

/** Presses a key and tells whether the page took the press over. */
async function keyDown(init: KeyboardEventInit, target: EventTarget = document.body) {
  const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init });
  await act(async () => {
    target.dispatchEvent(event);
  });
  return event.defaultPrevented;
}

/** Pastes from a menu and tells whether the page took the paste over. */
async function pasteEvent(target: EventTarget = window, text = '') {
  const event = new Event('paste', { bubbles: true, cancelable: true });
  Object.defineProperty(event, 'clipboardData', {
    value: { items: [], files: [], getData: (type: string) => (type === 'text/plain' ? text : '') },
  });
  await act(async () => {
    target.dispatchEvent(event);
  });
  return event.defaultPrevented;
}

const CTRL_V = { key: 'v', ctrlKey: true };

describe('desktop app clipboard', () => {
  const picked = (id: string, name: string) => ({ id, name, mimeType: 'image/png', size: 5 });
  const pasted = (...files: ReturnType<typeof picked>[]) => ({ files, text: null });

  it('adds what the app reads from the clipboard on Ctrl+V, Command+V and the paste menu', async () => {
    await open(makeState());
    await click(screen.getByTestId('pc-nav-upload'));
    let count = 0;
    app.commands.paste_clipboard = () => {
      count += 1;
      return pasted(picked(`p${count}`, `캡처 ${count}.png`));
    };

    expect(await keyDown(CTRL_V)).toBe(true);
    expect(screen.getByAltText('캡처 1.png')).toHaveAttribute('src', 'ariel://localhost/local%2Fp1');
    expect(await keyDown({ key: 'V', metaKey: true })).toBe(true);
    expect(screen.getByAltText('캡처 2.png')).toBeInTheDocument();

    expect(await keyDown({ ...CTRL_V, shiftKey: true })).toBe(false);
    expect(await keyDown({ ...CTRL_V, altKey: true })).toBe(false);
    expect(await keyDown({ key: 'v' })).toBe(false);
    expect(await keyDown({ key: 'c', ctrlKey: true })).toBe(false);
    expect(called('paste_clipboard')).toHaveLength(2);

    expect(await pasteEvent()).toBe(true);
    expect(called('paste_clipboard')).toHaveLength(3);
    expect(screen.getByAltText('캡처 3.png')).toBeInTheDocument();

    app.commands.upload_bundle = () => new Promise(() => {});
    await click(screen.getByTestId('upload-submit-btn'));
    expect(called('upload_bundle')).toMatchObject([{ files: ['p1', 'p2', 'p3'] }]);
  });

  it('leaves text pasted into the fields alone and asks the app only when the clipboard has no text', async () => {
    await open(makeState());
    await click(screen.getByTestId('pc-nav-upload'));
    app.commands.paste_clipboard = () => pasted(picked('p1', '캡처.png'));
    const title = screen.getByTestId('upload-title-input');
    title.focus();

    expect(await keyDown(CTRL_V, title)).toBe(false);
    expect(await pasteEvent(title, '붙여넣은 글')).toBe(false);
    expect(called('paste_clipboard')).toEqual([]);

    expect(await pasteEvent(title)).toBe(true);
    expect(called('paste_clipboard')).toHaveLength(1);
    expect(screen.getByAltText('캡처.png')).toBeInTheDocument();
  });

  it('asks once for a repeated key and ignores empty and failed answers quietly', async () => {
    await open(makeState());
    await click(screen.getByTestId('pc-nav-upload'));
    let answer: (files: unknown) => void = () => {};
    app.commands.paste_clipboard = () => new Promise((resolve) => (answer = resolve));

    await keyDown(CTRL_V);
    await keyDown(CTRL_V);
    await keyDown(CTRL_V);
    expect(called('paste_clipboard')).toHaveLength(1);
    await act(async () => answer(pasted()));
    expect(screen.queryByTestId('upload-file-list')).not.toBeInTheDocument();

    app.commands.paste_clipboard = () =>
      Promise.reject({ status: 0, code: 'CLIPBOARD', message: '클립보드를 읽지 못했습니다' });
    await keyDown(CTRL_V);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.queryByTestId('upload-file-list')).not.toBeInTheDocument();

    app.commands.paste_clipboard = () => pasted(picked('p1', '캡처.png'));
    await keyDown(CTRL_V);
    expect(screen.getByAltText('캡처.png')).toBeInTheDocument();

    // Korean IME delivers key 'ㅍ' with code 'KeyV' for Ctrl+V.
    app.commands.paste_clipboard = () => pasted(picked('p2', '한글IME.png'));
    expect(await keyDown({ key: 'ㅍ', code: 'KeyV', ctrlKey: true })).toBe(true);
    expect(screen.getByAltText('한글IME.png')).toBeInTheDocument();
  });

  it('does not paste while uploading and lets go of files that arrive after leaving the screen', async () => {
    await open(makeState());
    await click(screen.getByTestId('pc-nav-upload'));
    let answer: (files: unknown) => void = () => {};
    app.commands.paste_clipboard = () => new Promise((resolve) => (answer = resolve));
    await keyDown(CTRL_V);
    await click(screen.getByTestId('panel-back-home-btn'));
    await act(async () => answer(pasted(picked('late', '늦은 캡처.png'))));
    expect(called('forget_files').flatMap(({ ids }) => ids as string[])).toContain('late');

    app.commands.paste_clipboard = () => pasted(picked('p1', '캡처.png'));
    await click(screen.getByTestId('pc-nav-upload'));
    await emit('files-dropped', [{ id: '7', name: 'a.pdf', mimeType: 'application/pdf', size: 6 }]);
    app.commands.upload_bundle = () => new Promise(() => {});
    await click(screen.getByTestId('upload-submit-btn'));
    const before = called('paste_clipboard').length;
    expect(await keyDown(CTRL_V)).toBe(false);
    expect(await pasteEvent()).toBe(false);
    expect(called('paste_clipboard')).toHaveLength(before);
  });
});

describe('desktop app SNS media', () => {
  const LINK = 'https://x.com/sample_artist/status/1890';
  const JOB = {
    jobId: 'job-a',
    provider: 'x',
    sourceUrl: LINK,
    title: null,
    author: 'sample_artist',
    expiresAt: Date.now() + 1_800_000,
    files: [
      {
        id: 's1',
        originalName: 'x_01.jpg',
        mimeType: 'image/jpeg',
        size: 10,
        sha256: '',
        width: 1,
        height: 1,
        durationSec: null,
        hasThumbnail: true,
        sortOrder: 0,
      },
    ],
  };
  const requested = (method: string) =>
    called('request')
      .filter((args) => args.method === method)
      .map(({ path }) => path);

  it('takes a copied link through the app, shows its media over ariel:// and sends it', async () => {
    await open(makeState());
    await click(screen.getByTestId('pc-nav-upload'));
    app.commands.paste_clipboard = () => ({ files: [], text: `이거 봐 ${LINK}` });
    app.commands.extract_sns = () => JOB;
    expect(await keyDown(CTRL_V)).toBe(true);
    expect(called('extract_sns')).toMatchObject([{ url: LINK, job: expect.any(String) }]);
    expect(screen.getByAltText('x_01.jpg')).toHaveAttribute(
      'src',
      `ariel://localhost/${encodeURIComponent('api/v1/sns/jobs/job-a/files/s1/thumbnail')}`,
    );

    // A text without a link is left alone.
    app.commands.paste_clipboard = () => ({ files: [], text: '그냥 글' });
    await keyDown(CTRL_V);
    expect(called('extract_sns')).toHaveLength(1);

    app.commands.upload_bundle = () => new Promise(() => {});
    await click(screen.getByTestId('upload-submit-btn'));
    expect(called('upload_bundle')).toMatchObject([
      {
        files: [],
        snsSources: JSON.stringify([{ jobId: 'job-a', fileIds: ['s1'] }]),
        itemOrder: JSON.stringify([{ kind: 'sns', jobId: 'job-a', fileId: 's1' }]),
      },
    ]);
  });

  it('keeps the connection when a post needs a login, and ends the work of the server on leaving', async () => {
    await open(makeState());
    await click(screen.getByTestId('pc-nav-upload'));
    app.commands.paste_clipboard = () => ({ files: [], text: LINK });
    app.commands.extract_sns = () =>
      Promise.reject({
        status: 401,
        code: 'SNS_AUTH_REQUIRED',
        message: '로그인이 필요한 게시물이에요',
        details: { provider: 'x' },
      });
    await keyDown(CTRL_V);
    expect(screen.getByTestId('sns-error-banner')).toHaveTextContent('설정에서 X 로그인을 연결해 주세요');
    expect(screen.getByTestId('desk-status-pill')).toHaveTextContent('연결됨');

    let finish: (job: unknown) => void = () => {};
    app.commands.extract_sns = () => new Promise((resolve) => (finish = resolve));
    await keyDown(CTRL_V);
    expect(screen.getByTestId('sns-loading')).toBeInTheDocument();
    await click(screen.getByTestId('panel-back-home-btn'));
    const { job } = called('extract_sns')[1]!;
    expect(called('cancel_job')).toEqual([{ job }]);
    // It was done a moment before, so its media has to go as well.
    await act(async () => finish(JOB));
    expect(requested('DELETE')).toEqual(['/api/v1/sns/jobs/job-a']);
  });

  it('logs in through a window of the app and hears of a login that ends later', async () => {
    const off = { connected: false, accountHint: null, updatedAt: null };
    const on = { connected: true, accountHint: 'user_1', updatedAt: Date.UTC(2026, 11, 20, 3) };
    const previous = app.commands.request;
    app.commands.request = (args) => {
      if (args.path === '/api/v1/sns/sessions') return { x: off, pixiv: off };
      if (args.path === '/api/v1/sns/sessions/x') return { x: off, pixiv: on };
      return previous?.(args);
    };
    await open(makeState());
    await click(screen.getByTestId('pc-nav-settings'));
    await openTab('server');
    const card = screen.getByTestId('sns-settings-card');
    // The last card of the tab, below the address of the links.
    expect(card.nextElementSibling).toBeNull();
    expect(card.previousElementSibling).toBe(screen.getByTestId('share-settings-card'));
    expect(screen.queryByText('직접 입력')).toBeNull();

    app.commands.open_sns_login = () => ({ cancelled: true, sessions: null });
    await click(screen.getByRole('button', { name: 'X (Twitter) 로그인' }));
    expect(screen.getByTestId('sns-status-x')).toHaveTextContent('미연결');
    expect(screen.queryByTestId('sns-settings-error')).toBeNull();

    app.commands.open_sns_login = () => ({ cancelled: false, sessions: { x: on, pixiv: off } });
    await click(screen.getByRole('button', { name: 'X (Twitter) 로그인' }));
    expect(called('open_sns_login')).toEqual([{ provider: 'x' }, { provider: 'x' }]);
    expect(screen.getByTestId('sns-status-x')).toHaveTextContent('연결됨');

    await emit('sns-sessions', { x: on, pixiv: on });
    expect(screen.getByTestId('sns-status-pixiv')).toHaveTextContent('연결됨');
    await click(screen.getByRole('button', { name: 'X (Twitter) 연결 해제' }));
    expect(requested('DELETE')).toEqual(['/api/v1/sns/sessions/x']);
    expect(screen.getByTestId('sns-status-x')).toHaveTextContent('미연결');

    app.commands.open_sns_login = () =>
      Promise.reject({ status: 400, code: 'INVALID_SNS_SESSION', message: 'x' });
    await click(screen.getByRole('button', { name: 'X (Twitter) 로그인' }));
    expect(screen.getByTestId('sns-settings-error')).toHaveTextContent('세션 값이 올바르지 않아요');
  });
});

describe('desktop app coming back online', () => {
  const TOTAL = 130;
  const bundle = (index: number) => ({
    ...BUNDLE,
    id: `b${index}`,
    title: `묶음 ${index}`,
    files: [{ ...FILE, id: `f${index}`, bundleId: `b${index}` }],
  });
  const storageRequests = () =>
    called('request').filter(({ path }) => path === '/api/v1/storages').length;
  const bundleRequests = () =>
    called('request')
      .filter(({ path }) => String(path).startsWith('/api/v1/bundles'))
      .map(({ path }) => {
        const query = new URL(String(path), 'http://localhost').searchParams;
        return { limit: Number(query.get('limit')), offset: Number(query.get('offset')) };
      });

  it('reloads the storage and every page the list was unfolded to, without duplicates', async () => {
    let shifted = false;
    app.commands.request = ({ path }) => {
      const url = new URL(String(path), 'http://localhost');
      if (url.pathname !== '/api/v1/bundles') return storageList(STORAGE);
      const limit = Number(url.searchParams.get('limit'));
      const offset = Number(url.searchParams.get('offset'));
      // A bundle added in between moves the later pages by one.
      const start = shifted && offset > 0 ? offset - 1 : offset;
      const count = Math.max(0, Math.min(limit, TOTAL - start));
      return {
        items: Array.from({ length: count }, (_, index) => bundle(start + index)),
        total: TOTAL,
        limit,
        offset,
      };
    };
    await open(makeState());
    await click(screen.getByTestId('pc-nav-download'));
    await click(screen.getByTestId('download-load-more-btn'));
    expect(screen.getAllByTestId(/^bundle-card-/)).toHaveLength(100);

    await emit('state', makeState({ online: false }));
    const storageBefore = storageRequests();
    app.calls.length = 0;
    expect(bundleRequests()).toEqual([]);

    shifted = true;
    await emit('state', makeState({ online: true }));
    expect(bundleRequests()).toEqual([
      { limit: 50, offset: 0 },
      { limit: 50, offset: 50 },
      { limit: 50, offset: 100 },
    ]);
    expect(storageRequests()).toBe(1);
    expect(storageBefore).toBeGreaterThan(0);
    expect(screen.getAllByTestId(/^bundle-card-/)).toHaveLength(TOTAL);
    expect(screen.queryByTestId('download-load-more-btn')).not.toBeInTheDocument();

    // Staying online asks for nothing more.
    app.calls.length = 0;
    await emit('state', makeState({ online: true, deviceName: '새 이름' }));
    expect(called('request')).toEqual([]);
  });

  it('reloads only the first page of a list that was not unfolded', async () => {
    await open(makeState());
    await click(screen.getByTestId('pc-nav-download'));
    await emit('state', makeState({ online: false }));
    app.calls.length = 0;
    await emit('state', makeState({ online: true }));
    expect(bundleRequests()).toEqual([{ limit: 50, offset: 0 }]);
    expect(storageRequests()).toBe(1);
  });

  it('refreshes only the storage on another screen, and the list too after it failed', async () => {
    let used = 3;
    let failing = false;
    app.commands.request = ({ path }) => {
      if (String(path).startsWith('/api/v1/bundles')) {
        if (failing) return Promise.reject({ status: 0, code: 'OFFLINE', message: '연결 실패' });
        return { items: [BUNDLE], total: 1, limit: 50, offset: 0 };
      }
      return storageList({ ...STORAGE, usedBytes: used });
    };
    await open(makeState());
    expect(screen.getByTestId('pc-storage-gauge')).toHaveTextContent('3 B / 100 B');

    await emit('state', makeState({ online: false }));
    app.calls.length = 0;
    used = 50;
    await emit('state', makeState({ online: true }));
    expect(screen.getByTestId('pc-storage-gauge')).toHaveTextContent('50 B / 100 B');
    expect(bundleRequests()).toEqual([]);

    failing = true;
    await emit('state', makeState({ online: false }));
    await click(screen.getByTestId('pc-nav-upload'));
    await click(screen.getByTestId('panel-back-home-btn'));
    await emit('state', makeState({ online: false }));
    failing = false;
    app.calls.length = 0;
    await emit('state', makeState({ online: true }));
    expect(bundleRequests()).toEqual([{ limit: 50, offset: 0 }]);
  });

  it('asks nothing while the device is not approved', async () => {
    await open(makeState({ status: 'PENDING', online: false }));
    await emit('state', makeState({ status: 'PENDING', online: true }));
    expect(called('request')).toEqual([]);
  });

  it('keeps the load-more button usable when online recovery overlaps with loading more', async () => {
    let finishLoadMore: (value: unknown) => void = () => {};
    let loadMoreCalls = 0;
    app.commands.request = ({ path }) => {
      const url = new URL(String(path), 'http://localhost');
      if (url.pathname !== '/api/v1/bundles') return storageList(STORAGE);
      const limit = Number(url.searchParams.get('limit'));
      const offset = Number(url.searchParams.get('offset'));
      if (offset === 50 && loadMoreCalls === 0) {
        loadMoreCalls += 1;
        return new Promise((resolve) => {
          finishLoadMore = resolve;
        });
      }
      const count = Math.max(0, Math.min(limit, TOTAL - offset));
      return {
        items: Array.from({ length: count }, (_, index) => bundle(offset + index)),
        total: TOTAL,
        limit,
        offset,
      };
    };
    await open(makeState());
    await click(screen.getByTestId('pc-nav-download'));
    const loadMoreBtn = screen.getByTestId('download-load-more-btn');
    fireEvent.click(loadMoreBtn);
    await waitFor(() => expect(loadMoreBtn).toBeDisabled());

    await emit('state', makeState({ online: false }));
    await emit('state', makeState({ online: true }));
    expect(screen.getByTestId('download-load-more-btn')).toBeEnabled();

    // Settling the stale load-more response must not lock or overwrite the recovered list.
    await act(async () => {
      finishLoadMore({ items: [], total: TOTAL, limit: 50, offset: 50 });
    });
    expect(screen.getByTestId('download-load-more-btn')).toBeEnabled();
    await click(screen.getByTestId('download-load-more-btn'));
    expect(screen.getAllByTestId(/^bundle-card-/)).toHaveLength(100);
  });
});

describe('desktop app settings', () => {
  it('switches automatic receiving and walks through an update', async () => {
    await open(makeState());
    await click(screen.getByTestId('pc-nav-settings'));
    await click(screen.getByRole('switch', { name: '직접 전송 자동 수신' }));
    await click(screen.getByRole('switch', { name: '시스템 시작 시 실행' }));
    expect(called('set_auto_receive')).toEqual([{ enabled: true }]);
    expect(called('set_launch_at_startup')).toEqual([{ enabled: true }]);

    const release = { version: '1.1.0', changelog: '개선', size: 100 };
    await emit('state', makeState({ update: { ...IDLE, release } }));
    await click(screen.getByText('지금 업데이트'));
    expect(called('download_update')).toHaveLength(1);
    const loading = { ...IDLE, release, phase: 'downloading', moved: 42, total: 100 } as const;
    await emit('state', makeState({ update: loading }));
    expect(screen.getByTestId('desk-update-card')).toHaveTextContent('다운로드 중 42%');
    await click(screen.getByText('다운로드 취소'));
    expect(called('cancel_job')).toEqual([{ job: 'update' }]);
    await emit('state', makeState({ update: { ...IDLE, release, phase: 'ready' } }));
    await click(screen.getByText('설치하기'));
    expect(called('install_update')).toHaveLength(1);
  });

  it('sorts its cards into three tabs and starts each one at its top', async () => {
    await open(makeState({ quickSend: makeQuickSend() }));
    await click(screen.getByTestId('pc-nav-settings'));
    const body = () => {
      const open = document.querySelectorAll('.tab-slide-page:not([aria-hidden]):not([inert])');
      expect(open).toHaveLength(1);
      return open[0]!.querySelector('.desk-panel-body')!;
    };
    const kickers = () =>
      [...body().querySelectorAll('.inner-card > .section-kicker')].map((item) => item.textContent);
    const tabs = within(screen.getByRole('tablist')).getAllByRole('tab');
    expect(tabs.map((tab) => tab.textContent)).toEqual(['일반', '단축키', '서버']);
    expect(screen.getByRole('tablist')).toHaveClass('settings-tabs', 'cols-3');
    // The tabs stay in place while the cards scroll.
    expect(body()).not.toContainElement(screen.getByRole('tablist'));
    expect(screen.getByTestId('settings-tab-general')).toHaveAttribute('aria-selected', 'true');
    expect(kickers()).toEqual([
      'DIRECT TRANSFER',
      'VIDEO STREAMING',
      'SYSTEM',
      'QUICK SEND',
      'APP UPDATE',
    ]);

    body().scrollTop = 120;
    await openTab('shortcuts');
    expect(screen.getByTestId('settings-tab-shortcuts')).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByTestId('settings-tab-general')).toHaveAttribute('aria-selected', 'false');
    expect(body().scrollTop).toBe(0);
    expect(kickers()).toEqual(['CLIPBOARD', 'BROWSER']);
    expect(within(body() as HTMLElement).queryByRole('switch')).toBeNull();

    await openTab('server');
    expect(body()).toContainElement(screen.getByTestId('storage-settings-card'));
    expect(screen.getByTestId('storage-settings-card').nextElementSibling).toBe(
      screen.getByTestId('share-settings-card'),
    );
    expect(screen.getByTestId('share-settings-card').nextElementSibling).toBe(
      screen.getByTestId('sns-settings-card'),
    );

    // Coming back to a scrolled tab starts at its top again.
    await openTab('general');
    expect(body().scrollTop).toBe(0);
  });

  it('opens the server tab for the address of the links, and asks for it only once', async () => {
    const previous = app.commands.request;
    app.commands.request = (args) =>
      args.path === '/api/v1/share-address'
        ? makeShareAddress({ defaultUrl: null, url: null })
        : previous?.(args);
    await open(makeState());
    await click(screen.getByTestId('pc-nav-download'));
    await click(screen.getByTestId('bundle-more-btn-b1'));
    await click(screen.getByTestId('bundle-share-btn-b1'));
    await click(screen.getByTestId('alert-confirm-btn'));
    expect(screen.getByTestId('settings-tab-server')).toHaveAttribute('aria-selected', 'true');
    expect(await screen.findByTestId('share-address-input')).toHaveFocus();

    await openTab('general');
    await openTab('server');
    expect(await screen.findByTestId('share-address-default')).toBeInTheDocument();
    expect(screen.queryByTestId('share-address-input')).toBeNull();
  });
});

describe('desktop app quick send settings', () => {
  const ROWS = [
    { id: 'desk-quick-send', field: 'shortcut', key: 'O', label: '다른 기기에 전송' },
    { id: 'desk-quick-save', field: 'saveShortcut', key: 'P', label: '지금 기기에 저장' },
    {
      id: 'desk-browser-send',
      field: 'browserSendShortcut',
      key: 'G',
      label: '현재 페이지의 미디어를 다른 기기에 전송',
    },
    {
      id: 'desk-browser-save',
      field: 'browserSaveShortcut',
      key: 'Y',
      label: '현재 페이지의 미디어를 지금 기기에 저장',
    },
  ];
  const DUPLICATE = '다른 단축키와 같은 조합은 쓸 수 없어요.';
  const toggle = () => screen.getByRole('switch', { name: '빠른 전송 단축키 사용' });
  const press = (code: string, keys: KeyboardEventInit = { ctrlKey: true, altKey: true }) =>
    act(async () => {
      fireEvent.keyDown(window, { code, ...keys });
    });
  const openSettings = async (changes: Partial<DesktopState> = {}) => {
    const state = makeState({
      osMenu: { supported: true, platform: 'windows', enabled: false },
      quickSend: makeQuickSend(),
      ...changes,
    });
    const change = keepQuickSend(state);
    await open(state);
    await click(screen.getByTestId('pc-nav-settings'));
    return change;
  };

  it('can only be switched on with a device to send to, and goes off without one', async () => {
    await openSettings();
    const card = screen.getByTestId('desk-quick-send-card');
    expect(card).toHaveTextContent('단축키를 통해 클립보드와 브라우저에서 미디어를 추출 및 전송');
    const target = screen.getByLabelText('직접 전송 단축키로 보낼 기기');
    expect(target).toBe(screen.getByTestId('desk-quick-send-target'));

    await click(toggle());
    expect(within(card).getByRole('alert')).toHaveTextContent('대상 기기를 먼저 선택해 주세요');
    expect(called('set_quick_send')).toEqual([]);
    expect(toggle()).toHaveAttribute('aria-checked', 'false');

    await act(async () => {
      fireEvent.change(target, { target: { value: 'dev-phone' } });
    });
    expect(within(card).queryByRole('alert')).toBeNull();
    await click(toggle());
    expect(called('set_quick_send').at(-1)).toEqual(
      makeQuickSend({ enabled: true, targetDeviceId: 'dev-phone', targetDeviceName: '내 갤럭시' }),
    );
    expect(toggle()).toHaveAttribute('aria-checked', 'true');

    await act(async () => {
      fireEvent.change(target, { target: { value: '' } });
    });
    expect(called('set_quick_send').at(-1)).toEqual(makeQuickSend());
    expect(toggle()).toHaveAttribute('aria-checked', 'false');
  });

  it('shows the default shortcuts of an app that does not name them', async () => {
    await openSettings({ quickSend: undefined });
    await openTab('shortcuts');
    for (const { id, key } of ROWS) {
      expect(screen.getByTestId(`${id}-shortcut`)).toHaveTextContent(`Ctrl + Alt + ${key}`);
    }
  });

  it.each(ROWS)('changes $field while quick send is off', async ({ id, field, label }) => {
    await openSettings();
    await openTab('shortcuts');
    const record = screen.getByTestId(`${id}-record`);
    expect(record).toHaveAccessibleName(`${label} 단축키 변경`);
    expect(record.closest('.desk-row')).toHaveTextContent(label);
    await click(record);
    expect(screen.getByTestId(`${id}-shortcut`)).toHaveTextContent('Esc 취소');
    await press('KeyK');
    expect(called('set_quick_send')).toEqual([
      makeQuickSend({ [field]: 'CommandOrControl+Alt+K' }),
    ]);
    expect(screen.getByTestId(`${id}-shortcut`)).toHaveTextContent('Ctrl + Alt + K');
    expect(called('suspend_quick_send')).toEqual([{ suspended: true }, { suspended: false }]);
  });

  it.each([
    { id: 'desk-quick-save', code: 'KeyG', card: 'clipboard', other: 'browser' },
    { id: 'desk-browser-send', code: 'KeyO', card: 'browser', other: 'clipboard' },
    { id: 'desk-browser-save', code: 'KeyG', card: 'browser', other: 'clipboard' },
  ])('refuses a taken shortcut for $id inside its card', async ({ id, code, card, other }) => {
    await openSettings();
    await openTab('shortcuts');
    await click(screen.getByTestId(`${id}-record`));
    await press(code);
    const shown = screen.getByTestId(`desk-${card}-shortcuts-card`);
    expect(within(shown).getByRole('alert')).toHaveTextContent(DUPLICATE);
    expect(
      within(screen.getByTestId(`desk-${other}-shortcuts-card`)).queryByRole('alert'),
    ).toBeNull();
    expect(called('set_quick_send')).toEqual([]);

    // Its own shortcut is not taken, and the next try starts without the error.
    await click(screen.getByTestId(`${id}-record`));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('shows a refusal of the app in the card of the changed shortcut', async () => {
    await openSettings();
    app.commands.set_quick_send = () =>
      Promise.reject({ status: 0, code: 'SHORTCUT', message: '이미 사용 중인 단축키입니다' });
    await openTab('shortcuts');
    await click(screen.getByTestId('desk-browser-save-record'));
    await press('KeyK');
    expect(
      within(screen.getByTestId('desk-browser-shortcuts-card')).getByRole('alert'),
    ).toHaveTextContent('이미 사용 중인 단축키입니다');
    expect(screen.getAllByRole('alert')).toHaveLength(1);
  });

  it('forgets a recording and an error when another tab opens', async () => {
    await openSettings();
    await openTab('shortcuts');
    await click(screen.getByTestId('desk-quick-save-record'));
    await press('KeyO');
    expect(screen.getByRole('alert')).toBeInTheDocument();
    await openTab('general');
    await openTab('shortcuts');
    expect(screen.queryByRole('alert')).toBeNull();

    await click(screen.getByTestId('desk-browser-send-record'));
    await openTab('server');
    expect(called('suspend_quick_send').at(-1)).toEqual({ suspended: false });
    await press('KeyK');
    expect(called('set_quick_send')).toEqual([]);
    await openTab('shortcuts');
    expect(screen.getByTestId('desk-browser-send-record')).toHaveTextContent('변경');
    await openTab('general');
    await click(toggle());
    expect(screen.getByRole('alert')).toBeInTheDocument();
    await openTab('server');
    await openTab('general');
    expect(within(screen.getByTestId('desk-quick-send-card')).queryByRole('alert')).toBeNull();
  });

  it('compares shortcuts by their keys, not by how they are written', () => {
    expect(isSameShortcut('CommandOrControl+Shift+Alt+D', 'Ctrl+Alt+Shift+d', 'windows')).toBe(true);
    expect(isSameShortcut('CommandOrControl+Alt+D', 'Ctrl+Alt+D', 'macos')).toBe(false);
    expect(isSameShortcut('CommandOrControl+Alt+D', 'CommandOrControl+Alt+O')).toBe(false);
  });
});

describe('desktop app transfer list', () => {
  it('shows three-column B-variant lobby buttons and pending badge only when approved', async () => {
    const pending = [makeTransfer('p1'), makeTransfer('p2')];
    await open(makeState({ pending }));
    await click(screen.getByTestId('panel-back-home-btn'));
    expect(screen.getByTestId('pc-nav-direct')).toBeInTheDocument();
    expect(screen.getByTestId('pc-nav-transfers')).toHaveTextContent('전송 목록');
    expect(screen.getByTestId('pc-nav-settings')).toBeInTheDocument();
    expect(screen.getByTestId('pc-inbox-badge')).toHaveTextContent('2');

    await emit('state', makeState({ status: 'PENDING', pending }));
    expect(screen.queryByTestId('pc-inbox-badge')).toBeNull();
  });

  it('stays shut and does not query the server while unapproved', async () => {
    await open(makeState({ status: 'PENDING', pending: [makeTransfer('p1')] }));
    await click(screen.getByTestId('panel-back-home-btn'));
    await click(screen.getByTestId('pc-nav-transfers'));
    expect(screen.queryByRole('tablist')).toBeNull();
    expect(screen.getByTestId('pc-lobby-panel')).toBeInTheDocument();
    const asked = called('request').map(({ path }) => String(path));
    expect(asked.some((path) => path.includes('/inbox') || path.includes('/shares'))).toBe(false);
  });

  it('opens the links first unless a transfer waits, and shows both counts', async () => {
    const share = makeShare();
    const previous = app.commands.request;
    app.commands.request = (args) =>
      args.path === '/api/v1/shares' ? { items: [share], now: Date.now() } : previous?.(args);

    await open(makeState({ online: false, pending: [makeTransfer('p1')] }));
    await click(screen.getByTestId('panel-back-home-btn'));
    await click(screen.getByTestId('pc-nav-transfers'));
    expect(screen.getByTestId('transfer-tab-share')).toHaveAttribute('aria-selected', 'true');

    await emit('state', makeState({ pending: [makeTransfer('p1')] }));
    await click(screen.getByTestId('panel-back-home-btn'));
    await click(screen.getByTestId('pc-nav-transfers'));
    expect(screen.getByTestId('transfer-tab-receive')).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByTestId('transfer-tab-receive')).toHaveTextContent('수신1');
    expect(screen.getByTestId('transfer-tab-share')).toHaveTextContent('공유1');
    await click(screen.getByTestId('transfer-tab-share'));
    expect(screen.getByTestId(`share-card-${share.id}`)).toBeInTheDocument();
    expect(screen.getByTestId('pc-speech-bubble')).toHaveTextContent('지금 밖으로 열어 둔 링크예요.');
  });

  it('shows the address of the links to an approved device only', async () => {
    const previous = app.commands.request;
    app.commands.request = (args) =>
      args.path === '/api/v1/share-address' ? makeShareAddress() : previous?.(args);
    await open(makeState({ status: 'PENDING' }));
    await click(screen.getByTestId('panel-back-home-btn'));
    await click(screen.getByTestId('pc-nav-settings'));
    expect(screen.queryByTestId('desk-settings-panel')).toBeNull();
    expect(called('request')).toEqual([]);
    await emit('state', makeState());
    await click(screen.getByTestId('pc-nav-settings'));
    await openTab('server');
    expect(await screen.findByTestId('share-default-url')).toBeInTheDocument();
  });

  it('renders pending transfers and read-only expandable history, and accepts/rejects items', async () => {
    const now = Date.now();
    let inboxData: {
      pending: DirectTransferDto[];
      history: DirectTransferDto[];
      historyLimit: number;
    } = {
      pending: [
        {
          ...makeTransfer('p1'),
          senderName: 'Galaxy Tab S9',
          createdAt: now - 600_000,
          expiresAt: now + 71 * 3600 * 1000,
          completedAt: null,
        },
        {
          ...makeTransfer('p2'),
          senderName: 'Galaxy S25 Ultra',
          createdAt: now - 3600_000,
          expiresAt: now + 69 * 3600 * 1000,
          completedAt: null,
        },
      ],
      history: [
        {
          ...makeTransfer('h1'),
          senderName: 'Pixel 9 Pro',
          status: 'RECEIVED' as const,
          fileCount: 2,
          totalSize: 1024,
          completedAt: now - 7200_000,
          files: [
            {
              id: 'hf1',
              transferId: 'h1',
              originalName: 'photo.png',
              mimeType: 'image/png',
              size: 512,
              sha256: '',
              hasThumbnail: false,
              width: null,
              height: null,
              sortOrder: 0,
              createdAt: 1,
              downloadUrl: '',
              thumbnailUrl: null,
            },
            {
              id: 'hf2',
              transferId: 'h1',
              originalName: 'notes.pdf',
              mimeType: 'application/pdf',
              size: 512,
              sha256: '',
              hasThumbnail: false,
              width: null,
              height: null,
              sortOrder: 1,
              createdAt: 1,
              downloadUrl: '',
              thumbnailUrl: null,
            },
          ],
        },
      ],
      historyLimit: 50,
    };

    const prevRequest = app.commands.request;
    app.commands.request = (args) => {
      if (String(args.path).includes('/direct-transfers/inbox')) return inboxData;
      return prevRequest?.(args);
    };
    app.commands.accept_transfer = ({ id }) => {
      const target = inboxData.pending.find((it) => it.id === id)!;
      inboxData = {
        ...inboxData,
        pending: inboxData.pending.filter((it) => it.id !== id),
        history: [{ ...target, status: 'RECEIVED', completedAt: now }, ...inboxData.history],
      };
      return target.fileCount;
    };
    app.commands.reject_transfer = ({ id }) => {
      const target = inboxData.pending.find((it) => it.id === id)!;
      inboxData = {
        ...inboxData,
        pending: inboxData.pending.filter((it) => it.id !== id),
        history: [{ ...target, status: 'REJECTED', completedAt: now }, ...inboxData.history],
      };
    };

    await open(makeState({ pending: inboxData.pending }));
    await click(screen.getByTestId('panel-back-home-btn'));
    await click(screen.getByTestId('pc-nav-transfers'));

    await waitFor(() => expect(screen.getByTestId('inbox-pending-card-p1')).toBeInTheDocument());
    expect(screen.getByTestId('transfer-tab-receive')).toHaveTextContent('수신2');
    expect(screen.getByTestId('inbox-save-chip')).toHaveTextContent('Downloads / ArielDrop');

    // Expand read-only history card and verify no download buttons appear in history
    const historyCard = screen.getByTestId('inbox-history-card-h1');
    expect(historyCard).toHaveTextContent('수신 완료');
    expect(historyCard).toHaveTextContent('photo.png');
    expect(historyCard).toHaveTextContent('외 1개');
    expect(within(historyCard).queryByText('수신하기')).toBeNull();
    await click(historyCard);
    expect(historyCard.className).toContain('open');
    expect(historyCard).toHaveTextContent('notes.pdf');

    // Accept p1 -> moves to history
    await click(screen.getByTestId('inbox-accept-btn-p1'));
    await waitFor(() => expect(screen.queryByTestId('inbox-pending-card-p1')).toBeNull());
    expect(screen.getByTestId('inbox-history-card-p1')).toHaveTextContent('수신 완료');

    // Reject p2 -> moves to history
    await click(screen.getByTestId('inbox-reject-btn-p2'));
    await waitFor(() => expect(screen.queryByTestId('inbox-pending-card-p2')).toBeNull());
    expect(screen.getByTestId('inbox-history-card-p2')).toHaveTextContent('거절됨');
  });

  it('switches the desktop app to the mobile layout on portrait viewports and preserves DeskFrame state', async () => {
    const originalMatchMedia = window.matchMedia;
    let portrait = true;
    const listeners = new Set<() => void>();
    window.matchMedia = vi.fn().mockImplementation((query: string) => ({
      get matches() {
        return query === MOBILE_MEDIA_QUERY ? portrait : false;
      },
      media: query,
      onchange: null,
      addEventListener: (_event: string, listener: () => void) => listeners.add(listener),
      removeEventListener: (_event: string, listener: () => void) => listeners.delete(listener),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }));

    try {
      await open(
        makeState({
          pending: [makeTransfer('p-portrait')],
          update: {
            phase: 'idle',
            release: { version: '1.12.0', changelog: '세로 레이아웃', size: 1 },
            moved: 0,
            total: 0,
            error: null,
          },
        }),
      );
      await click(screen.getByTestId('panel-back-home-btn'));

      expect(screen.getByTestId('mobile-lobby-top')).toBeInTheDocument();
      expect(screen.getByTestId('desk-status-pill')).toHaveTextContent('연결됨');
      expect(screen.queryByTestId('mobile-private-badge')).toBeNull();
      expect(screen.queryByTestId('mobile-header-devices-btn')).toBeNull();
      expect(screen.getByTestId('mobile-inbox-badge')).toHaveTextContent('1');
      expect(screen.getByTestId('mobile-update-dot')).toBeInTheDocument();

      // Open connection screen, edit server address, then resize to landscape PC and back.
      await click(screen.getByTestId('desk-status-pill'));
      const panel = screen.getByTestId('desk-connection-panel');
      expect(panel).toHaveClass('mobile-panel');
      await click(screen.getByRole('button', { name: /고급 설정/ }));
      const serverInput = screen.getByLabelText('서버 주소');
      fireEvent.change(serverInput, { target: { value: 'https://edited.example.com:10000' } });

      act(() => {
        portrait = false;
        listeners.forEach((fn) => fn());
      });
      expect(screen.getByTestId('desk-connection-panel')).toHaveClass('pc-panel-card');
      expect(screen.getByLabelText('서버 주소')).toHaveValue('https://edited.example.com:10000');

      act(() => {
        portrait = true;
        listeners.forEach((fn) => fn());
      });
      expect(screen.getByTestId('desk-connection-panel')).toHaveClass('mobile-panel');
      expect(screen.getByLabelText('서버 주소')).toHaveValue('https://edited.example.com:10000');

      // Open transfer list receive tab in portrait mode and verify inbox content renders.
      const prevRequest = app.commands.request;
      const pendingTransfer = makeTransfer('p-portrait');
      app.commands.request = (args) => {
        if (String(args.path).includes('/direct-transfers/inbox')) {
          return {
            pending: [pendingTransfer],
            history: [{ ...makeTransfer('h-portrait'), status: 'RECEIVED', completedAt: 3 }],
            historyLimit: 50,
          };
        }
        return prevRequest?.(args);
      };
      await click(screen.getByTestId('panel-back-home-btn'));
      await click(screen.getByTestId('mobile-nav-transfers'));
      await waitFor(() => expect(screen.getByTestId('desk-inbox-panel')).toHaveClass('mobile-panel'));
      expect(screen.getByTestId('desk-inbox-list')).toBeInTheDocument();
      expect(screen.getByTestId('inbox-pending-card-p-portrait')).toBeInTheDocument();
      expect(screen.getByTestId('inbox-history-card-h-portrait')).toBeInTheDocument();
    } finally {
      window.matchMedia = originalMatchMedia;
    }
  });

  it('toggles OS menu, configures quick-send shortcut, and routes external intake files', async () => {
    expect(
      eventToAccelerator(
        { code: 'KeyD', ctrlKey: true, metaKey: false, altKey: true, shiftKey: true },
        'windows',
      ),
    ).toBe('CommandOrControl+Alt+Shift+D');
    expect(
      eventToAccelerator(
        { code: 'KeyD', ctrlKey: false, metaKey: false, altKey: false, shiftKey: false },
        'windows',
      ),
    ).toBeNull();
    expect(formatShortcutLabel('CommandOrControl+Shift+Alt+D', 'macos')).toBe('⌘ + ⇧ + ⌥ + D');
    expect(formatShortcutLabel('CommandOrControl+Shift+Alt+D', 'windows')).toBe(
      'Ctrl + Shift + Alt + D',
    );

    const baseState = makeState({
      osMenu: { supported: true, platform: 'windows', enabled: false },
      quickSend: makeQuickSend({
        shortcut: 'CommandOrControl+Shift+Alt+D',
        saveShortcut: 'CommandOrControl+Shift+Alt+S',
      }),
      quickSendError: null,
    });
    const prevRequest = app.commands.request;
    app.commands.request = (args) => {
      if (String(args.path).includes('/direct-transfers/targets')) {
        return {
          items: [
            {
              id: 'dev-phone',
              name: '내 갤럭시',
              deviceType: 'mobile',
              model: 'SM-S928N',
              directReceiveEnabled: true,
            },
          ],
        };
      }
      return prevRequest?.(args);
    };

    let currentState = baseState;
    app.commands.get_state = () => currentState;
    app.commands.set_os_menu = ({ enabled }) => {
      currentState = {
        ...currentState,
        osMenu: { supported: true, platform: 'windows', enabled: Boolean(enabled) },
      };
      app.emit('state', currentState);
    };
    app.commands.set_quick_send = (args) => {
      currentState = {
        ...currentState,
        quickSend: { ...(args as unknown as DesktopQuickSend) },
      };
      app.emit('state', currentState);
    };

    await open(currentState);
    await click(screen.getByTestId('pc-nav-settings'));
    await waitFor(() => expect(screen.getByTestId('desk-os-menu-row')).toBeInTheDocument());

    await click(screen.getByRole('switch', { name: '탐색기 우클릭 메뉴 등록' }));
    expect(app.calls.some(([cmd, args]) => cmd === 'set_os_menu' && args.enabled === true)).toBe(
      true,
    );

    await waitFor(() =>
      expect(screen.getByRole('option', { name: '내 갤럭시' })).toBeInTheDocument(),
    );
    fireEvent.change(screen.getByTestId('desk-quick-send-target'), {
      target: { value: 'dev-phone' },
    });
    await waitFor(() =>
      expect(
        app.calls.some(
          ([cmd, args]) =>
            cmd === 'set_quick_send' &&
            args.targetDeviceId === 'dev-phone' &&
            args.targetDeviceName === '내 갤럭시',
        ),
      ).toBe(true),
    );

    await openTab('shortcuts');
    await click(screen.getByTestId('desk-quick-send-record'));
    fireEvent.keyDown(screen.getByTestId('desk-quick-send-record'), {
      code: 'KeyK',
      ctrlKey: true,
      shiftKey: true,
    });
    await waitFor(() => {
      expect(screen.getByTestId('desk-quick-send-shortcut')).toHaveTextContent('Ctrl + Shift + K');
      expect(screen.getByTestId('desk-quick-save-shortcut')).toHaveTextContent(
        'Ctrl + Shift + Alt + S',
      );
      expect(screen.getByTestId('desk-quick-save-record')).toBeEnabled();
    });

    // Recording the same shortcut for save surfaces the duplicate shortcut error banner.
    await click(screen.getByTestId('desk-quick-save-record'));
    fireEvent.keyDown(window, {
      code: 'KeyK',
      ctrlKey: true,
      shiftKey: true,
    });
    await waitFor(() =>
      expect(
        screen.getByText('다른 단축키와 같은 조합은 쓸 수 없어요.'),
      ).toBeInTheDocument(),
    );

    // Recording a distinct shortcut updates the save shortcut cleanly.
    await click(screen.getByTestId('desk-quick-save-record'));
    fireEvent.keyDown(window, {
      code: 'KeyS',
      ctrlKey: true,
      shiftKey: true,
    });
    await waitFor(() => {
      expect(screen.getByTestId('desk-quick-save-shortcut')).toHaveTextContent('Ctrl + Shift + S');
      expect(
        screen.queryByText('다른 단축키와 같은 조합은 쓸 수 없어요.'),
      ).not.toBeInTheDocument();
    });

    await openTab('general');
    await click(screen.getByRole('switch', { name: '빠른 전송 단축키 사용' }));
    await waitFor(() =>
      expect(
        app.calls.some(([cmd, args]) => cmd === 'set_quick_send' && args.enabled === true),
      ).toBe(true),
    );

    // External intake for upload opens UploadPanel with the handed-off file.
    act(() => {
      app.emit('external-files', {
        mode: 'upload',
        files: [{ id: 'ext-1', name: '우클릭파일.txt', mimeType: 'text/plain', size: 12 }],
      });
    });
    await waitFor(() => expect(screen.getByText('우클릭파일.txt')).toBeInTheDocument());

    // While UploadPanel holds an unsaved draft, a cross-mode direct intake does not discard it.
    act(() => {
      app.emit('external-files', {
        mode: 'direct',
        files: [{ id: 'ext-blocked', name: '무시될파일.png', mimeType: 'image/png', size: 10 }],
      });
    });
    expect(screen.getByText('우클릭파일.txt')).toBeInTheDocument();
    expect(
      app.calls.some(
        ([cmd, args]) => cmd === 'forget_files' && Array.isArray(args.ids) && args.ids.includes('ext-blocked'),
      ),
    ).toBe(true);

    // Return home (clearing the upload draft), then external intake for direct opens step 2.
    await click(screen.getByTestId('panel-back-home-btn'));
    act(() => {
      app.emit('external-files', {
        mode: 'direct',
        files: [{ id: 'ext-2', name: '직접전송사진.png', mimeType: 'image/png', size: 34 }],
      });
    });
    await waitFor(() => expect(screen.getByTestId('direct-target-dev-phone')).toBeInTheDocument());

    // Verify take_external_intake was called only once (no listener re-subscription across navigation).
    const intakePollCount = app.calls.filter(([cmd]) => cmd === 'take_external_intake').length;
    expect(intakePollCount).toBe(1);
  });

  it('records and cancels quick-send shortcut without button focus (macOS WebKit)', async () => {
    let currentState = makeState({
      osMenu: { supported: true, platform: 'macos', enabled: false },
      quickSend: makeQuickSend({
        shortcut: 'CommandOrControl+Shift+Alt+D',
        saveShortcut: 'CommandOrControl+Shift+Alt+S',
        targetDeviceId: 'dev-phone',
        targetDeviceName: '내 갤럭시',
      }),
      quickSendError: null,
    });
    const prevRequest = app.commands.request;
    app.commands.request = (args) => {
      if (String(args.path).includes('/direct-transfers/targets')) {
        return {
          items: [
            {
              id: 'dev-phone',
              name: '내 갤럭시',
              deviceType: 'mobile',
              model: 'SM-S928N',
              directReceiveEnabled: true,
            },
          ],
        };
      }
      return prevRequest?.(args);
    };
    app.commands.get_state = () => currentState;
    app.commands.set_quick_send = (args) => {
      currentState = {
        ...currentState,
        quickSend: { ...(args as unknown as DesktopQuickSend) },
      };
      app.emit('state', currentState);
    };

    await open(currentState);
    await click(screen.getByTestId('pc-nav-settings'));
    await openTab('shortcuts');
    await waitFor(() =>
      expect(screen.getByTestId('desk-quick-send-shortcut')).toHaveTextContent('⌘ + ⇧ + ⌥ + D'),
    );

    const recordBtn = () => screen.getByTestId('desk-quick-send-record');
    const clearFocus = () => {
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    };

    // Enter recording mode without button focus (simulates macOS WKWebView button click).
    await click(recordBtn());
    clearFocus();
    expect(recordBtn()).toHaveTextContent('입력 대기');
    expect(screen.getByTestId('desk-quick-send-shortcut')).toHaveTextContent(
      '조합 키와 일반 키를 누르세요 (Esc 취소)',
    );

    // Modifier-only, plain keys, Enter/Space, and repeated keys keep recording active and do not save.
    fireEvent.keyDown(window, { code: 'MetaLeft', key: 'Meta', metaKey: true });
    fireEvent.keyDown(window, { code: 'KeyK', key: 'k' });
    const enterEvent = new KeyboardEvent('keydown', {
      code: 'Enter',
      key: 'Enter',
      bubbles: true,
      cancelable: true,
    });
    const spaceEvent = new KeyboardEvent('keydown', {
      code: 'Space',
      key: ' ',
      bubbles: true,
      cancelable: true,
    });
    act(() => {
      window.dispatchEvent(enterEvent);
      window.dispatchEvent(spaceEvent);
    });
    expect(enterEvent.defaultPrevented).toBe(true);
    expect(spaceEvent.defaultPrevented).toBe(true);
    fireEvent.keyDown(window, { code: 'KeyK', key: 'k', metaKey: true, shiftKey: true, repeat: true });
    expect(recordBtn()).toHaveTextContent('입력 대기');
    expect(app.calls.some(([cmd]) => cmd === 'set_quick_send')).toBe(false);

    // Escape cancels recording by code or by key even when the button does not have focus.
    fireEvent.keyDown(window, { code: 'Escape', key: 'Escape' });
    expect(recordBtn()).toHaveTextContent('변경');
    expect(screen.getByTestId('desk-quick-send-shortcut')).toHaveTextContent('⌘ + ⇧ + ⌥ + D');

    await click(recordBtn());
    clearFocus();
    fireEvent.keyDown(window, { code: '', key: 'Escape' });
    expect(recordBtn()).toHaveTextContent('변경');

    // Clicking outside cancels recording.
    await click(recordBtn());
    clearFocus();
    expect(recordBtn()).toHaveTextContent('입력 대기');
    fireEvent.pointerDown(document.body);
    expect(recordBtn()).toHaveTextContent('변경');

    // Window blur cancels recording.
    await click(recordBtn());
    clearFocus();
    expect(recordBtn()).toHaveTextContent('입력 대기');
    fireEvent.blur(window);
    expect(recordBtn()).toHaveTextContent('변경');

    // Clicking the button itself toggles recording off cleanly (pointerDown inside button does not double-toggle).
    await click(recordBtn());
    expect(recordBtn()).toHaveTextContent('입력 대기');
    fireEvent.pointerDown(recordBtn());
    await click(recordBtn());
    expect(recordBtn()).toHaveTextContent('변경');

    // Valid macOS shortcut combo is captured via window keydown (including Korean IME key) and saved once.
    await click(recordBtn());
    clearFocus();
    fireEvent.keyDown(window, { code: 'KeyK', key: 'ㅏ', metaKey: true, shiftKey: true });
    await waitFor(() => {
      expect(recordBtn()).toHaveTextContent('변경');
      expect(screen.getByTestId('desk-quick-send-shortcut')).toHaveTextContent('⌘ + ⇧ + K');
    });
    const quickSendCalls = app.calls.filter(([cmd]) => cmd === 'set_quick_send');
    expect(quickSendCalls).toHaveLength(1);
    expect(quickSendCalls[0]?.[1]).toMatchObject({ shortcut: 'CommandOrControl+Shift+K' });
    const suspendCalls = app.calls
      .filter(([cmd]) => cmd === 'suspend_quick_send')
      .map(([, args]) => args.suspended);
    expect(suspendCalls.length).toBeGreaterThanOrEqual(2);
    expect(suspendCalls[0]).toBe(true);
    expect(suspendCalls.at(-1)).toBe(false);
  });

  it('shows SYSTEM kicker, opens the direct receive save folder, and uses arrowLeftRight icon on transfer list', async () => {
    await open(makeState());
    const transfersBtn = screen.getByTestId('pc-nav-transfers');
    expect(transfersBtn.querySelector('svg path[d="M8 3 4 7l4 4"]')).not.toBeNull();

    await click(screen.getByTestId('pc-nav-settings'));
    expect(screen.getByTestId('desk-system-card').querySelector('.section-kicker')).toHaveTextContent(
      'SYSTEM',
    );
    await click(screen.getByTestId('desk-open-save-folder-btn'));
    expect(called('open_save_folder')).toEqual([{}]);

    app.commands.open_save_folder = () =>
      Promise.reject({ status: 0, code: 'SYSTEM_ERROR', message: '폴더를 열지 못했습니다' });
    await click(screen.getByTestId('desk-open-save-folder-btn'));
    expect(screen.getByRole('alert')).toHaveTextContent('폴더를 열지 못했습니다');
  });

  it('preserves bundle direct draft on --direct intake and protects failed transfer drafts from --upload intake', async () => {
    app.commands.request = ({ path }) => {
      if (path === '/api/v1/storages') return storageList(STORAGE);
      if (String(path).startsWith('/api/v1/bundles')) return { items: [BUNDLE], total: 1, limit: 50, offset: 0 };
      if (String(path).startsWith('/api/v1/tags')) return { tags: [] };
      if (path === '/api/v1/direct-transfers/targets') {
        return {
          items: [
            {
              id: 'dev-phone',
              name: 'Galaxy S25',
              model: 'SM-S938N',
              directReceiveEnabled: true,
              hasFcmToken: true,
            },
          ],
        };
      }
      return { items: [] };
    };
    app.commands.send_direct = () =>
      Promise.reject({ status: 413, code: 'DIRECT_TRANSFER_STORAGE_EXCEEDED', message: '직접 전송 용량 부족' });

    await open(makeState());
    await click(screen.getByTestId('pc-nav-download'));
    await waitFor(() => expect(screen.getByTestId('bundle-more-btn-b1')).toBeInTheDocument());
    await click(screen.getByTestId('bundle-more-btn-b1'));
    await click(screen.getByTestId('bundle-direct-btn-b1'));
    expect(screen.getByTestId('direct-slide-track')).toHaveClass('step-2');

    // External --direct intake while on bundle direct transfer keeps bundle file and appends external file
    const added = { id: 'ext-1', name: 'added.txt', mimeType: 'text/plain', size: 50 };
    await emit('external-files', { mode: 'direct', files: [added] });
    await click(screen.getByTestId('direct-prev-step-btn'));
    expect(screen.getByTestId('direct-bundle-file-block-f1')).toBeInTheDocument();
    expect(screen.getByText('added.txt')).toBeInTheDocument();

    // Fail the send and verify failed draft still blocks external --upload intake
    await click(screen.getByTestId('direct-next-step-btn'));
    await waitFor(() => expect(screen.getByTestId('direct-send-btn')).toBeEnabled());
    await click(screen.getByTestId('direct-send-btn'));
    await waitFor(() => expect(screen.getByTestId('direct-failed-view')).toBeInTheDocument());

    const uploadCandidate = { id: 'ext-up-1', name: 'blocked.txt', mimeType: 'text/plain', size: 10 };
    await emit('external-files', { mode: 'upload', files: [uploadCandidate] });
    expect(screen.getByTestId('direct-failed-view')).toBeInTheDocument();
    expect(called('forget_files')).toEqual([{ ids: ['ext-up-1'] }]);
  });

  it('returns to the lobby on a single history back after uploading from non-lobby external intake', async () => {
    const uploaded = { ...BUNDLE, id: 'b-ext', title: '외부 업로드 묶음' };
    let uploadedYet = false;
    app.commands.request = ({ path }) => {
      if (path === '/api/v1/storages') return storageList(STORAGE);
      if (String(path).startsWith('/api/v1/bundles')) {
        const items = uploadedYet ? [uploaded, BUNDLE] : [BUNDLE];
        return { items, total: items.length, limit: 50, offset: 0 };
      }
      if (String(path).startsWith('/api/v1/tags')) return { tags: [] };
      return { items: [] };
    };
    app.commands.upload_bundle = () => {
      uploadedYet = true;
      return { bundle: uploaded, evictedBundleIds: [], storage: { ...STORAGE, bundleCount: 2 } };
    };

    await open(makeState());
    await click(screen.getByTestId('pc-nav-download'));
    await waitFor(() => expect(screen.getByTestId('download-panel')).toBeInTheDocument());

    await emit('external-files', {
      mode: 'upload',
      files: [{ id: 'ext-9', name: 'outside.txt', mimeType: 'text/plain', size: 12 }],
    });
    await waitFor(() => expect(screen.getByTestId('upload-panel')).toBeInTheDocument());

    await click(screen.getByTestId('upload-submit-btn'));
    await waitFor(() => expect(screen.getByTestId('download-panel')).toBeInTheDocument());
    expect(screen.getByTestId('bundle-card-b-ext')).toBeInTheDocument();

    await act(async () => {
      window.history.back();
      await new Promise((resolve) => window.setTimeout(resolve, 0));
    });
    await waitFor(() => expect(screen.getByTestId('pc-lobby-panel')).toBeInTheDocument());
    expect(window.location.pathname).toBe('/');
  });
});
