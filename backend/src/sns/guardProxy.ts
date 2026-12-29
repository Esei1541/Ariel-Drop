import http from 'node:http';
import net from 'node:net';
import type { Duplex } from 'node:stream';
import { isSnsError } from './errors.js';
import { type GuardedHttp, isAllowedHost, pinnedLookup } from './ssrf.js';

export interface GuardProxy {
  url: string;
  /** Hosts that were refused because they are not on the list. */
  refusedHosts: ReadonlySet<string>;
  /** Whether an allowed host led to a private address. */
  hitBlockedAddress(): boolean;
  close(): Promise<void>;
}

/**
 * Tools such as yt-dlp open their own connections, which the checks of GuardedHttp do not see.
 * They get this proxy instead: it only speaks HTTP and HTTPS, and every connection goes to an
 * allowed host at an address that was checked.
 */
export async function startGuardProxy(
  guard: GuardedHttp,
  allowedHosts: readonly string[],
): Promise<GuardProxy> {
  const refusedHosts = new Set<string>();
  const sockets = new Set<Duplex>();
  let blockedAddress = false;

  const track = <T extends Duplex>(socket: T): T => {
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
    return socket;
  };

  const resolve = async (hostname: string) => {
    if (!isAllowedHost(hostname, allowedHosts)) {
      refusedHosts.add(hostname.toLowerCase().slice(0, 253));
      return null;
    }
    try {
      return await guard.resolve(hostname);
    } catch (error) {
      if (isSnsError(error, 'SNS_URL_BLOCKED')) blockedAddress = true;
      return null;
    }
  };

  const server = http.createServer((request, response) => {
    const refuse = () => {
      // Half an answer must not look like a complete one.
      if (response.headersSent) response.destroy();
      else response.writeHead(403).end();
    };
    const target = URL.canParse(request.url ?? '') ? new URL(request.url!) : null;
    if (!target || target.protocol !== 'http:' || target.port !== '') {
      refuse();
      return;
    }
    void resolve(target.hostname).then((addresses) => {
      if (!addresses) {
        refuse();
        return;
      }
      const { 'proxy-authorization': _auth, 'proxy-connection': _connection, ...headers } =
        request.headers;
      const upstream = http.request(
        target,
        { method: request.method, headers, lookup: pinnedLookup(addresses), agent: false },
        (incoming) => {
          response.writeHead(incoming.statusCode ?? 502, incoming.rawHeaders);
          incoming.on('error', () => response.destroy());
          incoming.pipe(response);
        },
      );
      upstream.on('error', refuse);
      response.once('close', () => upstream.destroy());
      request.pipe(upstream);
    });
  });

  server.on('connection', track);
  server.on('connect', (request, client: Duplex, head: Buffer) => {
    client.on('error', () => client.destroy());
    const target = URL.canParse(`https://${request.url}`) ? new URL(`https://${request.url}`) : null;
    if (!target || target.port !== '') {
      client.end('HTTP/1.1 403 Forbidden\r\n\r\n');
      return;
    }
    void resolve(target.hostname).then((addresses) => {
      if (!addresses || client.destroyed) {
        client.end('HTTP/1.1 403 Forbidden\r\n\r\n');
        return;
      }
      const upstream = track(
        net.connect({ host: target.hostname, port: 443, lookup: pinnedLookup(addresses) }),
      );
      upstream.once('connect', () => {
        client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
        if (head.length > 0) upstream.write(head);
        upstream.pipe(client);
        client.pipe(upstream);
      });
      upstream.on('error', () => client.destroy());
      upstream.once('close', () => client.destroy());
      client.once('close', () => upstream.destroy());
    });
  });

  await new Promise<void>((done, fail) => {
    server.once('error', fail);
    server.listen(0, '127.0.0.1', done);
  });
  const { port } = server.address() as net.AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    refusedHosts,
    hitBlockedAddress: () => blockedAddress,
    async close() {
      const closed = new Promise<void>((done) => server.close(() => done()));
      for (const socket of sockets) socket.destroy();
      await closed;
    },
  };
}
