import { randomBytes } from 'node:crypto';
import net from 'node:net';
import type { FastifyRequest } from 'fastify';
import type { AppConfig } from '../config.js';
import type { ArielDatabase } from '../db/database.js';
import { AppError, BadRequestError, ConflictError } from '../errors.js';
import type { ShareAddressDto } from '../types.js';
import { type ReachabilityProbe, type UnreachableReason, probeReachability } from './reachability.js';

/** Path of the share pages when nothing else is set up. */
export const DEFAULT_SHARE_PATH = '/share';
/** Below a share address, where the server asks itself whether requests arrive. */
export const VERIFY_SEGMENT = '_verify';

const SETTINGS_KEY = 'share-address';
const MAX_URL_LENGTH = 500;
const CHECK_TTL_MS = 10 * 60_000;
const CHECKS_PER_MINUTE = 10;

interface StoredAddress {
  defaultUrl: string | null;
  mode: 'default' | 'custom';
  customUrl: string | null;
  verified: boolean;
}

const INITIAL: StoredAddress = {
  defaultUrl: null,
  mode: 'default',
  customUrl: null,
  verified: false,
};

/** Any https address with a path, without credentials, query or fragment. Drops trailing slashes. */
export function parseShareUrl(text: string): string {
  const value = text.trim();
  const invalid = () =>
    new BadRequestError('INVALID_SHARE_ADDRESS', 'The share address must be an https address');
  if (value.length > MAX_URL_LENGTH || !/^https:\/\/[^\s/?#@\\]+(?:\/[^\s?#\\]*)?$/i.test(value)) {
    throw invalid();
  }
  if (!URL.canParse(value)) throw invalid();
  const url = new URL(value);
  return url.origin + url.pathname.replace(/\/+$/, '');
}

function connectTarget({ externalHost, externalPort }: AppConfig): string {
  const anyHost = externalHost === '0.0.0.0' || externalHost === '::';
  const host = anyHost ? '127.0.0.1' : externalHost;
  return `http://${net.isIPv6(host) ? `[${host}]` : host}:${externalPort}`;
}

/**
 * The address share links start with: the one the apps already reach this server at, or one the
 * owner has connected to the external listener.
 */
export class ShareAddressService {
  private stored: StoredAddress;
  private readonly now: () => number;
  private readonly probe: ReachabilityProbe;
  /** Requests this server sent to itself, by their one-time path. */
  private readonly pending = new Map<string, string>();
  private readonly checks = new Map<string, { url: string; expiresAt: number }>();
  private recentChecks: number[] = [];

  constructor(
    private readonly config: AppConfig,
    private readonly db: ArielDatabase,
    options: { nowProvider?: () => number; probe?: ReachabilityProbe } = {},
  ) {
    this.now = options.nowProvider ?? Date.now;
    this.probe = options.probe ?? probeReachability;
    const saved = db.getSetting(SETTINGS_KEY);
    this.stored = saved === null ? INITIAL : { ...INITIAL, ...(JSON.parse(saved) as StoredAddress) };
  }

  get url(): string | null {
    const { mode, customUrl, defaultUrl } = this.stored;
    return mode === 'custom' ? customUrl : defaultUrl;
  }

  /** Path of the owner's address. Links stay valid there while another address is in use. */
  get customPath(): string | null {
    return this.stored.customUrl === null
      ? null
      : new URL(this.stored.customUrl).pathname.replace(/\/+$/, '');
  }

  toDto(): ShareAddressDto {
    return { ...this.stored, url: this.url, connectTarget: connectTarget(this.config) };
  }

  /**
   * Remembers where an approved app reached the external listener. Call only after the signature of
   * the request was verified.
   */
  learnFrom(request: FastifyRequest): void {
    if (request.protocol !== 'https') return;
    const value = `https://${request.host}`;
    if (!/^https:\/\/[a-z0-9.-]+(?::\d{1,5})?$/i.test(value) || !URL.canParse(value)) return;
    const { hostname, origin } = new URL(value);
    if (net.isIP(hostname) !== 0 || !hostname.includes('.')) return;
    const defaultUrl = `${origin}${DEFAULT_SHARE_PATH}`;
    if (defaultUrl !== this.stored.defaultUrl) this.save({ defaultUrl });
  }

  useDefault(forgetCustom: boolean): void {
    this.save({
      mode: 'default',
      ...(forgetCustom ? { customUrl: null, verified: false } : {}),
    });
  }

  useCustom(text: string, checkId?: string): void {
    const customUrl = parseShareUrl(text);
    if (checkId !== undefined) {
      const check = this.checks.get(checkId);
      this.checks.delete(checkId);
      if (!check || check.url !== customUrl || check.expiresAt <= this.now()) {
        throw new ConflictError('SHARE_ADDRESS_CHECK_EXPIRED', 'Check the share address again');
      }
    }
    this.save({ mode: 'custom', customUrl, verified: checkId !== undefined });
  }

  /** Sends a request to the address and looks whether it arrives here. Changes no address. */
  async check(text: string): Promise<{ url: string; checkId: string }> {
    const url = parseShareUrl(text);
    this.countCheck();

    const nonce = randomBytes(24).toString('base64url');
    const proof = randomBytes(24).toString('base64url');
    this.pending.set(nonce, proof);
    let failure: UnreachableReason | null;
    try {
      failure = await this.probe(new URL(`${url}/${VERIFY_SEGMENT}/${nonce}`), proof);
    } finally {
      this.pending.delete(nonce);
    }

    if (failure !== null) {
      if (this.stored.customUrl === url && this.stored.verified) this.save({ verified: false });
      throw new AppError(422, 'SHARE_ADDRESS_UNREACHABLE', 'The address does not reach this server', {
        reason: failure,
        address: this.toDto(),
      });
    }
    const checkId = randomBytes(18).toString('base64url');
    this.checks.set(checkId, { url, expiresAt: this.now() + CHECK_TTL_MS });
    return { url, checkId };
  }

  /** Answer to a request that `check` sent, or null for anything else. */
  proofFor(nonce: string): string | null {
    return this.pending.get(nonce) ?? null;
  }

  private countCheck(): void {
    const now = this.now();
    this.recentChecks = this.recentChecks.filter((at) => at > now - 60_000);
    if (this.recentChecks.length >= CHECKS_PER_MINUTE) {
      throw new AppError(429, 'SHARE_ADDRESS_CHECK_LIMIT', 'Too many checks of the share address');
    }
    this.recentChecks.push(now);
    for (const [id, { expiresAt }] of this.checks) if (expiresAt <= now) this.checks.delete(id);
  }

  private save(changes: Partial<StoredAddress>): void {
    const next = { ...this.stored, ...changes };
    this.db.setSetting(SETTINGS_KEY, JSON.stringify(next));
    this.stored = next;
  }
}
