import { DeskFrame } from '../desktop/DeskFrame';
import { useIsMobileViewport } from '../hooks/useIsMobileViewport';
import { QualityTabs } from './QualityTabs';
import { SettingsTabs, useSettingsTab, type SettingsTab } from './SettingsTabs';
import { ShareSettingsCard, type ShareSettingsCardProps } from './ShareSettingsCard';
import { SnsSettingsCard } from './SnsSettingsCard';
import { StorageSettingsCard, type StorageSettingsCardProps } from './StorageSettingsCard';
import { TabSlide } from './TabSlide';

const TABS: SettingsTab[] = ['general', 'server'];

/** Settings of the web page. The desktop app has a screen of its own. */
export function WebSettingsPanel({
  onBackHome,
  onAnnounceStatus,
  focusShareAddress,
  ...storageProps
}: StorageSettingsCardProps & ShareSettingsCardProps & { onBackHome: () => void }) {
  const isMobile = useIsMobileViewport();
  const { tab, pickTab, focusAddress } = useSettingsTab(focusShareAddress);
  const asksForAddress = focusAddress && tab === 'server';
  const pick = (next: SettingsTab) => {
    if (next !== tab) pickTab(next);
  };
  return (
    <DeskFrame
      testId="web-settings-panel"
      title="설정"
      onBackHome={onBackHome}
      tabs={<SettingsTabs tabs={TABS} active={tab} onPick={pick} />}
      slideBody={
        <TabSlide
          activeIndex={TABS.indexOf(tab)}
          onPick={(index) => pick(TABS[index]!)}
          scrollClass={isMobile ? 'inner-scroll desk-mobile-scroll' : 'desk-panel-body'}
          resetScrollOnEnter
          pages={[
            {
              key: 'general',
              content: (
                <div className="inner-card" data-testid="web-video-card">
                  <div className="section-kicker">VIDEO STREAMING</div>
                  <div className="web-quality-title">Wi-Fi / 유선 기본 화질</div>
                  <QualityTabs
                    scope="wifi"
                    label="Wi-Fi / 유선 기본 화질"
                    testIdPrefix="web-quality-wifi"
                  />
                  <div className="web-quality-divider" />
                  <div className="web-quality-title">셀룰러 기본 화질</div>
                  <QualityTabs
                    scope="cellular"
                    label="셀룰러 기본 화질"
                    testIdPrefix="web-quality-cellular"
                  />
                </div>
              ),
            },
            {
              key: 'server',
              content: (
                <>
                  <StorageSettingsCard {...storageProps} />
                  <ShareSettingsCard
                    onAnnounceStatus={onAnnounceStatus}
                    focusShareAddress={asksForAddress}
                    active={tab === 'server'}
                  />
                  <SnsSettingsCard
                    onAnnounceStatus={onAnnounceStatus}
                    active={tab === 'server'}
                  />
                </>
              ),
            },
          ]}
        />
      }
    />
  );
}
