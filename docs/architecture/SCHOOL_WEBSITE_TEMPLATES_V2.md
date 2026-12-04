# School website templates v2 (commercial quality) — spec

Owner decision: David, 2026-12-03, decision card "Rebuild the school website templates in this new direction?" →
"Yes, rebuild all 8 this way". Migration 0735 (coordinator ledger; first allocated 0737, moved to 0735 on 2026-12-04).

References David gave on 2026-11-18: tfijiujitsu.com/carmel-valley, alliancehuntingtonbeach.com,
bushidoacademykingsport.com, lincolnkarate.org, revolutionselfdefense.com, apolloafterschool.com/monterey; inspiration
galleries horizonx.so, getlayers.ai, jiro.build. Approved direction mockups: `/mnt/project-files/website-templates-quality/`.

## Problem (audit, 2026-12-03)

1. Thin pages: 5–6 short sections against 10–14 on the reference sites.
2. Fonts named in CSS are never loaded, so every template renders in the visitor's system font.
3. Starter art mixes cartoon children with photographs.
4. The 8 templates differ only by palette and font; layouts are the same.
5. Phones: no call button, nav links wrap under the logo, the main action is not always in reach.

## Goals

- Every template demo is a complete, believable school home page with the reference-site structure:
  contact bar → header → hero (with proof points; form beside it on conversion looks) → statement → programs →
  why-choose-us → reviews → schedule grouped by day → instructor → FAQ → final call to action → find us → footer.
- Real self-hosted fonts per theme font (no external font requests from a school site).
- One photographic starter art set; children never appear with identifiable faces (hands, backs, gear, distance).
- Each template has its own layout character, not just colours.
- Phones: compact header with a menu button, a fixed Call + main-action bar, readable 16px+ body.

## Non-goals

- No change to publishing, forms, booking, AI edits, addresses (the temporary-address thread owns that), custom
  domains, billing or credits. No new public entry points, tables or grants.
- No invented trust signals: no star ratings, review counts or "#1" claims. Demo reviews stay labelled samples.

## Document model (contracts + 0735)

Additive only; every stored draft and published version stays valid.

- New section `BENEFITS` — `heading l120`, `intro p400`, items (max 12): `icon` enum
  `SHIELD|LEVELS|COMMUNITY|CALENDAR|BELT|HEART|FOCUS|STAR`, `title l80`, `text p300`.
  Rendered as a list with drawn SVG icons (never emoji, never HTML from the document).
- New section `HERO_POINTS` — items (max 4): `text l40`. Placed directly after a HERO it renders inside the hero as
  checkmark proof points; anywhere else it renders as a slim strip.
- Image field: the allowlisted same-origin `/site-art/` paths widen to include the new art files.
- `hon.school_website_section_spec`, `hon.school_website_field_ok` are re-created in 0735 with those additions only.

Existing HERO / TEXT / etc. keep their exact keys (the database requires exact key sets, so new fields would break old
documents).

## Renderer (apps/web/src/components/school-site)

- Contact bar above the header from the site's CONTACT section (phone, short address); hidden when empty.
- Header: brand, nav, main action; under 860px a menu button opens the nav as a sheet.
- Phone action bar: Call (from CONTACT phone) + the site's main action. Already exists for the main action; gains Call.
- Schedule: rows grouped by day (one block per day, tabular times).
- Statement: a TEXT section directly after the hero renders as a large centred statement.
- Instructors: first instructor renders as a large photo + bio feature; more render as cards.
- Final TRIAL_CTA renders as a full-width band.
- Look per template via `data-template` CSS: type scale, case, radii, surfaces, hero composition.
- Fonts: `@font-face` for six families under `/site-fonts/`, mapped from `theme.font`.
- Escaping and link rules unchanged: all text through React, links via `site-links`.

## Templates (packages/contracts/src/school-website-templates.ts)

Each template's home page uses the full structure above in its own order and copy. Sample content (benefits, FAQ,
statement) is generic and true for any school; nothing claims ratings, years in business or results.

| Template | Look | Fonts (display / body) |
|---|---|---|
| HIGH_CONVERSION | navy, form beside hero, rounded pills | Archivo |
| BOLD_POWERFUL | black + yellow, condensed caps, photo-led | Barlow Condensed / Barlow |
| MODERN_CLEAN | white, airy, split hero | Archivo |
| FAMILY_FRIENDLY | warm cream, soft rounded, friendly | Nunito |
| TRADITIONAL | ivory + deep red, serif, centred | Cormorant Garamond / Lora |
| NEON_GRID | dark, electric accent, tech grid | Space Grotesk |
| EDITORIAL | paper tone, large serif, asymmetric | Bodoni Moda / Archivo |
| BENTO | light grey, tiled modules | Space Grotesk |

## Acceptance

- Unit: new section specs validate; old documents (fixtures from 0361/0660 shape) still validate; every template and
  demo validates; HERO_POINTS/BENEFITS render escaped; no rating text in any template.
- DB: 0735 accepts a v2 demo document and every pre-0735 template document; rejects unknown icon / extra keys.
- Visual: desktop 1440 and phone 390 screenshots of all 8 demos reviewed against the reference sites.
