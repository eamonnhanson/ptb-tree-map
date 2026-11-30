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

Publication is an independent, unchecked choice covering reflection, attachment, name and email.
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
