'use client';
import React, { useEffect, useRef, useState } from 'react';
import { CREATIVE_DESIGN_SIZES, DESIGN_TV_REFRESH_SECONDS, creativeDesignPhotoIds, type CreativeDesignFont, type DesignTvShow } from '@hon/contracts';
import { fontsInDocument, loadDesignFonts } from './fonts';
import { paintPage, type PhotoSource } from './paint';
import { decodePhoto } from './photos';
import { readTvPhoto, readTvShow } from './tv-http';
import s from './design-editor.module.css';

const SIZE = CREATIVE_DESIGN_SIZES.SLIDES_16_9;
type Reader = Readonly<{ show: typeof readTvShow; photo: typeof readTvPhoto; decode: typeof decodePhoto }>;
const READER: Reader = { show: readTvShow, photo: readTvPhoto, decode: decodePhoto };
type State = { state: 'LOADING' | 'GONE' | 'UNAVAILABLE' } | { state: 'READY'; show: DesignTvShow };

/** The next slide on a loop. */
export function nextSlide(at: number, total: number): number { return total > 0 ? (at + 1) % total : 0; }
/** How large to draw a 1920 x 1080 slide in a w x h screen (letterboxed, never cropped). */
export function fitSlide(w: number, h: number): number { return Math.max(0.01, Math.min(w / SIZE.width, h / SIZE.height)); }

/**
 * The lobby TV page (/tv/<token>): the saved slide show, full screen, one slide after another and back to the start. It
 * asks again every two minutes, so edits show up and a turned-off link goes dark. A short network failure keeps the last
 * slides playing. Only the token is sent; no cookie, no account.
 */
export function TvShowPage({ token, reader = READER }: { token: string; reader?: Reader }): React.ReactElement {
  const [state, setState] = useState<State>({ state: 'LOADING' });
  const [at, setAt] = useState(0);
  const [photos, setPhotos] = useState<ReadonlyMap<string, PhotoSource>>(new Map());
  const [view, setView] = useState({ w: 1920, h: 1080 });
  const [fonts, setFonts] = useState(0);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const requested = useRef(new Set<string>());

  // Read now and every two minutes. GONE always wins; UNAVAILABLE keeps what is already showing.
  useEffect(() => {
    const abort = new AbortController();
    const read = async () => {
      const next = await reader.show(token, AbortSignal.any([abort.signal, AbortSignal.timeout(15000)]));
      if (abort.signal.aborted) return;
      setState(prev => next.state === 'UNAVAILABLE' && prev.state === 'READY' ? prev : next);
    };
    void read();
    const timer = window.setInterval(() => void read(), DESIGN_TV_REFRESH_SECONDS * 1000);
    return () => { abort.abort(); window.clearInterval(timer); };
  }, [token, reader]);

  const show = state.state === 'READY' ? state.show : null;
  const total = show?.document.pages.length ?? 0;
  useEffect(() => { if (total && at >= total) setAt(0); }, [at, total]);
  useEffect(() => {
    if (!show || total < 2) return;
    const timer = window.setInterval(() => setAt(i => nextSlide(i, total)), show.secondsPerSlide * 1000);
    return () => window.clearInterval(timer);
  }, [show, total]);

  // Photos placed in the deck, each fetched once.
  useEffect(() => {
    if (!show) return;
    for (const id of creativeDesignPhotoIds(show.document)) {
      if (requested.current.has(id)) continue;
      requested.current.add(id);
      reader.photo(token, id).then(p => reader.decode(p.mediaType, p.data)).then(
        bitmap => setPhotos(prev => new Map(prev).set(id, bitmap)), () => { requested.current.delete(id); });
    }
  }, [show, token, reader]);
  const fontKey = show ? fontsInDocument(show.document).join(',') : '';
  useEffect(() => {
    let alive = true;
    void loadDesignFonts(fontKey ? fontKey.split(',') as CreativeDesignFont[] : []).then(ready => { if (alive && ready.length) setFonts(n => n + 1); });
    return () => { alive = false; };
  }, [fontKey]);

  // Screen size, and keep the TV awake where the browser allows it.
  useEffect(() => {
    const measure = () => setView({ w: window.innerWidth, h: window.innerHeight });
    measure();
    window.addEventListener('resize', measure);
    let lock: { release?: () => Promise<void> } | null = null;
    const wake = (navigator as Navigator & { wakeLock?: { request: (type: 'screen') => Promise<{ release?: () => Promise<void> }> } }).wakeLock;
    const keepAwake = () => { if (wake && document.visibilityState === 'visible') void wake.request('screen').then(l => { lock = l; }, () => undefined); };
    keepAwake();
    document.addEventListener('visibilitychange', keepAwake);
    return () => { window.removeEventListener('resize', measure); document.removeEventListener('visibilitychange', keepAwake); void lock?.release?.().catch(() => undefined); };
  }, []);

  const k = fitSlide(view.w, view.h);
  useEffect(() => {
    const canvas = canvasRef.current, ctx = canvas?.getContext('2d'), page = show?.document.pages[at];
    if (!canvas || !ctx || !page) return;
    const ratio = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = Math.round(SIZE.width * k * ratio); canvas.height = Math.round(SIZE.height * k * ratio);
    paintPage(ctx, page, SIZE, k * ratio, photos);
  }, [show, at, k, photos, fonts]);

  if (state.state === 'LOADING') return <main className={s.tvMessage}><p role="status">Loading…</p></main>;
  if (!show) return <main className={s.tvMessage}><p role="alert" data-tv-gone>
    {state.state === 'GONE' ? 'This TV link is turned off or no longer available.' : 'The slides could not be loaded right now. This screen will try again in two minutes.'}</p></main>;
  return (
    <main className={s.tvScreen} onClick={() => { void document.documentElement.requestFullscreen?.().catch(() => undefined); }} data-tv-screen>
      <h1 style={{ position: 'absolute', width: 1, height: 1, overflow: 'hidden', clip: 'rect(0 0 0 0)' }}>{show.schoolName}: {show.name}</h1>
      <canvas ref={canvasRef} style={{ width: SIZE.width * k, height: SIZE.height * k }} aria-label={`${at + 1} / ${total}`} role="img" data-tv-slide={at} />
    </main>
  );
}
