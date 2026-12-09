import { parseFamilyInviteFragment } from '@hon/contracts';

/**
 * The owner invitation opened from its email, kept for this browser tab only (sessionStorage) so it survives the trip
 * through sign-in. It is removed once used. Holding it here is safe because the token alone gives nobody access:
 * accepting needs a HON-verified sign-in with the invited email as well. Same `#i=<id>&c=<token>` form as the family link.
 */
export type OwnerInvite = Readonly<{ invitationId: string; token: string }>;
const KEY = 'hon.owner-invite';
const box = (): Storage | null => { try { return globalThis.sessionStorage ?? null; } catch { return null; } };
export function keepOwnerInvite(invite: OwnerInvite): boolean {
  try { const store = box(); if (!store) return false; store.setItem(KEY, `#i=${invite.invitationId}&c=${invite.token}`); return true; } catch { return false; }
}
export function readOwnerInvite(): OwnerInvite | null {
  try { const value = box()?.getItem(KEY); return value ? parseFamilyInviteFragment(value) : null; } catch { return null; }
}
export function dropOwnerInvite(): void { try { box()?.removeItem(KEY); } catch { /* nothing kept */ } }
/** Takes the invitation out of the address and removes it from the address bar and history entry at once. */
export function takeOwnerInviteFromAddress(): OwnerInvite | null {
  const location = globalThis.location; if (!location) return null;
  const invite = parseFamilyInviteFragment(location.hash);
  if (location.hash) { try { globalThis.history?.replaceState(null, '', location.pathname); } catch { /* address unchanged */ } }
  return invite;
}
export const OWNER_INVITE_FINISH_PATH = '/account/owner-invitation';
export type OwnerLandingState = 'OPENING' | 'READY' | 'INCOMPLETE' | 'STORAGE';
export function landOwnerInvite(): OwnerLandingState {
  const fromAddress = takeOwnerInviteFromAddress();
  if (fromAddress) return keepOwnerInvite(fromAddress) ? 'READY' : 'STORAGE';
  return readOwnerInvite() ? 'READY' : 'INCOMPLETE';
}
