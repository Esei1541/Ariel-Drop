import { useEffect, useRef, useState, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { useDismiss } from '../hooks/useDismiss';
import { useIsMobileViewport } from '../hooks/useIsMobileViewport';
import type { StorageDto, StorageStats } from '../types/api';
import { formatStorageUsage, getStoragePercent } from '../utils/format';
import { Icon } from './Icon';

export function StorageGauge({ storage }: { storage: StorageStats | null }) {
  const percent = getStoragePercent(storage?.usedBytes ?? 0, storage?.maxBytes ?? 0);
  return (
    <div
      className="gauge-track"
      role="progressbar"
      aria-valuenow={Math.round(percent)}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-label="저장 공간 사용량"
    >
      <div className="gauge-fill" style={{ width: `${percent}%` }} />
    </div>
  );
}

export const storageUsage = (storage: StorageStats) =>
  formatStorageUsage(storage.usedBytes, storage.maxBytes);

function Chevron() {
  return (
    <span className="storage-chevron">
      <Icon name="chevronDown" size={14} strokeWidth={2.4} />
    </span>
  );
}

function StorageOptions({
  storages,
  selectedId,
  menu = false,
  onPick,
}: {
  storages: StorageDto[];
  selectedId: string;
  menu?: boolean;
  onPick: (id: string) => void;
}) {
  return (
    <div
      className={`storage-options ${menu ? 'menu' : ''}`}
      role="listbox"
      aria-label="스토리지"
      data-testid="storage-options"
    >
      {storages.map((storage) => {
        const selected = storage.id === selectedId;
        return (
          <button
            key={storage.id}
            type="button"
            role="option"
            aria-selected={selected}
            className={`storage-option ${selected ? 'active' : ''}`}
            data-testid={`storage-option-${storage.id}`}
            onClick={() => onPick(storage.id)}
          >
            <span className="storage-option-main">
              <span className="storage-row">
                <span className="storage-name">
                  <span className="storage-name-text">{storage.name}</span>
                </span>
                <span className="storage-value">{storageUsage(storage)}</span>
              </span>
              <StorageGauge storage={storage} />
            </span>
            <span className="storage-option-check">
              {selected && <Icon name="check" size={18} strokeWidth={2.4} />}
            </span>
          </button>
        );
      })}
    </div>
  );
}

interface PickerProps {
  storages: StorageDto[];
  selectedId: string;
  onPick: (id: string) => void;
}

/** Open state of a picker: a menu below its button on PC, a sheet from the bottom on mobile. */
function usePicker(insideRef: RefObject<HTMLElement | null>, { storages, selectedId, onPick }: PickerProps) {
  const isMobile = useIsMobileViewport();
  const [open, setOpen] = useState(false);
  const close = () => setOpen(false);
  useDismiss(open && !isMobile, insideRef, close);

  useEffect(() => {
    if (!open || !isMobile) return undefined;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [isMobile, open]);

  const pick = (id: string) => {
    close();
    if (id !== selectedId) onPick(id);
  };
  const options = <StorageOptions {...{ storages, selectedId }} menu={!isMobile} onPick={pick} />;
  const view =
    open &&
    (isMobile
      ? createPortal(
          <div
            className="sheet-backdrop"
            role="dialog"
            aria-modal="true"
            aria-label="스토리지"
            data-testid="storage-sheet-backdrop"
            onClick={(event) => {
              if (event.target === event.currentTarget) close();
            }}
          >
            <div className="sheet-panel" data-testid="storage-sheet">
              <div className="sheet-handle" />
              <div className="sheet-title storage-sheet-title">스토리지</div>
              {options}
            </div>
          </div>,
          document.body,
        )
      : options);
  return { open, view, toggle: () => setOpen((prev) => !prev) };
}

const pickerLabel = (name: string) => `스토리지 변경, 현재 ${name}`;

/**
 * Capacity card. With several storages it names the shown one, and picks another where `onPick`
 * is given.
 */
export function StorageCard({
  className,
  testId,
  storages,
  storage,
  onPick,
}: {
  className: string;
  testId: string;
  storages: StorageDto[];
  storage: StorageDto | null;
  onPick?: (id: string) => void;
}) {
  const cardRef = useRef<HTMLDivElement>(null);
  const several = storage !== null && storages.length > 1;
  const pickable = several && onPick !== undefined;
  const picker = usePicker(cardRef, {
    storages,
    selectedId: storage?.id ?? '',
    onPick: (id) => onPick?.(id),
  });

  const body = (
    <>
      <span className="storage-row">
        {several ? (
          <span className="storage-name">
            <span className="storage-name-text">{storage.name}</span>
            {pickable && <Chevron />}
          </span>
        ) : (
          <span className="storage-label">STORAGE</span>
        )}
        <span className="storage-value">{storage ? storageUsage(storage) : '용량 확인 중'}</span>
      </span>
      <StorageGauge storage={storage} />
    </>
  );

  return (
    <div className="storage-card" ref={cardRef}>
      {pickable ? (
        <button
          type="button"
          className={`${className} storage-switch`}
          data-testid={testId}
          aria-label={pickerLabel(storage.name)}
          aria-haspopup="listbox"
          aria-expanded={picker.open}
          onClick={picker.toggle}
        >
          {body}
        </button>
      ) : (
        <div className={`${className} ${several ? 'storage-switch' : ''}`} data-testid={testId}>
          {body}
        </div>
      )}
      {pickable && picker.view}
    </div>
  );
}

/** Name of the storage beside a screen title. It picks another one where `onPick` is given. */
export function StorageTitle({
  storages,
  storage,
  onPick,
}: {
  storages: StorageDto[];
  storage: StorageDto | null;
  onPick?: (id: string) => void;
}) {
  const titleRef = useRef<HTMLDivElement>(null);
  const picker = usePicker(titleRef, {
    storages,
    selectedId: storage?.id ?? '',
    onPick: (id) => onPick?.(id),
  });
  if (storage === null || storages.length < 2) return null;
  const name = <span className="storage-name-text">{storage.name}</span>;
  return (
    <div className="storage-title" ref={titleRef} data-testid="storage-title">
      {onPick ? (
        <button
          type="button"
          className="storage-mini"
          data-testid="storage-title-btn"
          aria-label={pickerLabel(storage.name)}
          aria-haspopup="listbox"
          aria-expanded={picker.open}
          onClick={picker.toggle}
        >
          {name}
          <Chevron />
        </button>
      ) : (
        <span className="storage-mini">{name}</span>
      )}
      {onPick && picker.view}
    </div>
  );
}
