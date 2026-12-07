import type { Metadata } from 'next';
import { SchoolStudentTransfersPage } from '../../../../components/organization-crm/school-transfers';
import { requireVerifiedWebSession } from '../../../../server/require-web-session';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'HON | Moved students', referrer: 'no-referrer', robots: { index: false, follow: false } };

/** Moved students (0755): the API re-proves people.read at this location on every call; this page only asks. */
export default async function MovedStudentsRoute() { await requireVerifiedWebSession(); return <SchoolStudentTransfersPage />; }
