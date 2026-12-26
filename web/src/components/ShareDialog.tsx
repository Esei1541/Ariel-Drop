import { useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { ApiClientError, createShare, updateShare } from '../api/client';
import { modalHost, useModal } from '../hooks/useModal';
import { useIsMobileViewport } from '../hooks/useIsMobileViewport';
import type { BundleDto, ShareDto } from '../types/api';
import { formatBytes } from '../utils/format';
import {
  checkShareForm,
  newShareForm,
  SHARE_COUNTS,
  SHARE_EXPIRIES,
  shareChanges,
  shareCountLabel,
  shareHeading,
  shareInput,
  type ShareForm,
} from '../utils/shares';
import { Icon } from './Icon';
import { CopyButton, ShareFacts } from './ShareParts';

const digitsOf = (text: string) => text.replace(/\D/g, '');

/** A sheet from the bottom on mobile, a window in the middle on PC. */
function ShareLayer({ onClose, children }: { onClose: () => void; children: ReactNode }) {
  const isMobile = useIsMobileViewport();
  const panelRef = useRef<HTMLDivElement>(null);
  useModal(panelRef, onClose);
  return createPortal(
    <div
      className={isMobile ? 'sheet-backdrop' : 'alert-backdrop'}
      data-testid="share-backdrop"
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        ref={panelRef}
        className={`${isMobile ? 'sheet-panel' : 'share-panel'} share-dialog`}
        role="dialog"
        aria-modal="true"
        aria-labelledby="share-dialog-title"
        tabIndex={-1}
        data-testid="share-dialog"
      >
        {isMobile && <div className="sheet-handle" />}
        {children}
      </div>
    </div>,
    modalHost(),
  );
}

function ShareTarget({ name, fileCount, totalSize }: { name: string; fileCount: number; totalSize: number }) {
  return (
    <div className="share-target">
      <span className="name">{name}</span>
      <span className="meta">
        {fileCount}개, {formatBytes(totalSize)}
      </span>
    </div>
  );
}

function Tab({
  active,
  label,
  testId,
  onPick,
}: {
  active: boolean;
  label: string;
  testId: string;
  onPick: () => void;
}) {
  return (
    <button
      type="button"
      className={`filter-tab ${active ? 'active' : ''}`}
      aria-pressed={active}
      data-testid={testId}
      onClick={onPick}
    >
      {label}
    </button>
  );
}

/** Fields of a link, for a new one or for an existing `share`. */
function ShareFormBody({
  name,
  fileCount,
  totalSize,
  share,
  clockOffset = 0,
  busy,
  error,
  onSubmit,
  onCancel,
}: {
  name: string;
  fileCount: number;
  totalSize: number;
  share?: ShareDto;
  /** How far the clock of the server is ahead. */
  clockOffset?: number;
  busy: boolean;
  error: string | null;
  onSubmit: (form: ShareForm, check: ReturnType<typeof checkShareForm>) => void;
  onCancel: () => void;
}) {
  const [form, setForm] = useState(() => newShareForm(share));
  const check = checkShareForm(form, share, Date.now() + clockOffset);
  const change = (changes: Partial<ShareForm>) => setForm((prev) => ({ ...prev, ...changes }));

  const expiryRef = useRef<HTMLInputElement>(null);
  const countRef = useRef<HTMLInputElement>(null);
  const passRef = useRef<HTMLInputElement>(null);
  /** Field that a click is about to open. */
  const openedRef = useRef<typeof expiryRef | null>(null);
  useEffect(() => {
    openedRef.current?.current?.focus({ preventScroll: true });
    openedRef.current = null;
  });

  return (
    <>
      <div className="share-title" id="share-dialog-title">
        {share ? '공유 수정' : '외부 공유'}
      </div>
      <ShareTarget {...{ name, fileCount, totalSize }} />

      <div className="share-field">
        <div className="share-field-head">
          <span className="field-label">만료 시간</span>
          <span
            className={`share-hint ${check.expiryOver ? 'over' : ''}`}
            data-testid="share-expiry-hint"
          >
            {check.expiryHint}
          </span>
        </div>
        <div className="share-tabs">
          {share && (
            <Tab
              active={form.expiry === 'keep'}
              label="그대로"
              testId="share-expiry-keep"
              onPick={() => change({ expiry: 'keep' })}
            />
          )}
          {SHARE_EXPIRIES.map(({ id, label }) => (
            <Tab
              key={id}
              active={form.expiry === id}
              label={label}
              testId={`share-expiry-${id}`}
              onPick={() => change({ expiry: id })}
            />
          ))}
          <Tab
            active={form.expiry === 'custom'}
            label="직접 입력"
            testId="share-expiry-custom"
            onPick={() => {
              openedRef.current = expiryRef;
              change({ expiry: 'custom' });
            }}
          />
        </div>
        {form.expiry === 'custom' && (
          <div className="share-custom">
            <div className="share-num">
              <input
                ref={expiryRef}
                className={`ariel-input ${check.expiryOver ? 'over' : ''}`}
                type="text"
                inputMode="numeric"
                maxLength={3}
                autoComplete="off"
                aria-label="만료 시간"
                aria-invalid={check.expiryOver}
                data-testid="share-expiry-input"
                value={form.expiryNum}
                onChange={(event) => change({ expiryNum: digitsOf(event.target.value) })}
              />
            </div>
            <div className="share-tabs share-unit">
              <Tab
                active={form.expiryUnit === 'h'}
                label="시간"
                testId="share-unit-h"
                onPick={() => change({ expiryUnit: 'h' })}
              />
              <Tab
                active={form.expiryUnit === 'd'}
                label="일"
                testId="share-unit-d"
                onPick={() => change({ expiryUnit: 'd' })}
              />
            </div>
          </div>
        )}
      </div>

      <div className="share-field">
        <div className="share-field-head">
          <span className="field-label">최대 다운로드 횟수</span>
          <span
            className={`share-hint ${check.countOver ? 'over' : ''}`}
            data-testid="share-count-hint"
          >
            {check.countHint}
          </span>
        </div>
        <div className="share-tabs">
          {SHARE_COUNTS.map((count) => (
            <Tab
              key={count}
              active={form.count === count}
              label={shareCountLabel(count)}
              testId={`share-count-${count === Infinity ? 'unlimited' : count}`}
              onPick={() => change({ count })}
            />
          ))}
          <Tab
            active={form.count === 'custom'}
            label="직접 입력"
            testId="share-count-custom"
            onPick={() => {
              openedRef.current = countRef;
              change({ count: 'custom' });
            }}
          />
        </div>
        {form.count === 'custom' && (
          <div className="share-custom">
            <div className="share-num">
              <input
                ref={countRef}
                className={`ariel-input ${check.countOver ? 'over' : ''}`}
                type="text"
                inputMode="numeric"
                maxLength={3}
                autoComplete="off"
                aria-label="최대 다운로드 횟수"
                aria-invalid={check.countOver}
                data-testid="share-count-input"
                value={form.countNum}
                onChange={(event) => change({ countNum: digitsOf(event.target.value) })}
              />
              <span>회</span>
            </div>
          </div>
        )}
        {share && (
          <div className="share-used" data-testid="share-used">
            <span>
              받은 횟수<strong>{check.used}회</strong>
            </span>
            {share.usedDownloads > 0 && (
              <button
                type="button"
                className="ariel-btn pearl"
                data-testid="share-reset-btn"
                onClick={() => change({ reset: !form.reset })}
              >
                {!form.reset && <Icon name="rotateCcw" size={13} strokeWidth={2.2} />}
                <span>{form.reset ? '되돌리기' : '초기화'}</span>
              </button>
            )}
          </div>
        )}
      </div>

      <div className="share-field">
        <div className={`share-field-head ${form.passOn ? '' : 'alone'}`}>
          <span className="field-label">비밀번호</span>
          <button
            type="button"
            role="switch"
            className={`toggle-switch ${form.passOn ? 'on' : ''}`}
            aria-label="비밀번호"
            aria-checked={form.passOn}
            data-testid="share-pass-toggle"
            onClick={() => {
              openedRef.current = passRef;
              change({ passOn: !form.passOn });
            }}
          />
        </div>
        {form.passOn && (
          <input
            ref={passRef}
            className="ariel-input"
            type="text"
            maxLength={32}
            autoComplete="off"
            aria-label="비밀번호"
            placeholder={share?.hasPassword ? '바꿀 때만 입력' : '비밀번호 입력'}
            data-testid="share-pass-input"
            value={form.pass}
            onChange={(event) => change({ pass: event.target.value })}
          />
        )}
      </div>

      {error !== null && (
        <div role="alert" className="notice-banner rose" data-testid="share-error">
          {error}
        </div>
      )}
      <div className="share-btns">
        <button type="button" className="ariel-btn pearl" disabled={busy} onClick={onCancel}>
          취소
        </button>
        <button
          type="button"
          className="ariel-btn royal"
          data-testid="share-submit-btn"
          disabled={!check.ok || busy}
          onClick={() => onSubmit(form, check)}
        >
          {share ? '저장' : '링크 만들기'}
        </button>
      </div>
    </>
  );
}

/** State of the one request that a dialog sends. */
function useSubmit(fallbackMessage: string) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  /** `onError` may take care of an error itself and return true. */
  const run = async (action: () => Promise<void>, onError?: (err: ApiClientError) => boolean) => {
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (err) {
      const known = err instanceof ApiClientError ? err : null;
      if (mountedRef.current && !(known && onError?.(known))) {
        setError(known?.message ?? fallbackMessage);
      }
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  };
  return { busy, error, run };
}

/** Makes a link to a bundle and then shows it. */
export function CreateShareDialog({
  bundle,
  onAddressMissing,
  onClose,
}: {
  bundle: BundleDto;
  /** The server does not know the address of its links any more. */
  onAddressMissing: () => void;
  onClose: () => void;
}) {
  const [made, setMade] = useState<ShareDto | null>(null);
  const { busy, error, run } = useSubmit('링크를 만들지 못했습니다.');
  const close = () => {
    if (!busy) onClose();
  };
  const name = shareHeading({ title: bundle.title, bundleCreatedAt: bundle.createdAt });

  return (
    <ShareLayer onClose={close}>
      {made === null ? (
        <ShareFormBody
          name={name}
          fileCount={bundle.fileCount}
          totalSize={bundle.totalSize}
          busy={busy}
          error={error}
          onCancel={close}
          onSubmit={(form, check) =>
            void run(
              async () => setMade(await createShare(bundle.id, shareInput(form, check))),
              ({ code }) => {
                if (code !== 'SHARE_ADDRESS_MISSING') return false;
                onAddressMissing();
                return true;
              },
            )
          }
        />
      ) : (
        <>
          <div className="share-done-icon">
            <Icon name="link" size={24} />
          </div>
          <div className="share-title" id="share-dialog-title">
            링크를 만들었어요
          </div>
          <ShareTarget
            name={shareHeading(made)}
            fileCount={made.fileCount}
            totalSize={made.totalSize}
          />
          <div className="share-url" data-testid="share-url">
            {made.url}
          </div>
          <ShareFacts share={made} />
          <div className="share-btns">
            <button
              type="button"
              className="ariel-btn pearl"
              data-testid="share-close-btn"
              onClick={close}
            >
              닫기
            </button>
            <CopyButton text={made.url} label="링크 복사" withLabel testId="share-copy-btn" />
          </div>
        </>
      )}
    </ShareLayer>
  );
}

/** Changes a link, whose address stays the same. */
export function EditShareDialog({
  share,
  clockOffset,
  onSaved,
  onClose,
}: {
  share: ShareDto;
  clockOffset: number;
  onSaved: (share: ShareDto) => void;
  onClose: () => void;
}) {
  const { busy, error, run } = useSubmit('링크를 저장하지 못했습니다.');
  const close = () => {
    if (!busy) onClose();
  };
  return (
    <ShareLayer onClose={close}>
      <ShareFormBody
        name={shareHeading(share)}
        fileCount={share.fileCount}
        totalSize={share.totalSize}
        share={share}
        clockOffset={clockOffset}
        busy={busy}
        error={error}
        onCancel={close}
        onSubmit={(form, check) =>
          void run(async () => onSaved(await updateShare(share.id, shareChanges(form, share, check))))
        }
      />
    </ShareLayer>
  );
}
