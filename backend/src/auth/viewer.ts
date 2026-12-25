import type { FastifyRequest } from 'fastify';
import { deviceViewerId } from '../db/bundleDatabase.js';

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/**
 * Who looks at the shared bundles: an approved device, or a browser that names itself with a
 * random id. Null for anyone else, for whom nothing counts as seen or unseen.
 */
export function viewerIdOf(request: FastifyRequest): string | null {
  if (request.authenticatedDevice) return deviceViewerId(request.authenticatedDevice.id);
  const browser = request.headers['x-ariel-viewer'];
  return typeof browser === 'string' && UUID.test(browser) ? `web:${browser.toLowerCase()}` : null;
}
