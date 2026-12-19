import { Download, Send, Smartphone, Upload } from 'lucide-react';
import type { StorageStats } from '../types/api';
import { formatBytes, getStoragePercent } from '../utils/format';
import { FiligreeCorner } from './CelestialBackdrop';
import type { ActiveView } from './panelTypes';

interface LobbyViewProps {
  bundleCount: number;
  pendingCount: number;
  storage: StorageStats | null;
  onNavigate: (view: Exclude<ActiveView, 'lobby'>) => void;
}

export function PcLobbyPanel({
  bundleCount,
  pendingCount,
  onNavigate,
}: Omit<LobbyViewProps, 'storage'>) {
  return (
    <section
      data-testid="pc-lobby-panel"
      className="flex h-full min-h-[520px] flex-col justify-center gap-[calc(20px*var(--pc-scale))] py-[calc(10px*var(--pc-scale))]"
    >
      {/* Top 2 large major tiles: Upload & Download */}
      <div className="grid grid-cols-2 gap-[calc(20px*var(--pc-scale))]">
        <button
          type="button"
          onClick={() => onNavigate('upload')}
          data-testid="pc-nav-upload"
          className="ariel-tile-royal relative flex min-h-[calc(248px*var(--pc-scale))] cursor-pointer flex-col items-start justify-between overflow-hidden rounded-[calc(24px*var(--pc-scale))] p-[calc(28px*var(--pc-scale))] text-left transition-all"
        >
          <FiligreeCorner position="top-left" tone="light" />
          <FiligreeCorner position="bottom-right" tone="light" />
          <div className="flex h-[calc(50px*var(--pc-scale))] w-[calc(50px*var(--pc-scale))] items-center justify-center rounded-[calc(16px*var(--pc-scale))] border border-[#FFF8E0]/45 bg-white/15">
            <Upload className="h-[calc(24px*var(--pc-scale))] w-[calc(24px*var(--pc-scale))] text-[#FFFDF8]" />
          </div>
          <div className="mt-[calc(24px*var(--pc-scale))]">
            <div className="text-[calc(12px*var(--pc-scale))] font-bold tracking-[0.18em] text-[#FFF4D6]/90">
              UPLOAD
            </div>
            <div className="mt-[calc(4px*var(--pc-scale))] text-[calc(28px*var(--pc-scale))] font-extrabold tracking-tight text-[#FFFDF8]">
              업로드
            </div>
          </div>
        </button>

        <div className="relative">
          <button
            type="button"
            onClick={() => onNavigate('download')}
            data-testid="pc-nav-download"
            className="ariel-tile-champagne relative flex h-full min-h-[calc(248px*var(--pc-scale))] w-full cursor-pointer flex-col items-start justify-between overflow-hidden rounded-[calc(24px*var(--pc-scale))] p-[calc(28px*var(--pc-scale))] text-left transition-all"
          >
            <FiligreeCorner position="top-left" tone="gold" />
            <FiligreeCorner position="bottom-right" tone="gold" />
            <div className="flex h-[calc(50px*var(--pc-scale))] w-[calc(50px*var(--pc-scale))] items-center justify-center rounded-[calc(16px*var(--pc-scale))] border border-[rgba(206,162,78,0.42)] bg-[#FFF8E7]">
              <Download className="h-[calc(24px*var(--pc-scale))] w-[calc(24px*var(--pc-scale))] text-[#9E6D17]" />
            </div>
            <div className="mt-[calc(24px*var(--pc-scale))]">
              <div className="text-[calc(12px*var(--pc-scale))] font-bold tracking-[0.18em] text-[#9E6C18]">
                DOWNLOAD
              </div>
              <div className="mt-[calc(4px*var(--pc-scale))] text-[calc(28px*var(--pc-scale))] font-extrabold tracking-tight text-[#2E232B]">
                다운로드
              </div>
            </div>
          </button>

          <span
            data-testid="pc-download-badge"
            className="ariel-badge-download pointer-events-none absolute -top-[calc(9px*var(--pc-scale))] -right-[calc(8px*var(--pc-scale))] z-10 inline-flex h-[calc(28px*var(--pc-scale))] min-w-[calc(28px*var(--pc-scale))] items-center justify-center rounded-full px-[calc(8px*var(--pc-scale))] text-[calc(12.5px*var(--pc-scale))] font-bold leading-none tabular-nums"
          >
            {bundleCount}
          </span>
        </div>
      </div>

      {/* Bottom right-aligned equal-weight horizontal rectangular buttons: Direct Transfer & Devices */}
      <div className="flex flex-wrap items-center justify-end gap-[calc(16px*var(--pc-scale))]">
        <div className="relative">
          <button
            type="button"
            onClick={() => onNavigate('direct')}
            data-testid="pc-nav-direct"
            className="ariel-pc-rect-btn relative inline-flex h-[calc(80px*var(--pc-scale))] min-w-[calc(234px*var(--pc-scale))] cursor-pointer items-center gap-[calc(15px*var(--pc-scale))] overflow-hidden rounded-[calc(19px*var(--pc-scale))] pr-[calc(24px*var(--pc-scale))] pl-[calc(16px*var(--pc-scale))] text-left transition-all"
          >
            <FiligreeCorner position="top-left" tone="gold" />
            <FiligreeCorner position="bottom-right" tone="gold" />
            <span className="flex h-[calc(46px*var(--pc-scale))] w-[calc(46px*var(--pc-scale))] shrink-0 items-center justify-center rounded-[calc(13px*var(--pc-scale))] border border-[rgba(206,162,78,0.34)] bg-[rgba(206,162,78,0.14)] text-[#9E6D17]">
              <Send className="h-[calc(22px*var(--pc-scale))] w-[calc(22px*var(--pc-scale))]" />
            </span>
            <span className="flex flex-col justify-center gap-[calc(3px*var(--pc-scale))]">
              <span className="text-[calc(10.5px*var(--pc-scale))] font-extrabold leading-none tracking-[0.16em] text-[#9E6D17]">
                DIRECT
              </span>
              <span className="text-[calc(18.5px*var(--pc-scale))] font-extrabold leading-tight tracking-tight text-[#2E232B]">
                직접 전송
              </span>
            </span>
          </button>
        </div>

        <div className="relative">
          <button
            type="button"
            onClick={() => onNavigate('devices')}
            data-testid="pc-nav-devices"
            className="ariel-pc-rect-btn relative inline-flex h-[calc(80px*var(--pc-scale))] min-w-[calc(234px*var(--pc-scale))] cursor-pointer items-center gap-[calc(15px*var(--pc-scale))] overflow-hidden rounded-[calc(19px*var(--pc-scale))] pr-[calc(24px*var(--pc-scale))] pl-[calc(16px*var(--pc-scale))] text-left transition-all"
          >
            <FiligreeCorner position="top-left" tone="gold" />
            <FiligreeCorner position="bottom-right" tone="gold" />
            <span className="flex h-[calc(46px*var(--pc-scale))] w-[calc(46px*var(--pc-scale))] shrink-0 items-center justify-center rounded-[calc(13px*var(--pc-scale))] border border-[rgba(206,162,78,0.34)] bg-[rgba(206,162,78,0.14)] text-[#9E6D17]">
              <Smartphone className="h-[calc(22px*var(--pc-scale))] w-[calc(22px*var(--pc-scale))]" />
            </span>
            <span className="flex flex-col justify-center gap-[calc(3px*var(--pc-scale))]">
              <span className="text-[calc(10.5px*var(--pc-scale))] font-extrabold leading-none tracking-[0.16em] text-[#9E6D17]">
                DEVICES
              </span>
              <span className="text-[calc(18.5px*var(--pc-scale))] font-extrabold leading-tight tracking-tight text-[#2E232B]">
                기기 관리
              </span>
            </span>
          </button>
          {pendingCount > 0 && (
            <span
              data-testid="pc-pending-badge"
              className="ariel-badge-pending pointer-events-none absolute -top-[calc(9px*var(--pc-scale))] -right-[calc(8px*var(--pc-scale))] z-10 inline-flex h-[calc(28px*var(--pc-scale))] min-w-[calc(28px*var(--pc-scale))] items-center justify-center rounded-full px-[calc(8px*var(--pc-scale))] text-[calc(12.5px*var(--pc-scale))] font-bold leading-none tabular-nums"
            >
              {pendingCount}
            </span>
          )}
        </div>
      </div>
    </section>
  );
}

export function MobileLobbyTop({
  bundleCount,
  storage,
  onNavigate,
}: Omit<LobbyViewProps, 'pendingCount'>) {
  const usedBytes = storage?.usedBytes ?? 0;
  const maxBytes = storage?.maxBytes ?? 0;
  const percent = getStoragePercent(usedBytes, maxBytes);

  return (
    <div data-testid="mobile-lobby-top" className="flex flex-col gap-3.5 md:hidden">
      {/* Frosted STORAGE card unified with Android app & PC web */}
      <div
        data-testid="mobile-storage-gauge"
        className="ariel-panel flex flex-col gap-2 rounded-2xl px-4 py-2.5"
      >
        <div className="flex items-center justify-between gap-2">
          <span className="text-[10.5px] font-extrabold tracking-[0.14em] text-[#9E6C18]">
            STORAGE
          </span>
          <span className="text-[11.5px] font-semibold tabular-nums text-[#6F5F6B]">
            {storage ? `${formatBytes(usedBytes)} / ${formatBytes(maxBytes)}` : '용량 확인 중'}
          </span>
        </div>
        <div
          className="h-[7px] w-full overflow-hidden rounded-full bg-[#EFE5D2]"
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

      {/* Top 2-column menu */}
      <div className="grid grid-cols-2 gap-3">
        <button
          type="button"
          onClick={() => onNavigate('upload')}
          data-testid="mobile-nav-upload"
          className="ariel-tile-royal relative flex min-h-[112px] cursor-pointer flex-col items-start justify-between overflow-hidden rounded-[22px] p-4 text-left transition-all"
        >
          <FiligreeCorner position="top-left" tone="light" />
          <FiligreeCorner position="bottom-right" tone="light" />
          <div className="flex h-8 w-8 items-center justify-center rounded-xl border border-[#FFF8E0]/45 bg-white/15">
            <Upload className="h-4 w-4 text-[#FFFDF8]" />
          </div>
          <div>
            <div className="text-[10px] font-bold tracking-[0.2em] text-[#FFF4D6]/90">UPLOAD</div>
            <div className="mt-0.5 text-lg font-bold tracking-tight text-[#FFFDF8]">업로드</div>
          </div>
        </button>

        <div className="relative">
          <button
            type="button"
            onClick={() => onNavigate('download')}
            data-testid="mobile-nav-download"
            className="ariel-tile-champagne relative flex h-full min-h-[112px] w-full cursor-pointer flex-col items-start justify-between overflow-hidden rounded-[22px] p-4 text-left transition-all"
          >
            <FiligreeCorner position="top-left" tone="gold" />
            <FiligreeCorner position="bottom-right" tone="gold" />
            <div className="flex h-8 w-8 items-center justify-center rounded-xl border border-[rgba(206,162,78,0.42)] bg-[#FFF8E7]">
              <Download className="h-4 w-4 text-[#9E6D17]" />
            </div>
            <div>
              <div className="text-[10px] font-bold tracking-[0.2em] text-[#9E6C18]">DOWNLOAD</div>
              <div className="mt-0.5 text-lg font-bold tracking-tight text-[#2E232B]">다운로드</div>
            </div>
          </button>

          <span
            data-testid="mobile-download-badge"
            className="ariel-badge-download pointer-events-none absolute -top-2 -right-2 z-10 inline-flex h-6 min-w-6 items-center justify-center rounded-full px-2 text-xs font-bold leading-none tabular-nums"
          >
            {bundleCount}
          </span>
        </div>
      </div>
    </div>
  );
}
