import type { HTMLAttributes, ReactNode } from 'react';
import { useIsMobileViewport } from '../hooks/useIsMobileViewport';
import { Icon } from './Icon';

interface PanelFrameProps
  extends Pick<HTMLAttributes<HTMLElement>, 'onDragOver' | 'onDragLeave' | 'onDrop'> {
  testId: string;
  title: string;
  badge?: number;
  onBackHome: () => void;
  onRefresh?: () => void;
  refreshing?: boolean;
  children: ReactNode;
  /** Bar fixed below the scrolling body on mobile. */
  mobileFooter?: ReactNode;
  /** Layer drawn over the body on PC. */
  overlay?: ReactNode;
  tight?: boolean;
}

/** Title row and scrolling body shared by the upload, download and device screens. */
export function PanelFrame({
  testId,
  title,
  badge,
  onBackHome,
  onRefresh,
  refreshing = false,
  children,
  mobileFooter,
  overlay,
  tight = false,
  ...dropHandlers
}: PanelFrameProps) {
  const isMobile = useIsMobileViewport();

  const backButton = (
    <button
      type="button"
      className="icon-btn-frameless"
      data-testid="panel-back-home-btn"
      aria-label="홈으로"
      title="홈으로"
      onClick={onBackHome}
    >
      <Icon name="arrowLeft" size={20} />
    </button>
  );
  const badgeView = badge !== undefined && (
    <span className="badge-download header-badge" data-testid="panel-count-badge">
      {badge}
    </span>
  );
  const refreshButton = onRefresh && (
    <button
      type="button"
      className="icon-btn-frameless"
      data-testid="panel-refresh-btn"
      aria-label="새로고침"
      title="새로고침"
      disabled={refreshing}
      onClick={onRefresh}
    >
      <Icon name="rotateCw" size={19} className={refreshing ? 'animate-spin' : ''} />
    </button>
  );

  if (isMobile) {
    return (
      <section className="mobile-panel" data-testid={testId} {...dropHandlers}>
        <header className="inner-header">
          {backButton}
          <div className="flex flex-1 items-center gap-2">
            <h1 className="inner-title">{title}</h1>
            {badgeView}
          </div>
          {refreshButton}
        </header>
        <div className="inner-scroll">{children}</div>
        {mobileFooter}
      </section>
    );
  }

  return (
    <section className="pc-panel-card" data-testid={testId} {...dropHandlers}>
      <header className="pc-panel-head">
        <div className="pc-panel-title-row">
          {backButton}
          <h1 className="pc-panel-title">{title}</h1>
          {badgeView}
        </div>
        {refreshButton}
      </header>
      <div className="pc-panel-body">
        <div className={`pc-panel-scroll ${tight ? 'tight' : ''}`}>{children}</div>
        {overlay}
      </div>
    </section>
  );
}
