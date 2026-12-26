import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { ShareAddressService } from '../share/shareAddress.js';
import type { ShareService } from '../share/shareService.js';

const expiresInSec = z.number().int().min(3600).max(30 * 24 * 3600);
const maxDownloads = z.number().int().min(1).max(99).nullable();
const password = z.string().min(1).max(32).nullable();

const createBodySchema = z.object({ expiresInSec, maxDownloads, password }).strict();

const updateBodySchema = z
  .object({ expiresInSec, maxDownloads, password, resetDownloads: z.boolean() })
  .partial()
  .strict();

const addressBodySchema = z.discriminatedUnion('mode', [
  z.object({ mode: z.literal('default'), forgetCustom: z.boolean().optional() }).strict(),
  z.object({ mode: z.literal('custom'), url: z.string(), checkId: z.string().optional() }).strict(),
]);

const checkBodySchema = z.object({ url: z.string() }).strict();

type IdParams = { Params: { id: string } };

/** For the owner: making, changing and closing share links, and the address they start with. */
export async function registerShareRoutes(
  app: FastifyInstance,
  deps: { shares: ShareService; addresses: ShareAddressService; nowProvider?: () => number },
): Promise<void> {
  const { shares, addresses, nowProvider = Date.now } = deps;

  app.get('/api/v1/shares', async () => ({ items: shares.list(), now: nowProvider() }));

  app.post<IdParams>('/api/v1/bundles/:id/shares', async (request, reply) => {
    const share = await shares.create(request.params.id, createBodySchema.parse(request.body));
    return reply.code(201).send({ share });
  });

  app.patch<IdParams>('/api/v1/shares/:id', async (request) => ({
    share: await shares.update(request.params.id, updateBodySchema.parse(request.body)),
  }));

  app.delete<IdParams>('/api/v1/shares/:id', async (request) => {
    shares.revoke(request.params.id);
    return { deleted: true, id: request.params.id };
  });

  app.get('/api/v1/share-address', async () => addresses.toDto());

  app.patch('/api/v1/share-address', async (request) => {
    const body = addressBodySchema.parse(request.body);
    if (body.mode === 'default') addresses.useDefault(body.forgetCustom === true);
    else addresses.useCustom(body.url, body.checkId);
    return addresses.toDto();
  });

  app.post('/api/v1/share-address/check', async (request) =>
    addresses.check(checkBodySchema.parse(request.body).url),
  );
}
