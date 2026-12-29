import crypto from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import archiver from 'archiver';
import sharp from 'sharp';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { AppConfig } from '../src/config.js';
import type { SnsJobDto } from '../src/sns/stagingService.js';
import { type TestContext, createTestContext } from './helpers.js';
import { FakeWeb, writeFakeYtDlp } from './snsHelpers.js';
import { exists, ffmpeg, makeClip, packetRange, videoSize, waitUntil } from './videoHelpers.js';

const contexts: TestContext[] = [];
let toolDir: string;
let web: FakeWeb;
let clip: Buffer;

beforeAll(async () => {
  clip = await makeClip({ size: '320x240', seconds: 1 });
});
beforeEach(async () => {
  toolDir = await fs.mkdtemp(path.join(os.tmpdir(), 'arieldrop-tools-'));
  web = new FakeWeb();
});
afterEach(async () => {
  while (contexts.length > 0) await contexts.pop()!.cleanup();
  await fs.rm(toolDir, { recursive: true, force: true });
});

async function setup(overrides: Partial<AppConfig> = {}): Promise<TestContext> {
  const ctx = await createTestContext(overrides, { sns: web.options });
  contexts.push(ctx);
  return ctx;
}

const setupWithYtDlp = async (body: string, overrides: Partial<AppConfig> = {}) =>
  setup({ ytDlpPath: await writeFakeYtDlp(toolDir, body), ...overrides });

const extract = (ctx: TestContext, url: string) =>
  ctx.server.internalApp.inject({ method: 'POST', url: '/api/v1/sns/extract', payload: { url } });

async function extractJob(ctx: TestContext, url: string): Promise<SnsJobDto> {
  const res = await extract(ctx, url);
  expect(res.json()).not.toHaveProperty('error');
  expect(res.statusCode).toBe(201);
  return res.json<SnsJobDto>();
}

async function expectError(ctx: TestContext, url: string, statusCode: number, code: string) {
  const res = await extract(ctx, url);
  expect(res.json<{ error: { code: string } }>().error?.code).toBe(code);
  expect(res.statusCode).toBe(statusCode);
  // A failed extraction leaves neither files nor counted bytes behind.
  expect(await fs.readdir(path.join(ctx.dataDir, 'sns-staging'))).toEqual([]);
  expect(ctx.server.sns.usedBytes).toBe(0);
  return res;
}

const saveSession = async (ctx: TestContext, provider: string, payload: object) => {
  const res = await ctx.server.internalApp.inject({
    method: 'PUT',
    url: `/api/v1/sns/sessions/${provider}`,
    payload,
  });
  expect(res.statusCode).toBe(200);
};

const download = async (ctx: TestContext, job: SnsJobDto, index = 0) =>
  (
    await ctx.server.internalApp.inject({
      method: 'GET',
      url: `/api/v1/sns/jobs/${job.jobId}/files/${job.files[index]!.id}/download`,
    })
  ).rawPayload;

const picture = (color: string, format: 'jpeg' | 'png' = 'jpeg', width = 60, height = 40) =>
  sharp({ create: { width, height, channels: 3, background: color } }).toFormat(format).toBuffer();

const sha256 = (content: Buffer) => crypto.createHash('sha256').update(content).digest('hex');

const SYNDICATION = 'https://cdn.syndication.twimg.com/tweet-result';
const FX = 'https://api.fxtwitter.com/';
const X_URL = 'https://x.com/sample_artist/status/12345';
const X_SESSION = { authToken: 'sample-auth-token-value', ct0: 'sample-csrf-value' };

describe('X', () => {
  it('stages images, GIFs and videos of a public post in their order', async () => {
    const [first, second] = [await picture('red'), await picture('blue', 'png')];
    web
      .json(SYNDICATION, {
        __typename: 'Tweet',
        text: 'Sample post',
        user: { screen_name: 'sample_artist' },
        mediaDetails: [
          { type: 'photo', media_url_https: 'https://pbs.twimg.com/media/First.jpg' },
          {
            type: 'video',
            video_info: {
              variants: [
                { content_type: 'video/mp4', bitrate: 1, url: 'https://video.twimg.com/low.mp4' },
                { content_type: 'video/mp4', bitrate: 2, url: 'https://video.twimg.com/high.mp4' },
              ],
            },
          },
          { type: 'photo', media_url_https: 'https://pbs.twimg.com/media/Second.png' },
          {
            type: 'animated_gif',
            video_info: {
              variants: [{ content_type: 'video/mp4', bitrate: 0, url: 'https://video.twimg.com/gif.mp4' }],
            },
          },
        ],
      })
      .bytes('https://pbs.twimg.com/media/First?format=jpg&name=orig', first)
      .bytes('https://pbs.twimg.com/media/Second?format=png&name=orig', second)
      .bytes('https://video.twimg.com/high.mp4', clip)
      .bytes('https://video.twimg.com/gif.mp4', clip);
    const ctx = await setup();
    const job = await extractJob(ctx, `${X_URL}?s=20`);

    expect(job).toMatchObject({
      provider: 'x',
      sourceUrl: 'https://x.com/i/status/12345',
      title: 'Sample post',
      author: 'sample_artist',
      expiresAt: ctx.nowMs() + 30 * 60 * 1000,
    });
    expect(job.files.map((file) => [file.sortOrder, file.originalName, file.mimeType])).toEqual([
      [0, 'x_sample_artist_12345_01.jpg', 'image/jpeg'],
      [1, 'x_sample_artist_12345_02.mp4', 'video/mp4'],
      [2, 'x_sample_artist_12345_03.png', 'image/png'],
      [3, 'x_sample_artist_12345_04.mp4', 'video/mp4'],
    ]);
    expect(job.files[0]).toMatchObject({
      size: first.length,
      sha256: sha256(first),
      width: 60,
      height: 40,
      durationSec: null,
      hasThumbnail: true,
    });
    expect(job.files[1]).toMatchObject({ sha256: sha256(clip), width: 320, height: 240, hasThumbnail: true });
    expect(job.files[1]!.durationSec).toBeCloseTo(1, 1);
    expect(await download(ctx, job, 2)).toEqual(second);
    // Working files are gone, and only the media count against the limit.
    const jobDir = path.join(ctx.dataDir, 'sns-staging', job.jobId);
    expect(await fs.readdir(jobDir)).not.toContain('work');
    expect(ctx.server.sns.usedBytes).toBe(first.length + second.length + 2 * clip.length);
  });

  it('falls back to FxTwitter and asks for a login when the post is restricted', async () => {
    web
      .json(SYNDICATION, {}, 404)
      .json(FX, {
        code: 200,
        tweet: {
          text: 'Sample',
          author: { screen_name: 'sample_artist' },
          media: { all: [{ type: 'photo', url: 'https://pbs.twimg.com/media/First.jpg?name=orig' }] },
        },
      })
      .bytes('https://pbs.twimg.com/media/First?format=jpg&name=orig', await picture('red'));
    const ctx = await setup();
    expect((await extractJob(ctx, X_URL)).files).toHaveLength(1);

    web.json(SYNDICATION, { __typename: 'TweetTombstone' });
    const res = await extract(ctx, X_URL);
    expect(res.statusCode).toBe(401);
    expect(res.json()).toMatchObject({ error: { code: 'SNS_AUTH_REQUIRED', details: { provider: 'x' } } });
    expect(web.to(FX)).toHaveLength(1);
  });

  it('returns permanent extraction error when all CDN media candidates return 404', async () => {
    web
      .json(SYNDICATION, {
        __typename: 'Tweet',
        text: 'Missing CDN',
        user: { screen_name: 'sample_artist' },
        mediaDetails: [{ type: 'photo', media_url_https: 'https://pbs.twimg.com/media/Gone.jpg' }],
      })
      .on('https://pbs.twimg.com/media/Gone', () => new Response(null, { status: 404 }));
    const ctx = await setup();
    await expectError(ctx, X_URL, 502, 'SNS_EXTRACTION_FAILED');
  });

  it('tells apart posts without media, missing posts and blocked servers', async () => {
    const ctx = await setup();
    web.json(SYNDICATION, { __typename: 'Tweet', text: 'Only text' });
    await expectError(ctx, X_URL, 422, 'SNS_NO_MEDIA');
    web.json(SYNDICATION, {}, 404).json(FX, { code: 404 }, 404);
    await expectError(ctx, X_URL, 404, 'SNS_POST_NOT_FOUND');
    web.json(SYNDICATION, {}, 403).json(FX, {}, 403);
    await expectError(ctx, X_URL, 502, 'SNS_IP_BLOCKED');
  });

  /** The parts of the site that lead to a GraphQL request. */
  function serveWebApp(queryId = 'SampleQueryId') {
    web
      .on('https://x.com/home', () => new Response('<script src="https://abs.twimg.com/responsive-web/client-web/main.0abc.js"></script>'))
      .on('https://abs.twimg.com/responsive-web/client-web/main.0abc.js', () =>
        new Response(
          `a="${'A'.repeat(20)}sampleBearer${'x'.repeat(40)}";e.exports={queryId:"${queryId}",operationName:"TweetResultByRestId",operationType:"query"}`,
        ),
      );
  }

  it('reads restricted posts with the stored login, before asking FxTwitter', async () => {
    serveWebApp();
    let answers = 0;
    web
      .json(SYNDICATION, { __typename: 'TweetTombstone' })
      .on('https://x.com/i/api/graphql/SampleQueryId/TweetResultByRestId', (url) => {
        answers += 1;
        const features = JSON.parse(url.searchParams.get('features')!) as Record<string, boolean>;
        if (!('sample_new_feature' in features)) {
          return Response.json(
            { errors: [{ code: 336, message: 'The following features cannot be null: sample_new_feature' }] },
            { status: 400 },
          );
        }
        return Response.json({
          data: {
            tweetResult: {
              result: {
                __typename: 'TweetWithVisibilityResults',
                tweet: {
                  core: { user_results: { result: { core: { screen_name: 'sample_artist' } } } },
                  legacy: {
                    full_text: 'Restricted',
                    extended_entities: {
                      media: [{ type: 'photo', media_url_https: 'https://pbs.twimg.com/media/First.jpg' }],
                    },
                  },
                },
              },
            },
          },
        });
      })
      .bytes('https://pbs.twimg.com/media/First', await picture('red'));
    const ctx = await setup();
    await saveSession(ctx, 'x', X_SESSION);
    const job = await extractJob(ctx, X_URL);
    expect(job).toMatchObject({ title: 'Restricted', author: 'sample_artist' });
    expect(answers).toBe(2);
    expect(JSON.stringify(job)).not.toMatch(/sample-auth-token|sample-csrf/);

    const graphql = web.to('https://x.com/i/api/')[0]!;
    expect(graphql.headers.cookie).toBe('auth_token=sample-auth-token-value; ct0=sample-csrf-value');
    expect(graphql.headers['x-csrf-token']).toBe('sample-csrf-value');
    expect(web.to(FX)).toHaveLength(0);
    for (const { url, headers } of web.requests.filter((request) => !request.url.startsWith('https://x.com/'))) {
      expect(`${url} ${JSON.stringify(headers)}`).not.toMatch(/sample-auth-token|sample-csrf/);
    }

    // The query id is kept, so the site is not loaded again.
    await extractJob(ctx, X_URL);
    expect(web.to('https://x.com/home')).toHaveLength(1);
  });

  it('reports an expired login only when nothing else could read the post', async () => {
    serveWebApp();
    web
      .json(SYNDICATION, { __typename: 'TweetTombstone' })
      .json('https://x.com/i/api/graphql/', { errors: [{ code: 32, message: 'Could not authenticate you' }] }, 401);
    const ctx = await setup();
    await saveSession(ctx, 'x', X_SESSION);
    await expectError(ctx, X_URL, 401, 'SNS_AUTH_EXPIRED');
    expect(web.to(FX)).toHaveLength(0);
  });

  it('hands the login to yt-dlp in a private file as the last resort', async () => {
    web.json(SYNDICATION, {}, 500).json(FX, {}, 500).json('https://x.com/home', {}, 500);
    const clipPath = path.join(toolDir, 'clip.mp4');
    const cookieLog = path.join(toolDir, 'cookies');
    await fs.writeFile(clipPath, clip);
    const ctx = await setupWithYtDlp(`
      const cookies = args[args.indexOf('--cookies') + 1];
      fs.writeFileSync(${JSON.stringify(cookieLog)}, JSON.stringify([
        fs.statSync(cookies).mode & 0o777, fs.readFileSync(cookies, 'utf8'), args.join(' '),
      ]));
      fs.copyFileSync(${JSON.stringify(clipPath)}, output + '/media_001.mp4');
      console.log(JSON.stringify({ title: 'Sample', uploader: 'sample_artist' }));
    `);
    await saveSession(ctx, 'x', X_SESSION);
    expect((await extractJob(ctx, X_URL)).files[0]!.sha256).toBe(sha256(clip));
    const [mode, cookies, args] = JSON.parse(await fs.readFile(cookieLog, 'utf8')) as [number, string, string];
    expect(mode).toBe(0o600);
    expect(cookies).toContain('.x.com\tTRUE\t/\tTRUE\t2147483647\tauth_token\tsample-auth-token-value');
    expect(args).not.toContain('sample-auth-token-value');
  });
});

describe('Pixiv', () => {
  const PIXIV_URL = 'https://www.pixiv.net/en/artworks/777';
  const AJAX = 'https://www.pixiv.net/ajax/';
  const connect = (ctx: TestContext) => saveSession(ctx, 'pixiv', { phpSessId: 'sample-php-session' });
  const illust = (illustType: number) => ({
    error: false,
    body: {
      illustType,
      illustTitle: '샘플 그림',
      userName: '샘플 작가',
      urls: { original: 'https://i.pximg.net/img-original/777_p0.png' },
    },
  });

  it('downloads every page of a work in order with the referer that the image server needs', async () => {
    const pages = [await picture('red', 'png'), await picture('blue', 'png'), await picture('green', 'png')];
    web
      .json(`${AJAX}illust/777`, illust(1))
      .json(`${AJAX}illust/777/pages`, {
        error: false,
        body: pages.map((_, index) => ({ urls: { original: `https://i.pximg.net/img-original/777_p${index}.png` } })),
      });
    pages.forEach((page, index) => web.bytes(`https://i.pximg.net/img-original/777_p${index}.png`, page));
    const ctx = await setup();
    await connect(ctx);
    const job = await extractJob(ctx, PIXIV_URL);
    expect(job).toMatchObject({ provider: 'pixiv', title: '샘플 그림', author: '샘플 작가' });
    expect(job.files.map((file) => file.sha256)).toEqual(pages.map(sha256));
    expect(job.files[2]!.originalName).toBe('pixiv_샘플_작가_777_03.png');

    expect(web.to(AJAX)[0]!.headers).toMatchObject({
      cookie: 'PHPSESSID=sample-php-session',
      referer: 'https://www.pixiv.net/artworks/777',
    });
    for (const { headers } of web.to('https://i.pximg.net/')) {
      expect(headers.referer).toBe('https://www.pixiv.net/');
      expect(headers.cookie).toBeUndefined();
    }
  });

  it('turns an ugoira into a video that keeps the time of each frame', async () => {
    const delays = [33, 120, 70, 500];
    const colors = ['red', 'green', 'blue', 'white'];
    const archive = archiver('zip', { store: true });
    const chunks: Buffer[] = [];
    archive.on('data', (chunk: Buffer) => chunks.push(chunk));
    for (const [index, color] of colors.entries()) {
      // An odd size, which H.264 cannot store as it is.
      archive.append(await picture(color, 'jpeg', 101, 75), { name: `00000${index}.jpg` });
    }
    const ended = once(archive, 'end');
    await archive.finalize();
    await ended;
    web
      .json(`${AJAX}illust/777`, illust(2))
      .json(`${AJAX}illust/777/ugoira_meta`, {
        error: false,
        body: {
          originalSrc: 'https://i.pximg.net/img-zip-ugoira/777_ugoira1920x1080.zip',
          frames: delays.map((delay, index) => ({ file: `00000${index}.jpg`, delay })),
        },
      })
      .bytes('https://i.pximg.net/img-zip-ugoira/', Buffer.concat(chunks));
    const ctx = await setup();
    await connect(ctx);
    const job = await extractJob(ctx, PIXIV_URL);
    expect(job.files).toHaveLength(1);
    expect(job.files[0]).toMatchObject({ mimeType: 'video/mp4', width: 100, height: 74, hasThumbnail: true });
    expect(job.files[0]!.durationSec).toBeCloseTo(0.723, 2);

    const video = await download(ctx, job);
    expect(await videoSize(video)).toBe('h264,100,74,yuv420p');
    // Four frames, and the last one again at the very end.
    const range = await packetRange(video, 'v');
    expect(range).toMatchObject({ first: 0, count: 5 });
    expect(range!.last).toBeCloseTo(0.723, 2);
    expect(ctx.server.sns.usedBytes).toBe(video.length);
  });

  it('refuses a damaged ugoira', async () => {
    web
      .json(`${AJAX}illust/777`, illust(2))
      .json(`${AJAX}illust/777/ugoira_meta`, {
        error: false,
        body: { src: 'https://i.pximg.net/a.zip', frames: [{ file: '../../evil.jpg', delay: 10 }] },
      })
      .bytes('https://i.pximg.net/a.zip', Buffer.from('not a zip'));
    const ctx = await setup();
    await connect(ctx);
    await expectError(ctx, PIXIV_URL, 502, 'SNS_EXTRACTION_FAILED');
  });

  it('tells apart a missing login, an expired one and a blocked server', async () => {
    const ctx = await setup();
    await expectError(ctx, PIXIV_URL, 401, 'SNS_AUTH_REQUIRED');
    expect(web.requests).toHaveLength(0);
    await connect(ctx);

    web.json(`${AJAX}illust/777`, { error: true, message: '', body: [] }, 401);
    await expectError(ctx, PIXIV_URL, 401, 'SNS_AUTH_EXPIRED');

    // Visitors are told that a restricted work does not exist.
    web
      .json(`${AJAX}illust/777`, { error: true, message: '', body: [] }, 404)
      .json(`${AJAX}user/extra`, { error: true, message: '', body: [] }, 401);
    await expectError(ctx, PIXIV_URL, 401, 'SNS_AUTH_EXPIRED');
    web.json(`${AJAX}user/extra`, { error: false, body: {} });
    await expectError(ctx, PIXIV_URL, 404, 'SNS_POST_NOT_FOUND');

    web.on(`${AJAX}illust/777`, () => new Response('<title>Just a moment...</title>', { status: 403 }));
    await expectError(ctx, PIXIV_URL, 502, 'SNS_IP_BLOCKED');
    web.on(
      `${AJAX}illust/777`,
      () => new Response('<title>Checking</title>', { status: 200, headers: { 'cf-mitigated': 'challenge' } }),
    );
    await expectError(ctx, PIXIV_URL, 502, 'SNS_IP_BLOCKED');
  });
});

describe('Bluesky', () => {
  const BSKY_URL = 'https://bsky.app/profile/artist.example.com/post/3kabc';
  const API = 'https://public.api.bsky.app/xrpc/app.bsky.feed.getPostThread';
  const serve = (embed: unknown) =>
    web.json(API, {
      thread: { post: { author: { handle: 'artist.example.com' }, record: { text: 'Sample' }, embed } },
    });

  it('stages images in order, also next to a quoted post', async () => {
    const images = [await picture('red'), await picture('blue')];
    serve({
      media: { images: images.map((_, index) => ({ fullsize: `https://cdn.bsky.app/img/full/${index}@jpeg` })) },
    });
    images.forEach((image, index) => web.bytes(`https://cdn.bsky.app/img/full/${index}@jpeg`, image));
    const ctx = await setup();
    const job = await extractJob(ctx, BSKY_URL);
    expect(job.files.map((file) => file.sha256)).toEqual(images.map(sha256));
    expect(job.author).toBe('artist.example.com');
    expect(new URL(web.to(API)[0]!.url).searchParams.get('uri')).toBe(
      'at://artist.example.com/app.bsky.feed.post/3kabc',
    );
  });

  it('joins the best HLS variant into an MP4', async () => {
    const playlistDir = path.join(toolDir, 'hls');
    await fs.mkdir(playlistDir);
    await fs.writeFile(path.join(toolDir, 'clip.mp4'), clip);
    await ffmpeg([
      '-i', path.join(toolDir, 'clip.mp4'), '-c', 'copy', '-f', 'hls', '-hls_time', '0.3',
      '-hls_list_size', '0', path.join(playlistDir, 'video.m3u8'),
    ]);
    serve({ playlist: 'https://video.bsky.app/watch/sample/playlist.m3u8' });
    web.on('https://video.bsky.app/watch/sample/playlist.m3u8', () =>
      new Response(
        '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1,RESOLUTION=160x120\nlow/video.m3u8\n' +
          '#EXT-X-STREAM-INF:BANDWIDTH=2,RESOLUTION=320x240\nhigh/video.m3u8\n',
      ),
    );
    for (const name of await fs.readdir(playlistDir)) {
      web.bytes(`https://video.bsky.app/watch/sample/high/${name}`, await fs.readFile(path.join(playlistDir, name)));
    }
    const ctx = await setup();
    const job = await extractJob(ctx, BSKY_URL);
    expect(job.files[0]).toMatchObject({ mimeType: 'video/mp4', width: 320, height: 240 });
    expect(job.files[0]!.durationSec).toBeCloseTo(1, 0);
    expect(await packetRange(await download(ctx, job), 'v')).toMatchObject({ count: 30 });
  });

  it('never follows a playlist to another host', async () => {
    serve({ playlist: 'https://video.bsky.app/list.m3u8' }).on('https://video.bsky.app/list.m3u8', () =>
      new Response('#EXTM3U\n#EXTINF:1,\nhttp://169.254.169.254/latest/meta-data\n'),
    );
    const ctx = await setup();
    await expectError(ctx, BSKY_URL, 400, 'SNS_URL_BLOCKED');
    serve({ images: [{ fullsize: 'http://127.0.0.1/a.jpg' }] });
    await expectError(ctx, BSKY_URL, 400, 'SNS_URL_BLOCKED');
    serve(undefined);
    await expectError(ctx, BSKY_URL, 422, 'SNS_NO_MEDIA');
    web.json(API, { error: 'NotFound' }, 400);
    await expectError(ctx, BSKY_URL, 404, 'SNS_POST_NOT_FOUND');
  });
});

describe('Reddit', () => {
  const API = 'https://www.reddit.com/comments/1abc.json';
  const serve = (data: object) =>
    web.json(API, [{ data: { children: [{ data: { title: 'Sample', author: 'sample_user', ...data } }] } }]);

  it('stages a gallery in the order of the post, found through a share link', async () => {
    const [first, second] = [await picture('red'), await picture('blue', 'png')];
    serve({
      gallery_data: { items: [{ media_id: 'bbb' }, { media_id: 'aaa' }] },
      media_metadata: {
        aaa: { status: 'valid', m: 'image/png', s: { u: 'https://preview.redd.it/aaa.png?width=1' } },
        bbb: { status: 'valid', m: 'image/jpg', s: { u: 'https://preview.redd.it/bbb.jpg?width=1' } },
      },
    })
      .on('https://www.reddit.com/r/samples/s/Share1', () =>
        new Response(null, {
          status: 301,
          headers: { location: 'https://www.reddit.com/r/samples/comments/1abc/title/?share_id=1' },
        }),
      )
      .bytes('https://i.redd.it/bbb.jpg', first)
      .json('https://i.redd.it/aaa.png', {}, 404)
      .bytes('https://preview.redd.it/aaa.png?width=1', second);
    const ctx = await setup();
    const job = await extractJob(ctx, 'https://www.reddit.com/r/samples/s/Share1');
    expect(job.sourceUrl).toBe('https://www.reddit.com/comments/1abc/');
    expect(job.files.map((file) => file.sha256)).toEqual([first, second].map(sha256));
    expect(job.files[0]!.originalName).toBe('reddit_sample_user_1abc_01.jpg');
  });

  it('uses yt-dlp for videos only', async () => {
    const ctx = await setup();
    serve({ url_overridden_by_dest: 'https://i.redd.it/one.jpg' }).bytes('https://i.redd.it/one.jpg', await picture('red'));
    expect((await extractJob(ctx, 'https://redd.it/1abc')).files).toHaveLength(1);
    serve({ is_video: true });
    const res = await extract(ctx, 'https://redd.it/1abc');
    expect(res.statusCode).toBe(503);
    expect(res.json()).toMatchObject({ error: { code: 'SNS_EXTRACTOR_UNAVAILABLE' } });
    web.json(API, { reason: 'private' }, 403);
    expect((await extract(ctx, 'https://redd.it/1abc')).json()).toMatchObject({
      error: { code: 'SNS_POST_RESTRICTED' },
    });
  });
});

describe('YouTube and TikTok', () => {
  const VIDEO_URL = 'https://youtu.be/abcdefghijk?si=tracking';

  it('runs yt-dlp with its limits and stages the result', async () => {
    const [clipPath, argsPath] = [path.join(toolDir, 'clip.mp4'), path.join(toolDir, 'args.json')];
    await fs.writeFile(clipPath, clip);
    const ctx = await setupWithYtDlp(`
      fs.writeFileSync(${JSON.stringify(argsPath)}, JSON.stringify({ args, env: Object.keys(process.env) }));
      fs.copyFileSync(${JSON.stringify(clipPath)}, output + '/media_001.mp4');
      console.log(JSON.stringify({ title: 'Sample video', uploader: 'Sample Channel' }));
    `);
    const job = await extractJob(ctx, VIDEO_URL);
    expect(job).toMatchObject({ provider: 'youtube', title: 'Sample video', author: 'Sample Channel' });
    expect(job.files[0]).toMatchObject({
      originalName: 'youtube_Sample_Channel_abcdefghijk_01.mp4',
      sha256: sha256(clip),
      width: 320,
      height: 240,
    });
    const { args, env } = JSON.parse(await fs.readFile(argsPath, 'utf8')) as { args: string[]; env: string[] };
    expect(args).toEqual(expect.arrayContaining(['--ignore-config', '--no-playlist', '--no-exec']));
    expect(args[args.indexOf('--max-filesize') + 1]).toBe(String(ctx.config.snsStagingMaxBytes));
    expect(args[args.indexOf('--proxy') + 1]).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    expect(args.slice(-2)).toEqual(['--', 'https://www.youtube.com/watch?v=abcdefghijk']);
    expect(env).not.toContain('NODE_ENV');
  });

  it('answers 503 without yt-dlp', async () => {
    const ctx = await setup();
    await expectError(ctx, VIDEO_URL, 503, 'SNS_EXTRACTOR_UNAVAILABLE');
    await expectError(ctx, 'https://vt.tiktok.com/ZSabc/', 503, 'SNS_EXTRACTOR_UNAVAILABLE');
  });

  it.each([
    ['ERROR: [youtube] abc: Sign in to confirm you’re not a bot.', 1, 502, 'SNS_IP_BLOCKED'],
    ['ERROR: [youtube] abc: Private video. Sign in if you have been granted access', 1, 403, 'SNS_POST_RESTRICTED'],
    ['ERROR: [youtube] abc: Video unavailable', 1, 404, 'SNS_POST_NOT_FOUND'],
    ['WARNING: private\nERROR: something else', 1, 502, 'SNS_EXTRACTION_FAILED'],
    ['[download] File is larger than max-filesize (9 bytes > 1 bytes). Aborting.', 0, 413, 'SNS_MEDIA_TOO_LARGE'],
    ['', 0, 422, 'SNS_NO_MEDIA'],
  ])('explains "%s"', async (message, exitCode, statusCode, code) => {
    const ctx = await setupWithYtDlp(
      `console.error(${JSON.stringify(message)}); process.exitCode = ${exitCode};`,
    );
    const res = await expectError(ctx, VIDEO_URL, statusCode, code);
    if (message) expect(res.body).not.toContain(message);
  });

  /** Reports its process id, then keeps running until it is killed. */
  const endless = (work = '') => `
    fs.writeFileSync(${JSON.stringify(path.join(toolDir, 'pid'))}, String(process.pid));
    ${work}
    setInterval(() => {}, 1000);
  `;
  const isRunning = async () => exists(`/proc/${await fs.readFile(path.join(toolDir, 'pid'), 'utf8')}`);

  it('kills yt-dlp at the time limit', async () => {
    const ctx = await setupWithYtDlp(endless(), { snsExtractTimeoutMs: 1500 });
    await expectError(ctx, VIDEO_URL, 504, 'SNS_EXTRACT_TIMEOUT');
    expect(await isRunning()).toBe(false);
  });

  it('kills yt-dlp when its files outgrow the size limit', async () => {
    const ctx = await setupWithYtDlp(
      endless("fs.writeFileSync(output + '/media_001.mp4.part', Buffer.alloc(200_000));"),
      { snsStagingMaxBytes: 100_000 },
    );
    await expectError(ctx, VIDEO_URL, 413, 'SNS_MEDIA_TOO_LARGE');
    expect(await isRunning()).toBe(false);
  });

  it('stops a running extraction when the server stops', async () => {
    const ctx = await setupWithYtDlp(endless());
    const pending = extract(ctx, VIDEO_URL);
    await waitUntil(() => exists(path.join(toolDir, 'pid')));
    await ctx.server.stop();
    expect((await pending).json()).toMatchObject({ error: { code: 'SNS_EXTRACT_CANCELLED' } });
    expect(await isRunning()).toBe(false);
    expect(await fs.readdir(path.join(ctx.dataDir, 'sns-staging'))).toEqual([]);
  });
});
