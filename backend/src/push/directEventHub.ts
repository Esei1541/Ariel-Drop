import type { ServerResponse } from 'node:http';
import type { DirectTransferDto } from '../types.js';

interface ClientStream {
  res: ServerResponse;
  heartbeat: NodeJS.Timeout;
}

const HEARTBEAT_INTERVAL_MS = 25_000;
const MAX_STREAMS_PER_DEVICE = 8;

export class DirectEventHub {
  private readonly clientsByDevice = new Map<string, Set<ClientStream>>();
  private closed = false;

  subscribe(deviceId: string, res: ServerResponse): () => void {
    if (this.closed) {
      res.end();
      return () => {};
    }

    let clients = this.clientsByDevice.get(deviceId);
    if (!clients) {
      clients = new Set<ClientStream>();
      this.clientsByDevice.set(deviceId, clients);
    }

    while (clients.size >= MAX_STREAMS_PER_DEVICE) {
      const oldest = clients.values().next().value;
      if (!oldest) break;
      clearInterval(oldest.heartbeat);
      clients.delete(oldest);
      if (!oldest.res.writableEnded && !oldest.res.destroyed) {
        try {
          oldest.res.end();
        } catch {
          // Ignore close errors on evicted stream.
        }
      }
    }

    const heartbeat = setInterval(() => {
      if (!res.writableEnded && !res.destroyed) {
        try {
          res.write(': keep-alive\n\n');
        } catch {
          cleanup();
        }
      }
    }, HEARTBEAT_INTERVAL_MS);
    heartbeat.unref();

    const entry: ClientStream = { res, heartbeat };
    clients.add(entry);

    let cleaned = false;
    const cleanup = () => {
      if (cleaned) return;
      cleaned = true;
      clearInterval(heartbeat);
      const set = this.clientsByDevice.get(deviceId);
      if (set) {
        set.delete(entry);
        if (set.size === 0) {
          this.clientsByDevice.delete(deviceId);
        }
      }
    };

    res.write(': connected\n\n');
    return cleanup;
  }

  emitDirectTransfer(targetDeviceId: string, transfer: DirectTransferDto): number {
    const clients = this.clientsByDevice.get(targetDeviceId);
    if (!clients || clients.size === 0) return 0;

    const payload = `event: direct_transfer\ndata: ${JSON.stringify(transfer)}\n\n`;
    let delivered = 0;
    for (const client of Array.from(clients)) {
      if (client.res.writableEnded || client.res.destroyed) {
        clearInterval(client.heartbeat);
        clients.delete(client);
        continue;
      }
      try {
        client.res.write(payload);
        delivered += 1;
      } catch {
        clearInterval(client.heartbeat);
        clients.delete(client);
      }
    }
    if (clients.size === 0) {
      this.clientsByDevice.delete(targetDeviceId);
    }
    return delivered;
  }

  closeDevice(deviceId: string): void {
    const clients = this.clientsByDevice.get(deviceId);
    if (!clients) return;
    for (const client of Array.from(clients)) {
      clearInterval(client.heartbeat);
      if (!client.res.writableEnded && !client.res.destroyed) {
        try {
          client.res.end();
        } catch {
          // Ignore write errors while closing revoked/deleted device stream.
        }
      }
    }
    this.clientsByDevice.delete(deviceId);
  }

  closeAll(): void {
    this.closed = true;
    for (const clients of this.clientsByDevice.values()) {
      for (const client of clients) {
        clearInterval(client.heartbeat);
        if (!client.res.writableEnded && !client.res.destroyed) {
          try {
            client.res.end();
          } catch {
            // Ignore write errors during shutdown.
          }
        }
      }
    }
    this.clientsByDevice.clear();
  }
}
