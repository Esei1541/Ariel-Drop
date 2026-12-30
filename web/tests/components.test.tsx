import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useState } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as apiClient from '../src/api/client';
import { App } from '../src/App';
import { DIALOGUE_BOOK } from '../src/assets/ariel';
import { MobilePortraitDock } from '../src/components/CharacterStage';
import { DevicesPanel } from '../src/components/DevicesPanel';
import { DownloadPanel } from '../src/components/DownloadPanel';
import { MobileTitleBar } from '../src/components/HeaderBar';
import { PcLobbyCorner, PcLobbyPanel } from '../src/components/LobbyView';
import { UploadPanel } from '../src/components/UploadPanel';
import type { BundleDto, PublicDeviceDto, StorageDto, StorageStats } from '../src/types/api';
import { FINE_POINTER_MEDIA_QUERY, MOBILE_MEDIA_QUERY } from '../src/utils/viewport';
import { makeStorage, storageList } from './storageFixtures';

const sampleStorage = makeStorage({
  usedBytes: 600,
  maxBytes: 1000,
  availableBytes: 400,
  bundleCount: 3,
  fileCount: 5,
  bookmarkedBytes: 0,
  bookmarkedBundleCount: 0,
});

const sampleBundle: BundleDto = {
  id: 'bundle-1',
  title: '테스트 묶음',
  memo: '메모 내용',
  totalSize: 2048,
  fileCount: 2,
  createdAt: 1766000000000,
  uploadedByDeviceId: null,
  bookmarked: false,
  tags: [],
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

/** Pastes into `target` and tells whether the page took the paste over. */
function paste(
  target: EventTarget,
  {
    files = [],
    text = '',
    directories = [],
  }: { files?: File[]; text?: string; directories?: string[] },
) {
  const event = new Event('paste', { bubbles: true, cancelable: true });
  const dirFiles = directories.map((name) => new File([], name));
  const items = [
    ...files.map((file) => ({
      kind: 'file',
      type: file.type,
      getAsFile: () => file,
      webkitGetAsEntry: () => ({ isDirectory: false }),
    })),
    ...dirFiles.map((dir) => ({
      kind: 'file',
      type: '',
      getAsFile: () => dir,
      webkitGetAsEntry: () => ({ isDirectory: true }),
    })),
  ];
  Object.defineProperty(event, 'clipboardData', {
    value: {
      items,
      files: [...files, ...dirFiles],
      getData: (type: string) => (type === 'text/plain' ? text : ''),
    },
  });
  act(() => {
    target.dispatchEvent(event);
  });
  return event.defaultPrevented;
}

function renderUploadPanel(storage: StorageDto = sampleStorage) {
  return render(
    <UploadPanel
      storages={[]}
      storage={storage}
      onBackHome={vi.fn()}
      onTriggerDialogue={vi.fn()}
      onTapAmbient={vi.fn()}
      onUploadComplete={vi.fn()}
    />,
  );
}

function pickUploadFile(size: number) {
  fireEvent.change(screen.getByTestId('upload-file-input'), {
    target: { files: [new File([new Uint8Array(size)], 'picked.bin')] },
  });
}

function makeBundle(id: string, changes: Partial<BundleDto> = {}): BundleDto {
  return {
    ...sampleBundle,
    id,
    title: id,
    memo: null,
    fileCount: 1,
    files: [
      {
        ...sampleBundle.files[0]!,
        id: `${id}-file`,
        bundleId: id,
        originalName: `${id}.png`,
        downloadUrl: `/api/v1/files/${id}-file/download`,
      },
    ],
    ...changes,
  };
}

const searchBundles = [
  makeBundle('trip', { title: '제주 여행', tags: ['여행', '사진'], bookmarked: true }),
  makeBundle('work', { title: '회의 자료', memo: '여행 경비 정산', tags: ['업무'] }),
  makeBundle('family', { title: '가족 모임', tags: ['사진'] }),
];

/** Shows the panel as the app does: it takes over what the panel reports. */
function DownloadHarness({
  initial = searchBundles,
  onTriggerDialogue = vi.fn(),
  onAnnounceStatus = vi.fn(),
  onBundlesDeleted = vi.fn(),
}: {
  initial?: BundleDto[];
  onTriggerDialogue?: (action: string) => void;
  onAnnounceStatus?: (text: string) => void;
  onBundlesDeleted?: (ids: string[], storage: StorageStats) => void;
}) {
  const [bundles, setBundles] = useState(initial);
  return (
    <DownloadPanel
      bundles={bundles}
      totalBundles={bundles.length}
      loading={false}
      loadingMore={false}
      errorMessage={null}
      onBackHome={() => {}}
      onTriggerDialogue={onTriggerDialogue}
      onTapAmbient={() => {}}
      onAnnounceStatus={onAnnounceStatus}
      onRefresh={async () => {}}
      onLoadMore={async () => {}}
      onBundleUpdated={(updated) =>
        setBundles((prev) => prev.map((item) => (item.id === updated.id ? updated : item)))
      }
      onBundlesDeleted={(ids, storage) => {
        onBundlesDeleted(ids, storage);
        setBundles((prev) => prev.filter((item) => !ids.includes(item.id)));
      }}
    />
  );
}

const shownBundles = () =>
  screen.queryAllByTestId(/^bundle-card-/).map((card) => card.dataset.testid!.slice(12));

const search = (text: string) =>
  fireEvent.change(screen.getByTestId('download-search-input'), { target: { value: text } });

/** Lets the browser's part of typing happen: letters land in the page, then an event tells of them. */
const typeTag = (text: string) => {
  const editor = screen.getByTestId('download-search-input');
  editor.focus();
  const selection = window.getSelection()!;
  const range = selection.getRangeAt(0);
  if (!(range.startContainer instanceof Text)) {
    const node = document.createTextNode('');
    range.insertNode(node);
    range.setStart(node, 0);
  }
  const node = range.startContainer as Text;
  const offset = range.startOffset;
  node.insertData(offset, text);
  selection.collapse(node, offset + text.length);
  fireEvent.input(editor);
};

const chooseCategory = (key: string) => {
  fireEvent.click(screen.getByTestId('search-category-btn'));
  fireEvent.click(screen.getByTestId(`search-category-${key}`));
};

describe('ArielDrop Web UI Components', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('renders medallion badges with pure numbers and clips mobile circular portrait without extra badges', () => {
    const { rerender } = render(
      <>
        <MobileTitleBar
          pendingCount={0}
          onGoHome={vi.fn()}
          onOpenDevices={vi.fn()}
        />
        <PcLobbyPanel unseenCount={4} onNavigate={vi.fn()} />
        <PcLobbyCorner pendingCount={0} onOpenDevices={vi.fn()} />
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
    expect(portraitBtn).toHaveClass('portrait-circle');
    expect(portraitBtn.children).toHaveLength(1);

    rerender(
      <>
        <MobileTitleBar
          pendingCount={2}
          onGoHome={vi.fn()}
          onOpenDevices={vi.fn()}
        />
        <PcLobbyPanel unseenCount={4} onNavigate={vi.fn()} />
        <PcLobbyCorner pendingCount={2} onOpenDevices={vi.fn()} />
      </>,
    );
    expect(screen.getByTestId('pc-pending-badge')).toHaveTextContent(/^2$/);
    expect(screen.getByTestId('mobile-pending-badge')).toHaveTextContent(/^2$/);
  });

  it('keeps upload disabled while empty and handles manyFiles dialogue, oversize 413 block, and FIFO confirmation in UploadPanel', async () => {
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
        storages={[]}
        storage={sampleStorage}
        onBackHome={vi.fn()}
        onTriggerDialogue={onTriggerDialogue}
        onTapAmbient={vi.fn()}
        onAnnounceStatus={onAnnounceStatus}
        onUploadComplete={onUploadComplete}
      />,
    );

    expect(screen.getByTestId('upload-submit-btn')).toBeDisabled();
    expect(screen.getByTestId('upload-empty-file-placeholder')).toHaveTextContent(
      '클릭하거나 파일을 끌어다 놓으세요',
    );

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

    // FIFO boundary (600 used + 500 = 1100 > 1000, but 500 <= 1000) -> asks in a dialog
    fireEvent.click(screen.getByTestId('upload-clear-btn'));
    const fifoFile = new File([new Uint8Array(500)], 'fifo.bin');
    fireEvent.change(input, { target: { files: [fifoFile] } });
    const evictions = vi
      .spyOn(apiClient, 'fetchEvictions')
      .mockResolvedValue({ bundleCount: 2, totalBytes: 300 });
    fireEvent.click(screen.getByTestId('upload-submit-btn'));
    expect(await screen.findByTestId('alert-dialog')).toHaveTextContent(
      '오래된 묶음을 삭제하고 업로드할까요?용량 상한을 넘어 묶음 2개, 300 B가 삭제됩니다.',
    );
    expect(evictions).toHaveBeenCalledWith('default', 500);
    fireEvent.click(screen.getByTestId('alert-cancel-btn'));
    expect(screen.queryByTestId('alert-dialog')).toBeNull();
    expect(uploadSpy).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId('upload-submit-btn'));
    fireEvent.click(await screen.findByTestId('alert-confirm-btn'));
    await waitFor(() => expect(uploadSpy).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(onUploadComplete).toHaveBeenCalledTimes(1));
    expect(onTriggerDialogue).toHaveBeenCalledWith('uploadSuccess');
    expect(onAnnounceStatus).toHaveBeenCalledWith(
      '1개의 파일을 업로드했어요. 오래된 묶음 1개를 정리했어요.',
      'smile',
    );
    // PC viewport must not render the mobile bottom sheet
    fireEvent.click(screen.getByTestId('upload-dropzone'));
    expect(screen.queryByTestId('upload-picker-sheet')).toBeNull();
  });

  it('adds pasted captures named by their time and keeps the names of pasted files', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 11, 21, 9, 5, 7));
    try {
      renderUploadPanel();
      const prevented = paste(window, {
        files: [
          new File(['a'], 'image.png', { type: 'image/png' }),
          new File(['b'], '', { type: 'image/png' }),
          new File(['c'], '보고서.pdf', { type: 'application/pdf' }),
        ],
      });
      expect(prevented).toBe(true);
      const list = screen.getByTestId('upload-file-list');
      expect(list).toHaveTextContent('캡처 2026-12-21 090507.png');
      expect(list).toHaveTextContent('캡처 2026-12-21 090507 (2).png');
      expect(list).toHaveTextContent('보고서.pdf');
      expect(screen.getByTestId('upload-submit-btn')).toBeEnabled();

      // A second paste within the same second numbers against existing items.
      expect(paste(window, { files: [new File(['d'], 'image.png', { type: 'image/png' })] })).toBe(true);
      expect(list).toHaveTextContent('캡처 2026-12-21 090507 (3).png');

      // Directories are ignored, even when pasted alone.
      expect(paste(window, { directories: ['빈 폴더'] })).toBe(false);
      expect(list).not.toHaveTextContent('빈 폴더');
      expect(paste(window, { files: [new File(['e'], 'ok.txt')], directories: ['제외 폴더'] })).toBe(true);
      expect(list).toHaveTextContent('ok.txt');
      expect(list).not.toHaveTextContent('제외 폴더');
    } finally {
      vi.useRealTimers();
    }
  });

  it('leaves pasted text in the title and memo fields but takes a lone picture there', () => {
    renderUploadPanel();
    const title = screen.getByTestId('upload-title-input');
    const memo = screen.getByTestId('upload-memo-input');
    const picture = () => new File(['a'], 'image.png', { type: 'image/png' });

    title.focus();
    expect(paste(title, { text: '붙여넣은 글' })).toBe(false);
    expect(paste(title, { text: '글과 함께', files: [picture()] })).toBe(false);
    memo.focus();
    expect(paste(memo, { text: '메모 글', files: [picture()] })).toBe(false);
    expect(screen.queryByTestId('upload-file-list')).toBeNull();

    expect(paste(memo, { files: [picture()] })).toBe(true);
    expect(screen.getByTestId('upload-file-list')).toHaveTextContent(/캡처 \d{4}-\d{2}-\d{2} \d{6}\.png/);
  });

  it('ignores a paste while uploading', async () => {
    vi.spyOn(apiClient, 'uploadBundleWithProgress').mockReturnValue(new Promise(() => {}));
    renderUploadPanel();
    fireEvent.change(screen.getByTestId('upload-file-input'), {
      target: { files: [new File(['a'], 'first.txt')] },
    });
    fireEvent.click(screen.getByTestId('upload-submit-btn'));
    await screen.findByTestId('upload-cancel-btn');

    const prevented = paste(window, { files: [new File(['b'], 'second.txt')] });
    expect(prevented).toBe(false);
    expect(screen.getByTestId('upload-file-list')).toHaveTextContent('first.txt');
    expect(screen.getByTestId('upload-file-list')).not.toHaveTextContent('second.txt');
  });

  it('renders mobile upload redesign with empty placeholder, bottom sheet, horizontal cards, and lightbox removal', () => {
    const originalMatchMedia = window.matchMedia;
    const originalCreateObjectUrl = URL.createObjectURL;
    const originalRevokeObjectUrl = URL.revokeObjectURL;
    let urlCounter = 0;
    const revokedUrls: string[] = [];

    window.matchMedia = vi.fn().mockImplementation((query: string) => ({
      matches: query === MOBILE_MEDIA_QUERY,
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
          storages={[]}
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
      const submitBtn = screen.getByTestId('upload-submit-btn');

      expect(placeholder.compareDocumentPosition(titleInput) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(titleInput.compareDocumentPosition(memoInput) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(memoInput.compareDocumentPosition(pickBtn) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(screen.getByTestId('upload-bottom-action-bar').contains(submitBtn)).toBe(true);
      expect(submitBtn).toBeDisabled();
      expect(screen.getByLabelText('제목')).toBe(titleInput);
      expect(screen.getByLabelText('메모')).toBe(memoInput);
      fireEvent.change(titleInput, { target: { value: '여행' } });
      expect(screen.getByText('2 / 200')).toBeInTheDocument();
      expect(screen.getByText('0 / 4000')).toBeInTheDocument();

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

      // Select image + ZIP -> horizontal rail, image lightbox preview & remove from list
      const photoFile = new File(['img-bytes'], 'holiday.jpg', { type: 'image/jpeg' });
      const zipFile = new File(['zip-bytes'], 'memo.zip', { type: 'application/zip' });
      fireEvent.change(mediaInput, { target: { files: [photoFile, zipFile] } });

      expect(screen.queryByTestId('upload-empty-file-placeholder')).toBeNull();
      expect(screen.getByTestId('upload-file-rail').children).toHaveLength(2);
      expect(submitBtn).toBeEnabled();

      const previewBtn = screen.getByRole('button', { name: 'holiday.jpg 미리보기' });
      fireEvent.click(previewBtn);
      expect(screen.getByTestId('lightbox-modal')).toBeInTheDocument();
      expect(screen.getByTestId('lightbox-filename')).toHaveTextContent('holiday.jpg');
      expect(screen.getByTestId('upload-lightbox-remove-btn')).toHaveTextContent('목록에서 제거');

      fireEvent.click(screen.getByTestId('upload-lightbox-remove-btn'));
      expect(screen.queryByTestId('lightbox-modal')).toBeNull();
      expect(revokedUrls).toEqual(['blob:test-preview-1']);
      expect(screen.queryByText('holiday.jpg')).toBeNull();
      expect(screen.getByText('memo.zip')).toBeInTheDocument();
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
        return query === MOBILE_MEDIA_QUERY ? isMobile : false;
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
          storages={[]}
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

      // Navigation stops at both ends: C (index 2) is the last image, A (index 0) the first
      fireEvent.click(screen.getByRole('button', { name: 'c.jpg 미리보기' }));
      expect(screen.getByTestId('lightbox-filename')).toHaveTextContent('c.jpg');
      expect(screen.getByTestId('lightbox-next-btn')).toBeDisabled();
      fireEvent.keyDown(window, { key: 'ArrowRight' });
      expect(screen.getByTestId('lightbox-filename')).toHaveTextContent('c.jpg');
      fireEvent.click(screen.getByTestId('lightbox-prev-btn'));
      fireEvent.click(screen.getByTestId('lightbox-prev-btn'));
      expect(screen.getByTestId('lightbox-filename')).toHaveTextContent('a.jpg');
      expect(screen.getByTestId('lightbox-prev-btn')).toBeDisabled();

      // Removing A must stay at index 0 (B, 1 / 2)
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

  it('adds tags by Enter, comma and button, cleans them, and sends them with the upload', async () => {
    const uploadSpy = vi.spyOn(apiClient, 'uploadBundleWithProgress').mockResolvedValue({
      bundle: sampleBundle,
      evictedBundleIds: [],
      storage: sampleStorage,
    });
    renderUploadPanel();
    const input = screen.getByLabelText('태그') as HTMLInputElement;
    expect(input).toHaveAttribute('placeholder', '태그 입력');
    const type = (value: string) => fireEvent.change(input, { target: { value } });
    const tags = () =>
      [...(screen.queryByTestId('upload-tag-list')?.children ?? [])].map((chip) => chip.textContent);

    type('#여름휴가');
    // The Enter that ends a composed letter adds nothing.
    fireEvent.keyDown(input, { key: 'Enter', keyCode: 229 });
    fireEvent.keyDown(input, { key: 'Enter', isComposing: true });
    expect(tags()).toEqual([]);
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(tags()).toEqual(['#여름휴가']);
    expect(input.value).toBe('');

    type('Photo,바');
    expect(tags()).toEqual(['#여름휴가', '#Photo']);
    expect(input.value).toBe('바');
    type('photo');
    fireEvent.click(screen.getByTestId('upload-tag-add-btn'));
    expect(tags()).toEqual(['#여름휴가', '#Photo']);

    type('가'.repeat(51));
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(screen.getByTestId('upload-tag-error')).toHaveTextContent('50자 이하');
    expect(tags()).toHaveLength(2);

    fireEvent.click(screen.getByRole('button', { name: 'Photo 태그 제거' }));
    expect(tags()).toEqual(['#여름휴가']);

    // What is still in the field goes along with the upload.
    type('바다');
    expect(screen.queryByTestId('upload-tag-error')).toBeNull();
    pickUploadFile(10);
    fireEvent.click(screen.getByTestId('upload-submit-btn'));
    await waitFor(() => expect(uploadSpy).toHaveBeenCalledTimes(1));
    expect(uploadSpy.mock.calls[0]![0].tags).toEqual(['여름휴가', '바다']);
    await waitFor(() => expect(tags()).toEqual([]));
    expect(input.value).toBe('');
  });

  it('takes at most 20 tags', () => {
    renderUploadPanel();
    const input = screen.getByTestId('upload-tag-input');
    const typed = Array.from({ length: 21 }, (_, index) => `태그${index}`).join(',');
    fireEvent.change(input, { target: { value: `${typed},` } });
    expect(screen.getByTestId('upload-tag-list').children).toHaveLength(20);
    expect(screen.getByTestId('upload-tag-error')).toHaveTextContent('최대 20개');
    expect(input).toHaveValue('태그20');
  });

  it('keeps refused tags apart by blanks and takes each of them once there is room', async () => {
    const uploadSpy = vi.spyOn(apiClient, 'uploadBundleWithProgress').mockResolvedValue({
      bundle: sampleBundle,
      evictedBundleIds: [],
      storage: sampleStorage,
    });
    renderUploadPanel();
    pickUploadFile(10);
    const input = screen.getByTestId('upload-tag-input');
    const typed = Array.from({ length: 24 }, (_, index) => `태그${index}`).join(',');
    const remove = (tag: string) =>
      fireEvent.click(screen.getByRole('button', { name: `${tag} 태그 제거` }));
    fireEvent.change(input, { target: { value: `${typed},새태그` } });
    expect(input).toHaveValue('태그20 태그21 태그22 태그23 새태그');

    remove('태그0');
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(input).toHaveValue('태그21 태그22 태그23 새태그');
    remove('태그1');
    remove('태그2');
    fireEvent.click(screen.getByTestId('upload-tag-add-btn'));
    expect(input).toHaveValue('태그23 새태그');

    // Tags that do not fit stop the upload.
    fireEvent.click(screen.getByTestId('upload-submit-btn'));
    expect(uploadSpy).not.toHaveBeenCalled();
    expect(screen.getByTestId('upload-tag-error')).toHaveTextContent('최대 20개');
    expect(input).toHaveValue('태그23 새태그');

    remove('태그3');
    remove('태그4');
    fireEvent.click(screen.getByTestId('upload-submit-btn'));
    await waitFor(() => expect(uploadSpy).toHaveBeenCalledTimes(1));
    const sent = uploadSpy.mock.calls[0]![0].tags;
    expect(sent).toHaveLength(20);
    expect(sent!.slice(-5)).toEqual(['태그20', '태그21', '태그22', '태그23', '새태그']);
    await waitFor(() => expect(input).toHaveValue(''));
  });

  it('blocks the upload when bookmarked bundles leave no room, without asking for a cleanup', () => {
    const { unmount } = renderUploadPanel({
      ...sampleStorage,
      usedBytes: 1000,
      bookmarkedBytes: 1000,
    });
    const banner = () => screen.getByTestId('upload-bookmark-banner');
    expect(banner()).toHaveTextContent('북마크된 묶음으로 저장 공간이 가득 차 업로드할 수 없습니다');
    expect(banner()).toHaveTextContent('북마크 1000 B / 1000 B');
    pickUploadFile(10);
    expect(screen.getByTestId('upload-submit-btn')).toBeDisabled();
    unmount();

    renderUploadPanel({ ...sampleStorage, usedBytes: 900, bookmarkedBytes: 600 });
    expect(screen.queryByTestId('upload-bookmark-banner')).toBeNull();
    pickUploadFile(500);
    expect(banner()).toHaveTextContent('북마크된 묶음으로 저장 공간이 부족해 업로드할 수 없습니다');
    expect(banner()).toHaveTextContent('북마크 600 B / 1000 B');
    expect(screen.getByTestId('upload-submit-btn')).toBeDisabled();

    // A smaller bundle fits beside the bookmarks once older ones are cleaned up.
    fireEvent.click(screen.getByTestId('upload-clear-btn'));
    pickUploadFile(300);
    expect(screen.queryByTestId('upload-bookmark-banner')).toBeNull();
    expect(screen.getByTestId('upload-submit-btn')).toBeEnabled();
  });

  it('covers the form and the footer while files are dragged over the PC upload', () => {
    renderUploadPanel();
    fireEvent.dragOver(screen.getByTestId('upload-panel'));
    const overlay = screen.getByTestId('upload-drop-overlay');
    expect(overlay).toHaveTextContent('여기에 놓기');
    expect(overlay.parentElement).toHaveClass('pc-upload-body');
    expect(overlay.nextElementSibling).toHaveClass('pc-upload-form');
    expect(overlay.nextElementSibling?.nextElementSibling).toHaveClass('pc-upload-footer');
  });

  it('searches by category and resets a search without results', () => {
    render(<DownloadHarness />);
    const input = screen.getByTestId('download-search-input');
    expect(input).toHaveAttribute('placeholder', '검색어 입력');
    search('여행');
    expect(shownBundles()).toEqual(['trip', 'work']);

    chooseCategory('title');
    expect(input).toHaveAttribute('placeholder', '게시물 이름 검색');
    expect(shownBundles()).toEqual(['trip']);
    chooseCategory('file');
    expect(input).toHaveAttribute('placeholder', '파일명 검색');
    expect(screen.getByTestId('download-no-results')).toHaveTextContent('검색 결과가 없어요');
    search('FAMILY.PNG');
    expect(shownBundles()).toEqual(['family']);

    fireEvent.click(screen.getByRole('button', { name: '검색어 지우기' }));
    expect(shownBundles()).toEqual(['trip', 'work', 'family']);
    search('없는 파일');
    fireEvent.click(screen.getByTestId('search-reset-btn'));
    expect(shownBundles()).toEqual(['trip', 'work', 'family']);
    expect(input).toHaveValue('');
  });

  it('closes the search menus on Escape and on a press outside', () => {
    render(<DownloadHarness />);
    fireEvent.click(screen.getByTestId('search-category-btn'));
    expect(screen.getByTestId('search-category-menu')).toBeInTheDocument();
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(screen.queryByTestId('search-category-menu')).toBeNull();
    fireEvent.click(screen.getByTestId('search-category-btn'));
    fireEvent.pointerDown(document.body);
    expect(screen.queryByTestId('search-category-menu')).toBeNull();
  });

  it('suggests tags with their bundle counts, only of bookmarked bundles while these are shown', () => {
    render(<DownloadHarness />);
    const suggestions = () =>
      [...(screen.queryByTestId('search-suggest-menu')?.children ?? [])].map((item) => item.textContent);
    chooseCategory('tag');
    fireEvent.focus(screen.getByTestId('download-search-input'));
    expect(suggestions()).toHaveLength(3);
    expect(suggestions()[0]).toBe('사진2');
    typeTag('#업');
    expect(suggestions()).toEqual(['업무1']);
    fireEvent.click(screen.getByTestId('search-suggest-업무'));
    expect(shownBundles()).toEqual(['work']);
    expect(suggestions()).toEqual([]);

    fireEvent.click(screen.getByTestId('search-clear-btn'));
    fireEvent.click(screen.getByTestId('bookmark-filter-btn'));
    fireEvent.click(screen.getByTestId('download-search-input'));
    expect(suggestions().sort()).toEqual(['사진1', '여행1']);
  });

  it('toggles bookmarks and drops an unbookmarked bundle from the bookmark view', async () => {
    const onAnnounceStatus = vi.fn();
    const toggleSpy = vi
      .spyOn(apiClient, 'toggleBundleBookmark')
      .mockImplementation(async (id, bookmarked) => ({
        bundle: { ...searchBundles.find((bundle) => bundle.id === id)!, bookmarked },
        storage: sampleStorage,
      }));
    render(<DownloadHarness onAnnounceStatus={onAnnounceStatus} />);
    expect(screen.getByTestId('bundle-tags-trip')).toHaveTextContent('#여행#사진');

    fireEvent.click(screen.getByTestId('bundle-bookmark-btn-work'));
    await waitFor(() => expect(screen.getByTestId('bundle-bookmark-btn-work')).toHaveClass('on'));
    expect(toggleSpy).toHaveBeenLastCalledWith('work', true);
    expect(onAnnounceStatus).toHaveBeenLastCalledWith('자동 정리에서 제외해 뒀어요.', 'smile');

    const filter = screen.getByTestId('bookmark-filter-btn');
    fireEvent.click(filter);
    expect(filter).toHaveAttribute('aria-pressed', 'true');
    expect(shownBundles()).toEqual(['trip', 'work']);
    fireEvent.click(screen.getByTestId('bundle-bookmark-btn-work'));
    await waitFor(() => expect(shownBundles()).toEqual(['trip']));
    expect(onAnnounceStatus).toHaveBeenLastCalledWith('북마크를 해제했어요.', 'default');
    fireEvent.click(screen.getByTestId('bundle-bookmark-btn-trip'));
    expect(await screen.findByTestId('download-no-bookmarks')).toHaveTextContent(
      '북마크된 파일 묶음이 없어요',
    );
    fireEvent.click(screen.getByTestId('show-all-btn'));
    expect(shownBundles()).toEqual(['trip', 'work', 'family']);
  });

  it('keeps the picks of the delete mode over searches and deletes them together', async () => {
    const onTriggerDialogue = vi.fn();
    const onBundlesDeleted = vi.fn();
    const deleteSpy = vi.spyOn(apiClient, 'batchDeleteBundles').mockImplementation(async (ids) => ({
      deletedIds: ids,
      deletedCount: ids.length,
      storage: { ...sampleStorage, bundleCount: 1 },
    }));
    render(
      <DownloadHarness onTriggerDialogue={onTriggerDialogue} onBundlesDeleted={onBundlesDeleted} />,
    );
    fireEvent.click(screen.getByTestId('bulk-delete-mode-btn'));
    expect(onTriggerDialogue).toHaveBeenLastCalledWith('enterDeleteMode');
    const head = within(screen.getByTestId('delete-mode-head'));
    expect(head.getByRole('heading')).toHaveTextContent(/^삭제하기$/);
    expect(screen.queryByTestId('panel-back-home-btn')).toBeNull();
    expect(screen.queryByTestId('bundle-actions-trip')).toBeNull();
    expect(screen.queryByTestId('file-download-link-trip-file')).toBeNull();
    expect(screen.queryByTestId('file-preview-btn-trip-file')).toBeNull();
    expect(screen.getByAltText('trip.png')).toBeInTheDocument();
    expect(screen.getByTestId('bundle-bookmark-mark-trip').querySelector('svg')).toHaveAttribute(
      'width',
      '14',
    );
    expect(screen.queryByTestId('bundle-bookmark-mark-work')).toBeNull();

    const confirm = screen.getByTestId('bulk-delete-confirm-btn');
    expect(confirm).toHaveTextContent(/^삭제 확인$/);
    expect(confirm).toBeDisabled();

    fireEvent.click(screen.getByTestId('bundle-card-trip'));
    expect(screen.getByTestId('bundle-card-trip')).toHaveClass('selected-for-delete');
    expect(confirm).toHaveTextContent('1개 삭제 확인');
    expect(head.getByRole('heading')).toHaveTextContent(/^삭제하기$/);

    // Another search hides the first pick but keeps it, with its bookmark.
    search('회의');
    expect(shownBundles()).toEqual(['work']);
    expect(screen.getByTestId('delete-bookmark-note')).toHaveTextContent('북마크 1개 포함');
    const selectAll = screen.getByTestId('select-all-btn');
    fireEvent.click(selectAll);
    expect(selectAll).toHaveTextContent('선택 해제');
    expect(confirm).toHaveTextContent('2개 삭제 확인');
    fireEvent.click(selectAll);
    expect(selectAll).toHaveTextContent('전체 선택');
    expect(confirm).toHaveTextContent('1개 삭제 확인');
    // The check itself toggles once, like the rest of the card.
    fireEvent.click(screen.getByTestId('bundle-select-work'));
    expect(screen.getByTestId('bundle-select-work')).toHaveAttribute('aria-checked', 'true');
    expect(confirm).toHaveTextContent('2개 삭제 확인');

    fireEvent.click(confirm);
    await waitFor(() => expect(screen.queryByTestId('delete-mode-head')).toBeNull());
    expect(deleteSpy).toHaveBeenCalledWith(['trip', 'work'], undefined);
    expect(onBundlesDeleted).toHaveBeenCalledWith(
      ['trip', 'work'],
      expect.objectContaining({ bundleCount: 1 }),
    );
    expect(onTriggerDialogue).toHaveBeenLastCalledWith('doneDelete');
    fireEvent.click(screen.getByTestId('search-clear-btn'));
    expect(shownBundles()).toEqual(['family']);
  });

  it('keeps the picks when deleting fails, and forgets them when the mode is left', async () => {
    vi.spyOn(apiClient, 'batchDeleteBundles').mockRejectedValue(
      new apiClient.ApiClientError(500, 'HTTP_500', '서버 오류'),
    );
    render(<DownloadHarness />);
    fireEvent.click(screen.getByTestId('bulk-delete-mode-btn'));
    fireEvent.click(screen.getByTestId('bundle-card-work'));
    fireEvent.click(screen.getByTestId('bulk-delete-confirm-btn'));
    expect(await screen.findByRole('alert')).toHaveTextContent('서버 오류');
    expect(screen.getByTestId('bulk-delete-confirm-btn')).toHaveTextContent('1개 삭제 확인');

    fireEvent.click(screen.getByTestId('delete-mode-cancel-btn'));
    expect(screen.getByTestId('bundle-actions-work')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('bulk-delete-mode-btn'));
    expect(screen.getByTestId('bulk-delete-confirm-btn')).toBeDisabled();
  });

  it('centers the loading and empty states and locks the header buttons meanwhile', () => {
    const panel = (loading: boolean) => (
      <DownloadPanel
        bundles={[]}
        totalBundles={0}
        loading={loading}
        loadingMore={false}
        errorMessage={null}
        onBackHome={vi.fn()}
        onTriggerDialogue={vi.fn()}
        onTapAmbient={vi.fn()}
        onRefresh={vi.fn().mockResolvedValue(undefined)}
        onLoadMore={vi.fn().mockResolvedValue(undefined)}
        onBundlesDeleted={vi.fn()}
      />
    );
    const { rerender } = render(panel(true));
    expect(screen.getByTestId('download-loading')).toHaveClass('list-center', 'loading');
    expect(screen.getByTestId('download-loading')).toHaveTextContent('목록을 불러오는 중이에요...');
    expect(screen.getByTestId('bulk-delete-mode-btn')).toBeDisabled();
    expect(screen.getByTestId('bookmark-filter-btn')).toBeDisabled();
    rerender(panel(false));
    expect(screen.getByTestId('download-empty')).toHaveTextContent('저장된 파일 묶음이 없어요');
    expect(screen.getByTestId('bulk-delete-mode-btn')).toBeDisabled();
    expect(screen.queryByTestId('download-search')).toBeNull();
  });

  it('has the server search and ends the search with the screen', async () => {
    const listSpy = vi.spyOn(apiClient, 'fetchBundles').mockImplementation(async (options = {}) => {
      const items = searchBundles.filter(
        (bundle) =>
          (!options.bookmarked || bundle.bookmarked) &&
          (!options.q || bundle.title!.includes(options.q)),
      );
      return { items, total: items.length, limit: 50, offset: 0 };
    });
    const tagSpy = vi
      .spyOn(apiClient, 'fetchTags')
      .mockResolvedValue({ tags: [{ tag: '서버 태그', count: 7 }] });
    vi.spyOn(apiClient, 'fetchStorages').mockResolvedValue(storageList(sampleStorage));
    vi.spyOn(apiClient, 'fetchDevices').mockResolvedValue({ items: [] });
    window.history.replaceState({}, '', '/download');
    try {
      render(<App />);
      await waitFor(() => expect(shownBundles()).toHaveLength(3));
      expect(listSpy).toHaveBeenLastCalledWith({ storageId: 'default', limit: 50, offset: 0 });

      listSpy.mockClear();
      search('제');
      search('제주');
      await waitFor(() => expect(shownBundles()).toEqual(['trip']));
      // Only the text after the pause was sent.
      expect(listSpy.mock.calls).toEqual([[{ storageId: 'default', limit: 50, offset: 0, q: '제주', category: 'all' }]]);

      fireEvent.click(screen.getByTestId('search-clear-btn'));
      await waitFor(() => expect(shownBundles()).toHaveLength(3));
      fireEvent.click(screen.getByTestId('bookmark-filter-btn'));
      await waitFor(() => expect(shownBundles()).toEqual(['trip']));
      expect(listSpy).toHaveBeenLastCalledWith({ storageId: 'default', limit: 50, offset: 0, bookmarked: true });
      expect(tagSpy).toHaveBeenLastCalledWith({ storageId: 'default', bookmarked: true });
      chooseCategory('tag');
      fireEvent.focus(screen.getByTestId('download-search-input'));
      expect(await screen.findByTestId('search-suggest-서버 태그')).toHaveTextContent('7');

      // Leaving the screen ends the search.
      fireEvent.click(screen.getByTestId('panel-back-home-btn'));
      await waitFor(() => expect(listSpy).toHaveBeenLastCalledWith({ storageId: 'default', limit: 50, offset: 0 }));
    } finally {
      window.history.replaceState({}, '', '/');
    }
  });

  it('reloads the searched list quietly when the window is focused and the bundle count changed', async () => {
    let stored = searchBundles;
    const listSpy = vi.spyOn(apiClient, 'fetchBundles').mockImplementation(async (options = {}) => {
      const items = stored.filter((bundle) => !options.q || bundle.title!.includes(options.q));
      return { items, total: items.length, limit: 50, offset: 0 };
    });
    const storageSpy = vi
      .spyOn(apiClient, 'fetchStorages')
      .mockImplementation(async () =>
        storageList({ ...sampleStorage, bundleCount: stored.length }),
      );
    vi.spyOn(apiClient, 'fetchTags').mockResolvedValue({ tags: [] });
    vi.spyOn(apiClient, 'fetchDevices').mockResolvedValue({ items: [] });
    window.history.replaceState({}, '', '/download');
    try {
      render(<App />);
      await waitFor(() => expect(shownBundles()).toHaveLength(3));
      search('여행');
      await waitFor(() => expect(shownBundles()).toEqual(['trip']));

      // The same count leaves the list alone.
      listSpy.mockClear();
      storageSpy.mockClear();
      await act(async () => {
        fireEvent.focus(window);
      });
      expect(storageSpy).toHaveBeenCalledTimes(1);
      expect(listSpy).not.toHaveBeenCalled();

      stored = [makeBundle('new', { title: '부산 여행' }), ...searchBundles];
      fireEvent.focus(window);
      await waitFor(() => expect(shownBundles()).toEqual(['new', 'trip']));
      expect(listSpy.mock.calls).toEqual([[{ storageId: 'default', limit: 50, offset: 0, q: '여행', category: 'all' }]]);
      expect(screen.getByTestId('download-search-input')).toHaveValue('여행');

      // Other screens load the list when it is opened.
      fireEvent.click(screen.getByTestId('panel-back-home-btn'));
      await waitFor(() => expect(listSpy).toHaveBeenCalledTimes(2));
      listSpy.mockClear();
      stored = searchBundles;
      await act(async () => {
        fireEvent.focus(window);
      });
      expect(listSpy).not.toHaveBeenCalled();
    } finally {
      window.history.replaceState({}, '', '/');
    }
  });

  it('handles LightboxModal navigation and horizontal file blocks in DownloadPanel', async () => {
    const onTriggerDialogue = vi.fn();
    const onAnnounceStatus = vi.fn();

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
        onBundlesDeleted={vi.fn()}
      />,
    );

    // Borderless icon-only header buttons and card layout
    const backBtn = screen.getByTestId('panel-back-home-btn');
    expect(backBtn).toHaveAttribute('aria-label', '홈으로');
    expect(backBtn).toHaveClass('icon-btn-frameless');
    const refreshBtn = screen.getByTestId('panel-refresh-btn');
    expect(refreshBtn).toHaveAttribute('aria-label', '새로고침');
    expect(refreshBtn).toHaveClass('icon-btn-frameless');

    // Horizontal file rail sits before the bottom action row, and ZIP uses royal gold
    const rail = screen.getByTestId('bundle-file-rail-bundle-1');
    const actions = screen.getByTestId('bundle-actions-bundle-1');
    expect(rail.children).toHaveLength(3);
    expect(rail.compareDocumentPosition(actions) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByTestId('bundle-zip-link-bundle-1')).toHaveClass('ariel-btn', 'royal');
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
    fireEvent.click(screen.getByTestId('lightbox-next-btn'));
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
    expect(screen.queryByRole('button', { name: '묶음 삭제' })).toBeNull();
  });

  it('centers the loading and empty states of DevicesPanel', () => {
    const panel = (loading: boolean, devices: PublicDeviceDto[]) => (
      <DevicesPanel
        devices={devices}
        loading={loading}
        errorMessage={null}
        onBackHome={vi.fn()}
        onTriggerDialogue={vi.fn()}
        onTapAmbient={vi.fn()}
        onRefresh={vi.fn().mockResolvedValue(undefined)}
        onDeviceUpdated={vi.fn()}
        onDeviceDeleted={vi.fn()}
      />
    );
    const { rerender } = render(panel(true, []));
    expect(screen.getByRole('status')).toHaveClass('list-center', 'loading');
    expect(screen.getByRole('status')).toHaveTextContent('기기 목록을 불러오는 중이에요...');
    rerender(panel(false, [sampleDevices[1]!]));
    fireEvent.click(screen.getByRole('tab', { name: /대기/ }));
    const page = document.querySelector<HTMLElement>('.tab-slide-page[data-active="true"]')!;
    const center = within(page).getByText('해당하는 기기가 없습니다.').parentElement!;
    expect(center).toHaveClass('list-center');
    // Right inside the scrolling body, whose fade goes away for it.
    expect(center.parentElement).toHaveClass('pc-panel-scroll');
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

    // A device has a card on each page it belongs to, of which one page is open.
    const page = () => {
      const open = document.querySelectorAll<HTMLElement>('.tab-slide-page:not([inert])');
      expect(open).toHaveLength(1);
      expect(open[0]).not.toHaveAttribute('aria-hidden');
      return within(open[0]!);
    };
    expect(page().getByTestId('device-card-dev-pending')).toHaveTextContent('PENDING APPROVAL');
    expect(page().getByTestId('device-card-dev-revoked')).toHaveTextContent('재승인');
    fireEvent.click(screen.getByRole('tab', { name: /차단/ }));
    expect(page().getByTestId('device-card-dev-revoked')).toBeInTheDocument();
    expect(page().queryByTestId('device-card-dev-pending')).toBeNull();
    fireEvent.click(screen.getByRole('tab', { name: /전체/ }));

    fireEvent.click(page().getByTestId('device-approve-btn-dev-pending'));
    await waitFor(() => expect(onDeviceUpdated).toHaveBeenCalled());
    expect(onTriggerDialogue).toHaveBeenCalledWith('approveDevice');

    fireEvent.click(page().getByTestId('device-revoke-btn-dev-approved'));
    await waitFor(() => expect(onTriggerDialogue).toHaveBeenCalledWith('revokeDevice'));

    fireEvent.click(page().getByTestId('device-delete-btn-dev-revoked'));
    fireEvent.click(page().getByTestId('device-delete-confirm-btn-dev-revoked'));
    await waitFor(() => expect(onDeviceDeleted).toHaveBeenCalledWith('dev-revoked'));
    expect(onTriggerDialogue).toHaveBeenCalledWith('pendingDevice');
  });

  it('triggers storageHigh on initial lobby load when storage is at or above 85%', async () => {
    const highStorage = makeStorage({
      usedBytes: 900,
      maxBytes: 1000,
      availableBytes: 100,
      bundleCount: 1,
      fileCount: 2,
      bookmarkedBytes: 0,
      bookmarkedBundleCount: 0,
    });
    const storageHighTexts = new Set(DIALOGUE_BOOK.actions.storageHigh.map((entry) => entry.text));
    vi.spyOn(apiClient, 'fetchStorages').mockResolvedValue(storageList(highStorage));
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

    expect(screen.queryByTestId('mobile-ariel-standing-btn')).toBeNull();
  });

  it('keeps files picked on a phone when rotating switches to the PC layout and back', async () => {
    const originalMatchMedia = window.matchMedia;
    let isMobile = true;
    const listeners = new Set<() => void>();
    window.matchMedia = vi.fn().mockImplementation((query: string) => ({
      get matches() {
        return isMobile;
      },
      media: query,
      addEventListener: (_event: string, fn: () => void) => listeners.add(fn),
      removeEventListener: (_event: string, fn: () => void) => listeners.delete(fn),
    }));
    vi.spyOn(apiClient, 'fetchStorages').mockResolvedValue(storageList(sampleStorage));
    vi.spyOn(apiClient, 'fetchBundles').mockResolvedValue({ items: [], total: 0, limit: 50, offset: 0 });
    vi.spyOn(apiClient, 'fetchDevices').mockResolvedValue({ items: [] });

    try {
      window.history.replaceState({}, '', '/upload');
      render(<App />);
      await act(async () => {});
      expect(screen.getByTestId('mobile-portrait-dock')).toBeInTheDocument();
      fireEvent.change(screen.getByTestId('upload-file-input'), {
        target: { files: [new File(['a'], 'kept.txt')] },
      });

      for (const mobile of [false, true]) {
        act(() => {
          isMobile = mobile;
          listeners.forEach((fn) => fn());
        });
        expect(screen.getByText('kept.txt')).toBeInTheDocument();
        expect(screen.queryByTestId('pc-speech-bubble') === null).toBe(mobile);
      }
    } finally {
      window.matchMedia = originalMatchMedia;
      window.history.replaceState({}, '', '/');
    }
  });

  it('auto-rotates lobby dialogue every 10 seconds and reverts temporary status dialogue after 4 seconds', async () => {
    vi.useFakeTimers();
    try {
      vi.spyOn(apiClient, 'fetchStorages').mockResolvedValue(storageList(sampleStorage));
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

  it('uses portrait orientation in MOBILE_MEDIA_QUERY and keeps PC picker UX on fine-pointer portrait web', async () => {
    expect(MOBILE_MEDIA_QUERY).toBe('(max-width: 599px), (orientation: portrait)');
    const originalMatchMedia = window.matchMedia;
    window.matchMedia = vi.fn().mockImplementation((query: string) => ({
      matches: query === MOBILE_MEDIA_QUERY || query === FINE_POINTER_MEDIA_QUERY,
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }));

    try {
      const fileClickSpy = vi.spyOn(HTMLInputElement.prototype, 'click').mockImplementation(() => {});
      render(
        <UploadPanel
          storages={[sampleStorage]}
          storage={sampleStorage}
          onPickStorage={vi.fn()}
          onBackHome={vi.fn()}
          onTriggerDialogue={vi.fn()}
          onTapAmbient={vi.fn()}
          onUploadComplete={vi.fn()}
        />,
      );

      expect(screen.getByTestId('upload-panel')).toHaveClass('mobile-panel');
      expect(screen.getByTestId('upload-empty-file-placeholder')).toHaveTextContent(
        '클릭하거나 파일을 끌어다 놓으세요',
      );
      fireEvent.click(screen.getByTestId('upload-dropzone'));
      expect(screen.queryByTestId('upload-picker-sheet')).toBeNull();
      expect(fileClickSpy).toHaveBeenCalledTimes(1);
      fileClickSpy.mockRestore();
    } finally {
      window.matchMedia = originalMatchMedia;
    }
  });
});
