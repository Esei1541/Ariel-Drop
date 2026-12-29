import { AppError } from '../errors.js';

/** Messages never carry cookies, request headers or the output of a tool. */
const DEFINITIONS = {
  SNS_UNSUPPORTED_URL: [400, 'This URL is not a post of a supported service'],
  SNS_URL_BLOCKED: [400, 'The URL leads to an address that is not allowed'],
  INVALID_SNS_SESSION: [400, 'The login session values are missing or malformed'],
  SNS_AUTH_REQUIRED: [401, 'A login session is needed to read this post'],
  SNS_AUTH_EXPIRED: [401, 'The stored login session is no longer valid'],
  SNS_POST_RESTRICTED: [403, 'The post is private or restricted'],
  SNS_JOB_NOT_FOUND: [404, 'The extracted media does not exist or has expired'],
  SNS_POST_NOT_FOUND: [404, 'The post does not exist'],
  SNS_MEDIA_TOO_LARGE: [413, 'The media of the post exceeds the staging size limit'],
  SNS_STAGING_FULL: [413, 'Other extracted media take up the staging space'],
  SNS_NO_MEDIA: [422, 'The post has no image or video'],
  SNS_EXTRACT_CANCELLED: [499, 'The extraction was cancelled'],
  SNS_EXTRACTION_FAILED: [502, 'The media could not be extracted'],
  SNS_IP_BLOCKED: [502, 'The service refuses requests from this server'],
  SNS_UPSTREAM_ERROR: [502, 'The service did not answer as expected'],
  SNS_EXTRACTOR_UNAVAILABLE: [503, 'A program that this extraction needs is not installed'],
  SNS_RATE_LIMITED: [503, 'The service limits requests at the moment'],
  SNS_EXTRACT_TIMEOUT: [504, 'The extraction took too long'],
} as const satisfies Record<string, readonly [number, string]>;

export type SnsErrorCode = keyof typeof DEFINITIONS;

export function snsError(code: SnsErrorCode, details?: Record<string, unknown>): AppError {
  const [statusCode, message] = DEFINITIONS[code];
  return new AppError(statusCode, code, message, details);
}

export function isSnsError(error: unknown, ...codes: SnsErrorCode[]): error is AppError {
  return error instanceof AppError && (codes as string[]).includes(error.code);
}
