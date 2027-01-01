'use client';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import type { SocialAd } from '@hon/contracts';
import { useLocale } from '../localization/provider';
import { useSchoolShell } from '../school-shell/context';
import { concealShellPrivateNow, onShellPrivacyEvent } from '../school-shell/privacy';
import { HON_SCHOOL_CONTEXT_CHANGED_EVENT, HON_SESSION_INVALIDATED_EVENT } from '../session-invalidation';
import type { SocialAccountPlatform } from '@hon/contracts';
import { SocialError, socialApi, type SocialApi } from '../school-social/http';
import { AdsError, adsApi, keepAdsForRetry, toCents, type AdsApi, type AdsScope } from './http';
import { boostableFrom, type AdsAction, type AdsActionOutcome, type AdsReadState, type BudgetForm, type DraftForm } from './meta-ads';
import { EMPTY_GOOGLE_DRAFT, lines, type GoogleDraftForm } from './google-ads';
import { MarcusAds } from './marcus-ads';
import { marcusAdsApi, type MarcusAdsApi } from './marcus-http';
import { AdsView, googleAdsAccounts, googleAdsState, metaAdsState, type AdsListState, type AdsOutcome } from './view';

/** One ads write whose outcome is not known yet: the exact request and key, in memory only, so Try again replays it. */
type Pending = Readonly<{ key: string; action: AdsAction; google: boolean; scope: AdsScope; send: (api: AdsApi, key: string, signal: AbortSignal, owned: () => boolean) => Promise<unknown> }>;
type Lock = 'NONE' | 'SENDING' | 'KEPT';
const systemNow = () => new Date();
const EMPTY_DRAFT: DraftForm = { targetId: '', amount: '', startsOn: '', endsOn: '' };

/**
 * Marketing > Ads. Reads the school's social connections (0347) and, once a Facebook Page or Google Ads account is
 * connected, its ads (0445, 0453) and published posts. Every write is one human command with its own key; the server decides permission, the
 * monthly limit and whether ads are on. Blur, a school change or a session end hide the page, retire every read and
 * drop forms and any kept request.
 */
export function SchoolAds({ api = socialApi, ads = adsApi, marcus = marcusAdsApi, navigate = (url: string) => window.location.assign(url), now = systemNow }:
  { api?: SocialApi; ads?: AdsApi; marcus?: MarcusAdsApi; navigate?: (url: string) => void; now?: () => Date }): React.ReactElement {
  const locale = useLocale();
  const shell = useSchoolShell();
  const selection = shell.phase === 'READY' ? shell.selection : null;
  const orgId = selection?.organizationId ?? null, schoolId = selection?.schoolId ?? null;
  const [list, setList] = useState<AdsListState>({ state: 'LOADING' });
  const [adsRead, setAdsRead] = useState<AdsReadState>({ state: 'LOADING' });
  const [connecting, setConnecting] = useState(false);
  const [outcome, setOutcome] = useState<AdsOutcome>(null);
  const [actionOutcome, setActionOutcome] = useState<AdsActionOutcome>(null);
  const [budgetForm, setBudgetForm] = useState<BudgetForm>({ amount: '', currency: '' });
  const [draftForm, setDraftForm] = useState<DraftForm>(EMPTY_DRAFT);
  const [googleForm, setGoogleForm] = useState<GoogleDraftForm>(EMPTY_GOOGLE_DRAFT);
  const [confirming, setConfirming] = useState<string | null>(null);
  const [lock, setLock] = useState<Lock>('NONE');
  const [refresh, setRefresh] = useState(0);
  const [marcusNotice, setMarcusNotice] = useState<string | null>(null);
  const gen = useRef(0), privacy = useRef(0), mounted = useRef(false), sending = useRef(false), pending = useRef<Pending | null>(null);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; privacy.current++; gen.current++; pending.current = null; }; }, []);

  useEffect(() => onShellPrivacyEvent(() => {
    concealShellPrivateNow(); gen.current++; privacy.current++; pending.current = null;
    setLock(sending.current ? 'SENDING' : 'NONE'); setOutcome(null); setActionOutcome(null); setConfirming(null);
    setMarcusNotice(null); setBudgetForm({ amount: '', currency: '' }); setDraftForm(EMPTY_DRAFT); setGoogleForm(EMPTY_GOOGLE_DRAFT); setList({ state: 'LOADING' }); setAdsRead({ state: 'LOADING' });
  }, [HON_SESSION_INVALIDATED_EVENT, HON_SCHOOL_CONTEXT_CHANGED_EVENT]), []);

  useEffect(() => {
    const current = ++gen.current, shown = privacy.current;
    setList({ state: 'LOADING' }); setAdsRead({ state: 'LOADING' });
    if (!orgId || !schoolId) return;
    const scope = { organizationId: orgId, schoolId };
    const owned = () => mounted.current && current === gen.current && shown === privacy.current;
    const abort = new AbortController(), signal = AbortSignal.any([abort.signal, AbortSignal.timeout(15000)]);
    api.list(scope, signal, owned).then(
      (read) => {
        if (!owned()) return;
        setList({ state: 'READY', list: read });
        if (metaAdsState(read) === 'NOT_CONNECTED' && googleAdsState(read) === 'NOT_CONNECTED') return;
        Promise.all([ads.read(scope, signal, owned), ads.posts(scope, now(), signal, owned)]).then(
          ([view, posts]) => {
            if (!owned()) return;
            setAdsRead({ state: 'READY', view, boostable: boostableFrom(posts) });
            setBudgetForm((f) => f.amount || f.currency ? f : { amount: view.budget && view.budget.monthlyCapCents > 0 ? (view.budget.monthlyCapCents / 100).toFixed(2) : '', currency: view.budget?.currency ?? '' });
            setDraftForm((f) => f.startsOn ? f : { ...f, startsOn: view.today, endsOn: view.today });
            const only = googleAdsAccounts(read).filter(x => x.adsEnabled);
            setGoogleForm((f) => ({ ...f, startsOn: f.startsOn || view.today, endsOn: f.endsOn || view.today,
              accountId: only.some(x => x.accountId === f.accountId) ? f.accountId : only.length === 1 ? only[0]!.accountId : '' }));
          },
          (error) => { if (owned() && !abort.signal.aborted) setAdsRead({ state: error instanceof AdsError && error.kind === 'DENIED' ? 'DENIED' : 'UNAVAILABLE' }); });
      },
      (error) => { if (owned() && !abort.signal.aborted) setList({ state: error instanceof SocialError && error.kind === 'DENIED' ? 'DENIED' : 'UNAVAILABLE' }); });
    return () => { abort.abort(); };
  }, [api, ads, now, orgId, schoolId, refresh]);

  const send = useCallback(async () => {
    const request = pending.current;
    if (!request || sending.current) return;
    sending.current = true; const shown = privacy.current;
    setLock('SENDING'); setActionOutcome({ kind: 'SENDING', action: request.action, google: request.google });
    let next: AdsActionOutcome, keep = false;
    try {
      await request.send(ads, request.key, AbortSignal.timeout(60000), () => mounted.current && shown === privacy.current && pending.current?.key === request.key);
      next = { kind: 'DONE', action: request.action, google: request.google };
    } catch (error) {
      keep = keepAdsForRetry(error) || !(error instanceof AdsError);
      next = { kind: error instanceof AdsError && error.kind !== 'SESSION' ? error.kind : 'UNKNOWN', action: request.action, google: request.google };
    } finally { sending.current = false; }
    if (pending.current?.key === request.key) pending.current = keep ? request : null;
    setLock(pending.current ? 'KEPT' : 'NONE');
    if (shown !== privacy.current || !mounted.current) return;
    setActionOutcome(next); setConfirming(null); setMarcusNotice(null);
    if (next?.kind === 'DONE' && request.action === 'draft') setDraftForm((f) => ({ ...EMPTY_DRAFT, startsOn: f.startsOn, endsOn: f.startsOn }));
    if (next?.kind === 'DONE' && request.action === 'googleDraft') setGoogleForm((f) => ({ ...EMPTY_GOOGLE_DRAFT, accountId: f.accountId, startsOn: f.startsOn, endsOn: f.startsOn }));
    setRefresh((n) => n + 1);
  }, [ads]);

  const start = useCallback((action: AdsAction, run: Pending['send'], google = false) => {
    if (lock !== 'NONE' || pending.current || sending.current || !orgId || !schoolId) return;
    pending.current = { key: globalThis.crypto.randomUUID(), action, google, scope: { organizationId: orgId, schoolId }, send: run };
    void send();
  }, [lock, orgId, schoolId, send]);

  const scope = (): AdsScope | null => orgId && schoolId ? { organizationId: orgId, schoolId } : null;
  const invalid = (action: AdsAction, google = false) => { setActionOutcome({ kind: 'INVALID', action, google }); };

  const onSaveBudget = () => {
    const s = scope(), cents = toCents(budgetForm.amount), currency = budgetForm.currency.trim().toUpperCase();
    // With no Facebook Page the limit form sits in the Google card, so its outcome is shown there.
    const inGoogle = list.state === 'READY' && metaAdsState(list.list) === 'NOT_CONNECTED';
    if (!s || cents === null || !/^[A-Z]{3}$/.test(currency) || adsRead.state !== 'READY') return invalid('budget', inGoogle);
    const version = adsRead.view.budget?.version;
    start('budget', (a, key, signal, owned) => a.budget(s, { monthlyCapCents: cents, currency, ...(version ? { expectedVersion: version } : {}) }, key, signal, owned), inGoogle);
  };
  const onSaveDraft = () => {
    const s = scope(), cents = toCents(draftForm.amount);
    if (!s || cents === null || !draftForm.targetId || !draftForm.startsOn || !draftForm.endsOn) return invalid('draft');
    const input = { targetId: draftForm.targetId, budgetCents: cents, startsOn: draftForm.startsOn, endsOn: draftForm.endsOn };
    start('draft', (a, key, signal, owned) => a.draft(s, input, key, signal, owned));
  };
  const onSaveGoogleDraft = () => {
    const s = scope(), cents = toCents(googleForm.amount), f = googleForm;
    if (!s || cents === null || !f.accountId || !f.startsOn || !f.endsOn || !f.finalUrl.trim()) return invalid('googleDraft', true);
    const input = { accountId: f.accountId, budgetCents: cents, startsOn: f.startsOn, endsOn: f.endsOn, finalUrl: f.finalUrl.trim(),
      headlines: lines(f.headlines), descriptions: lines(f.descriptions), keywords: lines(f.keywords) };
    start('googleDraft', (a, key, signal, owned) => a.googleDraft(s, input, key, signal, owned), true);
  };
  const isGoogle = (ad: SocialAd) => ad.channel === 'GOOGLE_SEARCH';
  const onOperation = (ad: SocialAd, operation: 'CREATE' | 'ACTIVATE' | 'PAUSE') => {
    const s = scope(); if (!s) return;
    start(operation, (a, key, signal, owned) => a.operation(s, ad.adId, { operation, expectedVersion: ad.version }, key, signal, owned), isGoogle(ad));
  };
  const onCancel = (ad: SocialAd) => { const s = scope(); if (s) start('cancel', (a, key, signal, owned) => a.cancel(s, ad.adId, ad.version, key, signal, owned), isGoogle(ad)); };
  const onResolve = (ad: SocialAd, state: 'NOT_CREATED' | 'ACTIVE' | 'PAUSED') => {
    const s = scope(); if (s) start('resolve', (a, key, signal, owned) => a.resolve(s, ad.adId, { state, expectedVersion: ad.version }, key, signal, owned), isGoogle(ad));
  };

  const onConnect = useCallback(async (platform: SocialAccountPlatform) => {
    if (sending.current || !orgId || !schoolId) return;
    sending.current = true; const shown = privacy.current;
    setConnecting(true); setOutcome(null);
    try {
      // A new attempt each time: a lost answer only leaves an unused link that expires by itself.
      const r = await api.connect({ organizationId: orgId, schoolId }, platform, globalThis.crypto.randomUUID(), AbortSignal.timeout(30000),
        () => mounted.current && shown === privacy.current);
      if (shown === privacy.current && mounted.current) navigate(r.authUrl);
    } catch (error) {
      if (shown === privacy.current && mounted.current) {
        const kind = error instanceof SocialError ? error.kind : 'UNKNOWN';
        setOutcome(kind === 'DENIED' || kind === 'NOT_ENABLED' || kind === 'LIMIT' || kind === 'PROVIDER' || kind === 'INVALID' ? kind : 'UNKNOWN');
        setConnecting(false);
      }
    } finally { sending.current = false; }
  }, [api, navigate, orgId, schoolId]);

  const shared = { ads: adsRead, budgetForm, confirming, outcome: actionOutcome, locked: lock !== 'NONE', canRetry: lock === 'KEPT',
    onBudgetForm: (f: BudgetForm) => { if (lock === 'NONE') setBudgetForm(f); }, onSaveBudget,
    onOperation, onCancel, onResolve, onConfirm: (id: string | null) => { if (lock === 'NONE') { setConfirming(id); setActionOutcome(null); } },
    onTryAgain: () => { void send(); } };
  return <div key={shell.phase} data-shell-private="">
    <AdsView language={locale.preferences.language} locale={locale.formattingLocale} waiting={shell.phase === 'IDLE' || shell.phase === 'LOADING'} concealed={shell.phase === 'CONCEALED'}
      hasSchool={!!schoolId} list={list} connecting={connecting} outcome={outcome}
      onRefresh={() => { setMarcusNotice(null); setRefresh((n) => n + 1); }} onConnectMeta={() => { void onConnect('FACEBOOK'); }} onConnectGoogle={() => { void onConnect('GOOGLE_ADS'); }}
      run={{ ...shared, draftForm, onDraftForm: (f) => { if (lock === 'NONE') setDraftForm(f); }, onSaveDraft }}
      google={{ ...shared, form: googleForm, onForm: (f) => { if (lock === 'NONE') setGoogleForm(f); }, onSave: onSaveGoogleDraft }}
      marcus={orgId && schoolId && list.state === 'READY' && adsRead.state === 'READY'
        // Remounted with every ads read: a blur, school change or session end drops its state with the page's.
        ? <MarcusAds key={`${schoolId}:${refresh}`} api={marcus} scope={{ organizationId: orgId, schoolId }} language={locale.preferences.language} locale={locale.formattingLocale}
          boostable={adsRead.boostable} googleAccounts={googleAdsAccounts(list.list).filter(a => a.adsEnabled)} notice={marcusNotice}
          onChanged={(text) => { setMarcusNotice(text); setRefresh((n) => n + 1); }} />
        : undefined} />
  </div>;
}
