import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes } from 'node:crypto';
import { configuredPublicOrigin } from '@hon/auth';
import { CANVA_DESIGN_ID, CANVA_LIMITS, CANVA_SCOPES, canvaDownloadUrlOk, canvaEditUrlOk, type CanvaImportType } from '@hon/contracts';

/**
 * Canva Connect API (0721, C1a): the one HON Canva integration acting for ONE person with their own Canva account.
 * OAuth 2.0 authorization code grant with PKCE (S256). Nothing here runs unless HON_CANVA_APPROVED=true and a Canva app,
 * a vault key and HON_PUBLIC_ORIGIN are configured. Canva answers are checked field by field; anything unexpected is
 * INVALID_RESPONSE and nothing is assumed.
 */
export const CANVA_API = 'https://api.canva.com/rest/v1';
export const CANVA_AUTHORIZE = 'https://www.canva.com/api/oauth/authorize';
/** The web page Canva sends the person back to (C1b); it posts the code and state to the school-scoped API. */
export const CANVA_CALLBACK_PATH = '/canva-callback';

export type CanvaFailure = 'REFUSED' | 'TOKEN_REVOKED' | 'RATE_LIMITED' | 'INVALID_RESPONSE' | 'UNAVAILABLE' | 'TIMED_OUT' | 'IMPORT_FAILED' | 'EXPORT_FAILED';
export class CanvaProviderError extends Error { constructor(readonly failure: CanvaFailure) { super(`CANVA_${failure}`); } }

export interface CanvaTokens { accessToken: string; refreshToken: string; accessExpiresAt: string; scopes: string }
export interface CanvaUser { userId: string; teamId: string | null; displayName: string | null }
export interface CanvaImported { canvaDesignId: string; editUrl: string }
export interface CanvaAdapter {
  exchange(code: string, verifier: string, redirectUri: string): Promise<CanvaTokens>;
  refresh(refreshToken: string): Promise<CanvaTokens>;
  me(accessToken: string): Promise<CanvaUser>;
  importDesign(accessToken: string, file: Buffer, type: CanvaImportType, title: string): Promise<CanvaImported>;
  exportDesign(accessToken: string, canvaDesignId: string, format: 'pdf' | 'png'): Promise<string[]>;
}

// ---------------------------------------------------------------------------------------------------------------------
// Vault: the token pair sealed with AES-256-GCM, bound to the connection and the Canva user (authenticated data), and the
// PKCE verifier derived from the OAuth state so it is never stored.

export interface CanvaSealedPair { accessToken: string; refreshToken: string; accessExpiresAt: string }
export interface CanvaBinding { connectionId: string; canvaUserId: string }
const KEY_ID = /^[a-z0-9-]{1,40}$/;
const TOKEN = /^[\x21-\x7e]{1,4096}$/;
const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const SEALED = /^v1\.([A-Za-z0-9_-]{16})\.([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]{22})$/;
function refuse(): never { throw new Error('CANVA_VAULT_REFUSED'); }
const instant = (v: unknown): v is string => typeof v === 'string' && INSTANT.test(v) && new Date(v).toISOString() === v;
function pairOk(v: unknown): v is CanvaSealedPair {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return false;
  const r = v as Record<string, unknown>;
  return Object.keys(r).sort().join(',') === 'accessExpiresAt,accessToken,refreshToken' && typeof r.accessToken === 'string' && TOKEN.test(r.accessToken)
    && typeof r.refreshToken === 'string' && TOKEN.test(r.refreshToken) && instant(r.accessExpiresAt);
}
const aad = (b: CanvaBinding, keyId: string) => Buffer.from(`hon-canva-credential:v1:${keyId}:${b.connectionId.toLowerCase()}:${b.canvaUserId}`, 'utf8');

export class CanvaVault {
  constructor(private readonly key: Buffer, readonly keyId: string) { if (key.length !== 32 || !KEY_ID.test(keyId)) refuse(); }
  seal(binding: CanvaBinding, pair: CanvaSealedPair): string {
    if (!pairOk(pair)) refuse();
    const iv = randomBytes(12), cipher = createCipheriv('aes-256-gcm', this.key, iv);
    cipher.setAAD(aad(binding, this.keyId));
    const body = Buffer.concat([cipher.update(JSON.stringify({ accessToken: pair.accessToken, refreshToken: pair.refreshToken, accessExpiresAt: pair.accessExpiresAt }), 'utf8'), cipher.final()]);
    const sealed = `v1.${iv.toString('base64url')}.${body.toString('base64url')}.${cipher.getAuthTag().toString('base64url')}`;
    if (sealed.length > 8100) refuse();
    return sealed;
  }
  open(binding: CanvaBinding, keyId: string, sealed: string): CanvaSealedPair {
    const parts = typeof sealed === 'string' && sealed.length <= 8100 ? SEALED.exec(sealed) : null;
    if (keyId !== this.keyId || !parts) refuse();
    try {
      const decipher = createDecipheriv('aes-256-gcm', this.key, Buffer.from(parts[1]!, 'base64url'));
      decipher.setAAD(aad(binding, keyId));
      decipher.setAuthTag(Buffer.from(parts[3]!, 'base64url'));
      const value: unknown = JSON.parse(Buffer.concat([decipher.update(Buffer.from(parts[2]!, 'base64url')), decipher.final()]).toString('utf8'));
      if (!pairOk(value)) refuse();
      return value;
    } catch { return refuse(); }
  }
  /** The PKCE verifier for one OAuth state (43 base64url characters, RFC 7636), derived so it is never stored. */
  verifier(state: string): string { return createHmac('sha256', this.key).update(`canva-pkce:v1:${state}`, 'utf8').digest('base64url'); }
}
export const canvaStateHash = (state: string) => createHash('sha256').update(state, 'utf8').digest('hex');
export const canvaChallenge = (verifier: string) => createHash('sha256').update(verifier, 'ascii').digest('base64url');

export function canvaAuthorizeUrl(input: { clientId: string; redirectUri: string; state: string; challenge: string }): string {
  const q = new URLSearchParams({ response_type: 'code', client_id: input.clientId, redirect_uri: input.redirectUri, scope: CANVA_SCOPES.join(' '),
    state: input.state, code_challenge: input.challenge, code_challenge_method: 's256' });
  return `${CANVA_AUTHORIZE}?${q.toString()}`;
}

// ---------------------------------------------------------------------------------------------------------------------
// Parsing: closed shapes, bounded values.

function bad(): never { throw new CanvaProviderError('INVALID_RESPONSE'); }
function obj(v: unknown): Record<string, unknown> { if (!v || typeof v !== 'object' || Array.isArray(v)) bad(); return v as Record<string, unknown>; }
const ID = /^[A-Za-z0-9_-]{1,100}$/;
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f]/g;
function tokens(v: unknown, previousRefresh: string | null, now: number): CanvaTokens {
  const r = obj(v);
  const access = r.access_token, refresh = r.refresh_token ?? previousRefresh, expires = r.expires_in, scope = r.scope;
  if (typeof access !== 'string' || !TOKEN.test(access) || typeof refresh !== 'string' || !TOKEN.test(refresh)
    || !Number.isSafeInteger(expires) || (expires as number) < 60 || (expires as number) > 86_400) bad();
  const scopes = typeof scope === 'string' ? scope.trim().split(/\s+/).filter(Boolean).sort().join(' ') : [...CANVA_SCOPES].sort().join(' ');
  if (!/^[a-z_:]{1,60}( [a-z_:]{1,60}){0,19}$/.test(scopes)) bad();
  return { accessToken: access, refreshToken: refresh, accessExpiresAt: new Date(now + (expires as number) * 1000 - 30_000).toISOString(), scopes };
}

/** The configured Canva integration, or null (Canva is then simply not offered). */
export interface CanvaApp { clientId: string; redirectUri: string; vault: CanvaVault; adapter: CanvaAdapter }
export const CANVA_APP = Symbol('CANVA_APP');
type Env = Record<string, string | undefined>;
/** The 32-byte vault key from standard or URL-safe base64, padded or not (Render's "Generate" is accepted either way). */
function vaultKey(encoded: string): Buffer | null {
  const v = encoded.trim();
  if (!/^[A-Za-z0-9+/_-]{43}={0,1}$/.test(v)) return null;
  const key = Buffer.from(v.replace(/=$/, '').replace(/-/g, '+').replace(/_/g, '/') + '=', 'base64');
  return key.length === 32 ? key : null;
}

/**
 * The names (never the values) of the Canva settings the server cannot use. Empty means Canva is configured. When
 * HON_CANVA_APPROVED is not exactly "true", only that name is reported: Canva is meant to be off.
 */
export function canvaSetupProblems(env: Env = process.env): string[] {
  if (env.HON_CANVA_APPROVED?.trim() !== 'true') return ['HON_CANVA_APPROVED'];
  const problems: string[] = [];
  let origin: string | undefined;
  try { origin = configuredPublicOrigin(env); } catch { origin = undefined; }
  if (!origin) problems.push('HON_PUBLIC_ORIGIN');
  if (!/^[A-Za-z0-9_-]{8,128}$/.test(env.HON_CANVA_CLIENT_ID?.trim() ?? '')) problems.push('HON_CANVA_CLIENT_ID');
  const secret = env.HON_CANVA_CLIENT_SECRET?.trim() ?? '';
  if (secret.length < 16 || secret.length > 512 || /\s/.test(secret)) problems.push('HON_CANVA_CLIENT_SECRET');
  if (!vaultKey(env.HON_CANVA_VAULT_KEY ?? '')) problems.push('HON_CANVA_VAULT_KEY');
  if (!KEY_ID.test(env.HON_CANVA_VAULT_KEY_ID?.trim() ?? '')) problems.push('HON_CANVA_VAULT_KEY_ID');
  return problems;
}

export function canvaAppFromEnvironment(env: Env = process.env, send: typeof fetch = (...a) => fetch(...a),
  log: (line: string) => void = () => undefined): CanvaApp | null {
  const problems = canvaSetupProblems(env);
  if (problems.length) {
    if (problems[0] !== 'HON_CANVA_APPROVED') log(`Canva is off: these settings are missing or not in the expected shape: ${problems.join(', ')}`);
    return null;
  }
  const clientId = env.HON_CANVA_CLIENT_ID!.trim(), clientSecret = env.HON_CANVA_CLIENT_SECRET!.trim(), keyId = env.HON_CANVA_VAULT_KEY_ID!.trim();
  const origin = configuredPublicOrigin(env)!, key = vaultKey(env.HON_CANVA_VAULT_KEY!)!;
  log('Canva is on.');
  return Object.freeze({ clientId, redirectUri: `${origin}${CANVA_CALLBACK_PATH}`, vault: new CanvaVault(key, keyId), adapter: new HttpCanvaAdapter(clientId, clientSecret, send) });
}

const wait = (ms: number) => new Promise<void>(resolve => { const t = setTimeout(resolve, ms); t.unref?.(); });

export class HttpCanvaAdapter implements CanvaAdapter {
  constructor(private readonly clientId: string, private readonly clientSecret: string, private readonly send: typeof fetch,
    private readonly sleep: (ms: number) => Promise<void> = wait, private readonly now: () => number = Date.now) {}

  private async call(path: string, init: RequestInit & { timeoutMs?: number }): Promise<unknown> {
    let response: Response;
    try {
      response = await this.send(`${CANVA_API}${path}`, { ...init, redirect: 'error', signal: AbortSignal.timeout(init.timeoutMs ?? 20_000) });
    } catch (error) { throw new CanvaProviderError((error as { name?: string })?.name === 'TimeoutError' ? 'TIMED_OUT' : 'UNAVAILABLE'); }
    const text = await response.text().catch(() => '');
    if (text.length > 262_144) bad();
    if (response.status === 429) throw new CanvaProviderError('RATE_LIMITED');
    if (response.status === 401) throw new CanvaProviderError('TOKEN_REVOKED');
    if (response.status >= 500) throw new CanvaProviderError('UNAVAILABLE');
    if (response.status < 200 || response.status >= 300) throw new CanvaProviderError(path === '/oauth/token' && response.status === 400 ? 'TOKEN_REVOKED' : 'REFUSED');
    try { return JSON.parse(text); } catch { return bad(); }
  }
  private token(form: Record<string, string>): Promise<unknown> {
    return this.call('/oauth/token', { method: 'POST', headers: { Authorization: `Basic ${Buffer.from(`${this.clientId}:${this.clientSecret}`).toString('base64')}`,
      'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' }, body: new URLSearchParams(form).toString() });
  }
  async exchange(code: string, verifier: string, redirectUri: string): Promise<CanvaTokens> {
    return tokens(await this.token({ grant_type: 'authorization_code', code, code_verifier: verifier, redirect_uri: redirectUri }), null, this.now());
  }
  async refresh(refreshToken: string): Promise<CanvaTokens> {
    // Canva may hand out a new refresh token each time; the old one is then spent, so the new pair is stored at once.
    return tokens(await this.token({ grant_type: 'refresh_token', refresh_token: refreshToken }), refreshToken, this.now());
  }
  private auth(accessToken: string) { return { Authorization: `Bearer ${accessToken}`, Accept: 'application/json' }; }
  async me(accessToken: string): Promise<CanvaUser> {
    const me = obj(obj(await this.call('/users/me', { method: 'GET', headers: this.auth(accessToken) })).team_user);
    if (typeof me.user_id !== 'string' || !ID.test(me.user_id) || !(me.team_id === undefined || me.team_id === null || (typeof me.team_id === 'string' && ID.test(me.team_id)))) bad();
    let displayName: string | null = null;
    try {
      const profile = obj(obj(await this.call('/users/me/profile', { method: 'GET', headers: this.auth(accessToken) })).profile);
      if (typeof profile.display_name === 'string') displayName = [...profile.display_name.replace(CONTROL, ' ').trim()].slice(0, 120).join('').trim() || null;
    } catch { displayName = null; /* the name is optional; the connection does not depend on it */ }
    return { userId: me.user_id, teamId: typeof me.team_id === 'string' ? me.team_id : null, displayName };
  }
  async importDesign(accessToken: string, file: Buffer, type: CanvaImportType, title: string): Promise<CanvaImported> {
    if (file.length < 1 || file.length > CANVA_LIMITS.fileBytes) throw new CanvaProviderError('REFUSED');
    const metadata = JSON.stringify({ title_base64: Buffer.from([...title].slice(0, CANVA_LIMITS.title).join(''), 'utf8').toString('base64'), mime_type: type });
    const started = obj(obj(await this.call('/imports', { method: 'POST', timeoutMs: 120_000,
      headers: { ...this.auth(accessToken), 'Content-Type': 'application/octet-stream', 'Import-Metadata': metadata }, body: new Uint8Array(file) })).job);
    let job = started;
    for (let attempt = 0; attempt < 30; attempt += 1) {
      if (typeof job.id !== 'string' || !ID.test(job.id)) bad();
      if (job.status === 'failed') throw new CanvaProviderError('IMPORT_FAILED');
      if (job.status === 'success') {
        const designs = obj(job.result).designs;
        if (!Array.isArray(designs) || designs.length < 1) bad();
        const design = obj(designs[0]), urls = obj(design.urls);
        if (typeof design.id !== 'string' || !CANVA_DESIGN_ID.test(design.id) || !canvaEditUrlOk(urls.edit_url)) bad();
        return { canvaDesignId: design.id, editUrl: urls.edit_url };
      }
      if (job.status !== 'in_progress') bad();
      await this.sleep(Math.min(1000 * (attempt + 1), 4000));
      job = obj(obj(await this.call(`/imports/${job.id}`, { method: 'GET', headers: this.auth(accessToken) })).job);
    }
    throw new CanvaProviderError('TIMED_OUT');
  }
  async exportDesign(accessToken: string, canvaDesignId: string, format: 'pdf' | 'png'): Promise<string[]> {
    if (!CANVA_DESIGN_ID.test(canvaDesignId)) throw new CanvaProviderError('REFUSED');
    let job = obj(obj(await this.call('/exports', { method: 'POST', headers: { ...this.auth(accessToken), 'Content-Type': 'application/json' },
      body: JSON.stringify({ design_id: canvaDesignId, format: { type: format } }) })).job);
    for (let attempt = 0; attempt < 30; attempt += 1) {
      if (typeof job.id !== 'string' || !ID.test(job.id)) bad();
      if (job.status === 'failed') throw new CanvaProviderError('EXPORT_FAILED');
      if (job.status === 'success') {
        const urls = job.urls;
        if (!Array.isArray(urls) || urls.length < 1 || urls.length > CANVA_LIMITS.exportUrls || !urls.every(canvaDownloadUrlOk)) bad();
        return [...urls] as string[];
      }
      if (job.status !== 'in_progress') bad();
      await this.sleep(Math.min(1000 * (attempt + 1), 4000));
      job = obj(obj(await this.call(`/exports/${job.id}`, { method: 'GET', headers: this.auth(accessToken) })).job);
    }
    throw new CanvaProviderError('TIMED_OUT');
  }
}

/** A counted in-memory Canva for tests only: never reachable from configuration. */
export class FakeCanva implements CanvaAdapter {
  calls: string[] = []; mode: 'OK' | 'REVOKED' | 'IMPORT_FAILED' = 'OK'; private n = 0; readonly issued = new Map<string, string>();
  constructor(readonly userId = 'UAFakeUser1', readonly teamId: string | null = 'BAFakeTeam1', readonly displayName: string | null = 'Synthetic Canva User') {}
  private pair(): CanvaTokens {
    this.n += 1;
    return { accessToken: `fake-access-${this.n}-${randomBytes(6).toString('hex')}`, refreshToken: `fake-refresh-${this.n}-${randomBytes(6).toString('hex')}`,
      accessExpiresAt: new Date(Date.now() + 3_600_000).toISOString(), scopes: [...CANVA_SCOPES].sort().join(' ') };
  }
  async exchange(code: string, verifier: string, redirectUri: string): Promise<CanvaTokens> {
    this.calls.push('exchange'); this.issued.set('verifier', verifier); this.issued.set('redirect', redirectUri);
    if (code === 'refused-code') throw new CanvaProviderError('TOKEN_REVOKED');
    return this.pair();
  }
  async refresh(_refreshToken: string): Promise<CanvaTokens> {
    this.calls.push('refresh');
    if (this.mode === 'REVOKED') throw new CanvaProviderError('TOKEN_REVOKED');
    return this.pair();
  }
  async me(_accessToken: string): Promise<CanvaUser> { this.calls.push('me'); return { userId: this.userId, teamId: this.teamId, displayName: this.displayName }; }
  async importDesign(accessToken: string, file: Buffer, _type: CanvaImportType, _title: string): Promise<CanvaImported> {
    this.calls.push('import');
    if (this.mode === 'REVOKED') throw new CanvaProviderError('TOKEN_REVOKED');
    if (this.mode === 'IMPORT_FAILED') throw new CanvaProviderError('IMPORT_FAILED');
    if (!accessToken.startsWith('fake-access-') || file.length < 1) bad();
    const id = `DAF${randomBytes(6).toString('hex')}`;
    return { canvaDesignId: id, editUrl: `https://www.canva.com/design/${id}/edit` };
  }
  async exportDesign(_accessToken: string, canvaDesignId: string, format: 'pdf' | 'png'): Promise<string[]> {
    this.calls.push('export');
    if (this.mode === 'REVOKED') throw new CanvaProviderError('TOKEN_REVOKED');
    return [`https://export-download.canva.com/${canvaDesignId}/1.${format}`];
  }
}
