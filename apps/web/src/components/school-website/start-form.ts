import { suggestWebsiteSlug, type WebsiteTemplate } from '@hon/contracts';

/**
 * The "start a website" form. Every school website gets a free HON web address (`/sites/<slug>`) that works as soon as
 * it is published. The address is filled from the website name and keeps following it until the person types their
 * own (`slugEdited`); clearing the address hands it back to the name.
 */
export type StartForm = Readonly<{ name: string; slug: string; template: WebsiteTemplate; describe: string; slugEdited?: boolean }>;

const fromName = (name: string) => (name.trim() ? suggestWebsiteSlug(name) : '');

export function startWithName(s: StartForm, name: string): StartForm {
  return { ...s, name, slug: s.slugEdited ? s.slug : fromName(name) };
}

export function startWithAddress(s: StartForm, value: string): StartForm {
  const slug = value.toLowerCase();
  return { ...s, slug, slugEdited: slug !== '' };
}

/** The school's name can arrive after the form is shown; it fills only what is still empty. */
export function startWithSchool(s: StartForm, schoolName: string): StartForm {
  if (!schoolName) return s;
  const name = s.name || schoolName.slice(0, 120);
  const slug = s.slugEdited || s.slug ? s.slug : fromName(name);
  return name === s.name && slug === s.slug ? s : { ...s, name, slug };
}

/** A numbered alternative to an address another school already uses (`tiger-dojo` -> `tiger-dojo-2` -> `-3`). */
export function nextWebsiteSlug(slug: string): string {
  const m = /^(.*?)-(\d+)$/.exec(slug);
  const base = m ? m[1]! : slug, n = m ? Number(m[2]) + 1 : 2;
  const tail = `-${n}`;
  return `${base.slice(0, 48 - tail.length).replace(/-+$/g, '')}${tail}`;
}
