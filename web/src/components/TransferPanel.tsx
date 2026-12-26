import { useEffect, useRef, useState } from 'react';
import type { DialogueEntry } from '../assets/ariel';
import type { DesktopState } from '../desktop/bridge';
import { InboxPanel } from '../desktop/InboxPanel';
import type { DirectTransferInboxResponse } from '../types/api';
import type { PanelCommonProps } from './panelTypes';
import { ShareListPanel, sharesDialogue, useShares } from './ShareListPanel';

type TransferTab = 'share' | 'receive';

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
  const [inboxLoading, setInboxLoading] = useState(canLoad);
  const inboxRef = useRef<DirectTransferInboxResponse | null>(null);
  const shares = useShares(canLoad, online);

  const { expr, text } = sharesDialogue(shares);
  useEffect(() => {
    if (tab === 'share') onDialogueChange({ expr, text });
  }, [expr, onDialogueChange, tab, text]);

  const tabButton = (id: TransferTab, label: string, count: number) => (
    <button
      type="button"
      role="tab"
      className={`filter-tab ${tab === id ? 'active' : ''}`}
      aria-selected={tab === id}
      data-testid={`transfer-tab-${id}`}
      onClick={() => {
        if (tab === id) return;
        onTabChange();
        setTab(id);
      }}
    >
      {label}
      {count > 0 && <span className="count">{count}</span>}
    </button>
  );
  const tabs = desktopState !== null && (
    <div className="transfer-tabs" role="tablist">
      {tabButton('share', '공유', tab === 'share' && shares.loading ? 0 : shares.items.length)}
      {tabButton('receive', '수신', tab === 'receive' && inboxLoading ? 0 : pendingCount)}
    </div>
  );

  return tab === 'receive' && desktopState !== null ? (
    <InboxPanel
      {...common}
      state={desktopState}
      tabs={tabs}
      answerRef={inboxRef}
      onDialogueChange={onDialogueChange}
      onLoadingChange={setInboxLoading}
    />
  ) : (
    <ShareListPanel {...common} shares={shares} canLoad={canLoad} tabs={tabs} />
  );
}
