'use client';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { CREATIVE_AVATAR_STYLES, CREATIVE_AVATAR_VIDEO_LIMITS, CREATIVE_GENERATION_FORMATS, HQ_CREATIVE_AVATAR_LIMITS, validateHqCreativeAvatarInput,
  validateHqCreativeAvatarVideoInput, type CreativeAssetView, type HqCreativeAvatarInput, type HqCreativeAvatarList, type HqCreativeAvatarReceipt,
  type HqCreativeAvatarVideoInput, type HqCreativeAvatarVideoReceipt, type HqCreativeGeneration } from '@hon/contracts';
import { useLocale } from '../localization/provider';
import { MarketingError } from '../hq-marketing/http';
import { useConcealment, useMarketingCommand, type MarketingOutcome } from '../hq-marketing/model';
import { creativeApi, type CreativeApi } from './http';
import { avatarText, isAvatarKey, type AvatarKey } from './avatars-copy';
import { creativeText, isCreativeKey } from './copy';
import { twinText } from './twins-copy';
import styles from '../hq-access/hq-access.module.css';

export type AvatarDraft = Readonly<{ name: string; style: string; description: string }>;
export type AvatarVideoDraft = Readonly<{ avatarId: string; script: string; seconds: string; format: string }>;
const text = (s: string) => s.replace(/\r\n?/g, '\n').trim();
/** The look form as a closed request, or null when it is not one. */
export function avatarInputFrom(d: AvatarDraft): HqCreativeAvatarInput | null {
  try { return validateHqCreativeAvatarInput({ name: d.name.replace(/\s+/g, ' ').trim(), style: d.style, description: text(d.description) }); } catch { return null; }
}
/** The video form as a closed request, or null when it is not one. Seconds must be a whole number in range. */
export function avatarVideoInputFrom(d: AvatarVideoDraft): HqCreativeAvatarVideoInput | null {
  const t = d.seconds.trim();
  if (!/^\d{1,3}$/.test(t)) return null;
  try { return validateHqCreativeAvatarVideoInput({ avatarId: d.avatarId, script: text(d.script), seconds: Number(t), format: d.format }); } catch { return null; }
}

export type AvatarDone = 'AVATAR' | 'VIDEO';
export type AvatarCommandReceipt = { done: AvatarDone; receipt: HqCreativeAvatarReceipt | HqCreativeAvatarVideoReceipt };
export type AvatarsState = { state: 'LOADING' } | { state: 'DENIED' } | { state: 'UNAVAILABLE' } | { state: 'READY'; list: HqCreativeAvatarList; asOf: string };
export type AvatarViewing = null | { assetId: string; state: 'LOADING' | 'FAILED' | 'STORAGE_OFF' } | { assetId: string; state: 'READY'; view: CreativeAssetView };

const formatTime = (locale: string, iso: string) => new Intl.DateTimeFormat(locale, { timeZone: 'UTC', dateStyle: 'medium', timeStyle: 'short' }).format(new Date(iso));
const n = (locale: string, v: number) => new Intl.NumberFormat(locale).format(v);
const tone = (s: string) => s === 'READY' ? 'ready' : s === 'NOT_CREATED' ? 'blocked' : 'waiting';
const storedAssets = (g: HqCreativeGeneration) => g.assets.filter(a => a.origin === 'PROVIDER' && a.stored);

function Outcome({ language, outcome, canRetry, onTryAgain }: { language: string; outcome: MarketingOutcome<AvatarCommandReceipt>; canRetry: boolean; onTryAgain: () => void }): React.ReactElement | null {
  if (!outcome) return null;
  const t = (key: AvatarKey) => avatarText(language, key);
  if (outcome.kind === 'SENDING') return <p className={styles.outcome} role="status" data-avatar-outcome="sending">{t('sending')}</p>;
  if (outcome.kind === 'DONE') return <p className={styles.outcome} data-tone="ok" role="status" data-avatar-outcome="done">{t(outcome.receipt.done === 'AVATAR' ? 'createdOk' : 'videoOk')}</p>;
  if (outcome.kind === 'UNKNOWN') return <div className={styles.outcome} data-tone="waiting" role="alert" data-avatar-outcome="unknown"><p>{t('unknown')}</p>
    {canRetry && <button type="button" className={styles.secondary} onClick={onTryAgain}>{t('tryAgain')}</button>}</div>;
  const code = outcome.kind === 'REFUSED' ? outcome.code : null;
  const words = outcome.kind === 'CHANGED' ? t('changed') : outcome.kind === 'KEY_REUSED' ? t('keyReused') : outcome.kind === 'DENIED' ? t('deniedCommand')
    : outcome.kind === 'INVALID' ? t('invalidCommand') : outcome.kind === 'GONE' ? t('goneCommand') : outcome.kind === 'LOCAL_INVALID' ? t('localInvalid')
    : code && isAvatarKey(code) ? t(code) : code && isCreativeKey(code) ? creativeText(language, code) : t('refused');
  return <p className={styles.outcome} data-tone="blocked" role="alert" data-avatar-outcome={outcome.kind.toLowerCase()} data-avatar-code={code ?? undefined}>{words}</p>;
}

/** One stored result: Show opens a 5-minute private link, the same one Creative Studio uses. */
function Stored({ language, g, viewing, onView, label }: { language: string; g: HqCreativeGeneration; viewing: AvatarViewing; onView: (id: string | null) => void; label: string }): React.ReactElement | null {
  const t = (key: AvatarKey) => avatarText(language, key);
  const asset = storedAssets(g)[0];
  if (!asset) return null;
  const mine = viewing?.assetId === asset.assetId ? viewing : null;
  return <div data-avatar-asset={asset.assetId}>
    {mine?.state === 'LOADING' && <p role="status">{t('opening')}</p>}
    {mine?.state === 'FAILED' && <p role="alert">{t('openFailed')}</p>}
    {mine?.state === 'STORAGE_OFF' && <p role="alert">{t('storageOff')}</p>}
    {mine?.state === 'READY' && (mine.view.mediaType === 'video/mp4'
      ? <video src={mine.view.url} controls preload="metadata" style={{ maxWidth: '100%', maxHeight: 360 }} aria-label={label}/>
      : <img src={mine.view.url} alt={label} referrerPolicy="no-referrer" style={{ maxWidth: '100%', maxHeight: 360 }}/>)}
    <div className={styles.actions}>{mine ? <button type="button" className={styles.secondary} onClick={() => onView(null)}>{t('hide')}</button>
      : <button type="button" className={styles.secondary} onClick={() => onView(asset.assetId)}>{t('show')}</button>}</div>
  </div>;
}

/**
 * 0723 HQ avatars: HON's own presenter looks and talking videos. The server decides HQ marketing authority, the price, the
 * provider and every limit; this page only sends a typed request with a fresh key and shows the verified answer.
 */
export function HqAvatars({ api = creativeApi }: { api?: CreativeApi }): React.ReactElement {
  const { preferences, formattingLocale: loc } = useLocale();
  const [state, setState] = useState<AvatarsState>({ state: 'LOADING' });
  const [refresh, setRefresh] = useState(0);
  const [viewing, setViewing] = useState<AvatarViewing>(null);
  const viewAbort = useRef<AbortController | null>(null), generation = useRef(0), mounted = useRef(false), dropRef = useRef<() => void>(() => {});
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; generation.current++; viewAbort.current?.abort(); }; }, []);
  const { concealed, privacy, reveal } = useConcealment(() => { generation.current++; dropRef.current(); viewAbort.current?.abort(); setViewing(null); setState({ state: 'LOADING' }); });
  const command = useMarketingCommand<AvatarCommandReceipt>(privacy, useCallback(() => setRefresh(r => r + 1), []));
  dropRef.current = command.drop;

  useEffect(() => {
    if (concealed) return;
    const current = ++generation.current, shown = privacy.current;
    const owned = () => mounted.current && current === generation.current && shown === privacy.current;
    const abort = new AbortController();
    setState(prior => prior.state === 'READY' ? prior : { state: 'LOADING' });
    api.avatars(AbortSignal.any([abort.signal, AbortSignal.timeout(15000)]), owned).then(
      list => { if (owned()) setState({ state: 'READY', list, asOf: new Date().toISOString() }); },
      error => {
        if (!owned() || abort.signal.aborted) return;
        if (error instanceof MarketingError && error.kind === 'DENIED') { dropRef.current(); setState({ state: 'DENIED' }); } else setState({ state: 'UNAVAILABLE' });
      });
    return () => abort.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api, refresh, concealed]);

  const onView = useCallback((assetId: string | null) => {
    viewAbort.current?.abort();
    if (assetId === null) { setViewing(null); return; }
    const abort = new AbortController(), shown = privacy.current, current = generation.current;
    viewAbort.current = abort;
    const owned = () => mounted.current && !abort.signal.aborted && shown === privacy.current && current === generation.current;
    setViewing({ assetId, state: 'LOADING' });
    api.viewAsset(assetId, AbortSignal.any([abort.signal, AbortSignal.timeout(15000)]), owned).then(
      view => { if (owned()) setViewing({ assetId, state: 'READY', view }); },
      error => { if (owned()) setViewing({ assetId, state: error instanceof MarketingError && error.code === 'CREATIVE_STORAGE_NOT_CONNECTED' ? 'STORAGE_OFF' : 'FAILED' }); });
  }, [api, privacy]);

  const { start, local } = command;
  const onCreate = useCallback((d: AvatarDraft) => {
    const input = avatarInputFrom(d);
    if (!input) { local(); return; }
    start(async (key, signal, owned) => ({ done: 'AVATAR', receipt: await api.createAvatar(input, key, signal, owned) }));
  }, [api, start, local]);
  const onVideo = useCallback((d: AvatarVideoDraft) => {
    const input = avatarVideoInputFrom(d);
    if (!input) { local(); return; }
    start(async (key, signal, owned) => ({ done: 'VIDEO', receipt: await api.createAvatarVideo(input, key, signal, owned) }));
  }, [api, start, local]);
  return <HqAvatarsView language={preferences.language} formattingLocale={loc} concealed={concealed} state={state} outcome={command.outcome} locked={command.locked}
    canRetry={command.canRetry} viewing={viewing} onRefresh={() => setRefresh(r => r + 1)} onReveal={reveal} onCreate={onCreate} onVideo={onVideo}
    onTryAgain={command.tryAgain} onView={onView}/>;
}

export type AvatarsViewProps = Readonly<{ language: string; formattingLocale: string; concealed: boolean; state: AvatarsState;
  outcome: MarketingOutcome<AvatarCommandReceipt>; locked: boolean; canRetry: boolean; viewing: AvatarViewing; onRefresh: () => void; onReveal: () => void;
  onCreate: (d: AvatarDraft) => void; onVideo: (d: AvatarVideoDraft) => void; onTryAgain: () => void; onView: (assetId: string | null) => void }>;

/** Presentation only. Every fact comes from the verified server answer. */
export function HqAvatarsView(props: AvatarsViewProps): React.ReactElement {
  const { language, formattingLocale: loc, concealed, state, locked, viewing, onView } = props;
  const t = (key: AvatarKey, vars?: Record<string, string>) => avatarText(language, key, vars);
  const createAvatar = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault(); const f = new FormData(e.currentTarget), v = (k: string) => String(f.get(k) ?? '');
    props.onCreate({ name: v('name'), style: v('style'), description: v('description') });
  };
  const createVideo = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault(); const f = new FormData(e.currentTarget), v = (k: string) => String(f.get(k) ?? '');
    props.onVideo({ avatarId: v('avatarId'), script: v('script'), seconds: v('seconds'), format: v('format') });
  };
  const head = <header className={styles.head}>
    <div><h1>{t('title')}</h1><p className={styles.intro}>{t('intro')}</p><p className={styles.meta}><a href="/hq/marketing/creative">{t('back')}</a></p></div>
    {!concealed && <button type="button" className={styles.secondary} disabled={state.state === 'LOADING'} onClick={props.onRefresh}>{t('refresh')}</button>}
  </header>;
  if (concealed) return <section className={styles.access} data-hq-avatars="concealed">{head}
    <div className={styles.notice} role="status"><p>{t('concealed')}</p><button type="button" className={styles.secondary} onClick={props.onReveal}>{t('reveal')}</button></div></section>;
  if (state.state !== 'READY') return <section className={styles.access} data-hq-avatars={state.state.toLowerCase()} aria-busy={state.state === 'LOADING'}>{head}
    <p className={styles.notice} role="status">{t(state.state === 'LOADING' ? 'loading' : state.state === 'DENIED' ? 'denied' : 'unavailable')}</p></section>;

  const { list } = state, off = list.provider !== 'CONNECTED';
  const ready = list.avatars.filter(a => a.status === 'READY');
  const live = list.avatars.filter(a => a.status !== 'NOT_CREATED').length;
  const nameOf = (id: string) => list.avatars.find(a => a.avatarId === id)?.name ?? '';
  return <section className={styles.access} data-hq-avatars="ready">{head}
    <p className={styles.notice} data-avatar-provider={list.provider}>{t(off ? 'providerOff' : 'providerOn')}</p>
    <aside className={styles.card} data-hq-twins-link="" aria-labelledby="hq-av-twin"><h2 id="hq-av-twin">{twinText(language, 'linkTitle')}</h2>
      <p className={styles.meta}>{twinText(language, 'linkBody')}</p><p><a className={styles.secondary} style={{ display: 'inline-flex', alignItems: 'center', textDecoration: 'none' }} href="/hq/marketing/creative/twins">{twinText(language, 'link')}</a></p></aside>
    <Outcome language={language} outcome={props.outcome} canRetry={props.canRetry} onTryAgain={props.onTryAgain}/>
    <form className={styles.form} onSubmit={createAvatar} aria-labelledby="hq-av-create" data-avatar-create-form="">
      <h2 id="hq-av-create">{t('createTitle')}</h2>
      <p className={styles.meta} data-avatar-count="">{t('count', { n: String(live), max: String(HQ_CREATIVE_AVATAR_LIMITS.maxLive) })}</p>
      <fieldset className={styles.fields} disabled={locked || off}>
        <label htmlFor="hq-av-name">{t('name')}</label><input id="hq-av-name" name="name" required maxLength={40} autoComplete="off"/>
        <label htmlFor="hq-av-style">{t('style')}</label>
        <select id="hq-av-style" name="style" defaultValue="REALISTIC">{CREATIVE_AVATAR_STYLES.map(s => <option key={s} value={s}>{t(s)}</option>)}</select>
        <label htmlFor="hq-av-desc">{t('describe')}</label>
        <textarea id="hq-av-desc" name="description" required rows={4} maxLength={1000} aria-describedby="hq-av-desc-help"/>
        <p id="hq-av-desc-help" className={styles.meta}>{t('describeHelp')}</p>
      </fieldset>
      <div className={styles.actions}><button type="submit" className={styles.primary} disabled={locked || off}>{t('createButton')}</button></div>
    </form>
    <form className={styles.form} onSubmit={createVideo} aria-labelledby="hq-av-video" data-avatar-video-form="">
      <h2 id="hq-av-video">{t('videoTitle')}</h2>
      {ready.length === 0 ? <p className={styles.meta} data-avatar-needs-ready="">{t('needsReady')}</p> : <>
        <fieldset className={styles.fields} disabled={locked || off}>
          <label htmlFor="hq-av-pick">{t('videoAvatar')}</label>
          <select id="hq-av-pick" name="avatarId">{ready.map(a => <option key={a.avatarId} value={a.avatarId}>{a.name}</option>)}</select>
          <label htmlFor="hq-av-script">{t('script')}</label>
          <textarea id="hq-av-script" name="script" required rows={4} maxLength={1000} aria-describedby="hq-av-script-help"/>
          <p id="hq-av-script-help" className={styles.meta}>{t('scriptHelp')}</p>
          <div className={styles.pair}>
            <div><label htmlFor="hq-av-seconds">{t('seconds', { min: String(CREATIVE_AVATAR_VIDEO_LIMITS.minSeconds), max: String(CREATIVE_AVATAR_VIDEO_LIMITS.maxSeconds) })}</label>
              <input id="hq-av-seconds" name="seconds" required inputMode="numeric" defaultValue="15" autoComplete="off"/></div>
            <div><label htmlFor="hq-av-format">{t('format')}</label>
              <select id="hq-av-format" name="format" defaultValue="PORTRAIT">{CREATIVE_GENERATION_FORMATS.map(f => <option key={f} value={f}>{t(f)}</option>)}</select></div>
          </div>
        </fieldset>
        <div className={styles.actions}><button type="submit" className={styles.primary} disabled={locked || off}>{t('videoButton')}</button></div></>}
    </form>
    <h2>{t('looksTitle')}</h2>
    {list.avatars.length === 0 ? <p className={styles.notice}>{t('looksNone')}</p> : <ul className={styles.list} aria-label={t('looksTitle')}>
      {list.avatars.map(a => <li key={a.avatarId} className={styles.card} data-avatar={a.avatarId} data-avatar-status={a.status}>
        <div className={styles.cardHead}><h3>{a.name}</h3><span className={styles.status} data-tone="waiting">{t(a.style)}</span>
          <span className={styles.status} data-tone={tone(a.status)}>{t(a.status)}</span></div>
        <p className={styles.meta}>{a.description}</p>
        <p className={styles.meta}>{t('createdBy', { name: a.createdBy.displayName, date: formatTime(loc, a.createdAt) })} · {a.generation.chargedCredits === null
          ? t('reserved', { n: n(loc, a.generation.reservedCredits) }) : t('charged', { n: n(loc, a.generation.chargedCredits) })}</p>
        <Stored language={language} g={a.generation} viewing={viewing} onView={onView} label={a.name}/>
      </li>)}</ul>}
    <h2>{t('videosTitle')}</h2>
    {list.videos.length === 0 ? <p className={styles.notice}>{t('videosNone')}</p> : <ul className={styles.list} aria-label={t('videosTitle')}>
      {list.videos.map(v => <li key={v.videoId} className={styles.card} data-avatar-video={v.videoId} data-avatar-status={v.status}>
        <div className={styles.cardHead}><h3>{t('by', { name: nameOf(v.avatarId) })}</h3><span className={styles.status} data-tone="waiting">{t(v.format)}</span>
          <span className={styles.status} data-tone={tone(v.status)}>{t(v.status)}</span></div>
        <p className={styles.meta}>{v.script}</p>
        <p className={styles.meta}>{t('secondsLine', { n: String(v.seconds) })} · {t('createdBy', { name: v.createdBy.displayName, date: formatTime(loc, v.createdAt) })} · {v.generation.chargedCredits === null
          ? t('reserved', { n: n(loc, v.generation.reservedCredits) }) : t('charged', { n: n(loc, v.generation.chargedCredits) })}</p>
        <Stored language={language} g={v.generation} viewing={viewing} onView={onView} label={t('by', { name: nameOf(v.avatarId) })}/>
      </li>)}</ul>}
    <p className={styles.meta}>{t('asOf', { time: formatTime(loc, state.asOf) })}</p>
  </section>;
}
