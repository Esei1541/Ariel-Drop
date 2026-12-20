import { useState } from 'react';
import type { PanelCommonProps } from '../components/panelTypes';
import { desktop, desktopErrorMessage, type DesktopState } from './bridge';
import { DeskFrame, RoseNotice } from './DeskFrame';

const SERVER_PLACEHOLDER = 'https://your-server.example.com:10000';

const STATUS_PILLS: Record<DesktopState['status'], { label: string; dot: string }> = {
  UNREGISTERED: { label: '미등록', dot: 'grey' },
  PENDING: { label: '대기', dot: 'gold' },
  APPROVED: { label: '승인됨', dot: '' },
  REVOKED: { label: '차단', dot: 'rose' },
};

type Work = 'register' | 'refresh' | 'rename' | 'server';

interface ConnectionPanelProps extends Pick<PanelCommonProps, 'onBackHome' | 'onAnnounceStatus'> {
  state: DesktopState;
}

export function ConnectionPanel({ state, onBackHome, onAnnounceStatus }: ConnectionPanelProps) {
  const { status } = state;
  const firstRun = state.serverUrl === '';
  const [server, setServer] = useState(state.serverUrl);
  const [knownServer, setKnownServer] = useState(state.serverUrl);
  const [name, setName] = useState(state.deviceName);
  const [knownName, setKnownName] = useState(state.deviceName);
  const [editingName, setEditingName] = useState(false);
  const [serverOpen, setServerOpen] = useState(false);
  const [work, setWork] = useState<Work | null>(null);
  const [error, setError] = useState<string | null>(null);

  // The app may find the server on another port, or the server may correct the name.
  if (knownServer !== state.serverUrl) {
    setKnownServer(state.serverUrl);
    setServer(state.serverUrl);
  }
  if (knownName !== state.deviceName) {
    setKnownName(state.deviceName);
    setName(state.deviceName);
  }

  const run = async (kind: Work, action: () => Promise<void>, done?: () => void) => {
    setWork(kind);
    setError(null);
    try {
      await action();
      done?.();
    } catch (err) {
      setError(desktopErrorMessage(err));
    } finally {
      setWork(null);
    }
  };

  const register = () =>
    run('register', () => desktop.register(status === 'UNREGISTERED' ? server : null, name));
  const refresh = () =>
    run('refresh', desktop.refresh, () => {
      if (status === 'APPROVED') {
        onAnnounceStatus?.('연결 멀쩡해요. 바로 써도 돼요.', 'smile');
      }
    });
  const saveServer = () => run('server', () => desktop.saveServer(server));
  const saveName = () => {
    if (name.trim() === state.deviceName) {
      setEditingName(false);
      return;
    }
    void run(
      'rename',
      () => desktop.rename(name),
      () => {
        setEditingName(false);
        onAnnounceStatus?.('기기 이름을 변경했어요.', 'smile');
      },
    );
  };

  const busy = work !== null;
  const pill = STATUS_PILLS[status];
  const nameInput = (
    <input
      className="ariel-input"
      placeholder="기기 이름"
      aria-label="기기 이름"
      maxLength={100}
      value={name}
      disabled={busy}
      onChange={(event) => setName(event.target.value)}
    />
  );
  const serverInput = (
    <input
      className="ariel-input"
      type="url"
      placeholder={SERVER_PLACEHOLDER}
      aria-label="서버 주소"
      value={server}
      disabled={busy}
      onChange={(event) => setServer(event.target.value)}
    />
  );
  const refreshButton = (look: 'royal' | 'pearl') => (
    <button
      type="button"
      className={`ariel-btn ${look} grow`}
      disabled={busy}
      onClick={() => void refresh()}
    >
      {work === 'refresh' ? '확인 중' : '연결 확인'}
    </button>
  );

  return (
    <DeskFrame testId="desk-connection-panel" title="기기 연결" onBackHome={onBackHome}>
      {error !== null && <RoseNotice>{error}</RoseNotice>}
      <div className="inner-card">
        <div className="desk-row">
          <div className="desk-grow">
            <div className={`section-kicker ${status === 'APPROVED' ? 'named' : 'alone'}`}>
              DEVICE STATUS
            </div>
            {status === 'APPROVED' && (
              <>
                <div className="desk-name">{state.deviceName}</div>
                <div className="desk-sub">{state.osName}</div>
              </>
            )}
          </div>
          <span className="status-pill" data-testid="desk-device-status">
            <span className={`status-dot ${pill.dot}`} />
            <span className="status-pill-text">{pill.label}</span>
          </span>
        </div>
        {state.fingerprint !== null && status !== 'UNREGISTERED' && (
          <div className="fingerprint-line">
            <span className="fingerprint-label">키 지문</span>{' '}
            {state.fingerprint.match(/.{1,4}/g)?.join(' ')}
          </div>
        )}
        {status !== 'APPROVED' ? (
          <>
            {firstRun && (
              <>
                <div className="desk-sub desk-hint">먼저 연결할 서버 주소를 입력하세요</div>
                <div className="desk-field near">{serverInput}</div>
              </>
            )}
            <div className={`desk-field ${firstRun ? 'near' : ''}`}>{nameInput}</div>
            <div className="desk-btns">
              <button
                type="button"
                className="ariel-btn royal grow"
                disabled={busy || status === 'REVOKED'}
                onClick={() => void register()}
              >
                {work === 'register' ? '등록 중' : '기기 등록'}
              </button>
              {refreshButton('pearl')}
            </div>
          </>
        ) : editingName ? (
          <div className="desk-row desk-edit">
            {nameInput}
            <button
              type="button"
              className="ariel-btn royal in-row"
              disabled={busy}
              onClick={saveName}
            >
              저장
            </button>
          </div>
        ) : (
          <div className="desk-btns">
            <button
              type="button"
              className="ariel-btn pearl grow"
              disabled={busy}
              onClick={() => setEditingName(true)}
            >
              이름 변경
            </button>
            {refreshButton('royal')}
          </div>
        )}
      </div>
      {status === 'REVOKED' && (
        <div className="inner-card desk-revoked">
          <div className="desk-title">차단된 기기입니다</div>
        </div>
      )}
      {!firstRun && (
        <div className="inner-card">
          <button
            type="button"
            className="desk-fold-toggle desk-row"
            aria-expanded={serverOpen}
            onClick={() => setServerOpen((open) => !open)}
          >
            <span className="desk-title small">고급 설정 (서버 주소)</span>
            <span className="desk-fold-label">{serverOpen ? '접기' : '열기'}</span>
          </button>
          {serverOpen && (
            <>
              <div className="desk-row desk-server">
                {serverInput}
                <button
                  type="button"
                  className="ariel-btn royal in-row"
                  disabled={busy}
                  onClick={() => void saveServer()}
                >
                  저장
                </button>
              </div>
              <div className="desk-sub desk-server-note">
                연결 실패 시 같은 호스트의 포트를 자동으로 확인해요.
              </div>
            </>
          )}
        </div>
      )}
    </DeskFrame>
  );
}
