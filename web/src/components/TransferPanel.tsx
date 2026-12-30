import { useEffect, useState } from 'react';
import type { DialogueEntry } from '../assets/ariel';
import type { DesktopState } from '../desktop/bridge';
import { useInbox } from '../desktop/InboxPanel';
import { useIsMobileViewport } from '../hooks/useIsMobileViewport';
import { PanelFrame } from './PanelFrame';
import type { PanelCommonProps } from './panelTypes';
import {
  ShareListPanel,
  sharesDialogue,
  useShareList,
  useShares,
  type SharesState,
} from './ShareListPanel';
import { TabSlide } from './TabSlide';

type TransferTab = 'share' | 'receive';
const TABS: TransferTab[] = ['share', 'receive'];

interface TransferPanelProps extends Pick<PanelCommonProps, 'onBackHome' | 'onAnnounceStatus'> {
  /** Only the desktop app receives transfers, so only it has two tabs. */
  desktopState: DesktopState | null;
  /** The line that goes with the list on the screen. */
  onDialogueChange: (line: DialogueEntry) => void;
  /** Another list was opened, which ends what was announced about the one before. */
  onTabChange: () => void;
}

/** The links to bundles, and in the desktop app the transfers sent to this computer. */
export function TransferPanel({
  desktopState,
  onDialogueChange,
  onTabChange,
  ...common
}: TransferPanelProps) {
  const canLoad = desktopState === null || desktopState.status === 'APPROVED';
  const online = desktopState?.online ?? true;
  const pendingCount = canLoad ? (desktopState?.pending.length ?? 0) : 0;
  const [tab, setTab] = useState<TransferTab>(() =>
    online && pendingCount > 0 ? 'receive' : 'share',
  );
  const shares = useShares(canLoad, online);

  const { expr, text } = sharesDialogue(shares);
  useEffect(() => {
    if (tab === 'share') onDialogueChange({ expr, text });
  }, [expr, onDialogueChange, tab, text]);

  if (desktopState === null) {
    return <ShareListPanel {...common} shares={shares} canLoad={canLoad} />;
  }
  return (
    <DesktopTransferPanel
      {...common}
      state={desktopState}
      shares={shares}
      canLoad={canLoad}
      pendingCount={pendingCount}
      tab={tab}
      onPickTab={(next) => {
        if (tab === next) return;
        onTabChange();
        setTab(next);
      }}
      onDialogueChange={onDialogueChange}
    />
  );
}

function DesktopTransferPanel({
  state,
  shares,
  canLoad,
  pendingCount,
  tab,
  onPickTab,
  onBackHome,
  onAnnounceStatus,
  onDialogueChange,
}: Omit<TransferPanelProps, 'desktopState' | 'onTabChange'> & {
  state: DesktopState;
  shares: SharesState;
  canLoad: boolean;
  pendingCount: number;
  tab: TransferTab;
  onPickTab: (tab: TransferTab) => void;
}) {
  const isMobile = useIsMobileViewport();
  const shareList = useShareList({ shares, onAnnounceStatus });
  const inbox = useInbox({
    state,
    onAnnounceStatus,
    onDialogueChange,
    active: tab === 'receive',
  });

  const tabButton = (id: TransferTab, label: string, count: number) => (
    <button
      type="button"
      role="tab"
      className={`filter-tab ${tab === id ? 'active' : ''}`}
      aria-selected={tab === id}
      data-testid={`transfer-tab-${id}`}
      onClick={() => onPickTab(id)}
    >
      {label}
      {count > 0 && <span className="count">{count}</span>}
    </button>
  );
  const refreshShares = canLoad ? () => void shares.load() : undefined;

  return (
    <>
      <PanelFrame
        testId={tab === 'receive' ? 'desk-inbox-panel' : 'transfer-panel'}
        title="전송 목록"
        onBackHome={onBackHome}
        onRefresh={tab === 'receive' ? inbox.onRefresh : refreshShares}
        refreshing={tab === 'receive' ? inbox.refreshing : shares.refreshing}
        beforeScroll={
          <div className="transfer-tabs" role="tablist">
            {tabButton('share', '공유', tab === 'share' && shares.loading ? 0 : shares.items.length)}
            {tabButton('receive', '수신', tab === 'receive' && inbox.loading ? 0 : pendingCount)}
          </div>
        }
        slideBody={
          <TabSlide
            activeIndex={TABS.indexOf(tab)}
            onPick={(index) => onPickTab(TABS[index]!)}
            scrollClass={`${isMobile ? 'inner-scroll' : 'pc-panel-scroll'} inbox-list`}
            pages={[
              { key: 'share', content: shareList.body },
              { key: 'receive', content: inbox.body, scrollTestId: 'desk-inbox-list' },
            ]}
          />
        }
      />
      {/* Outside of the pages, whose transform would hold them back from covering the screen. */}
      {shareList.dialogs}
      {inbox.preview}
    </>
  );
}
