# Event and calendar submissions

Read before touching `/submit/`, the Submissions tab, organizer photos or their Edge Functions. The invariants (V1 to V14) in [`AGENTS.md`](../../AGENTS.md) always apply. Update this file in the same commit as the code it describes.

## Flow
- Form: `src/components/submit/SubmitApp.tsx` with `src/lib/submissions/` (`validate.ts`, `payload.ts`, `schedule.ts`, `photo.ts`, `intakeFlow.ts`) and `src/lib/data/submissions.ts`. The browser checks in `validate.ts` mirror the database rules (`private.submission_line_ok`, `private.valid_event_url`, `svc_submission_create`): change both sides together, so nothing passes the form and is then refused without a reason.
- Photos: `photo.ts` draws every photo upright onto a canvas of at most 1600 px and sends that JPEG, so camera size, orientation and location data never leave the device. The server still checks bytes, type and pixels (`_shared/submissionImage.ts`) and re-encodes again when staff publish.
- A retry of the same content reuses `client_request_id`. Any change of a field or photo after a failed try starts a new request.
- Edge Functions: `organizer-submit`, `organizer-submit-finalize`, `submission-notify` (cron `tv-organizer-mail`), `submission-storage-clean` (cron `tv-organizer-storage`), `admin-submission-media`, `admin-submission-decide`. They read the secret names the live project already has: `TURNSTILE_SECRET_KEY`, `NL_IP_KEY`, `RESEND_API_KEY`, `NOTIFY_FROM`, `NOTIFY_CRON_SECRET`, `SITE_URL`. The overrides `TURNSTILE_SECRET`, `SUBMISSION_IP_KEY_HMAC`, `SUBMISSION_CRON_SECRET` and `SUBMISSION_NOTIFY_FROM` exist for staging and are not needed in production.
- Database: `20261216000100_organizer_submissions.sql`, `20261216000200_organizer_media_read.sql`, `20261216000300_organizer_worker_schedule.sql`. Tests: pgTAP 60, 61, 62; browser `e2e/submit.spec.ts`. `src/lib/data/fixtures/submission-detail.json` is a captured `admin_submission_detail` response (synthetic data); pgTAP 62 pins its keys.

## Weekly series
A series with an end date gets all its dates at approval. An ongoing series is extended hourly to 90 days ahead by `private.submission_extend_series()`, and only with days after `series_extended_through`, so a date that was hidden, moved or merged never comes back. It adds nothing once the series is stopped, once a takedown hid any of its dates (undoing that takedown resumes it), or while no published date is left from today on. "Stop series and remove upcoming dates" hides every date from today on and journals `rule:submission_stop`; past dates stay and do not keep the photos public.

## What is kept
- Contact details (email, organizer name) stay with the entry with no end date (owner, 2026-12-28). They are staff-only and are erased on request (below).
- The network fingerprint exists only in `private.submission_abuse`, and the hourly sweep deletes it once its hour and its Pacific day no longer count toward a limit.
- Private photo copies: deleted after decline or approval; with social permission, 30 days after the event (weekly: 30 days after the end date, or 120 days after the first day when ongoing). Unfinished uploads are closed after 2 h 35 min and then deleted.
- `/privacy/` states exactly this. Changing it bumps `SUBMISSION_TERMS_VERSION` in `src/lib/submissions/wording.ts`, `_shared/submissionRpc.ts` and `private.submission_settings.submission_terms_version` (`wording.test.ts` compares all three). They must go live together: an entry sent with another id is refused as `terms_stale`. The newsletter's `WORDING_VERSION` is separate.

## Deleting one person's contact details
`private.submission_erase_contact(email, apply)` has no grants; the maintainer's operator runs it as `postgres`. It erases the contact email, organizer name, description or notes, staff note and photo file names of every entry with that address (any letter case), deletes unsent staff mail, queues every private upload for deletion, and closes undecided entries. Published events, their dates and their published photos stay. It cannot be undone.
1. Check that the request came from the address itself.
2. Count first (changes nothing): `supabase db query --linked "select private.submission_erase_contact('person@example.test');"`
3. Apply: `supabase db query --linked "select private.submission_erase_contact('person@example.test', true);"`
4. Within 10 minutes the private files are gone (an upload still in progress: within 3 hours). Check: `select count(*) from private.submission_storage_jobs where reason = 'person_request' and status <> 'done';` answers 0.
5. Delete the notification emails for that person from the `events@` inbox by hand; the function cannot reach a mailbox.
6. A newsletter subscription is separate: use the Newsletter tab.

## Off switch
`update private.submission_settings set global_cap_10m = 0;` refuses new entries at once ("Too many submissions right now"); `= 30` turns them back on. Staff review keeps working.

## Staging
The catalog staging Worker in the maintainer's `truckeevibes-staging-host` checkout stays read-only. Organizer review uses `workers/organizer-staging/` and `scripts/organizer-staging/`: the same `staging.truckeevibes.com` host and Basic Auth, with the static export built against an isolated intake Supabase project (never the production catalog origin). The Worker CSP allows browser `connect-src` only to that intake origin plus Turnstile; `/admin/` and `/submit/` are served; `/rest/`, `/functions/` and `/auth/` on the staging host stay 404. Catalog first paint is captured read-only from production (`fetch-catalog-snapshot.mjs`) or comes from `snapshot_fixture` in the private target file, `~/Library/Application Support/TruckeeVibesStaging/organizer-target.json` (example: `scripts/organizer-staging/organizer-target.example.json`). Tests: `npm run test:organizer-staging`.
