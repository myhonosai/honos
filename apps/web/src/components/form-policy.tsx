'use client';
import React, { useEffect, useState } from 'react';
import { buildSchoolSitePolicy, type SchoolSitePolicyKind } from '@hon/contracts';
import { loadPublicLeadForm } from './public-form-client';
import styles from './campaign-workbench.module.css';

/**
 * TX1 (0728): the privacy policy and terms a lead form links to when its school has no published website. Same words as
 * the website policy pages (buildSchoolSitePolicy), named for the form's school. Carriers read these before approving
 * texting, so the form's text boxes always link to a page that exists.
 */
export function FormPolicyView({ publicId, kind }: { publicId: string; kind: SchoolSitePolicyKind }) {
  const [school, setSchool] = useState<string | null>(null), [state, setState] = useState('Loading…');
  useEffect(() => {
    const abort = new AbortController();
    loadPublicLeadForm(publicId, abort.signal).then(form => { if (!abort.signal.aborted) { setSchool(form.schoolName); setState(''); } },
      () => { if (!abort.signal.aborted) setState('This page is not available right now.'); });
    return () => abort.abort();
  }, [publicId]);
  if (!school) return <main className={styles.page}><p role="status">{state}</p></main>;
  const policy = buildSchoolSitePolicy(kind, { schoolName: school, contact: { address: '', phone: '', email: '' } });
  const other: SchoolSitePolicyKind = kind === 'privacy' ? 'terms' : 'privacy';
  return <main className={styles.page} data-policy={kind}><article>
    <header><p>{school}</p><h1>{policy.title}</h1><p>Last updated {policy.updated}</p></header>
    <p>{policy.intro}</p>
    {policy.sections.map(section => <section key={section.heading}><h2>{section.heading}</h2>{section.paragraphs.map((text, i) => <p key={i}>{text}</p>)}</section>)}
    <p><a href={`/forms/${publicId}/${other}`}>{other === 'privacy' ? 'Privacy policy' : 'Terms of use'}</a> · <a href={`/forms/${publicId}`}>Back to the form</a></p>
  </article></main>;
}
