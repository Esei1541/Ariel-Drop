import { BadRequestError } from './errors.js';

export const TAG_MAX_LENGTH = 50;
export const TAGS_MAX_COUNT = 20;

/**
 * Cleans tags the way they are stored: split letters joined, no leading `#`, no internal
 * whitespace, and no repeats that differ only in case. The first spelling of a tag wins.
 */
export function normalizeTags(raw: readonly string[]): string[] {
  const tags = new Map<string, string>();
  for (const item of raw) {
    const tag = item.normalize('NFC').replace(/^\s*#+/, '').trim();
    if (tag.length === 0) continue;
    if (/\s/.test(tag)) {
      throw new BadRequestError('TAG_CONTAINS_WHITESPACE', 'A tag must not contain whitespace');
    }
    if (tag.length > TAG_MAX_LENGTH) {
      throw new BadRequestError('TAG_TOO_LONG', `A tag must be at most ${TAG_MAX_LENGTH} characters`);
    }
    const key = tag.toLowerCase();
    if (!tags.has(key)) tags.set(key, tag);
  }
  if (tags.size > TAGS_MAX_COUNT) {
    throw new BadRequestError('TOO_MANY_TAGS', `A bundle can have at most ${TAGS_MAX_COUNT} tags`);
  }
  return [...tags.values()];
}

/** Reads one `tags` form field: a JSON array of strings, or names separated by commas. */
export function parseTagsField(value: string, truncated: boolean): string[] {
  const invalid = () =>
    new BadRequestError('INVALID_TAGS', 'tags must be a JSON array of strings or a comma separated list');
  if (truncated) throw invalid();
  const trimmed = value.trim();
  if (!trimmed.startsWith('[')) return trimmed.split(',');

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    throw invalid();
  }
  if (!Array.isArray(parsed) || !parsed.every((item): item is string => typeof item === 'string')) {
    throw invalid();
  }
  return parsed;
}
