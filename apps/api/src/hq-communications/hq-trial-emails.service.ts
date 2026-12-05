import { BadRequestException, Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { saasUuid, validateHqTrialEmailsSetInput, verifyHqTrialEmailsReceipt, verifyHqTrialEmailsView } from '@hon/contracts';
import { SaasBillingService } from '../saas-billing/saas-billing.service.js';

function parse<T>(f: () => T): T { try { return f(); } catch { throw new BadRequestException({ code: 'INVALID_SAAS_INPUT' }); } }

/**
 * TE1 (0744) automatic trial emails to new schools. The database decides everything: who reads (HQ people holding
 * ONBOARDING), who switches (HQ owner only), which steps are due, what each email says and who it reaches. Nothing here
 * sends: the HQ communication worker queues due steps and the existing HQ dispatcher delivers them.
 */
@Injectable()
export class HqTrialEmailsService {
  constructor(private readonly billing: SaasBillingService) {}
  async read(subject: string) { return this.billing.call('readHqTrialEmails', [subject], verifyHqTrialEmailsView); }
  async set(subject: string, body: unknown, key: unknown) {
    const [input, k] = parse(() => [validateHqTrialEmailsSetInput(body), saasUuid(key)] as const);
    return this.billing.call('setHqTrialEmails', [subject, JSON.stringify(input), k, randomUUID(), randomUUID()],
      (v) => verifyHqTrialEmailsReceipt(v, { enabled: input.enabled }));
  }
}
