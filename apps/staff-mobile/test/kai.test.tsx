import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react-native';
import { StaffApp } from '../src/StaffApp';
import { createStaffApi, type StaffApi } from '../src/api/client';
import { verifyMyAgents } from '../src/api/hon';
import { kaiRequest, verifyKaiCurricula, verifyKaiDraft } from '../src/api/kai';
import { ORG, SCHOOL_A, SCHOOL_B } from './fixtures';

const CUR = '44444444-4444-4444-8444-444444444444', ID = '55555555-5555-4555-8555-555555555555', WORK = '66666666-6666-4666-8666-666666666666', AR = '77777777-7777-4777-8777-777777777777';
const school = { organizationId: ORG, schoolId: SCHOOL_A, schoolName: 'North Test School' };
const curricula = { data: { items: [{ id: CUR, name: 'Kids Karate', version: 3 }] } };
const view = (patch: Record<string, unknown> = {}) => ({ data: { id: ID, schoolId: SCHOOL_A, curriculumId: CUR, workItemId: WORK, status: 'AWAITING_APPROVAL', reason: null, actionRequestId: AR,
  draft: { title: 'Beginner front kick', content: 'Warm up 10 minutes. Front kick drills. Partner work.' }, inputTokens: 100, outputTokens: 200, providerCostMicrounits: 50, customerCredits: 2, ...patch } });
const readiness = { data: { contract: true, providerRoute: true, entitlement: true, authorization: true, availableAgentKeys: ['kai'], honReply: true, businessPerformance: false,
  availableAnalystKeys: [], asOf: '2026-12-04T04:00:00.000000Z' }, meta: { requestId: ID, correlationId: ID } };

describe('Kai response checks', () => {
  it('reads the curricula and a draft for this school, curriculum and request only', () => {
    expect(verifyKaiCurricula(curricula)).toEqual([{ id: CUR, name: 'Kids Karate', version: 3 }]);
    expect(verifyKaiDraft(view(), { schoolId: SCHOOL_A, curriculumId: CUR }).draft?.title).toBe('Beginner front kick');
    expect(verifyKaiDraft(view(), { schoolId: SCHOOL_A, id: ID }).status).toBe('AWAITING_APPROVAL');
    for (const [body, expect_] of [
      [view(), { schoolId: SCHOOL_B }], [view(), { schoolId: SCHOOL_A, curriculumId: WORK }], [view(), { schoolId: SCHOOL_A, id: WORK }],
      [view({ extra: 1 }), { schoolId: SCHOOL_A }], [view({ status: 'DONE' }), { schoolId: SCHOOL_A }], [view({ draft: { title: 'x', content: 'see https://evil.example' } }), { schoolId: SCHOOL_A }],
      [view({ customerCredits: -1 }), { schoolId: SCHOOL_A }], [{ data: view().data, meta: {} }, { schoolId: SCHOOL_A }],
    ] as const) expect(() => verifyKaiDraft(body, expect_ as { schoolId: string })).toThrow();
    expect(() => verifyKaiCurricula({ data: { items: [{ id: CUR, name: 'A', version: 0 }] } })).toThrow();
  });
  it('asks with a curriculum and an optional plain brief; links and secrets are refused', () => {
    expect(kaiRequest(CUR, '  45 minutes  ')).toEqual({ curriculumId: CUR, brief: '45 minutes' });
    expect(kaiRequest(CUR, '')).toEqual({ curriculumId: CUR });
    expect(kaiRequest(CUR, 'see www.example.com')).toBeNull();
    expect(kaiRequest('nope', '')).toBeNull();
  });
  it('Kai is its own chip, not a web-only agent', () => {
    expect(verifyMyAgents(readiness)).toEqual({ askable: ['hon'], kai: true, webOnly: [], ready: true });
  });
});

describe('Kai client', () => {
  const calls: { url: string; init: RequestInit }[] = [];
  const client = (status: number, body: unknown) => createStaffApi({ baseUrl: 'https://api.example.test/api', getToken: async () => 't',
    fetchImpl: (async (url: string, init: RequestInit) => { calls.push({ url, init }); return { status, json: async () => body } as Response; }) as unknown as typeof fetch });
  beforeEach(() => { calls.length = 0; });
  it('asks Kai as a native teaching-assistant command with the key; retry and save reuse the request id as key', async () => {
    const r = await client(200, view({ status: 'SENDING', draft: null, actionRequestId: null })).kaiAsk(school, CUR, 'Beginners', '88888888-8888-4888-8888-888888888888');
    expect(r.ok).toBe(true);
    expect(calls[0]!.url).toBe('https://api.example.test/api/v1/staff/teaching-assistant');
    expect(calls[0]!.init.headers).toMatchObject({ Authorization: 'Bearer t', 'X-HON-Human-Command': 'teaching-assistant', 'Idempotency-Key': '88888888-8888-4888-8888-888888888888' });
    expect(JSON.parse(String(calls[0]!.init.body))).toEqual({ curriculumId: CUR, brief: 'Beginners' });
    await client(200, view()).kaiSave(school, ID);
    expect(calls[1]!.url).toBe(`https://api.example.test/api/v1/staff/teaching-assistant/${ID}/save-approved`);
    expect(calls[1]!.init.headers).toMatchObject({ 'Idempotency-Key': ID });
    expect(JSON.parse(String(calls[1]!.init.body))).toEqual({});
    await client(200, curricula).kaiCurricula(school);
    expect(calls[2]!.url).toBe('https://api.example.test/api/v1/staff/teaching-assistant/curricula');
    expect(calls[2]!.init.headers).not.toHaveProperty('Idempotency-Key');
  });
  it('a draft for another school is not shown; refusals map plainly; a bad brief is never sent', async () => {
    expect(await client(200, view({ schoolId: SCHOOL_B })).kaiRead(school, ID)).toEqual({ ok: false, state: 'unavailable' });
    expect(await client(403, { code: 'TEACHING_ASSISTANT_SCOPE_DENIED' }).kaiAsk(school, CUR, '', '88888888-8888-4888-8888-888888888888')).toEqual({ ok: false, state: 'no-staff-access' });
    expect(await client(409, { code: 'TEACHING_ASSISTANT_CONFLICT' }).kaiAsk(school, CUR, '', '88888888-8888-4888-8888-888888888888')).toEqual({ ok: false, state: 'unknown' });
    expect(await client(200, view()).kaiAsk(school, CUR, 'https://x.example', '88888888-8888-4888-8888-888888888888')).toEqual({ ok: false, state: 'rejected' });
    expect(calls.length).toBe(3);
  });
});

describe('Kai in the HON tab', () => {
  let n = 0;
  const newKey = jest.fn(() => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`);
  const session = { token: async () => 't', save: async () => {}, clear: jest.fn(async () => {}), subscribe: () => () => {} };
  const fakeApi = (patch: Partial<StaffApi> = {}): StaffApi => ({
    whereIWork: async () => ({ ok: true, data: { kind: 'one', school } }),
    todayClasses: jest.fn(async () => ({ ok: false as const, state: 'no-staff-access' as const })), roster: jest.fn(), mark: jest.fn(), findStudents: jest.fn(),
    clock: jest.fn(async () => ({ ok: false as const, state: 'no-staff-access' as const })), punch: jest.fn(),
    myAgents: jest.fn(async () => ({ ok: true as const, data: verifyMyAgents(readiness) })), startConversation: jest.fn(), ask: jest.fn(),
    findContacts: jest.fn(), contactCard: jest.fn(), inbox: jest.fn(), conversation: jest.fn(), markRead: jest.fn(), reply: jest.fn(),
    kaiCurricula: jest.fn(async () => ({ ok: true as const, data: verifyKaiCurricula(curricula) })),
    kaiAsk: jest.fn(async () => ({ ok: true as const, data: verifyKaiDraft(view(), { schoolId: SCHOOL_A }) })),
    kaiRead: jest.fn(), kaiRetry: jest.fn(), agentVoice: jest.fn(), agentSpeak: jest.fn(), sops: jest.fn(), sop: jest.fn(), acknowledgeSop: jest.fn(),
    kaiSave: jest.fn(async () => ({ ok: true as const, data: verifyKaiDraft(view({ status: 'SAVED' }), { schoolId: SCHOOL_A }) })),
    ...patch,
  });
  const openKai = async (api: StaffApi) => {
    await render(<StaffApp api={api} session={session} version="0.1.0" newKey={newKey} />);
    await fireEvent.press(await screen.findByRole('tab', { name: 'HON' }));
    await fireEvent.press(await screen.findByRole('button', { name: 'Ask Kai, Teaching' }));
  };
  it('picks the curriculum, asks Kai, shows the draft and saves it after approval', async () => {
    const api = fakeApi();
    await openKai(api);
    expect(await screen.findByRole('button', { name: 'Curriculum Kids Karate', selected: true })).toBeTruthy();
    await fireEvent.changeText(screen.getByLabelText('What Kai should focus on'), 'Beginners');
    await fireEvent.press(screen.getByRole('button', { name: 'Write the draft' }));
    expect(await screen.findByText('Beginner front kick')).toBeTruthy();
    expect(screen.getByText('Waiting for approval')).toBeTruthy();
    expect(api.kaiAsk).toHaveBeenCalledWith(school, CUR, 'Beginners', expect.any(String));
    await fireEvent.press(screen.getByRole('button', { name: 'Save to Teaching studio' }));
    expect(await screen.findByText('Saved to the Teaching studio')).toBeTruthy();
    expect(api.kaiSave).toHaveBeenCalledWith(school, ID);
  });
  it('an unknown outcome keeps the same key for the retry; a changed brief gets a new key', async () => {
    const kaiAsk = jest.fn(async () => ({ ok: false as const, state: 'unknown' as const }));
    await openKai(fakeApi({ kaiAsk }));
    await fireEvent.press(await screen.findByRole('button', { name: 'Write the draft' }));
    expect(await screen.findByText('Not sure it went through. Tap the button again to retry safely.')).toBeTruthy();
    await fireEvent.press(screen.getByRole('button', { name: 'Write the draft' }));
    await fireEvent.changeText(screen.getByLabelText('What Kai should focus on'), 'Advanced');
    await fireEvent.press(screen.getByRole('button', { name: 'Write the draft' }));
    const keys = (kaiAsk.mock.calls as unknown[][]).map(c => c[3]);
    expect(keys[0]).toBe(keys[1]);
    expect(keys[2]).not.toBe(keys[0]);
  });
  it('no published curricula: says where to publish one', async () => {
    await openKai(fakeApi({ kaiCurricula: async () => ({ ok: true, data: [] }) }));
    expect(await screen.findByText('No published curricula yet')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Write the draft' })).toBeNull();
  });
});
