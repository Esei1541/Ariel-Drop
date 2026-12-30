/** Keyboard shortcut capture and display helpers for the desktop global shortcut setting. */

export const DEFAULT_QUICK_SEND_SHORTCUT = 'CommandOrControl+Alt+O';
export const DEFAULT_QUICK_SAVE_SHORTCUT = 'CommandOrControl+Alt+P';
export const DEFAULT_QUICK_BROWSER_SEND_SHORTCUT = 'CommandOrControl+Alt+G';
export const DEFAULT_QUICK_BROWSER_SAVE_SHORTCUT = 'CommandOrControl+Alt+Y';

const MODIFIER_CODES = new Set([
  'ControlLeft',
  'ControlRight',
  'ShiftLeft',
  'ShiftRight',
  'AltLeft',
  'AltRight',
  'MetaLeft',
  'MetaRight',
]);

const SPECIAL_KEY_MAP: Record<string, string> = {
  Space: 'Space',
  Enter: 'Enter',
  Tab: 'Tab',
  Backspace: 'Backspace',
  Insert: 'Insert',
  Delete: 'Delete',
  Home: 'Home',
  End: 'End',
  PageUp: 'PageUp',
  PageDown: 'PageDown',
  ArrowUp: 'Up',
  ArrowDown: 'Down',
  ArrowLeft: 'Left',
  ArrowRight: 'Right',
  Minus: 'Minus',
  Equal: 'Equal',
  BracketLeft: 'BracketLeft',
  BracketRight: 'BracketRight',
  Backslash: 'Backslash',
  Semicolon: 'Semicolon',
  Quote: 'Quote',
  Comma: 'Comma',
  Period: 'Period',
  Slash: 'Slash',
  Backquote: 'Backquote',
};

function keyTokenFromCode(code: string): string | null {
  if (/^Key[A-Z]$/.test(code)) return code.slice(3);
  if (/^Digit[0-9]$/.test(code)) return code.slice(5);
  if (/^F([1-9]|1[0-2])$/.test(code)) return code;
  return SPECIAL_KEY_MAP[code] ?? null;
}

/**
 * Turns a keyboard event into a Tauri global-shortcut accelerator string, or null when the press is
 * incomplete (modifier only) or unsafe (plain key without modifier).
 */
export function eventToAccelerator(
  event: Pick<KeyboardEvent, 'code' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey'>,
  platform: 'windows' | 'macos' | 'other' = 'other',
): string | null {
  if (MODIFIER_CODES.has(event.code)) return null;
  const key = keyTokenFromCode(event.code);
  if (!key) return null;

  const isMac = platform === 'macos';
  const parts: string[] = [];
  if (isMac) {
    if (event.metaKey) parts.push('CommandOrControl');
    if (event.ctrlKey) parts.push('Ctrl');
  } else {
    if (event.ctrlKey) parts.push('CommandOrControl');
    if (event.metaKey) parts.push('Super');
  }
  if (event.altKey) parts.push('Alt');
  if (event.shiftKey) parts.push('Shift');

  const isFunctionKey = /^F([1-9]|1[0-2])$/.test(key);
  if (parts.length === 0 && !isFunctionKey) return null;
  parts.push(key);
  return parts.join('+');
}

export function formatShortcutLabel(
  accelerator: string,
  platform: 'windows' | 'macos' | 'other' = 'other',
): string {
  const trimmed = accelerator.trim();
  if (!trimmed) return '미설정';
  const isMac = platform === 'macos';
  return trimmed
    .split('+')
    .map((part) => {
      switch (part) {
        case 'CommandOrControl':
        case 'CmdOrCtrl':
          return isMac ? '⌘' : 'Ctrl';
        case 'Ctrl':
        case 'Control':
          return isMac ? '⌃' : 'Ctrl';
        case 'Super':
        case 'Command':
        case 'Cmd':
          return isMac ? '⌘' : 'Win';
        case 'Alt':
        case 'Option':
          return isMac ? '⌥' : 'Alt';
        case 'Shift':
          return isMac ? '⇧' : 'Shift';
        default:
          return part;
      }
    })
    .join(' + ');
}

/** Whether two accelerators are the same keys, however their modifiers are named and ordered. */
export function isSameShortcut(
  first: string,
  second: string,
  platform: 'windows' | 'macos' | 'other' = 'other',
): boolean {
  const keys = (accelerator: string) =>
    formatShortcutLabel(accelerator, platform).toUpperCase().split(' + ').sort().join('+');
  return keys(first) === keys(second);
}
