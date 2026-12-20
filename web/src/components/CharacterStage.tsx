import type { KeyboardEvent } from 'react';
import { PORTRAIT_ASSETS, STANDING_ASSETS } from '../assets/ariel';
import { Icon } from './Icon';
import type { CharacterStageProps } from './panelTypes';

function tapProps(onTap: () => void) {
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
  onTapCharacter: () => void;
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
  onOpenDirect,
}: CharacterStageProps) {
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
      {onOpenDirect && (
        <div className="lobby-side-actions">
          <button
            type="button"
            className="side-action-btn"
            data-testid="mobile-nav-direct"
            onClick={onOpenDirect}
          >
            <span className="side-action-circle">
              <span className="side-action-icon-wrap optical-send">
                <Icon name="send" size={19} />
              </span>
            </span>
            <span className="side-action-label">직접 전송</span>
          </button>
        </div>
      )}
    </div>
  );
}

export function MobilePortraitDock({ dialogue, onTapCharacter }: CharacterStageProps) {
  return (
    <div className="portrait-dock" data-testid="mobile-portrait-dock">
      <button
        type="button"
        className="portrait-circle"
        data-testid="mobile-portrait-btn"
        aria-label="아리엘과 대화하기"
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
  );
}
