import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, it, vi } from 'vitest';
import { verifySchoolBlastOpens, verifySchoolBlastRecipients } from '@hon/contracts';
import { BLAST_COPY, blastCopy } from '../src/components/school-blasts/copy';
import { BlastRecipientsView } from '../src/components/school-blasts/blast-recipients';
import { blastApi } from '../src/components/school-blasts/http';
import { id } from './account-status-fixtures';

// 0792 (owner, 2026-12-15, Manus gap 9): "Open tracking for blasts and one-person emails, shown as Opened on the recipient list".
afterEach(() => { vi.restoreAllMocks(); });
const BLAST = id(81), P1 = id(82), P2 = id(83), P3 = id(84), M1 = id(85), M2 = id(86);
const recipients = (channel: 'EMAIL' | 'SMS') => verifySchoolBlastRecipients({ blastId: BLAST, channel, status: 'QUEUED', items: [
  { personId: P1, name: 'Avery Kim', outcome: 'QUEUED', messageId: M1, delivery: 'DELIVERED', failureCode: null },
  { personId: P2, name: 'Blake Lee', outcome: 'QUEUED', messageId: M2, delivery: 'DELIVERED', failureCode: null },
  { personId: P3, name: 'Casey Cole', outcome: 'NO_CONSENT', messageId: null, delivery: null, failureCode: null }] }, { blastId: BLAST });
const opens = verifySchoolBlastOpens({ blastId: BLAST, channel: 'EMAIL', opened: 1, items: [{ personId: P1, openedAt: '2026-12-16T09:30:00Z' }] }, { blastId: BLAST });
const c = blastCopy('en');

it('an email blast shows how many opened and when each person first opened', () => {
  const html = renderToStaticMarkup(<BlastRecipientsView c={c} read={{ state: 'READY', read: recipients('EMAIL'), opens }} openId={null} when={(iso) => `at ${iso}`}/>);
  expect(html).toContain('Opened by 1 of 2'); expect(html).toContain('rough guide');
  expect(html).toMatch(/Avery Kim[\s\S]*Opened at 2026-12-16T09:30:00Z[\s\S]*Blake Lee/);
  expect(html.match(/Opened at/g)).toHaveLength(1);
  // Without opens (read failed) or for texts there is no opens line.
  expect(renderToStaticMarkup(<BlastRecipientsView c={c} read={{ state: 'READY', read: recipients('EMAIL'), opens: null }} openId={null}/>)).not.toContain('Opened');
  expect(renderToStaticMarkup(<BlastRecipientsView c={c} read={{ state: 'READY', read: recipients('SMS'), opens }} openId={null}/>)).not.toContain('Opened');
});

it('the opens read is checked: other blasts, bad times, more items than the count and texts with opens are refused', () => {
  expect(() => verifySchoolBlastOpens({ ...opens, blastId: id(99) }, { blastId: BLAST })).toThrow();
  expect(() => verifySchoolBlastOpens({ blastId: BLAST, channel: 'EMAIL', opened: 1, items: [{ personId: P1, openedAt: 'yesterday' }] }, { blastId: BLAST })).toThrow();
  expect(() => verifySchoolBlastOpens({ blastId: BLAST, channel: 'EMAIL', opened: 0, items: [{ personId: P1, openedAt: '2026-12-16T09:30:00Z' }] }, { blastId: BLAST })).toThrow();
  expect(() => verifySchoolBlastOpens({ blastId: BLAST, channel: 'SMS', opened: 1, items: [{ personId: P1, openedAt: '2026-12-16T09:30:00Z' }] }, { blastId: BLAST })).toThrow();
  expect(() => verifySchoolBlastOpens({ ...opens, extra: 1 }, { blastId: BLAST })).toThrow();
});

it('reads GET .../marketing/blasts/:id/opens with no key', async () => {
  const fetcher = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({ data: opens, meta: {} }, { status: 200 }));
  const scope = { organizationId: id(1), schoolId: id(2) };
  await expect(blastApi.opens(scope, BLAST, new AbortController().signal, () => true)).resolves.toEqual(opens);
  const [url, init] = fetcher.mock.calls[0]!;
  expect(String(url)).toMatch(new RegExp(`/marketing/blasts/${BLAST}/opens$`));
  expect(((init as RequestInit).headers as Record<string, string>)['Idempotency-Key']).toBeUndefined();
});

it('every language has the opens words', () => {
  for (const copy of Object.values(BLAST_COPY)) { expect(copy.openedBy(1, 2)).toContain('1'); expect(copy.openedAt('x')).toContain('x'); expect(copy.openedNote).toBeTruthy(); }
});
