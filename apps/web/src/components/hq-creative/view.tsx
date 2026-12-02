import React from 'react';
import { CREATIVE_GENERATION_FORMATS, HQ_CREATIVE_LIMITS, type CreativeAssetView, type HqCreativeAsset, type HqCreativeGeneration, type HqCreativeStudio, type HqMarketingCampaign } from '@hon/contracts';
import { creativeText, isCreativeKey, type CreativeKey } from './copy';
import { avatarText } from './avatars-copy';
import type { HqCreativeReceipt } from './http';
import { resolvable, type RequestDraft, type ResolveDraft } from './model';
import type { MarketingOutcome } from '../hq-marketing/model';
import styles from '../hq-access/hq-access.module.css';

export type CreativeState = { state: 'LOADING' } | { state: 'DENIED' } | { state: 'UNAVAILABLE' } | { state: 'READY'; view: HqCreativeStudio };
export type CreativeDone = 'REQUEST' | 'BUDGET' | 'RESOLVE' | 'DELETE' | 'APPROVE' | 'REJECT';
/** 0718: the one stored result being shown, through a short-lived private link. */
export type AssetViewing = null | { assetId: string; state: 'LOADING' | 'FAILED' | 'STORAGE_OFF' } | { assetId: string; state: 'READY'; view: CreativeAssetView };
export type CreativeOutcome = MarketingOutcome<{ done: CreativeDone; receipt: HqCreativeReceipt }>;
export type CreativeViewProps = Readonly<{ language: string; formattingLocale: string; concealed: boolean; state: CreativeState;
  campaigns: readonly HqMarketingCampaign[]; outcome: CreativeOutcome; locked: boolean; canRetry: boolean; resolving: string | null;
  onRefresh: () => void; onReveal: () => void; onRequest: (d: RequestDraft) => void;
  onResolveOpen: (generationId: string | null) => void; onResolve: (g: HqCreativeGeneration, d: ResolveDraft) => void; onTryAgain: () => void;
  viewing: AssetViewing; onView: (assetId: string | null) => void; onDelete: (assetId: string) => void; onReview: (assetId: string, decision: 'APPROVED' | 'REJECTED') => void }>;

const formatTime = (locale: string, iso: string) => new Intl.DateTimeFormat(locale, { timeZone: 'UTC', dateStyle: 'medium', timeStyle: 'short' }).format(new Date(iso));
const formatMonth = (locale: string, day: string) => new Intl.DateTimeFormat(locale, { timeZone: 'UTC', year: 'numeric', month: 'long' }).format(new Date(`${day}T00:00:00.000Z`));
const n = (locale: string, v: number) => new Intl.NumberFormat(locale).format(v);
type HqRate = HqCreativeStudio['rates'][number];
/** Website rates (0690) pay for school AI website edits only; HQ Creative makes images and video. */
const mediaRates = (rates: readonly HqRate[]) => rates.filter((r): r is HqRate & { mediaKind: 'IMAGE' | 'VIDEO' } => r.mediaKind !== 'WEBSITE');
const stored = (g: HqCreativeGeneration) => g.assets.filter(a => a.origin === 'PROVIDER' && a.stored);
const synthetic = (g: HqCreativeGeneration) => g.assets.filter(a => a.origin === 'SYNTHETIC').length;
const removed = (g: HqCreativeGeneration) => g.assets.filter(a => a.origin === 'PROVIDER' && !a.stored).length;
const tone = (s: HqCreativeGeneration['status']) => s === 'SUCCEEDED' ? 'ready' : s === 'GENERATING' || s === 'UNDER_REVIEW' ? 'waiting' : s === 'RESOLVED_CHARGED' ? 'ready' : 'blocked';

function Facts({ rows }: { rows: readonly [string, React.ReactNode][] }): React.ReactElement {
  return <dl className={styles.facts}>{rows.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>;
}

const DONE_TEXT: Record<CreativeDone, CreativeKey> = { REQUEST: 'created_ok', BUDGET: 'budget_ok', RESOLVE: 'resolve_ok', DELETE: 'delete_ok',
  APPROVE: 'approve_ok', REJECT: 'reject_ok' };

function Outcome({ language, outcome, canRetry, onTryAgain }: { language: string; outcome: CreativeOutcome; canRetry: boolean; onTryAgain: () => void }): React.ReactElement | null {
  if (!outcome) return null;
  const t = (key: CreativeKey) => creativeText(language, key);
  if (outcome.kind === 'SENDING') return <p className={styles.outcome} role="status" data-creative-outcome="sending">{t('sending')}</p>;
  if (outcome.kind === 'DONE') return <p className={styles.outcome} data-tone="ok" role="status" data-creative-outcome="done">
    {t(DONE_TEXT[outcome.receipt.done])}</p>;
  if (outcome.kind === 'UNKNOWN') return <div className={styles.outcome} data-tone="waiting" role="alert" data-creative-outcome="unknown"><p>{t('unknown')}</p>
    {canRetry && <button type="button" className={styles.secondary} onClick={onTryAgain}>{t('tryAgain')}</button>}</div>;
  const key: CreativeKey = outcome.kind === 'CHANGED' ? 'changed' : outcome.kind === 'KEY_REUSED' ? 'keyReused' : outcome.kind === 'DENIED' ? 'deniedCommand'
    : outcome.kind === 'INVALID' ? 'invalidCommand' : outcome.kind === 'GONE' ? 'goneCommand' : outcome.kind === 'LOCAL_INVALID' ? 'localInvalid'
    : outcome.code && isCreativeKey(outcome.code) ? outcome.code : 'refused';
  return <p className={styles.outcome} data-tone="blocked" role="alert" data-creative-outcome={outcome.kind.toLowerCase()} data-creative-code={outcome.kind === 'REFUSED' ? outcome.code ?? '' : undefined}>{t(key)}</p>;
}

/** 0702 (owner, 2026-11-28): a month the HQ owner has not set has no monthly limit; the server records it at the top cap. */
const unlimited = (cap: number | null) => cap === null || cap >= HQ_CREATIVE_LIMITS.maxCap;

function RequestForm({ language, view, campaigns, locked, onRequest }: { language: string; view: HqCreativeStudio; campaigns: readonly HqMarketingCampaign[];
  locked: boolean; onRequest: (d: RequestDraft) => void }): React.ReactElement {
  const t = (key: CreativeKey, vars?: Record<string, string>) => creativeText(language, key, vars);
  const off = view.provider !== 'CONNECTED' || mediaRates(view.rates).length === 0;
  const submit = (e: React.FormEvent<HTMLFormElement>) => { e.preventDefault(); const f = new FormData(e.currentTarget), v = (k: string) => String(f.get(k) ?? '');
    onRequest({ operationCode: v('operationCode'), units: v('units'), format: v('format'), prompt: v('prompt'), campaignId: v('campaignId') }); };
  return <form className={styles.form} onSubmit={submit} aria-labelledby="hq-cs-request" data-creative-request-form="">
    <h3 id="hq-cs-request">{t('requestTitle')}</h3>
    {off && <p className={styles.meta} data-creative-requests-off="">{t('requestsOff')}</p>}
    <fieldset className={styles.fields} disabled={locked || off}>
      <label htmlFor="hq-cs-op">{t('operation')}</label>
      <select id="hq-cs-op" name="operationCode">{mediaRates(view.rates).map(r => <option key={r.operationCode} value={r.operationCode}>
        {t('rateLine', { name: r.displayName, credits: String(r.creditsPerUnit), unit: t(r.billingUnit), max: String(r.maxUnitsPerRequest) })}</option>)}</select>
      <div className={styles.pair}>
        <div><label htmlFor="hq-cs-units">{t('units')}</label><input id="hq-cs-units" name="units" required inputMode="numeric" defaultValue="1" autoComplete="off"/></div>
        <div><label htmlFor="hq-cs-format">{t('format')}</label>
          <select id="hq-cs-format" name="format" defaultValue="SQUARE">{CREATIVE_GENERATION_FORMATS.map(f => <option key={f} value={f}>{t(f)}</option>)}</select></div>
      </div>
      <label htmlFor="hq-cs-campaign">{t('campaign')}</label>
      <select id="hq-cs-campaign" name="campaignId" defaultValue=""><option value="">{t('noCampaign')}</option>
        {campaigns.map(c => <option key={c.campaignId} value={c.campaignId}>{`${c.code} · ${c.name}`}</option>)}</select>
      <label htmlFor="hq-cs-prompt">{t('prompt')}</label>
      <textarea id="hq-cs-prompt" name="prompt" required rows={4} maxLength={1000} aria-describedby="hq-cs-prompt-help"/>
      <p id="hq-cs-prompt-help" className={styles.meta}>{t('promptHelp')}</p>
    </fieldset>
    <div className={styles.actions}><button type="submit" className={styles.primary} disabled={locked || off}>{t('submitRequest')}</button></div>
  </form>;
}

function ResolveForm({ language, g, locked, onResolve, onCancel }: { language: string; g: HqCreativeGeneration; locked: boolean;
  onResolve: (d: ResolveDraft) => void; onCancel: () => void }): React.ReactElement {
  const t = (key: CreativeKey) => creativeText(language, key), id = `hq-cs-r-${g.generationId}`;
  const submit = (e: React.FormEvent<HTMLFormElement>) => { e.preventDefault(); const f = new FormData(e.currentTarget), v = (k: string) => String(f.get(k) ?? '');
    onResolve({ resolution: v('resolution'), finalUnits: v('finalUnits'), evidenceReference: v('evidenceReference') }); };
  return <form className={styles.form} onSubmit={submit} aria-labelledby={`${id}-t`} data-creative-resolve-form={g.generationId}>
    <h4 id={`${id}-t`}>{t('resolveTitle')}</h4>
    <fieldset className={styles.fields} disabled={locked}>
      <label htmlFor={`${id}-res`}>{t('resolution')}</label>
      <select id={`${id}-res`} name="resolution" defaultValue="NOT_CHARGED"><option value="NOT_CHARGED">{t('resolveNotCharged')}</option>
        <option value="SUCCEEDED">{t('resolveSucceeded')}</option></select>
      <label htmlFor={`${id}-units`}>{t('finalUnits')}</label>
      <input id={`${id}-units`} name="finalUnits" inputMode="numeric" autoComplete="off"/>
      <label htmlFor={`${id}-ev`}>{t('evidence')}</label>
      <input id={`${id}-ev`} name="evidenceReference" required maxLength={200} autoComplete="off"/>
    </fieldset>
    <div className={styles.actions}><button type="submit" className={styles.primary} disabled={locked}>{t('saveResolve')}</button>
      <button type="button" className={styles.secondary} disabled={locked} onClick={onCancel}>{t('cancel')}</button></div>
  </form>;
}

const REVIEW_TEXT: Record<HqCreativeAsset['review'], CreativeKey> = { NOT_REQUIRED: 'review_NOT_REQUIRED', PENDING: 'review_PENDING',
  APPROVED: 'review_APPROVED', REJECTED: 'review_REJECTED' };
const reviewTone = (r: HqCreativeAsset['review']) => r === 'APPROVED' ? 'ready' : r === 'REJECTED' ? 'blocked' : 'waiting';

/** 0718: one real provider result HON stored. Show opens a 5-minute private link; approve, reject and delete are human commands. */
function StoredAsset({ language, asset, viewing, canManage, locked, onView, onDelete, onReview }: { language: string; asset: HqCreativeAsset;
  viewing: AssetViewing; canManage: boolean; locked: boolean; onView: (assetId: string | null) => void; onDelete: (assetId: string) => void;
  onReview: (assetId: string, decision: 'APPROVED' | 'REJECTED') => void }): React.ReactElement {
  const t = (key: CreativeKey, vars?: Record<string, string>) => creativeText(language, key, vars);
  const [confirming, setConfirming] = React.useState(false);
  const mine = viewing?.assetId === asset.assetId ? viewing : null;
  const label = t(asset.mediaType.startsWith('video/') ? 'assetVideo' : 'assetImage', { n: String(asset.ordinal) });
  return <li className={styles.meta} data-creative-asset={asset.assetId} data-creative-review={asset.review}>
    <div className={styles.cardHead}><span>{label}</span>
      <span className={styles.status} data-tone={reviewTone(asset.review)}>{t(REVIEW_TEXT[asset.review])}</span></div>
    {mine?.state === 'LOADING' && <p role="status">{t('assetOpening')}</p>}
    {mine?.state === 'FAILED' && <p role="alert">{t('assetOpenFailed')}</p>}
    {mine?.state === 'STORAGE_OFF' && <p role="alert">{t('assetStorageOff')}</p>}
    {mine?.state === 'READY' && (mine.view.mediaType === 'video/mp4'
      ? <video src={mine.view.url} controls preload="metadata" style={{ maxWidth: '100%', maxHeight: 360 }} aria-label={label} data-creative-asset-media=""/>
      : <img src={mine.view.url} alt={label} referrerPolicy="no-referrer" style={{ maxWidth: '100%', maxHeight: 360 }} data-creative-asset-media=""/>)}
    <div className={styles.actions}>
      {mine ? <button type="button" className={styles.secondary} onClick={() => onView(null)}>{t('assetHide')}</button>
        : <button type="button" className={styles.secondary} onClick={() => onView(asset.assetId)}>{t('assetShow')}</button>}
      {canManage && asset.review === 'PENDING' && <>
        <button type="button" className={styles.primary} disabled={locked} onClick={() => onReview(asset.assetId, 'APPROVED')}>{t('assetApprove')}</button>
        <button type="button" className={styles.secondary} disabled={locked} onClick={() => onReview(asset.assetId, 'REJECTED')}>{t('assetReject')}</button></>}
      {canManage && (confirming
        ? <><button type="button" className={styles.danger} disabled={locked} onClick={() => { setConfirming(false); onDelete(asset.assetId); }}>{t('assetDeleteConfirm')}</button>
          <button type="button" className={styles.secondary} disabled={locked} onClick={() => setConfirming(false)}>{t('cancel')}</button></>
        : <button type="button" className={styles.secondary} disabled={locked} onClick={() => setConfirming(true)}>{t('assetDelete')}</button>)}
    </div>
    {confirming && <p>{t('assetDeleteHelp')}</p>}
  </li>;
}

/** Presentation only. Every fact comes from the verified server answer. */
export function HqCreativeView(props: CreativeViewProps): React.ReactElement {
  const { language, formattingLocale: loc, concealed, state, locked } = props;
  const t = (key: CreativeKey, vars?: Record<string, string>) => creativeText(language, key, vars);
  const head = <header className={styles.head}>
    <div><h1>{t('title')}</h1><p className={styles.intro}>{t('intro')}</p><p className={styles.meta}><a href="/hq/marketing">{t('back')}</a></p></div>
    {!concealed && <button type="button" className={styles.secondary} disabled={state.state === 'LOADING'} onClick={props.onRefresh}>{t('refresh')}</button>}
  </header>;
  if (concealed) return <section className={styles.access} data-hq-creative="concealed">{head}
    <div className={styles.notice} role="status"><p>{t('concealed')}</p><button type="button" className={styles.secondary} onClick={props.onReveal}>{t('reveal')}</button></div></section>;
  if (state.state !== 'READY') return <section className={styles.access} data-hq-creative={state.state.toLowerCase()} aria-busy={state.state === 'LOADING'}>{head}
    <p className={styles.notice} role="status">{t(state.state === 'LOADING' ? 'loading' : state.state === 'DENIED' ? 'denied' : 'unavailable')}</p></section>;
  const v = state.view, b = v.budget;
  return <section className={styles.access} data-hq-creative="ready">{head}
    <p className={styles.meta}>{t('viewer', { name: v.viewer.displayName })}{v.viewer.canManage ? '' : ` ${t('readOnly')}`}</p>
    <aside className={styles.card} data-hq-designs-link="" aria-labelledby="hq-cs-designs"><h2 id="hq-cs-designs">{t('designsTitle')}</h2>
      <p className={styles.meta}>{t('designsBody')}</p><p><a className={styles.primary} style={{ display: 'inline-flex', alignItems: 'center', textDecoration: 'none' }} href="/hq/marketing/creative/designs">{t('designsLink')}</a></p></aside>
    <aside className={styles.card} data-hq-avatars-link="" aria-labelledby="hq-cs-avatars"><h2 id="hq-cs-avatars">{avatarText(language, 'linkTitle')}</h2>
      <p className={styles.meta}>{avatarText(language, 'linkBody')}</p><p><a className={styles.primary} style={{ display: 'inline-flex', alignItems: 'center', textDecoration: 'none' }} href="/hq/marketing/creative/avatars">{avatarText(language, 'link')}</a></p></aside>
    <p className={styles.notice} data-creative-provider={v.provider}>{t(v.provider === 'CONNECTED' ? 'providerOn' : 'providerOff')}</p>
    <h2>{t('budgetTitle', { month: formatMonth(loc, b.periodStart) })}</h2>
    <p className={styles.meta}>{t('budgetSeparate')}</p>
    {unlimited(b.creditCap) ? <><p className={styles.notice} data-creative-budget="unlimited">{t('noBudget')}</p>
      <Facts rows={[[t('used'), n(loc, b.usedCredits)], [t('held'), n(loc, b.heldCredits)], [t('inProgress'), String(b.inProgress)]]}/></> : b.creditCap !== null && <>
      <div data-creative-budget="set"><Facts rows={[[t('cap'), n(loc, b.creditCap)], [t('used'), n(loc, b.usedCredits)], [t('held'), n(loc, b.heldCredits)],
        [t('available'), n(loc, b.availableCredits)], [t('inProgress'), String(b.inProgress)], [t('setBy'), b.setBy?.displayName ?? '']]}/></div>
      <meter min={0} max={Math.max(b.creditCap, 1)} value={b.usedCredits + b.heldCredits} aria-label={t('used')} style={{ width: '100%' }}/></>}
    <Outcome language={language} outcome={props.outcome} canRetry={props.canRetry} onTryAgain={props.onTryAgain}/>
    {!unlimited(b.creditCap) && v.budgetHistory.length > 0 && <><h3>{t('history')}</h3><ul className={styles.list} data-creative-history="">
      {v.budgetHistory.map(h => <li key={`${h.periodStart}-${h.version}`} className={styles.meta}>{t(h.previousCap === null ? 'historyFirst' : 'historyRow',
        { month: formatMonth(loc, h.periodStart), cap: n(loc, h.creditCap), prev: h.previousCap === null ? '' : n(loc, h.previousCap), name: h.actor.displayName, reason: h.reason })}</li>)}</ul></>}
    {v.rates.length === 0 && <p className={styles.meta}>{t('noRates')}</p>}
    {v.viewer.canManage && <RequestForm language={language} view={v} campaigns={props.campaigns} locked={locked} onRequest={props.onRequest}/>}
    <h2>{t('listTitle')}</h2>
    {v.generations.length === 0 ? <p className={styles.notice}>{t('none')}</p> : <ul className={styles.list} aria-label={t('listTitle')}>
      {v.generations.map(g => <li key={g.generationId} className={styles.card} data-creative-generation={g.generationId}>
        <div className={styles.cardHead}><h3>{v.rates.find(r => r.operationCode === g.operationCode)?.displayName ?? g.operationCode}</h3>
          <span className={styles.status} data-tone="waiting">{t(g.format)}</span>
          <span className={styles.status} data-tone={tone(g.status)} data-creative-status={g.status}>{t(g.status)}</span></div>
        <p className={styles.meta}>{g.prompt}</p>
        {g.failureReason && <p className={styles.meta}>{t(g.failureReason)}</p>}
        <Facts rows={[[t('units'), String(g.units)], [t('reserved'), n(loc, g.reservedCredits)], [t('charged'), g.chargedCredits === null ? '—' : n(loc, g.chargedCredits)],
          [t('campaign'), g.campaign ? g.campaign.code : t('noCampaign')], [t('requestedBy'), g.requestedBy.displayName], [t('created'), `${formatTime(loc, g.createdAt)} UTC`],
          ...(synthetic(g) ? [[t('results'), t('resultsLine', { count: String(synthetic(g)) })] as [string, string]] : []),
          ...(removed(g) ? [[t('deletedResults'), t('deletedLine', { count: String(removed(g)) })] as [string, string]] : [])]}/>
        {stored(g).length > 0 && <ul className={styles.list} aria-label={t('results')} data-creative-assets="">{stored(g).map(a => <StoredAsset key={a.assetId}
          language={language} asset={a} viewing={props.viewing} canManage={v.viewer.canManage} locked={locked} onView={props.onView} onDelete={props.onDelete}
          onReview={props.onReview}/>)}</ul>}
        {v.viewer.isOwner && resolvable(g, v.asOf) && (props.resolving === g.generationId
          ? <ResolveForm language={language} g={g} locked={locked} onResolve={(d) => props.onResolve(g, d)} onCancel={() => props.onResolveOpen(null)}/>
          : <div className={styles.actions}><button type="button" className={styles.secondary} disabled={locked} onClick={() => props.onResolveOpen(g.generationId)}>{t('resolveTitle')}</button></div>)}
      </li>)}
    </ul>}
    <p className={styles.meta}>{t('asOf', { time: formatTime(loc, v.asOf) })}</p>
  </section>;
}
