import type { Metadata } from 'next';
import { ContactDuplicatesPage } from '../../../../components/people/contact-duplicates';
import { requireVerifiedWebSession } from '../../../../server/require-web-session';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'HON | Possible duplicates', referrer: 'no-referrer', robots: { index: false, follow: false } };

/** Possible duplicates (0794): the API re-proves people.merge at this school on every call; this page only asks. */
export default async function ContactDuplicatesRoute() { await requireVerifiedWebSession(); return <ContactDuplicatesPage />; }
