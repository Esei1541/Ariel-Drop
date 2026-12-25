import type { TagCountDto } from '../types/api';
import { Icon } from './Icon';

interface TagSuggestMenuProps {
  tags: TagCountDto[];
  /** Starts the test ids of the menu and of its items. */
  testIdPrefix: string;
  className?: string;
  onPick: (tag: string) => void;
}

/** Tags of the server with the number of their bundles. */
export function TagSuggestMenu({
  tags,
  testIdPrefix,
  className = '',
  onPick,
}: TagSuggestMenuProps) {
  if (tags.length === 0) return null;
  return (
    <div
      className={`search-menu suggest ${className}`}
      role="listbox"
      data-testid={`${testIdPrefix}-menu`}
    >
      {tags.map(({ tag, count }) => (
        <button
          key={tag}
          type="button"
          role="option"
          aria-selected={false}
          className="search-menu-item"
          data-testid={`${testIdPrefix}-${tag}`}
          // The field keeps the focus, and with it the keyboard of a phone.
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => onPick(tag)}
        >
          <Icon name="tag" size={14} />
          <span className="search-menu-label">{tag}</span>
          <span className="count">{count}</span>
        </button>
      ))}
    </div>
  );
}
