import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as apiClient from '../src/api/client';
import { App } from '../src/App';
import { BundleEditPanel } from '../src/components/BundleEditPanel';
import { StorageSettingsCard } from '../src/components/StorageSettingsCard';
import { MOBILE_MEDIA_QUERY } from '../src/utils/viewport';
import type { BundleDto, StorageDto, StorageListResponse } from '../src/types/api';
import { GB, makeStorage, storageList } from './storageFixtures';

const HOME = makeStorage({ usedBytes: 5.4 * GB, bundleCount: 3, unseenCount: 2 });
const WORK = makeStorage({
  id: 'work',
  name: '업무',
  usedBytes: 12.8 * GB,
  maxBytes: 50 * GB,
  bundleCount: 4,
  bookmarkedBytes: 4.2 * GB,
  bookmarkedBundleCount: 1,
  unseenCount: 1,
});
const PRIVATE = makeStorage({ id: 'private', name: '개인', usedBytes: 3.1 * GB, maxBytes: 20 * GB });

function makeBundle(id: string, changes: Partial<BundleDto> = {}): BundleDto {
  return {
    id,
    title: id,
    memo: null,
    totalSize: GB,
    fileCount: 1,
    createdAt: 1766000000000,
    uploadedByDeviceId: null,
    bookmarked: false,
    tags: [],
    archiveUrl: `/api/v1/bundles/${id}/archive`,
    files: [
      {
        id: `file-${id}`,
        bundleId: id,
        originalName: `${id}.zip`,
        mimeType: 'application/zip',
        size: GB,
        sha256: '',
        hasThumbnail: false,
        width: null,
        height: null,
        sortOrder: 0,
        createdAt: 1766000000000,
        downloadUrl: `/api/v1/files/file-${id}/download`,
        thumbnailUrl: null,
      },
    ],
    ...changes,
  };
}

function useMobile() {
  const original = window.matchMedia;
  window.matchMedia = ((query: string) => ({
    matches: query === MOBILE_MEDIA_QUERY,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  })) as unknown as typeof window.matchMedia;
  return () => {
    window.matchMedia = original;
  };
}

beforeEach(() => {
  vi.restoreAllMocks();
  window.localStorage.clear();
  window.history.replaceState({}, '', '/');
});

afterEach(() => {
  cleanup();
  window.history.replaceState({}, '', '/');
});

describe('picking a storage', () => {
  let stored: StorageDto[];
  const seen = () => vi.mocked(apiClient.markStorageSeen).mock.calls.map(([id]) => id);
  const listed = () =>
    vi.mocked(apiClient.fetchBundles).mock.calls.map(([options]) => options?.storageId);
  const card = () => screen.getByTestId('pc-storage-gauge');
  const pick = (id: string) => fireEvent.click(screen.getByTestId(`storage-option-${id}`));
  const cards = () => screen.queryAllByTestId(/^bundle-card-/).map((el) => el.dataset.testid);

  beforeEach(() => {
    stored = [HOME, WORK, PRIVATE];
    vi.spyOn(apiClient, 'fetchStorages').mockImplementation(async () => storageList(...stored));
    vi.spyOn(apiClient, 'fetchDevices').mockResolvedValue({ items: [] });
    vi.spyOn(apiClient, 'fetchTags').mockResolvedValue({ tags: [] });
    vi.spyOn(apiClient, 'markStorageSeen').mockImplementation(async (id) => {
      stored = stored.map((item) => (item.id === id ? { ...item, unseenCount: 0 } : item));
      return { id, unseenCount: 0 };
    });
    vi.spyOn(apiClient, 'fetchBundles').mockImplementation(async (options = {}) => ({
      items: [makeBundle(`in-${options.storageId}`)],
      total: 1,
      limit: 50,
      offset: 0,
    }));
  });

  it('keeps the card as it was with one storage, whatever its name is', async () => {
    stored = [{ ...HOME, name: '보관함', unseenCount: 0 }];
    render(<App />);
    await waitFor(() => expect(card()).toHaveTextContent('STORAGE5.4 GB / 30 GB'));
    expect(card().tagName).toBe('DIV');
    // Nothing unseen, no badge.
    expect(screen.queryByTestId('pc-download-badge')).toBeNull();
    fireEvent.click(screen.getByTestId('pc-nav-upload'));
    expect(screen.queryByTestId('storage-title')).toBeNull();
  });

  it('remembers the storage picked in the lobby', async () => {
    const { unmount } = render(<App />);
    await waitFor(() => expect(card()).toHaveTextContent('기본5.4 GB / 30 GB'));
    expect(screen.getByTestId('pc-download-badge')).toHaveTextContent(/^2$/);
    fireEvent.click(card());
    expect(screen.getAllByRole('option').map((el) => el.getAttribute('aria-selected'))).toEqual([
      'true',
      'false',
      'false',
    ]);
    fireEvent.pointerDown(document.body);
    expect(screen.queryByTestId('storage-options')).toBeNull();

    fireEvent.click(card());
    pick('work');
    expect(card()).toHaveTextContent('업무12.8 GB / 50 GB');
    expect(screen.getByTestId('pc-download-badge')).toHaveTextContent(/^1$/);
    await waitFor(() => expect(listed().at(-1)).toBe('work'));
    unmount();
    render(<App />);
    await waitFor(() => expect(card()).toHaveTextContent('업무'));
  });

  it('changes the download screen until the lobby opens again and marks what it showed', async () => {
    render(<App />);
    await waitFor(() => expect(card()).toHaveTextContent('기본'));
    expect(seen()).toEqual([]);
    fireEvent.click(screen.getByTestId('pc-nav-download'));
    await waitFor(() => expect(seen()).toEqual(['default']));
    // Outside the lobby the card only tells which storage is shown.
    expect(card().tagName).toBe('DIV');

    fireEvent.click(screen.getByTestId('storage-title-btn'));
    pick('private');
    await waitFor(() => expect(cards()).toEqual(['bundle-card-in-private']));
    expect(seen()).toEqual(['default', 'private']);
    expect(card()).toHaveTextContent('개인');
    expect(screen.getByTestId('storage-title')).toHaveTextContent(/^개인$/);

    fireEvent.click(screen.getByTestId('bulk-delete-mode-btn'));
    expect(screen.queryByTestId('storage-title')).toBeNull();
    fireEvent.click(screen.getByTestId('delete-mode-cancel-btn'));

    fireEvent.click(screen.getByTestId('panel-back-home-btn'));
    expect(card()).toHaveTextContent('기본');
    expect(screen.queryByTestId('pc-download-badge')).toBeNull();
    await waitFor(() => expect(listed().at(-1)).toBe('default'));
    expect(window.localStorage.getItem('ariel-drop.storage-id')).toBe('default');
  });

  it('does not mark anything when the list could not be loaded', async () => {
    window.history.replaceState({}, '', '/download');
    vi.mocked(apiClient.fetchBundles).mockRejectedValue(new Error('offline'));
    render(<App />);
    await screen.findByText('offline');
    expect(seen()).toEqual([]);
  });

  it('uploads to the storage beside the title, opens download on it, and pops back to the lobby', async () => {
    const uploaded = makeBundle('new', { title: '방금 올린 묶음' });
    const upload = vi
      .spyOn(apiClient, 'uploadBundleWithProgress')
      .mockImplementation(async () => {
        vi.mocked(apiClient.fetchBundles).mockImplementation(async (options = {}) => ({
          items:
            options.storageId === 'work'
              ? [uploaded, makeBundle('in-work')]
              : [makeBundle(`in-${options.storageId}`)],
          total: options.storageId === 'work' ? 2 : 1,
          limit: 50,
          offset: 0,
        }));
        return { bundle: uploaded, evictedBundleIds: [], storage: WORK };
      });
    const replaceSpy = vi.spyOn(window.history, 'replaceState');
    const pushSpy = vi.spyOn(window.history, 'pushState');
    render(<App />);
    await waitFor(() => expect(card()).toHaveTextContent('기본'));
    fireEvent.click(screen.getByTestId('pc-nav-upload'));
    expect(window.location.pathname).toBe('/upload');
    const pushesBeforeUpload = pushSpy.mock.calls.length;

    fireEvent.click(screen.getByTestId('storage-title-btn'));
    pick('work');
    fireEvent.change(screen.getByTestId('upload-file-input'), {
      target: { files: [new File(['a'], 'a.txt')] },
    });
    await act(async () => {
      fireEvent.click(screen.getByTestId('upload-submit-btn'));
    });

    expect(upload.mock.calls[0]![0].storageId).toBe('work');
    expect(screen.getByTestId('download-panel')).toBeInTheDocument();
    expect(screen.queryByTestId('upload-panel')).toBeNull();
    expect(window.location.pathname).toBe('/download');
    expect(pushSpy.mock.calls.length).toBe(pushesBeforeUpload);
    expect(replaceSpy).toHaveBeenCalledWith(
      expect.objectContaining({ view: 'download' }),
      '',
      '/download',
    );
    expect(screen.getByTestId('storage-title')).toHaveTextContent(/^업무$/);
    expect(card()).toHaveTextContent('업무');
    expect(cards()).toEqual(['bundle-card-new', 'bundle-card-in-work']);
    expect(screen.getByTestId('pc-speech-bubble')).toHaveTextContent('1개의 파일을 업로드했어요.');
    await waitFor(() => expect(seen()).toContain('work'));
    expect(vi.mocked(apiClient.fetchTags).mock.lastCall![0]).toMatchObject({ storageId: 'work' });

    // Browser back pops the replaced entry straight to the lobby and restores the lobby storage.
    await act(async () => {
      window.history.back();
      await new Promise((resolve) => window.setTimeout(resolve, 0));
    });
    await waitFor(() => expect(screen.getByTestId('pc-lobby-panel')).toBeInTheDocument());
    expect(window.location.pathname).toBe('/');
    expect(card()).toHaveTextContent('기본');
    expect(window.localStorage.getItem('ariel-drop.storage-id')).toBe('default');
  });

  it('forgets what it asked about a draft that changed meanwhile, and names bad tags first', async () => {
    let answer: (value: { bundleCount: number; totalBytes: number }) => void = () => {};
    const evictions = vi
      .spyOn(apiClient, 'fetchEvictions')
      .mockImplementation(() => new Promise((resolve) => (answer = resolve)));
    const upload = vi
      .spyOn(apiClient, 'uploadBundleWithProgress')
      .mockResolvedValue({ bundle: makeBundle('new'), evictedBundleIds: [], storage: HOME });
    stored = [{ ...HOME, usedBytes: 9, maxBytes: 10 }];
    render(<App />);
    await waitFor(() => expect(card()).toHaveTextContent('9 B / 10 B'));
    fireEvent.click(screen.getByTestId('pc-nav-upload'));
    const add = (name: string) =>
      fireEvent.change(screen.getByTestId('upload-file-input'), {
        target: { files: [new File(['ab'], name)] },
      });
    add('a.txt');

    const tag = screen.getByTestId('upload-tag-input');
    fireEvent.change(tag, { target: { value: 'x'.repeat(51) } });
    fireEvent.click(screen.getByTestId('upload-submit-btn'));
    expect(evictions).not.toHaveBeenCalled();
    fireEvent.change(tag, { target: { value: '' } });

    fireEvent.click(screen.getByTestId('upload-submit-btn'));
    expect(evictions).toHaveBeenCalledTimes(1);
    add('b.txt');
    await act(async () => answer({ bundleCount: 1, totalBytes: 9 }));
    expect(screen.queryByTestId('alert-dialog')).toBeNull();

    fireEvent.click(screen.getByTestId('upload-submit-btn'));
    await act(async () => answer({ bundleCount: 1, totalBytes: 9 }));
    expect(screen.getByTestId('alert-dialog')).toBeInTheDocument();
    fireEvent.paste(document.body, { clipboardData: { files: [new File(['ab'], 'c.txt')], items: [] } });
    expect(screen.queryByTestId('alert-dialog')).toBeNull();

    fireEvent.click(screen.getByTestId('upload-submit-btn'));
    expect(evictions).toHaveBeenLastCalledWith('default', 6);
    fireEvent.change(screen.getByTestId('upload-title-input'), { target: { value: '늦은 제목' } });
    await act(async () => answer({ bundleCount: 0, totalBytes: 0 }));
    expect(upload.mock.calls[0]![0]).toMatchObject({ title: '늦은 제목' });
  });

  it('keeps the badge away when an older count arrives after the bundles were seen', async () => {
    render(<App />);
    await waitFor(() => expect(card()).toHaveTextContent('기본'));
    let answerLate: () => void = () => {};
    const counted = storageList(...stored);
    vi.mocked(apiClient.fetchStorages).mockImplementationOnce(
      () => new Promise((resolve) => (answerLate = () => resolve(counted))),
    );
    fireEvent.click(screen.getByTestId('pc-nav-download'));
    await waitFor(() => expect(seen()).toEqual(['default']));
    await act(async () => answerLate());
    vi.mocked(apiClient.fetchStorages).mockRejectedValue(new Error('offline'));
    fireEvent.click(screen.getByTestId('panel-back-home-btn'));
    expect(screen.queryByTestId('pc-download-badge')).toBeNull();
  });

  it('loads the list again when the browser goes forward to the download screen', async () => {
    stored = stored.map((item) => ({ ...item, unseenCount: 0 }));
    render(<App />);
    await waitFor(() => expect(card()).toHaveTextContent('기본'));
    const before = listed().length;
    window.history.replaceState({ view: 'download', index: 0 }, '', '/download');
    await act(async () => {
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    expect(listed().length).toBe(before + 1);
    expect(seen()).toEqual(['default']);
  });

  it('falls back to the first storage when the remembered one is gone', async () => {
    window.localStorage.setItem('ariel-drop.storage-id', 'deleted');
    render(<App />);
    await waitFor(() => expect(card()).toHaveTextContent('기본'));
    expect(window.localStorage.getItem('ariel-drop.storage-id')).toBe('default');
    await waitFor(() => expect(listed()).not.toEqual([]));
    expect(listed()).not.toContain('deleted');

    fireEvent.click(card());
    pick('work');
    stored = [HOME, PRIVATE];
    await act(async () => {
      fireEvent.focus(window);
    });
    expect(card()).toHaveTextContent('기본');
  });

  it('picks from a sheet on mobile and opens the settings from the lobby', async () => {
    const restore = useMobile();
    try {
      render(<App />);
      await waitFor(() =>
        expect(screen.getByTestId('mobile-storage-gauge')).toHaveTextContent('기본'),
      );
      fireEvent.click(screen.getByTestId('mobile-storage-gauge'));
      expect(screen.getByTestId('storage-sheet')).toHaveTextContent('스토리지기본');
      fireEvent.click(screen.getByTestId('storage-sheet-backdrop'));
      expect(screen.queryByTestId('storage-sheet')).toBeNull();
      fireEvent.click(screen.getByTestId('mobile-storage-gauge'));
      pick('private');
      expect(screen.queryByTestId('storage-sheet')).toBeNull();
      expect(screen.getByTestId('mobile-storage-gauge')).toHaveTextContent('개인');

      fireEvent.click(screen.getByTestId('mobile-nav-settings'));
      const settings = screen.getByTestId('web-settings-panel');
      const page = () => {
        const open = settings.querySelectorAll('.tab-slide-page:not([aria-hidden]):not([inert])');
        expect(open).toHaveLength(1);
        return open[0]!;
      };
      expect(page()).toHaveTextContent('Wi-Fi / 유선 기본 화질');
      expect(page()).not.toHaveTextContent('스토리지 설정');
      expect(window.location.pathname).toBe('/settings');
      fireEvent.click(screen.getByTestId('web-quality-cellular-360p'));
      expect(window.localStorage.getItem('ariel-drop.video-quality.cellular')).toBe('360p');
      fireEvent.click(screen.getByTestId('settings-tab-server'));
      expect(page()).toHaveTextContent('스토리지 설정');
      expect(page()).not.toHaveTextContent('Wi-Fi / 유선 기본 화질');
    } finally {
      restore();
    }
  });

  it('takes a moved bundle off the list and tells where it went', async () => {
    const save = vi.spyOn(apiClient, 'updateBundleWithProgress').mockResolvedValue({
      bundle: makeBundle('in-default'),
      evictedBundleIds: [],
      storage: { ...WORK, bundleCount: 5 },
    });
    window.history.replaceState({}, '', '/download');
    render(<App />);
    fireEvent.click(await screen.findByTestId('bundle-more-btn-in-default'));
    fireEvent.click(screen.getByTestId('bundle-edit-btn-in-default'));
    vi.mocked(apiClient.fetchBundles).mockResolvedValue({
      items: [],
      total: 0,
      limit: 50,
      offset: 0,
    });
    fireEvent.click(screen.getByTestId('storage-title-btn'));
    pick('work');
    await act(async () => {
      fireEvent.click(screen.getByTestId('edit-submit-btn'));
    });
    expect(save.mock.calls[0]![0]).toMatchObject({ bundleId: 'in-default', storageId: 'work' });
    await waitFor(() => expect(cards()).toEqual([]));
    expect(card()).toHaveTextContent('기본');
    expect(screen.getByTestId('pc-speech-bubble')).toHaveTextContent('업무로 옮겨 뒀어요. 확인해 봐요.');
  });
});

describe('moving a bundle on the edit screen', () => {
  it('judges the size by the storage it goes to, without its present size there', async () => {
    const full = makeStorage({
      id: 'full',
      name: '꽉참',
      usedBytes: 9.5 * GB,
      maxBytes: 10 * GB,
      bookmarkedBytes: 9.5 * GB,
    });
    const busy = { ...full, id: 'busy', name: '여유', bookmarkedBytes: 0 };
    const evictions = vi
      .spyOn(apiClient, 'fetchEvictions')
      .mockResolvedValue({ bundleCount: 1, totalBytes: 2 * GB });
    const save = vi
      .spyOn(apiClient, 'updateBundleWithProgress')
      .mockRejectedValue(new apiClient.ApiClientError(404, 'STORAGE_NOT_FOUND', '스토리지 없음'));
    const onStoragesStale = vi.fn();
    render(
      <BundleEditPanel
        bundle={makeBundle('b', { bookmarked: true })}
        storages={[HOME, full, busy]}
        storage={HOME}
        onStoragesStale={onStoragesStale}
        onBackHome={vi.fn()}
        onCancel={vi.fn()}
        onTriggerDialogue={vi.fn()}
        onTapAmbient={vi.fn()}
        onSaveComplete={vi.fn()}
      />,
    );
    const pick = (id: string) => {
      fireEvent.click(screen.getByTestId('storage-title-btn'));
      fireEvent.click(screen.getByTestId(`storage-option-${id}`));
    };
    expect(screen.getByTestId('edit-submit-btn')).toBeEnabled();
    pick('full');
    expect(screen.getByTestId('edit-bookmark-banner')).toHaveTextContent('북마크 9.5 GB / 10.0 GB');
    expect(screen.getByTestId('edit-submit-btn')).toBeDisabled();

    pick('busy');
    fireEvent.change(screen.getByTestId('edit-title-input'), { target: { value: '새 제목' } });
    fireEvent.click(screen.getByTestId('edit-submit-btn'));
    fireEvent.click(await screen.findByTestId('alert-confirm-btn'));
    expect(evictions).toHaveBeenCalledWith('busy', GB, 'b');
    expect(await screen.findByTestId('edit-error-banner')).toHaveTextContent('스토리지 없음');
    expect(save).toHaveBeenCalledTimes(1);
    expect(onStoragesStale).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('edit-title-input')).toHaveValue('새 제목');
  });

  it('forgets the answer about a storage that another device deletes', async () => {
    const busy = makeStorage({ id: 'busy', name: '여유', usedBytes: 9.5 * GB, maxBytes: 10 * GB });
    vi.spyOn(apiClient, 'fetchEvictions').mockResolvedValue({ bundleCount: 1, totalBytes: 2 * GB });
    const panel = (storages: StorageDto[]) => (
      <BundleEditPanel
        bundle={makeBundle('b')}
        storages={storages}
        storage={HOME}
        onBackHome={vi.fn()}
        onCancel={vi.fn()}
        onTriggerDialogue={vi.fn()}
        onTapAmbient={vi.fn()}
        onSaveComplete={vi.fn()}
      />
    );
    const { rerender } = render(panel([HOME, busy]));
    fireEvent.click(screen.getByTestId('storage-title-btn'));
    fireEvent.click(screen.getByTestId('storage-option-busy'));
    fireEvent.click(screen.getByTestId('edit-submit-btn'));
    await screen.findByTestId('alert-dialog');
    rerender(panel([HOME]));
    expect(screen.queryByTestId('alert-dialog')).toBeNull();
  });
});

describe('storage settings', () => {
  const show = (storages: StorageListResponse | null, failed = false) => {
    const onChanged = vi.fn().mockResolvedValue(undefined);
    render(<StorageSettingsCard storages={storages} failed={failed} onChanged={onChanged} />);
    return onChanged;
  };
  const type = (id: string, value: string) =>
    fireEvent.change(screen.getByTestId(id), { target: { value } });
  const saveButton = () => screen.getByTestId('storage-save-btn');

  it('shows the disk of the server and every storage', () => {
    show(storageList(HOME, WORK));
    expect(screen.getByTestId('storage-server')).toHaveTextContent(
      '서버 용량162 GB 남음배정 가능60 GB',
    );
    const [assigned, used] = screen.getByRole('progressbar', { name: '서버 용량 사용량' }).children;
    expect((assigned as HTMLElement).style.width).toBe('50%');
    expect(Number.parseFloat((used as HTMLElement).style.width)).toBeCloseTo(19.1);
    expect(screen.getByTestId('storage-item-work')).toHaveTextContent('업무12.8 GB / 50 GB');
  });

  it('cannot delete the only storage and tells when nothing could be loaded', () => {
    show(storageList(HOME));
    expect(screen.queryByTestId('storage-delete-default')).toBeNull();
    cleanup();
    show(null);
    expect(screen.queryByRole('alert')).toBeNull();
    cleanup();
    show(null, true);
    expect(screen.getByRole('alert')).toHaveTextContent('스토리지 정보를 불러오지 못했습니다');
  });

  it('adds a storage within what is left of the disk', async () => {
    const create = vi.spyOn(apiClient, 'createStorage').mockResolvedValue(PRIVATE);
    const onChanged = show(storageList(HOME));
    fireEvent.click(screen.getByTestId('storage-add-btn'));
    expect(screen.queryByTestId('storage-add-btn')).toBeNull();
    expect(screen.getByTestId('storage-gb-input')).toHaveValue('30');
    expect(saveButton()).toBeDisabled();
    type('storage-name-input', ' 개인 ');
    type('storage-gb-input', '61');
    expect(screen.getByTestId('storage-gb-max')).toHaveClass('over');
    expect(saveButton()).toBeDisabled();
    type('storage-gb-input', '6a0');
    expect(screen.getByTestId('storage-gb-input')).toHaveValue('60');
    fireEvent.click(saveButton());
    await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
    expect(create).toHaveBeenCalledWith({ name: '개인', maxBytes: 60 * GB });
    await waitFor(() => expect(screen.queryByTestId('storage-form')).toBeNull());
  });

  it('renames without touching an odd capacity', async () => {
    const update = vi
      .spyOn(apiClient, 'updateStorage')
      .mockResolvedValue({ storage: HOME, evictedBundleIds: [] });
    show(storageList({ ...HOME, maxBytes: 0.5 * GB, limitBytes: 0.5 * GB }));
    fireEvent.click(screen.getByTestId('storage-edit-default'));
    expect(screen.getByTestId('storage-gb-input')).toHaveValue('0.5');
    type('storage-name-input', '보관함');
    fireEvent.click(saveButton());
    await waitFor(() => expect(update).toHaveBeenCalledWith('default', { name: '보관함' }));
  });

  it('warns with the numbers of the server before a smaller capacity deletes bundles', async () => {
    const update = vi
      .spyOn(apiClient, 'updateStorage')
      .mockRejectedValueOnce(
        new apiClient.ApiClientError(409, 'EVICTION_CONFIRMATION_REQUIRED', '', {
          bundleCount: 2,
          totalBytes: 4.7 * GB,
        }),
      )
      .mockResolvedValue({ storage: WORK, evictedBundleIds: ['a', 'b'] });
    const onChanged = show(storageList(HOME, WORK));
    fireEvent.click(screen.getByTestId('storage-edit-work'));
    type('storage-gb-input', '4');
    expect(screen.getByTestId('storage-bookmark-notice')).toHaveTextContent('북마크 4.2 GB');
    expect(saveButton()).toBeDisabled();
    type('storage-gb-input', '10');
    fireEvent.click(saveButton());
    const dialog = await screen.findByTestId('alert-dialog');
    expect(dialog).toHaveTextContent(
      "'업무' 용량을 10 GB로 줄일까요?오래된 묶음 2개, 4.7 GB가 바로 삭제됩니다.",
    );
    expect(onChanged).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByText('삭제하고 저장'));
    await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
    expect(update).toHaveBeenLastCalledWith('work', {
      name: '업무',
      maxBytes: 10 * GB,
      confirmEviction: true,
    });
  });

  it('deletes a storage after telling what goes with it', async () => {
    const remove = vi.spyOn(apiClient, 'deleteStorage').mockResolvedValue({ deleted: true, id: 'work' });
    const onChanged = show(storageList(HOME, WORK, PRIVATE));
    fireEvent.click(screen.getByTestId('storage-delete-private'));
    expect(screen.getByTestId('alert-dialog')).toHaveTextContent(
      /^'개인' 스토리지를 삭제할까요\?취소삭제 확인$/,
    );
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(remove).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId('storage-delete-work'));
    expect(screen.getByTestId('alert-dialog')).toHaveTextContent(
      "'업무' 스토리지를 삭제할까요?저장된 묶음 4개, 12.8 GB도 함께 삭제됩니다.북마크 1개 포함",
    );
    fireEvent.click(screen.getByTestId('alert-confirm-btn'));
    await waitFor(() => expect(screen.queryByTestId('alert-dialog')).toBeNull());
    expect(remove).toHaveBeenCalledWith('work');
    expect(onChanged).toHaveBeenCalledTimes(1);
  });
});

describe('requests', () => {
  it('name this browser and the storage', async () => {
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async () => new Response(JSON.stringify(storageList(HOME))));
    await apiClient.fetchStorages();
    await apiClient.markStorageSeen('work');
    const viewers = fetchSpy.mock.calls.map(
      ([, init]) => (init!.headers as Record<string, string>)['X-Ariel-Viewer'],
    );
    expect(viewers[0]).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(viewers[1]).toBe(viewers[0]);
    await apiClient.fetchEvictions('work', 5, 'b 1');
    expect(fetchSpy.mock.lastCall![0]).toBe('/api/v1/storages/work/evictions?addBytes=5&bundleId=b+1');
  });
});
