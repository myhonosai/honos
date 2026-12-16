import type { Metadata } from 'next';
import { StaffParentAlerts } from '../../../../components/parent-alerts/staff-parent-alerts';
import { requireVerifiedWebSession } from '../../../../server/require-web-session';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'HON | Parent app notifications', referrer: 'no-referrer', robots: { index: false, follow: false } };

/** The parent alerts API decides every permission for the verified school; this page only asks. */
export default async function ParentAlertsPage() { await requireVerifiedWebSession(); return <StaffParentAlerts />; }
