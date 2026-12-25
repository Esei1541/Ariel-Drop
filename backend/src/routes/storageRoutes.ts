import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { viewerIdOf } from '../auth/viewer.js';
import type { StorageService } from '../storage/storageService.js';

const createBodySchema = z.object({ name: z.string(), maxBytes: z.number() }).strict();

const updateBodySchema = z
  .object({
    name: z.string().optional(),
    maxBytes: z.number().optional(),
    confirmEviction: z.boolean().optional(),
  })
  .strict();

const evictionQuerySchema = z.object({
  addBytes: z.coerce.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
  bundleId: z.string().min(1).optional(),
});

type IdParams = { Params: { id: string } };

export async function registerStorageRoutes(
  app: FastifyInstance,
  deps: { storage: StorageService },
): Promise<void> {
  const { storage } = deps;

  app.get('/api/v1/storages', async (request) => storage.listStorages(viewerIdOf(request)));

  app.post('/api/v1/storages', async (request, reply) => {
    const created = await storage.createStorage(
      createBodySchema.parse(request.body),
      viewerIdOf(request),
    );
    return reply.code(201).send({ storage: created });
  });

  app.patch<IdParams>('/api/v1/storages/:id', async (request) =>
    storage.updateStorage(
      request.params.id,
      updateBodySchema.parse(request.body),
      viewerIdOf(request),
    ),
  );

  app.delete<IdParams>('/api/v1/storages/:id', async (request) => {
    await storage.deleteStorage(request.params.id);
    return { deleted: true, id: request.params.id };
  });

  app.get<IdParams>('/api/v1/storages/:id/evictions', async (request) => {
    const { addBytes, bundleId } = evictionQuerySchema.parse(request.query);
    return storage.previewEviction(request.params.id, addBytes, bundleId);
  });

  app.post<IdParams>('/api/v1/storages/:id/seen', async (request) => {
    await storage.markStorageSeen(request.params.id, viewerIdOf(request));
    return { id: request.params.id, unseenCount: 0 };
  });
}
