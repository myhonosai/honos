'use client';
import React, { useEffect, useState } from 'react';
import { landOwnerInvite, OWNER_INVITE_FINISH_PATH, type OwnerLandingState } from './store';
import styles from '../family-invite/family-invite.module.css';

/**
 * The public page behind the owner invitation email's button. It takes the invitation out of the address, keeps it for
 * this tab and moves on to the signed-in acceptance page. It sends nothing anywhere and shows nothing about the invitation.
 */
export function OwnerInviteLanding({ go = (path: string) => globalThis.location?.replace(path) }: { go?: (path: string) => void }): React.ReactElement {
  const [state, setState] = useState<OwnerLandingState>('OPENING');
  useEffect(() => { const next = landOwnerInvite(); setState(next); if (next === 'READY') go(OWNER_INVITE_FINISH_PATH); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  return <main className={styles.page}><section className={styles.card} aria-live="polite">
    <h1>HON OS owner invitation</h1>
    {state === 'OPENING' || state === 'READY' ? <><p className={styles.meta} role="status">Opening your invitation…</p>
      {state === 'READY' && <a className={styles.primary} href={OWNER_INVITE_FINISH_PATH}>Continue</a>}</>
      : <p className={styles.notice} role="alert">{state === 'STORAGE'
        ? 'This browser could not keep the invitation. Open the email link again in a normal (not private) window.'
        : 'This link is incomplete. Open the button in the invitation email again, or enter the invitation ID and token you were given.'}</p>}
  </section></main>;
}
