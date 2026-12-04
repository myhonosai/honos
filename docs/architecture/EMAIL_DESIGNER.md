# AI email designer inside Email (draft spec, 2026-12-03)

Owner ask (David, 2026-12-03 05:18Z): "email designer but in email section so it doesn't need full another section and it
could be designed with ai first"; video placeholder; checkout page link tied to the contact; merge tags.

## How it works today (main b627835)
- Email > Send has two tabs: New blast (0621 composer) and One person (plain text).
- A blast email body is plain text lines plus whole-line `{{picture:<id>}}` / `{{video:<id>}}` (0653/0654, max 10).
  Checkout links (BL2a) are plain `/checkout/<id>` links. Merge tags: first_name, last_name, school_name, staff_name.
- The SendGrid adapter adds an HTML part only when a blast has pictures/videos (email-pictures.ts). Otherwise text only.
- AI design drafts for Creative Studio already exist (E4a 0705 DESIGN_DRAFT, Marcus; E4b 0706 credits design.generate).

## Proposal
Stays inside Email > Send > New blast. No new menu item.
1. **Design with AI first.** A "Describe your email" box (600 chars) at the top of a new email blast. Marcus returns up to
   3 options, each a subject + blocks. Picking one fills the composer; nothing is saved or sent until the usual Save/Send.
2. **Block view.** The body shows as blocks: Heading, Text, Picture, Video (poster thumbnail linking to the video page),
   Button (any https link or a Live checkout page), Divider. Add, edit, move up/down, delete. A live 600px preview beside
   it on desktop, below on phone. A "Plain text" switch keeps the old textarea for anyone who wants it.
3. **Stored as the same body text.** Blocks serialize to the existing body: heading = `# Heading` line, button =
   `[Label](https://…)` line, divider = `---` line, pictures/videos = existing lines. Every body stays valid under the
   0621/0653/0654 check, so history, templates and the database check need no change.
4. **Real HTML email.** The email adapter renders heading/button/divider lines as styled HTML (school accent colour
   where known), and adds the HTML part whenever a school email has any designed line, not only pictures. The plain-text
   part reads naturally ("Label: https://…").
5. **Merge tags and contact links** come from the "Add merge tags and contact links to texts and email" thread; the
   designer shows whatever tags that thread adds and its per-contact checkout link once merged.

## Pieces
- M1 (no migration): block editor + preview in the blast composer, renderer for heading/button/divider, tests.
- M2 (migration): EMAIL_DRAFT AI kind on 0550 like DESIGN_DRAFT (Marcus, DRAFT_MARKETING), plus credits
  `email.generate` on the 0690 path (price = owner decision, card). Until HQ publishes the price: included AI.

## Not in scope
A/B tests, saved email layouts library beyond existing templates, Canva for email, One person designed emails (pictures
only send in blasts; a blast can go to one picked person via BL4).

## M1 as built (2026-12-03)
- Owner decision 2026-12-03 05:22Z: an AI email design uses 2 creative credits (same as AI designs); included AI until HQ
  publishes the `email.generate` price. M2 = migration 0731.
- `packages/contracts/src/email-design.ts`: line grammar, parseEmailBlocks / serializeEmailBlocks / emailBodyHasDesign.
- `apps/web/src/components/email-designer/`: block editor + preview, mounted in the blast composer for email (Design is
  the default, Plain text shows the old box and pickers). Merge tag buttons insert into the focused block field.
- `email-pictures.ts` renders heading/button/divider; `sendgrid-email-provider.ts` adds the HTML part to any school email (M2 narrows this to blasts, below)
  with a design line (one-person emails too; their picture lines are still only listed for blasts, so they are dropped
  from HTML). A button may link to any https address; the link is HTML-escaped.

## M2 as built (migration 0731, 2026-12-03)
- 0731 adds the EMAIL_DRAFT kind on the shared AI text proposals (0550): Marcus, DRAFT_MARKETING, 6,000 in / 6,000 out,
  60,000 micro-USD, 16,384 bytes. Billed as `email.generate` on the 0690 creative-credit path (2 credits once HQ publishes
  it; included AI until then). Eight runtime entry points (begin, plan, prepare, fail, record, read, close, price read);
  every helper closed. Who may ask: blast sending (`marketing.blast.send`), AI planning, Marcus on the person, Complete.
- The answer is closed: 1–3 options of a subject (≤150, one line) and 1–12 blocks of `{kind, text}`. Marcus never picks a
  picture, a video or a link: PICTURE/VIDEO text is a short note of what to show, BUTTON text is only its words, DIVIDER is
  empty. Only the four merge tags are allowed. The database checks the same shape (`hon.email_draft_ok`).
- Web: "Describe your email" sits at the top of the designer (`email-designer/ai-draft.tsx`, `draft-http.ts`). Using an
  option replaces the subject and blocks; picture and video blocks wait as dashed placeholders with Marcus's note until the
  person picks from the library, a button waits for its link. Nothing is saved until the ordinary blast save.
- Reviewer follow-ups on M1 and M2: only a sent email blast is drawn as a designed (HTML) email, and only on the lines its
  saved body has as design lines. The worker reads `hon.communication_email_design_template(delivery, lease)` (worker-only,
  013: the saved blast body before merge tags are filled, NULL for any other email) and passes `designTemplate`;
  `emailDesignLines` (email-pictures.ts) marks line i as design only when template line i is a heading, button or divider,
  and gives up (plain text) when a tag-free line differs or the line counts differ. So a filled merge value (a stored name
  such as "[Pay](https://...)") or outside text on its own line can never become a styled button or heading.
  A button whose saved link holds a merge tag stays plain text, except the MT3 personal checkout marker
  `<HON_PUBLIC_ORIGIN>/checkout/<publicId>?c={{contact}}` on HON's own site; the same marker on any other host stays plain
  text, so a contact's token is never carried to another site.
- Proofs: `test-email-ai-draft.mjs` (ED1), W18 in `test-website-ai-creative-credits.mjs`, the template lookup in
  `test-school-blast-pictures-integrity.mjs`, and the 0731 sections of 011.

## Personal checkout button (after MT3, 0738)

- A button whose link is a checkout page (`<site>/checkout/<publicId>`) shows "Personal link for each person". Ticking it
  adds `?c={{contact}}`; unticking removes it; picking another checkout page keeps the choice. Frontend only
  (`checkoutButtonPersonal` / `withPersonalCheckout` in `designer.tsx`); the blast body checks already accept the marker
  (`stripCheckoutContactMarkers`) and the sender draws it as a button only on HON's own origin (0731).
