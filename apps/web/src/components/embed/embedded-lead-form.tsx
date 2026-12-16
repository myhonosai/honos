'use client';
import React, { useEffect } from 'react';
import { PublishedLeadFormView } from '../published-lead-form';
import styles from './embed.module.css';

export const EMBED_HEIGHT_MIN = 200, EMBED_HEIGHT_MAX = 4000;
/** The height to report: whole pixels, clamped to what embed.js accepts. */
export function embedHeight(scrollHeight: number): number {
  return Math.min(EMBED_HEIGHT_MAX, Math.max(EMBED_HEIGHT_MIN, Math.ceil(Number.isFinite(scrollHeight) ? scrollHeight : EMBED_HEIGHT_MIN)));
}

/**
 * Tells the outside page (embed.js) how tall the form is, whenever it changes. Only a number leaves the frame, so any
 * parent may hear it; embed.js checks that it came from HON and from its own frame.
 */
export function useReportHeight(): void {
  useEffect(() => {
    if (typeof window === 'undefined' || window.parent === window) return;
    let last = 0;
    const report = () => {
      const h = embedHeight(document.documentElement.scrollHeight);
      if (h !== last) { last = h; window.parent.postMessage({ type: 'hon-embed-height', height: h }, '*'); }
    };
    report();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(report);
    observer?.observe(document.body);
    const timer = setInterval(report, 1000);
    return () => { observer?.disconnect(); clearInterval(timer); };
  }, []);
}

export function EmbeddedLeadForm({ publicId }: { publicId: string }): React.ReactElement {
  useReportHeight();
  return <div className={styles.frame} data-hon-embed="form"><PublishedLeadFormView publicId={publicId}/></div>;
}
