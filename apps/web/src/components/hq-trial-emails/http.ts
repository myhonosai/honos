import { SAAS_COMMANDS, validateHqTrialEmailsSetInput, verifyHqTrialEmailsReceipt, verifyHqTrialEmailsView, type HqTrialEmailsReceipt,
  type HqTrialEmailsSetInput, type HqTrialEmailsView } from '@hon/contracts';
import { CommsError, commsCommand, commsRead, type Owned } from '../hq-communications/http';

/**
 * TE3 (0744) HQ trial emails. The read is a same-origin GET with no query; the switch carries the human-command marker and an
 * Idempotency-Key. The database decides every time: HQ people with onboarding read, only the HQ owner switches.
 */
const PATH = '/api/v1/hq/communications/trial-emails';

export const hqTrialEmailApi = {
  async read(signal: AbortSignal, owned: Owned): Promise<HqTrialEmailsView> { return commsRead(PATH, signal, owned, verifyHqTrialEmailsView); },
  /** Turns the automatic trial emails on or off. Off stops new steps at once; emails already handed over still go out. */
  async set(input: HqTrialEmailsSetInput, key: string, signal: AbortSignal, owned: Owned): Promise<HqTrialEmailsReceipt> {
    let body: HqTrialEmailsSetInput;
    try { body = validateHqTrialEmailsSetInput(input); } catch { throw new CommsError('INVALID'); }
    const r = await commsCommand(PATH, SAAS_COMMANDS.setHqTrialEmails, body, key, signal, owned, (v) => verifyHqTrialEmailsReceipt(v, { enabled: body.enabled }));
    if (r.settings.version !== body.expectedVersion + 1) throw new CommsError('UNKNOWN');
    return r;
  },
};
export type HqTrialEmailApi = typeof hqTrialEmailApi;
