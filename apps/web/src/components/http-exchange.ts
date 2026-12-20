import { reportConfirmedSessionInvalidation } from './session-invalidation';

/** A human command: its X-HON-Human-Command name, JSON body and Idempotency-Key. */
export type HumanCommand = Readonly<{ name: string; body: string; key: string }>;
const JSON_TYPE = /^application\/json(?:\s*;|$)/i;

/**
 * One same-origin request to the HON API: GET, or POST for a command. A 401 ends the session only when the request is still
 * the one shown (`owned`), then throws fail('SESSION'). A non-JSON or redirected answer gives value null; an answer over
 * `maxBytes` throws fail('UNKNOWN'). Each screen maps status and value to its own errors.
 */
export async function exchangeJson(path: string, signal: AbortSignal, owned: () => boolean, fail: (kind: 'SESSION' | 'UNKNOWN') => Error,
  command?: HumanCommand, maxBytes = 1_000_000): Promise<{ status: number; value: unknown }> {
  const r = await fetch(path, { method: command ? 'POST' : 'GET', credentials: 'same-origin', mode: 'same-origin', cache: 'no-store', redirect: 'error',
    referrerPolicy: 'no-referrer', signal,
    headers: { Accept: 'application/json', ...(command ? { 'Content-Type': 'application/json', 'X-HON-Human-Command': command.name, 'Idempotency-Key': command.key } : {}) },
    ...(command ? { body: command.body } : {}) });
  // A retired request (aborted, or no longer the one shown) never ends a newer session.
  signal.throwIfAborted();
  if (r.status === 401) { if (owned()) reportConfirmedSessionInvalidation(); throw fail('SESSION'); }
  if (r.redirected || !JSON_TYPE.test(r.headers.get('content-type') ?? '')) return { status: r.status, value: null };
  const text = await r.text();
  if (text.length > maxBytes) throw fail('UNKNOWN');
  try { return { status: r.status, value: JSON.parse(text) as unknown }; } catch { return { status: r.status, value: null }; }
}
