'use client';
import React, { useRef, useState, type FormEvent } from 'react';
import { HON_DEMO_DISCLOSURE_VERSION, HON_DEMO_LIMITS, HON_DEMO_STUDENT_BANDS, honDemoPhone, type HonDemoLanguage,
  type HonDemoRequestInput, type HonDemoStudentBand } from '@hon/contracts';
import { demoText } from './copy';
import { honDemoApi, honDemoKey, type HonDemoApi, type HonDemoResult } from './http';
import styles from '../campaign-workbench.module.css';

/**
 * 0775 app.myhonos.com/demo, opened by "Book a demo" on myhonos.com. Public, no account. Saves a demo request and a HON
 * prospect for HQ; sends nothing by itself. Both boxes start unticked; texts are offered only with a mobile number.
 */
export type DemoValues = Readonly<{ fullName: string; schoolName: string; email: string; phone: string; studentsBand: string; currentSoftware: string;
  note: string; emailOptIn: boolean; textOptIn: boolean }>;
export const EMPTY_DEMO: DemoValues = { fullName: '', schoolName: '', email: '', phone: '', studentsBand: '', currentSoftware: '', note: '', emailOptIn: false, textOptIn: false };

const opt = (s: string) => { const t = s.trim().replace(/\s+/g, ' '); return t === '' ? null : t; };
/** The exact request the server accepts, or null when something must be fixed first. */
export function demoInputFrom(v: DemoValues, language: HonDemoLanguage): HonDemoRequestInput | null {
  const rawPhone = v.phone.trim(), phone = rawPhone === '' ? null : honDemoPhone(rawPhone);
  if (rawPhone !== '' && phone === null) return null;
  const band = (HON_DEMO_STUDENT_BANDS as readonly string[]).includes(v.studentsBand) ? v.studentsBand as HonDemoStudentBand : null;
  return { fullName: opt(v.fullName) ?? '', schoolName: opt(v.schoolName) ?? '', email: v.email.trim().toLowerCase(), phone, studentsBand: band,
    currentSoftware: opt(v.currentSoftware), note: v.note.trim() === '' ? null : v.note.trim(), language, emailOptIn: v.emailOptIn,
    textOptIn: v.textOptIn && phone !== null, disclosureVersion: HON_DEMO_DISCLOSURE_VERSION };
}

export type DemoViewProps = Readonly<{ language: HonDemoLanguage; values: DemoValues; busy: boolean; result: HonDemoResult | null;
  onValues?: (v: DemoValues) => void; onSubmit?: () => void }>;
export function HonDemoView(p: DemoViewProps): React.ReactElement {
  const t = (k: Parameters<typeof demoText>[1]) => demoText(p.language, k), v = p.values;
  const set = <K extends keyof DemoValues>(k: K, x: DemoValues[K]) => p.onValues?.({ ...v, [k]: x });
  const hasPhone = v.phone.trim() !== '';
  const submit = (e: FormEvent) => { e.preventDefault(); p.onSubmit?.(); };
  const status = p.result === null ? null : p.result === 'accepted' ? t('accepted') : p.result === 'invalid' ? t('invalid')
    : p.result === 'rate-limited' ? t('rateLimited') : t('unknown');
  return <main className={styles.page} data-testid="hon-demo" lang={p.language}>
    <header><p>{t('kicker')}</p><h1>{t('title')}</h1></header>
    <nav aria-label={t('language')}>{(['en', 'ko', 'es'] as const).map((l) => <a key={l} href={`/demo?lang=${l}`} aria-current={l === p.language ? 'page' : undefined}
      style={{ marginRight: 12 }}>{l === 'en' ? 'English' : l === 'ko' ? '한국어' : 'Español'}</a>)}</nav>
    {status && <p role={p.result === 'accepted' ? 'status' : 'alert'} data-result={p.result}>{status}</p>}
    {p.result !== 'accepted' && <><p>{t('intro')}</p><form onSubmit={submit}><fieldset disabled={p.busy}>
      <label>{t('fullName')}<input required autoComplete="name" maxLength={HON_DEMO_LIMITS.fullName} value={v.fullName} onChange={e => set('fullName', e.target.value)}/></label>
      <label>{t('schoolName')}<input required autoComplete="organization" maxLength={HON_DEMO_LIMITS.schoolName} value={v.schoolName} onChange={e => set('schoolName', e.target.value)}/></label>
      <label>{t('email')}<input required type="email" autoComplete="email" maxLength={254} value={v.email} onChange={e => set('email', e.target.value)}/></label>
      <label>{t('phone')}<input type="tel" autoComplete="tel" maxLength={20} value={v.phone} aria-describedby="hon-demo-phone-help" onChange={e => set('phone', e.target.value)}/></label>
      <p id="hon-demo-phone-help">{t('phoneHelp')}</p>
      <label>{t('students')}<select value={v.studentsBand} onChange={e => set('studentsBand', e.target.value)}><option value="">{t('studentsAny')}</option>
        {HON_DEMO_STUDENT_BANDS.map((b) => <option key={b} value={b}>{t(b)}</option>)}</select></label>
      <label>{t('software')}<input maxLength={HON_DEMO_LIMITS.currentSoftware} value={v.currentSoftware} onChange={e => set('currentSoftware', e.target.value)}/></label>
      <label>{t('note')}<textarea maxLength={HON_DEMO_LIMITS.note} rows={3} value={v.note} onChange={e => set('note', e.target.value)}/></label>
      <label><input type="checkbox" name="email-opt-in" checked={v.emailOptIn} onChange={e => set('emailOptIn', e.target.checked)}/>{t('emailOptIn')}</label>
      <label><input type="checkbox" name="text-opt-in" checked={v.textOptIn && hasPhone} disabled={!hasPhone} onChange={e => set('textOptIn', e.target.checked)}/>{t('textOptIn')}</label>
      {!hasPhone && <p data-testid="text-needs-phone">{t('textNeedsPhone')}</p>}
      <p>{t('privacy')} <a href="/privacy">{t('privacyLink')}</a>.</p>
      <button type="submit">{p.busy ? t('sending') : t('send')}</button>
    </fieldset></form></>}
  </main>;
}

export function HonDemoPage({ language, api = honDemoApi }: { language: HonDemoLanguage; api?: HonDemoApi }): React.ReactElement {
  const [values, setValues] = useState<DemoValues>(EMPTY_DEMO), [busy, setBusy] = useState(false), [result, setResult] = useState<HonDemoResult | null>(null);
  const retry = useRef<{ fingerprint: string; key: string } | null>(null), gate = useRef(false);
  const onSubmit = () => {
    if (gate.current) return;
    const input = demoInputFrom(values, language);
    if (!input) { setResult('invalid'); return; }
    const fingerprint = JSON.stringify(input);
    // An unconfirmed send keeps its key, so pressing again with the same answers can never save twice.
    const key = retry.current?.fingerprint === fingerprint ? retry.current.key : honDemoKey();
    retry.current = { fingerprint, key }; gate.current = true; setBusy(true); setResult(null);
    void api.submit(input, key, AbortSignal.timeout(15000)).then((r) => {
      setResult(r);
      if (r !== 'unknown') retry.current = null;
    }).finally(() => { gate.current = false; setBusy(false); });
  };
  return <HonDemoView language={language} values={values} busy={busy} result={result} onValues={setValues} onSubmit={onSubmit}/>;
}
