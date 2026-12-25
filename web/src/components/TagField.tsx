import { useRef, useState, type ChangeEvent, type KeyboardEvent } from 'react';
import { useDismiss } from '../hooks/useDismiss';
import type { TagCountDto } from '../types/api';
import { suggestTags } from '../utils/bundleQuery';
import { addsSeparator, addTags, normalizeTag, TAG_SEPARATOR } from '../utils/tags';
import { Icon } from './Icon';
import { TagSuggestMenu } from './TagSuggestMenu';

/** Tags of a form together with what is still being typed. */
export function useTagField(initialTags: string[] = []) {
  const [tags, setTags] = useState<string[]>(() => [...initialTags]);
  const [input, setInput] = useState('');
  const [error, setError] = useState<string | null>(null);
  /** The text whose separators were already looked at. Refused tags wait in it. */
  const settledRef = useRef('');

  const settle = (text: string) => {
    settledRef.current = text;
    setInput(text);
  };

  /** Adds tags and keeps what was refused in the field. Returns the new list. */
  const commit = (typed: string[], rest = '') => {
    const added = addTags(tags, typed);
    setTags(added.tags);
    settle([...added.rejected, rest].filter((text) => text !== '').join(' '));
    setError(added.error);
    return { tags: added.tags, error: added.error };
  };

  return {
    tags,
    input,
    error,
    /** Shows letters an input method is still composing without looking for separators. */
    compose: (value: string) => {
      setInput(value);
      setError(null);
    },
    /**
     * Takes over the typed text. Only a separator that is new in it splits it, so that a refused
     * tag can be corrected next to the separators already there. Pasted text goes in completely.
     */
    change: (value: string, pasted = false) => {
      if (!addsSeparator(settledRef.current, value)) {
        settle(value);
        setError(null);
        return;
      }
      const typed = value.split(TAG_SEPARATOR);
      const rest = pasted ? '' : typed.pop()!;
      commit(typed, rest);
    },
    /** Adds everything in the field. */
    commitInput: () => commit(input.split(TAG_SEPARATOR)),
    /** Adds a suggested tag in place of the typed text. */
    pick: (tag: string) => commit([tag]),
    remove: (tag: string) => {
      setTags((prev) => prev.filter((item) => item !== tag));
      setError(null);
    },
    reset: () => {
      setTags([]);
      settle('');
      setError(null);
    },
  };
}

interface TagFieldProps {
  field: ReturnType<typeof useTagField>;
  /** Tags of the server to suggest. */
  existingTags: TagCountDto[];
  /** Starts the ids and test ids, such as `upload`. */
  idPrefix: string;
  disabled: boolean;
}

export function TagField({ field, existingTags, idPrefix, disabled }: TagFieldProps) {
  const [open, setOpen] = useState(false);
  const rowRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const composingRef = useRef(false);
  const { tags, input, error } = field;

  useDismiss(open, rowRef, () => setOpen(false));

  // The server refuses an old tag that still holds a blank.
  const suggestions =
    open && !disabled && normalizeTag(input) !== ''
      ? suggestTags(existingTags, input, tags).filter(({ tag }) => !/\s/.test(tag))
      : [];

  const handleChange = (event: ChangeEvent<HTMLInputElement>) => {
    const { value } = event.target;
    const { isComposing, inputType } = event.nativeEvent as InputEvent;
    setOpen(true);
    if (composingRef.current || isComposing) field.compose(value);
    else field.change(value, inputType === 'insertFromPaste' || inputType === 'insertFromDrop');
  };

  const finish = () => {
    setOpen(false);
    inputRef.current?.focus();
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key !== 'Enter') return;
    // This Enter only ends the letter an input method is still composing.
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    event.preventDefault();
    field.commitInput();
    finish();
  };

  return (
    <div>
      <label className="field-label" htmlFor={`${idPrefix}-tag`}>
        태그
      </label>
      <div className="upload-tag-row" ref={rowRef}>
        <div className="tag-input-wrap">
          <input
            ref={inputRef}
            id={`${idPrefix}-tag`}
            className="ariel-input"
            type="text"
            placeholder="태그 입력"
            value={input}
            disabled={disabled}
            autoComplete="off"
            data-testid={`${idPrefix}-tag-input`}
            onChange={handleChange}
            onFocus={() => setOpen(true)}
            onKeyDown={handleKeyDown}
            onCompositionStart={() => {
              composingRef.current = true;
            }}
            onCompositionEnd={(event) => {
              composingRef.current = false;
              field.change(event.currentTarget.value);
            }}
          />
          <TagSuggestMenu
            tags={suggestions}
            testIdPrefix={`${idPrefix}-tag-suggest`}
            className="tag-field-menu"
            onPick={(tag) => {
              // A letter still being composed would come back into the emptied field.
              if (composingRef.current) inputRef.current?.blur();
              field.pick(tag);
              finish();
            }}
          />
        </div>
        <button
          type="button"
          className="ariel-btn pearl"
          data-testid={`${idPrefix}-tag-add-btn`}
          disabled={disabled}
          onClick={() => {
            field.commitInput();
            finish();
          }}
        >
          <Icon name="plus" size={15} strokeWidth={2.2} />
          <span>추가</span>
        </button>
      </div>
      {error !== null && (
        <div role="alert" className="field-error" data-testid={`${idPrefix}-tag-error`}>
          {error}
        </div>
      )}
      {tags.length > 0 && (
        <div className="upload-tag-list" data-testid={`${idPrefix}-tag-list`}>
          {tags.map((tag) => (
            <span key={tag} className="tag-chip">
              <span>#{tag}</span>
              <button
                type="button"
                className="tag-remove"
                aria-label={`${tag} 태그 제거`}
                disabled={disabled}
                onClick={() => field.remove(tag)}
              >
                <Icon name="x" size={11} strokeWidth={2.4} />
              </button>
            </span>
          ))}
        </div>
      )}
    </div>
  );
}
