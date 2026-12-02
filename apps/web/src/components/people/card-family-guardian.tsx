'use client';
import React, { useEffect, useState } from 'react';
import type { CardState, FamilyItem } from './contact-card';
import type { PeopleApi } from './http';

/**
 * Which guardian's email to suggest for Family app access when the open card is NOT a guardian of the family shown
 * (owner, 2026-12-02: a student's card opens after Add contact, and the parent email typed there should fill in).
 * The billing contact guardian comes first, then the first guardian. Null when the open person is a guardian
 * (their own email is used) or the family has no guardian.
 */
export function guardianToRead(card: CardState, family: FamilyItem): string | null {
  if (card.state !== 'READY') return null;
  const self = card.card.person.personId.toLowerCase();
  const guardians = family.members.filter(m => m.role === 'GUARDIAN');
  if (guardians.some(m => m.personId.toLowerCase() === self)) return null;
  return (guardians.find(m => m.billingContact) ?? guardians[0])?.personId ?? null;
}

/**
 * Reads the guardian's saved email at the verified school. It is only a suggestion staff can change before inviting:
 * any refusal or failure just leaves the box as it was, and nothing is sent until staff confirm and press invite.
 */
export function useGuardianEmail(read: PeopleApi['read'], schoolId: string | null, personId: string | null): string | null {
  const [found, setFound] = useState<{ key: string; email: string | null } | null>(null);
  const key = schoolId && personId ? `${schoolId.toLowerCase()}:${personId.toLowerCase()}` : null;
  useEffect(() => {
    if (!key || !schoolId || !personId) return;
    const abort = new AbortController();
    read(schoolId, personId, abort.signal).then(
      record => { if (!abort.signal.aborted) setFound({ key, email: record.email }); },
      () => { if (!abort.signal.aborted) setFound({ key, email: null }); });
    return () => abort.abort();
  }, [read, key, schoolId, personId]);
  return key && found?.key === key ? found.email : null;
}

/** Wraps a family access block: `render` gets the open contact's own email, or else the family guardian's. */
export function GuardianSuggestion({ read, schoolId, card, family, ownEmail, render }: {
  read: PeopleApi['read']; schoolId: string; card: CardState; family: FamilyItem; ownEmail: string | null;
  render: (suggestedEmail: string | null) => React.ReactElement;
}): React.ReactElement {
  const guardian = ownEmail ? null : guardianToRead(card, family);
  const read_ = useGuardianEmail(read, schoolId, guardian);
  return render(ownEmail ?? read_);
}
