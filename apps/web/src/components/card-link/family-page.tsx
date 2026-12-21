'use client';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import type { SchoolPayCardLinkFinishResult } from '@hon/contracts';
import { cardReturnFrom, publicCardLinkApi, type PublicCardLinkApi, type PublicCardRead } from './http';
import { SquareCardForm, squareCardFrom, type SquareCardSetup } from '../square-card/square-card-form';
import styles from '../people/people.module.css';

/**
 * 0788 the family's card page at /card/<token>. No account: the token is the only key. The family reads what the school
 * asks, agrees, and enters the card on the school payment processor's own page; HON never sees the card number. When the
 * processor sends them back (?setup=&state=), the page takes the return out of the address bar at once and finishes saving.
 */
export type CardPageState =
  | Readonly<{ kind: 'LOADING' }> | Readonly<{ kind: 'READ'; read: PublicCardRead }> | Readonly<{ kind: 'FINISHING' }>
  | Readonly<{ kind: 'SAVED' }> | Readonly<{ kind: 'REDIRECTING' }>
  /** SQ-2: the school uses Square; the card is typed into Square's own fields on this page. */
  | Readonly<{ kind: 'SQUARE'; setup: SquareCardSetup }>;
export type CardNotice = null | 'GONE' | 'LIMIT' | 'CHANGED' | 'EXPIRED' | 'INCOMPLETE' | 'INVALID' | 'UNAVAILABLE' | 'DECLINED';
export const CONSENT_TEXT = (school: string) =>
  `I allow ${school} to save this card with its payment processor and charge it for tuition and fees I agree to, until I ask to remove it.`;
const NOTICE_TEXT: Record<Exclude<CardNotice, null>, string> = {
  GONE: 'This link is no longer active. Ask the school for a new one.',
  LIMIT: 'This link was started too many times. Ask the school for a new one.',
  CHANGED: 'The school changed its payment setup. Ask the school for a new link.',
  EXPIRED: 'The card page timed out before the card was saved. Choose Add card to start again.',
  INCOMPLETE: 'The card was not saved yet. Choose Add card to try again.',
  INVALID: 'That did not work. Choose Add card to start again.',
  UNAVAILABLE: 'Something went wrong on our side. Nothing was saved. Try again in a moment.',
  DECLINED: 'The card was not accepted. Choose Add card to try again or use another card.',
};
const brandName = (b: string) => b === 'AMEX' ? 'American Express' : b === 'BANK' ? 'Bank account' : b.charAt(0) + b.slice(1).toLowerCase();

export type CardPageViewProps = Readonly<{ state: CardPageState; agreed: boolean; busy: boolean; notice: CardNotice;
  onAgree?: ((on: boolean) => void) | undefined; onStart?: (() => void) | undefined; onReload?: (() => void) | undefined;
  onSquareToken?: ((sourceId: string) => void) | undefined }>;
export function CardPageView(p: CardPageViewProps): React.ReactElement {
  const shell = (body: React.ReactNode) => <main className={styles.people} data-testid="card-link-page">
    <article className={styles.card} aria-labelledby="card-link-title"><h1 id="card-link-title">Card on file</h1>{body}</article></main>;
  const s = p.state;
  if (s.kind === 'LOADING') return shell(<p className={styles.meta} role="status">Loading…</p>);
  if (s.kind === 'FINISHING') return shell(<p className={styles.meta} role="status">Saving your card…</p>);
  if (s.kind === 'REDIRECTING') return shell(<p className={styles.meta} role="status">Opening the secure card page…</p>);
  if (s.kind === 'SQUARE') return shell(<>
    <p>Enter the card. It is sent straight to the school&apos;s payment processor (Square); HON never sees the card number.</p>
    <SquareCardForm setup={s.setup} busy={p.busy} onToken={sourceId => p.onSquareToken?.(sourceId)}/>
  </>);
  if (s.kind === 'SAVED') return shell(<p role="status" data-kind="SAVED">Thank you. Your card is saved with the school. You can close this page.</p>);
  const r = s.read;
  if (r === 'GONE') return shell(<p role="status" data-kind="GONE">This link is not valid. Ask the school for a new one.</p>);
  if (r === 'UNAVAILABLE') return shell(<div role="status" data-kind="UNAVAILABLE"><p>This page could not be loaded.</p>
    {p.onReload ? <button type="button" className={styles.secondary} onClick={p.onReload}>Try again</button> : null}</div>);
  if (r.state === 'USED') return shell(<p role="status" data-kind="USED">A card was already saved with this link for {r.schoolName}. Thank you.</p>);
  if (r.state !== 'OPEN') return shell(<p role="status" data-kind={r.state}>This link from {r.schoolName} is no longer active. Ask the school for a new one.</p>);
  if (!r.available) return shell(<p role="status" data-kind="NOT_AVAILABLE">{r.schoolName} cannot take cards online right now. Please contact the school.</p>);
  const until = new Intl.DateTimeFormat('en', { dateStyle: 'medium' }).format(new Date(r.expiresAt));
  const m = r.currentMethod;
  return shell(<>
    <p>{r.payerGivenName ? `Hello ${r.payerGivenName}, ` : ''}{r.schoolName} asks you to add or update the card it keeps on file for your payments. Nothing is charged now.</p>
    {m ? <p className={styles.meta} data-testid="card-link-current">Card on file now: {brandName(m.brand)} ending {m.last4}{m.expMonth && m.expYear ? `, expires ${String(m.expMonth).padStart(2, '0')}/${m.expYear}` : ''}. The new card will replace it for payments.</p> : null}
    <p className={styles.meta}>You will enter the card on the school payment processor&apos;s secure page. This link works until {until}.</p>
    <label className={styles.check}><input type="checkbox" checked={p.agreed} disabled={p.busy} data-testid="card-link-agree" onChange={e => p.onAgree?.(e.target.checked)}/>
      <span>{CONSENT_TEXT(r.schoolName)}</span></label>
    {p.notice ? <p role="status" data-testid="card-link-notice">{NOTICE_TEXT[p.notice]}</p> : null}
    <button type="button" className={styles.primary} disabled={p.busy || !p.agreed} data-testid="card-link-start" onClick={p.onStart}>{p.busy ? 'Opening…' : 'Add card'}</button>
  </>);
}

export function CardLinkPage({ token, api = publicCardLinkApi, navigate = (url: string) => window.location.assign(url) }: { token: string; api?: PublicCardLinkApi; navigate?: (url: string) => void }): React.ReactElement {
  const [state, setState] = useState<CardPageState>({ kind: 'LOADING' });
  const [agreed, setAgreed] = useState(false), [busy, setBusy] = useState(false), [notice, setNotice] = useState<CardNotice>(null), [reads, setReads] = useState(0);
  const returned = useRef<{ setupId: string; setupState: string } | null | undefined>(undefined);
  const square = useRef<{ back: { setupId: string; setupState: string }; setup: SquareCardSetup } | null>(null);
  useEffect(() => {
    // The processor's return is read once and taken out of the address bar, so the one-time state is not kept in history.
    if (returned.current === undefined) {
      returned.current = cardReturnFrom(window.location.search);
      const setup = squareCardFrom(window.location.search);
      // Square: the card is entered here first; finishing waits for the card token (see onSquareToken).
      if (returned.current && setup) { square.current = { back: returned.current, setup }; returned.current = null; }
      if (window.location.search) window.history.replaceState(null, '', window.location.pathname);
    }
    const abort = new AbortController(), back = returned.current;
    const load = () => api.read(token, abort.signal).then(read => { if (!abort.signal.aborted) setState({ kind: 'READ', read }); },
      () => { if (!abort.signal.aborted) setState({ kind: 'READ', read: 'UNAVAILABLE' }); });
    if (square.current) setState({ kind: 'SQUARE', setup: square.current.setup });
    else if (back) {
      returned.current = null;
      finish(back, abort.signal, load);
    } else void load();
    return () => abort.abort();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api, token, reads]);
  function finish(back: { setupId: string; setupState: string }, signal: AbortSignal, load: () => Promise<void>): void {
    setState({ kind: 'FINISHING' });
    void api.finish(token, back.setupId, back.setupState, signal).then((result: SchoolPayCardLinkFinishResult) => {
      if (signal.aborted) return;
      if (result === 'SAVED' || result === 'ALREADY_SAVED') { setState({ kind: 'SAVED' }); return; }
      setNotice(result === 'GONE' || result === 'EXPIRED' || result === 'CHANGED' || result === 'INCOMPLETE' || result === 'INVALID' ? result : 'UNAVAILABLE');
      void load();
    });
  }
  const onSquareToken = useCallback(async (sourceId: string) => {
    const pending = square.current;
    if (!pending || busy) return;
    setBusy(true);
    const signal = new AbortController().signal;
    const attached = await api.squareCard(token, pending.back.setupId, sourceId, signal);
    square.current = null; setBusy(false);
    const load = () => api.read(token, signal).then(read => setState({ kind: 'READ', read }), () => setState({ kind: 'READ', read: 'UNAVAILABLE' }));
    if (attached === 'ATTACHED') { finish(pending.back, signal, load); return; }
    setNotice(attached === 'DECLINED' || attached === 'GONE' || attached === 'INVALID' ? attached : 'UNAVAILABLE');
    void load();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api, busy, token]);
  const onStart = useCallback(async () => {
    if (busy || !agreed) return;
    setBusy(true); setNotice(null);
    const answer = await api.start(token, new AbortController().signal);
    if (answer.result === 'STARTED') { setState({ kind: 'REDIRECTING' }); navigate(answer.setupUrl); return; }
    setBusy(false);
    setNotice(answer.result);
    if (answer.result === 'GONE' || answer.result === 'CHANGED') setReads(n => n + 1);
  }, [api, agreed, busy, navigate, token]);
  return <CardPageView state={state} agreed={agreed} busy={busy} notice={notice} onAgree={setAgreed} onStart={() => { void onStart(); }} onReload={() => setReads(n => n + 1)}
    onSquareToken={sourceId => { void onSquareToken(sourceId); }}/>;
}
