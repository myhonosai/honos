# Contact custom fields (0793)

Owner (David, 2026-12-15) approved Manus CRM gap item 14: "Custom fields on contacts, shown on the card, usable in filters
and as merge tags." This first part adds the school's own fields and each contact's values. Merge tags (`{{field.<key>}}`)
and Contacts list filters build on it in a later part; nothing here claims them yet.

## What a school gets

- **Settings › Contact fields** (`/staff/settings/contact-fields`): up to 30 active fields. Each has a label (1-60
  characters, one line, no braces), a kind (Text, Number, Date, Choice, Yes or no) and an order on the card. Choice fields
  list 1-30 choices. A field is retired, never deleted: its values are kept and hidden, and restoring shows them again.
- **Contact card › More details** (`ContactCustomFields` in `apps/web/src/components/contact-fields/contact-custom-fields.tsx`):
  the active fields with this contact's values, and an edit form whose inputs fit each kind. Save sends only what changed;
  a cleared box clears the value. The contact card thread embeds this panel with `{ scope, personId, language }`.

## Rules (database)

| Rule | Where |
| --- | --- |
| Field key `^[a-z][a-z0-9_]{0,29}$`, made from the label by the screen, unique per school (retired ones too), never changes | `hon.school_contact_fields`, `save_school_contact_field` |
| Label unique per school among active fields, case ignored | partial unique index `school_contact_fields_label_idx` |
| Kind never changes; a choice still used by a value cannot be removed | `save_school_contact_field` (`CONTACT_FIELD_CHOICE_IN_USE`) |
| At most 30 active fields (one writer per school at a time) | advisory lock + count (`CONTACT_FIELDS_FULL`) |
| A value is 1-200 characters, one line, no braces, and fits the kind: NUMBER a decimal, DATE a real YYYY-MM-DD day, CHOICE one of the choices, YES_NO `YES` or `NO` | `school_contact_field_value_ok` (`CONTACT_FIELD_VALUE_INVALID`, HINT = key) |
| Values are set at the contact version the card read; the contact version goes up | `set_school_contact_field_values` (`SCHOOL_CONTACT_VERSION_CONFLICT`) |
| Reads need live `people.read` (the 0521 contacts actor: direct human, entitlement in effect); changes also need staff-assignable `people.update` from a non-family role | `require_school_contacts_actor`, `require_school_contact_fields_writer` |
| Every change is idempotent per actor and key (0523 rules) and writes an audit row and a v1 outbox event | `people.contact_field.save` / `people.contact_field.values` |

Both tables force row security and grant nothing to the runtime; the runtime may run only the four entry points
(`read_school_contact_fields`, `read_school_contact_field_values`, `save_school_contact_field`,
`set_school_contact_field_values`). `infra/postgres/010` repeats the grants and `011` verifies them exactly.

## API

| Call | Permission | Browser command |
| --- | --- | --- |
| `GET  /v1/organizations/:org/schools/:school/contact-fields` | people.read | (GET) |
| `POST /v1/organizations/:org/schools/:school/contact-fields` + `Idempotency-Key` | people.update | `people.contact_field.save` |
| `GET  /v1/organizations/:org/schools/:school/contacts/:personId/field-values` | people.read | (GET) |
| `POST /v1/organizations/:org/schools/:school/contacts/:personId/field-values` + `Idempotency-Key` | people.update | `people.contact_field.values` |

Bodies and answers are closed shapes (`packages/contracts/src/school-contact-fields.ts`), checked by both the API and the web app.

## Proof

`packages/database/scripts/test-school-contact-fields-integrity.mjs` (crm-lead-close fixture) over signed HTTP; API unit
tests `apps/api/test/school-contact-fields.test.cjs`; web tests `apps/web/test/contact-fields-ui.test.tsx`.

## Notes
- Saving values raises the person's version (hon.people.version), so the contact card reads itself again after a save;
  otherwise the next name/phone edit would be refused as stale.
- A 0523 merge leaves custom values on the merged-away contact. 0794 (duplicates and the fuller merge) copies the values the
  kept contact has not filled.
