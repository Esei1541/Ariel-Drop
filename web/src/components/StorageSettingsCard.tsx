import { useEffect, useRef, useState } from 'react';
import { ApiClientError, createStorage, deleteStorage, updateStorage } from '../api/client';
import type { EvictionSummary, StorageDto, StorageListResponse } from '../types/api';
import { formatCapacity } from '../utils/format';
import {
  BYTES_PER_GB,
  NEW_STORAGE_GB,
  serverUsage,
  STORAGE_NAME_MAX_LENGTH,
} from '../utils/storages';
import { AlertDialog, describeBundles } from './AlertDialog';
import { Icon } from './Icon';
import { StorageGauge, storageUsage } from './StoragePicker';

export interface StorageSettingsCardProps {
  /** Null until the first answer of the server. */
  storages: StorageListResponse | null;
  /** The last request for the storages failed. */
  failed: boolean;
  /** A storage was added, changed or deleted. */
  onChanged: () => Promise<void>;
}

const toGb = (bytes: number) => Math.floor(bytes / BYTES_PER_GB);
const errorMessage = (err: unknown) =>
  err instanceof ApiClientError ? err.message : '스토리지 설정을 저장하지 못했습니다.';

/** Fields to change a storage, or to add one. */
function StorageForm({
  storage,
  limitGb,
  onSaved,
  onCancel,
}: {
  storage: StorageDto | null;
  limitGb: number;
  onSaved: () => Promise<void>;
  onCancel: () => void;
}) {
  const initialGb = storage
    ? String(Math.round((storage.maxBytes / BYTES_PER_GB) * 10) / 10)
    : String(Math.min(NEW_STORAGE_GB, limitGb));
  const [name, setName] = useState(storage?.name ?? '');
  const [gb, setGb] = useState(initialGb);
  const [eviction, setEviction] = useState<EvictionSummary | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const formRef = useRef<HTMLDivElement>(null);
  const nameRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    formRef.current?.scrollIntoView?.({ block: 'nearest' });
    nameRef.current?.focus({ preventScroll: true });
  }, []);

  const value = Number(gb);
  // A capacity set by the server configuration may not be whole GB. It stays until it is changed.
  const resized = storage === null || gb !== initialGb;
  const bookmarkedBytes = storage?.bookmarkedBytes ?? 0;
  const over = resized && value > limitGb;
  const belowBookmarks = resized && value > 0 && value * BYTES_PER_GB < bookmarkedBytes;
  const valid = name.trim() !== '' && (!resized || value > 0) && !over && !belowBookmarks;

  const save = async (confirmEviction: boolean) => {
    setSaving(true);
    setError(null);
    try {
      const maxBytes = value * BYTES_PER_GB;
      if (storage === null) await createStorage({ name: name.trim(), maxBytes });
      else {
        await updateStorage(storage.id, {
          name: name.trim(),
          ...(resized ? { maxBytes } : {}),
          ...(confirmEviction ? { confirmEviction } : {}),
        });
      }
      await onSaved();
    } catch (err) {
      setSaving(false);
      if (err instanceof ApiClientError && err.code === 'EVICTION_CONFIRMATION_REQUIRED') {
        const { bundleCount, totalBytes } = err.details ?? {};
        setEviction({ bundleCount: Number(bundleCount), totalBytes: Number(totalBytes) });
        return;
      }
      setEviction(null);
      setError(errorMessage(err));
    }
  };

  return (
    <div className="storage-form" data-testid="storage-form" ref={formRef}>
      <div className="storage-form-fields">
        <div>
          <label className="field-label" htmlFor="storage-name-input">
            별명
          </label>
          <input
            ref={nameRef}
            id="storage-name-input"
            className="ariel-input"
            type="text"
            autoComplete="off"
            maxLength={STORAGE_NAME_MAX_LENGTH}
            value={name}
            disabled={saving}
            data-testid="storage-name-input"
            onChange={(event) => setName(event.target.value)}
          />
          <div className="field-counter">
            {name.length} / {STORAGE_NAME_MAX_LENGTH}
          </div>
        </div>
        <div>
          <label className="field-label" htmlFor="storage-gb-input">
            용량
          </label>
          <div className="storage-gb">
            <input
              id="storage-gb-input"
              className={`ariel-input ${over ? 'over' : ''}`}
              type="text"
              inputMode="numeric"
              autoComplete="off"
              maxLength={5}
              value={gb}
              disabled={saving}
              aria-invalid={over}
              data-testid="storage-gb-input"
              onChange={(event) => setGb(event.target.value.replace(/\..*|\D/g, ''))}
            />
            <span>GB</span>
          </div>
          <div className={`field-counter ${over ? 'over' : ''}`} data-testid="storage-gb-max">
            최대 {limitGb} GB
          </div>
        </div>
      </div>
      {belowBookmarks && (
        <div role="alert" className="notice-banner rose" data-testid="storage-bookmark-notice">
          <span>북마크된 묶음보다 작게 줄일 수 없습니다</span>
          <span className="sub">북마크 {formatCapacity(bookmarkedBytes)}</span>
        </div>
      )}
      {error !== null && (
        <div role="alert" className="notice-banner rose" data-testid="storage-form-error">
          {error}
        </div>
      )}
      <div className="storage-form-btns">
        <button type="button" className="ariel-btn pearl" disabled={saving} onClick={onCancel}>
          취소
        </button>
        <button
          type="button"
          className="ariel-btn royal"
          data-testid="storage-save-btn"
          disabled={!valid || saving}
          onClick={() => void save(false)}
        >
          {storage ? '저장' : '추가'}
        </button>
      </div>
      {eviction !== null && storage !== null && (
        <AlertDialog
          title={`'${storage.name}' 용량을 ${value} GB로 줄일까요?`}
          text={`오래된 묶음 ${describeBundles(eviction)}가 바로 삭제됩니다.`}
          confirmLabel="삭제하고 저장"
          busy={saving}
          onConfirm={() => void save(true)}
          onCancel={() => setEviction(null)}
        />
      )}
    </div>
  );
}

/** Settings card with the disk of the server and the storages on it. */
export function StorageSettingsCard({ storages, failed, onChanged }: StorageSettingsCardProps) {
  /** Storage whose fields are open, `new` for one to add. */
  const [formId, setFormId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const closeForm = () => setFormId(null);
  const openForm = (id: string) => {
    setError(null);
    setFormId(id);
  };
  const saved = async () => {
    await onChanged();
    closeForm();
  };

  const items = storages?.items ?? [];
  const deleting = items.find(({ id }) => id === deletingId);

  const confirmDelete = async () => {
    if (!deleting) return;
    setBusy(true);
    try {
      await deleteStorage(deleting.id);
    } catch (err) {
      setError(errorMessage(err));
    }
    await onChanged();
    setBusy(false);
    setDeletingId(null);
  };

  const content = () => {
    if (storages === null) {
      return (
        failed && (
          <div role="alert" className="notice-banner rose storage-set-notice">
            스토리지 정보를 불러오지 못했습니다
          </div>
        )
      );
    }
    const { server } = storages;
    const { usedPercent, assignedPercent } = serverUsage(server, items);
    const assignableGb = toGb(server.assignableBytes);
    return (
      <>
        <div className="storage-server" data-testid="storage-server">
          <div className="storage-row">
            <span>서버 용량</span>
            <span>
              <strong>{formatCapacity(server.freeBytes)}</strong> 남음
            </span>
          </div>
          <div
            className="gauge-track"
            role="progressbar"
            aria-label="서버 용량 사용량"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(usedPercent)}
          >
            <div className="storage-reserved" style={{ width: `${assignedPercent}%` }} />
            <div className="gauge-fill" style={{ width: `${usedPercent}%` }} />
          </div>
          <div className="storage-row after">
            <span>배정 가능</span>
            <span>
              <strong>{formatCapacity(server.assignableBytes)}</strong>
            </span>
          </div>
        </div>
        <div className="storage-list">
          {items.map((storage) =>
            formId === storage.id ? (
              <StorageForm
                key={storage.id}
                storage={storage}
                limitGb={toGb(storage.limitBytes)}
                onSaved={saved}
                onCancel={closeForm}
              />
            ) : (
              <div
                key={storage.id}
                className="storage-item"
                data-testid={`storage-item-${storage.id}`}
              >
                <div className="storage-option-main">
                  <div className="storage-row">
                    <span className="storage-name">
                      <span className="storage-name-text">{storage.name}</span>
                    </span>
                    <span className="storage-value">{storageUsage(storage)}</span>
                  </div>
                  <StorageGauge storage={storage} />
                </div>
                <div className="storage-item-actions">
                  <button
                    type="button"
                    className="icon-btn-frameless"
                    aria-label={`${storage.name} 수정`}
                    title="수정"
                    data-testid={`storage-edit-${storage.id}`}
                    onClick={() => openForm(storage.id)}
                  >
                    <Icon name="pencil" size={16} />
                  </button>
                  {items.length > 1 && (
                    <button
                      type="button"
                      className="icon-btn-frameless remove"
                      aria-label={`${storage.name} 삭제`}
                      title="삭제"
                      data-testid={`storage-delete-${storage.id}`}
                      onClick={() => {
                        closeForm();
                        setError(null);
                        setDeletingId(storage.id);
                      }}
                    >
                      <Icon name="trash" size={16} />
                    </button>
                  )}
                </div>
              </div>
            ),
          )}
          {formId === 'new' && (
            <StorageForm
              storage={null}
              limitGb={assignableGb}
              onSaved={saved}
              onCancel={closeForm}
            />
          )}
        </div>
        {error !== null && (
          <div role="alert" className="notice-banner rose storage-set-notice">
            {error}
          </div>
        )}
        {formId !== 'new' && (
          <button
            type="button"
            className="ariel-btn pearl storage-add"
            data-testid="storage-add-btn"
            disabled={assignableGb <= 0}
            onClick={() => openForm('new')}
          >
            <Icon name="plus" size={15} strokeWidth={2.2} />
            <span>스토리지 추가</span>
          </button>
        )}
      </>
    );
  };

  return (
    <div className="inner-card storage-set" data-testid="storage-settings-card">
      <div className="section-kicker">STORAGE</div>
      <div className="storage-set-title">스토리지 설정</div>
      {content()}
      {deleting && (
        <AlertDialog
          title={`'${deleting.name}' 스토리지를 삭제할까요?`}
          text={
            deleting.bundleCount > 0
              ? `저장된 묶음 ${describeBundles({
                  bundleCount: deleting.bundleCount,
                  totalBytes: deleting.usedBytes,
                })}도 함께 삭제됩니다.`
              : undefined
          }
          note={
            deleting.bookmarkedBundleCount > 0
              ? `북마크 ${deleting.bookmarkedBundleCount}개 포함`
              : undefined
          }
          confirmLabel="삭제 확인"
          busy={busy}
          onConfirm={() => void confirmDelete()}
          onCancel={() => setDeletingId(null)}
        />
      )}
    </div>
  );
}
