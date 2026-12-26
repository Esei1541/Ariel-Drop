import { useEffect, useRef, type RefObject } from 'react';

/** Focuses a part of a dialog while it is open, and closes the dialog with Escape. */
export function useModal(focusRef: RefObject<HTMLElement | null>, onClose: () => void): void {
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    const previous = document.activeElement;
    focusRef.current?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onCloseRef.current();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      if (previous instanceof HTMLElement) previous.focus();
    };
  }, [focusRef]);
}

/** Where dialogs go: inside the screen, whose styles scale them on PC. */
export function modalHost(): Element {
  return document.querySelector('.screen-pc, .screen-mobile') ?? document.body;
}
