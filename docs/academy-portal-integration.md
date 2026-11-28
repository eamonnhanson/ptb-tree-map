# Academy portal coordinated release candidate

Draft PR #38, feature/academy-portal; companion backend feature/academy-portal-backend.
No merge, deployment, production SQL, email activation or Zapier/Zoho changes authorized.
This candidate extends the existing infrastructure; it does not introduce a second student registry.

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

Candidate scripts (none executed against production):
- ptb-tree-map/docs/sql/027_academy_portal.sql: linkage, idempotency ledger, transactional registration.
- ptb-tree-map/docs/sql/028_academy_portal_crm_bridge.sql: compatible CRM function update.
- ptb-tree-map/docs/sql/029_academy_enrollment_concurrency.sql: function-only three-course correction; concurrent, cohort-aware idempotence.
- ketso-uploader/docs/sql/003_student_registration_intents.sql: retryable private D1 intent.

Existing course schema from 007/022 must be installed. The owner confirmed the live function
excludes donor_investor_funding even though 10 donor enrolments exist. Do not assume migration
023 matches production or rerun historical backfills: use corrective migration 029. Existing D1 migrations 001 and 002 remain unchanged.

Before approving SQL, inspect production schema read-only, especially nullable zoho_contact_id,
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

## Coordinated deployment sequence — future approval required

1. Review both draft PRs, confirm the live legacy schema/course mapping/prerequisites and database
   role privileges. Confirm managed-account exclusion is acceptable for legacy public profiles.
2. Back up existing Academy tables/functions. Record current Render and Pages rollback SHAs.
3. After separate approval, apply PostgreSQL 027, then 028, then 029; keep the portal disabled
   until all three succeed. Apply D1 003 before deploying its uploader consumer. If 027/028
   were already applied from an earlier draft, reapply the reviewed 027 function definition
   (CREATE TABLE IF NOT EXISTS is retained), then 028 and 029. Nothing is applied by this task.
4. Deploy reviewed backend with portal flag false. Verify legacy token/upload/tutor/Zoho paths.
5. Configure independent service issuer/secret on Render and Pages; do not expose to Preview.
6. Deploy reviewed uploader with portal flag false and email false. Check all five destinations.
7. Only after separate approval, enable portal service and complete controlled verified synthetic
   account acceptance. Email activation remains a distinct blocked approval step.
8. Validate actual AI inference, staff corrections, consent withdrawal/direct photo URLs, retries,
   cross-account rejection, multi-course statuses, concurrent requests and unchanged historical points.

Rollback: disable ACADEMY_PORTAL_ENABLED on both services; retain private data and schema. Before
any registrations, previous frontend/backend revisions can be restored. After portal identities
exist, do not blindly roll back to a backend without consent filters or the CRM bridge: that could
re-expose private identities or duplicate Zoho records. Keep those guards while disabling new
operations. Never drop linkage/intent tables or delete student records as rollback.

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

Real PostgreSQL 17.12 multi-connection testing now passes in a Docker container with networking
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

Backend npm test: 305 passed, zero failures, five existing external-integration skips.
Uploader npm test: 154 passed, zero failures. Affected portal/workspace browser checks pass.
The earlier five browser scripts passed; this correction changes no uploader/auth/upload routes.
Real PostgreSQL concurrency command: `npm run test:academy-concurrency`.
The harness requires a fresh `ketso-portal-concurrency` Docker container, image postgres:17,
network mode none, database ketso_synthetic. It refuses an existing populated test database.
Run it after:
```sh
docker run -d --name ketso-portal-concurrency --network none \
  -e POSTGRES_HOST_AUTH_METHOD=trust -e POSTGRES_DB=ketso_synthetic postgres:17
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

Before execution, snapshot the current function definition/grants and historical table counts
and fingerprints using the owner's approved database procedure. After execution, compare the
same baseline and verify the function permits all three course keys. Do not hard-code 660 as an
eternal production count: legitimate operations may add records before the approved window.
Rollback preserves all enrolment rows/indexes; do not restore the known donor-excluding function
as a routine rollback. Disable new portal operations while retaining the corrected function and
consent/CRM guards after any portal identity has been created.
