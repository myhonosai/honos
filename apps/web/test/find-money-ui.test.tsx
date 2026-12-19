import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { verifyFindMoney, type FindMoney } from '@hon/contracts';
import { FindMoneyView, readTicks, reasonText } from '../src/components/find-money/find-money';
import { findMoneyText } from '../src/components/find-money/copy';

// 0810 Find money and Power hour on School Home.
const p1 = '22222222-2222-4222-8222-222222222222', p2 = '55555555-5555-4555-8555-555555555555', p3 = '77777777-7777-4777-8777-777777777777';
const m1 = '66666666-6666-4666-8666-666666666666', l1 = '88888888-8888-4888-8888-888888888888';
const full = (): FindMoney => verifyFindMoney({
  schemaVersion: 'FIND_MONEY_V1', asOf: '2026-12-19T18:00:00.000Z', localToday: '2026-12-19', phonesShown: true,
  pastDue: { available: true, count: 1, totals: [{ currency: 'USD', balanceMinor: 5000, count: 1 }],
    items: [{ personId: p1, name: 'Ben Synthetic', balanceMinor: 5000, currency: 'USD', invoiceCount: 1, oldestDueOn: '2026-12-09', daysLate: 10 }] },
  renewals: { available: true, dueCount: 1, lapsedCount: 1, items: [
    { personId: p3, name: 'Dan Synthetic', membershipId: '99999999-9999-4999-8999-999999999999', endsOn: '2026-12-09', daysLeft: -10, status: 'LAPSED', priceMinor: 14900, currency: 'USD' },
    { personId: p1, name: 'Ben Synthetic', membershipId: m1, endsOn: '2026-12-24', daysLeft: 5, status: 'DUE', priceMinor: null, currency: null }] },
  trials: { available: true, count: 1, items: [{ personId: p2, leadId: l1, name: 'Finn Synthetic', trialOn: '2026-12-16', outcome: 'NO_SHOW' }] },
  atRisk: { available: false },
  callList: [
    { personId: p1, name: 'Ben Synthetic', phone: '+15550000001', opener: 'COLLECT_BALANCE',
      reasons: [{ kind: 'PAST_DUE', balanceMinor: 5000, currency: 'USD', daysLate: 10 }, { kind: 'RENEWAL_DUE', endsOn: '2026-12-24', daysLeft: 5 }] },
    { personId: p2, name: 'Finn Synthetic', phone: null, opener: 'REBOOK_TRIAL', reasons: [{ kind: 'TRIAL', outcome: 'NO_SHOW', trialOn: '2026-12-16' }] },
    { personId: p3, name: 'Dan Synthetic', phone: '+15550000003', opener: 'WIN_BACK', reasons: [{ kind: 'RENEWAL_LAPSED', endsOn: '2026-12-09', daysLeft: -10 }] },
  ],
});

it('shows the visible totals, leaves the hidden at-risk section out, and ranks the calls with reasons and openers', () => {
  const html = renderToStaticMarkup(<FindMoneyView language="en" panel={{ state: 'READY', value: full() }} ticks={[p3]} onTick={() => {}}/>);
  expect(html).toContain('Find money'); expect(html).toContain('$50.00'); expect(html).toContain('1 account');
  expect(html).toContain('1 due in 30 days · 1 ended'); expect(html).toContain('1 to follow up');
  expect(html).not.toContain('Students at risk');
  expect(html).toContain('Power hour: today’s calls'); expect(html).toContain('1 of 3 called');
  expect(html).toContain('1. Ben Synthetic'); expect(html).toContain('$50.00 past due, 10 days late · Renewal in 5 days');
  expect(html).toContain('Ask about the past-due balance'); expect(html).toContain('They missed their trial. Offer a new time.');
  expect(html).toContain('href="tel:+15550000001"'); expect(html).toContain(`href="/staff/people?person=${p1}&amp;tab=overview"`);
  expect(html.indexOf('Ben Synthetic')).toBeLessThan(html.indexOf('2. Finn Synthetic'));
  expect((html.match(/data-testid="power-hour-row"/g) ?? []).length).toBe(3);
  expect(html).toMatch(/class="[^"]*done[^"]*" data-testid="power-hour-row"><label[^>]*><input type="checkbox" checked=""/);
});

it('opens a section list with each person and a contact link', () => {
  const html = renderToStaticMarkup(<FindMoneyView language="en" panel={{ state: 'READY', value: full() }} initiallyOpen="renewals"/>);
  expect(html).toContain('data-testid="find-money-list-renewals"');
  expect(html).toContain('Membership ended 10 days ago · $149.00 plan');
  expect(html).toContain('aria-expanded="true"');
});

it('renders nothing when hidden, says so when it fails, and says when there is no one to call', () => {
  expect(renderToStaticMarkup(<FindMoneyView language="en" panel={{ state: 'HIDDEN' }}/>)).toBe('');
  expect(renderToStaticMarkup(<FindMoneyView language="en" panel={{ state: 'FAILED' }}/>)).toContain('Could not be loaded right now.');
  const empty = { ...full(), callList: [], pastDue: { available: true as const, count: 0, totals: [], items: [] } };
  const html = renderToStaticMarkup(<FindMoneyView language="en" panel={{ state: 'READY', value: empty }}/>);
  expect(html).toContain('No one to call today.'); expect(html).toContain('Nothing past due.');
});

it('words every reason plainly in each language', () => {
  expect(reasonText('en', { kind: 'RENEWAL_DUE', endsOn: '2026-12-19', daysLeft: 0 })).toBe('Renewal due today');
  expect(reasonText('en', { kind: 'AT_RISK', level: 'HIGH', score: 70 })).toBe('High risk of quitting');
  expect(reasonText('en', { kind: 'TRIAL', outcome: 'COMPLETED', trialOn: '2026-12-16' })).toBe('Trial on Dec 16');
  for (const language of ['ko', 'es']) {
    expect(findMoneyText(language, 'title')).not.toBe(findMoneyText('en', 'title'));
    expect(reasonText(language, { kind: 'RENEWAL_LAPSED', endsOn: '2026-12-09', daysLeft: -10 })).toContain('10');
  }
});

it('keeps Called ticks per school and day, person ids only, and ignores anything else in storage', () => {
  const store = new Map<string, string>([[`hon.powerHour:${p1}:2026-12-19`, JSON.stringify([p2, 'Ben', 3, p3])]]);
  const storage = { getItem: (k: string) => store.get(k) ?? null };
  expect(readTicks(storage, p1.toUpperCase(), '2026-12-19')).toEqual([p2, p3]);
  expect(readTicks(storage, p1, '2026-12-20')).toEqual([]);
  expect(readTicks({ getItem: () => '{bad json' }, p1, '2026-12-19')).toEqual([]);
  expect(readTicks(null, p1, '2026-12-19')).toEqual([]);
});
