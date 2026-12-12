import React from 'react';
import type { SchoolPayAutopayCycle, SchoolPayChargeAttempt, SchoolPayDiscountKind, SchoolPayDiscountRule, SchoolPayDiscountRuleRead, SchoolPayPayerAutopay, SchoolPayPayerCharges } from '@hon/contracts';
import { methodLabel } from '../saved-methods/view';
import { money, type AutopayCommand, type AutopayErrorKind } from './http';
import styles from '../membership-changes/membership-changes.module.css';

export type PayerOption = Readonly<{ payerId: string; label: string }>;
export type PayersState = { state: 'LOADING' | 'DENIED' | 'UNAVAILABLE' } | { state: 'READY'; payers: readonly PayerOption[] };
export type PayerState = { state: 'NONE' | 'LOADING' | 'DENIED' | 'UNAVAILABLE' | 'GONE' } | { state: 'READY'; read: SchoolPayPayerAutopay; charges: SchoolPayPayerCharges | null };
export type DiscountState = { state: 'LOADING' | 'DENIED' | 'UNAVAILABLE' } | { state: 'READY'; read: SchoolPayDiscountRuleRead };
export type AutopayForm = null | Readonly<{ kind: 'discount' | 'enroll' | 'method' | 'cancel' | 'prepare' }> | Readonly<{ kind: 'charge'; cycleId: string }>;
export type AutopayOutcome = null | Readonly<{ kind: 'SENDING' | 'DONE' | AutopayErrorKind; action: AutopayCommand; charge?: SchoolPayChargeAttempt }>;
export type DiscountDraft = Readonly<{ kind: SchoolPayDiscountKind; second: string; later: string; currency: string }>;

/** The words the payer agrees to before autopay starts (recorded by version). */
export const AUTOPAY_CONSENT_TEXT = (school: string) =>
  `I allow ${school} to charge my saved payment method automatically for the tuition due on my memberships, on each due date, until I cancel autopay.`;

export type AutopayViewProps = Readonly<{
  waiting: boolean; concealed: boolean; hasSchool: boolean; schoolName: string;
  payers: PayersState; payerId: string | null; payer: PayerState; discount: DiscountState;
  form: AutopayForm; outcome: AutopayOutcome; locked: boolean; canRetry: boolean;
  onPickPayer?: ((payerId: string) => void) | undefined; onRefresh?: (() => void) | undefined; onOpen?: ((form: AutopayForm) => void) | undefined; onClose?: (() => void) | undefined;
  onSetDiscount?: ((draft: DiscountDraft) => void) | undefined; onEnroll?: ((methodId: string) => void) | undefined; onChangeMethod?: ((methodId: string) => void) | undefined;
  onSetState?: ((state: 'ACTIVE' | 'PAUSED') => void) | undefined; onCancel?: ((reason: string) => void) | undefined; onPrepare?: ((cycleDate: string) => void) | undefined;
  onCharge?: ((cycleId: string) => void) | undefined; onReconcile?: ((attemptId: string) => void) | undefined; onTryAgain?: (() => void) | undefined;
}>;

const OUTCOME_TEXT: Record<NonNullable<AutopayOutcome>['kind'], string> = {
  SENDING: 'Working. Keep this page open.',
  DONE: 'Saved. The details below were read again from the server.',
  SESSION: 'Your session ended. Sign in again; nothing was saved by this page after that.',
  DENIED: 'You are not allowed to do that at this school. Nothing changed.',
  GONE: 'That payer, plan, bill or charge is not available at this school. Nothing changed.',
  CHANGED: 'It changed since it was shown. Nothing changed; check the fresh details and try again.',
  STATE: 'That is not possible right now (for example the plan is paused or cancelled, a charge is already open, or a bill changed). The fresh details are shown below.',
  METHOD_UNUSABLE: 'That saved card or bank account cannot be used for autopay (removed, or its payment processor does not allow automatic charges).',
  NOTHING_DUE: 'Nothing is due for that date, or the sibling discount would make a line free. Nothing was created.',
  TOTAL_CHANGED: 'The total changed since it was shown. Nothing was charged; check the fresh total.',
  NOT_CONFIGURED: 'This payment processor is not set up in this environment yet. Nothing was sent to it.',
  INVALID: 'The request was not accepted. Check the details and try again.',
  RATE: 'Too many requests. Nothing changed; try again in a moment.',
  UNKNOWN: 'The result is not known yet. Try again sends the exact same request, so nothing happens twice.',
};
const CHARGE_STATE: Record<SchoolPayChargeAttempt['state'], string> = {
  PENDING: 'Sending', PROCESSING: 'Bank debit clearing', SUCCEEDED: 'Paid', FAILED: 'Failed', UNKNOWN: 'Result not known yet',
};
const FAILURE: Record<NonNullable<SchoolPayChargeAttempt['failureClass']>, string> = {
  DECLINED: 'card declined', AUTHENTICATION_REQUIRED: 'the bank asked the payer to confirm', INSUFFICIENT_FUNDS: 'not enough funds',
  EXPIRED_CARD: 'card expired', NOT_SENT: 'not sent to the processor', OTHER: 'other reason',
};
const PLAN_STATE: Record<string, string> = { ACTIVE: 'On', PAUSED: 'Paused', CANCELLED: 'Cancelled' };
const when = (iso: string) => iso.slice(0, 10);

export function discountSummary(rule: SchoolPayDiscountRule | null): string {
  if (!rule || rule.kind === 'NONE' || rule.secondValue === null || rule.laterValue === null) return 'No sibling discount.';
  const v = (n: number) => rule.kind === 'PERCENT' ? `${n}%` : money(n, rule.currency ?? 'USD');
  return `2nd student ${v(rule.secondValue)} off, 3rd and later ${v(rule.laterValue)} off each bill.`;
}

/** The discount form's values as the API takes them (amounts in minor units); throws when they are not acceptable. */
export function discountBody(draft: DiscountDraft, basedOnVersion: number): unknown {
  if (draft.kind === 'NONE') return { basedOnVersion, kind: 'NONE' };
  const num = (s: string) => { const t = s.trim(); if (!/^\d+(\.\d{1,2})?$/.test(t)) throw new Error('value'); return Number(t); };
  if (draft.kind === 'PERCENT') {
    const second = num(draft.second), later = num(draft.later);
    if (!Number.isInteger(second) || !Number.isInteger(later)) throw new Error('whole');
    return { basedOnVersion, kind: 'PERCENT', secondValue: second, laterValue: later };
  }
  return { basedOnVersion, kind: 'FIXED', secondValue: Math.round(num(draft.second) * 100), laterValue: Math.round(num(draft.later) * 100), currency: draft.currency.trim().toUpperCase() };
}

function Discount({ p }: { p: AutopayViewProps }) {
  const d = p.discount;
  const [draft, setDraft] = React.useState<DiscountDraft>({ kind: 'PERCENT', second: '10', later: '15', currency: 'USD' });
  if (d.state === 'LOADING') return <p role="status">Loading the sibling discount…</p>;
  if (d.state !== 'READY') return null;
  const editing = p.form?.kind === 'discount';
  return <section aria-labelledby="sibling-discount" data-testid="sibling-discount">
    <h2 id="sibling-discount">Sibling discount</h2>
    <p>{discountSummary(d.read.rule)}</p>
    <p className={styles.meta}>When one payer pays for several students, the student with the largest bill pays full price and the others get this discount on each autopay bill.</p>
    {d.read.canManage && !editing ? <button type="button" className={styles.secondary} disabled={p.locked} onClick={() => p.onOpen?.({ kind: 'discount' })}>Change sibling discount</button> : null}
    {editing ? <form className={styles.form} data-testid="discount-form" onSubmit={(e) => { e.preventDefault(); p.onSetDiscount?.(draft); }}>
      <fieldset className={styles.field}><legend>Discount type</legend>
        {(['NONE', 'PERCENT', 'FIXED'] as const).map((k) => <label key={k}><input type="radio" name="discount-kind" checked={draft.kind === k} onChange={() => setDraft({ ...draft, kind: k })}/> {k === 'NONE' ? 'No discount' : k === 'PERCENT' ? 'Percent off' : 'Amount off'}</label>)}
      </fieldset>
      {draft.kind !== 'NONE' ? <>
        <label className={styles.field}>2nd student{draft.kind === 'PERCENT' ? ' (%)' : ''}<input inputMode="decimal" value={draft.second} onChange={(e) => setDraft({ ...draft, second: e.target.value })} data-testid="discount-second"/></label>
        <label className={styles.field}>3rd and later students{draft.kind === 'PERCENT' ? ' (%)' : ''}<input inputMode="decimal" value={draft.later} onChange={(e) => setDraft({ ...draft, later: e.target.value })} data-testid="discount-later"/></label>
        {draft.kind === 'FIXED' ? <label className={styles.field}>Currency<input value={draft.currency} maxLength={3} onChange={(e) => setDraft({ ...draft, currency: e.target.value })}/></label> : null}
      </> : null}
      <div className={styles.row}><button type="submit" className={styles.primary} disabled={p.locked}>Save discount</button>
        <button type="button" className={styles.secondary} disabled={p.locked} onClick={p.onClose}>Close</button></div>
    </form> : null}
  </section>;
}

function MethodPicker({ read, name, submit, label, p, consent }: { read: SchoolPayPayerAutopay; name: string; submit: (methodId: string) => void; label: string; p: AutopayViewProps; consent: boolean }) {
  const usable = read.methods.filter((m) => m.autopayUsable && m.method.status === 'ACTIVE');
  const [methodId, setMethodId] = React.useState(usable.find((m) => m.method.isDefault)?.method.methodId ?? usable[0]?.method.methodId ?? '');
  const [agreed, setAgreed] = React.useState(false);
  if (!usable.length) return <p className={styles.meta} data-testid="no-usable-method">Save a card or bank account for this payer first (Settings, Saved payment methods). <a href={`/staff/billing/saved-payment-methods?payer=${read.billingAccountId}`}>Open saved payment methods</a></p>;
  return <form className={styles.form} data-testid={`${name}-form`} onSubmit={(e) => { e.preventDefault(); if (methodId && (!consent || agreed)) submit(methodId); }}>
    <label className={styles.field}>Charge this saved method
      <select value={methodId} onChange={(e) => setMethodId(e.target.value)}>
        {usable.map((m) => <option key={m.method.methodId} value={m.method.methodId}>{methodLabel(m.method)}</option>)}
      </select></label>
    {consent ? <label><input type="checkbox" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} data-testid="autopay-consent"/> {AUTOPAY_CONSENT_TEXT(p.schoolName || 'the school')}</label> : null}
    <div className={styles.row}><button type="submit" className={styles.primary} disabled={p.locked || !methodId || (consent && !agreed)}>{label}</button>
      <button type="button" className={styles.secondary} disabled={p.locked} onClick={p.onClose}>Close</button></div>
  </form>;
}

function Cycle({ p, c, attempts, canManage }: { p: AutopayViewProps; c: SchoolPayAutopayCycle; attempts: readonly SchoolPayChargeAttempt[]; canManage: boolean }) {
  const mine = attempts.filter((a) => a.cycleId === c.cycleId);
  const open = mine.find((a) => a.state === 'PENDING' || a.state === 'PROCESSING' || a.state === 'UNKNOWN');
  const paid = mine.some((a) => a.state === 'SUCCEEDED');
  const confirming = p.form?.kind === 'charge' && p.form.cycleId === c.cycleId;
  return <li data-testid="autopay-cycle">
    <p><strong>{c.cycleDate}</strong> · {money(c.totalMinor, c.currency)}{c.discountMinor ? ` (sibling discount ${money(c.discountMinor, c.currency)})` : ''} · {paid ? 'Paid' : open ? CHARGE_STATE[open.state] : 'Not charged yet'}</p>
    {mine.length ? <ul>{mine.map((a) => <li key={a.attemptId} data-testid="charge-attempt">{when(a.createdAt)} · {money(a.amountMinor, a.currency)} · {CHARGE_STATE[a.state]}{a.failureClass ? ` (${FAILURE[a.failureClass]})` : ''}
      {canManage && (a.state === 'PENDING' || a.state === 'UNKNOWN' || a.state === 'PROCESSING') ? <> <button type="button" className={styles.secondary} disabled={p.locked} onClick={() => p.onReconcile?.(a.attemptId)}>Check with the processor</button></> : null}</li>)}</ul> : null}
    {canManage && !paid && !open && !confirming ? <button type="button" className={styles.primary} disabled={p.locked} onClick={() => p.onOpen?.({ kind: 'charge', cycleId: c.cycleId })}>{mine.length ? 'Try the charge again' : 'Charge now'}</button> : null}
    {confirming ? <form className={`${styles.form} ${styles.danger}`} data-testid="charge-form" onSubmit={(e) => { e.preventDefault(); p.onCharge?.(c.cycleId); }}>
      <p>Charge {money(c.totalMinor, c.currency)} to the saved payment method now? If your school&apos;s payment connection is live, this is real money.</p>
      <div className={styles.row}><button type="submit" className={styles.primary} disabled={p.locked}>Charge {money(c.totalMinor, c.currency)}</button>
        <button type="button" className={styles.secondary} disabled={p.locked} onClick={p.onClose}>Close</button></div>
    </form> : null}
  </li>;
}

function Payer({ p }: { p: AutopayViewProps }) {
  const payer = p.payer;
  if (payer.state === 'NONE') return null;
  if (payer.state === 'LOADING') return <p role="status">Loading this payer&apos;s autopay…</p>;
  if (payer.state === 'DENIED') return <p role="alert">You are not allowed to see autopay at this school.</p>;
  if (payer.state === 'GONE') return <p role="alert">That payer is not in this school.</p>;
  if (payer.state === 'UNAVAILABLE') return <p role="alert">Autopay is not available right now. <button type="button" className={styles.secondary} onClick={p.onRefresh}>Try again</button></p>;
  if (payer.state !== 'READY') return null;
  const { read, charges } = payer, plan = read.plan, can = read.canManage;
  const method = plan ? read.methods.find((m) => m.method.methodId === plan.methodId)?.method : undefined;
  const cycleDate = read.schoolToday;
  return <section aria-labelledby="payer-autopay" data-testid="payer-autopay">
    <h2 id="payer-autopay">{read.payerName || 'Payer'}</h2>
    {plan ? <div data-testid="autopay-plan">
      <p>Autopay: <strong>{PLAN_STATE[plan.state]}</strong>{method ? ` · ${methodLabel(method)}` : ''}</p>
      {can ? <div className={styles.row}>
        {plan.state === 'ACTIVE' ? <button type="button" className={styles.secondary} disabled={p.locked} onClick={() => p.onSetState?.('PAUSED')}>Pause autopay</button>
          : <button type="button" className={styles.secondary} disabled={p.locked} onClick={() => p.onSetState?.('ACTIVE')}>Turn autopay back on</button>}
        <button type="button" className={styles.secondary} disabled={p.locked} onClick={() => p.onOpen?.({ kind: 'method' })}>Change card or account</button>
        <button type="button" className={styles.secondary} disabled={p.locked} onClick={() => p.onOpen?.({ kind: 'cancel' })}>Cancel autopay</button>
      </div> : null}
      {p.form?.kind === 'method' ? <MethodPicker read={read} name="method" label="Use this method" submit={(id) => p.onChangeMethod?.(id)} p={p} consent={false}/> : null}
      {p.form?.kind === 'cancel' ? <form className={`${styles.form} ${styles.danger}`} data-testid="cancel-form" onSubmit={(e) => { e.preventDefault(); p.onCancel?.(String(new FormData(e.currentTarget).get('reason') ?? '')); }}>
        <label className={styles.field}>Why is autopay being cancelled?<textarea name="reason" rows={2} maxLength={500} required/></label>
        <p className={styles.meta}>Cancelling is final for this plan. Bills already made stay open to pay another way.</p>
        <div className={styles.row}><button type="submit" className={styles.primary} disabled={p.locked}>Cancel autopay</button>
          <button type="button" className={styles.secondary} disabled={p.locked} onClick={p.onClose}>Close</button></div>
      </form> : null}
    </div> : <div data-testid="autopay-none">
      <p>This payer is not on autopay.</p>
      {can && p.form?.kind !== 'enroll' ? <button type="button" className={styles.primary} disabled={p.locked} onClick={() => p.onOpen?.({ kind: 'enroll' })}>Set up autopay</button> : null}
      {p.form?.kind === 'enroll' ? <MethodPicker read={read} name="enroll" label="Start autopay" submit={(id) => p.onEnroll?.(id)} p={p} consent/> : null}
    </div>}
    {read.preview && read.preview.lines.length ? <div data-testid="autopay-preview">
      <h3>Due next ({read.preview.cycleDate})</h3>
      <ul>{read.preview.lines.map((l) => <li key={`${l.scheduleId}-${l.periodAt}`}>{l.participantName} · {l.planCode} · {money(l.amountMinor, read.preview!.currency)}{l.discountMinor ? ` − ${money(l.discountMinor, read.preview!.currency)} sibling discount` : ''}</li>)}</ul>
      <p>Total {money(read.preview.totalMinor, read.preview.currency)}</p>
    </div> : null}
    {can && plan?.state === 'ACTIVE' ? (p.form?.kind === 'prepare'
      ? <form className={styles.form} data-testid="prepare-form" onSubmit={(e) => { e.preventDefault(); p.onPrepare?.(String(new FormData(e.currentTarget).get('cycleDate') ?? cycleDate)); }}>
        <label className={styles.field}>Bill date (today up to 7 days ahead)<input type="date" name="cycleDate" defaultValue={cycleDate} required/></label>
        <p className={styles.meta}>This makes one bill per due membership period, with the sibling discount. Nothing is charged until you choose Charge now.</p>
        <div className={styles.row}><button type="submit" className={styles.primary} disabled={p.locked}>Make the bills</button>
          <button type="button" className={styles.secondary} disabled={p.locked} onClick={p.onClose}>Close</button></div>
      </form>
      : <button type="button" className={styles.secondary} disabled={p.locked} onClick={() => p.onOpen?.({ kind: 'prepare' })}>Make this period&apos;s bills</button>) : null}
    <h3>Autopay bills</h3>
    {read.cycles.length ? <ul>{read.cycles.map((c) => <Cycle key={c.cycleId} p={p} c={c} attempts={charges?.attempts ?? []} canManage={can && (charges?.canManage ?? false)}/>)}</ul> : <p>No autopay bills yet.</p>}
    {read.pastPlans.length ? <details><summary>Earlier autopay plans ({read.pastPlans.length})</summary><ul>{read.pastPlans.map((x) => <li key={x.planId}>{when(x.createdAt)} · {PLAN_STATE[x.state]}{x.endReason ? ` · ${x.endReason}` : ''}</li>)}</ul></details> : null}
    <p className={styles.meta}>HON takes no fee on any payment your school collects.</p>
  </section>;
}

export function AutopayView(p: AutopayViewProps): React.ReactElement {
  if (p.concealed) return <p role="status">Hidden while this window is not in use.</p>;
  if (p.waiting) return <p role="status">Loading…</p>;
  if (!p.hasSchool) return <p role="alert">Choose a school first.</p>;
  return <main className={styles.page}>
    <header><h1>Autopay</h1>
      <p>Charge a family&apos;s saved card or bank account for tuition automatically, with one payer for several students and a sibling discount. Whether charges are test or real money follows your school&apos;s payment connection.</p></header>
    {p.outcome ? <p role={p.outcome.kind === 'SENDING' || p.outcome.kind === 'DONE' ? 'status' : 'alert'} data-testid="autopay-outcome">
      {OUTCOME_TEXT[p.outcome.kind]}{p.outcome.kind === 'DONE' && p.outcome.charge ? ` Charge: ${CHARGE_STATE[p.outcome.charge.state]}${p.outcome.charge.failureClass ? ` (${FAILURE[p.outcome.charge.failureClass]})` : ''}.` : ''}
      {p.canRetry ? <> <button type="button" className={styles.secondary} onClick={p.onTryAgain}>Try again</button></> : null}</p> : null}
    <Discount p={p}/>
    <section aria-labelledby="pick-payer"><h2 id="pick-payer">Payer</h2>
      {p.payers.state === 'READY' ? <label className={styles.field}>Choose a payer
        <select value={p.payerId ?? ''} disabled={p.locked} onChange={(e) => { if (e.target.value) p.onPickPayer?.(e.target.value); }} data-testid="payer-picker">
          <option value="">Choose…</option>
          {p.payers.payers.map((o) => <option key={o.payerId} value={o.payerId}>{o.label}</option>)}
        </select></label>
        : p.payers.state === 'LOADING' ? <p role="status">Loading payers…</p> : <p className={styles.meta}>Payers could not be listed right now.</p>}
    </section>
    <Payer p={p}/>
  </main>;
}
