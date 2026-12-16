import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadParentAlerts, saveParentAlerts, ParentAlertsAccessError, ParentAlertsRefusal } from '../src/components/parent-alerts/http';
import { PARENT_ALERT_ROWS } from '../src/components/parent-alerts/staff-parent-alerts';
import { SCHOOL_SHELL_NAV } from '../src/components/school-shell/catalog';

// 0800 Parent app > Notifications: the four automatic alert switches, plain GET read, one guarded save.
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const A = '11111111-1111-4111-8111-111111111111', B = '22222222-2222-4222-8222-222222222222';
const scope = { organizationId: A, schoolId: B };
const off = { invoiceIssued: false, paymentReceived: false, beltResult: false, classReminder: false };
const zero = { invoiceIssued: 0, paymentReceived: 0, beltResult: 0, classReminder: 0 };
afterEach(() => vi.restoreAllMocks());

describe('parent alerts http', () => {
  it('reads with a plain GET and checks the answer exactly', async () => {
    const fetcher = vi.spyOn(globalThis, 'fetch').mockResolvedValue(json(200, { data: { ...off, version: 0, updatedAt: null, sentLast7Days: zero } }));
    expect((await loadParentAlerts(scope)).version).toBe(0);
    const [url, init] = fetcher.mock.calls[0]!;
    expect(url).toBe(`/api/v1/organizations/${A}/schools/${B}/parent-alerts`);
    expect(init).toMatchObject({ method: 'GET', credentials: 'same-origin', mode: 'same-origin' });
    fetcher.mockResolvedValue(json(200, { data: { ...off, classReminder: true, version: 0, updatedAt: null, sentLast7Days: zero } }));
    await expect(loadParentAlerts(scope)).rejects.toThrow();
  });
  it('saves all four switches at the expected version with its own command and key', async () => {
    const saved = { ...off, classReminder: true, version: 1, updatedAt: '2026-12-16T00:00:00.000Z', sentLast7Days: zero };
    const fetcher = vi.spyOn(globalThis, 'fetch').mockResolvedValue(json(200, { data: saved, meta: { replayed: false } }));
    expect((await saveParentAlerts(scope, { ...off, classReminder: true }, 0, 'k1')).classReminder).toBe(true);
    const init = fetcher.mock.calls[0]![1] as RequestInit;
    expect(init).toMatchObject({ method: 'POST', body: JSON.stringify({ ...off, classReminder: true, expectedVersion: 0 }) });
    expect(init.headers).toMatchObject({ 'X-HON-Human-Command': 'parent_alerts.set', 'Idempotency-Key': 'k1' });
    // An answer that does not match what was asked is never trusted.
    await expect(saveParentAlerts(scope, { ...off, beltResult: true }, 0, 'k2')).rejects.toThrow();
  });
  it('maps refusals: version conflict is definite, 403 is access', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(json(409, { code: 'VERSION_CONFLICT' })).mockResolvedValueOnce(json(403, { code: 'PARENT_ALERTS_FORBIDDEN' }));
    await expect(saveParentAlerts(scope, off, 3, 'k')).rejects.toBeInstanceOf(ParentAlertsRefusal);
    await expect(loadParentAlerts(scope)).rejects.toBeInstanceOf(ParentAlertsAccessError);
  });
});

describe('parent alerts page', () => {
  it('shows the exact phone line of each switch, matching the server text', () => {
    expect(Object.keys(PARENT_ALERT_ROWS).sort()).toEqual(['beltResult', 'classReminder', 'invoiceIssued', 'paymentReceived']);
    expect(PARENT_ALERT_ROWS.classReminder.text).toBe('Reminder: you have a class in the next 2 hours.');
    expect(PARENT_ALERT_ROWS.invoiceIssued.text).toBe('You have a new invoice in the app.');
  });
  it('is in the Parent app menu', () => {
    const parentApp = SCHOOL_SHELL_NAV.find(g => g.key === 'parentApp')!;
    expect(parentApp.routes.map(r => r.href)).toContain('/staff/family-messages/notifications');
  });
});
