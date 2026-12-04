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
  publishes the `email.generate` price. M2 = migration 0732.
- `packages/contracts/src/email-design.ts`: line grammar, parseEmailBlocks / serializeEmailBlocks / emailBodyHasDesign.
- `apps/web/src/components/email-designer/`: block editor + preview, mounted in the blast composer for email (Design is
  the default, Plain text shows the old box and pickers). Merge tag buttons insert into the focused block field.
- `email-pictures.ts` renders heading/button/divider; `sendgrid-email-provider.ts` adds the HTML part to any school email
  with a design line (one-person emails too; their picture lines are still only listed for blasts, so they are dropped
  from HTML). A button may link to any https address; the link is HTML-escaped.
