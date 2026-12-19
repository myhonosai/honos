import {
  validateSaveMetaCapiInput, verifyMetaCapiPage, verifyMetaCapiSettings, type MetaCapiPage, type MetaCapiSettings, type SaveMetaCapiInput,
} from '@hon/contracts';

/**
 * Meta conversions (0801): same-origin browser commands only. Staff send the shell's school scope, which the server checks
 * again with marketing.social.ads. The access token goes to the server once and is never read back, only its last four characters.
 */
export class MetaCapiAccessError extends Error { constructor(message: string, readonly status: number) { super(message); } }
/** A definite refusal: nothing was saved, so a retry is a new command. */
export class MetaCapiRefusal extends Error {}
export type MetaCapiScope = Readonly<{ organizationId: string; schoolId: string }>;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function invalid(): never { throw new Error('The answer could not be checked. Nothing is assumed. Refresh to see the current settings.'); }
const MESSAGES: Record<string, string> = {
  VERSION_CONFLICT: 'Someone changed these settings. Refresh to see the latest.',
  VALIDATION_FAILED: 'Check the dataset ID (numbers only) and the access token, then try again.',
  META_CAPI_TOKEN_REQUIRED: 'Enter the dataset ID and the access token to turn this on. A new dataset ID needs the token entered again.',
  META_CAPI_NOT_CONFIGURED: 'This server cannot store a Meta token yet. Ask HON support to finish the setup.',
  IDEMPOTENCY_KEY_REUSED: 'This save could not be matched to the earlier one. Refresh and try again.',
};

async function call(url: string, method: 'GET' | 'POST', body?: unknown, key?: string): Promise<unknown> {
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (method === 'POST') { headers['Content-Type'] = 'application/json'; headers['X-HON-Human-Command'] = 'marketing.meta_capi.save'; if (key) headers['Idempotency-Key'] = key; }
  const response = await fetch(url, { method, credentials: 'same-origin', mode: 'same-origin', redirect: 'error', cache: 'no-store', referrerPolicy: 'no-referrer', headers,
    ...(method === 'POST' ? { body: JSON.stringify(body) } : {}) });
  if (!/^application\/json(?:\s*;|$)/i.test(response.headers.get('content-type') ?? '')) invalid();
  const value: unknown = await response.json().catch(() => invalid());
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid();
  const root = value as Record<string, unknown>;
  if (!response.ok) {
    if (response.status === 401) throw new MetaCapiAccessError('Your session has ended. Sign in again.', 401);
    if (response.status === 403) throw new MetaCapiAccessError('Meta conversions are not available on this account right now.', 403);
    if (MESSAGES[String(root.code)]) throw new MetaCapiRefusal(MESSAGES[String(root.code)]!);
    throw new Error('Meta conversions are unavailable right now. If you were saving, it may or may not have gone through. Refresh to check.');
  }
  if (!Object.hasOwn(root, 'data')) invalid();
  return root.data;
}
function path(scope: MetaCapiScope): string {
  if (!UUID.test(scope.organizationId) || !UUID.test(scope.schoolId)) invalid();
  return `/api/v1/organizations/${scope.organizationId.toLowerCase()}/schools/${scope.schoolId.toLowerCase()}/meta-conversions`;
}
export async function loadMetaCapi(scope: MetaCapiScope): Promise<MetaCapiPage> {
  return verifyMetaCapiPage(await call(path(scope), 'GET'));
}
export async function saveMetaCapi(scope: MetaCapiScope, value: SaveMetaCapiInput, key: string): Promise<MetaCapiSettings> {
  const input = validateSaveMetaCapiInput(value);
  return verifyMetaCapiSettings(await call(path(scope), 'POST', input, key), input);
}
