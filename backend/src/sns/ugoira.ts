import fs from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { readZip, unpack } from '../storage/hwpxFile.js';
import { snsError } from './errors.js';
import type { ExtractContext } from './extractors/types.js';

export const ugoiraFramesSchema = z
  .array(z.object({ file: z.string().max(100), delay: z.number().int().min(1).max(600_000) }))
  .min(1)
  .max(5000);
export type UgoiraFrames = z.infer<typeof ugoiraFramesSchema>;

function frameExtension(content: Buffer): 'jpg' | 'png' | null {
  if (content.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))) return 'jpg';
  if (content.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47]))) return 'png';
  return null;
}

/** Any failure to read the archive means that it is damaged. */
function openArchive(zip: Buffer): (name: string) => { content: Buffer; extension: string } {
  try {
    const entries = new Map(readZip(zip).map((entry) => [entry.name, entry]));
    return (name) => {
      try {
        const content = unpack(entries.get(name)!);
        const extension = frameExtension(content);
        if (extension) return { content, extension };
      } catch {
        // Reported below.
      }
      throw snsError('SNS_EXTRACTION_FAILED');
    };
  } catch {
    throw snsError('SNS_EXTRACTION_FAILED');
  }
}

/** Turns the frames of an animation into an MP4 that shows each of them for its own time. */
export async function convertUgoira(
  zipPath: string,
  frames: UgoiraFrames,
  context: ExtractContext,
): Promise<string> {
  const { budget, signal } = context;
  const dir = await fs.mkdtemp(path.join(context.workDir, 'ugoira-'));
  let frameBytes = 0;
  const lines = ['ffconcat version 1.0'];
  // The frames get names of their own, so nothing from the archive reaches the file list.
  const listFrame = (name: string) => {
    // Without a fine rate, ffmpeg rounds the times of still images to 40 ms.
    lines.push(`file '${name}'`, 'option framerate 1000');
  };
  let lastName = '';
  const readFrame = openArchive(await fs.readFile(zipPath));
  for (const [index, frame] of frames.entries()) {
    signal.throwIfAborted();
    const { content, extension } = readFrame(frame.file);
    budget.add(content.length);
    frameBytes += content.length;
    lastName = `${String(index).padStart(5, '0')}.${extension}`;
    await fs.writeFile(path.join(dir, lastName), content);
    listFrame(lastName);
    lines.push(`duration ${(frame.delay / 1000).toFixed(3)}`);
  }
  // The time of the last image only counts when another one follows.
  listFrame(lastName);
  const listPath = path.join(dir, 'frames.txt');
  await fs.writeFile(listPath, `${lines.join('\n')}\n`);

  const outputPath = path.join(dir, 'output.mp4');
  const { code } = await context.runner.run(
    context.ffmpegPath,
    [
      '-hide_banner', '-loglevel', 'error', '-nostdin',
      '-protocol_whitelist', 'file',
      '-format_whitelist', 'concat,image2,jpeg_pipe,png_pipe',
      '-f', 'concat', '-safe', '0',
      '-i', listPath,
      // H.264 with this pixel format needs even sizes.
      '-vf', 'crop=trunc(iw/2)*2:trunc(ih/2)*2,format=yuv420p',
      '-fps_mode', 'vfr',
      '-c:v', 'libx264',
      '-preset', 'medium',
      '-crf', '14',
      // B-frames would make the container report a wrong length for such uneven times.
      '-bf', '0',
      // Otherwise the level is chosen for 1000 frames a second, which few devices can play.
      '-x264-params', 'fps=60',
      '-movflags', '+faststart',
      outputPath,
    ],
    { signal },
  );
  if (code !== 0) throw snsError('SNS_EXTRACTION_FAILED');
  budget.add((await fs.stat(outputPath)).size);
  for (const name of await fs.readdir(dir)) {
    if (name !== 'output.mp4') await fs.rm(path.join(dir, name));
  }
  budget.release(frameBytes);
  return outputPath;
}
