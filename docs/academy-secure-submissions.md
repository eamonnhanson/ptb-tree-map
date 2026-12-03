# Secure Academy lesson submissions — phase 4 candidate

Based on backend main `0c990a0` and uploader main `4746b68` (merged content PRs #72/#49).
This candidate is not deployed. No production schema, grants, records, credentials, settings,
email or AI calls were inspected or changed. Owner reports lessons working; that is not acceptance
of these new writes or private downloads.

## Data and authorization

The existing `photo_uploads_review` row is the only review/completion/points authority.
Migration 030 adds submission UUID, issuer/subject, request hash and a private file reference.
Its unique indexes make exact retries reuse one review and prohibit reusing one attachment in
multiple reviews with different publication consent. No progress ledger or content registry is added.
Existing lesson keys, legacy rows and aggregate profile response fields stay unchanged. A new
signed `lesson-progress` operation reports the eight required-key intersection and actual history;
legacy CO2 aliases, onboarding, Welcome and Composting never inflate that intersection.

Cloudflare derives subject from the verified D1 session, checks same-origin writes, resolves file
ownership and signs a narrow payload to Render. Render resolves its canonical account link and
validates active/completed Online Agroforestry enrolment and an existing required lesson key.
Browser identity, course, points and gallery-status fields are ignored. Replay with changed content
is rejected. The submission row is inserted pending, private and with zero points. No AI or approval
notification is called on this new path. Legacy submission endpoints cannot read or modify secure
rows; legacy workflows retain their previous rules.

Files: one optional JPG/PNG/PDF/TXT, maximum 2 MiB, extension/magic-byte checks (UTF-8 for text).
All downloads use attachment disposition, sandbox, nosniff and no-store headers. This validates
format, not malware freedom. Files stay in existing private R2 under `academy/<account>/<uuid>`;
D1 `student_files` holds only ownership/name/size/time, not a second submission record. No D1
migration is needed. The prefix is excluded from private-workspace file menus and cannot pass
that workspace's UUID attachment validator or generic file-download route.

Private file access is either an owning verified account through the signed bridge, or an
existing authenticated reviewer. The existing Basic-auth Netlify console downloads through its
server-side admin proxy, Render's existing `ADMIN_GALLERY_KEY` check, and a short-lived HMAC POST
to Cloudflare's exact `/api/student/academy-file-service` path. No admin key, file bearer URL or
R2 key is placed in the reviewer link. No new secret/binding is needed. The reverse bridge uses
the existing portal issuer/secret and 60-second signature window; reads can be replayed in that
window. The known exposed-signing-key risk remains unresolved.

## Review and publication

The same protected moderation queue shows reflection text and a private evidence download.
Approve/reject/hide acts on the canonical row under a transaction/row lock and uses the existing
`approved_upload_<review_id>` event key and `photo_uploads_review` source identity.
**For new secure lessons only**, approval awards one point regardless of visibility. This is the
explicit private-assessment behavior requested for phase 4; legacy approvals remain public-only.
Retries update the existing event; rejection removes it. Hide or consent withdrawal retains earned
points. No historical point/event rows are rewritten or backfilled.

Publication is an independent, unchecked choice covering reflection, attachment and name. The privacy-hardening candidate excludes account email.
Reviewers cannot publish without recorded consent; consent alone also cannot publish. Changing
consent makes the row private until a reviewer approves public display. Public gallery queries
require both consent and approval for secure rows, and generate only a gated Cloudflare download
URL. Every public attachment request rechecks consent/status with Render. Withdrawal immediately
blocks subsequent downloads/gallery reads; already downloaded/cached copies cannot be recalled.
There is no public R2 copy. Account/profile consent and workspace/AI publication controls are unchanged.

## Partial failures and retention

A successful R2 write followed by a failed D1 metadata insert attempts R2 cleanup. Cleanup failure
leaves a private orphan, never a public copy. Uploaded-but-unsubmitted evidence is retained privately
under the existing per-account 100-file quota, including abandoned uploads or response loss before a
file receipt. Do not delete it automatically on an uncertain submission response: Render may have
committed the review. The UI retains the same request UUID and attachment for retry in the open tab,
locks uncertain content, shows a receipt/history and permits corrections after definite validation
errors. Reload loses unsaved text; the user must inspect history before resubmitting different work.
No cross-system cleanup scheduler or speculative retention service is introduced. Orphan/old-file
cleanup requires separately authorized reconciliation against canonical references; no deletion ran.

## Operator rollout (separate approval required)

1. Inspect actual production constraints/defaults and RLS on `photo_uploads_review` and
   `academy_point_events` using schema-only access. Repository fixtures are not a live schema dump.
   Verify nullable legacy URL columns for reflection-only/private records; supported pending/approval
   statuses, `academy_secure` context, sequence defaults and the existing point-event columns.
   Stop for any incompatible constraint; do not silently loosen it or fabricate a public URL.
2. Apply only `docs/sql/030_academy_secure_submissions.sql`, with the migration owner, after backup
   and ordinary change review. It adds five nullable columns and two unique indexes, no data rewrite.
   Index creation takes a table lock: schedule accordingly. Do not repeat 027/028/029 or other migrations.
3. Verify the actual Render runtime role (historically `web_ro`) can SELECT/INSERT the five new
   columns, use the existing review sequence, and SELECT/INSERT/UPDATE the existing review columns.
   Review requires row-lock capability and SELECT/INSERT/UPDATE/DELETE on the existing point-event
   path, as used by the legacy implementation. If existing table-level grants cover these, add nothing.
   For missing *new-column* access only, the candidate statement is:

   ```sql
   GRANT SELECT (portal_submission_id, portal_issuer, portal_subject, portal_body_hash, private_file_key),
         INSERT (portal_submission_id, portal_issuer, portal_subject, portal_body_hash, private_file_key)
   ON public.photo_uploads_review TO web_ro;
   ```

   Confirm the actual role first. This document is not authorization to run grants or bypass RLS.
4. Deploy the reviewed backend to Render **and** the existing Netlify admin console/proxy, then
   deploy the uploader. Keep current flags, secrets, preview restrictions and private bucket bindings.
   No new production setting is required. Private reviewer downloads need both deployed sides.
5. With separately approved test identities, accept one private submission/retry, reviewer file and
   approval, owner progress, cross-account denial, public opt-in/review and withdrawal. No hosted
   acceptance was run here. Verify real role grants, concurrency, Netlify download size limit and
   provider/private bucket behavior. Do not use live AI/email or repeat passing baseline tests.

Rollback: remove/disable the new lesson form first, but **retain backend privacy filters, private
file gateways and legacy-route guards once secure rows exist**. A full rollback to the old backend
could expose secure metadata via its unguarded legacy read and must not be used. Keep migration
columns/indexes, R2 evidence and review/point records; do not drop/delete/backfill data. If a reader
must be removed, fail private file access closed. Rollback/deployment remain operator actions.

## Local evidence and limits

Synthetic PGlite tests execute migration 030 twice and exercise the signed router, enrolment/key
validation, private default, ownership denial, exact/conflicting retry, one-file binding, reviewer
approval/rejection/hide, point-event identity, consent/withdrawal and required intersection.
SQLite/R2 doubles verify session/CSRF checks, file ownership/type/size/cleanup, workspace isolation,
public-file withdrawal and reverse-HMAC denial. Existing reviewer UI/proxy tests cover authenticated
links and escaped reflection/consent behavior. Offline Chromium extends the existing portal script;
no external network is allowed. Exact commands/results are recorded in uploader CURRENT_TASK.md.
These checks do not prove hosted PostgreSQL constraints/grants, truly concurrent multi-connection
requests, backup recovery, storage retention or production isolation. Legacy auth and signing-key
risks remain open outside the narrowed secure endpoints. No security completion claim is made.

Validation on 30 November 2026: backend focused suite 69/69 passed; full `npm test` passed
316 tests with five optional remote PostgreSQL integration tests skipped (their connection URL
environment variables were explicitly unset to prevent remote writes). Uploader focused suite
75/75 passed. Offline secure-submission Chromium flow passed at 320/390/768/1024/1440px,
including response-loss retry with one uploaded file/receipt, private defaults and withdrawal.

## Approval 550 investigation — 3 December 2026

Owner reported that submission/reflection/private-file upload and reviewer download worked,
while private approval of 550 left it pending with zero points. No approval was retried and
no student record or secret was retrieved. No production record, setting or grant was changed.

Confirmed code defect in the original implementation: `$2` was used both as the assignment to
`review_status` and in `CASE WHEN $2='approved'`. A synthetic PostgreSQL/PGlite table with
`review_status varchar` reproduces SQLSTATE `42P08` (text versus character varying). The old
all-text fixture missed this. The transaction abort explains pending status/zero points for
this failure mode; it is not proof of submission 550's live column definitions or exact error.

While this investigation was paused, PR #75 merged the separate `$8::boolean` condition and
varchar regression fixture. Read-only Render inspection on 3 December confirms commit
`664b0601ca060052f4e07bab59feb981c1c7b515` live in deploy `dep-dc7klvqjnfac73c2ek8g`
(finished 1 December, 22:32:58 UTC). The focused diagnostics PR starts from that commit and
preserves the already-deployed SQL fix; it does not duplicate or change the points rules.

Render workspace Trees was explicitly confirmed for read-only inspection. Searches for the
approval route and matching application errors returned no logs in the queried window starting
1 December. The prior catch returned a generic 503 without logging the underlying error.
No Render-hosted PostgreSQL instances were listed; available connector access cannot inspect
the external application database. Live column types, constraints, defaults, triggers, RLS,
runtime role/grants, and whether approval now succeeds remain unverified. No credentials were
retrieved to work around that access limit.

The new fixed-schema `academy_secure_review_failed` warning records only action, transaction
stage, five-character SQLSTATE (or `unknown`) and rollback-command outcome. It covers connection,
row lock, review update, point update/insert/delete and commit failures. It omits record IDs,
identity, text, file keys, messages, details, SQL/parameters and stacks. Client responses remain
generic. A successful rollback command after a connection/commit error is not proof that an
uncertain commit did not happen; retain the existing refresh-before-retry practice.

Use `docs/sql/academy_secure_review_inspect.sql` on the **actual application-role connection**
for the remaining schema/grant check. It uses `BEGIN READ ONLY`, a local statement timeout,
metadata/privilege queries and `ROLLBACK`; no submission contents or modifying SQL are included.
It checks all review SELECT columns (the lock uses SELECT *), the exact UPDATE columns, point
SELECT/INSERT/UPDATE/DELETE privileges, point sequence access, defaults, constraints and RLS.
Confirm the reported search path matches the public-schema application tables before relying
on it. Running as database owner would not prove the application's grants.

Diagnostic interpretation:
- `42P08`/`42P18`/`42804`: parameter/type compatibility; inspect the deployed SHA and schema.
- `42501` at lock/update/insert/delete: inspect the corresponding table/column grants, sequence
  access and RLS. Submission INSERT success does not prove review UPDATE or point-event access.
- `42703`/`42P01`: missing column/relation or wrong search path.
- `23502`/`23503`/`23505`/`23514`: inspect defaults, required columns and constraints; do not
  disable them or rewrite existing points as a workaround.

Local validation: seven focused tests pass, including the deployed varchar regression, immutable
retry/event identity, privacy/withdrawal, injected point-insert denial with actual rollback,
connection/rollback failures, diagnostic redaction and logger failure. The read-only inspection
SQL also executes against the disposable fixture. No remote inspection SQL, migration, grant,
production retry, merge or deployment was executed. Signing-key and legacy authorization risks
remain unchanged. A future approved production check is separate from this code investigation.

## Privacy hardening candidate — 3 December 2026

Backend base: `cf2f08271bbc235f65d2e9fd023a60dbc5bdcf53` (#76 merged).
Companion uploader base: `38347adfa6561cbf191a812ba9b3f0f31becfb26` (#50 merged).
No deployment was inspected for this task. The owner's 1 December screenshots attest that
550 was privately approved after #75, awarded one point and counted as 1/8; we did not fetch,
retry or change it. This supersedes the earlier unverified outcome note, not the hosted gates.

| Actual route inspected | Contract / change |
| --- | --- |
| GET `/api/photo-review-gallery` (all variants) | Explicit response allowlist for legacy and secure rows; no email, original filename, staff/account credentials, reviewer metadata or future columns. Keep public student ID for navigation and consented display name. Email search removed; no-store and generic failures. Secure URLs still use the consent-gated download. Academy legacy rows now require `consent_given=true`; missing consent fails closed. |
| GET `/api/student-gallery`, `/api/student-profile/:id` | Portal identities excluded as before. Legacy gallery/profile uploads now require recorded consent; profile requires an eligible public legacy row. Contact fields, private feedback and point-event metadata removed; numerical points unchanged. No-store. |
| POST `/api/academy-portal/public-profiles`, `public-profile`, `public-photo`, `public-lesson-file` | HMAC required even for the server-to-server public operations. Profile list/detail/photo use independent `public_profile` consent. File lookup rechecks lesson consent plus both approvals on every read. Public browser projection of keys remains the uploader's responsibility. |
| POST signed `lesson-*` | Verified session subject resolves canonical account on Render. Enrolment required for upload/submit; history, withdrawal and existing file access remain available to owners even after enrolment ends. Caller-supplied course/identity cannot select another student. Withdrawal retains point events and private access; re-opt-in requires review. |
| GET `/api/academy-student?token=...` | Retained operational email under existing personal token; now no-store. Never a public gallery contract. |
| GET `/api/academy-student-search` | Now existing `requireAdmin` protected, before queries. Old uploader `app.js` populated email and compared the typed address to the same anonymous response: this was not authentication. Companion uploader retires the anonymous proxy and directs students to sign-in/personal links. Token lookup/registration and authorized reviewer contact records are preserved. |
| Legacy `/api/academy-upload-review`, `/api/academy-submit-upload` | Continue excluding secure rows. Legacy receipt logging in `savePhotoReview` no longer prints bodies, SQL parameters, AI content or raw errors. Legacy write authorization itself remains a separate risk. |
| `/api/academy-tutor-questions/public` | Existing explicit answered-question projection has no email/credentials; historical public-question semantics unchanged. New private workspace questions use D1, not this route. |
| Active `apps/ops-console` reviewer function and `/api/academy-secure-file/:id` | Existing Basic authentication, server-only admin header, same-origin JSON mutations and reverse HMAC preserved; no app changes or Netlify deployment needed. Root console is not the active build. |

Uploader public lesson/workspace downloads now use neutral filenames. Private owner/reviewer
names remain available. Public workspace responses omit internal account UUID and attachment
names; legacy public profile IDs remain usable. A workspace with no public submissions no longer
reveals the account name. Public/staff file attachment lookups additionally bind submission owner
to file owner. Workspace and profile consent remain independent of lesson consent. New wording
excludes account email and warns students to remove personal details from text/files; no scanning
or automatic redaction. Arbitrary volunteered content and embedded file metadata can still contain
personal information. No stored consent is changed or expanded.

Local evidence: 38 backend tests initially passed across academySubmissions, academyPortal,
manageStaffUploads, staffPhotoReceiptPersistence, academyCourses and tutorQuestions; after added
cases, academySubmissions passes 10 tests. Ops academy-review plus academyStudentTokenFallback
passes 7 (48 distinct backend tests total). Synthetic PGlite queries verify legacy null/false
consent exclusion, secure publication/withdrawal, preserved point event and owner access;
fixtures cover swapped identity/review/file IDs, unlinked identities and enrollment denial.
Uploader evidence is in its CURRENT_TASK.md. No broad unrelated suite or remote database test.

Deployment dependency (operator approval required): backend first, then uploader. Backend removes
public email and gates search even with the currently deployed uploader; old anonymous name search
will fail safely during the interval, but personal-token and portal flows remain available.
Uploader adds neutral public filenames, closes its search proxy and updates consent wording.
No migration, grant, flag, secret, website or Ops build change. Keep these privacy readers and
legacy guards on rollback; do not restore raw gallery responses or anonymous contact search.
Neither PR alone establishes hosted acceptance.

Remaining risk: owner-declined signing-key rotation; local isolation is not secure against a
compromised HMAC key. Legacy receipt/upload identity and query-string admin keys remain weaker
boundaries. Historical legacy public R2 URLs/canonical portrait URLs may contain identifying names
and remain directly accessible after an API withdrawal; this patch does not migrate/delete those
objects or recall downloads/caches. Signed private lesson attachments have no public R2 copy.
No live schema, grants, production data, provider caching or concurrent hosted behavior was tested.
Smallest separate authorized acceptance: two approved synthetic accounts; one private lesson with
file, cross-account denial, authorized private review, opt-in/review then withdrawal, saved public
URL denial and unchanged point/owner/reviewer access; verify profile/workspace withdrawal separately.
Do not use submission 550 or invoke email/AI. Record serving SHAs and no-store behavior then.
