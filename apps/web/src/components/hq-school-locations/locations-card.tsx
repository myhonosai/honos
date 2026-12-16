'use client';
import React, { useCallback, useRef, useState } from 'react';
import { createLocationRequest, LocationError, locationApi, slugFromName, type LocationApi, type LocationForm, type LocationProblem, type LocationReceipt, type LocationRequest } from './http';
import { locationsText, type LocationsKey } from './copy';
import styles from '../hq-access/hq-access.module.css';

export type LocationsStep = { step: 'IDLE' } | { step: 'FORM' } | { step: 'SENDING' } | { step: 'DONE'; receipt: LocationReceipt };
const PROBLEM: Record<LocationProblem, LocationsKey> = { INVALID: 'invalid', SLUG_TAKEN: 'slugTaken', LIMIT: 'limit', FORBIDDEN: 'forbidden', GONE: 'gone',
  MISMATCH: 'mismatch', BUSY: 'busy', OWNER_ONLY: 'ownerOnly', UNKNOWN: 'unknown' };

export type LocationSummary = Readonly<{ schoolId: string; schoolDisplayName: string; schoolStatus: string }>;
export type LocationsCardViewProps = Readonly<{ language: string; organizationName: string; schools: readonly LocationSummary[]; currentSchoolId: string; alwaysList?: boolean | undefined; total?: number | undefined; step: LocationsStep; form: LocationForm; problem: LocationProblem | null;
  onStart: () => void; onForm: (patch: Partial<LocationForm>) => void; onSubmit: () => void; onCancel: () => void }>;

/** Presentation only. The outcome shown is the verified server receipt. */
export function LocationsCardView(p: LocationsCardViewProps): React.ReactElement {
  const t = (key: LocationsKey, vars?: Record<string, string>) => locationsText(p.language, key, vars);
  const { step, form } = p;
  return <article id="locations" className={styles.card} aria-labelledby="hq-sd-locations" data-hq-school-locations={step.step.toLowerCase()}>
    <div className={styles.cardHead}><h2 id="hq-sd-locations">{t('title')}</h2></div>
    <p className={styles.meta}>{t('intro', { org: p.organizationName })}</p>
    {(p.alwaysList ? p.schools.length > 0 : p.schools.length > 1) && <><p className={styles.meta}>{t('count', { n: String(Math.max(p.total ?? 0, p.schools.length)) })}</p>
      <ul className={styles.list} data-hq-locations-list="">{p.schools.map(s => <li key={s.schoolId}>
        {s.schoolId === p.currentSchoolId ? <strong>{s.schoolDisplayName} · {t('thisOne')}</strong> : <a href={`/hq/schools/${s.schoolId}`}>{s.schoolDisplayName}</a>}</li>)}</ul></>}
    {step.step === 'DONE' && <div className={styles.outcome} data-tone="ready" role="status">
      <p>{t(step.receipt.replayed ? 'replayed' : 'done', { name: step.receipt.schoolName, n: String(step.receipt.locationCount) })}</p>
      <p>{t('next')}</p>
      <div className={styles.actions}><a className={styles.primary} href={`/hq/schools/${step.receipt.schoolId}`}>{t('open')}</a>
        <a className={styles.secondary} href="/hq/school-owner-invitations">{t('invite')}</a></div>
    </div>}
    {(step.step === 'FORM' || step.step === 'SENDING') ? <form className={styles.form} onSubmit={e => { e.preventDefault(); p.onSubmit(); }}>
      <div className={styles.fields}>
        <label>{t('name')}<input name="schoolName" value={form.schoolName} maxLength={120} required disabled={step.step === 'SENDING'} onChange={e => p.onForm({ schoolName: e.target.value })}/></label>
        <label>{t('slug')}<input name="schoolSlug" value={form.schoolSlug} maxLength={80} required pattern="[a-z0-9]+(-[a-z0-9]+)*" aria-describedby="hq-loc-slug-help"
          disabled={step.step === 'SENDING'} onChange={e => p.onForm({ schoolSlug: e.target.value })}/><span id="hq-loc-slug-help" className={styles.meta}>{t('slugHelp')}</span>
          {form.schoolSlug && <span className={styles.meta} data-testid="hq-loc-slug-preview">{t('slugPreview', { slug: form.schoolSlug })}</span>}</label>
        <label>{t('timezone')}<input name="timezone" value={form.timezone} maxLength={64} required disabled={step.step === 'SENDING'} onChange={e => p.onForm({ timezone: e.target.value })}/></label>
      </div>
      {p.problem && <p className={styles.outcome} data-tone="blocked" role="alert">{t(PROBLEM[p.problem])}</p>}
      <div className={styles.actions}>
        <button type="submit" className={styles.primary} disabled={step.step === 'SENDING'}>{t(step.step === 'SENDING' ? 'adding' : 'add')}</button>
        <button type="button" className={styles.secondary} disabled={step.step === 'SENDING'} onClick={p.onCancel}>{t('cancel')}</button>
      </div>
    </form> : <>
      {p.problem && <p className={styles.outcome} data-tone="blocked" role="alert">{t(PROBLEM[p.problem])}</p>}
      <div className={styles.actions}><button type="button" className={styles.secondary} onClick={p.onStart}>{t('start')}</button></div>
    </>}
  </article>;
}

/**
 * HQ "Add a location" (0737) on the school page: a new school in this school's organization. The HQ principal is read from
 * the session and bound to the command; one idempotency key per attempt, reused on a retry of the same input.
 */
export function HqSchoolLocationsCard({ organizationId, organizationName, schools, currentSchoolId, timezone, language, api = locationApi, alwaysList = false, total }:
  { organizationId: string; organizationName: string; schools: readonly LocationSummary[]; currentSchoolId: string; timezone: string; language: string; api?: LocationApi; alwaysList?: boolean; total?: number }): React.ReactElement {
  const blank = useCallback((): LocationForm => ({ schoolName: '', schoolSlug: '', timezone }), [timezone]);
  const [step, setStep] = useState<LocationsStep>({ step: 'IDLE' });
  const [form, setForm] = useState<LocationForm>(blank);
  const [problem, setProblem] = useState<LocationProblem | null>(null);
  const slugTouched = useRef(false), pending = useRef<LocationRequest | null>(null);
  const onStart = useCallback(() => { setForm(blank()); slugTouched.current = false; pending.current = null; setProblem(null); setStep({ step: 'FORM' }); }, [blank]);
  const onCancel = useCallback(() => { pending.current = null; setProblem(null); setStep({ step: 'IDLE' }); }, []);
  const onForm = useCallback((patch: Partial<LocationForm>) => {
    pending.current = null;
    if (patch.schoolSlug !== undefined) slugTouched.current = true;
    setForm(f => ({ ...f, ...patch, ...(patch.schoolName !== undefined && !slugTouched.current ? { schoolSlug: slugFromName(patch.schoolName) } : {}) }));
  }, []);
  const onSubmit = useCallback(async () => {
    setProblem(null); setStep({ step: 'SENDING' });
    try {
      if (!pending.current) {
        const principal = await api.authorize(AbortSignal.timeout(15000));
        pending.current = createLocationRequest(organizationId, form, principal);
      }
      const receipt = await api.send(pending.current);
      pending.current = null; setStep({ step: 'DONE', receipt });
    } catch (error) {
      const kind = error instanceof LocationError ? error.problem : 'UNKNOWN';
      // Only an outcome the server refused may start over with a new key; an unknown outcome keeps the same request for a retry.
      if (kind !== 'UNKNOWN' && kind !== 'BUSY') pending.current = null;
      setProblem(kind); setStep(kind === 'OWNER_ONLY' ? { step: 'IDLE' } : { step: 'FORM' });
    }
  }, [api, organizationId, form]);
  return <LocationsCardView language={language} organizationName={organizationName} schools={schools} currentSchoolId={currentSchoolId} alwaysList={alwaysList} total={total} step={step} form={form} problem={problem}
    onStart={onStart} onForm={onForm} onSubmit={() => { void onSubmit(); }} onCancel={onCancel}/>;
}
