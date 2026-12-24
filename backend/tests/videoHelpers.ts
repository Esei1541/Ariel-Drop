import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { expect } from 'vitest';
import type { BundleDto, FileDto } from '../src/types.js';
import { type TestContext, buildMultipartPayload } from './helpers.js';

const execFileAsync = promisify(execFile);

export async function ffmpeg(args: string[]): Promise<void> {
  await execFileAsync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-nostdin', '-y', ...args]);
}

export interface ClipOptions {
  size?: string;
  rate?: string;
  seconds?: number;
  audio?: boolean;
  /** Arguments put before the output file, instead of an H.264 and AAC MP4. */
  output?: string[];
  extension?: string;
}

/** Makes a real video with ffmpeg and returns its bytes. */
export async function makeClip(options: ClipOptions = {}): Promise<Buffer> {
  const { size = '640x360', rate = '30', seconds = 2, audio = true, extension = 'mp4' } = options;
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'arieldrop-clip-'));
  try {
    const target = path.join(dir, `clip.${extension}`);
    await ffmpeg([
      '-f', 'lavfi', '-i', `testsrc2=s=${size}:r=${rate}`,
      ...(audio ? ['-f', 'lavfi', '-i', 'sine=f=440:r=48000'] : []),
      '-t', String(seconds),
      ...(options.output ?? [
        '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p',
        ...(audio ? ['-c:a', 'aac'] : []),
      ]),
      target,
    ]);
    return await fs.readFile(target);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}

/** Repeats a clip without encoding it again, to get a long video quickly. */
export async function repeatClip(clip: Buffer, times: number): Promise<Buffer> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'arieldrop-clip-'));
  try {
    const [source, target] = [path.join(dir, 'source.mp4'), path.join(dir, 'long.mp4')];
    await fs.writeFile(source, clip);
    await ffmpeg(['-stream_loop', String(times - 1), '-i', source, '-c', 'copy', target]);
    return await fs.readFile(target);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}

export async function uploadFiles(
  ctx: TestContext,
  files: Array<{ content: Buffer | string; filename?: string; contentType?: string }>,
): Promise<BundleDto> {
  const { contentType, payload } = buildMultipartPayload(
    files.map((file) => ({
      type: 'file',
      filename: file.filename ?? 'clip.mp4',
      contentType: file.contentType ?? 'video/mp4',
      content: file.content,
    })),
  );
  const res = await ctx.server.internalApp.inject({
    method: 'POST',
    url: '/api/v1/bundles',
    headers: { 'content-type': contentType },
    payload,
  });
  expect(res.statusCode).toBe(201);
  return res.json<{ bundle: BundleDto }>().bundle;
}

export async function uploadClip(
  ctx: TestContext,
  content: Buffer | string,
  filename?: string,
  contentType?: string,
): Promise<FileDto> {
  return (await uploadFiles(ctx, [{ content, filename, contentType }])).files[0]!;
}

export function get(ctx: TestContext, url: string, headers: Record<string, string> = {}) {
  return ctx.server.internalApp.inject({ method: 'GET', url, headers });
}

export interface PacketRange {
  first: number;
  last: number;
  count: number;
}

/** Reads the timestamps of one stream type of an encoded segment with ffprobe. */
export async function packetRange(segment: Buffer, type: 'v' | 'a'): Promise<PacketRange | null> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'arieldrop-seg-'));
  try {
    const file = path.join(dir, 'segment.ts');
    await fs.writeFile(file, segment);
    const { stdout } = await execFileAsync('ffprobe', [
      '-v', 'error', '-select_streams', `${type}:0`,
      '-show_entries', 'packet=pts_time', '-of', 'csv=p=0', file,
    ]);
    const times = stdout
      .split('\n')
      .map((line) => Number.parseFloat(line))
      .filter(Number.isFinite)
      .sort((a, b) => a - b);
    if (times.length === 0) return null;
    return { first: times[0]!, last: times.at(-1)!, count: times.length };
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}

export async function videoSize(segment: Buffer): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'arieldrop-seg-'));
  try {
    const file = path.join(dir, 'segment.ts');
    await fs.writeFile(file, segment);
    const { stdout } = await execFileAsync('ffprobe', [
      '-v', 'error', '-select_streams', 'v:0',
      '-show_entries', 'stream=codec_name,pix_fmt,width,height', '-of', 'csv=p=0', file,
    ]);
    return stdout.trim().split('\n')[0]!.trim().replace(/,$/, '');
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}

export async function waitUntil(
  check: () => boolean | Promise<boolean>,
  timeoutMs = 20_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error('Condition was not met in time');
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

export async function exists(target: string): Promise<boolean> {
  return fs.stat(target).then(
    () => true,
    () => false,
  );
}
