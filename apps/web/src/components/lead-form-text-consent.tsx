import React from 'react';
import type { LeadFormTextConsent } from '@hon/contracts';

/**
 * TX1 (0727): the two A2P 10DLC text boxes on every published lead form (the HON form page and the school website form).
 * Carriers reject one box that mixes marketing and non-marketing texts, so there are two, both unticked and optional. The
 * wording comes from the database exactly as it is recorded in the consent proof; it is shown verbatim, never rewritten.
 * Privacy policy and terms links sit right under the boxes so they can be read before submitting.
 */
export function LeadFormTextConsentBoxes({ consent, service, marketing, onService, onMarketing, className, linkClassName }: {
  consent: LeadFormTextConsent; service: boolean; marketing: boolean;
  onService: (checked: boolean) => void; onMarketing: (checked: boolean) => void; className?: string | undefined; linkClassName?: string | undefined;
}) {
  return <fieldset data-text-consent={consent.version} style={{ border: 0, padding: 0, margin: 0 }}>
    <legend>Text messages (optional)</legend>
    <label className={className}><input type="checkbox" name="text-service-opt-in" checked={service} onChange={e => onService(e.target.checked)} />{consent.service}</label>
    <label className={className}><input type="checkbox" name="text-marketing-opt-in" checked={marketing} onChange={e => onMarketing(e.target.checked)} />{consent.marketing}</label>
    <p className={linkClassName}><a href={consent.privacyUrl} target="_blank" rel="noopener">Privacy policy</a> · <a href={consent.termsUrl} target="_blank" rel="noopener">Terms</a></p>
  </fieldset>;
}

/** What a submission adds for the two boxes: each tick only when ticked, and the wording version with any tick. */
export function textConsentInput(consent: LeadFormTextConsent, service: boolean, marketing: boolean): Record<string, string | boolean> {
  if (!service && !marketing) return {};
  return { ...(service ? { textServiceOptIn: true } : {}), ...(marketing ? { textMarketingOptIn: true } : {}), textConsentVersion: consent.version };
}
