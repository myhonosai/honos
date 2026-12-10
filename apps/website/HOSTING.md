# Hosting the HON OS website (prepared, not applied)

Nothing here is deployed. Creating the service is a deploy and needs David's explicit OK. The block below is deliberately **not** in `render.yaml`: with Blueprint Auto Sync on, adding it to `main` would create the site straight away (see the header of `render.yaml`).

## What David decides first

1. The site's domain (for example `honos.ai` or `www.…`), and the app's public address that "Start a new school" and "Sign in" should open (`HON_WEBSITE_APP_URL`).
2. Whether to go live indexable (`HON_WEBSITE_INDEXABLE=1`) or keep a hidden preview first (leave it unset).
   At launch, set `HON_WEBSITE_SIGNUP_OPEN=1` and redeploy so the buttons say "Start a new school" and open the app's sign-up page again (decided 2026-11-28: "See founder pricing" until then).
3. OK to create the Render static site (check Render's current static-site pricing on the workspace plan).

## Render static site

Add to `render.yaml` under `services:` only with that OK, then turn Auto Sync back off as `docs/operations/RENDER_DEPLOYMENT.md` describes:

```yaml
  - type: web
    name: hon-website
    runtime: static
    branch: main
    autoDeployTrigger: off
    buildCommand: >-
      corepack enable && corepack prepare pnpm@10.18.0 --activate &&
      pnpm install --frozen-lockfile &&
      pnpm --filter @hon/website test &&
      pnpm --filter @hon/website build
    staticPublishPath: apps/website/dist
    envVars:
      - key: NODE_VERSION
        value: 22.23.4
      - key: HON_WEBSITE_APP_URL
        sync: false          # the app's public origin, e.g. https://app.<domain>
      - key: HON_WEBSITE_INDEXABLE
        sync: false          # "1" only when David approves going live
      - key: HON_WEBSITE_SIGNUP_OPEN
        sync: false          # "1" at launch; until then sign-up buttons say "See founder pricing" (scripts/signup.mjs)
      - key: HON_WEBSITE_CF_BEACON_TOKEN
        sync: false          # Cloudflare Web Analytics token (not a secret: it is in every page); unset = no visitor counting
      - key: HON_WEBSITE_GOOGLE_VERIFICATION
        sync: false          # Search Console "HTML tag" content value; unset = no tag
    headers:
      - path: /*
        name: Content-Security-Policy
        value: "default-src 'self'; script-src 'self' https://static.cloudflareinsights.com; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self' https://app.myhonos.com https://cloudflareinsights.com; frame-ancestors 'none'; base-uri 'self'; form-action 'none'"
      - path: /*
        name: X-Content-Type-Options
        value: nosniff
      - path: /*
        name: Referrer-Policy
        value: strict-origin-when-cross-origin
      - path: /fonts/*
        name: Cache-Control
        value: public, max-age=31536000, immutable
      - path: /assets/*
        name: Cache-Control
        value: public, max-age=31536000, immutable
      - path: /styles.css
        name: Cache-Control
        value: public, max-age=31536000, immutable
      - path: /site.js
        name: Cache-Control
        value: public, max-age=31536000, immutable
      - path: /story.css
        name: Cache-Control
        value: public, max-age=31536000, immutable
      - path: /boot.js
        name: Cache-Control
        value: public, max-age=31536000, immutable
      - path: /loader.js
        name: Cache-Control
        value: public, max-age=31536000, immutable
      - path: /story.js
        name: Cache-Control
        value: public, max-age=31536000, immutable
```

**Why these files can be cached for a year:** the build adds `?v=<content hash>` to every page's links to `styles.css`, `story.css`, `boot.js`, `loader.js`, `story.js`, `site.js` and the fonts, so a changed file gets a new address on the next deploy. Photos and the door film in `/assets/` are never edited in place: a new or changed photo gets a new file name (for example `story-class-v2-1344.webp`). The pages themselves (`/`, `/ko/`, `/es/`) keep the default short caching so a deploy shows up straight away.

### Applying the caching headers to the live site

The live `hon-website` service was created in the Render dashboard, not from `render.yaml`, so these header rules are set in its **Settings → Headers**. Changing them is a production change: it needs David's OK and is done together with the next redeploy. Until then the site still works; browsers just re-check these files more often.

**Founder spots counter (0775):** `connect-src` names the app origin so `site.js` can read `GET /api/v1/public/hon/founder-spots`. Until the live header is changed (David's OK, with the website redeploy), the browser blocks that read and the banner keeps its fixed Founder 50 text; nothing breaks. Use the same origin as `HON_WEBSITE_APP_URL`.

Checked locally: all three language pages render with this Content-Security-Policy and show no CSP errors (2026-11-12).

## After it is created

- Add the custom domain in Render and the DNS records it shows. Render issues the TLS certificate.
- Open `/`, `/ko/` and `/es/`, and click "Start a new school" to confirm it reaches the app's `/account/start`.
- Before setting `HON_WEBSITE_INDEXABLE=1`: native-speaker read of the Korean and Spanish copy, and privacy and terms pages.

**Scroll story (2026-11-19):** the home page needs no CSP change. Every script is a file (`boot.js` runs in `<head>` before first paint), and the door film plays from `/assets/` (no `blob:` URL). The film is scrubbed by scroll, so the host must answer HTTP Range requests for `.mp4` files (Render's CDN does; `python3 -m http.server` does not, so `pnpm preview` shows the painted doors instead of the film).

## Visitor counting (2026-12-10)

David chose Cloudflare Web Analytics (free, no cookies, so no consent banner). Setup:

1. In Cloudflare: Analytics & Logs > Web Analytics > Add a site > `myhonos.com`. The DNS stays at GoDaddy; use the JavaScript snippet. Copy the token from the snippet.
2. On the hon-website service: Environment > add `HON_WEBSITE_CF_BEACON_TOKEN` = that token (Save only).
3. Headers: the Content-Security-Policy above already allows `https://static.cloudflareinsights.com` (script) and `https://cloudflareinsights.com` (beacon reports). Edit the live header to match before or with the redeploy, or the browser blocks the beacon.
4. Redeploy. Every page then loads the beacon, and the privacy policy's "Website visitors" paragraph names Cloudflare Web Analytics (scripts/analytics.mjs swaps it at build time).

Search Console: add the property `https://myhonos.com/` with the "HTML tag" method, put the `content` value in `HON_WEBSITE_GOOGLE_VERIFICATION`, redeploy, then press Verify and submit `https://myhonos.com/sitemap.xml`. Pages stay `noindex` until `HON_WEBSITE_INDEXABLE=1`, so Search Console will report them as excluded until then.
