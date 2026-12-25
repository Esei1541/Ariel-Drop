import crypto from 'node:crypto';
import { Transform } from 'node:stream';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { AppConfig } from '../config.js';
import type { ArielDatabase } from '../db/database.js';
import { AppError, ForbiddenError, UnauthorizedError } from '../errors.js';
import type { DeviceRecord } from '../types.js';
import {
  EMPTY_BODY_SHA256,
  UNSIGNED_PAYLOAD_MARKER,
  buildCanonicalSigningString,
  verifyEcdsaSignature,
} from './crypto.js';
import type { NonceStore } from './nonceStore.js';

declare module 'fastify' {
  interface FastifyRequest {
    rawBodySha256?: string;
    rawBodyPreParsed?: boolean;
    isMultipartRequest?: boolean;
    authenticatedDevice?: DeviceRecord;
  }
  interface FastifyContextConfig {
    allowUnsignedMultipart?: boolean;
  }
}

/** Methods for which Fastify never runs a body parser. */
const BODYLESS_METHODS = new Set(['GET', 'HEAD', 'TRACE']);

function isExactMultipartMediaType(contentType: string | undefined): boolean {
  return contentType?.split(';', 1)[0]?.trim().toLowerCase() === 'multipart/form-data';
}

function isUnsignedMultipartAllowed(request: FastifyRequest): boolean {
  const routeConfig = request.routeOptions?.config as
    | { allowUnsignedMultipart?: boolean }
    | undefined;
  return (
    routeConfig?.allowUnsignedMultipart === true &&
    isExactMultipartMediaType(request.headers['content-type'])
  );
}

export function registerRawBodyHashHook(app: FastifyInstance): void {
  app.addHook('preParsing', async (request, _reply, payload) => {
    request.rawBodyPreParsed = true;

    if (isUnsignedMultipartAllowed(request)) {
      request.isMultipartRequest = true;
      request.rawBodySha256 = UNSIGNED_PAYLOAD_MARKER;
      return payload;
    }

    // Nothing will read the payload for these methods. Piping it anyway would make
    // "was the hash finished before preHandler?" a race for requests carrying a body.
    if (BODYLESS_METHODS.has(request.method)) {
      return payload;
    }

    const hash = crypto.createHash('sha256');
    const transform: Transform & { receivedEncodedLength: number } = Object.assign(
      new Transform({
        transform(chunk: Buffer, _encoding, cb) {
          hash.update(chunk);
          transform.receivedEncodedLength += chunk.length;
          cb(null, chunk);
        },
        flush(cb) {
          request.rawBodySha256 = hash.digest('hex');
          cb();
        },
      }),
      { receivedEncodedLength: 0 },
    );

    payload.once('error', (err: Error) => transform.destroy(err));
    payload.once('close', () => {
      if (!payload.readableEnded && !transform.destroyed) {
        transform.destroy(new Error('Request body stream closed before it was fully received'));
      }
    });
    payload.pipe(transform);

    return transform;
  });
}

function singleHeader(request: FastifyRequest, name: string): string | null {
  // Node lowercases incoming header names. headersDistinct (when available) exposes
  // duplicates that `headers` would otherwise have joined with ", ".
  const distinct = request.raw.headersDistinct?.[name];
  if (distinct !== undefined && distinct.length !== 1) return null;
  const value = request.headers[name];
  return typeof value === 'string' && value.length > 0 ? value : null;
}

export function createDeviceAuthPreHandler(deps: {
  db: ArielDatabase;
  nonceStore: NonceStore;
  config: AppConfig;
  allowPending?: boolean;
  nowProvider?: () => number;
}) {
  const { db, nonceStore, config, allowPending = false } = deps;
  const now = deps.nowProvider ?? Date.now;

  return async function deviceAuthPreHandler(
    request: FastifyRequest,
    _reply: FastifyReply,
  ): Promise<void> {
    const deviceId = singleHeader(request, 'x-device-id');
    const timestamp = singleHeader(request, 'x-timestamp');
    const nonce = singleHeader(request, 'x-nonce');
    const signature = singleHeader(request, 'x-signature');

    if (!deviceId || !timestamp || !nonce || !signature || !/^[\x21-\x7e]{8,128}$/.test(nonce)) {
      throw new UnauthorizedError(
        'MISSING_AUTH_HEADERS',
        'Missing or malformed device authentication headers',
      );
    }

    const nowMs = now();
    const ts = Number(timestamp);
    if (
      !/^\d+$/.test(timestamp) ||
      !Number.isSafeInteger(ts) ||
      Math.abs(Math.floor(nowMs / 1000) - ts) > config.authTimestampWindowSec
    ) {
      throw new UnauthorizedError(
        'TIMESTAMP_EXPIRED',
        'Request timestamp is invalid or outside the allowed window',
      );
    }

    const device = db.getDeviceById(deviceId);
    if (!device) {
      throw new UnauthorizedError('AUTHENTICATION_FAILED', 'Invalid device credentials or signature');
    }

    let bodySha256: string;
    if (isUnsignedMultipartAllowed(request)) {
      bodySha256 = UNSIGNED_PAYLOAD_MARKER;
    } else if (request.rawBodyPreParsed && request.rawBodySha256) {
      bodySha256 = request.rawBodySha256;
    } else {
      const contentLength = request.headers['content-length'];
      const hasBody =
        request.headers['transfer-encoding'] !== undefined ||
        (contentLength !== undefined && contentLength !== '0');
      if (hasBody) {
        throw new UnauthorizedError('UNHASHED_BODY', 'Request body could not be verified');
      }
      bodySha256 = EMPTY_BODY_SHA256;
    }

    const canonical = buildCanonicalSigningString({
      method: request.method,
      url: request.url,
      timestamp,
      nonce,
      bodySha256,
    });

    // Verify cryptographic signature BEFORE checking device status so unauthenticated
    // callers cannot probe whether a device ID exists or its approval/revocation status.
    if (!verifyEcdsaSignature(device.publicKeyPem, canonical, signature)) {
      throw new UnauthorizedError('AUTHENTICATION_FAILED', 'Invalid device credentials or signature');
    }

    if (device.status === 'REVOKED') {
      throw new ForbiddenError('DEVICE_REVOKED', 'Device has been revoked');
    }
    if (device.status === 'PENDING' && !allowPending) {
      throw new ForbiddenError('DEVICE_PENDING', 'Device is awaiting approval');
    }

    // Consume nonce only after signature and status checks pass.
    const nonceResult = nonceStore.consume(device.id, nonce);
    if (nonceResult === 'reused') {
      throw new UnauthorizedError('NONCE_REUSED', 'Nonce has already been used');
    }
    if (nonceResult === 'capacity_exceeded') {
      throw new AppError(
        503,
        'AUTH_CAPACITY_EXCEEDED',
        'Replay protection capacity temporarily exceeded',
      );
    }

    if (device.status === 'APPROVED') {
      db.touchDeviceLastUsed(device.id, nowMs);
    }

    request.authenticatedDevice = device;
  };
}
