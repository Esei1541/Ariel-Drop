import type { ReactNode } from 'react';
import { useIsMobileViewport } from '../hooks/useIsMobileViewport';

interface ListCenterProps {
  title: string;
  /** Shows the spinner above the title. */
  loading?: boolean;
  testId?: string;
  children?: ReactNode;
}

/** Fills the space a list leaves empty with a message in its middle. */
export function ListCenter({ title, loading = false, testId, children }: ListCenterProps) {
  const isMobile = useIsMobileViewport();
  return (
    <div
      className={`list-center ${loading ? 'loading' : ''} ${isMobile ? 'inner-card' : ''}`}
      role={loading ? 'status' : undefined}
      data-testid={testId}
    >
      {loading && <div aria-hidden="true" className="direct-spinner" />}
      <div className="list-center-title">{title}</div>
      {children}
    </div>
  );
}
