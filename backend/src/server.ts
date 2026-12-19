import fs from 'node:fs';
import path from 'node:path';
import multipart from '@fastify/multipart';
import fastifyStatic from '@fastify/static';
import Fastify, { type FastifyError, type FastifyInstance } from 'fastify';
import { ZodError } from 'zod';
import { createDeviceAuthPreHandler, registerRawBodyHashHook } from './auth/deviceAuth.js';
import { NonceStore } from './auth/nonceStore.js';
import type { AppConfig } from './config.js';
import { ArielDatabase } from './db/database.js';
import { AppError } from './errors.js';
import { DirectEventHub } from './push/directEventHub.js';
import { FcmHttpV1Sender, type FcmSender } from './push/fcmSender.js';
import { registerAdminRoutes } from './routes/adminRoutes.js';
import { registerDeviceRoutes } from './routes/deviceRoutes.js';
import { registerDirectTransferRoutes } from './routes/directTransferRoutes.js';
import { registerSharedRoutes } from './routes/sharedRoutes.js';
import { DirectTransferStorageService } from './storage/directTransferStorage.js';
import { StorageService } from './storage/storageService.js';

export interface ArielDropServer {
  config: AppConfig;
  db: ArielDatabase;
  storage: StorageService;
  directStorage: DirectTransferStorageService;
  fcmSender: FcmSender;
  eventHub: DirectEventHub;
  nonceStore: NonceStore;
  deviceMeNonceStore: NonceStore;
  internalApp: FastifyInstance;
  externalApp: FastifyInstance;
  start(): Promise<{ internalAddress: string; externalAddress: string }>;
  stop(): Promise<void>;
}

const NOT_FOUND_BODY = { error: { code: 'NOT_FOUND', message: 'Not Found' } };

function installErrorHandler(app: FastifyInstance): void {
  app.setErrorHandler((error: FastifyError | AppError | ZodError, request, reply) => {
    if (error instanceof AppError) {
      return reply.code(error.statusCode).send({
        error: { code: error.code, message: error.message, details: error.details },
      });
    }

    if (error instanceof ZodError) {
      return reply.code(400).send({
        error: {
          code: 'VALIDATION_ERROR',
          message: 'Request validation failed',
          details: { issues: error.issues },
        },
      });
    }

    // Fastify, @fastify/multipart and @fastify/rate-limit errors carry their own status.
    const statusCode = error.statusCode;
    if (typeof statusCode === 'number' && statusCode >= 400 && statusCode < 500) {
      return reply.code(statusCode).send({
        error: {
          code: error.code ?? (statusCode === 429 ? 'RATE_LIMIT_EXCEEDED' : 'REQUEST_ERROR'),
          message: error.message,
        },
      });
    }

    request.log.error({ err: error }, 'unhandled request error');
    return reply.code(500).send({
      error: { code: 'INTERNAL_SERVER_ERROR', message: 'Internal Server Error' },
    });
  });
}

function multipartOptions(config: AppConfig) {
  return {
    defParamCharset: 'utf8',
    limits: {
      fileSize: Math.max(config.maxStorageBytes, config.directTransferMaxStorageBytes),
      files: Infinity,
      // @fastify/multipart defaults this to 1000, which would cap the file count.
      parts: Infinity,
      fields: 100,
      fieldSize: 64 * 1024,
    },
  };
}

function resolveFastifyTrustProxy(
  trustProxy: AppConfig['trustProxy'],
): boolean | string | string[] | ((address: string, hop: number) => boolean) {
  if (typeof trustProxy === 'number') {
    return (_address: string, hop: number) => hop < trustProxy;
  }
  return trustProxy;
}

function isDirectory(dir: string): boolean {
  try {
    return fs.statSync(dir).isDirectory();
  } catch {
    return false;
  }
}

export async function createArielDropServer(
  config: AppConfig,
  options?: { nowProvider?: () => number; fcmSender?: FcmSender },
): Promise<ArielDropServer> {
  const nowProvider = options?.nowProvider;
  const db = new ArielDatabase(config.sqlitePath);
  const apps: FastifyInstance[] = [];
  let cleanupTimer: NodeJS.Timeout | null = null;
  const eventHub = new DirectEventHub();

  try {
    const storage = new StorageService(config, db);
    const directStorage = new DirectTransferStorageService(config, db, { nowProvider });
    const fcmSender =
      options?.fcmSender ??
      new FcmHttpV1Sender({
        serviceAccountPath: config.fcmServiceAccountPath,
        nowProvider,
      });
    const nonceStore = new NonceStore({ ttlSec: config.authNonceTtlSec, nowProvider });
    // Separate replay store for /api/v1/devices/me so unapproved PENDING devices
    // cannot contend for capacity with APPROVED devices on shared endpoints.
    const deviceMeNonceStore = new NonceStore({ ttlSec: config.authNonceTtlSec, nowProvider });

    await storage.ensureDirectories();
    await storage.cleanupOrphansOnStartup();
    await directStorage.ensureDirectories();
    await directStorage.cleanupOrphansOnStartup();

    if (config.directTransferCleanupIntervalMs > 0) {
      cleanupTimer = setInterval(() => {
        void directStorage.purgeExpired().catch(() => {});
      }, config.directTransferCleanupIntervalMs);
      cleanupTimer.unref();
    }

    const trustProxy = resolveFastifyTrustProxy(config.trustProxy);

    const internalApp = Fastify({
      logger: { level: config.logLevel },
      trustProxy,
    });
    apps.push(internalApp);
    installErrorHandler(internalApp);
    await internalApp.register(multipart, multipartOptions(config));
    internalApp.get('/healthz', async () => ({ ok: true, listener: 'internal' }));
    await internalApp.register(async (scope) => {
      await registerSharedRoutes(scope, { db, storage, config });
      await registerDirectTransferRoutes(scope, {
        db,
        directStorage,
        fcmSender,
        eventHub,
        config,
        nowProvider,
      });
    });
    await internalApp.register(async (scope) => {
      await registerAdminRoutes(scope, { db, directStorage, eventHub });
    });

    const { webDistDir } = config;
    if (webDistDir && isDirectory(webDistDir)) {
      await internalApp.register(fastifyStatic, {
        root: webDistDir,
        prefix: '/',
        wildcard: false,
      });
      internalApp.setNotFoundHandler((request, reply) => {
        const pathname = request.url.split('?', 1)[0] ?? '';
        const isStaticAssetRequest =
          pathname.startsWith('/assets/') ||
          /\.(?:js|mjs|css|png|jpg|jpeg|webp|svg|ico|json|map|txt|woff2?)$/i.test(pathname);
        if (
          request.method === 'GET' &&
          pathname !== '/api' &&
          !pathname.startsWith('/api/') &&
          pathname !== '/healthz' &&
          !isStaticAssetRequest &&
          fs.existsSync(path.join(webDistDir, 'index.html'))
        ) {
          return reply.sendFile('index.html');
        }
        return reply.code(404).send(NOT_FOUND_BODY);
      });
    } else {
      internalApp.setNotFoundHandler((_request, reply) => reply.code(404).send(NOT_FOUND_BODY));
    }

    const externalApp = Fastify({
      logger: { level: config.logLevel },
      trustProxy,
    });
    apps.push(externalApp);
    installErrorHandler(externalApp);
    await externalApp.register(multipart, multipartOptions(config));
    registerRawBodyHashHook(externalApp);
    externalApp.setNotFoundHandler((_request, reply) => reply.code(404).send(NOT_FOUND_BODY));
    externalApp.get('/healthz', async () => ({ ok: true, listener: 'external' }));
    await externalApp.register(async (scope) => {
      await registerDeviceRoutes(scope, { db, nonceStore, deviceMeNonceStore, config, nowProvider });
    });
    await externalApp.register(async (protectedApp) => {
      protectedApp.addHook(
        'preHandler',
        createDeviceAuthPreHandler({ db, nonceStore, config, allowPending: false, nowProvider }),
      );
      await registerSharedRoutes(protectedApp, { db, storage, config });
      await registerDirectTransferRoutes(protectedApp, {
        db,
        directStorage,
        fcmSender,
        eventHub,
        config,
        nowProvider,
      });
    });

    let stopping: Promise<void> | null = null;

    const stop = (): Promise<void> => {
      stopping ??= (async () => {
        try {
          if (cleanupTimer !== null) {
            clearInterval(cleanupTimer);
            cleanupTimer = null;
          }
          eventHub.closeAll();
          await Promise.all([internalApp.close(), externalApp.close()]);
        } finally {
          db.close();
        }
      })();
      return stopping;
    };

    const start = async () => {
      try {
        const internalAddress = await internalApp.listen({
          host: config.internalHost,
          port: config.internalPort,
        });
        const externalAddress = await externalApp.listen({
          host: config.externalHost,
          port: config.externalPort,
        });
        return { internalAddress, externalAddress };
      } catch (err) {
        await stop();
        throw err;
      }
    };

    return {
      config,
      db,
      storage,
      directStorage,
      fcmSender,
      eventHub,
      nonceStore,
      deviceMeNonceStore,
      internalApp,
      externalApp,
      start,
      stop,
    };
  } catch (err) {
    if (cleanupTimer !== null) clearInterval(cleanupTimer);
    eventHub.closeAll();
    await Promise.allSettled(apps.map((app) => app.close()));
    db.close();
    throw err;
  }
}
