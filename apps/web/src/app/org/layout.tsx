import React from 'react';
import type { ReactNode } from 'react';
import { OrganizationShell } from '../../components/organization-shell/shell';
import { requireVerifiedWebSession } from '../../server/require-web-session';

export const dynamic = 'force-dynamic';

/**
 * Organization CRM as its own layer (owner 2026-12-10): identity gate, then the group shell. The shell receives identity
 * continuity only; every Organization CRM API call re-proves the live group owner.
 */
export default async function OrganizationLayout({ children }: { children: ReactNode }): Promise<ReactNode> {
  const identity = await requireVerifiedWebSession();
  return <OrganizationShell key={identity.viewKey} sessionSubject={identity.externalSubject}>{children}</OrganizationShell>;
}
