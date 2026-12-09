import type { Metadata } from 'next';
import { SchoolAssistantSettings } from '../../../../components/school-assistants/school-assistants';
import { requireVerifiedWebSession } from '../../../../server/require-web-session';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'HON | AI assistants', referrer: 'no-referrer', robots: { index: false, follow: false } };

/** The assistants API decides every permission for the verified school (owners only); this page only asks. */
export default async function SchoolAssistantsPage() { await requireVerifiedWebSession(); return <SchoolAssistantSettings />; }
