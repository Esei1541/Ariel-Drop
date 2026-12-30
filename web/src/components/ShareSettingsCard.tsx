import { useEffect, useRef, useState, type FormEvent } from 'react';
import {
  ApiClientError,
  checkShareAddress,
  fetchShareAddress,
  updateShareAddress,
} from '../api/client';
import type { ShareAddressDto } from '../types/api';
import { checkShareAddressInput, type ShareAddressPhase } from '../utils/shares';
import type { PanelCommonProps } from './panelTypes';
import { CopyButton } from './ShareParts';

export interface ShareSettingsCardProps extends Pick<PanelCommonProps, 'onAnnounceStatus'> {
  /** The screen was opened to enter a domain. */
  focusShareAddress?: boolean;
  /** False while another tab of settings is open. */
  active?: boolean;
}

type AddressTab = ShareAddressDto['mode'];

const FAILURE_REASONS = {
  private: '외부에서 접속할 수 없는 주소예요',
  other: '이 서버로 연결되지 않는 주소예요',
};

function StatusPill({ dot, label }: { dot: string; label: string }) {
  return (
    <span className="status-pill">
      <span className={`status-dot ${dot}`} />
      <span className="status-pill-text">{label}</span>
    </span>
  );
}

/** Settings card with the address of the links: the one of the server, or a domain of the user. */
export function ShareSettingsCard({
  focusShareAddress = false,
  active = true,
  onAnnounceStatus,
}: ShareSettingsCardProps) {
  const [address, setAddress] = useState<ShareAddressDto | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [tab, setTab] = useState<AddressTab>('default');
  /** The domain being typed, null while the field shows the saved one. */
  const [input, setInput] = useState<string | null>(null);
  const [phase, setPhase] = useState<ShareAddressPhase>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  /** The check that may still save its domain. Typing or leaving gives it up. */
  const checkRef = useRef<AbortController | null>(null);
  const wantsFocusRef = useRef(focusShareAddress);
  const openedForFocusRef = useRef(focusShareAddress);
  const mountedRef = useRef(true);
  const loadSeqRef = useRef(0);
  const wasActiveRef = useRef(active);

  const giveUpCheck = () => {
    checkRef.current?.abort();
    checkRef.current = null;
  };

  const loadAddress = () => {
    const seq = ++loadSeqRef.current;
    setLoadFailed(false);
    fetchShareAddress().then(
      (loaded) => {
        if (!mountedRef.current || seq !== loadSeqRef.current) return;
        setAddress(loaded);
        setTab(wantsFocusRef.current ? 'custom' : loaded.mode);
      },
      () => {
        if (!mountedRef.current || seq !== loadSeqRef.current) return;
        setLoadFailed(true);
      },
    );
  };

  useEffect(() => {
    mountedRef.current = true;
    loadAddress();
    return () => {
      mountedRef.current = false;
      loadSeqRef.current += 1;
      giveUpCheck();
    };
  }, []);

  // Leaving the server tab gives up a running check; returning retries after an earlier load failure.
  useEffect(() => {
    const opened = active && !wasActiveRef.current;
    wasActiveRef.current = active;
    if (!active) {
      wantsFocusRef.current = false;
      if (checkRef.current) {
        giveUpCheck();
        setPhase(null);
      }
      return;
    }
    if (opened && openedForFocusRef.current && !saving && address !== null) {
      openedForFocusRef.current = false;
      setTab(address.mode);
      setInput(null);
      setPhase(null);
      setError(null);
    }
    if (opened && address === null && loadFailed) loadAddress();
  }, [active, address, loadFailed, saving]);

  const failure = phase === 'checking' ? null : phase;
  // The part below the field may open under the end of the screen.
  useEffect(() => {
    if (active && failure !== null) cardRef.current?.scrollIntoView?.({ block: 'nearest' });
  }, [active, failure]);

  useEffect(() => {
    if (!active || address === null || tab !== 'custom' || !wantsFocusRef.current) return;
    wantsFocusRef.current = false;
    cardRef.current?.scrollIntoView?.({ block: 'nearest' });
    inputRef.current?.focus({ preventScroll: true });
  }, [active, address, tab]);

  if (address === null) {
    return (
      <div className="inner-card share-set" data-testid="share-settings-card" ref={cardRef}>
        <div className="section-kicker">SHARE LINK</div>
        <div className="share-set-head">
          <span className="share-set-title">외부 공유 주소</span>
        </div>
        {loadFailed && (
          <div role="alert" className="notice-banner rose">
            외부 공유 주소를 불러오지 못했습니다
          </div>
        )}
      </div>
    );
  }

  const text = input ?? address.customUrl ?? '';
  const check = checkShareAddressInput(text, phase, address);
  const checking = phase === 'checking';

  /** Shows the address that is in use now. */
  const settle = (next: ShareAddressDto) => {
    openedForFocusRef.current = false;
    setAddress(next);
    setTab(next.mode);
    setInput(null);
    setPhase(null);
    onAnnounceStatus?.(
      next.mode === 'custom'
        ? '바꿔 뒀어요. 이제 링크는 이 주소로 나가요.'
        : next.defaultUrl !== null
          ? '기본 주소로 돌려놨어요. 링크도 그 주소로 나가요.'
          : '기본 주소는 아직 몰라요. 정해질 때까지 공유는 못 해요.',
      'smile',
    );
  };
  const showError = (err: unknown) =>
    setError(
      err instanceof ApiClientError ? err.message : '외부 공유 주소를 저장하지 못했습니다.',
    );

  /** Saves a change that needs no check. */
  const save = async (change: Parameters<typeof updateShareAddress>[0]) => {
    setSaving(true);
    setError(null);
    try {
      settle(await updateShareAddress(change));
    } catch (err) {
      if (change.mode === 'default') setTab(address.mode);
      showError(err);
    }
    setSaving(false);
  };

  const pickTab = (next: AddressTab) => {
    if (next === tab || saving) return;
    giveUpCheck();
    setTab(next);
    setInput(null);
    setPhase(null);
    setError(null);
    // The default address is used right away, a domain only once it is saved.
    if (next === 'default' && address.mode === 'custom') void save({ mode: 'default' });
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!check.ok || checking || saving) return;
    if (check.empty) {
      await save({ mode: 'default', forgetCustom: true });
      return;
    }
    const base = check.base!;
    const controller = new AbortController();
    const givenUp = () => controller.signal.aborted;
    checkRef.current = controller;
    setInput(base);
    setPhase('checking');
    setError(null);
    try {
      const { url, checkId } = await checkShareAddress(base, controller.signal);
      if (givenUp()) return;
      // On its way to the server, so another address has to wait.
      setSaving(true);
      const next = await updateShareAddress({ mode: 'custom', url, checkId }).finally(() =>
        setSaving(false),
      );
      if (givenUp()) {
        // Saved a moment before the field was edited, whose text stays.
        setAddress(next);
        return;
      }
      settle(next);
    } catch (err) {
      if (givenUp()) return;
      const { reason, address: current } = ((err instanceof ApiClientError && err.details) ||
        {}) as { reason?: string; address?: ShareAddressDto };
      if (reason === 'private' || reason === 'other') {
        if (current) setAddress(current);
        setPhase(reason);
      } else {
        setPhase(null);
        showError(err);
      }
    }
  };

  const status = () => {
    if (tab === 'default') {
      return address.defaultUrl !== null && <StatusPill dot="" label="연결됨" />;
    }
    if (check.invalid) return <span className="share-hint over">https 주소를 입력해 주세요</span>;
    if (checking) return <StatusPill dot="gold" label="확인 중" />;
    if (failure !== null) return <StatusPill dot="rose" label="연결 불가" />;
    if (!check.saved) return null;
    return address.verified ? (
      <StatusPill dot="" label="연결됨" />
    ) : (
      <StatusPill dot="grey" label="확인 불가" />
    );
  };

  const tabButton = (id: AddressTab, label: string) => (
    <button
      type="button"
      className={`filter-tab ${tab === id ? 'active' : ''}`}
      aria-pressed={tab === id}
      data-testid={`share-address-${id}`}
      onClick={() => pickTab(id)}
    >
      {label}
    </button>
  );

  return (
    <div className="inner-card share-set" data-testid="share-settings-card" ref={cardRef}>
      <div className="section-kicker">SHARE LINK</div>
      <div className="share-set-head">
        <span className="share-set-title">외부 공유 주소</span>
        <span role="status" data-testid="share-address-status">
          {status()}
        </span>
      </div>
      <div className="share-tabs">
        {tabButton('default', '기본 주소')}
        {tabButton('custom', '내 도메인')}
      </div>
      {tab === 'default' ? (
        <div
          className={`share-default-url ${address.defaultUrl === null ? 'none' : ''}`}
          data-testid="share-default-url"
        >
          <span>{address.defaultUrl ?? '승인된 앱이 외부에서 접속하면 정해져요'}</span>
        </div>
      ) : (
        <>
          <form className="share-base-row" onSubmit={(event) => void submit(event)}>
            <input
              ref={inputRef}
              className={`ariel-input ${check.invalid ? 'over' : ''}`}
              type="text"
              inputMode="url"
              autoComplete="off"
              autoCapitalize="off"
              spellCheck={false}
              aria-label="내 도메인"
              aria-invalid={check.invalid}
              placeholder="https://files.example.com/share"
              data-testid="share-address-input"
              value={text}
              onChange={(event) => {
                giveUpCheck();
                setInput(event.target.value);
                setPhase(null);
                setError(null);
              }}
            />
            <button
              type="submit"
              className="ariel-btn royal"
              data-testid="share-address-save"
              disabled={!check.ok || checking || saving}
            >
              {checking ? '확인 중' : check.recheck ? '다시 확인' : '저장'}
            </button>
          </form>
          {failure !== null && (
            <div className="share-addr-fail" data-testid="share-address-failure">
              <div className="reason">{FAILURE_REASONS[failure]}</div>
              <div className="guide">도메인을 서버의 이 주소로 연결해 주세요</div>
              <div className="share-link-row">
                <span className="url">{address.connectTarget}</span>
                <CopyButton
                  text={address.connectTarget}
                  label="주소 복사"
                  testId="share-target-copy"
                />
              </div>
              {!check.saved && (
                <button
                  type="button"
                  className="ariel-btn pearl"
                  data-testid="share-address-keep"
                  disabled={saving}
                  onClick={() => void save({ mode: 'custom', url: check.base! })}
                >
                  그대로 저장
                </button>
              )}
            </div>
          )}
        </>
      )}
      {error !== null && (
        <div role="alert" className="notice-banner rose" data-testid="share-address-error">
          {error}
        </div>
      )}
    </div>
  );
}
