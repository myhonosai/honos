# Starter automations on by default for new schools (0823)

Owner: David, 2026-12-23, "Ok build recommendations" (DojoChamp comparison, item 5: the nurture and no-show starters turned
on by default for new schools).

## Spec

- Every school created after 0823 is applied is queued once. Schools that exist today are never touched.
- As soon as the new school's owner may turn automations on (the same test the engine re-proves before every run and step,
  `hon.automation_activator_ok`: active human staff with `automation.workflow.activate` and `communication.message.queue`,
  active school and organization, active **COMPLETE** entitlement, not HQ), HON turns on, in the owner's name:
  - **Trial no-show follow-up** (TRIAL_NO_SHOW): text after 2 hours, email a day later, then a call task for owners.
  - **New lead nurture** (LEAD_CREATED): text now, email after a day, text after 2 more days, email after 4 more days.
  Both stop when a trial is booked, the person enrolls or the lead is closed. They are the Automations page starters, word
  for word (a web test compares the migration's copies with `TEMPLATES`).
- A trigger the school already made its own automation for (not archived) gets no starter. The 100-automation limit holds.
- A school whose owner cannot turn automations on within 30 days of the school being created is never started (EXPIRED).
- Each run checks the least recently checked waiting schools first (`checked_at`), so schools that cannot start yet
  (Core, owner not joined) never hold back newer ones. Only the system OWNER role counts.
- The school sees them on the Automations page and can pause, edit or archive them like any automation. Versions are
  recorded as HON_ASSIST; one audit row per starter (`automation.workflow.started_by_default`, source AUTOMATION).
- Nothing else changes about sending: consent, quiet hours, the school's own senders and the engine's activator re-check
  all still apply. A school on Core (no COMPLETE access) never gets them, the same as any automation.

## Boundary

- `hon.automation_starter_schools`: private, forced RLS, no policies, no grants. Filled by an AFTER INSERT trigger on
  `hon.schools`; forward-only (PENDING to STARTED or EXPIRED); deleted with its school.
- `hon.start_school_starter_automations(limit 1..500)`: SECURITY DEFINER, EXECUTE for `hon_automation_worker` only (014).
  The worker calls it at the start of every engine tick (`AutomationWorkerDatabase.runOnce`); a failure never holds back
  events or due steps and is reported after them. Not runtime-callable.

**Deploy note:** apply 0823 and re-run 010 and 014 before hon-api; until then the worker tick reports a failure (events and
steps still run). Real sending for these starters only happens where the automation engine is running
(`HON_AUTOMATION_WORKER_DATABASE_URL` + `HON_AUTOMATION_ENGINE_INTERVAL_SECONDS`) and the school can send.

## Plan

1. Migration 0823 (queue table, trigger, definitions, start function) + 010/011/014 + verify-rls.
2. DB proof `test-automation-starters-integrity.mjs` (champions-club): custody, queue on sign-up, wait for the owner, both
   starters in the owner's name, no repeat, own-automation skip, 30-day expiry, forward-only, engine runs the nurture, 011.
3. API worker call + unit tests; web test that the migration copies equal the page starters.
