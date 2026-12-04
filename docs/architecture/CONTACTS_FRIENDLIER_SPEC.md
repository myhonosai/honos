# Contacts and leads, friendlier (owner, 2026-12-03)

Source: David's answers to the GoHighLevel quality audit (gaps 2 and 3). He keeps his vision; this is about
friendliness on the pages staff use all day.

## PR 1 — frontend only (no migration)

1. **Full width work pages.** The shell caps `.main` at `--hon-content-max` (1100–1600px by mode), so the lead
   board used ~960px of a 1568px screen. A page that marks its root `data-hon-page-width="full"` now gets the whole
   main column (`.main:has([data-hon-page-width='full']) { max-width: none }`). The lead board (`/staff/crm`) and
   Contacts (`/staff/people`) opt in. The "Tidy the app view" thread agreed the rule lives in `shell.module.css`.
2. **Contacts as a table.** Columns: select, name (+age), type, plan · program, belt, membership ends, tags,
   email, phone. Clicking a name opens the contact card as today. On a phone the table keeps name, type and plan.
3. **Select many + bulk actions.** A checkbox per row and "select all shown". With one or more selected a bar
   shows: Add tag, Remove tag, Export CSV, Clear. Tag changes go one contact at a time through the existing 0416
   commands (`POST …/people/:id/tags` and `…/tags/remove`, `X-HON-Human-Command: contact.tag.add|remove`, a fresh
   idempotency key per contact); the bar reports how many changed and how many failed. The server re-checks
   `contact.tag.manage` for each one. Note: adding a tag can start a school's own "tag added" automation.
   Export CSV is built in the browser from the rows already shown (no new read, nothing sent).
4. **Tags on the table and the card.** The table reads the shown rows' tags with the existing lookup
   (`POST contact-tags/lookup`, `contact.tag.lookup`, no key). The card's Overview gets a Tags fold
   (read `GET people/:id/tags`; add and remove when allowed). Without the tag permission the column and fold hide.
5. **"No plan on file" contradiction.** Demo (and legacy) memberships carry a plan code but no catalog plan, so
   the plan name is empty. The row now falls back to the plan code made readable; the card falls back to the
   current membership in its Membership section. A current student never reads "No plan on file". The data side
   (demo memberships linked to real plans) belongs to the demo school thread.

## PR 2 — migration 0730

Notes and follow-up tasks on **any** contact (today follow-ups exist only on leads, 0079, and a contact has one
free-text notes field in Edit profile, 0656).

- **Notes** (`hon.contact_notes`): many per contact; body 1–2,000 chars; author and time shown; newest first;
  pin to the top; anyone who can edit the contact can remove one (kept as removed with who and when, never erased). No AI,
  nothing sent.
- **Tasks** (`hon.contact_tasks`, versioned rows): title, optional due time, priority, who added it, Open → Done or
  Cancelled, Reopen, edit while open. Every change bumps the version and writes an audit row with the actor and request
  id; commands are idempotent. Assigning a task to someone else is left for later (no reminders exist to send it).
- **Card**: a Notes tab (add box on top), and the Follow-ups tab shows this contact's tasks and their lead follow-ups
  together, with "Add task" and Done/Reopen. The Overview shows the pinned note and the next open task.
- **Security**: forced RLS, no policies, fixed definer functions only; each re-proves the human, school, person
  and permission (people.read to read; people.read + people.update to change, as Edit profile). Audit + outbox rows.
  Disposable-DB proof for tenant isolation, idempotency replay, version conflicts and immutability.
- **Out of scope here**: custom fields, a reply box on the card (inbox thread), task reminders that send messages.

## Security boundary

PR 1: no new endpoint, permission, or data. Every call is an existing same-origin read or human command whose server
re-proves the school, the person and the permission. Ids in the page are selectors only.

PR 2: three new same-origin routes on the existing person-record controller (`GET …/people/:id/work`,
`POST school/people/notes`, `POST school/people/tasks`, header `X-HON-Human-Command: school-person-record`, an
Idempotency-Key per change). The runtime role can run only the three entry points and cannot touch either table.
