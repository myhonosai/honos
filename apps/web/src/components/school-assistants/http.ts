import {
  ASSISTANT_CONNECTIONS_READ_COMMAND, ASSISTANT_CONSENT_APPROVE_COMMAND, ASSISTANT_CONSENT_READ_COMMAND, ASSISTANT_MANAGE_COMMAND, ASSISTANT_SECRET_LINK_COMMAND,
  validateApproveAssistantConsent, validateCreateAssistantSecretLink, validateManageAssistantConnection,
  type ApproveAssistantConsentInput, type ApproveAssistantConsentResult, type AssistantActivity, type AssistantConnection, type AssistantConnectionsPage,
  type AssistantConsent, type AssistantLocation, type CreateAssistantSecretLinkInput, type CreateAssistantSecretLinkResult, type ManageAssistantConnectionInput,
} from '@hon/contracts';
import { reportConfirmedSessionInvalidation } from '../session-invalidation';

/**
 * Settings > AI assistants and the consent page (0768). Every call is its own same-origin human command; commands send an
 * Idempotency-Key. The server decides who is an owner, which locations may be shared and whether the feature is on.
 */
export type AssistantErrorKind =
  /** Session ended. */ 'SESSION'
  /** Not an owner here (or of every location named). Nothing changed. */ | 'DENIED'
  /** Changed since it was read, or already disconnected. Nothing changed. */ | 'CHANGED'
  /** The assistant's sign-in request is no longer usable: start again from the assistant. */ | 'START_AGAIN'
  /** The assistant or its return address is not one HON accepts. */ | 'CLIENT'
  /** Too many connections at this school. Nothing changed. */ | 'LIMIT'
  /** Connecting outside assistants is not switched on for HON yet. */ | 'NOT_ENABLED'
  /** The request was not accepted as sent. Nothing changed. */ | 'INVALID'
  /** Too many requests. Nothing changed. */ | 'RATE'
  /** Busy, or the outcome is not known. Only the identical request (same key) may be sent again. */ | 'UNKNOWN';
export class AssistantError extends Error {
  constructor(readonly kind: AssistantErrorKind, readonly code: string | null = null) { super(kind); }
}
export type Owned = () => boolean;
export type AssistantScope = Readonly<{ organizationId: string; schoolId: string }>;

const RESPONSE_MAX = 400_000;
const JSON_TYPE = /^application\/json(?:\s*;|$)/i;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const record = (v: unknown): Record<string, unknown> | null => v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : null;
const codeOf = (v: unknown): string | null => typeof record(v)?.code === 'string' ? record(v)!.code as string : null;
function id(value: string): string { if (!UUID.test(value)) throw new AssistantError('INVALID'); return value.toLowerCase(); }
function base(scope: AssistantScope): string { return `/api/v1/organizations/${id(scope.organizationId)}/schools/${id(scope.schoolId)}/assistants`; }
function key(value: string): string { if (typeof value !== 'string' || !UUID.test(value)) throw new AssistantError('INVALID'); return value; }

type Command = Readonly<{ name: string; method: 'GET' | 'POST'; body?: string; key?: string }>;
async function exchange(url: string, signal: AbortSignal, owned: Owned, command: Command): Promise<{ status: number; value: unknown }> {
  const r = await fetch(url, { method: command.method, credentials: 'same-origin', mode: 'same-origin', cache: 'no-store', redirect: 'error',
    referrerPolicy: 'no-referrer', signal,
    headers: { Accept: 'application/json', 'X-HON-Human-Command': command.name, ...(command.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(command.key ? { 'Idempotency-Key': command.key } : {}) },
    ...(command.body !== undefined ? { body: command.body } : {}) });
  // A retired request (aborted, or no longer the one shown) never ends a newer session.
  signal.throwIfAborted();
  if (r.status === 401) { if (owned()) reportConfirmedSessionInvalidation(); throw new AssistantError('SESSION'); }
  if (r.redirected || !JSON_TYPE.test(r.headers.get('content-type') ?? '')) return { status: r.status, value: null };
  const text = await r.text();
  if (text.length > RESPONSE_MAX) throw new AssistantError('UNKNOWN');
  try { return { status: r.status, value: JSON.parse(text) as unknown }; } catch { return { status: r.status, value: null }; }
}

/** What a refused answer means. Only these exact answers are definitive; anything else (busy, 5xx, drift) is UNKNOWN. */
export function assistantErrorFor(status: number, value: unknown): AssistantError {
  const code = codeOf(value);
  if (status === 403) return new AssistantError('DENIED', code);
  if (status === 400) return new AssistantError('INVALID', code);
  if (status === 429) return new AssistantError('RATE', code);
  if (status === 404 && code === 'CLIENT_UNKNOWN') return new AssistantError('CLIENT', code);
  if (status === 404 && code === 'CONNECTION_NOT_FOUND') return new AssistantError('CHANGED', code);
  if (status === 409 && (code === 'VERSION_CONFLICT' || code === 'ALREADY_DISCONNECTED' || code === 'NO_CHANGE' || code === 'SIGN_IN_AGAIN')) return new AssistantError('CHANGED', code);
  if (status === 409 && code === 'START_AGAIN') return new AssistantError('START_AGAIN', code);
  if (status === 409 && code === 'CONNECTION_LIMIT') return new AssistantError('LIMIT', code);
  if (status === 409 && code === 'IDEMPOTENCY_KEY_REUSED') return new AssistantError('INVALID', code);
  if (status === 503 && code === 'ASSISTANTS_NOT_ENABLED') return new AssistantError('NOT_ENABLED', code);
  return new AssistantError('UNKNOWN', code);
}

async function send(url: string, signal: AbortSignal, owned: Owned, command: Command): Promise<unknown> {
  let answer: { status: number; value: unknown };
  try { answer = await exchange(url, signal, owned, command); }
  catch (error) { if (error instanceof AssistantError || (command.method === 'GET' && signal.aborted)) throw error; throw new AssistantError('UNKNOWN'); }
  if (answer.status !== 200) throw assistantErrorFor(answer.status, answer.value);
  const row = record(answer.value);
  if (!row || !Object.hasOwn(row, 'data') || !record(row.meta)) throw new AssistantError('UNKNOWN');
  return row.data;
}

// Answer checks: the page shows only what has the exact expected shape.
const str = (v: unknown, nullable = false): boolean => (nullable && v === null) || (typeof v === 'string' && v.length <= 2000);
const uuid = (v: unknown, nullable = false): boolean => (nullable && v === null) || (typeof v === 'string' && UUID.test(v));
const count = (v: unknown): boolean => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
function fail(): never { throw new Error('shape'); }
function locations(v: unknown): AssistantLocation[] {
  if (!Array.isArray(v) || v.length > 200) fail();
  return v.map(x => { const r = record(x); if (!r || !uuid(r.schoolId) || !str(r.name)) fail(); return { schoolId: r.schoolId as string, name: r.name as string }; });
}
function activity(v: unknown): AssistantActivity[] {
  if (!Array.isArray(v) || v.length > 100) fail();
  return v.map(x => {
    const r = record(x);
    if (!r || !str(r.at) || !str(r.tool) || !uuid(r.schoolId, true) || !['ALLOWED', 'REFUSED', 'LIMITED'].includes(r.outcome as string) || !str(r.detail, true)) fail();
    return { at: r.at as string, tool: r.tool as string, schoolId: r.schoolId as string | null, outcome: r.outcome as AssistantActivity['outcome'], detail: r.detail as string | null };
  });
}
function connection(v: unknown, withActivity: boolean): AssistantConnection {
  const r = record(v);
  if (!r || !uuid(r.connectionId) || !str(r.label) || !['OAUTH', 'SECRET_LINK'].includes(r.method as string) || !['PENDING', 'ACTIVE', 'DISCONNECTED'].includes(r.status as string)
    || typeof r.allowTasks !== 'boolean' || !count(r.version) || !str(r.clientHost, true) || !str(r.createdAt) || !str(r.lastUsedAt, true) || !str(r.disconnectedAt, true)
    || !(r.disconnectReason === null || ['OWNER', 'CODE_REUSED', 'REFRESH_REUSED', 'REPLACED'].includes(r.disconnectReason as string)) || !count(r.callsToday)) fail();
  return { connectionId: r.connectionId as string, label: r.label as string, method: r.method as AssistantConnection['method'], status: r.status as AssistantConnection['status'],
    allowTasks: r.allowTasks as boolean, version: r.version as number, clientHost: r.clientHost as string | null, createdAt: r.createdAt as string,
    lastUsedAt: r.lastUsedAt as string | null, disconnectedAt: r.disconnectedAt as string | null, disconnectReason: r.disconnectReason as AssistantConnection['disconnectReason'],
    callsToday: r.callsToday as number, locations: locations(r.locations), recentActivity: withActivity ? activity(r.recentActivity) : [] };
}
export function verifyAssistantConnectionsPage(v: unknown): AssistantConnectionsPage {
  const r = record(v), limits = record(r?.limits);
  if (!r || typeof r.enabled !== 'boolean' || !str(r.connectorUrl, true) || !limits || !count(limits.perMinute) || !count(limits.perDay) || !Array.isArray(r.connections) || r.connections.length > 100) fail();
  if (typeof r.connectorUrl === 'string' && !/^https:\/\/[^\s/?#]+\/mcp$/.test(r.connectorUrl)) fail();
  return { enabled: r.enabled, connectorUrl: r.connectorUrl as string | null, ownerLocations: locations(r.ownerLocations),
    limits: { perMinute: limits.perMinute as number, perDay: limits.perDay as number }, connections: r.connections.map(c => connection(c, true)) };
}
export function verifyAssistantConsent(v: unknown): AssistantConsent {
  const r = record(v), c = record(r?.client);
  if (!r || !c || !str(c.name) || !str(c.uri, true) || !['DCR', 'CIMD'].includes(c.registration as string) || !str(c.redirectHost) || !uuid(r.sessionSchoolId)
    || typeof r.issuer !== 'string' || !/^https:\/\/[^\s/?#]+$/.test(r.issuer)) fail();
  return { client: { name: c.name as string, uri: c.uri as string | null, registration: c.registration as 'DCR' | 'CIMD', redirectHost: c.redirectHost as string },
    sessionSchoolId: r.sessionSchoolId as string, locations: locations(r.locations), issuer: r.issuer };
}
const verified = <T>(check: () => T): T => { try { return check(); } catch { throw new AssistantError('UNKNOWN'); } };

export const assistantsApi = {
  /** Connections, owner locations, limits and recent activity at this school. */
  async read(scope: AssistantScope, signal: AbortSignal, owned: Owned): Promise<AssistantConnectionsPage> {
    const value = await send(`${base(scope)}/connections`, signal, owned, { name: ASSISTANT_CONNECTIONS_READ_COMMAND, method: 'GET' });
    return verified(() => verifyAssistantConnectionsPage(value));
  },
  /** A secret address for Grok and others. The address comes back once only (secretShown false on a replay). */
  async createSecretLink(scope: AssistantScope, input: CreateAssistantSecretLinkInput, k: string, signal: AbortSignal, owned: Owned): Promise<CreateAssistantSecretLinkResult> {
    let body: CreateAssistantSecretLinkInput;
    try { body = validateCreateAssistantSecretLink(input); } catch { throw new AssistantError('INVALID'); }
    const value = await send(`${base(scope)}/secret-links`, signal, owned, { name: ASSISTANT_SECRET_LINK_COMMAND, method: 'POST', body: JSON.stringify(body), key: key(k) });
    return verified(() => {
      const r = record(value);
      if (!r || !uuid(r.connectionId) || typeof r.replayed !== 'boolean' || typeof r.secretShown !== 'boolean') fail();
      if (r.secretShown ? typeof r.secretUrl !== 'string' || !/^https:\/\/[^\s/?#]+\/mcp\/s\/hons_[A-Za-z0-9_-]{43}$/.test(r.secretUrl) : r.secretUrl !== null) fail();
      return { connectionId: r.connectionId as string, replayed: r.replayed, secretShown: r.secretShown, secretUrl: r.secretUrl as string | null };
    });
  },
  /** Disconnect, allow or stop task changes, or change a secret address's locations. */
  async manage(scope: AssistantScope, input: ManageAssistantConnectionInput, k: string, signal: AbortSignal, owned: Owned): Promise<AssistantConnection> {
    let body: ManageAssistantConnectionInput;
    try { body = validateManageAssistantConnection(input); } catch { throw new AssistantError('INVALID'); }
    const value = await send(`${base(scope)}/connections/manage`, signal, owned, { name: ASSISTANT_MANAGE_COMMAND, method: 'POST', body: JSON.stringify(body), key: key(k) });
    return verified(() => { const r = record(value); if (!r || r.action !== body.action) fail(); return connection(r.connection, false); });
  },
  /** Who is asking, and which locations this owner may share. `query` is the assistant's authorize query (OAuth names). */
  async consent(scope: AssistantScope, query: Readonly<Record<string, string>>, signal: AbortSignal, owned: Owned): Promise<AssistantConsent> {
    const value = await send(`${base(scope)}/consent/read`, signal, owned, { name: ASSISTANT_CONSENT_READ_COMMAND, method: 'POST', body: JSON.stringify(query) });
    return verified(() => verifyAssistantConsent(value));
  },
  /** Allow: the answer is where to send the browser back to the assistant (with the one-time code). */
  async approve(scope: AssistantScope, input: ApproveAssistantConsentInput, k: string, signal: AbortSignal, owned: Owned): Promise<ApproveAssistantConsentResult> {
    let body: ApproveAssistantConsentInput;
    try { body = validateApproveAssistantConsent(input); } catch { throw new AssistantError('INVALID'); }
    const value = await send(`${base(scope)}/consent/approve`, signal, owned, { name: ASSISTANT_CONSENT_APPROVE_COMMAND, method: 'POST', body: JSON.stringify(body), key: key(k) });
    return verified(() => {
      const r = record(value);
      if (!r || !uuid(r.connectionId) || typeof r.redirectTo !== 'string' || !/^https?:\/\//.test(r.redirectTo)) fail();
      const back = new URL(r.redirectTo);
      if (!back.searchParams.get('code')?.startsWith('honc_')) fail();
      return { connectionId: r.connectionId as string, redirectTo: r.redirectTo };
    });
  },
};
export type AssistantsApi = typeof assistantsApi;

/** Whether a failed command may be sent again with the same key: only when its outcome is not known, or nothing was sent (rate limit). */
export const keepForRetry = (error: unknown) => !(error instanceof AssistantError) || error.kind === 'UNKNOWN' || error.kind === 'RATE';

/**
 * Where Cancel sends the browser: the assistant's own return address (already checked by the consent read) with
 * error=access_denied, the assistant's state and HON's issuer, as OAuth asks.
 */
export function cancelRedirect(redirectUri: string, state: string | null, issuer: string): string | null {
  let url: URL;
  try { url = new URL(redirectUri); } catch { return null; }
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname))) return null;
  url.searchParams.set('error', 'access_denied');
  if (state !== null) url.searchParams.set('state', state);
  url.searchParams.set('iss', issuer);
  return url.toString();
}
