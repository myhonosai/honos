import React from 'react';
import { requireVerifiedWebSession } from '../../../../server/require-web-session';
import { HqContactSettings } from '../../../../components/hq-contact/hq-contact';
export const dynamic = 'force-dynamic';
export const metadata = { title: 'HON OS | Texts from HON', robots: { index: false, follow: false }, referrer: 'no-referrer' };
/** Inside the School CRM shell (the staff layout), so the school menu stays around it. */
export default async function StaffTextsFromHonPage(): Promise<React.ReactElement> { await requireVerifiedWebSession(); return <HqContactSettings/>; }
