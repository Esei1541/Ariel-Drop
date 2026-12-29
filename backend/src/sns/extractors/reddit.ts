import { z } from 'zod';
import { isSnsError, snsError } from '../errors.js';
import { statusError } from '../ssrf.js';
import { type SnsPostUrl, parseSnsUrl } from '../urlParser.js';
import type { ExtractContext, ExtractedMedia, ExtractedPost } from './types.js';
import { textOrNull } from './types.js';

const PAGE_HOSTS = ['reddit.com', 'www.reddit.com', 'old.reddit.com', 'v.redd.it'];
const MEDIA_HOSTS = ['i.redd.it', 'preview.redd.it'];

const IMAGE_EXTENSIONS: Record<string, string> = {
  'image/jpg': 'jpg',
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/gif': 'gif',
  'image/webp': 'webp',
};

const postSchema = z.object({
  title: z.string().nullish(),
  author: z.string().nullish(),
  is_video: z.boolean().nullish(),
  removed_by_category: z.string().nullish(),
  url_overridden_by_dest: z.string().nullish(),
  gallery_data: z.object({ items: z.array(z.object({ media_id: z.string() })) }).nullish(),
  media_metadata: z
    .record(
      z.object({
        status: z.string().nullish(),
        m: z.string().nullish(),
        s: z.object({ u: z.string().nullish(), gif: z.string().nullish() }).nullish(),
      }),
    )
    .nullish(),
});
const listingSchema = z
  .array(z.object({ data: z.object({ children: z.array(z.object({ data: z.unknown() })) }) }))
  .min(1);

const image = (urls: string[]): ExtractedMedia => ({
  source: 'remote',
  kind: 'image',
  urls,
  allowedHosts: MEDIA_HOSTS,
});

const isDirectImage = (url: string | null | undefined): url is string =>
  !!url && URL.canParse(url) && MEDIA_HOSTS.includes(new URL(url).hostname);

function imagesOf(data: z.infer<typeof postSchema>): ExtractedMedia[] {
  const gallery = (data.gallery_data?.items ?? []).flatMap(({ media_id: id }) => {
    const metadata = data.media_metadata?.[id];
    if (!metadata || metadata.status === 'failed') return [];
    const extension = IMAGE_EXTENSIONS[metadata.m ?? ''];
    // The uploaded file comes first, then the rendition that the page shows.
    const urls = [
      ...(extension && /^\w+$/.test(id) ? [`https://i.redd.it/${id}.${extension}`] : []),
      ...[metadata.s?.gif, metadata.s?.u].filter(isDirectImage),
    ];
    return urls.length > 0 ? [image(urls)] : [];
  });
  if (gallery.length > 0) return gallery;
  return isDirectImage(data.url_overridden_by_dest) ? [image([data.url_overridden_by_dest])] : [];
}

/** Follows a share link until it names the post. */
async function resolveShareLink(post: SnsPostUrl, context: ExtractContext): Promise<SnsPostUrl> {
  let found: SnsPostUrl | null = null;
  await context.http.request(
    post.sourceUrl,
    { allowedHosts: PAGE_HOSTS, signal: context.signal },
    (url) => {
      try {
        const next = parseSnsUrl(url.href);
        if (next.provider === 'reddit' && !next.isShortLink) found = next;
      } catch {
        // Not a post yet, for example a detour through another host name.
      }
      return found !== null;
    },
  ).then(({ response }) => (found ? undefined : response.body?.cancel()));
  if (!found) throw snsError('SNS_POST_NOT_FOUND');
  return found;
}

export async function extractReddit(
  link: SnsPostUrl,
  context: ExtractContext,
): Promise<ExtractedPost & { sourceUrl: string; postId: string }> {
  const post = link.isShortLink ? await resolveShareLink(link, context) : link;
  const location = { sourceUrl: post.sourceUrl, postId: post.postId };
  const downloadVideo = () =>
    context.ytDlp.download({ provider: 'reddit', url: post.sourceUrl }, context);

  const { status, json } = await context.http.getText(
    `https://www.reddit.com/comments/${post.postId}.json?raw_json=1&limit=1`,
    { allowedHosts: PAGE_HOSTS, headers: { accept: 'application/json' }, signal: context.signal },
  );
  if (status !== 200) {
    const reason = z.object({ reason: z.string() }).safeParse(json);
    if (status === 403 && reason.success) throw snsError('SNS_POST_RESTRICTED');
    const refusal = statusError(status);
    if (!isSnsError(refusal, 'SNS_IP_BLOCKED')) throw refusal;
    // yt-dlp can look like a browser, which may still get an answer for videos.
    try {
      return { ...(await downloadVideo()), ...location };
    } catch {
      context.signal.throwIfAborted();
      throw refusal;
    }
  }

  const listing = listingSchema.safeParse(json);
  const outer = postSchema
    .extend({ crosspost_parent_list: z.array(postSchema).nullish() })
    .safeParse(listing.success ? listing.data[0]?.data.children[0]?.data : undefined);
  if (!outer.success) throw snsError('SNS_UPSTREAM_ERROR');
  const info = { title: textOrNull(outer.data.title), author: textOrNull(outer.data.author) };

  // A crosspost shows the media of the post that it repeats.
  for (const data of [outer.data, ...(outer.data.crosspost_parent_list ?? [])]) {
    const media = imagesOf(data);
    if (media.length > 0) return { ...info, ...location, media };
    if (data.is_video) return { ...info, ...location, media: (await downloadVideo()).media };
  }
  throw snsError(outer.data.removed_by_category ? 'SNS_POST_NOT_FOUND' : 'SNS_NO_MEDIA');
}
