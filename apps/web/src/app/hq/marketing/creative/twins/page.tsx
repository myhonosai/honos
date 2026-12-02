import type { Metadata } from 'next';
import { HqTwins } from '../../../../../components/hq-creative/hq-twins';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'HON HQ | Digital twin', referrer: 'no-referrer', robots: { index: false, follow: false } };

/** The HQ layout verifies the session; the creative API decides HQ marketing authority and the signer on every read and command (0725). */
export default function HqTwinsPage(): React.ReactElement { return <HqTwins/>; }
