import type { BundleDto, BundleSearchCategory, TagCountDto } from '../types/api';

/** What the download screen looks for. */
export interface BundleQuery {
  q: string;
  category: BundleSearchCategory;
  bookmarkOnly: boolean;
}

export const EMPTY_BUNDLE_QUERY: BundleQuery = { q: '', category: 'all', bookmarkOnly: false };

export function isFilteredQuery(query: BundleQuery): boolean {
  return query.bookmarkOnly || query.q.trim() !== '';
}

/** Whether both queries ask for the same bundles. Without a text the category does not matter. */
export function isSameBundleList(a: BundleQuery, b: BundleQuery): boolean {
  const text = a.q.trim();
  return (
    a.bookmarkOnly === b.bookmarkOnly &&
    text === b.q.trim() &&
    (text === '' || a.category === b.category)
  );
}

/** The query as the server takes it. A list without a filter asks for nothing extra. */
export function bundleQueryParams(query: BundleQuery): {
  q?: string;
  category?: BundleSearchCategory;
  bookmarked?: boolean;
} {
  const q = query.q.trim();
  return {
    ...(q !== '' ? { q, category: query.category } : {}),
    ...(query.bookmarkOnly ? { bookmarked: true } : {}),
  };
}

/** Folds case and joins split letters, as the server does for its search. */
function foldText(text: string): string {
  return text.normalize('NFC').toLowerCase();
}

/** Tags are stored without their leading `#`, so a typed one is left out of the comparison. */
function foldTagText(text: string): string {
  const folded = foldText(text.trim());
  return folded.replace(/^#+\s*/, '') || folded;
}

/** The search of the server for bundles at hand. */
export function matchesBundleQuery(bundle: BundleDto, query: BundleQuery): boolean {
  if (query.bookmarkOnly && !bundle.bookmarked) return false;
  const text = foldText(query.q.trim());
  if (text === '') return true;
  const { category } = query;
  const contains = (value: string | null) => value !== null && foldText(value).includes(text);
  if ((category === 'all' || category === 'title') && contains(bundle.title)) return true;
  if (category === 'all' && contains(bundle.memo)) return true;
  if (
    (category === 'all' || category === 'file') &&
    bundle.files.some((file) => contains(file.originalName))
  ) {
    return true;
  }
  if (category === 'all' || category === 'tag') {
    const tagText = foldTagText(query.q);
    return bundle.tags.some((tag) => foldText(tag).includes(tagText));
  }
  return false;
}

/** Counts the bundles of every tag, most used first. */
export function countTags(bundles: BundleDto[]): TagCountDto[] {
  const counts = new Map<string, number>();
  for (const bundle of bundles) {
    for (const tag of bundle.tags) counts.set(tag, (counts.get(tag) ?? 0) + 1);
  }
  return [...counts]
    .map(([tag, count]) => ({ tag, count }))
    .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag));
}

/** Tags that contain the typed text. An empty text or a lone `#` keeps all of them. */
export function suggestTags(tags: TagCountDto[], typed: string): TagCountDto[] {
  const text = foldText(typed.trim()).replace(/^#+\s*/, '');
  return text === '' ? tags : tags.filter(({ tag }) => foldText(tag).includes(text));
}
