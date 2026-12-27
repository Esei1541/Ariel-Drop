import type { ReactNode } from 'react';
import type { StorageDto } from '../types/api';
import { Icon } from './Icon';
import { StorageCard } from './StoragePicker';

function Logo({ onGoHome }: { onGoHome: () => void }) {
  return (
    <button
      type="button"
      className="ariel-logo"
      aria-label="ARIELDROP 홈으로 이동"
      onClick={onGoHome}
    >
      ARIEL<span className="drop">DROP</span>
    </button>
  );
}

export function PrivatePill({ testId }: { testId: string }) {
  return (
    <span className="status-pill private" data-testid={testId}>
      <Icon name="shieldCheck" size={13} />
      <span className="status-pill-text">Private</span>
    </span>
  );
}

export function PcHeader({
  storages,
  storage,
  onPickStorage,
  onGoHome,
  status = <PrivatePill testId="pc-private-badge" />,
}: {
  storages: StorageDto[];
  storage: StorageDto | null;
  /** Only the lobby changes the storage here. */
  onPickStorage?: (id: string) => void;
  onGoHome: () => void;
  status?: ReactNode;
}) {
  return (
    <header className="pc-header">
      <div className="flex items-center gap-[14px]">
        <Logo onGoHome={onGoHome} />
        {status}
      </div>
      <div className="pc-storage-wrap">
        <StorageCard
          className="pc-storage-box"
          testId="pc-storage-gauge"
          storages={storages}
          storage={storage}
          onPick={onPickStorage}
        />
      </div>
    </header>
  );
}

export function MobileTitleBar({
  pendingCount,
  onGoHome,
  onOpenDevices,
  right,
}: {
  pendingCount: number;
  onGoHome: () => void;
  onOpenDevices: () => void;
  /** Desktop app replaces the device management pill with its connection status pill. */
  right?: ReactNode;
}) {
  return (
    <header className="ariel-titlebar">
      <Logo onGoHome={onGoHome} />
      {right ?? (
        <div className="relative">
          <button
            type="button"
            className="status-pill"
            data-testid="mobile-header-devices-btn"
            onClick={onOpenDevices}
          >
            <span className="text-[#9e6d17]">
              <Icon name="smartphone" size={14} />
            </span>
            <span className="status-pill-text">기기 관리</span>
          </button>
          {pendingCount > 0 && (
            <span
              className="badge-rose badge-float small pointer-events-none"
              data-testid="mobile-pending-badge"
            >
              {pendingCount}
            </span>
          )}
        </div>
      )}
    </header>
  );
}
