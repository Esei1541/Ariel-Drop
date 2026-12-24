import { SAFE_INPUT_ARGS, type VideoMetadata } from './videoProbe.js';

export const VIDEO_QUALITIES = ['1080p', '720p', '480p', '360p'] as const;
export type VideoQuality = (typeof VIDEO_QUALITIES)[number];

export const QUALITY_TIERS: Record<VideoQuality, { height: number; bitrateKbps: number }> = {
  '1080p': { height: 1080, bitrateKbps: 5000 },
  '720p': { height: 720, bitrateKbps: 2800 },
  '480p': { height: 480, bitrateKbps: 1400 },
  '360p': { height: 360, bitrateKbps: 800 },
};

export const SEGMENT_SECONDS = 4;
const MIN_TAIL_SECONDS = 0.5;
const AUDIO_BITRATE_KBPS = 128;
const SEGMENT_NAME_PATTERN = /^seg_(\d{4,6})\.ts$/;

export function isVideoQuality(value: string): value is VideoQuality {
  return (VIDEO_QUALITIES as readonly string[]).includes(value);
}

export function shortSideOf(metadata: { width: number | null; height: number | null }): number {
  return Math.min(metadata.width ?? 0, metadata.height ?? 0);
}

/** Qualities that do not enlarge the source, the largest first. */
export function availableQualities(shortSide: number): VideoQuality[] {
  return VIDEO_QUALITIES.filter((quality) => shortSide >= QUALITY_TIERS[quality].height);
}

/**
 * Qualities encoded ahead of any request, the smallest first. A 1080p source is its own 1080p
 * version, so that quality is only prepared for larger sources.
 */
export function preencodeQualities(shortSide: number): VideoQuality[] {
  return availableQualities(shortSide)
    .filter((quality) => quality !== '1080p' || shortSide > 1080)
    .reverse();
}

export function sourceQualityLabel(shortSide: number): string | null {
  if (shortSide >= 2160) return '4K';
  for (const height of [1440, 1080, 720, 480]) {
    if (shortSide >= height) return `${height}p`;
  }
  return shortSide > 0 ? `${shortSide}p` : null;
}

export function segmentName(index: number): string {
  return `seg_${String(index).padStart(4, '0')}.ts`;
}

/** Returns null unless the name is exactly the one segmentName builds. */
export function parseSegmentName(name: string): number | null {
  const match = SEGMENT_NAME_PATTERN.exec(name);
  if (!match) return null;
  const index = Number(match[1]);
  return segmentName(index) === name ? index : null;
}

/** Splits a video in 4 second segments; a tail under half a second joins the one before. */
export function countSegments(durationSec: number): number {
  const count = Math.max(1, Math.ceil(durationSec / SEGMENT_SECONDS - 1e-6));
  const tail = durationSec - (count - 1) * SEGMENT_SECONDS;
  return count > 1 && tail < MIN_TAIL_SECONDS ? count - 1 : count;
}

export function buildPlaylist(durationSec: number): string {
  const count = countSegments(durationSec);
  const lastDuration = durationSec - (count - 1) * SEGMENT_SECONDS;
  const lines = [
    '#EXTM3U',
    '#EXT-X-VERSION:3',
    `#EXT-X-TARGETDURATION:${Math.ceil(Math.max(count > 1 ? SEGMENT_SECONDS : 1, lastDuration))}`,
    '#EXT-X-MEDIA-SEQUENCE:0',
    '#EXT-X-PLAYLIST-TYPE:VOD',
    '#EXT-X-INDEPENDENT-SEGMENTS',
  ];
  for (let index = 0; index < count; index += 1) {
    const duration = index === count - 1 ? lastDuration : SEGMENT_SECONDS;
    lines.push(`#EXTINF:${duration.toFixed(6)},`, segmentName(index));
  }
  lines.push('#EXT-X-ENDLIST', '');
  return lines.join('\n');
}

export function estimateBytes(quality: VideoQuality, durationSec: number): number {
  return ((QUALITY_TIERS[quality].bitrateKbps + AUDIO_BITRATE_KBPS) * 1000 * durationSec) / 8;
}

function rateValue(frameRate: string): number {
  const [numerator, denominator = '1'] = frameRate.split('/');
  return Number(numerator) / Number(denominator);
}

/**
 * Added to every timestamp of every run. x264 needs two frames, and AAC 1024 samples, before the
 * first picture. ffmpeg would otherwise shift only the run that starts at zero to make room, and
 * its segments would not line up with those of a run that starts in the middle.
 */
export function timestampLeadSec(frameRate: string): number {
  return Math.max(0.05, 2 / rateValue(frameRate));
}

/** The last segment that still has pictures of its own. */
export function lastPictureSegment(metadata: VideoMetadata, durationSec: number): number {
  const pictureEnd = Math.min(durationSec, metadata.videoEndSec ?? durationSec);
  const index = Math.floor(Math.max(0, pictureEnd - MIN_TAIL_SECONDS) / SEGMENT_SECONDS);
  return Math.min(index, countSegments(durationSec) - 1);
}

/**
 * Encodes from startSegment to the end, into the working directory of the process. Each finished segment is reported on stdout as a line
 * `name,start,end`. Checked against ffmpeg 6.1.1: mpegts_copyts keeps the muxer from adding its
 * own 1.4 seconds, so output_ts_offset alone decides the timestamps.
 */
export function buildTranscodeArgs(input: {
  inputPath: string;
  quality: VideoQuality;
  metadata: VideoMetadata;
  durationSec: number;
  startSegment: number;
}): string[] {
  const { metadata, durationSec, startSegment } = input;
  const { height, bitrateKbps } = QUALITY_TIERS[input.quality];
  const { frameRate } = metadata;
  const startSec = startSegment * SEGMENT_SECONDS;
  const portrait = (metadata.height ?? 0) > (metadata.width ?? 0);
  const maxSegmentFrames =
    Math.ceil(rateValue(frameRate) * (SEGMENT_SECONDS + MIN_TAIL_SECONDS)) + 2;
  const remainingSegments = countSegments(durationSec) - startSegment;
  // The last picture is held when the sound goes on, so that every listed segment gets made.
  const holdSec = durationSec - (metadata.videoEndSec ?? durationSec) + SEGMENT_SECONDS;

  return [
    '-hide_banner', '-loglevel', 'error', '-nostdin',
    ...(startSegment > 0 ? ['-ss', String(startSec)] : []),
    ...SAFE_INPUT_ARGS,
    '-i', input.inputPath,
    '-map', '0:V:0',
    ...(metadata.hasAudio ? ['-map', '0:a:0?'] : []),
    '-t', (durationSec - startSec).toFixed(6),
    // The picture is already rotated upright here, so its short side gets the target height.
    '-vf',
    [
      `fps=fps=${frameRate}:start_time=0`,
      portrait ? `scale=${height}:-2` : `scale=-2:${height}`,
      'format=yuv420p',
      `tpad=stop_mode=clone:stop_duration=${holdSec.toFixed(3)}`,
    ].join(','),
    '-c:v', 'libx264',
    '-preset', 'veryfast',
    '-crf', '23',
    '-maxrate', `${bitrateKbps}k`,
    '-bufsize', `${bitrateKbps * 2}k`,
    '-pix_fmt', 'yuv420p',
    // The segments end at key frames, so only the forced ones may exist (including a merged tail).
    '-g', String(maxSegmentFrames),
    '-keyint_min', String(maxSegmentFrames),
    '-sc_threshold', '0',
    '-force_key_frames',
    `expr:gte(t,n_forced*${SEGMENT_SECONDS})*lt(n_forced,${remainingSegments})`,
    ...(metadata.hasAudio
      ? ['-c:a', 'aac', '-b:a', `${AUDIO_BITRATE_KBPS}k`, '-ac', '2', '-ar', '48000']
      : []),
    '-threads', '2',
    '-output_ts_offset', (startSec + timestampLeadSec(frameRate)).toFixed(6),
    '-f', 'segment',
    // Less than a segment, which makes every key frame end one. With the real length, ffmpeg
    // passes over a key frame at exactly 4 seconds and makes the segment twice as long.
    '-segment_time', '1',
    '-segment_start_number', String(startSegment),
    '-segment_format', 'mpegts',
    '-segment_format_options', 'mpegts_copyts=1',
    '-segment_list', 'pipe:1',
    '-segment_list_type', 'csv',
    // Relative, since a percent sign in the directory would be read as part of the pattern.
    'seg_%04d.ts',
  ];
}
