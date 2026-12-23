import { randomUUID } from 'node:crypto';
import rateLimit from '@fastify/rate-limit';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { parseAndValidateEcdsaP256PublicKey } from '../auth/crypto.js';
import { createDeviceAuthPreHandler } from '../auth/deviceAuth.js';
import type { NonceStore } from '../auth/nonceStore.js';
import type { AppConfig } from '../config.js';
import type { ArielDatabase } from '../db/database.js';
import { ForbiddenError } from '../errors.js';
import { toPublicDeviceDto, toRegisteredDeviceMinimalDto } from '../types.js';

export interface DeviceRoutesDeps {
  db: ArielDatabase;
  nonceStore: NonceStore;
  deviceMeNonceStore: NonceStore;
  config: AppConfig;
  nowProvider?: () => number;
}

const registerBodySchema = z.object({
  name: z.string().trim().min(1).max(100),
  model: z.string().trim().max(100).optional().nullable(),
  publicKey: z.string().trim().min(1).max(4096),
});

const updateDeviceMeBodySchema = z
  .object({
    name: z.string().trim().min(1).max(100).optional(),
    directReceiveEnabled: z.boolean().optional(),
    fcmToken: z.string().trim().min(1).max(4096).nullable().optional(),
  })
  .refine(
    (data) =>
      data.name !== undefined ||
      data.directReceiveEnabled !== undefined ||
      data.fcmToken !== undefined,
    { message: 'At least one field (name, directReceiveEnabled, fcmToken) must be provided' },
  );

export async function registerDeviceRoutes(
  app: FastifyInstance,
  deps: DeviceRoutesDeps,
): Promise<void> {
  const { db, nonceStore, deviceMeNonceStore, config, nowProvider } = deps;

  await app.register(async (scope) => {
    await scope.register(rateLimit, { global: false });

    scope.post(
      '/api/v1/devices/register',
      {
        config: {
          rateLimit: {
            max: config.registerRateLimitMax,
            timeWindow: config.registerRateLimitWindowMs,
          },
        },
      },
      async (request, reply) => {
        const body = registerBodySchema.parse(request.body);
        const { publicKeyPem, fingerprint } = parseAndValidateEcdsaP256PublicKey(body.publicKey);
        const { device, alreadyRegistered } = db.registerDevice({
          id: randomUUID(),
          name: body.name,
          model: body.model ?? null,
          publicKeyPem,
          fingerprint,
          createdAt: Date.now(),
          maxPendingDevices: config.maxPendingDevices,
        });
        return reply.code(alreadyRegistered ? 200 : 201).send({
          device: alreadyRegistered
            ? toRegisteredDeviceMinimalDto(device)
            : toPublicDeviceDto(device),
          alreadyRegistered,
        });
      },
    );

    scope.get(
      '/api/v1/devices/me',
      {
        config: {
          rateLimit: {
            max: config.deviceMeRateLimitMax,
            timeWindow: config.deviceMeRateLimitWindowMs,
          },
        },
        preHandler: createDeviceAuthPreHandler({
          db,
          nonceStore: deviceMeNonceStore,
          config,
          allowPending: true,
          nowProvider,
        }),
      },
      async (request) => ({ device: toPublicDeviceDto(request.authenticatedDevice!) }),
    );

    scope.patch(
      '/api/v1/devices/me',
      {
        config: {
          rateLimit: {
            max: config.deviceMeRateLimitMax,
            timeWindow: config.deviceMeRateLimitWindowMs,
          },
        },
        preHandler: createDeviceAuthPreHandler({
          db,
          nonceStore,
          config,
          allowPending: false,
          nowProvider,
        }),
      },
      async (request) => {
        const body = updateDeviceMeBodySchema.parse(request.body);
        const nowMs = nowProvider ? nowProvider() : Date.now();
        const updated = db.updateDeviceProfile(request.authenticatedDevice!.id, body, nowMs);
        if (!updated) {
          throw new ForbiddenError('DEVICE_REVOKED', 'Device is no longer approved');
        }
        return { device: toPublicDeviceDto(updated) };
      },
    );
  });
}
