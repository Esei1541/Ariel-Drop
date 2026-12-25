import { useImperativeHandle, useLayoutEffect, useRef, useState, type Ref } from 'react';
import { useDismiss } from '../hooks/useDismiss';
import type { BundleSearchCategory, TagCountDto } from '../types/api';
import {
  appendSearchTag,
  suggestTags,
  tagSearchFromText,
  tagSearchOf,
  tagSearchQuery,
  type BundleQuery,
} from '../utils/bundleQuery';
import { Icon } from './Icon';
import { TagSearchEditor, type TagSearchEditorHandle } from './TagSearchEditor';
import { TagSuggestMenu } from './TagSuggestMenu';

const CATEGORIES: { key: BundleSearchCategory; label: string; placeholder: string }[] = [
  { key: 'all', label: '전체', placeholder: '검색어 입력' },
  { key: 'title', label: '제목', placeholder: '게시물 이름 검색' },
  { key: 'file', label: '파일명', placeholder: '파일명 검색' },
  { key: 'tag', label: '태그', placeholder: '태그 검색' },
];

export interface DownloadSearchBarHandle {
  /** Searches for a tag of a bundle card, together with the tags already searched for. */
  searchTag: (tag: string) => void;
}

interface DownloadSearchBarProps {
  ref?: Ref<DownloadSearchBarHandle>;
  query: BundleQuery;
  /** Tags to suggest, with the bookmark filter already applied. */
  tags: TagCountDto[];
  onChange: (changes: Partial<Omit<BundleQuery, 'bookmarkOnly'>>) => void;
}

export function DownloadSearchBar({ ref, query, tags, onChange }: DownloadSearchBarProps) {
  const [openMenu, setOpenMenu] = useState<'category' | 'suggest' | null>(null);
  /** The slot of the tag search the caret is in. */
  const [slot, setSlot] = useState(0);
  const barRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const editorRef = useRef<TagSearchEditorHandle>(null);
  /** The tag category was just chosen, so its field takes the focus once it is there. */
  const focusEditorRef = useRef(false);

  const { q, category } = query;
  const current = CATEGORIES.find(({ key }) => key === category) ?? CATEGORIES[0]!;
  const search = tagSearchOf(query);
  const suggestions =
    category === 'tag' ? suggestTags(tags, search.slots[slot] ?? '', search.tags) : [];

  useDismiss(openMenu !== null, barRef, () => setOpenMenu(null));

  useLayoutEffect(() => {
    if (!focusEditorRef.current) return;
    focusEditorRef.current = false;
    editorRef.current?.focus();
  }, [category]);

  useImperativeHandle(ref, () => ({
    searchTag: (tag) => {
      setOpenMenu(null);
      if (editorRef.current) editorRef.current.appendTag(tag);
      else {
        const added = appendSearchTag({ tags: [], slots: [''] }, tag);
        onChange({ category: 'tag', ...tagSearchQuery(added) });
      }
    },
  }));

  const selectCategory = (next: BundleSearchCategory) => {
    const editor = editorRef.current;
    editor?.endComposition();
    setOpenMenu(next === 'tag' ? 'suggest' : null);
    if (next === category) {
      editor?.focus();
    } else if (next === 'tag') {
      focusEditorRef.current = true;
      onChange({ category: next, ...tagSearchQuery(tagSearchFromText(q)) });
    } else if (editor) {
      const text = tagSearchQuery(editor.current()).q;
      onChange({ category: next, q: text, searchTags: [], searchSlots: [''] });
    } else {
      onChange({ category: next });
    }
  };

  const hasInput =
    category === 'tag'
      ? search.tags.length > 0 || search.slots.some((text) => text !== '')
      : q !== '';

  return (
    <div className="download-search-wrap" data-testid="download-search">
      <div className="download-search-bar" ref={barRef}>
        <button
          type="button"
          className="search-category-btn"
          data-testid="search-category-btn"
          aria-haspopup="listbox"
          aria-expanded={openMenu === 'category'}
          onClick={() => setOpenMenu((menu) => (menu === 'category' ? null : 'category'))}
        >
          <span>{current.label}</span>
          <Icon name="chevronDown" size={14} strokeWidth={2.2} />
        </button>
        <span className="search-glass">
          <Icon name="search" size={16} />
        </span>
        <div className="search-field">
          {category === 'tag' ? (
            <TagSearchEditor
              ref={editorRef}
              search={search}
              placeholder={current.placeholder}
              onChange={(next) => onChange(tagSearchQuery(next))}
              onSlotChange={setSlot}
              onSuggest={(open) => setOpenMenu(open ? 'suggest' : null)}
            />
          ) : (
            <input
              ref={inputRef}
              className="search-input"
              type="text"
              placeholder={current.placeholder}
              aria-label={current.placeholder}
              value={q}
              autoComplete="off"
              enterKeyHint="search"
              data-testid="download-search-input"
              onFocus={() => setOpenMenu(null)}
              onChange={(event) => onChange({ q: event.target.value })}
            />
          )}
        </div>
        {hasInput && (
          <button
            type="button"
            className="search-clear-btn"
            data-testid="search-clear-btn"
            aria-label="검색어 지우기"
            onClick={() => {
              if (editorRef.current) {
                editorRef.current.clear();
                return;
              }
              onChange({ q: '' });
              inputRef.current?.focus();
            }}
          >
            <Icon name="x" size={14} strokeWidth={2.2} />
          </button>
        )}

        {openMenu === 'category' && (
          <div className="search-menu category" role="listbox" data-testid="search-category-menu">
            {CATEGORIES.map(({ key, label }) => (
              <button
                key={key}
                type="button"
                role="option"
                aria-selected={key === category}
                className={`search-menu-item ${key === category ? 'active' : ''}`}
                data-testid={`search-category-${key}`}
                onClick={() => selectCategory(key)}
              >
                <span className="search-menu-label">{label}</span>
                {key === category && <Icon name="check" size={14} strokeWidth={2.4} />}
              </button>
            ))}
          </div>
        )}
        {openMenu === 'suggest' && (
          <TagSuggestMenu
            tags={suggestions}
            testIdPrefix="search-suggest"
            onPick={(tag) => editorRef.current?.insertTag(tag)}
          />
        )}
      </div>
    </div>
  );
}
