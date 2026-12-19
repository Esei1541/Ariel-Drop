import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as apiClient from '../src/api/client';
import { App } from '../src/App';
import { DIALOGUE_BOOK } from '../src/assets/ariel';
import { MobileLobbyCharacter, MobilePortraitDock } from '../src/components/CharacterStage';
import { DevicesPanel } from '../src/components/DevicesPanel';
import { DownloadPanel } from '../src/components/DownloadPanel';
import { HeaderBar } from '../src/components/HeaderBar';
import { PcLobbyPanel } from '../src/components/LobbyView';
import { UploadPanel } from '../src/components/UploadPanel';
import type { BundleDto, PublicDeviceDto, StorageStats } from '../src/types/api';

const sampleStorage: StorageStats = {
  usedBytes: 600,
  maxBytes: 1000,
  availableBytes: 400,
  bundleCount: 3,
  fileCount: 5,
};

const sampleBundle: BundleDto = {
  id: 'bundle-1',
  title: '테스트 묶음',
  memo: '메모 내용',
  totalSize: 2048,
  fileCount: 2,
  createdAt: 1766000000000,
  uploadedByDeviceId: null,
  archiveUrl: '/api/v1/bundles/bundle-1/archive',
  files: [
    {
      id: 'file-1',
      bundleId: 'bundle-1',
      originalName: 'photo-1.png',
      mimeType: 'image/png',
      size: 1024,
      sha256: 'abc',
      hasThumbnail: true,
      width: 200,
      height: 100,
      sortOrder: 0,
      createdAt: 1766000000000,
      downloadUrl: '/api/v1/files/file-1/download',
      thumbnailUrl: '/api/v1/files/file-1/thumb',
      previewUrl: '/api/v1/files/file-1/preview',
    },
    {
      id: 'file-2',
      bundleId: 'bundle-1',
      originalName: 'photo-2.png',
      mimeType: 'image/png',
      size: 1024,
      sha256: 'def',
      hasThumbnail: true,
      width: 300,
      height: 200,
      sortOrder: 1,
      createdAt: 1766000000000,
      downloadUrl: '/api/v1/files/file-2/download',
      thumbnailUrl: '/api/v1/files/file-2/thumb',
      previewUrl: '/api/v1/files/file-2/preview',
    },
  ],
};

const sampleDevices: PublicDeviceDto[] = [
  {
    id: 'dev-pending',
    name: 'Pixel 9 Pro',
    model: 'Pixel 9 Pro',
    fingerprint: '0123456789abcdef0123456789abcdef',
    status: 'PENDING',
    createdAt: 1766000000000,
    approvedAt: null,
    revokedAt: null,
    lastUsedAt: null,
  },
  {
    id: 'dev-approved',
    name: 'Galaxy S25',
    model: 'SM-S931N',
    fingerprint: 'fedcba9876543210fedcba9876543210',
    status: 'APPROVED',
    createdAt: 1765900000000,
    approvedAt: 1765900500000,
    revokedAt: null,
    lastUsedAt: 1766000000000,
  },
  {
    id: 'dev-revoked',
    name: 'Old Tablet',
    model: null,
    fingerprint: 'aaaabbbbccccdddd1111222233334444',
    status: 'REVOKED',
    createdAt: 1765800000000,
    approvedAt: null,
    revokedAt: 1765850000000,
    lastUsedAt: null,
  },
];

describe('ArielDrop Web UI Components', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('renders medallion badges with pure numbers and clips mobile circular portrait without extra badges', () => {
    const { rerender } = render(
      <>
        <HeaderBar
          storage={sampleStorage}
          pendingCount={0}
          onGoHome={vi.fn()}
          onOpenDevices={vi.fn()}
        />
        <PcLobbyPanel bundleCount={4} pendingCount={0} onNavigate={vi.fn()} />
        <MobilePortraitDock
          dialogue={{ expr: 'smile', text: '잘 들어왔어요.' }}
          onTapCharacter={vi.fn()}
        />
      </>,
    );

    expect(screen.getByTestId('pc-download-badge')).toHaveTextContent(/^4$/);
    expect(screen.queryByTestId('pc-pending-badge')).toBeNull();
    expect(screen.queryByTestId('mobile-pending-badge')).toBeNull();

    const portraitBtn = screen.getByTestId('mobile-portrait-btn');
    expect(portraitBtn.className).toContain('rounded-full');
    expect(portraitBtn.className).toContain('overflow-hidden');
    expect(portraitBtn.children).toHaveLength(1);

    rerender(
      <>
        <HeaderBar
          storage={sampleStorage}
          pendingCount={2}
          onGoHome={vi.fn()}
          onOpenDevices={vi.fn()}
        />
        <PcLobbyPanel bundleCount={4} pendingCount={2} onNavigate={vi.fn()} />
      </>,
    );
    expect(screen.getByTestId('pc-pending-badge')).toHaveTextContent(/^2$/);
    expect(screen.getByTestId('mobile-pending-badge')).toHaveTextContent(/^2$/);
  });

  it('handles empty upload, manyFiles dialogue, oversize 413 block, and FIFO confirmation in UploadPanel', async () => {
    const onTriggerDialogue = vi.fn();
    const onAnnounceStatus = vi.fn();
    const onUploadComplete = vi.fn();
    const uploadSpy = vi
      .spyOn(apiClient, 'uploadBundleWithProgress')
      .mockResolvedValue({
        bundle: sampleBundle,
        evictedBundleIds: ['old-1'],
        storage: sampleStorage,
      });

    render(
      <UploadPanel
        storage={sampleStorage}
        onBackHome={vi.fn()}
        onTriggerDialogue={onTriggerDialogue}
        onTapAmbient={vi.fn()}
        onAnnounceStatus={onAnnounceStatus}
        onUploadComplete={onUploadComplete}
      />,
    );

    fireEvent.click(screen.getByTestId('upload-submit-btn'));
    expect(onTriggerDialogue).toHaveBeenCalledWith('emptyUpload');
    expect(uploadSpy).not.toHaveBeenCalled();

    const input = screen.getByTestId('upload-file-input') as HTMLInputElement;
    const manyFiles = Array.from({ length: 10 }, (_, idx) => new File(['a'], `f${idx}.txt`));
    fireEvent.change(input, { target: { files: manyFiles } });
    expect(onTriggerDialogue).toHaveBeenCalledWith('manyFiles');

    fireEvent.click(screen.getByTestId('upload-clear-btn'));

    // Single bundle exceeding maxBytes (1200 > 1000) -> blocked before sending
    const oversizeFile = new File([new Uint8Array(1200)], 'huge.bin');
    fireEvent.change(input, { target: { files: [oversizeFile] } });
    expect(screen.getByTestId('upload-error-banner')).toHaveTextContent('413');
    fireEvent.click(screen.getByTestId('upload-submit-btn'));
    expect(onTriggerDialogue).toHaveBeenCalledWith('uploadFail');
    expect(uploadSpy).not.toHaveBeenCalled();

    // FIFO boundary (600 used + 500 = 1100 > 1000, but 500 <= 1000) -> inline confirm
    fireEvent.click(screen.getByTestId('upload-clear-btn'));
    const fifoFile = new File([new Uint8Array(500)], 'fifo.bin');
    fireEvent.change(input, { target: { files: [fifoFile] } });
    fireEvent.click(screen.getByTestId('upload-submit-btn'));
    expect(uploadSpy).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId('upload-fifo-confirm-btn'));
    await waitFor(() => expect(uploadSpy).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(onUploadComplete).toHaveBeenCalledTimes(1));
    expect(onTriggerDialogue).toHaveBeenCalledWith('uploadSuccess');
    expect(onAnnounceStatus).toHaveBeenCalledWith(
      '1개의 파일을 업로드했어요. 오래된 묶음 1개를 정리했어요.',
      'smile',
    );
    expect(screen.queryByTestId('upload-success-banner')).toBeNull();
    // PC viewport must not render the mobile bottom sheet
    fireEvent.click(screen.getByTestId('upload-dropzone'));
    expect(screen.queryByTestId('upload-picker-sheet')).toBeNull();
  });

  it('renders mobile upload redesign with empty placeholder, bottom sheet, horizontal cards, and lightbox removal', () => {
    const originalMatchMedia = window.matchMedia;
    const originalCreateObjectUrl = URL.createObjectURL;
    const originalRevokeObjectUrl = URL.revokeObjectURL;
    let urlCounter = 0;
    const revokedUrls: string[] = [];

    window.matchMedia = vi.fn().mockImplementation((query: string) => ({
      matches: query === '(max-width: 767px)',
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }));
    URL.createObjectURL = vi.fn(() => `blob:test-preview-${++urlCounter}`);
    URL.revokeObjectURL = vi.fn((url: string) => {
      revokedUrls.push(url);
    });

    try {
      render(
        <UploadPanel
          storage={sampleStorage}
          onBackHome={vi.fn()}
          onTriggerDialogue={vi.fn()}
          onTapAmbient={vi.fn()}
          onAnnounceStatus={vi.fn()}
          onUploadComplete={vi.fn()}
        />,
      );

      // Plan B empty placeholder and vertical order: placeholder -> title -> memo -> file pick button
      const placeholder = screen.getByTestId('upload-empty-file-placeholder');
      const titleInput = screen.getByTestId('upload-title-input');
      const memoInput = screen.getByTestId('upload-memo-input');
      const pickBtn = screen.getByTestId('upload-dropzone');
      const panel = screen.getByTestId('upload-panel');
      const submitBtn = screen.getByTestId('upload-submit-btn');

      expect(placeholder.compareDocumentPosition(titleInput) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(titleInput.compareDocumentPosition(memoInput) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(memoInput.compareDocumentPosition(pickBtn) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(panel.contains(submitBtn)).toBe(false);
      expect(screen.getByTestId('upload-bottom-action-bar').contains(submitBtn)).toBe(true);

      // Click file pick button -> bottom sheet with exact title and 2-column Lobby-style cards
      const fileInput = screen.getByTestId('upload-file-input') as HTMLInputElement;
      const mediaInput = screen.getByTestId('upload-media-input') as HTMLInputElement;
      expect(fileInput.multiple).toBe(true);
      expect(mediaInput.multiple).toBe(true);
      expect(mediaInput.accept).toBe('image/*,video/*');

      const fileClickSpy = vi.spyOn(fileInput, 'click').mockImplementation(() => {});
      const mediaClickSpy = vi.spyOn(mediaInput, 'click').mockImplementation(() => {});

      fireEvent.click(pickBtn);
      expect(screen.getByTestId('upload-sheet-title')).toHaveTextContent('어떤 파일을 올릴래요?');
      fireEvent.click(screen.getByTestId('upload-sheet-file-card'));
      expect(fileClickSpy).toHaveBeenCalledTimes(1);
      expect(screen.queryByTestId('upload-picker-sheet')).toBeNull();

      fireEvent.click(placeholder);
      fireEvent.click(screen.getByTestId('upload-sheet-photo-card'));
      expect(mediaClickSpy).toHaveBeenCalledTimes(1);
      expect(screen.queryByTestId('upload-picker-sheet')).toBeNull();

      // Select image + PDF -> horizontal rail, image lightbox preview & remove from list
      const photoFile = new File(['img-bytes'], 'holiday.jpg', { type: 'image/jpeg' });
      const pdfFile = new File(['pdf-bytes'], 'memo.pdf', { type: 'application/pdf' });
      fireEvent.change(mediaInput, { target: { files: [photoFile, pdfFile] } });

      expect(screen.queryByTestId('upload-empty-file-placeholder')).toBeNull();
      const rail = screen.getByTestId('upload-file-rail');
      expect(rail.className).toContain('overflow-x-auto');

      const previewBtn = screen.getByRole('button', { name: 'holiday.jpg 미리보기' });
      fireEvent.click(previewBtn);
      expect(screen.getByTestId('lightbox-modal')).toBeInTheDocument();
      expect(screen.getByTestId('lightbox-filename')).toHaveTextContent('holiday.jpg');
      expect(screen.getByTestId('upload-lightbox-remove-btn')).toHaveTextContent('목록에서 제거');

      fireEvent.click(screen.getByTestId('upload-lightbox-remove-btn'));
      expect(screen.queryByTestId('lightbox-modal')).toBeNull();
      expect(revokedUrls).toEqual(['blob:test-preview-1']);
      expect(screen.queryByText('holiday.jpg')).toBeNull();
      expect(screen.getByText('memo.pdf')).toBeInTheDocument();
    } finally {
      window.matchMedia = originalMatchMedia;
      URL.createObjectURL = originalCreateObjectUrl;
      URL.revokeObjectURL = originalRevokeObjectUrl;
    }
  });

  it('keeps current lightbox index after navigating and removing, and closes overlays on PC resize', () => {
    const originalMatchMedia = window.matchMedia;
    const originalCreateObjectUrl = URL.createObjectURL;
    const originalRevokeObjectUrl = URL.revokeObjectURL;
    let isMobile = true;
    let urlCounter = 0;
    const listeners = new Set<() => void>();

    window.matchMedia = vi.fn().mockImplementation((query: string) => ({
      get matches() {
        return query === '(max-width: 767px)' ? isMobile : false;
      },
      media: query,
      onchange: null,
      addEventListener: (_event: string, fn: () => void) => listeners.add(fn),
      removeEventListener: (_event: string, fn: () => void) => listeners.delete(fn),
      addListener: (fn: () => void) => listeners.add(fn),
      removeListener: (fn: () => void) => listeners.delete(fn),
      dispatchEvent: vi.fn(),
    }));
    URL.createObjectURL = vi.fn(() => `blob:nav-preview-${++urlCounter}`);
    URL.revokeObjectURL = vi.fn();

    try {
      render(
        <UploadPanel
          storage={sampleStorage}
          onBackHome={vi.fn()}
          onTriggerDialogue={vi.fn()}
          onTapAmbient={vi.fn()}
          onAnnounceStatus={vi.fn()}
          onUploadComplete={vi.fn()}
        />,
      );

      const mediaInput = screen.getByTestId('upload-media-input') as HTMLInputElement;
      const files = [
        new File(['a'], 'a.jpg', { type: 'image/jpeg' }),
        new File(['b'], 'b.jpg', { type: 'image/jpeg' }),
        new File(['c'], 'c.jpg', { type: 'image/jpeg' }),
      ];
      fireEvent.change(mediaInput, { target: { files } });

      // Open on C (index 2), wrap next to A (index 0), remove A -> must stay at index 0 (B, 1 / 2)
      fireEvent.click(screen.getByRole('button', { name: 'c.jpg 미리보기' }));
      expect(screen.getByTestId('lightbox-filename')).toHaveTextContent('c.jpg');
      fireEvent.click(screen.getByTestId('lightbox-next-btn'));
      expect(screen.getByTestId('lightbox-filename')).toHaveTextContent('a.jpg');
      fireEvent.click(screen.getByTestId('upload-lightbox-remove-btn'));
      expect(screen.getByTestId('lightbox-filename')).toHaveTextContent('b.jpg');
      expect(screen.getByTestId('lightbox-counter')).toHaveTextContent('1 / 2');

      // Resize mobile -> PC: PC upload now also supports thumbnail lightbox preview, while mobile bottom sheet stays closed
      act(() => {
        isMobile = false;
        listeners.forEach((fn) => fn());
      });
      expect(screen.getByTestId('lightbox-modal')).toBeInTheDocument();
      fireEvent.click(screen.getByTestId('lightbox-close-btn'));
      expect(screen.queryByTestId('lightbox-modal')).toBeNull();
      act(() => {
        isMobile = true;
        listeners.forEach((fn) => fn());
      });
      expect(screen.queryByTestId('lightbox-modal')).toBeNull();
    } finally {
      window.matchMedia = originalMatchMedia;
      URL.createObjectURL = originalCreateObjectUrl;
      URL.revokeObjectURL = originalRevokeObjectUrl;
    }
  });

  it('handles LightboxModal navigation, horizontal file blocks, and delete flows in DownloadPanel', async () => {
    const onTriggerDialogue = vi.fn();
    const onAnnounceStatus = vi.fn();
    const onBundleDeleted = vi.fn();
    const deleteSpy = vi.spyOn(apiClient, 'deleteBundle').mockResolvedValue({
      deleted: true,
      id: sampleBundle.id,
      storage: { ...sampleStorage, bundleCount: 2 },
    });

    const mixedBundle: BundleDto = {
      ...sampleBundle,
      fileCount: 3,
      files: [
        ...sampleBundle.files,
        {
          id: 'file-3',
          bundleId: 'bundle-1',
          originalName: 'travel_schedule.pdf',
          mimeType: 'application/pdf',
          size: 4096,
          sha256: 'ghi',
          hasThumbnail: false,
          width: null,
          height: null,
          sortOrder: 2,
          createdAt: 1766000000000,
          downloadUrl: '/api/v1/files/file-3/download',
          thumbnailUrl: null,
        },
      ],
    };

    render(
      <DownloadPanel
        bundles={[mixedBundle]}
        totalBundles={1}
        loading={false}
        loadingMore={false}
        errorMessage={null}
        onBackHome={vi.fn()}
        onTriggerDialogue={onTriggerDialogue}
        onTapAmbient={vi.fn()}
        onAnnounceStatus={onAnnounceStatus}
        onRefresh={vi.fn().mockResolvedValue(undefined)}
        onLoadMore={vi.fn().mockResolvedValue(undefined)}
        onBundleDeleted={onBundleDeleted}
      />,
    );

    // Borderless icon-only header buttons and card layout
    const backBtn = screen.getByTestId('panel-back-home-btn');
    expect(backBtn).toHaveAttribute('aria-label', '홈으로');
    expect(backBtn.className).not.toContain('ariel-tile-champagne');
    const refreshBtn = screen.getByTestId('panel-refresh-btn');
    expect(refreshBtn).toHaveAttribute('aria-label', '새로고침');
    expect(refreshBtn.className).not.toContain('ariel-tile-champagne');

    // Horizontal file rail sits before the bottom action row, and ZIP uses royal gold
    const rail = screen.getByTestId('bundle-file-rail-bundle-1');
    const actions = screen.getByTestId('bundle-actions-bundle-1');
    expect(rail.className).toContain('overflow-x-auto');
    expect(rail.compareDocumentPosition(actions) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByTestId('bundle-zip-link-bundle-1').className).toContain('ariel-tile-royal');
    expect(screen.getByTestId('bundle-zip-link-bundle-1')).toHaveTextContent('ZIP으로 다운로드');
    expect(screen.getByTestId('bundle-save-all-btn-bundle-1')).toHaveTextContent('한 번에 다운로드');
    expect(screen.getByTestId('file-ext-file-3')).toHaveTextContent('PDF');

    // Clicking bottom-right download link on a photo must not open lightbox
    fireEvent.click(screen.getByTestId('file-download-link-file-1'));
    expect(onTriggerDialogue).toHaveBeenCalledWith('dlOne');
    expect(onAnnounceStatus).toHaveBeenCalledWith('photo-1.png 다운로드를 시작했어요.', 'smile');
    expect(screen.queryByTestId('lightbox-modal')).toBeNull();

    // Clicking photo body opens lightbox with instant thumbnail placeholder + /preview primary source
    fireEvent.click(screen.getByTestId('file-preview-btn-file-1'));
    expect(screen.getByTestId('lightbox-modal')).toBeInTheDocument();
    expect(screen.getByTestId('lightbox-filename')).toHaveTextContent('photo-1.png');
    expect(screen.getByTestId('lightbox-close-btn')).toHaveAttribute('aria-label', '닫기');
    expect(screen.getByTestId('lightbox-download-link')).toHaveTextContent('다운로드');
    expect(screen.getByTestId('lightbox-thumb-placeholder')).toHaveAttribute(
      'src',
      '/api/v1/files/file-1/thumb',
    );
    expect(screen.getByTestId('lightbox-image')).toHaveAttribute(
      'src',
      '/api/v1/files/file-1/preview',
    );
    // Borderless left/right chevron navigation and swipe navigation
    const nextBtn = screen.getByTestId('lightbox-next-btn');
    expect(nextBtn.className).not.toContain('rounded-full');
    fireEvent.click(nextBtn);
    expect(screen.getByTestId('lightbox-image')).toHaveAttribute(
      'src',
      '/api/v1/files/file-2/preview',
    );
    // Swipe right to return to photo-1 (jsdom lacks PointerEvent constructor, so dispatch MouseEvent with clientX)
    const viewport = screen.getByTestId('lightbox-viewport');
    fireEvent(
      viewport,
      new MouseEvent('pointerdown', { bubbles: true, cancelable: true, clientX: 50, button: 0 }),
    );
    fireEvent(
      viewport,
      new MouseEvent('pointermove', { bubbles: true, cancelable: true, clientX: 180 }),
    );
    fireEvent(
      viewport,
      new MouseEvent('pointerup', { bubbles: true, cancelable: true, clientX: 180 }),
    );
    expect(screen.getByTestId('lightbox-image')).toHaveAttribute(
      'src',
      '/api/v1/files/file-1/preview',
    );
    // Wait one tick after swipe so the synthetic post-drag click guard clears,
    // then verify clicking backdrop area around the image closes the lightbox.
    await new Promise((resolve) => window.setTimeout(resolve, 0));
    fireEvent.click(screen.getByTestId('lightbox-image-frame'));
    expect(screen.queryByTestId('lightbox-modal')).toBeNull();

    const deleteBtn = screen.getByTestId('bundle-delete-btn-bundle-1');
    expect(deleteBtn).toHaveAttribute('aria-label', '묶음 삭제');
    fireEvent.click(deleteBtn);
    expect(onTriggerDialogue).toHaveBeenCalledWith('askDelete');
    fireEvent.click(screen.getByTestId('bundle-delete-cancel-btn-bundle-1'));
    expect(onTriggerDialogue).toHaveBeenCalledWith('cancelDelete');

    fireEvent.click(deleteBtn);
    fireEvent.click(screen.getByTestId('bundle-delete-confirm-btn-bundle-1'));
    await waitFor(() => expect(deleteSpy).toHaveBeenCalledWith('bundle-1'));
    expect(onBundleDeleted).toHaveBeenCalled();
    expect(onTriggerDialogue).toHaveBeenCalledWith('doneDelete');
  });

  it('handles device filtering, approve, revoke, and delete flows in DevicesPanel', async () => {
    const onTriggerDialogue = vi.fn();
    const onDeviceUpdated = vi.fn();
    const onDeviceDeleted = vi.fn();

    vi.spyOn(apiClient, 'approveDevice').mockResolvedValue({
      device: { ...sampleDevices[0]!, status: 'APPROVED' },
    });
    vi.spyOn(apiClient, 'revokeDevice').mockResolvedValue({
      device: { ...sampleDevices[1]!, status: 'REVOKED' },
    });
    vi.spyOn(apiClient, 'deleteDevice').mockResolvedValue({
      deleted: true,
      id: 'dev-revoked',
    });

    render(
      <DevicesPanel
        devices={sampleDevices}
        loading={false}
        errorMessage={null}
        onBackHome={vi.fn()}
        onTriggerDialogue={onTriggerDialogue}
        onTapAmbient={vi.fn()}
        onRefresh={vi.fn().mockResolvedValue(undefined)}
        onDeviceUpdated={onDeviceUpdated}
        onDeviceDeleted={onDeviceDeleted}
      />,
    );

    fireEvent.click(screen.getByTestId('device-approve-btn-dev-pending'));
    await waitFor(() => expect(onDeviceUpdated).toHaveBeenCalled());
    expect(onTriggerDialogue).toHaveBeenCalledWith('approveDevice');

    fireEvent.click(screen.getByTestId('device-revoke-btn-dev-approved'));
    await waitFor(() => expect(onTriggerDialogue).toHaveBeenCalledWith('revokeDevice'));

    fireEvent.click(screen.getByTestId('device-delete-btn-dev-revoked'));
    fireEvent.click(screen.getByTestId('device-delete-confirm-btn-dev-revoked'));
    await waitFor(() => expect(onDeviceDeleted).toHaveBeenCalledWith('dev-revoked'));
    expect(onTriggerDialogue).toHaveBeenCalledWith('pendingDevice');
  });

  it('triggers storageHigh on initial lobby load when storage is at or above 85% and keeps standing size fixed', async () => {
    const highStorage: StorageStats = {
      usedBytes: 900,
      maxBytes: 1000,
      availableBytes: 100,
      bundleCount: 1,
      fileCount: 2,
    };
    const storageHighTexts = new Set(DIALOGUE_BOOK.actions.storageHigh.map((entry) => entry.text));
    vi.spyOn(apiClient, 'fetchStorageStats').mockResolvedValue(highStorage);
    vi.spyOn(apiClient, 'fetchBundles').mockResolvedValue({
      items: [sampleBundle],
      total: 1,
      limit: 50,
      offset: 0,
    });
    vi.spyOn(apiClient, 'fetchDevices').mockResolvedValue({ items: [] });

    window.history.replaceState({}, '', '/');
    render(<App />);

    await waitFor(() => {
      const text = screen.getByTestId('pc-speech-bubble').querySelector('p')?.textContent ?? '';
      expect(storageHighTexts.has(text)).toBe(true);
    });

    const standingBtn = screen.getByTestId('mobile-ariel-standing-btn');
    expect(standingBtn.className).toContain('shrink-0');
    expect(standingBtn.className).toContain('h-[min(50vh,410px)]');
    expect(screen.getByTestId('mobile-ariel-standing-float').className).toContain('ariel-standing-float');
    expect(screen.getByTestId('pc-ariel-standing-float').className).toContain('ariel-standing-float');
    const pcStandingBtn = screen.getByTestId('pc-ariel-standing-btn');
    expect(pcStandingBtn.className).toContain('h-[clamp(500px,68vh,calc(760px*var(--pc-scale)))]');
  });

  it('keeps MobileLobbyCharacter standing sizing fixed while preserving flex flow above standing', () => {
    const { rerender } = render(
      <MobileLobbyCharacter
        dialogue={{ expr: 'default', text: '짧은 대사' }}
        onTapCharacter={vi.fn()}
      />,
    );
    const shortClasses = screen.getByTestId('mobile-ariel-standing-btn').className;

    rerender(
      <MobileLobbyCharacter
        dialogue={{
          expr: 'smile',
          text: '아주 긴 여러 줄 대사가 들어오더라도 스탠딩 이미지의 높이 클래스와 축소 방지 설정은 전혀 바뀌지 않아야 합니다.',
        }}
        onTapCharacter={vi.fn()}
      />,
    );
    const longClasses = screen.getByTestId('mobile-ariel-standing-btn').className;
    expect(longClasses).toBe(shortClasses);
    expect(longClasses).toContain('shrink-0');
    expect(longClasses).toContain('h-[min(50vh,410px)]');
    expect(longClasses).not.toContain('absolute');
  });

  it('auto-rotates lobby dialogue every 10 seconds and reverts temporary status dialogue after 4 seconds', async () => {
    vi.useFakeTimers();
    try {
      vi.spyOn(apiClient, 'fetchStorageStats').mockResolvedValue(sampleStorage);
      vi.spyOn(apiClient, 'fetchBundles').mockResolvedValue({
        items: [sampleBundle],
        total: 1,
        limit: 50,
        offset: 0,
      });
      vi.spyOn(apiClient, 'fetchDevices').mockResolvedValue({ items: [] });

      window.history.replaceState({}, '', '/');
      render(<App />);

      const initialText = screen.getByTestId('pc-speech-bubble').querySelector('p')?.textContent ?? '';
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10000);
      });
      const rotatedText = screen.getByTestId('pc-speech-bubble').querySelector('p')?.textContent ?? '';
      expect(rotatedText).not.toBe(initialText);

      // Navigate to download view and click a file download to trigger 4-second temporary notice
      await act(async () => {
        fireEvent.click(screen.getByTestId('pc-nav-download'));
        await vi.advanceTimersByTimeAsync(0);
      });
      fireEvent.click(screen.getByTestId('file-download-link-file-1'));
      expect(screen.getByTestId('pc-speech-bubble').querySelector('p')?.textContent).toBe(
        'photo-1.png 다운로드를 시작했어요.',
      );

      await act(async () => {
        await vi.advanceTimersByTimeAsync(4000);
      });
      expect(screen.getByTestId('pc-speech-bubble').querySelector('p')?.textContent).not.toBe(
        'photo-1.png 다운로드를 시작했어요.',
      );

      // Tapping character during the 4-second window cancels revert and keeps the tapped line.
      fireEvent.click(screen.getByTestId('file-download-link-file-1'));
      expect(screen.getByTestId('pc-speech-bubble').querySelector('p')?.textContent).toBe(
        'photo-1.png 다운로드를 시작했어요.',
      );
      fireEvent.click(screen.getByTestId('pc-ariel-standing-btn'));
      const tappedText = screen.getByTestId('pc-speech-bubble').querySelector('p')?.textContent ?? '';
      expect(tappedText).not.toBe('photo-1.png 다운로드를 시작했어요.');
      await act(async () => {
        await vi.advanceTimersByTimeAsync(4000);
      });
      expect(screen.getByTestId('pc-speech-bubble').querySelector('p')?.textContent).toBe(tappedText);

      // Non-lobby view must not auto-rotate after 10 seconds.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10000);
      });
      expect(screen.getByTestId('pc-speech-bubble').querySelector('p')?.textContent).toBe(tappedText);
    } finally {
      vi.useRealTimers();
    }
  });
});
