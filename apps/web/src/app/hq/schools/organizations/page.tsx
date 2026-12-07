import type { Metadata } from 'next';
import { HqOrganizations } from '../../../../components/hq-organizations/organizations';
import { HqOnboardingPanel } from '../../../../components/hq-onboarding-panel';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'HON HQ | Organizations', referrer: 'no-referrer', robots: { index: false, follow: false } };

/** The HQ layout verifies the session; the server decides HQ authority on every read and command. */
export default function HqOrganizationsPage(): React.ReactElement {
  return <><HqOrganizations/><HqOnboardingPanel organization/></>;
}
