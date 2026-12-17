'use client';
import React, { useState } from 'react';
import type { SchoolContactCard } from '@hon/contracts';
import { ComposeMessage } from '../family-messages/compose';
import { cardText } from './contact-card-copy';
import { Fold } from './fold';
import styles from './people.module.css';

export type QuickChannel = 'SMS' | 'EMAIL';
/** Where a group send for the channel is written (the blast composer on Texts › Send and Email). */
export const blastHref = (channel: QuickChannel): string => channel === 'SMS' ? '/staff/texts/send' : '/staff/email';
const LABEL: Record<QuickChannel, { tab: string; blast: string }> = {
  SMS: { tab: 'Text', blast: 'Text a group instead (blast)' },
  EMAIL: { tab: 'Email', blast: 'Email a group instead (blast)' },
};

/**
 * A quick text or email to this contact, in the card's Messages tab (David, 2026-12-15: "i want it to be able send quick blast if
 * needed. also emails"). It is the same one-person send as Texts › Send (create then queue, consent and quiet hours checked again
 * by the server), already addressed to this contact. A group send opens the blast composer.
 */
export function CardQuickSend({ language, scope, card, schoolName, initial = 'SMS' }: { language: string; scope: Readonly<{ organizationId: string; schoolId: string }>;
  card: SchoolContactCard; schoolName: string | null; initial?: QuickChannel }): React.ReactElement {
  const [channel, setChannel] = useState<QuickChannel>(initial);
  // While a send is in flight or its outcome is unknown, switching would drop the retry key: the switch locks.
  const [locked, setLocked] = useState(false);
  const p = card.person;
  const to = { personId: p.personId, givenName: p.givenName, familyName: p.familyName, email: p.email, phoneE164: p.phoneE164 };
  return <Fold id="messages-send" title={cardText(language, 'foldQuickSend')} testId="card-quick-send">
    <div className={styles.row} role="group" aria-label={cardText(language, 'foldQuickSend')}>
      {(['SMS', 'EMAIL'] as const).map(c => <button key={c} type="button" className={styles.tab} aria-pressed={channel === c} data-quick-channel={c}
        disabled={locked && channel !== c} onClick={() => setChannel(c)}>{LABEL[c].tab}</button>)}
      <a className={styles.linkButton} href={blastHref(channel)} data-testid="card-quick-blast">{LABEL[channel].blast}</a>
    </div>
    <ComposeMessage key={`${p.personId}:${channel}`} scope={scope} channel={channel} schoolName={schoolName} to={to} compact onLockChange={setLocked}/>
  </Fold>;
}
