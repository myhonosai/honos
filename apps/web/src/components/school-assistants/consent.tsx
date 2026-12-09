'use client';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { validateAssistantAuthorizeQuery, type AssistantConsent as Consent } from '@hon/contracts';
import { useLocale } from '../localization/provider';
import { useSchoolShell } from '../school-shell/context';
import { onShellPrivacyEvent } from '../school-shell/privacy';
import { HON_SCHOOL_CONTEXT_CHANGED_EVENT, HON_SESSION_INVALIDATED_EVENT } from '../session-invalidation';
import { AssistantError, assistantsApi, cancelRedirect, keepForRetry, type AssistantErrorKind, type AssistantsApi } from './http';
import { assistantCopy } from './copy';
import styles from '../membership-changes/membership-changes.module.css';

export type ConsentRead = { state: 'MISSING' | 'LOADING' | 'UNAVAILABLE' } | { state: 'REFUSED'; kind: AssistantErrorKind } | { state: 'READY'; consent: Consent };
export type ConsentStep = null | 'SENDING' | 'LEAVING' | Readonly<{ kind: AssistantErrorKind }>;
export type AssistantConsentViewProps = Readonly<{
  language: string; waiting: boolean; read: ConsentRead; step: ConsentStep; canRetry: boolean; pickOne: boolean;
  onAllow?: ((schoolIds: string[], allowTasks: boolean) => void) | undefined; onCancel?: (() => void) | undefined; onTryAgain?: (() => void) | undefined; onRefresh?: (() => void) | undefined;
}>;

const host = (uri: string | null): string | null => { try { return uri ? new URL(uri).host : null; } catch { return null; } };

/** The consent page: pure, every state comes from props. Only the locations the API listed can be ticked. */
export function AssistantConsentView(p: AssistantConsentViewProps): React.ReactElement {
  const c = assistantCopy(p.language), read = p.read;
  const busy = p.step === 'SENDING' || p.step === 'LEAVING';
  const body = (() => {
    if (p.waiting || read.state === 'LOADING') return <p className={styles.notice} role="status">{c.checking}</p>;
    if (read.state === 'MISSING') return <p className={styles.notice} role="status" data-testid="consent-missing">{c.consentMissing}</p>;
    if (read.state === 'UNAVAILABLE') return <div className={styles.row}><p className={styles.notice} role="status">{c.unavailable}</p>
      <button type="button" className={styles.secondary} onClick={p.onRefresh}>{c.refresh}</button></div>;
    if (read.state === 'REFUSED') {
      const text = read.kind === 'DENIED' ? c.consentDenied : read.kind === 'CLIENT' ? c.consentClient : read.kind === 'NOT_ENABLED' ? c.outcomes.NOT_ENABLED
        : read.kind === 'INVALID' || read.kind === 'START_AGAIN' ? c.consentStartAgain : c.outcomes[read.kind];
      return <p className={`${styles.notice} ${styles.warn}`} role="alert" data-testid="consent-refused" data-kind={read.kind}>{text}</p>;
    }
    if (read.state !== 'READY') return <p className={styles.notice} role="status">{c.checking}</p>;
    const k = read.consent, site = host(k.client.uri), single = k.locations.length === 1;
    return <form className={styles.form} aria-label={c.consentTitle} data-testid="consent-form" onSubmit={e => {
      e.preventDefault();
      const form = new FormData(e.currentTarget);
      p.onAllow?.(single ? [k.locations[0]!.schoolId] : form.getAll('schoolId').map(String), form.get('allowTasks') === 'yes');
    }}>
      <p className={`${styles.notice} ${styles.warn}`} role="note" data-testid="consent-phishing">{c.consentPhishing}</p>
      <p><strong data-testid="consent-client">{c.consentAsks(k.client.name)}</strong></p>
      {site ? <p className={styles.meta}>{c.consentSite(site)}</p> : null}
      <p className={styles.meta}>{c.consentReturn(k.client.redirectHost)}</p>
      <p className={styles.meta}>{c.consentUnverified}</p>
      <fieldset disabled={busy} style={{ border: 0, padding: 0, margin: 0, display: 'grid', gap: 6 }}>
        <legend><strong>{c.consentLocations}</strong></legend>
        {single ? <p data-testid="consent-single">{k.locations[0]!.name}</p>
          : k.locations.map(l => <label key={l.schoolId} style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
            <input type="checkbox" name="schoolId" value={l.schoolId} defaultChecked={l.schoolId === k.sessionSchoolId} data-consent-location={l.schoolId} />
            <span>{l.name}</span></label>)}
      </fieldset>
      {p.pickOne ? <p className={`${styles.notice} ${styles.warn}`} role="alert">{c.consentPickOne}</p> : null}
      <p>{c.consentCanRead}</p>
      <ul>{c.whatLines.map(line => <li key={line}>{line}</li>)}</ul>
      <p className={styles.meta}>{c.consentReadOnly}</p>
      <label style={{ display: 'flex', gap: 8, alignItems: 'flex-start' }}>
        <input type="checkbox" name="allowTasks" value="yes" disabled={busy} data-consent-tasks="" />
        <span>{c.tasksChoice}</span></label>
      {p.step === 'SENDING' ? <p className={styles.notice} role="status">{c.consentSending}</p>
        : p.step === 'LEAVING' ? <p className={styles.notice} role="status" data-testid="consent-leaving">{c.consentBack}</p>
        : p.step ? <div className={`${styles.notice} ${styles.warn}`} role="alert" data-testid="consent-outcome" data-kind={p.step.kind}>
          <p>{p.step.kind === 'START_AGAIN' ? c.consentStartAgain : c.outcomes[p.step.kind]}</p>
          {p.canRetry ? <button type="button" className={styles.primary} onClick={p.onTryAgain}>{c.tryAgain}</button> : null}
        </div> : null}
      <div className={styles.row}>
        <button type="submit" className={styles.primary} disabled={busy || p.canRetry} data-consent-action="allow">{c.allow}</button>
        <button type="button" className={styles.secondary} disabled={busy} onClick={p.onCancel} data-consent-action="cancel">{c.cancel}</button>
      </div>
    </form>;
  })();
  return <section className={styles.page} aria-labelledby="assistant-consent-title" data-consent={read.state}>
    <header className={styles.head}><div><h1 id="assistant-consent-title">{c.consentTitle}</h1></div></header>
    {body}
  </section>;
}

/** Tell /oauth/authorize the request is finished, so the page does not offer it again. Best effort. */
async function clearRequest(): Promise<void> {
  try { await fetch('/oauth/authorize', { method: 'DELETE', credentials: 'same-origin', mode: 'same-origin', cache: 'no-store', redirect: 'error' }); } catch { /* expires anyway */ }
}

export type Navigate = (url: string) => void;
const leave: Navigate = url => { window.location.assign(url); };

/**
 * The consent page (0768). Reads who is asking for the school the shell has selected (the API proves the owner and checks the
 * client and return address), then Allow sends the ticked locations and goes back to the assistant with the one-time code.
 * Cancel goes back with error=access_denied. The request itself came from /oauth/authorize through an HttpOnly cookie.
 */
export function AssistantConsent({ query, api = assistantsApi, navigate = leave }: {
  query: Readonly<Record<string, string>> | null; api?: AssistantsApi; navigate?: Navigate;
}): React.ReactElement {
  const { preferences } = useLocale();
  const shell = useSchoolShell();
  const selection = shell.phase === 'READY' ? shell.selection : null;
  const orgId = selection?.organizationId ?? null, schoolId = selection?.schoolId ?? null;
  const [read, setRead] = useState<ConsentRead>(query ? { state: 'LOADING' } : { state: 'MISSING' });
  const [step, setStep] = useState<ConsentStep>(null);
  const [pickOne, setPickOne] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const pending = useRef<{ key: string; schoolIds: string[]; allowTasks: boolean } | null>(null), mounted = useRef(false), privacy = useRef(0);
  const [kept, setKept] = useState(false);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; privacy.current++; }; }, []);
  useEffect(() => onShellPrivacyEvent(() => { privacy.current++; pending.current = null; setKept(false); setStep(null); setRead(query ? { state: 'LOADING' } : { state: 'MISSING' }); setRefresh(n => n + 1); },
    [HON_SESSION_INVALIDATED_EVENT, HON_SCHOOL_CONTEXT_CHANGED_EVENT]), [query]);

  useEffect(() => {
    if (!query) { setRead({ state: 'MISSING' }); return; }
    if (!orgId || !schoolId) return;
    const shown = privacy.current, owned = () => mounted.current && shown === privacy.current;
    const abort = new AbortController(), signal = AbortSignal.any([abort.signal, AbortSignal.timeout(15000)]);
    setRead({ state: 'LOADING' });
    api.consent({ organizationId: orgId, schoolId }, query, signal, owned).then(
      consent => { if (owned()) setRead({ state: 'READY', consent }); },
      error => {
        if (!owned() || abort.signal.aborted) return;
        setRead(error instanceof AssistantError && !['UNKNOWN', 'RATE', 'SESSION'].includes(error.kind) ? { state: 'REFUSED', kind: error.kind } : { state: 'UNAVAILABLE' });
      });
    return () => abort.abort();
  }, [api, query, orgId, schoolId, refresh]);

  const send = useCallback(async () => {
    const request = pending.current;
    if (!request || !query || !orgId || !schoolId) return;
    const shown = privacy.current;
    setStep('SENDING');
    try {
      const authorize = validateAssistantAuthorizeQuery(query);
      const result = await api.approve({ organizationId: orgId, schoolId }, { request: authorize, schoolIds: request.schoolIds, allowTasks: request.allowTasks }, request.key,
        AbortSignal.timeout(20000), () => mounted.current && shown === privacy.current);
      pending.current = null; setKept(false);
      if (!mounted.current || shown !== privacy.current) return;
      setStep('LEAVING');
      await clearRequest();
      navigate(result.redirectTo);
    } catch (error) {
      const keep = keepForRetry(error);
      if (!keep) pending.current = null;
      setKept(keep);
      if (!mounted.current || shown !== privacy.current) return;
      setStep({ kind: error instanceof AssistantError ? error.kind : 'UNKNOWN' });
    }
  }, [api, query, orgId, schoolId, navigate]);

  const onAllow = useCallback((schoolIds: string[], allowTasks: boolean) => {
    if (read.state !== 'READY' || step === 'SENDING' || step === 'LEAVING' || pending.current) return;
    if (schoolIds.length === 0) { setPickOne(true); return; }
    setPickOne(false);
    pending.current = { key: globalThis.crypto.randomUUID(), schoolIds, allowTasks };
    void send();
  }, [read, step, send]);
  const onCancel = useCallback(() => {
    if (read.state !== 'READY' || !query?.redirect_uri) return;
    const back = cancelRedirect(query.redirect_uri, query.state ?? null, read.consent.issuer);
    if (!back) return;
    pending.current = null; setStep('LEAVING');
    void clearRequest().then(() => navigate(back));
  }, [read, query, navigate]);

  return <div key={shell.phase} data-shell-private="">
    <AssistantConsentView language={preferences.language} waiting={!!query && (shell.phase === 'IDLE' || shell.phase === 'LOADING')} read={read} step={step}
      canRetry={kept} pickOne={pickOne} onAllow={onAllow} onCancel={onCancel} onTryAgain={() => { void send(); }} onRefresh={() => setRefresh(n => n + 1)} />
  </div>;
}
