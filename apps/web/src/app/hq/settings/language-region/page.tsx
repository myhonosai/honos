import React from 'react';
import { requireVerifiedWebSession } from '../../../../server/require-web-session';
import { LanguageRegionSettings } from '../../../../components/localization/settings';
export const dynamic = 'force-dynamic';
export const metadata = { title: 'HON HQ | Language & Region', robots: { index: false, follow: false }, referrer: 'no-referrer' };
/** Inside the HQ shell (the HQ layout), so the HQ menu stays around it. */
export default async function HqLanguageRegionPage(): Promise<React.ReactElement> { await requireVerifiedWebSession(); return <LanguageRegionSettings/>; }
