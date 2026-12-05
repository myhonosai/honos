import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { HqSchoolNumberTransfer, SchoolNumberTransfer } from '@hon/contracts';
import { TRANSFER_LANGUAGES } from '../src/components/school-number-transfer/copy';
import { EMPTY_TRANSFER, TransferError, keepForRetry, openTransferOf, phoneE164, transferApi, transferErrorFor, transferRequest } from '../src/components/school-number-transfer/http';
import { TransferView, type TransferViewProps } from '../src/components/school-number-transfer/view';
import { HQ_TRANSFER_LANGUAGES } from '../src/components/hq-school-number-transfers/copy';
import { hqTransferApi, ticketOk } from '../src/components/hq-school-number-transfers/http';
import { HqSchoolNumberTransfersView, transferFormReady, type HqSchoolNumberTransfersViewProps } from '../src/components/hq-school-number-transfers/hq-transfers';
import { HqNumberError } from '../src/components/hq-school-numbers/http';
import { id } from './account-status-fixtures';

beforeEach(() => { vi.stubGlobal('window', new EventTarget()); });
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const org = id(1), school = id(2), key = id(77), tid = id(40), scope = { organizationId: org, schoolId: school };
const losing = `AC${'1'.repeat(32)}`, gaining = `AC${'b'.repeat(32)}`;
const meta = { requestId: id(5) };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const stub = (response: Response) => { const f = vi.fn(async () => response); vi.stubGlobal('fetch', f); return f; };
const signal = () => new AbortController().signal;
const transfer = (over: Partial<SchoolNumberTransfer> = {}): SchoolNumberTransfer => ({ transferId: tid, schoolId: school, phoneE164: '+18055550101', losingAccountSid: losing,
  gainingAccountSid: null, status: 'REQUESTED', decisionNote: null, decidedAt: null, ownerFiledAt: null, hqFiledAt: null, hqTicket: null, failureCode: null,
  numberArrived: false, version: 1, createdAt: '2026-12-05T01:00:00.000Z', updatedAt: '2026-12-05T01:00:00.000Z', ...over });
const body = { phoneE164: '+18055550101', losingAccountSid: losing, confirmed: true as const };

it('owner: reads with a plain GET and sends each command with its own name and key', async () => {
  const f = stub(json({ data: { transfers: [transfer()] }, meta }));
  expect(await transferApi.list(scope, signal(), () => true)).toHaveLength(1);
  const [path, init] = f.mock.calls[0] as unknown as [string, RequestInit];
  expect(path).toBe(`/api/v1/organizations/${org}/schools/${school}/communications/numbers/transfers`);
  expect(init).toMatchObject({ method: 'GET', credentials: 'same-origin', mode: 'same-origin', cache: 'no-store', redirect: 'error' });
  const g = stub(json({ data: transfer(), meta }));
  await transferApi.request(scope, body, key, signal(), () => true);
  const gi = (g.mock.calls[0] as unknown as [string, RequestInit])[1];
  expect(gi.headers).toMatchObject({ 'X-HON-Human-Command': 'communication.number_transfer.request', 'Idempotency-Key': key });
  expect(JSON.parse(gi.body as string)).toEqual(body);
  const h = stub(json({ data: transfer({ status: 'WAITING', ownerFiledAt: '2026-12-05T02:00:00.000Z', version: 4 }), meta }));
  await transferApi.filed(scope, tid, 3, key, signal(), () => true);
  expect((h.mock.calls[0] as unknown as [string])[0]).toBe(`/api/v1/organizations/${org}/schools/${school}/communications/numbers/transfers/${tid}/filed`);
  expect((h.mock.calls[0] as unknown as [string, RequestInit])[1]).toMatchObject({ headers: { 'X-HON-Human-Command': 'communication.number_transfer.filed' }, body: '{"expectedVersion":3}' });
  const c = stub(json({ data: transfer({ status: 'CANCELLED', version: 2 }), meta }));
  await transferApi.cancel(scope, tid, 1, key, signal(), () => true);
  expect((c.mock.calls[0] as unknown as [string, RequestInit])[1]).toMatchObject({ headers: { 'X-HON-Human-Command': 'communication.number_transfer.cancel' } });
  // An answer for another number is not trusted, and nothing invalid is sent.
  stub(json({ data: transfer({ phoneE164: '+18055550199' }), meta }));
  await expect(transferApi.request(scope, body, key, signal(), () => true)).rejects.toMatchObject({ kind: 'UNKNOWN' });
  const none = stub(json({}));
  await expect(transferApi.request(scope, { ...body, losingAccountSid: 'AC1' }, key, signal(), () => true)).rejects.toMatchObject({ kind: 'INVALID' });
  await expect(transferApi.request(scope, body, 'not-a-key', signal(), () => true)).rejects.toMatchObject({ kind: 'INVALID' });
  expect(none).not.toHaveBeenCalled();
});

it('owner: errors map exactly; only an unknown outcome keeps the request for a same-key retry', () => {
  expect(transferErrorFor(409, 'NUMBER_ALREADY_IN_HON').kind).toBe('CONFLICT');
  expect(transferErrorFor(409, 'SOMETHING_ELSE').kind).toBe('UNKNOWN');
  expect(transferErrorFor(403, null).kind).toBe('DENIED');
  expect(transferErrorFor(503, null).kind).toBe('UNKNOWN');
  expect(keepForRetry(new TransferError('UNKNOWN'))).toBe(true);
  expect(keepForRetry(new TransferError('CONFLICT'))).toBe(false);
});

it('owner: the form accepts common phone formats and needs a real Account SID and the confirmation', () => {
  expect(phoneE164('(805) 555-0101')).toBe('+18055550101');
  expect(phoneE164('1-805-555-0101')).toBe('+18055550101');
  expect(phoneE164('555-0101')).toBeNull();
  expect(phoneE164('(105) 555-0101')).toBeNull();
  expect(transferRequest({ phone: '805 555 0101', accountSid: losing, confirmed: true })).toEqual(body);
  expect(transferRequest({ phone: '805 555 0101', accountSid: losing, confirmed: false })).toBeNull();
  expect(transferRequest({ phone: '805 555 0101', accountSid: `AC${'Z'.repeat(32)}`, confirmed: true })).toBeNull();
  expect(openTransferOf([transfer({ status: 'CANCELLED' }), transfer({ transferId: id(41), status: 'WAITING' })])?.transferId).toBe(id(41));
});

const props = (over: Partial<TransferViewProps> = {}): TransferViewProps => ({ language: 'en', locale: 'en-US', transfers: { state: 'READY', transfers: [] },
  draft: EMPTY_TRANSFER, confirmCancel: false, copied: false, outcome: null, locked: false, canRetry: false, ...over });

it('owner view: form when nothing is open; the support request and "I sent it" only once HON made the account', () => {
  const form = renderToStaticMarkup(<TransferView {...props()}/>);
  expect(form).toContain('data-transfer-form');
  expect(form).toContain('Your Twilio Account SID');
  const requested = renderToStaticMarkup(<TransferView {...props({ transfers: { state: 'READY', transfers: [transfer()] } })}/>);
  expect(requested).toContain('data-status="REQUESTED"');
  expect(requested).not.toContain('data-support-text');
  const waiting = renderToStaticMarkup(<TransferView {...props({ transfers: { state: 'READY', transfers: [transfer({ status: 'WAITING', gainingAccountSid: gaining, version: 3 })] } })}/>);
  expect(waiting).toContain('data-support-text');
  expect(waiting).toContain(losing);
  expect(waiting).toContain(gaining);
  expect(waiting).toContain('I sent it');
  const filed = renderToStaticMarkup(<TransferView {...props({ transfers: { state: 'READY', transfers: [transfer({ status: 'WAITING', gainingAccountSid: gaining,
    ownerFiledAt: '2026-12-05T02:00:00.000Z', hqFiledAt: '2026-12-05T03:00:00.000Z', hqTicket: 'TW-1', version: 5 })] } })}/>);
  expect(filed).not.toContain('>I sent it<');
  expect(filed).toContain('TW-1');
  const connected = renderToStaticMarkup(<TransferView {...props({ transfers: { state: 'READY', transfers: [transfer({ status: 'CONNECTED', gainingAccountSid: gaining, numberArrived: true })] } })}/>);
  expect(connected).toContain('data-transfer-connected="+18055550101"');
  expect(connected).not.toContain('data-transfer-form');
  const unknown = renderToStaticMarkup(<TransferView {...props({ outcome: { kind: 'UNKNOWN', action: 'request' }, canRetry: true })}/>);
  expect(unknown).toContain('Try again');
  expect(renderToStaticMarkup(<TransferView {...props({ transfers: { state: 'DENIED' } })}/>)).toContain('Only the school owner');
});

it('copy: every language has every key', () => {
  for (const table of [TRANSFER_LANGUAGES, HQ_TRANSFER_LANGUAGES]) {
    const keys = Object.keys(table.en).sort();
    for (const lang of Object.values(table)) { expect(Object.keys(lang).sort()).toEqual(keys); for (const v of Object.values(lang)) expect(String(v).length).toBeGreaterThan(0); }
  }
});

const hqRow = (over: Partial<HqSchoolNumberTransfer> = {}): HqSchoolNumberTransfer => ({ ...transfer(over), schoolName: 'Ideal Martial Arts', ...over });

it('HQ: list, decide and update go to the 0743 routes with the SaaS command names and the version seen', async () => {
  const f = stub(json({ data: { transfers: [hqRow()] } }));
  expect(await hqTransferApi.list(signal(), () => true)).toHaveLength(1);
  expect((f.mock.calls[0] as unknown as [string])[0]).toBe('/api/v1/hq/saas/school-number-transfers');
  const d = stub(json({ data: hqRow({ status: 'APPROVED', version: 2 }) }));
  await hqTransferApi.decide(tid, 'APPROVE', '', 1, signal(), () => true);
  const di = d.mock.calls[0] as unknown as [string, RequestInit];
  expect(di[0]).toBe(`/api/v1/hq/saas/school-number-transfers/${tid}/decision`);
  expect(di[1]).toMatchObject({ headers: { 'X-HON-Human-Command': 'hq-school-number-transfer-decide' }, body: '{"decision":"APPROVE","expectedVersion":1}' });
  const u = stub(json({ data: hqRow({ status: 'WAITING', hqTicket: 'TW-9', version: 5 }) }));
  await hqTransferApi.update(tid, 'FILED', 'TW-9', 4, signal(), () => true);
  expect((u.mock.calls[0] as unknown as [string, RequestInit])[1]).toMatchObject({ headers: { 'X-HON-Human-Command': 'hq-school-number-transfer-update' },
    body: '{"action":"FILED","value":"TW-9","expectedVersion":4}' });
  const none = stub(json({}));
  await expect(hqTransferApi.update(tid, 'FILED', 'bad ticket!', 4, signal(), () => true)).rejects.toBeInstanceOf(HqNumberError);
  await expect(hqTransferApi.decide(tid, 'REJECT', '', 1, signal(), () => true)).rejects.toMatchObject({ kind: 'INVALID' });
  expect(none).not.toHaveBeenCalled();
  expect(ticketOk('#123-A')).toBe(true);
  expect(transferFormReady({ transferId: tid, kind: 'GIVE_UP', value: ' ' })).toBe(false);
  expect(transferFormReady({ transferId: tid, kind: 'APPROVE', value: '' })).toBe(true);
});

it('HQ view: approve/reject for new requests; record ticket, give up and the support text while waiting', () => {
  const p = (over: Partial<HqSchoolNumberTransfersViewProps> = {}): HqSchoolNumberTransfersViewProps => ({ language: 'en', formattingLocale: 'en-US', concealed: false,
    state: { state: 'READY', transfers: [] }, form: null, outcome: null, busy: false, onRefresh: () => {}, onForm: () => {}, onSubmit: () => {}, ...over });
  const requested = renderToStaticMarkup(<HqSchoolNumberTransfersView {...p({ state: { state: 'READY', transfers: [hqRow()] } })}/>);
  expect(requested).toContain('Ideal Martial Arts');
  expect(requested).toContain('>Approve<');
  expect(requested).not.toContain('data-hq-transfer-support');
  const waiting = renderToStaticMarkup(<HqSchoolNumberTransfersView {...p({ state: { state: 'READY', transfers: [hqRow({ status: 'WAITING', gainingAccountSid: gaining, version: 3 })] } })}/>);
  expect(waiting).toContain('data-hq-transfer-support');
  expect(waiting).toContain('Record HON&#x27;s ticket');
  expect(waiting).toContain('>Give up<');
  expect(renderToStaticMarkup(<HqSchoolNumberTransfersView {...p({ concealed: true })}/>)).not.toContain('data-hq-transfer=');
});
