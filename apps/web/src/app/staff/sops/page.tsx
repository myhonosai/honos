import type { Metadata } from 'next';
import { SchoolSopsPage } from '../../../components/school-sops/school-sops';
import { requireVerifiedWebSession } from '../../../server/require-web-session';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'HON | Staff SOPs', referrer: 'no-referrer', robots: { index: false, follow: false } };

/** The SOP API decides every permission for the verified school; this page only asks. */
export default async function StaffSopsPage() { await requireVerifiedWebSession(); return <SchoolSopsPage />; }
