import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as apiClient from '../src/api/client';
import { App } from '../src/App';
import { BundleEditPanel } from '../src/components/BundleEditPanel';
import { DownloadPanel } from '../src/components/DownloadPanel';
import type { BundleDto } from '../src/types/api';
import { makeStorage, storageList } from './storageFixtures';

const baseStorage = makeStorage({
  usedBytes: 600,
  maxBytes: 1000,
  availableBytes: 400,
  bundleCount: 2,
  fileCount: 3,
  bookmarkedBytes: 0,
  bookmarkedBundleCount: 0,
});

const editableBundle: BundleDto = {
  id: 'bundle-edit-1',
  title: '기존 묶음',
  memo: '기존 메모',
  totalSize: 300,
  fileCount: 2,
  createdAt: 1766000000000,
  uploadedByDeviceId: null,
  bookmarked: true,
  tags: ['여행', '사진'],
  archiveUrl: '/api/v1/bundles/bundle-edit-1/archive',
  files: [
    {
      id: 'f-img',
      bundleId: 'bundle-edit-1',
      originalName: 'sunset.png',
      mimeType: 'image/png',
      size: 200,
      sha256: 'aaa',
      hasThumbnail: true,
      width: 240,
      height: 160,
      sortOrder: 0,
      createdAt: 1766000000000,
      downloadUrl: '/api/v1/files/f-img/download',
      thumbnailUrl: '/api/v1/files/f-img/thumb',
      previewUrl: '/api/v1/files/f-img/preview',
    },
    {
      id: 'f-pdf',
      bundleId: 'bundle-edit-1',
      originalName: 'schedule.pdf',
      mimeType: 'application/pdf',
      size: 100,
      sha256: 'bbb',
      hasThumbnail: false,
      width: null,
      height: null,
      sortOrder: 1,
      createdAt: 1766000000000,
      downloadUrl: '/api/v1/files/f-pdf/download',
      thumbnailUrl: null,
      previewUrl: null,
    },
  ],
};

const otherBundle: BundleDto = {
  ...editableBundle,
  id: 'bundle-other-2',
  title: '다른 묶음',
  memo: null,
  totalSize: 300,
  fileCount: 1,
  bookmarked: false,
  tags: ['업무'],
  archiveUrl: '/api/v1/bundles/bundle-other-2/archive',
  files: [
    {
      ...editableBundle.files[1]!,
      id: 'f-other',
      bundleId: 'bundle-other-2',
      originalName: 'other.txt',
      mimeType: 'text/plain',
      size: 300,
      sortOrder: 0,
      downloadUrl: '/api/v1/files/f-other/download',
    },
  ],
};

describe('BundleEditPanel & Download edit flow', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    window.history.replaceState({}, '', '/');
  });

  it('places the edit button immediately to the left of the bookmark button and hides it in delete mode', () => {
    const onEditBundle = vi.fn();
    render(
      <DownloadPanel
        bundles={[editableBundle]}
        totalBundles={1}
        loading={false}
        loadingMore={false}
        errorMessage={null}
        onBackHome={vi.fn()}
        onTriggerDialogue={vi.fn()}
        onTapAmbient={vi.fn()}
        onRefresh={vi.fn().mockResolvedValue(undefined)}
        onLoadMore={vi.fn().mockResolvedValue(undefined)}
        onEditBundle={onEditBundle}
        onBundlesDeleted={vi.fn()}
      />,
    );

    const bookmarkBtn = screen.getByTestId('bundle-bookmark-btn-bundle-edit-1');
    const moreBtn = screen.getByTestId('bundle-more-btn-bundle-edit-1');
    expect(bookmarkBtn.nextElementSibling?.contains(moreBtn)).toBe(true);
    expect(screen.queryByTestId('bundle-edit-btn-bundle-edit-1')).toBeNull();

    fireEvent.click(moreBtn);
    const editBtn = screen.getByTestId('bundle-edit-btn-bundle-edit-1');
    expect(screen.getByTestId('bundle-share-btn-bundle-edit-1')).toHaveTextContent('외부 공유');
    expect(screen.getByTestId('bundle-direct-btn-bundle-edit-1')).toHaveTextContent('직접 전송');

    fireEvent.click(editBtn);
    expect(onEditBundle).toHaveBeenCalledWith(editableBundle);

    fireEvent.click(screen.getByTestId('bulk-delete-mode-btn'));
    expect(screen.queryByTestId('bundle-more-btn-bundle-edit-1')).toBeNull();
    expect(screen.queryByTestId('bundle-edit-btn-bundle-edit-1')).toBeNull();
  });

  it('supports New badge, marked-for-delete toggle/undo, clear/restore all, lightbox toggle, unsubmitted tag auto-commit, and saving', async () => {
    const updateSpy = vi.spyOn(apiClient, 'updateBundleWithProgress').mockResolvedValue({
      bundle: {
        ...editableBundle,
        title: '수정한 묶음',
        memo: '',
        tags: ['여행', '신규태그'],
        fileCount: 2,
      },
      evictedBundleIds: [],
      storage: baseStorage,
    });
    const onSaveComplete = vi.fn();

    render(
      <BundleEditPanel
        bundle={editableBundle}
        storages={[]}
        storage={baseStorage}
        onBackHome={vi.fn()}
        onCancel={vi.fn()}
        onTriggerDialogue={vi.fn()}
        onTapAmbient={vi.fn()}
        onSaveComplete={onSaveComplete}
      />,
    );

    expect(screen.getByRole('heading', { name: '수정하기' })).toBeInTheDocument();
    expect(screen.getByTestId('edit-title-input')).toHaveValue('기존 묶음');
    expect(screen.getByTestId('edit-memo-input')).toHaveValue('기존 메모');
    expect(screen.getByTestId('edit-file-count')).toHaveTextContent('2개');

    // Mark an existing file for deletion -> blurred + marked-delete class + restore button
    fireEvent.click(screen.getByTestId('edit-remove-existing-btn-f-pdf'));
    expect(screen.getByTestId('edit-existing-file-block-f-pdf')).toHaveClass('marked-delete');
    expect(screen.getByTestId('edit-removed-count')).toHaveTextContent('1개 삭제 예정');
    expect(screen.getByTestId('edit-file-count')).toHaveTextContent('1개');

    // Undo deletion via restore button
    fireEvent.click(screen.getByTestId('edit-restore-btn-f-pdf'));
    expect(screen.getByTestId('edit-existing-file-block-f-pdf')).not.toHaveClass('marked-delete');
    expect(screen.queryByTestId('edit-removed-count')).toBeNull();

    // Open lightbox on existing image and toggle marked-for-delete from inside lightbox
    fireEvent.click(screen.getByRole('button', { name: 'sunset.png 미리보기' }));
    expect(screen.getByTestId('edit-lightbox-mark-delete-btn')).toHaveTextContent('삭제 예정으로 표시');
    fireEvent.click(screen.getByTestId('edit-lightbox-mark-delete-btn'));
    expect(screen.getByTestId('lightbox-removed-badge')).toHaveTextContent('삭제 예정');
    expect(screen.getByTestId('edit-lightbox-restore-btn')).toHaveTextContent('삭제 취소');
    fireEvent.click(screen.getByTestId('lightbox-close-btn'));
    expect(screen.getByTestId('edit-existing-file-block-f-img')).toHaveClass('marked-delete');

    // Clear all marks all existing as delete and switches link to '전체 되돌리기' while disabling save
    fireEvent.click(screen.getByTestId('edit-clear-all-btn'));
    expect(screen.getByTestId('edit-submit-btn')).toBeDisabled();
    expect(screen.getByTestId('edit-restore-all-btn')).toHaveTextContent('전체 되돌리기');
    fireEvent.click(screen.getByTestId('edit-restore-all-btn'));
    expect(screen.getByTestId('edit-submit-btn')).toBeEnabled();

    // Re-mark f-pdf for deletion and add a new file -> New badge shown
    fireEvent.click(screen.getByTestId('edit-remove-existing-btn-f-pdf'));
    const addedFile = new File([new Uint8Array(150)], 'added.txt', { type: 'text/plain' });
    fireEvent.change(screen.getByTestId('edit-file-input'), { target: { files: [addedFile] } });
    expect(screen.getByText('New')).toBeInTheDocument();
    expect(screen.getByTestId('edit-file-count')).toHaveTextContent('2개');

    // Update title, clear memo, remove tag '사진', leave '신규태그' typed in input
    fireEvent.change(screen.getByTestId('edit-title-input'), { target: { value: '수정한 묶음' } });
    fireEvent.change(screen.getByTestId('edit-memo-input'), { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: '사진 태그 제거' }));
    fireEvent.change(screen.getByTestId('edit-tag-input'), { target: { value: '신규태그' } });

    fireEvent.click(screen.getByTestId('edit-submit-btn'));
    await waitFor(() => expect(updateSpy).toHaveBeenCalledTimes(1));
    expect(updateSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        bundleId: 'bundle-edit-1',
        title: '수정한 묶음',
        memo: '',
        tags: ['여행', '신규태그'],
        keepFileIds: ['f-img'],
        newFiles: [addedFile],
      }),
    );
    expect(onSaveComplete).toHaveBeenCalledTimes(1);
  });

  it('disables save on oversize and bookmark capacity overflow, and asks FIFO confirm when eviction is needed', async () => {
    const updateSpy = vi.spyOn(apiClient, 'updateBundleWithProgress').mockResolvedValue({
      bundle: editableBundle,
      evictedBundleIds: ['bundle-other-2'],
      storage: baseStorage,
    });

    // Oversize check (300 existing + 800 new = 1100 > 1000)
    const { unmount } = render(
      <BundleEditPanel
        bundle={editableBundle}
        storages={[]}
        storage={{ ...baseStorage, usedBytes: 600, maxBytes: 1000, bookmarkedBytes: 300 }}
        onBackHome={vi.fn()}
        onCancel={vi.fn()}
        onTriggerDialogue={vi.fn()}
        onTapAmbient={vi.fn()}
        onSaveComplete={vi.fn()}
      />,
    );

    fireEvent.change(screen.getByTestId('edit-file-input'), {
      target: { files: [new File([new Uint8Array(800)], 'huge.bin')] },
    });
    expect(screen.getByTestId('edit-oversize-banner')).toHaveTextContent('413');
    expect(screen.getByTestId('edit-submit-btn')).toBeDisabled();
    unmount();

    // Bookmark full check (other bookmarked bytes 700 + final 400 = 1100 > 1000)
    const { unmount: unmount2 } = render(
      <BundleEditPanel
        bundle={{ ...editableBundle, bookmarked: false }}
        storages={[]}
        storage={{ ...baseStorage, usedBytes: 1000, maxBytes: 1000, bookmarkedBytes: 700 }}
        onBackHome={vi.fn()}
        onCancel={vi.fn()}
        onTriggerDialogue={vi.fn()}
        onTapAmbient={vi.fn()}
        onSaveComplete={vi.fn()}
      />,
    );
    fireEvent.change(screen.getByTestId('edit-file-input'), {
      target: { files: [new File([new Uint8Array(100)], 'extra.bin')] },
    });
    expect(screen.getByTestId('edit-bookmark-banner')).toHaveTextContent('북마크된 묶음');
    expect(screen.getByTestId('edit-submit-btn')).toBeDisabled();
    unmount2();

    // FIFO confirm check (other used 300 + final 800 = 1100 > 1000, final 800 <= 1000)
    render(
      <BundleEditPanel
        bundle={{ ...editableBundle, bookmarked: false }}
        storages={[]}
        storage={{ ...baseStorage, usedBytes: 600, maxBytes: 1000, bookmarkedBytes: 0 }}
        onBackHome={vi.fn()}
        onCancel={vi.fn()}
        onTriggerDialogue={vi.fn()}
        onTapAmbient={vi.fn()}
        onSaveComplete={vi.fn()}
      />,
    );
    fireEvent.change(screen.getByTestId('edit-file-input'), {
      target: { files: [new File([new Uint8Array(500)], 'fifo.bin')] },
    });
    const evictions = vi
      .spyOn(apiClient, 'fetchEvictions')
      .mockResolvedValue({ bundleCount: 1, totalBytes: 300 });
    fireEvent.click(screen.getByTestId('edit-submit-btn'));
    expect(await screen.findByTestId('alert-dialog')).toHaveTextContent(
      '오래된 묶음을 삭제하고 저장할까요?용량 상한을 넘어 묶음 1개, 300 B가 삭제됩니다.',
    );
    expect(evictions).toHaveBeenCalledWith('default', 800, editableBundle.id);
    expect(updateSpy).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId('alert-confirm-btn'));
    await waitFor(() => expect(updateSpy).toHaveBeenCalledTimes(1));
  });

  it('preserves active download search and bookmark filter across edit screen cancel and save', async () => {
    let stored = [editableBundle, otherBundle];
    vi.spyOn(apiClient, 'fetchStorages').mockResolvedValue(storageList(baseStorage));
    vi.spyOn(apiClient, 'fetchDevices').mockResolvedValue({ items: [] });
    vi.spyOn(apiClient, 'fetchTags').mockResolvedValue({
      tags: [{ tag: '여행', count: 1 }],
    });
    vi.spyOn(apiClient, 'fetchBundles').mockImplementation(async (options = {}) => {
      const items = stored.filter(
        (bundle) =>
          (!options.bookmarked || bundle.bookmarked) &&
          (!options.q || (bundle.title ?? '').includes(options.q)),
      );
      return { items, total: items.length, limit: 50, offset: 0 };
    });
    vi.spyOn(apiClient, 'updateBundleWithProgress').mockImplementation(async (input) => {
      const updated: BundleDto = {
        ...editableBundle,
        title: input.title || null,
        memo: input.memo || null,
        tags: input.tags,
      };
      stored = [updated, otherBundle];
      return {
        bundle: updated,
        evictedBundleIds: [],
        storage: baseStorage,
      };
    });

    window.history.replaceState({}, '', '/download');
    render(<App />);
    await waitFor(() => expect(screen.getAllByTestId(/^bundle-card-/)).toHaveLength(2));

    // Activate bookmark-only filter and search query
    fireEvent.click(screen.getByTestId('bookmark-filter-btn'));
    await waitFor(() => expect(screen.getAllByTestId(/^bundle-card-/)).toHaveLength(1));
    fireEvent.change(screen.getByTestId('download-search-input'), { target: { value: '기존' } });
    await waitFor(() => expect(screen.getByTestId('bundle-card-bundle-edit-1')).toBeInTheDocument());

    // Enter edit and cancel -> bookmark filter and search input remain intact
    fireEvent.click(screen.getByTestId('bundle-more-btn-bundle-edit-1'));
    fireEvent.click(screen.getByTestId('bundle-edit-btn-bundle-edit-1'));
    expect(screen.getByTestId('bundle-edit-panel')).toBeInTheDocument();
    expect(screen.getByTestId('pc-speech-bubble')).toHaveTextContent(
      '고칠 내용 정리되면 저장 눌러요. 바로 반영해 둘게요.',
    );

    fireEvent.click(screen.getByTestId('edit-cancel-btn'));
    expect(screen.getByTestId('download-panel')).toBeInTheDocument();
    expect(screen.getByTestId('bookmark-filter-btn')).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByTestId('download-search-input')).toHaveValue('기존');

    // Enter edit again and trigger browser back -> returns to download keeping filter
    fireEvent.click(screen.getByTestId('bundle-more-btn-bundle-edit-1'));
    fireEvent.click(screen.getByTestId('bundle-edit-btn-bundle-edit-1'));
    expect(screen.getByTestId('bundle-edit-panel')).toBeInTheDocument();
    window.history.replaceState({ view: 'download', index: 0 }, '', '/download');
    fireEvent.popState(window);
    await waitFor(() => expect(screen.getByTestId('download-panel')).toBeInTheDocument());
    expect(screen.getByTestId('bookmark-filter-btn')).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByTestId('download-search-input')).toHaveValue('기존');

    // Enter edit again and save -> updated title appears and filter remains
    fireEvent.click(screen.getByTestId('bundle-more-btn-bundle-edit-1'));
    fireEvent.click(screen.getByTestId('bundle-edit-btn-bundle-edit-1'));
    fireEvent.change(screen.getByTestId('edit-title-input'), { target: { value: '기존 묶음 수정됨' } });
    fireEvent.click(screen.getByTestId('edit-submit-btn'));
    await waitFor(() => expect(screen.getByTestId('download-panel')).toBeInTheDocument());
    await waitFor(() =>
      expect(screen.getByTestId('bundle-card-bundle-edit-1')).toHaveTextContent('기존 묶음 수정됨'),
    );
    expect(screen.getByTestId('bookmark-filter-btn')).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByTestId('download-search-input')).toHaveValue('기존');
  });

  it('brings the pills and the typed text of a tag search back from the edit screen', async () => {
    vi.spyOn(apiClient, 'fetchStorages').mockResolvedValue(storageList(baseStorage));
    vi.spyOn(apiClient, 'fetchDevices').mockResolvedValue({ items: [] });
    const tagSpy = vi
      .spyOn(apiClient, 'fetchTags')
      .mockResolvedValue({ tags: [{ tag: '업무', count: 1 }, { tag: '여행', count: 4 }] });
    const listSpy = vi.spyOn(apiClient, 'fetchBundles').mockResolvedValue({
      items: [editableBundle],
      total: 1,
      limit: 50,
      offset: 0,
    });
    window.history.replaceState({}, '', '/download');
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: '사진 태그로 검색' }));
    fireEvent.click(screen.getByRole('button', { name: '여행 태그로 검색' }));
    const editor = () => screen.getByTestId('download-search-input');
    editor().lastChild!.textContent = '여';
    fireEvent.input(editor());
    await waitFor(() =>
      expect(listSpy).toHaveBeenLastCalledWith({
        storageId: 'default',
        limit: 50,
        offset: 0,
        q: '사진 여행 여',
        category: 'tag',
      }),
    );

    tagSpy.mockClear();
    fireEvent.click(screen.getByTestId('bundle-more-btn-bundle-edit-1'));
    fireEvent.click(screen.getByTestId('bundle-edit-btn-bundle-edit-1'));
    expect(tagSpy).toHaveBeenCalledWith({ storageId: 'default', bookmarked: false });
    // The tags of the whole server are suggested, except those the bundle has.
    fireEvent.change(screen.getByTestId('edit-tag-input'), { target: { value: '여' } });
    expect(screen.queryByTestId('edit-tag-suggest-menu')).toBeNull();
    fireEvent.change(screen.getByTestId('edit-tag-input'), { target: { value: '업' } });
    fireEvent.click(await screen.findByTestId('edit-tag-suggest-업무'));
    expect(screen.getByTestId('edit-tag-list')).toHaveTextContent('#여행#사진#업무');

    fireEvent.click(screen.getByTestId('edit-cancel-btn'));
    const pills = [...editor().querySelectorAll<HTMLElement>('.search-tag-pill')];
    expect(pills.map((pill) => pill.dataset.tag)).toEqual(['사진', '여행']);
    expect(editor().lastChild).toHaveTextContent('여');
    expect(screen.getByTestId('search-category-btn')).toHaveTextContent('태그');
  });

  it('keeps the lightbox on the next image after navigating and removing a newly added image', () => {
    const originalCreateObjectUrl = URL.createObjectURL;
    const originalRevokeObjectUrl = URL.revokeObjectURL;
    let n = 0;
    URL.createObjectURL = vi.fn(() => `blob:new-image-preview-${++n}`);
    URL.revokeObjectURL = vi.fn();
    try {
      render(
        <BundleEditPanel
          bundle={editableBundle}
          storages={[]}
          storage={baseStorage}
          onBackHome={vi.fn()}
          onCancel={vi.fn()}
          onTriggerDialogue={vi.fn()}
          onTapAmbient={vi.fn()}
          onSaveComplete={vi.fn()}
        />,
      );

      const new1 = new File(['1'], 'fresh1.png', { type: 'image/png' });
      const new2 = new File(['2'], 'fresh2.png', { type: 'image/png' });
      const new3 = new File(['3'], 'fresh3.png', { type: 'image/png' });
      fireEvent.change(screen.getByTestId('edit-file-input'), { target: { files: [new1, new2, new3] } });

      // Open on fresh3, navigate left twice to fresh1, then remove fresh1 -> must show fresh2
      fireEvent.click(screen.getByRole('button', { name: 'fresh3.png 미리보기' }));
      expect(screen.getByTestId('lightbox-filename')).toHaveTextContent('fresh3.png');
      fireEvent.click(screen.getByTestId('lightbox-prev-btn'));
      fireEvent.click(screen.getByTestId('lightbox-prev-btn'));
      expect(screen.getByTestId('lightbox-filename')).toHaveTextContent('fresh1.png');

      fireEvent.click(screen.getByTestId('upload-lightbox-remove-btn'));
      expect(screen.getByTestId('lightbox-modal')).toBeInTheDocument();
      expect(screen.getByTestId('lightbox-filename')).toHaveTextContent('fresh2.png');
    } finally {
      URL.createObjectURL = originalCreateObjectUrl;
      URL.revokeObjectURL = originalRevokeObjectUrl;
    }
  });
});
