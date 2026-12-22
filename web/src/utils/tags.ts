export const TAG_MAX_LENGTH = 50;
export const TAGS_MAX_COUNT = 20;

/** Cleans a tag the way the server stores it: no leading `#` and single spaces. */
export function normalizeTag(raw: string): string {
  return raw.replace(/^\s*#+/, '').trim().replace(/\s+/g, ' ');
}

/**
 * Adds typed tags to a list. Blank ones and repeats that differ only in case are dropped quietly.
 * `rejected` holds what broke a limit, and `error` says which one.
 */
export function addTags(
  current: string[],
  typed: string[],
): { tags: string[]; rejected: string[]; error: string | null } {
  const tags = [...current];
  const known = new Set(tags.map((tag) => tag.toLowerCase()));
  const rejected: string[] = [];
  let error: string | null = null;
  for (const raw of typed) {
    const tag = normalizeTag(raw);
    if (tag === '' || known.has(tag.toLowerCase())) continue;
    if (tag.length > TAG_MAX_LENGTH) {
      error = `태그는 ${TAG_MAX_LENGTH}자 이하로 입력해 주세요.`;
      rejected.push(tag);
    } else if (tags.length >= TAGS_MAX_COUNT) {
      error = `태그는 최대 ${TAGS_MAX_COUNT}개까지 추가할 수 있습니다.`;
      rejected.push(tag);
    } else {
      known.add(tag.toLowerCase());
      tags.push(tag);
    }
  }
  return { tags, rejected, error };
}
