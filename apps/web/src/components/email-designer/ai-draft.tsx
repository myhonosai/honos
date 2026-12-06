'use client';
import React, { useEffect, useRef, useState } from 'react';
import { EMAIL_DRAFT_LIMITS, type EmailDraftOption, type EmailDraftPrice, type EmailDraftView } from '@hon/contracts';
import { EmailDraftError, emailDraftLanguage, type EmailDraftApi, type EmailDraftScope } from './draft-http';
import type { EmailDesignerCopy } from './copy';
import styles from './email-designer.module.css';
import { creditsLeft } from '../creative-credits-left';

/**
 * M2 "Describe your email" (0731). The person writes what the email is for and Marcus answers with up to three options, each
 * a subject and blocks. Marcus never picks a picture, a video or a link: picture and video blocks carry a note of what to
 * show and a button only its words. Using an option only fills the designer; nothing is saved until the ordinary blast save.
 * When AI is off, not allowed or paused the box says so and sends nothing.
 */
export type AiNotice = keyof Pick<EmailDesignerCopy['ai'], 'forbidden' | 'stopped' | 'invalid' | 'rejected' | 'failed' | 'busy' | 'noCredits' | 'unknown' | 'session' | 'off'>;

/** The options a recorded draft offers. Empty for any other outcome. */
export function emailDraftOptions(view: EmailDraftView | null): EmailDraftOption[] {
  return view?.draft && view.status === 'RESULT_RECORDED' ? view.draft.options : [];
}

/** Plain words for a draft that came back without options, or for a refused request; null when there is nothing to say. */
export function emailDraftNotice(outcome: EmailDraftView | EmailDraftError | null): AiNotice | null {
  if (!outcome) return null;
  if (outcome instanceof EmailDraftError) {
    if (outcome.code === 'SESSION') return 'session';
    if (outcome.code === 'EMAIL_DRAFT_FORBIDDEN' || outcome.code === 'EMAIL_DRAFT_AI_FORBIDDEN' || outcome.code === 'EMAIL_DRAFT_SCOPE_DENIED') return 'forbidden';
    if (outcome.code === 'EMAIL_DRAFT_SPEND_STOPPED') return 'stopped';
    if (outcome.code === 'EMAIL_DRAFT_INVALID') return 'invalid';
    if (outcome.code === 'EMAIL_DRAFT_CONFLICT') return 'busy';
    if (outcome.code === 'EMAIL_DRAFT_PERSISTENCE_UNKNOWN') return 'unknown';
    return 'failed';
  }
  if (outcome.status === 'RESULT_RECORDED' && outcome.draft?.options.length) return null;
  if (outcome.status === 'CONFIGURATION_REQUIRED') return 'off';
  if (outcome.status === 'BLOCKED') return outcome.reason === 'CREATIVE_CREDITS_EXHAUSTED' ? 'noCredits' : outcome.reason === 'CREATIVE_EDIT_IN_PROGRESS' ? 'busy' : 'stopped';
  if (outcome.status === 'RESULT_REJECTED') return 'rejected';
  if (outcome.status === 'FAILED') return 'failed';
  return 'unknown';
}

/** A fresh request key: randomUUID where the browser has it, else a v4 UUID from getRandomValues (never a fixed key). */
export function newEmailDraftKey(c: Pick<Crypto, 'getRandomValues'> & Partial<Pick<Crypto, 'randomUUID'>> = globalThis.crypto): string {
  if (typeof c.randomUUID === 'function') return c.randomUUID();
  const b = c.getRandomValues(new Uint8Array(16));
  b[6] = (b[6]! & 0x0f) | 0x40; b[8] = (b[8]! & 0x3f) | 0x80;
  const h = Array.from(b, n => n.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

const fill = (text: string, vars: Record<string, string>) => text.replace(/\{(\w+)\}/g, (m, k: string) => vars[k] ?? m);

/** The AI box's price line: credits an email uses, and what the school has left (or that it has no limit). */
export function emailCreditLine(perEmail: number, left: string | null, t: Pick<EmailDesignerCopy['ai'], 'cost' | 'costNoLimit'>): string {
  return left === null ? fill(t.costNoLimit, { n: String(perEmail) }) : fill(t.cost, { n: String(perEmail), left });
}

export function EmailAiBox({ api, scope, language, c, locked, onUse }: Readonly<{
  api: EmailDraftApi; scope: EmailDraftScope; language: string; c: EmailDesignerCopy; locked: boolean;
  onUse: (option: EmailDraftOption) => void;
}>): React.ReactElement {
  const t = c.ai;
  const [available, setAvailable] = useState<boolean | null>(null);
  const [price, setPrice] = useState<EmailDraftPrice | null>(null);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState<EmailDraftView | EmailDraftError | null>(null);
  const [used, setUsed] = useState<string | null>(null);
  // One key per request: kept while an answer is unknown so pressing Write again replays it, renewed once the words change.
  const key = useRef(newEmailDraftKey());
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    setAvailable(null);
    void api.status(scope).then(st => { if (alive.current) { setAvailable(st.available); setPrice(st.price); } });
    return () => { alive.current = false; };
  }, [api, scope.organizationId, scope.schoolId]); // eslint-disable-line react-hooks/exhaustive-deps

  const ask = async () => {
    const brief = text.replace(/\s+/g, ' ').trim();
    if (!brief || busy || available !== true) return;
    setBusy(true); setOutcome(null); setUsed(null);
    let result: EmailDraftView | EmailDraftError;
    try { result = await api.draft(scope, brief, emailDraftLanguage(language), key.current); }
    catch (error) { result = error instanceof EmailDraftError ? error : new EmailDraftError('EMAIL_DRAFT_UNAVAILABLE'); }
    if (!alive.current) return;
    setBusy(false); setOutcome(result);
    // The balance moved (or the plan changed): read the price again. Best effort.
    void api.status(scope).then(st => { if (alive.current) setPrice(st.price); });
    // A settled answer frees the key; an unknown one keeps it so a retry replays instead of paying twice.
    const settled = !(result instanceof EmailDraftError) ? result.status !== 'SENDING' && result.status !== 'UNKNOWN'
      : !['EMAIL_DRAFT_CONFLICT', 'EMAIL_DRAFT_PERSISTENCE_UNKNOWN', 'EMAIL_DRAFT_UNAVAILABLE'].includes(result.code);
    if (settled) key.current = newEmailDraftKey();
  };
  const use = (view: EmailDraftView, option: EmailDraftOption, index: number) => {
    onUse(option); setUsed(`${view.id}:${index}`);
    // Marks the draft used for HQ's records only; the email itself is saved by the ordinary blast save. Best effort.
    void api.close(scope, view.id, 'APPLIED', newEmailDraftKey()).catch(() => undefined);
  };

  const view = outcome instanceof EmailDraftError ? null : outcome;
  const options = emailDraftOptions(view);
  const notice = emailDraftNotice(outcome);
  return <div className={styles.aiBox} role="group" aria-label={t.title} data-testid="email-ai">
    <strong>{t.title}</strong>
    <span className={styles.meta}>{t.intro}</span>
    <textarea name="emailBrief" className={styles.aiText} rows={3} value={text} maxLength={EMAIL_DRAFT_LIMITS.brief} placeholder={t.placeholder}
      disabled={available !== true || busy || locked} onChange={e => { setText(e.target.value); key.current = newEmailDraftKey(); }} data-email-brief=""/>
    <div className={styles.aiRow}>
      <button type="button" className={styles.aiAsk} disabled={available !== true || busy || locked || !text.trim()} onClick={() => void ask()} data-email-ask="">{busy ? t.working : t.ask}</button>
      <span className={styles.meta}>{text.length}/{EMAIL_DRAFT_LIMITS.brief}</span>
    </div>
    {available === false ? <p className={styles.meta} role="status">{t.off}</p> : null}
    {available && price ? <p className={styles.meta} data-email-price={price.paidWith}>{price.paidWith === 'CREATIVE_CREDITS'
      ? emailCreditLine(price.creditsPerDesign, creditsLeft(price.availableCredits, language), t) : t.included}</p> : null}
    {notice ? <p className={styles.warn} role="alert" data-email-notice={notice}>{t[notice]}</p> : null}
    {view && options.length ? <>
      <span className={styles.meta}>{t.replaces}</span>
      <ul className={styles.aiOptions} aria-label={t.options}>{options.map((o, i) => <li key={i} className={styles.aiOption} data-email-option={i}>
        <strong className={styles.aiSubject}>{o.subject}</strong>
        <span className={styles.meta}>{fill(t.blocks, { n: String(o.blocks.length) })} · {o.blocks.map(b => c.kinds[b.kind]).join(', ')}</span>
        <span className={styles.aiFirst}>{o.blocks.find(b => b.kind === 'HEADING' || b.kind === 'TEXT')?.text ?? ''}</span>
        <button type="button" className={styles.small} disabled={locked} aria-pressed={used === `${view.id}:${i}`} onClick={() => use(view, o, i)} data-email-use={i}>{t.use}</button>
      </li>)}</ul>
    </> : null}
    {used ? <p className={styles.meta} role="status">{t.used}</p> : null}
  </div>;
}
