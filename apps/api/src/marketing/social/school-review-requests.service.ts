import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import type { PoolClient } from 'pg';
import {
  validateReviewRequestSendInput, validateReviewRequestSettingsInput, validateReviewRequestSkipInput, verifyReviewRequestSendResult,
  verifyReviewRequestSettings, verifyReviewRequestSkipResult, verifyReviewRequestView,
  type ReviewRequestSendResult, type ReviewRequestSettings, type ReviewRequestSkipResult, type ReviewRequestView,
} from '@hon/contracts';
import { RuntimeDatabaseService } from '../../foundation/runtime-database.service.js';
import { SOCIAL_HUMAN_SETTINGS, SOCIAL_LIMITS, translateSocialError, type SchoolSocialContext, type SocialErrorTable } from './school-social.service.js';

type Env = Record<string, string | undefined>;
/** Queuing review request texts and emails needs its own switch on the API server (GOOGLE_REVIEWS.md §3). */
export function reviewRequestSendApproved(env: Env): boolean { return env.HON_REVIEW_REQUEST_SEND_APPROVED === 'true'; }

const ERRORS: SocialErrorTable = {
  SOCIAL_FORBIDDEN: [['42501'], code => new ForbiddenException({ code, detail: 'Asking for reviews needs the social inbox permission (and, to send, the permission to queue messages).' })],
  REVIEW_REQUEST_INVALID: [['22023'], code => new BadRequestException({ code })],
  REVIEW_REQUEST_NOT_FOUND: [['P0002'], code => new NotFoundException({ code })],
  REVIEW_REQUEST_NO_LINK: [['23514'], code => new ConflictException({ code, detail: 'Add the school\'s Google review link in the settings first. Nothing was sent.' })],
  REVIEW_REQUEST_VERSION_CONFLICT: [['40001'], code => new ConflictException({ code, detail: 'Someone changed these settings. Reload and try again.' })],
  IDEMPOTENCY_KEY_REUSED: [['23505'], code => new ConflictException({ code, detail: 'The idempotency key was already used for a different request.' })],
  SOCIAL_BUSY: [['55P03'], code => new ConflictException({ code: 'REVIEW_REQUEST_BUSY', detail: 'This request is still running. Reload in a moment.' })],
};
function receipt(): never { throw new Error('Unverified review request receipt.'); }
type Data = Record<string, unknown>;

/**
 * Google review requests (0739, GOOGLE_REVIEWS.md §5). Every database call is one protected definer function that
 * re-proves the direct human at the session school. Sending is refused here with nothing recorded while
 * HON_REVIEW_REQUEST_SEND_APPROVED is off; when on, each request is one ordinary queued message, so the delivery
 * worker's consent, address, quiet-hours, sender and STOP checks still decide whether it goes out.
 */
@Injectable()
export class SchoolReviewRequestsService {
  constructor(private readonly database: RuntimeDatabaseService) {}

  /** Read per call so the switch is never cached. */
  sendEnabled(): boolean { return reviewRequestSendApproved(process.env); }

  async read(context: SchoolSocialContext): Promise<ReviewRequestView> {
    this.assertHuman(context, false);
    const data = await this.run(context, true, c => c.query<{ data: Data }>('SELECT hon.read_school_review_requests($1) AS data', [context.externalSubject]));
    return verifyReviewRequestView({ ...data, sendEnabled: this.sendEnabled() });
  }

  async saveSettings(context: SchoolSocialContext, value: unknown): Promise<{ result: ReviewRequestSettings; replayed: boolean }> {
    this.assertHuman(context, true);
    const input = this.validate(validateReviewRequestSettingsInput, value);
    const data = await this.run(context, false, c => c.query<{ data: Data }>('SELECT hon.save_school_review_request_settings($1,$2::jsonb,$3,$4::uuid,$5::uuid) AS data', this.args(context, input)));
    const { record, replayed } = this.command(data);
    return { result: verifyReviewRequestSettings(record), replayed };
  }

  async send(context: SchoolSocialContext, value: unknown): Promise<{ result: ReviewRequestSendResult; replayed: boolean }> {
    this.assertHuman(context, true);
    const input = this.validate(validateReviewRequestSendInput, value);
    if (!this.sendEnabled()) {
      throw new ServiceUnavailableException({ code: 'REVIEW_REQUEST_SEND_NOT_ENABLED', detail: 'Sending review requests from HON is not turned on yet. Nothing was sent.' });
    }
    const data = await this.run(context, false, c => c.query<{ data: Data }>('SELECT hon.send_school_review_requests($1,$2::jsonb,$3,$4::uuid,$5::uuid) AS data', this.args(context, input)));
    const { record, replayed } = this.command(data);
    return { result: verifyReviewRequestSendResult(record, input.studentIds), replayed };
  }

  async skip(context: SchoolSocialContext, value: unknown): Promise<{ result: ReviewRequestSkipResult; replayed: boolean }> {
    this.assertHuman(context, true);
    const input = this.validate(validateReviewRequestSkipInput, value);
    const data = await this.run(context, false, c => c.query<{ data: Data }>('SELECT hon.skip_school_review_request($1,$2::jsonb,$3,$4::uuid,$5::uuid) AS data', this.args(context, input)));
    const { record, replayed } = this.command(data);
    return { result: verifyReviewRequestSkipResult(record, input.studentId), replayed };
  }

  private validate<T>(validator: (value: unknown) => T, value: unknown): T {
    try { return validator(value); } catch { throw new BadRequestException({ code: 'REVIEW_REQUEST_INVALID' }); }
  }

  private args(context: SchoolSocialContext, input: object): unknown[] {
    return [context.externalSubject, JSON.stringify(input), context.idempotencyKey, context.requestId, context.correlationId];
  }

  private command(data: Data): { record: unknown; replayed: boolean } {
    if (Object.keys(data).sort().join(',') !== 'record,replayed' || typeof data.replayed !== 'boolean') receipt();
    return { record: data.record, replayed: data.replayed };
  }

  private async run(context: SchoolSocialContext, readOnly: boolean, call: (client: PoolClient) => Promise<{ rows: { data: Data }[] }>): Promise<Data> {
    try {
      const body = async (client: PoolClient) => {
        await client.query(SOCIAL_LIMITS); await client.query(SOCIAL_HUMAN_SETTINGS, [context.externalSubject]);
        const r = await call(client);
        if (r.rows.length !== 1 || !r.rows[0]?.data || typeof r.rows[0].data !== 'object') receipt();
        return r.rows[0].data;
      };
      return readOnly ? await this.database.withTenantReadOnlyTransaction(context, body) : await this.database.withTenantTransaction(context, body);
    } catch (error) { return translateSocialError(error, ERRORS); }
  }

  private assertHuman(context: SchoolSocialContext, command: boolean): void {
    if (context.principalType !== 'HUMAN_USER' || context.source !== 'HUMAN_UI' || !context.externalSubject || context.actionRequestId || context.delegatedByPrincipalId
      || (command ? !context.idempotencyKey || context.idempotencyKey.length > 200 || context.idempotencyKey.trim() !== context.idempotencyKey
        : context.idempotencyKey !== '')) throw new ForbiddenException({ code: 'SOCIAL_FORBIDDEN' });
  }
}
