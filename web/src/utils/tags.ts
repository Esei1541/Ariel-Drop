export const TAG_MAX_LENGTH = 50;
export const TAGS_MAX_COUNT = 20;

/** A tag holds neither blanks nor commas while it is typed. Both end the tag before them. */
export const TAG_SEPARATOR = /[\s,]+/;

/** Tags are the same when only their case or the way their letters are stored differs. */
export function foldTag(tag: string): string {
  return tag.normalize('NFC').toLowerCase();
}

export function hasTag(tags: readonly string[], tag: string): boolean {
  const folded = foldTag(tag);
  return tags.some((item) => foldTag(item) === folded);
}

/** Cleans a tag the way the server stores it: joined letters, no leading `#` and no blanks. */
export function normalizeTag(raw: string): string {
  return raw
    .normalize('NFC')
    .replace(/^[#\s]+/, '')
    .replace(/\s+/g, '');
}

/**
 * Adds tags already split at their separators. Blank ones, a lone `#` and repeats are dropped
 * quietly. `rejected` holds what broke a limit, and `error` says which one.
 */
export function addTags(
  current: readonly string[],
  typed: readonly string[],
): { tags: string[]; rejected: string[]; error: string | null } {
  const tags = [...current];
  const rejected: string[] = [];
  let error: string | null = null;
  for (const raw of typed) {
    const tag = normalizeTag(raw);
    if (tag === '' || hasTag(tags, tag)) continue;
    if (tag.length > TAG_MAX_LENGTH) {
      error = `태그는 ${TAG_MAX_LENGTH}자 이하로 입력해 주세요.`;
      rejected.push(tag);
    } else if (tags.length >= TAGS_MAX_COUNT) {
      error = `태그는 최대 ${TAGS_MAX_COUNT}개까지 추가할 수 있습니다.`;
      rejected.push(tag);
    } else {
      tags.push(tag);
    }
  }
  return { tags, rejected, error };
}

/** Whether an edit put a new separator into a text, wherever it already had some. */
export function addsSeparator(before: string, after: string): boolean {
  const shorter = Math.min(before.length, after.length);
  let start = 0;
  while (start < shorter && before[start] === after[start]) start += 1;
  let end = 0;
  while (
    end < shorter - start &&
    before[before.length - 1 - end] === after[after.length - 1 - end]
  ) {
    end += 1;
  }
  return TAG_SEPARATOR.test(after.slice(start, after.length - end));
}
