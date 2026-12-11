'use client';
import React, { createContext, useContext, type ReactNode } from 'react';

/**
 * Organization CRM as its own layer (/org, 0785): the group the shell opened, from the person's own "my organizations" read.
 * Presentation and navigation only: every Organization CRM API call re-proves the live group owner.
 */
export type OrganizationLayer = Readonly<{ organizationId: string; organizationName: string; locations: readonly Readonly<{ schoolId: string; name: string }>[] }>;
const Context = createContext<OrganizationLayer | null>(null);
export function OrganizationLayerProvider({ value, children }: { value: OrganizationLayer | null; children?: ReactNode }): React.ReactElement {
  return <Context.Provider value={value}>{children}</Context.Provider>;
}
/** The /org group, or null on School CRM pages. */
export function useOrganizationLayer(): OrganizationLayer | null { return useContext(Context); }
