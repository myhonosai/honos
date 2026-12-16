import type { Metadata } from 'next';
import { StaffMetaConversions } from '../../../../components/meta-conversions/staff-meta-conversions';
import { requireVerifiedWebSession } from '../../../../server/require-web-session';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'HON | Meta conversions', referrer: 'no-referrer', robots: { index: false, follow: false } };

/** The Meta conversions API decides every permission for the verified school; this page only asks. */
export default async function MetaConversionsPage() { await requireVerifiedWebSession(); return <StaffMetaConversions />; }
