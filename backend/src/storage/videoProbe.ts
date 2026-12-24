import { type ChildProcess, spawn } from 'node:child_process';

/**
 * Uploaded files are untrusted. Without these limits a playlist disguised as a video could make
 * ffmpeg open other local files or network addresses.
 */
export const SAFE_INPUT_ARGS: readonly string[] = [
  '-protocol_whitelist',
  'file',
  '-format_whitelist',
  'mov,matroska,webm,ogg,avi,mpegts,mpeg,mpegvideo,flv,asf,h264,hevc,m4v,ivf',
];

/** Longer values only come from damaged or forged headers. */
const MAX_DURATION_SEC = 48 * 60 * 60;
const PROBE_TIMEOUT_MS = 20_000;
const DURATION_SCAN_TIMEOUT_MS = 60_000;
const MAX_STDERR_CHARS = 4_000;

export interface VideoMetadata {
  durationSec: number | null;
  /** Displayed size, after rotation. */
  width: number | null;
  height: number | null;
  hasAudio: boolean;
  videoCodec: string | null;
  audioCodec: string | null;
  canStreamOriginal: boolean;
  /** Constant frame rate for transcodes, as a number or a fraction. */
  frameRate: string;
  /** Where the picture ends, which may be before the end of the sound. */
  videoEndSec: number | null;
}

export interface ToolResult {
  code: number | null;
  stdout: Buffer;
  stderr: string;
}

/** Runs short ffmpeg and ffprobe commands, a few at a time and without a shell. */
export class ToolRunner {
  private readonly children = new Set<ChildProcess>();
  private readonly waiting: Array<() => void> = [];
  private running = 0;
  private closed = false;

  constructor(private readonly maxConcurrent = 2) {}

  async run(
    command: string,
    args: readonly string[],
    options: { timeoutMs: number; maxStdoutBytes?: number; onStdout?: (chunk: Buffer) => void },
  ): Promise<ToolResult> {
    if (this.running >= this.maxConcurrent) {
      // The finishing command hands its slot over, so `running` stays as it is.
      await new Promise<void>((resolve) => this.waiting.push(resolve));
    } else {
      this.running += 1;
    }
    try {
      if (this.closed) throw new Error('Video tools are shut down');
      return await this.spawnAndCollect(command, args, options);
    } finally {
      const next = this.waiting.shift();
      if (next) next();
      else this.running -= 1;
    }
  }

  close(): void {
    this.closed = true;
    for (const child of this.children) child.kill('SIGKILL');
  }

  private spawnAndCollect(
    command: string,
    args: readonly string[],
    options: { timeoutMs: number; maxStdoutBytes?: number; onStdout?: (chunk: Buffer) => void },
  ): Promise<ToolResult> {
    const maxStdoutBytes = options.maxStdoutBytes ?? 4 * 1024 * 1024;
    return new Promise((resolve, reject) => {
      const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'] });
      this.children.add(child);
      const chunks: Buffer[] = [];
      let stdoutBytes = 0;
      let stderr = '';
      let failure: Error | null = null;
      const fail = (error: Error) => {
        failure ??= error;
        child.kill('SIGKILL');
      };
      const timer = setTimeout(() => fail(new Error('Video tool timed out')), options.timeoutMs);

      child.stdout.on('data', (chunk: Buffer) => {
        if (options.onStdout) {
          options.onStdout(chunk);
          return;
        }
        stdoutBytes += chunk.length;
        if (stdoutBytes > maxStdoutBytes) fail(new Error('Video tool produced too much output'));
        else chunks.push(chunk);
      });
      child.stderr.on('data', (chunk: Buffer) => {
        stderr = (stderr + chunk.toString('utf8')).slice(-MAX_STDERR_CHARS);
      });
      const settle = (finish: () => void) => {
        clearTimeout(timer);
        this.children.delete(child);
        finish();
      };
      child.once('error', (error) => settle(() => reject(error)));
      child.once('close', (code) =>
        settle(() => {
          if (failure) reject(failure);
          else resolve({ code, stdout: Buffer.concat(chunks), stderr });
        }),
      );
    });
  }
}

interface ProbeStream {
  codec_type?: string;
  codec_name?: string;
  pix_fmt?: string;
  width?: number;
  height?: number;
  duration?: string;
  start_time?: string;
  avg_frame_rate?: string;
  r_frame_rate?: string;
  disposition?: { attached_pic?: number };
  tags?: Record<string, string>;
  side_data_list?: Array<{ rotation?: number | string }>;
}

interface ProbeOutput {
  streams?: ProbeStream[];
  format?: { format_name?: string; duration?: string; start_time?: string };
}

function positiveNumber(value: string | number | undefined): number | null {
  const parsed = Number(value);
  return value !== undefined && Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

/** Matroska keeps stream durations in a tag such as 00:01:02.500000000. */
function parseDurationTag(tags: Record<string, string> | undefined): number | null {
  const match = /^(\d+):(\d{2}):(\d{2}(?:\.\d+)?)$/.exec(tags?.DURATION ?? '');
  if (!match) return null;
  return positiveNumber(Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3]));
}

function parseRate(rate: string | undefined): number | null {
  const match = /^(\d+)\/(\d+)$/.exec(rate ?? '');
  return match && Number(match[2]) > 0 ? positiveNumber(Number(match[1]) / Number(match[2])) : null;
}

/**
 * Phones record a variable rate and some containers report nonsense such as 1000 fps, so the
 * nominal rate is only used when it agrees with the average.
 */
export function chooseFrameRate(average: string | undefined, nominal: string | undefined): string {
  const averageRate = parseRate(average);
  const nominalRate = parseRate(nominal);
  if (
    nominal !== undefined &&
    nominalRate !== null &&
    nominalRate >= 10 &&
    nominalRate <= 60 &&
    (averageRate === null || Math.abs(averageRate - nominalRate) / nominalRate <= 0.1)
  ) {
    return nominal;
  }
  const rate = averageRate ?? nominalRate ?? 30;
  return String(Math.min(60, Math.max(10, Math.ceil(rate - 0.05))));
}

function isQuarterTurn(stream: ProbeStream): boolean {
  const sideData = stream.side_data_list?.find((entry) => entry.rotation !== undefined);
  const degrees = Number(sideData?.rotation ?? stream.tags?.rotate ?? 0);
  return Number.isFinite(degrees) && Math.abs(Math.round(degrees)) % 180 === 90;
}

/** Whether common browsers can play the uploaded bytes as they are. */
function isBrowserPlayable(
  formatName: string,
  video: ProbeStream,
  audioCodec: string | null,
): boolean {
  const codec = video.codec_name ?? '';
  const formats = formatName.split(',');
  if (formats.includes('mp4')) {
    const pictureOk =
      codec === 'h264'
        ? video.pix_fmt === 'yuv420p' || video.pix_fmt === 'yuvj420p'
        : codec === 'av1' || codec === 'vp9';
    return pictureOk && [null, 'aac', 'mp3', 'opus', 'flac'].includes(audioCodec);
  }
  if (formats.includes('webm')) {
    return ['vp8', 'vp9', 'av1'].includes(codec) && [null, 'opus', 'vorbis'].includes(audioCodec);
  }
  return false;
}

/** Recordings made in a browser have no duration in their header; the packets tell it. */
async function scanDuration(
  runner: ToolRunner,
  ffprobePath: string,
  inputPath: string,
): Promise<number | null> {
  let end = 0;
  let start = Infinity;
  let rest = '';
  const readLine = (line: string) => {
    const [ptsText, durationText] = line.split(',');
    const pts = Number.parseFloat(ptsText ?? '');
    if (!Number.isFinite(pts)) return;
    const duration = Number.parseFloat(durationText ?? '');
    start = Math.min(start, pts);
    end = Math.max(end, pts + (Number.isFinite(duration) ? duration : 0));
  };
  const result = await runner.run(
    ffprobePath,
    [
      '-v', 'error',
      ...SAFE_INPUT_ARGS,
      '-select_streams', 'V:0',
      '-show_entries', 'packet=pts_time,duration_time',
      '-of', 'csv=p=0',
      inputPath,
    ],
    {
      timeoutMs: DURATION_SCAN_TIMEOUT_MS,
      onStdout: (chunk) => {
        const lines = (rest + chunk.toString('latin1')).split('\n');
        rest = lines.pop() ?? '';
        lines.forEach(readLine);
      },
    },
  );
  readLine(rest);
  return result.code === 0 && end > start ? end - start : null;
}

/** Returns null when the file has no readable picture. */
export async function probeVideo(
  runner: ToolRunner,
  ffprobePath: string,
  inputPath: string,
): Promise<VideoMetadata | null> {
  const result = await runner.run(
    ffprobePath,
    [
      '-v', 'error',
      ...SAFE_INPUT_ARGS,
      '-print_format', 'json',
      '-show_format',
      '-show_streams',
      inputPath,
    ],
    { timeoutMs: PROBE_TIMEOUT_MS },
  );
  if (result.code !== 0) return null;

  const output = JSON.parse(result.stdout.toString('utf8')) as ProbeOutput;
  const streams = output.streams ?? [];
  const video = streams.find(
    (stream) => stream.codec_type === 'video' && stream.disposition?.attached_pic !== 1,
  );
  if (!video?.codec_name || !positiveNumber(video.width) || !positiveNumber(video.height)) {
    return null;
  }

  // A sound track that ffmpeg cannot name cannot be decoded either.
  const audioCodec = streams.find((stream) => stream.codec_type === 'audio')?.codec_name ?? null;
  const formatName = output.format?.format_name ?? '';
  const streamDuration = positiveNumber(video.duration) ?? parseDurationTag(video.tags);
  const duration =
    positiveNumber(output.format?.duration) ??
    streamDuration ??
    (await scanDuration(runner, ffprobePath, inputPath));
  const durationSec = duration !== null && duration <= MAX_DURATION_SEC ? duration : null;

  const formatStart = Number(output.format?.start_time ?? 0) || 0;
  const streamStart = Number(video.start_time ?? formatStart) || 0;
  const swapped = isQuarterTurn(video);
  return {
    durationSec,
    width: (swapped ? video.height : video.width) ?? null,
    height: (swapped ? video.width : video.height) ?? null,
    hasAudio: audioCodec !== null,
    videoCodec: video.codec_name,
    audioCodec,
    canStreamOriginal: isBrowserPlayable(formatName, video, audioCodec),
    frameRate: chooseFrameRate(video.avg_frame_rate, video.r_frame_rate),
    videoEndSec:
      durationSec === null || streamDuration === null
        ? durationSec
        : Math.min(durationSec, Math.max(0, streamStart - formatStart) + streamDuration),
  };
}

/** Reads one frame as PNG, scaled down to at most maxDimension on each side. */
export async function extractFrame(
  runner: ToolRunner,
  ffmpegPath: string,
  inputPath: string,
  options: { durationSec: number | null; maxDimension: number },
): Promise<Buffer | null> {
  const { durationSec, maxDimension } = options;
  const atSec = durationSec === null || durationSec < 0.5 ? 0 : Math.min(1, durationSec * 0.1);
  // The picture may end before that point, for example in a sound file with a short clip.
  for (const seekSec of atSec > 0 ? [atSec, 0] : [0]) {
    const result = await runner.run(
      ffmpegPath,
      [
        '-hide_banner', '-loglevel', 'error', '-nostdin',
        ...(seekSec > 0 ? ['-ss', seekSec.toFixed(3)] : []),
        ...SAFE_INPUT_ARGS,
        '-i', inputPath,
        '-map', '0:V:0',
        '-frames:v', '1',
        '-vf',
        `scale=w='min(${maxDimension},iw)':h='min(${maxDimension},ih)':force_original_aspect_ratio=decrease`,
        '-threads', '2',
        '-c:v', 'png',
        '-f', 'image2pipe',
        'pipe:1',
      ],
      { timeoutMs: PROBE_TIMEOUT_MS, maxStdoutBytes: 64 * 1024 * 1024 },
    );
    if (result.code === 0 && result.stdout.length > 0) return result.stdout;
  }
  return null;
}
