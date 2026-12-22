import { useEffect, useRef, useState } from 'react';
import { listen } from '@tauri-apps/api/event';
import { desktop, isDesktop, onDesktopEvent, type DesktopFile, type DesktopState } from './bridge';

/** Live state of the desktop app. Null in a browser and until the app answered. */
export function useDesktopState(): DesktopState | null {
  const [state, setState] = useState<DesktopState | null>(null);
  useEffect(() => {
    if (!isDesktop) return;
    const listening = listen<DesktopState>('state', ({ payload }) => setState(payload));
    // Asked once events arrive, so that no change is missed. An event that came first is newer.
    void listening
      .then(() => desktop.state())
      .then((initial) => setState((current) => current ?? initial));
    return () => void listening.then((stop) => stop());
  }, []);
  return state;
}

/** Files dragged from the system onto the app window. */
export function useDesktopDrop(
  onDragging: (dragging: boolean) => void,
  onFiles: (files: DesktopFile[]) => void,
): void {
  const handlersRef = useRef({ onDragging, onFiles });
  handlersRef.current = { onDragging, onFiles };
  useEffect(() => {
    if (!isDesktop) return;
    const stops = [
      onDesktopEvent<boolean>('file-drag', (dragging) => handlersRef.current.onDragging(dragging)),
      desktop.onFilesDropped((files) => handlersRef.current.onFiles(files)),
    ];
    return () => stops.forEach((stop) => stop());
  }, []);
}
