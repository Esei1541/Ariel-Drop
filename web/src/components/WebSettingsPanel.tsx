import { DeskFrame } from '../desktop/DeskFrame';
import { useIsMobileViewport } from '../hooks/useIsMobileViewport';
import { PanelFrame } from './PanelFrame';
import { QualityTabs } from './QualityTabs';
import { ShareSettingsCard, type ShareSettingsCardProps } from './ShareSettingsCard';
import { StorageSettingsCard, type StorageSettingsCardProps } from './StorageSettingsCard';

/** Settings of the web page. The desktop app has a screen of its own. */
export function WebSettingsPanel({
  onBackHome,
  onAnnounceStatus,
  focusShareAddress,
  ...storageProps
}: StorageSettingsCardProps & ShareSettingsCardProps & { onBackHome: () => void }) {
  const isMobile = useIsMobileViewport();
  const cards = (
    <>
      <div className="inner-card" data-testid="web-video-card">
        <div className="section-kicker">VIDEO STREAMING</div>
        <div className="web-quality-title">Wi-Fi / 유선 기본 화질</div>
        <QualityTabs scope="wifi" label="Wi-Fi / 유선 기본 화질" testIdPrefix="web-quality-wifi" />
        <div className="web-quality-divider" />
        <div className="web-quality-title">셀룰러 기본 화질</div>
        <QualityTabs scope="cellular" label="셀룰러 기본 화질" testIdPrefix="web-quality-cellular" />
      </div>
      <StorageSettingsCard {...storageProps} />
      <ShareSettingsCard {...{ onAnnounceStatus, focusShareAddress }} />
    </>
  );
  return isMobile ? (
    <PanelFrame testId="web-settings-panel" title="설정" onBackHome={onBackHome}>
      {cards}
    </PanelFrame>
  ) : (
    <DeskFrame testId="web-settings-panel" title="설정" onBackHome={onBackHome}>
      {cards}
    </DeskFrame>
  );
}
