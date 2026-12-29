import { z } from 'zod';
import { AppError } from '../../errors.js';
import { isSnsError, snsError } from '../errors.js';
import type { XSession } from '../sessionStore.js';
import { statusError } from '../ssrf.js';
import type { SnsPostUrl } from '../urlParser.js';
import { withFallback } from '../ytDlp.js';
import type { ExtractContext, ExtractedMedia, ExtractedPost } from './types.js';
import { textOrNull } from './types.js';

const PAGE_HOSTS = ['x.com', 'www.x.com', 'twitter.com', 'www.twitter.com'];
const SCRIPT_HOSTS = ['abs.twimg.com'];
const MEDIA_HOSTS = ['pbs.twimg.com', 'video.twimg.com'];
const OPERATION = 'TweetResultByRestId';
const WEB_APP_TTL_MS = 6 * 60 * 60 * 1000;
/** X answers these when the cookies are no longer accepted, or the account is locked. */
const SESSION_ERROR_CODES = new Set([32, 64, 89, 326, 353]);

const FEATURES: Record<string, boolean> = {
  creator_subscriptions_tweet_preview_api_enabled: true,
  freedom_of_speech_not_reach_fetch_enabled: true,
  graphql_is_translatable_rweb_tweet_is_translatable_enabled: true,
  longform_notetweets_consumption_enabled: true,
  longform_notetweets_inline_media_enabled: true,
  longform_notetweets_rich_text_read_enabled: true,
  responsive_web_edit_tweet_api_enabled: true,
  responsive_web_enhance_cards_enabled: false,
  responsive_web_graphql_exclude_directive_enabled: true,
  responsive_web_graphql_skip_user_profile_image_extensions_enabled: false,
  responsive_web_graphql_timeline_navigation_enabled: true,
  responsive_web_media_download_video_enabled: false,
  responsive_web_twitter_article_tweet_consumption_enabled: false,
  standardized_nudges_misinfo: true,
  tweet_awards_web_tipping_enabled: false,
  tweet_with_visibility_results_prefer_gql_limited_actions_policy_enabled: true,
  tweetypie_unmention_optimization_enabled: true,
  verified_phone_label_enabled: false,
  view_counts_everywhere_api_enabled: true,
};

const variantSchema = z.object({
  url: z.string(),
  content_type: z.string().nullish(),
  bitrate: z.number().nullish(),
});
const mediaSchema = z.object({
  type: z.string(),
  media_url_https: z.string().nullish(),
  video_info: z.object({ variants: z.array(variantSchema) }).nullish(),
});
type XMedia = z.infer<typeof mediaSchema>;

interface XPost {
  title: string | null;
  author: string | null;
  media: XMedia[];
}

const syndicationSchema = z.object({
  __typename: z.literal('Tweet'),
  text: z.string().nullish(),
  user: z.object({ screen_name: z.string().nullish() }).nullish(),
  mediaDetails: z.array(mediaSchema).nullish(),
});

const fxSchema = z.object({
  tweet: z.object({
    text: z.string().nullish(),
    author: z.object({ screen_name: z.string().nullish() }).nullish(),
    media: z
      .object({
        all: z
          .array(
            z.object({
              type: z.string(),
              url: z.string(),
              variants: z.array(variantSchema).nullish(),
            }),
          )
          .nullish(),
      })
      .nullish(),
  }),
});

const legacySchema = z.object({
  full_text: z.string().nullish(),
  extended_entities: z.object({ media: z.array(mediaSchema) }).nullish(),
});
const userSchema = z.object({
  core: z.object({ screen_name: z.string().nullish() }).nullish(),
  legacy: z.object({ screen_name: z.string().nullish() }).nullish(),
});
const tweetSchema = z.object({
  core: z
    .object({ user_results: z.object({ result: userSchema.nullish() }).nullish() })
    .nullish(),
  legacy: legacySchema,
});
const graphqlSchema = z.object({
  data: z
    .object({
      tweetResult: z
        .object({
          result: z
            .object({ __typename: z.string(), reason: z.string().nullish(), tweet: z.unknown() })
            .passthrough()
            .nullish(),
        })
        .nullish(),
    })
    .nullish(),
  errors: z.array(z.object({ code: z.number().nullish(), message: z.string().nullish() })).nullish(),
});

/** The token that the embed script computes from the id. It is no secret. */
function syndicationToken(postId: string): string {
  return ((Number(postId) / 1e15) * Math.PI).toString(36).replace(/(0+|\.)/g, '');
}

/** Address of the uploaded picture instead of one of its smaller versions. */
export function originalImageUrl(url: string): string | null {
  if (!URL.canParse(url)) return null;
  const parsed = new URL(url);
  const match = /^(.+?)\.([a-z]{3,4})$/i.exec(parsed.pathname);
  const path = match?.[1] ?? parsed.pathname;
  const format = match?.[2] ?? parsed.searchParams.get('format') ?? 'jpg';
  return `https://${parsed.hostname}${path}?format=${format}&name=orig`;
}

export function bestMp4(media: XMedia): string | null {
  const [best] = (media.video_info?.variants ?? [])
    .filter(({ content_type: type, url }) => type === 'video/mp4' || (!type && /\.mp4(\?|$)/.test(url)))
    .sort((a, b) => (b.bitrate ?? 0) - (a.bitrate ?? 0));
  return best?.url ?? null;
}

export class XExtractor {
  /** Read from the scripts of the site, as both values change with its releases. */
  private webApp: { bearer: string; queryId: string; expiresAt: number } | null = null;

  async extract(post: SnsPostUrl, context: ExtractContext): Promise<ExtractedPost> {
    const session = await context.sessions.getX();
    const failures: AppError[] = [];
    // An account that can see the post is asked before FxTwitter, which is run by others and
    // should not hear of private posts. Public posts already come from the first source.
    const sources: Array<{ name: 'syndication' | 'graphql' | 'fx'; run: () => Promise<XPost> }> = [
      { name: 'syndication', run: () => this.fromSyndication(post, context) },
      ...(session ? [{ name: 'graphql' as const, run: () => this.fromGraphql(post, session, context) }] : []),
      { name: 'fx', run: () => this.fromFxTwitter(post, context) },
    ];
    for (const source of sources) {
      if (
        source.name === 'fx' &&
        failures.some((failure) =>
          isSnsError(failure, 'SNS_POST_RESTRICTED', 'SNS_AUTH_REQUIRED', 'SNS_AUTH_EXPIRED'),
        )
      ) {
        break;
      }
      let found: XPost;
      try {
        found = await source.run();
      } catch (error) {
        context.signal.throwIfAborted();
        if (!(error instanceof AppError) || isSnsError(error, 'SNS_URL_BLOCKED')) throw error;
        failures.push(error);
        continue;
      }
      if (found.media.length === 0) throw snsError('SNS_NO_MEDIA');
      return this.toExtracted(post, found, session, context);
    }

    const cause = this.explain(failures, session !== null);
    try {
      return await withFallback(cause, () => this.withYtDlp(post.sourceUrl, session, context));
    } catch (error) {
      context.signal.throwIfAborted();
      // yt-dlp words the same refusals less precisely.
      throw isSnsError(error, 'SNS_MEDIA_TOO_LARGE', 'SNS_STAGING_FULL', 'SNS_NO_MEDIA') ||
        isSnsError(cause, 'SNS_UPSTREAM_ERROR')
        ? this.explain([error as AppError], session !== null)
        : cause;
    }
  }

  /** The error that helps most: what to do about the login comes before anything else. */
  private explain(failures: AppError[], hasSession: boolean): AppError {
    const find = (...codes: Parameters<typeof isSnsError>[1][]) =>
      failures.find((failure) => isSnsError(failure, ...codes));
    const expired = find('SNS_AUTH_EXPIRED');
    if (expired) return expired;
    if (find('SNS_POST_RESTRICTED')) {
      return hasSession
        ? snsError('SNS_POST_RESTRICTED')
        : snsError('SNS_AUTH_REQUIRED', { provider: 'x' });
    }
    return (
      find('SNS_POST_NOT_FOUND') ??
      find('SNS_IP_BLOCKED', 'SNS_RATE_LIMITED') ??
      failures[0] ??
      snsError('SNS_UPSTREAM_ERROR')
    );
  }

  private async fromSyndication(post: SnsPostUrl, context: ExtractContext): Promise<XPost> {
    const query = new URLSearchParams({
      id: post.postId,
      token: syndicationToken(post.postId),
      lang: 'en',
    });
    const { status, json } = await context.http.getText(
      `https://cdn.syndication.twimg.com/tweet-result?${query}`,
      { allowedHosts: ['cdn.syndication.twimg.com'], signal: context.signal },
    );
    if (status !== 200) throw statusError(status);
    if ((json as { __typename?: unknown } | null)?.__typename === 'TweetTombstone') {
      throw snsError('SNS_POST_RESTRICTED');
    }
    const parsed = syndicationSchema.safeParse(json);
    if (!parsed.success) throw snsError('SNS_UPSTREAM_ERROR');
    const { text, user, mediaDetails } = parsed.data;
    return {
      title: textOrNull(text),
      author: textOrNull(user?.screen_name),
      media: mediaDetails ?? [],
    };
  }

  private async fromFxTwitter(post: SnsPostUrl, context: ExtractContext): Promise<XPost> {
    const { status, json } = await context.http.getText(
      `https://api.fxtwitter.com/i/status/${post.postId}`,
      { allowedHosts: ['api.fxtwitter.com'], signal: context.signal },
    );
    if (status === 401) throw snsError('SNS_POST_RESTRICTED');
    if (status !== 200) throw statusError(status);
    const parsed = fxSchema.safeParse(json);
    if (!parsed.success) throw snsError('SNS_UPSTREAM_ERROR');
    const { text, author, media } = parsed.data.tweet;
    return {
      title: textOrNull(text),
      author: textOrNull(author?.screen_name),
      media: (media?.all ?? []).map(({ type, url, variants }) =>
        type === 'photo'
          ? { type, media_url_https: url }
          : {
              type: type === 'gif' ? 'animated_gif' : 'video',
              video_info: { variants: variants?.length ? variants : [{ url }] },
            },
      ),
    };
  }

  private async fromGraphql(
    post: SnsPostUrl,
    session: XSession,
    context: ExtractContext,
  ): Promise<XPost> {
    const cookie = `auth_token=${session.authToken}; ct0=${session.ct0}`;
    const features = { ...FEATURES };
    const wasCached = this.webApp !== null && this.webApp.expiresAt > Date.now();
    let webApp = await this.loadWebApp(cookie, context);

    // One more try each for a new query id and for features that the site has added since.
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const query = new URLSearchParams({
        variables: JSON.stringify({
          tweetId: post.postId,
          withCommunity: false,
          includePromotedContent: false,
          withVoice: false,
        }),
        features: JSON.stringify(features),
        fieldToggles: JSON.stringify({ withArticleRichContentState: false }),
      });
      const { status, json } = await context.http.getText(
        `https://x.com/i/api/graphql/${webApp.queryId}/${OPERATION}?${query}`,
        {
          allowedHosts: ['x.com'],
          cookie,
          headers: {
            accept: '*/*',
            authorization: `Bearer ${webApp.bearer}`,
            'content-type': 'application/json',
            referer: 'https://x.com/',
            'x-csrf-token': session.ct0,
            'x-twitter-active-user': 'yes',
            'x-twitter-auth-type': 'OAuth2Session',
          },
          signal: context.signal,
        },
      );
      const parsed = graphqlSchema.safeParse(json);
      const errors = (parsed.success ? parsed.data.errors : null) ?? [];
      if (status === 401 || errors.some(({ code }) => SESSION_ERROR_CODES.has(code ?? 0))) {
        throw snsError('SNS_AUTH_EXPIRED', { provider: 'x' });
      }
      if (status === 404 && wasCached && attempt === 0) {
        this.webApp = null;
        webApp = await this.loadWebApp(cookie, context);
        continue;
      }
      const missing = errors.flatMap(
        ({ message }) =>
          /features cannot be null: ([\w, ]+)/.exec(message ?? '')?.[1]?.split(/,\s*/) ?? [],
      );
      if (status === 400 && missing.length > 0) {
        for (const name of missing) features[name] = false;
        continue;
      }
      // A query id that the site no longer knows says nothing about the post.
      if (status === 404) throw snsError('SNS_UPSTREAM_ERROR');
      if (status !== 200) throw statusError(status);
      if (!parsed.success) throw snsError('SNS_UPSTREAM_ERROR');
      return this.readGraphqlTweet(parsed.data.data?.tweetResult?.result);
    }
    throw snsError('SNS_UPSTREAM_ERROR');
  }

  private readGraphqlTweet(
    result: ({ __typename: string; reason?: string | null; tweet?: unknown } & object) | null | undefined,
  ): XPost {
    if (!result) throw snsError('SNS_POST_NOT_FOUND');
    if (result.__typename === 'TweetUnavailable' || result.__typename === 'TweetTombstone') {
      // Without a restriction as the reason, the post is deleted or its account is gone.
      throw snsError(
        result.__typename === 'TweetTombstone' || /nsfw|protected/i.test(result.reason ?? '')
          ? 'SNS_POST_RESTRICTED'
          : 'SNS_POST_NOT_FOUND',
      );
    }
    const parsed = tweetSchema.safeParse(
      result.__typename === 'TweetWithVisibilityResults' ? result.tweet : result,
    );
    if (!parsed.success) throw snsError('SNS_UPSTREAM_ERROR');
    const { core, legacy } = parsed.data;
    const user = core?.user_results?.result;
    return {
      title: textOrNull(legacy.full_text),
      author: textOrNull(user?.core?.screen_name) ?? textOrNull(user?.legacy?.screen_name),
      media: legacy.extended_entities?.media ?? [],
    };
  }

  private async loadWebApp(
    cookie: string,
    context: ExtractContext,
  ): Promise<{ bearer: string; queryId: string }> {
    if (this.webApp && this.webApp.expiresAt > Date.now()) return this.webApp;
    const page = await context.http.getText('https://x.com/home', {
      allowedHosts: PAGE_HOSTS,
      cookie,
      headers: { accept: 'text/html' },
      signal: context.signal,
    });
    if (page.status !== 200) throw statusError(page.status);
    const scriptUrl =
      /https:\/\/abs\.twimg\.com\/responsive-web\/client-web(?:-legacy)?\/main\.\w+\.js/.exec(page.text)?.[0];
    if (!scriptUrl) throw snsError('SNS_UPSTREAM_ERROR');
    const script = await context.http.getText(scriptUrl, {
      allowedHosts: SCRIPT_HOSTS,
      signal: context.signal,
    });
    if (script.status !== 200) throw statusError(script.status);
    const queryId = new RegExp(
      `queryId:\\s*"([\\w-]+)",\\s*operationName:\\s*"${OPERATION}"`,
    ).exec(script.text)?.[1];
    const bearer = /"(?:Bearer )?(A{10,}[\w%-]{40,})"/.exec(script.text)?.[1];
    if (!queryId || !bearer) throw snsError('SNS_UPSTREAM_ERROR');
    this.webApp = { bearer, queryId, expiresAt: Date.now() + WEB_APP_TTL_MS };
    return this.webApp;
  }

  private async toExtracted(
    post: SnsPostUrl,
    found: XPost,
    session: XSession | null,
    context: ExtractContext,
  ): Promise<ExtractedPost> {
    const media: ExtractedMedia[] = [];
    for (const [index, item] of found.media.entries()) {
      if (item.type === 'photo') {
        const url = item.media_url_https ? originalImageUrl(item.media_url_https) : null;
        if (!url) throw snsError('SNS_UPSTREAM_ERROR');
        media.push({ source: 'remote', kind: 'image', urls: [url], allowedHosts: MEDIA_HOSTS });
        continue;
      }
      const url = bestMp4(item);
      if (url) {
        media.push({ source: 'remote', kind: 'video', urls: [url], allowedHosts: MEDIA_HOSTS });
        continue;
      }
      // The number picks one video out of a post with several media.
      const single = await this.withYtDlp(`${post.sourceUrl}/video/${index + 1}`, session, context);
      media.push(...single.media.slice(0, 1));
    }
    return { title: found.title, author: found.author, media };
  }

  private withYtDlp(
    url: string,
    session: XSession | null,
    context: ExtractContext,
  ): Promise<ExtractedPost> {
    return context.ytDlp.download(
      {
        provider: 'x',
        url,
        cookies: session
          ? { domain: '.x.com', values: { auth_token: session.authToken, ct0: session.ct0 } }
          : undefined,
      },
      context,
    );
  }
}
