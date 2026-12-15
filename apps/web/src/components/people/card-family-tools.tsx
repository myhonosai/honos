'use client';
import React, { useCallback, useEffect, useId, useRef, useState } from 'react';
import type { SchoolContactCard } from '@hon/contracts';
import { onShellPrivacyEvent } from '../school-shell/privacy';
import { peopleApi, type PersonSummary } from './http';
import { CardFamilyError, FAMILY_ROLES, cardFamilyApi, keysAfterStartFailure, newFamilyName, startFamilyKeys, type CardFamilyApi, type CardFamilyScope, type FamilyRole,
  type StartFamilyKeys } from './card-family-http';
import { familyText, type FamilyKey } from './card-family-copy';
import styles from './people.module.css';

/**
 * Family tab tools (David, 2026-12-15: "family adding ... should also be able to edit or add from here"). A contact in a family
 * can add an existing contact to it in a role (and as billing contact); a contact in no family can start one. New family member
 * (a brother or sister) opens the existing Duplicate pop-up. Each step is an existing human command; the server checks permission.
 * The Manus CRM card links contacts by a free-text family id; here every link is a real family membership the server checked.
 */
export type FamilySearch = Readonly<{ state: 'IDLE' | 'LOADING' | 'FAILED' }> | Readonly<{ state: 'READY'; items: readonly PersonSummary[] }>;
export type FamilyToolsForm = Readonly<{ familyId: string; personId: string | null; role: FamilyRole; billing: boolean }>;
export type FamilyToolsViewProps = Readonly<{
  language: string; card: SchoolContactCard; form: FamilyToolsForm; query: string; search: FamilySearch; busy: boolean; notice: { tone: 'ok' | 'blocked'; text: string } | null;
  /** True while an unknown start outcome is held: Try again resends the same role, so the role cannot be changed. */
  roleLocked?: boolean | undefined;
  onForm?: ((form: FamilyToolsForm) => void) | undefined; onQuery?: ((query: string) => void) | undefined; onAdd?: (() => void) | undefined;
  onStart?: (() => void) | undefined; onNewPerson?: (() => void) | undefined;
}>;

const nameOf = (p: Readonly<{ givenName: string; familyName: string }>) => `${p.givenName} ${p.familyName}`;
/** The families this contact is in (the card's family read already lists only those). */
export const ownFamilies = (card: SchoolContactCard) => card.family.allowed ? card.family.families : [];
/** Roles offered when starting a family: a student already has a record, so only the roles that do not move it. */
export const startRoles = (card: SchoolContactCard): readonly FamilyRole[] => card.overview.segment === 'STUDENT' ? [] : FAMILY_ROLES;
export const firstForm = (card: SchoolContactCard): FamilyToolsForm =>
  ({ familyId: ownFamilies(card)[0]?.familyId ?? '', personId: null, role: ownFamilies(card).length ? 'STUDENT' : 'GUARDIAN', billing: false });
/** Who is already in the chosen family, so they cannot be picked twice. */
export function membersOf(card: SchoolContactCard, familyId: string): ReadonlySet<string> {
  const f = ownFamilies(card).find(x => x.familyId === familyId);
  return new Set((f?.members ?? []).map(m => m.personId.toLowerCase()));
}

/** Pure view of the tools. */
export function FamilyToolsView(p: FamilyToolsViewProps): React.ReactElement | null {
  const t = (k: FamilyKey, v?: Readonly<Record<string, string | number>>) => familyText(p.language, k, v);
  const ids = { find: useId(), role: useId(), family: useId() };
  const c = p.card, families = ownFamilies(c), me = c.person.givenName;
  if (!c.family.allowed) return null;
  const notice = p.notice ? <p className={styles.outcome} data-tone={p.notice.tone} role={p.notice.tone === 'blocked' ? 'alert' : 'status'} data-testid="family-tools-notice">{p.notice.text}</p> : null;
  const roleSelect = (roles: readonly FamilyRole[]) => <label htmlFor={ids.role}>{t('role')}
    <select id={ids.role} value={p.form.role} disabled={p.busy || p.roleLocked === true} data-testid="family-role" onChange={e => p.onForm?.({ ...p.form, role: e.target.value as FamilyRole, billing: false })}>
      {roles.map(r => <option key={r} value={r}>{t(`role_${r}`)}</option>)}</select></label>;
  if (!families.length) {
    const roles = startRoles(c);
    if (!roles.length) return <section className={styles.subsection} data-testid="family-tools"><p className={styles.meta} role="note">{t('studentNoFamily', { name: me })}</p></section>;
    return <section className={styles.subsection} data-testid="family-tools" aria-label={t('startTitle')}>
      <h3>{t('startTitle')}</h3>
      <p className={styles.meta}>{t('startLead', { name: me })}</p>
      <div className={styles.form}>{roleSelect(roles)}</div>
      {p.form.role === 'STUDENT' ? <p className={styles.meta}>{t('roleStudentNote')}</p> : null}
      <div className={styles.row}><button type="button" className={styles.primary} data-testid="family-start" disabled={p.busy} onClick={p.onStart}>{p.busy ? t('saving') : t('start')}</button></div>
      {notice}
    </section>;
  }
  const inFamily = membersOf(c, p.form.familyId);
  const picked = p.search.state === 'READY' ? p.search.items.find(x => x.personId.toLowerCase() === p.form.personId) ?? null : null;
  return <section className={styles.subsection} data-testid="family-tools" aria-label={t('addTitle')}>
    <h3>{t('addTitle')}</h3>
    <div className={styles.form}>
      {families.length > 1 ? <label htmlFor={ids.family}>{t('family')}<select id={ids.family} value={p.form.familyId} disabled={p.busy} data-testid="family-pick"
        onChange={e => p.onForm?.({ ...p.form, familyId: e.target.value, personId: null })}>{families.map(f => <option key={f.familyId} value={f.familyId}>{f.name}</option>)}</select></label> : null}
      {picked ? <div className={styles.choice} data-testid="family-picked"><strong>{nameOf(picked)}</strong>
        <button type="button" className={styles.secondary} disabled={p.busy} onClick={() => p.onForm?.({ ...p.form, personId: null })}>{t('change')}</button></div>
        : <label htmlFor={ids.find}>{t('find')}<input id={ids.find} value={p.query} maxLength={120} autoComplete="off" placeholder={t('findPlaceholder')} disabled={p.busy}
          data-testid="family-find" onChange={e => p.onQuery?.(e.currentTarget.value)}/></label>}
      {!picked && p.search.state === 'LOADING' ? <p className={styles.meta} role="status">{t('searching')}</p> : null}
      {!picked && p.search.state === 'FAILED' ? <p className={styles.meta} role="alert">{t('searchFailed')}</p> : null}
      {!picked && p.search.state === 'READY' ? p.search.items.length ? <ul className={styles.plain} data-testid="family-matches">{p.search.items.map(x => {
        const already = inFamily.has(x.personId.toLowerCase());
        return <li key={x.personId}><button type="button" className={styles.linkButton} disabled={already || p.busy} data-person={x.personId}
          onClick={() => p.onForm?.({ ...p.form, personId: x.personId.toLowerCase() })}>{nameOf(x)}</button>
          {already ? <span className={styles.meta}> · {t('alreadyIn')}</span> : x.email || x.phoneE164 ? <span className={styles.meta}> · {x.email ?? x.phoneE164}</span> : null}</li>;
      })}</ul> : <p className={styles.meta}>{t('noMatch')}</p> : null}
      {roleSelect(FAMILY_ROLES)}
      {p.form.role === 'STUDENT' ? <p className={styles.meta}>{t('roleStudentNote')}</p> : null}
      {p.form.role === 'GUARDIAN' ? <label className={styles.check}><input type="checkbox" checked={p.form.billing} disabled={p.busy} data-testid="family-billing"
        onChange={e => p.onForm?.({ ...p.form, billing: e.currentTarget.checked })}/> {t('billing')}</label> : null}
    </div>
    <div className={styles.row}>
      <button type="button" className={styles.primary} data-testid="family-add" disabled={p.busy || !picked} onClick={p.onAdd}>
        {p.busy ? t('saving') : t('add', { name: picked ? picked.givenName : '…' })}</button>
      {p.onNewPerson ? <button type="button" className={styles.secondary} data-testid="family-new-person" disabled={p.busy} onClick={p.onNewPerson}>{t('newPerson')}</button> : null}
    </div>
    {p.onNewPerson ? <p className={styles.meta}>{t('newPersonNote', { name: me })}</p> : null}
    {notice}
  </section>;
}

const errorKey = (error: unknown): FamilyKey => `e_${error instanceof CardFamilyError ? error.kind : 'UNKNOWN'}`;
const SEARCH_WAIT_MS = 300;

/** The tools with their reads and commands. `onChanged` reads the card again after a save. */
export function CardFamilyTools({ language, scope, card, onChanged, onNewPerson, api = cardFamilyApi, search = peopleApi.search, newKey = () => globalThis.crypto.randomUUID() }: {
  language: string; scope: CardFamilyScope; card: SchoolContactCard; onChanged: () => void; onNewPerson?: (() => void) | undefined;
  api?: CardFamilyApi; search?: typeof peopleApi.search; newKey?: () => string;
}): React.ReactElement | null {
  const [form, setForm] = useState<FamilyToolsForm>(() => firstForm(card));
  const [query, setQuery] = useState('');
  const [found, setFound] = useState<FamilySearch>({ state: 'IDLE' });
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<FamilyToolsViewProps['notice']>(null);
  // An unknown outcome keeps its key(s), so Try again resends the same command and nothing is made twice.
  const held = useRef<{ kind: 'add'; key: string; form: FamilyToolsForm } | { kind: 'start'; keys: StartFamilyKeys; role: FamilyRole; locked: boolean } | null>(null);
  const [roleLocked, setRoleLocked] = useState(false);
  const alive = useRef(true), timer = useRef<ReturnType<typeof setTimeout> | null>(null), lookup = useRef<AbortController | null>(null);
  useEffect(() => { alive.current = true; const off = onShellPrivacyEvent(() => { held.current = null; setRoleLocked(false); });
    return () => { alive.current = false; off(); lookup.current?.abort(); if (timer.current) clearTimeout(timer.current); }; }, []);
  const familyIds = ownFamilies(card).map(f => f.familyId).join(',');
  // A card read again (after a save) may add a family: keep the pick valid.
  useEffect(() => { setForm(f => ownFamilies(card).some(x => x.familyId === f.familyId) ? f : { ...firstForm(card), role: f.role }); }, [familyIds]); // eslint-disable-line react-hooks/exhaustive-deps

  const onQuery = useCallback((value: string) => {
    setQuery(value); setNotice(null);
    if (timer.current) clearTimeout(timer.current);
    lookup.current?.abort();
    if (!value.trim()) { setFound({ state: 'IDLE' }); return; }
    timer.current = setTimeout(() => {
      const controller = new AbortController(); lookup.current = controller; setFound({ state: 'LOADING' });
      search(scope, value, controller.signal).then(items => {
        if (alive.current && !controller.signal.aborted) setFound({ state: 'READY', items: items.filter(x => x.personId.toLowerCase() !== card.person.personId.toLowerCase()).slice(0, 12) });
      }, () => { if (alive.current && !controller.signal.aborted) setFound({ state: 'FAILED' }); });
    }, SEARCH_WAIT_MS);
  }, [search, scope, card.person.personId]);

  const finish = useCallback((ok: FamilyKey, name?: string) => {
    held.current = null;
    if (!alive.current) return;
    setNotice({ tone: 'ok', text: familyText(language, ok, { name: name ?? '' }) }); setQuery(''); setFound({ state: 'IDLE' });
    setForm(f => ({ ...f, personId: null, billing: false }));
    onChanged();
  }, [language, onChanged]);
  const fail = useCallback((error: unknown) => {
    const key = errorKey(error);
    if (key !== 'e_UNKNOWN') held.current = null;
    if (alive.current) setNotice({ tone: 'blocked', text: familyText(language, key) });
  }, [language]);

  const onAdd = useCallback(async () => {
    if (busy || !form.personId || !form.familyId) return;
    const name = found.state === 'READY' ? found.items.find(x => x.personId.toLowerCase() === form.personId)?.givenName : undefined;
    const h = held.current?.kind === 'add' && held.current.form.personId === form.personId && held.current.form.familyId === form.familyId
      && held.current.form.role === form.role && held.current.form.billing === form.billing ? held.current : { kind: 'add' as const, key: newKey(), form };
    held.current = h; setBusy(true); setNotice(null);
    try { await api.addMember(scope, h.form.familyId, h.form.personId!, h.form.role, h.form.billing, h.key); finish('added', name); }
    catch (error) { fail(error); } finally { if (alive.current) setBusy(false); }
  }, [busy, form, found, newKey, api, scope, finish, fail]);

  const onStart = useCallback(async () => {
    if (busy) return;
    // After an unknown outcome the same keys and role are sent again (the role select is locked); after a refusal once the
    // family was made, its family key is sent again with a new member key. Either way a second family is never made.
    let h = held.current?.kind === 'start' ? held.current : null;
    if (h && !h.locked) h = { ...h, role: form.role };
    if (!h) { try { h = { kind: 'start', keys: startFamilyKeys(newKey), role: form.role, locked: false }; } catch { fail(new CardFamilyError('REJECTED')); return; } }
    held.current = h; setBusy(true); setNotice(null);
    try { await api.startFamily(scope, card.person.personId, newFamilyName(card.person, false), h.role, h.keys); setRoleLocked(false); finish('started'); }
    catch (error) {
      const next = keysAfterStartFailure(error, h.keys, newKey), unknown = !(error instanceof CardFamilyError) || error.kind === 'UNKNOWN';
      held.current = next ? { kind: 'start', keys: next, role: h.role, locked: unknown } : null;
      if (alive.current) { setRoleLocked(next !== null && unknown); setNotice({ tone: 'blocked', text: familyText(language, errorKey(error)) }); }
    } finally { if (alive.current) setBusy(false); }
  }, [busy, form.role, newKey, api, scope, card.person, finish, fail, language]);

  return <FamilyToolsView language={language} card={card} form={form} query={query} search={found} busy={busy} notice={notice} roleLocked={roleLocked}
    onForm={next => { setForm(next); setNotice(null); }} onQuery={onQuery}
    onAdd={() => { void onAdd(); }} onStart={() => { void onStart(); }} onNewPerson={onNewPerson}/>;
}
