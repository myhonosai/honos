# Belt test page and certificate merge (0757)

Owner request 2026-12-06: make the test page like the Manus CRM "Belt Tests" (one page), keep the certificate page but make it a
merge flow (upload a design or design in HON, a few templates, merge students).

## Belt tests (`/staff/testing`)
- One page: test picker + New test / Edit test (title, kind Regular / Black belt / Other, fee, payment item, location, 1-10 dates),
  header with fee, four tiles (Eligible, Registered, Paid, Potential revenue = unpaid fees), roster of every active student in the
  test's belt system: test date, Testing / Won't test, Mark paid, next rank, belt size, status chip, Promote.
- Export Excel = CSV with byte-order mark; cells that start with `= + - @` get an apostrophe (formula injection guard).
- Data: a test is an ordinary `testing_events` row (OPEN) plus side tables `belt_test_details`, `belt_test_dates`,
  `belt_test_entries` (date, paid, size per candidate) and `belt_test_requests` (idempotency). Won't test = candidate WITHDRAWN.
  Paid is a manual mark (no point-of-sale link in v1; no money moves).
- Entry points: `hon.read_belt_tests(subject, test)` and `hon.manage_belt_test(subject, input, key, request, correlation)`,
  SECURITY DEFINER, re-prove the human session; need `testing.manage`, Promote also `testing.promotion.decide`.
  Promote writes the PROMOTED decision, PASSED result and the enrollment rank with the audit/outbox 0071 requires.
- API: `GET/POST /organizations/:org/schools/:school/belt-tests[/:testId]`, commands `belt-test.read` / `belt-test`.
- Nav: Tests shows two tabs, Belt tests and Certificates. The older step pages (readiness, sign-ups, register, grade,
  scorecards) are hidden tabs linked from "More testing tools"; nothing was removed.

## Certificates (`/staff/testing/certificates`)
1. Choose a design: six ready looks (classic, modern, bold, kids, elegant, black belt), Upload your own design (PNG/JPG, becomes a
   locked full-page picture with the fill-in fields placed on top), or design it in HON (`/staff/creative-studio/designs?open=<id>`).
   Each choice saves an ordinary Creative Studio design (creative.design.manage).
2. Merge: the 0741 print tool, now able to print for everyone marked Testing on a belt test (before the test, next rank printed)
   or only promoted students. One PDF, one letter page per student, made in the browser; nothing sent or stored.
- The older certificate record form moved to `/staff/testing/certificates/records` (linked at the bottom).
