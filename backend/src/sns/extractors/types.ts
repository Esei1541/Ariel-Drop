import type { CommandRunner } from '../commandRunner.js';
import type { SnsSessionStore } from '../sessionStore.js';
import type { ByteBudget, GuardedHttp } from '../ssrf.js';
import type { YtDlp } from '../ytDlp.js';

export type MediaKind = 'image' | 'video';

/** One image or video of a post, in the order of the post. */
export type ExtractedMedia =
  | {
      source: 'remote';
      kind: MediaKind;
      /** Tried in turn, best quality first. */
      urls: readonly string[];
      allowedHosts: readonly string[];
      headers?: Record<string, string>;
    }
  | { source: 'file'; kind: MediaKind; filePath: string };

export interface ExtractedPost {
  title: string | null;
  author: string | null;
  media: ExtractedMedia[];
}

/** Budget of one extraction. It covers temporary files too. */
export interface JobBudget extends ByteBudget {
  readonly usedBytes: number;
  readonly remainingBytes: number;
  /** Replaces the counted size, for files that another program is writing. */
  set(bytes: number): void;
}

export interface ExtractContext {
  http: GuardedHttp;
  runner: CommandRunner;
  ytDlp: YtDlp;
  sessions: SnsSessionStore;
  ffmpegPath: string;
  /** Empty directory for temporary files. It is removed after the extraction. */
  workDir: string;
  budget: JobBudget;
  signal: AbortSignal;
}

export function textOrNull(value: unknown, maxLength = 300): string | null {
  if (typeof value !== 'string') return null;
  const text = value.trim();
  return text === '' ? null : [...text].slice(0, maxLength).join('');
}
