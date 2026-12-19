import { Send } from 'lucide-react';
import { useEffect } from 'react';
import { PORTRAIT_ASSETS, STANDING_ASSETS, preloadCharacterAssets } from '../assets/ariel';
import type { CharacterStageProps } from './panelTypes';

export function PcCharacterStage({ dialogue, onTapCharacter }: CharacterStageProps) {
  useEffect(() => {
    preloadCharacterAssets();
  }, []);

  return (
    <aside className="relative hidden h-full w-full select-none md:flex md:flex-col md:items-center md:justify-end">
      {/* Standing-anchored wrapper so speech bubble always sits right above Ariel's halo across FHD/QHD */}
      <div className="relative inline-flex items-end justify-center">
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
          className="ariel-bubble absolute bottom-[calc(100%+calc(14px*var(--pc-scale)))] left-[24%] z-20 w-max min-w-[calc(168px*var(--pc-scale))] max-w-[calc(440px*var(--pc-scale))] cursor-pointer rounded-[calc(18px*var(--pc-scale))] px-[calc(18px*var(--pc-scale))] py-[calc(14px*var(--pc-scale))] text-left transition-transform active:scale-[0.99]"
        >
          <div className="text-[calc(10px*var(--pc-scale))] font-extrabold leading-none tracking-[0.16em] text-[#9E6C18]">
            ARIEL
          </div>
          <p className="mt-[calc(5px*var(--pc-scale))] text-[calc(14px*var(--pc-scale))] font-medium leading-relaxed text-[#2E232B]">
            {dialogue.text}
          </p>
          <span
            aria-hidden="true"
            className="absolute -bottom-[7px] left-[calc(56px*var(--pc-scale))] h-3 w-3 rotate-45 border-r border-b border-[rgba(206,162,78,0.5)] bg-[#FFFEFB]"
          />
        </div>

        <button
          type="button"
          onClick={onTapCharacter}
          data-testid="pc-ariel-standing-btn"
          aria-label="아리엘과 대화하기"
          className="group relative z-10 -mb-[calc(16px*var(--pc-scale))] flex h-[clamp(500px,68vh,calc(760px*var(--pc-scale)))] cursor-pointer items-end justify-center border-0 bg-transparent p-0 focus:outline-none"
        >
          <span
            data-testid="pc-ariel-standing-float"
            className="ariel-standing-float flex h-full items-end justify-center"
          >
            <img
              src={STANDING_ASSETS[dialogue.expr]}
              alt="아리엘 스탠딩"
              data-expr={dialogue.expr}
              draggable={false}
              className="h-full w-auto object-contain object-bottom transition-transform duration-200 group-hover:scale-[1.01] group-active:scale-[0.99]"
            />
          </span>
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
  useEffect(() => {
    preloadCharacterAssets();
  }, []);

  return (
    <div className="relative mt-2 flex flex-1 items-end justify-start pt-4 md:hidden">
      {/* Standing-anchored bubble directly above Ariel's halo */}
      <div className="relative inline-flex items-end">
        <button
          type="button"
          onClick={onTapCharacter}
          data-testid="mobile-lobby-bubble"
          className="ariel-bubble absolute bottom-[calc(100%+10px)] left-3 z-20 w-max min-w-[144px] max-w-[calc(100vw-48px)] cursor-pointer rounded-2xl px-4 py-2.5 text-left transition-transform active:scale-[0.99]"
        >
          <div className="text-[10px] font-extrabold leading-none tracking-[0.16em] text-[#9E6C18]">
            ARIEL
          </div>
          <p className="mt-1 text-[13.5px] font-medium leading-relaxed text-[#2E232B]">
            {dialogue.text}
          </p>
          <span
            aria-hidden="true"
            className="absolute -bottom-[7px] left-12 h-3 w-3 rotate-45 border-r border-b border-[rgba(206,162,78,0.5)] bg-[#FFFEFB]"
          />
        </button>

        <button
          type="button"
          onClick={onTapCharacter}
          data-testid="mobile-ariel-standing-btn"
          aria-label="아리엘과 대화하기"
          className="relative z-10 -mb-3 -ml-1 flex h-[min(50vh,410px)] max-w-[78vw] shrink-0 aspect-[700/1024] cursor-pointer items-end justify-start border-0 bg-transparent p-0 focus:outline-none active:scale-[0.99]"
        >
          <span
            data-testid="mobile-ariel-standing-float"
            className="ariel-standing-float flex h-full w-full items-end justify-start"
          >
            <img
              src={STANDING_ASSETS[dialogue.expr]}
              alt="아리엘 스탠딩"
              data-expr={dialogue.expr}
              draggable={false}
              className="h-full w-full object-contain object-bottom"
            />
          </span>
        </button>
      </div>

      {/* Mobile Web Plan A: floating translucent dark-glass circular Direct Transfer button */}
      {onOpenDirect && (
        <div className="absolute right-0 bottom-7 z-20 flex flex-col items-center gap-3.5">
          <button
            type="button"
            onClick={onOpenDirect}
            data-testid="mobile-nav-direct"
            className="flex cursor-pointer flex-col items-center gap-1.5 border-0 bg-transparent p-0 transition-transform active:scale-95"
          >
            <span className="ariel-side-action-circle relative flex h-[44px] w-[44px] items-center justify-center rounded-full text-[#FFFAF0]">
              <span className="flex h-5 w-5 -translate-x-[1px] translate-y-[1px] items-center justify-center">
                <Send className="h-[19px] w-[19px]" strokeWidth={1.9} />
              </span>
            </span>
            <span className="ariel-side-action-label text-[10.5px] font-bold leading-none text-[#3A2D36]">
              직접 전송
            </span>
          </button>
        </div>
      )}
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
            draggable={false}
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
          <p className="mt-0.5 text-[13px] font-medium leading-snug text-[#2E232B]">
            {dialogue.text}
          </p>
        </button>
      </div>
    </div>
  );
}
