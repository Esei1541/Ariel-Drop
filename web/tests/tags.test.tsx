import { createEvent, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as apiClient from '../src/api/client';
import { App } from '../src/App';
import { DownloadPanel } from '../src/components/DownloadPanel';
import { UploadPanel } from '../src/components/UploadPanel';
import type { BundleDto, TagCountDto } from '../src/types/api';
import {
  EMPTY_BUNDLE_QUERY,
  matchesBundleQuery,
  suggestTags,
  tagSearchFromText,
  type BundleQuery,
} from '../src/utils/bundleQuery';
import { addsSeparator, addTags, normalizeTag } from '../src/utils/tags';
import { makeStorage, storageList } from './storageFixtures';

const storage = makeStorage({
  usedBytes: 0,
  maxBytes: 1000,
  availableBytes: 1000,
  bundleCount: 3,
  fileCount: 0,
  bookmarkedBytes: 0,
  bookmarkedBundleCount: 0,
});

const makeBundle = (id: string, tags: string[]): BundleDto => ({
  id,
  title: id,
  memo: null,
  totalSize: 0,
  fileCount: 0,
  createdAt: 1766000000000,
  uploadedByDeviceId: null,
  bookmarked: false,
  tags,
  archiveUrl: `/api/v1/bundles/${id}/archive`,
  files: [],
});

const bundles = [
  makeBundle('trip', ['아리엘', '여행', '사진']),
  makeBundle('work', ['업무', '사진']),
  makeBundle('sea', ['여행', '바다']),
];

beforeEach(() => {
  vi.restoreAllMocks();
});

describe('tag texts', () => {
  it('cleans tags and drops repeats, blanks and a lone #', () => {
    expect(normalizeTag('  ##여행 ')).toBe('여행');
    expect(normalizeTag('바다'.normalize('NFD'))).toBe('바다');
    expect(normalizeTag('여름 휴가')).not.toMatch(/\s/);
    expect(addTags(['Sea', '바다'], ['#', '', 'SEA', '바다'.normalize('NFD'), '#산'])).toEqual({
      tags: ['Sea', '바다', '산'],
      rejected: [],
      error: null,
    });
    expect(addTags([], ['가'.repeat(51), '산'])).toMatchObject({
      tags: ['산'],
      rejected: ['가'.repeat(51)],
    });
  });

  it('tells a new separator from the ones a text already had', () => {
    expect(addsSeparator('', '산 ')).toBe(true);
    expect(addsSeparator('산 바다', '산 바')).toBe(false);
    expect(addsSeparator('산 바다', '산 바다요')).toBe(false);
    expect(addsSeparator('산 바다', '산 바,다')).toBe(true);
    expect(addsSeparator('산 바다', '산  바다')).toBe(true);
  });

  it('suggests by use and leaves out the tags already picked', () => {
    const counts: TagCountDto[] = [
      { tag: '산', count: 1 },
      { tag: 'Sea', count: 3 },
      { tag: '바다', count: 9 },
    ];
    expect(suggestTags(counts, '').map(({ tag }) => tag)).toEqual(['바다', 'Sea', '산']);
    expect(suggestTags(counts, '#s')).toEqual([{ tag: 'Sea', count: 3 }]);
    expect(suggestTags(counts, '', ['sea', '바다'.normalize('NFD')])).toEqual([
      { tag: '산', count: 1 },
    ]);
  });

  it('needs every word of a tag search and keeps other searches as one text', () => {
    const matching = (changes: Partial<BundleQuery>) =>
      bundles
        .filter((bundle) => matchesBundleQuery(bundle, { ...EMPTY_BUNDLE_QUERY, ...changes }))
        .map(({ id }) => id);
    expect(matching({ category: 'tag', q: '#여행  사' })).toEqual(['trip']);
    expect(matching({ category: 'tag', q: '여행 #' })).toEqual(['trip', 'sea']);
    expect(matching({ category: 'tag', q: '#' })).toEqual([]);
    expect(matching({ category: 'all', q: '여행 사진' })).toEqual([]);
    expect(matching({ category: 'all', q: '#여행' })).toEqual(['trip', 'sea']);
  });

  it('turns several words into pills and leaves a single one as text', () => {
    expect(tagSearchFromText('#여')).toEqual({ tags: [], slots: ['#여'] });
    expect(tagSearchFromText('#여행, 사진')).toEqual({
      tags: ['여행', '사진'],
      slots: ['', '', ''],
    });
  });

  it('names a refused blank in a tag', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        const body = { error: { code: 'TAG_CONTAINS_WHITESPACE', message: 'no' } };
        return new Response(JSON.stringify(body), { status: 400 });
      }),
    );
    try {
      await expect(apiClient.fetchTags()).rejects.toThrow('태그에는 띄어쓰기를 넣을 수 없습니다.');
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('tag field of the forms', () => {
  const existingTags: TagCountDto[] = [
    { tag: '작품', count: 1 },
    { tag: '작업', count: 5 },
    { tag: '옛 작업', count: 7 },
    { tag: '바다', count: 2 },
  ];
  const renderField = () => {
    render(
      <UploadPanel
        storages={[]}
        storage={storage}
        existingTags={existingTags}
        onBackHome={vi.fn()}
        onTriggerDialogue={vi.fn()}
        onTapAmbient={vi.fn()}
        onUploadComplete={vi.fn()}
      />,
    );
    const input = screen.getByTestId<HTMLInputElement>('upload-tag-input');
    return { input, type: (value: string) => fireEvent.change(input, { target: { value } }) };
  };
  const chips = () =>
    [...(screen.queryByTestId('upload-tag-list')?.children ?? [])].map((chip) => chip.textContent);
  const suggestions = () =>
    [...(screen.queryByTestId('upload-tag-suggest-menu')?.children ?? [])].map(
      (item) => item.textContent,
    );

  it('adds a tag at once on a blank or a comma', () => {
    const { input, type } = renderField();
    type('#여행 ');
    expect(chips()).toEqual(['#여행']);
    expect(input).toHaveValue('');
    type('산,');
    type('여행 사진 바');
    expect(chips()).toEqual(['#여행', '#산', '#사진']);
    expect(input).toHaveValue('바');
  });

  it('adds every word of a pasted text', () => {
    const { input } = renderField();
    const event = createEvent.input(input, {
      target: { value: '하나, 둘 셋' },
      inputType: 'insertFromPaste',
    });
    fireEvent(input, event);
    expect(chips()).toEqual(['#하나', '#둘', '#셋']);
    expect(input).toHaveValue('');
  });

  it('waits for the end of a composed letter before it splits', () => {
    const { input, type } = renderField();
    fireEvent.compositionStart(input);
    type('바다 ');
    expect(chips()).toEqual([]);
    expect(input).toHaveValue('바다 ');
    fireEvent.compositionEnd(input);
    expect(chips()).toEqual(['#바다']);
    expect(input).toHaveValue('');
  });

  it('lets refused tags be corrected before it splits them again', () => {
    const { input, type } = renderField();
    const [long, longer] = ['가'.repeat(51), '나'.repeat(52)];
    type(`${long} ${longer} `);
    expect(input).toHaveValue(`${long} ${longer}`);
    expect(screen.getByTestId('upload-tag-error')).toHaveTextContent('50자 이하');

    // Neither deleting nor typing letters touches the separator that is already there.
    type(`${long.slice(1)} ${longer}`);
    expect(input).toHaveValue(`${long.slice(1)} ${longer}`);
    expect(chips()).toEqual([]);
    expect(screen.queryByTestId('upload-tag-error')).toBeNull();
    type(`${long.slice(1)} ${longer.slice(2)}`);
    expect(chips()).toEqual([]);

    fireEvent.keyDown(input, { key: 'Enter' });
    expect(chips()).toEqual([`#${long.slice(1)}`, `#${longer.slice(2)}`]);
    expect(input).toHaveValue('');
  });

  it('suggests tags of the server and takes the one that is picked', () => {
    const { input, type } = renderField();
    fireEvent.focus(input);
    expect(suggestions()).toEqual([]);
    type('작');
    // A tag from before blanks were refused could not be saved again.
    expect(suggestions()).toEqual(['작업5', '작품1']);
    expect(screen.getByTestId('upload-tag-suggest-menu')).toHaveClass('suggest', 'tag-field-menu');
    fireEvent.click(screen.getByTestId('upload-tag-suggest-작업'));
    expect(chips()).toEqual(['#작업']);
    expect(input).toHaveValue('');
    expect(input).toHaveFocus();
    expect(suggestions()).toEqual([]);

    type('작');
    expect(suggestions()).toEqual(['작품1']);
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(suggestions()).toEqual([]);
    type('작품');
    expect(suggestions()).toEqual(['작품1']);
    fireEvent.pointerDown(document.body);
    expect(suggestions()).toEqual([]);
  });
});

describe('tag search of the download screen', () => {
  let query: BundleQuery;

  function Harness({ initial }: { initial: Partial<BundleQuery> }) {
    const [current, setCurrent] = useState<BundleQuery>({ ...EMPTY_BUNDLE_QUERY, ...initial });
    query = current;
    const found = bundles.filter((bundle) => matchesBundleQuery(bundle, current));
    return (
      <DownloadPanel
        bundles={found}
        totalBundles={found.length}
        totalBundleCount={bundles.length}
        loading={false}
        loadingMore={false}
        errorMessage={null}
        onBackHome={() => {}}
        onTriggerDialogue={() => {}}
        onTapAmbient={() => {}}
        onRefresh={async () => {}}
        onLoadMore={async () => {}}
        query={current}
        onQueryChange={setCurrent}
        tagCounts={[
          { tag: '사진', count: 2 },
          { tag: '여행', count: 2 },
          { tag: '바다', count: 1 },
        ]}
        onBundlesDeleted={() => {}}
      />
    );
  }

  const editor = () => screen.getByTestId('download-search-input');
  const open = (tags: string[] = [], slots = ['', ...tags.map(() => '')]) => {
    const q = slots.flatMap((text, i) => (i === 0 ? [text] : [tags[i - 1]!, text]));
    render(
      <Harness
        initial={{
          category: 'tag',
          q: q.filter(Boolean).join(' '),
          searchTags: tags,
          searchSlots: slots,
        }}
      />,
    );
  };
  /** Pills in brackets, and `_` for the anchor of an empty slot. */
  const line = () =>
    [...editor().childNodes]
      .map((node) =>
        node instanceof HTMLElement
          ? `[${node.dataset.tag}]`
          : node.textContent!.replaceAll('\u200B', '_'),
      )
      .join('');
  const select = (from: [number, number], to = from) => {
    editor().focus();
    window
      .getSelection()!
      .setBaseAndExtent(editor().childNodes[from[0]]!, from[1], editor().childNodes[to[0]]!, to[1]);
  };
  /** Puts letters at the caret as a browser does, and then tells of them. */
  const type = (text: string) => {
    editor().focus();
    const range = window.getSelection()!.getRangeAt(0);
    if (!(range.startContainer instanceof Text)) {
      const empty = document.createTextNode('');
      range.insertNode(empty);
      range.setStart(empty, 0);
    }
    const node = range.startContainer as Text;
    const offset = range.startOffset;
    node.insertData(offset, text);
    window.getSelection()!.collapse(node, offset + text.length);
    fireEvent.input(editor());
  };
  const slotOfCaret = () => {
    const node = window.getSelection()!.focusNode!;
    return [...editor().childNodes].indexOf(node as ChildNode) / 2;
  };
  const clipboard = (text = '') => {
    const data = new Map([['text/plain', text]]);
    return {
      data,
      clipboardData: {
        getData: (format: string) => data.get(format) ?? '',
        setData: (format: string, value: string) => data.set(format, value),
      },
    };
  };
  const suggested = () =>
    [...(screen.queryByTestId('search-suggest-menu')?.children ?? [])].map(
      (item) => item.textContent,
    );

  it('makes a pill of a typed tag and keeps the hint for an empty line', () => {
    open();
    expect(editor()).toHaveClass('is-empty');
    type('여');
    expect(editor()).not.toHaveClass('is-empty');
    expect(suggested()).toEqual(['여행2']);
    expect(query).toMatchObject({ q: '여', searchTags: [], searchSlots: ['여'] });
    type('행 ');
    expect(line()).toBe('_[여행]_');
    expect(query).toMatchObject({ q: '여행', searchTags: ['여행'], searchSlots: ['', ''] });
    expect(suggested()).toEqual([]);

    // A repeat and a lone # disappear without a pill.
    type('# ');
    type('여행,');
    expect(line()).toBe('_[여행]_');
    type('사');
    expect(suggested()).toEqual(['사진2']);
    expect(query.q).toBe('여행 사');
    type('진');
    fireEvent.keyDown(editor(), { key: 'Enter' });
    expect(line()).toBe('_[여행]_[사진]_');

    fireEvent.click(screen.getByTestId('search-clear-btn'));
    expect(line()).toBe('');
    expect(editor()).toHaveClass('is-empty');
    expect(query).toEqual({ ...EMPTY_BUNDLE_QUERY, category: 'tag' });
  });

  it('puts new pills where the caret is', () => {
    open(['아리엘', '사진']);
    select([4, 1]);
    fireEvent.keyDown(editor(), { key: 'ArrowLeft' });
    expect(slotOfCaret()).toBe(1);
    type('바다 ');
    expect(line()).toBe('_[아리엘]_[바다]_[사진]_');
    expect(slotOfCaret()).toBe(2);
    type('여');
    fireEvent.click(screen.getByTestId('search-suggest-여행'));
    expect(line()).toBe('_[아리엘]_[바다]_[여행]_[사진]_');
    expect(query.q).toBe('아리엘 바다 여행 사진');

    fireEvent.keyDown(editor(), { key: 'Home' });
    expect(slotOfCaret()).toBe(0);
    fireEvent.keyDown(editor(), { key: 'ArrowRight' });
    expect(slotOfCaret()).toBe(1);
    fireEvent.keyDown(editor(), { key: 'End' });
    expect(slotOfCaret()).toBe(4);
  });

  it('deletes the pill beside the caret or everything selected', () => {
    open(['아리엘', '여행', '사진', '바다']);
    select([4, 1]);
    fireEvent.keyDown(editor(), { key: 'Backspace' });
    expect(line()).toBe('_[아리엘]_[사진]_[바다]_');
    fireEvent.keyDown(editor(), { key: 'Delete' });
    expect(line()).toBe('_[아리엘]_[바다]_');
    // Keys of an input method leave the pills alone.
    fireEvent.keyDown(editor(), { key: 'Backspace', keyCode: 229 });
    expect(line()).toBe('_[아리엘]_[바다]_');
    // Keyboards of phones only announce what they are about to do.
    const event = new InputEvent('beforeinput', {
      inputType: 'deleteContentBackward',
      bubbles: true,
      cancelable: true,
    });
    fireEvent(editor(), event);
    expect(event.defaultPrevented).toBe(true);
    expect(line()).toBe('_[바다]_');
    select([0, 0], [2, 1]);
    fireEvent.keyDown(editor(), { key: 'Delete' });
    expect(line()).toBe('');
    expect(query.q).toBe('');
  });

  it('removes a pill by its button without taking the focus', () => {
    open(['여행', '사진']);
    const remove = within(editor()).getByRole('button', { name: '여행 태그 제거' });
    expect(fireEvent.mouseDown(remove)).toBe(false);
    fireEvent.click(remove);
    expect(line()).toBe('_[사진]_');
    expect(query).toMatchObject({ q: '사진', searchTags: ['사진'], searchSlots: ['', ''] });
    expect(editor()).not.toHaveFocus();
    expect(suggested()).toEqual([]);
  });

  it('leaves the page alone while an input method composes a letter', () => {
    open(['여행']);
    select([2, 1]);
    fireEvent.compositionStart(editor());
    type('사지 ');
    expect(line()).toBe('_[여행]_사지 ');
    expect(query.q).toBe('여행 사지');
    fireEvent.compositionEnd(editor());
    expect(line()).toBe('_[여행]_[사지]_');
  });

  it('copies tags with their # and never the anchor of an empty slot', () => {
    open(['여행', '사진']);
    select([0, 0], [4, 1]);
    const all = clipboard();
    fireEvent.copy(editor(), all);
    expect(all.data.get('text/plain')).toBe('#여행 #사진');

    select([2, 0], [2, 1]);
    const empty = clipboard('before');
    expect(fireEvent.copy(editor(), empty)).toBe(false);
    expect(empty.data.get('text/plain')).toBe('before');
    expect(JSON.stringify(query)).not.toContain('\u200B');
  });

  it('ends the selection when the same tags are pasted over it', () => {
    open(['여행', '사진']);
    select([0, 0], [4, 1]);
    fireEvent.paste(editor(), clipboard('#여행 #사진'));
    expect(line()).toBe('_[여행]_[사진]_');
    expect(window.getSelection()!.isCollapsed).toBe(true);
    expect(slotOfCaret()).toBe(2);
    fireEvent.paste(editor(), clipboard('\u200B바다\n산'));
    expect(line()).toBe('_[여행]_[사진]_[바다]_[산]_');
  });

  it('adds the tags of the cards to the search and keeps other typed text', () => {
    render(<Harness initial={{ q: '여', category: 'all' }} />);
    const press = (card: string, tag: string) =>
      fireEvent.click(
        within(screen.getByTestId(`bundle-tags-${card}`)).getByRole('button', {
          name: `${tag} 태그로 검색`,
        }),
      );
    press('sea', '여행');
    expect(query).toMatchObject({ category: 'tag', q: '여행', searchTags: ['여행'] });
    expect(line()).toBe('_[여행]_');

    // What was typed on the way to the tag gives way to it.
    type('사');
    expect(suggested()).toEqual(['사진2']);
    press('trip', '사진');
    expect(line()).toBe('_[여행]_[사진]_');
    expect(suggested()).toEqual([]);
    type('아');
    press('trip', '여행');
    expect(line()).toBe('_[여행]_[사진]아');
    press('trip', '아리엘');
    expect(line()).toBe('_[여행]_[사진]_[아리엘]_');
  });

  it('only picks cards while bundles are being deleted', () => {
    open();
    fireEvent.click(screen.getByTestId('bulk-delete-mode-btn'));
    const tags = screen.getByTestId('bundle-tags-trip');
    expect(within(tags).queryByRole('button')).toBeNull();
    fireEvent.click(within(tags).getByText('#여행'));
    expect(screen.getByTestId('bundle-select-trip')).toHaveAttribute('aria-checked', 'true');
    expect(query.q).toBe('');
  });

  it('changes between pills and a plain text with the category', () => {
    open(['여행'], ['', '사']);
    const choose = (key: string) => {
      fireEvent.click(screen.getByTestId('search-category-btn'));
      fireEvent.click(screen.getByTestId(`search-category-${key}`));
    };
    choose('title');
    expect(editor()).toHaveValue('여행 사');
    expect(query).toMatchObject({ searchTags: [], searchSlots: [''] });
    choose('tag');
    expect(line()).toBe('_[여행]_[사]_');
    expect(editor()).toHaveFocus();
    type('없음 ');
    fireEvent.click(screen.getByTestId('search-reset-btn'));
    expect(query).toEqual(EMPTY_BUNDLE_QUERY);
    expect(editor()).toHaveValue('');
  });
});

describe('tags the app suggests in its forms', () => {
  afterEach(() => window.history.replaceState({}, '', '/'));

  it('loads all of them on the upload screen and again when the window is focused', async () => {
    vi.spyOn(apiClient, 'fetchBundles').mockResolvedValue({
      items: bundles,
      total: 3,
      limit: 50,
      offset: 0,
    });
    vi.spyOn(apiClient, 'fetchStorages').mockResolvedValue(storageList(storage));
    vi.spyOn(apiClient, 'fetchDevices').mockResolvedValue({ items: [] });
    const tagSpy = vi
      .spyOn(apiClient, 'fetchTags')
      .mockResolvedValue({ tags: [{ tag: '여행', count: 2 }] });
    window.history.replaceState({}, '', '/upload');
    render(<App />);
    const request = { storageId: 'default', bookmarked: false };
    await waitFor(() => expect(tagSpy.mock.calls).toEqual([[request]]));
    fireEvent.change(screen.getByTestId('upload-tag-input'), { target: { value: '여' } });
    expect(await screen.findByTestId('upload-tag-suggest-여행')).toHaveTextContent('2');

    tagSpy.mockResolvedValue({ tags: [{ tag: '여름', count: 1 }] });
    fireEvent.focus(window);
    expect(await screen.findByTestId('upload-tag-suggest-여름')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('panel-back-home-btn'));
    tagSpy.mockClear();
    fireEvent.click(screen.getByTestId('pc-nav-upload'));
    await waitFor(() => expect(tagSpy.mock.calls).toEqual([[request]]));
  });
});
