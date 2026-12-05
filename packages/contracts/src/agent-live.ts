/**
 * Gemini Live calls (0742 L1, L2 API). A staff member at a school with the live call add-on talks with HON or an analyst on an
 * open line: the browser streams audio straight to Google with a short-lived, locked token the API makes one 60-second
 * window at a time. HON's servers never see audio or a transcript; they only start, renew and end the call.
 */

/** The agents with a live voice, mirrored from hon.agent_live_limits() (HON and the four analysts). */
export const AGENT_LIVE_AGENTS = ['hon', 'claire', 'alex', 'jordan', 'lena'] as const;
export type AgentLiveAgent = (typeof AGENT_LIVE_AGENTS)[number];
/** Each agent's Gemini voice, the same voices the agents read answers with (0652). */
export const AGENT_LIVE_VOICES: Readonly<Record<AgentLiveAgent, string>> = { hon: 'Kore', claire: 'Despina', alex: 'Orus', jordan: 'Iapetus', lena: 'Aoede' };
/** Fixed limits, mirrored from hon.agent_live_limits() (the database owns them). */
export const AGENT_LIVE_LIMITS = {
  maxCallSeconds: 600, dailySecondsPerPerson: 1800, concurrentPerSchool: 2, tokenWindowSeconds: 60, renewWithinSeconds: 30,
  providerId: 'GOOGLE_GEMINI', modelId: 'gemini-3.1-flash-live-preview',
} as const;
/** Why a live call cannot start now. Closed; never a ceiling, price, provider or model name. */
export const AGENT_LIVE_REASONS = ['NOT_INCLUDED', 'ADDON_REQUIRED', 'PAUSED', 'NOT_CONFIGURED', 'DAILY_LIMIT', 'MONTHLY_LIMIT'] as const;
export type AgentLiveReason = (typeof AGENT_LIVE_REASONS)[number];

export interface AgentLiveStatus { live: boolean; reason: AgentLiveReason | null; callSeconds: number }
/** What the browser needs to open the call with Google: the token is single use and works only until windowEndsAt. */
export interface AgentLiveWindow { sessionId: string; token: string; model: string; grantedSeconds: number; maxSeconds: number; windowEndsAt: string }
export interface AgentLiveEndInput { seconds: number }
export interface AgentLiveEnded { sessionId: string; status: 'COMPLETED' | 'FAILED' | 'UNKNOWN'; usedSeconds: number }

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?Z$/;
/** Google's ephemeral token resource name. */
export const AGENT_LIVE_TOKEN = /^auth_tokens\/[A-Za-z0-9._~-]{8,512}$/;

function invalid(): never { throw new Error('Invalid agent live data.'); }
function record(value: unknown, keys: readonly string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid();
  const row = value as Record<string, unknown>;
  if (Object.keys(row).length !== keys.length || keys.some(key => !Object.hasOwn(row, key))) invalid();
  return row;
}
const seconds = (v: unknown, max: number): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 && v <= max;

export function isAgentLiveAgent(value: unknown): value is AgentLiveAgent {
  return typeof value === 'string' && (AGENT_LIVE_AGENTS as readonly string[]).includes(value);
}

export function verifyAgentLiveStatus(value: unknown): AgentLiveStatus {
  const row = record(value, ['live', 'reason', 'callSeconds']);
  if (typeof row.live !== 'boolean' || !seconds(row.callSeconds, AGENT_LIVE_LIMITS.maxCallSeconds) || row.callSeconds % 60 !== 0) invalid();
  if (row.live ? row.reason !== null || row.callSeconds < 60 : !(AGENT_LIVE_REASONS as readonly unknown[]).includes(row.reason) || row.callSeconds !== 0) invalid();
  return { live: row.live, reason: row.reason as AgentLiveReason | null, callSeconds: row.callSeconds };
}

export function verifyAgentLiveWindow(value: unknown): AgentLiveWindow {
  const row = record(value, ['sessionId', 'token', 'model', 'grantedSeconds', 'maxSeconds', 'windowEndsAt']);
  if (typeof row.sessionId !== 'string' || !UUID.test(row.sessionId) || typeof row.token !== 'string' || !AGENT_LIVE_TOKEN.test(row.token)
    || row.model !== `models/${AGENT_LIVE_LIMITS.modelId}` || !seconds(row.maxSeconds, AGENT_LIVE_LIMITS.maxCallSeconds) || row.maxSeconds < 60
    || !seconds(row.grantedSeconds, row.maxSeconds) || row.grantedSeconds < 1 || typeof row.windowEndsAt !== 'string' || !TIME.test(row.windowEndsAt)) invalid();
  return row as unknown as AgentLiveWindow;
}

/** The seconds the browser counted between Google's setup reply and hanging up. */
export function validateAgentLiveEndInput(value: unknown): AgentLiveEndInput {
  const row = record(value, ['seconds']);
  if (!seconds(row.seconds, 86400)) invalid();
  return { seconds: row.seconds };
}

export function verifyAgentLiveEnded(value: unknown): AgentLiveEnded {
  const row = record(value, ['sessionId', 'status', 'usedSeconds']);
  if (typeof row.sessionId !== 'string' || !UUID.test(row.sessionId) || !['COMPLETED', 'FAILED', 'UNKNOWN'].includes(row.status as string)
    || !seconds(row.usedSeconds, AGENT_LIVE_LIMITS.maxCallSeconds)) invalid();
  return row as unknown as AgentLiveEnded;
}
