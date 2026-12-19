'use client';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { POS_METHODS, type PosMethod, type PosRead, type PosSale, type PosTuitionBill, type PosTuitionDue, type PosTuitionPayment, type PosTuitionPaymentInput, type PosTuitionPaymentResult, type PosTuitionPayments } from '@hon/contracts';
import type { PersonSummary } from '../people/http';
import { PosError, keepPosForRetry, type PosApi } from './http';
import { METHOD_LABEL, customerQuery, formatMoney, minorToInput, parseMoney } from './model';
import styles from './pos.module.css';

/** Contact search for the register: the latest letters' answer only (the caller keeps it to this school). */
export type PeopleSearch = (query: string) => Promise<readonly PersonSummary[]>;
export type TuitionApi = Pick<PosApi, 'tuition' | 'tuitionPayments' | 'recordTuition' | 'assign'>;
export type Picked = Readonly<{ personId: string; name: string }>;
type Load<T> = { state: 'IDLE' | 'LOADING' | 'DENIED' | 'UNAVAILABLE' } | { state: 'READY'; value: T };
type Note = null | Readonly<{ kind: 'SENDING' | 'ERROR'; text: string; retry: boolean }>;

const fullName = (p: PersonSummary) => `${p.givenName} ${p.familyName}`.trim() || 'Unnamed contact';
const day = (iso: string | null) => iso ? new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : 'No due date';
const time = (iso: string) => new Date(iso).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });

/** What a refused or unknown answer means to the person at the desk. */
export function tuitionErrorText(error: unknown): string {
  if (!(error instanceof PosError)) return 'We could not tell whether this went through. Try again: the same request cannot be recorded twice.';
  if (error.detail) return error.detail;
  switch (error.kind) {
    case 'DENIED': return 'Your access does not include this at this school.';
    case 'MISSING': return 'That is no longer this contact\'s. Load their bills again.';
    case 'CHANGED': return 'This changed since it was shown. Load it again.';
    case 'INVALID': return 'Check the amount and details and try again.';
    case 'SESSION': return 'Your session ended. Sign in again.';
    case 'BUSY': return 'Still being saved. Try again in a moment.';
    default: return 'We could not tell whether this went through. Try again: the same request cannot be recorded twice.';
  }
}

/** Find one contact of this school by name, email or phone. */
export function ContactFinder({ search, disabled = false, label, onPick }: { search: PeopleSearch; disabled?: boolean; label: string; onPick: (p: Picked) => void }): React.ReactElement {
  const [typed, setTyped] = useState(''), [found, setFound] = useState<readonly PersonSummary[] | null>(null);
  const turn = useRef(0), mounted = useRef(true);
  useEffect(() => () => { mounted.current = false; turn.current++; }, []);
  const run = useCallback((text: string) => {
    const t = ++turn.current;
    search(text).then(list => { if (mounted.current && t === turn.current) setFound(list.slice(0, 8)); }, () => { if (mounted.current && t === turn.current) setFound([]); });
  }, [search]);
  const query = customerQuery(typed);
  useEffect(() => {
    if (query === null) return;
    const t = setTimeout(() => run(query), 250);
    return () => clearTimeout(t);
  }, [query, run]);
  return <div className={styles.field}>
    <div className={styles.row}>
      <input className={styles.input} aria-label={label} placeholder="Type a name, email or phone" autoComplete="off" value={typed} disabled={disabled}
        onChange={e => { setTyped(e.target.value); if (customerQuery(e.target.value) === null) { turn.current++; setFound(null); } }}
        onKeyDown={e => { if (e.key === 'Enter' && typed.trim()) run(typed.trim()); }}/>
    </div>
    {found === null ? null : found.length === 0 ? <p className={styles.meta}>No contact found.</p>
      : <ul className={styles.people}>{found.map(p => <li key={p.personId}><button type="button" className={styles.person} disabled={disabled}
          onClick={() => { setTyped(''); setFound(null); turn.current++; onPick({ personId: p.personId, name: fullName(p) }); }}>
          {fullName(p)}<small>{p.email ?? p.phoneE164 ?? ''}</small></button></li>)}</ul>}
  </div>;
}

/**
 * The desk payment for one bill, or why it cannot be taken: the amount must be a whole money amount in the bill's currency,
 * at least one minor unit and no more than is left; a bill a card payment holds takes none.
 */
export function tuitionInput(schoolId: string, person: Picked, bill: PosTuitionBill, amount: string, method: PosMethod, reference: string, note: string):
  { ok: true; input: PosTuitionPaymentInput } | { ok: false; reason: 'AMOUNT' | 'TOO_MUCH' | 'HELD' } {
  if (bill.cardPaymentOpen) return { ok: false, reason: 'HELD' };
  const minor = parseMoney(amount, bill.currency);
  if (minor === null || minor < 1) return { ok: false, reason: 'AMOUNT' };
  if (minor > bill.balanceMinor) return { ok: false, reason: 'TOO_MUCH' };
  return { ok: true, input: { schoolId, personId: person.personId, invoiceId: bill.invoiceId, expectedInvoiceVersion: bill.version, amountMinor: minor, currency: bill.currency, method,
    reference: reference.trim() ? reference.trim().slice(0, 120) : null, note: note.trim() ? note.trim().slice(0, 500) : null } };
}

export function billTitle(b: PosTuitionBill): string { return b.forName ? `${b.forName}'s membership` : 'Bill'; }

/**
 * 0803: take tuition at the front desk. Pick a contact, pick one of their open bills, record what they paid (cash, check,
 * the school's own card terminal or other) and print a receipt. The payment is the same record the Billing page makes, so
 * the bill's balance and Paid status follow it. HON moves no money.
 */
export function PosTuition({ read, api, search }: { read: PosRead; api: TuitionApi; search: PeopleSearch }): React.ReactElement {
  const [person, setPerson] = useState<Picked | null>(null);
  const [due, setDue] = useState<Load<PosTuitionDue>>({ state: 'IDLE' });
  const [billId, setBillId] = useState<string | null>(null);
  const [amount, setAmount] = useState(''), [method, setMethod] = useState<PosMethod>('CASH'), [reference, setReference] = useState(''), [note, setNote] = useState('');
  const [status, setStatus] = useState<Note>(null);
  const [receipt, setReceipt] = useState<PosTuitionPaymentResult | null>(null);
  const [today, setToday] = useState<Load<PosTuitionPayments>>({ state: 'LOADING' });
  const [reload, setReload] = useState(0);
  const mounted = useRef(true), pending = useRef<{ key: string; input: PosTuitionPaymentInput } | null>(null), sending = useRef(false);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; pending.current = null; }; }, []);

  useEffect(() => {
    if (!person) { setDue({ state: 'IDLE' }); return; }
    const abort = new AbortController(), owned = () => mounted.current && !abort.signal.aborted;
    setDue({ state: 'LOADING' });
    api.tuition(read.schoolId, person.personId, AbortSignal.any([abort.signal, AbortSignal.timeout(15000)]), owned).then(
      value => { if (owned()) setDue({ state: 'READY', value }); },
      e => { if (owned()) setDue({ state: e instanceof PosError && e.kind === 'DENIED' ? 'DENIED' : 'UNAVAILABLE' }); });
    return () => abort.abort();
  }, [api, read.schoolId, person, reload]);

  useEffect(() => {
    const abort = new AbortController(), owned = () => mounted.current && !abort.signal.aborted;
    api.tuitionPayments(read.schoolId, read.today, read.today, AbortSignal.any([abort.signal, AbortSignal.timeout(15000)]), owned).then(
      value => { if (owned()) setToday({ state: 'READY', value }); },
      e => { if (owned()) setToday({ state: e instanceof PosError && e.kind === 'DENIED' ? 'DENIED' : 'UNAVAILABLE' }); });
    return () => abort.abort();
  }, [api, read.schoolId, read.today, reload]);

  const bills = due.state === 'READY' ? due.value.bills : [];
  const bill = bills.find(b => b.invoiceId === billId) ?? null;
  const parsed = bill ? parseMoney(amount, bill.currency) : null;
  const tooMuch = bill !== null && parsed !== null && parsed > bill.balanceMinor;
  const locked = status?.kind === 'SENDING' || pending.current !== null;

  const pickBill = (b: PosTuitionBill) => { if (locked) return; setBillId(b.invoiceId); setAmount(minorToInput(b.balanceMinor, b.currency)); setStatus(null); };
  const startOver = (keepPerson: boolean) => {
    pending.current = null; setReceipt(null); setStatus(null); setBillId(null); setAmount(''); setReference(''); setNote(''); setMethod('CASH');
    if (!keepPerson) setPerson(null);
    setReload(n => n + 1);
  };

  const send = useCallback(async () => {
    const request = pending.current;
    if (!request || sending.current) return;
    sending.current = true; setStatus({ kind: 'SENDING', text: 'Recording…', retry: false });
    try {
      const result = await api.recordTuition(request.input, request.key, AbortSignal.timeout(30000), () => mounted.current && pending.current?.key === request.key);
      if (!mounted.current || pending.current?.key !== request.key) return;
      pending.current = null; setStatus(null); setReceipt(result); setReload(n => n + 1);
    } catch (error) {
      if (!mounted.current || pending.current?.key !== request.key) return;
      const keep = keepPosForRetry(error);
      if (!keep) { pending.current = null; setReload(n => n + 1); }
      setStatus({ kind: 'ERROR', text: tuitionErrorText(error), retry: keep });
    } finally { sending.current = false; }
  }, [api]);

  const take = () => {
    if (!person || !bill || pending.current) return;
    const built = tuitionInput(read.schoolId, person, bill, amount, method, reference, note);
    if (!built.ok) return;
    pending.current = { key: globalThis.crypto.randomUUID(), input: built.input };
    void send();
  };

  return <div className={styles.register}>
    <section className={styles.catalog} aria-label="Tuition payment">
      {receipt ? <TuitionReceipt result={receipt} onAnother={() => startOver(true)} onNew={() => startOver(false)}/> : <>
        <div className={styles.field}>
          <span className={styles.label}>Who is paying?</span>
          {person ? <p className={styles.picked}>{person.name} <button type="button" className={styles.link} disabled={locked} onClick={() => startOver(false)}>Change</button></p>
            : <ContactFinder search={search} label="Find the contact who is paying" onPick={p => { setPerson(p); setBillId(null); setStatus(null); }}/>}
        </div>
        {!person ? <p className={styles.empty}>Find the parent or the student. Their open bills show here.</p>
          : due.state === 'LOADING' || due.state === 'IDLE' ? <p className={styles.meta}>Loading their bills…</p>
          : due.state === 'DENIED' ? <p className={styles.notice}>Your access does not include taking payments at this school.</p>
          : due.state === 'UNAVAILABLE' ? <p className={styles.notice}>Their bills could not be loaded. <button type="button" className={styles.link} onClick={() => setReload(n => n + 1)}>Try again</button></p>
          : bills.length === 0 ? <p className={styles.empty}>{person.name} has nothing to pay right now.</p>
          : <ul className={styles.salesList} role="radiogroup" aria-label="Open bills">{bills.map(b => <li key={b.invoiceId}>
              <button type="button" role="radio" aria-checked={b.invoiceId === billId} className={styles.saleRow} aria-current={b.invoiceId === billId}
                disabled={locked || b.cardPaymentOpen} onClick={() => pickBill(b)}>
                <span><strong>{billTitle(b)}</strong><small>Due {day(b.dueAt)}{b.overdue ? ' · Past due' : ''}{b.paidMinor > 0 ? ` · ${formatMoney(b.paidMinor, b.currency)} paid` : ''}{b.cardPaymentOpen ? ' · Card payment in progress' : ''}</small></span>
                <span className={styles.amount}>{formatMoney(b.balanceMinor, b.currency)}<small>left to pay</small></span>
              </button></li>)}</ul>}
      </>}
    </section>
    <section className={styles.sale} aria-label="Take payment">
      <h2>Take payment</h2>
      {!bill || receipt ? <p className={styles.meta}>{receipt ? 'Recorded.' : 'Pick a bill to take a payment against it.'}</p> : <>
        <dl className={styles.totals}>
          <div><dt>{billTitle(bill)}</dt><dd>{formatMoney(bill.totalMinor, bill.currency)}</dd></div>
          {bill.paidMinor > 0 ? <div><dt>Already paid</dt><dd>{formatMoney(bill.paidMinor, bill.currency)}</dd></div> : null}
          <div><dt>Left to pay</dt><dd>{formatMoney(bill.balanceMinor, bill.currency)}</dd></div>
        </dl>
        <label className={styles.label}>Amount received<input className={styles.input} inputMode="decimal" value={amount} disabled={locked} onChange={e => setAmount(e.target.value)}/></label>
        {tooMuch ? <p className={styles.alert}>That is more than is left to pay ({formatMoney(bill.balanceMinor, bill.currency)}).</p> : null}
        <div className={styles.chips} role="radiogroup" aria-label="Paid with">{POS_METHODS.map(m => <button key={m} type="button" role="radio" aria-checked={method === m}
          className={styles.chip} disabled={locked} onClick={() => setMethod(m)}>{METHOD_LABEL[m]}</button>)}</div>
        <label className={styles.label}>Reference (check number, terminal slip; optional)<input className={styles.input} maxLength={120} value={reference} disabled={locked} onChange={e => setReference(e.target.value)}/></label>
        <label className={styles.label}>Note (optional)<input className={styles.input} maxLength={500} value={note} disabled={locked} onChange={e => setNote(e.target.value)}/></label>
        {status ? <p className={status.kind === 'ERROR' ? styles.alert : styles.meta} role="status">{status.text}{status.retry
          ? <> <button type="button" className={styles.link} onClick={() => void send()}>Try again</button> <button type="button" className={styles.link} onClick={() => startOver(true)}>Start over</button></> : null}</p> : null}
        <button type="button" className={styles.pay} disabled={locked || parsed === null || parsed < 1 || tooMuch || bill.cardPaymentOpen} onClick={take}>
          {parsed && !tooMuch ? `Take ${formatMoney(parsed, bill.currency)}` : 'Take payment'}</button>
        <p className={styles.meta}>Record money you took yourself. HON does not charge a card here.</p>
      </>}
      <TodayReceipts today={today}/>
    </section>
  </div>;
}

function TuitionReceipt({ result, onAnother, onNew }: { result: PosTuitionPaymentResult; onAnother: () => void; onNew: () => void }): React.ReactElement {
  const p = result.payment, b = result.bill;
  return <div className={styles.card} aria-label="Tuition receipt">
    <h2>Receipt {p.receiptNumber}</h2>
    <dl className={styles.totals}>
      <div><dt>Date</dt><dd>{new Date(p.paidAt).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' })}</dd></div>
      <div><dt>Received from</dt><dd>{p.customer.name ?? '—'}</dd></div>
      <div><dt>For</dt><dd>{billTitle(b)}</dd></div>
      <div><dt>Amount</dt><dd>{formatMoney(p.amountMinor, p.currency)}</dd></div>
      <div><dt>Paid with</dt><dd>{METHOD_LABEL[p.method]}{p.reference ? ` · ${p.reference}` : ''}</dd></div>
      <div><dt>{b.status === 'PAID' ? 'Status' : 'Left to pay'}</dt><dd>{b.status === 'PAID' ? 'Paid in full' : formatMoney(b.balanceMinor, b.currency)}</dd></div>
      {p.takenBy ? <div><dt>Taken by</dt><dd>{p.takenBy}</dd></div> : null}
    </dl>
    <div className={styles.actions}>
      <button type="button" className={styles.secondary} onClick={() => window.print()}>Print</button>
      <button type="button" className={styles.primary} onClick={onAnother}>Another payment, same contact</button>
      <button type="button" className={styles.link} onClick={onNew}>New contact</button>
    </div>
  </div>;
}

function TodayReceipts({ today }: { today: Load<PosTuitionPayments> }): React.ReactElement {
  return <div className={styles.field}>
    <span className={styles.label}>Tuition taken today</span>
    {today.state === 'READY' ? today.value.payments.length === 0 ? <p className={styles.meta}>None yet.</p>
      : <ul className={styles.people}>{today.value.payments.map((p: PosTuitionPayment) => <li key={p.paymentId} className={styles.meta}>
          {time(p.paidAt)} · {p.customer.name ?? '—'} · {formatMoney(p.amountMinor, p.currency)} · {METHOD_LABEL[p.method]}{p.voided ? ' · Voided in Billing' : ''}</li>)}</ul>
      : today.state === 'LOADING' ? <p className={styles.meta}>Loading…</p> : <p className={styles.meta}>Could not be loaded.</p>}
  </div>;
}

/**
 * 0803: a receipt sold to a walk-in (or with no name) gets its contact afterwards, once. Shown only on such receipts.
 */
export function AssignReceipt({ read, sale, api, search, onAssigned }: { read: PosRead; sale: PosSale; api: Pick<TuitionApi, 'assign'>; search: PeopleSearch; onAssigned: (sale: PosSale) => void }): React.ReactElement | null {
  const [open, setOpen] = useState(false), [choice, setChoice] = useState<Picked | null>(null), [status, setStatus] = useState<Note>(null);
  const mounted = useRef(true), pending = useRef<{ key: string; personId: string } | null>(null), sending = useRef(false);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; pending.current = null; }; }, []);
  useEffect(() => { setOpen(false); setChoice(null); setStatus(null); pending.current = null; }, [sale.saleId]);
  const send = useCallback(async () => {
    const request = pending.current;
    if (!request || sending.current) return;
    sending.current = true; setStatus({ kind: 'SENDING', text: 'Saving…', retry: false });
    try {
      const result = await api.assign({ schoolId: read.schoolId, saleId: sale.saleId, personId: request.personId }, request.key, AbortSignal.timeout(30000),
        () => mounted.current && pending.current?.key === request.key);
      if (!mounted.current || pending.current?.key !== request.key) return;
      pending.current = null; setStatus(null); setOpen(false); setChoice(null); onAssigned(result.sale);
    } catch (error) {
      if (!mounted.current || pending.current?.key !== request.key) return;
      const keep = keepPosForRetry(error);
      if (!keep) pending.current = null;
      setStatus({ kind: 'ERROR', text: tuitionErrorText(error), retry: keep });
    } finally { sending.current = false; }
  }, [api, read.schoolId, sale.saleId, onAssigned]);
  if (sale.customer.personId !== null) return null;
  const busy = status?.kind === 'SENDING' || pending.current !== null;
  if (!open) return <button type="button" className={styles.secondary} onClick={() => setOpen(true)}>Assign to a contact</button>;
  return <div className={styles.form}>
    <h3>Assign this receipt to a contact</h3>
    {choice ? <p className={styles.picked}>{choice.name} <button type="button" className={styles.link} disabled={busy} onClick={() => { setChoice(null); setStatus(null); }}>Change</button></p>
      : <ContactFinder search={search} label="Find the contact for this receipt" onPick={setChoice}/>}
    <p className={styles.meta}>A receipt can be assigned once. {sale.customer.name ? `The walk-in name “${sale.customer.name}” is replaced by the contact.` : ''}</p>
    {status ? <p className={status.kind === 'ERROR' ? styles.alert : styles.meta} role="status">{status.text}{status.retry ? <> <button type="button" className={styles.link} onClick={() => void send()}>Try again</button></> : null}</p> : null}
    <div className={styles.actions}>
      <button type="button" className={styles.primary} disabled={!choice || busy} onClick={() => { if (!choice || pending.current) return; pending.current = { key: globalThis.crypto.randomUUID(), personId: choice.personId }; void send(); }}>Assign</button>
      <button type="button" className={styles.link} disabled={busy} onClick={() => { setOpen(false); setChoice(null); setStatus(null); pending.current = null; }}>Cancel</button>
    </div>
  </div>;
}
