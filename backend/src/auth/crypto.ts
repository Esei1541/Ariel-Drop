import crypto from 'node:crypto';
import { BadRequestError } from '../errors.js';

export const EMPTY_BODY_SHA256 = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';
export const UNSIGNED_PAYLOAD_MARKER = 'UNSIGNED-PAYLOAD';

const BASE64_PATTERN = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;
const PEM_PATTERN =
  /^-----BEGIN PUBLIC KEY-----\s+([A-Za-z0-9+/=\s]+?)\s*-----END PUBLIC KEY-----$/;

function isValidBase64(value: string): boolean {
  return value.length > 0 && BASE64_PATTERN.test(value);
}

function invalidPublicKey(message: string): BadRequestError {
  return new BadRequestError('INVALID_PUBLIC_KEY', message);
}

export function parseAndValidateEcdsaP256PublicKey(rawPublicKey: string): {
  publicKeyPem: string;
  fingerprint: string;
} {
  const trimmed = rawPublicKey.trim();

  let base64Body = trimmed;
  if (trimmed.startsWith('-----')) {
    const match = PEM_PATTERN.exec(trimmed);
    if (!match?.[1]) {
      throw invalidPublicKey('Public key PEM must contain a single PUBLIC KEY block');
    }
    base64Body = match[1];
  }
  base64Body = base64Body.replace(/\s+/g, '');

  if (!isValidBase64(base64Body)) {
    throw invalidPublicKey('Public key is not valid Base64');
  }

  let keyObject: crypto.KeyObject;
  try {
    keyObject = crypto.createPublicKey({
      key: Buffer.from(base64Body, 'base64'),
      format: 'der',
      type: 'spki',
    });
  } catch {
    throw invalidPublicKey('Public key is not a valid SPKI public key');
  }

  if (
    keyObject.asymmetricKeyType !== 'ec' ||
    keyObject.asymmetricKeyDetails?.namedCurve !== 'prime256v1'
  ) {
    throw invalidPublicKey('Public key must be an ECDSA P-256 (prime256v1) key');
  }

  // A JWK round trip normalizes the point to its uncompressed form, so the same
  // key submitted with a compressed point cannot produce a second fingerprint.
  const canonicalKey = crypto.createPublicKey({
    key: keyObject.export({ format: 'jwk' }),
    format: 'jwk',
  });
  const publicKeyPem = canonicalKey.export({ type: 'spki', format: 'pem' }).toString();
  const der = canonicalKey.export({ type: 'spki', format: 'der' });

  return { publicKeyPem, fingerprint: sha256Hex(der) };
}

export function buildCanonicalSigningString(input: {
  method: string;
  url: string;
  timestamp: string;
  nonce: string;
  bodySha256: string;
}): string {
  return `${input.method.toUpperCase()}\n${input.url}\n${input.timestamp}\n${input.nonce}\n${input.bodySha256}`;
}

export function verifyEcdsaSignature(
  publicKeyPem: string,
  canonicalString: string,
  signatureBase64: string,
): boolean {
  if (!isValidBase64(signatureBase64)) return false;
  try {
    return crypto.verify(
      'sha256',
      Buffer.from(canonicalString, 'utf8'),
      { key: publicKeyPem, dsaEncoding: 'der' },
      Buffer.from(signatureBase64, 'base64'),
    );
  } catch {
    return false;
  }
}

export function sha256Hex(data: Buffer | string): string {
  return crypto.createHash('sha256').update(data).digest('hex');
}
