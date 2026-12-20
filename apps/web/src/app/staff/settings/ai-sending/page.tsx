import type { Metadata } from 'next';
import { AiAutoSendSettingsPage } from '../../../../components/ai-auto-send/ai-auto-send';
import { requireVerifiedWebSession } from '../../../../server/require-web-session';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'HON | Automatic AI sending', referrer: 'no-referrer', robots: { index: false, follow: false } };

/** 0813: the school owner's switch for automatic AI sending; the API decides who may read or change it. */
export default async function AiSendingSettingsPage() { await requireVerifiedWebSession(); return <AiAutoSendSettingsPage />; }
