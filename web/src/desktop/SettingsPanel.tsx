import { useState } from 'react';
import { Icon } from '../components/Icon';
import type { PanelCommonProps } from '../components/panelTypes';
import { QualityTabs } from '../components/QualityTabs';
import { ShareSettingsCard, type ShareSettingsCardProps } from '../components/ShareSettingsCard';
import { StorageSettingsCard, type StorageSettingsCardProps } from '../components/StorageSettingsCard';
import { formatBytes, getStoragePercent } from '../utils/format';
import { desktop, desktopErrorMessage, type DesktopState } from './bridge';
import { DeskFrame, RoseNotice } from './DeskFrame';

interface SettingsPanelProps extends Pick<PanelCommonProps, 'onBackHome' | 'onAnnounceStatus'> {
  state: DesktopState;
}

function Toggle({
  label,
  checked,
  disabled,
  onChange,
}: {
  label: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <button
      type="button"
      role="switch"
      className={`toggle-switch ${checked ? 'on' : ''}`}
      aria-label={label}
      aria-checked={checked}
      disabled={disabled}
      onClick={() => onChange(!checked)}
    />
  );
}

function UpdateCard({ state, onAnnounceStatus }: Omit<SettingsPanelProps, 'onBackHome'>) {
  const [checkError, setCheckError] = useState<string | null>(null);
  const { update } = state;
  const { release, phase } = update;
  const approved = state.status === 'APPROVED';
  const error = checkError ?? update.error;

  const check = async () => {
    setCheckError(null);
    try {
      await desktop.checkUpdate();
      const { release: found } = (await desktop.state()).update;
      onAnnounceStatus?.(
        found ? `새 버전 v${found.version}이 나왔어요.` : '이미 최신 버전이에요.',
        'smile',
      );
    } catch {
      setCheckError('업데이트 정보를 확인하지 못했습니다');
    }
  };

  // Failures of these two come back with the state.
  const start = () => {
    setCheckError(null);
    void (phase === 'ready' ? desktop.installUpdate() : desktop.downloadUpdate()).catch(() => {});
  };

  return (
    <div className="inner-card" data-testid="desk-update-card">
      <div className="section-kicker">APP UPDATE</div>
      <div className="desk-row">
        <div>
          <div className="desk-title">앱 업데이트</div>
          <div className="desk-sub">현재 버전 v{state.appVersion}</div>
        </div>
        {release && <span className="desk-new-badge">v{release.version} 새 버전</span>}
      </div>
      {release?.changelog && <div className="desk-note">{release.changelog}</div>}
      {error !== null && (
        <div className="desk-notice">
          <RoseNotice>{error}</RoseNotice>
        </div>
      )}
      {phase === 'downloading' ? (
        <div className="desk-btns items-center">
          <div className="progress-block desk-grow">
            <div className="progress-row">
              <span>다운로드 중 {Math.round(getStoragePercent(update.moved, update.total))}%</span>
              <span className="sub">
                {formatBytes(update.moved)} / {formatBytes(update.total)}
              </span>
            </div>
            <div className="gauge-track">
              <div
                className="gauge-fill"
                style={{ width: `${getStoragePercent(update.moved, update.total)}%` }}
              />
            </div>
          </div>
          <button
            type="button"
            className="ariel-btn pearl"
            onClick={() => void desktop.cancelUpdate()}
          >
            다운로드 취소
          </button>
        </div>
      ) : (
        <div className="desk-btns">
          {release && (
            <button
              type="button"
              className="ariel-btn royal grow"
              data-testid="desk-update-btn"
              disabled={!approved || phase === 'checking'}
              onClick={start}
            >
              <Icon name="download" size={16} />
              <span>{phase === 'ready' ? '설치하기' : '지금 업데이트'}</span>
            </button>
          )}
          <button
            type="button"
            className={`ariel-btn pearl ${release ? '' : 'grow'}`}
            disabled={!approved || phase !== 'idle'}
            onClick={() => void check()}
          >
            다시 확인
          </button>
        </div>
      )}
    </div>
  );
}

export function SettingsPanel({
  state,
  onBackHome,
  onAnnounceStatus,
  focusShareAddress,
  ...storageProps
}: SettingsPanelProps & StorageSettingsCardProps & ShareSettingsCardProps) {
  const [startupError, setStartupError] = useState<string | null>(null);

  const toggleAutoReceive = async (enabled: boolean) => {
    try {
      await desktop.setAutoReceive(enabled);
      onAnnounceStatus?.(
        enabled
          ? '자동 수신 켜 뒀어요. 파일이 오면 내가 바로 받아 둘게요.'
          : '자동 수신 꺼 뒀어요. 올 때마다 먼저 물어볼게요.',
        'smile',
      );
    } catch {
      // The reason comes back with the state.
    }
  };

  const toggleStartup = async (enabled: boolean) => {
    setStartupError(null);
    try {
      await desktop.setLaunchAtStartup(enabled);
    } catch (err) {
      setStartupError(desktopErrorMessage(err));
    }
  };

  const changeFolder = async () => {
    if (!(await desktop.pickSaveFolder())) return;
    onAnnounceStatus?.(`${(await desktop.state()).saveFolder}에 담아 둘게요.`, 'smile');
  };

  return (
    <DeskFrame testId="desk-settings-panel" title="설정" onBackHome={onBackHome}>
      <div className="inner-card">
        <div className="section-kicker">DIRECT TRANSFER</div>
        <div className="desk-row">
          <div>
            <div className="desk-title">직접 전송 자동 수신</div>
            <div className="desk-sub">다른 기기에서 보낸 파일을 즉시 수신</div>
          </div>
          <Toggle
            label="직접 전송 자동 수신"
            checked={state.autoReceive}
            disabled={state.syncingAutoReceive}
            onChange={(enabled) => void toggleAutoReceive(enabled)}
          />
        </div>
        <div className="desk-divider" />
        <div className="desk-row">
          <div className="desk-folder-icon">
            <Icon name="folder" size={18} />
          </div>
          <div className="desk-grow">
            <div className="desk-sub flush">저장 폴더</div>
            <div className="desk-folder-path" title={state.saveFolder}>
              {state.saveFolder}
            </div>
          </div>
          <button
            type="button"
            className="ariel-btn pearl small"
            onClick={() => void changeFolder()}
          >
            변경
          </button>
        </div>
        {state.settingsError !== null && (
          <div className="desk-notice">
            <RoseNotice>{state.settingsError}</RoseNotice>
          </div>
        )}
      </div>
      <div className="inner-card" data-testid="desk-video-card">
        <div className="section-kicker">VIDEO STREAMING</div>
        <div className="desk-title">기본 스트리밍 화질</div>
        <QualityTabs scope="desktop" label="기본 스트리밍 화질" testIdPrefix="desk-quality" />
      </div>
      <div className="inner-card">
        <div className="desk-row">
          <div className="desk-title">시스템 시작 시 실행</div>
          <Toggle
            label="시스템 시작 시 실행"
            checked={state.launchAtStartup}
            onChange={(enabled) => void toggleStartup(enabled)}
          />
        </div>
        {startupError !== null && (
          <div className="desk-notice">
            <RoseNotice>{startupError}</RoseNotice>
          </div>
        )}
      </div>
      {/* Only an approved device gets an answer about these two. */}
      {state.status === 'APPROVED' && (
        <>
          <StorageSettingsCard {...storageProps} />
          <ShareSettingsCard {...{ onAnnounceStatus, focusShareAddress }} />
        </>
      )}
      <UpdateCard state={state} onAnnounceStatus={onAnnounceStatus} />
    </DeskFrame>
  );
}
