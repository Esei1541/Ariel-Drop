import { createReadStream } from 'node:fs';
import type { Readable } from 'node:stream';
import { z } from 'zod';
import { BadRequestError } from '../errors.js';
import type { StagedFileInfo, StagingSession } from '../types.js';
import { snsError } from './errors.js';
import type { SnsStagingService } from './stagingService.js';

const idSchema = z.string().trim().min(1).max(128);
const snsSourcesSchema = z
  .array(z.object({ jobId: idSchema, fileIds: z.array(idSchema).min(1).max(1000) }))
  .max(100);
const itemOrderSchema = z
  .array(
    z.discriminatedUnion('kind', [
      z.object({ kind: z.literal('local'), index: z.number().int().min(0) }),
      z.object({ kind: z.literal('sns'), jobId: idSchema, fileId: idSchema }),
      z.object({ kind: z.literal('bundle'), fileId: idSchema }),
    ]),
  )
  .max(100_000);
type OrderItem = z.infer<typeof itemOrderSchema>[number];

function parseJsonField<T>(value: string, truncated: boolean, schema: z.ZodType<T>): T | null {
  if (truncated) return null;
  try {
    return schema.safeParse(JSON.parse(value)).data ?? null;
  } catch {
    return null;
  }
}

const keyOf = (item: OrderItem): string =>
  item.kind === 'local'
    ? `local:${item.index}`
    : item.kind === 'sns'
      ? `sns:${item.jobId}:${item.fileId}`
      : `bundle:${item.fileId}`;

/** The optional multipart fields that add extracted media to an upload and order its files. */
export class UploadSources {
  private leased: ReturnType<SnsStagingService['lease']> | null = null;
  private order: OrderItem[] | null = null;

  constructor(
    private readonly sns: SnsStagingService,
    private readonly requesterDeviceId: string | null,
  ) {}

  /** Returns whether the field was one of them. Missing media is refused before files arrive. */
  readField(name: string, value: string, truncated: boolean): boolean {
    if (name === 'snsSources') {
      const sources = parseJsonField(value, truncated, snsSourcesSchema);
      const keys = sources?.flatMap(({ jobId, fileIds }) => fileIds.map((id) => `${jobId}:${id}`));
      if (!sources || this.leased || new Set(keys).size !== keys?.length) {
        throw new BadRequestError(
          'INVALID_SNS_SOURCES',
          'snsSources must be one JSON array of jobs with unique file ids',
        );
      }
      this.leased = this.sns.lease(sources, this.requesterDeviceId);
      return true;
    }
    if (name === 'itemOrder') {
      this.order = parseJsonField(value, truncated, itemOrderSchema);
      if (!this.order) throw this.invalidOrder();
      return true;
    }
    return false;
  }

  get totalBytes(): number {
    return (this.leased?.files ?? []).reduce((sum, { file }) => sum + file.size, 0);
  }

  /**
   * Copies the extracted media behind the files of the session, then applies the wanted order.
   * They are copied and not moved, so that a failed upload can be tried again.
   */
  async addTo(
    session: Pick<StagingSession, 'reorder'> & {
      stageFileStream(input: {
        stream: Readable;
        originalName: string;
        mimeType: string;
        signal?: AbortSignal;
      }): Promise<StagedFileInfo>;
    },
    received: { local: readonly StagedFileInfo[]; bundle?: ReadonlyMap<string, StagedFileInfo> },
    signal?: AbortSignal,
  ): Promise<void> {
    const staged = new Map<string, string>();
    received.bundle?.forEach((file, fileId) => staged.set(keyOf({ kind: 'bundle', fileId }), file.id));
    received.local.forEach((file, index) => staged.set(keyOf({ kind: 'local', index }), file.id));
    for (const { jobId, file } of this.leased?.files ?? []) {
      try {
        const copy = await session.stageFileStream({
          stream: createReadStream(file.stagedFilePath),
          originalName: file.originalName,
          mimeType: file.mimeType,
          signal,
        });
        staged.set(keyOf({ kind: 'sns', jobId, fileId: file.id }), copy.id);
      } catch (error) {
        // The job was deleted while its files were being copied.
        throw (error as NodeJS.ErrnoException).code === 'ENOENT' ? snsError('SNS_JOB_NOT_FOUND') : error;
      }
    }
    if (!this.order) return;
    const ids = this.order.map((item) => staged.get(keyOf(item)));
    if (ids.includes(undefined) || new Set(ids).size !== staged.size || ids.length !== staged.size) {
      throw this.invalidOrder();
    }
    session.reorder(ids as string[]);
  }

  release(): void {
    this.leased?.release();
  }

  private invalidOrder(): BadRequestError {
    return new BadRequestError(
      'INVALID_ITEM_ORDER',
      'itemOrder must be a JSON array that names every file of the upload once',
    );
  }
}
