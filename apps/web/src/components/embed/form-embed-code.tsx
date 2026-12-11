'use client';
import React, { useEffect, useState } from 'react';

/** The one line a school pastes into its own website to show a published lead form (embed.js, backlog #4). */
export function formEmbedSnippet(origin: string, publicId: string): string | null {
  if (!/^https?:\/\/[a-z0-9.-]+(?::\d+)?$/i.test(origin) || !/^[a-f0-9]{48}$/.test(publicId)) return null;
  return `<script src="${origin}/embed.js" data-hon-form="${publicId}" async></script>`;
}

export function FormEmbedCodeView({ origin, publicId, copied, onCopy }: { origin: string; publicId: string; copied: 'code' | 'link' | null; onCopy: (what: 'code' | 'link', value: string) => void }): React.ReactElement | null {
  const snippet = formEmbedSnippet(origin, publicId);
  if (!snippet) return null;
  const link = `${origin}/forms/${publicId}`;
  return <section data-form-embed="">
    <h3>Put this form on your website</h3>
    <p>Copy this line and paste it into an HTML or Embed block on your own website (WordPress, Wix, Squarespace and most others). The form shows right there, and enquiries land in your Leads like any other.</p>
    <p><code data-testid="form-embed-code">{snippet}</code></p>
    <p><button type="button" onClick={() => onCopy('code', snippet)}>Copy the code</button>{copied === 'code' ? ' Copied.' : null}</p>
    <p>If your website does not allow code, link to the form instead: <code data-testid="form-embed-link">{link}</code>{' '}
      <button type="button" onClick={() => onCopy('link', link)}>Copy the link</button>{copied === 'link' ? ' Copied.' : null}</p>
  </section>;
}

export function FormEmbedCode({ publicId }: { publicId: string }): React.ReactElement | null {
  const [origin, setOrigin] = useState(''), [copied, setCopied] = useState<'code' | 'link' | null>(null);
  useEffect(() => { setOrigin(window.location.origin); setCopied(null); }, [publicId]);
  if (!origin) return null;
  return <FormEmbedCodeView origin={origin} publicId={publicId} copied={copied} onCopy={(what, value) => {
    void navigator.clipboard?.writeText(value).then(() => setCopied(what), () => setCopied(null));
  }}/>;
}
