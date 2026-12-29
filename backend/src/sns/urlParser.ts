import { snsError } from './errors.js';

export const SNS_PROVIDERS = ['x', 'pixiv', 'bluesky', 'reddit', 'youtube', 'tiktok'] as const;
export type SnsProvider = (typeof SNS_PROVIDERS)[number];

export interface SnsPostUrl {
  provider: SnsProvider;
  /** Safe to use in file names and URLs. A short link has its code here. */
  postId: string;
  /** Rebuilt from the recognized parts, so nothing else of the input is left in it. */
  sourceUrl: string;
  /** Account of the post, for the services whose API asks for it. */
  account: string | null;
  /** A share link whose redirect has to be followed to learn the post. */
  isShortLink: boolean;
}

type Matcher = (url: URL) => Omit<SnsPostUrl, 'provider' | 'account' | 'isShortLink'> &
  Partial<Pick<SnsPostUrl, 'account' | 'isShortLink'>> | null;

const YOUTUBE_ID = /^[\w-]{11}$/;

const matchX: Matcher = (url) => {
  const match = /^\/(?:i\/web|i|\w{1,20})\/status(?:es)?\/(\d{1,20})(?:\/|$)/.exec(url.pathname);
  return match && { postId: match[1]!, sourceUrl: `https://x.com/i/status/${match[1]}` };
};

const matchPixiv: Matcher = (url) => {
  const legacyId =
    url.pathname === '/member_illust.php' ? url.searchParams.get('illust_id') : undefined;
  const id =
    legacyId ?? /^\/(?:(?:[a-z]{2}\/)?artworks|i)\/(\d+)\/?$/.exec(url.pathname)?.[1] ?? '';
  return /^\d{1,15}$/.test(id)
    ? { postId: id, sourceUrl: `https://www.pixiv.net/artworks/${id}` }
    : null;
};

const matchBluesky: Matcher = (url) => {
  const match = /^\/profile\/(did:[a-z]+:[\w.:-]+|[a-zA-Z0-9.-]+)\/post\/([\w.~-]{1,64})\/?$/.exec(
    // A DID may come with its colons escaped.
    url.pathname.replace(/%3A/gi, ':'),
  );
  return match && {
    postId: match[2]!,
    account: match[1]!,
    sourceUrl: `https://bsky.app/profile/${match[1]}/post/${match[2]}`,
  };
};

const redditPost = (id: string) => ({
  postId: id.toLowerCase(),
  sourceUrl: `https://www.reddit.com/comments/${id.toLowerCase()}/`,
});

const matchReddit: Matcher = (url) => {
  const post = /^\/(?:(?:r|u|user)\/[\w-]+\/)?(?:comments|gallery)\/([a-z0-9]{1,12})(?:\/|$)/i.exec(
    url.pathname,
  );
  if (post) return redditPost(post[1]!);
  const share = /^\/((?:r|u|user)\/[\w-]+)\/s\/(\w{1,32})\/?$/.exec(url.pathname);
  return share && {
    postId: share[2]!,
    sourceUrl: `https://www.reddit.com/${share[1]}/s/${share[2]}`,
    isShortLink: true,
  };
};

const matchRedditShort: Matcher = (url) => {
  const match = /^\/([a-z0-9]{1,12})\/?$/i.exec(url.pathname);
  return match && redditPost(match[1]!);
};

const matchRedditVideo: Matcher = (url) => {
  const match = /^\/([a-z0-9]{1,32})\/?$/i.exec(url.pathname);
  return match && {
    postId: match[1]!,
    sourceUrl: `https://v.redd.it/${match[1]}`,
    isShortLink: true,
  };
};

const youtubeVideo = (id: string | null | undefined, isShort = false) =>
  id && YOUTUBE_ID.test(id)
    ? {
        postId: id,
        sourceUrl: isShort
          ? `https://www.youtube.com/shorts/${id}`
          : `https://www.youtube.com/watch?v=${id}`,
      }
    : null;

const matchYoutube: Matcher = (url) => {
  if (url.pathname === '/watch') return youtubeVideo(url.searchParams.get('v'));
  const match = /^\/(shorts|live|embed|v)\/([^/]+)\/?$/.exec(url.pathname);
  return match && youtubeVideo(match[2], match[1] === 'shorts');
};

const matchYoutubeShort: Matcher = (url) => youtubeVideo(/^\/([^/]+)\/?$/.exec(url.pathname)?.[1]);

const matchTiktok: Matcher = (url) => {
  const post = /^\/@([\w.-]*)\/(video|photo)\/(\d{1,20})\/?$/.exec(url.pathname);
  if (post) {
    return {
      postId: post[3]!,
      account: post[1] || null,
      sourceUrl: `https://www.tiktok.com/@${post[1]}/${post[2]}/${post[3]}`,
    };
  }
  const share = /^\/t\/(\w{1,32})\/?$/.exec(url.pathname);
  return share && {
    postId: share[1]!,
    sourceUrl: `https://www.tiktok.com/t/${share[1]}/`,
    isShortLink: true,
  };
};

const matchTiktokShort: Matcher = (url) => {
  const match = /^\/(\w{1,32})\/?$/.exec(url.pathname);
  return match && {
    postId: match[1]!,
    sourceUrl: `https://${url.hostname}/${match[1]}/`,
    isShortLink: true,
  };
};

const HOSTS: ReadonlyArray<[SnsProvider, Matcher, readonly string[]]> = [
  ['x', matchX, ['x.com', 'www.x.com', 'mobile.x.com']],
  ['x', matchX, ['twitter.com', 'www.twitter.com', 'mobile.twitter.com']],
  ['pixiv', matchPixiv, ['pixiv.net', 'www.pixiv.net']],
  ['bluesky', matchBluesky, ['bsky.app', 'www.bsky.app']],
  [
    'reddit',
    matchReddit,
    ['reddit.com', 'www.reddit.com', 'old.reddit.com', 'new.reddit.com', 'np.reddit.com', 'm.reddit.com', 'sh.reddit.com'],
  ],
  ['reddit', matchRedditShort, ['redd.it', 'www.redd.it']],
  ['reddit', matchRedditVideo, ['v.redd.it']],
  ['youtube', matchYoutube, ['youtube.com', 'www.youtube.com', 'm.youtube.com', 'music.youtube.com']],
  ['youtube', matchYoutubeShort, ['youtu.be', 'www.youtu.be']],
  ['tiktok', matchTiktok, ['tiktok.com', 'www.tiktok.com', 'm.tiktok.com']],
  ['tiktok', matchTiktokShort, ['vt.tiktok.com', 'vm.tiktok.com']],
];

/** Recognizes the post that a URL leads to. Refuses everything that is not on the list. */
export function parseSnsUrl(input: string): SnsPostUrl {
  let url: URL;
  try {
    url = new URL(input.trim());
  } catch {
    throw snsError('SNS_UNSUPPORTED_URL');
  }
  const isPlain =
    (url.protocol === 'https:' || url.protocol === 'http:') &&
    url.username === '' &&
    url.password === '' &&
    url.port === '';
  const entry = isPlain ? HOSTS.find(([, , hosts]) => hosts.includes(url.hostname)) : undefined;
  const post = entry?.[1](url);
  if (!entry || !post) throw snsError('SNS_UNSUPPORTED_URL');
  return { provider: entry[0], account: null, isShortLink: false, ...post };
}
