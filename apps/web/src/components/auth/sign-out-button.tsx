import React from 'react';

/** Plain HTML form: works without client JavaScript and always performs a full navigation. */
export function SignOutButton({ label, className, icon, marker }: {
  label: string; className?: string | undefined;
  /** Optional decorative icon; the label stays in the button so it keeps its accessible name when CSS hides the text. */
  icon?: React.ReactNode; marker?: string | undefined;
}): React.ReactElement {
  const markerAttr = marker ? { [`data-${marker}`]: '' } : {};
  return <form method="post" action="/auth/logout" className={className} data-hon-sign-out {...markerAttr}>
    {icon ? <button type="submit" title={label}>{icon}<span>{label}</span></button> : <button type="submit">{label}</button>}
  </form>;
}
