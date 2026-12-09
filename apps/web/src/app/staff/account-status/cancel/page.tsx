import type { Metadata } from 'next';
import { HonCancel } from '../../../../components/school-support/cancel';
import { requireVerifiedWebSession } from '../../../../server/require-web-session';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'HON | Cancel or pause HON OS', referrer: 'no-referrer', robots: { index: false, follow: false } };

/** 0777: the support API decides who may ask (the school owner) and what this school sees; this page only asks. */
export default async function CancelPage() { await requireVerifiedWebSession(); return <HonCancel />; }
