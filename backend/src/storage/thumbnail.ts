import fs from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';

const THUMBNAIL_MIME_TYPES: ReadonlySet<string> = new Set([
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/webp',
  'image/gif',
  'image/avif',
  'image/tiff',
  'image/heic',
  'image/heif',
  'image/bmp',
]);

export function isThumbnailCandidate(mimeType: string): boolean {
  const normalized = mimeType.split(';')[0]?.trim().toLowerCase();
  return normalized !== undefined && THUMBNAIL_MIME_TYPES.has(normalized);
}

export async function generateThumbnail(
  inputPath: string,
  outputPath: string,
  options: { maxDimension?: number; quality?: number } = {},
): Promise<{ generated: boolean; width: number | null; height: number | null }> {
  try {
    const { maxDimension = 480, quality = 80 } = options;
    const image = sharp(inputPath, { limitInputPixels: 100_000_000, animated: false });
    const metadata = await image.metadata();

    // sharp detects the format from content, so an SVG uploaded with a raster
    // MIME type would otherwise still be handed to librsvg for rendering.
    if (metadata.format === 'svg') {
      throw new Error('SVG input is not eligible for thumbnails');
    }

    // Orientations 5-8 include a 90 degree turn: report displayed dimensions.
    const swapped = (metadata.orientation ?? 1) >= 5 && (metadata.orientation ?? 1) <= 8;
    const originalWidth = swapped ? metadata.height : metadata.width;
    const originalHeight = swapped ? metadata.width : metadata.height;

    const pipeline = image
      .rotate()
      .resize({ width: maxDimension, height: maxDimension, fit: 'inside', withoutEnlargement: true })
      .webp({ quality });
    await pipeline.toFile(outputPath);

    return { generated: true, width: originalWidth ?? null, height: originalHeight ?? null };
  } catch {
    await fs.rm(outputPath, { force: true }).catch(() => {});
    return { generated: false, width: null, height: null };
  }
}

export type PreviewGenerationResult =
  | { kind: 'webp'; size: number }
  | { kind: 'animated' }
  | { kind: 'original' }
  | { kind: 'blocked' }
  | { kind: 'failed' };

const BROWSER_NATIVE_RASTER_FORMATS = new Set(['jpeg', 'png', 'webp', 'gif', 'avif']);
const ANIMATED_BROWSER_FORMATS = new Set(['gif', 'webp', 'avif']);

export async function generatePreview(
  inputPath: string,
  outputPath: string,
  originalSize: number,
  options: { maxDimension?: number; quality?: number } = {},
): Promise<PreviewGenerationResult> {
  const tmpPath = `${outputPath}.tmp.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2, 10)}`;
  try {
    const { maxDimension = 1600, quality = 82 } = options;
    const probe = sharp(inputPath, { limitInputPixels: 100_000_000, animated: true });
    const metadata = await probe.metadata();

    // Never serve SVG content inline via /preview even if uploaded with a raster MIME type.
    if (metadata.format === 'svg') {
      return { kind: 'blocked' };
    }

    // Preserve multi-frame animated browser formats (GIF/WebP/AVIF) by streaming original bytes intact.
    // Non-native multi-page formats (HEIC/TIFF) fall through to single-frame static WebP conversion.
    if (
      metadata.format !== undefined &&
      ANIMATED_BROWSER_FORMATS.has(metadata.format) &&
      (metadata.pages ?? 1) > 1
    ) {
      return { kind: 'animated' };
    }

    await fs.mkdir(path.dirname(outputPath), { recursive: true });
    const staticImage = sharp(inputPath, { limitInputPixels: 100_000_000, animated: false });
    await staticImage
      .rotate()
      .resize({ width: maxDimension, height: maxDimension, fit: 'inside', withoutEnlargement: true })
      .webp({ quality })
      .toFile(tmpPath);

    const previewStat = await fs.stat(tmpPath);
    const formatIsNative = metadata.format !== undefined && BROWSER_NATIVE_RASTER_FORMATS.has(metadata.format);

    // Only keep the cached WebP preview when it actually reduces size or converts
    // a non-browser-native format (such as HEIC/HEIF/TIFF/BMP).
    if (!formatIsNative || previewStat.size < originalSize) {
      await fs.rename(tmpPath, outputPath);
      return { kind: 'webp', size: previewStat.size };
    }

    await fs.rm(tmpPath, { force: true }).catch(() => {});
    return { kind: 'original' };
  } catch {
    await fs.rm(tmpPath, { force: true }).catch(() => {});
    return { kind: 'failed' };
  }
}
