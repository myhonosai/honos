import type { Metadata } from 'next';
import { Autopay } from '../../../../components/autopay/autopay';
import { requireVerifiedWebSession } from '../../../../server/require-web-session';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'HON | Autopay', referrer: 'no-referrer', robots: { index: false, follow: false } };

/** The school payment API decides every permission for the verified school; this page only asks. */
export default async function AutopayPage() { await requireVerifiedWebSession(); return <Autopay />; }
