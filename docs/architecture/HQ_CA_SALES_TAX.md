# HQ California sales tax report (migration 0726)

Owner request (David, 2026-12-03): CDTFA notice — from **January 1, 2027** California sales and use tax applies to
prewritten software, including SaaS (SB 122, signed 2026-06-29; CDTFA emergency regulations still being drafted). HON OS is
SaaS sold to schools. HQ needs (1) a report of where each purchaser (school) is located and (2) a calculation of what HON
must report and pay on its California sales and use tax return.

**Not tax advice.** The screen and CSV say so: filing details (seller's permit, district tax, filing frequency,
whether a straddling or lifetime payment is taxable) must be confirmed with HON's accountant or CDTFA.

## Scope

In: an HQ read-only report, an HQ-owner-editable California tax rate table, CSV export, school location coverage.
Out (owner decision first): charging tax at checkout, changing prices or invoices, a paid tax provider (Avalara,
Stripe Tax, TaxJar), filing with CDTFA. Payments are still TEST mode, so today the report covers recorded test-mode HON OS
payments; the same report covers real payments once David turns live payments on.

## Data used

- **Sales**: every verified HON OS paid period (`hon.saas_schedule_paid_periods`, the record behind monthly, annual and
  lifetime purchases since 0230/0306/0717). Sale date = the provider's payment time (`saas_schedule_provider_events
  .provider_occurred_at` of the paid period's event; `recorded_at` if missing). A welcome-credit renewal recorded at $0 is a
  $0 line.
- **Refunds**: `charge.refunded` schedule provider events whose `relatedInvoiceReference` names a paid period, in the
  month the provider reports them, as negative lines. Disputes are counted (`disputesInRange`) but not subtracted:
  money held in a dispute is not a refund until resolved.
- **Legacy v1 payment evidence** (`hon.saas_payment_evidence`, HQ attestations for the old catalog) is not taxed by this
  report; the count of such rows in the range is returned as `legacyPaymentsNotIncluded` so nothing disappears silently.
- **Where the buyer is**: the school on the binding, and its address (`hon.school_locations`, 0392 — collected at sign-up,
  editable in school Settings). The address version in force at the sale time is used (latest
  `school_location_versions.recorded_at <= sale time`); if the address was added after the sale, the first version is
  used and the line is flagged `LOCATION_ADDED_AFTER_SALE`. No address → `LOCATION_MISSING` (listed so HQ can ask the
  school). Location status: `CA`, `OTHER_US_STATE`, `OUTSIDE_US`, `MISSING`.

## What is taxable (rules, all shown on screen)

- Taxable start: **2027-01-01 00:00 America/Los_Angeles** (`2027-01-01T08:00:00Z`).
- Only `CA` schools. Other states are listed by state for HQ's information (other states may tax SaaS too; out of scope).
- A paid period's taxable amount is the share of its covered service time that falls on or after the taxable start
  (CDTFA draft: payments for subscription periods before 2027 are not taxable, later periods are). A period that straddles
  the start is prorated by time and flagged `STRADDLES_START`.
- A lifetime purchase is taxable in full when paid on or after the start, not taxable before; always flagged
  `LIFETIME_REVIEW` for the accountant.
- A refund is reduced by the same taxable share as the payment it refunds.

## Rates

California rates differ by city/county district (statewide base 7.25%, total up to about 11%). Source: CDTFA's free
published rate lists (cdtfa.ca.gov "California City & County Sales & Use Tax Rates"), entered by the HQ owner. No paid
tax provider is called; using one later needs David's OK.

- `hon.hq_ca_tax_rates`: append-only rows (match kind `STATEWIDE` | `CITY` | `POSTAL_CODE`, match value, rate in parts
  per million of price — 7.25% = 72500, 10.25% = 102500 — effective from date, source note, who/when).
- Seeded: one `STATEWIDE` 72500 row effective 2027-01-01 (the statewide base rate in law). A school matched only by it is
  flagged `BASE_RATE_ONLY` so HQ knows to add its district rate.
- Match order for a sale: postal code (first 5 digits), then city (case-insensitive, trimmed), then statewide; within a
  key, the row with the latest `effective_from` on or before the sale's Pacific date wins. Changing a rate = adding a row
  with a later effective date. Old sales keep the rate that applied then.
- Writing a rate: HQ owner only, idempotent per (person, key), rate 0 < ppm ≤ 200000, effective date 2027-01-01..2099.

## Tax amounts

The price HON charges today has no tax line (David chose "no sales tax" on 2026-11-28, before this law). How tax is
handled from 2027 is David's decision (card in the thread). The report shows both readings for every line and total:

- `taxOnTopMinor` = round(taxable × rate) — tax owed if tax is added on top of the price.
- `taxIncludedMinor` = taxable − round(taxable / (1 + rate)) — tax owed if the price already includes tax.

Amounts in cents, rounded half away from zero per line, totals are sums of lines.

## Report

`GET /v1/hq/saas/ca-sales-tax?from=YYYY-MM&months=1..12` → `hon.read_hq_ca_sales_tax(subject, from, months)`. Who may
read: HQ owner or HQ operator with `hq.billing.manage` (`require_saas_hq_actor(subject,false)`), before and after reads.

Answer: `range`, `taxableFrom`, `chargesEnabled:false`, `months[]` and `quarters[]` (CA gross sales, CA taxable sales,
CA refunds, net taxable, tax on top, tax included, line count), `byState[]` (paying schools and gross sales per state,
plus MISSING and OUTSIDE_US), `lines[]` (up to 2000; school name, city, postal code, state, sale date, kind PAYMENT |
REFUND, interval, covered period, amount, taxable, rate, rate source, both tax amounts, flags), `linesTruncated`,
`missingLocations[]` (every school with an active or paid HON OS binding and no address), `rates[]` (all rate rows),
`legacyPaymentsNotIncluded`, `disputesInRange`, `asOf`.

`POST /v1/hq/saas/ca-sales-tax/rates` (Idempotency-Key header) → `hon.add_hq_ca_tax_rate(subject, input, key)`.

## Screen

HQ → Revenue → **California sales tax** (`/hq/revenue/sales-tax`): quarter picker, three totals (CA taxable sales, tax
if added on top, tax if included), month and quarter tables, "Where buyers are" by state, missing addresses list, sale
lines with Download CSV, rate table with Add rate (owner), and the honesty notes (test-mode payments today, not tax advice,
confirm with accountant/CDTFA).
