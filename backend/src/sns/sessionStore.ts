import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { AsyncMutex } from '../storage/mutex.js';
import { snsError } from './errors.js';

export const SESSION_PROVIDERS = ['x', 'pixiv'] as const;
export type SessionProvider = (typeof SESSION_PROVIDERS)[number];

/** What the API tells about a session. The cookies themselves never leave the server. */
export interface SnsSessionStatus {
  connected: boolean;
  accountHint: string | null;
  updatedAt: number | null;
}

export type SnsSessionsDto = Record<SessionProvider, SnsSessionStatus>;

export interface XSession {
  authToken: string;
  ct0: string;
}

export interface PixivSession {
  phpSessId: string;
}

/** Characters that are safe in a cookie header and in a cookie file. */
const cookieValue = z.string().trim().regex(/^[\x21\x23-\x2b\x2d-\x3a\x3c-\x5b\x5d-\x7e]{8,1024}$/);
const metadata = { accountHint: z.string().nullable(), updatedAt: z.number() };
const storedSchema = z.object({
  x: z.object({ authToken: cookieValue, ct0: cookieValue, ...metadata }).optional(),
  pixiv: z.object({ phpSessId: cookieValue, ...metadata }).optional(),
});
type StoredSessions = z.infer<typeof storedSchema>;

const inputSchema = z.object({
  authToken: z.string().optional(),
  ct0: z.string().optional(),
  phpSessId: z.string().optional(),
  cookieHeader: z.string().max(32_768).optional(),
  accountHint: z.string().trim().max(100).nullish(),
});

/** Reads the cookies out of a copied header, with or without its name in front. */
function parseCookieHeader(header: string): Map<string, string> {
  const cookies = new Map<string, string>();
  for (const pair of header.replace(/^\s*cookie\s*:/i, '').split(/[;\r\n]/)) {
    const split = pair.indexOf('=');
    if (split < 1) continue;
    const value = pair.slice(split + 1).trim().replace(/^"(.*)"$/, '$1');
    cookies.set(pair.slice(0, split).trim(), value);
  }
  return cookies;
}

/** Keeps the login cookies in one file that only the server user may read. */
export class SnsSessionStore {
  private readonly filePath: string;
  private readonly mutex = new AsyncMutex();
  private readonly now: () => number;

  constructor(dataDir: string, options: { nowProvider?: () => number } = {}) {
    this.filePath = path.join(path.resolve(dataDir), 'sns-sessions.json');
    this.now = options.nowProvider ?? Date.now;
  }

  async getX(): Promise<XSession | null> {
    return (await this.read()).x ?? null;
  }

  async getPixiv(): Promise<PixivSession | null> {
    return (await this.read()).pixiv ?? null;
  }

  async status(): Promise<SnsSessionsDto> {
    return this.statusOf(await this.read());
  }

  /** Takes the cookies as separate values or as a cookie header. */
  async save(provider: SessionProvider, body: unknown): Promise<SnsSessionsDto> {
    // The issues of the schema are left out of the error, as they may repeat the input.
    const input = inputSchema.safeParse(body);
    if (!input.success) throw snsError('INVALID_SNS_SESSION');
    const { cookieHeader, accountHint } = input.data;
    const cookies = parseCookieHeader(cookieHeader ?? '');
    const values =
      provider === 'x'
        ? {
            authToken: input.data.authToken || cookies.get('auth_token'),
            ct0: input.data.ct0 || cookies.get('ct0'),
          }
        : { phpSessId: input.data.phpSessId || cookies.get('PHPSESSID') };
    const entry = { ...values, accountHint: accountHint || null, updatedAt: this.now() };
    const parsed = storedSchema.safeParse({ [provider]: entry });
    // The hint is shown again, so a cookie that was pasted into it must not get there.
    const secrets = Object.values(values);
    if (!parsed.success || secrets.some((secret) => secret && accountHint?.includes(secret.trim()))) {
      throw snsError('INVALID_SNS_SESSION');
    }
    return this.update((sessions) => ({ ...sessions, ...parsed.data }));
  }

  async remove(provider: SessionProvider): Promise<SnsSessionsDto> {
    return this.update(({ [provider]: _removed, ...others }) => others);
  }

  private statusOf(sessions: StoredSessions): SnsSessionsDto {
    const describe = (session: { accountHint: string | null; updatedAt: number } | undefined) => ({
      connected: session !== undefined,
      accountHint: session?.accountHint ?? null,
      updatedAt: session?.updatedAt ?? null,
    });
    return { x: describe(sessions.x), pixiv: describe(sessions.pixiv) };
  }

  /** An unreadable file counts as no session, so that connecting again repairs it. */
  private async read(): Promise<StoredSessions> {
    let text: string;
    try {
      text = await fs.readFile(this.filePath, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {};
      throw error;
    }
    try {
      return storedSchema.parse(JSON.parse(text));
    } catch {
      return {};
    }
  }

  private update(change: (sessions: StoredSessions) => StoredSessions): Promise<SnsSessionsDto> {
    return this.mutex.runExclusive(async () => {
      const sessions = change(await this.read());
      await fs.mkdir(path.dirname(this.filePath), { recursive: true });
      const temporaryPath = `${this.filePath}.${randomUUID()}.tmp`;
      try {
        const file = await fs.open(temporaryPath, 'wx', 0o600);
        try {
          await file.writeFile(JSON.stringify(sessions));
          await file.sync();
        } finally {
          await file.close();
        }
        await fs.rename(temporaryPath, this.filePath);
      } catch (error) {
        await fs.rm(temporaryPath, { force: true }).catch(() => {});
        throw error;
      }
      return this.statusOf(sessions);
    });
  }
}
