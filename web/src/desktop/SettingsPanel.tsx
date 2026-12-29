import { useCallback, useEffect, useRef, useState } from 'react';
import { fetchDirectTransferTargets } from '../api/client';
import { Icon } from '../components/Icon';
import type { PanelCommonProps } from '../components/panelTypes';
import { QualityTabs } from '../components/QualityTabs';
import { ShareSettingsCard, type ShareSettingsCardProps } from '../components/ShareSettingsCard';
import { SnsSettingsCard } from '../components/SnsSettingsCard';
import { StorageSettingsCard, type StorageSettingsCardProps } from '../components/StorageSettingsCard';
import type { DirectTransferTargetDto } from '../types/api';
import { formatBytes, getStoragePercent } from '../utils/format';
import { desktop, desktopErrorMessage, type DesktopQuickSend, type DesktopState } from './bridge';
import { DeskFrame, RoseNotice } from './DeskFrame';
import {
  DEFAULT_QUICK_SAVE_SHORTCUT,
  DEFAULT_QUICK_SEND_SHORTCUT,
  eventToAccelerator,
  formatShortcutLabel,
} from './shortcut';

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

function QuickSendCard({ state, onAnnounceStatus }: Omit<SettingsPanelProps, 'onBackHome'>) {
  const quickSend: DesktopQuickSend = {
    enabled: state.quickSend?.enabled ?? false,
    shortcut: state.quickSend?.shortcut ?? DEFAULT_QUICK_SEND_SHORTCUT,
    saveShortcut: state.quickSend?.saveShortcut ?? DEFAULT_QUICK_SAVE_SHORTCUT,
    targetDeviceId: state.quickSend?.targetDeviceId ?? null,
    targetDeviceName: state.quickSend?.targetDeviceName ?? null,
  };
  const platform = state.osMenu?.platform ?? 'other';
  const [targets, setTargets] = useState<DirectTransferTargetDto[]>([]);
  const [loadingTargets, setLoadingTargets] = useState(false);
  const [recording, setRecording] = useState<'send' | 'save' | null>(null);
  const [saving, setSaving] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);
  const sendRecordBtnRef = useRef<HTMLButtonElement | null>(null);
  const saveRecordBtnRef = useRef<HTMLButtonElement | null>(null);

  const loadTargets = useCallback(async () => {
    setLoadingTargets(true);
    try {
      const res = await fetchDirectTransferTargets();
      setTargets(res.items);
    } catch {
      // Keep the saved target name visible if the device list could not be fetched yet.
    } finally {
      setLoadingTargets(false);
    }
  }, []);

  useEffect(() => {
    if (state.status === 'APPROVED') void loadTargets();
  }, [state.status, state.online, loadTargets]);

  const applyQuickSend = async (next: DesktopQuickSend, announce?: string) => {
    setSaving(true);
    setLocalError(null);
    try {
      await desktop.setQuickSend(next);
      if (announce) onAnnounceStatus?.(announce, 'smile');
    } catch (err) {
      setLocalError(desktopErrorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  const handleToggle = (enabled: boolean) => {
    void applyQuickSend(
      { ...quickSend, enabled },
      enabled ? '클립보드 전역 단축키를 켜 뒀어요.' : '클립보드 전역 단축키를 꺼 뒀어요.',
    );
  };

  const handleTargetChange = (deviceId: string) => {
    const picked = targets.find((device) => device.id === deviceId) ?? null;
    const next: DesktopQuickSend = {
      ...quickSend,
      enabled: picked ? quickSend.enabled : false,
      targetDeviceId: picked?.id ?? null,
      targetDeviceName: picked?.name ?? null,
    };
    void applyQuickSend(
      next,
      picked ? `단축키 전송 대상을 ${picked.name}으로 맞춰 뒀어요.` : undefined,
    );
  };

  const recordContextRef = useRef({ quickSend, platform, applyQuickSend, recording });
  recordContextRef.current = { quickSend, platform, applyQuickSend, recording };

  const isRecording = recording !== null;

  useEffect(() => {
    if (!isRecording) return;
    void desktop.suspendQuickSend(true).catch(() => {});
    return () => {
      void desktop.suspendQuickSend(false).catch(() => {});
    };
  }, [isRecording]);

  useEffect(() => {
    if (!recording || saving) return;
    let handled = false;
    const cancel = () => setRecording(null);
    const handleKeyDown = (event: KeyboardEvent) => {
      if (handled) return;
      event.preventDefault();
      event.stopPropagation();
      if (event.repeat) return;
      if (event.code === 'Escape' || event.key === 'Escape') {
        handled = true;
        setRecording(null);
        return;
      }
      const {
        quickSend: current,
        platform: currentPlatform,
        applyQuickSend: save,
        recording: target,
      } = recordContextRef.current;
      if (!target) return;
      const accel = eventToAccelerator(event, currentPlatform);
      if (!accel) return;
      handled = true;
      setRecording(null);
      const next =
        target === 'send' ? { ...current, shortcut: accel } : { ...current, saveShortcut: accel };
      const label = formatShortcutLabel(accel, currentPlatform);
      const announce =
        target === 'send'
          ? `다른 기기에 전송 단축키를 ${label}로 바꿨어요.`
          : `지금 기기에 저장 단축키를 ${label}로 바꿨어요.`;
      void save(next, announce);
    };
    const handleOutsidePointerDown = (event: PointerEvent) => {
      if (
        event.target instanceof Node &&
        (sendRecordBtnRef.current?.contains(event.target) ||
          saveRecordBtnRef.current?.contains(event.target))
      ) {
        return;
      }
      setRecording(null);
    };
    window.addEventListener('keydown', handleKeyDown, true);
    window.addEventListener('blur', cancel);
    window.addEventListener('pointerdown', handleOutsidePointerDown, true);
    return () => {
      window.removeEventListener('keydown', handleKeyDown, true);
      window.removeEventListener('blur', cancel);
      window.removeEventListener('pointerdown', handleOutsidePointerDown, true);
    };
  }, [recording, saving]);

  const hasSavedMissingTarget =
    quickSend.targetDeviceId !== null &&
    !targets.some((device) => device.id === quickSend.targetDeviceId);
  const error = localError ?? state.quickSendError ?? null;

  return (
    <div className="inner-card" data-testid="desk-quick-send-card">
      <div className="section-kicker">QUICK SEND</div>
      <div className="desk-row">
        <div>
          <div className="desk-title">클립보드 전역 단축키</div>
          <div className="desk-sub">
            복사한 파일, 캡처 이미지, SNS 링크를 전송하거나 SNS 미디어를 바로 저장
          </div>
        </div>
        <Toggle
          label="클립보드 전역 단축키"
          checked={quickSend.enabled}
          disabled={saving}
          onChange={handleToggle}
        />
      </div>
      <div className="desk-divider" />
      <div className="desk-row">
        <div className="desk-grow">
          <label className="desk-sub flush" htmlFor="desk-quick-send-target">
            전송할 기기
          </label>
          <select
            id="desk-quick-send-target"
            aria-label="전송할 기기"
            data-testid="desk-quick-send-target"
            className="ariel-input desk-select"
            value={quickSend.targetDeviceId ?? ''}
            disabled={saving}
            onChange={(event) => handleTargetChange(event.target.value)}
          >
            <option value="">
              {loadingTargets && targets.length === 0
                ? '기기 목록 불러오는 중...'
                : '전송할 기기 선택'}
            </option>
            {hasSavedMissingTarget && (
              <option value={quickSend.targetDeviceId ?? ''}>
                {quickSend.targetDeviceName ?? quickSend.targetDeviceId}
              </option>
            )}
            {targets.map((device) => (
              <option key={device.id} value={device.id}>
                {device.name}
              </option>
            ))}
          </select>
        </div>
      </div>
      <div className="desk-divider" />
      <div className="desk-row">
        <div className="desk-grow">
          <div className="desk-sub flush">다른 기기에 전송</div>
          <div className="desk-shortcut-value" data-testid="desk-quick-send-shortcut">
            {recording === 'send'
              ? '조합 키와 일반 키를 누르세요 (Esc 취소)'
              : formatShortcutLabel(quickSend.shortcut, platform)}
          </div>
        </div>
        <button
          ref={sendRecordBtnRef}
          type="button"
          className={`ariel-btn small ${recording === 'send' ? 'royal' : 'pearl'}`}
          data-testid="desk-quick-send-record"
          disabled={saving}
          onClick={() => {
            setLocalError(null);
            setRecording((prev) => (prev === 'send' ? null : 'send'));
          }}
        >
          {recording === 'send' ? '입력 대기' : '변경'}
        </button>
      </div>
      <div className="desk-divider" />
      <div className="desk-row">
        <div className="desk-grow">
          <div className="desk-sub flush">지금 기기에 저장</div>
          <div className="desk-shortcut-value" data-testid="desk-quick-save-shortcut">
            {recording === 'save'
              ? '조합 키와 일반 키를 누르세요 (Esc 취소)'
              : formatShortcutLabel(quickSend.saveShortcut, platform)}
          </div>
        </div>
        <button
          ref={saveRecordBtnRef}
          type="button"
          className={`ariel-btn small ${recording === 'save' ? 'royal' : 'pearl'}`}
          data-testid="desk-quick-save-record"
          disabled={saving}
          onClick={() => {
            setLocalError(null);
            setRecording((prev) => (prev === 'save' ? null : 'save'));
          }}
        >
          {recording === 'save' ? '입력 대기' : '변경'}
        </button>
      </div>
      {error !== null && (
        <div className="desk-notice">
          <RoseNotice>{error}</RoseNotice>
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
  const [osMenuError, setOsMenuError] = useState<string | null>(null);
  const [folderError, setFolderError] = useState<string | null>(null);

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

  const toggleOsMenu = async (enabled: boolean) => {
    setOsMenuError(null);
    try {
      await desktop.setOsMenu(enabled);
      onAnnounceStatus?.(
        enabled
          ? state.osMenu?.platform === 'macos'
            ? 'Finder 빠른 동작에 업로드와 직접 전송을 넣어 뒀어요.'
            : '탐색기 우클릭 메뉴에 업로드와 직접 전송을 넣어 뒀어요.'
          : '우클릭 메뉴 연동을 해제했어요.',
        'smile',
      );
    } catch (err) {
      setOsMenuError(desktopErrorMessage(err));
    }
  };

  const changeFolder = async () => {
    setFolderError(null);
    if (!(await desktop.pickSaveFolder())) return;
    onAnnounceStatus?.(`${(await desktop.state()).saveFolder}에 담아 둘게요.`, 'smile');
  };

  const openFolder = async () => {
    setFolderError(null);
    try {
      await desktop.openSaveFolder();
    } catch (err) {
      setFolderError(desktopErrorMessage(err));
    }
  };

  const osMenu = state.osMenu;
  const osMenuTitle =
    osMenu?.platform === 'macos' ? 'Finder 빠른 동작 등록' : '탐색기 우클릭 메뉴 등록';
  const osMenuSub =
    osMenu?.platform === 'macos'
      ? 'Finder 빠른 동작에 업로드와 직접 전송 추가'
      : '파일 우클릭 메뉴(Windows 11은 더 많은 옵션 표시)에 업로드와 직접 전송 추가';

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
          <div className="desk-folder-actions">
            <button
              type="button"
              className="ariel-btn pearl small"
              data-testid="desk-open-save-folder-btn"
              onClick={() => void openFolder()}
            >
              열기
            </button>
            <button
              type="button"
              className="ariel-btn pearl small"
              data-testid="desk-change-save-folder-btn"
              onClick={() => void changeFolder()}
            >
              변경
            </button>
          </div>
        </div>
        {(folderError ?? state.settingsError) !== null && (
          <div className="desk-notice">
            <RoseNotice>{folderError ?? state.settingsError}</RoseNotice>
          </div>
        )}
      </div>
      <div className="inner-card" data-testid="desk-video-card">
        <div className="section-kicker">VIDEO STREAMING</div>
        <div className="desk-title">기본 스트리밍 화질</div>
        <QualityTabs scope="desktop" label="기본 스트리밍 화질" testIdPrefix="desk-quality" />
      </div>
      <div className="inner-card" data-testid="desk-system-card">
        <div className="section-kicker">SYSTEM</div>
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
        {osMenu?.supported && (
          <>
            <div className="desk-divider" />
            <div className="desk-row" data-testid="desk-os-menu-row">
              <div>
                <div className="desk-title">{osMenuTitle}</div>
                <div className="desk-sub">{osMenuSub}</div>
              </div>
              <Toggle
                label={osMenuTitle}
                checked={osMenu.enabled}
                onChange={(enabled) => void toggleOsMenu(enabled)}
              />
            </div>
            {osMenuError !== null && (
              <div className="desk-notice">
                <RoseNotice>{osMenuError}</RoseNotice>
              </div>
            )}
          </>
        )}
      </div>
      {/* Only an approved device gets an answer about these settings. */}
      {state.status === 'APPROVED' && (
        <>
          <QuickSendCard state={state} onAnnounceStatus={onAnnounceStatus} />
          <StorageSettingsCard {...storageProps} />
          <ShareSettingsCard {...{ onAnnounceStatus, focusShareAddress }} />
          <SnsSettingsCard onAnnounceStatus={onAnnounceStatus} />
        </>
      )}
      <UpdateCard state={state} onAnnounceStatus={onAnnounceStatus} />
    </DeskFrame>
  );
}
