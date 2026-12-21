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
  type DesktopState,
} from '../src/desktop/bridge';
import type { DirectTransferDto } from '../src/types/api';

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
    location: null,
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
  archiveUrl: '/api/v1/bundles/b1/archive',
  files: [FILE],
};
const STORAGE = { usedBytes: 3, maxBytes: 100, availableBytes: 97, bundleCount: 1, fileCount: 1 };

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

beforeEach(() => {
  window.history.replaceState({}, '', '/');
  app.calls.length = 0;
  for (const name of Object.keys(app.commands)) delete app.commands[name];
  app.commands.request = ({ path }) => {
    if (String(path).startsWith('/api/v1/bundles')) {
      return { items: [BUNDLE], total: 1, limit: 50, offset: 0 };
    }
    if (String(path).includes('targets')) {
      return {
        items: [
          { id: 'tab', name: 'Tab', model: null, directReceiveEnabled: true, hasFcmToken: true, lastUsedAt: 1 },
        ],
      };
    }
    return STORAGE;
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
    await click(screen.getByTestId('pc-nav-upload'));
    expect(screen.getByTestId('desk-unapproved-card')).toHaveTextContent('기기 승인이 필요합니다');

    await emit('state', makeState());
    expect(screen.queryByTestId('desk-unapproved-card')).toBeNull();
    expect(called('request').length).toBeGreaterThan(0);

    await emit('state', makeState({ status: 'REVOKED' }));
    expect(screen.getByTestId('desk-connection-panel')).toHaveTextContent('차단된 기기입니다');
    expect(screen.getByTestId('pc-storage-gauge')).toHaveTextContent('용량 확인 중');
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
    await click(screen.getByTestId('upload-submit-btn'));
    const [upload] = called('upload_bundle');
    expect(upload).toMatchObject({ title: '', memo: '', files: ['7', '8'] });
    await emit('job-progress', { job: upload!.job, moved: 35, total: 70 });
    expect(screen.getByTestId('upload-progress-bar')).toHaveAttribute('aria-valuenow', '50');
    await click(screen.getByTestId('upload-cancel-btn'));
    expect(called('cancel_job')).toEqual([{ job: upload!.job }]);
    await act(async () => fail({ status: 0, code: 'UPLOAD_ABORTED', message: '취소했습니다' }));
    expect(screen.getByTestId('upload-submit-btn')).toBeEnabled();

    await click(screen.getByTestId('upload-clear-btn'));
    expect(called('forget_files').flatMap(({ ids }) => ids)).toEqual(['7', '8']);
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
    const location = 'Downloads / ArielDrop / 내 사진.png';
    const saved = makeDownload({ running: false, moved: 3, savedCount: 1, location });
    await emit('state', makeState({ downloads: [saved] }));
    expect(screen.getByText('내 사진.png 저장했어요.')).toBeInTheDocument();
    await click(screen.getByTestId('pc-nav-download'));
    expect(card().getByText(location)).toBeInTheDocument();
    await click(card().getByText('폴더 열기'));
    expect(called('show_download')).toEqual([{ id: 'd1' }]);
    app.commands.show_download = () =>
      Promise.reject({ status: 0, code: 'FILE_MISSING', message: '저장한 파일을 찾을 수 없습니다' });
    await click(card().getByText('폴더 열기'));
    expect(card().getByRole('alert')).toHaveTextContent('저장한 파일을 찾을 수 없습니다');
    expect(card().getByText(location)).toBeInTheDocument();
    app.commands.show_download = () => null;
    await click(card().getByText('폴더 열기'));
    expect(card().queryByRole('alert')).not.toBeInTheDocument();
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
      location: 'D: / 받은 것',
      error: '대상을 찾을 수 없습니다 (404)',
    });
    await emit('state', makeState({ downloads: [partly] }));
    expect(screen.getByText('D: / 받은 것')).toBeInTheDocument();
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
});
