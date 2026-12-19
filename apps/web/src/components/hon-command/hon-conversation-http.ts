import {
  HON_DELEGATE_AGENTS, isHonAnalystAgent, validateHonConversationCreate, validateHonSchoolNoteInput, validateHonSchoolNoteReceipt, validateHonSchoolNotes,
  validateHonSchoolTone, validateHonSchoolToneInput, validateHonSchoolToneReceipt, validateHonConversationSummary, validateHonConversationThread, validateHonTurnReceipt, validateHonTurnRequest,
  type HonConversationPage, type HonConversationReadiness, type HonConversationSummary, type HonConversationThread, type HonTurnReceipt,
  type HonSchoolNoteReceipt, type HonSchoolNotes, type HonAiTone, type HonSchoolTone, type HonSchoolToneReceipt, type HonTurnRequest,
  validateSchoolBriefing, validateSchoolBriefingHistory, validateSchoolBriefingPreview, validateSchoolBriefingReceipt, validateSchoolBriefingSettingsInput, validateMySchoolBriefingInput, validateMyDailySchoolBriefingInput,
  type SchoolBriefing, type SchoolBriefingHistory, type SchoolBriefingPreview, type SchoolBriefingReceipt,
} from '@hon/contracts';
import { reportConfirmedSessionInvalidation } from '../session-invalidation';
import { crmLeadListPath } from '../crm-leads-http';
import {
  HonTargetDrift, verifyCampaignTargets, verifyCurriculumTargets, verifyLeadTargets, verifyOrchestrations, type HonDelegateTarget,
} from './hon-suggestions';
import type { HonDelegateAgentKey, HonOrchestrationList } from '@hon/contracts';

/**
 * C1/C2 HON conversation transport. Fixed same-origin paths for exactly one verified school; the ids are selectors only and
 * the API re-derives the human, school and permission from the signed session. Writes carry the human-UI command header
 * and a fresh UUID Idempotency-Key that is frozen with the body, so an unknown outcome is retried byte-for-byte and the
 * server never creates a second turn or a second provider call.
 */
export type HonConversationFailure = 'SESSION' | 'FORBIDDEN' | 'INVALID' | 'CONFLICT' | 'UNAVAILABLE' | 'UNKNOWN';
export class HonConversationError extends Error {
  constructor(readonly kind: HonConversationFailure, readonly code: string | null = null) { super('The HON conversation could not be verified.'); }
}
export const HON_CONVERSATION_COMMAND = 'hon-conversation';
/**
 * True only while the caller still owns the request (mounted, same privacy epoch, still the pending command or current read).
 * A 401 for a retired request is never reported as this session's end: it may belong to a session that was already replaced.
 */
export type Owned = () => boolean;
const always: Owned = () => true;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/;
const READ = { method: 'GET', credentials: 'same-origin', mode: 'same-origin', cache: 'no-store', redirect: 'error', referrerPolicy: 'no-referrer' } as const;
const DEFINITIVE_CONFLICTS: ReadonlySet<string> = new Set(['HON_IDEMPOTENCY_CONFLICT', 'HON_CONVERSATION_FULL', 'HON_SCHOOL_NOTES_FULL']);
const drift = (): never => { throw new HonConversationError('UNAVAILABLE'); };

export type HonSchool = Readonly<{ organizationId: string; schoolId: string }>;
export function honConversationBase(school: HonSchool): string {
  const organization = school.organizationId.trim().toLowerCase(), id = school.schoolId.trim().toLowerCase();
  if (!UUID.test(organization) || !UUID.test(id)) throw new HonConversationError('INVALID');
  return `/api/v1/organizations/${organization}/schools/${id}/hon`;
}

function closed(value: unknown, keys: readonly string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return drift();
  const own = Object.keys(value);
  if (own.length !== keys.length || keys.some((key) => !own.includes(key))) return drift();
  return value as Record<string, unknown>;
}

/** Readiness is composed server-side from AI-R1; any drift means the composer stays closed. */
export function verifyHonReadiness(envelope: unknown): HonConversationReadiness {
  const root = closed(envelope, ['data', 'meta']);
  const r = closed(root.data, ['contract', 'providerRoute', 'entitlement', 'authorization', 'availableAgentKeys', 'honReply', 'businessPerformance', 'availableAnalystKeys', 'asOf']);
  if (r.contract !== true || typeof r.providerRoute !== 'boolean' || typeof r.entitlement !== 'boolean' || typeof r.authorization !== 'boolean'
    || typeof r.honReply !== 'boolean' || typeof r.businessPerformance !== 'boolean' || typeof r.asOf !== 'string' || !TIME.test(r.asOf) || !Array.isArray(r.availableAgentKeys)
    || r.availableAgentKeys.some((key) => !(HON_DELEGATE_AGENTS as readonly unknown[]).includes(key)) || new Set(r.availableAgentKeys).size !== r.availableAgentKeys.length
    // 0260: the analysis specialists a question would be admitted for now (closed set, unique; Claire agrees with businessPerformance).
    || !Array.isArray(r.availableAnalystKeys) || r.availableAnalystKeys.some((key) => !isHonAnalystAgent(key)) || new Set(r.availableAnalystKeys).size !== r.availableAnalystKeys.length
    || r.availableAnalystKeys.includes('claire') !== r.businessPerformance) drift();
  return r as unknown as HonConversationReadiness;
}

export function verifyHonPage(envelope: unknown): HonConversationPage {
  const page = closed(closed(envelope, ['data']).data, ['items', 'nextCursor']);
  if (!Array.isArray(page.items) || page.items.length > 50 || !(page.nextCursor === null || (typeof page.nextCursor === 'string' && /^[A-Za-z0-9_-]{1,200}$/.test(page.nextCursor)))) drift();
  try { return { items: (page.items as unknown[]).map((item) => validateHonConversationSummary(item)), nextCursor: page.nextCursor as string | null }; } catch { return drift(); }
}

async function errorCode(response: Response): Promise<string | null> {
  try {
    const body: unknown = await response.json();
    const code = body && typeof body === 'object' && !Array.isArray(body) ? (body as { code?: unknown }).code : undefined;
    return typeof code === 'string' && /^[A-Z][A-Z0-9_]{0,79}$/.test(code) ? code : null;
  } catch { return null; }
}

async function read<T>(path: string, verify: (value: unknown) => T, signal: AbortSignal, owned: Owned = always): Promise<T> {
  let response: Response;
  try { response = await fetch(path, { ...READ, headers: { Accept: 'application/json' }, signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]) }); }
  catch (error) { if (signal.aborted) throw error; throw new HonConversationError('UNAVAILABLE'); }
  signal.throwIfAborted();
  if (response.status === 401) { if (owned()) reportConfirmedSessionInvalidation(); throw new HonConversationError('SESSION'); }
  if (response.status === 403) throw new HonConversationError('FORBIDDEN');
  if (response.status !== 200) throw new HonConversationError('UNAVAILABLE');
  let body: unknown;
  try { body = await response.json(); } catch { return drift(); }
  return verify(body);
}

/** One frozen write: path, body and key never change between a send and its explicit retry. */
export type PreparedHonCommand = Readonly<{ path: string; key: string; body: string;
  /** Voice conversation (owner 2026-12-04): a spoken question asks for a short spoken-style answer (X-HON-Reply-Style: SPOKEN). */
  spoken?: true;
  /** Team chat (owner 2026-12-18): who is in the chat with this person now, so HON can lead it (X-HON-Team-Chat). */
  team?: string }>;

export function prepareConversation(school: HonSchool, title: string): PreparedHonCommand {
  let checked: { title: string };
  try { checked = validateHonConversationCreate({ title }); } catch { throw new HonConversationError('INVALID'); }
  return Object.freeze({ path: `${honConversationBase(school)}/conversations`, key: crypto.randomUUID(), body: JSON.stringify(checked) });
}

const TEAM_CHAT_KEYS = ['hon', 'claire', 'alex', 'jordan', 'lena', 'marcus', 'chad', 'maya', 'kai'];
export function prepareTurn(school: HonSchool, conversationId: string, request: HonTurnRequest, options: { spoken?: boolean; team?: readonly string[] } = {}): PreparedHonCommand {
  const team = options.team ? TEAM_CHAT_KEYS.filter((k) => options.team!.includes(k)) : null;
  if (!UUID.test(conversationId)) throw new HonConversationError('INVALID');
  let checked: HonTurnRequest;
  try { checked = validateHonTurnRequest(request); } catch { throw new HonConversationError('INVALID'); }
  return Object.freeze({ path: `${honConversationBase(school)}/conversations/${conversationId.toLowerCase()}/turns`, key: crypto.randomUUID(), body: JSON.stringify(checked),
    ...(options.spoken === true ? { spoken: true as const } : {}), ...(team && team.length > 0 ? { team: team.join(',') } : {}) });
}

async function send<T>(prepared: PreparedHonCommand, verify: (value: unknown) => T, owned: Owned = always): Promise<T> {
  let response: Response;
  try {
    response = await fetch(prepared.path, { method: 'POST', credentials: 'same-origin', mode: 'same-origin', cache: 'no-store', redirect: 'error', referrerPolicy: 'no-referrer',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json', 'X-HON-Human-Command': HON_CONVERSATION_COMMAND, 'Idempotency-Key': prepared.key,
        ...(prepared.spoken === true ? { 'X-HON-Reply-Style': 'SPOKEN' } : {}), ...(prepared.team ? { 'X-HON-Team-Chat': prepared.team } : {}) },
      body: prepared.body, signal: AbortSignal.timeout(90000) });
  } catch { throw new HonConversationError('UNKNOWN'); }
  if (response.status === 401) { if (owned()) reportConfirmedSessionInvalidation(); throw new HonConversationError('SESSION'); }
  if (response.status === 403) throw new HonConversationError('FORBIDDEN', await errorCode(response));
  if (response.status === 400 || response.status === 404) throw new HonConversationError('INVALID', await errorCode(response));
  if (response.status === 409) {
    const code = await errorCode(response);
    // Only a reused key, a full conversation or a full notes list is definitive (both roll back); any other 409 may have committed.
    throw new HonConversationError(code !== null && DEFINITIVE_CONFLICTS.has(code) ? 'CONFLICT' : 'UNKNOWN', code);
  }
  // Every other non-200 (including 5xx and timeouts) may have committed: keep the exact request for an explicit retry.
  if (response.status !== 200) throw new HonConversationError('UNKNOWN', await errorCode(response));
  let body: unknown;
  try { body = await response.json(); } catch { throw new HonConversationError('UNKNOWN'); }
  try { return verify(closed(body, ['data']).data); } catch { throw new HonConversationError('UNKNOWN'); }
}

export interface HonConversationApi {
  readiness(school: HonSchool, signal: AbortSignal, owned?: Owned): Promise<HonConversationReadiness>;
  list(school: HonSchool, signal: AbortSignal, cursor?: string | null, owned?: Owned): Promise<HonConversationPage>;
  thread(school: HonSchool, conversationId: string, signal: AbortSignal, owned?: Owned): Promise<HonConversationThread>;
  create(prepared: PreparedHonCommand, owned?: Owned): Promise<HonConversationSummary>;
  sendTurn(prepared: PreparedHonCommand, owned?: Owned): Promise<HonTurnReceipt>;
  /** C3a: the grouped confirmations of this conversation's HON answers. */
  orchestrations(school: HonSchool, conversationId: string, signal: AbortSignal, owned?: Owned): Promise<HonOrchestrationList>;
  /** C3a: the targets one specialist accepts, from that specialist's own list API for this signed-in human. */
  targets(agent: HonDelegateAgentKey, school: HonSchool, signal: AbortSignal, owned?: Owned): Promise<HonDelegateTarget[]>;
}

const verifyTargets = (verify: (value: unknown) => HonDelegateTarget[]) => (body: unknown) => {
  try { return verify(body); } catch (error) { if (error instanceof HonTargetDrift) return drift(); throw error; }
};
export function honTargetPath(agent: HonDelegateAgentKey, school: HonSchool): string {
  honConversationBase(school);
  if (agent === 'marcus') return '/api/v1/marketing/campaigns';
  if (agent === 'kai') return '/api/v1/staff/teaching-assistant/curricula';
  try { return crmLeadListPath(school.organizationId.trim(), school.schoolId.trim(), 'OPEN'); } catch { throw new HonConversationError('INVALID'); }
}

export const HON_CONVERSATION_API: HonConversationApi = {
  readiness: (school, signal, owned) => read(`${honConversationBase(school)}/readiness`, verifyHonReadiness, signal, owned),
  list: (school, signal, cursor = null, owned) => read(`${honConversationBase(school)}/conversations${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ''}`, verifyHonPage, signal, owned),
  thread: (school, conversationId, signal, owned) => {
    if (!UUID.test(conversationId)) throw new HonConversationError('INVALID');
    return read(`${honConversationBase(school)}/conversations/${conversationId.toLowerCase()}`, (body) => {
      try { return validateHonConversationThread(closed(body, ['data']).data); } catch { return drift(); }
    }, signal, owned);
  },
  create: (prepared, owned) => send(prepared, (value) => validateHonConversationSummary(value), owned),
  sendTurn: (prepared, owned) => send(prepared, validateHonTurnReceipt, owned),
  orchestrations: (school, conversationId, signal, owned) => {
    if (!UUID.test(conversationId)) throw new HonConversationError('INVALID');
    return read(`${honConversationBase(school)}/conversations/${conversationId.toLowerCase()}/orchestrations`, (body) => {
      try { return verifyOrchestrations(body); } catch { return drift(); }
    }, signal, owned);
  },
  targets: (agent, school, signal, owned) => read(honTargetPath(agent, school),
    verifyTargets(agent === 'marcus' ? verifyCampaignTargets : agent === 'kai' ? verifyCurriculumTargets : verifyLeadTargets), signal, owned),
};

/**
 * 0255 What HON remembers. Notes are school facts the owner saves on purpose; the server re-derives who may read or change
 * them. An add is validated by the same rule the database applies, so a refused note is never sent.
 */
export function prepareSchoolNote(school: HonSchool, text: string): PreparedHonCommand {
  let checked: { text: string };
  try { checked = validateHonSchoolNoteInput({ text: text.trim() }); } catch { throw new HonConversationError('INVALID'); }
  return Object.freeze({ path: `${honConversationBase(school)}/school-notes`, key: crypto.randomUUID(), body: JSON.stringify(checked) });
}
export function prepareSchoolNoteDelete(school: HonSchool, noteId: string): PreparedHonCommand {
  if (!UUID.test(noteId)) throw new HonConversationError('INVALID');
  return Object.freeze({ path: `${honConversationBase(school)}/school-notes/${noteId.toLowerCase()}/delete`, key: crypto.randomUUID(), body: '{}' });
}
export interface HonSchoolNotesApi {
  read(school: HonSchool, signal: AbortSignal, owned?: Owned): Promise<HonSchoolNotes>;
  send(prepared: PreparedHonCommand, owned?: Owned): Promise<HonSchoolNoteReceipt>;
}
export const HON_SCHOOL_NOTES_API: HonSchoolNotesApi = {
  read: (school, signal, owned) => read(`${honConversationBase(school)}/school-notes`, (body) => {
    try { return validateHonSchoolNotes(closed(body, ['data']).data); } catch { return drift(); }
  }, signal, owned),
  send: (prepared, owned) => send(prepared, validateHonSchoolNoteReceipt, owned),
};

/** 0256 How HON talks: one closed tone per school; only the owner changes it (the server decides). */
export function prepareSchoolTone(school: HonSchool, tone: string): PreparedHonCommand {
  let checked: { tone: HonAiTone };
  try { checked = validateHonSchoolToneInput({ tone }); } catch { throw new HonConversationError('INVALID'); }
  return Object.freeze({ path: `${honConversationBase(school)}/tone`, key: crypto.randomUUID(), body: JSON.stringify(checked) });
}
export interface HonSchoolToneApi {
  read(school: HonSchool, signal: AbortSignal, owned?: Owned): Promise<HonSchoolTone>;
  send(prepared: PreparedHonCommand, owned?: Owned): Promise<HonSchoolToneReceipt>;
}
export const HON_SCHOOL_TONE_API: HonSchoolToneApi = {
  read: (school, signal, owned) => read(`${honConversationBase(school)}/tone`, (body) => {
    try { return validateHonSchoolTone(closed(body, ['data']).data); } catch { return drift(); }
  }, signal, owned),
  send: (prepared, owned) => send(prepared, validateHonSchoolToneReceipt, owned),
};

/** 0257 Weekly briefing: the owner's switch and hour, "Email me" for oneself, and a preview. The server decides who may. */
export function prepareBriefingSettings(school: HonSchool, enabled: boolean, sendHour: number): PreparedHonCommand {
  let checked: { enabled: boolean; sendHour: number };
  try { checked = validateSchoolBriefingSettingsInput({ enabled, sendHour }); } catch { throw new HonConversationError('INVALID'); }
  return Object.freeze({ path: `${honConversationBase(school)}/briefing/settings`, key: crypto.randomUUID(), body: JSON.stringify(checked) });
}
export function prepareMyBriefing(school: HonSchool, email: boolean): PreparedHonCommand {
  let checked: { email: boolean };
  try { checked = validateMySchoolBriefingInput({ email }); } catch { throw new HonConversationError('INVALID'); }
  return Object.freeze({ path: `${honConversationBase(school)}/briefing/me`, key: crypto.randomUUID(), body: JSON.stringify(checked) });
}
export function prepareMyDailyBriefing(school: HonSchool, daily: boolean): PreparedHonCommand {
  let checked: { daily: boolean };
  try { checked = validateMyDailySchoolBriefingInput({ daily }); } catch { throw new HonConversationError('INVALID'); }
  return Object.freeze({ path: `${honConversationBase(school)}/briefing/daily`, key: crypto.randomUUID(), body: JSON.stringify(checked) });
}
export interface HonSchoolBriefingApi {
  read(school: HonSchool, signal: AbortSignal, owned?: Owned): Promise<SchoolBriefing>;
  preview(school: HonSchool, signal: AbortSignal, owned?: Owned): Promise<SchoolBriefingPreview>;
  history(school: HonSchool, signal: AbortSignal, owned?: Owned): Promise<SchoolBriefingHistory>;
  send(prepared: PreparedHonCommand, owned?: Owned): Promise<SchoolBriefingReceipt>;
}
export const HON_SCHOOL_BRIEFING_API: HonSchoolBriefingApi = {
  read: (school, signal, owned) => read(`${honConversationBase(school)}/briefing`, (body) => {
    try { return validateSchoolBriefing(closed(body, ['data']).data); } catch { return drift(); }
  }, signal, owned),
  preview: (school, signal, owned) => read(`${honConversationBase(school)}/briefing/preview`, (body) => {
    try { return validateSchoolBriefingPreview(closed(body, ['data']).data); } catch { return drift(); }
  }, signal, owned),
  history: (school, signal, owned) => read(`${honConversationBase(school)}/briefing/history`, (body) => {
    try { return validateSchoolBriefingHistory(closed(body, ['data']).data); } catch { return drift(); }
  }, signal, owned),
  send: (prepared, owned) => send(prepared, validateSchoolBriefingReceipt, owned),
};
