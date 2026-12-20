import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { AI_AUTO_SEND_SET_COMMAND, type MayaCheckInView } from '@hon/contracts';
import { AI_AUTO_SEND_API, AiAutoSendError, AiAutoSendView, aiAutoSendCopy, prepareAiAutoSend } from '../src/components/ai-auto-send/ai-auto-send';
import { AUTO_SEND_MESSAGES } from '../src/components/chad-follow-up-assistant-http';
import { withAutoSend } from '../src/components/chad-follow-up-assistant-workbench';
import { chadSendSummary } from '../src/components/chad-draft-send-plan';
import { verifyChadSendView, type ChadSendView } from '../src/components/chad-draft-send-http';
import { mayaCheckInApi, mayaCheckInErrorFor } from '../src/components/hon-command/maya-check-in-http';
import { MayaCheckIn, mayaCheckInSummary } from '../src/components/maya-at-risk/maya-check-in';

// 0813 automatic AI sending: the owner's switch, and "Send automatically" when asking Chad or Maya. Off by default.
const ORG = '11111111-1111-4111-8111-111111111111', SCHOOL = '22222222-2222-4222-8222-222222222222', ID = '33333333-3333-4333-8333-333333333333';
const MEMBER = '55555555-5555-4555-8555-555555555555', T = '2026-12-20T08:00:00.000Z';
const scope = { organizationId: ORG, schoolId: SCHOOL };
const SETTINGS = { enabled: false, version: 0, changedAt: null, changedBy: null, canChange: true };
const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { 'Content-Type': 'application/json' } });
const noop = () => {};
const view = (over: Partial<React.ComponentProps<typeof AiAutoSendView>> = {}) => renderToStaticMarkup(<AiAutoSendView
  {...{ language: 'en', phase: 'READY' as const, settings: SETTINGS, pending: null, onChange: noop, onRetry: noop, ...over }}/>);
beforeEach(() => { vi.stubGlobal('window', new EventTarget()); });
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it('reads the switch with a plain GET and changes it with the command header, a frozen key and the version read', async () => {
  const f = vi.fn(async () => json({ data: SETTINGS, meta: { requestId: ID } }));
  vi.stubGlobal('fetch', f);
  await expect(AI_AUTO_SEND_API.read(scope, new AbortController().signal)).resolves.toEqual(SETTINGS);
  const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
  expect(url).toBe(`/api/v1/organizations/${ORG}/schools/${SCHOOL}/ai-auto-send`); expect(init.method).toBe('GET');
  const p = prepareAiAutoSend(scope, true, 0);
  expect(Object.isFrozen(p)).toBe(true); expect(JSON.parse(p.body)).toEqual({ enabled: true, expectedVersion: 0 });
  f.mockResolvedValueOnce(json({ data: { settings: { ...SETTINGS, enabled: true, version: 1, changedAt: T, changedBy: 'Sample Owner' }, replayed: false } }));
  expect((await AI_AUTO_SEND_API.send(p)).enabled).toBe(true);
  const sentInit = (f.mock.calls[1] as unknown as [string, RequestInit])[1];
  expect(sentInit.headers).toMatchObject({ 'X-HON-Human-Command': AI_AUTO_SEND_SET_COMMAND, 'Idempotency-Key': p.key });
  for (const [status, kind] of [[403, 'FORBIDDEN'], [409, 'CONFLICT'], [503, 'UNKNOWN']] as const) {
    f.mockResolvedValueOnce(json({}, status)); await expect(AI_AUTO_SEND_API.send(p)).rejects.toMatchObject({ kind });
  }
  expect(() => prepareAiAutoSend({ organizationId: 'x', schoolId: SCHOOL }, true, 0)).toThrow(AiAutoSendError);
});

it('shows off by default with the safety rules, and only the owner can change it', () => {
  const html = view();
  expect(html).toContain('data-ai-auto-send="OFF"'); expect(html).toContain('Let Chad and Maya send without staff approval');
  expect(html).toContain('replied STOP'); expect(html).toContain('quiet hours');
  const staff = view({ settings: { ...SETTINGS, enabled: true, canChange: false, changedBy: 'Sample Owner', changedAt: T } });
  expect(staff).toContain('data-ai-auto-send="ON"'); expect(staff).toContain('Only the school owner can change this.'); expect(staff).toContain('Last changed by Sample Owner');
  expect(staff).toMatch(/<fieldset[^>]*disabled/);
  expect(view({ phase: 'HIDDEN' })).toBe('');
  for (const lang of ['en', 'ko', 'es']) expect(aiAutoSendCopy(lang).summaryLine.length).toBeGreaterThan(20);
});

it('Chad adds "send automatically" only when chosen and explains refusals plainly', () => {
  const input = { leadId: ID, expectedLeadVersion: 1, purpose: 'INTRODUCTION' } as Parameters<typeof withAutoSend>[0];
  expect(withAutoSend(input, 'OFF')).toEqual(input);
  expect(withAutoSend(input, 'EMAIL')).toEqual({ ...input, autoSend: { channel: 'EMAIL', sendAt: null } });
  expect(Object.keys(AUTO_SEND_MESSAGES).sort()).toEqual(['AI_AUTO_SEND_INVALID', 'AI_AUTO_SEND_NO_ADDRESS', 'AI_AUTO_SEND_NO_CONSENT', 'AI_AUTO_SEND_OFF']);
  const v = { invocationId: ID, plan: null, send: { outcome: 'QUEUED', messageId: MEMBER, channel: 'SMS', scheduledAt: T, approvedBy: ID, approvedAt: T, approvalMethod: 'AUTOMATIC', cancelled: false, delivery: null } };
  expect(chadSendSummary(verifyChadSendView(v, ID) as ChadSendView)).toMatch(/^Sent automatically \(no staff approval\) at /);
});

it('Maya sends autoSend with the brief, maps the switch refusal, and says when it went out on its own', async () => {
  const f = vi.fn(async (_u: string, _i?: RequestInit) => json({}, 500)); vi.stubGlobal('fetch', f);
  await expect(mayaCheckInApi.request(scope, { membershipId: MEMBER, channel: 'SMS', note: '' }, ID, new AbortController().signal, () => true, { recipient: 'STUDENT', sendAt: null })).rejects.toBeTruthy();
  expect(JSON.parse(String(f.mock.calls[0]![1]!.body))).toEqual({ membershipId: MEMBER, channel: 'SMS', note: '', autoSend: { recipient: 'STUDENT', sendAt: null } });
  await expect(mayaCheckInApi.request(scope, { membershipId: MEMBER, channel: 'SMS', note: '' }, ID, new AbortController().signal, () => true, { recipient: 'ANYONE' } as never)).rejects.toMatchObject({ kind: 'INVALID' });
  expect(mayaCheckInErrorFor(403, 'AI_AUTO_SEND_OFF').kind).toBe('AUTO_OFF');
  expect(mayaCheckInErrorFor(409, 'AI_AUTO_SEND_NO_CONSENT').kind).toBe('NO_CONSENT');
  const sent = { id: ID, status: 'APPLIED', reason: null, brief: { membershipId: MEMBER, channel: 'SMS', note: '' }, studentName: 'Sample Student', level: 'HIGH', summary: 's', message: 'm', subject: '',
    recipients: [], send: { recipient: 'STUDENT', channel: 'SMS', scheduledAt: T, approvedAt: T, approvalMethod: 'AUTOMATIC', edited: false, cancelled: false, delivery: null }, problems: [], createdAt: T, updatedAt: T } as MayaCheckInView;
  expect(mayaCheckInSummary(sent)).toMatch(/^Sent automatically \(no staff approval\) at .+The text is queued for /);
  const off = renderToStaticMarkup(<MayaCheckIn school={scope} membershipId={MEMBER} givenName="Sample" recognition={null} />);
  expect(off).not.toContain('data-maya-check-in-auto'); expect(off).toContain('Nothing is sent until you approve it.');
  const on = renderToStaticMarkup(<MayaCheckIn school={scope} membershipId={MEMBER} givenName="Sample" recognition={null} autoOn />);
  expect(on).toContain('data-maya-check-in-auto'); expect(on).toContain('Send automatically to the student');
});
