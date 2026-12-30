import type { HTMLAttributes, ReactNode } from 'react';
import { useIsMobileViewport } from '../hooks/useIsMobileViewport';
import { Icon } from './Icon';

interface PanelFrameProps
  extends Pick<HTMLAttributes<HTMLElement>, 'onDragOver' | 'onDragLeave' | 'onDrop'> {
  testId: string;
  title: string;
  /** After the title. */
  beside?: ReactNode;
  onBackHome: () => void;
  onRefresh?: () => void;
  refreshing?: boolean;
  children?: ReactNode;
  /** Takes the place of the whole title row. */
  headerReplacement?: ReactNode;
  /** Buttons before the refresh button. */
  headerActions?: ReactNode;
  /** Row between the title row and the scrolling body. */
  beforeScroll?: ReactNode;
  /** Bar fixed below the scrolling body on mobile. */
  mobileFooter?: ReactNode;
  /** Bar fixed below the scrolling body on PC. */
  pcFooter?: ReactNode;
  /** Takes the place of the scrolling body on PC. */
  customBody?: ReactNode;
  /** Pages of the tabs, which take the place of the scrolling body on mobile and PC. */
  slideBody?: ReactNode;
  /** Class of the scrolling body. */
  bodyClass?: string;
  /** Test id placed on the scrolling body. */
  bodyTestId?: string;
}

/** Title row and scrolling body shared by the upload, download and device screens. */
export function PanelFrame({
  testId,
  title,
  beside,
  onBackHome,
  onRefresh,
  refreshing = false,
  children,
  headerReplacement,
  headerActions,
  beforeScroll,
  mobileFooter,
  pcFooter,
  customBody,
  slideBody,
  bodyClass = '',
  bodyTestId,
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
  const actions = headerActions ? (
    <div className="header-actions">
      {headerActions}
      {refreshButton}
    </div>
  ) : (
    refreshButton
  );

  if (isMobile) {
    return (
      <section className="mobile-panel" data-testid={testId} {...dropHandlers}>
        <header className="inner-header">
          {headerReplacement ?? (
            <>
              {backButton}
              <div className="flex min-w-0 flex-1 items-center gap-2">
                <h1 className="inner-title shrink-0">{title}</h1>
                {beside}
              </div>
              {actions}
            </>
          )}
        </header>
        {beforeScroll}
        {/* The same depth as on PC, so that turning a phone keeps an open preview playing. */}
        {slideBody ?? (
          <div className="mobile-panel-body">
            <div className={`inner-scroll ${bodyClass}`} data-testid={bodyTestId}>
              {children}
            </div>
          </div>
        )}
        {mobileFooter}
      </section>
    );
  }

  return (
    <section className="pc-panel-card" data-testid={testId} {...dropHandlers}>
      <header className="pc-panel-head">
        {headerReplacement ?? (
          <>
            <div className="pc-panel-title-row">
              {backButton}
              <h1 className="pc-panel-title">{title}</h1>
              {beside}
            </div>
            {actions}
          </>
        )}
      </header>
      {beforeScroll}
      {slideBody ?? customBody ?? (
        <div className="pc-panel-body">
          <div className={`pc-panel-scroll ${bodyClass}`} data-testid={bodyTestId}>
            {children}
          </div>
        </div>
      )}
      {pcFooter}
    </section>
  );
}
