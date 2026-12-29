import fs from 'node:fs';
import path from 'node:path';
import multipart from '@fastify/multipart';
import fastifyStatic from '@fastify/static';
import Fastify, { type FastifyError, type FastifyInstance, type FastifyRequest } from 'fastify';
import { ZodError } from 'zod';
import { AuthFailureRateLimiter } from './auth/authFailureRateLimiter.js';
import { createDeviceAuthPreHandler, registerRawBodyHashHook } from './auth/deviceAuth.js';
import { NonceStore } from './auth/nonceStore.js';
import type { AppConfig } from './config.js';
import { ArielDatabase } from './db/database.js';
import { acquireInstanceLock } from './db/instanceLock.js';
import { AppError, ForbiddenError, UnauthorizedError } from './errors.js';
import { DirectEventHub } from './push/directEventHub.js';
import { FcmHttpV1Sender, type FcmSender } from './push/fcmSender.js';
import { registerAdminRoutes } from './routes/adminRoutes.js';
import { registerDeviceRoutes } from './routes/deviceRoutes.js';
import { registerDirectTransferRoutes } from './routes/directTransferRoutes.js';
import { createShareUrlRewriter, registerPublicShareRoutes } from './routes/publicShareRoutes.js';
import { registerSharedRoutes } from './routes/sharedRoutes.js';
import { registerShareRoutes } from './routes/shareRoutes.js';
import { registerSnsRoutes } from './routes/snsRoutes.js';
import { registerStorageRoutes } from './routes/storageRoutes.js';
import type { ReachabilityProbe } from './share/reachability.js';
import { ShareAddressService } from './share/shareAddress.js';
import { ShareService } from './share/shareService.js';
import { SnsSessionStore } from './sns/sessionStore.js';
import { type SnsServiceOptions, SnsStagingService } from './sns/stagingService.js';
import { DirectTransferStorageService } from './storage/directTransferStorage.js';
import type { DiskUsageProvider } from './storage/diskUsage.js';
import { StorageRegistry } from './storage/storageRegistry.js';
import { StorageService } from './storage/storageService.js';
import { DocumentService, type DocumentServiceOptions } from './storage/documentService.js';
import { VideoService, type VideoServiceOptions } from './storage/videoService.js';

export interface ArielDropServer {
  config: AppConfig;
  db: ArielDatabase;
  storages: StorageRegistry;
  storage: StorageService;
  directStorage: DirectTransferStorageService;
  video: VideoService;
  documents: DocumentService;
  sns: SnsStagingService;
  shares: ShareService;
  shareAddresses: ShareAddressService;
  fcmSender: FcmSender;
  eventHub: DirectEventHub;
  nonceStore: NonceStore;
  deviceMeNonceStore: NonceStore;
  authFailureRateLimiter: AuthFailureRateLimiter;
  internalApp: FastifyInstance;
  externalApp: FastifyInstance;
  start(): Promise<{ internalAddress: string; externalAddress: string }>;
  stop(): Promise<void>;
}

const NOT_FOUND_BODY = { error: { code: 'NOT_FOUND', message: 'Not Found' } };

const STATE_CHANGING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

function rejectOrigin(): never {
  throw new ForbiddenError('ORIGIN_NOT_ALLOWED', 'Cross-origin request is not allowed');
}

/** Returns undefined when the header is absent and rejects duplicated headers. */
function readOriginHeader(request: FastifyRequest, name: string): string | undefined {
  const distinct = request.raw.headersDistinct?.[name];
  const value = request.headers[name];
  if (value === undefined && distinct === undefined) return undefined;
  if ((distinct !== undefined && distinct.length > 1) || typeof value !== 'string') {
    return rejectOrigin();
  }
  return value.trim();
}

function parseUrl(value: string): URL {
  try {
    return new URL(value);
  } catch {
    return rejectOrigin();
  }
}

function assertSameOriginRequest(request: FastifyRequest): void {
  const fetchSite = readOriginHeader(request, 'sec-fetch-site')?.toLowerCase();
  if (fetchSite !== undefined && fetchSite !== 'same-origin' && fetchSite !== 'none') {
    rejectOrigin();
  }

  const origin = readOriginHeader(request, 'origin');
  if (origin === undefined) return;
  if (origin === '' || origin.toLowerCase() === 'null') rejectOrigin();

  const originUrl = parseUrl(origin);
  if (originUrl.protocol !== 'http:' && originUrl.protocol !== 'https:') rejectOrigin();
  if (
    originUrl.username !== '' ||
    originUrl.password !== '' ||
    originUrl.pathname !== '/' ||
    originUrl.search !== '' ||
    originUrl.hash !== '' ||
    /[/?#\\]/.test(origin.slice(originUrl.protocol.length + 2))
  ) {
    rejectOrigin();
  }
  if (request.protocol.toLowerCase() === 'https' && originUrl.protocol !== 'https:') rejectOrigin();

  const requestHost = request.host;
  if (requestHost === '' || /[\s@/?#\\]/.test(requestHost)) rejectOrigin();
  // Parsing with the origin's scheme drops default ports on both sides.
  const requestUrl = parseUrl(`${originUrl.protocol}//${requestHost}`);
  if (requestUrl.host.toLowerCase() !== originUrl.host.toLowerCase()) rejectOrigin();
}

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

const MULTIPART_OPTIONS = {
  defParamCharset: 'utf8',
  limits: {
    // The staging sessions stop a file at the capacity of its storage.
    fileSize: Infinity,
    files: Infinity,
    // @fastify/multipart defaults this to 1000, which would cap the file count.
    parts: Infinity,
    fields: 100,
    fieldSize: 1024 * 1024,
  },
};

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
  options?: {
    nowProvider?: () => number;
    fcmSender?: FcmSender;
    video?: VideoServiceOptions;
    documents?: DocumentServiceOptions;
    sns?: SnsServiceOptions;
    readDisk?: DiskUsageProvider;
    shareProbe?: ReachabilityProbe;
  },
): Promise<ArielDropServer> {
  const nowProvider = options?.nowProvider;
  const lock = acquireInstanceLock(config.dataDir);
  let db: ArielDatabase;
  let storages: StorageRegistry;
  try {
    db = new ArielDatabase(config.sqlitePath);
    try {
      storages = new StorageRegistry(config, db);
    } catch (err) {
      db.close();
      throw err;
    }
  } catch (err) {
    lock.release();
    throw err;
  }
  const closeDatabases = () => {
    storages.close();
    db.close();
    lock.release();
  };
  const apps: FastifyInstance[] = [];
  let cleanupTimer: NodeJS.Timeout | null = null;
  const eventHub = new DirectEventHub();
  const video = new VideoService(config, options?.video);
  const documents = new DocumentService(config, options?.documents);
  const snsSessions = new SnsSessionStore(config.dataDir, { nowProvider });
  const sns = new SnsStagingService(config, snsSessions, video, { ...options?.sns, nowProvider });

  try {
    const shareAddresses = new ShareAddressService(config, db, {
      nowProvider,
      probe: options?.shareProbe,
    });
    const shares = new ShareService(db, storages, shareAddresses, { nowProvider });
    const storage = new StorageService(
      config,
      db,
      storages,
      video,
      documents,
      options?.readDisk,
      (bundleId) => shares.forgetBundle(bundleId),
    );
    const directStorage = new DirectTransferStorageService(config, db, { nowProvider, video, documents });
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
    const authFailureRateLimiter = new AuthFailureRateLimiter({
      maxFailures: config.authFailureRateLimitMax,
      windowMs: config.authFailureRateLimitWindowMs,
      nowProvider,
    });

    await storage.ensureDirectories();
    await storage.cleanupOrphansOnStartup();
    await directStorage.ensureDirectories();
    await directStorage.cleanupOrphansOnStartup();
    await sns.cleanupOrphansOnStartup();
    const activeBundleIds = storages.listAllActiveBundleIds();
    const activeTransferIds = db.listAllPendingDirectTransferIds();
    await video.cleanupOrphans(activeBundleIds, activeTransferIds);
    await documents.cleanupOrphans(activeBundleIds, activeTransferIds);
    shares.cleanup();

    if (config.directTransferCleanupIntervalMs > 0) {
      cleanupTimer = setInterval(() => {
        void directStorage.purgeExpired().catch(() => {});
        void sns.purgeExpired().catch(() => {});
        shares.cleanup();
      }, config.directTransferCleanupIntervalMs);
      cleanupTimer.unref();
    }

    const trustProxy = resolveFastifyTrustProxy(config.trustProxy);

    const internalApp = Fastify({
      logger: { level: config.logLevel },
      trustProxy,
      rewriteUrl: createShareUrlRewriter(shareAddresses, { allowBareCode: false }),
    });
    apps.push(internalApp);
    video.setLogger(internalApp.log);
    documents.setLogger(internalApp.log);
    sns.setLogger(internalApp.log);
    installErrorHandler(internalApp);
    internalApp.addHook('onRequest', async (request) => {
      if (STATE_CHANGING_METHODS.has(request.method.toUpperCase())) {
        assertSameOriginRequest(request);
      }
    });
    await internalApp.register(multipart, MULTIPART_OPTIONS);
    internalApp.get('/healthz', async () => ({ ok: true, listener: 'internal' }));
    await internalApp.register(async (scope) => {
      await registerSharedRoutes(scope, { storage, storages, video, documents, sns, config });
      await registerSnsRoutes(scope, { sns, sessions: snsSessions, config });
      await registerStorageRoutes(scope, { storage });
      await registerShareRoutes(scope, { shares, addresses: shareAddresses, nowProvider });
      await registerDirectTransferRoutes(scope, {
        db,
        storages,
        storage,
        directStorage,
        video,
        documents,
        sns,
        fcmSender,
        eventHub,
        config,
        nowProvider,
      });
    });
    await internalApp.register(async (scope) => {
      await registerAdminRoutes(scope, { db, storage, directStorage, eventHub });
    });

    await internalApp.register(async (scope) => {
      await registerPublicShareRoutes(scope, {
        shares,
        storage,
        pageDir: config.sharePageDir,
        addresses: null,
      });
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
      rewriteUrl: createShareUrlRewriter(shareAddresses, { allowBareCode: true }),
    });
    apps.push(externalApp);
    installErrorHandler(externalApp);
    await externalApp.register(multipart, MULTIPART_OPTIONS);
    registerRawBodyHashHook(externalApp);
    externalApp.setNotFoundHandler((_request, reply) => reply.code(404).send(NOT_FOUND_BODY));
    externalApp.get('/healthz', async () => ({ ok: true, listener: 'external' }));
    await externalApp.register(async (scope) => {
      await registerDeviceRoutes(scope, { db, nonceStore, deviceMeNonceStore, config, nowProvider });
    });
    await externalApp.register(async (scope) => {
      await registerPublicShareRoutes(scope, {
        shares,
        storage,
        pageDir: config.sharePageDir,
        addresses: shareAddresses,
      });
    });
    await externalApp.register(async (protectedApp) => {
      const deviceAuthPreHandler = createDeviceAuthPreHandler({
        db,
        nonceStore,
        config,
        allowPending: false,
        nowProvider,
      });
      // Runs before preParsing so a blocked client cannot make the server read its body.
      protectedApp.addHook('onRequest', async (request, reply) => {
        const checkResult = authFailureRateLimiter.check(request.ip);
        if (!checkResult.allowed) {
          reply.header('Retry-After', String(checkResult.retryAfterSec));
          throw new AppError(
            429,
            'AUTH_FAILURE_RATE_LIMIT_EXCEEDED',
            'Too many failed authentication attempts',
          );
        }
      });
      protectedApp.addHook('preHandler', async (request, reply) => {
        try {
          await deviceAuthPreHandler(request, reply);
        } catch (err) {
          if (err instanceof UnauthorizedError || err instanceof ForbiddenError) {
            authFailureRateLimiter.recordFailure(request.ip);
          }
          throw err;
        }
        shareAddresses.learnFrom(request);
      });
      await registerSharedRoutes(protectedApp, { storage, storages, video, documents, sns, config });
      await registerSnsRoutes(protectedApp, { sns, sessions: snsSessions, config });
      await registerStorageRoutes(protectedApp, { storage });
      await registerShareRoutes(protectedApp, { shares, addresses: shareAddresses, nowProvider });
      await registerDirectTransferRoutes(protectedApp, {
        db,
        storages,
        storage,
        directStorage,
        video,
        documents,
        sns,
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
          shares.closeAllDownloads();
          // First, because the listeners wait for requests that wait for an encoder, a conversion or an
          // extraction.
          await Promise.all([video.shutdown(), documents.shutdown(), sns.shutdown()]);
          await Promise.all([internalApp.close(), externalApp.close()]);
        } finally {
          closeDatabases();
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
      storages,
      storage,
      directStorage,
      video,
      documents,
      sns,
      shares,
      shareAddresses,
      fcmSender,
      eventHub,
      nonceStore,
      deviceMeNonceStore,
      authFailureRateLimiter,
      internalApp,
      externalApp,
      start,
      stop,
    };
  } catch (err) {
    if (cleanupTimer !== null) clearInterval(cleanupTimer);
    eventHub.closeAll();
    await Promise.all([video.shutdown(), documents.shutdown(), sns.shutdown()]);
    await Promise.allSettled(apps.map((app) => app.close()));
    closeDatabases();
    throw err;
  }
}
