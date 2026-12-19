import { Download, ShieldCheck, Smartphone, Upload } from 'lucide-react';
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
      className="ariel-panel flex h-full min-h-[520px] flex-col justify-between rounded-[28px] p-7 lg:p-10"
    >
      <div className="flex items-center justify-between border-b border-[rgba(206,162,78,0.22)] pb-4">
        <span className="text-xs font-bold tracking-[0.22em] text-[#9E6C18]">LOBBY</span>
        <span className="inline-flex items-center gap-1.5 rounded-full border border-[rgba(206,162,78,0.42)] bg-white/80 px-3 py-1 text-xs font-semibold text-[#6F5F6B]">
          <ShieldCheck className="h-3.5 w-3.5 text-[#C6902C]" />
          <span>Private</span>
        </span>
      </div>

      <div className="my-auto grid grid-cols-2 gap-6 py-6">
        <button
          type="button"
          onClick={() => onNavigate('upload')}
          data-testid="pc-nav-upload"
          className="ariel-tile-royal relative flex min-h-[220px] cursor-pointer flex-col items-start justify-between overflow-hidden rounded-[24px] p-7 text-left transition-all lg:p-8"
        >
          <FiligreeCorner position="top-left" tone="light" />
          <FiligreeCorner position="bottom-right" tone="light" />
          <div className="flex h-12 w-12 items-center justify-center rounded-2xl border border-[#FFF8E0]/45 bg-white/15">
            <Upload className="h-6 w-6 text-[#FFFDF8]" />
          </div>
          <div>
            <div className="text-[11px] font-bold tracking-[0.22em] text-[#FFF4D6]/90">UPLOAD</div>
            <div className="mt-1 text-2xl font-bold tracking-tight text-[#FFFDF8]">업로드</div>
          </div>
        </button>

        <div className="relative">
          <button
            type="button"
            onClick={() => onNavigate('download')}
            data-testid="pc-nav-download"
            className="ariel-tile-champagne relative flex h-full min-h-[220px] w-full cursor-pointer flex-col items-start justify-between overflow-hidden rounded-[24px] p-7 text-left transition-all lg:p-8"
          >
            <FiligreeCorner position="top-left" tone="gold" />
            <FiligreeCorner position="bottom-right" tone="gold" />
            <div className="flex h-12 w-12 items-center justify-center rounded-2xl border border-[rgba(206,162,78,0.42)] bg-[#FFF8E7]">
              <Download className="h-6 w-6 text-[#9E6D17]" />
            </div>
            <div>
              <div className="text-[11px] font-bold tracking-[0.22em] text-[#9E6C18]">DOWNLOAD</div>
              <div className="mt-1 text-2xl font-bold tracking-tight text-[#2E232B]">다운로드</div>
            </div>
          </button>

          <span
            data-testid="pc-download-badge"
            className="ariel-badge-download pointer-events-none absolute -top-2 -right-2 z-10 inline-flex h-6 min-w-6 items-center justify-center rounded-full px-2 text-xs font-bold leading-none tabular-nums"
          >
            {bundleCount}
          </span>
        </div>
      </div>

      <div className="flex items-center justify-end border-t border-[rgba(206,162,78,0.22)] pt-4">
        <div className="relative">
          <button
            type="button"
            onClick={() => onNavigate('devices')}
            data-testid="pc-nav-devices"
            className="ariel-tile-champagne inline-flex cursor-pointer items-center gap-2 rounded-2xl px-5 py-3 text-sm font-semibold transition-all"
          >
            <Smartphone className="h-4 w-4 text-[#9E6D17]" />
            <span>기기 관리</span>
          </button>
          {pendingCount > 0 && (
            <span
              data-testid="pc-pending-badge"
              className="ariel-badge-pending pointer-events-none absolute -top-2 -right-2 z-10 inline-flex h-6 min-w-6 items-center justify-center rounded-full px-2 text-xs font-bold leading-none tabular-nums"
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
    <div data-testid="mobile-lobby-top" className="flex flex-col gap-3 md:hidden">
      {/* Status row: Private badge left, storage gauge right */}
      <div className="flex items-center justify-between gap-3">
        <span
          data-testid="mobile-private-badge"
          className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-[rgba(206,162,78,0.45)] bg-white/90 px-3 py-1 text-xs font-semibold text-[#6F5F6B]"
        >
          <ShieldCheck className="h-3.5 w-3.5 text-[#C6902C]" />
          <span>Private</span>
        </span>

        <div
          data-testid="mobile-storage-gauge"
          className="flex min-w-0 flex-1 max-w-[220px] flex-col items-end gap-1"
        >
          <span className="text-[11px] font-medium tabular-nums text-[#6F5F6B]">
            {storage ? `${formatBytes(usedBytes)} / ${formatBytes(maxBytes)}` : '용량 확인 중'}
          </span>
          <div
            className="h-2 w-full overflow-hidden rounded-full bg-[#EFE5D2]"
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
      </div>

      {/* Top 2-column menu */}
      <div className="grid grid-cols-2 gap-3 pt-1">
        <button
          type="button"
          onClick={() => onNavigate('upload')}
          data-testid="mobile-nav-upload"
          className="ariel-tile-royal relative flex min-h-[104px] cursor-pointer flex-col items-start justify-between overflow-hidden rounded-2xl p-4 text-left transition-all"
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
            className="ariel-tile-champagne relative flex h-full min-h-[104px] w-full cursor-pointer flex-col items-start justify-between overflow-hidden rounded-2xl p-4 text-left transition-all"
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
