import dns from 'node:dns';
import https from 'node:https';
import net from 'node:net';

/** `private`: nobody outside can open the address. `other`: it does not lead to this server. */
export type UnreachableReason = 'private' | 'other';

/** Null when the server at the address answered with the proof. */
export type ReachabilityProbe = (url: URL, proof: string) => Promise<UnreachableReason | null>;

const TIMEOUT_MS = 10_000;
const DNS_TIMEOUT_MS = 2_500;
const MAX_ANSWER_BYTES = 4096;
/** The network of the server may resolve its own names to addresses that only exist inside. */
const PUBLIC_DNS_SERVERS = ['1.1.1.1', '8.8.8.8'];

const reservedV4 = new net.BlockList();
for (const [address, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.88.99.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
] as const) {
  reservedV4.addSubnet(address, prefix, 'ipv4');
}

const globalV6 = new net.BlockList();
globalV6.addSubnet('2000::', 3, 'ipv6');
/** Parts of the global range that are documentation or carry an IPv4 address inside. */
const reservedV6 = new net.BlockList();
reservedV6.addSubnet('2001::', 32, 'ipv6');
reservedV6.addSubnet('2001:db8::', 32, 'ipv6');
reservedV6.addSubnet('2002::', 16, 'ipv6');

export function isPublicAddress(address: string): boolean {
  if (net.isIPv4(address)) return !reservedV4.check(address, 'ipv4');
  return (
    net.isIPv6(address) && globalV6.check(address, 'ipv6') && !reservedV6.check(address, 'ipv6')
  );
}

export interface NameLookup {
  /** Addresses of the name, empty when it has none. Null when the DNS server cannot be asked. */
  publicDns(hostname: string): Promise<string[] | null>;
  systemDns(hostname: string): Promise<string[]>;
}

const NO_ADDRESS_CODES = new Set(['ENODATA', 'ENOTFOUND']);

const nameLookup: NameLookup = {
  async publicDns(hostname) {
    const resolver = new dns.promises.Resolver({ timeout: DNS_TIMEOUT_MS, tries: 1 });
    resolver.setServers(PUBLIC_DNS_SERVERS);
    const answers = await Promise.allSettled([
      resolver.resolve4(hostname),
      resolver.resolve6(hostname),
    ]);
    const addresses = answers.flatMap((answer) =>
      answer.status === 'fulfilled' ? answer.value : [],
    );
    const unanswered = answers.some(
      (answer) =>
        answer.status === 'rejected' &&
        !NO_ADDRESS_CODES.has((answer.reason as NodeJS.ErrnoException).code ?? ''),
    );
    return addresses.length === 0 && unanswered ? null : addresses;
  },
  async systemDns(hostname) {
    try {
      return (await dns.promises.lookup(hostname, { all: true })).map(({ address }) => address);
    } catch {
      return [];
    }
  },
};

/** The addresses a request may go to, or why none may. One private address rules out all. */
export async function resolvePublicAddresses(
  hostname: string,
  lookup: NameLookup = nameLookup,
): Promise<string[] | UnreachableReason> {
  const literal = hostname.replace(/^\[|\]$/g, '');
  if (net.isIP(literal) !== 0) return isPublicAddress(literal) ? [literal] : 'private';

  const asked = await lookup.publicDns(hostname);
  const addresses = asked ?? (await lookup.systemDns(hostname));
  if (addresses.length === 0) return 'other';
  if (addresses.every(isPublicAddress)) return addresses;
  // Without the public DNS, a private address may only be what this network answers.
  return asked === null ? 'other' : 'private';
}

function requestProof(url: URL, addresses: string[], signal: AbortSignal): Promise<string> {
  // Connects only to addresses that were looked at, whatever the name resolves to by now. The
  // certificate still has to belong to the name.
  const pinned: net.LookupFunction = (_hostname, options, callback) => {
    const entries = addresses.map((address) => ({ address, family: net.isIP(address) }));
    if (options.all) callback(null, entries);
    else callback(null, entries[0]!.address, entries[0]!.family);
  };
  return new Promise((resolve, reject) => {
    const request = https.get(url, { agent: false, lookup: pinned, signal }, (response) => {
      if (response.statusCode !== 200) {
        response.destroy();
        reject(new Error(`Unexpected status ${response.statusCode}`));
        return;
      }
      const chunks: Buffer[] = [];
      let size = 0;
      response.on('data', (chunk: Buffer) => {
        size += chunk.length;
        if (size > MAX_ANSWER_BYTES) response.destroy(new Error('Answer is too long'));
        else chunks.push(chunk);
      });
      response.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
      response.on('error', reject);
    });
    request.on('error', reject);
  });
}

export const probeReachability: ReachabilityProbe = async (url, proof) => {
  const signal = AbortSignal.timeout(TIMEOUT_MS);
  const addresses = await resolvePublicAddresses(url.hostname);
  if (typeof addresses === 'string') return addresses;
  try {
    return (await requestProof(url, addresses, signal)) === proof ? null : 'other';
  } catch {
    return 'other';
  }
};
