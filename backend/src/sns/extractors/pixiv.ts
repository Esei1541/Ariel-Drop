import path from 'node:path';
import { z } from 'zod';
import { snsError } from '../errors.js';
import { type TextResponse, statusError } from '../ssrf.js';
import type { SnsPostUrl } from '../urlParser.js';
import { convertUgoira, ugoiraFramesSchema } from '../ugoira.js';
import type { ExtractContext, ExtractedPost } from './types.js';
import { textOrNull } from './types.js';

const API_HOSTS = ['www.pixiv.net'];
const MEDIA_HOSTS = ['i.pximg.net', 'i-cf.pximg.net'];
/** The image server refuses requests that do not come from the site. */
const MEDIA_HEADERS = { referer: 'https://www.pixiv.net/' };
const UGOIRA = 2;

const envelopeSchema = z.object({ error: z.boolean(), body: z.unknown() });
const illustSchema = z.object({
  illustType: z.number(),
  illustTitle: z.string().nullish(),
  title: z.string().nullish(),
  userName: z.string().nullish(),
  urls: z.object({ original: z.string().nullish() }).nullish(),
});
const pagesSchema = z.array(z.object({ urls: z.object({ original: z.string().url() }) })).min(1);
const ugoiraSchema = z.object({
  originalSrc: z.string().url().nullish(),
  src: z.string().url().nullish(),
  frames: ugoiraFramesSchema,
});

/** Whether a firewall answered instead of Pixiv, whose own errors are JSON. */
function isBlockedAnswer({ status, headers, json }: TextResponse): boolean {
  return (
    headers.has('cf-mitigated') ||
    ((status === 403 || status === 503) && !envelopeSchema.safeParse(json).success)
  );
}

export async function extractPixiv(post: SnsPostUrl, context: ExtractContext): Promise<ExtractedPost> {
  const session = await context.sessions.getPixiv();
  if (!session) throw snsError('SNS_AUTH_REQUIRED', { provider: 'pixiv' });

  const request = async (apiPath: string) => {
    const answer = await context.http.getText(`https://www.pixiv.net/ajax/${apiPath}`, {
      allowedHosts: API_HOSTS,
      headers: {
        accept: 'application/json',
        referer: `https://www.pixiv.net/artworks/${post.postId}`,
      },
      cookie: `PHPSESSID=${session.phpSessId}`,
      signal: context.signal,
    });
    if (isBlockedAnswer(answer)) throw snsError('SNS_IP_BLOCKED');
    if (answer.status === 429) throw snsError('SNS_RATE_LIMITED');
    if (answer.status === 401 || answer.status === 403) {
      throw snsError('SNS_AUTH_EXPIRED', { provider: 'pixiv' });
    }
    return answer;
  };

  /** Pixiv hides restricted works from visitors as if they were gone, so the login is checked. */
  const assertLoggedIn = async () => {
    const answer = await request('user/extra');
    const envelope = envelopeSchema.safeParse(answer.json);
    if (answer.status !== 404 && envelope.success && envelope.data.error) {
      throw snsError('SNS_AUTH_EXPIRED', { provider: 'pixiv' });
    }
  };

  const load = async <T>(apiPath: string, schema: z.ZodType<T>): Promise<T> => {
    const answer = await request(apiPath);
    const envelope = envelopeSchema.safeParse(answer.json);
    if (!envelope.success) throw statusError(answer.status);
    if (envelope.data.error || answer.status !== 200) {
      await assertLoggedIn();
      throw answer.status === 200 ? snsError('SNS_POST_NOT_FOUND') : statusError(answer.status);
    }
    const body = schema.safeParse(envelope.data.body);
    if (!body.success) throw snsError('SNS_UPSTREAM_ERROR');
    return body.data;
  };

  const illust = await load(`illust/${post.postId}`, illustSchema);
  if (illust.urls && !illust.urls.original) {
    await assertLoggedIn();
    throw snsError('SNS_POST_RESTRICTED');
  }
  const info = {
    title: textOrNull(illust.illustTitle) ?? textOrNull(illust.title),
    author: textOrNull(illust.userName),
  };

  if (illust.illustType === UGOIRA) {
    const ugoira = await load(`illust/${post.postId}/ugoira_meta`, ugoiraSchema);
    const zipUrl = ugoira.originalSrc ?? ugoira.src;
    if (!zipUrl) throw snsError('SNS_UPSTREAM_ERROR');
    const zipPath = path.join(context.workDir, 'ugoira.zip');
    await context.http.download(zipUrl, zipPath, {
      allowedHosts: MEDIA_HOSTS,
      headers: MEDIA_HEADERS,
      signal: context.signal,
      budget: context.budget,
    });
    const filePath = await convertUgoira(zipPath, ugoira.frames, context);
    return { ...info, media: [{ source: 'file', kind: 'video', filePath }] };
  }

  const pages = await load(`illust/${post.postId}/pages`, pagesSchema);
  return {
    ...info,
    media: pages.map(({ urls }) => ({
      source: 'remote',
      kind: 'image',
      urls: [urls.original],
      allowedHosts: MEDIA_HOSTS,
      headers: MEDIA_HEADERS,
    })),
  };
}
