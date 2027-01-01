import { SAAS_COMMANDS, saasUuid, validateSaasPlanChangeReceipt, validateSaasPlanChangesView,
  type SaasPlanChangeInput, type SaasPlanChangeReceipt, type SaasPlanChangesView } from '@hon/contracts';
import { exchange, LocationChangeError } from '../location-changes/http';

/**
 * 0828 (owner, David 2027-01-01): move to a cheaper plan from the next bill. The page reads the new total, the owner
 * confirms it, and the server refuses if it changed since. Same exchange (and error shape) as location changes.
 */
export { LocationChangeError as PlanChangeError };
const base = (schoolId: string) => `/api/v1/schools/${saasUuid(schoolId)}/hon-os-subscription-schedule-bindings/plan`;

export interface PlanChangesApi {
  read(schoolId: string): Promise<SaasPlanChangesView>;
  change(schoolId: string, input: SaasPlanChangeInput, key: string): Promise<SaasPlanChangeReceipt>;
  resume(schoolId: string, changeId: string): Promise<SaasPlanChangeReceipt>;
}
export const planChangesApi: PlanChangesApi = {
  async read(schoolId) {
    let r: SaasPlanChangesView;
    try { r = validateSaasPlanChangesView(await exchange(base(schoolId))); } catch (e) { if (e instanceof LocationChangeError) throw e; throw new LocationChangeError('INVALID_RESPONSE'); }
    if (r.schoolId.toLowerCase() !== schoolId.toLowerCase()) throw new LocationChangeError('INVALID_RESPONSE');
    return r;
  },
  async change(schoolId, input, key) {
    const data = await exchange(base(schoolId), { key, body: input }, SAAS_COMMANDS.changePlan);
    try { return validateSaasPlanChangeReceipt(data); } catch { throw new LocationChangeError('UNKNOWN', 0, true); }
  },
  async resume(schoolId, changeId) {
    const data = await exchange(`${base(schoolId)}/${saasUuid(changeId)}/resume`, { key: null, body: {} }, SAAS_COMMANDS.changePlan);
    let r: SaasPlanChangeReceipt;
    try { r = validateSaasPlanChangeReceipt(data); } catch { throw new LocationChangeError('UNKNOWN', 0, true); }
    if (r.change.changeId.toLowerCase() !== changeId.toLowerCase()) throw new LocationChangeError('UNKNOWN', 0, true);
    return r;
  },
};
