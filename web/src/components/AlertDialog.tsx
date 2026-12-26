import { useRef } from 'react';
import { createPortal } from 'react-dom';
import { modalHost, useModal } from '../hooks/useModal';
import { formatCapacity } from '../utils/format';
import type { EvictionSummary } from '../types/api';
import { Icon } from './Icon';

/** `묶음 2개, 1.2 GB` without the noun, as the alerts tell what gets deleted. */
export function describeBundles({ bundleCount, totalBytes }: EvictionSummary): string {
  return `${bundleCount}개, ${formatCapacity(totalBytes)}`;
}

/** Asks before something gets deleted, or where a `link` needs a setting first. */
export function AlertDialog({
  title,
  text,
  note,
  confirmLabel,
  link = false,
  busy = false,
  onConfirm,
  onCancel,
}: {
  title: string;
  text?: string;
  /** Line with a bookmark, for bundles the user wanted to keep. */
  note?: string;
  confirmLabel: string;
  /** Golden with a link instead of the red warning. */
  link?: boolean;
  busy?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const cancelRef = useRef<HTMLButtonElement>(null);
  useModal(cancelRef, onCancel);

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
        <div className={`alert-icon ${link ? 'gold' : ''}`}>
          <Icon name={link ? 'link' : 'circleAlert'} size={24} />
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
            className={`ariel-btn ${link ? 'royal' : 'rose-strong'}`}
            data-testid="alert-confirm-btn"
            disabled={busy}
            onClick={onConfirm}
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>,
    modalHost(),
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
