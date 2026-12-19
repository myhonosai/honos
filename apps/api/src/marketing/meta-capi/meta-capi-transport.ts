import { Injectable } from '@nestjs/common';

/** One "Joined" event for one lead, as Meta's Conversions API for CRM takes it. Nothing about the person but Meta's lead id. */
export interface MetaCapiEvent { eventId: string; datasetId: string; accessToken: string; metaLeadId: string; eventName: string; eventTime: Date }
export type MetaCapiOutcome = { outcome: 'SENT'; traceId: string } | { outcome: 'FAILED' | 'RETRYABLE'; failureCode: string };
export interface MetaCapiTransport { send(event: MetaCapiEvent): Promise<MetaCapiOutcome> }
export const META_CAPI_TRANSPORT = Symbol('META_CAPI_TRANSPORT');

export type MetaFetch = (url: string, init: { method: string; headers: Record<string, string>; body: string; signal: AbortSignal; redirect: 'error' }) =>
  Promise<{ status: number; json(): Promise<unknown> }>;
const VERSION = /^v[0-9]{2}\.0$/;
const TRACE = /^[A-Za-z0-9_-]{1,80}$/;
const TIMEOUT_MS = 10_000;

/** Graph API version: HON_META_GRAPH_VERSION when it looks like v23.0, otherwise v23.0. */
export function metaGraphVersion(env: Record<string, string | undefined>): string {
  const v = env.HON_META_GRAPH_VERSION ?? '';
  return VERSION.test(v) ? v : 'v23.0';
}
/** The request body: fixed CRM source fields, the event id (Meta drops repeats of it), the time and Meta's lead id only. */
export function metaCapiBody(event: MetaCapiEvent): Record<string, unknown> {
  return {
    data: [{
      event_name: event.eventName, event_time: Math.floor(event.eventTime.getTime() / 1000), event_id: event.eventId,
      action_source: 'system_generated', user_data: { lead_id: event.metaLeadId },
      custom_data: { event_source: 'crm', lead_event_source: 'HON OS' },
    }],
    access_token: event.accessToken,
  };
}
/** Meta's answer as a closed outcome. Too many requests, a Meta server error or no answer is tried again. */
export function metaCapiOutcome(status: number, body: unknown): MetaCapiOutcome {
  const row = body && typeof body === 'object' && !Array.isArray(body) ? body as Record<string, unknown> : {};
  if (status === 200 && row.events_received === 1) {
    return { outcome: 'SENT', traceId: typeof row.fbtrace_id === 'string' && TRACE.test(row.fbtrace_id) ? row.fbtrace_id : 'none' };
  }
  if (status === 429 || status >= 500) return { outcome: 'RETRYABLE', failureCode: status === 429 ? 'META_RATE_LIMITED' : 'META_SERVER_ERROR' };
  const error = row.error && typeof row.error === 'object' ? row.error as Record<string, unknown> : {};
  if (error.code === 190 || status === 401) return { outcome: 'FAILED', failureCode: 'META_TOKEN_INVALID' };
  if (error.code === 4 || error.code === 17 || error.code === 32 || error.code === 613) return { outcome: 'RETRYABLE', failureCode: 'META_RATE_LIMITED' };
  if (error.code === 10 || error.code === 200 || status === 403) return { outcome: 'FAILED', failureCode: 'META_PERMISSION_DENIED' };
  if (status === 200) return { outcome: 'FAILED', failureCode: 'META_NOT_RECEIVED' };
  return { outcome: 'FAILED', failureCode: 'META_REFUSED' };
}

/**
 * Meta Conversions API over HTTPS. The worker calls this only when the owner approved sends (HON_META_CAPI_APPROVED). The
 * token travels in the request body, never in a URL or a log.
 */
@Injectable()
export class MetaCapiClient implements MetaCapiTransport {
  fetcher: MetaFetch = (url, init) => fetch(url, init) as Promise<{ status: number; json(): Promise<unknown> }>;
  async send(event: MetaCapiEvent): Promise<MetaCapiOutcome> {
    const url = `https://graph.facebook.com/${metaGraphVersion(process.env)}/${event.datasetId}/events`;
    try {
      const response = await this.fetcher(url, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify(metaCapiBody(event)), signal: AbortSignal.timeout(TIMEOUT_MS), redirect: 'error' });
      const body = await response.json().catch(() => null);
      return metaCapiOutcome(response.status, body);
    } catch { return { outcome: 'RETRYABLE', failureCode: 'NO_ANSWER' }; }
  }
}
