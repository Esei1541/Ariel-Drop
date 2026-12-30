import { Fragment, useCallback, useEffect, useRef, useState } from 'react';
import { fetchDirectTransferTargets } from '../api/client';
import { Icon } from '../components/Icon';
import type { PanelCommonProps } from '../components/panelTypes';
import { QualityTabs } from '../components/QualityTabs';
import { SettingsTabs, useSettingsTab, type SettingsTab } from '../components/SettingsTabs';
import { ShareSettingsCard, type ShareSettingsCardProps } from '../components/ShareSettingsCard';
import { SnsSettingsCard } from '../components/SnsSettingsCard';
import { StorageSettingsCard, type StorageSettingsCardProps } from '../components/StorageSettingsCard';
import { TabSlide } from '../components/TabSlide';
import { useIsMobileViewport } from '../hooks/useIsMobileViewport';
import type { DirectTransferTargetDto } from '../types/api';
import { formatBytes, getStoragePercent } from '../utils/format';
import { desktop, desktopErrorMessage, type DesktopQuickSend, type DesktopState } from './bridge';
import { DeskFrame, RoseNotice } from './DeskFrame';
import {
  DEFAULT_QUICK_BROWSER_SAVE_SHORTCUT,
  DEFAULT_QUICK_BROWSER_SEND_SHORTCUT,
  DEFAULT_QUICK_SAVE_SHORTCUT,
  DEFAULT_QUICK_SEND_SHORTCUT,
  eventToAccelerator,
  formatShortcutLabel,
  isSameShortcut,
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

type QuickSendProps = Omit<SettingsPanelProps, 'onBackHome'>;
/** The tab of the cards is open. The cards stay in the page behind the other tabs. */
type TabCardsProps = QuickSendProps & { active: boolean };

/** The quick send settings and how to change them. */
function useQuickSend({ state, onAnnounceStatus }: QuickSendProps) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const saved = state.quickSend;
  const quickSend: DesktopQuickSend = {
    enabled: saved?.enabled ?? false,
    shortcut: saved?.shortcut ?? DEFAULT_QUICK_SEND_SHORTCUT,
    saveShortcut: saved?.saveShortcut ?? DEFAULT_QUICK_SAVE_SHORTCUT,
    browserSendShortcut: saved?.browserSendShortcut ?? DEFAULT_QUICK_BROWSER_SEND_SHORTCUT,
    browserSaveShortcut: saved?.browserSaveShortcut ?? DEFAULT_QUICK_BROWSER_SAVE_SHORTCUT,
    targetDeviceId: saved?.targetDeviceId ?? null,
    targetDeviceName: saved?.targetDeviceName ?? null,
  };

  const save = async (changes: Partial<DesktopQuickSend>, announce?: string) => {
    setSaving(true);
    setError(null);
    try {
      await desktop.setQuickSend({ ...quickSend, ...changes });
      if (announce) onAnnounceStatus?.(announce, 'smile');
    } catch (err) {
      setError(desktopErrorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  return { quickSend, saving, error, setError, save };
}

function QuickSendCard({ state, onAnnounceStatus, active }: TabCardsProps) {
  const { quickSend, saving, error, setError, save } = useQuickSend({ state, onAnnounceStatus });
  const [targets, setTargets] = useState<DirectTransferTargetDto[]>([]);
  const [loadingTargets, setLoadingTargets] = useState(false);

  // Another tab ends the error of the last try.
  useEffect(() => setError(null), [active, setError]);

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

  const handleToggle = (enabled: boolean) => {
    if (enabled && quickSend.targetDeviceId === null) {
      setError('전송할 대상 기기를 먼저 선택해 주세요.');
      return;
    }
    void save(
      { enabled },
      enabled ? '빠른 전송 단축키를 켜 뒀어요.' : '빠른 전송 단축키를 꺼 뒀어요.',
    );
  };

  const handleTargetChange = (deviceId: string) => {
    const picked = targets.find((device) => device.id === deviceId) ?? null;
    void save(
      {
        enabled: picked ? quickSend.enabled : false,
        targetDeviceId: picked?.id ?? null,
        targetDeviceName: picked?.name ?? null,
      },
      picked ? `단축키 전송 대상을 ${picked.name}으로 맞춰 뒀어요.` : undefined,
    );
  };

  const hasSavedMissingTarget =
    quickSend.targetDeviceId !== null &&
    !targets.some((device) => device.id === quickSend.targetDeviceId);
  const shownError = error ?? state.quickSendError ?? null;

  return (
    <div className="inner-card desk-quick" data-testid="desk-quick-send-card">
      <div className="section-kicker">QUICK SEND</div>
      <div className="desk-row">
        <div>
          <div className="desk-title">빠른 전송 단축키 사용</div>
          <div className="desk-sub">
            단축키를 통해 클립보드와 브라우저에서 미디어를 추출 및 전송
          </div>
        </div>
        <Toggle
          label="빠른 전송 단축키 사용"
          checked={quickSend.enabled}
          disabled={saving}
          onChange={handleToggle}
        />
      </div>
      <div className="desk-divider" />
      <label className="desk-sub flush block" htmlFor="desk-quick-send-target">
        직접 전송 단축키로 보낼 기기
      </label>
      <select
        id="desk-quick-send-target"
        data-testid="desk-quick-send-target"
        className="ariel-input desk-select"
        value={quickSend.targetDeviceId ?? ''}
        disabled={saving}
        onChange={(event) => handleTargetChange(event.target.value)}
      >
        <option value="">
          {loadingTargets && targets.length === 0 ? '기기 목록 불러오는 중...' : '전송할 기기 선택'}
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
      {shownError !== null && (
        <div className="desk-notice">
          <RoseNotice>{shownError}</RoseNotice>
        </div>
      )}
    </div>
  );
}

type ShortcutField = 'shortcut' | 'saveShortcut' | 'browserSendShortcut' | 'browserSaveShortcut';

interface ShortcutRow {
  field: ShortcutField;
  label: string;
  /** What Ariel calls it. */
  name: string;
  testId: string;
}

const SHORTCUT_CARDS: { kicker: string; testId: string; rows: ShortcutRow[] }[] = [
  {
    kicker: 'CLIPBOARD',
    testId: 'desk-clipboard-shortcuts-card',
    rows: [
      {
        field: 'shortcut',
        label: '다른 기기에 전송',
        name: '다른 기기에 전송',
        testId: 'desk-quick-send',
      },
      {
        field: 'saveShortcut',
        label: '지금 기기에 저장',
        name: '지금 기기에 저장',
        testId: 'desk-quick-save',
      },
    ],
  },
  {
    kicker: 'BROWSER',
    testId: 'desk-browser-shortcuts-card',
    rows: [
      {
        field: 'browserSendShortcut',
        label: '현재 페이지의 미디어를 다른 기기에 전송',
        name: '현재 페이지 전송',
        testId: 'desk-browser-send',
      },
      {
        field: 'browserSaveShortcut',
        label: '현재 페이지의 미디어를 지금 기기에 저장',
        name: '현재 페이지 저장',
        testId: 'desk-browser-save',
      },
    ],
  },
];
const SHORTCUT_ROWS = SHORTCUT_CARDS.flatMap(({ rows }) => rows);

/** The global shortcuts. They can be changed while quick send is off, too. */
function ShortcutCards({ state, onAnnounceStatus, active }: TabCardsProps) {
  const { quickSend, saving, error, setError, save } = useQuickSend({ state, onAnnounceStatus });
  const platform = state.osMenu?.platform ?? 'other';
  const [recording, setRecording] = useState<ShortcutField | null>(null);
  /** The shortcut recorded last, whose card shows the error. */
  const [recorded, setRecorded] = useState<ShortcutField | null>(null);

  // Another tab ends a recording and the error of the last one.
  useEffect(() => {
    setRecording(null);
    setError(null);
  }, [active, setError]);

  const record = (field: ShortcutField, accelerator: string) => {
    setRecorded(field);
    const taken = SHORTCUT_ROWS.some(
      (row) => row.field !== field && isSameShortcut(quickSend[row.field], accelerator, platform),
    );
    if (taken) {
      setError('다른 단축키와 같은 조합은 쓸 수 없어요.');
      return;
    }
    const { name } = SHORTCUT_ROWS.find((row) => row.field === field)!;
    void save(
      { [field]: accelerator },
      `${name} 단축키를 ${formatShortcutLabel(accelerator, platform)}로 바꿨어요.`,
    );
  };
  const recordContextRef = useRef({ platform, record });
  recordContextRef.current = { platform, record };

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
      const context = recordContextRef.current;
      const accelerator = eventToAccelerator(event, context.platform);
      if (!accelerator) return;
      handled = true;
      setRecording(null);
      context.record(recording, accelerator);
    };
    const handleOutsidePointerDown = (event: PointerEvent) => {
      // The buttons switch the recording by themselves.
      if (event.target instanceof Element && event.target.closest('[data-shortcut-record]')) return;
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

  return SHORTCUT_CARDS.map(({ kicker, testId: cardTestId, rows }) => (
    <div key={kicker} className="inner-card desk-quick" data-testid={cardTestId}>
      <div className="section-kicker">{kicker}</div>
      {rows.map(({ field, label, testId }, index) => {
        const waiting = recording === field;
        return (
          <Fragment key={field}>
            {index > 0 && <div className="desk-divider" />}
            <div className="desk-row">
              <div className="desk-grow">
                <div className="desk-sub flush">{label}</div>
                <div
                  className={`desk-shortcut-value ${waiting ? 'waiting' : ''}`}
                  data-testid={`${testId}-shortcut`}
                >
                  {waiting
                    ? '조합 키와 일반 키를 누르세요 (Esc 취소)'
                    : formatShortcutLabel(quickSend[field], platform)}
                </div>
              </div>
              <button
                type="button"
                className={`ariel-btn small ${waiting ? 'royal' : 'pearl'}`}
                aria-label={`${label} 단축키 ${waiting ? '입력 대기' : '변경'}`}
                data-testid={`${testId}-record`}
                data-shortcut-record
                disabled={saving}
                onClick={() => {
                  setError(null);
                  setRecording(waiting ? null : field);
                }}
              >
                {waiting ? '입력 대기' : '변경'}
              </button>
            </div>
          </Fragment>
        );
      })}
      {error !== null && rows.some(({ field }) => field === recorded) && (
        <div className="desk-notice">
          <RoseNotice>{error}</RoseNotice>
        </div>
      )}
    </div>
  ));
}

function GeneralCards({ state, onAnnounceStatus, active }: TabCardsProps) {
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
    <>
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
      {/* Only an approved device gets an answer about the devices to send to. */}
      {state.status === 'APPROVED' && (
        <QuickSendCard state={state} onAnnounceStatus={onAnnounceStatus} active={active} />
      )}
      <UpdateCard state={state} onAnnounceStatus={onAnnounceStatus} />
    </>
  );
}

const TABS: SettingsTab[] = ['general', 'shortcuts', 'server'];

export function SettingsPanel({
  state,
  onBackHome,
  onAnnounceStatus,
  focusShareAddress,
  ...storageProps
}: SettingsPanelProps & StorageSettingsCardProps & ShareSettingsCardProps) {
  const isMobile = useIsMobileViewport();
  const { tab, pickTab, focusAddress } = useSettingsTab(focusShareAddress);
  const asksForAddress = focusAddress && tab === 'server';
  const pick = (next: SettingsTab) => {
    if (next !== tab) pickTab(next);
  };
  const cardProps = { state, onAnnounceStatus };
  return (
    <DeskFrame
      testId="desk-settings-panel"
      title="설정"
      onBackHome={onBackHome}
      tabs={<SettingsTabs tabs={TABS} active={tab} onPick={pick} />}
      slideBody={
        <TabSlide
          activeIndex={TABS.indexOf(tab)}
          onPick={(index) => pick(TABS[index]!)}
          scrollClass={isMobile ? 'inner-scroll desk-mobile-scroll' : 'desk-panel-body'}
          resetScrollOnEnter
          pages={[
            {
              key: 'general',
              content: <GeneralCards {...cardProps} active={tab === 'general'} />,
            },
            {
              key: 'shortcuts',
              content: <ShortcutCards {...cardProps} active={tab === 'shortcuts'} />,
            },
            {
              key: 'server',
              // Only an approved device gets an answer about these settings.
              content: state.status === 'APPROVED' && (
                <>
                  <StorageSettingsCard {...storageProps} />
                  <ShareSettingsCard
                    onAnnounceStatus={onAnnounceStatus}
                    focusShareAddress={asksForAddress}
                    active={tab === 'server'}
                  />
                  <SnsSettingsCard
                    onAnnounceStatus={onAnnounceStatus}
                    active={tab === 'server'}
                  />
                </>
              ),
            },
          ]}
        />
      }
    />
  );
}
