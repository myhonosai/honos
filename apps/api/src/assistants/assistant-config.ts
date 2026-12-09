import { createHash, randomBytes } from 'node:crypto';

/**
 * 0768 outside AI assistants: settings, secrets and hashes.
 *
 * Off until HON_ASSISTANT_CONNECT_APPROVED=true (owner decision). The public origin (HON_PUBLIC_ORIGIN) is the OAuth issuer and
 * the connector address is <origin>/mcp. Return addresses of assistants must be on HON_ASSISTANT_REDIRECT_HOSTS (comma list of
 * host names; default Claude and ChatGPT) or on localhost for desktop apps.
 */
export const DEFAULT_ASSISTANT_REDIRECT_HOSTS = ['claude.ai', 'claude.com', 'chatgpt.com', 'chat.openai.com'] as const;
export type AssistantSecretKind = 'secret' | 'access' | 'refresh' | 'code';
const PREFIX: Record<AssistantSecretKind, string> = { secret: 'hons_', access: 'hona_', refresh: 'honr_', code: 'honc_' };
const SECRET = /^hon[sarc]_[A-Za-z0-9_-]{43}$/;

export interface AssistantConfig { approved: boolean; origin: string | null; redirectHosts: string[] }

export function assistantConfig(env: Record<string, string | undefined> = process.env): AssistantConfig {
  const raw = env.HON_PUBLIC_ORIGIN;
  let origin: string | null = null;
  try {
    if (raw) {
      const url = new URL(raw);
      const local = url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname) && env.NODE_ENV !== 'production';
      if ((url.protocol === 'https:' || local) && !url.username && !url.password && (url.pathname === '/' || url.pathname === '') && !url.search && !url.hash) origin = url.origin;
    }
  } catch { origin = null; }
  const listed = (env.HON_ASSISTANT_REDIRECT_HOSTS ?? '').split(',').map(h => h.trim().toLowerCase()).filter(Boolean);
  const redirectHosts = listed.length && listed.length <= 30 && listed.every(h => /^[a-z0-9.-]{3,200}$/.test(h)) ? listed : [...DEFAULT_ASSISTANT_REDIRECT_HOSTS];
  return { approved: env.HON_ASSISTANT_CONNECT_APPROVED === 'true' && origin !== null, origin, redirectHosts };
}

/** A new random secret of a kind: a short kind prefix and 32 random bytes (base64url). */
export function newAssistantSecret(kind: AssistantSecretKind): string { return PREFIX[kind] + randomBytes(32).toString('base64url'); }

/** The SHA-256 hash the database keeps for a secret of a kind (domain-separated), or null for anything not shaped like one. */
export function assistantSecretHash(kind: AssistantSecretKind, secret: unknown): string | null {
  if (typeof secret !== 'string' || !SECRET.test(secret) || !secret.startsWith(PREFIX[kind])) return null;
  return createHash('sha256').update(`hon-assistant:${kind}:${secret}`, 'utf8').digest('hex');
}

/** PKCE S256: base64url(SHA-256(verifier)) for a 43-128 character verifier of the unreserved set, else null. */
export function pkceChallenge(verifier: unknown): string | null {
  if (typeof verifier !== 'string' || !/^[A-Za-z0-9._~-]{43,128}$/.test(verifier)) return null;
  return createHash('sha256').update(verifier, 'ascii').digest('base64url');
}

/** A client's own name, cleaned for display: no angle brackets or control characters, trimmed, at most 100 characters. */
export function assistantClientName(value: string): string {
  return value.replace(/[<>\u0000-\u001f\u007f]/g, '').trim().slice(0, 100).trim();
}
