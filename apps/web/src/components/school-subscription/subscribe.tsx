'use client';

import React, { useEffect, useState } from 'react';
import { saasLocationTotalMinor, type SaasHonOsSchoolOffer, type SaasPriceAcceptancePreview, type SaasScheduleStartReceipt, type SaasSchoolLocationPricing, type SaasSchoolPriceSchedules } from '@hon/contracts';
import { useLocale } from '../localization/provider';
import { newKey, previewTerms, readLocationPricing, readSchoolPriceSchedules, subscribe, UpgradeError, type SubscribeKeys } from '../plan-upgrade/http';
import type { SchoolAccount } from './http';
import styles from './subscription.module.css';

/**
 * Plan builder piece 5 (owner 2026-11-28: "limited but opens up when they opt in to regular subscription"). The Upgrade
 * button lands here. The school owner picks a HON OS price, reads the exact terms HQ prepared, agrees, and HON records the
 * subscription and starts the test-mode schedule. Locks lift only after the server verifies the first payment; this page
 * never grants access. While payments are not connected (payment program not in test mode) nothing is sent at all, so no
 * agreement is recorded that a later real subscription would trip over.
 */
type Phase = { kind: 'idle' } | { kind: 'loading' } | { kind: 'review'; preview: SaasPriceAcceptancePreview }
  | { kind: 'sending'; preview: SaasPriceAcceptancePreview } | { kind: 'done'; started: SaasScheduleStartReceipt }
  | { kind: 'failed'; preview: SaasPriceAcceptancePreview | null; error: UpgradeError };
const KIND_ORDER = ['REGULAR_MONTHLY', 'REGULAR_ANNUAL', 'FOUNDER_MONTHLY', 'FOUNDER_ANNUAL'] as const;

export function SubscribeToPlan({ account, offers }: { account: SchoolAccount | null; offers: readonly SaasHonOsSchoolOffer[] | null }): React.ReactElement {
  const { t, money } = useLocale();
  const schoolId = account?.context.schoolId ?? null;
  const open = account?.plan.payments.status === 'TEST_MODE';
  const [schedules, setSchedules] = useState<SaasSchoolPriceSchedules | null>(null);
  const [readFailed, setReadFailed] = useState(false);
  const [locations, setLocations] = useState<SaasSchoolLocationPricing | null>(null);
  const [chosen, setChosen] = useState<string | null>(null);
  const [agreed, setAgreed] = useState(false);
  const [phase, setPhase] = useState<Phase>({ kind: 'idle' });
  const [keys, setKeys] = useState<Record<string, SubscribeKeys>>({});

  useEffect(() => {
    setSchedules(null); setLocations(null); setReadFailed(false); setPhase({ kind: 'idle' });
    if (!schoolId || !open) return;
    let live = true;
    // 0811: a group pays per location. Both reads must succeed before a price is offered, so the total shown is the total sent.
    Promise.all([readSchoolPriceSchedules(schoolId), readLocationPricing(schoolId)])
      .then(([s, l]) => { if (live) { setLocations(l); setSchedules(s); } }, () => { if (live) setReadFailed(true); });
    return () => { live = false; };
  }, [schoolId, open]);

  const scheduleOf = (offerId: string) => schedules?.schedules.find(s => s.offerId.toLowerCase() === offerId.toLowerCase()) ?? null;
  const totalOf = (o: SaasHonOsSchoolOffer) => locations ? saasLocationTotalMinor(locations, o.offerKind, o.priceMinor) : null;
  const choices = (offers ?? []).filter(o => (KIND_ORDER as readonly string[]).includes(o.offerKind) && scheduleOf(o.offerId) && totalOf(o) !== null)
    .sort((a, b) => KIND_ORDER.indexOf(a.offerKind as typeof KIND_ORDER[number]) - KIND_ORDER.indexOf(b.offerKind as typeof KIND_ORDER[number]));
  const selected = choices.find(o => o.offerId === chosen) ?? choices.find(o => o.offerKind === 'REGULAR_MONTHLY') ?? choices[0] ?? null;
  const busy = phase.kind === 'loading' || phase.kind === 'sending';

  async function review() {
    if (!schoolId || !selected) return;
    const schedule = scheduleOf(selected.offerId); if (!schedule) return;
    setAgreed(false); setPhase({ kind: 'loading' });
    try { setPhase({ kind: 'review', preview: await previewTerms(schoolId, schedule.scheduleId) }); }
    catch (e) { setPhase({ kind: 'failed', preview: null, error: e instanceof UpgradeError ? e : new UpgradeError('UNAVAILABLE') }); }
  }
  async function confirm(preview: SaasPriceAcceptancePreview) {
    if (!schoolId) return;
    const id = preview.schedule.scheduleId;
    const k = keys[id] ?? { accept: newKey(), generation: newKey(), binding: newKey() };
    setKeys(prev => ({ ...prev, [id]: k })); setPhase({ kind: 'sending', preview });
    try {
      const total = selected && selected.offerId.toLowerCase() === preview.schedule.offerId.toLowerCase() ? totalOf(selected) : null;
      if (total === null) throw new UpgradeError('SAAS_LOCATION_PRICE_CONFIRMATION_REQUIRED', 422);
      const started = await subscribe(schoolId, preview, k, total);
      setPhase({ kind: 'done', started });
      // B0 P3: Stripe's own payment page. HON never sees card details; access waits for Stripe's verified payment.
      if (started.checkout?.outcome === 'OPENED' && started.checkout.checkoutUrl) window.location.assign(started.checkout.checkoutUrl);
      else if (started.checkout?.outcome === 'ALREADY_PAID') window.location.assign(`/staff/subscription?binding=${started.binding.bindingId}&result=success`);
    }
    catch (e) { setPhase({ kind: 'failed', preview, error: e instanceof UpgradeError ? e : new UpgradeError('UNKNOWN', 0, true) }); }
  }

  const per = (o: SaasHonOsSchoolOffer) => o.billingInterval === 'ANNUAL' ? t('/ year') : t('/ month');
  const extraCount = locations?.extraLocationCount ?? 0;
  const breakdown = (o: SaasHonOsSchoolOffer) => {
    const total = totalOf(o);
    return !extraCount || total === null ? null
      : t('{base} first location + {count} × {unit} extra locations', { base: money(o.priceMinor), count: extraCount, unit: money((total - o.priceMinor) / extraCount) });
  };
  const priceLine = (o: SaasHonOsSchoolOffer) => {
    const parts = breakdown(o);
    return parts ? `${money(totalOf(o)!)} ${per(o)} · ${parts}` : `${money(o.priceMinor)} ${per(o)}`;
  };
  const failure = (e: UpgradeError) => e.code === 'SAAS_SCHEDULE_PROVIDER_UNAVAILABLE' || e.code === 'SAAS_SCHEDULE_BINDING_RECONCILIATION_REQUIRED' || e.status === 503
    ? t('Subscribing is not available yet: payments are not connected. Nothing was charged.')
    : e.code === 'FORBIDDEN' ? t('Only someone allowed to buy for this school can subscribe.')
    : e.code === 'SAAS_PRICE_ACCEPTANCE_BLOCKED' || e.code === 'SAAS_OFFER_NOT_AVAILABLE' ? t('This price is no longer available. Refresh the page to see current prices.')
    : e.code === 'SAAS_LOCATION_PRICE_CONFIRMATION_REQUIRED' ? t('Your number of locations changed. Refresh the page to see the new total. Nothing was charged.')
    : e.code === 'SAAS_LOCATION_PRICE_UNAVAILABLE' ? t('This price is not available for a group with several locations yet. Nothing was charged.')
    : e.uncertain ? t('HON could not confirm the result. Try again: it repeats the same request and never subscribes twice.')
    : t('HON could not load this step. Nothing was charged. Try again in a moment.');

  return <section id="subscribe" className={styles.honOsPrices} aria-labelledby="subscribe-title" data-plan-subscribe="">
    <p className={styles.kicker}>{t('SUBSCRIBE')}</p>
    <h2 id="subscribe-title">{t('Subscribe to HON OS')}</h2>
    <p className={styles.small}>{t('Subscribing unlocks every feature your plan includes, once your first payment is verified.')}</p>
    {!account ? <p className={styles.small} role="status">{t('Verifying your school…')}</p>
      : !open ? <p className={styles.small} role="status" data-subscribe-unavailable="">{t('Subscribing is not available yet: payments are not connected. Nothing is charged on this page.')}</p>
      : readFailed ? <p className={styles.small} role="status">{t('HON could not load the checkout terms. Only someone allowed to buy for this school can subscribe.')}</p>
      : !schedules ? <p className={styles.small} role="status">{t('Loading checkout terms…')}</p>
      : choices.length === 0 ? <p className={styles.small} role="status">{t('HQ has not prepared checkout terms for these prices yet.')}</p>
      : <>
        <fieldset className={styles.offers} disabled={busy || phase.kind === 'done'}><legend>{t('Choose a price')}</legend>
          {choices.map(o => <label key={o.offerId} className={selected?.offerId === o.offerId ? styles.chosenOffer : ''}>
            <input type="radio" name="subscribe-offer" value={o.offerId} checked={selected?.offerId === o.offerId}
              onChange={() => { setChosen(o.offerId); setAgreed(false); setPhase({ kind: 'idle' }); }}/>
            <span><strong>{o.displayName}</strong><small>{priceLine(o)}{o.founder ? ` · ${t('Founder price')}` : ''}</small></span></label>)}
        </fieldset>
        {(phase.kind === 'idle' || phase.kind === 'loading' || (phase.kind === 'failed' && !phase.preview)) &&
          <button type="button" className={styles.primary} disabled={busy || !selected} onClick={() => void review()} data-subscribe-review="">
            {phase.kind === 'loading' ? t('Loading terms…') : t('Review terms')}</button>}
        {(phase.kind === 'review' || phase.kind === 'sending' || (phase.kind === 'failed' && phase.preview)) && (() => {
          const preview = phase.kind === 'failed' ? phase.preview! : phase.preview;
          return <div data-subscribe-terms="">
            <p>{preview.schedule.disclosureText}</p>
            {extraCount > 0 && selected && <p data-subscribe-locations="">{t('Your organization has {count} locations, so you pay {total} {per}: {line}.', {
              count: extraCount + 1, total: money(totalOf(selected) ?? selected.priceMinor), per: per(selected), line: breakdown(selected) ?? '' })}</p>}
            <p className={styles.small}>{t('Refund window: {days} days.', { days: preview.schedule.refundTerms.windowDays })}</p>
            {preview.blockers.length > 0 ? <p className={styles.small} role="alert">{preview.blockers.includes('ALREADY_ACCEPTED')
              ? t('Your school already agreed to these terms. HQ will finish setting up your subscription.')
              : t('This price is not available for your school right now.')}</p>
              : <><label className={styles.confirm}><input type="checkbox" checked={agreed} disabled={busy} onChange={e => setAgreed(e.target.checked)}/>
                <span>{t('I am allowed to buy for this school, and I agree to these prices and terms.')}</span></label>
                <button type="button" className={styles.primary} disabled={!agreed || busy} onClick={() => void confirm(preview)} data-subscribe-confirm="">
                  {phase.kind === 'sending' ? t('Subscribing…') : phase.kind === 'failed' && phase.error.uncertain ? t('Try again') : t('Subscribe')}</button></>}
          </div>;
        })()}
        {phase.kind === 'done' && <p role="status" data-subscribe-done="">{phase.started.checkout?.outcome === 'OPENED'
          ? t('Opening the secure payment page…')
          : phase.started.checkout?.outcome === 'ALREADY_PAID' ? t('Payment received. Turning on access…')
          : t('Subscription started in test mode. Your features unlock once HON verifies your first payment.')}</p>}
      </>}
    {phase.kind === 'failed' && <p className={styles.small} role="alert" data-subscribe-error={phase.error.code}>{failure(phase.error)}</p>}
    <p className={styles.small}>{t('Card details go only to Stripe, never to HON. A started subscription is not proof of payment.')}</p>
  </section>;
}
