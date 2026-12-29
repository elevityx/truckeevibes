# AGENTS.md: TruckeeVibes

Rules for any AI agent (Claude Code, Codex, Cursor, Antigravity) working in this repo. `CLAUDE.md` points here. **Keep this file current**: any change to the stack, commands, data model, or deploy path updates this file in the same commit. Topic detail lives in `docs/agents/` and is updated the same way; do not grow this file with per-source or per-feature history.

## Read before you touch
| Work on | Read first |
| :--- | :--- |
| `ingest/`, sources, readers, Run now | [`docs/agents/sources.md`](docs/agents/sources.md) |
| Clustering, duplicates, classifier, categories, review queue, regular nights | [`docs/agents/event-rules.md`](docs/agents/event-rules.md) |
| Newsletter: database, sending, templates, admin tab | [`docs/agents/newsletter.md`](docs/agents/newsletter.md) |
| Takedowns, autopilot, notifications | [`docs/agents/operations.md`](docs/agents/operations.md) |
| Pages, components, SEO, lists | [`docs/agents/layout.md`](docs/agents/layout.md) |

## What this is
truckeevibes.com is a free, plain list of events in Truckee and North Lake Tahoe. Events come from public calendars that have been reviewed and cleared for automated reading, plus a few curated entries. Every event links back to its organizer. It is a sister project of Truckee Lights.

## Stack
- Next.js 16 App Router, static export (`output: 'export'`, `trailingSlash: true`). Client pages load their data in effects only, because the build prerenders with empty env. There is no server runtime, so security comes **only** from Postgres RLS, constraints and RPC grants.
- TypeScript, Tailwind 4; design tokens generated from `src/styles/tokens.json` into `src/styles/tokens.css` (`node scripts/build-tokens.mjs`), Daylight + After dark by `prefers-color-scheme`.
- Supabase: Postgres + Auth (admin password + TOTP MFA: `private.is_admin()` needs a non-anonymous `aal2` JWT whose `amr` has both a `password` and a `totp` entry, plus a row in `public.admins`). Edge Functions (Deno) arrive with the ingest work.
- Cloudflare Pages hosts the static site **and Pages Functions under `functions/`** (GET/HEAD/OPTIONS only, V13): `functions/api/v1/events.ts` serves the public events API (`/api/v1/events`, contract `functions/_lib/events.v1.schema.json`, docs at `/developers/`), with a 5-minute edge cache in the Workers Cache API (`functions/_lib/cache.ts`; a best-effort generation guard, the RPC's `dataAt` in microseconds, keeps an older body from replacing a newer one). No stale fallback: an RPC failure or timeout is a `503` with `Retry-After: 60` and no event data (Amendment W1-2). There are also two admin Functions under `/api/admin/` (V14): `dispatch` (POST; wakes the Ingest workflow for Run now) and `dispatch-status` (GET; whether the token is set).

## Commands
```bash
nvm use            # Node version from .nvmrc
npm ci              # also runs postinstall (`scripts/patch-domutils-istag.mjs`): cheerio 1.2.0 still reads `isTag` from domutils, which 4.1.2 moved to domhandler. `package.json` overrides pin `domutils` 4.1.2, `css-what` 8.1.0 and `parse5` 8.1.1 for the npm audit gate.
npm run dev
npm run build      # snapshot (`scripts/build-snapshot.ts`: events, `.build/event-pages.json`, `public/build-info.json`; Pages gate when `CF_PAGES=1`), then static export to out/ (`next build` runs through `scripts/next-build.mjs`, which retries once only on Next's exact SecurityFatalError agent stop (#151); the retry works only while Next's 5-minute retry receipt is valid, otherwise upgrade Next), patch newsletter head boot, then `post:export` (`scripts/postbuild/index.ts`: `_redirects` for merged slugs; strips RSC `.txt` prefetch payloads under `out/e/*/`; writes `out/sitemap.xml`, `sitemap-pages.xml` and `sitemap-events.xml`; fails closed: exit 1 when `out/e` has fewer pages than `public/build-info.json` `eventPages` or emitted the `none-000000` placeholder while `eventPages > 0`). `readManifest` / `readBuildSnapshot` throw on a file that exists but does not parse (empty only when missing). A `next/link` `<Link>` to `/e/` must set `prefetch={false}` (ui-static test). The Pages build command must be `npm run build` (its dashboard env is outside the repo; no test-only flag may be set there). `SNAPSHOT_FIXTURE` / `MANIFEST_FIXTURE` copy committed fixtures instead of RPC reads (visual and SEO tests).
npx tsx scripts/measure-hero.mjs  # after `npm run build:fixture`: tallest route-page hero head per --hero-h range (Chromium + WebKit); copy its CSS lines into list.css when a list title/lede, area intro or the hero type changes
npm run test:seo   # SEO fixture build (`scripts/fixtures/snapshot-seo.json` + `event-pages-seo.json`; builtAt Fri 2026-12-04 10:00 PST) and `scripts/seo-build.seotest.mjs`
npm run test:scale # 3,000-event fixture build and `scripts/out-files.budget.mjs` file-count gate (after `test:budget` in CI `visual`)
npm run lint
npm run typecheck
npm run check:advisory # fails on any npm advisory against next or @next/* in locked prod deps (network); CI web job + advisory.yml every 6 h
npm test           # Vitest; scripts/m0-repo.test.mjs and scripts/seo-meta-build.test.mjs read out/, so build first on a clean checkout (CI `web` runs build then npm test); *.dom.test.ts files opt into happy-dom with a `// @vitest-environment happy-dom` first line
npm run test:functions   # Deno tests for the Edge Functions (needs Deno 2)
npm run db:start   # local Supabase stack (sets local-only auth env; don't run bare `supabase start`)
npm run db:reset
npm run db:test    # pgTAP (`supabase/tests/*.test.sql` only; fixture SQL under `supabase/tests/fixtures/` is not a suite)
npm run db:test:rest # PostgREST-level manifest test (needs the running local stack; env from `supabase status -o env`)
npm run test:visual # fixture build (`build:fixture` points the Supabase URL at serve-out's local `/__sb/` stub, scripts/fixture-supabase.mjs, so e2e mocks the real RPC calls with page.route) + Playwright visual checks (phone and desktop, light and dark; also builds the empty and error state variants into out-empty/ and out-error/; includes e2e/interactions.spec.ts); needs `npx playwright install chromium`
npm run test:lhci  # Lighthouse (mobile, median of 3) on the visual fixture re-dated to today, then a fresh build; needs Chrome (set CHROME_PATH locally). Replaces out/; test:budget rebuilds it
npm run test:budget # 700-event fixture build: gzipped home HTML <= 100 KiB, <= 300 embedded rows; rebuilds out/
npm run check:repo # secret scan, workflow rules, fixture size, no raw HTML, tokens + email templates up to date (`build-email.mjs --check`)
npm run ingest     # ingest entry point
npm run classify-report -- --sources <file>  # I3 report: adapters + notices + classifier over live feeds for permitted sources only; submits nothing, output may carry titles so keep it out of CI logs
scripts/manual-read.sh <slug>|all|requests|requested  # "read manual" and read requests: conductor-run only (see Manual reader and Run now in `docs/agents/sources.md`)
scripts/source-stop.sh <slug> "<reason>"  # owner-run takedown only (agents never run it): disable, retire, hide, rebuild, verify
scripts/tdrpd-refresh.sh [--from <dir>]  # K3 "read tdrpd": conductor-run only, on the owner's request (manual-only source; see `docs/agents/sources.md`)
```
Local env: copy `.env.example` to `.env.local`. It holds the `NEXT_PUBLIC_*` values (Supabase URL and publishable key, Turnstile site key, site URL), all public. The local stack also reads `SUPABASE_AUTH_SITE_URL` and `SUPABASE_AUTH_CAPTCHA_SECRET` through `supabase/config.toml`; `supabase/start-local.sh` (via `npm run db:start`) defaults them to local-only values. Never put a real captcha secret in the repo.

## Layout
- `src/`: `app` (pages; static `/e/<slug>/`, list, area and when pages; noindex `/admin/` and `/newsletter/`), `components`, `lib/lists.ts` (the lists SSOT), `lib/filters`, `lib/seo`, `lib/newsletter`, `content/picks.json` (Our picks), `config`. A `next/link` to `/e/` must set `prefetch={false}`. Details: [`docs/agents/layout.md`](docs/agents/layout.md)
- `src/lib/data` (the **only** Supabase caller: `admin.ts` auth, `sources.ts` RPC wrappers, `errors.ts`, `newsletter.ts` (Edge Functions `newsletter-subscribe`, `newsletter-manage` and read RPCs `public_nl_enroll_open`, `public_nl_next_sends`, `public_nl_latest_picks`))
- `public/_headers`: `/newsletter/*` → `Cache-Control: no-store`, `Referrer-Policy: no-referrer`, `X-Robots-Tag: noindex`; `/build-info.json` → `Cache-Control: no-store` (SEO S2 manifest gate counts; file is git-ignored, rewritten each build); Cloudflare Web Analytics is on (spec §16.16: the old `disable_rum` rule for `/newsletter/` was removed). `FRAGMENT_BOOT` (`patch-newsletter-head.mjs`) is the first child of `<head>` and clears `#c=`/`#t=` before any other script, including the analytics beacon; `e2e/newsletter-analytics.spec.ts` simulates that beacon in Chromium and WebKit (AC-N1-47)
- `functions/` (Cloudflare Pages Functions: `api/v1/events.ts` and `_lib/` query parsing, RPC call, schema-driven shape, fresh cache, CORS; the admin Functions `api/admin/dispatch.ts` and `api/admin/dispatch-status.ts` with `_lib/admin.ts` (same-origin, bearer, capped body, `admin_whoami`) and `_lib/github.ts` (the one workflow_dispatch); tests are `*.test.ts` next to them, run by `npm test`)
- `supabase/migrations` (schema; never edited after merge), `supabase/tests` (pgTAP; Newsletter N1: `44_newsletter.test.sql`, N2: `45_newsletter_issues.test.sql`, N3: `46_newsletter_send.test.sql`, Newsletter admin tab: `59_newsletter_admin.test.sql`, fixtures `supabase/tests/fixtures/nl_events.sql` + `nl_expected.json` + `nl_line_ok.json` + the N3 render views `nl_view_weekly.json` / `nl_view_monthly.json` / `nl_issue_expected.json`), `supabase/functions` (Edge Functions and `_shared/` incl. newsletter `nlLog`, `nlToken`, `nlSend`, `nlEmail`; functions `ingest`, `weekly-email`, `newsletter-subscribe`, `newsletter-manage`, `newsletter-events`, `newsletter-send`; Deno tests beside each), `supabase/seed.sql` (fake local data only)
- `scripts` (repo checks and their tests; `scripts/brand/render.tsx` renders committed brand assets and `public/og/site.png` — run `npx tsx scripts/brand/render.tsx`, never at build), `ingest` (ingest code, `core/` classifier v6 (`classify`, `ageGrammar`, `negation`, `categoryMaps`, `reasonCodes`), `notices`, `ttusd` (the TTUSD school-calendar include grammar, SSOT; adapter family `html_finalsite` in `adapters/htmlFinalsite.ts`) and `tahoeDonner` (Tahoe Donner date/time grammar, venue directory and the members-only label rule; adapter family `html_tahoedonner` in `adapters/htmlTahoeDonner.ts`), `adapters/wprestCrystalBay.ts` (A14, family `wprest_crystalbay`: Crystal Bay Casino WP REST with strict free-text date/time grammar) and `adapters/curatedDates.ts` (A14, family `curated_dates`: emits only dates listed in the source config, no network), `tools/classify-report.ts`, synthetic `fixtures/`)
- The footer carries a second nav, "Lists and areas" (`.foot-index`), linking every list and area page. ESLint's `@next/next/no-html-link-for-pages` is off: the root `[list]` route made it flag every plain `<a href="/x/">`, and the site links with plain anchors on purpose.
- `public/robots.txt` is hand-written; the sitemaps are generated in `post:export` from `src/lib/seo/routes.ts` (indexable pages only, no lastmod). `/admin/`, `/newsletter/*` and `/feed/` are never in them.
- `.github/workflows/` (`ci.yml`, `ingest.yml`, `rebuild.yml`, signer workflows)

## Newsletter
`WORDING_VERSION` in `src/lib/newsletter/wording.ts` is the stored consent wording id (matches `nl_settings.wording_version`); any change to the newsletter copy on `/privacy/` must bump it. Email templates are generated: edit `supabase/functions/_shared/email/src/`, then run `node scripts/build-email.mjs`. Everything else: [`docs/agents/newsletter.md`](docs/agents/newsletter.md).

## Invariants (do not break)
- V1 Every table in `public`/`private` has RLS enabled and forced; anon/authenticated have no table privileges at all. Public reads go only through `list_events`, `list_sources_public`, `list_event_pages`, `list_regular_nights`, `api_events_v1` (W1; one jsonb envelope, every bound in SQL), and `public_nl_enroll_open` / `public_nl_next_sends` / `public_nl_latest_picks` (Newsletter N1; N2: `public_nl_next_sends` returns the next ordinary weekly and monthly send instants, both null when no issues are planned; owner 2026-12-10 UI-B2: anyone on the internet may read the latest locked weekly picks through `public_nl_latest_picks()`). The API roles carry explicit statement timeouts (anon `3s`, authenticated `8s`, set in `20261024000100_api_events_v1.sql`). Takedown #216: the taken-down slug list is staff-only (`private.list_gone_pages()`, no grants); the maintainer's takedown runner copies it into the Pages production variable `TV_GONE_PAGES` (`secret_text`) before each takedown deploy; the build reads it under `scripts/` only, logs counts (never slugs), and drops listed slugs that are live pages again.
- V2 Every write goes through an RPC. `svc_*` = `service_role` only (Edge Functions). `admin_*` = `private.is_admin()` (non-anonymous, `aal2`, `amr` has `password` and `totp`).
- V3 The service/secret key exists only in Supabase Edge Function env. The Actions ingest job holds only `INGEST_HMAC_KEY` + the Pages deploy-hook URL. Cloudflare Pages holds exactly one secret, `GITHUB_DISPATCH_TOKEN` (production environment only; a fine-grained token for this repo with Actions read/write), read only by `functions/api/admin/dispatch.ts` and checked for presence by `functions/api/admin/dispatch-status.ts`.
- V4 No source is fetched unless it is enabled with a `permitted`/`official_api_only` disposition whose `terms_recheck_at` is in the future, and the request kind is in `allowed_methods` (DB trigger + grant + batch + `politeFetch`). Robots/terms fetches are the only exception.
- V5 The source id of an ingest batch comes from a single-use grant, never from the caller.
- V6 No source description text and no source images are stored (one exception: `private.lights_mirror.description`, text from the owner's sister site Truckee Lights only, returned only in `api_events_v1` `scope=lights`). Summaries are ours (templates). Data is rendered as React text only; never `innerHTML`. The single raw-HTML exception is `src/lib/seo/JsonLd.tsx` (JSON-LD via `serializeJsonLd`; guarded by `scripts/check-no-html.mjs` and ESLint).
- V7 Event ids are immutable; merge/split never re-key (survivor = exported, else oldest).
- V8 `private.lights_exports` is written only by its trigger; its stored columns never change.
- V9 The Ed25519 signing key exists only in the `feed-signing` GitHub Environment (main only), used by a job that runs no `npm install`.
- V10 Fixtures are synthetic text (CI size check).
- V11 Logs carry counts and codes, never payloads, headers or keys.
- V12 Schema changes only through migrations; migrations never edited after merge.
- V13 Pages Functions are GET/HEAD/OPTIONS only, hold no secret, call only anon-granted read RPCs with the publishable key, log counts only, and never forward upstream bodies. This is the rule for the public API under `/api/v1/`; the admin Functions under `/api/admin/` follow V14.
- V14 Admin Pages Functions under `/api/admin/` accept only same-origin requests (POST: `Origin` equals the site origin, `Sec-Fetch-Site` same-origin when sent, a JSON body of at most 1 KiB; GET: a foreign `Origin` or a non-same-origin `Sec-Fetch-Site` is refused) carrying the caller's Supabase JWT, authorize through `admin_whoami()` (`private.is_admin()`) before reading any configuration, hold no Supabase secret, send no CORS headers, use `GITHUB_DISPATCH_TOKEN` only to dispatch `ingest.yml` on `main` with no inputs, log status and outcome codes only, and never return or log the token or an upstream body.

Conventions: every function sets `search_path = ''` and uses fully qualified names. `service_role` has no table access. Each migration ends with the exact EXECUTE allowlist, and `supabase/tests/01_acl.test.sql` asserts it.

## Sources: hard rules
Full rules per source are in [`docs/agents/sources.md`](docs/agents/sources.md). Read it before any source work. These always hold:
- Never fetch the TTUSD ICS export under `/fs/`, the Tahoe Donner RSS feed, `/calendar/action~*`, ai1ec exporter or WordPress API, any LibCal path other than the library's public month feed (and robots.txt), or Tixr. The scheduled runner never fetches `calendar.google.com`.
- Sources marked `manual_only` are read only by the maintainer's operator through `scripts/manual-read.sh`, never by the scheduled runner or another agent.
- A 401, 403, 429 or challenge page is a refusal: stop the read, never retry it and never try another identity. Manual and honest reads also record `site_block` and disable the source. No login, CAPTCHA or user-agent workaround.
- Store facts only. An item with an email or phone pattern in a retained string is dropped by the readers that check for it; do not remove those checks.
- `scripts/source-stop.sh` (takedown) is owner-run; agents never run it.

## CI
`.github/workflows/ci.yml`: job `web` (install, lint, typecheck, build, test, Deno tests, audit, the Next advisory check, repo checks), job `db` (start the local stack, reset, pgTAP) and job `visual` (Playwright visual checks on a fixture build, then Lighthouse and the HTML budget; uploads screenshots as an artifact). It uses no secrets and no `pull_request_target`; every action is pinned to a commit SHA.
`.github/workflows/ingest.yml`: runs the ingest every 3 hours (cron `10 */3 * * *`, A10 real-time publishing; trusted `auto` sources apply new/edit surges, `found_drop`/`found_zero` still hold every source).
`.github/workflows/advisory.yml`: every 6 hours at `15 */6 * * *` plus manual runs, read-only, no install; a failed scheduled run emails the account that last changed the cron line, a dispatched run emails whoever dispatched it; the Vibes operator upgrades Next the same day (#151).
`.github/workflows/rebuild.yml`: `workflow_dispatch` only (no schedule); the daily static build comes from the maintainer's operator agent through the Cloudflare Pages API. The workflow remains a manual-call fallback: one `curl` step to the Pages deploy hook, `permissions: {}`, no checkout, no `uses:`, no package manager; its only secret is `PAGES_DEPLOY_HOOK_URL`. `scripts/check-workflows.mjs` enforces this.

## Organizer intake staging
The catalog staging Worker in the maintainer's `truckeevibes-staging-host` checkout stays read-only. Organizer intake review uses `workers/organizer-staging/` and `scripts/organizer-staging/` on the feature branch: the same `staging.truckeevibes.com` host and Basic Auth, but the static export is built with `NEXT_PUBLIC_SUPABASE_URL` / `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` aimed at an isolated intake Supabase project (never the production catalog origin). The Worker CSP allows browser `connect-src` only to that intake origin plus Turnstile; `/admin/` and `/submit/` are served; prod-shaped `/rest/`, `/functions/`, and `/auth/` on the staging host stay 404. Catalog first paint is captured read-only from production (`fetch-catalog-snapshot.mjs`) or from `snapshot_fixture` in the private target file. Target: `~/Library/Application Support/TruckeeVibesStaging/organizer-target.json` (see `scripts/organizer-staging/organizer-target.example.json`). Tests: `npm run test:organizer-staging`.

## Workflow
- The maintainer's own operator agent, on the maintainer's machine under a private rulebook, may merge, push migrations, deploy and run scheduled operations, and reports every change; other agents and contributors never deploy, touch production or handle secrets. Changes go through pull requests to `main`. Merging and deploying are maintainer-only.
- Public repo: no secrets, no `.env` values, no hosted project identifiers, no personal email addresses. The only contact address in the repo is the public takedown address on the bot page.

## PR rule
One focused change per PR. Update this file when the stack, commands, data model or CI change.

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->
