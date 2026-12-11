'use client';

import React, { useEffect, useState } from 'react';
import type { SaasScheduleBindingView } from '@hon/contracts';
import { useLocale } from '../localization/provider';
import { readScheduleBinding, UpgradeError } from '../plan-upgrade/http';
import styles from './subscription.module.css';

/**
 * B0 P3: the return from Stripe's payment page. The redirect itself proves nothing: this re-reads the school's own binding
 * (school-scoped server read) until HON has verified the payment from Stripe's signed event and access is decided. It never
 * grants anything and stops polling after a few minutes.
 */
type State = { kind: 'checking'; view: SaasScheduleBindingView | null } | { kind: 'active'; view: SaasScheduleBindingView }
  | { kind: 'review'; view: SaasScheduleBindingView } | { kind: 'ended'; view: SaasScheduleBindingView } | { kind: 'slow' } | { kind: 'failed'; error: UpgradeError };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TERMINAL = ['EXPIRED_UNPAID', 'VOIDED_PROVIDER_FAILED', 'CANCELLED_BEFORE_PAYMENT', 'REFUNDED_ENDED', 'SWITCHED_TO_LIFETIME'];
const DELAYS = [1500, 2000, 3000, 4000, 5000, 8000, 10000, 15000, 15000, 20000, 30000, 30000, 30000];

export function classifyBinding(view: SaasScheduleBindingView): State['kind'] {
  if (view.status === 'ACTIVE' && view.access.accessActivation === 'APPLIED') return 'active';
  if (view.status === 'NEEDS_REVIEW' || view.access.accessActivation === 'NEEDS_REVIEW') return 'review';
  if (TERMINAL.includes(view.status)) return 'ended';
  return 'checking';
}

export function CheckoutReturn({ schoolId, bindingId, result }: { schoolId: string | null; bindingId: string; result: string | null }): React.ReactElement | null {
  const { t } = useLocale();
  const [state, setState] = useState<State>({ kind: 'checking', view: null });
  const cancelled = result === 'cancelled';
  useEffect(() => {
    if (!schoolId || !UUID.test(bindingId) || cancelled) return;
    let live = true, timer: ReturnType<typeof setTimeout> | undefined, step = 0;
    const poll = async () => {
      try {
        const view = await readScheduleBinding(schoolId, bindingId); if (!live) return;
        const kind = classifyBinding(view);
        if (kind === 'checking') {
          setState({ kind: 'checking', view });
          if (step < DELAYS.length) timer = setTimeout(() => void poll(), DELAYS[step++]); else setState({ kind: 'slow' });
        } else setState({ kind, view } as State);
      } catch (e) { if (live) setState({ kind: 'failed', error: e instanceof UpgradeError ? e : new UpgradeError('UNAVAILABLE') }); }
    };
    void poll();
    return () => { live = false; if (timer) clearTimeout(timer); };
  }, [schoolId, bindingId, cancelled]);
  if (!UUID.test(bindingId)) return null;

  const message = cancelled ? t('Payment was cancelled on the payment page. Nothing was charged. You can subscribe again below.')
    : !schoolId ? t('Verifying your school…')
    : state.kind === 'active' ? t('Payment received. Your HON OS plan is active.')
    : state.kind === 'review' ? t('Payment received. HQ is checking one detail before turning on access. Nothing more is needed from you.')
    : state.kind === 'ended' ? t('This subscription is no longer in effect. Nothing more will be charged for it.')
    : state.kind === 'slow' ? t('Still waiting for the payment confirmation from Stripe. This page will show it once it arrives; refresh in a few minutes.')
    : state.kind === 'failed' ? (state.error.code === 'FORBIDDEN' ? t('Only someone allowed to buy for this school can see this payment.') : t('HON could not check the payment right now. Refresh to try again; nothing is charged twice.'))
    : state.view?.status === 'BOUND_TEST_ONLY' || state.view?.status === 'ACTIVE' ? t('Payment received. Turning on access…')
    : t('Checking your payment with Stripe…');
  return <p role="status" aria-live="polite" className={styles.returnNotice} data-checkout-return={cancelled ? 'cancelled' : state.kind}>{message}</p>;
}
