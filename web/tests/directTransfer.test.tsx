import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as apiClient from '../src/api/client';
import { App } from '../src/App';
import { DirectTransferPanel } from '../src/components/DirectTransferPanel';
import { MobileLobbyTop, PcLobbyCorner, PcLobbyPanel } from '../src/components/LobbyView';
import { withRo } from '../src/utils/format';
import { GB, makeStorage } from './storageFixtures';

vi.mock('../src/api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/api/client')>();
  return {
    ...actual,
    fetchDirectTransferTargets: vi.fn(),
    sendDirectTransferWithProgress: vi.fn(),
  };
});

/** Pastes into `target` and tells whether the page took the paste over. */
function paste(target: EventTarget, { files = [], text = '' }: { files?: File[]; text?: string }) {
  const event = new Event('paste', { bubbles: true, cancelable: true });
  Object.defineProperty(event, 'clipboardData', {
    value: {
      items: files.map((file) => ({ kind: 'file', type: file.type, getAsFile: () => file })),
      files,
      getData: (type: string) => (type === 'text/plain' ? text : ''),
    },
  });
  act(() => {
    target.dispatchEvent(event);
  });
  return event.defaultPrevented;
}

describe('withRo Korean particle helper', () => {
  it('appends 로 or 으로 correctly for Hangul and alphanumeric device names', () => {
    expect(withRo('갤럭시')).toBe('갤럭시로');
    expect(withRo('태블릿')).toBe('태블릿으로');
    expect(withRo('구글 픽셀')).toBe('구글 픽셀로'); // ㄹ batchim exception
    expect(withRo('Galaxy Tab S9')).toBe('Galaxy Tab S9로');
    expect(withRo('Galaxy S24')).toBe('Galaxy S24로');
    expect(withRo('Galaxy S21')).toBe('Galaxy S21로'); // 1(일) ㄹ batchim
    expect(withRo('Pixel 7')).toBe('Pixel 7로'); // 7(칠) ㄹ batchim
    expect(withRo('Pixel 8')).toBe('Pixel 8로'); // 8(팔) ㄹ batchim
    expect(withRo('iPad')).toBe('iPad로'); // 패드 no batchim
    expect(withRo('iPhone')).toBe('iPhone으로');
    expect(withRo('MacBook')).toBe('MacBook으로');
    expect(withRo('Galaxy S23')).toBe('Galaxy S23으로'); // 3(삼) ㅁ batchim
  });
});

describe('LobbyView direct transfer overhaul', () => {
  it('renders PC lobby with Upload/Download major tiles and Direct/Transfer/Settings equal-weight buttons, and devices in the corner', () => {
    const onNavigate = vi.fn();
    const onOpenDevices = vi.fn();
    render(
      <>
        <PcLobbyPanel unseenCount={4} onNavigate={onNavigate} />
        <PcLobbyCorner pendingCount={2} onOpenDevices={onOpenDevices} />
      </>,
    );

    expect(screen.getByTestId('pc-nav-upload')).toBeInTheDocument();
    expect(screen.getByTestId('pc-nav-download')).toBeInTheDocument();
    expect(screen.getByTestId('pc-nav-direct')).toHaveTextContent('DIRECT');
    expect(screen.getByTestId('pc-nav-direct')).toHaveTextContent('직접 전송');
    expect(screen.getByTestId('pc-nav-transfers')).toHaveTextContent('TRANSFER');
    expect(screen.getByTestId('pc-nav-transfers')).toHaveTextContent('전송 목록');
    expect(screen.queryByTestId('pc-inbox-badge')).toBeNull();
    expect(screen.getByTestId('pc-nav-devices')).toHaveClass('side-action-btn');
    expect(screen.getByTestId('pc-nav-devices')).toHaveTextContent('기기 관리');
    expect(screen.getByTestId('pc-pending-badge')).toHaveTextContent('2');

    fireEvent.click(screen.getByTestId('pc-nav-direct'));
    expect(onNavigate).toHaveBeenCalledWith('direct');
    fireEvent.click(screen.getByTestId('pc-nav-transfers'));
    expect(onNavigate).toHaveBeenCalledWith('transfers');
    fireEvent.click(screen.getByTestId('pc-nav-devices'));
    expect(onOpenDevices).toHaveBeenCalled();
  });

  it('renders mobile lobby STORAGE inside frosted card and the direct button under the tiles', () => {
    const onNavigate = vi.fn();
    render(
      <MobileLobbyTop
        unseenCount={3}
        storages={[]}
        storage={makeStorage({ usedBytes: 0.5 * GB - 12 * 1024 * 1024 })}
        onPickStorage={vi.fn()}
        onNavigate={onNavigate}
      />,
    );

    const gauge = screen.getByTestId('mobile-storage-gauge');
    expect(gauge).toHaveClass('frosted-panel');
    expect(screen.getByTestId('mobile-private-badge')).toHaveTextContent('Private');
    expect(gauge).toHaveTextContent('STORAGE');
    expect(gauge).toHaveTextContent('500 MB / 30 GB');

    const direct = screen.getByTestId('mobile-nav-direct');
    expect(direct).toHaveTextContent(/^DIRECT직접 전송$/);
    expect(direct.parentElement).toHaveClass('mobile-secondary-row');
    expect(direct.querySelector('.pc-rect-icon-card svg')).toHaveAttribute('stroke-width', '1.8');
    expect(
      screen.getByTestId('mobile-nav-download').compareDocumentPosition(direct) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    fireEvent.click(direct);
    expect(onNavigate).toHaveBeenCalledWith('direct');
  });
});

describe('DirectTransferPanel flow', () => {
  beforeEach(() => {
    vi.mocked(apiClient.fetchDirectTransferTargets).mockResolvedValue({
      items: [
        {
          id: 'dev-tab',
          name: 'Galaxy Tab S9',
          model: 'SM-X710',
          directReceiveEnabled: true,
          hasFcmToken: true,
          lastUsedAt: 1700000000000,
        },
        {
          id: 'dev-phone',
          name: 'Galaxy S24',
          model: 'SM-S921N',
          directReceiveEnabled: false,
          hasFcmToken: true,
          lastUsedAt: 1700000000000,
        },
      ],
    });
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it('selects files, displays target auto-receive status, sends, and shows single Confirm button on success', async () => {
    vi.mocked(apiClient.sendDirectTransferWithProgress).mockResolvedValue({
      transfer: {
        id: 'tx-1',
        senderDeviceId: null,
        senderName: 'Web',
        targetDeviceId: 'dev-tab',
        targetDeviceName: 'Galaxy Tab S9',
        status: 'PENDING',
        totalSize: 12,
        fileCount: 1,
        createdAt: 1700000000000,
        expiresAt: 1700259200000,
        files: [],
      },
      pushStatus: 'sent',
      directStorage: {
        usedBytes: 12,
        maxBytes: 10737418240,
        availableBytes: 10737418228,
        pendingCount: 1,
        ttlSec: 259200,
      },
    });

    const onBackHome = vi.fn();
    render(
      <DirectTransferPanel
        onBackHome={onBackHome}
        onTriggerDialogue={vi.fn()}
      />,
    );

    await waitFor(() => {
      expect(screen.getAllByTestId('direct-target-dev-tab')[0]).toBeInTheDocument();
    });

    expect(screen.getAllByTestId('direct-target-dev-tab')[0]).toHaveTextContent('자동 수신 켜짐');
    expect(screen.getAllByTestId('direct-target-dev-phone')[0]).toHaveTextContent('알림으로 수신');

    // Add a file
    const fileInput = screen.getByTestId('direct-file-input');
    const file = new File(['hello world!'], 'sample.txt', { type: 'text/plain' });
    fireEvent.change(fileInput, { target: { files: [file] } });

    expect(screen.getAllByTestId('direct-file-list')[0]).toHaveTextContent('sample.txt');

    // Move to step 2 and send
    fireEvent.click(screen.getAllByTestId('direct-next-step-btn')[0]!);
    fireEvent.click(screen.getAllByTestId('direct-send-btn')[0]!);

    await waitFor(() => {
      expect(screen.getAllByTestId('direct-success-view')[0]).toBeInTheDocument();
    });

    expect(screen.getAllByTestId('direct-success-title')[0]).toHaveTextContent(
      'Galaxy Tab S9로 파일을 보냈어요.',
    );
    const success = screen.getAllByTestId('direct-success-view')[0]!;
    expect(success).toHaveTextContent('1개12 B');
    expect(success).toHaveTextContent('sample.txt');
    expect(screen.queryByText('더 보내기')).not.toBeInTheDocument();
    expect(screen.getAllByTestId('direct-success-confirm-btn')[0]).toHaveTextContent('확인');

    fireEvent.click(screen.getAllByTestId('direct-success-confirm-btn')[0]!);
    expect(onBackHome).toHaveBeenCalledTimes(1);
  });

  it('shows failure view with retry and back-to-devices on error', async () => {
    vi.mocked(apiClient.sendDirectTransferWithProgress).mockRejectedValueOnce(
      new apiClient.ApiClientError(413, 'DIRECT_TRANSFER_STORAGE_EXCEEDED', '직접 전송 임시 저장 공간(10GB)이 부족해 전송할 수 없습니다.'),
    );

    render(
      <DirectTransferPanel
        onBackHome={vi.fn()}
        onTriggerDialogue={vi.fn()}
      />,
    );

    await waitFor(() => {
      expect(screen.getAllByTestId('direct-target-dev-tab')[0]).toBeInTheDocument();
    });

    const fileInput = screen.getByTestId('direct-file-input');
    fireEvent.change(fileInput, {
      target: { files: [new File(['abc'], 'doc.pdf', { type: 'application/pdf' })] },
    });

    fireEvent.click(screen.getAllByTestId('direct-send-btn')[0]!);

    await waitFor(() => {
      expect(screen.getAllByTestId('direct-failed-view')[0]).toBeInTheDocument();
    });
    expect(screen.getAllByTestId('direct-failed-title')[0]).toHaveTextContent(
      '전송 요청이 실패했어요...',
    );
    expect(screen.getAllByTestId('direct-retry-btn')[0]).toBeInTheDocument();
    expect(screen.getAllByTestId('direct-failed-back-devices-btn')[0]).toBeInTheDocument();
  });

  it('releases swipe drag cleanly when pointerup occurs outside viewport', async () => {
    render(
      <DirectTransferPanel
        onBackHome={vi.fn()}
        onTriggerDialogue={vi.fn()}
      />,
    );

    await waitFor(() => {
      expect(screen.getByTestId('direct-target-dev-tab')).toBeInTheDocument();
    });

    const viewport = screen.getByTestId('direct-swipe-viewport');
    fireEvent(viewport, new MouseEvent('pointerdown', { bubbles: true, button: 0, clientX: 200, clientY: 100 }));
    fireEvent(viewport, new MouseEvent('pointermove', { bubbles: true, clientX: 160, clientY: 100 }));
    expect(viewport).toHaveClass('swiping');

    // Release pointer outside viewport on window
    fireEvent(window, new MouseEvent('pointerup', { bubbles: true, clientX: 160, clientY: 100 }));
    expect(viewport).not.toHaveClass('swiping');

    // Subsequent pointermove without pointerdown must not re-engage swiping
    fireEvent(viewport, new MouseEvent('pointermove', { bubbles: true, clientX: 100, clientY: 100 }));
    expect(viewport).not.toHaveClass('swiping');
  });

  const sendPickedFile = async () => {
    await waitFor(() => {
      expect(screen.getByTestId('direct-target-dev-tab')).toBeInTheDocument();
    });
    fireEvent.change(screen.getByTestId('direct-file-input'), {
      target: { files: [new File(['abc'], 'doc.pdf', { type: 'application/pdf' })] },
    });
    fireEvent.click(screen.getByTestId('direct-next-step-btn'));
    fireEvent.click(screen.getByTestId('direct-target-dev-phone'));
    fireEvent.click(screen.getByTestId('direct-send-btn'));
  };

  /** Keeps a transfer running until the test settles it or the panel aborts it. */
  const holdTransfer = () => {
    let settle = { resolve: () => {}, reject: () => {} };
    vi.mocked(apiClient.sendDirectTransferWithProgress).mockImplementation(
      ({ signal }) =>
        new Promise((resolve, reject) => {
          settle = {
            resolve: () => resolve({} as never),
            reject: () => reject(new apiClient.ApiClientError(0, 'NETWORK_ERROR', '연결 실패')),
          };
          signal?.addEventListener('abort', () =>
            reject(new apiClient.ApiClientError(0, 'UPLOAD_ABORTED', '직접 전송을 취소했습니다.')),
          );
        }),
    );
    return { resolve: () => settle.resolve(), reject: () => settle.reject() };
  };

  const leavingIsConfirmed = () =>
    !window.dispatchEvent(new Event('beforeunload', { cancelable: true }));

  it('replaces the cloud content with the sending view and locks every way out', async () => {
    const transfer = holdTransfer();
    const onBackHome = vi.fn();
    render(<DirectTransferPanel onBackHome={onBackHome} onTriggerDialogue={vi.fn()} />);
    await sendPickedFile();

    expect(screen.getByTestId('direct-sending-view')).toHaveTextContent('전송 중이에요...');
    expect(screen.queryByTestId('direct-swipe-viewport')).toBeNull();
    expect(screen.queryByLabelText('1단계 파일 선택')).toBeNull();
    expect(screen.getByTestId('direct-pc-back-home-btn')).toBeDisabled();
    expect(leavingIsConfirmed()).toBe(true);

    transfer.resolve();
    expect(await screen.findByTestId('direct-success-view')).toBeInTheDocument();
    expect(screen.getByTestId('direct-pc-back-home-btn')).toBeEnabled();
    expect(leavingIsConfirmed()).toBe(false);
    expect(onBackHome).not.toHaveBeenCalled();
  });

  it('returns to the device step with the picks kept when a transfer or a retry is cancelled', async () => {
    const transfer = holdTransfer();
    const onTriggerDialogue = vi.fn();
    render(<DirectTransferPanel onBackHome={vi.fn()} onTriggerDialogue={onTriggerDialogue} />);
    await sendPickedFile();

    const expectDeviceStep = async () => {
      await waitFor(() => {
        expect(screen.getByTestId('direct-slide-track')).toHaveClass('step-2');
      });
      expect(screen.getByTestId('direct-target-dev-phone')).toHaveClass('selected');
      expect(screen.getByText('보낼 파일 1개 (3 B)')).toBeInTheDocument();
      expect(screen.getByTestId('direct-send-btn')).toBeEnabled();
    };
    fireEvent.click(screen.getByTestId('direct-cancel-btn'));
    await expectDeviceStep();
    expect(onTriggerDialogue).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId('direct-send-btn'));
    transfer.reject();
    fireEvent.click(await screen.findByTestId('direct-retry-btn'));
    expect(screen.getByTestId('direct-sending-view')).toBeInTheDocument();
    expect(screen.queryByTestId('direct-failed-view')).toBeNull();
    expect(screen.getByTestId('direct-char-pc')).toHaveAttribute('data-status', 'compose');
    fireEvent.click(screen.getByTestId('direct-cancel-btn'));
    await expectDeviceStep();
    expect(apiClient.sendDirectTransferWithProgress).toHaveBeenCalledTimes(3);
  });

  it('stays on the screen when the logo or browser history is used during a transfer', async () => {
    const transfer = holdTransfer();
    vi.spyOn(apiClient, 'fetchStorages').mockRejectedValue(new Error('unused'));
    vi.spyOn(apiClient, 'fetchBundles').mockRejectedValue(new Error('unused'));
    vi.spyOn(apiClient, 'fetchDevices').mockRejectedValue(new Error('unused'));
    window.history.replaceState({}, '', '/');
    render(<App />);
    fireEvent.click(screen.getByTestId('pc-nav-direct'));
    await sendPickedFile();

    fireEvent.click(screen.getByLabelText('ARIELDROP 홈으로 이동'));
    expect(screen.getByTestId('direct-sending-view')).toBeInTheDocument();
    expect(window.location.pathname).toBe('/direct');

    for (let i = 0; i < 2; i += 1) {
      const moved = new Promise((resolve) =>
        window.addEventListener('popstate', resolve, { once: true }),
      );
      window.history.back();
      await moved;
      await waitFor(() => expect(window.location.pathname).toBe('/direct'));
      expect(screen.getByTestId('direct-sending-view')).toBeInTheDocument();
    }

    transfer.resolve();
    await screen.findByTestId('direct-success-view');
    window.history.back();
    expect(await screen.findByTestId('pc-nav-direct')).toBeInTheDocument();
    expect(window.location.pathname).toBe('/');
  });

  it('adds pasted files on the compose screen and ignores them while sending and after success', async () => {
    const transfer = holdTransfer();
    render(<DirectTransferPanel onBackHome={vi.fn()} onTriggerDialogue={vi.fn()} />);
    await waitFor(() => {
      expect(screen.getByTestId('direct-target-dev-tab')).toBeInTheDocument();
    });

    expect(paste(window, { files: [new File(['a'], 'a.txt', { type: 'text/plain' })] })).toBe(true);
    expect(screen.getByTestId('direct-file-list')).toHaveTextContent('a.txt');
    const capture = new File(['p'], 'image.png', { type: 'image/png' });
    expect(paste(window, { files: [capture] })).toBe(true);
    expect(screen.getByTestId('direct-file-list')).toHaveTextContent(/캡처 \d{4}-\d{2}-\d{2} \d{6}\.png/);

    fireEvent.click(screen.getByTestId('direct-next-step-btn'));
    fireEvent.click(screen.getByTestId('direct-send-btn'));
    await screen.findByTestId('direct-sending-view');
    expect(paste(window, { files: [new File(['b'], 'b.txt')] })).toBe(false);

    transfer.resolve();
    const success = await screen.findByTestId('direct-success-view');
    expect(paste(window, { files: [new File(['c'], 'c.txt')] })).toBe(false);
    expect(success).toHaveTextContent('2개');
    expect(success).not.toHaveTextContent('b.txt');
    expect(success).not.toHaveTextContent('c.txt');
  });

  it('ignores a paste on the failure screen', async () => {
    const transfer = holdTransfer();
    render(<DirectTransferPanel onBackHome={vi.fn()} onTriggerDialogue={vi.fn()} />);
    await sendPickedFile();
    await screen.findByTestId('direct-sending-view');
    transfer.reject();
    const failed = await screen.findByTestId('direct-failed-view');

    expect(paste(window, { files: [new File(['b'], 'b.txt')] })).toBe(false);
    expect(failed).toHaveTextContent('보낼 파일 1개 (3 B)');
  });

  it('reloads the device list when the app comes back online', async () => {
    const panel = (online: boolean) => (
      <DirectTransferPanel onBackHome={vi.fn()} onTriggerDialogue={vi.fn()} online={online} />
    );
    const { rerender } = render(panel(false));
    await waitFor(() => {
      expect(screen.getByTestId('direct-target-dev-tab')).toBeInTheDocument();
    });
    expect(apiClient.fetchDirectTransferTargets).toHaveBeenCalledTimes(1);

    rerender(panel(true));
    await waitFor(() => {
      expect(apiClient.fetchDirectTransferTargets).toHaveBeenCalledTimes(2);
    });

    rerender(panel(true));
    rerender(panel(false));
    await waitFor(() => {
      expect(screen.getByTestId('direct-target-dev-tab')).toBeInTheDocument();
    });
    expect(apiClient.fetchDirectTransferTargets).toHaveBeenCalledTimes(2);
    rerender(panel(true));
    await waitFor(() => {
      expect(apiClient.fetchDirectTransferTargets).toHaveBeenCalledTimes(3);
    });
  });

  it('shows a dashed card with a spinner while the devices are loading', async () => {
    let answer: (list: { items: [] }) => void = () => {};
    vi.mocked(apiClient.fetchDirectTransferTargets).mockReturnValueOnce(
      new Promise((resolve) => (answer = resolve)),
    );
    render(<DirectTransferPanel onBackHome={vi.fn()} onTriggerDialogue={vi.fn()} />);
    const loading = screen.getByTestId('direct-devices-loading');
    expect(loading).toHaveClass('empty-dashed-box');
    expect(loading.querySelector('.direct-spinner')).toHaveClass('device-load-spinner');
    expect(loading.querySelector('.empty-dashed-label')).toHaveTextContent(
      '승인된 기기를 불러오는 중',
    );

    await act(async () => answer({ items: [] }));
    expect(screen.queryByTestId('direct-devices-loading')).toBeNull();
    expect(
      screen.getByTestId('direct-no-devices').querySelector('.empty-dashed-label'),
    ).toHaveTextContent('전송할 수 있는 승인된 기기가 없어요.');
  });

  it('refreshes the device list on every entry to the device step', async () => {
    vi.mocked(apiClient.fetchDirectTransferTargets).mockResolvedValueOnce({ items: [] });
    render(<DirectTransferPanel onBackHome={vi.fn()} onTriggerDialogue={vi.fn()} />);
    await waitFor(() => {
      expect(screen.getByTestId('direct-no-devices')).toHaveTextContent(
        '전송할 수 있는 승인된 기기가 없어요.',
      );
    });

    fireEvent.click(screen.getByTestId('direct-next-step-btn'));
    await waitFor(() => {
      expect(screen.getByTestId('direct-target-dev-tab')).toBeInTheDocument();
    });
    expect(apiClient.fetchDirectTransferTargets).toHaveBeenCalledTimes(2);
  });

  it('opens direct transfer step 2 from download more menu with bundle files pre-filled, sends without deleting source bundle, and returns preserving filters', async () => {
    const sourceBundle = {
      id: 'bundle-direct-1',
      title: '여행 사진',
      memo: null,
      tags: ['여행'],
      bookmarked: true,
      totalSize: 300,
      fileCount: 2,
      createdAt: 1_700_000_000_000,
      uploadedByDeviceId: null,
      archiveUrl: '/api/v1/bundles/bundle-direct-1/archive',
      files: [
        {
          id: 'bf-1',
          bundleId: 'bundle-direct-1',
          originalName: 'photo.jpg',
          mimeType: 'image/jpeg',
          size: 100,
          sha256: 'a'.repeat(64),
          hasThumbnail: true,
          width: 100,
          height: 100,
          durationSec: null,
          sortOrder: 0,
          createdAt: 1_700_000_000_000,
          downloadUrl: '/api/v1/files/bf-1/download',
          thumbnailUrl: '/api/v1/files/bf-1/thumb',
          previewUrl: '/api/v1/files/bf-1/preview',
          videoManifestUrl: null,
          videoStreamUrl: null,
          documentKind: null,
          documentUrl: null,
        },
        {
          id: 'bf-2',
          bundleId: 'bundle-direct-1',
          originalName: 'notes.pdf',
          mimeType: 'application/pdf',
          size: 200,
          sha256: 'b'.repeat(64),
          hasThumbnail: false,
          width: null,
          height: null,
          durationSec: null,
          sortOrder: 1,
          createdAt: 1_700_000_000_000,
          downloadUrl: '/api/v1/files/bf-2/download',
          thumbnailUrl: null,
          previewUrl: null,
          videoManifestUrl: null,
          videoStreamUrl: null,
          documentKind: 'pdf' as const,
          documentUrl: '/api/v1/files/bf-2/document',
        },
      ],
    };
    const storageStats = {
      id: 'default',
      name: '기본',
      usedBytes: 300,
      maxBytes: 1024 * 1024,
      availableBytes: 1024 * 1024 - 300,
      bundleCount: 1,
      fileCount: 2,
      bookmarkedBytes: 300,
      bookmarkedBundleCount: 1,
      unseenCount: 0,
      limitBytes: 1024 * 1024,
    };
    vi.spyOn(apiClient, 'fetchStorages').mockResolvedValue({
      items: [storageStats],
      server: {
        totalBytes: 1024 * 1024,
        freeBytes: 1024 * 1024,
        otherBytes: 0,
        assignableBytes: 1024 * 1024,
      },
    });
    vi.spyOn(apiClient, 'fetchBundles').mockResolvedValue({
      items: [sourceBundle],
      total: 1,
      limit: 50,
      offset: 0,
    });
    vi.spyOn(apiClient, 'fetchTags').mockResolvedValue({ tags: [{ tag: '여행', count: 1 }] });
    vi.spyOn(apiClient, 'fetchDevices').mockResolvedValue({ items: [] });
    vi.spyOn(apiClient, 'markStorageSeen').mockResolvedValue({ id: 'default', unseenCount: 0 });
    const sendSpy = vi.mocked(apiClient.sendDirectTransferWithProgress).mockResolvedValue({
      transfer: {
        id: 'dt-bundle-1',
        senderDeviceId: null,
        senderName: 'Web',
        targetDeviceId: 'dev-phone',
        targetDeviceName: '내 갤럭시 S24',
        status: 'PENDING',
        totalSize: 205,
        fileCount: 2,
        createdAt: 1_700_000_000_000,
        expiresAt: 1_700_259_200_000,
        completedAt: null,
        files: [],
      },
      pushStatus: 'sent',
      directStorage: {
        usedBytes: 205,
        maxBytes: 10_000,
        availableBytes: 9_795,
        pendingCount: 1,
        ttlSec: 259_200,
      },
    });

    window.history.replaceState({}, '', '/download');
    render(<App />);
    await waitFor(() => expect(screen.getByTestId('bundle-card-bundle-direct-1')).toBeInTheDocument());

    fireEvent.click(screen.getByTestId('bookmark-filter-btn'));
    fireEvent.click(screen.getByTestId('bundle-more-btn-bundle-direct-1'));
    fireEvent.click(screen.getByTestId('bundle-direct-btn-bundle-direct-1'));

    expect(screen.getByTestId('direct-slide-track')).toHaveClass('step-2');
    expect(screen.getByText('보낼 파일 2개 (300 B)')).toBeInTheDocument();

    // Go back to step 1, remove 1 bundle file, and add 1 local file
    fireEvent.click(screen.getByTestId('direct-prev-step-btn'));
    expect(screen.getByTestId('direct-bundle-file-block-bf-1')).toBeInTheDocument();
    expect(screen.getByTestId('direct-bundle-file-block-bf-2')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('direct-remove-bundle-btn-bf-1'));
    expect(screen.queryByTestId('direct-bundle-file-block-bf-1')).toBeNull();
    const extraFile = new File(['hello'], 'extra.txt', { type: 'text/plain' });
    fireEvent.change(screen.getByTestId('direct-file-input'), { target: { files: [extraFile] } });
    expect(screen.getByText('보낼 파일 2개 (205 B)')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('direct-next-step-btn'));
    await waitFor(() => expect(screen.getByTestId('direct-target-dev-tab')).toBeInTheDocument());
    fireEvent.click(screen.getByTestId('direct-send-btn'));
    await screen.findByTestId('direct-success-view');

    expect(sendSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        targetDeviceId: 'dev-tab',
        sourceBundleId: 'bundle-direct-1',
        sourceFileIds: ['bf-2'],
        files: [extraFile],
      }),
    );

    // Confirm returns to download preserving bookmark filter and untouched original bundle
    fireEvent.click(screen.getByTestId('direct-success-confirm-btn'));
    expect(screen.getByTestId('download-panel')).toBeInTheDocument();
    expect(screen.getByTestId('bookmark-filter-btn')).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByTestId('bundle-card-bundle-direct-1')).toHaveTextContent('2개');

    // Entering direct transfer from lobby afterwards starts clean on step 1
    fireEvent.click(screen.getByTestId('panel-back-home-btn'));
    fireEvent.click(screen.getByTestId('pc-nav-direct'));
    expect(screen.getByTestId('direct-slide-track')).toHaveClass('step-1');
    expect(screen.getByTestId('direct-empty-dropzone')).toBeInTheDocument();
  });

  it('opens upward menu near bottom of mobile .inner-scroll, dismisses on Escape/outside, and preserves download filter on popstate', async () => {
    const mobileBundle = {
      id: 'bundle-mob-1',
      title: '모바일 묶음',
      memo: null,
      tags: [],
      bookmarked: true,
      totalSize: 100,
      fileCount: 1,
      createdAt: 1_700_000_000_000,
      uploadedByDeviceId: null,
      archiveUrl: '/api/v1/bundles/bundle-mob-1/archive',
      files: [
        {
          id: 'mf-1',
          bundleId: 'bundle-mob-1',
          originalName: 'note.txt',
          mimeType: 'text/plain',
          size: 100,
          sha256: 'c'.repeat(64),
          hasThumbnail: false,
          width: null,
          height: null,
          durationSec: null,
          sortOrder: 0,
          createdAt: 1_700_000_000_000,
          downloadUrl: '/api/v1/files/mf-1/download',
          thumbnailUrl: null,
          previewUrl: null,
          videoManifestUrl: null,
          videoStreamUrl: null,
          documentUrl: '/api/v1/files/mf-1/document',
        },
      ],
    };
    const storageStats = {
      id: 'default',
      name: '기본',
      usedBytes: 100,
      maxBytes: 1024 * 1024,
      availableBytes: 1024 * 1024 - 100,
      bundleCount: 1,
      fileCount: 1,
      bookmarkedBytes: 100,
      bookmarkedBundleCount: 1,
      unseenCount: 0,
      limitBytes: 1024 * 1024,
    };
    vi.spyOn(apiClient, 'fetchStorages').mockResolvedValue({
      items: [storageStats],
      server: {
        totalBytes: 1024 * 1024,
        freeBytes: 1024 * 1024,
        otherBytes: 0,
        assignableBytes: 1024 * 1024,
      },
    });
    vi.spyOn(apiClient, 'fetchBundles').mockResolvedValue({
      items: [mobileBundle],
      total: 1,
      limit: 50,
      offset: 0,
    });
    vi.spyOn(apiClient, 'fetchTags').mockResolvedValue({ tags: [] });
    vi.spyOn(apiClient, 'fetchDevices').mockResolvedValue({ items: [] });
    vi.spyOn(apiClient, 'markStorageSeen').mockResolvedValue({ id: 'default', unseenCount: 0 });

    // Force mobile layout (.inner-scroll)
    const origMatchMedia = window.matchMedia;
    window.matchMedia = vi.fn().mockImplementation((query: string) => ({
      matches: query.includes('max-width: 599px') || query.includes('orientation: portrait'),
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }));

    const rectSpy = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: HTMLElement,
    ) {
      if (this.classList.contains('inner-scroll')) {
        return { top: 80, bottom: 720, left: 0, right: 412, width: 412, height: 640, x: 0, y: 80, toJSON: () => {} };
      }
      if (this.classList.contains('bundle-more-wrap')) {
        return { top: 650, bottom: 680, left: 340, right: 370, width: 30, height: 30, x: 340, y: 650, toJSON: () => {} };
      }
      if (this.classList.contains('bundle-more-menu')) {
        return { top: 684, bottom: 814, left: 226, right: 370, width: 144, height: 130, x: 226, y: 684, toJSON: () => {} };
      }
      return { top: 0, bottom: 0, left: 0, right: 0, width: 0, height: 0, x: 0, y: 0, toJSON: () => {} };
    });

    try {
      window.history.replaceState({}, '', '/download');
      render(<App />);
      await waitFor(() => expect(screen.getByTestId('bundle-card-bundle-mob-1')).toBeInTheDocument());

      fireEvent.click(screen.getByTestId('bookmark-filter-btn'));
      fireEvent.click(screen.getByTestId('bundle-more-btn-bundle-mob-1'));
      expect(screen.getByTestId('bundle-card-bundle-mob-1')).toHaveClass('menu-open');
      expect(screen.getByTestId('bundle-more-menu-bundle-mob-1')).toHaveClass('up');

      // Escape dismisses menu
      fireEvent.keyDown(document, { key: 'Escape' });
      expect(screen.queryByTestId('bundle-more-menu-bundle-mob-1')).toBeNull();
      expect(screen.getByTestId('bundle-card-bundle-mob-1')).not.toHaveClass('menu-open');

      // Outside pointerdown dismisses menu
      fireEvent.click(screen.getByTestId('bundle-more-btn-bundle-mob-1'));
      expect(screen.getByTestId('bundle-more-menu-bundle-mob-1')).toBeInTheDocument();
      fireEvent.pointerDown(document.body);
      expect(screen.queryByTestId('bundle-more-menu-bundle-mob-1')).toBeNull();

      // Open direct transfer then trigger browser popstate back to /download
      fireEvent.click(screen.getByTestId('bundle-more-btn-bundle-mob-1'));
      fireEvent.click(screen.getByTestId('bundle-direct-btn-bundle-mob-1'));
      expect(screen.getByTestId('direct-slide-track')).toHaveClass('step-2');

      window.history.replaceState({ view: 'download' }, '', '/download');
      fireEvent(window, new PopStateEvent('popstate', { state: { view: 'download' } }));
      await waitFor(() => expect(screen.getByTestId('download-panel')).toBeInTheDocument());
      expect(screen.getByTestId('bookmark-filter-btn')).toHaveAttribute('aria-pressed', 'true');
    } finally {
      rectSpy.mockRestore();
      window.matchMedia = origMatchMedia;
    }
  });
});
