import type { Metadata } from 'next';
import { HqTrialEmails } from '../../../../components/hq-trial-emails/hq-trial-emails';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'HON HQ | Trial emails', referrer: 'no-referrer', robots: { index: false, follow: false } };

/** The HQ layout verifies the session; the trial emails API decides (onboarding to read, HQ owner to switch) on every read and command. */
export default function HqTrialEmailsRoute(): React.ReactElement {
  return <HqTrialEmails/>;
}
