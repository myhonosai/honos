import { afterEach, describe, expect, it, vi } from 'vitest';
import type { MetaCapiPage } from '@hon/contracts';
import { loadMetaCapi, saveMetaCapi, MetaCapiAccessError, MetaCapiRefusal } from '../src/components/meta-conversions/http';
import { META_FAILURE_TEXT, metaSaveInput } from '../src/components/meta-conversions/staff-meta-conversions';
import { SCHOOL_SHELL_NAV, schoolShellActiveItem } from '../src/components/school-shell/catalog';

// 0801 Marketing > Meta conversions: dataset id, write-only token, on/off; plain GET read, one guarded save.
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const A = '11111111-1111-4111-8111-111111111111', B = '22222222-2222-4222-8222-222222222222';
const scope = { organizationId: A, schoolId: B };
const TOKEN = 'EAAGsyntheticToken_1234567890WXYZ';
const off = { enabled: false, datasetId: null, tokenSaved: false, tokenHint: null, enabledSince: null, version: 0, updatedAt: null,
  last7Days: { sent: 0, failed: 0, skipped: 0 }, waiting: 0, lastFailure: null };
const at = '2026-12-16T00:00:00.000Z';
const saved = { ...off, datasetId: '123456789012', tokenSaved: true, tokenHint: 'WXYZ', version: 1, updatedAt: at };
const page = (settings: Record<string, unknown> = off, sending = false) => ({ settings, sending }) as unknown as MetaCapiPage;
afterEach(() => vi.restoreAllMocks());

describe('meta conversions http', () => {
  it('reads with a plain GET and checks the answer exactly', async () => {
    const fetcher = vi.spyOn(globalThis, 'fetch').mockResolvedValue(json(200, { data: page() }));
    expect((await loadMetaCapi(scope)).settings.version).toBe(0);
    const [url, init] = fetcher.mock.calls[0]!;
    expect(url).toBe(`/api/v1/organizations/${A}/schools/${B}/meta-conversions`);
    expect(init).toMatchObject({ method: 'GET', credentials: 'same-origin', mode: 'same-origin', cache: 'no-store' });
    fetcher.mockResolvedValue(json(200, { data: { ...page(), sealedToken: 'v1.x' } }));
    await expect(loadMetaCapi(scope)).rejects.toThrow();
  });
  it('sends the token once with its own command and key, and trusts only a matching receipt', async () => {
    const fetcher = vi.spyOn(globalThis, 'fetch').mockResolvedValue(json(200, { data: saved, meta: { replayed: false } }));
    const input = { datasetId: '123456789012', enabled: false, expectedVersion: 0, accessToken: TOKEN };
    expect((await saveMetaCapi(scope, input, 'k1')).tokenHint).toBe('WXYZ');
    const init = fetcher.mock.calls[0]![1] as RequestInit;
    expect(init).toMatchObject({ method: 'POST', body: JSON.stringify(input) });
    expect(init.headers).toMatchObject({ 'X-HON-Human-Command': 'marketing.meta_capi.save', 'Idempotency-Key': 'k1' });
    await expect(saveMetaCapi(scope, { ...input, accessToken: 'EAAGsyntheticToken_1234567890abcd' }, 'k2')).rejects.toThrow();
    await expect(saveMetaCapi(scope, { ...input, enabled: true }, 'k3')).rejects.toThrow();
  });
  it('maps refusals: token required and conflicts are definite, 403 is access', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(json(400, { code: 'META_CAPI_TOKEN_REQUIRED' })).mockResolvedValueOnce(json(409, { code: 'VERSION_CONFLICT' }))
      .mockResolvedValueOnce(json(403, { code: 'META_CAPI_FORBIDDEN' })).mockResolvedValueOnce(json(503, { code: 'META_CAPI_UNAVAILABLE' }));
    const input = { datasetId: '123456789012', enabled: true, expectedVersion: 0 };
    await expect(saveMetaCapi(scope, input, 'k')).rejects.toBeInstanceOf(MetaCapiRefusal);
    await expect(saveMetaCapi(scope, input, 'k')).rejects.toBeInstanceOf(MetaCapiRefusal);
    await expect(loadMetaCapi(scope)).rejects.toBeInstanceOf(MetaCapiAccessError);
    await expect(saveMetaCapi(scope, input, 'k')).rejects.toThrow(/may or may not have gone through/);
  });
});

describe('meta conversions page', () => {
  const draft = (over = {}) => ({ datasetId: '', enabled: false, token: '', removeToken: false, ...over });
  it('builds the save body and never sends a token field unless one was typed or removal was ticked', () => {
    expect(metaSaveInput(draft({ datasetId: '123456789012', token: TOKEN }), page())).toEqual({ datasetId: '123456789012', enabled: false, expectedVersion: 0, accessToken: TOKEN });
    expect(metaSaveInput(draft({ datasetId: '123456789012', enabled: true }), page(saved))).toEqual({ datasetId: '123456789012', enabled: true, expectedVersion: 1 });
    expect(metaSaveInput(draft({ datasetId: '123456789012', removeToken: true }), page(saved))).toEqual({ datasetId: '123456789012', enabled: false, expectedVersion: 1, accessToken: null });
  });
  it('says what to fix before asking the server', () => {
    expect(metaSaveInput(draft({ datasetId: 'abc' }), page())).toMatch(/numbers only/);
    expect(metaSaveInput(draft({ datasetId: '123456789012', token: 'short' }), page())).toMatch(/access token/);
    expect(metaSaveInput(draft({ token: TOKEN }), page())).toMatch(/dataset ID with the token/);
    expect(metaSaveInput(draft({ datasetId: '123456789012', enabled: true }), page())).toMatch(/to turn this on/);
    expect(metaSaveInput(draft({ datasetId: '999999999999' }), page(saved))).toMatch(/entered again/);
    expect(metaSaveInput(draft({ datasetId: '123456789012', enabled: true, removeToken: true }), page(saved))).toMatch(/to turn this on/);
  });
  it('explains every failure code the sender records', () => {
    for (const code of ['META_TOKEN_INVALID', 'META_PERMISSION_DENIED', 'META_REFUSED', 'META_NOT_RECEIVED', 'META_RATE_LIMITED', 'META_SERVER_ERROR', 'NO_ANSWER',
      'TOKEN_NOT_OPENED', 'LEASE_EXPIRED', 'UNVERIFIED_CLAIM']) expect(META_FAILURE_TEXT[code]).toBeTruthy();
  });
  it('sits under Ads in the Marketing menu', () => {
    expect(SCHOOL_SHELL_NAV.find(g => g.key === 'ads')!.routes.map(r => r.href)).toContain('/staff/marketing/meta-conversions');
    expect(schoolShellActiveItem('/staff/marketing/meta-conversions')?.key).toBe('ads');
  });
});
