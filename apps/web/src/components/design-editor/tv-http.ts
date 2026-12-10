import {
  DESIGN_TV_COMMAND, DESIGN_TV_TOKEN, validateSetDesignTvInput, verifyDesignTvPhoto, verifyDesignTvReceipt, verifyDesignTvShow, verifyDesignTvState,
  type DesignTvPhoto, type DesignTvReceipt, type DesignTvShow, type DesignTvState, type SetDesignTvInput,
} from '@hon/contracts';
import type { DesignsScope } from './http';

/**
 * 0779 lobby TV link. Staff calls are same-origin and checked again by the server (creative.design.read / .manage); the
 * public TV read sends only the token, with no cookie. Every answer is checked against the contract.
 */
export class TvError extends Error { constructor(readonly code: string, readonly status: number) { super(code); } }
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function base(scope: DesignsScope, designId: string): string {
  if (!UUID.test(scope.organizationId) || !UUID.test(scope.schoolId) || !UUID.test(designId)) throw new TvError('INVALID', 0);
  return `/api/v1/organizations/${scope.organizationId.toLowerCase()}/schools/${scope.schoolId.toLowerCase()}/creative-studio/designs/${designId.toLowerCase()}/tv`;
}
async function call(url: string, method: 'GET' | 'POST', body?: unknown, key?: string): Promise<{ data: unknown; meta?: unknown }> {
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (method === 'POST') { headers['Content-Type'] = 'application/json'; headers['X-HON-Human-Command'] = DESIGN_TV_COMMAND; headers['Idempotency-Key'] = key!; }
  let response: Response;
  try {
    response = await fetch(url, { method, credentials: 'same-origin', mode: 'same-origin', redirect: 'error', cache: 'no-store', referrerPolicy: 'no-referrer', headers,
      ...(method === 'POST' ? { body: JSON.stringify(body) } : {}) });
  } catch { throw new TvError('NETWORK', 0); }
  const value: unknown = await response.json().catch(() => null);
  const root = value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
  if (!response.ok) throw new TvError(typeof root.code === 'string' && /^[A-Z_]{1,60}$/.test(root.code) ? root.code : 'UNKNOWN', response.status);
  if (!Object.hasOwn(root, 'data')) throw new TvError('UNKNOWN', response.status);
  return root as { data: unknown; meta?: unknown };
}
const checked = <T>(verify: () => T): T => { try { return verify(); } catch { throw new TvError('UNKNOWN', 200); } };

export type DesignTvApi = Readonly<{
  read: (scope: DesignsScope, designId: string) => Promise<DesignTvState>;
  set: (scope: DesignsScope, input: SetDesignTvInput, key: string) => Promise<DesignTvReceipt>;
}>;
export const designTvApi: DesignTvApi = {
  read: async (scope, designId) => { const r = await call(base(scope, designId), 'GET'); return checked(() => verifyDesignTvState(r.data, designId.toLowerCase())); },
  set: async (scope, value, key) => {
    const input = checked(() => validateSetDesignTvInput({ ...value, designId: value.designId.toLowerCase() }));
    const r = await call(base(scope, input.designId), 'POST', { action: input.action, secondsPerSlide: input.secondsPerSlide }, key);
    const meta = r.meta as { replayed?: unknown } | undefined;
    return checked(() => verifyDesignTvReceipt({ result: r.data, replayed: meta?.replayed }, input));
  },
};

/** The address a TV opens: this site's origin plus /tv/<token>. */
export function tvLinkUrl(origin: string, token: string): string {
  if (!DESIGN_TV_TOKEN.test(token)) throw new TvError('INVALID', 0);
  return `${origin.replace(/\/$/, '')}/tv/${token}`;
}

export type TvRead = { state: 'GONE' | 'UNAVAILABLE' } | { state: 'READY'; show: DesignTvShow };
async function publicJson(url: string, signal?: AbortSignal): Promise<{ status: number; data?: unknown }> {
  const r = await fetch(url, { credentials: 'omit', cache: 'no-store', redirect: 'error', referrerPolicy: 'no-referrer', headers: { Accept: 'application/json' }, ...(signal ? { signal } : {}) });
  if (r.status !== 200) return { status: r.status };
  const body = await r.json() as unknown;
  if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).length !== 1 || !Object.hasOwn(body, 'data')) return { status: 0 };
  return { status: 200, data: (body as { data: unknown }).data };
}
/** The public TV read: only the token is sent. A gone link (404 or 400) is GONE; anything else that fails is UNAVAILABLE. */
export async function readTvShow(token: string, signal?: AbortSignal): Promise<TvRead> {
  if (!DESIGN_TV_TOKEN.test(token)) return { state: 'GONE' };
  try {
    const r = await publicJson(`/api/v1/public/design-tv/${token}`, signal);
    if (r.status === 404 || r.status === 400) return { state: 'GONE' };
    if (r.status !== 200) return { state: 'UNAVAILABLE' };
    return { state: 'READY', show: verifyDesignTvShow(r.data) };
  } catch { return { state: 'UNAVAILABLE' }; }
}
export async function readTvPhoto(token: string, photoId: string, signal?: AbortSignal): Promise<DesignTvPhoto> {
  if (!DESIGN_TV_TOKEN.test(token) || !UUID.test(photoId)) throw new TvError('INVALID', 0);
  const r = await publicJson(`/api/v1/public/design-tv/${token}/photos/${photoId.toLowerCase()}`, signal);
  if (r.status !== 200) throw new TvError('PHOTO', r.status);
  return verifyDesignTvPhoto(r.data);
}
