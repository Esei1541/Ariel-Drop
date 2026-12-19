import type { FastifyInstance } from 'fastify';
import type { ArielDatabase } from '../db/database.js';
import { NotFoundError } from '../errors.js';
import type { DirectEventHub } from '../push/directEventHub.js';
import type { DirectTransferStorageService } from '../storage/directTransferStorage.js';
import { toPublicDeviceDto } from '../types.js';

type IdParams = { Params: { id: string } };

/** Unauthenticated: mount only on the internal (private network) listener. */
export async function registerAdminRoutes(
  app: FastifyInstance,
  deps: {
    db: ArielDatabase;
    directStorage?: DirectTransferStorageService;
    eventHub?: DirectEventHub;
  },
): Promise<void> {
  const { db, directStorage, eventHub } = deps;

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
    eventHub?.closeDevice(id);
    return { deleted: true, id };
  });
}
