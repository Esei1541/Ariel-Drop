import { type ChildProcess, spawn } from 'node:child_process';
import { snsError } from './errors.js';

const MAX_OUTPUT_CHARS = 256 * 1024;

export interface CommandResult {
  code: number | null;
  stdout: string;
  stderr: string;
}

export interface CommandOptions {
  signal?: AbortSignal;
  env?: NodeJS.ProcessEnv;
  cwd?: string;
}

export interface CommandRunner {
  /** Kills the command and everything it started as soon as the signal aborts. */
  run(command: string, args: readonly string[], options?: CommandOptions): Promise<CommandResult>;
}

/** The variables a tool needs. The others may hold secrets of the server. */
export function toolEnvironment(extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  const { PATH, HOME, LANG } = process.env;
  return { PATH, HOME, LANG, ...extra };
}

function killGroup(child: ChildProcess): void {
  if (child.pid === undefined) return;
  try {
    // The command leads its own group, so this also reaches an ffmpeg that yt-dlp started.
    process.kill(-child.pid, 'SIGKILL');
  } catch {
    child.kill('SIGKILL');
  }
}

export const spawnRunner: CommandRunner = {
  run(command, args, options = {}) {
    const { signal } = options;
    return new Promise((resolve, reject) => {
      signal?.throwIfAborted();
      const child = spawn(command, args, {
        stdio: ['ignore', 'pipe', 'pipe'],
        env: options.env ?? toolEnvironment(),
        cwd: options.cwd,
        detached: true,
      });
      let stdout = '';
      let stderr = '';
      child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
        stdout = (stdout + chunk).slice(-MAX_OUTPUT_CHARS);
      });
      child.stderr.setEncoding('utf8').on('data', (chunk: string) => {
        stderr = (stderr + chunk).slice(-MAX_OUTPUT_CHARS);
      });
      const onAbort = () => killGroup(child);
      signal?.addEventListener('abort', onAbort, { once: true });
      const settle = (finish: () => void) => {
        signal?.removeEventListener('abort', onAbort);
        finish();
      };
      child.once('error', (error: NodeJS.ErrnoException) =>
        settle(() =>
          reject(
            error.code === 'ENOENT' || error.code === 'EACCES'
              ? snsError('SNS_EXTRACTOR_UNAVAILABLE')
              : snsError('SNS_EXTRACTION_FAILED'),
          ),
        ),
      );
      child.once('close', (code) =>
        settle(() => {
          if (signal?.aborted) reject(signal.reason as Error);
          else resolve({ code, stdout, stderr });
        }),
      );
    });
  },
};
