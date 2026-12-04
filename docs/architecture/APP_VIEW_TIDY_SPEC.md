# Tidy the app view (light cleanup)

Owner decision, 2026-12-03 (answer to the GoHighLevel self-audit, gap 1): keep the vision, clean up the view a little.
Keep **Modern** and **Big Button**, remove **Classic**. No full redesign. The dashboard keeps the AI team as its main point.
This replaces the 2026-11-16 decision to keep all three views.

## Scope (frontend only)

1. **Classic is no longer offered.** Every view picker (school top bar, Settings > Language and view, onboarding,
   subscription preview, family pages, HQ, and the in-page view toggles on older workbenches) offers Modern and Big Button only.
2. **A saved Classic opens as Modern.** The saved preference row is not rewritten; the web client reads `classic` as
   `modern` (one place: `interface-theme-preference.ts`). Nothing else changes until the person picks a view again,
   which saves Modern or Big Button as usual.
3. **Fewer bars above the content** (school shell):
   - Once the school is verified, the separate school bar is folded into the top bar: the school name sits above the
     page title. The bar still appears while the school is loading, needs choosing, or is refused, because it carries
     those actions.
   - One switcher, not two: when the account switcher is on screen (HQ people and multi-school staff, Modern view), the
     extra "Switch school" button is hidden. Big Button and single-school staff keep it.
   - "Saved for you at this school" no longer prints under the view switch (it overlapped the next row). The status is
     still announced to screen readers; a save error stays visible.
   - Banners one at a time on Home: setup, then the tour invitation, then plan promotion (the existing order), then the
     demo-data banner.
     Other pages still show the demo-data banner. The "HQ is viewing this school" notice is a safety notice and is not
     affected.

## Not changed

- The API, contracts and database still accept `classic` (legacy rows and older clients). No migration.
- Classic-only CSS left in page stylesheets is now unreachable; it is not swept in this change to avoid touching files
  other threads own.
- Dashboard content, AI team placement, menus, page widths (the contacts/leads thread owns full-width pages).

## Checks

- Unit: theme list has two entries; `classic` preference reads as `modern`; frame renders two view buttons; Home
  banner wrapper; picker lists.
- Browser (synthetic fixtures): dashboard in Modern and Big Button at desktop and phone; a saved Classic opens Modern.
