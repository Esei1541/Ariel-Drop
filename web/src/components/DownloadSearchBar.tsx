import { useEffect, useRef, useState } from 'react';
import type { BundleSearchCategory, TagCountDto } from '../types/api';
import { suggestTags, type BundleQuery } from '../utils/bundleQuery';
import { Icon } from './Icon';

const CATEGORIES: { key: BundleSearchCategory; label: string; placeholder: string }[] = [
  { key: 'all', label: '전체', placeholder: '검색어 입력' },
  { key: 'title', label: '제목', placeholder: '게시물 이름 검색' },
  { key: 'file', label: '파일명', placeholder: '파일명 검색' },
  { key: 'tag', label: '태그', placeholder: '태그 검색' },
];

interface DownloadSearchBarProps {
  query: BundleQuery;
  /** Tags to suggest, with the bookmark filter already applied. */
  tags: TagCountDto[];
  onChange: (changes: Partial<Pick<BundleQuery, 'q' | 'category'>>) => void;
}

export function DownloadSearchBar({ query, tags, onChange }: DownloadSearchBarProps) {
  const [openMenu, setOpenMenu] = useState<'category' | 'suggest' | null>(null);
  const barRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const { q, category } = query;
  const current = CATEGORIES.find(({ key }) => key === category) ?? CATEGORIES[0]!;
  const suggestions = category === 'tag' ? suggestTags(tags, q) : [];

  useEffect(() => {
    if (openMenu === null) return undefined;
    const onPointerDown = (event: Event) => {
      if (event.target instanceof Node && barRef.current?.contains(event.target)) return;
      setOpenMenu(null);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpenMenu(null);
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [openMenu]);

  const openSuggestions = () => setOpenMenu(category === 'tag' ? 'suggest' : null);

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
          <Icon name="chevronDown" size={14} />
        </button>
        <span className="search-glass">
          <Icon name="search" size={16} />
        </span>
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
          onFocus={openSuggestions}
          onClick={openSuggestions}
          onChange={(event) => {
            onChange({ q: event.target.value });
            openSuggestions();
          }}
        />
        {q !== '' && (
          <button
            type="button"
            className="search-clear-btn"
            data-testid="search-clear-btn"
            aria-label="검색어 지우기"
            onClick={() => {
              onChange({ q: '' });
              inputRef.current?.focus();
            }}
          >
            <Icon name="x" size={14} />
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
                onClick={() => {
                  setOpenMenu(null);
                  onChange({ category: key });
                }}
              >
                <span className="search-menu-label">{label}</span>
                {key === category && <Icon name="check" size={14} strokeWidth={2.4} />}
              </button>
            ))}
          </div>
        )}
        {openMenu === 'suggest' && suggestions.length > 0 && (
          <div className="search-menu suggest" role="listbox" data-testid="search-suggest-menu">
            {suggestions.map(({ tag, count }) => (
              <button
                key={tag}
                type="button"
                role="option"
                aria-selected={tag === q}
                className="search-menu-item"
                data-testid={`search-suggest-${tag}`}
                onClick={() => {
                  setOpenMenu(null);
                  onChange({ q: tag });
                }}
              >
                <Icon name="tag" size={14} />
                <span className="search-menu-label">{tag}</span>
                <span className="count">{count}</span>
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
