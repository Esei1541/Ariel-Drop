import { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { formatCapacity } from '../utils/format';
import type { EvictionSummary } from '../types/api';
import { Icon } from './Icon';

/** `묶음 2개, 1.2 GB` without the noun, as the alerts tell what gets deleted. */
export function describeBundles({ bundleCount, totalBytes }: EvictionSummary): string {
  return `${bundleCount}개, ${formatCapacity(totalBytes)}`;
}

/** Asks before bundles get deleted. */
export function AlertDialog({
  title,
  text,
  note,
  confirmLabel,
  busy = false,
  onConfirm,
  onCancel,
}: {
  title: string;
  text?: string;
  /** Line with a bookmark, for bundles the user wanted to keep. */
  note?: string;
  confirmLabel: string;
  busy?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const cancelRef = useRef<HTMLButtonElement>(null);
  const onCancelRef = useRef(onCancel);
  onCancelRef.current = onCancel;

  useEffect(() => {
    const previous = document.activeElement;
    cancelRef.current?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onCancelRef.current();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      if (previous instanceof HTMLElement) previous.focus();
    };
  }, []);

  return createPortal(
    <div
      className="alert-backdrop"
      data-testid="alert-backdrop"
      onClick={(event) => {
        if (event.target === event.currentTarget) onCancel();
      }}
    >
      <div
        className="alert-panel"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="alert-title"
        data-testid="alert-dialog"
      >
        <div className="alert-icon">
          <Icon name="circleAlert" size={24} />
        </div>
        <div className="alert-title" id="alert-title">
          {title}
        </div>
        {text && <div className="alert-text">{text}</div>}
        {note && (
          <div className="delete-bookmark-note">
            <Icon name="bookmarkFilled" size={13} />
            <span>{note}</span>
          </div>
        )}
        <div className="alert-btns">
          <button
            ref={cancelRef}
            type="button"
            className="ariel-btn pearl"
            data-testid="alert-cancel-btn"
            onClick={onCancel}
          >
            취소
          </button>
          <button
            type="button"
            className="ariel-btn rose-strong"
            data-testid="alert-confirm-btn"
            disabled={busy}
            onClick={onConfirm}
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>,
    // Inside the screen, whose styles scale the panel on PC.
    document.querySelector('.screen-pc, .screen-mobile') ?? document.body,
  );
}

/** Asks before an upload or an edit deletes the oldest bundles. */
export function EvictionDialog({
  eviction,
  verb,
  onConfirm,
  onCancel,
}: {
  eviction: EvictionSummary;
  verb: '업로드' | '저장';
  onConfirm: () => void;
  onCancel: () => void;
}) {
  return (
    <AlertDialog
      title={`오래된 묶음을 삭제하고 ${verb}할까요?`}
      text={`용량 상한을 넘어 묶음 ${describeBundles(eviction)}가 삭제됩니다.`}
      confirmLabel={`삭제하고 ${verb}`}
      onConfirm={onConfirm}
      onCancel={onCancel}
    />
  );
}
