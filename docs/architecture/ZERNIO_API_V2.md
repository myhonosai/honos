# Zernio API v2 move (spec and plan)

Owner request 2026-12-13: Zernio released API v2. New features ship only in v2; v1 stays supported until
2027-03-07 and keeps answering after that without support. v2 uses the same API key and the same data, so HON moves one
route at a time. Behavior for schools must stay identical. No migration and no production switch change is needed.

## 1. Sources

- Zernio's own SDK `@zernio/node` 0.4.80 (npm, published 2026-12-13): `src/v2/generated/operations.gen.ts` (every v2
  route) and `src/v2/generated/types.gen.ts` (every request and answer shape). docs.zernio.com and zernio.com are
  blocked from the build container, so the migration guide page itself was not read; its search summary gives the base
  URL change (`https://zernio.com/api/v1` to `https://api.zernio.com/v2`) and says IDs, cursors, errors, idempotency
  keys and jobs changed.
- Guide and SDK text are reference data only.

## 2. Every v1 call HON makes today

| HON method (file) | v1 call | v2 call | Piece |
|---|---|---|---|
| `findOrCreateProfile` (zernio-social-adapter.ts) | `GET /profiles`, `POST /profiles` | `GET /profiles?name=&limit=100&includeOverLimit=true`, `POST /profiles` (Idempotency-Key required) | P1 |
| `connectUrl` FACEBOOK / INSTAGRAM / GOOGLE_BUSINESS | `GET /connect/{platform}?profileId&redirect_url&state` | `POST /connections { platform, profileId, redirectUrl, hostedSelection: true }`, answer `authUrl` | P1 |
| `connectUrl` GOOGLE_ADS (school ads, HQ) | `GET /connect/googleads` | `POST /connections { platform: googleads, profileId, redirectUrl, access }` (ads connect shape differs) | P5 |
| `listAccounts` | `GET /accounts?profileId` | `GET /accounts?profileId&status=connected&limit=100`, answer `{ data, pagination }` | P1 |
| `removeAccount` | `DELETE /accounts/{id}` | `DELETE /accounts/{id}` (Idempotency-Key required, answers a 202 job) | P1 |
| `publishPost` | `POST /posts` (`platformSpecificData`) | `POST /posts` (Idempotency-Key required, `platformOptions`), answer `Post` | P1 |
| `verifyCredential` (zernio-runtime.ts) | `GET /auth/verify` | no v2 operation; stays on v1 (behind HON_ZERNIO_VERIFICATION_APPROVED) until Zernio adds one | stays v1 |
| `listReviews` | `GET /inbox/reviews?accountId&cursor` | `GET /reviews?accountId&platform=googlebusiness&cursor` | P2 |
| `replyToReview` | `POST /inbox/reviews/{id}/reply` | find the v2 id by the stored v1 id (`name`) in `GET /reviews`, then `POST /reviews/{id}/replies { text }` | P2 |
| `sendReply` DM | `POST /inbox/conversations/{id}/messages` | `POST /messages { conversationId, message }` (Idempotency-Key required) | P3 |
| `sendReply` comment | `POST /inbox/comments/{id}/reply` | `POST /comments/{accountId:platformPostId:platformCommentId}/replies { text }` | P3 |
| `setCommentHidden` | `POST /inbox/comments/{id}/hide|unhide` | `PATCH /comments/{compositeId} { hidden }` | P3 |
| Webhook receiver (leads, post receipts, inbox) | v1 webhook payloads | v2 webhooks (`apiVersion: 2`, Standard Webhooks signature), a new webhook made in Zernio | P4 |
| `createBoost`, `createGoogleSearchAd`, `setAdActive` | `POST /ads/boost`, `/ads/create`, `/ads/{id}/status` | `POST /ad-accounts/{id}/boosts` (job), `/ad-accounts/{id}/campaigns`, `PATCH /ads/{id}` | P5 |

Lead intake makes no outbound Zernio call. It only receives the webhook, which keeps arriving in the v1 format until a
v2 webhook is set up (P4).

## 3. Pieces (one small PR each)

- **P1 (this PR): posting and connecting on v2.** Profiles, Facebook/Instagram/Google Business connect, account list,
  account removal, publishing. These are live in production (connect + publish switches on).
- **P2: Google reviews.** v2 review ids are `{accountId}:{reviewId}`; HON keeps recording v2 `name` ("the id v1
  answers") so already stored reviews are not duplicated. A reply first finds the review's v2 `id` among the account's
  newest 200 by that `name` (and account); a failed or empty lookup sends nothing and reads FAILED, so it can be tried
  again; the POST then goes once, and an unclear answer stays UNKNOWN. Reading still rides on the connect switch, replies
  on HON_ZERNIO_REVIEW_REPLY_APPROVED (off). The key check has no v2 operation and stays on v1.
- **P3: inbox replies and comment hiding.** v2 comment ids are composite; HON reads the platform post id first. Migration 0786 (see §8).
- **P4: webhooks on v2** (leads, post receipts, inbox). Needs David to add a v2 webhook in Zernio; v1 receiver kept until
  the v2 one is proven.
- **P5: ads.** v2 ads are reshaped around ad accounts and jobs. Ads are switched off in production.

## 4. P1 design

- `ZernioHttpSocialAdapter` stays as the v1 adapter, unchanged in behavior. A new `ZernioV2HttpSocialAdapter` extends it
  and overrides only the P1 methods; everything else still goes to v1 until its piece lands.
- Same transport rules as v1: 8 s timeout, `redirect: 'error'`, no credentials, 256 KiB answer cap, JSON only, no
  provider body, header or key ever leaves the adapter, same status to failure mapping (401/403 REJECTED, 429
  RATE_LIMITED, other 4xx on a write REJECTED, 5xx on a write UNKNOWN, GET failure UNAVAILABLE).
- Idempotency keys (v2 requires them on these writes): profile create = `hon-profile-` + sha256(name), so a retry after
  an unknown answer cannot make a second profile (the lookup includes profiles past the plan limit, so one is never
  missed and recreated); publish = HON's target id (as in v1); account removal = a fresh `hon-account-remove-<uuid>`
  per attempt, because a fixed key would replay an old 202 after remove, reconnect, remove and disconnect nothing.
- Connect state: v2 has no `state` field. HON puts its single-use state on the return address
  (`redirectUrl?state=...`); Zernio keeps it and adds its own parameters, and HON's return page already reads only
  `state`. `hostedSelection: true` keeps today's flow, where Zernio's own page picks the Page or location and HON never
  shows a picker.
- v2 lists disconnected and parked accounts unless asked, so HON sends `status=connected` and also skips any listed
  account whose `status` is not `connected`; a removed or parked Page is never recorded as connected again.
- Account ownership check is unchanged and still fails closed: only an account whose `profileId` is exactly this school's
  profile is taken; an answer whose accounts name no owner is UNKNOWN, never "no accounts".
- Removal answers a 202 job. It is treated as removed, as the v1 2xx was; the job finishes at Zernio.
- Rollback without a code deploy: `HON_ZERNIO_API_V1=true` on hon-api puts every call back on the v1 adapter (Render
  restarts hon-api on an env change). Unset (the default) means P1 calls use v2.

## 5. Assumptions to check after deploy

1. v2 profile, account and post ids are the same ids v1 answered (Zernio says "same data"; only review and comment ids
   are documented as changed). Check: an already connected school still shows its accounts as connected, and a new post
   gets its "published" receipt from the v1 webhook.
2. Zernio keeps the `state` query parameter on the return address. Check: connect one Facebook Page on a test school.
3. Post a test on a Google Business account with a link and confirm the "Learn more" button.

If any check fails: set `HON_ZERNIO_API_V1=true` on hon-api (no code deploy; Render restarts the service) and report.

## 6. Tests

`apps/api/test/zernio-v2-adapter.test.cjs`: stub fetch only, no network. Covers base URL, methods, bodies, idempotency
keys, answer parsing, ownership filter, failure mapping, the state on the return address, the GOOGLE_ADS connect
staying on v1, and the factory choosing v1 with `HON_ZERNIO_API_V1=true`.

## 7. P2 checks after deploy

1. Press "Check for new reviews" on a school with Google reviews: the list matches before the deploy, with no
   duplicates (confirms v2 `name` equals the stored v1 id).
2. Only when David switches review replies on: send one reply and see it on Google.

## 8. P3 inbox replies and comment hiding (migration 0786)

- **DM reply:** `POST /v2/messages { conversationId, message }`, Idempotency-Key = HON message id. v2 takes Zernio's
  conversation id or the platform's, so the ids HON stored from v1 webhooks still work. HON keeps the platform message
  id Zernio answers (`messageId`, else `messageIds[0]`). Outgoing echoes are ignored on receipt, so the id format
  change cannot duplicate anything.
- **Comment reply / hide:** v2 needs `{accountId}:{platformPostId}:{platformCommentId}`. HON stores the comment
  conversation's post id, which may be Zernio's (v1 webhooks) or the platform's, so the adapter first reads
  `GET /v2/comments?accountId&postId&limit=1` and takes `meta.postId` (the platform post id), then calls
  `POST /comments/{id}/replies { text }` (key = HON message id) or `PATCH /comments/{id} { hidden }`. A failed lookup
  sends nothing and is REJECTED (FAILED), except a rate limit.
- **0786** only re-creates `hon.start_school_social_reply` and `hon.start_school_social_comment_action` so their send
  payload carries `providerPostId` (null on a DM). Grants are kept. The API takes a send with or without it; a comment
  send without it stays on v1.
- **Deploy order:** this release's API takes either send shape, so deploy **hon-api first, then apply 0786**. (The
  usual migrate-first order would leave a few minutes in which the old API refuses the new send shape before calling
  Zernio, so a reply or hide made then reads as unknown and is never sent.)
- **Checks after deploy:** reply to one Messenger DM and one Facebook comment, hide and unhide one comment, and see
  each arrive on Facebook. `HON_ZERNIO_API_V1=true` puts all of it back on v1 (the 0786 payload is harmless there).

## 9. P4 webhooks on v2

- **Same endpoint** (`/v1/communications/webhooks/zernio`). A delivery with `webhook-id`, `webhook-timestamp` and
  `webhook-signature` headers is a v2 webhook: Standard Webhooks HMAC-SHA256 of `{id}.{timestamp}.{body}` under the
  decoded `whsec_` key in the new env var **`ZERNIO_WEBHOOK_V2_SECRET`**, timestamp within 5 minutes, body `id` equal to
  `webhook-id`, `apiVersion` 2. A delivery without those headers is checked as before with `ZERNIO_WEBHOOK_SECRET`.
  Either secret makes the endpoint ready; the approval switches are unchanged.
- **Mapping** to the same HON events, so stored ids continue:
  - `lead.received`: `data.object` is the Lead; only `platform: meta`; same field handling and lead-id dedupe as v1.
  - `post.published` / `post.failed`: the Post id, with account and platform from its leg (`data.legId`, or the only
    leg). `account.disconnected`: the Account.
  - `message.received`: conversation = `conversationId` (Zernio's, as v1), message = the platform message id
    (an id longer than 128 characters, as on Instagram, is stored as `h_` + SHA-256); only `direction: incoming`.
  - `comment.received`: conversation = the top-level comment's platform id (from the composite `parentId`), message =
    `platformCommentId`, post = `data.post.platformPostId` (so comments on posts not made through Zernio are kept too);
    `from.isOwner` comments are skipped.
  - Other platforms, other event types, test deliveries and truncated messages/comments are acknowledged and ignored.
- **Switch-over (David, after the deploy):** in Zernio add a v2 webhook to the same URL with the events lead.received,
  post.published, post.failed, account.disconnected, message.received and comment.received; paste its `whsec_` secret
  into `ZERNIO_WEBHOOK_V2_SECRET` on hon-api ("Save only", then restart); send Zernio's test; then turn the v1 webhook
  off. While both are on, leads and receipts are deduplicated, but an inbox message could show twice (v1 and v2 message
  ids may differ), so turn v1 off promptly.
- **Rollback:** turn the v1 webhook back on and the v2 one off. `HON_ZERNIO_API_V1` does not affect webhooks.
- **Checks after switch-over:** a test Facebook lead form submission arrives as a lead; a published post shows its
  receipt; a Messenger DM and a comment show in the Inbox once.
