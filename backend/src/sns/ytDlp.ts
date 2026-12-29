import { constants } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { type CommandResult, type CommandRunner, toolEnvironment } from './commandRunner.js';
import { type SnsErrorCode, isSnsError, snsError } from './errors.js';
import type { ExtractContext, ExtractedPost } from './extractors/types.js';
import { textOrNull } from './extractors/types.js';
import { startGuardProxy } from './guardProxy.js';
import type { SnsProvider } from './urlParser.js';

const SIZE_CHECK_INTERVAL_MS = 250;
/** First version that can be told which JavaScript runtime to use, which YouTube needs. */
const JS_RUNTIME_VERSION = '2025.11.12';

/** Hosts that yt-dlp may talk to. A new CDN of a service shows up in the log as refused. */
const PROVIDER_HOSTS: Record<SnsProvider, readonly string[]> = {
  x: ['.x.com', '.twitter.com', '.twimg.com'],
  pixiv: ['.pixiv.net', '.pximg.net'],
  bluesky: ['.bsky.app', '.bsky.social', '.bsky.network', 'plc.directory'],
  reddit: ['.reddit.com', '.redd.it', '.redditmedia.com', '.redditstatic.com'],
  youtube: [
    '.youtube.com',
    '.youtube-nocookie.com',
    '.googlevideo.com',
    '.ytimg.com',
    'youtubei.googleapis.com',
  ],
  tiktok: [
    '.tiktok.com',
    '.tiktokv.com',
    '.tiktokv.us',
    '.tiktokv.eu',
    '.tiktokcdn.com',
    '.tiktokcdn-us.com',
    '.tiktokcdn-eu.com',
    '.tiktokw.us',
    '.tiktokw.eu',
    '.ttwstatic.com',
    '.byteoversea.com',
    '.ibytedtos.com',
    '.muscdn.com',
  ],
};

async function isExecutable(filePath: string): Promise<boolean> {
  try {
    await fs.access(filePath, constants.X_OK);
    return (await fs.stat(filePath)).isFile();
  } catch {
    return false;
  }
}

/** Looks on every request, so that installing yt-dlp does not take a restart. */
export async function findYtDlp(
  configured: string | null,
  options: { searchPath?: string; homeDir?: string } = {},
): Promise<string | null> {
  const { searchPath = process.env.PATH ?? '', homeDir = os.homedir() } = options;
  const candidates = configured
    ? [configured]
    : [
        ...searchPath
          .split(path.delimiter)
          .filter((dir) => path.isAbsolute(dir))
          .map((dir) => path.join(dir, 'yt-dlp')),
        path.join(homeDir, '.local', 'bin', 'yt-dlp'),
      ];
  for (const candidate of candidates) {
    if (await isExecutable(candidate)) return candidate;
  }
  return null;
}

/** Sizes of the files written so far. The output of a merge repeats its inputs, so it is left out. */
async function writtenBytes(dir: string): Promise<number> {
  let total = 0;
  for (const name of await fs.readdir(dir)) {
    if (name.includes('.temp.')) continue;
    total += await fs.stat(path.join(dir, name)).then(
      (stat) => stat.size,
      () => 0,
    );
  }
  return total;
}

function classifyFailure(messages: string): SnsErrorCode {
  const output = messages
    .split('\n')
    .filter((line) => /^ERROR|larger than max-filesize/.test(line))
    .join('\n');
  if (/larger than max-filesize/i.test(output)) return 'SNS_MEDIA_TOO_LARGE';
  if (/not a bot|HTTP Error 403|IP address is blocked/i.test(output)) return 'SNS_IP_BLOCKED';
  if (/HTTP Error 429|rate.?limit/i.test(output)) return 'SNS_RATE_LIMITED';
  if (/NSFW|private|protected|log ?in|sign in|age.?restricted|members-only|authenticat/i.test(output)) {
    return 'SNS_POST_RESTRICTED';
  }
  if (/HTTP Error 404|unavailable|not available|removed|deleted|does(?:n't| not) exist/i.test(output)) {
    return 'SNS_POST_NOT_FOUND';
  }
  if (/no video|no media|unsupported url|requested format is not available/i.test(output)) {
    return 'SNS_NO_MEDIA';
  }
  return 'SNS_EXTRACTION_FAILED';
}

export interface YtDlpRequest {
  provider: SnsProvider;
  url: string;
  cookies?: { domain: string; values: Record<string, string> };
}

export interface YtDlpOptions {
  configuredPath: string | null;
  runner: CommandRunner;
  ffmpegPath: string;
  onRefusedHosts?: (provider: SnsProvider, hosts: string[]) => void;
}

/** Runs yt-dlp for the videos that no direct extractor can read. */
export class YtDlp {
  private jsRuntimeSupport: { binary: string; supported: boolean } | null = null;

  constructor(private readonly options: YtDlpOptions) {}

  async download(
    request: YtDlpRequest,
    context: Pick<ExtractContext, 'http' | 'workDir' | 'budget' | 'signal'>,
  ): Promise<ExtractedPost> {
    const binary = await findYtDlp(this.options.configuredPath);
    if (!binary) throw snsError('SNS_EXTRACTOR_UNAVAILABLE');
    const { budget } = context;
    if (budget.remainingBytes <= 0) budget.add(1);

    const runDir = await fs.mkdtemp(path.join(context.workDir, 'yt-dlp-'));
    const [outputDir, tempDir] = [path.join(runDir, 'media'), path.join(runDir, 'tmp')];
    await fs.mkdir(outputDir);
    await fs.mkdir(tempDir);
    const cookiePath = path.join(runDir, 'cookies.txt');
    if (request.cookies) {
      const { domain, values } = request.cookies;
      const lines = Object.entries(values).map(
        ([name, value]) => `${domain}\tTRUE\t/\tTRUE\t2147483647\t${name}\t${value}`,
      );
      const text = ['# Netscape HTTP Cookie File', ...lines, ''].join('\n');
      await fs.writeFile(cookiePath, text, { mode: 0o600 });
    }

    const proxy = await startGuardProxy(context.http, PROVIDER_HOSTS[request.provider]);
    const overflow = new AbortController();
    const signal = AbortSignal.any([context.signal, overflow.signal]);
    const startBytes = budget.usedBytes;
    let sizeCheck: Promise<void> | null = null;
    const sizeTimer = setInterval(() => {
      sizeCheck ??= writtenBytes(outputDir)
        .then((bytes) => budget.set(startBytes + bytes))
        .catch((error: unknown) => overflow.abort(error))
        .finally(() => {
          sizeCheck = null;
        });
    }, SIZE_CHECK_INTERVAL_MS);

    let result: CommandResult;
    try {
      const args = [
        '--ignore-config',
        '--no-playlist',
        '--no-exec',
        '--no-cache-dir',
        '--no-mtime',
        '--no-progress',
        // --print hides messages, and a file over the size limit is reported by nothing else.
        '--no-quiet',
        '--proxy', proxy.url,
        '--max-filesize', String(budget.remainingBytes),
        '--match-filters', '!is_live',
        '--socket-timeout', '20',
        '--retries', '3',
        '--concurrent-fragments', '4',
        '-f', 'bv*+ba/b',
        // The best picture wins. Only among equals, an MP4 saves converting the container.
        '-S', 'res,fps,ext:mp4:m4a',
        '--merge-output-format', 'mp4',
        '--remux-video', 'mp4',
        '-P', outputDir,
        '-o', 'media_%(autonumber)03d.%(ext)s',
        '--print', 'after_move:%(.{title,uploader,uploader_id,channel})j',
        ...(this.options.ffmpegPath === 'ffmpeg' ? [] : ['--ffmpeg-location', this.options.ffmpegPath]),
        ...(request.cookies ? ['--cookies', cookiePath] : []),
        ...((await this.supportsJsRuntimes(binary, signal))
          ? ['--js-runtimes', `node:${process.execPath}`]
          : []),
        '--', request.url,
      ];
      result = await this.options.runner.run(binary, args, {
        signal,
        cwd: runDir,
        env: toolEnvironment({ TMPDIR: tempDir }),
      });
    } finally {
      clearInterval(sizeTimer);
      // A check that is still running would count again what is settled below.
      await sizeCheck;
      await proxy.close();
      await fs.rm(cookiePath, { force: true });
      await fs.rm(tempDir, { recursive: true, force: true });
      if (proxy.refusedHosts.size > 0) {
        this.options.onRefusedHosts?.(request.provider, [...proxy.refusedHosts]);
      }
    }

    const names = (await fs.readdir(outputDir)).filter((name) => /^media_\d+\.mp4$/.test(name)).sort();
    if (result.code !== 0 || names.length === 0) {
      if (proxy.hitBlockedAddress()) throw snsError('SNS_URL_BLOCKED');
      const output = `${result.stdout}\n${result.stderr}`;
      const failure = classifyFailure(output);
      // Without an error, yt-dlp found the post but nothing in it to download.
      throw snsError(
        result.code === 0 && failure === 'SNS_EXTRACTION_FAILED' ? 'SNS_NO_MEDIA' : failure,
      );
    }
    budget.set(startBytes + (await writtenBytes(outputDir)));
    return {
      ...this.readMetadata(result.stdout),
      media: names.map((name) => ({
        source: 'file',
        kind: 'video',
        filePath: path.join(outputDir, name),
      })),
    };
  }

  private readMetadata(stdout: string): { title: string | null; author: string | null } {
    try {
      const line = stdout.split('\n').find((text) => text.startsWith('{')) ?? '{}';
      const info = JSON.parse(line) as Record<string, unknown>;
      return {
        title: textOrNull(info.title),
        author: textOrNull(info.uploader) ?? textOrNull(info.channel) ?? textOrNull(info.uploader_id),
      };
    } catch {
      return { title: null, author: null };
    }
  }

  private async supportsJsRuntimes(binary: string, signal: AbortSignal): Promise<boolean> {
    if (this.jsRuntimeSupport?.binary !== binary) {
      const { stdout } = await this.options.runner.run(binary, ['--ignore-config', '--version'], {
        signal,
      });
      // Versions are dates, so they can be compared as text.
      const version = stdout.trim();
      this.jsRuntimeSupport = {
        binary,
        supported: /^\d{4}\.\d{2}\.\d{2}/.test(version) && version >= JS_RUNTIME_VERSION,
      };
    }
    return this.jsRuntimeSupport.supported;
  }
}

/** Runs a fallback, and keeps the first error when the fallback cannot run at all. */
export async function withFallback<T>(original: Error, fallback: () => Promise<T>): Promise<T> {
  try {
    return await fallback();
  } catch (error) {
    throw isSnsError(error, 'SNS_EXTRACTOR_UNAVAILABLE') ? original : error;
  }
}
