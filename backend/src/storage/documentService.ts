import { type ChildProcess, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AppConfig } from '../config.js';
import { AppError, NotFoundError } from '../errors.js';
import { type DocumentKind, documentKindOf, extensionOf } from './documentTypes.js';
import { WrongPasswordError, isHwpLocked, modernizeHwp, unlockHwp } from './hwpFile.js';
import { isHwpxLocked, modernizeHwpx, unlockHwpx } from './hwpxFile.js';
import { AsyncMutex } from './mutex.js';

const CONVERT_SCRIPT = fileURLToPath(new URL('../../scripts/convert-document.py', import.meta.url));
const WORK_DIR_PREFIX = '.work-';
const AVAILABILITY_RETRY_MS = 60_000;
const EXIT_PASSWORD_REQUIRED = 3;
const EXIT_PASSWORD_WRONG = 4;
const MAX_REMEMBERED = 2_000;
/** Larger Hangul documents go to LibreOffice as they are, since preparing takes all of one into memory. */
const MAX_PREPARED_BYTES = 256 * 1024 * 1024;

export type DocumentOwnerScope = 'bundles' | 'direct-transfers';

export interface DocumentSource {
  ownerScope: DocumentOwnerScope;
  /** Bundle or direct transfer id. */
  ownerId: string;
  fileId: string;
  inputPath: string;
  mimeType: string;
  originalName: string;
}

export interface OpenedDocument {
  kind: DocumentKind;
  filePath: string;
  contentType: string;
}

/** A PDF that nobody keeps. `dispose` removes it. */
export interface TemporaryDocument {
  filePath: string;
  dispose(): Promise<void>;
}

export interface DocumentLogger {
  warn(details: object, message: string): void;
}

export interface DocumentServiceOptions {
  pythonPath?: string;
  qpdfPath?: string;
  /** Behaves as if LibreOffice were not installed. */
  disabled?: boolean;
  timeoutMs?: number;
}

/** Java takes its home from the user database and not from the environment. */
const homeIn = (home: string): NodeJS.ProcessEnv => ({
  ...process.env,
  HOME: home,
  XDG_CACHE_HOME: path.join(home, '.cache'),
  TMPDIR: home,
  JAVA_TOOL_OPTIONS: `-Duser.home=${home} -Djava.io.tmpdir=${home}`,
});

const passwordRequired = () =>
  new AppError(423, 'DOCUMENT_PASSWORD_REQUIRED', 'This document needs a password');
const passwordWrong = () => new AppError(422, 'DOCUMENT_PASSWORD_WRONG', 'The password is wrong');
const unreadable = () => new AppError(422, 'DOCUMENT_UNREADABLE', 'This document cannot be opened');
const notFound = () => new NotFoundError('FILE_NOT_FOUND', 'File not found');
const stopping = () => new AppError(503, 'SERVER_STOPPING', 'Server is stopping');

/**
 * Opens documents for the viewer. Office and Hangul files become PDFs, one at a time, and stay in a
 * cache. What a password opened is never kept.
 */
export class DocumentService {
  readonly cacheRoot: string;
  private readonly pythonPath: string;
  private readonly qpdfPath: string;
  private readonly disabled: boolean;
  private readonly timeoutMs: number;
  private logger: DocumentLogger | null = null;

  private availability: Promise<boolean> | null = null;
  private readonly converting = new Map<string, { done: Promise<string>; abort: AbortController }>();
  /** Deleted files and owners, so that late work does not bring their cache back. */
  private readonly invalidated = new Map<string, true>();
  private readonly queue = new AsyncMutex();
  private readonly children = new Set<ChildProcess>();
  private readonly shutdownSignal = new AbortController();

  constructor(
    private readonly config: AppConfig,
    options: DocumentServiceOptions = {},
  ) {
    this.cacheRoot = path.resolve(config.dataDir, 'document-cache');
    this.pythonPath = options.pythonPath ?? 'python3';
    this.qpdfPath = options.qpdfPath ?? 'qpdf';
    this.disabled = options.disabled ?? false;
    this.timeoutMs = options.timeoutMs ?? config.documentConvertTimeoutMs;
  }

  setLogger(logger: DocumentLogger): void {
    this.logger = logger;
  }

  /** Whether LibreOffice can be driven here. A failed check is repeated after a while. */
  isConversionAvailable(): Promise<boolean> {
    if (this.disabled || this.shutdownSignal.signal.aborted) return Promise.resolve(false);
    this.availability ??= this.run(
      this.pythonPath,
      ['-c', 'import shutil, sys, uno; sys.exit(shutil.which("soffice") is None)'],
      { timeoutMs: 15_000 },
    ).then(
      ({ code }) => code === 0,
      () => false,
    ).then((available) => {
      if (!available) {
        setTimeout(() => {
          this.availability = null;
        }, AVAILABILITY_RETRY_MS).unref();
      }
      return available;
    });
    return this.availability;
  }

  /** The file to show for a stored document. Converts it first when needed. */
  async open(source: DocumentSource): Promise<OpenedDocument> {
    const kind = documentKindOf(source.mimeType, source.originalName);
    if (kind === null) throw new NotFoundError('DOCUMENT_NOT_FOUND', 'This file is not a document');
    if (kind !== 'office') {
      return {
        kind,
        filePath: source.inputPath,
        // Text is never sent as the HTML it may be.
        contentType: kind === 'pdf' ? 'application/pdf' : 'text/plain',
      };
    }
    return { kind, filePath: await this.convertCached(source), contentType: 'application/pdf' };
  }

  /** Opens a stored document with its password. */
  async unlock(source: DocumentSource, password: string, signal: AbortSignal): Promise<TemporaryDocument> {
    return this.convertOnce(source.inputPath, source.mimeType, source.originalName, password, signal);
  }

  /** Makes a PDF without a password out of an office, Hangul or PDF file. */
  async convertOnce(
    inputPath: string,
    mimeType: string,
    originalName: string,
    password: string | null,
    signal: AbortSignal,
  ): Promise<TemporaryDocument> {
    const kind = documentKindOf(mimeType, originalName);
    if (kind !== 'pdf' && kind !== 'office') {
      throw new NotFoundError('DOCUMENT_NOT_FOUND', 'This file needs no conversion');
    }
    const workDir = await this.createWorkDir();
    const dispose = () => fs.rm(workDir, { recursive: true, force: true }).catch(() => {});
    try {
      const filePath =
        kind === 'pdf'
          ? await this.decryptPdf(inputPath, workDir, password, signal)
          : await this.convert(inputPath, originalName, workDir, password, signal);
      return { filePath, dispose };
    } catch (error) {
      await dispose();
      throw error;
    }
  }

  private cachedPath(source: Pick<DocumentSource, 'ownerScope' | 'ownerId' | 'fileId'>): string {
    return path.join(this.cacheRoot, source.ownerScope, source.ownerId, `${source.fileId}.pdf`);
  }

  private async convertCached(source: DocumentSource): Promise<string> {
    const key = `${source.ownerScope}/${source.ownerId}/${source.fileId}`;
    const cached = this.cachedPath(source);
    if (this.isInvalidated(key)) throw notFound();
    const now = new Date();
    // Doubles as the check whether it is there. The time tells what was used last.
    if (await fs.utimes(cached, now, now).then(() => true, () => false)) return cached;

    let running = this.converting.get(key);
    if (!running) {
      // Goes on when the reader leaves, so that opening the document again is quick.
      const abort = new AbortController();
      const done = this.convertIntoCache(source, key, cached, abort.signal).finally(() => {
        this.converting.delete(key);
      });
      running = { done, abort };
      this.converting.set(key, running);
    }
    return running.done;
  }

  private async convertIntoCache(
    source: DocumentSource,
    key: string,
    cached: string,
    signal: AbortSignal,
  ): Promise<string> {
    const workDir = await this.createWorkDir();
    try {
      const made = await this.convert(source.inputPath, source.originalName, workDir, null, signal);
      if (this.isInvalidated(key)) throw notFound();
      await fs.mkdir(path.dirname(cached), { recursive: true });
      await fs.rename(made, cached);
      if (this.isInvalidated(key)) {
        await fs.rm(cached, { force: true });
        throw notFound();
      }
      await this.enforceCacheLimit(cached);
      return cached;
    } catch (error) {
      throw this.isInvalidated(key) ? notFound() : error;
    } finally {
      await fs.rm(workDir, { recursive: true, force: true }).catch(() => {});
    }
  }

  private async createWorkDir(): Promise<string> {
    const workDir = path.join(this.cacheRoot, `${WORK_DIR_PREFIX}${randomUUID()}`);
    await fs.mkdir(workDir, { recursive: true, mode: 0o700 });
    return workDir;
  }

  /** Returns the path of the PDF, inside the work dir. */
  private async convert(
    inputPath: string,
    originalName: string,
    workDir: string,
    password: string | null,
    signal: AbortSignal,
  ): Promise<string> {
    if (!(await this.isConversionAvailable())) {
      throw new AppError(503, 'DOCUMENT_CONVERSION_UNAVAILABLE', 'This server cannot convert documents');
    }
    const stat = await fs.stat(inputPath).catch(() => null);
    if (!stat?.isFile()) throw notFound();
    if (stat.size === 0) throw unreadable();

    const extension = extensionOf(originalName);
    // LibreOffice also goes by the extension, which stored files do not have.
    const input = path.join(workDir, `input.${extension}`);
    const output = path.join(workDir, 'output.pdf');
    const { code, stderr } = await this.queue.runExclusive(async () => {
      let prepared: Buffer | null = null;
      if (!signal.aborted && stat.size <= MAX_PREPARED_BYTES) {
        prepared = await this.prepareHangul(inputPath, extension, password);
      }
      if (prepared) await fs.writeFile(input, prepared, { mode: 0o600 });
      else await fs.symlink(inputPath, input);
      return this.run(
        'nice',
        ['-n', '5', this.pythonPath, '-I', CONVERT_SCRIPT, input, output, workDir],
        { timeoutMs: this.timeoutMs, input: prepared ? null : password, signal, home: workDir },
      );
    });
    if (code === EXIT_PASSWORD_REQUIRED) throw passwordRequired();
    if (code === EXIT_PASSWORD_WRONG) throw passwordWrong();
    const made = await fs.stat(output).catch(() => null);
    if (code !== 0 || !made?.size) {
      this.logger?.warn({ extension, code, stderr }, 'document conversion failed');
      throw unreadable();
    }
    return output;
  }

  /**
   * Returns a Hangul document in a form that LibreOffice can read, or null when it is one already.
   * LibreOffice cannot deal with their passwords, nor with all that Hangul and other programs wrote.
   */
  private async prepareHangul(
    inputPath: string,
    extension: string,
    password: string | null,
  ): Promise<Buffer | null> {
    if (extension !== 'hwp' && extension !== 'hwpx') return null;
    try {
      const bytes = await fs.readFile(inputPath);
      const isLocked = extension === 'hwp' ? isHwpLocked(bytes) : isHwpxLocked(bytes);
      if (isLocked && password === null) throw passwordRequired();
      const [unlock, modernize] = extension === 'hwp' ? [unlockHwp, modernizeHwp] : [unlockHwpx, modernizeHwpx];
      const unlocked = isLocked ? await unlock(bytes, password as string) : null;
      return modernize(unlocked ?? bytes) ?? unlocked;
    } catch (error) {
      if (error instanceof AppError) throw error;
      if (error instanceof WrongPasswordError) throw passwordWrong();
      this.logger?.warn({ err: error }, 'document could not be prepared');
      throw unreadable();
    }
  }

  private async decryptPdf(
    inputPath: string,
    workDir: string,
    password: string | null,
    signal: AbortSignal,
  ): Promise<string> {
    const output = path.join(workDir, 'output.pdf');
    let result;
    try {
      result = await this.run(
        this.qpdfPath,
        ['--password-file=-', '--decrypt', inputPath, output],
        { timeoutMs: this.timeoutMs, input: `${password ?? ''}\n`, signal },
      );
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      throw new AppError(503, 'DOCUMENT_CONVERSION_UNAVAILABLE', 'This server cannot open locked PDFs');
    }
    if (/invalid password/i.test(result.stderr)) throw password ? passwordWrong() : passwordRequired();
    // 3 stands for warnings about a file that was still written.
    if (result.code !== 0 && result.code !== 3) throw unreadable();
    return output;
  }

  /** Runs a command in a process group of its own, which ends as a whole. */
  private run(
    command: string,
    args: readonly string[],
    options: {
      timeoutMs: number;
      input?: string | null;
      signal?: AbortSignal;
      /** Takes in what the programs write into the home of their user, such as logs. */
      home?: string;
    },
  ): Promise<{ code: number | null; stderr: string }> {
    const signal = options.signal
      ? AbortSignal.any([options.signal, this.shutdownSignal.signal])
      : this.shutdownSignal.signal;
    return new Promise((resolve, reject) => {
      const aborted = () =>
        this.shutdownSignal.signal.aborted ? stopping() : new Error('Document conversion was cancelled');
      if (signal.aborted) {
        reject(aborted());
        return;
      }
      const child = spawn(command, args, {
        stdio: ['pipe', 'ignore', 'pipe'],
        detached: true,
        env: options.home ? homeIn(options.home) : process.env,
      });
      this.children.add(child);
      let stderr = '';
      let failure: Error | null = null;
      const killGroup = () => {
        if (child.pid === undefined) return;
        try {
          process.kill(-child.pid, 'SIGKILL');
        } catch {
          // The whole group is gone already.
        }
      };
      const fail = (error: Error) => {
        failure ??= error;
        killGroup();
      };
      const onAbort = () => fail(aborted());
      const timer = setTimeout(() => fail(unreadable()), options.timeoutMs);
      signal.addEventListener('abort', onAbort, { once: true });
      const finish = () => {
        clearTimeout(timer);
        signal.removeEventListener('abort', onAbort);
        this.children.delete(child);
      };
      child.stderr.on('data', (chunk: Buffer) => {
        if (stderr.length < 2_000) stderr += chunk.toString('utf8');
      });
      child.stdin.on('error', () => {});
      child.stdin.end(options.input ?? '');
      child.once('error', (error) => {
        finish();
        reject(error);
      });
      // LibreOffice outlives the script and holds its stderr open, so this must not wait for `close`.
      child.once('exit', (code) => {
        killGroup();
        finish();
        if (failure) reject(failure);
        else resolve({ code, stderr: stderr.trim() });
      });
    });
  }

  private isInvalidated(key: string): boolean {
    return this.invalidated.has(key) || this.invalidated.has(key.slice(0, key.lastIndexOf('/')));
  }

  invalidateOwner(ownerScope: DocumentOwnerScope, ownerId: string): Promise<void> {
    return this.invalidate(`${ownerScope}/${ownerId}`, path.join(this.cacheRoot, ownerScope, ownerId));
  }

  invalidateFile(ownerScope: DocumentOwnerScope, ownerId: string, fileId: string): Promise<void> {
    return this.invalidate(
      `${ownerScope}/${ownerId}/${fileId}`,
      this.cachedPath({ ownerScope, ownerId, fileId }),
    );
  }

  /** Stops the conversion of deleted files, then removes their cache. Best effort, never throws. */
  private async invalidate(prefix: string, target: string): Promise<void> {
    this.invalidated.set(prefix, true);
    if (this.invalidated.size > MAX_REMEMBERED) {
      this.invalidated.delete(this.invalidated.keys().next().value as string);
    }
    const affected = [...this.converting].filter(
      ([key]) => key === prefix || key.startsWith(`${prefix}/`),
    );
    for (const [, { abort }] of affected) abort.abort();
    await Promise.allSettled(affected.map(([, { done }]) => done));
    await fs.rm(target, { recursive: true, force: true }).catch(() => {});
  }

  private async listCache(): Promise<Array<{ file: string; size: number; usedAt: number }>> {
    const found = [];
    for (const scope of ['bundles', 'direct-transfers']) {
      const scopeDir = path.join(this.cacheRoot, scope);
      const names = await fs.readdir(scopeDir, { recursive: true }).catch(() => [] as string[]);
      for (const name of names) {
        const file = path.join(scopeDir, name);
        const stat = await fs.stat(file).catch(() => null);
        if (stat?.isFile()) found.push({ file, size: stat.size, usedAt: stat.mtimeMs });
      }
    }
    return found;
  }

  /** Removes what was not used for the longest until the cache fits its limit. */
  private async enforceCacheLimit(justMade: string): Promise<void> {
    const entries = (await this.listCache()).sort((a, b) => a.usedAt - b.usedAt);
    let total = entries.reduce((sum, entry) => sum + entry.size, 0);
    for (const { file, size } of entries) {
      if (total <= this.config.documentCacheMaxBytes) break;
      if (file === justMade) continue;
      await fs.rm(file, { force: true }).catch(() => {});
      total -= size;
    }
  }

  /** Removes what a crash or a deletion while the server was down left behind. */
  async cleanupOrphans(
    activeBundleIds: ReadonlySet<string>,
    activeTransferIds: ReadonlySet<string>,
  ): Promise<void> {
    const activeIds: Record<DocumentOwnerScope, ReadonlySet<string>> = {
      bundles: activeBundleIds,
      'direct-transfers': activeTransferIds,
    };
    for (const [scope, ids] of Object.entries(activeIds)) {
      const scopeDir = path.join(this.cacheRoot, scope);
      await fs.mkdir(scopeDir, { recursive: true });
      for (const ownerId of await fs.readdir(scopeDir)) {
        if (!ids.has(ownerId)) await fs.rm(path.join(scopeDir, ownerId), { recursive: true, force: true });
      }
    }
    for (const entry of await fs.readdir(this.cacheRoot)) {
      if (entry.startsWith(WORK_DIR_PREFIX)) {
        await fs.rm(path.join(this.cacheRoot, entry), { recursive: true, force: true });
      }
    }
  }

  /** Ends every conversion. Waiting requests fail, so that the listeners can close. */
  async shutdown(): Promise<void> {
    this.shutdownSignal.abort();
    await Promise.allSettled([...this.converting.values()].map(({ done }) => done));
  }
}
