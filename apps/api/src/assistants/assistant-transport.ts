import { raw, type Request, type Response, type NextFunction } from 'express';
import { ASSISTANT_READ_TOOLS, ASSISTANT_TASK_TOOLS } from '@hon/contracts';
import { sharedPublicClientLimit, type PublicClientLimit } from '../schedule/public-client-limit.js';
import { assistantClientName, assistantConfig, assistantSecretHash, newAssistantSecret, pkceChallenge, type AssistantConfig } from './assistant-config.js';
import { emitTelemetry } from '../observability/telemetry.js';

/**
 * 0768 outside AI assistants: HON's connector (MCP, Streamable HTTP with JSON answers) and its OAuth endpoints.
 *
 *   POST /v1/assistant/mcp                    Bearer access token (Claude, ChatGPT)
 *   POST /v1/assistant/mcp/s/<secret>         secret address (Grok and others)
 *   GET  /v1/assistant/oauth/protected-resource, /v1/assistant/oauth/authorization-server   metadata (RFC 9728, RFC 8414)
 *   POST /v1/assistant/oauth/register         dynamic client registration (RFC 7591, public clients)
 *   POST /v1/assistant/oauth/token            authorization_code (PKCE S256) and refresh_token grants
 *
 * The web app rewrites /mcp, /mcp/s/*, /.well-known/oauth-*, /oauth/register and /oauth/token here; /oauth/authorize is the web
 * consent page. Everything answers 404 until HON_ASSISTANT_CONNECT_APPROVED=true. The database proves every credential, the
 * connecting owner at the location and the limits, and logs each tool call; this layer only parses, hashes and formats.
 */
export interface AssistantCalls { runAssistantCall(statement: string, values: unknown[]): Promise<unknown> }
export const MCP_PROTOCOL_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26'] as const;
const SESSION = 'SELECT hon.read_assistant_session($1,$2) AS data';
const TOOL = 'SELECT hon.assistant_tool_call($1,$2,$3,$4::jsonb) AS data';
const REGISTER = 'SELECT hon.register_assistant_oauth_client($1::jsonb,$2::text[]) AS data';
const EXCHANGE = 'SELECT hon.exchange_assistant_oauth_code($1::jsonb) AS data';
const REFRESH = 'SELECT hon.refresh_assistant_oauth_token($1::jsonb) AS data';
const INSTRUCTIONS = 'HON OS school data (read-only unless the owner allowed task changes). Call list_locations first when the '
  + 'connection has several locations and pass location to the other tools. Money is in minor units (cents) per currency; times are school time.';

type Json = Record<string, unknown>;
type Credential = { kind: 'BEARER' | 'SECRET_LINK'; hash: string };

export function assistantTransport(database: AssistantCalls, env: Record<string, string | undefined> = process.env,
  clients: PublicClientLimit = sharedPublicClientLimit()) {
  const json = raw({ type: () => true, limit: 65536, inflate: false });
  return (req: Request, res: Response, next: NextFunction): void => {
    if (!/^\/v1\/assistant(?:\/|$)/i.test(req.path)) { next(); return; }
    const config = assistantConfig(env);
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    if (!config.approved || !config.origin) { res.status(404).json({ error: 'not_found' }); return; }
    const path = req.path;
    if (req.originalUrl.includes('?') && req.method !== 'GET') { res.status(400).json({ error: 'invalid_request' }); return; }
    if (req.method === 'GET' && path === '/v1/assistant/oauth/protected-resource') { res.json(protectedResource(config)); return; }
    if (req.method === 'GET' && path === '/v1/assistant/oauth/authorization-server') { res.json(authorizationServer(config)); return; }
    if (path === '/v1/assistant/mcp' || /^\/v1\/assistant\/mcp\/s\/[A-Za-z0-9_-]{48}$/.test(path)) {
      if (req.method !== 'POST') { res.setHeader('Allow', 'POST'); res.status(405).json({ error: 'method_not_allowed' }); return; }
      if (!originAllowed(req.headers.origin, config)) { res.status(403).json({ error: 'origin_not_allowed' }); return; }
      // 0769: a per-address limit before the database is asked (each connection also has its own 60 a minute in the database).
      const busy = clients.admit('assistant_mcp', req.headers['x-forwarded-for']);
      if (busy) { res.setHeader('Retry-After', String(busy)); res.status(429).json(rpcError(null, -32000, 'Too many requests. Try again shortly.')); return; }
      const credential = credentialOf(req, path);
      if (!credential) { unauthorized(res, config, path !== '/v1/assistant/mcp'); return; }
      readBody(req, res, json, 'application/json', body => { void mcp(database, config, credential, body, res); });
      return;
    }
    if (req.method === 'POST' && path === '/v1/assistant/oauth/register') {
      // 0769: a minute bucket and an hourly bucket per address.
      const wait = clients.admit('assistant_register', req.headers['x-forwarded-for'])
        || clients.admit('assistant_register_hour', req.headers['x-forwarded-for']);
      if (wait) { res.setHeader('Retry-After', String(wait)); res.status(429).json({ error: 'temporarily_unavailable' }); return; }
      readBody(req, res, json, 'application/json', body => { void register(database, config, body, res); });
      return;
    }
    if (req.method === 'POST' && path === '/v1/assistant/oauth/token') {
      const wait = clients.admit('assistant_token', req.headers['x-forwarded-for']);
      if (wait) { res.setHeader('Retry-After', String(wait)); res.status(429).json({ error: 'temporarily_unavailable' }); return; }
      readBody(req, res, json, 'application/x-www-form-urlencoded', body => { void token(database, config, body, res); });
      return;
    }
    res.status(404).json({ error: 'not_found' });
  };
}

export function protectedResource(config: AssistantConfig): Json {
  return { resource: `${config.origin}/mcp`, authorization_servers: [config.origin], scopes_supported: ['school.read', 'tasks.write'],
    bearer_methods_supported: ['header'], resource_name: 'HON OS' };
}
export function authorizationServer(config: AssistantConfig): Json {
  return { issuer: config.origin, authorization_endpoint: `${config.origin}/oauth/authorize`, token_endpoint: `${config.origin}/oauth/token`,
    registration_endpoint: `${config.origin}/oauth/register`, response_types_supported: ['code'], response_modes_supported: ['query'],
    grant_types_supported: ['authorization_code', 'refresh_token'], code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: ['none'], scopes_supported: ['school.read', 'tasks.write'],
    client_id_metadata_document_supported: true, authorization_response_iss_parameter_supported: true };
}

/** Requests from a browser page must come from HON itself or an allowed assistant site (DNS rebinding guard); servers send none. */
function originAllowed(origin: string | undefined, config: AssistantConfig): boolean {
  if (origin === undefined) return true;
  if (origin === config.origin) return true;
  try { const url = new URL(origin); return url.protocol === 'https:' && config.redirectHosts.includes(url.hostname); } catch { return false; }
}

function credentialOf(req: Request, path: string): Credential | null {
  const secret = /^\/v1\/assistant\/mcp\/s\/(.+)$/.exec(path)?.[1];
  if (secret !== undefined) {
    if (req.headers.authorization !== undefined) return null;
    const hash = assistantSecretHash('secret', secret);
    return hash ? { kind: 'SECRET_LINK', hash } : null;
  }
  const header = req.headers.authorization;
  const bearer = typeof header === 'string' ? /^Bearer ([A-Za-z0-9_-]{48})$/.exec(header)?.[1] : undefined;
  const hash = assistantSecretHash('access', bearer);
  return hash ? { kind: 'BEARER', hash } : null;
}

function unauthorized(res: Response, config: AssistantConfig, secretLink: boolean): void {
  if (!secretLink) res.setHeader('WWW-Authenticate', `Bearer resource_metadata="${config.origin}/.well-known/oauth-protected-resource/mcp", scope="school.read"`);
  res.status(401).json({ error: 'invalid_token', error_description: secretLink ? 'This address is not active. Make a new one in HON.' : 'Sign in to HON again.' });
}

function readBody(req: Request, res: Response, parser: ReturnType<typeof raw>, type: string, done: (body: Buffer) => void): void {
  const contentType = (req.headers['content-type'] ?? '').toLowerCase();
  if (!(contentType === type || contentType.startsWith(`${type};`))
    || (req.headers['content-encoding'] !== undefined && req.headers['content-encoding'] !== 'identity')) {
    res.status(415).json({ error: 'invalid_request', error_description: `Send ${type}.` }); return;
  }
  parser(req, res, error => {
    if (error || !Buffer.isBuffer(req.body) || req.body.length === 0) { res.status(400).json({ error: 'invalid_request' }); return; }
    done(req.body);
  });
}

function parseJson(body: Buffer): unknown {
  try { return JSON.parse(new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(body)); } catch { return undefined; }
}

function rpcError(id: unknown, code: number, message: string): Json { return { jsonrpc: '2.0', id: id ?? null, error: { code, message } }; }

async function mcp(database: AssistantCalls, config: AssistantConfig, credential: Credential, body: Buffer, res: Response): Promise<void> {
  try {
    const message = parseJson(body) as Json | undefined;
    if (!message || typeof message !== 'object' || Array.isArray(message) || message.jsonrpc !== '2.0' || typeof message.method !== 'string') {
      res.status(400).json(rpcError(null, -32600, 'Invalid request')); return;
    }
    const id = message.id;
    const isRequest = typeof id === 'string' || (typeof id === 'number' && Number.isSafeInteger(id));
    if (!isRequest) { res.status(202).end(); return; } // a notification (initialized, cancelled, ...): nothing to answer
    const params = (message.params && typeof message.params === 'object' && !Array.isArray(message.params) ? message.params : {}) as Json;
    if (message.method === 'ping') { res.json({ jsonrpc: '2.0', id, result: {} }); return; }
    if (message.method === 'initialize' || message.method === 'tools/list') {
      const session = await database.runAssistantCall(SESSION, [credential.kind, credential.hash]) as Json;
      if (session?.ok !== true) { unauthorized(res, config, credential.kind === 'SECRET_LINK'); return; }
      if (message.method === 'initialize') {
        const asked = params.protocolVersion;
        const protocolVersion = (MCP_PROTOCOL_VERSIONS as readonly unknown[]).includes(asked) ? asked : MCP_PROTOCOL_VERSIONS[0];
        res.json({ jsonrpc: '2.0', id, result: { protocolVersion, capabilities: { tools: { listChanged: false } },
          serverInfo: { name: 'hon-os', title: 'HON OS', version: '1.0.0' }, instructions: INSTRUCTIONS } });
        return;
      }
      // Staff names and task changes are listed only when the owner allowed task changes (the database refuses them otherwise anyway).
      res.json({ jsonrpc: '2.0', id, result: { tools: [
        ...ASSISTANT_READ_TOOLS.map(t => ({ ...t,
          annotations: { title: t.title, readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } })),
        ...(session.allowTasks === true ? ASSISTANT_TASK_TOOLS.map(t => ({ ...t,
          annotations: { title: t.title, readOnlyHint: t.name === 'list_staff', destructiveHint: false, idempotentHint: t.name !== 'create_task', openWorldHint: false } })) : []),
      ] } });
      return;
    }
    if (message.method === 'tools/call') {
      const name = params.name, args = params.arguments ?? {};
      if (typeof name !== 'string' || name.length > 40 || !args || typeof args !== 'object' || Array.isArray(args)) {
        res.json(rpcError(id, -32602, 'Invalid params')); return;
      }
      const answer = await database.runAssistantCall(TOOL, [credential.kind, credential.hash, name, JSON.stringify(args)]) as Json;
      if (answer?.error === 'UNAUTHORIZED') { unauthorized(res, config, credential.kind === 'SECRET_LINK'); return; }
      if (answer?.error === 'TOOL_UNKNOWN') { res.json(rpcError(id, -32602, `Unknown tool: ${name}`)); return; }
      if (answer?.ok === true) {
        const result = { location: answer.location ?? null, ...(answer.result as Json) };
        res.json({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: JSON.stringify(result) }], structuredContent: result, isError: false } });
        return;
      }
      const text = `${String(answer?.error ?? 'REFUSED')}: ${String(answer?.message ?? 'HON refused this call.')}`
        + (typeof answer?.retryAfterSeconds === 'number' ? ` Try again in ${answer.retryAfterSeconds} seconds.` : '');
      res.json({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text }], isError: true } });
      return;
    }
    res.json(rpcError(id, -32601, 'Method not found'));
  } catch (error) {
    emitTelemetry('error', 'assistant.mcp_failed', { component: 'assistants', message: (error as Error)?.message?.slice(0, 120) ?? 'unknown' });
    if (!res.headersSent) res.status(503).json(rpcError(null, -32603, 'HON is unavailable. Try again shortly.'));
  }
}

/** RFC 7591 for public clients: client_name and redirect_uris are used; anything else is ignored; no client secret is issued. */
async function register(database: AssistantCalls, config: AssistantConfig, body: Buffer, res: Response): Promise<void> {
  try {
    const meta = parseJson(body) as Json | undefined;
    if (!meta || typeof meta !== 'object' || Array.isArray(meta)) { res.status(400).json({ error: 'invalid_client_metadata' }); return; }
    const name = (typeof meta.client_name === 'string' ? assistantClientName(meta.client_name) : '') || 'AI assistant';
    const answer = await database.runAssistantCall(REGISTER, [JSON.stringify({ kind: 'DCR', clientId: null, clientName: name,
      clientUri: typeof meta.client_uri === 'string' ? meta.client_uri : null, redirectUris: meta.redirect_uris ?? null }), config.redirectHosts]) as Json;
    if (answer?.ok !== true) {
      res.status(answer?.error === 'temporarily_unavailable' ? 503 : 400).json({ error: answer?.error ?? 'invalid_client_metadata',
        error_description: 'Return addresses must be https on an allowed assistant site, or http://localhost.' });
      return;
    }
    res.status(201).json({ client_id: answer.clientId, client_name: answer.clientName, redirect_uris: answer.redirectUris,
      client_id_issued_at: answer.issuedAt, token_endpoint_auth_method: 'none', grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'] });
  } catch (error) {
    emitTelemetry('error', 'assistant.register_failed', { component: 'assistants', message: (error as Error)?.message?.slice(0, 120) ?? 'unknown' });
    if (!res.headersSent) res.status(503).json({ error: 'temporarily_unavailable' });
  }
}

async function token(database: AssistantCalls, config: AssistantConfig, body: Buffer, res: Response): Promise<void> {
  try {
    let form: URLSearchParams;
    try { form = new URLSearchParams(new TextDecoder('utf-8', { fatal: true }).decode(body)); } catch { res.status(400).json({ error: 'invalid_request' }); return; }
    const seen = new Set<string>();
    for (const key of form.keys()) { if (seen.has(key)) { res.status(400).json({ error: 'invalid_request' }); return; } seen.add(key); }
    const get = (k: string) => form.get(k) ?? undefined;
    const resource = get('resource');
    if (resource !== undefined && resource !== `${config.origin}/mcp` && resource !== config.origin) { res.status(400).json({ error: 'invalid_target' }); return; }
    const clientId = get('client_id');
    if (!clientId || clientId.length > 500) { res.status(401).json({ error: 'invalid_client' }); return; }
    const access = newAssistantSecret('access'), refresh = newAssistantSecret('refresh');
    const accessHash = assistantSecretHash('access', access)!, refreshHash = assistantSecretHash('refresh', refresh)!;
    let answer: Json;
    if (get('grant_type') === 'authorization_code') {
      const codeHash = assistantSecretHash('code', get('code')), challenge = pkceChallenge(get('code_verifier')), redirectUri = get('redirect_uri');
      if (!codeHash || !challenge || !redirectUri) { res.status(400).json({ error: 'invalid_grant' }); return; }
      answer = await database.runAssistantCall(EXCHANGE, [JSON.stringify({ codeHash, clientId, redirectUri, verifierChallenge: challenge, accessHash, refreshHash })]) as Json;
    } else if (get('grant_type') === 'refresh_token') {
      const oldHash = assistantSecretHash('refresh', get('refresh_token'));
      if (!oldHash) { res.status(400).json({ error: 'invalid_grant' }); return; }
      answer = await database.runAssistantCall(REFRESH, [JSON.stringify({ refreshHash: oldHash, clientId, accessHash, newRefreshHash: refreshHash })]) as Json;
    } else { res.status(400).json({ error: 'unsupported_grant_type' }); return; }
    if (answer?.ok !== true) { res.status(400).json({ error: answer?.error === 'invalid_request' ? 'invalid_request' : 'invalid_grant' }); return; }
    res.setHeader('Pragma', 'no-cache');
    res.json({ access_token: access, token_type: 'Bearer', expires_in: answer.expiresIn, refresh_token: refresh, scope: answer.scope });
  } catch (error) {
    emitTelemetry('error', 'assistant.token_failed', { component: 'assistants', message: (error as Error)?.message?.slice(0, 120) ?? 'unknown' });
    if (!res.headersSent) res.status(503).json({ error: 'temporarily_unavailable' });
  }
}
