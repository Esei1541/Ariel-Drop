import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as apiClient from '../src/api/client';
import { DirectTransferPanel } from '../src/components/DirectTransferPanel';
import { MobileLobbyTop, PcLobbyPanel } from '../src/components/LobbyView';
import { withRo } from '../src/utils/format';

vi.mock('../src/api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/api/client')>();
  return {
    ...actual,
    fetchDirectTransferTargets: vi.fn(),
    sendDirectTransferWithProgress: vi.fn(),
  };
});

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
  it('renders PC lobby with Upload/Download major tiles and Direct/Devices equal-weight buttons', () => {
    const onNavigate = vi.fn();
    render(<PcLobbyPanel bundleCount={4} pendingCount={2} onNavigate={onNavigate} />);

    expect(screen.getByTestId('pc-nav-upload')).toBeInTheDocument();
    expect(screen.getByTestId('pc-nav-download')).toBeInTheDocument();
    expect(screen.getByTestId('pc-nav-direct')).toHaveTextContent('DIRECT');
    expect(screen.getByTestId('pc-nav-direct')).toHaveTextContent('직접 전송');
    expect(screen.getByTestId('pc-nav-devices')).toHaveTextContent('DEVICES');
    expect(screen.getByTestId('pc-nav-devices')).toHaveTextContent('기기 관리');
    expect(screen.getByTestId('pc-pending-badge')).toHaveTextContent('2');

    fireEvent.click(screen.getByTestId('pc-nav-direct'));
    expect(onNavigate).toHaveBeenCalledWith('direct');
  });

  it('renders mobile lobby STORAGE inside frosted card', () => {
    const onNavigate = vi.fn();
    render(
      <MobileLobbyTop
        bundleCount={3}
        storage={{
          usedBytes: 1024 * 1024 * 500,
          maxBytes: 30 * 1024 * 1024 * 1024,
          availableBytes: 29 * 1024 * 1024 * 1024,
          bundleCount: 3,
          fileCount: 7,
        }}
        onNavigate={onNavigate}
      />,
    );

    const gauge = screen.getByTestId('mobile-storage-gauge');
    expect(gauge).toHaveClass('ariel-panel');
    expect(gauge).toHaveTextContent('STORAGE');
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
        onOpenDevices={vi.fn()}
        onTriggerDialogue={vi.fn()}
        onTapAmbient={vi.fn()}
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
        onOpenDevices={vi.fn()}
        onTriggerDialogue={vi.fn()}
        onTapAmbient={vi.fn()}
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
        onOpenDevices={vi.fn()}
        onTriggerDialogue={vi.fn()}
        onTapAmbient={vi.fn()}
      />,
    );

    await waitFor(() => {
      expect(screen.getByTestId('direct-target-dev-tab')).toBeInTheDocument();
    });

    const viewport = screen.getByTestId('direct-swipe-viewport');
    fireEvent(viewport, new MouseEvent('pointerdown', { bubbles: true, button: 0, clientX: 200, clientY: 100 }));
    fireEvent(viewport, new MouseEvent('pointermove', { bubbles: true, clientX: 160, clientY: 100 }));
    expect(viewport.className).toContain('cursor-grabbing');

    // Release pointer outside viewport on window
    fireEvent(window, new MouseEvent('pointerup', { bubbles: true, clientX: 160, clientY: 100 }));
    expect(viewport.className).toContain('cursor-grab');
    expect(viewport.className).not.toContain('cursor-grabbing');

    // Subsequent pointermove without pointerdown must not re-engage swiping
    fireEvent(viewport, new MouseEvent('pointermove', { bubbles: true, clientX: 100, clientY: 100 }));
    expect(viewport.className).not.toContain('cursor-grabbing');
  });
});
