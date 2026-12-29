import fs from 'node:fs/promises';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { spawnRunner } from '../src/sns/commandRunner.js';
import { originalImageUrl, bestMp4 } from '../src/sns/extractors/x.js';
import { startGuardProxy } from '../src/sns/guardProxy.js';
import { pickBestVariant, segmentUrls } from '../src/sns/hls.js';
import { SnsSessionStore } from '../src/sns/sessionStore.js';
import { GuardedHttp, isBlockedAddress, pinnedFetch } from '../src/sns/ssrf.js';
import { parseSnsUrl } from '../src/sns/urlParser.js';
import { findYtDlp } from '../src/sns/ytDlp.js';
import { FakeWeb } from './snsHelpers.js';
import { waitUntil } from './videoHelpers.js';

let dir: string;
beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'arieldrop-sns-'));
});
afterEach(() => fs.rm(dir, { recursive: true, force: true }));

const unlimited = { add: () => {}, release: () => {} };

describe('parseSnsUrl', () => {
  it.each([
    ['https://x.com/sample_artist/status/12345', 'x', '12345', 'https://x.com/i/status/12345'],
    ['http://mobile.twitter.com/a/status/12345/photo/2?s=20', 'x', '12345', 'https://x.com/i/status/12345'],
    ['https://x.com/i/web/status/12345', 'x', '12345', 'https://x.com/i/status/12345'],
    ['https://www.pixiv.net/artworks/777', 'pixiv', '777', 'https://www.pixiv.net/artworks/777'],
    ['https://www.pixiv.net/en/artworks/777#1', 'pixiv', '777', 'https://www.pixiv.net/artworks/777'],
    ['https://pixiv.net/i/777', 'pixiv', '777', 'https://www.pixiv.net/artworks/777'],
    ['https://bsky.app/profile/artist.example.com/post/3kabc', 'bluesky', '3kabc', 'https://bsky.app/profile/artist.example.com/post/3kabc'],
    ['https://www.reddit.com/r/samples/comments/1AbC/some_title/?utm=1', 'reddit', '1abc', 'https://www.reddit.com/comments/1abc/'],
    ['https://redd.it/1abc', 'reddit', '1abc', 'https://www.reddit.com/comments/1abc/'],
    ['https://www.youtube.com/watch?list=PL1&v=abcdefghijk', 'youtube', 'abcdefghijk', 'https://www.youtube.com/watch?v=abcdefghijk'],
    ['https://youtube.com/shorts/abcdefghijk?feature=share', 'youtube', 'abcdefghijk', 'https://www.youtube.com/shorts/abcdefghijk'],
    ['https://youtu.be/abcdefghijk?t=3', 'youtube', 'abcdefghijk', 'https://www.youtube.com/watch?v=abcdefghijk'],
    ['https://www.tiktok.com/@sample.user/video/998?lang=en', 'tiktok', '998', 'https://www.tiktok.com/@sample.user/video/998'],
    ['https://vt.tiktok.com/ZSabc/', 'tiktok', 'ZSabc', 'https://vt.tiktok.com/ZSabc/'],
    ['https://vm.tiktok.com/ZSabc', 'tiktok', 'ZSabc', 'https://vm.tiktok.com/ZSabc/'],
  ])('reads %s', (input, provider, postId, sourceUrl) => {
    expect(parseSnsUrl(input)).toMatchObject({ provider, postId, sourceUrl });
  });

  it.each([
    'not a url',
    'ftp://x.com/a/status/1',
    'file:///etc/passwd',
    'https://example.com/a/status/1',
    'https://x.com.example.com/a/status/1',
    'https://notx.com/a/status/1',
    'https://x.com@127.0.0.1/a/status/1',
    'https://user:secret@x.com/a/status/1',
    'https://x.com:8443/a/status/1',
    'http://127.0.0.1/a/status/1',
    'https://x.com/sample_artist',
    'https://www.youtube.com/watch?v=--exec',
    'https://www.youtube.com/playlist?list=PL1',
    'https://www.pixiv.net/users/1',
  ])('refuses %s', (input) => {
    expect(() => parseSnsUrl(input)).toThrow(expect.objectContaining({ statusCode: 400, code: 'SNS_UNSUPPORTED_URL' }));
  });
});

describe('SSRF protection', () => {
  it.each([
    '0.0.0.0', '0.1.2.3', '10.1.2.3', '100.64.0.1', '100.127.255.255', '127.0.0.1', '127.9.9.9',
    '169.254.169.254', '172.16.0.1', '172.31.255.255', '192.168.1.1', '224.0.0.1', '255.255.255.255',
    '::', '::1', 'fc00::1', 'fd12:3456::1', 'fe80::1', 'fe80::1%eth0', 'ff02::1', '2001:db8::1',
    '::ffff:127.0.0.1', '::ffff:7f00:1', '::ffff:192.168.0.1', '64:ff9b::a00:1', '2002:7f00:1::', '::127.0.0.1',
    'localhost', '',
  ])('blocks %s', (address) => expect(isBlockedAddress(address)).toBe(true));

  it.each([
    '1.1.1.1', '93.184.215.14', '100.63.255.255', '100.128.0.1', '172.15.0.1', '172.32.0.1',
    '2606:4700::1111', '::ffff:1.1.1.1', '64:ff9b::101:101',
  ])('allows %s', (address) => expect(isBlockedAddress(address)).toBe(false));

  it('checks host and address again on every redirect', async () => {
    const web = new FakeWeb();
    web.addresses.set('internal.example.com', '10.0.0.5');
    const allowedHosts = ['start.example.com', 'internal.example.com'];
    const guard = new GuardedHttp(web.options);
    for (const location of [
      'http://169.254.169.254/latest/meta-data',
      'https://other.example.com/',
      'https://internal.example.com/',
      'https://start.example.com:8443/',
      'file:///etc/passwd',
    ]) {
      web.on('https://start.example.com/', () => new Response(null, { status: 302, headers: { location } }));
      const count = web.requests.length;
      await expect(guard.getText('https://start.example.com/', { allowedHosts })).rejects.toMatchObject({
        statusCode: 400,
        code: 'SNS_URL_BLOCKED',
      });
      // The redirect target itself is never contacted.
      expect(web.requests.length).toBe(count + 1);
    }
  });

  it('refuses a host as soon as one of its addresses is private', async () => {
    const web = new FakeWeb();
    const guard = new GuardedHttp({
      ...web.options,
      lookup: async () => [
        { address: '93.184.215.14', family: 4 },
        { address: '::1', family: 6 },
      ],
    });
    await expect(
      guard.getText('https://start.example.com/', { allowedHosts: ['.example.com'] }),
    ).rejects.toMatchObject({ code: 'SNS_URL_BLOCKED' });
    expect(web.requests).toHaveLength(0);
  });

  it('gives up on endless redirects and keeps cookies on their host', async () => {
    const web = new FakeWeb()
      .on('https://a.example.com/loop', () => new Response(null, { status: 302, headers: { location: '/loop' } }))
      .on('https://a.example.com/away', () =>
        new Response(null, { status: 302, headers: { location: 'https://b.example.com/' } }),
      )
      .json('https://b.example.com/', { ok: true });
    const guard = new GuardedHttp(web.options);
    const options = { allowedHosts: ['.example.com'], cookie: 'session=sample-cookie' };
    await expect(guard.getText('https://a.example.com/loop', options)).rejects.toMatchObject({
      code: 'SNS_UPSTREAM_ERROR',
    });
    await guard.getText('https://a.example.com/away', options);
    expect(web.to('https://a.example.com/away')[0]!.headers.cookie).toBe('session=sample-cookie');
    expect(web.to('https://b.example.com/')[0]!.headers.cookie).toBeUndefined();
  });

  it('removes a download that breaks off or exceeds the budget', async () => {
    const web = new FakeWeb().on(
      'https://a.example.com/broken',
      () =>
        new Response(
          new ReadableStream({
            pull(controller) {
              controller.enqueue(new Uint8Array(10));
              controller.error(new Error('Connection lost'));
            },
          }),
        ),
    );
    const guard = new GuardedHttp(web.options);
    const target = path.join(dir, 'file');
    const request = { allowedHosts: ['a.example.com'], budget: unlimited };
    await expect(guard.download('https://a.example.com/broken', target, request)).rejects.toMatchObject({
      code: 'SNS_UPSTREAM_ERROR',
    });
    expect(await fs.readdir(dir)).toEqual([]);
  });

  it('connects to the checked address and not to what the name resolves to', async () => {
    const server = http.createServer((request, response) => {
      response.setHeader('content-encoding', 'gzip');
      response.end(gzipSync(`${request.headers.host} ${request.url}`));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as net.AddressInfo;
    try {
      const response = await pinnedFetch(`http://media.example.com:${port}/file`, {
        method: 'GET',
        redirect: 'manual',
        headers: {},
        addresses: [{ address: '127.0.0.1', family: 4 }],
      });
      expect(await response.text()).toBe(`media.example.com:${port} /file`);
    } finally {
      server.closeAllConnections();
      server.close();
    }
  });

  it('lets a tool reach only allowed hosts at public addresses', async () => {
    const web = new FakeWeb();
    web.addresses.set('private.example.com', '192.168.0.10');
    const proxy = await startGuardProxy(new GuardedHttp(web.options), ['private.example.com']);
    const connect = (target: string) =>
      new Promise<string>((resolve, reject) => {
        const socket = net.connect(Number(new URL(proxy.url).port), '127.0.0.1', () =>
          socket.write(`CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\n\r\n`),
        );
        socket.once('data', (data) => {
          resolve(data.toString('latin1').split('\r\n')[0]!);
          socket.destroy();
        });
        socket.once('error', reject);
      });
    try {
      expect(await connect('other.example.com:443')).toContain('403');
      expect(proxy.hitBlockedAddress()).toBe(false);
      expect(await connect('private.example.com:22')).toContain('403');
      expect(await connect('private.example.com:443')).toContain('403');
      expect(proxy.hitBlockedAddress()).toBe(true);
      expect([...proxy.refusedHosts]).toEqual(['other.example.com']);

      const status = await new Promise<number | undefined>((resolve, reject) => {
        http
          .get(proxy.url, { path: 'http://169.254.169.254/latest/meta-data' }, (response) => {
            response.resume();
            resolve(response.statusCode);
          })
          .once('error', reject);
      });
      expect(status).toBe(403);
    } finally {
      await proxy.close();
    }
  });
});

describe('SnsSessionStore', () => {
  const token = 'sample-auth-token-value';
  const csrf = 'sample-csrf-value';

  it('stores sessions in a private file and only tells that they exist', async () => {
    const store = new SnsSessionStore(path.join(dir, 'data'), { nowProvider: () => 1234 });
    expect((await store.status()).x).toEqual({ connected: false, accountHint: null, updatedAt: null });

    const status = await store.save('x', { authToken: token, ct0: csrf, accountHint: 'sample_artist' });
    expect(status.x).toEqual({ connected: true, accountHint: 'sample_artist', updatedAt: 1234 });
    expect(JSON.stringify(status)).not.toContain(token);
    const filePath = path.join(dir, 'data', 'sns-sessions.json');
    expect((await fs.stat(filePath)).mode & 0o777).toBe(0o600);
    expect(await fs.readdir(path.dirname(filePath))).toEqual(['sns-sessions.json']);
    expect(await new SnsSessionStore(path.join(dir, 'data')).getX()).toMatchObject({ authToken: token, ct0: csrf });

    await store.save('pixiv', { cookieHeader: 'Cookie: a=1; PHPSESSID=sample-php-session; b=2' });
    expect(await store.getPixiv()).toMatchObject({ phpSessId: 'sample-php-session' });
    expect(await store.remove('x')).toMatchObject({ x: { connected: false }, pixiv: { connected: true } });
    expect(await fs.readFile(filePath, 'utf8')).not.toContain(token);
  });

  it('reads both X cookies from a header and refuses unusable values', async () => {
    const store = new SnsSessionStore(dir);
    await store.save('x', { cookieHeader: `guest_id=1; auth_token=${token}; ct0="${csrf}"` });
    expect(await store.getX()).toMatchObject({ authToken: token, ct0: csrf });
    for (const body of [
      null,
      {},
      { authToken: token },
      { authToken: `${token}\r\nHost: example.com`, ct0: csrf },
      { authToken: `${token}; other=1`, ct0: csrf },
      { authToken: token, ct0: csrf, accountHint: `me ${token}` },
      { cookieHeader: `auth_token=${token}` },
    ]) {
      const error = await store.save('x', body).catch((err: unknown) => err);
      expect(error).toMatchObject({ statusCode: 400, code: 'INVALID_SNS_SESSION' });
      expect(JSON.stringify(error)).not.toContain(token);
    }
  });

  it('treats a damaged file as disconnected', async () => {
    await fs.writeFile(path.join(dir, 'sns-sessions.json'), '{"x":');
    expect((await new SnsSessionStore(dir).status()).x.connected).toBe(false);
  });
});

describe('Media selection', () => {
  it('asks X for the original image and the MP4 with the highest bitrate', () => {
    expect(originalImageUrl('https://pbs.twimg.com/media/Sample.png')).toBe(
      'https://pbs.twimg.com/media/Sample?format=png&name=orig',
    );
    expect(originalImageUrl('https://pbs.twimg.com/media/Sample?format=jpg&name=small')).toBe(
      'https://pbs.twimg.com/media/Sample?format=jpg&name=orig',
    );
    expect(
      bestMp4({
        type: 'video',
        video_info: {
          variants: [
            { url: 'https://video.twimg.com/a.m3u8', content_type: 'application/x-mpegURL' },
            { url: 'https://video.twimg.com/low.mp4', content_type: 'video/mp4', bitrate: 256_000 },
            { url: 'https://video.twimg.com/high.mp4', content_type: 'video/mp4', bitrate: 2_176_000 },
          ],
        },
      }),
    ).toBe('https://video.twimg.com/high.mp4');
  });

  it('picks the largest HLS variant with its sound', () => {
    const master = [
      '#EXTM3U',
      '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",NAME="x, y",DEFAULT=YES,URI="audio.m3u8"',
      '#EXT-X-STREAM-INF:BANDWIDTH=900,RESOLUTION=640x360,AUDIO="a"',
      '360/video.m3u8',
      '#EXT-X-STREAM-INF:BANDWIDTH=800,RESOLUTION=1280x720,CODECS="avc1,mp4a",AUDIO="a"',
      '720/video.m3u8',
    ].join('\n');
    expect(pickBestVariant(master, 'https://video.example.com/p/list.m3u8')).toEqual({
      video: 'https://video.example.com/p/720/video.m3u8',
      audio: 'https://video.example.com/p/audio.m3u8',
    });
    expect(segmentUrls('#EXTM3U\n#EXT-X-MAP:URI="init.mp4"\n#EXTINF:1,\n1.m4s', 'https://a.example.com/v/')).toEqual([
      'https://a.example.com/v/init.mp4',
      'https://a.example.com/v/1.m4s',
    ]);
    expect(() => segmentUrls('#EXT-X-KEY:METHOD=AES-128,URI="k"\n1.ts', 'https://a.example.com/')).toThrow();
  });
});

describe('Programs', () => {
  it('looks for yt-dlp in the setting, PATH and then the home directory', async () => {
    const [bin, home] = [path.join(dir, 'bin'), path.join(dir, 'home')];
    const inHome = path.join(home, '.local', 'bin', 'yt-dlp');
    const inPath = path.join(bin, 'yt-dlp');
    await fs.mkdir(bin);
    await fs.mkdir(path.dirname(inHome), { recursive: true });
    const search = { searchPath: `${bin}:relative`, homeDir: home };
    expect(await findYtDlp(null, search)).toBeNull();
    await fs.writeFile(inHome, '', { mode: 0o755 });
    expect(await findYtDlp(null, search)).toBe(inHome);
    await fs.writeFile(inPath, '', { mode: 0o644 });
    expect(await findYtDlp(null, search)).toBe(inHome);
    await fs.chmod(inPath, 0o755);
    expect(await findYtDlp(null, search)).toBe(inPath);
    expect(await findYtDlp(path.join(dir, 'missing'), search)).toBeNull();
  });

  it('kills a command together with the programs it started', async () => {
    const pidFile = path.join(dir, 'pid');
    const controller = new AbortController();
    const running = spawnRunner.run('sh', ['-c', `sleep 60 & echo $! > ${pidFile}; wait`], {
      signal: controller.signal,
    });
    await waitUntil(async () => (await fs.readFile(pidFile, 'utf8').catch(() => '')).trim() !== '');
    const pid = Number(await fs.readFile(pidFile, 'utf8'));
    controller.abort(new Error('Stopped'));
    await expect(running).rejects.toThrow('Stopped');
    await waitUntil(async () => {
      // A killed process may stay as a zombie until its new parent collects it.
      const stat = await fs.readFile(`/proc/${pid}/stat`, 'utf8').catch(() => null);
      return stat === null || stat.includes(') Z ');
    });
  });
});
