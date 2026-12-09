import { validateAssistantAuthorizeQuery } from '@hon/contracts';

/**
 * The assistant's /oauth/authorize request (0768), carried through sign-in. The route keeps only the OAuth parameters HON
 * reads, checks their shape, and stores them in a short-lived HttpOnly cookie scoped to the consent page; the consent page
 * sends them to the API, which checks the client and its return address before anything is shown. Never a path or URL of ours.
 */
export const ASSISTANT_AUTHORIZE_COOKIE = 'hon_assistant_authorize';
export const ASSISTANT_CONSENT_PATH = '/staff/settings/ai-assistants/connect';
export const ASSISTANT_SIGN_IN = '/auth/login?for=assistant';
export const ASSISTANT_AUTHORIZE_SECONDS = 600;
const NAMES = ['response_type', 'client_id', 'redirect_uri', 'code_challenge', 'code_challenge_method', 'state', 'scope', 'resource'] as const;
export type AssistantAuthorizeQuery = Readonly<Partial<Record<(typeof NAMES)[number], string>>>;

/** The OAuth parameters HON reads, or null when one is repeated or the request is not PKCE S256 with a code response. */
export function assistantAuthorizeQuery(search: URLSearchParams | Record<string, unknown>): AssistantAuthorizeQuery | null {
  const out: Record<string, string> = {};
  for (const name of NAMES) {
    const values = search instanceof URLSearchParams ? search.getAll(name) : Object.hasOwn(search, name) ? [search[name]] : [];
    if (values.length > 1) return null;
    if (values.length === 1) { if (typeof values[0] !== 'string') return null; if (values[0] !== '') out[name] = values[0]; }
  }
  try { validateAssistantAuthorizeQuery(out); } catch { return null; }
  return out;
}

export function encodeAssistantAuthorize(query: AssistantAuthorizeQuery): string {
  return Buffer.from(JSON.stringify(query), 'utf8').toString('base64url');
}
export function decodeAssistantAuthorize(value: string | undefined | null): AssistantAuthorizeQuery | null {
  if (!value || value.length > 4000 || !/^[A-Za-z0-9_-]+$/.test(value)) return null;
  try {
    const parsed: unknown = JSON.parse(Buffer.from(value, 'base64url').toString('utf8'));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? assistantAuthorizeQuery(parsed as Record<string, unknown>) : null;
  } catch { return null; }
}
