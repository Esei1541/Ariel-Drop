import { useEffect, useState } from 'react';
import { isDesktop } from '../desktop/bridge';
import { MOBILE_MEDIA_QUERY } from '../utils/viewport';

/** The desktop app keeps the PC layout in a window of any size. */
function readIsMobileViewport(): boolean {
  if (isDesktop) return false;
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  return window.matchMedia(MOBILE_MEDIA_QUERY).matches;
}

export function useIsMobileViewport(): boolean {
  const [isMobile, setIsMobile] = useState<boolean>(readIsMobileViewport);

  useEffect(() => {
    if (isDesktop || typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mql = window.matchMedia(MOBILE_MEDIA_QUERY);
    const update = () => setIsMobile(mql.matches);
    update();
    mql.addEventListener('change', update);
    return () => mql.removeEventListener('change', update);
  }, []);

  return isMobile;
}
