import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';

interface FileRailProps {
  children: ReactNode;
  testId?: string;
  /** Pass item count or key string so fade recalculates whenever children change. */
  itemCount?: number;
  /** Increment to scroll the rail to its end after appending new files. */
  scrollToEndSignal?: number;
}

const FADE_THRESHOLD_PX = 6;
const PC_FADE_WIDTH_PX = 48;
const MOBILE_FADE_WIDTH_PX = 34;
const DRAG_CLICK_SUPPRESS_PX = 5;

function computeMask(left: number, remaining: number, maxFade: number): string {
  const fadeL = left <= FADE_THRESHOLD_PX ? 0 : Math.min(maxFade, Math.round(left));
  const fadeR =
    remaining <= FADE_THRESHOLD_PX ? 0 : Math.min(maxFade, Math.round(remaining));

  if (fadeL === 0 && fadeR === 0) return 'none';
  if (fadeL > 0 && fadeR > 0) {
    return `linear-gradient(90deg, transparent 0px, #000 ${fadeL}px, #000 calc(100% - ${fadeR}px), transparent 100%)`;
  }
  if (fadeL > 0) {
    return `linear-gradient(90deg, transparent 0px, #000 ${fadeL}px, #000 100%)`;
  }
  return `linear-gradient(90deg, #000 0px, #000 calc(100% - ${fadeR}px), transparent 100%)`;
}

/**
 * Shared horizontal file list rail with:
 * - Dynamic edge fade-out mask ONLY on directions that actually have more scrollable content
 *   (pure opaque #000 endpoints at start/end and when non-overflowing)
 * - Window-tracked mouse drag scrolling (never drops when pointer leaves the rail)
 * - Vertical wheel -> horizontal scroll translation until the rail reaches its end
 * - End spacer (::after) so the final card's right border is never clipped
 */
export function FileRail({
  children,
  testId,
  itemCount = 0,
  scrollToEndSignal = 0,
}: FileRailProps) {
  const railRef = useRef<HTMLUListElement>(null);
  const [maskImage, setMaskImage] = useState<string>('none');
  const [dragging, setDragging] = useState(false);
  const suppressClickRef = useRef(false);

  const updateFade = useCallback(() => {
    const el = railRef.current;
    if (!el) return;
    const maxScroll = Math.max(0, el.scrollWidth - el.clientWidth);
    if (maxScroll <= FADE_THRESHOLD_PX) {
      setMaskImage('none');
      return;
    }
    const left = el.scrollLeft;
    const remaining = maxScroll - left;
    const maxFade = el.closest('.screen-pc') ? PC_FADE_WIDTH_PX : MOBILE_FADE_WIDTH_PX;
    setMaskImage(computeMask(left, remaining, maxFade));
  }, []);

  useEffect(() => {
    updateFade();
    const raf = typeof requestAnimationFrame === 'function' ? requestAnimationFrame(updateFade) : 0;
    const el = railRef.current;
    if (!el) return () => { if (raf) cancelAnimationFrame(raf); };

    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver === 'function') {
      ro = new ResizeObserver(() => updateFade());
      ro.observe(el);
    }
    window.addEventListener('resize', updateFade);
    return () => {
      if (raf) cancelAnimationFrame(raf);
      ro?.disconnect();
      window.removeEventListener('resize', updateFade);
    };
  }, [updateFade, itemCount]);

  useEffect(() => {
    if (scrollToEndSignal <= 0) return;
    const el = railRef.current;
    if (!el) return;
    el.scrollLeft = el.scrollWidth;
    updateFade();
  }, [scrollToEndSignal, updateFade]);

  useEffect(() => {
    const el = railRef.current;
    if (!el) return;

    let active = false;
    let startX = 0;
    let startScrollLeft = 0;
    let scale = 1;
    let moved = false;

    const onPointerDown = (event: PointerEvent) => {
      if (event.pointerType !== 'mouse' || event.button !== 0) return;
      if (el.scrollWidth <= el.clientWidth + 1) return;
      const target = event.target as HTMLElement | null;
      if (target?.closest('a, input, textarea, [data-rail-no-drag="true"]')) return;
      active = true;
      moved = false;
      startX = event.clientX;
      startScrollLeft = el.scrollLeft;
      const rect = el.getBoundingClientRect();
      scale = el.offsetWidth > 0 && rect.width > 0 ? rect.width / el.offsetWidth : 1;
      setDragging(true);
    };

    const onPointerMove = (event: PointerEvent) => {
      if (!active) return;
      const dx = (event.clientX - startX) / (scale || 1);
      if (Math.abs(dx) > DRAG_CLICK_SUPPRESS_PX) {
        moved = true;
      }
      if (moved) {
        el.scrollLeft = startScrollLeft - dx;
        updateFade();
      }
    };

    const onPointerUp = () => {
      if (!active) return;
      active = false;
      setDragging(false);
      if (moved) {
        suppressClickRef.current = true;
        window.setTimeout(() => {
          suppressClickRef.current = false;
        }, 0);
      }
    };

    // Native listener: React registers wheel as passive, which would also scroll the panel behind.
    const onWheel = (event: WheelEvent) => {
      if (Math.abs(event.deltaY) <= Math.abs(event.deltaX)) return;
      const before = el.scrollLeft;
      el.scrollLeft += event.deltaY;
      if (el.scrollLeft === before) return;
      updateFade();
      event.preventDefault();
    };

    el.addEventListener('wheel', onWheel, { passive: false });
    el.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);
    window.addEventListener('pointercancel', onPointerUp);

    return () => {
      el.removeEventListener('wheel', onWheel);
      el.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('pointercancel', onPointerUp);
    };
  }, [updateFade]);

  return (
    <ul
      ref={railRef}
      data-testid={testId}
      data-file-rail="true"
      onScroll={updateFade}
      onClickCapture={(event) => {
        if (suppressClickRef.current) {
          event.preventDefault();
          event.stopPropagation();
        }
      }}
      style={
        maskImage === 'none'
          ? undefined
          : { maskImage, WebkitMaskImage: maskImage }
      }
      className={`file-rail ${dragging ? 'dragging' : ''}`}
    >
      {children}
    </ul>
  );
}
