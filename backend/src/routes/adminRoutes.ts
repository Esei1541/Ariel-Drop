import type { FastifyInstance } from 'fastify';
import type { ArielDatabase } from '../db/database.js';
import { ForbiddenError, NotFoundError } from '../errors.js';
import type { DirectEventHub } from '../push/directEventHub.js';
import type { DirectTransferStorageService } from '../storage/directTransferStorage.js';
import type { StorageService } from '../storage/storageService.js';
import { toPublicDeviceDto } from '../types.js';

type IdParams = { Params: { id: string } };

const ADMIN_HEADER = 'x-ariel-admin';
const STATE_CHANGING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

/** Unauthenticated: mount only on the internal (private network) listener. */
export async function registerAdminRoutes(
  app: FastifyInstance,
  deps: {
    db: ArielDatabase;
    storage: StorageService;
    directStorage?: DirectTransferStorageService;
    eventHub?: DirectEventHub;
  },
): Promise<void> {
  const { db, storage, directStorage, eventHub } = deps;

  // Browsers cannot attach a custom header cross-origin without a CORS preflight.
  app.addHook('onRequest', async (request) => {
    if (!STATE_CHANGING_METHODS.has(request.method.toUpperCase())) return;
    const isDuplicate = (request.raw.headersDistinct?.[ADMIN_HEADER]?.length ?? 0) > 1;
    // A repeated header surfaced as an array or a joined string also fails the exact match.
    if (isDuplicate || request.headers[ADMIN_HEADER] !== '1') {
      throw new ForbiddenError('ADMIN_HEADER_REQUIRED', 'Missing or invalid X-Ariel-Admin header');
    }
  });

  app.get('/api/v1/admin/devices', async () => ({
    items: db.listDevices().map(toPublicDeviceDto),
  }));

  app.post<IdParams>('/api/v1/admin/devices/:id/approve', async (request) => {
    const device = db.approveDevice(request.params.id, Date.now());
    if (!device) throw new NotFoundError('DEVICE_NOT_FOUND', 'Device not found');
    return { device: toPublicDeviceDto(device) };
  });

  app.post<IdParams>('/api/v1/admin/devices/:id/revoke', async (request) => {
    const device = directStorage
      ? await directStorage.revokeDeviceAndCleanup(request.params.id)
      : db.revokeDevice(request.params.id, Date.now());
    if (!device) throw new NotFoundError('DEVICE_NOT_FOUND', 'Device not found');
    eventHub?.closeDevice(device.id);
    return { device: toPublicDeviceDto(device) };
  });

  app.delete<IdParams>('/api/v1/admin/devices/:id', async (request) => {
    const { id } = request.params;
    const deleted = directStorage
      ? await directStorage.deleteDeviceAndCleanup(id)
      : db.deleteDevice(id);
    if (!deleted) throw new NotFoundError('DEVICE_NOT_FOUND', 'Device not found');
    await storage.forgetDevice(id);
    eventHub?.closeDevice(id);
    return { deleted: true, id };
  });
}
