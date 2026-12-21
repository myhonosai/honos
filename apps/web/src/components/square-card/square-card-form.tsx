'use client';
import React, { useEffect, useRef, useState } from 'react';

/**
 * SQ-2 (0816): Square has no hosted save-card page, so the card is typed into Square's own Web Payments SDK fields (iframes
 * from Square) on HON's page. The SDK hands back a one-time card token; HON's server saves that token to the payer at
 * Square. The card number never reaches HON. The SDK host is fixed by environment; nothing from the address bar picks it.
 */
export type SquareCardSetup = Readonly<{ environment: 'production' | 'sandbox'; applicationId: string; locationId: string }>;

const SDK = { production: 'https://web.squarecdn.com/v1/square.js', sandbox: 'https://sandbox.web.squarecdn.com/v1/square.js' } as const;
const APP = { production: /^sq0idp-[A-Za-z0-9_-]{10,100}$/, sandbox: /^sandbox-sq0idb-[A-Za-z0-9_-]{10,100}$/ } as const;
const LOCATION = /^[A-Za-z0-9_-]{3,100}$/;

/** The Square card setup a processor return carries (?squareCard=&squareApp=&squareLocation=), or null. */
export function squareCardFrom(search: string): SquareCardSetup | null {
  const query = new URLSearchParams(search);
  const environment = query.get('squareCard'), applicationId = query.get('squareApp') ?? '', locationId = query.get('squareLocation') ?? '';
  if (environment !== 'production' && environment !== 'sandbox') return null;
  return APP[environment].test(applicationId) && LOCATION.test(locationId) ? { environment, applicationId, locationId } : null;
}

type SquareCard = { attach(selector: string): Promise<void>; tokenize(): Promise<{ status: string; token?: string }>; destroy(): Promise<unknown> };
type SquareGlobal = { payments(applicationId: string, locationId: string): { card(): Promise<SquareCard> } };

function loadSdk(environment: SquareCardSetup['environment']): Promise<SquareGlobal> {
  const ready = (window as unknown as { Square?: SquareGlobal }).Square;
  if (ready) return Promise.resolve(ready);
  return new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = SDK[environment];
    script.async = true;
    script.onload = () => { const sq = (window as unknown as { Square?: SquareGlobal }).Square; if (sq) resolve(sq); else reject(new Error('square')); };
    script.onerror = () => reject(new Error('square'));
    document.head.appendChild(script);
  });
}

export function SquareCardForm({ setup, busy, onToken, saveLabel = 'Save card' }: {
  setup: SquareCardSetup; busy: boolean; onToken: (sourceId: string) => void; saveLabel?: string;
}): React.ReactElement {
  const card = useRef<SquareCard | null>(null);
  const [state, setState] = useState<'LOADING' | 'READY' | 'FAILED' | 'CHECK'>('LOADING');
  useEffect(() => {
    let live = true;
    loadSdk(setup.environment).then(sq => sq.payments(setup.applicationId, setup.locationId).card()).then(async c => {
      if (!live) { void c.destroy(); return; }
      await c.attach('#hon-square-card');
      card.current = c; setState('READY');
    }).catch(() => { if (live) setState('FAILED'); });
    return () => { live = false; void card.current?.destroy(); card.current = null; };
  }, [setup.environment, setup.applicationId, setup.locationId]);
  const save = async () => {
    if (!card.current || busy) return;
    const result = await card.current.tokenize().catch(() => ({ status: 'ERROR' as const, token: undefined }));
    if (result.status === 'OK' && result.token) onToken(result.token); else setState('CHECK');
  };
  return <div data-testid="square-card-form">
    <div id="hon-square-card"/>
    {state === 'LOADING' ? <p role="status">Loading the secure card form…</p> : null}
    {state === 'FAILED' ? <p role="status">The card form could not load. Reload the page to try again.</p> : null}
    {state === 'CHECK' ? <p role="status">Check the card details and try again.</p> : null}
    <button type="button" disabled={busy || state === 'LOADING' || state === 'FAILED'} onClick={() => { void save(); }} data-testid="square-card-save">{busy ? 'Saving…' : saveLabel}</button>
  </div>;
}
