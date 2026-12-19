import { ShieldCheck, Smartphone } from 'lucide-react';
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
    <header className="relative z-20 mx-auto flex w-full max-w-[calc(1680px*var(--pc-scale))] items-center justify-between px-4 pt-3.5 pb-2 md:h-[calc(82px*var(--pc-scale))] md:px-[clamp(28px,3.8vw,calc(76px*var(--pc-scale)))] md:py-0">
      <div className="flex items-center gap-3.5">
        <button
          type="button"
          onClick={onGoHome}
          className="inline-flex cursor-pointer items-baseline gap-0.5 text-left focus:outline-none"
          aria-label="ARIELDROP 홈으로 이동"
        >
          <span className="text-[22px] font-extrabold tracking-[0.06em] text-[#2E232B] md:text-[calc(27px*var(--pc-scale))]">
            ARIEL
          </span>
          <span className="ariel-logo-drop text-[22px] font-extrabold tracking-[0.06em] md:text-[calc(27px*var(--pc-scale))]">
            DROP
          </span>
        </button>

        <span className="hidden items-center gap-1.5 rounded-full border border-[rgba(206,162,78,0.42)] bg-white/85 px-[calc(12px*var(--pc-scale))] text-[calc(11.5px*var(--pc-scale))] font-semibold leading-none text-[#9E6D17] md:inline-flex md:h-[calc(30px*var(--pc-scale))]">
          <ShieldCheck className="h-[calc(13px*var(--pc-scale))] w-[calc(13px*var(--pc-scale))] shrink-0 text-[#C6902C]" />
          <span className="leading-none">Private</span>
        </span>
      </div>

      {/* PC: frosted storage card with STORAGE label */}
      <div
        data-testid="pc-storage-gauge"
        className="ariel-panel hidden w-[calc(330px*var(--pc-scale))] flex-col gap-1.5 rounded-[calc(15px*var(--pc-scale))] px-[calc(16px*var(--pc-scale))] py-[calc(10px*var(--pc-scale))] md:flex"
      >
        <div className="flex items-center justify-between gap-3">
          <span className="text-[calc(10.5px*var(--pc-scale))] font-extrabold tracking-[0.14em] text-[#9E6C18]">
            STORAGE
          </span>
          <span className="text-[calc(12px*var(--pc-scale))] font-semibold tabular-nums text-[#6F5F6B]">
            {storage ? `${formatBytes(usedBytes)} / ${formatBytes(maxBytes)}` : '용량 확인 중'}
          </span>
        </div>
        <div
          className="h-[calc(6px*var(--pc-scale))] w-full overflow-hidden rounded-full bg-[#EFE5D2]"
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

      {/* Mobile: single device management pill with centered text alignment */}
      <div className="relative flex md:hidden">
        <button
          type="button"
          onClick={onOpenDevices}
          data-testid="mobile-header-devices-btn"
          className="ariel-tile-champagne inline-flex h-[32px] cursor-pointer items-center justify-center gap-1.5 rounded-full px-3.5 text-xs font-semibold leading-none transition-all"
        >
          <Smartphone className="h-3.5 w-3.5 shrink-0 text-[#9E6D17]" />
          <span className="inline-block leading-none">기기 관리</span>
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
