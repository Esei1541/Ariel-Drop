import type { ReactNode } from 'react';
import { Icon } from '../components/Icon';
import type { DesktopState } from './bridge';

type ConnectionLabel = { label: string; dot: string };

const CONNECTION_LABELS: Record<DesktopState['status'], ConnectionLabel> = {
  APPROVED: { label: '연결됨', dot: '' },
  PENDING: { label: '승인 대기', dot: 'gold' },
  REVOKED: { label: '차단됨', dot: 'rose' },
  UNREGISTERED: { label: '미연결', dot: 'grey' },
};

/** Header button with the connection state. It opens the connection screen. */
export function DesktopStatusPill({
  state,
  onOpen,
}: {
  state: DesktopState | null;
  onOpen: () => void;
}) {
  const shown = state && state.online ? state.status : 'UNREGISTERED';
  const { label, dot } = CONNECTION_LABELS[shown];
  return (
    <button
      type="button"
      className="status-pill desk-status"
      data-testid="desk-status-pill"
      onClick={onOpen}
    >
      <span className={`status-dot ${dot}`} />
      <span className="status-pill-text">{label}</span>
    </button>
  );
}

/** Leads a device that is not approved yet to the connection screen. */
export function UnapprovedCard({ onOpenConnection }: { onOpenConnection: () => void }) {
  return (
    <div className="inner-card desk-unapproved" data-testid="desk-unapproved-card">
      <div className="desk-title">기기 승인이 필요합니다</div>
      <button type="button" className="ariel-btn royal" onClick={onOpenConnection}>
        연결 화면으로 이동
      </button>
    </div>
  );
}

export function RoseNotice({ children }: { children: ReactNode }) {
  return (
    <div role="alert" className="notice-banner rose">
      {children}
    </div>
  );
}

/** Title row and body shared by the screens only the desktop app has. */
export function DeskFrame({
  testId,
  title,
  onBackHome,
  children,
}: {
  testId: string;
  title: string;
  onBackHome: () => void;
  children: ReactNode;
}) {
  return (
    <section className="pc-panel-card" data-testid={testId}>
      <header className="desk-panel-head">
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
        <h1>{title}</h1>
      </header>
      <div className="desk-panel-body">{children}</div>
    </section>
  );
}
