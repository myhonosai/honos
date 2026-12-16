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
 * can add an existing contact to it in a role (and as billing contact), change a member's role or billing contact, or take a
 * member out (after a confirm; the contact stays); a contact in no family, a student too, can start one. New family member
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
  /** The member whose Remove asks for a confirm. */
  confirmRemove?: string | null | undefined;
  onRole?: ((personId: string, role: FamilyRole) => void) | undefined; onBilling?: ((personId: string, on: boolean) => void) | undefined;
  onRemove?: ((personId: string) => void) | undefined; onConfirmRemove?: ((personId: string | null) => void) | undefined;
}>;

const nameOf = (p: Readonly<{ givenName: string; familyName: string }>) => `${p.givenName} ${p.familyName}`;
/** The families this contact is in (the card's family read already lists only those). */
export const ownFamilies = (card: SchoolContactCard) => card.family.allowed ? card.family.families : [];
/** Roles offered when starting a family: a student stays a student (the new family becomes their family). */
export const startRoles = (card: SchoolContactCard): readonly FamilyRole[] => card.overview.segment === 'STUDENT' ? ['STUDENT'] : FAMILY_ROLES;
/** A student stays a student in a family (the server refuses moving them); every other role can be changed. */
export const roleLocked = (role: string): boolean => role === 'STUDENT';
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
    return <section className={styles.subsection} data-testid="family-tools" aria-label={t('startTitle')}>
      <h3>{t('startTitle')}</h3>
      <p className={styles.meta}>{t(c.overview.segment === 'STUDENT' ? 'studentNoFamily' : 'startLead', { name: me })}</p>
      {roles.length > 1 ? <div className={styles.form}>{roleSelect(roles)}</div> : null}
      {p.form.role === 'STUDENT' && roles.length > 1 ? <p className={styles.meta}>{t('roleStudentNote')}</p> : null}
      <div className={styles.row}><button type="button" className={styles.primary} data-testid="family-start" disabled={p.busy} onClick={p.onStart}>{p.busy ? t('saving') : t('start')}</button></div>
      {notice}
    </section>;
  }
  const inFamily = membersOf(c, p.form.familyId);
  const picked = p.search.state === 'READY' ? p.search.items.find(x => x.personId.toLowerCase() === p.form.personId) ?? null : null;
  const chosen = families.find(f => f.familyId === p.form.familyId) ?? families[0]!;
  const edit = <div data-testid="family-edit" aria-label={t('editTitle', { family: chosen.name })}>
    <h3>{t('editTitle', { family: chosen.name })}</h3>
    <ul className={styles.plain}>{chosen.members.map(m => {
      const who = nameOf(m), pid = m.personId.toLowerCase();
      if (p.confirmRemove === pid) return <li key={pid} data-testid="family-remove-confirm" data-person={pid}>
        <p className={styles.meta} role="alert">{t('removeAsk', { name: who, family: chosen.name })}</p>
        <div className={styles.row}><button type="button" className={styles.primary} disabled={p.busy} data-testid="family-remove-yes" onClick={() => p.onRemove?.(pid)}>{p.busy ? t('saving') : t('removeYes')}</button>
          <button type="button" className={styles.secondary} disabled={p.busy} onClick={() => p.onConfirmRemove?.(null)}>{t('keep')}</button></div></li>;
      return <li key={pid} data-testid="family-member" data-person={pid}><strong>{who}</strong>
        {roleLocked(m.role) ? <span className={styles.meta}> · {t('role_STUDENT')}</span>
          : <select aria-label={t('roleOf', { name: who })} value={m.role} disabled={p.busy} data-testid="family-member-role" onChange={e => p.onRole?.(pid, e.target.value as FamilyRole)}>
            {FAMILY_ROLES.map(r => <option key={r} value={r}>{t(`role_${r}`)}</option>)}</select>}
        {m.role === 'GUARDIAN' ? <label className={styles.check}><input type="checkbox" checked={m.billingContact} disabled={p.busy} data-testid="family-member-billing"
          onChange={e => p.onBilling?.(pid, e.currentTarget.checked)}/> {t('billingShort')}</label> : null}
        <button type="button" className={styles.linkButton} disabled={p.busy} data-testid="family-member-remove" onClick={() => p.onConfirmRemove?.(pid)}>{t('remove')}</button></li>;
    })}</ul>
  </div>;
  return <section className={styles.subsection} data-testid="family-tools" aria-label={t('addTitle')}>
    {edit}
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

const errorKey = (error: unknown): FamilyKey =>
  error instanceof CardFamilyError && error.kind === 'REJECTED' && error.refusal ? `r_${error.refusal}` : `e_${error instanceof CardFamilyError ? error.kind : 'UNKNOWN'}`;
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
  const [confirmRemove, setConfirmRemove] = useState<string | null>(null);
  // Member edits: an unknown outcome keeps its key for the same change, so pressing again never applies a second change.
  const heldEdit = useRef<{ print: string; key: string } | null>(null);
  const alive = useRef(true), timer = useRef<ReturnType<typeof setTimeout> | null>(null), lookup = useRef<AbortController | null>(null);
  useEffect(() => { alive.current = true; const off = onShellPrivacyEvent(() => { held.current = null; heldEdit.current = null; setRoleLocked(false); setConfirmRemove(null); });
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

  const memberName = useCallback((personId: string) => {
    const m = ownFamilies(card).flatMap(f => f.members).find(x => x.personId.toLowerCase() === personId);
    return m ? m.givenName : '';
  }, [card]);
  const onEdit = useCallback(async (print: string, ok: FamilyKey, personId: string, step: (key: string) => Promise<void>) => {
    if (busy) return;
    const h = heldEdit.current?.print === print ? heldEdit.current : { print, key: newKey() };
    heldEdit.current = h; setBusy(true); setNotice(null);
    try { await step(h.key); heldEdit.current = null; setConfirmRemove(null); finish(ok, memberName(personId)); }
    catch (error) { if (errorKey(error) !== 'e_UNKNOWN') heldEdit.current = null; fail(error); }
    finally { if (alive.current) setBusy(false); }
  }, [busy, newKey, finish, fail, memberName]);
  const family = form.familyId || ownFamilies(card)[0]?.familyId || '';

  return <FamilyToolsView language={language} card={card} form={form} query={query} search={found} busy={busy} notice={notice} roleLocked={roleLocked}
    onForm={next => { setForm(next); setNotice(null); setConfirmRemove(null); }} onQuery={onQuery}
    onAdd={() => { void onAdd(); }} onStart={() => { void onStart(); }} onNewPerson={onNewPerson}
    confirmRemove={confirmRemove} onConfirmRemove={personId => { setConfirmRemove(personId); setNotice(null); }}
    onRole={(personId, role) => { void onEdit(`role:${family}:${personId}:${role}`, 'roleSaved', personId, key => api.setRole(scope, family, personId, role, key)); }}
    onBilling={(personId, on) => { void onEdit(`billing:${family}:${personId}:${on}`, 'billingSaved', personId, key => api.setBilling(scope, family, personId, on, key)); }}
    onRemove={personId => { void onEdit(`remove:${family}:${personId}`, 'removed', personId, key => api.removeMember(scope, family, personId, key)); }}/>;
}
