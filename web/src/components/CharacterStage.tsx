import type { KeyboardEvent } from 'react';
import { PORTRAIT_ASSETS, STANDING_ASSETS } from '../assets/ariel';
import { SideActionButton } from './LobbyView';
import type { CharacterStageProps } from './panelTypes';

function tapProps(onTap: (() => void) | undefined) {
  if (onTap === undefined) return {};
  return {
    role: 'button',
    tabIndex: 0,
    onClick: onTap,
    onKeyDown: (event: KeyboardEvent) => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        onTap();
      }
    },
  };
}

function LobbyBubble({
  testId,
  text,
  onTapCharacter,
}: {
  testId: string;
  text: string;
  onTapCharacter?: () => void;
}) {
  return (
    <div className="speech-bubble-lobby" data-testid={testId} {...tapProps(onTapCharacter)}>
      <div className="speech-bubble-label">ARIEL</div>
      <p className="speech-bubble-text">{text}</p>
    </div>
  );
}

export function PcCharacterStage({ dialogue, onTapCharacter }: CharacterStageProps) {
  return (
    <aside className="pc-char-col">
      <div className="ariel-standing-anchor">
        <div className="pc-lobby-bubble">
          <LobbyBubble
            testId="pc-speech-bubble"
            text={dialogue.text}
            onTapCharacter={onTapCharacter}
          />
        </div>
        <button
          type="button"
          className="standing-btn"
          data-testid="pc-ariel-standing-btn"
          aria-label="아리엘과 대화하기"
          disabled={onTapCharacter === undefined}
          onClick={onTapCharacter}
        >
          <img
            className="pc-standing-img ariel-float"
            src={STANDING_ASSETS[dialogue.expr]}
            alt="아리엘 스탠딩"
            data-expr={dialogue.expr}
            draggable={false}
          />
        </button>
      </div>
    </aside>
  );
}

export function MobileLobbyCharacter({
  dialogue,
  onTapCharacter,
  onOpenTransfers,
  onOpenSettings,
  inboxPendingCount = 0,
  updateAvailable = false,
  locked = false,
}: CharacterStageProps & {
  onOpenTransfers: () => void;
  onOpenSettings: () => void;
  inboxPendingCount?: number;
  updateAvailable?: boolean;
  /** Desktop app without an approval. */
  locked?: boolean;
}) {
  return (
    <div className="mobile-lobby-stage">
      <div className="ariel-standing-anchor mobile-anchor">
        <div className="mobile-bubble-anchor">
          <LobbyBubble
            testId="mobile-lobby-bubble"
            text={dialogue.text}
            onTapCharacter={onTapCharacter}
          />
        </div>
        <button
          type="button"
          className="standing-btn"
          data-testid="mobile-ariel-standing-btn"
          aria-label="아리엘과 대화하기"
          disabled={onTapCharacter === undefined}
          onClick={onTapCharacter}
        >
          <img
            className="ariel-float"
            src={STANDING_ASSETS[dialogue.expr]}
            alt="아리엘 스탠딩"
            data-expr={dialogue.expr}
            draggable={false}
          />
        </button>
      </div>
      <div className="lobby-side-actions">
        <SideActionButton
          testId="mobile-nav-transfers"
          icon="arrowLeftRight"
          label="전송 목록"
          pendingCount={inboxPendingCount}
          badgeLabel={`아직 안 받은 전송 ${inboxPendingCount}건`}
          badgeTestId="mobile-inbox-badge"
          locked={locked}
          onClick={onOpenTransfers}
        />
        <SideActionButton
          testId="mobile-nav-settings"
          icon="settings"
          label="설정"
          updateAvailable={updateAvailable}
          locked={locked}
          onClick={onOpenSettings}
        />
      </div>
    </div>
  );
}

export function MobilePortraitDock({ dialogue, onTapCharacter }: CharacterStageProps) {
  return (
    <div className="portrait-dock" data-testid="mobile-portrait-dock">
      <div className="portrait-dock-inner">
        <button
          type="button"
          className="portrait-circle"
          data-testid="mobile-portrait-btn"
          aria-label="아리엘과 대화하기"
          disabled={onTapCharacter === undefined}
          onClick={onTapCharacter}
        >
          <img
            src={PORTRAIT_ASSETS[dialogue.expr]}
            alt="아리엘 프로필"
            data-expr={dialogue.expr}
            draggable={false}
          />
        </button>
        <div
          className="speech-bubble-dock"
          data-testid="mobile-dock-bubble"
          {...tapProps(onTapCharacter)}
        >
          <div className="speech-bubble-label">ARIEL</div>
          <p className="speech-bubble-text">{dialogue.text}</p>
        </div>
      </div>
    </div>
  );
}
