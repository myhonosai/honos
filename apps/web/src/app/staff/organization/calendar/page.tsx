import type { Metadata } from 'next';
import { OrganizationCrmPage } from '../../../../components/organization-crm/organization-crm';
import { requireVerifiedWebSession } from '../../../../server/require-web-session';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'HON | Organization CRM | Calendar', referrer: 'no-referrer', robots: { index: false, follow: false } };

/** Organization CRM > Calendar: the API re-proves the live group owner on every call; this page only asks. */
export default async function OrganizationCrmAreaRoute() { await requireVerifiedWebSession(); return <OrganizationCrmPage area="calendar" />; }
