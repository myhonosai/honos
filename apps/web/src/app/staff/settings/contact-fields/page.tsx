import type { Metadata } from 'next';
import { ContactFieldsPage } from '../../../../components/contact-fields/contact-fields-settings';
import { requireVerifiedWebSession } from '../../../../server/require-web-session';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'HON | Contact fields', referrer: 'no-referrer', robots: { index: false, follow: false } };

/** The contact fields API decides every permission for the verified school; this page only asks. */
export default async function ContactFieldsRoute() { await requireVerifiedWebSession(); return <ContactFieldsPage />; }
