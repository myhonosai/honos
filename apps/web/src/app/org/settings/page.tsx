import type { Metadata } from 'next';
import { OrganizationCrmPage } from '../../../components/organization-crm/organization-crm';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'HON | Organization CRM | Settings', referrer: 'no-referrer', robots: { index: false, follow: false } };

/** Organization CRM > Settings: the /org layout checks the session; the API re-proves the live group owner on every call. */
export default function OrganizationCrmAreaRoute() { return <OrganizationCrmPage area="settings" />; }
