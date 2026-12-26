import { createHmac, randomBytes, randomInt, randomUUID, scrypt, timingSafeEqual } from 'node:crypto';
import type { ServerResponse } from 'node:http';
import { promisify } from 'node:util';
import { AuthFailureRateLimiter } from '../auth/authFailureRateLimiter.js';
import type { ArielDatabase } from '../db/database.js';
import { AppError, ConflictError, NotFoundError, UnauthorizedError } from '../errors.js';
import type { StorageRegistry } from '../storage/storageRegistry.js';
import type { BundleWithFiles, ShareDto, ShareInfoDto, ShareRecord } from '../types.js';
import type { ShareAddressService } from './shareAddress.js';

/** Without characters that look alike. */
const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789';
const CODE_LENGTH = 10;
const CODE = new RegExp(`^[${CODE_CHARS}]{${CODE_LENGTH}}$`);

const PASSWORD_WINDOW_MS = 10 * 60_000;
const MAX_FAILURES_PER_CLIENT = 10;
const MAX_FAILURES_PER_SHARE = 50;

/** How long an interrupted download can be taken up again without counting once more. */
const TICKET_TTL_MS = 6 * 60 * 60_000;
/** Some browsers ask for a finished file again. */
const TICKET_TTL_AFTER_FINISH_MS = 10 * 60_000;
const MAX_TICKETS = 10_000;
/** So that one link cannot push out the interrupted downloads of the others. */
const MAX_TICKETS_PER_SHARE = 200;
/** How many times its size one counted download may send, over all requests that belong to it. */
const MAX_COPIES_PER_TICKET = 10;

const scryptAsync = promisify<string, Buffer, number, Buffer>(scrypt);

export const isShareCode = (value: string): boolean => CODE.test(value);

export interface ShareChanges {
  expiresInSec?: number;
  maxDownloads?: number | null;
  password?: string | null;
  resetDownloads?: boolean;
}

interface OpenShare {
  share: ShareRecord;
  bundle: BundleWithFiles;
}

interface Ticket {
  shareId: string;
  code: string;
  bundleId: string;
  /** Ids and hashes of the files, so that a resumed download never mixes two versions. */
  contents: string;
  copiesLeft: number;
  expiresAt: number;
}

const contentsOf = (bundle: BundleWithFiles) =>
  bundle.files.map((file) => `${file.id}:${file.sha256}`).join();

const closed = () => new AppError(410, 'SHARE_CLOSED', 'This link is closed');

function toInfo({ share, bundle }: OpenShare, now: number): ShareInfoDto {
  return {
    state: 'open',
    title: bundle.title,
    bundleCreatedAt: bundle.createdAt,
    files: bundle.files.map((file) => ({
      name: file.originalName,
      size: file.size,
      mimeType: file.mimeType,
    })),
    totalSize: bundle.totalSize,
    expiresAt: share.expiresAt,
    remaining: remainingOf(share),
    now,
  };
}

function remainingOf(share: ShareRecord): number | null {
  return share.maxDownloads === null ? null : Math.max(0, share.maxDownloads - share.usedDownloads);
}

/** Links that let anyone who has them download one bundle, until they expire or are used up. */
export class ShareService {
  private readonly now: () => number;
  private readonly tickets = new Map<string, Ticket>();
  private readonly activeDownloads = new Map<string, Set<ServerResponse>>();
  private readonly clientFailures: AuthFailureRateLimiter;
  private readonly shareFailures: AuthFailureRateLimiter;

  constructor(
    private readonly db: ArielDatabase,
    private readonly storages: StorageRegistry,
    private readonly addresses: ShareAddressService,
    options: { nowProvider?: () => number } = {},
  ) {
    this.now = options.nowProvider ?? Date.now;
    const limits = { windowMs: PASSWORD_WINDOW_MS, nowProvider: options.nowProvider };
    this.clientFailures = new AuthFailureRateLimiter({
      ...limits,
      maxFailures: MAX_FAILURES_PER_CLIENT,
    });
    this.shareFailures = new AuthFailureRateLimiter({
      ...limits,
      maxFailures: MAX_FAILURES_PER_SHARE,
    });
  }

  /** Newest first. Used up links stay until they expire, as they can be opened again. */
  list(): ShareDto[] {
    return this.db.listShares(this.now()).flatMap((share) => {
      const bundle = this.findBundle(share.bundleId);
      return bundle ? [this.toDto(share, bundle)] : [];
    });
  }

  async create(
    bundleId: string,
    input: { expiresInSec: number; maxDownloads: number | null; password: string | null },
  ): Promise<ShareDto> {
    if (this.addresses.url === null) {
      throw new ConflictError('SHARE_ADDRESS_MISSING', 'The server has no share address yet');
    }
    const password = await this.hashPassword(input.password);
    // Looked up after the last wait, so that a deleted bundle cannot get a link.
    const bundle = this.storages.getByBundle(bundleId).bundles.getBundleById(bundleId);
    if (!bundle) throw new NotFoundError('BUNDLE_NOT_FOUND', 'Bundle not found');
    const now = this.now();
    const share: ShareRecord = {
      id: randomUUID(),
      code: Array.from({ length: CODE_LENGTH }, () => CODE_CHARS[randomInt(CODE_CHARS.length)]).join(''),
      bundleId,
      createdAt: now,
      expiresAt: now + input.expiresInSec * 1000,
      maxDownloads: input.maxDownloads,
      usedDownloads: 0,
      ...password,
    };
    this.db.insertShare(share);
    return this.toDto(share, bundle);
  }

  async update(id: string, changes: ShareChanges): Promise<ShareDto> {
    this.getOwned(id);
    const password =
      changes.password === undefined ? undefined : await this.hashPassword(changes.password);
    const { share: current, bundle } = this.getOwned(id);

    const usedDownloads = changes.resetDownloads ? 0 : current.usedDownloads;
    const maxDownloads =
      changes.maxDownloads === undefined ? current.maxDownloads : changes.maxDownloads;
    if (
      maxDownloads !== null &&
      maxDownloads !== current.maxDownloads &&
      maxDownloads <= usedDownloads
    ) {
      throw new ConflictError(
        'SHARE_LIMIT_BELOW_USED',
        'The limit must be higher than the number of downloads so far',
        { usedDownloads },
      );
    }
    const share: ShareRecord = {
      ...current,
      usedDownloads,
      maxDownloads,
      expiresAt:
        changes.expiresInSec === undefined
          ? current.expiresAt
          : this.now() + changes.expiresInSec * 1000,
      ...password,
    };
    this.db.updateShare(share);
    if (password !== undefined) this.dropTickets(id);
    return this.toDto(share, bundle);
  }

  revoke(id: string): void {
    this.getOwned(id);
    this.close(id);
  }

  /** Call after files of bundles were removed. Does nothing for a bundle that still exists. */
  forgetBundle(bundleId: string): void {
    if (this.storages.findByBundle(bundleId)) return;
    for (const id of this.db.listShareIdsOfBundle(bundleId)) this.close(id);
  }

  /** Removes links that expired or lost their bundle. */
  cleanup(): void {
    this.db.deleteExpiredShares(this.now());
    for (const share of this.db.listShares(0)) {
      if (!this.storages.findByBundle(share.bundleId)) this.close(share.id);
    }
    this.pruneTickets();
  }

  closeAllDownloads(): void {
    for (const responses of this.activeDownloads.values()) {
      for (const response of responses) response.destroy();
    }
  }

  isKnownCode(code: string): boolean {
    return this.db.getShareByCode(code) !== null;
  }

  /** What the page may show to a visitor. All links that cannot be used look the same. */
  info(code: string, accessToken: string | undefined): ShareInfoDto {
    const open = this.findOpen(code);
    if (!open) return { state: 'closed' };
    if (!this.hasAccess(open.share, accessToken)) return { state: 'locked' };
    return toInfo(open, this.now());
  }

  /** Returns the token that gives access from now on. */
  async unlock(
    code: string,
    password: string,
    client: string,
  ): Promise<{ accessToken: string | null; info: ShareInfoDto }> {
    const open = this.findOpen(code);
    if (!open) throw closed();
    const { id, passwordHash, passwordSalt } = open.share;
    if (passwordHash === null || passwordSalt === null) {
      return { accessToken: null, info: toInfo(open, this.now()) };
    }

    const clientKey = `${id}|${client}`;
    if (!this.clientFailures.check(clientKey).allowed || !this.shareFailures.check(id).allowed) {
      throw new AppError(429, 'SHARE_PASSWORD_LOCKED', 'Too many wrong passwords');
    }
    // Counted before the slow comparison, or many guesses at once would all pass the check above.
    this.clientFailures.recordFailure(clientKey);
    this.shareFailures.recordFailure(id);
    const hash = await scryptAsync(password, Buffer.from(passwordSalt, 'hex'), 32);
    if (!timingSafeEqual(hash, Buffer.from(passwordHash, 'hex'))) {
      throw new UnauthorizedError('SHARE_PASSWORD_WRONG', 'Wrong password');
    }
    this.clientFailures.forgive(clientKey);
    this.shareFailures.forgive(id);

    // The link may have been changed or closed meanwhile.
    const now = this.findOpen(code);
    if (!now) throw closed();
    if (now.share.passwordHash !== passwordHash) {
      throw new UnauthorizedError('SHARE_PASSWORD_WRONG', 'Wrong password');
    }
    return { accessToken: this.accessTokenOf(now.share), info: toInfo(now, this.now()) };
  }

  /** The bundle a visitor may start to download, before anything is counted. */
  getDownloadable(code: string, accessToken: string | undefined): BundleWithFiles {
    const open = this.findOpen(code);
    if (!open) throw closed();
    if (!this.hasAccess(open.share, accessToken)) {
      throw new UnauthorizedError('SHARE_PASSWORD_REQUIRED', 'This link needs a password');
    }
    return open.bundle;
  }

  /** Counts one download and returns the ticket its file is fetched with. */
  startDownload(
    code: string,
    accessToken: string | undefined,
  ): { ticket: string; remaining: number | null } {
    const bundle = this.getDownloadable(code, accessToken);
    const share = this.db.countShareDownload(code, this.now());
    if (!share) throw closed();

    this.pruneTickets();
    const ofShare = [...this.tickets].filter(([, { shareId }]) => shareId === share.id);
    if (ofShare.length >= MAX_TICKETS_PER_SHARE) this.tickets.delete(ofShare[0]![0]);
    else if (this.tickets.size >= MAX_TICKETS) this.tickets.delete(this.tickets.keys().next().value!);
    const ticket = randomBytes(24).toString('base64url');
    this.tickets.set(ticket, {
      shareId: share.id,
      code,
      bundleId: bundle.id,
      contents: contentsOf(bundle),
      copiesLeft: MAX_COPIES_PER_TICKET,
      expiresAt: this.now() + TICKET_TTL_MS,
    });
    return { ticket, remaining: remainingOf(share) };
  }

  /** What a ticket gives, even when the link has expired or is used up by now. */
  redeem(code: string, ticketId: string): { shareId: string; bundle: BundleWithFiles } {
    const ticket = this.tickets.get(ticketId);
    if (!ticket || ticket.code !== code || ticket.expiresAt <= this.now()) throw closed();
    const bundle = this.findBundle(ticket.bundleId);
    if (!bundle || contentsOf(bundle) !== ticket.contents) throw closed();
    return { shareId: ticket.shareId, bundle };
  }

  /**
   * Takes a part of the size, 1 for all of it, off what the ticket may still send. Call the result
   * with the part that was sent when a request ends early.
   */
  charge(ticketId: string, part: number): (sent: number) => void {
    const ticket = this.tickets.get(ticketId);
    if (!ticket || ticket.copiesLeft < part) throw closed();
    ticket.copiesLeft -= part;
    return (sent) => {
      ticket.copiesLeft += Math.max(0, part - sent);
    };
  }

  /** Lets a revoked link cut off downloads that are still running. */
  trackDownload(shareId: string, response: ServerResponse): void {
    const responses = this.activeDownloads.get(shareId) ?? new Set();
    this.activeDownloads.set(shareId, responses.add(response));
    response.once('close', () => {
      responses.delete(response);
      if (responses.size === 0 && this.activeDownloads.get(shareId) === responses) {
        this.activeDownloads.delete(shareId);
      }
    });
  }

  finishTicket(ticketId: string): void {
    const ticket = this.tickets.get(ticketId);
    if (!ticket) return;
    ticket.expiresAt = Math.min(ticket.expiresAt, this.now() + TICKET_TTL_AFTER_FINISH_MS);
  }

  private findBundle(bundleId: string): BundleWithFiles | null {
    return this.storages.findByBundle(bundleId)?.bundles.getBundleById(bundleId) ?? null;
  }

  private findOpen(code: string): OpenShare | null {
    const share = isShareCode(code) ? this.db.getShareByCode(code) : null;
    if (!share || share.expiresAt <= this.now() || remainingOf(share) === 0) return null;
    const bundle = this.findBundle(share.bundleId);
    return bundle && { share, bundle };
  }

  private getOwned(id: string): OpenShare {
    const share = this.db.getShareById(id);
    const bundle = share && share.expiresAt > this.now() ? this.findBundle(share.bundleId) : null;
    if (!share || !bundle) throw new NotFoundError('SHARE_NOT_FOUND', 'Share link not found');
    return { share, bundle };
  }

  private toDto(share: ShareRecord, bundle: BundleWithFiles): ShareDto {
    const base = this.addresses.url;
    return {
      id: share.id,
      code: share.code,
      url: base === null ? null : `${base}/${share.code}`,
      bundleId: bundle.id,
      title: bundle.title,
      bundleCreatedAt: bundle.createdAt,
      fileCount: bundle.fileCount,
      totalSize: bundle.totalSize,
      createdAt: share.createdAt,
      expiresAt: share.expiresAt,
      maxDownloads: share.maxDownloads,
      usedDownloads: share.usedDownloads,
      hasPassword: share.passwordHash !== null,
    };
  }

  private async hashPassword(
    password: string | null,
  ): Promise<Pick<ShareRecord, 'passwordHash' | 'passwordSalt'>> {
    if (password === null) return { passwordHash: null, passwordSalt: null };
    const salt = randomBytes(16);
    const hash = await scryptAsync(password, salt, 32);
    return { passwordHash: hash.toString('hex'), passwordSalt: salt.toString('hex') };
  }

  /** Follows from the stored password, so that a new password ends the access of everyone. */
  private accessTokenOf(share: ShareRecord): string {
    return createHmac('sha256', Buffer.from(share.passwordHash!, 'hex'))
      .update(`share-access:${share.id}`)
      .digest('base64url');
  }

  private hasAccess(share: ShareRecord, accessToken: string | undefined): boolean {
    if (share.passwordHash === null) return true;
    if (accessToken === undefined) return false;
    const expected = Buffer.from(this.accessTokenOf(share));
    const actual = Buffer.from(accessToken);
    return actual.length === expected.length && timingSafeEqual(actual, expected);
  }

  private close(id: string): void {
    this.db.deleteShare(id);
    this.dropTickets(id);
    for (const response of this.activeDownloads.get(id) ?? []) response.destroy();
  }

  private dropTickets(shareId: string): void {
    for (const [key, ticket] of this.tickets) {
      if (ticket.shareId === shareId) this.tickets.delete(key);
    }
  }

  private pruneTickets(): void {
    const now = this.now();
    for (const [key, ticket] of this.tickets) if (ticket.expiresAt <= now) this.tickets.delete(key);
  }
}
