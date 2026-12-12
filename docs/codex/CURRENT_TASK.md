# Current task: private course progress explanations

## Authorized scope, 12 December 2026

The owner approved implementing the compact Student Portal design after reviewing the
proposal: My profile with settings, My courses, clickable Progress, grouped writing tools
and Help. This backend branch implements the private progress read contract; the companion
uploader change owns presentation. Prepare reviewable feature branches and draft PRs.
Merging or deploying this new change is not part of this implementation step.

Baseline: fetched backend `main` at `6ee4cdc608702d2637ca6f00b7c38808af45049d`.
The existing portal/email configuration stays unchanged. Earlier disabled-state statements
in the historical portal runbook are not fresh runtime observations or authorization to
disable services. No settings, secrets, migration, grants, production data or submission 550
are needed for this change.

## Contract and source of truth

Signed private `POST /api/academy-portal/profile` keeps its existing fields and adds
`progress_version: 2`. Each course's progress retains `approved_lessons` and `points`, and
adds required lesson completion, statuses and individual point contributions. The full
contract is in [the portal integration runbook](../academy-portal-integration.md#private-progress-explanations-12-december-2026).

`photo_uploads_review` remains the source used by the existing profile totals. Build totals
and their explanation from the same owner-scoped query snapshot. Preserve every historical
award without recalculating it, and keep completion distinct from point totals. Course
requirements and names come from `api/academyCourses.js`. No second curriculum or balance
is introduced. Public profile contracts and point-award writers remain unchanged.

## Validation and delivery

Local verification: `node --test test/academyProgress.test.js test/academyPortal.test.js
test/academySubmissions.test.js` passes 19 focused tests. Synthetic PostgreSQL checks include
the signed route, identity isolation, comparison with legacy SQL totals, private/public
approval, repeated approval, publication withdrawal, rejection, zero-point contributions,
unknown historical course keys and explicit detail-field projection. No production query,
email, AI call, remote database write or hosted acceptance was performed.

Release this additive backend contract before the companion uploader after release approval.
The older uploader ignores the additional fields. No database or Netlify deployment is
required. Existing broader privacy acceptance limits remain separate.

## Sales-points follow-up

The history search found a 6 December report of an un-deployed `Roots of Home` ambassador
implementation, but its named branch and migration could not be retrieved from the current
repository. No sales-to-Academy points bridge was verified in current main. Recover an exact
commit or saved artifact before proposing integration or a scoring rule. This UI improvement
does not create referral attribution, sales awards or a second points system.
