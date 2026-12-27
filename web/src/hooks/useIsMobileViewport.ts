import { useEffect, useState } from 'react';
import { isDesktop } from '../desktop/bridge';
import { FINE_POINTER_MEDIA_QUERY, MOBILE_MEDIA_QUERY } from '../utils/viewport';

function readMediaQuery(query: string): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  return window.matchMedia(query).matches;
}

function useMediaQueryMatch(query: string, skip = false): boolean {
  const [matches, setMatches] = useState<boolean>(() => (skip ? false : readMediaQuery(query)));

  useEffect(() => {
    if (skip || typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mql = window.matchMedia(query);
    const update = () => setMatches(mql.matches);
    update();
    mql.addEventListener('change', update);
    return () => mql.removeEventListener('change', update);
  }, [query, skip]);

  return matches;
}

/** True when the current window should render the stacked mobile layout. */
export function useIsMobileViewport(): boolean {
  return useMediaQueryMatch(MOBILE_MEDIA_QUERY);
}

/** True on desktop app windows or browsers with a fine pointer (mouse/trackpad). */
export function useHasFinePointer(): boolean {
  const fine = useMediaQueryMatch(FINE_POINTER_MEDIA_QUERY, isDesktop);
  return isDesktop || fine;
}
