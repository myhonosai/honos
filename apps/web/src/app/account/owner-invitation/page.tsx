import { SchoolOwnerInvitations } from '../../../components/owner-invitations/workbench';
import { requireVerifiedWebSession } from '../../../server/require-web-session';
import { OWNER_INVITATION_SIGN_IN } from '../../../server/post-login-intent';
export const dynamic='force-dynamic';
export const metadata={title:'HON OS | Owner invitation',robots:{index:false,follow:false},referrer:'no-referrer' as const};
// Sign-in comes back here (not the workspace picker, which a not-yet-owner cannot pass).
export default async function Page(){await requireVerifiedWebSession(OWNER_INVITATION_SIGN_IN);return <SchoolOwnerInvitations/>;}
