import { ArrowLeft, RotateCw } from 'lucide-react';
import type { ReactNode } from 'react';

interface PanelHeaderProps {
  title: string;
  onBackHome: () => void;
  badge?: ReactNode;
  onRefresh?: () => void;
  refreshing?: boolean;
}

export function PanelHeader({
  title,
  onBackHome,
  badge,
  onRefresh,
  refreshing = false,
}: PanelHeaderProps) {
  return (
    <header className="flex items-center gap-1.5 border-b border-[rgba(206,162,78,0.22)] pb-3.5">
      <button
        type="button"
        onClick={onBackHome}
        data-testid="panel-back-home-btn"
        aria-label="홈으로"
        title="홈으로"
        className="-ml-2 inline-flex h-10 w-10 shrink-0 cursor-pointer items-center justify-center rounded-full text-[#8A5E14] transition-colors hover:bg-[#F9EED4]/70"
      >
        <ArrowLeft className="h-[18px] w-[18px]" />
      </button>
      <h2 className="m-0 text-lg font-bold leading-none tracking-tight text-[#2E232B]">{title}</h2>
      {badge}
      {onRefresh && (
        <button
          type="button"
          onClick={onRefresh}
          disabled={refreshing}
          data-testid="panel-refresh-btn"
          aria-label="새로고침"
          title="새로고침"
          className="-mr-2 ml-auto inline-flex h-10 w-10 shrink-0 cursor-pointer items-center justify-center rounded-full text-[#8A5E14] transition-colors hover:bg-[#F9EED4]/70 disabled:cursor-not-allowed disabled:opacity-50"
        >
          <RotateCw className={`h-[18px] w-[18px] ${refreshing ? 'animate-spin' : ''}`} />
        </button>
      )}
    </header>
  );
}
