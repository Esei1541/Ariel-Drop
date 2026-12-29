import type { SnsProvider } from '../types/api';

export const SNS_PROVIDER_NAMES: Record<SnsProvider, string> = {
  x: 'X',
  pixiv: 'Pixiv',
  bluesky: 'Bluesky',
  reddit: 'Reddit',
  youtube: 'YouTube',
  tiktok: 'TikTok',
};

export interface SnsLink {
  provider: SnsProvider;
  /** Address to hand to the server. */
  url: string;
}

const X_POST = /^\/(?:i\/web|i|\w{1,20})\/status(?:es)?\/(\d{1,20})(?:\/|$)/;
const YOUTUBE_ID = /^[\w-]{11}$/;

/** Tells whether an address of the host leads to a post. The server knows the same forms. */
type Matcher = (url: URL) => boolean;

const path =
  (...patterns: RegExp[]): Matcher =>
  ({ pathname }) =>
    patterns.some((pattern) => pattern.test(pathname));

const isPixivPost: Matcher = (url) =>
  url.pathname === '/member_illust.php'
    ? /^\d{1,15}$/.test(url.searchParams.get('illust_id') ?? '')
    : /^\/(?:(?:[a-z]{2}\/)?artworks|i)\/\d{1,15}\/?$/.test(url.pathname);

const isBlueskyPost: Matcher = (url) =>
  /^\/profile\/(?:did:[a-z]+:[\w.:-]+|[a-zA-Z0-9.-]+)\/post\/[\w.~-]{1,64}\/?$/.test(
    url.pathname.replace(/%3A/gi, ':'),
  );

const isYoutubeVideo: Matcher = (url) =>
  YOUTUBE_ID.test(
    url.pathname === '/watch'
      ? (url.searchParams.get('v') ?? '')
      : (/^\/(?:shorts|live|embed|v)\/([^/]+)\/?$/.exec(url.pathname)?.[1] ?? ''),
  );

const HOSTS: ReadonlyArray<[SnsProvider, Matcher, readonly string[]]> = [
  [
    'x',
    path(X_POST),
    ['x.com', 'www.x.com', 'mobile.x.com', 'twitter.com', 'www.twitter.com', 'mobile.twitter.com'],
  ],
  ['pixiv', isPixivPost, ['pixiv.net', 'www.pixiv.net']],
  ['bluesky', isBlueskyPost, ['bsky.app', 'www.bsky.app']],
  [
    'reddit',
    path(
      /^\/(?:(?:r|u|user)\/[\w-]+\/)?(?:comments|gallery)\/[a-z0-9]{1,12}(?:\/|$)/i,
      /^\/(?:r|u|user)\/[\w-]+\/s\/\w{1,32}\/?$/,
    ),
    [
      'reddit.com',
      'www.reddit.com',
      'old.reddit.com',
      'new.reddit.com',
      'np.reddit.com',
      'm.reddit.com',
      'sh.reddit.com',
    ],
  ],
  ['reddit', path(/^\/[a-z0-9]{1,12}\/?$/i), ['redd.it', 'www.redd.it']],
  ['reddit', path(/^\/[a-z0-9]{1,32}\/?$/i), ['v.redd.it']],
  [
    'youtube',
    isYoutubeVideo,
    ['youtube.com', 'www.youtube.com', 'm.youtube.com', 'music.youtube.com'],
  ],
  ['youtube', path(/^\/[\w-]{11}\/?$/), ['youtu.be', 'www.youtu.be']],
  [
    'tiktok',
    path(/^\/@[\w.-]*\/(?:video|photo)\/\d{1,20}\/?$/, /^\/t\/\w{1,32}\/?$/),
    ['tiktok.com', 'www.tiktok.com', 'm.tiktok.com'],
  ],
  ['tiktok', path(/^\/\w{1,32}\/?$/), ['vt.tiktok.com', 'vm.tiktok.com']],
];

/** Mirrors of X that people share for their previews. The server only takes links of X itself. */
const X_MIRROR = /^(?:www\.)?(?:fxtwitter|vxtwitter|fixupx|fixvx)\.com$/;

/** The post that an address leads to. Null for every other address. */
export function parseSnsUrl(input: string): SnsLink | null {
  let url: URL;
  try {
    url = new URL(input.trim());
  } catch {
    return null;
  }
  const isPlain =
    (url.protocol === 'https:' || url.protocol === 'http:') &&
    url.username === '' &&
    url.password === '' &&
    url.port === '';
  if (!isPlain) return null;
  if (X_MIRROR.test(url.hostname)) {
    const id = X_POST.exec(url.pathname)?.[1];
    return id === undefined ? null : { provider: 'x', url: `https://x.com/i/status/${id}` };
  }
  const entry = HOSTS.find(([, , hosts]) => hosts.includes(url.hostname));
  return entry?.[1](url) ? { provider: entry[0], url: url.href } : null;
}

/** An address ends at the first character that a copied link never has, such as a Korean letter. */
const ADDRESS = /https?:\/\/[\w\-.~:/?#[\]@!$&'()*+,;=%]+/gi;
const TRAILING_PUNCTUATION = /[.,;:!?'()[\]*]+$/;

/** The first link to a post in a text, such as what an app copies when a post is shared. */
export function findSnsLink(text: string): SnsLink | null {
  for (const [address] of text.matchAll(ADDRESS)) {
    const link = parseSnsUrl(address) ?? parseSnsUrl(address.replace(TRAILING_PUNCTUATION, ''));
    if (link) return link;
  }
  return null;
}
