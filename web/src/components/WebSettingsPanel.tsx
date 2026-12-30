import { DeskFrame } from '../desktop/DeskFrame';
import { QualityTabs } from './QualityTabs';
import { SettingsTabs, useSettingsTab } from './SettingsTabs';
import { ShareSettingsCard, type ShareSettingsCardProps } from './ShareSettingsCard';
import { SnsSettingsCard } from './SnsSettingsCard';
import { StorageSettingsCard, type StorageSettingsCardProps } from './StorageSettingsCard';

/** Settings of the web page. The desktop app has a screen of its own. */
export function WebSettingsPanel({
  onBackHome,
  onAnnounceStatus,
  focusShareAddress,
  ...storageProps
}: StorageSettingsCardProps & ShareSettingsCardProps & { onBackHome: () => void }) {
  const { tab, pickTab, focusAddress } = useSettingsTab(focusShareAddress);
  return (
    <DeskFrame
      testId="web-settings-panel"
      title="설정"
      onBackHome={onBackHome}
      tabs={<SettingsTabs tabs={['general', 'server']} active={tab} onPick={pickTab} />}
      bodyKey={tab}
    >
      {tab === 'server' ? (
        <>
          <StorageSettingsCard {...storageProps} />
          <ShareSettingsCard onAnnounceStatus={onAnnounceStatus} focusShareAddress={focusAddress} />
          <SnsSettingsCard onAnnounceStatus={onAnnounceStatus} />
        </>
      ) : (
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
      )}
    </DeskFrame>
  );
}
