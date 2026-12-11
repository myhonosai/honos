import React from 'react';
import { requireVerifiedWebSession } from '../../../../server/require-web-session';
import { LanguageRegionSettings } from '../../../../components/localization/settings';
export const dynamic = 'force-dynamic';
export const metadata = { title: 'HON OS | Language & Region', robots: { index: false, follow: false }, referrer: 'no-referrer' };
/** Inside the School CRM shell (the staff layout), so the school menu stays around it. */
export default async function StaffLanguageRegionPage(): Promise<React.ReactElement> { await requireVerifiedWebSession(); return <LanguageRegionSettings/>; }
