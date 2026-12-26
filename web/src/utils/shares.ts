import type { ShareAddressDto, ShareDto } from '../types/api';
import type { ShareChanges } from '../api/client';
import { formatDateTime } from './format';

const HOUR_MS = 3_600_000;
const MAX_HOURS = 30 * 24;
export const MAX_SHARE_COUNT = 99;

export const SHARE_EXPIRIES = [
  { id: '1h', label: '1시간', hours: 1 },
  { id: '24h', label: '24시간', hours: 24 },
  { id: '7d', label: '7일', hours: 168 },
] as const;
/** `Infinity` stands for no limit. */
export const SHARE_COUNTS = [1, 5, Infinity];

export function shareLeftText(expiresAt: number, now: number): string {
  const minutes = Math.max(0, Math.floor((expiresAt - now) / 60_000));
  if (minutes < 60) return `${minutes}분 남음`;
  const hours = Math.floor(minutes / 60);
  return hours < 72 ? `${hours}시간 남음` : `${Math.floor(hours / 24)}일 남음`;
}

/** `null` stands for no limit. */
export function shareCountLabel(count: number | null): string {
  return count === null || count === Infinity ? '무제한' : `${count}회`;
}

/** Named after its time without a title, as on the card of the bundle. */
export function shareHeading(share: { title: string | null; bundleCreatedAt: number }): string {
  return share.title ?? formatDateTime(share.bundleCreatedAt);
}

export function isUsedUp({ maxDownloads, usedDownloads }: ShareDto): boolean {
  return maxDownloads !== null && usedDownloads >= maxDownloads;
}

/** Input of the dialog that makes or changes a link. */
export interface ShareForm {
  /** `keep` leaves the time of an existing link as it is. */
  expiry: 'keep' | (typeof SHARE_EXPIRIES)[number]['id'] | 'custom';
  expiryNum: string;
  expiryUnit: 'h' | 'd';
  count: number | 'custom';
  countNum: string;
  passOn: boolean;
  pass: string;
  /** The count of downloads starts over once the change is saved. */
  reset: boolean;
}

export function newShareForm(share?: ShareDto): ShareForm {
  const max = share ? (share.maxDownloads ?? Infinity) : 1;
  const known = SHARE_COUNTS.includes(max);
  return {
    expiry: share ? 'keep' : '24h',
    expiryNum: '',
    expiryUnit: 'h',
    count: known ? max : 'custom',
    countNum: known ? '' : String(max),
    passOn: share?.hasPassword ?? false,
    pass: '',
    reset: false,
  };
}

export function checkShareForm(form: ShareForm, share: ShareDto | undefined, now: number) {
  const preset = SHARE_EXPIRIES.find(({ id }) => id === form.expiry);
  const hours = preset ? preset.hours : Number(form.expiryNum) * (form.expiryUnit === 'd' ? 24 : 1);
  const keep = form.expiry === 'keep';
  const expiryOver = form.expiry === 'custom' && hours > MAX_HOURS;
  const expiryOk = keep || (hours > 0 && !expiryOver);
  const expiresAt = keep ? (share?.expiresAt ?? null) : expiryOk ? now + hours * HOUR_MS : null;

  const max = form.count === 'custom' ? Number(form.countNum) : form.count;
  const countOver = form.count === 'custom' && max > MAX_SHARE_COUNT;
  const used = form.reset ? 0 : (share?.usedDownloads ?? 0);
  const maxBefore = share && (share.maxDownloads ?? Infinity);
  // A limit that stays lets a used up link still change its time and password.
  const belowUsed = max > 0 && used > 0 && max <= used && max !== maxBefore;
  const passOk = !form.passOn || form.pass.length > 0 || (share?.hasPassword ?? false);

  return {
    hours,
    max,
    used,
    expiryOver,
    countOver: countOver || belowUsed,
    expiryHint: expiryOver
      ? '최대 30일'
      : expiresAt !== null
        ? `${formatDateTime(expiresAt)}까지`
        : '',
    countHint: countOver
      ? `최대 ${MAX_SHARE_COUNT}회`
      : belowUsed
        ? `이미 ${used}회 받았어요`
        : share && max > 0 && max !== Infinity
          ? `남은 횟수 ${Math.max(0, max - used)}회`
          : '',
    ok: expiryOk && max > 0 && !countOver && !belowUsed && passOk,
  };
}

const maxDownloadsOf = (max: number) => (max === Infinity ? null : max);

/** Request that makes the link of a form that is `ok`. */
export function shareInput(form: ShareForm, { hours, max }: { hours: number; max: number }) {
  return {
    expiresInSec: hours * 3600,
    maxDownloads: maxDownloadsOf(max),
    password: form.passOn ? form.pass : null,
  };
}

/** Request that changes a link to a form that is `ok`, without what stays the same. */
export function shareChanges(
  form: ShareForm,
  share: ShareDto,
  { hours, max }: { hours: number; max: number },
): ShareChanges {
  const maxDownloads = maxDownloadsOf(max);
  return {
    ...(form.expiry === 'keep' ? {} : { expiresInSec: hours * 3600 }),
    ...(maxDownloads === share.maxDownloads ? {} : { maxDownloads }),
    ...(form.passOn
      ? form.pass
        ? { password: form.pass }
        : {}
      : share.hasPassword
        ? { password: null }
        : {}),
    ...(form.reset ? { resetDownloads: true } : {}),
  };
}

/** Any https address up to its path, without the slashes at its end. Null for anything else. */
export function parseShareBase(text: string): string | null {
  const value = text.trim();
  if (!/^https:\/\/[^\s/?#@]+(\/[^\s?#]*)?$/i.test(value)) return null;
  try {
    const url = new URL(value);
    return url.origin + url.pathname.replace(/\/+$/, '');
  } catch {
    return null;
  }
}

/** Why the server did not reach itself: nobody outside can, or something else answers. */
export type ShareAddressFailure = 'private' | 'other';
export type ShareAddressPhase = 'checking' | ShareAddressFailure | null;

/** State of the domain field. Saving it empty goes back to the default address. */
export function checkShareAddressInput(
  text: string,
  phase: ShareAddressPhase,
  { mode, customUrl, verified }: ShareAddressDto,
) {
  const empty = text.trim() === '';
  const base = parseShareBase(text);
  const inUse = mode === 'custom';
  const saved = inUse && base !== null && base === customUrl;
  return {
    base,
    empty,
    saved,
    // Nobody is told off while the first letters are still being typed.
    invalid: base === null && !'https://'.startsWith(text.trim().toLowerCase()),
    recheck: (phase !== null && phase !== 'checking') || (saved && !verified),
    ok: empty ? inUse : base !== null && !(saved && verified),
  };
}
