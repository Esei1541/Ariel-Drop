export type VideoKey =
  | 'toggle'
  | 'back'
  | 'forward'
  | 'left'
  | 'right'
  | 'louder'
  | 'quieter'
  | 'mute'
  | 'fullscreen'
  | 'escape';

const KEYS: Record<string, VideoKey> = {
  ' ': 'toggle',
  k: 'toggle',
  j: 'back',
  l: 'forward',
  arrowleft: 'left',
  arrowright: 'right',
  arrowup: 'louder',
  arrowdown: 'quieter',
  m: 'mute',
  f: 'fullscreen',
  escape: 'escape',
};

/** Shortcut of a key press. Letters go by their place on the keyboard while typing Korean. */
export function videoKeyOf(event: KeyboardEvent): VideoKey | null {
  if (event.ctrlKey || event.metaKey || event.altKey) return null;
  const target = event.target instanceof Element ? event.target : null;
  if (target?.closest('input, textarea')) return null;
  // The focused button takes the space key itself.
  if (event.key === ' ' && target?.closest('button, a')) return null;
  const letter = /^Key([A-Z])$/.exec(event.code)?.[1] ?? '';
  return KEYS[event.key.toLowerCase()] ?? KEYS[letter.toLowerCase()] ?? null;
}
