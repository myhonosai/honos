import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import type { AttendanceCardsRead, PosRead, SchoolReceivables } from '@hon/contracts';
import { MoneyCardsView, cardsToHandOut, paymentsDue, salesToday } from '../src/components/home/money-cards';
import { moneyText } from '../src/components/home/money-copy';

// Gap list item 12: money at a glance under the AI team.
const receivables = (filter: 'OPEN' | 'OVERDUE', totals: SchoolReceivables['totals']): SchoolReceivables =>
  ({ localToday: '2026-12-15', filter, canRecord: true, totals, items: [], nextAfter: null });

it('splits open balances into past due and not yet due, per currency', () => {
  const due = paymentsDue(receivables('OPEN', [{ currency: 'USD', count: 5, balanceMinor: 64500 }, { currency: 'CAD', count: 1, balanceMinor: 9900 }]),
    receivables('OVERDUE', [{ currency: 'USD', count: 2, balanceMinor: 25800 }]));
  expect(due.pastDue).toEqual([{ currency: 'USD', count: 2, balanceMinor: 25800 }]);
  expect(due.notDue).toEqual([{ currency: 'USD', count: 3, balanceMinor: 38700 }, { currency: 'CAD', count: 1, balanceMinor: 9900 }]);
  expect(paymentsDue(receivables('OPEN', [{ currency: 'USD', count: 2, balanceMinor: 100 }]), receivables('OVERDUE', [{ currency: 'USD', count: 2, balanceMinor: 100 }])).notDue).toEqual([]);
});

it('reads today’s register total and counts active students with no card', () => {
  expect(salesToday({ todaySales: { count: 3, totalMinor: 8450 }, settings: { currency: 'USD', taxRateBps: 0, version: 1 } } as unknown as PosRead))
    .toEqual({ count: 3, totalMinor: 8450, currency: 'USD' });
  const s = (status: string, card: unknown) => ({ studentStatus: status, card });
  expect(cardsToHandOut({ students: [s('ACTIVE', null), s('ACTIVE', {}), s('INACTIVE', null), s('ACTIVE', null)] } as unknown as AttendanceCardsRead)).toBe(2);
});

it('shows three small cards with plain words and links, past due in warning color', () => {
  const html = renderToStaticMarkup(<MoneyCardsView language="en"
    payments={{ state: 'READY', value: { pastDue: [{ currency: 'USD', count: 2, balanceMinor: 25800 }], notDue: [{ currency: 'USD', count: 1, balanceMinor: 12900 }] } }}
    sales={{ state: 'READY', value: { count: 3, totalMinor: 8450, currency: 'USD' } }} cards={{ state: 'READY', value: 4 }}/>);
  expect(html).toContain('Money at a glance');
  expect(html).toContain('Past due'); expect(html).toContain('$258.00'); expect(html).toContain('2 invoices'); expect(html).toContain('$129.00'); expect(html).toContain('1 invoice');
  expect(html).toContain('$84.50'); expect(html).toContain('3 sales');
  expect(html).toContain('4 active students have no card');
  expect(html).toContain('href="/staff/billing/receivables"'); expect(html).toContain('href="/staff/billing/pos"'); expect(html).toContain('href="/staff/attendance/cards"');
});

it('leaves out a card the person may not see, says so when a read fails, and renders nothing when all are hidden', () => {
  const html = renderToStaticMarkup(<MoneyCardsView language="en" payments={{ state: 'HIDDEN' }} sales={{ state: 'FAILED' }} cards={{ state: 'READY', value: 0 }}/>);
  expect(html).not.toContain('Payments due');
  expect(html).toContain('Could not be loaded right now.');
  expect(html).toContain('Every active student has a card.');
  expect(renderToStaticMarkup(<MoneyCardsView language="en" payments={{ state: 'HIDDEN' }} sales={{ state: 'HIDDEN' }} cards={{ state: 'HIDDEN' }}/>)).toBe('');
  expect(renderToStaticMarkup(<MoneyCardsView language="en" payments={{ state: 'READY', value: { pastDue: [], notDue: [] } }} sales={{ state: 'READY', value: { count: 0, totalMinor: 0, currency: 'USD' } }}
    cards={{ state: 'LOADING' }}/>)).toContain('Nothing is waiting to be paid.');
});

it('has Korean and Spanish text for every line', () => {
  expect(moneyText('ko', 'pastDue')).toBe('연체');
  expect(moneyText('es', 'cardsLine', { count: 3 })).toBe('3 alumnos activos sin tarjeta');
});
