import { PORTRAIT_ASSETS, STANDING_ASSETS } from '../assets/ariel';
import type { CharacterStageProps } from './panelTypes';

export function PcCharacterStage({ dialogue, onTapCharacter }: CharacterStageProps) {
  return (
    <aside className="relative hidden h-full w-[358px] shrink-0 select-none md:flex md:flex-col md:justify-end lg:w-[404px]">
      <div
        role="button"
        tabIndex={0}
        onClick={onTapCharacter}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            onTapCharacter();
          }
        }}
        data-testid="pc-speech-bubble"
        className="ariel-bubble absolute top-6 left-12 right-3 z-20 max-w-[304px] cursor-pointer rounded-2xl px-4 py-3 text-left transition-transform active:scale-[0.99] lg:left-16 lg:max-w-[324px]"
      >
        <div className="text-[11px] font-bold tracking-[0.18em] text-[#9E6C18]">ARIEL</div>
        <p
          key={dialogue.text}
          className="ariel-line-enter mt-1 text-[14px] font-medium leading-relaxed text-[#2E232B]"
        >
          {dialogue.text}
        </p>
        <span
          aria-hidden="true"
          className="absolute -bottom-2 left-8 h-3.5 w-3.5 rotate-45 border-r border-b border-[rgba(206,162,78,0.5)] bg-[#FFFEFB]"
        />
      </div>

      <button
        type="button"
        onClick={onTapCharacter}
        data-testid="pc-ariel-standing-btn"
        aria-label="아리엘과 대화하기"
        className="ariel-standing-float group absolute -bottom-3 left-3 z-10 flex w-[308px] max-h-[calc(100%-132px)] cursor-pointer items-end justify-start focus:outline-none lg:left-4 lg:w-[348px]"
      >
        <img
          src={STANDING_ASSETS[dialogue.expr]}
          alt="아리엘 스탠딩"
          data-expr={dialogue.expr}
          className="h-auto max-h-full w-full object-contain object-bottom drop-shadow-[0_14px_24px_rgba(120,86,28,0.16)] transition-transform duration-200 group-hover:scale-[1.01] group-active:scale-[0.99]"
        />
      </button>
    </aside>
  );
}

export function MobileLobbyCharacter({ dialogue, onTapCharacter }: CharacterStageProps) {
  return (
    <div className="relative mt-2 flex flex-1 flex-col items-start justify-end gap-4 pt-2 md:hidden">
      <button
        type="button"
        onClick={onTapCharacter}
        data-testid="mobile-lobby-bubble"
        className="ariel-bubble relative z-20 min-w-[144px] max-w-[88%] shrink-0 self-start cursor-pointer rounded-2xl px-4 py-2.5 text-left transition-transform active:scale-[0.99]"
      >
        <div className="text-[10px] font-bold tracking-[0.18em] text-[#9E6C18]">ARIEL</div>
        <p
          key={dialogue.text}
          className="ariel-line-enter mt-0.5 text-[13.5px] font-medium leading-relaxed text-[#2E232B]"
        >
          {dialogue.text}
        </p>
        <span
          aria-hidden="true"
          className="absolute -bottom-2 left-7 h-3.5 w-3.5 rotate-45 border-r border-b border-[rgba(206,162,78,0.5)] bg-[#FFFEFB]"
        />
      </button>

      <button
        type="button"
        onClick={onTapCharacter}
        data-testid="mobile-ariel-standing-btn"
        aria-label="아리엘과 대화하기"
        className="relative z-10 -mb-3 -ml-1 flex h-[min(48vh,386px)] max-w-[78vw] shrink-0 aspect-[700/1024] cursor-pointer items-end justify-start focus:outline-none active:scale-[0.99]"
      >
        <span
          data-testid="mobile-ariel-standing-float"
          className="ariel-standing-float flex h-full w-full items-end justify-start"
        >
          <img
            src={STANDING_ASSETS[dialogue.expr]}
            alt="아리엘 스탠딩"
            data-expr={dialogue.expr}
            className="h-full w-full object-contain object-bottom drop-shadow-[0_12px_20px_rgba(120,86,28,0.14)]"
          />
        </span>
      </button>
    </div>
  );
}

export function MobilePortraitDock({ dialogue, onTapCharacter }: CharacterStageProps) {
  return (
    <div
      data-testid="mobile-portrait-dock"
      className="fixed inset-x-0 bottom-0 z-30 border-t border-[rgba(206,162,78,0.38)] bg-[#FFFEFC]/95 px-3.5 py-2.5 backdrop-blur-md md:hidden"
    >
      <div className="mx-auto flex max-w-xl items-center gap-3">
        <button
          type="button"
          onClick={onTapCharacter}
          data-testid="mobile-portrait-btn"
          aria-label="아리엘과 대화하기"
          className="h-[62px] w-[62px] shrink-0 cursor-pointer overflow-hidden rounded-full border-2 border-[#D4A54A] bg-[#FFFDF9] shadow-[0_6px_16px_-6px_rgba(145,104,34,0.4)] focus:outline-none active:scale-95"
        >
          <img
            src={PORTRAIT_ASSETS[dialogue.expr]}
            alt="아리엘 프로필"
            data-expr={dialogue.expr}
            className="h-full w-full object-cover"
          />
        </button>

        <button
          type="button"
          onClick={onTapCharacter}
          data-testid="mobile-dock-bubble"
          className="ariel-bubble relative min-w-0 flex-1 cursor-pointer rounded-2xl px-3.5 py-2 text-left transition-transform active:scale-[0.99]"
        >
          <span
            aria-hidden="true"
            className="absolute top-1/2 -left-1.5 h-3 w-3 -translate-y-1/2 rotate-45 border-b border-l border-[rgba(206,162,78,0.5)] bg-[#FFFEFB]"
          />
          <div className="text-[10px] font-bold tracking-[0.18em] text-[#9E6C18]">ARIEL</div>
          <p
            key={dialogue.text}
            className="ariel-line-enter mt-0.5 text-[13px] font-medium leading-snug text-[#2E232B]"
          >
            {dialogue.text}
          </p>
        </button>
      </div>
    </div>
  );
}
