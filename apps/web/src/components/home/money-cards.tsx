'use client';
import React, { useEffect, useState } from 'react';
import type { AttendanceCardsRead, PosRead, SchoolReceivables } from '@hon/contracts';
import { formatMinor } from '../invoice-pickers';
import { tuitionApi } from '../tuition-payments/http';
import { posApi } from '../school-pos/http';
import { cardsApi } from '../attendance-cards/http';
import { moneyText, type MoneyKey } from './money-copy';
import styles from './money-cards.module.css';

/**
 * Money at a glance (Manus CRM gap list item 12, owner 2026-12-15): three small cards right under the AI team, which
 * stays the main point of School Home. Payments due (0240 receivables: past due and not yet due), today's front-desk
 * sales (POS report for the school's today) and active students without an attendance card. Each card uses the page's
 * own protected read, so the server decides access; a card the person may not see is left out, never shown as zero.
 * Read only: nothing here charges, sends or changes anything.
 */
export type MoneyScope = Readonly<{ organizationId: string; schoolId: string }>;
export type Panel<T> = { state: 'LOADING' } | { state: 'HIDDEN' } | { state: 'FAILED' } | { state: 'READY'; value: T };
export type PaymentsDue = Readonly<{ pastDue: readonly { currency: string; count: number; balanceMinor: number }[];
  notDue: readonly { currency: string; count: number; balanceMinor: number }[] }>;
export type SalesToday = Readonly<{ count: number; totalMinor: number; currency: string }>;
export type MoneyApi = Readonly<{
  payments: (scope: MoneyScope, signal: AbortSignal) => Promise<PaymentsDue>;
  sales: (scope: MoneyScope, signal: AbortSignal) => Promise<SalesToday>;
  cards: (scope: MoneyScope, signal: AbortSignal) => Promise<CardsToHandOut>;
}>;

const hidden = (error: unknown) => { const kind = (error as { kind?: string })?.kind; return kind === 'DENIED' || kind === 'SESSION' || kind === 'GONE' || kind === 'NOT_FOUND'; };
/** Not yet due = all open balances minus the past-due ones, per currency (OPEN includes OVERDUE in 0240). */
export function paymentsDue(open: SchoolReceivables, overdue: SchoolReceivables): PaymentsDue {
  const notDue = open.totals.map((t) => { const late = overdue.totals.find((o) => o.currency === t.currency);
    return { currency: t.currency, count: t.count - (late?.count ?? 0), balanceMinor: t.balanceMinor - (late?.balanceMinor ?? 0) }; }).filter((t) => t.count > 0);
  return { pastDue: overdue.totals.filter((t) => t.count > 0), notDue };
}
/** The register's own count and total for the school's today (POS read). */
export function salesToday(read: PosRead): SalesToday {
  return { count: read.todaySales.count, totalMinor: read.todaySales.totalMinor, currency: read.settings.currency };
}
export type CardsToHandOut = Readonly<{ count: number; atLeast: boolean }>;
/** The cards read lists at most 500 students (0394), so a full answer may leave some out: then the count is a floor. */
export const CARDS_READ_MAX = 500;
export function cardsToHandOut(read: AttendanceCardsRead): CardsToHandOut {
  return { count: read.students.filter((s) => s.studentStatus === 'ACTIVE' && s.card === null).length, atLeast: read.students.length >= CARDS_READ_MAX };
}

export const moneyApi: MoneyApi = {
  async payments(scope, signal) {
    const owned = () => !signal.aborted;
    const [open, overdue] = await Promise.all([tuitionApi.receivables(scope, 'OPEN', null, signal, owned), tuitionApi.receivables(scope, 'OVERDUE', null, signal, owned)]);
    return paymentsDue(open, overdue);
  },
  async sales(scope, signal) {
    const read = await posApi.read(scope.schoolId, signal, () => !signal.aborted);
    if (read.schoolId.toLowerCase() !== scope.schoolId.toLowerCase()) throw new Error('other school');
    return salesToday(read);
  },
  async cards(scope, signal) {
    return cardsToHandOut(await cardsApi.read(scope.schoolId, signal, () => !signal.aborted));
  },
};

export function MoneyCards({ scope, language, api = moneyApi }: Readonly<{ scope: MoneyScope; language: string; api?: MoneyApi }>): React.ReactElement | null {
  const [payments, setPayments] = useState<Panel<PaymentsDue>>({ state: 'LOADING' });
  const [sales, setSales] = useState<Panel<SalesToday>>({ state: 'LOADING' });
  const [cards, setCards] = useState<Panel<CardsToHandOut>>({ state: 'LOADING' });
  useEffect(() => {
    const controller = new AbortController(), signal = controller.signal;
    const settle = <T,>(set: (p: Panel<T>) => void) => [(value: T) => { if (!signal.aborted) set({ state: 'READY', value }); },
      (error: unknown) => { if (!signal.aborted) set(hidden(error) ? { state: 'HIDDEN' } : { state: 'FAILED' }); }] as const;
    api.payments(scope, signal).then(...settle(setPayments));
    api.sales(scope, signal).then(...settle(setSales));
    api.cards(scope, signal).then(...settle(setCards));
    return () => controller.abort();
  }, [api, scope.organizationId, scope.schoolId]); // eslint-disable-line react-hooks/exhaustive-deps
  return <MoneyCardsView language={language} payments={payments} sales={sales} cards={cards}/>;
}

export function MoneyCardsView({ language, payments, sales, cards }: Readonly<{
  language: string; payments: Panel<PaymentsDue>; sales: Panel<SalesToday>; cards: Panel<CardsToHandOut>;
}>): React.ReactElement | null {
  const t = (key: MoneyKey, vars?: Record<string, string | number>) => moneyText(language, key, vars);
  if ([payments, sales, cards].every((p) => p.state === 'HIDDEN')) return null;
  // The shell keeps the selected school, so the links are plain paths like the other School Home cards.
  const href = (path: string) => path;
  const count = (n: number) => (n === 1 ? t('invoice') : t('invoices', { count: n }));
  const body = <T,>(p: Panel<T>, render: (v: T) => React.ReactNode) => p.state === 'LOADING' ? <p className={styles.muted} role="status">{t('loading')}</p>
    : p.state === 'FAILED' ? <p className={styles.muted}>{t('unavailable')}</p> : p.state === 'READY' ? render(p.value) : null;
  const money = (rows: PaymentsDue['pastDue']) => rows.map((r) => <span key={r.currency}>{formatMinor(r.balanceMinor, r.currency)} <small>{count(r.count)}</small><br/></span>);
  return <section className={styles.section} aria-labelledby="home-money" data-testid="home-money">
    <h2 id="home-money">{t('title')}</h2>
    <div className={styles.grid}>
      {payments.state !== 'HIDDEN' && <article className={styles.card} data-testid="money-payments"><h3>{t('paymentsTitle')}</h3>
        {body(payments, (v) => v.pastDue.length === 0 && v.notDue.length === 0 ? <p className={styles.muted}>{t('nothingDue')}</p>
          : <dl className={styles.rows}>
            <div><dt>{t('pastDue')}</dt><dd className={v.pastDue.length ? styles.due : undefined} data-testid="money-past-due">{v.pastDue.length ? money(v.pastDue) : '—'}</dd></div>
            <div><dt>{t('notDue')}</dt><dd data-testid="money-not-due">{v.notDue.length ? money(v.notDue) : '—'}</dd></div>
          </dl>)}
        <a href={href('/staff/billing/receivables')}>{t('paymentsOpen')} →</a></article>}
      {sales.state !== 'HIDDEN' && <article className={styles.card} data-testid="money-sales"><h3>{t('salesTitle')}</h3>
        {body(sales, (v) => v.count === 0 ? <p className={styles.muted}>{t('noSales')}</p> : <>
          <span className={styles.big} data-testid="money-sales-total">{formatMinor(v.totalMinor, v.currency)}</span>
          <p className={styles.muted}>{v.count === 1 ? t('saleLine') : t('salesLine', { count: v.count })}</p></>)}
        <a href={href('/staff/billing/pos')}>{t('salesOpen')} →</a></article>}
      {cards.state !== 'HIDDEN' && <article className={styles.card} data-testid="money-cards"><h3>{t('cardsTitle')}</h3>
        {body(cards, ({ count: n, atLeast }) => n === 0 ? <p className={styles.muted}>{atLeast ? t('cardsCheck') : t('cardsNone')}</p> : <>
          <span className={styles.big} data-testid="money-cards-count">{atLeast ? `${n}+` : n}</span>
          <p className={styles.muted}>{atLeast ? t('cardsAtLeast', { count: n }) : n === 1 ? t('cardLine') : t('cardsLine', { count: n })}</p></>)}
        <a href={href('/staff/attendance/cards')}>{t('cardsOpen')} →</a></article>}
    </div>
  </section>;
}
