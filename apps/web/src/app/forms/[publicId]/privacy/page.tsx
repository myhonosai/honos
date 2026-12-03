import React from 'react';
import type { Metadata } from 'next';
import { FormPolicyView } from '../../../../components/form-policy';

export const metadata: Metadata = { title: 'Privacy policy', referrer: 'no-referrer', robots: { index: false, follow: false } };
export default async function FormPolicyPage({ params }: { params: Promise<{ publicId: string }> }) {
  const { publicId } = await params;
  return <FormPolicyView publicId={/^[a-f0-9]{48}$/.test(publicId) ? publicId : 'invalid'} kind="privacy" />;
}
