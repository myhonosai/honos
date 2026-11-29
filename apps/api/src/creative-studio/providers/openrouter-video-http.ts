import { CreativeProviderRuntimeError } from '../creative-provider-runtime.js';
import { allowedDownloadUrl, creativeRequestJson, CreativeTransportError, isRecord, SUBMIT_REFUSED_STATUSES, type CreativeFetch } from './creative-provider-http.js';

/**
 * OpenRouter's video job API, shared by every OpenRouter video model HON uses (checked 2026-11-29 against the public
 * /api/v1/videos docs and the /api/v1/videos/models list). Only the job API lives here; each adapter owns its models.
 */
export const OPENROUTER_VIDEO_HTTP = {
  baseUrl: 'https://openrouter.ai',
  submitPath: '/api/v1/videos',
  statusPath: (jobId: string) => `/api/v1/videos/${encodeURIComponent(jobId)}`,
  pendingStatuses: ['pending', 'in_progress'] as readonly string[],
  refusedStatuses: ['failed', 'cancelled', 'expired'] as readonly string[],
  completedStatus: 'completed',
  /** Host of the signed links in `urls` (confirmed by the owner-approved test call, 2026-11-29). */
  downloadHosts: ['openrouter.ai'] as readonly string[],
  /** That link answers 302 to a signed Google Cloud Storage link; the download step may follow it there and nowhere else. */
  redirectHosts: ['storage.googleapis.com'] as readonly string[],
} as const;

/** OpenRouter's video job id format. */
export const OPENROUTER_VIDEO_JOB_ID = /^gen-vid-\d{1,20}-[0-9A-Za-z]{20}$/;
const KEY = /^[A-Za-z0-9_-]{16,200}$/;

export function openRouterKey(env: NodeJS.ProcessEnv): string | null { const k = env.OPENROUTER_API_KEY?.trim(); return k && KEY.test(k) ? k : null; }

export interface OpenRouterVideoTransport { send: CreativeFetch; base: string; timeoutMs?: number | undefined }

/** One submit. A clear refusal is FAILED (credits back); anything that might have been accepted is UNKNOWN (held for HQ). */
export async function submitOpenRouterVideo(t: OpenRouterVideoTransport, key: string, body: Record<string, unknown>): Promise<string> {
  let answer;
  try {
    answer = await creativeRequestJson(t.send, `${t.base}${OPENROUTER_VIDEO_HTTP.submitPath}`, { method: 'POST', body, headers: { Authorization: `Bearer ${key}` } },
      { timeoutMs: t.timeoutMs ?? 20_000, maxBytes: 16_384 });
  } catch (error) {
    if (error instanceof CreativeTransportError) throw new CreativeProviderRuntimeError('UNKNOWN', 'PROVIDER_UNKNOWN');
    throw error;
  }
  if (SUBMIT_REFUSED_STATUSES.includes(answer.status)) throw new CreativeProviderRuntimeError('FAILED', 'PROVIDER_REJECTED');
  const id = isRecord(answer.body) ? answer.body.id : undefined;
  if (answer.status !== 200 && answer.status !== 202) throw new CreativeProviderRuntimeError('UNKNOWN', 'PROVIDER_UNKNOWN');
  if (typeof id !== 'string' || !OPENROUTER_VIDEO_JOB_ID.test(id)) throw new CreativeProviderRuntimeError('UNKNOWN', 'PROVIDER_UNKNOWN');
  return id;
}

/** PENDING, or a finished job's signed download link and the cost OpenRouter reported (micro-USD, null when not stated). */
export type OpenRouterVideoPoll = { state: 'PENDING' } | { state: 'DONE'; url: string; costMicros: number | null };

export async function pollOpenRouterVideo(t: OpenRouterVideoTransport, key: string, jobId: string, hosts: readonly string[]): Promise<OpenRouterVideoPoll> {
  const answer = await creativeRequestJson(t.send, `${t.base}${OPENROUTER_VIDEO_HTTP.statusPath(jobId)}`, { method: 'GET', headers: { Authorization: `Bearer ${key}` } },
    { timeoutMs: t.timeoutMs ?? 15_000, maxBytes: 65_536 });
  const data = answer.status === 200 && isRecord(answer.body) ? answer.body : undefined;
  // Anything but a clear answer about this job is retried by the worker until the deadline (never a guessed outcome).
  if (!data || typeof data.status !== 'string' || data.id !== jobId) throw new Error('openrouter video poll unanswered');
  const status = data.status.toLowerCase();
  const cost = isRecord(data.usage) && typeof data.usage.cost === 'number' && Number.isFinite(data.usage.cost) && data.usage.cost >= 0 && data.usage.cost < 1_000_000
    ? Math.round(data.usage.cost * 1_000_000) : null;
  if (OPENROUTER_VIDEO_HTTP.pendingStatuses.includes(status)) return { state: 'PENDING' };
  if (OPENROUTER_VIDEO_HTTP.refusedStatuses.includes(status)) throw new CreativeProviderRuntimeError('FAILED', 'PROVIDER_REJECTED', cost, cost === null ? 'HON_ESTIMATE' : 'PROVIDER_REPORTED');
  if (status !== OPENROUTER_VIDEO_HTTP.completedStatus) throw new CreativeProviderRuntimeError('UNKNOWN', 'PROVIDER_UNKNOWN');
  // Only the signed link (no key needed); the key is never handed to the download step.
  const url = Array.isArray(data.urls) ? allowedDownloadUrl(data.urls[0], hosts) : null;
  if (!url) throw new CreativeProviderRuntimeError('UNKNOWN', 'PROVIDER_UNKNOWN');
  return { state: 'DONE', url, costMicros: cost };
}
