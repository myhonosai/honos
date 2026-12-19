import type { Metadata } from 'next';
import { StaffAlertSettings } from '../../../../components/staff-alerts/staff-alert-settings';
import { requireVerifiedWebSession } from '../../../../server/require-web-session';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'HON | Staff alerts', referrer: 'no-referrer', robots: { index: false, follow: false } };

/** Each person's own email alert switches; the staff alerts API decides every permission for the verified school. */
export default async function StaffAlertSettingsPage() { await requireVerifiedWebSession(); return <StaffAlertSettings />; }
