'use client';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import type { SchoolContactDuplicateGroup, SchoolContactDuplicatePerson, SchoolContactDuplicates } from '@hon/contracts';
import { useLocale } from '../localization/provider';
import { useSchoolShell } from '../school-shell/context';
import { concealShellPrivateNow, onShellPrivacyEvent } from '../school-shell/privacy';
import { HON_SCHOOL_CONTEXT_CHANGED_EVENT, HON_SESSION_INVALIDATED_EVENT } from '../session-invalidation';
import { MergeStep } from './contact-actions';
import { contactAdminApi, type ContactAdminApi } from './contacts-http';
import { contactDuplicatesText, type ContactDuplicatesKey } from './contact-duplicates-copy';
import { ContactDuplicateError, contactDuplicatesApi, keepDuplicateDismissForRetry, type ContactDuplicateErrorKind, type ContactDuplicatesApi } from './contact-duplicates-http';
import type { PeopleScope } from './http';
import styles from '../membership-changes/membership-changes.module.css';

export type DuplicatesRead = { state: 'LOADING' | 'DENIED' | 'UNAVAILABLE' } | { state: 'READY'; read: SchoolContactDuplicates };
export type DuplicatePair = readonly [string, string];
export type DismissState = null | Readonly<{ pair: DuplicatePair; state: 'SENDING' | ContactDuplicateErrorKind }>;
type T = (key: ContactDuplicatesKey, vars?: Readonly<Record<string, string | number>>) => string;
type Pending = Readonly<{ key: string; scope: PeopleScope; pair: DuplicatePair; names: readonly [string, string] }>;

const nameOf = (p: { givenName: string; familyName: string }) => `${p.givenName} ${p.familyName}`;
/** One key per group: its people, sorted, so a choice survives a fresh read of the same group. */
export const groupKey = (g: SchoolContactDuplicateGroup): string => g.reason + ':' + g.people.map(p => p.personId).sort().join(',');
/** The person to keep: the one picked on screen if still in the group, else the server's suggestion. */
export function keptIn(g: SchoolContactDuplicateGroup, picked: Readonly<Record<string, string>>): string {
  const choice = picked[groupKey(g)];
  return choice && g.people.some(p => p.personId === choice) ? choice : g.suggestedKeepPersonId;
}
const samePair = (a: DuplicatePair | null | undefined, b: DuplicatePair) => !!a && a[0] === b[0] && a[1] === b[1];

export type ContactDuplicatesViewProps = Readonly<{
  language: string; list: DuplicatesRead; picked: Readonly<Record<string, string>>; merging: DuplicatePair | null; dismiss: DismissState; notice: string | null;
  mergeSlot?: React.ReactNode; onPick: (group: string, personId: string) => void; onMerge: (keep: string, merge: string) => void;
  onDismiss: (keep: SchoolContactDuplicatePerson, other: SchoolContactDuplicatePerson) => void; onRetryDismiss: () => void; onCancelDismiss: () => void; onReload: () => void;
}>;

/**
 * Possible duplicates (0794): groups of current contacts that share an email, a mobile number or a full name. The person
 * picks who to keep (the server suggests the student, then memberships, then open leads, then the oldest), then merges each
 * other person into them with the 0523 preview, or marks the pair as different people so it is not shown again.
 */
export function ContactDuplicatesView(props: ContactDuplicatesViewProps): React.ReactElement {
  const { language, list, picked, merging, dismiss, notice } = props;
  const t: T = (key, vars) => contactDuplicatesText(language, key, vars);
  const date = (iso: string) => new Intl.DateTimeFormat(language, { dateStyle: 'medium' }).format(new Date(iso));
  const busy = merging !== null || dismiss?.state === 'SENDING';
  const groups = list.state === 'READY' ? list.read.groups : [];
  return <section className={styles.page} aria-labelledby="duplicates-title" data-testid="contact-duplicates">
    <h1 id="duplicates-title">{t('title')}</h1>
    <p className={styles.meta}>{t('intro')}</p>
    {notice ? <p className={styles.meta} role="status" data-testid="duplicates-notice">{notice}</p> : null}
    {list.state === 'LOADING' ? <p className={styles.meta} role="status">{t('loading')}</p> : null}
    {list.state === 'DENIED' ? <p className={styles.meta} role="alert">{t('denied')}</p> : null}
    {list.state === 'UNAVAILABLE' ? <p className={styles.meta} role="alert">{t('unavailable')}</p> : null}
    {list.state === 'READY' && !groups.length ? <p className={styles.meta} data-testid="duplicates-none">{t('none')}</p> : null}
    {groups.length ? <><p className={styles.meta}>{t('groupCount', { n: groups.length })} · {t('keepHelp')}</p>
      <ul className={styles.list}>{groups.map(g => {
        const gk = groupKey(g), keepId = keptIn(g, picked), keep = g.people.find(p => p.personId === keepId)!;
        return <li key={gk} className={styles.card} data-testid="duplicate-group">
          <h2>{t(`r_${g.reason}`)}</h2>
          <ul className={styles.list}>{g.people.map(p => {
            const pair: DuplicatePair = [keepId, p.personId], isKeep = p.personId === keepId;
            const facts = [p.email ?? t('noEmail'), p.phoneE164 ?? t('noPhone'), t('added', { date: date(p.createdAt) })];
            if (p.student) facts.push(t('student'));
            if (p.memberships) facts.push(t('memberships', { n: p.memberships }));
            if (p.openLeads) facts.push(t('openLeads', { n: p.openLeads }));
            const mine = dismiss && samePair(dismiss.pair, pair) ? dismiss : null;
            return <li key={p.personId} data-testid="duplicate-person">
              <label>
                <input type="radio" name={`keep-${gk}`} checked={isKeep} disabled={busy} onChange={() => props.onPick(gk, p.personId)}/>
                {' '}<strong>{nameOf(p)}</strong>{isKeep ? ` · ${t('keep')}` : ''}{p.personId === g.suggestedKeepPersonId ? ` · ${t('suggested')}` : ''}
              </label>
              <p className={styles.meta}>{facts.join(' · ')}</p>
              {!isKeep ? <div className={styles.row}>
                <button type="button" className={styles.primary} disabled={busy} data-testid="duplicate-merge" onClick={() => props.onMerge(keepId, p.personId)}>
                  {t('mergeInto', { keep: nameOf(keep) })}</button>
                <button type="button" className={styles.secondary} disabled={busy} data-testid="duplicate-dismiss" onClick={() => props.onDismiss(keep, p)}>
                  {mine?.state === 'SENDING' ? t('sending') : t('different')}</button>
              </div> : null}
              {mine && mine.state !== 'SENDING' ? <div role="alert"><p className={styles.meta}>{t(`d_${mine.state}`)}</p>
                {keepDuplicateDismissForRetry(new ContactDuplicateError(mine.state)) ? <div className={styles.actions}>
                  <button type="button" className={styles.secondary} onClick={props.onRetryDismiss}>{t('tryAgain')}</button>
                  <button type="button" className={styles.secondary} onClick={props.onCancelDismiss}>{t('cancel')}</button></div> : null}</div> : null}
              {samePair(merging, pair) ? props.mergeSlot : null}
            </li>;
          })}</ul>
        </li>;
      })}</ul></> : null}
    {list.state !== 'LOADING' ? <div className={styles.actions}>
      <button type="button" className={styles.secondary} disabled={busy} onClick={props.onReload}>{t('reload')}</button></div> : null}
  </section>;
}

export function ContactDuplicatesPage({ api = contactDuplicatesApi, admin = contactAdminApi, newKey = () => `duplicate-${crypto.randomUUID()}` }: {
  api?: ContactDuplicatesApi; admin?: ContactAdminApi; newKey?: () => string;
}): React.ReactElement {
  const { preferences } = useLocale();
  const language = preferences.language;
  const shell = useSchoolShell();
  const selection = shell.phase === 'READY' ? shell.selection : null;
  const orgId = selection?.organizationId ?? null, schoolId = selection?.schoolId ?? null;
  const [list, setList] = useState<DuplicatesRead>({ state: 'LOADING' });
  const [picked, setPicked] = useState<Record<string, string>>({});
  const [merging, setMerging] = useState<DuplicatePair | null>(null);
  const [dismiss, setDismiss] = useState<DismissState>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [refresh, setRefresh] = useState(0);
  const gen = useRef(0), privacy = useRef(0), mounted = useRef(false), pending = useRef<Pending | null>(null);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; privacy.current++; gen.current++; pending.current = null; }; }, []);

  useEffect(() => onShellPrivacyEvent(() => {
    concealShellPrivateNow(); gen.current++; privacy.current++; pending.current = null;
    setPicked({}); setMerging(null); setDismiss(null); setNotice(null); setList({ state: 'LOADING' });
  }, [HON_SESSION_INVALIDATED_EVENT, HON_SCHOOL_CONTEXT_CHANGED_EVENT]), []);

  useEffect(() => {
    const current = ++gen.current, shown = privacy.current;
    setList({ state: 'LOADING' });
    if (!orgId || !schoolId) return;
    const owned = () => mounted.current && current === gen.current && shown === privacy.current;
    const abort = new AbortController(), signal = AbortSignal.any([abort.signal, AbortSignal.timeout(15000)]);
    api.list({ organizationId: orgId, schoolId }, signal).then(
      (read) => { if (owned()) setList({ state: 'READY', read }); },
      (error) => { if (owned() && !abort.signal.aborted) setList({ state: error instanceof ContactDuplicateError && error.kind === 'DENIED' ? 'DENIED' : 'UNAVAILABLE' }); });
    return () => { abort.abort(); };
  }, [api, orgId, schoolId, refresh]);

  const send = useCallback(async () => {
    const p = pending.current;
    if (!p) return;
    const shown = privacy.current;
    setDismiss({ pair: p.pair, state: 'SENDING' });
    try {
      await api.dismiss(p.scope, p.pair, p.key, AbortSignal.timeout(30000), () => mounted.current && shown === privacy.current && pending.current === p);
      if (pending.current !== p) return;
      pending.current = null; setDismiss(null);
      setNotice(contactDuplicatesText(language, 'dismissed', { a: p.names[0], b: p.names[1] })); setRefresh(n => n + 1);
    } catch (error) {
      if (pending.current !== p) return;
      if (!keepDuplicateDismissForRetry(error)) pending.current = null;
      setDismiss({ pair: p.pair, state: error instanceof ContactDuplicateError ? error.kind : 'UNKNOWN' });
    }
  }, [api, language]);

  const scope = orgId && schoolId ? { organizationId: orgId, schoolId } : null;
  const mergeSlot = scope && merging ? <MergeStep key={merging.join(':')} language={language} scope={scope} keepPersonId={merging[0]} mergePersonId={merging[1]} api={admin}
    onCancel={() => setMerging(null)} onMerged={(_keep, said) => { setMerging(null); setNotice(said); setRefresh(n => n + 1); }}/> : null;
  // Keyed by the shell phase: a concealed node is replaced, never un-hidden in place.
  return <div key={shell.phase} data-shell-private="">{shell.phase === 'CONCEALED' ? null : <ContactDuplicatesView language={language} list={list} picked={picked} merging={merging} dismiss={dismiss} notice={notice} mergeSlot={mergeSlot}
    onPick={(g, id) => setPicked(x => ({ ...x, [g]: id }))}
    onMerge={(keep, merge) => { setNotice(null); setDismiss(null); pending.current = null; setMerging([keep, merge]); }}
    onDismiss={(keep, other) => {
      if (!scope) return;
      setNotice(null);
      pending.current = { key: newKey(), scope, pair: [keep.personId, other.personId], names: [nameOf(keep), nameOf(other)] };
      void send();
    }}
    onRetryDismiss={() => { void send(); }} onCancelDismiss={() => { pending.current = null; setDismiss(null); }}
    onReload={() => { setNotice(null); setRefresh(n => n + 1); }}/>}</div>;
}
