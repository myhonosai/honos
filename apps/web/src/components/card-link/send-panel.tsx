'use client';
import React, { useCallback, useEffect, useId, useRef, useState } from 'react';
import type { SchoolPayCardLinkChannel, SchoolPayCardLinkSendReceipt, SchoolPayCardLinks } from '@hon/contracts';
import {
  CardLinkError, cardLinkApi, cardLinkUrl, keepCardLinkForRetry, newCardLinkToken,
  type CardLinkApi, type CardLinkErrorKind, type CardLinkScope, type CardLinkSend,
} from './http';
import styles from '../membership-changes/membership-changes.module.css';

/**
 * 0788 "Send card link" on a payer's saved payment methods: text and/or email the family a link to add or update the card
 * on file on their own phone. Nothing is charged. Delivery follows the family's text and email consent; the server reports
 * any channel it could not use. The link is shown here once so staff can also copy it.
 */
export type CardLinkRead = Readonly<{ state: 'LOADING' | 'DENIED' | 'UNAVAILABLE' }> | Readonly<{ state: 'READY'; read: SchoolPayCardLinks }>;
export type CardLinkOutcome = null | Readonly<{ kind: 'SENDING' }> | Readonly<{ kind: 'SENT'; result: SchoolPayCardLinkSendReceipt; url: string }>
  | Readonly<{ kind: Exclude<CardLinkErrorKind, 'SESSION'> }>;
export type CardLinkPanelViewProps = Readonly<{
  payerName: string; read: CardLinkRead; channels: readonly SchoolPayCardLinkChannel[]; outcome: CardLinkOutcome; canRetry: boolean; copied: boolean;
  onChannel?: ((channel: SchoolPayCardLinkChannel, on: boolean) => void) | undefined; onSend?: (() => void) | undefined;
  onRetry?: (() => void) | undefined; onReload?: (() => void) | undefined; onCopy?: (() => void) | undefined;
}>;
const CHANNELS: readonly SchoolPayCardLinkChannel[] = ['SMS', 'EMAIL'];
const CHANNEL_TEXT: Record<SchoolPayCardLinkChannel, string> = { SMS: 'Text message', EMAIL: 'Email' };
const DELIVERY_TEXT = { QUEUED: 'queued to send', NO_CONSENT: 'not sent (they have not agreed to this)', NO_ADDRESS: 'not sent (nothing on file)' } as const;
const ERROR_TEXT: Record<Exclude<CardLinkErrorKind, 'SESSION'>, string> = {
  DENIED: 'Your access does not include sending card links (it needs saved payment methods, and texts or email to send). Nothing was sent.',
  INVALID: 'This was not accepted. Nothing was sent.',
  GONE: 'This payer is no longer in this school. Nothing was sent.',
  NO_PROCESSOR: 'Connect a payment processor that can save cards first (Billing > Payment processors). Nothing was sent.',
  RATE: 'Twenty links were made for this payer today. Try again tomorrow. Nothing was sent.',
  ORIGIN: 'Card links are not set up on this server yet. Nothing was sent.',
  UNKNOWN: 'We could not confirm whether the link was made. Try again sends the same request; it is never made twice.',
};
const day = (iso: string) => new Intl.DateTimeFormat('en', { dateStyle: 'medium' }).format(new Date(iso));

export function CardLinkPanelView(p: CardLinkPanelViewProps): React.ReactElement {
  const base = useId();
  const shell = (body: React.ReactNode) => <section className={styles.card} aria-labelledby={`${base}-title`} data-testid="card-link">
    <h2 id={`${base}-title`}>Send a card link</h2>
    <p className={styles.meta}>Text or email {p.payerName || 'the payer'} a secure link to add or update the card on file from their own phone. Nothing is charged.
      The link works once, for 14 days, and the new card becomes the one used for payments.</p>{body}</section>;
  if (p.read.state === 'LOADING') return shell(<p className={styles.meta} role="status">Reading card links…</p>);
  if (p.read.state === 'DENIED') return shell(<p className={styles.meta} role="note" data-kind="DENIED">Your access does not include card links.</p>);
  const rs = p.read;
  if (rs.state !== 'READY') return shell(<div className={styles.meta} role="status"><p>Card links could not be read.</p>
    {p.onReload ? <button type="button" className={styles.secondary} onClick={p.onReload}>Read again</button> : null}</div>);
  const r = rs.read, o = p.outcome, busy = o?.kind === 'SENDING';
  if (!r.available) return shell(<p className={styles.meta} role="note" data-kind="NO_PROCESSOR">Connect a payment processor that can save cards before sending a card link.</p>);
  const latest = r.links[0];
  const latestText = !latest ? null : latest.state === 'OPEN' ? `A link sent ${day(latest.createdAt)} is ${latest.opened ? 'started but not finished' : 'waiting'}. Sending again replaces it.`
    : latest.state === 'USED' ? `A card was saved through the link on ${day(latest.closedAt ?? latest.createdAt)}.`
    : latest.state === 'EXPIRED' ? `The last link expired on ${day(latest.expiresAt)}.` : 'The last link was replaced.';
  return shell(<>
    {latestText ? <p className={styles.meta} data-kind={`LATEST_${latest!.state}`} data-testid="card-link-latest">{latestText}</p> : null}
    <fieldset className={styles.form} disabled={busy || p.canRetry}>
      <legend>Send by</legend>
      {CHANNELS.map(c => <label key={c} className={styles.check}>
        <input type="checkbox" checked={p.channels.includes(c)} data-testid={`card-link-${c}`} onChange={e => p.onChannel?.(c, e.target.checked)}/>
        <span>{CHANNEL_TEXT[c]}</span></label>)}
    </fieldset>
    <div className={styles.actions}>
      <button type="button" className={styles.primary} data-testid="card-link-send" disabled={busy || p.canRetry} onClick={p.onSend}>
        {busy ? 'Making the link…' : p.channels.length ? 'Make link and send' : 'Make link to copy'}</button>
    </div>
    {o?.kind === 'SENT' ? <div className={styles.notice} role="status" data-testid="card-link-sent">
      <p>Link made. It works for 14 days and saves one card.</p>
      {o.result.deliveries.length ? <ul>{o.result.deliveries.map(d => <li key={d.channel} data-outcome={d.outcome}>{CHANNEL_TEXT[d.channel]}: {DELIVERY_TEXT[d.outcome]}</li>)}</ul> : null}
      <p className={styles.meta}>You can also share this link yourself. It is shown only now.</p>
      <input readOnly value={o.url} aria-label="Card link" onFocus={e => e.currentTarget.select()} data-testid="card-link-url"/>
      {p.onCopy ? <button type="button" className={styles.secondary} onClick={p.onCopy}>{p.copied ? 'Copied' : 'Copy link'}</button> : null}
    </div> : null}
    {o && o.kind !== 'SENDING' && o.kind !== 'SENT' ? <div className={styles.warn} role="status" data-testid="card-link-problem">
      <p className={styles.warnText}>{ERROR_TEXT[o.kind]}</p>
      {p.canRetry && p.onRetry ? <button type="button" className={styles.primary} onClick={p.onRetry}>Try again</button> : null}</div> : null}
  </>);
}

export type CardLinkPanelDeps = Readonly<{ api?: CardLinkApi; token?: () => string; origin?: () => string; copy?: (text: string) => Promise<void>; requestKey?: () => string }>;
/** Controller for one payer. A request whose outcome is unknown is kept (with its token) so Try again resends it exactly. */
export function CardLinkPanel({ scope, payerId, payerName, api = cardLinkApi, token = () => newCardLinkToken(), origin = () => globalThis.location.origin,
  copy = text => globalThis.navigator.clipboard.writeText(text), requestKey = () => globalThis.crypto.randomUUID() }:
  { scope: CardLinkScope; payerId: string; payerName: string } & CardLinkPanelDeps): React.ReactElement {
  const [read, setRead] = useState<CardLinkRead>({ state: 'LOADING' });
  const [channels, setChannels] = useState<readonly SchoolPayCardLinkChannel[]>(['SMS', 'EMAIL']);
  const [outcome, setOutcome] = useState<CardLinkOutcome>(null), [reads, setReads] = useState(0), [copied, setCopied] = useState(false);
  const kept = useRef<CardLinkSend | null>(null), mounted = useRef(true), [canRetry, setCanRetry] = useState(false);
  const { organizationId, schoolId } = scope;
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; kept.current = null; }; }, []);
  // A different payer starts fresh: nothing kept from the last one.
  useEffect(() => { kept.current = null; setCanRetry(false); setOutcome(null); setCopied(false); }, [organizationId, schoolId, payerId]);
  useEffect(() => {
    const abort = new AbortController();
    setRead({ state: 'LOADING' });
    api.read({ organizationId, schoolId }, payerId, abort.signal, () => mounted.current).then(value => { if (!abort.signal.aborted) setRead({ state: 'READY', read: value }); },
      error => { if (!abort.signal.aborted) setRead({ state: error instanceof CardLinkError && (error.kind === 'DENIED' || error.kind === 'SESSION') ? 'DENIED' : 'UNAVAILABLE' }); });
    return () => abort.abort();
  }, [api, organizationId, schoolId, payerId, reads]);
  const run = useCallback(async (request: CardLinkSend) => {
    setOutcome({ kind: 'SENDING' }); setCopied(false);
    try {
      const result = await api.send(request, new AbortController().signal, () => mounted.current);
      kept.current = null; if (!mounted.current) return;
      setCanRetry(false); setOutcome({ kind: 'SENT', result, url: cardLinkUrl(origin(), request.input.token) }); setReads(n => n + 1);
    } catch (error) {
      kept.current = keepCardLinkForRetry(error) ? request : null; if (!mounted.current) return;
      setCanRetry(kept.current !== null);
      const kind = error instanceof CardLinkError ? error.kind : 'UNKNOWN';
      if (kind === 'SESSION') { setOutcome(null); return; }
      setOutcome({ kind });
      if (kind !== 'UNKNOWN') setReads(n => n + 1);
    }
  }, [api, origin]);
  const onSend = useCallback(() => {
    if (kept.current || outcome?.kind === 'SENDING') return;
    let request: CardLinkSend;
    try { request = api.prepare({ organizationId, schoolId }, payerId, channels, token(), requestKey()); } catch { setOutcome({ kind: 'INVALID' }); return; }
    void run(request);
  }, [api, organizationId, schoolId, payerId, channels, token, requestKey, outcome, run]);
  const onRetry = useCallback(() => { if (kept.current && outcome?.kind !== 'SENDING') void run(kept.current); }, [outcome, run]);
  const onCopy = useCallback(() => {
    if (outcome?.kind !== 'SENT') return;
    copy(outcome.url).then(() => { if (mounted.current) setCopied(true); }, () => { /* The field stays selectable. */ });
  }, [copy, outcome]);
  return <CardLinkPanelView payerName={payerName} read={read} channels={channels} outcome={outcome} canRetry={canRetry} copied={copied}
    onChannel={(c, on) => { if (!kept.current) setChannels(prior => on ? [...new Set([...prior, c])] : prior.filter(x => x !== c)); }}
    onSend={onSend} onRetry={onRetry} onReload={() => setReads(n => n + 1)} onCopy={onCopy}/>;
}
