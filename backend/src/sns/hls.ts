import { createReadStream, createWriteStream } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { SAFE_INPUT_ARGS } from '../storage/videoProbe.js';
import { snsError } from './errors.js';
import type { ExtractContext } from './extractors/types.js';
import { statusError } from './ssrf.js';

const PARALLEL_SEGMENTS = 4;
const MAX_SEGMENTS = 20_000;

/** Attributes of a playlist tag. Quoted values may contain commas. */
function attributesOf(line: string): Map<string, string> {
  const attributes = new Map<string, string>();
  for (const [, name, value] of line.matchAll(/([A-Z0-9-]+)=("[^"]*"|[^,]*)/g)) {
    attributes.set(name!, value!.replace(/^"(.*)"$/, '$1'));
  }
  return attributes;
}

export interface MasterPlaylist {
  video: string;
  /** Set when the sound is in a playlist of its own. */
  audio: string | null;
}

/** Picks the variant with the most pixels. Null when this is not a list of variants. */
export function pickBestVariant(playlist: string, baseUrl: string): MasterPlaylist | null {
  const lines = playlist.split(/\r?\n/).map((line) => line.trim());
  const variants = lines.flatMap((line, index) => {
    if (!line.startsWith('#EXT-X-STREAM-INF:')) return [];
    const uri = lines.slice(index + 1).find((next) => next !== '' && !next.startsWith('#'));
    const attributes = attributesOf(line);
    const [width = 0, height = 0] = (attributes.get('RESOLUTION') ?? '').split('x').map(Number);
    return uri
      ? [
          {
            uri,
            pixels: width * height || 0,
            bandwidth: Number(attributes.get('BANDWIDTH')) || 0,
            audioGroup: attributes.get('AUDIO'),
          },
        ]
      : [];
  });
  const [best] = variants.sort((a, b) => b.pixels - a.pixels || b.bandwidth - a.bandwidth);
  if (!best) return null;
  const audio = lines
    .filter((line) => line.startsWith('#EXT-X-MEDIA:'))
    .map(attributesOf)
    .filter((media) => media.get('TYPE') === 'AUDIO' && media.get('GROUP-ID') === best.audioGroup)
    .sort((a, b) => Number(b.get('DEFAULT') === 'YES') - Number(a.get('DEFAULT') === 'YES'))
    .find((media) => media.has('URI'))
    ?.get('URI');
  return {
    video: new URL(best.uri, baseUrl).href,
    audio: audio === undefined ? null : new URL(audio, baseUrl).href,
  };
}

/** Lists what to join into one file, with the header of fragmented MP4 in front. */
export function segmentUrls(playlist: string, baseUrl: string): string[] {
  const urls: string[] = [];
  for (const raw of playlist.split(/\r?\n/)) {
    const line = raw.trim();
    if (line.startsWith('#EXT-X-BYTERANGE') || /^#EXT-X-MAP:.*BYTERANGE/.test(line)) {
      throw snsError('SNS_EXTRACTION_FAILED');
    }
    if (line.startsWith('#EXT-X-KEY:') && attributesOf(line).get('METHOD') !== 'NONE') {
      throw snsError('SNS_EXTRACTION_FAILED');
    }
    if (line.startsWith('#EXT-X-MAP:')) {
      urls.push(new URL(attributesOf(line).get('URI') ?? '', baseUrl).href);
    } else if (line !== '' && !line.startsWith('#')) {
      urls.push(new URL(line, baseUrl).href);
    }
  }
  if (urls.length === 0 || urls.length > MAX_SEGMENTS) throw snsError('SNS_EXTRACTION_FAILED');
  return urls;
}

/**
 * Saves an HLS video as MP4 without encoding it again. The segments are fetched here instead of by
 * ffmpeg, so that every address in a playlist goes through the same checks as other requests.
 */
export async function downloadHls(
  playlistUrl: string,
  allowedHosts: readonly string[],
  context: ExtractContext,
): Promise<string> {
  const { http, signal, budget } = context;
  const dir = await fs.mkdtemp(path.join(context.workDir, 'hls-'));

  const fetchPlaylist = async (url: string) => {
    const { status, text } = await http.getText(url, { allowedHosts, signal });
    if (status !== 200) throw statusError(status);
    if (!text.trimStart().startsWith('#EXTM3U')) throw snsError('SNS_UPSTREAM_ERROR');
    return text;
  };

  const joinSegments = async (url: string, playlist: string, name: string) => {
    const urls = segmentUrls(playlist, url);
    const target = path.join(dir, name);
    for (let start = 0; start < urls.length; start += PARALLEL_SEGMENTS) {
      const batch = urls.slice(start, start + PARALLEL_SEGMENTS);
      const parts = batch.map((_, index) => path.join(dir, `${name}.${start + index}`));
      const outcomes = await Promise.allSettled(
        batch.map((segment, index) =>
          http.download(segment, parts[index]!, { allowedHosts, signal, budget }),
        ),
      );
      const failed = outcomes.find((outcome) => outcome.status === 'rejected');
      if (failed) throw failed.reason;
      for (const part of parts) {
        await pipeline(createReadStream(part), createWriteStream(target, { flags: 'a' }), { signal });
        await fs.rm(part);
      }
    }
    return target;
  };

  const first = await fetchPlaylist(playlistUrl);
  const best = pickBestVariant(first, playlistUrl);
  const inputs = [
    best
      ? await joinSegments(best.video, await fetchPlaylist(best.video), 'video')
      : await joinSegments(playlistUrl, first, 'video'),
  ];
  if (best?.audio) inputs.push(await joinSegments(best.audio, await fetchPlaylist(best.audio), 'audio'));

  const outputPath = path.join(dir, 'output.mp4');
  const { code } = await context.runner.run(
    context.ffmpegPath,
    [
      '-hide_banner', '-loglevel', 'error', '-nostdin',
      ...inputs.flatMap((input) => [...SAFE_INPUT_ARGS, '-i', input]),
      '-map', '0:v:0',
      '-map', inputs.length > 1 ? '1:a:0' : '0:a:0?',
      '-c', 'copy',
      '-movflags', '+faststart',
      outputPath,
    ],
    { signal },
  );
  if (code !== 0) throw snsError('SNS_EXTRACTION_FAILED');
  budget.add((await fs.stat(outputPath)).size);
  for (const input of inputs) {
    const { size } = await fs.stat(input);
    await fs.rm(input);
    budget.release(size);
  }
  return outputPath;
}
