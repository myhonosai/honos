import { BadRequestException, ConflictException, ForbiddenException, HttpException, Injectable, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import type {
  ApproveAssistantConsentInput, ApproveAssistantConsentResult, AssistantAuthorizeRequest, AssistantConnectionsPage, AssistantConsent,
  CreateAssistantSecretLinkInput, CreateAssistantSecretLinkResult, ManageAssistantConnectionInput, ManageAssistantConnectionResult,
} from '@hon/contracts';
import { RuntimeDatabaseService } from '../foundation/runtime-database.service.js';
import { assistantClientName, assistantConfig, assistantSecretHash, newAssistantSecret, type AssistantConfig } from './assistant-config.js';

/** The verified signed-in human at the school in use; the route ids are never authority (the database proves the owner role). */
export interface AssistantOwnerContext {
  organizationId: string; schoolId: string; principalId: string; principalType: 'HUMAN_USER'; requestId: string; correlationId: string;
  idempotencyKey: string; source: 'HUMAN_UI'; externalSubject: string;
}
const HUMAN_SETTINGS = "SELECT set_config('app.hon_source','HUMAN_UI',true),set_config('app.hon_external_subject',$1,true),set_config('app.hon_action_request_id','',true),set_config('app.hon_delegated_by_principal_id','',true)";
const LIMITS = "SET LOCAL statement_timeout='15s'; SET LOCAL lock_timeout='5s'; SET LOCAL log_parameter_max_length_on_error=0";

export function translateAssistantOwnerError(error: unknown): never {
  if (error instanceof HttpException) throw error;
  const sqlState = (error as { code?: string })?.code ?? '';
  const message = (error as { message?: string })?.message ?? '';
  if (sqlState === '42501') throw new ForbiddenException({ code: 'ASSISTANT_OWNER_REQUIRED' });
  if (message === 'ASSISTANT_VERSION_CONFLICT') throw new ConflictException({ code: 'VERSION_CONFLICT' });
  if (message === 'ASSISTANT_KEY_REUSED') throw new ConflictException({ code: 'IDEMPOTENCY_KEY_REUSED' });
  if (message === 'ASSISTANT_NO_CHANGE') throw new ConflictException({ code: 'NO_CHANGE' });
  if (message === 'ASSISTANT_SIGN_IN_AGAIN') throw new ConflictException({ code: 'SIGN_IN_AGAIN' });
  if (message === 'ASSISTANT_CONNECTION_DISCONNECTED') throw new ConflictException({ code: 'ALREADY_DISCONNECTED' });
  if (message === 'ASSISTANT_CONNECTION_LIMIT') throw new ConflictException({ code: 'CONNECTION_LIMIT' });
  if (message === 'ASSISTANT_CONNECTION_NOT_FOUND') throw new NotFoundException({ code: 'CONNECTION_NOT_FOUND' });
  if (message === 'ASSISTANT_CLIENT_UNKNOWN') throw new NotFoundException({ code: 'CLIENT_UNKNOWN' });
  if (sqlState === '55P03' || sqlState === '40P01') throw new ConflictException({ code: 'ASSISTANT_BUSY', outcome: 'NOT_SUBMITTED' });
  if (['22023', '22P02'].includes(sqlState)) throw new BadRequestException({ code: 'VALIDATION_FAILED' });
  throw new ServiceUnavailableException({ code: 'ASSISTANTS_UNAVAILABLE' });
}

export type MetadataFetch = (url: string, init: { signal: AbortSignal; redirect: 'error'; headers: Record<string, string> }) => Promise<{ ok: boolean; status: number; text(): Promise<string> }>;

/**
 * Owner page and consent page for outside AI assistants (0768). Each call runs one SECURITY DEFINER function that re-proves the
 * signed-in human and a live OWNER grant at every location named. Secrets are made here and only their hashes reach the database.
 */
@Injectable()
export class AssistantOwnerService {
  constructor(private readonly database: RuntimeDatabaseService) {}
  /** Replaceable in tests; production uses the global fetch. */
  fetchMetadata: MetadataFetch = (url, init) => fetch(url, init);
  env: Record<string, string | undefined> = process.env;

  async read(context: AssistantOwnerContext): Promise<AssistantConnectionsPage> {
    const config = assistantConfig(this.env);
    const data = await this.run(context, true, async c => (await c.query<{ data: AssistantConnectionsPage }>('SELECT hon.read_assistant_connections($1) AS data', [context.externalSubject])).rows[0]!.data);
    return { ...data, enabled: config.approved, connectorUrl: config.approved ? `${config.origin}/mcp` : null };
  }

  async createSecretLink(context: AssistantOwnerContext, input: CreateAssistantSecretLinkInput): Promise<CreateAssistantSecretLinkResult> {
    const config = this.requireApproved();
    const secret = newAssistantSecret('secret');
    const result = await this.run(context, false, async c => (await c.query<{ data: { connectionId: string; replayed: boolean; secretShown: boolean } }>(
      'SELECT hon.create_assistant_secret_link($1,$2::jsonb,$3,$4,$5,$6) AS data',
      [context.externalSubject, JSON.stringify(input), assistantSecretHash('secret', secret), context.idempotencyKey, context.requestId, context.correlationId])).rows[0]!.data);
    return { ...result, secretUrl: result.secretShown ? `${config.origin}/mcp/s/${secret}` : null };
  }

  manage(context: AssistantOwnerContext, input: ManageAssistantConnectionInput): Promise<ManageAssistantConnectionResult> {
    return this.run(context, false, async c => (await c.query<{ data: ManageAssistantConnectionResult }>('SELECT hon.manage_assistant_connection($1,$2::jsonb,$3,$4,$5) AS data',
      [context.externalSubject, JSON.stringify(input), context.idempotencyKey, context.requestId, context.correlationId])).rows[0]!.data);
  }

  async consent(context: AssistantOwnerContext, request: AssistantAuthorizeRequest): Promise<AssistantConsent> {
    const config = this.requireApproved();
    this.checkResource(config, request);
    const read = () => this.run(context, true, async c => (await c.query<{ data: Omit<AssistantConsent, 'issuer'> }>('SELECT hon.read_assistant_consent($1,$2::jsonb) AS data',
      [context.externalSubject, JSON.stringify({ clientId: request.clientId, redirectUri: request.redirectUri })])).rows[0]!.data);
    // The database proves the owner before it looks up the client, so a metadata document is fetched only for a proven owner,
    // and only when HON does not know the client or this return address yet.
    let data: Omit<AssistantConsent, 'issuer'>;
    try { data = await read(); } catch (error) {
      if (!(error instanceof NotFoundException) || !(await this.registerMetadataDocument(config, request.clientId))) throw error;
      data = await read();
    }
    return { ...data, issuer: config.origin! };
  }

  async approve(context: AssistantOwnerContext, input: ApproveAssistantConsentInput): Promise<ApproveAssistantConsentResult> {
    const config = this.requireApproved();
    this.checkResource(config, input.request);
    const code = newAssistantSecret('code');
    const r = input.request;
    const data = await this.run(context, false, async c => (await c.query<{ data: { connectionId: string; replayed: boolean } }>(
      'SELECT hon.approve_assistant_consent($1,$2::jsonb,$3,$4,$5,$6) AS data',
      [context.externalSubject, JSON.stringify({ clientId: r.clientId, redirectUri: r.redirectUri, codeChallenge: r.codeChallenge, schoolIds: input.schoolIds,
        allowTasks: input.allowTasks }), assistantSecretHash('code', code), context.idempotencyKey, context.requestId, context.correlationId])).rows[0]!.data);
    if (data.replayed) throw new ConflictException({ code: 'START_AGAIN' });
    const to = new URL(r.redirectUri);
    to.searchParams.set('code', code);
    if (r.state !== null) to.searchParams.set('state', r.state);
    to.searchParams.set('iss', config.origin!);
    return { connectionId: data.connectionId, redirectTo: to.toString() };
  }

  private requireApproved(): AssistantConfig {
    const config = assistantConfig(this.env);
    if (!config.approved) throw new ServiceUnavailableException({ code: 'ASSISTANTS_NOT_ENABLED' });
    return config;
  }

  /** RFC 8707: a resource, when named, must be HON's connector. */
  private checkResource(config: AssistantConfig, request: AssistantAuthorizeRequest): void {
    if (request.resource !== null && request.resource !== `${config.origin}/mcp` && request.resource !== config.origin) {
      throw new BadRequestException({ code: 'INVALID_TARGET' });
    }
  }

  /**
   * A client id that is an https address on an allowed assistant host is a Client ID Metadata Document: fetch it (5 seconds, 16 KiB,
   * no redirects), check it names itself, and register or refresh it. Any other address is left to the database, which refuses it.
   */
  private async registerMetadataDocument(config: AssistantConfig, clientId: string): Promise<boolean> {
    let url: URL;
    try { url = new URL(clientId); } catch { return false; }
    if (url.protocol !== 'https:' || !config.redirectHosts.includes(url.hostname) || url.username || url.password || url.hash || url.port) return false;
    let doc: Record<string, unknown>;
    try {
      const answer = await this.fetchMetadata(url.toString(), { signal: AbortSignal.timeout(5000), redirect: 'error', headers: { accept: 'application/json' } });
      const text = answer.ok ? await answer.text() : '';
      if (!text || text.length > 16384) return false;
      doc = JSON.parse(text) as Record<string, unknown>;
    } catch { return false; }
    if (!doc || typeof doc !== 'object' || doc.client_id !== clientId || typeof doc.client_name !== 'string' || !Array.isArray(doc.redirect_uris)) return false;
    const auth = doc.token_endpoint_auth_method;
    if (auth !== undefined && auth !== 'none') return false;
    let answer: unknown;
    try {
      answer = await this.database.runAssistantCall('SELECT hon.register_assistant_oauth_client($1::jsonb,$2::text[]) AS data', [JSON.stringify({ kind: 'CIMD', clientId,
      clientName: assistantClientName(doc.client_name) || 'AI assistant',
      clientUri: typeof doc.client_uri === 'string' ? doc.client_uri : null, redirectUris: doc.redirect_uris }), config.redirectHosts]);
    } catch (error) { return translateAssistantOwnerError(error); }
    return (answer as { ok?: unknown } | null)?.ok === true;
  }

  private async run<T>(context: AssistantOwnerContext, readOnly: boolean, work: (client: PoolClient) => Promise<T>): Promise<T> {
    const subject = context.externalSubject;
    if (context.principalType !== 'HUMAN_USER' || context.source !== 'HUMAN_UI' || typeof subject !== 'string' || !subject || subject.trim() !== subject || subject.length > 200) {
      throw new ForbiddenException({ code: 'ASSISTANT_OWNER_REQUIRED' });
    }
    const body = async (client: PoolClient) => { await client.query(LIMITS); await client.query(HUMAN_SETTINGS, [subject]); return work(client); };
    try {
      return await (readOnly ? this.database.withTenantReadOnlyTransaction(context, body) : this.database.withTenantTransaction(context, body));
    } catch (error) { return translateAssistantOwnerError(error); }
  }
}

/** The context from the verified session: the route school must be one the person works at (the database proves the owner role). */
export async function assistantOwnerContext(database: RuntimeDatabaseService, externalSubject: string | undefined, organizationId: string,
  schoolId: string, idempotencyKey: string): Promise<AssistantOwnerContext> {
  if (!externalSubject) throw new ForbiddenException('HON identity context is missing.');
  const scope = await database.resolveAuthorizedScope(externalSubject, schoolId, 'reporting.view');
  if (!scope || scope.organizationId.toLowerCase() !== organizationId.toLowerCase() || scope.schoolId.toLowerCase() !== schoolId.toLowerCase()) {
    throw new ForbiddenException({ code: 'ASSISTANT_OWNER_REQUIRED' });
  }
  const requestId = randomUUID();
  return { organizationId: scope.organizationId, schoolId: scope.schoolId, principalId: scope.principalId, principalType: 'HUMAN_USER', requestId,
    correlationId: requestId, idempotencyKey, source: 'HUMAN_UI', externalSubject };
}
