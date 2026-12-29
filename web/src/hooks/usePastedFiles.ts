import { useEffect, useRef } from 'react';
import { desktop, isDesktop, type DesktopFile } from '../desktop/bridge';
import { findSnsLink } from '../utils/snsUrl';

type PastedFile = File | DesktopFile;

/** Names a browser gives to a captured picture or a blob that has no name of its own. */
const DEFAULT_CAPTURE_NAME = /^(image|blob)(\.(png|jpe?g|webp|gif|bmp|avif|tiff?|heic|svg))?$/i;

const EXTENSION_BY_MIME: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'image/bmp': 'bmp',
  'image/avif': 'avif',
  'image/tiff': 'tiff',
  'image/heic': 'heic',
  'image/svg+xml': 'svg',
};

/** Input types that take typed text. A checkbox or a file input has nothing to paste into. */
const NON_TEXT_INPUT_TYPES = new Set([
  'button',
  'checkbox',
  'color',
  'file',
  'image',
  'radio',
  'range',
  'reset',
  'submit',
]);

function isEditableElement(element: unknown): boolean {
  if (element instanceof HTMLTextAreaElement) return true;
  if (element instanceof HTMLInputElement) return !NON_TEXT_INPUT_TYPES.has(element.type);
  return element instanceof HTMLElement && element.isContentEditable;
}

/** Whether the paste goes into a field that takes text, by the focus or by where the event landed. */
export function isEditableTarget(target?: EventTarget | null): boolean {
  return isEditableElement(target) || isEditableElement(document.activeElement);
}

function hasText(data: DataTransfer | null): boolean {
  return (data?.getData('text/plain') ?? '') !== '';
}

function pad(value: number, length = 2): string {
  return String(value).padStart(length, '0');
}

function captureStamp(date: Date): string {
  const day = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  return `캡처 ${day} ${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
}

function extensionOf(file: File): string {
  const fromMime = EXTENSION_BY_MIME[file.type.split(';', 1)[0]?.trim().toLowerCase() ?? ''];
  if (fromMime) return fromMime;
  const dot = file.name.lastIndexOf('.');
  if (dot > 0 && dot < file.name.length - 1) return file.name.slice(dot + 1).toLowerCase();
  return 'png';
}

/** Gives pictures without a real name the name of a capture. Other files keep theirs. */
function nameCaptures(files: File[], existing: Iterable<string> = [], now = new Date()): File[] {
  const stamp = captureStamp(now);
  const used = new Set<string>(existing);
  return files.map((file) => {
    const name = file.name.trim();
    if (name !== '' && !DEFAULT_CAPTURE_NAME.test(name)) return file;
    const extension = extensionOf(file);
    let candidate = `${stamp}.${extension}`;
    for (let count = 2; used.has(candidate); count += 1) {
      candidate = `${stamp} (${count}).${extension}`;
    }
    used.add(candidate);
    return new File([file], candidate, {
      type: file.type,
      lastModified: file.lastModified || now.getTime(),
    });
  });
}

type WebkitEntryItem = DataTransferItem & {
  webkitGetAsEntry?: () => { isDirectory?: boolean } | null;
};

function filesOf(data: DataTransfer): File[] {
  const items = Array.from(data.items ?? []);
  if (items.length > 0) {
    return items
      .filter((item) => item.kind === 'file')
      .filter((item) => !(item as WebkitEntryItem).webkitGetAsEntry?.()?.isDirectory)
      .map((item) => item.getAsFile())
      .filter((file): file is File => file !== null);
  }
  return Array.from(data.files ?? []);
}

function isPasteShortcut(event: KeyboardEvent): boolean {
  return (
    (event.ctrlKey || event.metaKey) &&
    !event.altKey &&
    !event.shiftKey &&
    (event.key?.toLowerCase() === 'v' || event.code === 'KeyV')
  );
}

/**
 * Adds the pictures and files of the clipboard to the screen on Ctrl+V or Command+V and on the
 * paste of a menu. Text pasted into a field of the screen stays where it goes.
 * A browser reads the files of the paste event. The desktop app asks the app for the clipboard,
 * because the page of a webview does not get files of the system.
 * A clipboard without files may hold a link to a post, which `onSnsUrl` takes. Any other text is
 * left alone.
 */
export function usePastedFiles(
  enabled: boolean,
  onFiles: (files: PastedFile[]) => void,
  existingNames?: () => Iterable<string>,
  onSnsUrl?: (url: string) => void,
): void {
  const latestRef = useRef({ enabled, onFiles, existingNames, onSnsUrl });
  latestRef.current = { enabled, onFiles, existingNames, onSnsUrl };

  useEffect(() => {
    let active = true;
    let asking = false;

    const pasteFromApp = async () => {
      if (asking) return;
      asking = true;
      let files: DesktopFile[] = [];
      let text: string | null = null;
      try {
        ({ files, text } = await desktop.pasteClipboard());
      } catch {
        // Nothing usable on the clipboard, or the app could not read it.
      } finally {
        asking = false;
      }
      if (files.length === 0) {
        const link = text === null ? null : findSnsLink(text);
        if (link && active && latestRef.current.enabled) latestRef.current.onSnsUrl?.(link.url);
        return;
      }
      if (active && latestRef.current.enabled) {
        latestRef.current.onFiles(files);
      } else {
        // The screen is gone or busy, so nobody will hold these files.
        void Promise.resolve(desktop.forgetFiles(files)).catch(() => {});
      }
    };

    const onKeyDown = (event: KeyboardEvent) => {
      if (!latestRef.current.enabled || !isPasteShortcut(event) || isEditableTarget(event.target)) {
        return;
      }
      event.preventDefault();
      void pasteFromApp();
    };

    const onPaste = (event: ClipboardEvent) => {
      if (!latestRef.current.enabled || event.defaultPrevented) return;
      const data = event.clipboardData;
      if (isEditableTarget(event.target) && hasText(data)) return;
      if (isDesktop) {
        event.preventDefault();
        void pasteFromApp();
        return;
      }
      if (!data) return;
      const files = nameCaptures(filesOf(data), latestRef.current.existingNames?.() ?? []);
      if (files.length === 0) {
        const { onSnsUrl: onLink } = latestRef.current;
        const link = onLink ? findSnsLink(data.getData('text/plain')) : null;
        if (!link) return;
        event.preventDefault();
        onLink?.(link.url);
        return;
      }
      event.preventDefault();
      latestRef.current.onFiles(files);
    };

    if (isDesktop) window.addEventListener('keydown', onKeyDown);
    window.addEventListener('paste', onPaste);
    return () => {
      active = false;
      if (isDesktop) window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('paste', onPaste);
    };
  }, []);
}
