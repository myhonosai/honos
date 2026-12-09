import { validateHonDemoRequestInput, type HonDemoRequestInput } from '@hon/contracts';

/** 0775 the public book-a-demo form. No sign-in and no cookies; the idempotency key makes Try again exact. */
export type HonDemoResult = 'accepted' | 'invalid' | 'rate-limited' | 'unknown';
export const HON_DEMO_PATH = '/api/v1/public/hon/demo-requests';

export function honDemoKey(random: (a: Uint8Array) => Uint8Array = (a) => crypto.getRandomValues(a)): string {
  return Array.from(random(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('');
}

export async function submitHonDemo(input: HonDemoRequestInput, key: string, signal: AbortSignal): Promise<HonDemoResult> {
  let body: string;
  try { body = JSON.stringify(validateHonDemoRequestInput(input)); } catch { return 'invalid'; }
  let r: Response;
  try {
    r = await fetch(HON_DEMO_PATH, { method: 'POST', credentials: 'omit', mode: 'same-origin', cache: 'no-store', redirect: 'error', signal,
      headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'Idempotency-Key': key }, body });
  } catch { return 'unknown'; }
  return r.status === 202 ? 'accepted' : r.status === 400 ? 'invalid' : r.status === 429 ? 'rate-limited' : 'unknown';
}
export type HonDemoApi = { submit: typeof submitHonDemo };
export const honDemoApi: HonDemoApi = { submit: submitHonDemo };
