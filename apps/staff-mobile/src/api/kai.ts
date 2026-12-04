import { validateTeachingAssistantRequest, validateTeachingCurriculumOptions, validateTeachingDraft, type TeachingCurriculumOption, type TeachingAssistantRequest,
  type TeachingInvocationStatus, type TeachingInvocationView } from '@hon/contracts/teaching-assistant';

/**
 * Kai in the staff app (docs/architecture/STAFF_MOBILE_KAI.md): the same lesson-draft flow as the web Kai page
 * (/staff/teaching-assistant), checked the same way. Kai drafts only; a different staff member approves in Approvals and
 * the draft is then saved to the Teaching studio. Kai never records progress, ranks or test results.
 */
export const KAI_BRIEF_MAX = 1200;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const STATUSES: readonly TeachingInvocationStatus[] = ['PENDING', 'CONFIGURATION_REQUIRED', 'BLOCKED', 'SENDING', 'UNKNOWN', 'FAILED', 'RESULT_RECORDED', 'RESULT_HELD', 'AWAITING_APPROVAL', 'SAVED', 'REJECTED'];
const VIEW_KEYS = ['id', 'schoolId', 'curriculumId', 'workItemId', 'status', 'reason', 'actionRequestId', 'draft', 'inputTokens', 'outputTokens', 'providerCostMicrounits', 'customerCredits'];
const fail = (): never => { throw new Error('The Kai answer could not be verified.'); };

function data(body: unknown): unknown {
  if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).length !== 1 || !Object.hasOwn(body, 'data')) return fail();
  return (body as { data: unknown }).data;
}

/** GET /v1/staff/teaching-assistant/curricula: the school's published curricula. */
export function verifyKaiCurricula(body: unknown): TeachingCurriculumOption[] {
  return validateTeachingCurriculumOptions(data(body)).items;
}

/** One Kai request, for this exact school, curriculum and (when known) request id. Extra or missing fields are refused. */
export function verifyKaiDraft(body: unknown, expect: { schoolId: string; curriculumId?: string; id?: string }): TeachingInvocationView {
  const v = data(body);
  if (!v || typeof v !== 'object' || Array.isArray(v)) return fail();
  const item = v as Record<string, unknown>;
  const own = Object.keys(item);
  if (own.length !== VIEW_KEYS.length || VIEW_KEYS.some(k => !own.includes(k))) fail();
  for (const k of ['id', 'schoolId', 'curriculumId', 'workItemId']) if (typeof item[k] !== 'string' || !UUID.test(item[k] as string)) fail();
  const same = (a: unknown, b: string) => typeof a === 'string' && a.toLowerCase() === b.toLowerCase();
  if (!same(item.schoolId, expect.schoolId) || (expect.curriculumId && !same(item.curriculumId, expect.curriculumId)) || (expect.id && !same(item.id, expect.id))) fail();
  if (!STATUSES.includes(item.status as TeachingInvocationStatus)) fail();
  if (item.reason !== null && (typeof item.reason !== 'string' || item.reason.length > 200)) fail();
  if (item.actionRequestId !== null && (typeof item.actionRequestId !== 'string' || !UUID.test(item.actionRequestId))) fail();
  const draft = item.draft === null ? null : validateTeachingDraft(item.draft);
  for (const k of ['inputTokens', 'outputTokens', 'providerCostMicrounits', 'customerCredits']) {
    if (item[k] !== null && (!Number.isSafeInteger(item[k]) || (item[k] as number) < 0)) fail();
  }
  return { ...(item as unknown as TeachingInvocationView), draft };
}

/** What Kai is asked: one published curriculum and an optional plain brief (no links, numbers or secrets). */
export function kaiRequest(curriculumId: string, brief: string): TeachingAssistantRequest | null {
  const text = brief.trim();
  try { return validateTeachingAssistantRequest(text ? { curriculumId, brief: text } : { curriculumId }); } catch { return null; }
}

/** Plain words for each state, the same as the web AI workspaces. */
const STATUS: Record<TeachingInvocationStatus, { title: string; detail: string }> = {
  PENDING: { title: 'Getting started', detail: 'Your request is saved. Check back in a moment.' },
  SENDING: { title: 'Kai is writing', detail: 'This usually takes under a minute.' },
  CONFIGURATION_REQUIRED: { title: 'AI is not switched on for your school yet', detail: 'Your request is saved. Try again once AI is on.' },
  BLOCKED: { title: 'Paused', detail: 'Your request is saved but could not start.' },
  UNKNOWN: { title: 'We could not confirm this draft finished', detail: 'It will not be retried, so nothing is written or counted twice.' },
  FAILED: { title: 'The draft could not be written', detail: 'Nothing was sent. You can start a new request.' },
  RESULT_RECORDED: { title: 'Draft ready', detail: 'It is waiting for a check before anyone can approve it.' },
  RESULT_HELD: { title: 'Draft ready, held for a check', detail: 'It needs a review before it can be approved.' },
  AWAITING_APPROVAL: { title: 'Waiting for approval', detail: 'Another staff member approves it in Approvals on the web. You cannot approve your own draft. Once approved, save it here.' },
  SAVED: { title: 'Saved to the Teaching studio', detail: 'Saved inside HON for your team. Nothing was published or sent.' },
  REJECTED: { title: 'Not approved', detail: 'Nothing was saved.' },
};
export const kaiStatus = (status: TeachingInvocationStatus) => STATUS[status];
/** States where asking Kai again for the same request is safe (the server re-checks). */
export const kaiCanTryAgain = (status: TeachingInvocationStatus) => ['PENDING', 'CONFIGURATION_REQUIRED', 'BLOCKED', 'RESULT_RECORDED', 'RESULT_HELD'].includes(status);
const REASONS: Record<string, string> = {
  CUSTOMER_BUDGET_EXCEEDED: 'Your included AI for this month is used up. Nothing is charged.',
  ORGANIZATION_AI_BUDGET_REACHED: 'Your included AI for this month is used up. Nothing is charged.',
  CONFIGURATION_REQUIRED: 'AI is not switched on for your school yet.',
  PROVIDER_RUNTIME_NOT_CONFIGURED: 'AI is not switched on for your school yet.',
  AI_PAUSED_BY_HQ: 'AI is paused for your school. Contact HON support.',
  NOT_AUTHORIZED: 'Your owner has not turned Kai on for you.',
  NO_ELIGIBLE_ROUTE: 'AI is not set up for your school yet.',
};
/** A refusal code in plain words; an unknown code is never shown raw. */
export const kaiReason = (reason: string | null): string | null => (reason ? REASONS[reason] ?? null : null);
