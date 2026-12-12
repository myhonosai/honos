import type { Metadata } from 'next';
import { HqLivePayments } from '../../../../components/hq-live-payments/hq-live-payments';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'HON HQ | Payments', referrer: 'no-referrer', robots: { index: false, follow: false } };

/** The HQ layout verifies the session; the database decides who may read the switches and who may change them. */
export default function HqLivePaymentsPage() { return <HqLivePayments />; }
