import React from 'react';
import { SchoolSubscription } from '../../../components/school-subscription/subscription';

export const metadata = { title: 'HON OS | School subscription', description: 'Compare HON Core and Complete, review school-authorized offers and verify test checkout status.' };

type Props = { searchParams: Promise<{ binding?: unknown; result?: unknown }> };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Existing /staff layout verifies sign-in. No school billing authority is inferred here; the return query only says which
 * of the school's own bindings to re-read (B0 P3), never that anything was paid. */
export default async function SchoolSubscriptionPage({ searchParams }: Props): Promise<React.ReactElement> {
  const q = await searchParams;
  const binding = typeof q.binding === 'string' && UUID.test(q.binding) ? q.binding.toLowerCase() : null;
  const result = q.result === 'success' || q.result === 'cancelled' ? q.result : null;
  return <SchoolSubscription returnedFromCheckout={binding !== null} returnBinding={binding} returnResult={result}/>;
}
