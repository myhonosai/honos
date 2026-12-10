'use client';
import React, { useEffect, useRef, useState } from 'react';
import type { CreativeDesignDocument, CreativeDesignSize } from '@hon/contracts';
import { designText } from './copy';
import { paintPage, type PhotoSource } from './paint';
import s from './design-editor.module.css';

/**
 * 0778 Present a slide deck full screen: one slide at a time, arrow keys / Page keys / Space or a click to move, Esc to leave.
 * "Play on a loop" moves on by itself every few seconds and starts again after the last slide (a lobby screen from a browser).
 * It only draws the saved document; nothing is sent or published.
 */
export const LOOP_SECONDS = [5, 8, 10, 15, 20, 30, 45, 60] as const;

/** The next slide for a key, or null when the key does nothing. Loop wraps around; otherwise it stops at the ends. */
export function slideForKey(key: string, at: number, total: number, loop: boolean): number | null {
  const next = ['ArrowRight', 'ArrowDown', 'PageDown', ' ', 'Enter'].includes(key) ? at + 1
    : ['ArrowLeft', 'ArrowUp', 'PageUp', 'Backspace'].includes(key) ? at - 1 : key === 'Home' ? 0 : key === 'End' ? total - 1 : null;
  if (next === null) return null;
  if (loop) return (next + total) % total;
  return Math.min(total - 1, Math.max(0, next));
}

export function Presenter({ doc, size, photos, language, start, onExit }: Readonly<{
  doc: CreativeDesignDocument; size: CreativeDesignSize; photos: ReadonlyMap<string, PhotoSource>; language: string; start: number; onExit: () => void;
}>) {
  const t = (k: Parameters<typeof designText>[1], vars?: Record<string, string>) => designText(language, k, vars);
  const total = doc.pages.length;
  const [at, setAt] = useState(Math.min(Math.max(0, start), total - 1));
  const [loop, setLoop] = useState(false), [seconds, setSeconds] = useState<number>(10);
  const [view, setView] = useState({ w: 1280, h: 720 });
  const canvasRef = useRef<HTMLCanvasElement | null>(null), rootRef = useRef<HTMLDivElement | null>(null);
  const exit = useRef(onExit); exit.current = onExit;

  useEffect(() => {
    const root = rootRef.current;
    root?.focus();
    const measure = () => setView({ w: window.innerWidth, h: window.innerHeight });
    measure();
    window.addEventListener('resize', measure);
    void root?.requestFullscreen?.().catch(() => undefined);
    const left = () => { if (!document.fullscreenElement) exit.current(); };
    document.addEventListener('fullscreenchange', left);
    return () => {
      window.removeEventListener('resize', measure); document.removeEventListener('fullscreenchange', left);
      if (document.fullscreenElement) void document.exitFullscreen?.().catch(() => undefined);
    };
  }, []);
  useEffect(() => {
    if (!loop) return;
    const timer = window.setInterval(() => setAt(i => (i + 1) % total), seconds * 1000);
    return () => window.clearInterval(timer);
  }, [loop, seconds, total]);
  const k = Math.min(view.w / size.width, (view.h - 56) / size.height);
  useEffect(() => {
    const canvas = canvasRef.current, ctx = canvas?.getContext('2d'), page = doc.pages[at];
    if (!canvas || !ctx || !page) return;
    const ratio = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = Math.round(size.width * k * ratio); canvas.height = Math.round(size.height * k * ratio);
    paintPage(ctx, page, size, k * ratio, photos);
  }, [at, doc, size, k, photos]);

  const onKey = (event: React.KeyboardEvent) => {
    if (event.key === 'Escape') { event.preventDefault(); onExit(); return; }
    const next = slideForKey(event.key, at, total, loop);
    if (next !== null) { event.preventDefault(); setAt(next); }
  };
  return (
    <div ref={rootRef} className={s.presenter} role="dialog" aria-modal="true" aria-label={t('presentLabel')} tabIndex={-1} onKeyDown={onKey} data-presenter>
      <canvas ref={canvasRef} className={s.presenterSlide} style={{ width: size.width * k, height: size.height * k }}
        onClick={() => setAt(i => slideForKey('ArrowRight', i, total, loop) ?? i)} aria-hidden="true" />
      <div className={s.presenterBar}>
        <button type="button" className={s.secondary} onClick={() => setAt(i => slideForKey('ArrowLeft', i, total, loop) ?? i)} aria-label="◀">◀</button>
        <span role="status" data-slide-count>{t('slideCount', { n: String(at + 1), total: String(total) })}</span>
        <button type="button" className={s.secondary} onClick={() => setAt(i => slideForKey('ArrowRight', i, total, loop) ?? i)} aria-label="▶">▶</button>
        <label><input type="checkbox" checked={loop} onChange={e => setLoop(e.target.checked)} /> {t('presentLoop')}</label>
        <label>{t('loopSeconds')} <select value={seconds} onChange={e => setSeconds(Number(e.target.value))}>
          {LOOP_SECONDS.map(n => <option key={n} value={n}>{n}</option>)}</select></label>
        <button type="button" className={s.button} onClick={onExit}>{t('exitPresent')}</button>
      </div>
    </div>
  );
}
