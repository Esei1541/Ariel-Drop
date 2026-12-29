import type { StorageDto } from '../types/api';
import { Filigree, TransferIcon } from './Decor';
import { PrivatePill } from './HeaderBar';
import { Icon, type IconName } from './Icon';
import type { ActiveView } from './panelTypes';
import { StorageCard } from './StoragePicker';

interface LobbyViewProps {
  /** Bundles of the storage that were not on the download screen yet. */
  unseenCount: number;
  storages: StorageDto[];
  storage: StorageDto | null;
  onPickStorage: (id: string) => void;
  /** Desktop app: direct transfers that wait for an answer. */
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

function UnseenBadge({ count, testId }: { count: number; testId: string }) {
  return (
    count > 0 && (
      <span
        className="badge-download badge-float pointer-events-none"
        aria-label={`미확인 다운로드 ${count}건`}
        data-testid={testId}
      >
        {count}
      </span>
    )
  );
}

export function PcLobbyPanel({
  unseenCount,
  inboxPendingCount = 0,
  updateAvailable = false,
  onNavigate,
}: Omit<LobbyViewProps, 'storages' | 'storage' | 'onPickStorage'>) {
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
          <UnseenBadge count={unseenCount} testId="pc-download-badge" />
        </div>
      </div>

      <div className="pc-secondary-row pc-secondary-three">
        <div className="pc-rect-btn-wrap">
          <PcRectButton
            testId="pc-nav-direct"
            icon="send"
            caption="DIRECT"
            title="직접 전송"
            onClick={() => onNavigate('direct')}
          />
        </div>
        <div className="pc-rect-btn-wrap">
          <PcRectButton
            testId="pc-nav-transfers"
            icon="arrowLeftRight"
            caption="TRANSFER"
            title="전송 목록"
            onClick={() => onNavigate('transfers')}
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
      </div>
    </section>
  );
}

/** Round button in the lower right corner of a lobby. */
export function SideActionButton({
  testId,
  icon,
  iconSize = 20,
  label,
  pendingCount = 0,
  badgeLabel,
  badgeTestId = 'pc-pending-badge',
  updateAvailable = false,
  onClick,
}: {
  testId: string;
  icon: IconName;
  iconSize?: number;
  label: string;
  /** Devices waiting for approval, or transfers waiting for an answer. */
  pendingCount?: number;
  badgeLabel?: string;
  badgeTestId?: string;
  updateAvailable?: boolean;
  onClick: () => void;
}) {
  return (
    <button type="button" className="side-action-btn" data-testid={testId} onClick={onClick}>
      <span className="side-action-circle">
        <span className="side-action-icon-wrap">
          <Icon name={icon} size={iconSize} />
        </span>
        {pendingCount > 0 && (
          <span
            className="side-action-count-badge badge-rose"
            aria-label={badgeLabel ?? `승인 대기 ${pendingCount}건`}
            data-testid={badgeTestId}
          >
            {pendingCount}
          </span>
        )}
        {updateAvailable && (
          <span
            className="side-action-update-dot"
            aria-label="새 업데이트 있음"
            data-testid="mobile-update-dot"
          />
        )}
      </span>
      <span className="side-action-label">{label}</span>
    </button>
  );
}

/** Corner of the PC lobby in a browser. The desktop app does not manage devices. */
export function PcLobbyCorner({
  pendingCount,
  onOpenDevices,
}: {
  pendingCount: number;
  onOpenDevices: () => void;
}) {
  return (
    <div className="lobby-side-actions">
      <SideActionButton
        testId="pc-nav-devices"
        icon="smartphone"
        iconSize={22}
        label="기기 관리"
        pendingCount={pendingCount}
        onClick={onOpenDevices}
      />
    </div>
  );
}

export function MobileLobbyTop({
  unseenCount,
  storages,
  storage,
  onPickStorage,
  onNavigate,
  showPrivate = true,
}: LobbyViewProps & { showPrivate?: boolean }) {
  return (
    <div className="contents" data-testid="mobile-lobby-top">
      <div className="mobile-lobby-storage relative z-10 flex items-center gap-[10px] px-4">
        {showPrivate && <PrivatePill testId="mobile-private-badge" />}
        <div className="min-w-0 flex-1">
          <StorageCard
            className="frosted-panel storage-bar"
            testId="mobile-storage-gauge"
            storages={storages}
            storage={storage}
            onPick={onPickStorage}
          />
        </div>
      </div>
      <div className="mobile-lobby-grid relative z-10 grid grid-cols-2 gap-3 px-4 pt-[14px]">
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
          <UnseenBadge count={unseenCount} testId="mobile-download-badge" />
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
