import React from 'react';
import { SchoolSubscription } from '../../../components/school-subscription/subscription';

export const metadata = { title: 'HON OS | School subscription', description: 'Your HON OS plan, offers for your school and checkout status.' };

/** Existing /staff layout verifies sign-in. No school billing authority is inferred here. */
export default function SchoolSubscriptionPage(): React.ReactElement { return <SchoolSubscription/>; }
