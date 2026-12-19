import crypto from 'node:crypto';
import fs from 'node:fs';

export interface FirebaseServiceAccount {
  project_id: string;
  client_email: string;
  private_key: string;
  token_uri?: string;
}

export interface DirectTransferPushPayload {
  transferId: string;
  senderName: string;
  fileCount: number;
  totalSize: number;
  firstFileName: string;
  ttlSec: number;
}

export interface FcmSendResult {
  status: 'sent' | 'disabled' | 'failed';
  invalidToken?: boolean;
  errorMessage?: string;
}

export interface FcmSender {
  readonly enabled: boolean;
  sendDirectTransfer(token: string, payload: DirectTransferPushPayload): Promise<FcmSendResult>;
}

const DEFAULT_TOKEN_URI = 'https://oauth2.googleapis.com/token';
const FCM_SCOPE = 'https://www.googleapis.com/auth/firebase.messaging';
const TOKEN_REFRESH_MARGIN_MS = 5 * 60 * 1000;
const REQUEST_TIMEOUT_MS = 5000;

function base64UrlEncode(input: Buffer | string): string {
  return Buffer.from(input).toString('base64url');
}

function loadServiceAccountFromFile(filePath: string): FirebaseServiceAccount | null {
  try {
    if (!fs.existsSync(filePath)) return null;
    const raw = fs.readFileSync(filePath, 'utf8');
    const parsed = JSON.parse(raw) as Partial<FirebaseServiceAccount>;
    if (
      typeof parsed.project_id === 'string' &&
      parsed.project_id.trim().length > 0 &&
      typeof parsed.client_email === 'string' &&
      parsed.client_email.trim().length > 0 &&
      typeof parsed.private_key === 'string' &&
      parsed.private_key.includes('PRIVATE KEY')
    ) {
      return {
        project_id: parsed.project_id.trim(),
        client_email: parsed.client_email.trim(),
        private_key: parsed.private_key,
        token_uri:
          typeof parsed.token_uri === 'string' && parsed.token_uri.trim().length > 0
            ? parsed.token_uri.trim()
            : DEFAULT_TOKEN_URI,
      };
    }
    return null;
  } catch {
    return null;
  }
}

export class FcmHttpV1Sender implements FcmSender {
  private readonly serviceAccount: FirebaseServiceAccount | null;
  private readonly fetchImpl: typeof fetch;
  private readonly now: () => number;
  private cachedAccessToken: { token: string; expiresAtMs: number } | null = null;
  private pendingTokenPromise: Promise<string> | null = null;

  constructor(options: {
    serviceAccountPath?: string | null;
    serviceAccount?: FirebaseServiceAccount | null;
    fetchImpl?: typeof fetch;
    nowProvider?: () => number;
  }) {
    if (options.serviceAccount !== undefined) {
      this.serviceAccount = options.serviceAccount;
    } else if (options.serviceAccountPath) {
      this.serviceAccount = loadServiceAccountFromFile(options.serviceAccountPath);
    } else {
      this.serviceAccount = null;
    }
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.now = options.nowProvider ?? Date.now;
  }

  get enabled(): boolean {
    return this.serviceAccount !== null;
  }

  private buildJwtAssertion(account: FirebaseServiceAccount): string {
    const iat = Math.floor(this.now() / 1000);
    const exp = iat + 3600;
    const header = base64UrlEncode(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
    const claims = base64UrlEncode(
      JSON.stringify({
        iss: account.client_email,
        scope: FCM_SCOPE,
        aud: account.token_uri ?? DEFAULT_TOKEN_URI,
        iat,
        exp,
      }),
    );
    const signingInput = `${header}.${claims}`;
    const signature = crypto
      .sign('RSA-SHA256', Buffer.from(signingInput, 'utf8'), account.private_key)
      .toString('base64url');
    return `${signingInput}.${signature}`;
  }

  private async getAccessToken(account: FirebaseServiceAccount): Promise<string> {
    if (
      this.cachedAccessToken !== null &&
      this.now() < this.cachedAccessToken.expiresAtMs - TOKEN_REFRESH_MARGIN_MS
    ) {
      return this.cachedAccessToken.token;
    }

    if (this.pendingTokenPromise !== null) {
      return this.pendingTokenPromise;
    }

    const promise = (async () => {
      const assertion = this.buildJwtAssertion(account);
      const tokenUri = account.token_uri ?? DEFAULT_TOKEN_URI;
      const body = new URLSearchParams({
        grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
        assertion,
      });

      const response = await this.fetchImpl(tokenUri, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: body.toString(),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });

      if (!response.ok) {
        throw new Error(`FCM OAuth token request failed with status ${response.status}`);
      }

      const json = (await response.json()) as { access_token?: unknown; expires_in?: unknown };
      if (typeof json.access_token !== 'string' || json.access_token.length === 0) {
        throw new Error('FCM OAuth token response missing access_token');
      }
      const expiresInSec =
        typeof json.expires_in === 'number' && Number.isFinite(json.expires_in) && json.expires_in > 60
          ? json.expires_in
          : 3600;
      this.cachedAccessToken = {
        token: json.access_token,
        expiresAtMs: this.now() + expiresInSec * 1000,
      };
      return json.access_token;
    })().finally(() => {
      this.pendingTokenPromise = null;
    });

    this.pendingTokenPromise = promise;
    return promise;
  }

  async sendDirectTransfer(
    token: string,
    payload: DirectTransferPushPayload,
  ): Promise<FcmSendResult> {
    if (!this.serviceAccount) {
      return { status: 'disabled' };
    }

    try {
      const accessToken = await this.getAccessToken(this.serviceAccount);
      const endpoint = `https://fcm.googleapis.com/v1/projects/${encodeURIComponent(this.serviceAccount.project_id)}/messages:send`;
      const ttlSeconds = Math.max(60, Math.min(2_419_200, Math.floor(payload.ttlSec)));

      // Strictly data-only + HIGH priority so Android onMessageReceived() always runs in background/Doze.
      const fcmBody = {
        message: {
          token,
          data: {
            type: 'DIRECT_TRANSFER',
            transferId: payload.transferId,
            senderName: payload.senderName,
            fileCount: String(payload.fileCount),
            totalSize: String(payload.totalSize),
            firstFileName: payload.firstFileName,
          },
          android: {
            priority: 'HIGH',
            ttl: `${ttlSeconds}s`,
          },
        },
      };

      const sendWithToken = async (tokenValue: string) =>
        this.fetchImpl(endpoint, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${tokenValue}`,
            'Content-Type': 'application/json; charset=utf-8',
          },
          body: JSON.stringify(fcmBody),
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        });

      let response = await sendWithToken(accessToken);
      if (response.status === 401) {
        this.cachedAccessToken = null;
        const refreshedToken = await this.getAccessToken(this.serviceAccount);
        response = await sendWithToken(refreshedToken);
      }

      if (response.ok) {
        return { status: 'sent' };
      }

      const responseText = await response.text().catch(() => '');
      const invalidToken = isInvalidFcmTokenResponse(response.status, responseText);
      if (response.status === 401) {
        this.cachedAccessToken = null;
      }
      return {
        status: 'failed',
        invalidToken,
        errorMessage: `FCM send failed (${response.status})`,
      };
    } catch (error) {
      return {
        status: 'failed',
        errorMessage: error instanceof Error ? error.message : 'FCM send error',
      };
    }
  }
}

function isInvalidFcmTokenResponse(status: number, bodyText: string): boolean {
  if (!bodyText) return false;
  try {
    const parsed = JSON.parse(bodyText) as {
      error?: {
        status?: string;
        message?: string;
        details?: Array<{ errorCode?: string }>;
      };
    };
    const errorCode = parsed.error?.details?.find((d) => typeof d.errorCode === 'string')?.errorCode;
    if (errorCode === 'UNREGISTERED') return true;
    if (
      status === 404 &&
      parsed.error?.status === 'NOT_FOUND' &&
      /Requested entity was not found|UNREGISTERED/i.test(parsed.error?.message ?? '')
    ) {
      return true;
    }
    if (
      status === 400 &&
      (errorCode === 'INVALID_ARGUMENT' || parsed.error?.status === 'INVALID_ARGUMENT') &&
      /registration token/i.test(parsed.error?.message ?? '')
    ) {
      return true;
    }
  } catch {
    if (bodyText.includes('UNREGISTERED')) return true;
  }
  return false;
}
