'use client';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { HQ_CREATIVE_TWIN_CONSENT_VERSION, HQ_CREATIVE_TWIN_LIMITS, validateHqCreativeTwinInput, type HqCreativeTwinDeleted, type HqCreativeTwinInput,
  type HqCreativeTwinMediaKind, type HqCreativeTwinReceipt, type HqCreativeTwinRecords } from '@hon/contracts';
import { useLocale } from '../localization/provider';
import { MarketingError } from '../hq-marketing/http';
import { useConcealment, useMarketingCommand, type MarketingOutcome } from '../hq-marketing/model';
import { creativeApi, type CreativeApi } from './http';
import { encodeTwinWav, monoOf, toBase64 } from './twin-media';
import { isTwinKey, twinText, type TwinKey } from './twins-copy';
import styles from '../hq-access/hq-access.module.css';

/** A recording shorter than this is refused here, before anything is sent. */
export const TWIN_MIN_SECONDS = 8;
export type TwinPhoto = Readonly<{ data: string; contentType: 'image/jpeg'; bytes: number }>;
export type TwinRecording = Readonly<{ data: string; seconds: number; url: string }>;
export type TwinDraft = Readonly<{ name: string; signatureName: string; ownLikeness: boolean; ownVoice: boolean; adult: boolean; marketingUse: boolean;
  photo: TwinPhoto | null; recording: TwinRecording | null; transcript: string }>;

/** The form as a closed request, or null when it is not one (every consent ticked, a typed name, a photo and 8+ seconds of voice). */
export function twinInputFrom(d: TwinDraft): HqCreativeTwinInput | null {
  if (!d.photo || !d.recording || d.recording.seconds < TWIN_MIN_SECONDS || !d.ownLikeness || !d.ownVoice || !d.adult || !d.marketingUse) return null;
  try {
    return validateHqCreativeTwinInput({ consentVersion: HQ_CREATIVE_TWIN_CONSENT_VERSION, ownLikeness: true, ownVoice: true, adult: true, marketingUse: true,
      signatureName: d.signatureName.replace(/\s+/g, ' ').trim(), name: d.name.replace(/\s+/g, ' ').trim(), photoContentType: d.photo.contentType,
      voiceTranscript: d.transcript, photo: d.photo.data, voice: d.recording.data });
  } catch { return null; }
}

/** Re-draw the chosen picture as a JPEG of at most 1024 px: drops every embedded detail (location, camera) and keeps it under 512 KiB. */
async function preparePhoto(file: File): Promise<TwinPhoto> {
  const bitmap = await createImageBitmap(file);
  for (const [edge, quality] of [[1024, 0.85], [768, 0.8], [512, 0.75]] as const) {
    const scale = Math.min(1, edge / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(bitmap.width * scale)); canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    canvas.getContext('2d')!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/jpeg', quality));
    if (blob && blob.size <= HQ_CREATIVE_TWIN_LIMITS.photoMaxBytes && blob.size >= HQ_CREATIVE_TWIN_LIMITS.photoMinBytes) {
      return { data: toBase64(new Uint8Array(await blob.arrayBuffer())), contentType: 'image/jpeg', bytes: blob.size };
    }
  }
  throw new Error('photo');
}

type RecorderState = { state: 'IDLE' } | { state: 'RECORDING'; seconds: number } | { state: 'FAILED' } | { state: 'TOO_SHORT' };
/** Microphone -> MediaRecorder -> decoded -> 16 kHz mono WAV. Stops by itself at the recording limit. */
function useTwinRecorder(onDone: (r: TwinRecording) => void) {
  const [state, setState] = useState<RecorderState>({ state: 'IDLE' });
  const stopRef = useRef<() => void>(() => {}), discard = useRef(false);
  useEffect(() => () => { discard.current = true; stopRef.current(); }, []);
  const start = useCallback(async () => {
    let stream: MediaStream;
    try { stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true } }); }
    catch { setState({ state: 'FAILED' }); return; }
    discard.current = false;
    const chunks: Blob[] = [], recorder = new MediaRecorder(stream), began = Date.now();
    const tick = setInterval(() => setState({ state: 'RECORDING', seconds: Math.floor((Date.now() - began) / 1000) }), 250);
    const limit = setTimeout(() => recorder.state !== 'inactive' && recorder.stop(), HQ_CREATIVE_TWIN_LIMITS.recordSeconds * 1000);
    stopRef.current = () => { if (recorder.state !== 'inactive') recorder.stop(); };
    recorder.ondataavailable = e => { if (e.data.size) chunks.push(e.data); };
    recorder.onstop = async () => {
      clearInterval(tick); clearTimeout(limit); stream.getTracks().forEach(t => t.stop()); stopRef.current = () => {};
      if (discard.current) { setState({ state: 'IDLE' }); return; }
      try {
        const context = new AudioContext();
        const audio = await context.decodeAudioData(await new Blob(chunks, { type: recorder.mimeType }).arrayBuffer());
        void context.close();
        const wav = encodeTwinWav(monoOf(Array.from({ length: audio.numberOfChannels }, (_, i) => audio.getChannelData(i))), audio.sampleRate);
        const seconds = Math.floor((wav.length - 44) / 2 / 16_000);
        if (seconds < TWIN_MIN_SECONDS) { setState({ state: 'TOO_SHORT' }); return; }
        setState({ state: 'IDLE' });
        onDone({ data: toBase64(wav), seconds, url: URL.createObjectURL(new Blob([wav.slice().buffer as ArrayBuffer], { type: 'audio/wav' })) });
      } catch { setState({ state: 'FAILED' }); }
    };
    recorder.start(); setState({ state: 'RECORDING', seconds: 0 });
  }, [onDone]);
  /** Hiding the page stops the microphone and throws the take away (it is never kept or sent). */
  const cancel = useCallback(() => { discard.current = true; stopRef.current(); }, []);
  return { state, start, stop: () => stopRef.current(), cancel };
}

export type TwinsState = { state: 'LOADING' } | { state: 'DENIED' } | { state: 'UNAVAILABLE' } | { state: 'READY'; records: HqCreativeTwinRecords; asOf: string };
export type TwinDone = 'SAVED' | 'REMOVED';
export type TwinCommandReceipt = { done: TwinDone; receipt: HqCreativeTwinReceipt | HqCreativeTwinDeleted };
export type TwinViewing = null | { twinId: string; kind: HqCreativeTwinMediaKind; state: 'LOADING' | 'FAILED' } | { twinId: string; kind: HqCreativeTwinMediaKind; state: 'READY'; url: string };

/**
 * 0724 HQ digital twins piece 1: record your own photo and voice once, with signed consent. Nothing here calls a provider.
 * The server decides HQ marketing authority, that the signer is the person, and who may read or delete.
 */
export function HqTwins({ api = creativeApi }: { api?: CreativeApi }): React.ReactElement {
  const { preferences, formattingLocale: loc } = useLocale();
  const language = preferences.language;
  const [state, setState] = useState<TwinsState>({ state: 'LOADING' });
  const [refresh, setRefresh] = useState(0);
  const [photo, setPhoto] = useState<TwinPhoto | null | 'FAILED'>(null);
  const [recording, setRecording] = useState<TwinRecording | null>(null);
  const [viewing, setViewing] = useState<TwinViewing>(null);
  const generation = useRef(0), mounted = useRef(false), dropRef = useRef<() => void>(() => {}), cancelRecording = useRef<() => void>(() => {}), viewAbort = useRef<AbortController | null>(null);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; generation.current++; viewAbort.current?.abort(); }; }, []);
  const { concealed, privacy, reveal } = useConcealment(() => { generation.current++; cancelRecording.current(); dropRef.current(); viewAbort.current?.abort(); setViewing(null); setState({ state: 'LOADING' }); });
  const command = useMarketingCommand<TwinCommandReceipt>(privacy, useCallback(() => setRefresh(r => r + 1), []));
  dropRef.current = command.drop;
  const recorder = useTwinRecorder(useCallback((r: TwinRecording) => setRecording(prior => { if (prior) URL.revokeObjectURL(prior.url); return r; }), []));
  cancelRecording.current = recorder.cancel;

  useEffect(() => {
    if (concealed) return;
    const current = ++generation.current, shown = privacy.current;
    const owned = () => mounted.current && current === generation.current && shown === privacy.current;
    const abort = new AbortController();
    setState(prior => prior.state === 'READY' ? prior : { state: 'LOADING' });
    api.twins(AbortSignal.any([abort.signal, AbortSignal.timeout(15000)]), owned).then(
      records => { if (owned()) setState({ state: 'READY', records, asOf: new Date().toISOString() }); },
      error => {
        if (!owned() || abort.signal.aborted) return;
        if (error instanceof MarketingError && error.kind === 'DENIED') { dropRef.current(); setState({ state: 'DENIED' }); } else setState({ state: 'UNAVAILABLE' });
      });
    return () => abort.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api, refresh, concealed]);

  const onView = useCallback((twinId: string | null, kind: HqCreativeTwinMediaKind = 'PHOTO') => {
    viewAbort.current?.abort();
    if (twinId === null) { setViewing(null); return; }
    const abort = new AbortController(), shown = privacy.current, current = generation.current;
    viewAbort.current = abort;
    const owned = () => mounted.current && !abort.signal.aborted && shown === privacy.current && current === generation.current;
    setViewing({ twinId, kind, state: 'LOADING' });
    api.twinMedia(twinId, kind, AbortSignal.any([abort.signal, AbortSignal.timeout(15000)]), owned).then(
      m => { if (owned()) setViewing({ twinId, kind, state: 'READY', url: `data:${m.contentType};base64,${m.data}` }); },
      () => { if (owned()) setViewing({ twinId, kind, state: 'FAILED' }); });
  }, [api, privacy]);

  const onPhoto = useCallback((file: File | null) => {
    if (!file) { setPhoto(null); return; }
    preparePhoto(file).then(p => { if (mounted.current) setPhoto(p); }, () => { if (mounted.current) setPhoto('FAILED'); });
  }, []);
  const { start, local } = command;
  const onSave = useCallback((d: Omit<TwinDraft, 'photo' | 'recording' | 'transcript'>) => {
    const input = twinInputFrom({ ...d, photo: photo === 'FAILED' ? null : photo, recording, transcript: twinText(language, 'script') });
    if (!input) { local(); return; }
    start(async (key, signal, owned) => ({ done: 'SAVED', receipt: await api.saveTwin(input, key, signal, owned) }));
  }, [api, start, local, photo, recording, language]);
  const onRemove = useCallback((twinId: string) => {
    start(async (key, signal, owned) => ({ done: 'REMOVED', receipt: await api.deleteTwin(twinId, key, signal, owned) }));
  }, [api, start]);
  return <HqTwinsView language={language} formattingLocale={loc} concealed={concealed} state={state} outcome={command.outcome} locked={command.locked}
    canRetry={command.canRetry} photo={photo} recording={recording} recorder={recorder.state} viewing={viewing} onRefresh={() => setRefresh(r => r + 1)}
    onReveal={reveal} onPhoto={onPhoto} onRecord={() => { void recorder.start(); }} onStop={recorder.stop} onSave={onSave} onRemove={onRemove}
    onTryAgain={command.tryAgain} onView={onView}/>;
}

export type TwinsViewProps = Readonly<{ language: string; formattingLocale: string; concealed: boolean; state: TwinsState;
  outcome: MarketingOutcome<TwinCommandReceipt>; locked: boolean; canRetry: boolean; photo: TwinPhoto | null | 'FAILED'; recording: TwinRecording | null;
  recorder: RecorderState; viewing: TwinViewing; onRefresh: () => void; onReveal: () => void; onPhoto: (f: File | null) => void; onRecord: () => void; onStop: () => void;
  onSave: (d: Omit<TwinDraft, 'photo' | 'recording' | 'transcript'>) => void; onRemove: (twinId: string) => void; onTryAgain: () => void;
  onView: (twinId: string | null, kind?: HqCreativeTwinMediaKind) => void }>;

function Outcome({ language, outcome, canRetry, onTryAgain }: { language: string; outcome: MarketingOutcome<TwinCommandReceipt>; canRetry: boolean; onTryAgain: () => void }): React.ReactElement | null {
  if (!outcome) return null;
  const t = (key: TwinKey) => twinText(language, key);
  if (outcome.kind === 'SENDING') return <p className={styles.outcome} role="status" data-twin-outcome="sending">{t('sending')}</p>;
  if (outcome.kind === 'DONE') return <p className={styles.outcome} data-tone="ok" role="status" data-twin-outcome="done">{t(outcome.receipt.done === 'SAVED' ? 'savedOk' : 'removedOk')}</p>;
  if (outcome.kind === 'UNKNOWN') return <div className={styles.outcome} data-tone="waiting" role="alert" data-twin-outcome="unknown"><p>{t('unknown')}</p>
    {canRetry && <button type="button" className={styles.secondary} onClick={onTryAgain}>{t('tryAgain')}</button>}</div>;
  const code = outcome.kind === 'REFUSED' ? outcome.code : null;
  const words = outcome.kind === 'CHANGED' ? t('changed') : outcome.kind === 'KEY_REUSED' ? t('keyReused') : outcome.kind === 'DENIED' ? t('deniedCommand')
    : outcome.kind === 'INVALID' ? t('invalidCommand') : outcome.kind === 'GONE' ? t('goneCommand') : outcome.kind === 'LOCAL_INVALID' ? t('localInvalid')
    : code && isTwinKey(code) ? t(code) : t('refused');
  return <p className={styles.outcome} data-tone="blocked" role="alert" data-twin-outcome={outcome.kind.toLowerCase()} data-twin-code={code ?? undefined}>{words}</p>;
}

/** Presentation only. Every fact about saved twins comes from the verified server answer. */
export function HqTwinsView(props: TwinsViewProps): React.ReactElement {
  const { language, formattingLocale: loc, concealed, state, locked, recorder, recording, photo, viewing } = props;
  const t = (key: TwinKey, vars?: Record<string, string>) => twinText(language, key, vars);
  const [confirming, setConfirming] = useState<string | null>(null);
  const time = (iso: string) => new Intl.DateTimeFormat(loc, { timeZone: 'UTC', dateStyle: 'medium', timeStyle: 'short' }).format(new Date(iso));
  const head = <header className={styles.head}>
    <div><h1>{t('title')}</h1><p className={styles.intro}>{t('intro')}</p><p className={styles.meta}><a href="/hq/marketing/creative/avatars">{t('back')}</a></p></div>
    {!concealed && <button type="button" className={styles.secondary} disabled={state.state === 'LOADING'} onClick={props.onRefresh}>{t('refresh')}</button>}
  </header>;
  if (concealed) return <section className={styles.access} data-hq-twins="concealed">{head}
    <div className={styles.notice} role="status"><p>{t('concealed')}</p><button type="button" className={styles.secondary} onClick={props.onReveal}>{t('reveal')}</button></div></section>;
  if (state.state !== 'READY') return <section className={styles.access} data-hq-twins={state.state.toLowerCase()} aria-busy={state.state === 'LOADING'}>{head}
    <p className={styles.notice} role="status">{t(state.state === 'LOADING' ? 'loading' : state.state === 'DENIED' ? 'denied' : 'unavailable')}</p></section>;

  const { records } = state, busy = locked || recorder.state === 'RECORDING';
  const save = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault(); const f = new FormData(e.currentTarget), v = (k: string) => String(f.get(k) ?? ''), on = (k: string) => f.get(k) === 'on';
    props.onSave({ name: v('name'), signatureName: v('signatureName'), ownLikeness: on('ownLikeness'), ownVoice: on('ownVoice'), adult: on('adult'), marketingUse: on('marketingUse') });
  };
  return <section className={styles.access} data-hq-twins="ready">{head}
    <Outcome language={language} outcome={props.outcome} canRetry={props.canRetry} onTryAgain={props.onTryAgain}/>
    {!records.canManage ? <p className={styles.notice} data-twin-cannot-manage="">{t('canManageNo')}</p>
      : <form className={styles.form} onSubmit={save} aria-labelledby="hq-tw-make" data-twin-form="">
        <h2 id="hq-tw-make">{t('makeTitle')}</h2>
        <fieldset className={styles.fields} disabled={busy}>
          <label htmlFor="hq-tw-name">{t('twinName')}</label><input id="hq-tw-name" name="name" required maxLength={40} autoComplete="off"/>
          <label htmlFor="hq-tw-photo">{t('photo')}</label>
          <input id="hq-tw-photo" name="photo" type="file" accept="image/jpeg,image/png,image/webp" aria-describedby="hq-tw-photo-help"
            onChange={e => props.onPhoto(e.currentTarget.files?.[0] ?? null)}/>
          <p id="hq-tw-photo-help" className={styles.meta}>{t('photoHelp')}</p>
          {photo === 'FAILED' ? <p role="alert" data-twin-photo="failed">{t('photoFailed')}</p>
            : photo && <p className={styles.meta} data-twin-photo="ready">{t('photoReady', { kb: String(Math.ceil(photo.bytes / 1024)) })}</p>}
        </fieldset>
        <h3>{t('voiceTitle')}</h3>
        <p className={styles.meta}>{t('readThis')}</p>
        <blockquote className={styles.notice} data-twin-script="">{t('script')}</blockquote>
        <div className={styles.actions}>
          {recorder.state === 'RECORDING' ? <button type="button" className={styles.primary} onClick={props.onStop}>{t('stop')}</button>
            : <button type="button" className={styles.secondary} disabled={locked} onClick={props.onRecord}>{t('record')}</button>}
        </div>
        {recorder.state === 'RECORDING' && <p role="status" data-twin-recording="">{t('recording', { s: String(recorder.seconds), max: String(HQ_CREATIVE_TWIN_LIMITS.recordSeconds) })}</p>}
        {recorder.state === 'FAILED' && <p role="alert" data-twin-mic="failed">{t('micFailed')}</p>}
        {recorder.state === 'TOO_SHORT' && <p role="alert" data-twin-mic="short">{t('tooShort')}</p>}
        {recording && recorder.state !== 'RECORDING' && <div data-twin-recorded={recording.seconds}><p className={styles.meta}>{t('recorded', { s: String(recording.seconds) })}</p>
          <audio src={recording.url} controls preload="none" aria-label={t('listen')}/></div>}
        <fieldset className={styles.fields} disabled={busy}>
          <legend>{t('consentTitle')}</legend>
          {(['ownLikeness', 'ownVoice', 'adult', 'marketingUse'] as const).map(k => <label key={k} style={{ display: 'flex', gap: 8, alignItems: 'flex-start' }}>
            <input type="checkbox" name={k} required/>
            <span>{t(k === 'ownLikeness' ? 'consentOwnLikeness' : k === 'ownVoice' ? 'consentOwnVoice' : k === 'adult' ? 'consentAdult' : 'consentMarketing')}</span></label>)}
          <label htmlFor="hq-tw-sign">{t('signature')}</label><input id="hq-tw-sign" name="signatureName" required minLength={2} maxLength={80} autoComplete="name"/>
        </fieldset>
        <p className={styles.meta}>{t('needAll')}</p>
        <div className={styles.actions}><button type="submit" className={styles.primary} disabled={busy}>{t('save')}</button></div>
      </form>}
    <h2>{t('listTitle')}</h2>
    {records.twins.length === 0 ? <p className={styles.notice}>{t('none')}</p> : <ul className={styles.list} aria-label={t('listTitle')}>
      {records.twins.map(w => {
        const mine = viewing?.twinId === w.twinId ? viewing : null, stored = w.status !== 'WITHDRAWN';
        return <li key={w.twinId} className={styles.card} data-twin={w.twinId} data-twin-status={w.status}>
          <div className={styles.cardHead}><h3>{w.name}</h3><span className={styles.status} data-tone="waiting">{w.mine ? t('mine') : t('by', { name: w.person.displayName })}</span>
            <span className={styles.status} data-tone={w.status === 'ACTIVE' ? 'ready' : 'blocked'}>{t(w.status)}</span></div>
          <p className={styles.meta}>{t('savedOn', { date: time(w.createdAt) })}{w.withdrawnReason && ` · ${t(w.withdrawnReason)}`}</p>
          {mine?.state === 'LOADING' && <p role="status">{t('opening')}</p>}
          {mine?.state === 'FAILED' && <p role="alert">{t('openFailed')}</p>}
          {mine?.state === 'READY' && (mine.kind === 'PHOTO' ? <img src={mine.url} alt={w.name} style={{ maxWidth: '100%', maxHeight: 320 }}/>
            : <audio src={mine.url} controls autoPlay aria-label={t('playVoice')}/>)}
          <div className={styles.actions}>
            {w.mine && stored && (mine ? <button type="button" className={styles.secondary} onClick={() => props.onView(null)}>{t('hide')}</button> : <>
              <button type="button" className={styles.secondary} onClick={() => props.onView(w.twinId, 'PHOTO')}>{t('showPhoto')}</button>
              <button type="button" className={styles.secondary} onClick={() => props.onView(w.twinId, 'VOICE')}>{t('playVoice')}</button></>)}
            {stored && (w.mine || records.canManage) && (confirming === w.twinId ? <>
              <span role="alert">{t('removeConfirm')}</span>
              <button type="button" className={styles.primary} disabled={locked} onClick={() => { setConfirming(null); props.onRemove(w.twinId); }}>{t('removeYes')}</button>
              <button type="button" className={styles.secondary} onClick={() => setConfirming(null)}>{t('cancel')}</button></>
              : <button type="button" className={styles.secondary} disabled={locked} onClick={() => setConfirming(w.twinId)}>{t('remove')}</button>)}
          </div>
        </li>;
      })}</ul>}
    <p className={styles.meta}>{t('asOf', { time: time(state.asOf) })}</p>
  </section>;
}
