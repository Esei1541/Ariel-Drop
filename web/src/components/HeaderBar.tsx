import type { ReactNode } from 'react';
import type { StorageStats } from '../types/api';
import { formatStorageUsage, getStoragePercent } from '../utils/format';
import { Icon } from './Icon';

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

export function StorageUsage({ storage }: { storage: StorageStats | null }) {
  const percent = getStoragePercent(storage?.usedBytes ?? 0, storage?.maxBytes ?? 0);
  return (
    <>
      <div className="storage-row">
        <span className="storage-label">STORAGE</span>
        <span className="storage-value">
          {storage ? formatStorageUsage(storage.usedBytes, storage.maxBytes) : '용량 확인 중'}
        </span>
      </div>
      <div
        className="gauge-track"
        role="progressbar"
        aria-valuenow={Math.round(percent)}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-label="저장 공간 사용량"
      >
        <div className="gauge-fill" style={{ width: `${percent}%` }} />
      </div>
    </>
  );
}

export function PcHeader({
  storage,
  onGoHome,
  status = <PrivatePill testId="pc-private-badge" />,
}: {
  storage: StorageStats | null;
  onGoHome: () => void;
  status?: ReactNode;
}) {
  return (
    <header className="pc-header">
      <div className="flex items-center gap-[14px]">
        <Logo onGoHome={onGoHome} />
        {status}
      </div>
      <div className="pc-storage-box" data-testid="pc-storage-gauge">
        <StorageUsage storage={storage} />
      </div>
    </header>
  );
}

export function MobileTitleBar({
  pendingCount,
  onGoHome,
  onOpenDevices,
}: {
  pendingCount: number;
  onGoHome: () => void;
  onOpenDevices: () => void;
}) {
  return (
    <header className="ariel-titlebar">
      <Logo onGoHome={onGoHome} />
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
    </header>
  );
}
