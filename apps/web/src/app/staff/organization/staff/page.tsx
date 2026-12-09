import type { Metadata } from 'next';
import { OrganizationCrmPage } from '../../../../components/organization-crm/organization-crm';
import { requireVerifiedWebSession } from '../../../../server/require-web-session';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'HON | Organization CRM | Staff and regions', referrer: 'no-referrer', robots: { index: false, follow: false } };

/** Organization CRM > Staff and regions: the API re-proves the live group owner on every call; this page only asks. */
export default async function OrganizationCrmAreaRoute() { await requireVerifiedWebSession(); return <OrganizationCrmPage area="staff" />; }
