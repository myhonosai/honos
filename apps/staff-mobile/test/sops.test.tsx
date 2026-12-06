import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react-native';
import { verifySchoolSopList, verifySchoolSopRead } from '@hon/contracts/school-sops';
import { StaffApp } from '../src/StaffApp';
import { byCategory } from '../src/Sops';
import { createStaffApi, type StaffApi } from '../src/api/client';
import { ORG, SCHOOL_A } from './fixtures';

// SOPs in the HON Staff app (docs/architecture/STAFF_MOBILE_SOPS.md).
const A = '44444444-4444-4444-8444-444444444441', B = '44444444-4444-4444-8444-444444444442', C = '44444444-4444-4444-8444-444444444443';
const T = '2026-12-01T17:00:00.000Z', READ = '2026-12-02T09:00:00.000Z', NOW = '2026-12-06T10:00:00.000Z';
const school = { organizationId: ORG, schoolId: SCHOOL_A, schoolName: 'North Test School' };
const summary = (over: Record<string, unknown> = {}) => ({ sopId: A, title: 'Opening the school', category: 'Front desk', status: 'ACTIVE', version: 2, revision: 3,
  updatedAt: T, acknowledgedAt: null, organization: null, ...over });
const list = (sops = [summary()]) => ({ canManage: false, sops });
const detail = (over: Record<string, unknown> = {}) => ({ canManage: false, sop: { ...summary(), body: 'Unlock the front door.\nTurn on the mat lights.', ...over } });
const ack = (over: Record<string, unknown> = {}) => ({ sopId: A, version: 2, acknowledgedAt: NOW, replayed: false, ...over });

describe('SOPs client', () => {
  const calls: { url: string; init: RequestInit }[] = [];
  const client = (status: number, body: unknown) => createStaffApi({ baseUrl: 'https://api.example.test/api', getToken: async () => 't',
    fetchImpl: (async (url: string, init: RequestInit) => { calls.push({ url, init }); return { status, json: async () => body } as Response; }) as unknown as typeof fetch });
  const base = `https://api.example.test/api/v1/organizations/${ORG}/schools/${SCHOOL_A}/sops`;
  beforeEach(() => { calls.length = 0; });

  it('reads the library as a native GET with no key and checks it with the shared verifier', async () => {
    expect(await client(200, { data: list(), meta: {} }).sops(school)).toMatchObject({ ok: true, data: { sops: [{ sopId: A, acknowledgedAt: null }] } });
    expect(calls[0]!.url).toBe(base);
    expect(calls[0]!.init.method).toBe('GET');
    expect(calls[0]!.init.headers).toMatchObject({ Authorization: 'Bearer t' });
    expect(calls[0]!.init.headers).not.toHaveProperty('Idempotency-Key');
    expect(calls[0]!.init.headers).not.toHaveProperty('Origin');
    expect(calls[0]!.init.body).toBeUndefined();
    for (const bad of [list([summary({ status: 'DRAFT' })]), list([summary({ extra: 1 })]), { sops: [] }, { canManage: false, sops: [summary({ sopId: 'x' })] }]) {
      expect(await client(200, { data: bad, meta: {} }).sops(school)).toEqual({ ok: false, state: 'unavailable' });
    }
    expect(await client(200, list()).sops(school)).toEqual({ ok: false, state: 'unavailable' });
    expect(await client(403, { code: 'ORGANIZATION_CRM_FORBIDDEN' }).sops(school)).toEqual({ ok: false, state: 'no-staff-access' });
    expect(await client(401, {}).sops(school)).toEqual({ ok: false, state: 'signed-out' });
  });

  it('reads one SOP only when the answer is that SOP', async () => {
    expect((await client(200, { data: detail(), meta: {} }).sop(school, A.toUpperCase())).ok).toBe(true);
    expect(calls[0]!.url).toBe(`${base}/${A}`);
    expect(await client(200, { data: detail({ sopId: B }), meta: {} }).sop(school, A)).toEqual({ ok: false, state: 'unavailable' });
    const sent = calls.length;
    expect(await client(200, { data: detail(), meta: {} }).sop(school, '../contacts')).toEqual({ ok: false, state: 'unavailable' });
    expect(calls.length).toBe(sent);
  });

  it('acknowledges the version on screen with the exact command, JSON, and no key', async () => {
    expect(await client(200, { data: ack(), meta: {} }).acknowledgeSop(school, A, 2)).toEqual({ ok: true, data: ack() });
    expect(calls[0]!.url).toBe(`${base}/${A}/acknowledge`);
    expect(calls[0]!.init.method).toBe('POST');
    expect(calls[0]!.init.headers).toMatchObject({ 'X-HON-Human-Command': 'school.sop.acknowledge', 'Content-Type': 'application/json' });
    expect(calls[0]!.init.headers).not.toHaveProperty('Idempotency-Key');
    expect(JSON.parse(String(calls[0]!.init.body))).toEqual({ version: 2 });
    // A receipt for another SOP or version is not proof.
    expect(await client(200, { data: ack({ version: 3 }), meta: {} }).acknowledgeSop(school, A, 2)).toEqual({ ok: false, state: 'unknown' });
    expect(await client(200, { data: ack({ sopId: B }), meta: {} }).acknowledgeSop(school, A, 2)).toEqual({ ok: false, state: 'unknown' });
    expect(await client(409, { code: 'SOP_NOT_CURRENT' }).acknowledgeSop(school, A, 2)).toEqual({ ok: false, state: 'changed' });
    expect(await client(403, { code: 'ORGANIZATION_CRM_FORBIDDEN' }).acknowledgeSop(school, A, 2)).toEqual({ ok: false, state: 'no-staff-access' });
    expect(await client(404, { code: 'SOP_NOT_FOUND' }).acknowledgeSop(school, A, 2)).toEqual({ ok: false, state: 'rejected' });
    calls.length = 0;
    expect(await client(200, {}).acknowledgeSop(school, 'x', 2)).toEqual({ ok: false, state: 'rejected' });
    expect(await client(200, {}).acknowledgeSop(school, A, 0)).toEqual({ ok: false, state: 'rejected' });
    expect(calls).toHaveLength(0);
  });
});

describe('SOPs screen', () => {
  const session = { token: async () => 't', save: async () => {}, clear: jest.fn(async () => {}), subscribe: () => () => {} };
  const fakeApi = (patch: Partial<StaffApi> = {}): StaffApi => ({
    whereIWork: async () => ({ ok: true, data: { kind: 'one', school } }),
    todayClasses: jest.fn(async () => ({ ok: false as const, state: 'no-staff-access' as const })), roster: jest.fn(), mark: jest.fn(), findStudents: jest.fn(),
    clock: jest.fn(async () => ({ ok: false as const, state: 'no-staff-access' as const })), punch: jest.fn(),
    myAgents: jest.fn(), startConversation: jest.fn(), ask: jest.fn(), findContacts: jest.fn(), contactCard: jest.fn(), inbox: jest.fn(), conversation: jest.fn(),
    markRead: jest.fn(), reply: jest.fn(), kaiCurricula: jest.fn(), kaiAsk: jest.fn(), kaiRead: jest.fn(), kaiRetry: jest.fn(), kaiSave: jest.fn(), agentVoice: jest.fn(),
    agentSpeak: jest.fn(),
    sops: jest.fn(async () => ({ ok: true as const, data: verifySchoolSopList(list([
      summary(), summary({ sopId: B, title: 'Closing the school', acknowledgedAt: READ }), summary({ sopId: C, title: 'Old waiver steps', category: 'Admin', status: 'ARCHIVED' }),
    ])) })),
    sop: jest.fn(async () => ({ ok: true as const, data: verifySchoolSopRead(detail()) })),
    acknowledgeSop: jest.fn(async () => ({ ok: true as const, data: ack() })),
    ...patch,
  });
  const open = async (api: StaffApi) => {
    await render(<StaffApp api={api} session={session} version="0.1.0" newKey={() => '00000000-0000-4000-8000-000000000001'} />);
    await fireEvent.press(await screen.findByRole('tab', { name: 'SOPs' }));
  };

  it('groups active SOPs by category and leaves archived ones out', () => {
    const groups = byCategory(verifySchoolSopList(list([summary({ title: 'Zed' }), summary({ sopId: B, title: 'Alpha' }), summary({ sopId: C, category: 'Admin' }),
      summary({ sopId: '44444444-4444-4444-8444-444444444444', status: 'ARCHIVED', category: 'Archive' })])).sops);
    expect(groups.map(g => [g.category, g.sops.map(x => x.title)])).toEqual([['Admin', ['Opening the school']], ['Front desk', ['Alpha', 'Zed']]]);
  });

  it('lists what is still to read, opens one, and signs the version on screen', async () => {
    const api = fakeApi();
    await open(api);
    expect(await screen.findByText('1 SOP to read')).toBeTruthy();
    expect(screen.getByText('Front desk')).toBeTruthy();
    expect(screen.queryByText('Old waiver steps')).toBeNull();
    expect(screen.getByRole('button', { name: 'Open Closing the school' })).toBeTruthy();
    await fireEvent.press(screen.getByRole('button', { name: 'Open Opening the school, to read' }));
    expect(await screen.findByText(/Turn on the mat lights/)).toBeTruthy();
    expect(api.sop).toHaveBeenCalledWith(school, A);
    await fireEvent.press(screen.getByRole('button', { name: 'I have read this' }));
    expect(api.acknowledgeSop).toHaveBeenCalledWith(school, A, 2);
    expect(await screen.findByText(/^You read this on/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'I have read this' })).toBeNull();
  });

  it('an SOP updated while open is read again before it can be signed', async () => {
    const sop = jest.fn()
      .mockResolvedValueOnce({ ok: true, data: verifySchoolSopRead(detail()) })
      .mockResolvedValueOnce({ ok: true, data: verifySchoolSopRead(detail({ version: 3, body: 'New steps.' })) });
    const acknowledgeSop = jest.fn(async () => ({ ok: false as const, state: 'changed' as const }));
    await open(fakeApi({ sop, acknowledgeSop }));
    await fireEvent.press(await screen.findByRole('button', { name: 'Open Opening the school, to read' }));
    await fireEvent.press(await screen.findByRole('button', { name: 'I have read this' }));
    expect(await screen.findByText('New steps.')).toBeTruthy();
    expect(screen.getByText('This SOP was just updated. Please read the new version.')).toBeTruthy();
    expect(screen.getByText(/^Version 3/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'I have read this' })).toBeTruthy();
  });

  it('says plainly when the person cannot sign or the library is not available', async () => {
    await open(fakeApi({ acknowledgeSop: jest.fn(async () => ({ ok: false as const, state: 'no-staff-access' as const })) }));
    await fireEvent.press(await screen.findByRole('button', { name: 'Open Opening the school, to read' }));
    await fireEvent.press(await screen.findByRole('button', { name: 'I have read this' }));
    expect(await screen.findByText('Only staff at this school can sign SOPs.')).toBeTruthy();
    await fireEvent.press(screen.getByRole('button', { name: 'Back to SOPs' }));
    expect(await screen.findByText('1 SOP to read')).toBeTruthy();
  });

  it('shows the read failure with a way to try again', async () => {
    await open(fakeApi({ sops: jest.fn(async () => ({ ok: false as const, state: 'unavailable' as const })) }));
    expect(await screen.findByText('SOPs are not available right now. Try again in a moment.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy();
  });

  it('caught up when every active SOP is read', async () => {
    await open(fakeApi({ sops: jest.fn(async () => ({ ok: true as const, data: verifySchoolSopList(list([summary({ acknowledgedAt: READ })])) })) }));
    expect(await screen.findByText('You are all caught up')).toBeTruthy();
  });
});
