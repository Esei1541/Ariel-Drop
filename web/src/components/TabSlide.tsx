import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from 'react';

const AXIS_LOCK_PX = 8;
const SWIPE_THRESHOLD_PX = 42;
const EDGE_DAMPING = 0.22;
/** The click after a swipe comes right behind the end of its pointer. */
const CLICK_SUPPRESS_MS = 40;
const NO_SWIPE_SELECTOR =
  '[data-file-rail="true"], input, textarea, select, a, [data-no-tab-swipe]';

export interface TabSlidePage {
  key: string;
  content: ReactNode;
  /** Test id placed on the scrolling body of the page. */
  scrollTestId?: string;
}

interface TabSlideProps {
  /** One page for each tab, in the order of the tabs. */
  pages: TabSlidePage[];
  activeIndex: number;
  onPick: (index: number) => void;
  /** Class of the scrolling body in each page. */
  scrollClass: string;
  /** Off by default, so that a mouse can select text. */
  allowMouseSwipe?: boolean;
  /** Starts each tab at its top right before it slides into view. */
  resetScrollOnEnter?: boolean;
}

/** The pages of a tabbed screen side by side. Picking a tab or swiping slides to its page. */
export function TabSlide({
  pages,
  activeIndex,
  onPick,
  scrollClass,
  allowMouseSwipe = false,
  resetScrollOnEnter = false,
}: TabSlideProps) {
  /** How far the pages are dragged, null while no swipe moves them. */
  const [swipeOffset, setSwipeOffset] = useState<number | null>(null);
  const stopSwipeRef = useRef<(() => void) | null>(null);
  const allowClickRef = useRef<(() => void) | null>(null);
  const scrollRefs = useRef<(HTMLDivElement | null)[]>([]);
  const prevIndexRef = useRef(activeIndex);
  const latestRef = useRef({ pageCount: pages.length, onPick, resetScrollOnEnter });
  latestRef.current = { pageCount: pages.length, onPick, resetScrollOnEnter };

  useLayoutEffect(() => {
    if (resetScrollOnEnter && activeIndex !== prevIndexRef.current) {
      const incoming = scrollRefs.current[activeIndex];
      if (incoming) incoming.scrollTop = 0;
    }
    prevIndexRef.current = activeIndex;
  }, [activeIndex, resetScrollOnEnter]);

  // A swipe belongs to the page it started on.
  useEffect(
    () => () => {
      stopSwipeRef.current?.();
      setSwipeOffset(null);
    },
    [activeIndex],
  );
  useEffect(() => () => allowClickRef.current?.(), []);

  /** Keeps the click that ends a swipe away from the button or card under it. */
  const suppressNextClick = () => {
    allowClickRef.current?.();
    const stopClick = (event: MouseEvent) => {
      event.stopPropagation();
      event.preventDefault();
      allow();
    };
    const timer = window.setTimeout(() => allow(), CLICK_SUPPRESS_MS);
    const allow = () => {
      window.clearTimeout(timer);
      window.removeEventListener('click', stopClick, true);
      allowClickRef.current = null;
    };
    window.addEventListener('click', stopClick, true);
    allowClickRef.current = allow;
  };

  const handlePointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!event.isPrimary || event.button !== 0) return;
    if (event.pointerType === 'mouse' && !allowMouseSwipe) return;
    const viewport = event.currentTarget;
    const target = event.target as Element;
    // Events of dialogs opened by a page come here through React, though they lie outside.
    if (!viewport.contains(target) || target.closest(NO_SWIPE_SELECTOR)) return;
    stopSwipeRef.current?.();

    const { pointerId, clientX: startX, clientY: startY } = event;
    const { width } = viewport.getBoundingClientRect();
    const scale = viewport.offsetWidth > 0 && width > 0 ? width / viewport.offsetWidth : 1;
    let locked = false;
    let offset = 0;
    const resetNeighbors = new Set<number>();

    const onMove = (move: PointerEvent) => {
      if (move.pointerId !== pointerId) return;
      const dx = move.clientX - startX;
      const dy = move.clientY - startY;
      if (!locked) {
        // The first axis to pass the limit decides between a swipe and scrolling the page.
        if (Math.max(Math.abs(dx), Math.abs(dy)) < AXIS_LOCK_PX) return;
        if (Math.abs(dy) >= Math.abs(dx)) {
          stop();
          return;
        }
        locked = true;
      }
      offset = dx / scale;
      if (latestRef.current.resetScrollOnEnter && offset !== 0) {
        const neighbor = activeIndex + (offset < 0 ? 1 : -1);
        if (neighbor >= 0 && neighbor < latestRef.current.pageCount && !resetNeighbors.has(neighbor)) {
          resetNeighbors.add(neighbor);
          const scroller = scrollRefs.current[neighbor];
          if (scroller) scroller.scrollTop = 0;
        }
      }
      const pastEdge =
        (activeIndex === 0 && offset > 0) ||
        (activeIndex === latestRef.current.pageCount - 1 && offset < 0);
      setSwipeOffset(pastEdge ? offset * EDGE_DAMPING : offset);
    };
    const onEnd = (end: PointerEvent) => {
      if (end.pointerId !== pointerId) return;
      stop();
      if (!locked) return;
      setSwipeOffset(null);
      suppressNextClick();
      if (end.type !== 'pointerup' || Math.abs(offset) < SWIPE_THRESHOLD_PX) return;
      const next = activeIndex + (offset < 0 ? 1 : -1);
      if (next >= 0 && next < latestRef.current.pageCount) latestRef.current.onPick(next);
    };
    const stop = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onEnd);
      window.removeEventListener('pointercancel', onEnd);
      stopSwipeRef.current = null;
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onEnd);
    window.addEventListener('pointercancel', onEnd);
    stopSwipeRef.current = stop;
  };

  const swiping = swipeOffset !== null;
  const position = `${activeIndex * -100}%`;
  return (
    <div
      className={`tab-slide-viewport ${allowMouseSwipe ? 'swipe-pointer' : ''} ${swiping ? 'swiping' : ''}`}
      onPointerDown={handlePointerDown}
      onScroll={(event) => {
        // Only the track moves the pages. A card that scrolls itself into view must not.
        event.currentTarget.scrollLeft = 0;
      }}
    >
      <div
        className={`tab-slide-track ${swiping ? 'no-transition' : ''}`}
        style={{
          transform: swiping
            ? `translateX(calc(${position} + ${swipeOffset}px))`
            : `translateX(${position})`,
        }}
      >
        {pages.map(({ key, content, scrollTestId }, index) => {
          const isActive = index === activeIndex;
          return (
            <div
              key={key}
              className="tab-slide-page"
              data-active={isActive ? 'true' : 'false'}
              aria-hidden={isActive ? undefined : true}
              inert={!isActive}
            >
              <div
                ref={(el) => {
                  scrollRefs.current[index] = el;
                }}
                className={scrollClass}
                data-testid={scrollTestId}
              >
                {content}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
