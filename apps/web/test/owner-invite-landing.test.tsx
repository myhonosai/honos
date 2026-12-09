import { afterEach, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { ownerInviteLink } from '@hon/contracts';
import { dropOwnerInvite, landOwnerInvite, readOwnerInvite, OWNER_INVITE_FINISH_PATH } from '../src/components/owner-invite/store';
import { POST_LOGIN_INTENTS } from '../src/server/post-login-intent';

// The page the owner invitation email's button opens: keep the invitation for this tab, strip the address, go to accept.
afterEach(() => { vi.unstubAllGlobals(); });
const id = '00000000-0000-4000-8000-000000000001', token = 'A'.repeat(43);
function storage() { const m = new Map<string, string>(); return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) }; }

it('the emailed link carries the invitation only in the fragment', () => {
  const link = ownerInviteLink('https://app.example.org', id, token);
  expect(link).toBe(`https://app.example.org/owner-invite#i=${id}&c=${token}`);
  expect(new URL(link).search).toBe('');
});

it('keeps the invitation for this tab, removes it from the address, and is gone once dropped', () => {
  const replaceState = vi.fn();
  vi.stubGlobal('sessionStorage', storage()); vi.stubGlobal('history', { replaceState });
  vi.stubGlobal('location', { hash: `#i=${id}&c=${token}`, pathname: '/owner-invite' });
  expect(landOwnerInvite()).toBe('READY');
  expect(replaceState).toHaveBeenCalledWith(null, '', '/owner-invite');
  expect(readOwnerInvite()).toEqual({ invitationId: id, token });
  dropOwnerInvite(); expect(readOwnerInvite()).toBeNull();
  vi.stubGlobal('location', { hash: '#i=broken', pathname: '/owner-invite' }); expect(landOwnerInvite()).toBe('INCOMPLETE');
});

it('says when the browser cannot keep it', () => {
  vi.stubGlobal('sessionStorage', { setItem: () => { throw new Error('blocked'); }, getItem: () => null, removeItem: () => {} });
  vi.stubGlobal('history', { replaceState: () => {} });
  vi.stubGlobal('location', { hash: `#i=${id}&c=${token}`, pathname: '/owner-invite' });
  expect(landOwnerInvite()).toBe('STORAGE');
});

it('finishes on the acceptance page, which sign-in returns to, and is in the route manifest', () => {
  expect(OWNER_INVITE_FINISH_PATH).toBe('/account/owner-invitation');
  expect(POST_LOGIN_INTENTS['owner-invitation']).toBe('/account/owner-invitation');
  expect(readFileSync('src/app/account/owner-invitation/page.tsx', 'utf8')).toContain('requireVerifiedWebSession(OWNER_INVITATION_SIGN_IN)');
  const manifest = JSON.parse(readFileSync('public/manus-routes.json', 'utf8')) as { routes: { path: string }[] };
  expect(manifest.routes.some(r => r.path === '/owner-invite')).toBe(true);
});
