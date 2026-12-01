import { BadRequestException, ConflictException, ForbiddenException, HttpException, HttpStatus, Inject, Injectable, NotFoundException, Optional, ServiceUnavailableException } from '@nestjs/common';
import { randomBytes, randomUUID } from 'node:crypto';
import { CANVA_LIMITS, verifyCanvaConnectStart, verifyCanvaExport, verifyCanvaLink, verifyCanvaStatus, type CanvaConnectStart, type CanvaExport, type CanvaImportType, type CanvaLinkView, type CanvaStatus } from '@hon/contracts';
import type { PoolClient } from 'pg';
import { RuntimeDatabaseService } from '../../foundation/runtime-database.service.js';
import type { MembershipLifecycleContext } from '../../billing/membership.service.js';
import { CANVA_APP, CanvaProviderError, canvaAuthorizeUrl, canvaChallenge, canvaStateHash, type CanvaApp, type CanvaTokens } from './canva-adapter.js';

export type CanvaContext = MembershipLifecycleContext;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const HUMAN_SETTINGS = "SELECT set_config('app.hon_source','HUMAN_UI',true),set_config('app.hon_external_subject',$1,true),set_config('app.hon_action_request_id','',true),set_config('app.hon_delegated_by_principal_id','',true)";
const LIMITS = "SET LOCAL statement_timeout='10s'; SET LOCAL lock_timeout='5s'; SET LOCAL log_parameter_max_length_on_error=0";
/** Refresh the access token when it has less than this left. */
const REFRESH_MARGIN_MS = 120_000;

const KNOWN: Record<string, () => HttpException> = {
  CANVA_INVALID: () => new BadRequestException({ code: 'CANVA_INVALID' }),
  CANVA_CONNECT_EXPIRED: () => new ConflictException({ code: 'CANVA_CONNECT_EXPIRED', detail: 'That Canva sign-in link expired or was already used. Start again.' }),
  CANVA_NOT_CONNECTED: () => new ConflictException({ code: 'CANVA_NOT_CONNECTED', detail: 'Connect your Canva account first.' }),
  CANVA_LINK_NOT_FOUND: () => new NotFoundException({ code: 'CANVA_LINK_NOT_FOUND' }),
  CANVA_CREDENTIAL_MOVED: () => new ConflictException({ code: 'CANVA_BUSY', detail: 'Canva was being used from another tab. Try again.' }),
  CANVA_RATE_LIMITED: () => new HttpException({ code: 'CANVA_RATE_LIMITED', detail: 'Too many Canva requests for now. Try again later.' }, HttpStatus.TOO_MANY_REQUESTS),
  CREATIVE_DESIGN_NOT_FOUND: () => new NotFoundException({ code: 'CREATIVE_DESIGN_NOT_FOUND' }),
  CREATIVE_DESIGN_VERSION_CONFLICT: () => new ConflictException({ code: 'CREATIVE_DESIGN_VERSION_CONFLICT', detail: 'Save the design first, then send it again.' }),
};
function translate(error: unknown): never {
  if (error instanceof HttpException) throw error;
  const sqlState = (error as { code?: string })?.code ?? '', message = (error as { message?: string })?.message ?? '';
  const known = KNOWN[message];
  if (known && ['22023', 'P0002', '40001', '54000'].includes(sqlState)) throw known();
  if (sqlState === '42501') throw new ForbiddenException({ code: 'CANVA_FORBIDDEN', detail: 'Canva needs design access at this school.' });
  if (['40001', '40P01', '55P03', '23505'].includes(sqlState)) throw new ConflictException({ code: 'CANVA_BUSY', detail: 'Try again.' });
  if (['22023', '22P02', '22003', '23514', '23503'].includes(sqlState)) throw new BadRequestException({ code: 'CANVA_INVALID' });
  throw new ServiceUnavailableException({ code: 'CANVA_UNAVAILABLE', detail: 'No success is assumed. Reload before trying again.' });
}
function provider(error: unknown): never {
  const failure = error instanceof CanvaProviderError ? error.failure : 'UNAVAILABLE';
  if (failure === 'RATE_LIMITED') throw new HttpException({ code: 'CANVA_RATE_LIMITED', detail: 'Canva asked us to slow down. Try again in a minute.' }, HttpStatus.TOO_MANY_REQUESTS);
  if (failure === 'IMPORT_FAILED') throw new BadRequestException({ code: 'CANVA_IMPORT_FAILED', detail: 'Canva could not open this file.' });
  if (failure === 'EXPORT_FAILED') throw new BadRequestException({ code: 'CANVA_EXPORT_FAILED', detail: 'Canva could not make the download.' });
  if (failure === 'REFUSED') throw new BadRequestException({ code: 'CANVA_REFUSED', detail: 'Canva refused the request.' });
  throw new ServiceUnavailableException({ code: 'CANVA_PROVIDER_UNAVAILABLE', detail: 'Canva did not answer. Nothing is assumed; try again.' });
}
interface Credential { connectionId: string; canvaUserId: string; keyId: string; sealed: string; accessExpiresAt: string; generation: number }

/**
 * Open in Canva (0721, C1a). Each person's own Canva account, at one school. The database proves who may act and holds
 * only sealed tokens; this service seals and opens them (vault in memory only), and talks to Canva only when the server
 * has a configured, approved Canva app (otherwise every command answers CANVA_NOT_AVAILABLE and nothing leaves HON).
 */
@Injectable()
export class CanvaService {
  constructor(private readonly database: RuntimeDatabaseService, @Optional() @Inject(CANVA_APP) private readonly app: CanvaApp | null = null) {}

  available(): boolean { return this.app !== null; }
  private need(): CanvaApp {
    if (!this.app) throw new ServiceUnavailableException({ code: 'CANVA_NOT_AVAILABLE', detail: 'Canva is not switched on for HON yet.' });
    return this.app;
  }

  async status(context: CanvaContext, designId: string | null): Promise<CanvaStatus> {
    if (designId !== null && !UUID.test(designId)) throw new BadRequestException({ code: 'CANVA_INVALID' });
    const data = await this.tx(context, false, async c => (await c.query<{ data: Record<string, unknown> }>('SELECT hon.read_canva($1,$2::jsonb) data',
      [context.externalSubject, JSON.stringify({ designId })])).rows[0]?.data);
    return verifyCanvaStatus({ available: this.available(), connection: data?.connection ?? null, links: data?.links ?? [] });
  }

  /** A single-use Canva sign-in link for this person (10 minutes). Only the SHA-256 of its state is stored. */
  async start(context: CanvaContext): Promise<CanvaConnectStart> {
    const app = this.need(), state = randomBytes(32).toString('base64url');
    const row = await this.tx(context, true, async c => (await c.query<{ data: { expiresAt: string } }>('SELECT hon.start_canva_connect($1,$2) data',
      [context.externalSubject, canvaStateHash(state)])).rows[0]!.data);
    return verifyCanvaConnectStart({ authorizeUrl: canvaAuthorizeUrl({ clientId: app.clientId, redirectUri: app.redirectUri, state, challenge: canvaChallenge(app.vault.verifier(state)) }), expiresAt: row.expiresAt });
  }

  /** Canva sent the person back: claim the attempt once, exchange the code, seal the tokens, record the connection. */
  async finish(context: CanvaContext, input: { code: string; state: string }) {
    const app = this.need(), hash = canvaStateHash(input.state);
    const claimed = await this.tx(context, true, async c => (await c.query<{ data: { intentId: string } }>('SELECT hon.claim_canva_connect($1,$2) data', [context.externalSubject, hash])).rows[0]!.data);
    let tokens: CanvaTokens, user;
    try {
      tokens = await app.adapter.exchange(input.code, app.vault.verifier(input.state), app.redirectUri);
      user = await app.adapter.me(tokens.accessToken);
    } catch (error) {
      if (error instanceof CanvaProviderError && (error.failure === 'TOKEN_REVOKED' || error.failure === 'REFUSED')) throw new ConflictException({ code: 'CANVA_CONNECT_REFUSED', detail: 'Canva did not accept the sign-in. Start again.' });
      return provider(error);
    }
    const connectionId = randomUUID();
    const sealed = app.vault.seal({ connectionId, canvaUserId: user.userId }, { accessToken: tokens.accessToken, refreshToken: tokens.refreshToken, accessExpiresAt: tokens.accessExpiresAt });
    return this.tx(context, true, async c => (await c.query<{ data: unknown }>('SELECT hon.record_canva_connection($1,$2::jsonb,$3::uuid) data', [context.externalSubject, JSON.stringify({
      intentId: claimed.intentId, connectionId, canvaUserId: user.userId, canvaTeamId: user.teamId, displayName: user.displayName, scopes: tokens.scopes,
      keyId: app.vault.keyId, sealed, accessExpiresAt: tokens.accessExpiresAt }), context.requestId])).rows[0]!.data);
  }

  async disconnect(context: CanvaContext): Promise<{ status: 'DISCONNECTED' }> {
    await this.tx(context, true, async c => { await c.query('SELECT hon.disconnect_canva($1,$2::uuid)', [context.externalSubject, context.requestId]); });
    return { status: 'DISCONNECTED' };
  }

  /** Send a saved design (the file the editor made of exactly that version) to the person's Canva as a new design. */
  async send(context: CanvaContext, input: { designId: string; designVersion: number; type: CanvaImportType; file: Buffer; title: string }): Promise<CanvaLinkView> {
    const app = this.need();
    if (!UUID.test(input.designId) || !Number.isSafeInteger(input.designVersion) || input.designVersion < 1 || !Buffer.isBuffer(input.file)
      || input.file.length < 1 || input.file.length > CANVA_LIMITS.fileBytes) throw new BadRequestException({ code: 'CANVA_INVALID' });
    const { connectionId, accessToken } = await this.token(context);
    let imported;
    try { imported = await app.adapter.importDesign(accessToken, input.file, input.type, input.title); }
    catch (error) { await this.lost(context, connectionId, error); return provider(error); }
    return verifyCanvaLink(await this.tx(context, true, async c => (await c.query<{ data: unknown }>('SELECT hon.record_canva_send($1,$2::jsonb,$3::uuid) data', [context.externalSubject,
      JSON.stringify({ connectionId, designId: input.designId, designVersion: input.designVersion, canvaDesignId: imported.canvaDesignId, editUrl: imported.editUrl }), context.requestId])).rows[0]!.data));
  }

  /** Download links for the finished design from the person's Canva (they stop working after 24 hours). */
  async export(context: CanvaContext, linkId: string, format: 'pdf' | 'png'): Promise<CanvaExport> {
    const app = this.need();
    if (!UUID.test(linkId) || (format !== 'pdf' && format !== 'png')) throw new BadRequestException({ code: 'CANVA_INVALID' });
    const { connectionId, accessToken } = await this.token(context);
    const begun = await this.tx(context, true, async c => (await c.query<{ data: { canvaDesignId: string } }>('SELECT hon.begin_canva_export($1,$2::uuid,$3::uuid) data',
      [context.externalSubject, linkId, context.requestId])).rows[0]!.data);
    try { return verifyCanvaExport({ linkId, format, urls: await app.adapter.exportDesign(accessToken, begun.canvaDesignId, format) }); }
    catch (error) { await this.lost(context, connectionId, error); return provider(error); }
  }

  /** The caller's own access token, refreshed (and the new pair stored by generation) when it is about to run out. */
  private async token(context: CanvaContext): Promise<{ connectionId: string; accessToken: string }> {
    const app = this.need();
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const credential = await this.tx(context, true, async c => (await c.query<{ data: Credential | null }>('SELECT hon.read_canva_credential($1) data', [context.externalSubject])).rows[0]?.data ?? null);
      if (!credential) throw KNOWN.CANVA_NOT_CONNECTED!();
      const binding = { connectionId: credential.connectionId, canvaUserId: credential.canvaUserId };
      let pair;
      try { pair = app.vault.open(binding, credential.keyId, credential.sealed); }
      catch { await this.rotate(context, credential, null); throw new ConflictException({ code: 'CANVA_RECONNECT_NEEDED', detail: 'Connect your Canva account again.' }); }
      if (Date.parse(pair.accessExpiresAt) - Date.now() > REFRESH_MARGIN_MS) return { connectionId: credential.connectionId, accessToken: pair.accessToken };
      let fresh: CanvaTokens;
      try { fresh = await app.adapter.refresh(pair.refreshToken); }
      catch (error) {
        if (error instanceof CanvaProviderError && error.failure === 'TOKEN_REVOKED') {
          await this.rotate(context, credential, null);
          throw new ConflictException({ code: 'CANVA_RECONNECT_NEEDED', detail: 'Canva signed you out. Connect your Canva account again.' });
        }
        return provider(error);
      }
      try {
        await this.rotate(context, credential, app.vault.seal(binding, { accessToken: fresh.accessToken, refreshToken: fresh.refreshToken, accessExpiresAt: fresh.accessExpiresAt }), fresh.accessExpiresAt);
        return { connectionId: credential.connectionId, accessToken: fresh.accessToken };
      } catch (error) {
        // Another tab refreshed first: read the newer pair once more.
        if (error instanceof ConflictException && (error.getResponse() as { code?: string }).code === 'CANVA_BUSY' && attempt === 0) continue;
        throw error;
      }
    }
    throw KNOWN.CANVA_CREDENTIAL_MOVED!();
  }
  private async rotate(context: CanvaContext, credential: Credential, sealed: string | null, accessExpiresAt: string | null = null): Promise<void> {
    await this.tx(context, true, async c => { await c.query('SELECT hon.rotate_canva_credential($1,$2::jsonb,$3::uuid)', [context.externalSubject,
      JSON.stringify({ connectionId: credential.connectionId, generation: credential.generation, keyId: this.need().vault.keyId, sealed, accessExpiresAt }), randomUUID()]); });
  }
  /** Canva refused the token mid-request: the stored pair is destroyed and the person reconnects. */
  private async lost(context: CanvaContext, connectionId: string, error: unknown): Promise<void> {
    if (!(error instanceof CanvaProviderError) || error.failure !== 'TOKEN_REVOKED') return;
    try {
      const credential = await this.tx(context, true, async c => (await c.query<{ data: Credential | null }>('SELECT hon.read_canva_credential($1) data', [context.externalSubject])).rows[0]?.data ?? null);
      if (credential && credential.connectionId === connectionId) await this.rotate(context, credential, null);
    } catch { /* the next use finds the same refusal */ }
    throw new ConflictException({ code: 'CANVA_RECONNECT_NEEDED', detail: 'Canva signed you out. Connect your Canva account again.' });
  }

  private async tx<T>(context: CanvaContext, command: boolean, work: (client: PoolClient) => Promise<T>): Promise<T> {
    this.assertHuman(context, command);
    try {
      return await this.database.withTenantTransaction(context, async c => { await c.query(LIMITS); await c.query(HUMAN_SETTINGS, [context.externalSubject]); return work(c); });
    } catch (error) { return translate(error); }
  }
  private assertHuman(context: CanvaContext, command: boolean): void {
    if (context.principalType !== 'HUMAN_USER' || context.source !== 'HUMAN_UI' || context.actionRequestId || context.delegatedByPrincipalId) {
      throw new ForbiddenException({ code: 'HUMAN_COMMAND_REQUIRED', detail: 'Canva accepts only direct human commands.' });
    }
    const subject = context.externalSubject;
    if (typeof subject !== 'string' || !subject || subject.trim() !== subject || subject.length > 200) throw new ForbiddenException({ code: 'CANVA_FORBIDDEN' });
    if (command && !UUID.test(context.requestId)) throw new ForbiddenException({ code: 'CANVA_FORBIDDEN' });
  }
}
