import type { StorageStats } from '../types/api';
import { isDesktop } from '../desktop/bridge';
import { Filigree, TransferIcon } from './Decor';
import { PrivatePill, StorageUsage } from './HeaderBar';
import { Icon, type IconName } from './Icon';
import type { ActiveView } from './panelTypes';

interface LobbyViewProps {
  bundleCount: number;
  pendingCount: number;
  storage: StorageStats | null;
  /** Desktop app: pending direct transfers waiting in the inbox. */
  inboxPendingCount?: number;
  /** Desktop app: a new version can be installed. */
  updateAvailable?: boolean;
  onNavigate: (view: Exclude<ActiveView, 'lobby'>) => void;
}

const ROYAL_FILIGREE = 'rgba(252,232,178,0.85)';
const PEARL_FILIGREE = 'rgba(212,165,74,0.72)';
const RECT_FILIGREE = 'rgba(212,165,74,0.52)';

function PcTileGlow({ color }: { color: string }) {
  return (
    <span
      className="tile-glow"
      style={{
        width: 160,
        height: 160,
        background: `radial-gradient(circle, ${color}, transparent 70%)`,
      }}
    />
  );
}

function PcRectButton({
  testId,
  icon,
  iconStrokeWidth,
  caption,
  title,
  onClick,
}: {
  testId: string;
  icon: IconName;
  iconStrokeWidth?: number;
  caption: string;
  title: string;
  onClick: () => void;
}) {
  return (
    <button type="button" className="pc-rect-btn" data-testid={testId} onClick={onClick}>
      <Filigree stroke={RECT_FILIGREE} />
      <span className="pc-rect-icon-card">
        <Icon name={icon} size={22} strokeWidth={iconStrokeWidth} />
      </span>
      <span className="pc-rect-texts">
        <span className="pc-rect-caption">{caption}</span>
        <span className="pc-rect-title">{title}</span>
      </span>
    </button>
  );
}

export function PcLobbyPanel({
  bundleCount,
  pendingCount,
  inboxPendingCount = 0,
  updateAvailable = false,
  onNavigate,
}: Omit<LobbyViewProps, 'storage'>) {
  return (
    <section className="contents" data-testid="pc-lobby-panel">
      <div className="pc-major-grid">
        <button
          type="button"
          className="pc-major-tile tile-royal"
          data-testid="pc-nav-upload"
          onClick={() => onNavigate('upload')}
        >
          <Filigree stroke={ROYAL_FILIGREE} />
          <PcTileGlow color="rgba(252,232,178,0.22)" />
          <TransferIcon upward className="pc-major-icon" />
          <span className="caption">UPLOAD</span>
          <span className="title">업로드</span>
        </button>
        <div className="relative">
          <button
            type="button"
            className="pc-major-tile tile-pearl"
            data-testid="pc-nav-download"
            onClick={() => onNavigate('download')}
          >
            <Filigree stroke={PEARL_FILIGREE} />
            <PcTileGlow color="rgba(212,165,74,0.18)" />
            <TransferIcon upward={false} className="pc-major-icon" />
            <span className="caption text-[#9e6d17]">DOWNLOAD</span>
            <span className="title">다운로드</span>
          </button>
          <span
            className="badge-download badge-float pointer-events-none"
            data-testid="pc-download-badge"
          >
            {bundleCount}
          </span>
        </div>
      </div>

      <div className={`pc-secondary-row${isDesktop ? ' pc-secondary-three' : ''}`}>
        <div className="pc-rect-btn-wrap">
          <PcRectButton
            testId="pc-nav-direct"
            icon="send"
            caption="DIRECT"
            title="직접 전송"
            onClick={() => onNavigate('direct')}
          />
        </div>
        {isDesktop ? (
          <>
            <div className="pc-rect-btn-wrap">
              <PcRectButton
                testId="pc-nav-inbox"
                icon="inbox"
                caption="INBOX"
                title="수신함"
                onClick={() => onNavigate('inbox')}
              />
              {inboxPendingCount > 0 && (
                <span
                  className="badge-rose badge-float pc-rect-count pointer-events-none"
                  aria-label={`아직 안 받은 전송 ${inboxPendingCount}건`}
                  data-testid="pc-inbox-badge"
                >
                  {inboxPendingCount}
                </span>
              )}
            </div>
            <div className="pc-rect-btn-wrap">
              <PcRectButton
                testId="pc-nav-settings"
                icon="settings"
                caption="SETTINGS"
                title="설정"
                onClick={() => onNavigate('settings')}
              />
              {updateAvailable && (
                <span
                  className="desk-update-dot"
                  aria-label="새 업데이트 있음"
                  data-testid="pc-update-dot"
                />
              )}
            </div>
          </>
        ) : (
          <div className="pc-rect-btn-wrap">
            <PcRectButton
              testId="pc-nav-devices"
              icon="smartphone"
              caption="DEVICES"
              title="기기 관리"
              onClick={() => onNavigate('devices')}
            />
            {pendingCount > 0 && (
              <span
                className="badge-rose badge-float pointer-events-none"
                data-testid="pc-pending-badge"
              >
                {pendingCount}
              </span>
            )}
          </div>
        )}
      </div>
    </section>
  );
}

export function MobileLobbyTop({
  bundleCount,
  storage,
  onNavigate,
}: Omit<LobbyViewProps, 'pendingCount'>) {
  return (
    <div className="contents" data-testid="mobile-lobby-top">
      <div className="relative z-10 flex items-center gap-[10px] px-4">
        <PrivatePill testId="mobile-private-badge" />
        <div className="frosted-panel storage-bar min-w-0 flex-1" data-testid="mobile-storage-gauge">
          <StorageUsage storage={storage} />
        </div>
      </div>
      <div className="relative z-10 grid grid-cols-2 gap-3 px-4 pt-[14px]">
        <button
          type="button"
          className="menu-tile compact tile-royal"
          data-testid="mobile-nav-upload"
          onClick={() => onNavigate('upload')}
        >
          <Filigree stroke={ROYAL_FILIGREE} />
          <TransferIcon upward className="tile-icon" />
          <span className="caption">UPLOAD</span>
          <span className="title">업로드</span>
        </button>
        <div className="relative">
          <button
            type="button"
            className="menu-tile compact tile-pearl"
            data-testid="mobile-nav-download"
            onClick={() => onNavigate('download')}
          >
            <Filigree stroke={PEARL_FILIGREE} />
            <TransferIcon upward={false} className="tile-icon" />
            <span className="caption">DOWNLOAD</span>
            <span className="title">다운로드</span>
          </button>
          <span
            className="badge-download badge-float pointer-events-none"
            data-testid="mobile-download-badge"
          >
            {bundleCount}
          </span>
        </div>
      </div>
      <div className="mobile-secondary-row">
        <PcRectButton
          testId="mobile-nav-direct"
          icon="send"
          iconStrokeWidth={1.8}
          caption="DIRECT"
          title="직접 전송"
          onClick={() => onNavigate('direct')}
        />
      </div>
    </div>
  );
}
