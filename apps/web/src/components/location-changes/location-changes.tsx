'use client';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import type { SaasLocationChange, SaasLocationChangeInput, SaasLocationChangesView } from '@hon/contracts';
import { useLocale } from '../localization/provider';
import { fill, locationChangesCopy, type LocationChangesCopy } from './copy';
import { LocationChangeError, locationChangesApi, slugFrom, type LocationChangesApi } from './http';
import styles from './location-changes.module.css';

/**
 * 0812 (owner, 2026-12-19): "Owner adds it, sees new total" and "add button on school and organization crm to add location".
 * The same section sits in School CRM (Settings > Location) and in Organization CRM (Locations). It shows the plan's total,
 * the new total for one more or one fewer location, and sends that total so the server refuses if it changed meanwhile.
 * A retry after an unknown answer reuses the same key, so a location is never added (or charged) twice. A change left waiting
 * (lost key, other device, another owner) is finished with "Check again", which resumes it by its id on the server.
 */
type Read = { state: 'LOADING' } | { state: 'READY'; view: SaasLocationChangesView } | { state: 'DENIED' } | { state: 'UNAVAILABLE' };
type Draft = { kind: 'ADD'; name: string; slug: string; slugEdited: boolean; timezone: string } | { kind: 'CLOSE'; schoolId: string; name: string };

const money = (minor: number, language: string) =>
  new Intl.NumberFormat(language === 'ko' ? 'ko-KR' : language === 'es' ? 'es-US' : 'en-US', { style: 'currency', currency: 'USD' }).format(minor / 100);
const browserZone = () => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'America/Los_Angeles'; } catch { return 'America/Los_Angeles'; } };

export function LocationChangesView(p: {
  c: LocationChangesCopy; language: string; read: Read; draft: Draft | null; busy: boolean; message: { text: string; error: boolean } | null;
  onRetry(): void; onStartAdd(): void; onStartClose(schoolId: string, name: string): void; onEdit(field: 'name' | 'slug' | 'timezone', value: string): void;
  onCancel(): void; onConfirm(): void; onResume(changeId: string): void;
}): React.ReactElement {
  const { c, read, draft } = p;
  if (read.state !== 'READY') return <section className={styles.section} data-testid="location-changes" data-state={read.state}>
    <h2>{c.title}</h2>
    <p className={styles.notice} role={read.state === 'LOADING' ? 'status' : 'alert'}>{read.state === 'LOADING' ? c.loading : read.state === 'DENIED' ? c.forbidden : c.unavailable}</p>
    {read.state === 'UNAVAILABLE' ? <div><button type="button" className={styles.secondary} onClick={p.onRetry}>{c.retry}</button></div> : null}
  </section>;
  const v = read.view, b = v.billing, per = (minor: number) => fill(b?.billingInterval === 'ANNUAL' ? c.perYear : c.perMonth, { amount: money(minor, p.language) });
  const pending = v.changes.some((x) => x.status === 'PENDING_PROVIDER');
  const closing = draft?.kind === 'CLOSE' ? v.locations.find((l) => l.schoolId === draft.schoolId) ?? null : null;
  const ready = !!draft && (draft.kind === 'CLOSE' || (draft.name.trim().length > 0 && /^[a-z0-9]+(-[a-z0-9]+)*$/.test(draft.slug) && draft.timezone.length > 0));
  return <section className={styles.section} data-testid="location-changes" data-state="READY">
    <h2>{c.title}</h2>
    <p className={styles.meta}>{c.intro}</p>
    {b ? <p className={styles.total} data-testid="location-changes-total">{fill(c.currentTotal, { total: per(b.recurringTotalMinor) })}</p> : null}
    {p.message ? <p className={styles.notice} role={p.message.error ? 'alert' : 'status'} data-testid="location-changes-message">{p.message.text}</p> : null}
    {pending ? <p className={styles.notice} role="status">{c.waiting}</p> : null}
    {v.countMismatch ? <p className={styles.notice} role="alert" data-testid="location-count-mismatch">{c.countMismatch}</p> : null}
    <ul className={styles.list}>{v.locations.map((l) => <li key={l.schoolId} className={styles.row}><strong>{l.name}</strong>
      {l.closable ? <button type="button" className={styles.secondary} disabled={!v.canChange || p.busy || !!draft} data-testid="location-close" onClick={() => p.onStartClose(l.schoolId, l.name)}>{c.close}</button>
        : <small className={styles.meta}>{c.notClosable}</small>}</li>)}</ul>
    {!draft ? <div className={styles.actions}><button type="button" className={styles.primary} disabled={!v.canChange || p.busy || v.locations.length >= 20} data-testid="location-add" onClick={p.onStartAdd}>{c.add}</button></div> : null}
    {draft?.kind === 'ADD' ? <div className={styles.form} data-testid="location-add-form">
      <label>{c.name}<input value={draft.name} maxLength={120} onChange={(e) => p.onEdit('name', e.target.value)} data-testid="location-add-name"/></label>
      <label>{c.slug}<input value={draft.slug} maxLength={80} onChange={(e) => p.onEdit('slug', e.target.value)} data-testid="location-add-slug"/><small className={styles.meta}>{c.slugHelp}</small></label>
      <label>{c.timezone}<input value={draft.timezone} maxLength={64} onChange={(e) => p.onEdit('timezone', e.target.value)} data-testid="location-add-timezone"/></label>
      {b && b.totalAfterAddMinor !== null && b.extraLocationPriceMinor !== null ? <>
        <p className={styles.total} data-testid="location-add-total">{fill(c.addTotal, { total: per(b.totalAfterAddMinor), extra: per(b.extraLocationPriceMinor) })}</p>
        <p className={styles.meta}>{c.addProrated}</p></> : <p className={styles.meta}>{c.addFree}</p>}
      <div className={styles.actions}><button type="button" className={styles.primary} disabled={!ready || p.busy} onClick={p.onConfirm} data-testid="location-add-confirm">{p.busy ? c.busy : c.confirmAdd}</button>
        <button type="button" className={styles.secondary} disabled={p.busy} onClick={p.onCancel}>{c.cancel}</button></div>
    </div> : null}
    {draft?.kind === 'CLOSE' ? <div className={styles.form} data-testid="location-close-form">
      {closing && closing.openAutopayCount > 0 ? <p className={styles.notice} role="alert" data-testid="location-close-autopay">{fill(c.closeAutopay, { name: draft.name, count: String(closing.openAutopayCount) })}</p> : null}
      {closing && closing.activeMembershipCount > 0 ? <p className={styles.notice} data-testid="location-close-members">{fill(c.closeMembers, { name: draft.name, count: String(closing.activeMembershipCount) })}</p> : null}
      {b && b.totalAfterCloseMinor !== null ? <><p className={styles.total} data-testid="location-close-total">{fill(c.closeTotal, { total: per(b.totalAfterCloseMinor) })}</p>
        <p className={styles.meta}>{c.closeNoRefund}</p></> : <p className={styles.meta}>{c.closeFree}</p>}
      <div className={styles.actions}><button type="button" className={styles.primary} disabled={p.busy || (closing?.openAutopayCount ?? 0) > 0} onClick={p.onConfirm} data-testid="location-close-confirm">{p.busy ? c.busy : fill(c.confirmClose, { name: draft.name })}</button>
        <button type="button" className={styles.secondary} disabled={p.busy} onClick={p.onCancel}>{c.cancel}</button></div>
    </div> : null}
    {v.changes.length ? <><h3>{c.history}</h3><ul className={styles.list}>{v.changes.map((x) => <li key={x.changeId} className={styles.row}>
      <span>{fill(x.kind === 'ADD' ? c.kindAdd : c.kindClose, { name: x.schoolName ?? '' })}</span>
      <small className={styles.meta}>{x.status === 'APPLIED' ? c.statusApplied : x.status === 'PENDING_PROVIDER' ? c.statusPending : c.statusFailed}</small>
      {x.status === 'PENDING_PROVIDER' ? <button type="button" className={styles.secondary} disabled={p.busy} data-testid="location-check-again" onClick={() => p.onResume(x.changeId)}>{p.busy ? c.busy : c.checkAgain}</button> : null}</li>)}</ul></> : null}
  </section>;
}

function resultText(c: LocationChangesCopy, change: SaasLocationChange): { text: string; error: boolean } {
  if (change.status === 'APPLIED') return { text: fill(change.kind === 'ADD' ? c.added : c.closed, { name: change.schoolName ?? '' }), error: false };
  if (change.status === 'PENDING_PROVIDER') return { text: c.addedPending, error: false };
  return { text: c.failed[change.failureReason ?? 'PROVIDER_REJECTED'], error: true };
}

export function LocationChanges({ schoolId, api = locationChangesApi, onChanged }: { schoolId: string | null; api?: LocationChangesApi; onChanged?: () => void }): React.ReactElement | null {
  const { preferences } = useLocale();
  const c = locationChangesCopy(preferences.language);
  const [read, setRead] = useState<Read>({ state: 'LOADING' });
  const [refresh, setRefresh] = useState(0);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ text: string; error: boolean } | null>(null);
  // One key per confirmed change: kept after an unknown answer so the retry is the same request.
  const pendingKey = useRef<{ key: string; body: string } | null>(null);
  const mounted = useRef(false);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useEffect(() => {
    if (!schoolId) return;
    let live = true; setRead({ state: 'LOADING' });
    api.read(schoolId).then((view) => { if (live) setRead({ state: 'READY', view }); },
      (e) => { if (live) setRead({ state: e instanceof LocationChangeError && e.code === 'FORBIDDEN' ? 'DENIED' : 'UNAVAILABLE' }); });
    return () => { live = false; };
  }, [api, schoolId, refresh]);
  const onConfirm = useCallback(() => {
    if (!schoolId || !draft || busy || read.state !== 'READY') return;
    const b = read.view.billing;
    const input: SaasLocationChangeInput = draft.kind === 'ADD'
      ? { kind: 'ADD', schoolName: draft.name.trim(), schoolSlug: draft.slug, timezone: draft.timezone, expectedRecurringTotalMinor: b ? b.totalAfterAddMinor : null }
      : { kind: 'CLOSE', schoolId: draft.schoolId, expectedRecurringTotalMinor: b ? b.totalAfterCloseMinor : null };
    const body = JSON.stringify(input);
    if (pendingKey.current?.body !== body) pendingKey.current = { key: crypto.randomUUID(), body };
    setBusy(true); setMessage(null);
    api.change(schoolId, input, pendingKey.current.key).then((r) => {
      if (!mounted.current) return;
      pendingKey.current = null; setBusy(false); setDraft(null); setMessage(resultText(c, r.change)); setRefresh((n) => n + 1);
      if (r.change.status === 'APPLIED') onChanged?.();
    }, (e) => {
      if (!mounted.current) return;
      const code = e instanceof LocationChangeError ? e.code : 'UNKNOWN', uncertain = e instanceof LocationChangeError ? e.uncertain : true;
      if (!uncertain && code !== 'SAAS_SCHEDULE_PROVIDER_UNAVAILABLE') pendingKey.current = null;
      setBusy(false);
      setMessage({ text: c.errors[code] ?? (uncertain || code === 'SAAS_SCHEDULE_PROVIDER_UNAVAILABLE' ? c.errors.UNKNOWN! : c.errors.OTHER!), error: true });
      if (code === 'SAAS_LOCATION_PRICE_CONFIRMATION_REQUIRED' || code === 'SAAS_LOCATION_CHANGE_IN_PROGRESS') setRefresh((n) => n + 1);
    });
  }, [schoolId, draft, busy, read, api, c, onChanged]);
  const onResume = useCallback((changeId: string) => {
    if (!schoolId || busy) return;
    setBusy(true); setMessage(null);
    api.resume(schoolId, changeId).then((r) => {
      if (!mounted.current) return;
      pendingKey.current = null; setBusy(false); setDraft(null); setMessage(resultText(c, r.change)); setRefresh((n) => n + 1);
      if (r.change.status === 'APPLIED') onChanged?.();
    }, (e) => {
      if (!mounted.current) return;
      const code = e instanceof LocationChangeError ? e.code : 'UNKNOWN';
      setBusy(false); setMessage({ text: c.errors[code] ?? c.errors.UNKNOWN!, error: true }); setRefresh((n) => n + 1);
    });
  }, [schoolId, busy, api, c, onChanged]);
  if (!schoolId) return null;
  return <LocationChangesView c={c} language={preferences.language} read={read} draft={draft} busy={busy} message={message}
    onRetry={() => setRefresh((n) => n + 1)}
    onStartAdd={() => { setMessage(null); setDraft({ kind: 'ADD', name: '', slug: '', slugEdited: false, timezone: browserZone() }); }}
    onStartClose={(id, name) => { setMessage(null); setDraft({ kind: 'CLOSE', schoolId: id, name }); }}
    onEdit={(field, value) => setDraft((d) => {
      if (!d || d.kind !== 'ADD') return d;
      if (field === 'name') return { ...d, name: value, slug: d.slugEdited ? d.slug : slugFrom(value) };
      if (field === 'slug') return { ...d, slug: value.toLowerCase(), slugEdited: true };
      return { ...d, timezone: value };
    })}
    onCancel={() => { if (!busy) { setDraft(null); pendingKey.current = null; } }} onConfirm={onConfirm} onResume={onResume}/>;
}
