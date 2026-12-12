# Academy portal coordinated release candidate

Current implementation task and evidence: [private progress explanations](codex/CURRENT_TASK.md).
The earlier release/configuration observations below are retained as history.

## Private progress explanations: 12 December 2026

This candidate adds owner-only explanations to the existing signed `profile` operation.
It requires no schema migration, permission change, point recalculation or new endpoint.
It starts from backend `6ee4cdc608702d2637ca6f00b7c38808af45049d`; it has not been merged or
deployed. The companion uploader should release after this additive backend change.

The response adds `progress_version: 2`. Existing `progress` entries retain `course_key`,
`approved_lessons` and `points`, with these additional fields:

| Field | Meaning |
| --- | --- |
| `required_count` | Canonical required lesson count, or `null` for an unknown historical course. |
| `approved_required` | Distinct approved required lessons, or `null` without a known curriculum. |
| `lessons` | Canonical required keys in order, each with `lesson_key`, `name` and `status` (`approved`, `pending`, `rejected`, `not_submitted`). |
| `point_entries` | Each approved review contribution with `submission_id`, `lesson_key`, `lesson_name`, `points`, `awarded_at`, `required`. Dates remain `null` if no approval/review date was recorded. |

All enrolled courses appear, including zero progress, plus historical courses found in the
owner's review records. `approved_lessons` preserves the old distinct non-null approved-key
count; it can include onboarding or older non-required keys. Required completion counts only
keys in the existing course registry. Each approved review is a separate point contribution,
so several submissions for one lesson can produce multiple points while completing one lesson.
Zero and historical point values remain visible, without inventing why an old award was zero.

Totals and detail come from the same `photo_uploads_review` snapshot, resolved using the
signed account's canonical identity. The caller cannot select a different student by supplying
an ID or course. The detail projection contains no reflection, attachment, email, storage key,
account subject or reviewer metadata. Existing public operations receive none of these fields.
The separate `academy_point_events` ledger and its writers are not altered or re-summed here.
Publication withdrawal remains independent of secure lesson approval and earned points.

Local validation passes 19 focused tests across progress, portal and secure submissions, using
synthetic PostgreSQL and localhost HTTP only. Hosted schema/grants and production acceptance
were not rechecked. Existing wider privacy acceptance and historical sales-points questions
remain documented in CURRENT_TASK; no sales-based scoring rule is introduced.

## Historical coordinated release notes

Draft PR #38, feature/academy-portal; companion backend feature/academy-portal-backend.
Backend PR #69 is deployed under prior authorization. PR #38 merge/deployment and all activation remain unauthorized.
This candidate extends the existing infrastructure; it does not introduce a second student registry.

## Live backend acceptance — 28 November 2026

Render connector independently confirms deployment `dep-dc5do5m0tbcc73e49nlg` is live at
`a3ef1e34070778dd5f11989615c92e0763a4ded4` (PR #69). Startup instance
`srv-d34t8modl3ps7386mjs0-kcgml` logged `[DB] ready at 2026-11-28T13:51:11.467Z`
and the service became live at 13:51:15 UTC. The service tracks backend main with automatic
commit deployments. Do not merge documentation PR #70 without separate deployment approval.

Management verified the running dependencies: Express 4.22.2, body-parser 1.20.9,
proxy-addr 2.0.8 and qs 6.16.2; /health and /api/academy-courses both returned HTTP 200.
These two routes are static health/catalog responses, not independent database probes.
The separate database-ready log closes the outstanding post-deploy database connectivity gate.
Render Shell confirms ACADEMY_PORTAL_ENABLED=false. Management's Cloudflare Production
confirmation of STUDENT_EMAIL_ENABLED=false remains the email configuration evidence.
Secret values were not read. No migrations or permissions were changed during acceptance.

The pre-merge application-pool check confirmed web_ro, both read-only settings off and both
portal SELECT permissions true. Applied grants, sequence/row-lock checks and RLS results are
already recorded as passed; do not repeat migrations or grants. Counts remain the previously
verified 778 students and 660 enrolments, not a new production count query.

The startup logs confirm the existing pg concurrent-query deprecation and SSL-mode warning.
Startup nevertheless reached database readiness. The async connect listener/import-time query
can overlap; pool.end() in a diagnostic shell can terminate unfinished listener work. That
explains the reported ordering but does not establish an exact shutdown error without its stack.
Do not suppress warnings or change TLS in this release. Effective TLS verification needs a
separate options/CA review; the source rejectUnauthorized flag alone is inconclusive because
connection-string SSL options override it. No connection URLs or credentials are recorded here.

PR #38 was rechecked against uploader main `87edd041942fe83838ed78ea7b79f3fae0304833`:
main is an ancestor, GitHub reports no conflicts, and GitGuardian passes on reviewed head
`a2701f0df190f8013834ee86ff61e4003441731f`. No aggregate commit-status checks are registered
(the API reports pending with zero statuses); this is not a failed test or a green CI suite.
Local uploader regression tests pass 154/154. All five browser scripts pass, including
360/390/1280px portal checks and ten mobile upload scenarios; native Android camera use
still needs device verification. Render returned no error-level logs in the inspected
13:51:10–13:57:31 UTC post-startup window (not a guarantee of future error-free operation). No application changes are needed for this
acceptance update. PR #38 stays draft and unmerged pending explicit approval.

### Remaining deployment and activation gates

- Before approved PR #38 merge, recheck its exact head/main and checks, and retain both flags
  false. Record the current Pages deployment/rollback ID and source SHA before merge.
- Confirm Pages deploys the actual merge commit. Check course browsing, authorised legacy
  links, uploader/gallery/tutor entrypoints, disabled registration and email messaging, existing
  student login/private workspace and separate staff access. Local fixtures do not replace
  these live authorised acceptance checks.
- Portal activation is separate: controlled verified-account linkage, actual selected-course
  enrolments, photo/consent propagation and withdrawal require explicit activation approval.
- Email remains blocked pending the separately reviewed inbound-webhook authentication fix
  and explicit activation approval. Live application AI and staff/profile-linking acceptance
  remain public-launch gates. Do not send email or announce a launch.
- Backend rollback source: `21159eac5aed95a7db070049705a2ecc4587c283`, prior deployment
  `dep-dc5cs16c6qcc738jur30`. Keep additive schema/data and flags false; do not reverse the
  corrected enrolment function or restore a backup over newer records. Aiven backup restore
  recoverability remains an accepted, unverified limitation.

## Production state confirmed by management — 28 November 2026

PostgreSQL 027, 028, 029 and Cloudflare D1 003 were manually executed and verified.
Do not rerun them as part of this deployment. PostgreSQL is 16.16. Pre/post counts match:
778 students; 328 online_tree_planting; 322 arboriculture_1; 10 donor_investor_funding;
660 enrolments total; reported SUM(total_points)=0. These are owner-reported production
results, not a fresh remote database inspection by this task.

Render and Pages Production have ACADEMY_PORTAL_ENABLED=false,
ACADEMY_PORTAL_ISSUER=https://ketso-uploader.pages.dev and an independently generated shared
ACADEMY_PORTAL_SECRET. STUDENT_EMAIL_ENABLED remains false. Values were not read or exposed.
Before PR #69, Render redeployed 21159eac successfully; the latest live result is recorded above.
The runtime role is web_ro; its name alone does not establish effective privileges.

Management relies on Aiven backups. Recoverability has not been independently verified.
No additional manual backup is requested; this accepted limitation remains recorded.
Keep data/schema and corrected enrolment function during rollback; do not restore a whole
backup over newer activity or reintroduce the donor-excluding function.

## Conditional backend deployment authorization — 28 November 2026

Management reports all missing INSERT/UPDATE grants, enrolment row-lock permission and both
sequence USAGE grants applied. Final enrollment_lock_allowed, student_sequence_allowed,
enrollment_sequence_allowed, registration_allowed and enrollment_allowed were all true.
RLS is disabled on the five relevant tables. These are management-confirmed production results.

PR #69 alone is authorized for merge/deployment after the remaining checks pass. PR #38 is
not authorized for merge. Portal and email must remain false. Pre-merge backend main was
21159eac; candidate application changes at 2a8adc3 have zero production npm advisories and
resolved versions Express 4.22.2, body-parser 1.20.9, proxy-addr 2.0.8 and qs 6.16.2.

The actual Render Shell check through the application's existing pool passed, as supplied by
management: runtime_role=web_ro, transaction_read_only=off,
default_transaction_read_only=off, portal_accounts_select=true, portal_requests_select=true.
This completes the previously outstanding session/read-access gate. Together with the recorded
five locking/sequence/function checks and applied column grants, pre-deployment access checks
pass. PR #69 alone is approved for merge/deployment; PR #38 remains excluded.

Pre-merge main is 21159eac5aed95a7db070049705a2ecc4587c283 (application rollback source).
GitHub test and GitGuardian checks pass, with no failed checks. Dependency patches retain
Express 4.22.2 with body-parser 1.20.9, proxy-addr 2.0.8 and qs 6.16.2. Direct Render HTTP checks
from this workspace are blocked by its outbound CONNECT proxy (403, no origin response).
A GitHub merge or preview success must not be called a verified Render production deployment.

## Connection-hook, deprecation and TLS warning investigation

The diagnostic query succeeded before shutdown. api/db.js registers an async pool 'connect'
listener, runs SET search_path then a metadata SELECT, and also launches an import-time readiness
query. EventEmitter does not await the listener. The caller's query can finish while another
connection's listener or the metadata query is still pending; immediate pool.end() can therefore
terminate hook work and produce connection-hook warnings. This is consistent with the reported
ordering; exact warning text/stack was not supplied, so no unsupported exact error-code claim
is made. server.js/api do not call pool.end() in the service lifecycle inspected here.

The installed pg driver deprecates queuing client.query while a query is already active; the
async hook can overlap the first borrowed-client query and trigger that warning. This is a
client-driver deprecation, not evidence that PostgreSQL 16.16 is unsupported. A separate reviewed
fix should await connection initialization and remove background diagnostic-query races, not
hide errors, add arbitrary sleeps or change TLS during this deployment.

The connection-string parser warns that sslmode prefer/require/verify-ca currently alias
verify-full but will change semantics in pg-connection-string 3 / pg 9. api/db.js also supplies
rejectUnauthorized:false in production; URL-derived ssl options override the explicit options
in the installed pg parser. Consequently that source flag alone does NOT prove the effective
live TLS verification mode. The live URL/options and Aiven CA were not read. TLS hardening and
explicit verified settings require a separate review; no credentials, SSL options or driver
major versions were changed here. Do not enable weaker compatibility semantics just to suppress
a warning.

## Ownership and registration

PostgreSQL academy_students.id is the canonical Academy identity; its existing enrolments,
points, progress and historical uploads remain authoritative. D1 IDs identify authentication
and private workspaces only. academy_portal_accounts binds one verified issuer/subject to
one canonical student, with unique student and verified-email constraints. The D1
legacy_student_id must agree. No public name search or unverified email establishes identity.

Central registration saves a private D1 intent and cropped photograph in private R2. Email
verification still uses the existing expiring single-use flow. After signing in, the student
reviews pending courses/photo and explicitly confirms enrolment and public consent again.
Pre-verification consent cannot publish anything. Existing Academy records require both
verified mailbox ownership and a matching personal upload/enrolment token. Ambiguous
historical email matches fail for staff resolution. No synthetic Zoho IDs are created.
Existing account-only users can save private registration choices in My Academy profile.

PostgreSQL serializes by normalized email and issuer/subject; an idempotency key and payload
hash protect retry. The existing enroll_academy_student function is reused. The target cohort comes from the canonical academy_students.cohort field. A matching
(student, course, COALESCE(cohort, '')) enrolment is returned unchanged, including withdrawn/
completed status and existing token. Other genuine cohorts remain separate enrolments. No
cohort is trimmed, relabelled or backfilled. Responses and private course links include cohort.
The CRM bridge keeps the existing process_academy_student_from_crm signature and links a
later Zoho contact to a portal-created record instead of inserting another identity.
It preserves a linked student's centrally managed full name. Existing tokens remain valid.

The repository confirms arboriculture_1 is Arboriculture I, with ten arb1 modules. No key
is renamed. Management must confirm that the new display label “Distance Certificate
Course Agroforestry” accurately describes that existing course before release.
No additional prerequisite is invented; confirm any operational prerequisites before enablement.

## Profile, privacy and compatibility

Authenticated profile updates use revision checks. Name lives in academy_students; photo
key and explicit public-profile consent live in its portal linkage. Photographs use immutable
private R2 keys and no-store authenticated/public-consent gateways. Course pages share the
same canonical name/photo projection. Withdrawal makes subsequent public photo requests
return 404 and removes the course projection; previously downloaded copies cannot be recalled.
Individual writing/question publication permissions remain separate and unchanged.

Portal identities are excluded from the legacy public student search, gallery representative
list and legacy profile endpoint, which otherwise expose contact details or old photographs.
Historical non-portal students retain those routes. Existing individually published uploads
retain their separate permissions. The new public projection contains only ID and name plus
the consent-checked image gateway, never contact details or enrolment tokens.

My Academy profile provides private enrolment tokens as existing authorised onboarding links,
plus available approved-lesson/points aggregates. It does not replace the existing course
modules or invent achievements. Staff authentication remains separate. Existing uploader,
tutor, metadata, course and points handlers are retained. Root token/programme links still
redirect to /uploader/ with query and fragment compatibility. Exactly five destinations use
shared/portal-registry.js; root is home, not a sixth tab. Additional enrolment uses the existing
Zoho “Enrol in another course” link unchanged. AI and staff corrections are unchanged.

## Exact migrations and configuration

Source-controlled scripts (now executed and verified in production by management; retained for reference):
- ptb-tree-map/docs/sql/027_academy_portal.sql: linkage, idempotency ledger, transactional registration.
- ptb-tree-map/docs/sql/028_academy_portal_crm_bridge.sql: compatible CRM function update.
- ptb-tree-map/docs/sql/029_academy_enrollment_concurrency.sql: function-only three-course correction; concurrent, cohort-aware idempotence.
- ketso-uploader/docs/sql/003_student_registration_intents.sql: retryable private D1 intent.

Existing course schema from 007/022 must be installed. The owner confirmed the live function
excludes donor_investor_funding even though 10 donor enrolments exist. Do not assume migration
023 matches production or rerun historical backfills: use corrective migration 029. Existing D1 migrations 001 and 002 remain unchanged.

The original schema gate covered nullable zoho_contact_id,
student ID types/defaults and other mandatory academy_students columns. The repository has no
complete CREATE TABLE snapshot for this legacy table. Synthetic tests use documented columns;
they cannot prove the live schema accepts portal-created records. Do not fabricate a Zoho ID
or silently remove a production constraint to bypass this check.

Read-only schema inspection:
```sql
SELECT column_name,data_type,is_nullable,column_default
FROM information_schema.columns
WHERE table_schema='public' AND table_name='academy_students'
ORDER BY ordinal_position;
SELECT pg_get_functiondef('public.enroll_academy_student(bigint,text,text,text,text)'::regprocedure);
```

Render and Pages production, server-side only:
- ACADEMY_PORTAL_ENABLED=false initially; true only after coordinated acceptance approval.
- ACADEMY_PORTAL_ISSUER=https://ketso-uploader.pages.dev (must match exactly).
- ACADEMY_PORTAL_SECRET: a new independent random shared secret, at least 32 characters.
  Never reuse email, staff, Zoho or staging credentials. Do not expose it to browser bundles.

Retain STUDENT_DB=ketso-student-production, STUDENT_PRIVATE_FILES=ketso-student-private-production,
KETSO_BUCKET and existing AI binding/knowledge. STUDENT_EMAIL_ENABLED=false throughout this task.
The service URL is fixed to the existing Render backend; redirects are never followed.
Preview/staging portal integration fails closed and cannot call production registration APIs.
Do not copy the production service secret into shared Preview configuration.

HMAC-SHA256 signs timestamp, method, exact route and exact JSON body; backend accepts a 60-second
clock window with constant-time signature comparison. Register writes are idempotent; profile
updates require a matching revision. A captured request cannot replay a second profile change.
TLS is required. No personal data, raw errors, tokens or signatures are logged. No live secrets
were generated or configured. The separate unsigned Zapier email-hook risk remains unresolved;
email must stay disabled until its authenticated first-step guard is separately approved.

## Remaining coordinated deployment sequence — explicit approval required

1. Completed: PostgreSQL 027/028/029, D1 003, narrow grants, row-lock/sequence checks and
   actual web_ro runtime read/write settings. Do not repeat migrations or permission changes.
2. Completed: backend PR #69 deployed as a3ef1e34070778dd5f11989615c92e0763a4ded4;
   patched installed versions, health/catalog and independent database-ready startup confirmed.
3. Before separately approved PR #38 merge, recheck head/main/checks and record the current
   Pages production deployment ID and rollback SHA. Uploader main rechecked at
   87edd041942fe83838ed78ea7b79f3fae0304833. Keep portal and email false.
4. Merge PR #38 only after explicit approval; verify Pages deploys its actual merge SHA.
   Perform authorised live legacy uploader/course/gallery/tutor/staff checks and confirm the
   five destinations, existing private workspace and disabled registration/email behavior.
5. Portal and email activation each require separate approval. Controlled canonical linkage,
   actual multi-course enrolment, consent withdrawal and live application AI are acceptance
   gates before public launch. Resolve email webhook security before enabling dispatch.

Before any merge record the deployment actually serving each application for rollback. Rollback
must retain consent/CRM protections after any portal use. With no portal identities, previous
application SHAs can be restored after approval while keeping additive schema and 029. An older
backend rollback also reintroduces its npm advisories; prefer a corrective deployment when possible.

## Brand-compliance review

Read docs/brand/KETSO_Short_Brand_Book_and_AI_Prompting_Guide.docx. Use the supplied
assets/brand/ketso_logo_transparent_clean.png unchanged on Warm Paper, width 180px/minimum
140px, with clear padding. No CSS filters, recolouring, stretching or generated substitute.
Forest-green headings; charcoal body; white/Warm Paper dominant; five matching accent colours;
Book Antiqua with local Palatino/Georgia fallbacks. No remote font service or new illustration.
Respectful practical language, contextual photo guidance and 600px crop controls, native labelled
forms and optional unchecked consent. Shared CSS/navigation apply to landing and all five tabs.

Screenshots regenerated at 360/390/1280 under artifacts/portal-review (ignored), including landing,
registration, all tabs, photo crop, lockout and signed-in workspace. They use synthetic/mock data.
Logo/palette/headings and overflow inspected; no claim of a native Android device test. Supplied
logo remains approximately 967 KB: a separately approved optimized derivative could improve
first-load bandwidth, but this candidate preserves the approved original exactly.

## Remaining acceptance limits

Real PostgreSQL 16.16 multi-connection and minimal-role testing now passes in a Docker container with networking
explicitly disabled, no published ports and synthetic data only. Live legacy student-column
nullability, role/function privileges and operational course prerequisites remain acceptance
checks; the owner-confirmed enrolment indexes do not need to be re-requested. No production
credentials were accessed. Abandoned private intents/photo objects still need a retention policy.

The ops-console test-scope conflict is resolved: general tests validate the isolation policy in a
synthetic Git repository. The identical strict branch/working-tree release enforcement is now
`npm --prefix apps/ops-console run check:isolation`, also mandatory at the start of its `npm run
check`. It correctly rejects this coordinated backend branch; no ops-only release is attempted.
Missing comparison history also fails the release guard. Read-only SQL and deployment-root
safeguards remain in the normal tests.

## Validation record (28 November 2026)

Backend npm test after dependency fixes: 306 passed, zero failures, five existing external-integration skips.
Uploader npm test: 154 passed, zero failures. Affected portal/workspace browser checks pass.
The earlier five browser scripts passed; this correction changes no uploader/auth/upload routes.
Real PostgreSQL concurrency command: `npm run test:academy-concurrency`.
The harness requires a fresh `ketso-portal-concurrency` Docker container, image postgres:16.16 (postgres:17 also supported),
network mode none, database ketso_synthetic. It refuses an existing populated test database.
Run it after:
```sh
docker run -d --name ketso-portal-concurrency --network none \
  -e POSTGRES_HOST_AUTH_METHOD=trust -e POSTGRES_DB=ketso_synthetic postgres:16.16
docker exec ketso-portal-concurrency pg_isready -U postgres
npm run test:academy-concurrency
```
Local trust authentication is confined to this network-isolated disposable container. It is not
production configuration. Stop/remove this named test container after reviewing the results.

Passed: 16 distinct PostgreSQL connections return one ID/token for the same identity; concurrent
requests for different cohorts produce separate rows; NULL and empty cohort resolve to one
identity; another student's token collision fails without a new enrolment; direct concurrent
writers commit or roll back safely; 12 separate portal requests produce one canonical linkage
and three enrolments in the student's genuine cohort. A 660-row synthetic baseline (including
10 donor enrolments and all four statuses) retains identical full-row fingerprints, points and
all five index definitions after migrations and attempted enrolment retries. Production's 660
rows were not queried or modified by these tests.

## Owner-confirmed production indexes and corrective semantics

Confirmed by management: primary key(id); UNIQUE(enrollment_token); unique expression index
academy_course_enrollments_identity_idx on (academy_student_id, course_key, COALESCE(cohort,
''::text)); ordinary indexes on academy_student_id and enrollment_token. Preserve all five.
029 creates/replaces only enroll_academy_student with its existing signature. There is no
student/course-only uniqueness constraint, table backfill, token regeneration or status update.

The function locks the canonical student, reads the exact cohort identity, and inserts using
ON CONFLICT with the EXISTING expression index. It re-reads a concurrent winner at READ
COMMITTED; token uniqueness violations are not swallowed or treated as identity matches.
At REPEATABLE READ/SERIALIZABLE, retry the entire transaction on SQLSTATE 40001, using the
same idempotency key. Deadlock 40P01 likewise requires bounded transaction retry. Never
retry a 23505 token collision by assigning the token to a different student.

An existing enrolment is not a status-edit API: calling with active must not reactivate a
withdrawn/completed record. Any intentional status transition requires a separately reviewed
staff operation. NULL and empty cohorts remain equivalent solely as already defined by the
index; two nonempty cohort strings remain distinct. Existing cohort history is never rewritten.

Management has completed migration verification and elected to rely on Aiven backups. Do not
repeat migrations or request a new manual backup. The unverified recoverability limitation is
recorded above. Keep the supplied production baseline as a dated observation, not a fixed future
count; legitimate business activity may add records.
Rollback preserves all enrolment rows/indexes; do not restore the known donor-excluding function
as a routine rollback. Disable new portal operations while retaining the corrected function and
consent/CRM guards after any portal identity has been created.

## Production npm security review

The pre-release main lockfile reproduced the three Render findings in production dependencies:
- body-parser 1.20.5, high: GHSA-27r3-jxmh-p828 (compressed-body trailing-byte DoS), plus
  low-severity invalid-limit advisory GHSA-v422-hmwv-36x6. Global Express parsers run before
  route authentication; the compressed-body path is reachable even with the portal disabled.
  No invalid limit configuration was found. Update to 1.20.9.
- proxy-addr 2.0.7, critical: GHSA-jqcg-44mw-7w3h (IPv4-mapped IPv6 trust-subnet spoofing).
  No trust-proxy setting or req.ip/req.ips authorization was found in server.js/api; Express
  defaults to not trusting proxies. The vulnerable package is shipped, but the advisory's
  trust-subnet authorization prerequisite was not demonstrated here. Update to 2.0.8.
- qs 6.15.2, moderate: GHSA-x5fp-wj9c-mxmx, GHSA-4mjr-xmp4-gh2g and GHSA-6pq8-jhm2-2vcw.
  Extended URL-encoded parsing is reachable. No comma mode or application qs.stringify use
  was found, so not every advisory's specific prerequisite is demonstrated. Pin the transitive
  qs override to 6.16.2; Express's existing ~6.15 range otherwise retains vulnerable versions.

Express stays at 4.22.2; no major framework or application-route redesign. Compatible qs support
packages object-inspect and side-channel move with the dependency resolution. A clean npm ci
passes; production-only and full npm audits both report zero advisories at review time. This
is registry evidence, not a guarantee against unknown vulnerabilities. Both complete backend
regressions and new HTTP tests pass (normal JSON/form parsing, oversized-body rejection,
malformed compressed-body rejection, process health afterward and default proxy behaviour).

Pre-existing api/db.js supplies rejectUnauthorized:false; URL SSL options may override it. It
was not changed: repository instructions require a separate certificate/TLS review, and Aiven
CA/connection settings were not inspected. This is distinct from the npm advisories.

PostgreSQL 16.16 role test: generated narrow grants permit registration, profile updates and
row locks. Deletion, account-email rewrites, enrolment-status rewrites, point writes, sequence
resets and schema creation are denied to the otherwise unprivileged synthetic web_ro. No
production GRANT was executed. Live effective web_ro privileges remain to be checked.

## Verified-email linking rollout candidate — 29 November 2026

Applied the backend patch from uploader PR #45 to backend main
`5036df80bd90db0d3e57a340473a3cc3afe41736`, with rollout corrections. This section
records candidate behavior and local evidence, not a deployed or activated release.

- Signed `connect` requires `email_verified: true` and exactly one normalized email match.
  The trusted uploader must derive email/subject from its verified session, never browser
  fields. Duplicate email records, competing account bindings and expected-ID conflicts
  fail closed. Existing upload/enrolment proof is resolved internally; no token is exposed.
- Signed `register` without `email_verified` retains the deployed uploader's existing SQL
  token checks. Explicit false or malformed verification assertions are rejected. New
  token-free registration requires true. Verification metadata is excluded from the intent
  hash so adding the assertion does not invalidate a committed legacy request's retry.
- Existing names, course statuses, submissions and points are retained. Reconnecting an
  existing portal account does not change its consent or portrait. A first connection carries
  forward approved public onboarding-photo visibility; otherwise it remains private.
- Omitted replacement photos reuse canonical PostgreSQL onboarding portraits. Explicit
  portal replacements take precedence without rewriting the source record. Public canonical
  photos require both portal visibility and the legacy photo's approved/public status.
  Withdrawing profile visibility removes public API access; it cannot recall previously
  shared legacy storage URLs or downloaded copies.
- `public-photo` returns canonical URLs only when the signed caller sends
  `photo_url_supported: true`. Without it, a missing storage key still yields 404, as before.
  Existing storage-key responses remain compatible. Uploader PR #45 opts into this capability;
  the currently deployed uploader does not. Private `profile.photo_url` is additive.

Local validation: 16 focused tests passed across portal, course, enrolment SQL, preview CORS
and legacy student-token suites. Disposable PGlite covers legacy registration, old-to-new retry,
verified linking, conflicts, photo reuse/replacement, consent withdrawal and retained
withdrawn/completed courses. No production database, live account, email or deployment was used.

Future operator release order, only after separate authorization: release this backend first,
then uploader PR #45. No new migration, permission or secret change is required by this patch.
Retain existing activation gates. For rollback, revert the uploader first to its previous
compatible release, then the backend if needed; retain all canonical/portal records and
request history. A backend-only rollback while the new uploader uses `connect` would disable
that new flow. This task authorizes PR preparation only, not either release or rollback.
