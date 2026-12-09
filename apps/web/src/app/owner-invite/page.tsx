import React from 'react';
import { OwnerInviteLanding } from '../../components/owner-invite/landing';

// The page the emailed "Accept my owner invitation" button opens. Public, reads nothing on the server: the invitation
// rides in the address fragment, which browsers never send. The page keeps it for this tab and moves on.
export const dynamic = 'force-dynamic';
export const metadata = { title: 'HON OS | Owner invitation', referrer: 'no-referrer' as const, robots: { index: false, follow: false } };
export default function Page(): React.ReactElement { return <OwnerInviteLanding />; }
