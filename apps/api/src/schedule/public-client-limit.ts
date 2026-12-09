import { createHmac, randomBytes } from 'node:crypto';
import { isIP } from 'node:net';

/**
 * Per-client limiter for the anonymous booking links (0261 event days and 0286 booking types). It sits in front of the per-link
 * and per-contact limits kept in SQL, so one sender can no longer use up a link's hourly attempts or fill spots with made-up
 * contacts.
 *
 * The client address is read from X-Forwarded-For at a fixed position counted from the right, set by
 * HON_PUBLIC_CLIENT_IP_HOPS (1-5): the number of trusted proxies that append to the header. Entries further left can be written
 * by the client, so they are never used. On Render the API is private and only reachable through the hon-web rewrite, so the
 * expected value is 2 (Render's edge appends the client, the web rewrite appends Render's edge): confirm it on staging before
 * launch. With the setting absent or invalid, or a header that does not hold a valid address at that position, no per-client
 * limit applies and the SQL limits stay the only ones (the behavior before this change). A valid but wrong value is not caught
 * here: too low reads a proxy's address, so families share a few buckets; too high reads an entry the client wrote, so the
 * limit can be dodged. The staging checks in docs/operations/RENDER_DEPLOYMENT.md test both before the value is relied on.
 *
 * Addresses are kept only as keyed hashes in process memory (an IPv6 address counts by its /64). Memory is fixed: when a window
 * already tracks MAX_CLIENTS addresses, a new address is let through untracked rather than refused.
 */
export type PublicClientAction = 'read' | 'book' | 'cancel' | 'media' | 'assistant_register' | 'assistant_register_hour' | 'assistant_token' | 'assistant_mcp';
const WINDOWS: Record<PublicClientAction, { ms: number; max: number }> = {
  read: { ms: 60_000, max: 120 },
  book: { ms: 3_600_000, max: 20 },
  cancel: { ms: 3_600_000, max: 30 },
  // 0628 picture links in emails: image proxies (such as Gmail's) fetch for many readers from few addresses.
  media: { ms: 60_000, max: 600 },
  // 0768 outside AI assistants: Claude and ChatGPT register and trade tokens server to server, for every school, from a few
  // addresses, so these get their own buckets sized for that (the database also caps new registrations at 500 an hour).
  assistant_register: { ms: 60_000, max: 60 },
  assistant_token: { ms: 60_000, max: 600 },
  // 0769 (review on #806): an hourly cap on new registrations per address, and a per-address cap on connector calls before the
  // database is asked (each connection also keeps its own 60 a minute and 2,000 a day there).
  assistant_register_hour: { ms: 3_600_000, max: 300 },
  assistant_mcp: { ms: 60_000, max: 600 },
};
export const PUBLIC_CLIENT_LIMITS = WINDOWS;
const MAX_CLIENTS = 20_000;

export function publicClientIpHops(env: Record<string, string | undefined> = process.env): number | null {
  const value = env.HON_PUBLIC_CLIENT_IP_HOPS;
  return value !== undefined && /^[1-5]$/.test(value) ? Number(value) : null;
}

/** The client address the trusted proxies recorded, or null when it cannot be known. */
export function publicClientAddress(header: string | string[] | undefined, hops: number | null): string | null {
  if (hops === null || typeof header !== 'string' || header.length > 2048) return null;
  const parts = header.split(',').map(part => part.trim());
  const entry = parts.length >= hops ? parts[parts.length - hops] : undefined;
  if (!entry) return null;
  const kind = isIP(entry);
  if (kind === 4) return entry;
  if (kind === 6) {
    if (/^::ffff:\d+\.\d+\.\d+\.\d+$/i.test(entry)) return entry.slice(7);
    const expanded = expand(entry);
    return expanded ? `${expanded.slice(0, 4).join(':')}::/64` : null;
  }
  return null;
}
/**
 * TX1 (0727): the full client address for the text consent proof (an IPv6 address is kept whole, not as its /64), read at
 * the same trusted position as publicClientAddress. Null when it cannot be known.
 */
export function publicClientEvidenceAddress(header: string | string[] | undefined, hops: number | null): string | null {
  if (hops === null || typeof header !== 'string' || header.length > 2048) return null;
  const parts = header.split(',').map(part => part.trim());
  const entry = parts.length >= hops ? parts[parts.length - hops] : undefined;
  if (!entry || !isIP(entry)) return null;
  return /^::ffff:\d+\.\d+\.\d+\.\d+$/i.test(entry) ? entry.slice(7) : entry;
}
function expand(address: string): string[] | null {
  const [head, tail, extra] = address.toLowerCase().split('::');
  if (extra !== undefined) return null;
  const left = head ? head.split(':') : [], right = tail !== undefined && tail ? tail.split(':') : [];
  const fill = tail === undefined ? 0 : 8 - left.length - right.length;
  const groups = [...left, ...Array(Math.max(0, fill)).fill('0'), ...right];
  return groups.length === 8 && groups.every(g => /^[0-9a-f]{1,4}$/.test(g)) ? groups.map(g => g.replace(/^0+(?=.)/, '')) : null;
}

export class PublicClientLimit {
  private readonly secret = randomBytes(32);
  private readonly windows = new Map<PublicClientAction, { start: number; counts: Map<string, number> }>();
  constructor(private readonly hops: number | null = publicClientIpHops(), private readonly now: () => number = () => Date.now()) {}

  /** Seconds to wait when this client is over its limit, otherwise 0. */
  admit(action: PublicClientAction, forwardedFor: string | string[] | undefined): number {
    const address = publicClientAddress(forwardedFor, this.hops);
    if (address === null) return 0;
    const rule = WINDOWS[action], now = this.now();
    let window = this.windows.get(action);
    if (!window || now - window.start >= rule.ms) { window = { start: now, counts: new Map() }; this.windows.set(action, window); }
    const key = createHmac('sha256', this.secret).update(address).digest('base64url');
    const count = window.counts.get(key);
    if (count === undefined && window.counts.size >= MAX_CLIENTS) return 0;
    if ((count ?? 0) >= rule.max) return Math.max(1, Math.ceil((rule.ms - (now - window.start)) / 1000));
    window.counts.set(key, (count ?? 0) + 1);
    return 0;
  }
}

/** One limiter for both kinds of link, so a sender cannot double its allowance by spreading over events and booking types. */
let shared: PublicClientLimit | null = null;
export function sharedPublicClientLimit(): PublicClientLimit { return shared ??= new PublicClientLimit(); }
