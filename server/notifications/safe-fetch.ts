import { lookup as dnsLookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import https from 'node:https';

// Outbound requests to user-supplied webhook URLs (WHA-81), with SSRF protection. A webhook URL is
// an address our server will call on someone's behalf, so it must never reach our own network,
// cloud metadata endpoints or other private services:
//  - HTTPS only, on port 443 or 8443, with no user:password in the URL
//  - every address the name resolves to must be public; one private answer rejects the URL
//  - the connection is pinned to the address that was checked, so a second DNS answer (DNS
//    rebinding) cannot swap in a private one between the check and the request
//  - redirects are never followed: a 3xx is a failed delivery
//  - 5 second timeout and a capped response body
// Checked again on every send, not only when the channel is saved, since DNS can change.

export class UnsafeUrlError extends Error {}

const ALLOWED_PORTS = new Set(['', '443', '8443']);
export const REQUEST_TIMEOUT_MS = 5_000;
const MAX_RESPONSE_BYTES = 16 * 1024;

type Cidr = [bytes: number[], prefix: number];

function ipv4Bytes(address: string): number[] | null {
  const parts = address.split('.');
  if (parts.length !== 4) return null;
  const bytes = parts.map(p => (/^\d{1,3}$/.test(p) ? Number(p) : NaN));
  return bytes.every(b => Number.isInteger(b) && b >= 0 && b <= 255) ? bytes : null;
}

function ipv6Bytes(address: string): number[] | null {
  let text = address.split('%')[0].toLowerCase();
  // A trailing dotted IPv4 part (::ffff:10.0.0.1) becomes two hextets.
  const dotted = /(\d+\.\d+\.\d+\.\d+)$/.exec(text);
  if (dotted) {
    const v4 = ipv4Bytes(dotted[1]);
    if (!v4) return null;
    text = text.slice(0, -dotted[1].length) + `${((v4[0] << 8) | v4[1]).toString(16)}:${((v4[2] << 8) | v4[3]).toString(16)}`;
  }
  const halves = text.split('::');
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(':') : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const missing = 8 - head.length - tail.length;
  if (halves.length === 1 ? missing !== 0 : missing < 1) return null;
  const groups = [...head, ...Array(halves.length === 2 ? missing : 0).fill('0'), ...tail];
  const bytes: number[] = [];
  for (const group of groups) {
    if (!/^[0-9a-f]{1,4}$/.test(group)) return null;
    const value = parseInt(group, 16);
    bytes.push(value >> 8, value & 0xff);
  }
  return bytes;
}

const cidr = (text: string): Cidr => {
  const [address, prefix] = text.split('/');
  return [(address.includes(':') ? ipv6Bytes(address) : ipv4Bytes(address))!, Number(prefix)];
};

function inCidr(bytes: number[], [network, prefix]: Cidr): boolean {
  if (bytes.length !== network.length) return false;
  for (let bit = 0; bit < prefix; bit++) {
    const i = bit >> 3, mask = 0x80 >> (bit & 7);
    if ((bytes[i] & mask) !== (network[i] & mask)) return false;
  }
  return true;
}

// Everything that is not ordinary public unicast: private, shared, loopback, link-local,
// documentation, benchmarking, multicast and reserved ranges.
const BLOCKED_V4 = [
  '0.0.0.0/8', '10.0.0.0/8', '100.64.0.0/10', '127.0.0.0/8', '169.254.0.0/16', '172.16.0.0/12',
  '192.0.0.0/24', '192.0.2.0/24', '192.88.99.0/24', '192.168.0.0/16', '198.18.0.0/15',
  '198.51.100.0/24', '203.0.113.0/24', '224.0.0.0/4', '240.0.0.0/4',
].map(cidr);

// IPv6 must be global unicast (2000::/3), minus ranges that are special or that tunnel to IPv4
// addresses we cannot check (Teredo, 6to4, NAT64).
const GLOBAL_V6 = cidr('2000::/3');
const BLOCKED_V6 = ['2001::/23', '2001:db8::/32', '2002::/16', '64:ff9b::/96', '64:ff9b:1::/48', '3fff::/20'].map(cidr);

export function isBlockedAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) {
    const bytes = ipv4Bytes(address);
    return !bytes || BLOCKED_V4.some(range => inCidr(bytes, range));
  }
  if (family === 6) {
    const bytes = ipv6Bytes(address);
    if (!bytes) return true;
    // IPv4-mapped (::ffff:a.b.c.d): judge the IPv4 address inside.
    if (bytes.slice(0, 10).every(b => b === 0) && bytes[10] === 0xff && bytes[11] === 0xff) {
      return isBlockedAddress(bytes.slice(12).join('.'));
    }
    return !inCidr(bytes, GLOBAL_V6) || BLOCKED_V6.some(range => inCidr(bytes, range));
  }
  return true;
}

export type Resolver = (hostname: string) => Promise<Array<{ address: string; family: number }>>;
const systemResolver: Resolver = hostname => dnsLookup(hostname, { all: true, verbatim: true });

// Checks the URL's form only: scheme, port, credentials and literal addresses.
export function checkUrlShape(raw: string): URL {
  let url: URL;
  try { url = new URL(raw.trim()); } catch { throw new UnsafeUrlError('Enter a full URL starting with https://.'); }
  if (url.protocol !== 'https:') throw new UnsafeUrlError('Webhook URLs must use HTTPS.');
  if (url.username || url.password) throw new UnsafeUrlError('Put credentials in a custom header, not in the URL.');
  if (!ALLOWED_PORTS.has(url.port)) throw new UnsafeUrlError('Webhook URLs must use port 443 or 8443.');
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (isIP(host)) {
    if (isBlockedAddress(host)) throw new UnsafeUrlError('That address is private or reserved. Use a public address.');
  } else if (!host.includes('.') || /\.(localhost|local|internal|lan|home\.arpa)$/i.test(host) || host.toLowerCase() === 'localhost') {
    throw new UnsafeUrlError('Use a public host name.');
  }
  return url;
}

// Resolves the host and returns one checked public address to connect to.
export async function resolvePublicAddress(url: URL, resolve: Resolver = systemResolver): Promise<{ address: string; family: number }> {
  const host = url.hostname.replace(/^\[|\]$/g, '');
  const literal = isIP(host);
  if (literal) return { address: host, family: literal };
  let answers: Array<{ address: string; family: number }>;
  try {
    answers = await resolve(host);
  } catch {
    throw new UnsafeUrlError(`Could not resolve ${host}.`);
  }
  if (!answers.length) throw new UnsafeUrlError(`Could not resolve ${host}.`);
  if (answers.some(a => isBlockedAddress(a.address))) {
    throw new UnsafeUrlError(`${host} resolves to a private or reserved address. Webhooks must point at the public internet.`);
  }
  return answers[0];
}

export async function assertSafeUrl(raw: string, resolve?: Resolver): Promise<URL> {
  const url = checkUrlShape(raw);
  await resolvePublicAddress(url, resolve);
  return url;
}

export interface PostResult { ok: boolean; status: number | null; error?: string; retryable: boolean; body?: string }

export interface Transport {
  post(url: string, body: string, headers: Record<string, string>): Promise<PostResult>;
}

// POSTs to the URL over a connection pinned to the checked address. Never throws.
export function createSafeTransport(resolve: Resolver = systemResolver): Transport {
  return {
    async post(raw, body, headers) {
      let url: URL, target: { address: string; family: number };
      try {
        url = checkUrlShape(raw);
        target = await resolvePublicAddress(url, resolve);
      } catch (error) {
        return { ok: false, status: null, error: error instanceof Error ? error.message : 'Unsafe URL', retryable: error instanceof UnsafeUrlError && error.message.startsWith('Could not resolve') };
      }
      return new Promise<PostResult>(done => {
        let settled = false;
        const finish = (result: PostResult) => { if (!settled) { settled = true; clearTimeout(timer); done(result); } };
        const request = https.request({
          protocol: 'https:',
          hostname: url.hostname.replace(/^\[|\]$/g, ''),
          port: url.port || 443,
          path: `${url.pathname}${url.search}`,
          method: 'POST',
          servername: isIP(url.hostname.replace(/^\[|\]$/g, '')) ? undefined : url.hostname,
          headers: { ...headers, 'Content-Length': Buffer.byteLength(body).toString() },
          agent: false,
          // Pinned: Node asks this instead of DNS, and gets only the address checked above.
          lookup: (_host: string, options: any, callback: any) => {
            if (options?.all) callback(null, [target]);
            else callback(null, target.address, target.family);
          },
        }, response => {
          const status = response.statusCode ?? 0;
          const chunks: Buffer[] = [];
          let size = 0;
          response.on('data', (chunk: Buffer) => {
            size += chunk.length;
            if (size <= MAX_RESPONSE_BYTES) chunks.push(chunk);
            else response.destroy();
          });
          const settle = () => {
            const text = Buffer.concat(chunks).toString('utf8').slice(0, 500);
            if (status >= 200 && status < 300) return finish({ ok: true, status, retryable: false, body: text });
            if (status >= 300 && status < 400) return finish({ ok: false, status, error: `Got a redirect (HTTP ${status}). Redirects are not followed; use the final URL.`, retryable: false });
            const retryable = status === 408 || status === 425 || status === 429 || status >= 500;
            finish({ ok: false, status, error: `HTTP ${status}${text ? `: ${text.replace(/\s+/g, ' ').slice(0, 200)}` : ''}`, retryable });
          };
          response.on('end', settle);
          response.on('close', settle);
          response.on('error', settle);
        });
        const timer = setTimeout(() => {
          request.destroy();
          finish({ ok: false, status: null, error: `No response within ${REQUEST_TIMEOUT_MS / 1000} seconds.`, retryable: true });
        }, REQUEST_TIMEOUT_MS);
        request.on('error', error => finish({ ok: false, status: null, error: `Could not connect: ${(error as NodeJS.ErrnoException).code ?? error.message}`, retryable: true }));
        request.end(body);
      });
    },
  };
}
