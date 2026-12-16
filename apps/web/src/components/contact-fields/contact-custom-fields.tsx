'use client';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { schoolContactFieldValueOk, type SchoolContactField, type SchoolContactFieldList, type SchoolContactFieldValues } from '@hon/contracts';
import { ContactFieldError, contactFieldsApi, keepContactFieldForRetry, type ContactFieldErrorKind, type ContactFieldsApi } from './http';
import { contactFieldsText, type ContactFieldsKey } from './copy';
import type { PeopleScope } from '../people/http';
import styles from '../membership-changes/membership-changes.module.css';

type T = (key: ContactFieldsKey, vars?: Readonly<Record<string, string | number>>) => string;
export type CardFieldsRead = { state: 'LOADING' | 'UNAVAILABLE' } | { state: 'READY'; fields: SchoolContactFieldList; values: SchoolContactFieldValues };
export type CardFieldsOutcome = null | Readonly<{ kind: 'SENDING' | 'DONE' | ContactFieldErrorKind; label?: string }>;
type Pending = Readonly<{ key: string; version: number; values: Record<string, string | null> }>;

/** Active fields in card order, each with the contact's value ('' when not set). */
export function cardRows(read: Extract<CardFieldsRead, { state: 'READY' }>): Array<{ field: SchoolContactField; value: string }> {
  const byKey = new Map(read.values.values.map((v) => [v.key, v.value]));
  return read.fields.fields.filter((f) => !f.archived).sort((a, b) => a.position - b.position).map((field) => ({ field, value: byKey.get(field.key) ?? '' }));
}
/** Only what changed: a cleared box sends null. Throws with the first field whose value does not fit. */
export function changedValues(rows: ReturnType<typeof cardRows>, draft: Readonly<Record<string, string>>): Record<string, string | null> {
  const out: Record<string, string | null> = {};
  for (const { field, value } of rows) {
    const next = (draft[field.key] ?? value).trim();
    if (next === value) continue;
    if (next !== '' && !schoolContactFieldValueOk(field, next)) throw new ContactFieldError('VALUE', field.key);
    out[field.key] = next === '' ? null : next;
  }
  return out;
}
const shown = (t: T, field: SchoolContactField, value: string) => (value === '' ? t('notSet') : field.kind === 'YES_NO' ? t(value === 'YES' ? 'yes' : 'no') : value);

function Input({ field, value, onChange, disabled }: { field: SchoolContactField; value: string; onChange: (v: string) => void; disabled: boolean }) {
  const common = { name: field.key, disabled, value, onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => onChange(e.target.value) };
  if (field.kind === 'CHOICE') return <select {...common}><option value="">—</option>{field.choices.map((c) => <option key={c} value={c}>{c}</option>)}</select>;
  if (field.kind === 'YES_NO') return <select {...common}><option value="">—</option><option value="YES">YES</option><option value="NO">NO</option></select>;
  if (field.kind === 'DATE') return <input type="date" {...common}/>;
  if (field.kind === 'NUMBER') return <input type="text" inputMode="decimal" maxLength={18} {...common}/>;
  return <input type="text" maxLength={200} {...common}/>;
}

export type ContactCustomFieldsViewProps = Readonly<{
  language: string; read: CardFieldsRead; editing: boolean; outcome: CardFieldsOutcome; locked: boolean; canRetry: boolean; settingsHref: string | null;
  onEdit?: (editing: boolean) => void; onSave?: (draft: Record<string, string>) => void; onTryAgain?: () => void;
}>;

export function ContactCustomFieldsView(p: ContactCustomFieldsViewProps): React.ReactElement {
  const t: T = (key, vars) => contactFieldsText(p.language, key, vars);
  const [draft, setDraft] = useState<Record<string, string>>({});
  const read = p.read, o = p.outcome;
  const rows = read.state === 'READY' ? cardRows(read) : [];
  const canEdit = read.state === 'READY' && read.fields.canEdit;
  return <section className={styles.card} aria-labelledby="contact-custom-fields-title" data-testid="contact-custom-fields">
    <div className={styles.cardHead}><h3 id="contact-custom-fields-title">{t('cardTitle')}</h3>
      {canEdit && rows.length && !p.editing ? <button type="button" className={styles.secondary} disabled={p.locked} onClick={() => { setDraft({}); p.onEdit?.(true); }}>{t('cardEdit')}</button> : null}
    </div>
    {o ? <div className={styles.notice} role={o.kind === 'SENDING' ? 'status' : 'alert'} data-testid="custom-fields-outcome">
      <p>{o.kind === 'VALUE' && o.label ? t('valueBad', { label: o.label }) : t(`o${o.kind}`)}</p>
      {p.canRetry ? <button type="button" className={styles.primary} onClick={p.onTryAgain}>{t('tryAgain')}</button> : null}
    </div> : null}
    {read.state === 'LOADING' ? <p className={styles.meta} role="status">{t('cardLoading')}</p>
      : read.state !== 'READY' ? <p className={styles.meta} role="alert">{t('cardUnavailable')}</p>
      : !rows.length ? <p className={styles.meta}>{t('cardNoFields')}{canEdit && p.settingsHref ? <> <a href={p.settingsHref}>{t('cardSetUp')}</a></> : null}</p>
      : p.editing ? <form className={styles.form} onSubmit={(e) => { e.preventDefault(); p.onSave?.(draft); }}><fieldset disabled={p.locked} className={styles.form}>
          {rows.map(({ field, value }) => <label key={field.fieldId} className={styles.field}>{field.label}
            <Input field={field} value={draft[field.key] ?? value} disabled={p.locked} onChange={(v) => setDraft((d) => ({ ...d, [field.key]: v }))}/></label>)}
          <div className={styles.actions}>
            <button type="submit" className={styles.primary}>{t('save')}</button>
            <button type="button" className={styles.secondary} onClick={() => p.onEdit?.(false)}>{t('cancelForm')}</button>
          </div>
        </fieldset></form>
      : <dl className={styles.list}>{rows.map(({ field, value }) => <div key={field.fieldId} className={styles.row} data-testid="custom-field-value">
          <dt>{field.label}</dt><dd>{shown(t, field, value)}</dd></div>)}</dl>}
  </section>;
}

/**
 * Contact card › More details (0793): the school's contact fields and this contact's values. Reads both on open; Save sends
 * only the changed values at the contact version it read, with a kept key so an unknown outcome can be sent again. Every
 * answer is followed by a fresh read. `onSaved` lets the card read itself again (its version went up).
 */
export function ContactCustomFields({ scope, personId, language, settingsHref = '/staff/settings/contact-fields', api = contactFieldsApi, onSaved }: {
  scope: PeopleScope | null; personId: string; language: string; settingsHref?: string | null; api?: ContactFieldsApi; onSaved?: () => void;
}): React.ReactElement {
  const [read, setRead] = useState<CardFieldsRead>({ state: 'LOADING' });
  const [editing, setEditing] = useState(false);
  const [outcome, setOutcome] = useState<CardFieldsOutcome>(null);
  const [locked, setLocked] = useState(false);
  const [kept, setKept] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const gen = useRef(0), mounted = useRef(false), pending = useRef<Pending | null>(null), sending = useRef(false);
  const orgId = scope?.organizationId ?? null, schoolId = scope?.schoolId ?? null;
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; gen.current++; pending.current = null; }; }, []);
  // Another contact or school starts clean.
  useEffect(() => { pending.current = null; setKept(false); setEditing(false); setOutcome(null); }, [orgId, schoolId, personId]);

  useEffect(() => {
    const current = ++gen.current;
    setRead({ state: 'LOADING' });
    if (!orgId || !schoolId) return;
    const s = { organizationId: orgId, schoolId };
    const abort = new AbortController(), signal = AbortSignal.any([abort.signal, AbortSignal.timeout(15000)]);
    Promise.all([api.list(s, signal), api.values(s, personId, signal)]).then(
      ([fields, values]) => { if (mounted.current && current === gen.current) setRead({ state: 'READY', fields, values }); },
      () => { if (mounted.current && current === gen.current && !abort.signal.aborted) setRead({ state: 'UNAVAILABLE' }); });
    return () => { abort.abort(); };
  }, [api, orgId, schoolId, personId, refresh]);

  const send = useCallback(async () => {
    const p = pending.current;
    if (!p || sending.current || !orgId || !schoolId) return;
    sending.current = true; setLocked(true); setOutcome({ kind: 'SENDING' });
    let next: CardFieldsOutcome, keep = false;
    try {
      await api.setValues({ organizationId: orgId, schoolId }, personId, p.version, p.values, p.key, AbortSignal.timeout(30000),
        () => mounted.current && pending.current?.key === p.key);
      next = { kind: 'DONE' };
    } catch (error) {
      keep = keepContactFieldForRetry(error);
      next = { kind: error instanceof ContactFieldError ? error.kind : 'UNKNOWN' };
    } finally { sending.current = false; }
    if (pending.current?.key === p.key) pending.current = keep ? p : null;
    if (!mounted.current) return;
    setLocked(false); setKept(!!pending.current); setOutcome(next);
    if (next?.kind === 'DONE') { setEditing(false); onSaved?.(); }
    if (next?.kind !== 'UNKNOWN') setRefresh((n) => n + 1);
  }, [api, orgId, schoolId, personId, onSaved]);

  const onSave = useCallback((draft: Record<string, string>) => {
    if (read.state !== 'READY' || pending.current || sending.current) return;
    const rows = cardRows(read);
    let values: Record<string, string | null>;
    try { values = changedValues(rows, draft); } catch (error) {
      const key = error instanceof ContactFieldError ? error.fieldKey : null;
      const label = rows.find((r) => r.field.key === key)?.field.label;
      setOutcome(label ? { kind: 'VALUE', label } : { kind: 'VALUE' }); return;
    }
    if (!Object.keys(values).length) { setEditing(false); setOutcome(null); return; }
    pending.current = { key: `contact-field-values-${globalThis.crypto.randomUUID()}`, version: read.values.version, values };
    void send();
  }, [read, send]);
  const onEdit = useCallback((next: boolean) => { if (!sending.current) { setEditing(next); setOutcome(null); if (!next) { pending.current = null; setKept(false); } } }, []);
  const onTryAgain = useCallback(() => { void send(); }, [send]);

  return <ContactCustomFieldsView language={language} read={read} editing={editing} outcome={outcome} locked={locked} canRetry={kept}
    settingsHref={settingsHref} onEdit={onEdit} onSave={onSave} onTryAgain={onTryAgain}/>;
}
