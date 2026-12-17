import type { Metadata } from 'next';
import { SchoolReportsPage } from '../../../components/school-reports/school-reports';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'HON | Organization CRM | Reports', referrer: 'no-referrer', robots: { index: false, follow: false } };

/** Organization CRM > Reports: every location side by side (0332); the server shows only locations where this person may see reports. */
export default function OrganizationCrmAreaRoute() { return <SchoolReportsPage initialScope="ALL" initialView="MONTHLY" />; }
