'use client';
import React, { useCallback, useEffect, useId, useRef, useState } from 'react';
import type { SchoolContactCard } from '@hon/contracts';
import { saveAfterError } from './add-contact';
import type { ContactScope } from './add-contact-http';
import { cardText, type CardKey } from './contact-card-copy';
import { duplicateContactText, type DuplicateContactKey } from './duplicate-contact-copy';
import { buildDuplicatePlan, duplicateContactApi, duplicateFamilies, duplicateForm, prepareDuplicate,
  type DuplicateAdded, type DuplicateCapsule, type DuplicateContactApi, type DuplicateForm, type DuplicateProblem } from './duplicate-contact-http';
import { onShellPrivacyEvent } from '../school-shell/privacy';
import styles from './people.module.css';

export type DuplicateSave = { state: 'IDLE' | 'SAVING' | 'DENIED' | 'REJECTED' | 'UNCERTAIN' } | { state: 'PROBLEM'; problem: DuplicateProblem }
  | { state: 'PARTIAL'; name: string; denied: boolean };
export type DuplicateDone = Readonly<{ added: DuplicateAdded; notice: string }>;

/** Drops a held duplicate on session end or a school change, so nobody can resend someone else's request. */
export function watchDuplicateHold(hold: { current: DuplicateCapsule | null }): () => void {
  return onShellPrivacyEvent(() => { hold.current = null; });
}

/**
 * The Duplicate form for the open contact (shown in a pop-up from the button beside the name). One press makes one capsule
 * (plan plus two keys); while its outcome is unknown or partly saved the form is locked and "Try again" resends that exact
 * capsule. `hold` lets the page keep it while the pop-up is replaced, so retyping can never add the same person twice.
 */
export function DuplicateContact({ language, scope, card, onDone, onCancel, api = duplicateContactApi, newKey = () => crypto.randomUUID(), hold }: {
  language: string; scope: ContactScope; card: SchoolContactCard; onDone: (done: DuplicateDone) => void; onCancel: () => void;
  api?: DuplicateContactApi; newKey?: () => string; hold?: { current: DuplicateCapsule | null };
}): React.ReactElement {
  const t = (key: DuplicateContactKey, vars?: Record<string, string>) => duplicateContactText(language, key, vars);
  const own = useRef<DuplicateCapsule | null>(null), held = hold ?? own, alive = useRef(true);
  const sourceId = card.person.personId.toLowerCase();
  const [kept0] = useState<DuplicateCapsule | null>(() => held.current && held.current.schoolId === scope.schoolId.toLowerCase() && held.current.sourceId === sourceId ? held.current : null);
  const families = duplicateFamilies(card);
  const [form, setForm] = useState<DuplicateForm>(() => kept0 ? kept0.form : duplicateForm(card));
  const [save, setSave] = useState<DuplicateSave>(kept0 ? { state: 'UNCERTAIN' } : { state: 'IDLE' });
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const ids = { given: useId(), family: useId(), email: useId(), phone: useId(), group: useId(), consentHelp: useId() };

  const send = useCallback((capsule: DuplicateCapsule) => {
    held.current = capsule;
    setSave({ state: 'SAVING' });
    api.add(capsule, () => alive.current && held.current === capsule).then(
      (added) => { if (held.current === capsule) held.current = null;
        const f = capsule.plan.family;
        onDone({ added, notice: f ? t('savedFamily', { name: capsule.plan.label, family: f.name }) : t('saved', { name: capsule.plan.label }) }); },
      (error) => { if (!alive.current) return; const next = saveAfterError(error, capsule.plan.label, 'adult');
        if (next.state === 'DENIED' || next.state === 'REJECTED') { if (held.current === capsule) held.current = null; }
        setSave(next.state === 'SAVED' ? { state: 'IDLE' } : next as DuplicateSave); });
  }, [api, onDone, held]); // eslint-disable-line react-hooks/exhaustive-deps

  const onSave = () => {
    const built = buildDuplicatePlan(form, families);
    if (!built.ok) { setSave({ state: 'PROBLEM', problem: built.problem }); return; }
    let capsule: DuplicateCapsule;
    try { capsule = prepareDuplicate(scope, sourceId, built.plan, form, newKey); } catch { setSave({ state: 'REJECTED' }); return; }
    send(capsule);
  };
  const onRetry = () => { if (held.current) send(held.current); };
  const onDiscard = () => { held.current = null; setForm(duplicateForm(card)); setSave({ state: 'IDLE' }); };
  const set = <K extends keyof DuplicateForm>(key: K, value: DuplicateForm[K]) => {
    setForm(now => ({ ...now, [key]: value }));
    setSave(now => now.state === 'SAVING' || now.state === 'UNCERTAIN' || now.state === 'PARTIAL' ? now : { state: 'IDLE' });
  };

  const busy = save.state === 'SAVING', kept = save.state === 'UNCERTAIN' || save.state === 'PARTIAL', locked = busy || kept;
  const message = save.state === 'PROBLEM' ? t(save.problem) : save.state === 'REJECTED' ? t('rejected') : save.state === 'DENIED' ? t('denied')
    : save.state === 'UNCERTAIN' ? t('uncertain') : save.state === 'PARTIAL' ? t(save.denied ? 'partialDenied' : 'partialRejected', { name: save.name }) : null;
  const text = (key: 'givenName' | 'familyName' | 'email' | 'phone', id: string, type: string, max: number, focus = false) =>
    <div className={styles.filterField}><label htmlFor={id}>{t(key)}</label>
      <input id={id} type={type} autoComplete="off" maxLength={max} value={form[key]} disabled={locked} {...(focus ? { 'data-autofocus': '' } : {})} onChange={e => set(key, e.target.value)}/></div>;
  const role = (r: string) => cardText(language, `role_${r}` as CardKey);
  return <form className={styles.form} noValidate data-testid="duplicate-contact" onSubmit={e => { e.preventDefault(); if (!locked) onSave(); }}>
    <div className={styles.filterGrid}>
      {text('givenName', ids.given, 'text', 120, true)}
      {text('familyName', ids.family, 'text', 120)}
      {text('email', ids.email, 'email', 320)}
      {text('phone', ids.phone, 'tel', 32)}
    </div>
    {families.length ? <fieldset className={styles.addKind} disabled={locked}><legend>{t('family')}</legend>
      {families.map(f => <label key={f.familyId} className={styles.check}>
        <input type="radio" name={ids.group} value={f.familyId} checked={form.familyId === f.familyId} onChange={() => set('familyId', f.familyId)}/> {t('familyAs', { family: f.name, role: role(f.role).toLowerCase() })}</label>)}
      <label className={styles.check}><input type="radio" name={ids.group} value="" checked={form.familyId === ''} onChange={() => set('familyId', '')}/> {t('noFamily')}</label>
    </fieldset> : null}
    <label className={styles.check}><input type="checkbox" name="duplicate-consent" checked={form.consent} disabled={locked} aria-describedby={ids.consentHelp} onChange={e => set('consent', e.target.checked)}/> {t('consent')}</label>
    <p id={ids.consentHelp} className={styles.meta}>{t('consentHelp')}</p>
    {message ? <p className={styles.notice} role="alert">{message}</p> : null}
    <div className={styles.actions}>
      {kept ? <>
        <button type="button" className={styles.primary} onClick={onRetry}>{t('retry')}</button>
        <button type="button" className={styles.secondary} onClick={onDiscard}>{t('discard')}</button>
      </> : <>
        <button type="submit" className={styles.primary} disabled={busy}>{busy ? t('saving') : t('save')}</button>
        <button type="button" className={styles.secondary} disabled={busy} onClick={onCancel}>{t('cancel')}</button>
      </>}
    </div>
  </form>;
}
