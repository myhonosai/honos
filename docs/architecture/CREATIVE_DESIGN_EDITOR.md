# Creative Studio design editor (D1, migration 0617)

Owner request (David, 2026-11-20): "something like canvas in there to make poster and stuff with ease with ai help". Plan
approved the same evening with the recommended defaults ("Just do these first"). Plan doc:
https://claude.ai/artifact/GqFthtSQhrTAjqgNo1h1hh

HON's own drag-and-drop editor inside Creative Studio. It does not embed or copy any outside design product.

## Pieces

| Piece | What | Migration |
| --- | --- | --- |
| D1 | Saved designs per school, uploaded photos, the editor canvas (text, shapes, lines, photos, layers, undo, autosave) | 0617 |
| D2 | Starter templates, brand kit (school color and contact line from 0285 branding), QR code, PNG and print PDF with bleed and trim marks | 0617 (QR element kind, added before merge) |
| D3 | AI writing ("make me a flyer for...", rewrite, translate); off until text AI is switched on | later |
| D4 | AI pictures (creative credits) and one-click resize; waits for C3/C4 storage and approval | later |
| D5 | Send a design to a post, campaign or blast; same editor in HQ | later |

## Owner defaults (accepted 2026-11-20)

- Designing needs `creative.design.manage`; seeing designs needs `creative.design.read`. Both staff-assignable, given to
  OWNER by default and to every role that already holds `marketing.social.manage` when 0617 runs.
- Editing, templates and downloads cost nothing. Only AI pictures (D4) use creative credits.
- Free web/system fonts only; no paid font licences.
- Download only; ordering prints is a later paid add-on that needs its own approval.

## D1 contract

### Sizes (closed list, `CREATIVE_DESIGN_SIZES`)

Print sizes are in points (72 per inch) and export at 300 dpi; screen sizes are in pixels.

| Code | Size | Sides |
| --- | --- | --- |
| FLYER_LETTER | 8.5 x 11 in (612 x 792 pt) | 1 |
| FLYER_HALF | 5.5 x 8.5 in (396 x 612 pt) | 1 |
| POSTER_11X17 | 11 x 17 in (792 x 1224 pt) | 1 |
| POSTER_18X24 | 18 x 24 in (1296 x 1728 pt) | 1 |
| POSTCARD_4X6 | 6 x 4 in landscape (432 x 288 pt) | 2 |
| POSTCARD_5X7 | 7 x 5 in landscape (504 x 360 pt) | 2 |
| SOCIAL_SQUARE | 1080 x 1080 px | 1 |
| SOCIAL_STORY | 1080 x 1920 px | 1 |
| EVENT_COVER | 1920 x 1005 px | 1 |
| CERTIFICATE_LETTER | 11 x 8.5 in landscape (792 x 612 pt), 0741 belt certificates (BELT_CERTIFICATE_MAKER.md) | 1 |

The size never changes after a design is created (D4 resize makes a new design).

### Document (version 1)

`{ v: 1, pages: Page[] }` with exactly as many pages as the size has sides. `Page = { background: '#RRGGBB', elements: Element[] }`,
at most 150 elements a page. Every element has `id` (`[a-z0-9-]{1,40}`, unique in the design), `kind`, `x`, `y`, `w`, `h`
(finite, within -2x..3x the page size, `w`,`h` > 0 except a line's), `rotation` (-360..360), `opacity` (0..1) and `locked`.

| kind | extra keys |
| --- | --- |
| text | `text` (1-2,000 characters, new lines allowed), `font` (SANS, SERIF, DISPLAY, ROUNDED, HANDWRITING, MONO), `size` (4-600), `bold`, `italic`, `color`, `align` (left, center, right), `lineHeight` (0.8-3) |
| rect | `fill` (color or null), `stroke` (color or null), `strokeWidth` (0-200), `radius` (0-2,000) |
| ellipse | `fill`, `stroke`, `strokeWidth` |
| line | `stroke` (color), `strokeWidth` (0.5-200); drawn from (x, y) to (x + w, y + h) |
| image | `imageId` (a design photo of the same school), `fit` (cover or contain) |
| qr | `data` (1-200 printable ASCII characters, usually a link), `color`, `background` (color or null); drawn square in its box, error correction M |

Colors are `#RRGGBB`. The whole document is at most 300,000 characters as JSON. The database checks the same shape
(`hon.creative_design_document_ok`) and that every `imageId` is a photo of the same school.

### Photos

Staff upload JPEG, PNG or WebP photos (at most 1,400,000 bytes each; the editor shrinks large photos first). The API removes
image metadata with the 0388 stripper and the table refuses any image that still carries it. Photos are private to the
school, never changed, at most 300 and 150,000,000 bytes per school. Deleting photos is a later piece.

### Commands

All are direct human browser commands (same-origin, X-HON-Human-Command, Idempotency-Key on POST), live paid access, the
actor proved again after the locks and before returning. Exact replay returns the first answer; a reused key with
different input is refused.

| Route (`/v1/organizations/:org/schools/:school/creative-studio/designs`) | Permission | Database entry point |
| --- | --- | --- |
| GET `` (status ACTIVE or ARCHIVED) | read | `read_school_creative_designs` |
| GET `/:designId` | read | `read_school_creative_design` |
| POST `` save (new: `designId` null, `expectedVersion` 0) | manage | `save_school_creative_design` |
| POST `/:designId/status` archive or restore | manage | `set_school_creative_design_status` |
| POST `/photos` upload | manage | `add_school_creative_design_photo` |
| GET `/photos/:photoId` | read | `read_school_creative_design_photo` |

Designs are never deleted; each change is the next version under the exact expected version; an archived design must be
restored before it changes. At most 200 active and 1,000 designs in all per school. Audit and outbox carry ids, size and
version only, never the text or photos.

## D2 (templates, brand kit, QR code, print PDF)

- Starter templates are laid out in fractions of the page, so each one works on every size. They are built in the
  browser and saved as an ordinary new design; nothing is stored for a template.
- Brand kit: when the person can read the school's branding (0285, `school_branding.manage`), the editor offers the
  school's accent color as a swatch and in templates, and an "add contact line" button. The logo is an outside https
  link, so it is not drawn on the canvas (that would need an outside fetch); staff upload the logo as a photo instead.
- QR codes are encoded in the browser with the `@zxing/library` encoder the app already ships (walk-in kiosk cards).
- Print PDF (print sizes only): one page per side at 300 dpi, 0.125 in bleed on every edge, trim marks outside the bleed,
  TrimBox and BleedBox set. Written by a small built-in PDF writer (one JPEG image and vector marks per page); no
  outside service or new dependency.

## What stays off

No AI provider, paid service, print ordering, payment or outside call. Nothing is sent or published from the editor in D1.

## E1 designer fonts (0703, 2026-11-28)

Owner decision (David, 2026-11-28, card "Which way should we get Canva-quality designs with AI?"): "Upgrade ours now,
Canva later". Plan for the upgrade (E1 fonts, E2 pro templates, E3 element upgrades, E4 AI "describe your design",
E5 AI rewrite, E6 stock and AI photos, E7 resize and send; "Open in Canva" later with his OK) is in the project file
design-editor-canva/SPEC.md.

- `CREATIVE_DESIGN_FONTS` adds 16 open-licence fonts (Montserrat, Poppins, Oswald, Bebas Neue, Anton, Archivo Black,
  Playfair Display, Merriweather, Raleway, Nunito, Roboto Slab, Permanent Marker, Pacifico, Dancing Script, Lobster,
  Bangers). The six original values stay valid; no saved design changes.
- 0703 replaces only `hon.creative_design_document_ok` (same signature and rules, wider font list); the 011 body hash
  moves with it. School (0617) and HQ (0678) designs both use it.
- The web app serves Latin woff2 files from `apps/web/public/fonts/design/` (licences in LICENSES.md there); no outside
  font service at run time. `fonts.ts` loads the fonts a design uses with the FontFace API before painting or exporting
  and repaints when they arrive; missing letters (Korean, for example) fall back to the system stack.

## E2 pro templates (2026-11-28, frontend only)

- A template is a theme (free trial, open house, summer camp, belt promotion, class schedule, tournament, bring a friend,
  after-school, birthday party, holiday special) in a look (bold, clean, fun, elegant): 40 in all (`templates.ts`), words
  in `template-copy.ts` (en, ko, es). Each look has its own portrait and landscape layout and uses the E1 designer fonts.
- The class schedule is a real table (day, time and class columns, shaded rows), not typewriter text.
- Text keeps to its space: headlines shrink to fit their width and height, wrapped text shrinks until its estimated lines
  fit; Hangul and CJK are measured as full width because the shipped Latin fonts fall back to a system font for them.
- `gallery.tsx` replaces the "Start from" list with picture previews at the chosen size, in the school color and contact
  line, filtered by theme. Picking only chooses; "Create design" still makes it as an ordinary design.
- Templates are still built in the browser and nothing is stored for them; old five-template ids are gone (never saved).

## E4a Describe your design (0705, 2026-11-28)

Owner decisions 2026-11-28: "Upgrade ours now, Canva later" with AI; an AI design costs 2 creative credits (charged in E4b,
0706; until then it is included AI like rank chart drafts).

- **Screen.** New design shows a "Describe your design" box (schools only, never HQ). The person writes up to 600 characters
  and presses Ask Marcus. Up to three options come back as live previews at the chosen size; picking one only chooses it.
  The ordinary Create design button saves it (the 0617 save command), and the draft is then marked used. The box says
  "Check dates, prices and offers before you print or post." When AI is off, not allowed or paused it says so and sends nothing.
- **Kind.** `DESIGN_DRAFT` on the shared AI text proposals (0550): agent marcus, task class DRAFT_MARKETING, input 6,000,
  output 3,000, at most 40,000 micro-USD a call, result at most 8,192 bytes, HUMAN_UI, usage agent DESIGN_DRAFT. One plan and
  one counted call per request; S4 spend guard, school ceiling, HQ pause, unknown queue and idempotency as for every kind.
- **Who.** A direct human with `creative.design.manage`, Marcus switched on for them (`ai.agent.marcus.use`),
  `ai.invocation.plan`, and an active Complete plan. Anyone with `creative.design.manage` reads the newest five; only the
  requester closes.
- **Facts sent.** The brief, the size code, the editor language (en, ko, es) and the school's name (120 bytes). Nothing else.
- **Answer.** `{options[1..3] of {theme, style, words {kicker ≤60, head ≤40 with one line break, sub ≤140, details ≤160 or
  empty, cta ≤80}, schedule null or 1..6 rows of [day, time, class] ≤30 each (schedule theme only)}}`, checked by
  `validateDesignDraft` and again by `hon.design_draft_ok`. The browser builds the design with `templateDocument(..., copy)`,
  so an answer can never become a document the 0617 check refuses.
- **API.** `organizations/:org/schools/:school/creative-studio/design-drafts` (GET list + `aiAvailable`, POST ask, POST
  `:id/close`), `X-Hon-Human-Command: design-draft`, UUID `Idempotency-Key` on POSTs.
- **Proof.** `packages/database/scripts/test-design-ai-draft.mjs` (custody, ask, close, rejected shapes, unknown/failed/off,
  usage attribution, size budget, gates, isolation, 011 section).

## E4b AI designs on creative credits (0706, 2026-11-28)

- `hon.ai_text_creative_billing` gains `DESIGN_DRAFT -> design.generate`, so an AI design follows the 0690 path exactly: the
  rate is the HQ owner's to publish (per REQUEST, one unit, provisional, in the WEBSITE text-request rate kind; owner decision
  2 credits), one unit is reserved before the call and settled by the draft's status, an exhausted school is BLOCKED
  (`CREATIVE_CREDITS_EXHAUSTED`) with nothing sent and no fallback, and one creative-paid AI request is in flight per school
  (shared with website edits). Not priced, program off, or a school not eligible for creative credits: included AI as in 0705.
- `hon.read_design_draft_price` (runtime) tells the box before asking: "Each design uses 2 creative credits. You have N." or
  "Included in your plan's AI for now." Someone who may not ask Marcus gets no price (the request re-checks everything).
- Proof: W17 in `test-website-ai-creative-credits.mjs` (paid school pays 2, blocked when out, unpaid stays included) and the
  0706 section of 011.

## C1a — Open in Canva: connections (0721)

Owner request (David, 2026-12-01): "I do want canva api on it". A staff member with `creative.design.manage` connects their
**own** Canva account (Canva Connect API, OAuth 2.0 authorization code with PKCE S256), sends a saved design to it as a new
Canva design, edits it on canva.com, and brings the finished file back as Canva download links (24 hours). HON pays Canva
nothing and uses no plan-gated Canva feature (no autofill, no brand templates). Storing the finished file in HON photos
waits for media storage.

- **Off by default.** The API offers Canva only with `HON_CANVA_APPROVED=true`, `HON_CANVA_CLIENT_ID`,
  `HON_CANVA_CLIENT_SECRET`, `HON_CANVA_VAULT_KEY` (32 bytes base64) + `HON_CANVA_VAULT_KEY_ID` and `HON_PUBLIC_ORIGIN`.
  The Canva redirect URL is `<HON_PUBLIC_ORIGIN>/canva-callback` (web page, C1b).
- **Database (0721).** `canva_connect_intents` (SHA-256 of the state only, 10 minutes, claimed once then used once, 10 a
  person an hour), `canva_connections` (one live row per person per school; reconnect ends the old row),
  `canva_credentials` (sealed text only; CONNECTED ⇔ a sealed pair, checked at commit; every change names the generation it
  replaces), `canva_design_links` (the exact saved version sent, `https://www.canva.com/` edit link, 60 sends a school an
  hour, export count). Forced RLS, no table privilege, nothing deleted; nine runtime entry points; ids-only audit.
- **API** (`apps/api/src/creative-studio/canva/`), `organizations/:o/schools/:s/creative-studio/canva`:
  `GET` (status, `?designId=` for that design's links), `POST connect/start` (Canva sign-in link), `POST connect/finish`
  `{code,state}`, `POST disconnect`, `POST designs/:id/send` (body: the PDF or PPTX file, at most 20 MiB, headers
  `X-HON-Design-Version` and percent-encoded `X-HON-Design-Title`; own transport, two in flight),
  `POST links/:id/export` `{format: pdf|png}`. Each POST has its own `X-HON-Human-Command` (`CANVA_COMMANDS`).
- **Tokens.** AES-256-GCM in the API, bound to the connection id and the Canva user id; the PKCE verifier is
  HMAC(vault key, state) so it is never stored. An access token with under two minutes left is refreshed and stored by
  generation; a Canva refusal destroys the pair (NEEDS_RECONNECT).
- **Proofs.** `apps/api/test/canva.test.cjs` (vault, sign-in link, HTTP adapter against a fake fetch, transport, guard,
  contracts); `packages/database/scripts/test-canva-connections.mjs` (real service and runtime role, counted fake Canva).
- **Before go-live (C1c).** canva.dev is not reachable from the build container: confirm Canva's field names
  (`team_user.user_id`, `job.result.designs[].urls.edit_url`, export `job.urls`), the `s256` challenge method and
  refresh-token rotation against the live docs on the first real test.

## C1b — Open in Canva: the button (frontend only, 2026-12-02)

- **Editable file.** `apps/web/src/components/design-editor/pptx.ts` turns each page into one PowerPoint slide at the
  design size (12700 EMU a point for print, 9525 a pixel for screen). Text stays editable text boxes (font, size, bold,
  italic, alignment, colour, line breaks); rectangles, ellipses and lines stay shapes (fill, stroke, rotation, opacity,
  flips); pictures and QR codes are painted to PNG. A small stored zip writer (CRC-32, UTF-8 names), no dependency.
  `PPTX_FONTS` maps every designer font to the name Canva knows.
- **Canva box** (`canva.tsx`, `canva-http.ts`, en/ko/es) in the editor, only when the server says Canva is available
  and the design is ACTIVE. Connect sends the person to Canva's sign-in page; Open in Canva needs the design saved,
  builds the file only on press, opens the tab during the click (blank, no opener) and points it at Canva after the
  send; each sent version lists Edit in Canva and Get PDF / Get PNG (links last 24 hours).
- **Return page** `/canva-callback` (verified session, no referrer): clears `code` and `state` from the address bar,
  finishes the connection, then reopens the design remembered in this tab for 15 minutes.
- **Canva app** "Hon OS" (Users sign in with Canva, Anyone on Canva, REST APIs). Return navigation is on with return URL
  `/staff/creative-studio/designs`; HON does not send `correlation_state` yet, so Canva shows no return button until a
  follow-up. Canva requires one OAuth test before the app can be submitted for review.
- **Tests.** `apps/web/test/design-canva-pptx.test.ts` (zip, XML, sizes, every template), `design-canva.test.ts`.

## 0778 Slide decks (slide show S1)
Owner decision (David, marketing plan): slide shows, decks in the design editor first, then a lobby TV mode (S2, later).
Spec: `/mnt/project-files/slide-show/SPEC.md`.
- New size **SLIDES_16_9** (1920 x 1080 px, screen). A deck has **1 to 20 slides** (`CREATIVE_DESIGN_MAX_SLIDES`); a new deck
  starts with one. Every other size keeps its exact sides. `hon.creative_design_size` returns 20 as the most slides and
  `hon.creative_design_document_ok` allows 1..20 pages for this size only (contracts: `creativeDesignPageCountOk`). Element
  ids stay unique across the whole deck.
- Editor (`editor.tsx`): a slide strip with live thumbnails, Add / Duplicate (new ids) / Move left / Move right / Delete
  (never the last). **Present** (`present.tsx`) shows the deck full screen: arrows, Page keys, Space or a click to move, Esc
  to leave, and "Play on a loop" every 5-60 seconds for a lobby screen from a browser.
- Downloads: PNG of the open slide, **PDF** with one 13.333 x 7.5 in page per slide, and **PowerPoint** (the C1b writer, one
  slide per page, words stay editable).
- Five starter decks (`deck-templates.ts`, en/ko/es, school accent and contact line): Open house, New student orientation,
  Belt test day, Event promo, Lobby welcome loop. The themed templates are also offered as one-slide starts. At a fixed
  size a deck template gives only its title slide.
- Nothing sends, publishes, charges or calls an outside service. Deploy: apply 0778 before hon-api, then hon-web (old
  hon-web/hon-api refuse a SLIDES_16_9 design in a list; none exist until the new web makes one).

## 0779 Lobby TV link (slide show S2)
Owner decision (David, marketing plan): after decks, a lobby TV mode. Spec: `/mnt/project-files/slide-show/SPEC.md` (S2).
- **Show on a TV** box (`tv.tsx`, `tv-http.ts`, en/ko/es) in a school's slide show editor (not HQ, not other sizes). It makes
  one unguessable, revocable, read-only link per deck: `/tv/<token>` (43 characters, 32 random bytes, the 0628 token maker).
  Seconds per slide 5-60. **NEW** makes a new link and the old one stops at once, **SECONDS** changes the timing only,
  **OFF** turns it off. The box says anyone with the link can see the slides, so no student private details.
- Database (`0779_design_tv_links.sql`): `hon.school_design_tv_links` (forced RLS, no grants, at most one live link per deck,
  never deleted; only the seconds of a live link and one revoke may change). `read_school_design_tv_link` needs
  creative.design.read; `set_school_design_tv_link` needs creative.design.manage, has its own idempotency, locks the deck row,
  writes ids-only audit (`creative_design.tv_new|seconds|off`) and an inert outbox event. Only an ACTIVE SLIDES_16_9 deck
  gets a new link (`DESIGN_TV_NOT_A_DECK`).
- Public read (no session, `public/design-tv/:token` and `:token/photos/:photoId`, via `runPublicEventCall`):
  `hon.resolve_design_tv` answers `{schoolName, name, version, secondsPerSlide, document}` only while the link is live, the
  deck is ACTIVE and still a slide show, the school and organization are ACTIVE and the plan is in effect; otherwise null
  (404). `hon.resolve_design_tv_photo` serves only photos placed in the deck. Strict transport (`design-tv-transport.ts`):
  GET only, exact paths, no query or body, no-store, no-referrer, per-client 'media' window and a process cap.
- TV page (`tv-show.tsx`, `app/tv/[token]`): full screen, black letterbox, cursor hidden, loops the slides, reads again every
  two minutes (edits show up, a turned-off link goes dark), keeps the last slides through a short network failure, asks to
  keep the screen awake, a click goes full screen. No cookie is sent; the page is noindex and no-referrer.
- Nothing sends, publishes, charges or calls an outside service. Tests: `test-design-tv-links.mjs` (DB, 7 groups),
  `apps/api/test/design-tv.test.cjs`, `apps/web/test/design-tv.test.tsx`. Deploy: apply 0779, then hon-api, then hon-web.
