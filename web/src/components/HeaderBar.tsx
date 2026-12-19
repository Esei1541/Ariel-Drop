import { Smartphone } from 'lucide-react';
import type { StorageStats } from '../types/api';
import { formatBytes, getStoragePercent } from '../utils/format';

interface HeaderBarProps {
  storage: StorageStats | null;
  pendingCount: number;
  onGoHome: () => void;
  onOpenDevices: () => void;
}

export function HeaderBar({
  storage,
  pendingCount,
  onGoHome,
  onOpenDevices,
}: HeaderBarProps) {
  const usedBytes = storage?.usedBytes ?? 0;
  const maxBytes = storage?.maxBytes ?? 0;
  const percent = getStoragePercent(usedBytes, maxBytes);

  return (
    <header className="relative z-20 mx-auto flex w-full max-w-[1220px] items-center justify-between px-4 pt-3.5 pb-2 md:px-7 md:pt-5 md:pb-3">
      <button
        type="button"
        onClick={onGoHome}
        className="inline-flex items-baseline gap-0.5 text-left focus:outline-none cursor-pointer"
        aria-label="ARIELDROP 홈으로 이동"
      >
        <span className="text-[22px] font-extrabold tracking-[0.14em] text-[#2E232B] md:text-[26px]">
          ARIEL
        </span>
        <span className="ariel-logo-drop text-[22px] font-extrabold tracking-[0.14em] md:text-[26px]">
          DROP
        </span>
      </button>

      {/* PC: storage gauge only (no duplicate device button in top bar) */}
      <div
        data-testid="pc-storage-gauge"
        className="ariel-panel hidden items-center gap-3.5 rounded-full px-4 py-2 md:flex"
      >
        <span className="text-xs font-semibold tabular-nums text-[#6F5F6B]">
          {storage ? `${formatBytes(usedBytes)} / ${formatBytes(maxBytes)}` : '용량 확인 중'}
        </span>
        <div
          className="h-2 w-36 overflow-hidden rounded-full bg-[#EFE5D2] lg:w-44"
          role="progressbar"
          aria-valuenow={Math.round(percent)}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-label="저장 공간 사용량"
        >
          <div
            className="ariel-gauge-fill h-full rounded-full transition-[width] duration-300"
            style={{ width: `${percent}%` }}
          />
        </div>
      </div>

      {/* Mobile: single device management button with pending badge when > 0 */}
      <div className="relative flex md:hidden">
        <button
          type="button"
          onClick={onOpenDevices}
          data-testid="mobile-header-devices-btn"
          className="ariel-tile-champagne inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-semibold cursor-pointer transition-all"
        >
          <Smartphone className="h-3.5 w-3.5 text-[#9E6D17]" />
          <span>기기 관리</span>
        </button>
        {pendingCount > 0 && (
          <span
            data-testid="mobile-pending-badge"
            className="ariel-badge-pending absolute -top-2 -right-2 z-10 inline-flex h-6 min-w-6 items-center justify-center rounded-full px-1.5 text-[11px] font-bold leading-none tabular-nums"
          >
            {pendingCount}
          </span>
        )}
      </div>
    </header>
  );
}
