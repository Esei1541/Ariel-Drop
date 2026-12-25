import type { BundleDto, BundleSearchCategory, TagCountDto } from '../types/api';
import { foldTag, hasTag, normalizeTag, TAG_SEPARATOR } from './tags';

/** What the download screen looks for. */
export interface BundleQuery {
  /** The text the server gets. In a tag search it always joins `searchTags` and `searchSlots`. */
  q: string;
  category: BundleSearchCategory;
  bookmarkOnly: boolean;
  /** Pills of the tag search. */
  searchTags?: string[];
  /** Text before, between and after the pills: always one more than there are pills. */
  searchSlots?: string[];
}

export const EMPTY_BUNDLE_QUERY: BundleQuery = {
  q: '',
  category: 'all',
  bookmarkOnly: false,
  searchTags: [],
  searchSlots: [''],
};

/** The tag search as its field shows it: slots[i], tags[i], slots[i + 1] and so on. */
export interface TagSearch {
  tags: string[];
  slots: string[];
}

/** Pills and typed text in the order they are shown. */
export function listTagSearch({ tags, slots }: TagSearch, prefix = ''): string[] {
  return slots
    .flatMap((text, index) => (index === 0 ? [text] : [prefix + tags[index - 1]!, text]))
    .map((text) => text.trim())
    .filter((text) => text !== '');
}

/** A tag search as changes of the query, with the joined text the server gets. */
export function tagSearchQuery(
  search: TagSearch,
): Required<Pick<BundleQuery, 'q' | 'searchTags' | 'searchSlots'>> {
  return {
    q: listTagSearch(search).join(' '),
    searchTags: search.tags,
    searchSlots: search.slots,
  };
}

/** The pills and texts of a query. One that only names a text shows it as typed text. */
export function tagSearchOf(query: BundleQuery): TagSearch {
  const { searchTags: tags = [], searchSlots: slots = [''] } = query;
  const search = { tags, slots };
  const intact =
    slots.length === tags.length + 1 && listTagSearch(search).join(' ') === query.q.trim();
  return intact ? search : { tags: [], slots: [query.q] };
}

/** Adds tags that are new to the list. Blank ones and a lone `#` are dropped. */
export function mergeSearchTags(tags: readonly string[], texts: readonly string[]): string[] {
  const merged = [...tags];
  for (const text of texts) {
    const tag = normalizeTag(text);
    if (tag !== '' && !hasTag(merged, tag)) merged.push(tag);
  }
  return merged;
}

/** Turns the text of another category into pills. A single word stays text to get suggestions. */
export function tagSearchFromText(text: string): TagSearch {
  if (!TAG_SEPARATOR.test(text)) return { tags: [], slots: [text] };
  const tags = mergeSearchTags([], text.split(TAG_SEPARATOR));
  return { tags, slots: ['', ...tags.map(() => '')] };
}

/**
 * Adds a tag of a bundle card behind the last pill. Typed text that is a part of the tag gives way
 * to it, and any other text stays.
 */
export function appendSearchTag({ tags, slots }: TagSearch, tag: string): TagSearch {
  // An old tag may still hold a blank. Its words find it, as the server splits the search anyway.
  const merged = mergeSearchTags(tags, tag.split(/\s+/));
  const folded = foldTag(tag);
  const kept = slots.map((text) => {
    const typed = foldTag(normalizeTag(text));
    return typed !== '' && !folded.includes(typed) ? text : '';
  });
  return { tags: merged, slots: [...kept, ...merged.slice(tags.length).map(() => '')] };
}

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
const foldText = foldTag;

/** Tags are stored without their leading `#`, so a typed one is left out of the comparison. */
function foldTagText(text: string): string {
  const folded = foldText(text.trim());
  return folded.replace(/^#+\s*/, '') || folded;
}

/** Words of a tag search, each without its leading `#`. Only a search of nothing but `#` keeps it. */
function tagSearchTerms(text: string): string[] {
  const words = text
    .split(/\s+/)
    .map((word) => word.replace(/^#+/, ''))
    .filter((word) => word !== '');
  return words.length > 0 ? words : [text];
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
  if (category === 'tag') {
    return tagSearchTerms(text).every((term) =>
      bundle.tags.some((tag) => foldText(tag).includes(term)),
    );
  }
  if (category === 'all') {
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

/**
 * Tags that contain the typed text, most used first and without the ones already picked. An empty
 * text or a lone `#` keeps all of them.
 */
export function suggestTags(
  tags: TagCountDto[],
  typed: string,
  excludedTags: readonly string[] = [],
): TagCountDto[] {
  const text = foldText(typed.trim()).replace(/^#+\s*/, '');
  const excluded = new Set(excludedTags.map(foldTag));
  return tags
    .filter(({ tag }) => foldText(tag).includes(text) && !excluded.has(foldTag(tag)))
    .sort((a, b) => b.count - a.count);
}
