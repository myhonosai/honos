import type { Metadata } from 'next';
import { SchoolReviewRequests } from '../../../../components/school-review-requests/requests';
import { SchoolReviews } from '../../../../components/school-reviews/reviews';
import { requireVerifiedWebSession } from '../../../../server/require-web-session';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'HON | Reviews', referrer: 'no-referrer', robots: { index: false, follow: false } };

/** The reviews APIs decide every permission and whether reading, replying, Marcus or sending review requests is turned on; this page only asks. */
export default async function ReviewsPage() { await requireVerifiedWebSession(); return <div style={{ display: 'grid', gap: 16 }}><SchoolReviews /><SchoolReviewRequests /></div>; }
