# Marcus runs ads within an owner budget cap (migration 0829)

Owner decision 2027-01-01 03:50Z (David, card "How should 'AI runs your ads' become true?" → "Build AI ads with a budget cap").
The myhonos.com comparison row "AI agent that plans and runs your ads" becomes true once this is live.

## What exists (main 20c199c)

- Ads 0445 (Meta boost of a published Facebook post) and 0453 (Google Search ad), one monthly ad cap per school.
  Every step is a human command: draft, approve (created PAUSED), turn on (the only spending step), pause, settle UNKNOWN.
  Each provider call runs under a 60-second lease, is sent at most once and a lost answer is UNKNOWN.
- Marcus drafts marketing text (assistant, email designer, review replies) through the shared AI text proposals (0550),
  under the S4 spend controls and the school's AI cost ceiling. Marcus does not draft ads today.
- Owner switch pattern: automatic AI sending (0813), off by default, owner only.
- No ad results (spend, clicks) are read back from Meta or Google today.

## Spec

**S1 Owner switch and AI cap.** New `hon.school_ai_ads`: `enabled` (default off), `monthly_cap_cents`, `version`, who and
when. Only a direct human with the new permission `marketing.ads.ai.configure` (OWNER only) at the session school may change it,
with `expectedVersion` and an idempotency key. The AI cap must be at or below the school's monthly ad cap and uses its currency.
Every change is an append-only `hon.school_ai_ads_changes` row plus an audit event. People with `marketing.social.ads` can read it.

**S2 Ask Marcus for an ad.** On Marketing > Ads, a person with `marketing.social.ads` writes a goal (up to 600 characters, for
example "fill the Saturday kids class") and picks the channel: boost one of the school's published Facebook posts, or a Google
Search ad on a connected Google Ads account with ads on. Marcus answers through the shared AI text proposals (S4 spend controls,
school ceiling) with a structured plan:
- total budget and dates (1 to 14 days, starting today or tomorrow, school time);
- Google only: 3 to 15 headlines, 2 to 4 descriptions, 1 to 20 keywords, landing page = the school's own website address;
- a one-paragraph reason, shown to staff.

Marcus sees the goal, the school's name, city, language, website address and (Meta) the post's text. It gets no student or
family data. The plan is checked by the same contract validators as a person's draft; an invalid plan is never used.

**S3 Launch without approval.** If the switch is on when Marcus's answer is recorded, and the plan fits inside both the AI cap
and the school's ad cap (whole budget counted in every month its dates touch, the 0445 rule), HON:
1. creates the draft (created by the person who asked, marked `origin = AI`, linked to the AI request);
2. approves it (created PAUSED) and then turns it on, through the same 0445 lease and record functions, each provider call at
   most once.

It stops at the first FAILED or UNKNOWN and leaves the ad for a person, exactly like a human ad. If the switch is off, or the plan
would go over either cap, the plan becomes an ordinary DRAFT that a person approves. Limits: at most 3 AI launches per school per
day; `HON_ZERNIO_ADS_APPROVED` must be on (it is a server switch); Google needs the spec 8.2 provider checks as before.

**S4 Adjust within the cap.** When an owner lowers the AI cap below what running AI ads have committed, or turns the switch off
and ticks "also pause Marcus's ads", HON pauses Marcus's running ads, newest first, until every month from this one on fits
(ACTIVE ads, and UNKNOWN ones Meta or Google already has). Pausing is sent once per ad version through the existing pause path.
The list is worked out from the ads as they are now, so sending the same change again with the same key finishes a pause the
provider refused. While one of Marcus's ads is being turned on (a live 60-second lease), a lower cap or a switch-off is
refused with AI_ADS_BUSY so it cannot slip past; the owner tries again once it settles. Each automatic create and turn-on is
keyed on the plan and the ad's version, so launching the plan again after a refused turn-on retries it. Adjusting on results (pausing an ad that gets no clicks) needs ad results read back from
Meta and Google, which HON does not have yet: that is a separate later piece and the website will not claim it.

**S5 Unchanged.** People can still pause, cancel or settle any ad, including Marcus's. Every ad still starts paused at the
provider before it is turned on. Location targeting stays 5 miles around the school's address.

## Screens

- Marketing > Ads, new card "Let Marcus run ads" (owner only can change): on/off, monthly AI budget, who changed it and when.
  Copy says plainly that Marcus will spend up to this amount a month without asking.
- "Ask Marcus for an ad" form on the same page. When the switch is on: "Marcus will launch this ad on its own." When off:
  "Marcus will draft it for you to approve."
- Each ad Marcus launched shows "Launched by Marcus" with the reason.

## Pre-launch risk list (Manus final review)

Real ad money spent with no human approval per ad, bounded by the owner's AI cap; S4 pause path when the cap is lowered.

## Proof

`packages/database/scripts/test-school-ai-ads.mjs`: owner-only switch, version and replay, cap above school cap refused, switch off
→ draft only, switch on → created and activated for the asker with origin AI, over AI cap → draft only, 3-a-day limit, lowering the
cap pauses newest first, other school isolation. API tests with the fake Zernio and a fake AI answer (valid, invalid, UNKNOWN create
stops before turn-on). Web tests for the card and the ask form in en/ko/es.

## Pieces

1. 0829 backend (switch, AI cap, AI request, launch and pause functions) + API + proof.
2. Web: card, ask form, badges.
3. Website: keep the compare row; ads wording in the FAQ.
