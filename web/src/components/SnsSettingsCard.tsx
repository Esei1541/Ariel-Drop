import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import {
  ApiClientError,
  deleteSnsSession,
  getSnsSessions,
  saveSnsSession,
  type SnsSessionInput,
} from '../api/client';
import { desktop, desktopErrorMessage, isDesktop } from '../desktop/bridge';
import type { SnsSessionProvider, SnsSessionsDto } from '../types/api';
import { snsErrorMessage } from '../utils/snsErrors';
import { SNS_PROVIDER_NAMES } from '../utils/snsUrl';
import type { PanelCommonProps } from './panelTypes';

const X_LOGO =
  'M18.901 1.153h3.68l-8.04 9.19L24 22.846h-7.406l-5.8-7.584-6.638 7.584H.474l8.6-9.83L0 1.154h7.594l5.243 6.932ZM17.61 20.644h2.039L6.486 3.24H4.298Z';
const PIXIV_LOGO =
  'M4.935 0A4.924 4.924 0 0 0 0 4.935v14.13A4.924 4.924 0 0 0 4.935 24h14.13A4.924 4.924 0 0 0 24 19.065V4.935A4.924 4.924 0 0 0 19.065 0zm7.81 4.547c2.181 0 4.058.676 5.399 1.847a6.118 6.118 0 0 1 2.116 4.66c.005 1.854-.88 3.476-2.257 4.563-1.375 1.092-3.225 1.697-5.258 1.697-2.314 0-4.46-.842-4.46-.842v2.718c.397.116 1.048.365.635.779H5.79c-.41-.41.19-.65.644-.779V7.666c-1.053.81-1.593 1.51-1.868 2.031.32 1.02-.284.969-.284.969l-1.09-1.73s3.868-4.39 9.553-4.39zm-.19.971c-1.423-.003-3.184.473-4.27 1.244v8.646c.988.487 2.484.832 4.26.832h.01c1.596 0 2.98-.593 3.93-1.533.952-.948 1.486-2.183 1.492-3.683-.005-1.54-.504-2.864-1.42-3.86-.918-.992-2.274-1.645-4.002-1.646Z';

interface ProviderInfo {
  id: SnsSessionProvider;
  title: string;
  logo: string;
  /** Cookies that make up a login. */
  cookies: string[];
  toInput: (values: string[]) => SnsSessionInput;
}

const PROVIDERS: ProviderInfo[] = [
  {
    id: 'x',
    title: 'X (Twitter)',
    logo: X_LOGO,
    cookies: ['auth_token', 'ct0'],
    toInput: ([authToken = '', ct0 = '']) => ({ authToken, ct0 }),
  },
  {
    id: 'pixiv',
    title: 'Pixiv',
    logo: PIXIV_LOGO,
    cookies: ['PHPSESSID'],
    toInput: ([phpSessId = '']) => ({ phpSessId }),
  },
];

/**
 * Takes the cookies of a login. They stay in the fields and are never kept in the state of the page.
 */
function ManualForm({
  provider,
  saving,
  onSave,
  onCancel,
}: {
  provider: ProviderInfo;
  saving: boolean;
  onSave: (input: SnsSessionInput) => void;
  onCancel: () => void;
}) {
  const formRef = useRef<HTMLFormElement>(null);
  const [complete, setComplete] = useState(false);

  // Newer browsers answer with a promise, which must not become the cleanup of the effect.
  useEffect(() => {
    void formRef.current?.scrollIntoView?.({ block: 'nearest' });
  }, []);

  const values = () => {
    const data = new FormData(formRef.current!);
    return provider.cookies.map((name) => String(data.get(name) ?? '').trim());
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!saving && values().every(Boolean)) onSave(provider.toInput(values()));
  };

  return (
    <form
      ref={formRef}
      className="sns-manual"
      id={`sns-manual-${provider.id}`}
      data-testid={`sns-manual-${provider.id}`}
      onSubmit={submit}
    >
      <div className="sns-fields">
        {provider.cookies.map((name) => (
          <div key={name}>
            <label className="field-label" htmlFor={`sns-${provider.id}-${name}`}>
              {name}
            </label>
            <input
              id={`sns-${provider.id}-${name}`}
              name={name}
              className="ariel-input"
              type="password"
              autoComplete="off"
              autoCapitalize="off"
              spellCheck={false}
              placeholder="값 붙여넣기"
              onInput={() => setComplete(values().every(Boolean))}
            />
          </div>
        ))}
      </div>
      <div className="sns-manual-btns">
        <button type="button" className="ariel-btn pearl small" disabled={saving} onClick={onCancel}>
          취소
        </button>
        <button
          type="submit"
          className="ariel-btn royal small"
          data-testid={`sns-save-${provider.id}`}
          disabled={!complete || saving}
        >
          저장
        </button>
      </div>
    </form>
  );
}

/**
 * Settings card with the logins that the server uses to read posts. The desktop app opens the login
 * page of the service, and a browser takes the cookies by hand.
 */
export function SnsSettingsCard({
  onAnnounceStatus,
  active = true,
}: Pick<PanelCommonProps, 'onAnnounceStatus'> & { active?: boolean }) {
  const [sessions, setSessions] = useState<SnsSessionsDto | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [openForm, setOpenForm] = useState<SnsSessionProvider | null>(null);
  const [saving, setSaving] = useState(false);
  const mountedRef = useRef(true);
  const loadSeqRef = useRef(0);
  const wasActiveRef = useRef(active);

  const loadSessions = () => {
    const seq = ++loadSeqRef.current;
    setLoadFailed(false);
    setError(null);
    getSnsSessions().then(
      (loaded) => {
        if (!mountedRef.current || seq !== loadSeqRef.current) return;
        setSessions(loaded);
      },
      () => {
        if (!mountedRef.current || seq !== loadSeqRef.current) return;
        setLoadFailed(true);
        setError('SNS 로그인 상태를 불러오지 못했습니다');
      },
    );
  };

  useEffect(() => {
    mountedRef.current = true;
    const stop = isDesktop ? desktop.onSnsSessions(setSessions) : undefined;
    loadSessions();
    return () => {
      mountedRef.current = false;
      loadSeqRef.current += 1;
      stop?.();
    };
  }, []);

  // Leaving clears any typed cookie form; returning retries if loading failed while hidden.
  useEffect(() => {
    const opened = active && !wasActiveRef.current;
    wasActiveRef.current = active;
    if (!active) {
      setOpenForm(null);
      return;
    }
    if (opened && sessions === null && loadFailed) loadSessions();
  }, [active, loadFailed, sessions]);

  /** Runs a change of the logins, of which the server answers with the new state. */
  const change = async (work: () => Promise<SnsSessionsDto>, announcement: string) => {
    setSaving(true);
    setError(null);
    try {
      setSessions(await work());
      setOpenForm(null);
      onAnnounceStatus?.(announcement, 'smile');
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'SNS 로그인을 저장하지 못했습니다.');
    }
    setSaving(false);
  };

  const connected = (id: SnsSessionProvider) =>
    `${SNS_PROVIDER_NAMES[id]} 로그인을 연결해 뒀어요. 이제 로그인이 필요한 게시물도 가져올게요.`;

  const login = async (id: SnsSessionProvider) => {
    setError(null);
    try {
      const { cancelled, sessions: next } = await desktop.openSnsLogin(id);
      if (cancelled) return;
      if (next) setSessions(next);
      onAnnounceStatus?.(connected(id), 'smile');
    } catch (err) {
      const { code } = err as { code?: string };
      setError(snsErrorMessage(code ?? '') ?? desktopErrorMessage(err));
    }
  };

  const row = (provider: ProviderInfo): ReactNode => {
    const { id, title } = provider;
    const session = sessions?.[id];
    const isConnected = session?.connected ?? false;
    const isOpen = openForm === id;
    return (
      <div key={id} data-testid={`sns-row-${id}`}>
        <div className="sns-divider" />
        <div className={`sns-row ${isDesktop ? '' : 'web'}`}>
          <div className="sns-logo">
            <svg aria-hidden="true" viewBox="0 0 24 24" fill="currentColor">
              <path d={provider.logo} />
            </svg>
          </div>
          <div className="sns-info">
            <div className="sns-name-line">
              <span className="sns-name">{title}</span>
              {session && (
                <span
                  className={`status-pill ${isConnected ? 'on' : 'off'}`}
                  data-testid={`sns-status-${id}`}
                >
                  <span className={`status-dot ${isConnected ? '' : 'grey'}`} />
                  <span className="status-pill-text">{isConnected ? '연결됨' : '미연결'}</span>
                </span>
              )}
            </div>
          </div>
          <div className="sns-actions">
            {!isDesktop && (
              <button
                type="button"
                className="ariel-btn pearl small"
                aria-label={`${title} 직접 입력`}
                aria-expanded={isOpen}
                aria-controls={`sns-manual-${id}`}
                disabled={saving}
                onClick={() => {
                  setError(null);
                  setOpenForm(isOpen ? null : id);
                }}
              >
                직접 입력
              </button>
            )}
            {isConnected && (
              <button
                type="button"
                className="ariel-btn pearl small"
                aria-label={`${title} 연결 해제`}
                disabled={saving}
                onClick={() =>
                  void change(
                    () => deleteSnsSession(id),
                    `${SNS_PROVIDER_NAMES[id]} 로그인을 해제해 뒀어요.`,
                  )
                }
              >
                해제
              </button>
            )}
            {isDesktop && !isConnected && (
              <button
                type="button"
                className="ariel-btn royal small"
                aria-label={`${title} 로그인`}
                disabled={saving}
                onClick={() => void login(id)}
              >
                로그인
              </button>
            )}
          </div>
        </div>
        {isOpen && (
          <ManualForm
            provider={provider}
            saving={saving}
            onSave={(input) => void change(() => saveSnsSession(id, input), connected(id))}
            onCancel={() => setOpenForm(null)}
          />
        )}
      </div>
    );
  };

  return (
    <div className="inner-card sns-set" data-testid="sns-settings-card">
      <div className="section-kicker">SNS MEDIA</div>
      <div className="sns-title">SNS 로그인 연동</div>
      <div className="sns-sub">미디어 저장 기능에 필요한 세션을 가져옵니다.</div>
      {PROVIDERS.map(row)}
      {error !== null && (
        <div role="alert" className="notice-banner rose" data-testid="sns-settings-error">
          {error}
        </div>
      )}
    </div>
  );
}
