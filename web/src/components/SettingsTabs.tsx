import { useState } from 'react';

export type SettingsTab = 'general' | 'shortcuts' | 'server';

const LABELS: Record<SettingsTab, string> = {
  general: '일반',
  shortcuts: '단축키',
  server: '서버',
};

/** The open tab of a settings screen, which starts at the server when an address is asked for. */
export function useSettingsTab(focusShareAddress = false) {
  const [tab, setTab] = useState<SettingsTab>(focusShareAddress ? 'server' : 'general');
  const [picked, setPicked] = useState(false);
  return {
    tab,
    pickTab: (next: SettingsTab) => {
      setPicked(true);
      setTab(next);
    },
    /** Coming back to the server tab by hand does not ask for the address again. */
    focusAddress: focusShareAddress && !picked,
  };
}

export function SettingsTabs({
  tabs,
  active,
  onPick,
}: {
  tabs: SettingsTab[];
  active: SettingsTab;
  onPick: (tab: SettingsTab) => void;
}) {
  return (
    <div
      className={`settings-tabs ${tabs.length === 3 ? 'cols-3' : ''}`}
      role="tablist"
      aria-label="설정 분류"
    >
      {tabs.map((tab) => (
        <button
          key={tab}
          type="button"
          role="tab"
          className={`filter-tab ${tab === active ? 'active' : ''}`}
          aria-selected={tab === active}
          data-testid={`settings-tab-${tab}`}
          onClick={() => onPick(tab)}
        >
          {LABELS[tab]}
        </button>
      ))}
    </div>
  );
}
