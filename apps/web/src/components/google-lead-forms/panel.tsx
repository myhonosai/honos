'use client';
import React, { useEffect, useRef, useState } from 'react';
import type { GoogleLeadSetInput, GoogleLeadStatus, GoogleLeadView } from '@hon/contracts';
import { useLocale } from '../localization/provider';
import { useShellSchool } from '../school-shell/page-school';
import { addLeadApi, openStageChoices, type StageChoice } from '../leads/add-lead-http';
import { googleLeadsApi, GoogleLeadsError, keepGoogleLeadsForRetry, type GoogleLeadsApi, type GoogleLeadsScope } from './http';
import { googleLeadsText, type GoogleLeadsKey } from './copy';

/** Google Ads lead forms (0764): connect once, leads arrive like Facebook lead ads. The server owns every rule. */
export type GoogleLeadsState =
  | { phase: 'LOADING' } | { phase: 'DENIED' } | { phase: 'UNAVAILABLE' }
  | { phase: 'READY'; view: GoogleLeadView };
export type GoogleLeadsViewProps = {
  language: string; state: GoogleLeadsState; stages: readonly StageChoice[] | null; stageId: string; busy: boolean;
  shownKey: string | null; notice: GoogleLeadsKey | null; canRetry: boolean;
  onStage: (stageId: string) => void; onSave: (change: { status?: GoogleLeadStatus; newKey?: boolean }) => void; onRetry: () => void;
};
const when = (language: string, iso: string) => new Date(iso).toLocaleString(language === 'ko' ? 'ko-KR' : language === 'es' ? 'es' : 'en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

export function GoogleLeadFormsView(p: GoogleLeadsViewProps) {
  const t = (key: GoogleLeadsKey, vars?: Record<string, string>) => googleLeadsText(p.language, key, vars);
  const head = <header><h2>{t('title')}</h2><p>{t('intro')}</p></header>;
  if (p.state.phase === 'LOADING') return <section data-google-lead-forms="">{head}<p role="status">{t('loading')}</p></section>;
  if (p.state.phase === 'DENIED') return <section data-google-lead-forms="">{head}<p>{t('denied')}</p></section>;
  if (p.state.phase === 'UNAVAILABLE') return <section data-google-lead-forms="">{head}<p role="alert">{t('unavailable')}</p>{p.canRetry && <button type="button" disabled={p.busy} onClick={p.onRetry}>{t('tryAgain')}</button>}</section>;
  const { hook, webhookUrl } = p.state.view;
  const stages = p.stages ?? [];
  const known = stages.some(s => s.stageId === p.stageId);
  return <section data-google-lead-forms="">{head}
    {p.notice && <p role={p.notice === 'unknown' ? 'alert' : 'status'}>{t(p.notice)}</p>}
    {p.canRetry && <button type="button" disabled={p.busy} onClick={p.onRetry}>{t('tryAgain')}</button>}
    {hook && <p data-status={hook.status}><strong>{t(`status_${hook.status}`)}</strong></p>}
    {p.stages !== null && stages.length === 0 && <p>{t('noStages')}</p>}
    {stages.length > 0 && <label>{t('stage')}<select value={p.stageId} disabled={p.busy} onChange={e => p.onStage(e.target.value)}>
      {!known && <option value={p.stageId}>{p.stageId ? '—' : ''}</option>}
      {stages.map(s => <option key={s.stageId} value={s.stageId}>{s.label}</option>)}
    </select></label>}
    {!hook && <button type="button" disabled={p.busy || !known} onClick={() => p.onSave({ status: 'ACTIVE', newKey: true })}>{p.busy ? t('saving') : t('connect')}</button>}
    {hook && <div>
      <button type="button" disabled={p.busy || !known || p.stageId === hook.pipelineStageId} onClick={() => p.onSave({})}>{p.busy ? t('saving') : t('save')}</button>
      <button type="button" disabled={p.busy || !known} onClick={() => p.onSave({ newKey: true })}>{t('newKey')}</button>
      <button type="button" disabled={p.busy || !known} onClick={() => p.onSave({ status: hook.status === 'ACTIVE' ? 'DISABLED' : 'ACTIVE' })}>{hook.status === 'ACTIVE' ? t('turnOff') : t('turnOn')}</button>
    </div>}
    {hook && <dl>
      <dt>{t('url')}</dt><dd>{webhookUrl ? <code data-webhook-url="">{webhookUrl}</code> : t('noUrl')}</dd>
      <dt>{t('key')}</dt><dd>{p.shownKey ? <><code data-key-once="">{p.shownKey}</code><p>{t('keyOnce')}</p></> : t('keyLost')}</dd>
    </dl>}
    {hook && <p>{t('copyHelp')}</p>}
    {hook && <ul>
      <li>{t('leads', { n: String(hook.leads30Days) })}</li>
      {hook.skipped30Days > 0 && <li>{t('skipped', { n: String(hook.skipped30Days) })}</li>}
      {hook.lastLeadAt && <li>{t('lastLead', { time: when(p.language, hook.lastLeadAt) })}</li>}
      {hook.lastTestAt && <li>{t('lastTest', { time: when(p.language, hook.lastTestAt) })}</li>}
    </ul>}
  </section>;
}

type Pending = { fingerprint: string; key: string; input: GoogleLeadSetInput };
export function GoogleLeadFormsPanel({ api = googleLeadsApi }: { api?: GoogleLeadsApi }) {
  const { preferences } = useLocale();
  const school = useShellSchool();
  const [state, setState] = useState<GoogleLeadsState>({ phase: 'LOADING' });
  const [stages, setStages] = useState<readonly StageChoice[] | null>(null);
  const [stageId, setStageId] = useState('');
  const [busy, setBusy] = useState(false);
  const [shownKey, setShownKey] = useState<string | null>(null);
  const [notice, setNotice] = useState<GoogleLeadsKey | null>(null);
  const [reload, setReload] = useState(0);
  const pending = useRef<Pending | null>(null);
  const live = useRef(0);
  const scope: GoogleLeadsScope | null = school ? { organizationId: school.organizationId, schoolId: school.schoolId } : null;

  useEffect(() => {
    if (!scope) return;
    const turn = ++live.current, abort = new AbortController(), owned = () => live.current === turn;
    setState({ phase: 'LOADING' });
    api.read(scope, abort.signal, owned).then(view => {
      if (!owned()) return;
      setState({ phase: 'READY', view });
      setStageId(now => view.hook?.pipelineStageId ?? now);
    }, (error: unknown) => {
      if (!owned()) return;
      setState(error instanceof GoogleLeadsError && error.kind === 'DENIED' ? { phase: 'DENIED' } : { phase: 'UNAVAILABLE' });
    });
    addLeadApi.pipelines(scope, abort.signal, owned).then(items => {
      if (!owned()) return;
      const choices = openStageChoices(items);
      setStages(choices);
      setStageId(now => now || choices[0]?.stageId || '');
    }, () => { if (owned()) setStages(null); });
    return () => { live.current++; abort.abort(); };
  }, [scope?.organizationId, scope?.schoolId, reload]); // eslint-disable-line react-hooks/exhaustive-deps

  async function send(input: GoogleLeadSetInput) {
    if (!scope || busy) return;
    const fingerprint = JSON.stringify(input);
    if (pending.current?.fingerprint !== fingerprint) pending.current = { fingerprint, key: crypto.randomUUID(), input };
    const turn = live.current, owned = () => live.current === turn;
    setBusy(true); setNotice(null);
    try {
      const result = await api.save(scope, input, pending.current.key, new AbortController().signal, owned);
      pending.current = null;
      if (!owned()) return;
      setShownKey(result.key);
      setState({ phase: 'READY', view: { hook: result.hook, webhookUrl: result.webhookUrl } });
      if (result.hook) setStageId(result.hook.pipelineStageId);
    } catch (error) {
      if (!keepGoogleLeadsForRetry(error)) pending.current = null;
      if (error instanceof GoogleLeadsError && error.kind === 'STALE') { setNotice('stale'); setShownKey(null); setReload(n => n + 1); }
      else if (error instanceof GoogleLeadsError && error.kind === 'DENIED') setState({ phase: 'DENIED' });
      else setNotice('unknown');
    } finally { setBusy(false); }
  }
  function onSave(change: { status?: GoogleLeadStatus; newKey?: boolean }) {
    const hook = state.phase === 'READY' ? state.view.hook : null;
    void send({ expectedVersion: hook?.version ?? null, pipelineStageId: stageId, status: change.status ?? hook?.status ?? 'ACTIVE', newKey: change.newKey ?? false });
  }
  function onRetry() {
    if (pending.current) void send(pending.current.input);
    else setReload(n => n + 1);
  }
  return <GoogleLeadFormsView language={preferences.language} state={state} stages={stages} stageId={stageId} busy={busy} shownKey={shownKey}
    notice={notice} canRetry={pending.current !== null || state.phase === 'UNAVAILABLE'} onStage={setStageId} onSave={onSave} onRetry={onRetry} />;
}
