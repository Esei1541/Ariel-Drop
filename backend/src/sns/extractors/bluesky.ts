import { z } from 'zod';
import { isSnsError, snsError } from '../errors.js';
import { downloadHls } from '../hls.js';
import { statusError } from '../ssrf.js';
import type { SnsPostUrl } from '../urlParser.js';
import { withFallback } from '../ytDlp.js';
import type { ExtractContext, ExtractedPost } from './types.js';
import { textOrNull } from './types.js';

const API_HOSTS = ['public.api.bsky.app'];
const MEDIA_HOSTS = ['cdn.bsky.app', 'video.bsky.app', 'video.cdn.bsky.app'];

const mediaSchema = z.object({
  images: z.array(z.object({ fullsize: z.string().url() })).optional(),
  playlist: z.string().url().optional(),
});
const threadSchema = z.object({
  thread: z.object({
    post: z
      .object({
        author: z.object({ handle: z.string().nullish() }),
        record: z.object({ text: z.string().nullish() }).nullish(),
        /** A post that quotes another one keeps its own media one level deeper. */
        embed: mediaSchema.extend({ media: mediaSchema.optional() }).optional(),
      })
      .optional(),
  }),
});

export async function extractBluesky(
  post: SnsPostUrl,
  context: ExtractContext,
): Promise<ExtractedPost> {
  const query = new URLSearchParams({
    uri: `at://${post.account}/app.bsky.feed.post/${post.postId}`,
    depth: '0',
    parentHeight: '0',
  });
  const { status, json } = await context.http.getText(
    `https://public.api.bsky.app/xrpc/app.bsky.feed.getPostThread?${query}`,
    { allowedHosts: API_HOSTS, headers: { accept: 'application/json' }, signal: context.signal },
  );
  // An unknown account or post is a bad request here.
  if (status === 400) throw snsError('SNS_POST_NOT_FOUND');
  if (status !== 200) throw statusError(status);
  const parsed = threadSchema.safeParse(json);
  if (!parsed.success) throw snsError('SNS_UPSTREAM_ERROR');
  const found = parsed.data.thread.post;
  if (!found) throw snsError('SNS_POST_NOT_FOUND');

  const info = { title: textOrNull(found.record?.text), author: textOrNull(found.author.handle) };
  const { images = [], playlist } = found.embed?.media ?? found.embed ?? {};
  if (images.length > 0) {
    return {
      ...info,
      media: images.map(({ fullsize }) => ({
        source: 'remote',
        kind: 'image',
        urls: [fullsize],
        allowedHosts: MEDIA_HOSTS,
      })),
    };
  }
  if (!playlist) throw snsError('SNS_NO_MEDIA');
  try {
    const filePath = await downloadHls(playlist, MEDIA_HOSTS, context);
    return { ...info, media: [{ source: 'file', kind: 'video', filePath }] };
  } catch (error) {
    // Encrypted or otherwise unusual playlists.
    if (!isSnsError(error, 'SNS_EXTRACTION_FAILED')) throw error;
    const { media } = await withFallback(error, () =>
      context.ytDlp.download({ provider: 'bluesky', url: post.sourceUrl }, context),
    );
    return { ...info, media };
  }
}
