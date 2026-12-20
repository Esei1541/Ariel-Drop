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
import type { DesktopState } from '../src/desktop/bridge';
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

  it('saves shared files through the app and reports a failure on the bundle', async () => {
    await open(makeState());
    await click(screen.getByTestId('pc-nav-download'));
    expect(screen.getByAltText('사진.png')).toHaveAttribute(
      'src',
      'ariel://localhost/api%2Fv1%2Ffiles%2Ff1%2Fthumb',
    );
    await click(screen.getByTestId('file-download-link-f1'));
    await click(screen.getByTestId('bundle-zip-link-b1'));
    expect(called('download')).toEqual([
      { path: FILE.downloadUrl, name: '사진.png' },
      { path: BUNDLE.archiveUrl, name: '여행.zip' },
    ]);
    app.commands.download = () =>
      Promise.reject({ status: 0, code: 'DISK_ERROR', message: '저장 위치에 접근할 수 없습니다' });
    await click(screen.getByTestId('bundle-save-all-btn-b1'));
    expect(screen.getByRole('alert')).toHaveTextContent('저장 위치에 접근할 수 없습니다');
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
