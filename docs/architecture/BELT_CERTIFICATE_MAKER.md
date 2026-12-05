# Belt certificate maker (0741, spec 2026-12-04)

David picked this first from the marketing plan gap list. Goal: a school designs a belt certificate once with
fill-in fields, then prints one certificate per student who passed a test day, as one PDF.

## What exists (main 37257a5)
- Design editor (Creative Studio > Designs): saved designs, 22 fonts, 40 templates, print PDF with bleed and trim
  marks (pdf.ts buildPrintPdf takes many pages), Open in Canva. No landscape letter size, no fill-in fields.
- Testing: events, candidates (result PASSED etc.), promotion decisions (PROMOTED), certificate records (0099,
  record only, no design, no print). Picker read `testing-candidates` lists candidates with student name, event,
  target rank (purposes grade / decision).

## What we build (as built in this PR)
1. **Certificate size** `CERTIFICATE_LETTER` (11 x 8.5 in landscape, 792 x 612 pt, 1 side). Migration widens
   `hon.creative_design_size` (0617) + 011 hash. Contracts + editor size list (EN/KO/ES).
2. **Fill-in fields** in any text box, written `{{student_name}}`, `{{rank}}`, `{{date}}`, `{{school_name}}`,
   `{{instructor}}`, `{{program}}`. An "Insert field" menu in the editor's text panel. In the editor they show as
   typed (so the layout is visible). Pure function `fillCertificate(document, values)` replaces them; unknown
   tags are left as typed and flagged before printing.
3. **Certificate templates**: 4 looks (classic gold border, modern, bold, kids/fun) on the certificate size, in
   EN/KO/ES, using school accent + logo line, with the fields placed. Shown under a new "Certificate" theme.
4. **Print for a test day** (new page `/staff/testing/certificates/print`, linked from Tests > Certificates and
   from each certificate design in the Designs list; it is a listed detail route, not a seventh test step):
   - Pick a certificate design (certificate-size designs) and a test day (from the certificate list itself, so
     no testing.manage is needed).
   - List of students who PASSED and were PROMOTED at that test day (new picker purpose `certificate`,
     permission `testing.certificate.read`), all ticked; staff can untick, and type the instructor name and date
     (default the test day date in school time).
   - Preview of the first certificate; "Download PDF" builds one letter-landscape page per student in the
     browser with no bleed or trim marks (home printer), no upload, nothing sent, nothing stored. A single
     student is the same with one tick. The date defaults to the test day in the viewer's locale and is editable.
5. **Old certificate page** keeps working; it gains a "Print certificates for a test day" link.

## Boundaries
- Read-only for testing data: printing never changes results, ranks or certificate records. (Recording issued
  certificates in bulk = possible later step, not in v1.)
- By default only the OWNER role holds testing.certificate.read; other staff who print certificates need it granted in team permissions.
- Student names only reach the signed-in staff browser with testing.certificate.read in the current school;
  HUMAN_UI only, no AI/agent path (same rules as the other pickers). No new external service, no credits.
- Names are drawn as text on the canvas; long names shrink to fit the text box.

## Tests
- Contracts: certificate size accepted; fill function (all tags, unknown tag, empty values, KO/ES names, no
  HTML injection since output is canvas text).
- API: picker purpose `certificate` returns only PASSED + PROMOTED in the school, filtered by event, refuses
  without permission / other school.
- DB proof: save a certificate-size design; 011 verify hash.
- Web: field menu inserts tag; print page lists, unticks, builds a PDF with N pages (unit test on page count).

## Later (not v1)
- Bulk "mark as issued" from the print page; parent app shows the certificate; free public certificate maker on
  myhonos.com (idea bank, Q2); slide decks + lobby TV (David chose both, #7 on the list).
