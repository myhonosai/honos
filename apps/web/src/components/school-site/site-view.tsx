import React, { type CSSProperties, type ReactNode } from 'react';
import type { WebsiteDocument, WebsitePage, WebsiteSection } from '@hon/contracts';
import { siteHref, siteImage, siteParagraphs, siteVideoUrl, type SiteLink } from './site-links';
import { SiteLeadForm } from './site-lead-form';
import { SiteChat } from './site-chat';
import chatStyles from './site-chat.module.css';
import styles from './school-site.module.css';

/**
 * WB3: one renderer for a school website, used by the public pages (/sites/<address>) and by the owner's draft preview.
 * Every value comes from a validated document and is rendered as escaped text; links, images and video players go
 * through site-links. No HTML, style or script from a document is ever rendered.
 *
 * v2 (0735): the page follows the structure of proven school sites: a contact bar, a header with a menu button on phones,
 * a hero with proof points (and the enquiry form beside it on HIGH_CONVERSION), alternating section bands, a day-grouped
 * schedule, a featured instructor, and a fixed Call + main action bar on phones. Each template's look lives in CSS.
 */
/** public: the live site. preview: the owner's draft, with notes and nothing loaded. demo: a template demo for a sample
 * school, with an inert sample form and booking button and no owner notes; page links switch pages in place. */
export type SiteMode = 'public' | 'preview' | 'demo';
export interface SiteViewProps { schoolName: string; document: WebsiteDocument; pageSlug: string; base: string; mode: SiteMode; onNavigate?: (slug: string) => void }

/** White or near-black text, whichever reads better on a palette colour (#rrggbb, validated upstream). */
export function readableOn(hex: string): string {
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex);
  if (!m) return '#ffffff';
  const [r, g, b] = m.slice(1).map((x) => { const c = parseInt(x, 16) / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.4 ? '#111111' : '#ffffff';
}

/** The palette as CSS custom properties, shared by the site and its policy pages. Fonts come from data-font in CSS. */
export function siteThemeStyle(theme: WebsiteDocument['theme']): CSSProperties {
  const { palette } = theme;
  return { '--site-primary': palette.primary, '--site-accent': palette.accent, '--site-bg': palette.background,
    '--site-surface': palette.surface, '--site-text': palette.text, '--site-on-primary': readableOn(palette.primary),
    '--site-on-accent': readableOn(palette.accent) } as CSSProperties;
}

export function findSitePage(document: WebsiteDocument, slug: string): WebsitePage | null {
  return document.pages.find(page => page.slug === slug) ?? null;
}

function Action({ link, label, primary = true }: { link: SiteLink; label: string; primary?: boolean }) {
  if (!link || !label.trim()) return null;
  return <a className={primary ? styles.button : styles.buttonGhost} href={link.href} {...(link.external ? { rel: 'noopener noreferrer', target: '_blank' } : {})}>{label}</a>;
}
function Paras({ text }: { text: unknown }) {
  return <>{siteParagraphs(text).map((lines, i) => <p key={i}>{lines.map((line, j) => <React.Fragment key={j}>{j > 0 && <br />}{line}</React.Fragment>)}</p>)}</>;
}
function Img({ src, alt, className }: { src: unknown; alt: string; className?: string | undefined }) {
  const url = siteImage(src);
  return url ? <img className={className} src={url} alt={alt} loading="lazy" referrerPolicy="no-referrer" decoding="async" /> : null;
}
const str = (v: unknown) => (typeof v === 'string' ? v : '');
const items = (v: unknown) => (Array.isArray(v) ? (v as Record<string, unknown>[]) : []);
function Heading({ text }: { text: unknown }) { return str(text).trim() ? <h2>{str(text)}</h2> : null; }
const initial = (v: unknown) => str(v).trim().charAt(0).toUpperCase();
const telHref = (v: unknown) => `tel:${str(v).replace(/[^0-9+]/g, '')}`;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** HON's own drawn icons (one stroke weight). A document only names one from the closed list; no markup comes from it. */
const ICONS: Record<string, ReactNode> = {
  SHIELD: <path d="M12 3l7 4v5c0 4.5-3 8-7 9-4-1-7-4.5-7-9V7z" />,
  LEVELS: <path d="M4 20V13M10 20V8M16 20V4M2 20h20" />,
  COMMUNITY: <><circle cx="9" cy="8" r="3.5" /><path d="M2.5 20a6.5 6.5 0 0 1 13 0M16 4.5a3.5 3.5 0 0 1 0 7M21.5 20a6.5 6.5 0 0 0-4-6" /></>,
  CALENDAR: <><rect x="3" y="5" width="18" height="16" rx="2" /><path d="M3 10h18M8 3v4M16 3v4" /></>,
  BELT: <path d="M3 9h18v4H3zM10 13l-3 7M14 13l3 7M10 9h4v4h-4z" />,
  HEART: <path d="M20.8 4.6a5.5 5.5 0 0 0-7.8 0L12 5.7l-1-1.1a5.5 5.5 0 0 0-7.8 7.8L12 21l8.8-8.6a5.5 5.5 0 0 0 0-7.8z" />,
  FOCUS: <><circle cx="12" cy="12" r="8.5" /><circle cx="12" cy="12" r="4.5" /><circle cx="12" cy="12" r="0.8" /></>,
  STAR: <path d="M12 3.5l2.6 5.3 5.9.9-4.3 4.1 1 5.8-5.2-2.7-5.2 2.7 1-5.8-4.3-4.1 5.9-.9z" />,
};
function Icon({ name, className }: { name: string; className?: string }) {
  return <svg className={className ?? styles.icon} viewBox="0 0 24 24" aria-hidden="true" focusable="false" data-icon={name}>{ICONS[name] ?? ICONS.STAR}</svg>;
}
const CHECK = <svg className={styles.tick} viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M5 12.5l4.5 4.5L19 7.5" /></svg>;
const PHONE = <svg className={styles.icon} viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M5 4h4l2 5-2.5 1.5a11 11 0 0 0 5 5L15 13l5 2v4a2 2 0 0 1-2 2A16 16 0 0 1 3 6a2 2 0 0 1 2-2" /></svg>;
const PIN = <svg className={styles.icon} viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M12 21s-7-6.2-7-11.5a7 7 0 0 1 14 0C19 14.8 12 21 12 21z" /><circle cx="12" cy="9.5" r="2.5" /></svg>;
const ARROW = <svg className={styles.arrow} viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M5 12h14M13 6l6 6-6 6" /></svg>;

type Ctx = Readonly<{ schoolName: string; programsId: string | null; programsLabel: string; main: { link: SiteLink; label: string } | null; phone: string }>;
/** Where a section sits. heroPoints/heroForm: what the hero shows inside it. inHero: this section is shown inside the hero. */
type Place = Readonly<{ heroPoints: WebsiteSection | null; heroForm: WebsiteSection | null; inHero: boolean; tone: 'plain' | 'alt' }>;
const NO_PLACE: Place = { heroPoints: null, heroForm: null, inHero: false, tone: 'plain' };
/** The demo's stand-in for a school's enquiry form: shows the fields a visitor fills in, sends nothing. */
function DemoForm() {
  return <form className={styles.form} data-demo-form="true" onSubmit={e => e.preventDefault()} aria-label="Sample enquiry form">
    <fieldset>{['Name', 'Phone', 'Email'].map(f => <label key={f}>{f}<input type="text" readOnly value="" placeholder={f} /></label>)}
      <button type="button" className={styles.button}>Book my free class</button></fieldset></form>;
}
function FormBlock({ section, mode, pageSlug }: { section: WebsiteSection; mode: SiteMode; pageSlug: string }) {
  const id = str(section.props.publicFormId);
  return mode === 'demo' && !id ? <DemoForm /> : <SiteLeadForm publicFormId={id} pageSlug={pageSlug} preview={mode !== 'public'} />;
}
/** A short TEXT block reads as a statement (large, centred); a long one is ordinary reading text. */
const isStatement = (s: WebsiteSection) => s.type === 'TEXT' && !!str(s.props.heading).trim() && str(s.props.body).length <= 320;
/** Schedule rows grouped by day, keeping the document's order of days and of classes within a day. */
function byDay(rows: Record<string, unknown>[]): { day: string; rows: Record<string, unknown>[] }[] {
  const out: { day: string; rows: Record<string, unknown>[] }[] = [];
  for (const row of rows) {
    const day = str(row.day).trim(), last = out[out.length - 1];
    if (last && last.day === day) last.rows.push(row); else out.push({ day, rows: [row] });
  }
  return out;
}

function Section({ section, base, mode, pageSlug, ctx, place = NO_PLACE }: { section: WebsiteSection; base: string; mode: SiteMode; pageSlug: string; ctx: Ctx; place?: Place }): ReactNode {
  const p = section.props;
  if (place.inHero) return null;
  // Visitors never see an empty block: a list section with no items (and no text), or contact details with none filled in.
  if (mode === 'public') {
    const listEmpty = items(p.items).length === 0;
    if (['TESTIMONIALS', 'INSTRUCTORS', 'FAQ', 'BENEFITS', 'HERO_POINTS'].includes(section.type) && listEmpty) return null;
    if (section.type === 'PROGRAMS' && listEmpty && !str(p.intro).trim()) return null;
    if (section.type === 'SCHEDULE' && listEmpty && !str(p.note).trim()) return null;
    if (section.type === 'CONTACT' && !['address', 'phone', 'email', 'hours'].some(k => str(p[k]).trim())) return null;
  }
  const band = (kind: string | undefined, children: ReactNode) =>
    <section id={section.id} data-section={section.type} data-tone={place.tone} className={styles.band}><div className={`${styles.wrap} ${kind}`}>{children}</div></section>;
  switch (section.type) {
    case 'HERO': {
      const image = siteImage(p.imageUrl), form = place.heroForm, split = p.layout === 'SPLIT' && !!image && !form;
      const points = place.heroPoints ? items(place.heroPoints.props.items).filter(it => str(it.text).trim()) : [];
      return <section id={section.id} data-section="HERO" data-layout={form ? 'FORM' : split ? 'SPLIT' : 'CENTER'} className={`${styles.hero}${image && !split ? ` ${styles.heroPhoto}` : ''}`}>
        {image && !split && <><Img src={image} alt="" className={styles.heroBackdrop} /><span className={styles.heroShade} aria-hidden="true" /></>}
        <div className={`${styles.wrap} ${styles.heroGrid}`}>
          <div className={styles.heroText}>
            <h1>{str(p.heading)}</h1><div className={styles.lede}><Paras text={p.subheading} /></div>
            {place.heroPoints && points.length > 0 && <ul id={place.heroPoints.id} data-section="HERO_POINTS" className={styles.points}>
              {points.map((it, i) => <li key={i}>{CHECK}{str(it.text)}</li>)}</ul>}
            <div className={styles.actions}><Action link={siteHref(p.ctaHref, base)} label={str(p.ctaLabel)} />
              {ctx.programsId && <a className={styles.buttonGhost} href={`#${ctx.programsId}`}>{ctx.programsLabel}</a>}</div>
          </div>
          {split && <Img src={image} alt="" className={styles.heroImage} />}
          {form && <div id={form.id} data-section="LEAD_FORM" className={styles.heroForm}><Heading text={form.props.heading} /><Paras text={form.props.body} />
            <FormBlock section={form} mode={mode} pageSlug={pageSlug} /></div>}
        </div>
      </section>;
    }
    case 'HERO_POINTS': {
      const list = items(p.items).filter(it => str(it.text).trim());
      if (!list.length) return null;
      return <section id={section.id} data-section="HERO_POINTS" className={styles.pointsStrip}><ul className={`${styles.wrap} ${styles.points}`}>{list.map((it, i) => <li key={i}>{CHECK}{str(it.text)}</li>)}</ul></section>;
    }
    case 'PROGRAMS':
      return band(styles.stack, <><div className={styles.head}><Heading text={p.heading} /><div className={styles.intro}><Paras text={p.intro} /></div></div>
        <ul className={styles.programs}>{items(p.items).map((it, i) => <li key={i} className={styles.program}>
          <div className={styles.programMedia}>{siteImage(it.imageUrl) ? <Img src={it.imageUrl} alt="" /> : <span className={styles.programArt} aria-hidden="true">{initial(it.name)}</span>}</div>
          <div className={styles.programBody}>{str(it.ages) && <span className={styles.ages}>{str(it.ages)}</span>}<h3>{str(it.name)}</h3><Paras text={it.description} />
            {ctx.main && ctx.main.link && <a className={styles.more} href={ctx.main.link.href} {...(ctx.main.link.external ? { rel: 'noopener noreferrer', target: '_blank' } : {})}>{ctx.main.label}{ARROW}</a>}</div>
        </li>)}</ul></>);
    case 'BENEFITS':
      return band(styles.stack, <><div className={styles.head}><Heading text={p.heading} /><div className={styles.intro}><Paras text={p.intro} /></div></div>
        <ul className={styles.benefits}>{items(p.items).map((it, i) => <li key={i}><span className={styles.benefitIcon}><Icon name={str(it.icon)} /></span>
          <h3>{str(it.title)}</h3><Paras text={it.text} /></li>)}</ul></>);
    case 'SCHEDULE': {
      const rows = items(p.items);
      return band(styles.schedule, <><div className={styles.head}><Heading text={p.heading} /><div className={styles.intro}><Paras text={p.note} /></div>
          {ctx.main && <div className={styles.actions}><Action link={ctx.main.link} label={ctx.main.label} /></div>}</div>
        {rows.length > 0 && <div className={styles.days}>{byDay(rows).map((d, i) => <div key={i} className={styles.day} data-day={d.day}>
          <h3>{d.day}</h3><ul>{d.rows.map((r, j) => <li key={j}><span>{str(r.className)}</span><span className={styles.time}>{str(r.time)}</span></li>)}</ul></div>)}</div>}</>);
    }
    case 'TRIAL_CTA':
      return <section id={section.id} data-section="TRIAL_CTA" className={styles.final}><div className={styles.wrap}><Heading text={p.heading} /><div className={styles.intro}><Paras text={p.body} /></div>
        <div className={styles.actions}><Action link={siteHref(p.ctaHref, base)} label={str(p.ctaLabel)} />{ctx.phone && <a className={styles.buttonGhost} href={telHref(ctx.phone)}>Call {ctx.phone}</a>}</div></div></section>;
    case 'LEAD_FORM':
      if (!str(p.publicFormId) && mode === 'public') return null;
      if (!str(p.publicFormId) && mode === 'preview') return band(styles.stack, <><Heading text={p.heading} /><p className={styles.note}>Choose a published form to show it here.</p></>);
      return band(styles.formBand, <><div className={styles.head}><Heading text={p.heading} /><div className={styles.intro}><Paras text={p.body} /></div></div>
        <div className={styles.formCard}><FormBlock section={section} mode={mode} pageSlug={pageSlug} /></div></>);
    case 'BOOKING': {
      const id = str(p.bookingPublicId);
      if (!id && mode === 'public') return null;
      if (!id && mode === 'preview') return band(styles.stack, <><Heading text={p.heading} /><p className={styles.note}>Choose an active booking page to show it here.</p></>);
      return band(styles.booking, <><div><Heading text={p.heading} /><div className={styles.intro}><Paras text={p.body} /></div></div>
        <Action link={{ href: id ? `/book/${id}` : '#book', external: false }} label={str(p.ctaLabel) || 'Book a time'} /></>);
    }
    case 'FAQ':
      return band(styles.faq, <><div className={styles.head}><Heading text={p.heading} />{ctx.phone && <p className={styles.intro}>Anything else? Call us at <a href={telHref(ctx.phone)}>{ctx.phone}</a>.</p>}</div>
        <div>{items(p.items).map((it, i) => <details key={i} className={styles.question} open={i === 0}><summary>{str(it.question)}<span className={styles.plus} aria-hidden="true" /></summary><Paras text={it.answer} /></details>)}</div></>);
    case 'TESTIMONIALS':
      return band(styles.stack, <><div className={styles.head}><Heading text={p.heading} /></div>
        <ul className={styles.reviews}>{items(p.items).map((it, i) => <li key={i} className={styles.review}><blockquote><Paras text={it.quote} /></blockquote>
          {str(it.author) && <p className={styles.author}><span className={styles.avatar} aria-hidden="true">{initial(it.author)}</span>{str(it.author)}</p>}</li>)}</ul></>);
    case 'INSTRUCTORS': {
      const list = items(p.items), [lead, ...rest] = list, leadImage = lead ? siteImage(lead.imageUrl) : null;
      return band(styles.stack, <>{!leadImage && <div className={styles.head}><Heading text={p.heading} /></div>}
        {lead && leadImage && <div className={styles.coach}><Img src={leadImage} alt={str(lead.name)} />
          <div><Heading text={p.heading} /><h3>{str(lead.name)}</h3>{str(lead.title) && <p className={styles.role}>{str(lead.title)}</p>}<div className={styles.intro}><Paras text={lead.bio} /></div></div></div>}
        {(leadImage ? rest : list).length > 0 && <ul className={styles.team}>{(leadImage ? rest : list).map((it, i) => <li key={i} className={styles.member}>
          {siteImage(it.imageUrl) ? <Img src={it.imageUrl} alt={str(it.name)} /> : <span className={styles.programArt} aria-hidden="true">{initial(it.name)}</span>}
          <h3>{str(it.name)}</h3>{str(it.title) && <p className={styles.role}>{str(it.title)}</p>}<Paras text={it.bio} /></li>)}</ul>}</>);
    }
    case 'TEXT':
      return isStatement(section)
        ? band(styles.statement, <><Heading text={p.heading} /><div className={styles.intro}><Paras text={p.body} /></div></>)
        : band(styles.prose, <><Heading text={p.heading} /><Paras text={p.body} /></>);
    case 'IMAGE': {
      const url = siteImage(p.imageUrl);
      if (!url) return null;
      return <figure id={section.id} data-section="IMAGE" className={`${styles.wrap} ${styles.figure}`}><Img src={url} alt={str(p.alt)} />{str(p.caption) && <figcaption>{str(p.caption)}</figcaption>}</figure>;
    }
    case 'VIDEO': {
      const url = siteVideoUrl(p.provider, p.videoId);
      if (!url) return null;
      return band(styles.stack, <div className={styles.video}><iframe src={url} title={str(p.title) || 'Video'} loading="lazy" referrerPolicy="no-referrer" sandbox="allow-scripts allow-same-origin allow-presentation"
        allow="encrypted-media; picture-in-picture; fullscreen" /></div>);
    }
    case 'CONTACT': {
      // A find-us block: the details and big Call / Directions / Email buttons beside a drawn map card.
      const address = str(p.address).trim(), phone = str(p.phone).trim(), email = EMAIL.test(str(p.email)) ? str(p.email) : '';
      const directions = address ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(address.replace(/\s+/g, ' '))}` : '';
      return band(styles.findUs, <><div><Heading text={p.heading} />
          <dl className={styles.contact}>
            {address && <><dt>Address</dt><dd><Paras text={p.address} /></dd></>}
            {phone && <><dt>Phone</dt><dd><a href={telHref(phone)}>{phone}</a></dd></>}
            {email && <><dt>Email</dt><dd><a href={`mailto:${email}`}>{email}</a></dd></>}
            {str(p.hours) && <><dt>Hours</dt><dd><Paras text={p.hours} /></dd></>}
          </dl>
          {(phone || directions || email) && <div className={styles.actions}>
            {directions && <a className={styles.button} href={directions} rel="noopener noreferrer" target="_blank">Get directions</a>}
            {phone && <a className={styles.buttonGhost} href={telHref(phone)}>Call {phone}</a>}
            {email && !phone && <a className={styles.buttonGhost} href={`mailto:${email}`}>Email us</a>}
          </div>}</div>
        {address && <div className={styles.map} aria-hidden="true"><span className={styles.pin}>{PIN}</span><span>{address.split('\n')[0]}</span></div>}</>);
    }
    case 'PROMO_BANNER':
      return str(p.text) ? <aside id={section.id} data-section="PROMO_BANNER" className={styles.banner}><span>{str(p.text)}</span><Action link={siteHref(p.ctaHref, base)} label={str(p.ctaLabel)} primary={false} /></aside> : null;
    case 'CHAT':
      // 0733: a Chat section turns on the chat bubble on every page of the live site (rendered by SiteView, not here).
      return mode === 'preview' ? band(styles.stack, <p className={styles.note}>Website chat is on: visitors see a chat button at the bottom right of every page of the live site, and their messages arrive in your Texts inbox.</p>) : null;
  }
  return null;
}

export function SiteView({ schoolName, document, pageSlug, base, mode, onNavigate }: SiteViewProps) {
  const page = findSitePage(document, pageSlug);
  if (!page) return null;
  const nav = document.pages.filter(p => p.inNav);
  const logo = siteImage(document.theme.logoUrl);
  const programs = page.sections.find(x => x.type === 'PROGRAMS' && (items(x.props.items).length > 0 || mode !== 'public'));
  // The site's main action (the first hero or trial button on this page, else on the home page) sits in the header and,
  // on phones, in a bar that stays at the bottom of the screen next to a Call button.
  const actionOf = (sections: readonly WebsiteSection[]) => {
    for (const x of sections) if ((x.type === 'HERO' || x.type === 'TRIAL_CTA') && str(x.props.ctaLabel).trim()) { const link = siteHref(x.props.ctaHref, base); if (link) return { link, label: str(x.props.ctaLabel) }; }
    return null;
  };
  const main = actionOf(page.sections) ?? actionOf(findSitePage(document, 'home')?.sections ?? []);
  const contact = document.pages.flatMap(p => p.sections).find(x => x.type === 'CONTACT');
  const phone = str(contact?.props.phone).trim(), address = str(contact?.props.address).trim().split('\n')[0] ?? '';
  const ctx: Ctx = { schoolName, programsId: programs?.id ?? null, programsLabel: str(programs?.props.heading).trim() || 'Programs', main, phone };
  // Promo banners at the very top of a page become an announcement bar above the header.
  const sections = page.sections;
  let lead = 0;
  while (lead < sections.length && sections[lead]!.type === 'PROMO_BANNER') lead += 1;
  // The hero group: the hero, the proof points right after it, and (HIGH_CONVERSION) the enquiry form right after those.
  const formReady = (x: WebsiteSection | undefined) => x?.type === 'LEAD_FORM' && (!!str(x.props.publicFormId) || mode === 'demo');
  const inHero = new Set<number>(), heroPlace = new Map<number, Place>();
  sections.forEach((s, i) => {
    if (s.type !== 'HERO' || inHero.has(i)) return;
    let j = i + 1, heroPoints: WebsiteSection | null = null, heroForm: WebsiteSection | null = null;
    if (sections[j]?.type === 'HERO_POINTS') { heroPoints = sections[j]!; inHero.add(j); j += 1; }
    if (document.theme.template === 'HIGH_CONVERSION' && formReady(sections[j])) { heroForm = sections[j]!; inHero.add(j); }
    heroPlace.set(i, { ...NO_PLACE, heroPoints, heroForm });
  });
  // Section bands alternate between the page colour and the surface colour, so long pages read as distinct parts.
  const tones = new Map<number, Place['tone']>();
  let band = 0;
  sections.forEach((s, i) => { if (i < lead || inHero.has(i) || s.type === 'HERO' || s.type === 'TRIAL_CTA' || s.type === 'PROMO_BANNER' || s.type === 'HERO_POINTS') return; tones.set(i, band % 2 ? 'alt' : 'plain'); band += 1; });
  const placeOf = (i: number): Place => heroPlace.get(i) ?? { ...NO_PLACE, inHero: inHero.has(i), tone: tones.get(i) ?? 'plain' };
  // In a demo, page links switch the shown page in place instead of leaving the picker.
  const go = (slug: string) => (onNavigate ? { onClick: (e: React.MouseEvent) => { e.preventDefault(); onNavigate(slug); } } : {});
  const render = (i: number) => <Section key={sections[i]!.id} section={sections[i]!} base={base} mode={mode} pageSlug={page.slug} ctx={ctx} place={placeOf(i)} />;
  const href = (slug: string) => (slug === 'home' ? base : `${base}/${slug}`);
  const links = nav.map(p => <li key={p.slug}><a href={href(p.slug)} aria-current={p.slug === page.slug ? 'page' : undefined} {...go(p.slug)}>{p.title}</a></li>);
  const site = <div className={styles.site} style={siteThemeStyle(document.theme)} data-template={document.theme.template} data-font={document.theme.font} data-mode={mode}>
    {sections.slice(0, lead).map((_, i) => render(i))}
    {(phone || address) && <div className={styles.contactBar} data-contact-bar="true"><div className={styles.wrap}>
      <span className={styles.contactWhere}><b>{schoolName}</b>{address && <> · {address}</>}</span>
      {phone && <a href={telHref(phone)}>{PHONE}{phone}</a>}</div></div>}
    <header className={styles.header}><div className={styles.wrap}>
      <a className={styles.brand} href={base}>{logo ? <img src={logo} alt="" referrerPolicy="no-referrer" /> : <span className={styles.monogram} aria-hidden="true">{initial(schoolName)}</span>}<span>{schoolName}</span></a>
      {nav.length > 1 && <nav aria-label="Site" className={styles.nav}><ul>{links}</ul></nav>}
      {main && <span className={styles.headerAction}><Action link={main.link} label={main.label} /></span>}
      {nav.length > 1 && <details className={styles.menu}><summary aria-label="Menu"><span /><span /><span /></summary><nav aria-label="Site menu"><ul>{links}</ul></nav></details>}
    </div></header>
    <main className={styles.main}>{sections.map((_, i) => i < lead ? null : render(i))}</main>
    <footer className={styles.footer}><div className={styles.wrap}>
      <div><p className={styles.footerName}>{schoolName}</p>
        {contact && str(contact.props.address) && <Paras text={contact.props.address} />}
        {phone && <p><a href={telHref(phone)}>{phone}</a></p>}</div>
      {nav.length > 1 && <ul className={styles.footerNav}>{nav.map(p => <li key={p.slug}><a href={href(p.slug)} {...go(p.slug)}>{p.title}</a></li>)}</ul>}
      <div className={styles.legal}><p>© {schoolName}</p>
        <nav aria-label="Policies" className={styles.footerLinks}><a href={`${base}/privacy`}>Privacy policy</a><a href={`${base}/terms`}>Terms of use</a></nav></div>
    </div></footer>
    {(main || phone) && <div className={styles.stickyAction} data-call-bar="true">
      {phone && <a className={styles.buttonGhost} href={telHref(phone)}>Call</a>}{main && <Action link={main.link} label={main.label} />}</div>}
  </div>;
  // 0733: any CHAT section on the published site puts the chat bubble on every page. It sits outside the site container,
  // whose container query would otherwise trap its fixed position.
  const chat = mode === 'public' && base.startsWith('/sites/') ? siteChatSection(document) : null;
  if (!chat) return site;
  return <>{site}<div className={chatStyles.theme} style={siteThemeStyle(document.theme)}><SiteChat slug={base.slice('/sites/'.length)} schoolName={schoolName} heading={str(chat.props.heading)} greeting={str(chat.props.body)} /></div></>;
}

/** The first CHAT section of the site, on any page, or null when website chat is off. */
export function siteChatSection(document: WebsiteDocument): WebsiteSection | null {
  for (const page of document.pages) for (const section of page.sections) if (section.type === 'CHAT') return section;
  return null;
}
