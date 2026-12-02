import type { Metadata } from 'next';
import { HqAvatars } from '../../../../../components/hq-creative/hq-avatars';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'HON HQ | Avatars', referrer: 'no-referrer', robots: { index: false, follow: false } };

/** The HQ layout verifies the session; the creative API decides HQ marketing authority on every read and command (0723). */
export default function HqAvatarsPage(): React.ReactElement { return <HqAvatars/>; }
