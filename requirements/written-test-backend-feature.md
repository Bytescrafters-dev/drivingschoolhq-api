# Chunk 12 — Written Test (Official DMT Examination)

## Backend implementation brief for `backend-dev`

**Project:** DrivingSchoolHQ — NestJS backend API (multi-tenant Sri Lankan driving-school SaaS)  
**Prerequisites:** Chunks 9A–9F, 10A–10D and 11A–11F; verify actual implementation status in the repository.  
**Objective:** Record and coordinate individual official DMT written examination appointments, attendance, official results, reattempts and related package-price revisions; maintain accurate application-stage progress and provide a branch-scoped administrative workspace for open applications.  
**Scope:** Chunks 12A–12F. Frontend requirements are integration contracts; implement the backend functionality and API contracts, not the tenant UI unless separately instructed.  
**Next:** Chunk 13 — Learner Permit, with independently dated vehicle-class entitlements.

---

## 1. Instructions to the implementation agent

- Read the repository's `AGENT.md` / `CLAUDE.md`, architecture documentation, Prisma schema, current migrations, module conventions, tests and completed feature code before implementation. Inspect the previous licence application, financial, medical assessment and written-test training features.
- Use the relevant skills: `backend-architecture`, `prisma-repositories`, `multi-tenancy-security`, `driving-school-domain`, `platform-saas`, `backend-testing`, and `backend-verification`.
- Follow existing NestJS modular-monolith layering, repository interfaces and DI tokens, transaction/unit-of-work conventions, DTO validation, error mapping, permissions, audit, pagination and tenant/branch context. Controllers must not directly perform Prisma queries or orchestrate business invariants.
- Consult `architecture-reviewer` for schema changes, cross-module financial transactions, concurrency guarantees, state transitions and application lifecycle integration.
- Names, fields, enums, routes and schemas below are conceptual; adapt to the actual repository. Reuse existing abstractions. Do not create duplicate eligibility, payment, QR, stage or application-lifecycle systems.
- Treat the locked decisions below as superseding conflicting earlier proposals. In particular, do not restore an activation requirement for Student Training ID issuance, introduce group examination scheduling, or automatically invalidate a valid pass because of a class amendment.
- Implement sequentially in subchunks 12A–12F, with focused verification after each. Run applicable tests, migrations, lint, type checks and build; report actual outcomes, migration implications, uncertainties and any deferred items. Do not claim completion on the basis of unexecuted tests.
- These requirements are an operational product specification, not a complete statutory rules catalogue. Use the application's pinned regulatory configuration; do not invent current DMT rules or silently publish unverified thresholds.

## 2. Locked product decisions

| Area | Required behaviour |
| --- | --- |
| Official exam | External DMT examination; school coordinates and records, not conducts or grades it |
| Primary model | Individual `WrittenTestAttempt` history under a licence application |
| Shared exam sessions / groups | Not required; no batch, roster, capacity, trainer assignment or bulk scheduling |
| Applicability | Resolve from existing versioned `WRITTEN_TEST` stage; do not hardcode application-type names |
| Normal scheduling | `ACTIVE` applications only |
| Draft / on hold | Visible in open-application administration where applicable; normal official exam progression blocked |
| Training readiness | Incomplete theory training is advisory; allow appointment recording after acknowledgement |
| Other readiness | Show configured regulatory and administrative warnings; no acknowledgement grants official eligibility |
| Payment readiness | Outstanding balance does not independently block exam appointment recording |
| Appointment history | Multiple appointments, only one unresolved appointment at a time per application |
| Exam result | Official reported `PASSED` or `FAILED`; no automatic grading; score optional |
| Absence | Explicitly recorded, distinct from a failed examination |
| Reattempts | Same application; preserve old records; no automatic application rejection |
| Attempt limits | No unverified statutory limit or fixed waiting interval; reuse supported confirmed rules if present |
| Additional theory | Explicit staff decision; failed exam does not automatically reopen theory training |
| Re-examination fee | Explicit optional increase to the existing application package total, linked to a failed attempt |
| Fee amount | Staff-entered exact LKR amount, no hardcoded DMT fee or automatic charge |
| Payments | Existing payment ledger; a price revision is not a cash receipt |
| Adding vehicle classes | Preserve an applicable valid written pass for an added class within its coverage; do not automatically require a new exam |
| Learner permit | Record actual permit issuance in Chunk 13, with entitlement issue date per class; do not fabricate issuance here |
| Practical eligibility | Class-specific waiting period based on actual permit entitlement issue date, not local amendment date |
| Administration page | Only relevant open applications (`DRAFT`, `ACTIVE`, `ON_HOLD`); server-side pagination |
| Finalized history | Remains visible within the individual application subject to authorization |
| Application UI | Reuse existing Stages accordion and shared stage summaries |
| QR | Existing application Student Training ID for lookup only; scan does not mutate attendance/results |
| Student Training ID | Available for drafts too; do not enforce activation in QR lookup |
| Authorization | Existing tenant RBAC; authorized front desk or higher; no trainer-only exam workspace |

## 3. Domain boundaries and applicability

```text
LicenceApplication
├── ApplicantSnapshot / ExistingLicenceSnapshot
├── ApplicationVehicleClass[]
├── ApplicationStage (THEORY_TRAINING) — existing Chunk 11
├── ApplicationStage (WRITTEN_TEST)
│   └── WrittenTestAttempt[]
│       ├── appointment / actual attendance / official result
│       ├── readiness acknowledgement(s)
│       └── optional historical requested-class context
├── ApplicationPackagePriceRevision[] — existing Chunk 9C
│   └── optional link to failed written test attempt
├── ApplicationPayment[] — existing Chunk 9C
└── Learner permit / class entitlement records — future Chunk 13
```

The existing application stage is authoritative for whether the examination is applicable. Initial product configuration from Chunk 9 is first light licence: required; add light class: exempt; light-to-heavy: required; add heavy class: conditional. Read the actual pinned version and resolved stage; do not create a parallel application-type policy. Unresolved conditional applicability requires staff confirmation through the existing stage resolution use case. Exempt/not-required is not a pass. If explicitly configured optional examination exists, use the resolved rules and require an explicit documented need before scheduling, rather than treating optional as blanket DMT clearance.

Do not create `WrittenTestSession`, `ExaminationBatch`, examiner user profile or a separate application-level written-test status enum that competes with `ApplicationStage`. Several applicants can have identical appointment dates/locations without sharing a domain entity. The school has no authority to allocate DMT capacity or attest to official eligibility.

## 4. Chunk 12A — Written examination core

### 4.1 Conceptual persistence model

```ts
WrittenTestAttempt {
  id
  tenantId
  applicationId
  applicationStageId
  // branchId only if required by existing persistence/audit conventions;
  // must match the application's branch, never client-controlled.
  appointmentNumber // stable application-local sequence; attemptNumber if existing naming

  scheduledDate // Sri Lankan civil date
  scheduledTime? // local civil time, optional
  examinationLocation?
  examinationLanguage?
  examinationMethod? // PAPER, COMPUTER, OTHER/UNKNOWN, if useful
  examinationReference? // official appointment/exam reference if supplied
  appointmentNotes?

  status
  actualExaminationDate?
  attendanceRecordedByUserId?
  attendanceRecordedAt?
  result?
  score?
  maximumScore?
  resultNotes?
  resultRecordedByUserId?
  resultRecordedAt?
  // Optional reported result reference/source and documented validity end if known.
  // Never invent official result expiry/validity duration.

  rescheduledFromAttemptId?
  cancellationReason?
  cancelledByUserId?
  cancelledAt?

  scheduledByUserId
  scheduledAt
  createdAt
  updatedAt
  // version/revision token if required by existing concurrency strategy
}
```

`applicationId`, `applicationStageId` and `tenantId` must consistently identify a single application's applicable `WRITTEN_TEST` stage. If stage relations are already enforceable/derivable through the application, avoid redundant foreign keys or enforce consistency. Use branch context from the application and authenticated request. Retain actor IDs using the project's established historical attribution rules even if staff later become inactive.

Use date-only semantics for official dates and timezone-aware timestamps for system events; default school display to `Asia/Colombo`. Do not interpret an omitted examination time as midnight or create a fabricated actual exam timestamp. Preserve scheduled versus actual exam dates and the server-recording timestamp separately. Validate trimmed bounded text, IDs, enums and dates. Use existing language/reference catalogues if available; otherwise a small optional controlled set or validated text, not a new global exam-centre administration module.

### 4.2 Status and result

```ts
enum WrittenTestAttemptStatus {
  SCHEDULED
  AWAITING_RESULT
  COMPLETED
  ABSENT
  CANCELLED
}

enum WrittenTestResult {
  PASSED
  FAILED
}
```

| Status | Result | Meaning |
| --- | --- | --- |
| SCHEDULED | null | Appointment recorded; attendance not yet determined |
| AWAITING_RESULT | null | Applicant attended, official result outstanding |
| COMPLETED | PASSED | Official reported pass |
| COMPLETED | FAILED | Official reported fail |
| ABSENT | null | Explicitly recorded nonattendance |
| CANCELLED | null | Cancelled/superseded appointment |

Valid ordinary transitions:

```text
SCHEDULED -> AWAITING_RESULT -> COMPLETED(PASSED or FAILED)
SCHEDULED -> COMPLETED(PASSED or FAILED)  // combined attendance and result command
SCHEDULED -> ABSENT
SCHEDULED -> CANCELLED
```

No ordinary transition from a terminal attempt to another status. Corrections use a dedicated authorized command with preserved prior values and mandatory reason. A result is permitted only for an attended examination. Do not set actual exam date/score on an absent/cancelled appointment. A passed/failed result is not a school assessment. Do not compute pass/fail from a score or a hardcoded pass mark. Validate nonnegative score and positive maximum, and score <= maximum when both are supplied. Permit neither score nor maximum to be recorded if unavailable; maximum alone can be omitted or rejected consistently. No need for subject/question-level details.

### 4.3 Unresolved appointment invariant

`SCHEDULED` and `AWAITING_RESULT` are unresolved. At most one unresolved written-test appointment may exist per application. A cancelled, absent or failed attempt frees the unresolved slot. A valid passed result separately prevents a new ordinary examination appointment. Never count a cancellation or absence as a sat examination.

Use application-level locking or established optimistic concurrency plus database constraints. For PostgreSQL, consider a partial unique index on `(tenantId, applicationId)` with status in the unresolved set, using the actual mapped table/column names and project migration policy. Map constraint violations to a stable domain error. An example index (not copy-paste-ready):

```sql
CREATE UNIQUE INDEX unique_unresolved_written_test
ON written_test_attempts (tenant_id, application_id)
WHERE status IN ('SCHEDULED', 'AWAITING_RESULT');
```

Enforce application-local appointment sequence uniqueness and allocate under the same concurrency strategy. `appointmentNumber` is a stable history identifier, not a DMT official counted attempt number. If the repository uses `attemptNumber`, document these semantics in the DTO and UI. Calculate attended exam counts separately. Do not recycle numbers when appointments are cancelled.

Index common branch/application/status/date queries; use application joins or a consistent scoped branch projection. Preserve foreign keys, restricted deletes, tenant scoping and immutability of identifiers. Ensure schema migrations are additive and do not fabricate historical results from completed stage flags. If legacy stage states conflict with evidence, report and provide an authorized reconciliation path; do not silently reset or invent official passes.

### 4.4 Regulatory uncertainty and result coverage

Do not add a hardcoded result expiry, mandatory reattempt wait, maximum attempts or blanket coverage across application types. Use confirmed existing supported rules where appropriate; otherwise return unknown/advisory and allow recording an appointment confirmed by DMT subject to normal product guards. Record officially reported validity information only when known. A locally completed stage alone is not proof of a valid official result if source evidence is missing.

Within a licence application's valid written-result scope, class amendments preserve the pass. Any unsupported class/type combination or explicitly invalid official result requires review rather than an automatic new examination. See section 8.

## 5. Chunk 12B — Individual scheduling, readiness and appointment changes

### 5.1 Normal scheduling

Authorized staff record an externally arranged DMT examination appointment. This is not real-time government booking or slot confirmation. Accept an application ID, scheduled date, optional time/location/language/method/reference/notes and the required current readiness acknowledgements. Derive tenant, branch, actor and stage server-side. Do not require a school trainer, session or vehicle.

Normal scheduling guards:

- Application is `ACTIVE`, accessible in the validated branch, and tenant access permits the action.
- Written-test stage is applicable and resolved; conditional unresolved or exempt cannot schedule normally.
- No existing unresolved appointment and no effective applicable valid pass.
- Use a current/appropriate future date for ordinary scheduling; separate authorized historical recording from future scheduling. A same-day appointment is allowed. If time is provided, do not accept a deliberately elapsed slot as a normal new future appointment. Official events already occurred can be recorded through the historical path below.
- Evaluate applicable current readiness at the proposed official event date, using the pinned rules and current application/medical information. Recheck inside the mutation; do not trust client readiness flags.
- Multiple applicants may have the same date/time/location; do not add a group scheduling or bulk creation endpoint.
- Scheduling updates the `WRITTEN_TEST` stage to in progress, unless existing stage conventions express the same state differently. It does not activate an application, issue a permit, change training completion or create payment entries.

### 5.2 Readiness summary and warning policy

Expose a backend readiness response for an authorized application and proposed exam date (and relevant reference dates if existing evaluator needs them). Distinguish blocking system conditions, advisory warnings, future/not applicable and unknown/unverified regulatory information. Never label the applicant officially eligible solely on system checks.

| Condition | Normal behaviour |
| --- | --- |
| DRAFT / ON_HOLD / finalized | Block normal scheduling and official progression; distinguish actual historical records |
| Unresolved conditional stage / exempt | Block normal scheduling |
| Existing unresolved attempt / valid pass | Block duplicate/unnecessary scheduling |
| Applicable theory training not complete | Warning with explicit acknowledgement, not a hard eligibility prerequisite |
| Missing required document collection | Show applicable warning; retain existing collected/optional-upload philosophy |
| Reported medical coverage/outcome unresolved or not fit | Show explicit readiness issue; never represent as medical clearance |
| Minimum configured exam age not met | Warn with reference date and earliest qualifying date if evaluable |
| Existing licence requirements / medical age rules | Evaluate at their configured DMT application or exam point, not an invented substitute date |
| Outstanding payments | Display financial summary; no independent exam scheduling block |
| Unavailable facts | UNKNOWN / NOT_EVALUATED according to existing evaluator semantics; do not assume met |

Reuse existing rule evaluation and acknowledgement infrastructure (Chunk 9D), including current medical outcomes/coverage (Chunk 10) and theory stage summary (Chunk 11). Do not implement a second regulatory evaluator or conflate financial readiness with official eligibility. For recording an externally confirmed appointment, advisory warnings may be acknowledged where configured; acknowledgement is not permission to sit an exam when DMT requirements are unmet. Distinguish recording an appointment/fact from representing an applicant as cleared to proceed. Respect any confirmed hard statutory operational guard already implemented. Report conflicts between current code and agreed policy before changing them.

`dmtApplicationDate` is the actual official application date when known. Evaluate a minimum existing-licence holding period at that configured date, not automatically at the school registration or written exam date. Planned dates are previews, not actual events. Do not mark required checks as met merely because an exam was scheduled or a previous registration review was acknowledged.

### 5.3 Theory training warning acknowledgement

If applicable theory training is incomplete, require an explicit scheduling acknowledgement. No warning for exempt/not-required training. If a conditional theory stage is unresolved, show it as unresolved rather than complete; follow existing stage applicability resolution rules. Do not require a minimum number of theory sessions or completed hours.

Conceptual acknowledgement data:

```ts
{
  warningCode: 'THEORY_TRAINING_INCOMPLETE',
  applicationId,
  writtenTestAttemptId,
  theoryStageId,
  theoryStatusAtScheduling,
  resolvedApplicability,
  acknowledgedByUserId, // authenticated actor
  acknowledgedAt, // server time
  reviewFingerprint // relevant stable review/version context
}
```

Prefer existing acknowledgement/audit primitives or a minimal attempt-linked immutable warning review record; do not create an arbitrary expression engine. If the same framework supports this warning, avoid a duplicate entity. The frontend may submit acknowledged warning codes and expected current review fingerprint; compute actual values and actor on server. On changed data or missing required acknowledgement return a stable actionable error and updated warnings for explicit review. Do not accept blanket acknowledgement of unseen stale data. Record the review together with appointment creation, and preserve it even if training is later completed. Rescheduling requires a fresh applicable readiness review for the new date. Separate scheduling-time warning history from later readiness state.

### 5.4 Rescheduling, cancellation and clerical corrections

- Before attendance has been recorded, reschedule a `SCHEDULED` appointment by cancelling the original with a mandatory reason and creating a linked new appointment in one transaction. Re-evaluate guards and warnings for the new date. No partial cancellation if creation fails.
- If the applicant was absent or failed, create a new appointment after resolving the previous one; reference the prior appointment as predecessor where useful. Never change its actual result or erase absence. `rescheduledFromAttemptId` refers to the prior record within the same application; distinguish reschedule from reattempt/absence with reason or existing audit event types.
- Do not allow ordinary cancellation of `AWAITING_RESULT` or an attended exam to circumvent the unresolved-attempt invariant. Resolve actual results or use an explicit audited correction if attendance was entered erroneously.
- Cancellation requires reason and actor/time. It records the school's knowledge of the external appointment's cancellation; it does not call DMT or claim to cancel a government reservation automatically.
- If the application becomes ON_HOLD or finalized, allow authorized recording of cancellation of an existing unresolved appointment when actually cancelled; do not permit normal creation of a replacement until eligible. Do not automatically cancel an external appointment just because local state changes.
- A data-entry mistake (wrong location/date/reference) is not a real cancellation. Allow an authorized explicit correction with reason, prior/new values and audit, subject to normal readiness/concurrency rules if appointment timing changes. Do not expose a generic mutable status/result/actor/tenant/application PATCH.

## 6. Chunk 12C — Attendance, official results and corrections

### 6.1 Normal recording

Authorized front desk/higher staff record actual DMT attendance/outcome. There is no examiner/trainer assignment requirement; reuse the existing RBAC permission checks. Require the actual official exam date for attended/results; may default from appointment date in UI only if explicitly confirmed. Do not default actual exam date to server recording date. Staff can enter a pass/fail directly (record attendance and result together) or first record attendance and await the result. A date-only appointment can be resolved on its scheduled date if the event occurred. Reject future actual events, impossible date orderings, contradictory status/result fields and absence before the appointment date/time has arrived (with no time, allow same-day explicit absence if known). Do not infer absence automatically from a past appointment.

`ABSENT` records no official result or attended exam date. Optional absence notes. Result notes optional unless required by a correction or a related action such as reopening theory training. Official result reference/source and score optional; never derive pass/fail from score. Preserve server actor/time for attendance and result separately, including direct combined recording. A repeated idempotent command returns the existing outcome without generating another event, fee or stage completion.

### 6.2 Historical facts and non-active applications

Normal progression is blocked while DRAFT/ON_HOLD/finalized. Nevertheless, staff must not be forced to falsify history when a DMT exam actually occurred before a hold/closure, or when an already occurred external event needs recording.

Provide a narrowly authorized historical recording/correction path, using existing historical mutation conventions where available. Require reason and actual date, external outcome/reference where known, appropriate elevated permission and audit. Validate the application/attempt linkage and distinguish an externally recorded fact from an action authorizing the applicant to proceed. Do not fabricate an appointment time or number supplied by DMT. If recording a past examination not previously scheduled is needed, create a historical appointment/attempt explicitly (scheduled date can be the known official date only if confirmed; otherwise represent missing original schedule under a supported historical-data policy). Do not use this path to schedule a future examination or bypass an existing unresolved attempt, exemptions, tenant restrictions or financial closure guards.

For ON_HOLD/DRAFT, retain actual evidence and show that normal official progression remains blocked until activation/resume and required review; do not automatically change overall application lifecycle. For finalized applications, preserve historical evidence only under explicit correction authority; do not silently reopen, change closed financial snapshots or issue downstream credentials. Any change affecting previously finalized stage/application semantics requires a controlled review, not automatic lifecycle mutation. If current architecture cannot safely support unscheduled historical imports, implement correction of already recorded appointments and report the remaining limitation instead of exposing unsafe bypasses.

### 6.3 Audited result corrections

Provide a dedicated privileged correction command, requiring expected version, reason and actor attribution, preserving old/new status, result, actual date, score, notes, and timing as applicable. Store immutable correction history or reuse existing audit/history mechanism capable of reconstructing the prior official result. No deletion/replacement of historical exam IDs. Normal staff permissions for recording a result do not imply correction permission.

If correcting a pass to a failure, remove its effect from current written-stage completion when no other qualifying pass exists. Check current unresolved appointments and effective stage state; prevent contradictory effective passes or other invalid state. If a learner permit, practical training or examination depends on the original pass (future modules), flag an explicit downstream review, preserve the downstream records and block unsafe automatic progression. Do not silently revoke or delete an official permit. If correcting a failure to a pass, flag any linked fee for financial review and explicitly resolve conflicting outstanding exam appointments with staff rather than silently marking them cancelled at DMT. Reject a correction that would violate invariants unless the command performs the required explicit, audited reconciliation atomically. Do not automatically issue a refund or reverse a charge.

### 6.4 Attempt history and counts

Expose complete paginated history within an authorized licence application. Show stable appointment number, scheduled and actual dates, attendance status, official result, optional score/reference, notes, staff attribution, predecessor, correction information and any linked re-exam fee metadata allowed by permissions.

Distinguish `appointmentsCount`, `attendedCount` (AWAITING_RESULT or COMPLETED with actual attendance), `passedCount`, `failedCount`, `absentCount`, `cancelledCount`, and current unresolved appointment. Use effective corrected results for operational statistics; preserve prior audit history separately. Do not represent appointment ordinal or number of cancellations/absences as an official DMT attempt limit. No automated statutory cap or fixed delay based on unconfirmed rules. A failed or absent attempt leaves the licence application open and allows an eligible later appointment.

## 7. Chunk 12D — Re-examination fees and financial integration

### 7.1 Reuse the existing package price domain

A failed written examination may lead to a new charge agreed with the customer. The user has explicitly selected the existing application package price revision mechanism rather than a new additional-charge subsystem.

Do not create a separate invoice, payment, fee ledger, school subscription transaction or automatic government-fee calculation. Extend the existing reason-code scheme with an appropriate structured code, for example `WRITTEN_TEST_REEXAMINATION_FEE`. Preserve original package agreement, all revisions, cash receipts, refunds, waivers and financial closure rules from Chunk 9C.

An authorized staff member can:

1. Record a failed result without charging anything (e.g. package includes a reattempt or customer pays DMT directly).
2. Record a failed result and confirm a package-price increase in the same transaction.
3. Record the fee later, referencing the effective failed attempt, when the customer agrees to reapply.

Do not charge automatically, even when the examination was failed or a new appointment is recorded. No fixed amount or default statutory fee; the UI can enter the agreed fee explicitly. Only positive exact LKR amounts are valid for this reason. A cancellation or absence does not qualify for a failed-attempt re-examination fee under this policy.

### 7.2 Revision linkage and commercial attribution

Use existing `ApplicationPackagePriceRevision` fields, including revision number, previous revision, previous total, new agreed total, currency, reason code/notes, agreed-by and recorded-by attribution, and timestamps. Add the smallest traceable typed reference to the failed written test attempt, consistent with existing schema conventions. A nullable explicit FK such as `writtenTestAttemptId` or an existing validated source reference is preferable to a free-text note alone. Validate that the linked attempt belongs to the same tenant/application and is an effective failed attended examination. Preserve the link even if the result is corrected later.

```ts
// Conceptual command, not a new financial aggregate
{
  writtenTestAttemptId,
  additionalFee: '500.00', // exact LKR decimal serialized using existing conventions
  expectedPackageRevisionId,
  reasonCode: 'WRITTEN_TEST_REEXAMINATION_FEE',
  notes: 'Agreed re-examination fee following failed written examination'
}
```

The existing package revision service computes the new TOTAL price using the current exact agreed amount plus the confirmed fee. Do not accept a client-calculated total as authoritative or silently rebase the agreed price when another user changed it since review. Use the existing money representation, precision, currency validation, agreement attribution, version checks, and balance calculator. If the package agreement is uninitialized, require authorized financial initialization instead of assuming a zero price. If prior waivers or credits affect the new revision, apply the established financial invariant checks rather than inventing different calculations here.

### 7.3 Worked example

| Event | Current package (LKR) | Net paid (LKR) | Outstanding (LKR) |
| --- | ---: | ---: | ---: |
| Initial agreed package | 25,000.00 | 0.00 | 25,000.00 |
| Advance receipt | 25,000.00 | 15,000.00 | 10,000.00 |
| Written test failed | 25,000.00 | 15,000.00 | 10,000.00 |
| Staff confirms re-exam fee of 500 | 25,500.00 | 15,000.00 | 10,500.00 |
| Customer actually pays 500 (separate receipt) | 25,500.00 | 15,500.00 | 10,000.00 |

Amounts are illustrative, not an official fee schedule. The financial timeline must show the failed-attempt-linked revision, old and new totals, delta, reason, actor and timestamp. Payment collection remains separate and uses the existing application payment service and actual receipt date. No revenue or cash collection is created merely because the fee is agreed. Continue to distinguish total contracted value and cash receipts; a government fee collected on behalf of DMT may need separate accounting treatment later. V1 structured reason/link preserves traceability but is not a government fee remittance or earned-revenue accounting subsystem.

### 7.4 Duplicate prevention and corrections

- Permit at most one ordinary re-examination fee revision per failed examination attempt in V1. Subsequent corrections use the existing privileged append-only financial correction mechanism, referencing the original revision/attempt; do not charge the same event again under retry/concurrency. Do not enforce uniqueness across unrelated failed attempts.
- Enforce duplicate-charge prevention in the database/transactional domain, e.g. unique source/reason association for ordinary fee revisions. Adapt to the actual revision ledger and correction semantics; do not accidentally prevent valid audited correction entries. No check-then-insert without concurrency protection.
- Require both result-recording and package-price-revision permissions for a combined command. A staff member authorized only to record results can still save the failure without a charge. Later fee confirmation requires financial permissions; a general exam permission is not sufficient.
- The fee action must not bypass application lifecycle or existing financial closure rules. Allow later confirmation on an open application if permitted by the existing price revision policy; do not add ordinary charges to finalized applications or implicitly reopen them. A historical result recorded after closure does not justify reopening the financial ledger.
- If recording failure + fee together, persist exam result, stage progression, optional authorized theory reopening, financial revision/projection and audit in one unit of work. Roll back all selected actions if any fails. The client may then explicitly retry failure-only if appropriate; do not silently discard the selected fee.
- If the same command is retried after a lost response, preserve idempotency and return the original result. Conflicting retries must fail with an actionable response. Use the existing idempotency policy or a stable command ID plus constraints as necessary.
- If failure is corrected to pass, preserve the fee revision and flag it for explicit financial review. Use a compensating authorized price correction if a fee should be removed. If an actual refund is required, use the existing refund service. Never silently erase a revision, mark a fee as paid, reverse a receipt, forgive a debt, or issue a refund from an examination correction.
- No automatic penalty for further theory training, absences, appointment changes, or rescheduling. No separate practical-test fees in this chunk.

## 8. Chunk 12E — Workflow integration

### 8.1 Written test stage progression

Maintain the existing application-scoped `ApplicationStage` (`WRITTEN_TEST`). Use the current centralized stage transition/recalculation mechanism and resolved applicability. Do not expose a manual mark-passed switch or a generic status mutation that bypasses attempt evidence.

| Effective situation | Stage progress / display |
| --- | --- |
| Applicable, never scheduled | PENDING |
| Scheduled | IN_PROGRESS; upcoming / overdue attendance |
| Attended, awaiting result | IN_PROGRESS |
| Failed or absent, no new appointment | IN_PROGRESS; follow-up needed |
| Failed or absent with new appointment | IN_PROGRESS; next appointment shown |
| All appointments cancelled, no attendance/absence/failure | PENDING or equivalent existing waiting-for-scheduling state |
| Effective valid official pass | COMPLETED |
| Exempt/not required | Applicability display, not a passed attempt |
| Conditional unresolved | Await confirmation; no normal scheduling |

Compute from effective authoritative evidence and current applicability; update persisted stage projections transactionally when required. An appointment alone does not prove readiness, attendance or pass. Failure/absence alone does not reject, abandon, finalize, activate or otherwise alter the application lifecycle. A local application hold is not an exam result. Do not regress a valid completed stage on unrelated amendments or price changes. Review explicitly if the source pass is corrected, officially invalid, or does not cover an exceptional amended scope.

### 8.2 Theory training integration

A failed written exam may warrant more theory training; offer an explicit optional `reopenTheoryTraining` action with a required reason. Reuse Chunk 11's existing permission, stage reopening and current-cycle service. Do not create an independent cycle mechanism, reset historic outcomes, or generate a new training session automatically. A past SUFFICIENT record must not complete a reopened cycle. If training is already incomplete, do not reopen it again; keep its current cycle and allow staff to arrange additional sessions through Chunk 11. If exempt/inapplicable, reject inappropriate reopening. Require the relevant training reopen permission when combined with result recording. Keep the failed result independently recordable when the action is not selected.

After a pass with incomplete theory training, leave the training evidence/status unchanged. Staff may resolve outstanding school training requirements via an explicit audited action supported by the existing training module; do not invent attendance, sufficient feedback or an official exemption. A pass is not training attendance. Do not impose theory completion as a hard gate to the written exam or automatically cancel future classes.

### 8.3 Vehicle class amendments after a written pass

**User-confirmed product policy:** Within the same application's applicable valid written-result coverage, an applicant may add a vehicle class after passing the examination without sitting it again. The written exam is application-level, not a separate exam for each vehicle class. This supersedes earlier suggestions to reopen written tests whenever a new class is added.

Reuse the explicit class-amendment service from Chunk 9C. Validate allowed classes of pinned application type, branch offerings, application lifecycle, pricing confirmation and all existing amendment invariants. Do not silently switch to another application type or imply that a light-to-heavy upgrade can reuse a light result regardless of DMT requirements. If an exceptional class is outside the applicable result scope, record that confirmation is needed through existing review mechanisms; reject unsupported cross-type amendments rather than inventing a new exam rule. No auto-reset of the written stage merely because a historical attempt's class snapshot differs from the current requested classes.

Example:

```text
Application classes A, B
  Written test = PASSED
  Customer requests B1 (within applicable valid result scope)
  Existing class-amendment flow validates and records B1
  Package price revised or explicitly unchanged
  Written test = still COMPLETED
  Medical coverage / permit entitlement for B1 = independently reviewed
```

Optionally retain historical requested-class context on the attempt using an existing immutable snapshot or small normalized relation (`WrittenTestAttemptVehicleClass`) if useful and consistent with the existing repository. This is historical context only, NOT an exhaustive coverage allowlist or automatic per-class written-test requirement. Avoid unnecessary extra schema if existing amendment history already provides reliable reconstruction. Withdrawing a class must never delete its historical association, examination evidence, or price revision. Amendments do not restart a valid pass's date or extend any official validity. Handle officially reported invalidation/expiry or exceptional coverage review explicitly; no unverified validity period.

The exact official DMT procedure for every mid-application class addition is not established in this brief. Treat the user's policy as the supported workflow for a class covered by a valid result, not as a claim that every possible DMT class combination is exempt. Document unresolved regulatory exceptions; do not seed blanket coverage of incompatible classes.

### 8.4 Learner permit and practical eligibility handoff — future Chunks 13 and 15

A passed written test does not itself establish that a learner permit was issued. Do not create learner permit records, assign assumed permit dates, issue a permit, or automatically complete the learner permit stage in this chunk. Expose the actual effective pass/official date and current applicability to future permit functionality. Exempt written-test cases may progress according to their existing configuration without fabricated exam passes.

**Important architectural contract for Chunk 13:** permit entitlement issue dates must be independently represented per application vehicle class. A permit document may have several classes added at different times, or replacement/extension history. A single application-wide `permitIssuedDate` is insufficient for practical readiness. Conceptual future model (do not implement now):

```ts
LearnerPermit {
  id, tenantId, applicationId,
  permitNumber?, issuedDate, expiryDate,
  recordedByUserId, recordedAt
}

LearnerPermitVehicleClass {
  id, learnerPermitId, applicationVehicleClassId,
  entitlementIssuedDate,
  entitlementExpiryDate?,
  recordedByUserId, recordedAt
}
```

Record the actual official entitlement issue date for the class, not the original application creation, price revision, exam pass, local class-amendment or data-entry date. Preserve existing class dates when adding later classes or replacing the permit document. If actual entitlement timing is unknown, display UNKNOWN rather than assume the document issue date. Future replacements, suspensions, expiry and renewed validity require their own confirmed policy; do not reset a class's original waiting period without evidence.

Example using the configured three-calendar-month waiting guideline:

| Class | Actual DMT entitlement issued | Earliest trial by waiting period alone |
| --- | --- | --- |
| A | 2026-12-10 | 2027-03-10 |
| B | 2026-12-10 | 2027-03-10 |
| B1 (added later) | 2026-12-17 | 2027-03-17 |

A and B do not have to wait until B1's later date. The earliest practical date per class is the maximum of the applicable age threshold date and entitlement issue date plus configured waiting period, subject to actual permit validity, medical coverage, other official prerequisites and application state. Use calendar months/years and consistent date-only arithmetic, not fixed 90-day approximations. Read parameters from pinned eligibility rules. This table assumes all other requirements are met and is not a DMT authorization determination. Do not implement trial scheduling or permit tables in Chunk 12; maintain compatibility and avoid blocking later implementation through application-level-only assumptions.

### 8.5 Application lifecycle integration

- `DRAFT`, `ACTIVE`, `ON_HOLD` are open and may appear in administrative queues if written test applicable/conditional; only ACTIVE supports normal examination scheduling/progression. Existing theory training on hold remains allowed; do not change Chunk 11's policy.
- A hold does not automatically cancel or reschedule an external DMT appointment. Preserve facts, expose hold warning prominently, block normal official progression and allow authorized staff to record actual external cancellation/history. Resume/activate using existing lifecycle service before normal future progression. Do not use exam commands as shortcuts to resume an application.
- Terminal lifecycle transitions remain governed by existing application/financial closure. Preserve exams and source evidence, allow existing downstream closure policy to consider unresolved appointments; report unresolved external appointments for staff review rather than manufacture a DMT cancellation. Do not alter the existing application closure/financial balance policy without review. Any necessary local follow-up flag must distinguish school closure from actual appointment cancellation.
- Finalized applications are excluded from the ordinary written-tests work queue even if an external appointment remains unresolved. Expose a warning within the application/history or existing closure review surface. Do not silently lose historical evidence or revive a cancelled appointment if an application is later reopened under a supported process.
- Changes to class coverage, dates, applicability or medical status invalidate only affected current eligibility reviews according to existing fingerprint/version rules; preserve scheduling-time acknowledgements. Do not automatically complete/activate other stages on pass.

## 9. Chunk 12F — Administrative workspace and application UI contracts

### 9.1 Navigation and scope

```text
Examinations
├── Written Tests
└── Practical Tests (future Chunk 15; do not implement now)
```

Use permission-based visibility and existing branch switcher. No personal examiner/trainer workspace and no shared exam session list. Backend supports the written-tests list/read and mutation contracts; the tenant frontend implements the actual pages. Continue using the existing application Stages accordion rather than a separate written-test tab.

### 9.2 Written Tests list — open applications only

The administrative page is an operational **application-level** list, not an unbounded historical attempt list. Enforce the open application status filter in the backend query, not frontend filtering after pagination. Include only `DRAFT`, `ACTIVE`, `ON_HOLD` with applicable written-test stage or unresolved conditional applicability. Exclude exempt/not-required stages from the default operational queue. Do not expose a toggle that loads finalized applications into this V1 queue. All history remains accessible through the authorized individual application.

Return one row per relevant open application, with effective written-stage state and current/latest relevant appointment summary. Joining many attempts must not duplicate rows or distort counts. Support server-side pagination, stable sort, search and date filters. Expose counts by view with the same branch/application scope. Apply search over only authorized records, using existing name/application-number/customer lookup conventions; do not expose identity numbers unnecessarily. Date filters must have clear semantics (e.g. relevant appointment date; unscheduled has no date), and must not silently omit undated items in a view that promises to show them.

| Queue / filter | Definition |
| --- | --- |
| Upcoming | Current SCHEDULED appointment not yet elapsed; includes on-hold warning if applicable |
| Awaiting results / attendance | AWAITING_RESULT or elapsed SCHEDULED appointment with attendance unrecorded (distinguish substatus) |
| Needs follow-up | Latest relevant outcome FAILED or ABSENT, no newer unresolved appointment and no valid pass |
| Not scheduled | Applicable exam, no unresolved appointment, no valid pass and no failure/absence requiring follow-up; includes cancelled-only history |
| Passed | Effective valid written pass on an open application |
| Needs confirmation | Unresolved conditional applicability/coverage requiring review; show distinct blocking state, may be a filter within Not scheduled/All |
| All | All relevant open applications, each once |

Use deterministic precedence to ensure a current unresolved appointment is not also classified as needing reattempt; cancelled-only/failed-then-cancelled histories should still reflect the latest unresolved follow-up need rather than lose prior fail/absence. If a correction produces a conflict, surface a review state rather than an inconsistent Passed/Upcoming pair. For summary counters, define whether categories overlap and keep semantics consistent; prefer exclusive operational queue classification with a separate lifecycle/hold badge. Date passing does not create an ABSENT result or mutate database status automatically.

Suggested response fields: application ID/number, permitted applicant name/photo reference, branch, application type/version label, application lifecycle, written-test applicability/progress, theory training readiness summary, appointment ID/date/time/location/reference/status/result, next required action, counts, fee summary if authorized, hold/conditional/review flags, and allowed actions computed consistently with backend guards. Do not return sensitive clinical details, document downloads or complete financial history in every list row. Use existing pagination response conventions and avoid N+1 queries.

Staff should be able to record results, reschedule, cancel and review failures from this page when authorized. All operations use exactly the same service as application-level actions. DRAFT/ON_HOLD appear for coordination but the normal scheduling/progression buttons are disabled; historical correction remains a distinct permissioned action.

### 9.3 Licence application Stages accordion

Reuse the existing `ApplicationStageCard` and stage component mapping. Collapsed view: applicability, status, next examination date or last outcome, concise follow-up/hold warning. Expanded view: readiness, upcoming appointment, attended/failed/absent counters, paginated attempt history, result/fee links, and actions permitted by lifecycle and RBAC. Do not load entire attempt histories for every collapsed stage. Use lazy detail fetch and existing query hooks/invalidation conventions.

For exempt or conditional stages, show the configured reason/status and confirmation action where supported. Do not display an exempt stage as passed or include it incorrectly in completion denominator. Use existing stage progress calculation. A newly added class covered by the valid pass leaves the written stage completed; show separate future permit/medical coverage review in the appropriate stage.

Suggested forms: individual examination scheduling dialog with readiness preview and explicit warning acknowledgement; record attendance/result dialog with optional score and notes; for failed result only, optional further training and optional fee amount/price preview if actor has the associated permissions. Show exact current/revised package price and balance from backend calculator, not independent frontend arithmetic as authority. After a fee is agreed, cash collection uses existing Payments UI. Reschedule/cancel/correct forms require reason. Never label an appointment as a DMT booking confirmed by the system.

### 9.4 QR applicant lookup

Reuse the application-specific Student Training ID and secure QR resolution service from Chunk 9F. Draft cards are valid identifiers too. For the Written Tests page, scanning resolves the authorized application and outstanding examination/appropriate summary, not an attendance action. No dedicated DMT attendance scanner or examiner workspace.

Validate authentication, tenant access, selected/authorized branch, application scope and read permission. Avoid unrestricted global scan lookup or leaking personal data about other tenants/branches. Manual application-number/customer search is always available. A scan cannot create an appointment, mark attendance, record a result, activate/resume an application or charge a fee. Use separate explicit mutations for these actions. If a scanned applicant is finalized/exempt, show appropriate minimal status/history only where authorized; do not inject them into the open-application queue.

### 9.5 Frontend architecture contract

Use existing tenant Next.js BFF (`/api/proxy/...`) to NestJS; no direct browser access to backend tokens or database. Derive tenant/branch authorization from authenticated backend context and validated `X-Branch-Id`, never a client-provided ownership field. Use existing TanStack Query hooks, shadcn components, RHF/Zod forms, list pagination and error conventions. Backend returns stable domain error codes and structured warnings; frontend renders actionable messages and never overrides authoritative validations. Invalidate relevant examination list/detail, application stage/overview, theory follow-up (if reopened), financial summary/history (if revised) and eligibility review caches after mutation. Avoid exposing unnecessary sensitive data to trainers or ordinary read-only users.

## 10. Suggested API contract

Adapt route names, DTOs, HTTP methods and pagination wrappers to repository conventions; these routes describe capabilities, not mandatory literal paths. Avoid conflicting dynamic routes (e.g. `follow-ups` vs `:attemptId`). Both application-level and global administrative paths must share the same business services.

```http
# Operational list, open applications only
GET  /tenant/written-tests
GET  /tenant/written-tests/follow-ups  # optional filtered view of same query service
GET  /tenant/written-tests/:attemptId

# Individual application stage
GET  /tenant/licence-applications/:applicationId/written-tests
GET  /tenant/licence-applications/:applicationId/written-tests/readiness
POST /tenant/licence-applications/:applicationId/written-tests

# Appointment / outcome commands
POST /tenant/written-tests/:attemptId/reschedule
POST /tenant/written-tests/:attemptId/cancel
POST /tenant/written-tests/:attemptId/record-attendance
POST /tenant/written-tests/:attemptId/record-result
POST /tenant/written-tests/:attemptId/correct-result
POST /tenant/written-tests/:attemptId/correct-appointment

# Fee confirmation (optional later action)
POST /tenant/written-tests/:attemptId/re-examination-fee

# If safely supported: privileged historical evidence recording
POST /tenant/licence-applications/:applicationId/written-tests/historical-record
```

Reuse existing QR lookup API; add a scoped resolver only if needed. No `/bulk-schedule`, shared exam session or batch endpoint. No government integration endpoint. A generic PATCH, if already conventional, must only expose permitted clerical fields with guards and audit; not unrestricted state, result or actor edits.

Conceptual command payloads:

```ts
ScheduleWrittenTestDto {
  scheduledDate: string
  scheduledTime?: string
  examinationLocation?: string
  examinationLanguage?: string
  examinationMethod?: string
  examinationReference?: string
  notes?: string
  acknowledgedWarningCodes?: string[]
  expectedReadinessFingerprint?: string
  commandId?: string // existing idempotency pattern
}

RecordWrittenTestResultDto {
  actualExaminationDate: string
  result: 'PASSED' | 'FAILED'
  score?: number
  maximumScore?: number
  resultReference?: string
  notes?: string
  reopenTheoryTraining?: { reason: string }
  reExaminationFee?: {
    additionalFee: string
    expectedPackageRevisionId: string
    notes?: string
  }
  expectedVersion?: string
  commandId?: string
}
```

`record-attendance` accepts ATTENDED (with actual date) or ABSENT, optional relevant notes and expected revision. For ATTENDED without official result, transition to AWAITING_RESULT. `record-result` accepts only PASSED/FAILED and may combine attendance from SCHEDULED. Reject training reopening/fee options with PASSED and reject results on non-attended evidence unless the command validly records attendance simultaneously. Record actual facts, not client-generated authorization flags. Derive actor IDs and server timestamps. Return effective attempt, application stage summary, applicable warning/review status, and financial summary only if authorized/affected. Error responses must use project conventions without leaking inaccessible record existence.

Potential domain error codes (adapt to existing naming): `WRITTEN_TEST_NOT_APPLICABLE`, `WRITTEN_TEST_REQUIREMENT_UNRESOLVED`, `APPLICATION_NOT_ACTIVE_FOR_EXAM`, `UNRESOLVED_WRITTEN_TEST_EXISTS`, `WRITTEN_TEST_ALREADY_PASSED`, `EXAM_READINESS_ACKNOWLEDGEMENT_REQUIRED`, `EXAM_READINESS_CHANGED`, `INVALID_WRITTEN_TEST_TRANSITION`, `EXAM_EVENT_IN_FUTURE`, `WRITTEN_TEST_FEE_ALREADY_RECORDED`, `PACKAGE_PRICE_REVISION_CONFLICT`, `EXAM_RESULT_REQUIRES_REVIEW`, `CONCURRENT_MODIFICATION`. Use existing not-found/forbidden policy for tenant/branch violations.

## 11. Authorization, isolation and privacy

Use existing permission catalogue and tenant-access enforcement. Potential actions: `WRITTEN_TEST_READ`, `WRITTEN_TEST_SCHEDULE`, `WRITTEN_TEST_UPDATE`, `WRITTEN_TEST_CANCEL`, `WRITTEN_TEST_RECORD_ATTENDANCE`, `WRITTEN_TEST_RECORD_RESULT`, `WRITTEN_TEST_CORRECT_RESULT` and restricted historical recording. Reuse existing package price revision and theory stage reopening permissions rather than inventing weaker equivalents. Grant appropriate defaults to front desk/branch management/admin according to existing RBAC conventions, not hardcoded role names. Instructor/theory trainer role alone does not confer authority to modify an official examination result or charge a fee.

- Every query and mutation is tenant-scoped, branch-authorized, permission-checked, and guarded by existing TenantAccess rules. Resolve application/attempt relationship on server, including nested route consistency. Filter counts and list rows before pagination.
- Reject mismatched tenant, branch, application, stage, linked financial revision, predecessor attempt and class reference. Do not trust supplied owner IDs, status, actor, current price or computed balance.
- Protect both QR and manual search; a QR is an opaque identifier, not authentication. Avoid log output of full NIC/passport, raw scan tokens, clinical details or confidential document paths. Use minimal operational information and existing private storage if optional evidence is supported; no new certificate upload mechanism needed.
- Permission for reading exam results does not imply finance permission. Limit fee details, payment amounts and actors to authorized financial views; combined commands validate all selected actions before persistence. Use existing audit access restrictions.
- Do not access DMT systems or create government records; official appointment/result entered by school staff is recorded evidence, not independently verified DMT confirmation unless the source supports it.

## 12. Transactions, concurrency and audit

Use application aggregate lock/version strategy compatible with Chunk 9C class amendments/financial closure and Chunk 11 stage updates. Establish consistent lock order with architecture review to avoid deadlocks. Schedule/reschedule, result recording, correction, fee application and stage transition must not leave partially applied state. Within each write transaction recheck lifecycle, applicability, unresolved attempt/pass invariants, relevant readiness fingerprint, version and selected action permissions. Synchronize with class amendment, hold/finalization, reopening and concurrent price revision. Use DB constraints for unresolved appointments, sequence uniqueness and ordinary fee source uniqueness. Retry transient conflicts according to existing policy; report actionable stale review/version errors, not raw Prisma/SQL errors.

Audit business events using established infrastructure. Examples:

```text
WRITTEN_TEST_SCHEDULED
WRITTEN_TEST_READINESS_ACKNOWLEDGED
WRITTEN_TEST_APPOINTMENT_CORRECTED
WRITTEN_TEST_RESCHEDULED
WRITTEN_TEST_CANCELLED
WRITTEN_TEST_ATTENDANCE_RECORDED
WRITTEN_TEST_ABSENCE_RECORDED
WRITTEN_TEST_PASSED
WRITTEN_TEST_FAILED
WRITTEN_TEST_RESULT_CORRECTED
WRITTEN_TEST_HISTORICAL_RESULT_RECORDED
WRITTEN_TEST_STAGE_COMPLETED / existing stage transition event
THEORY_TRAINING_REOPENED / existing event
PACKAGE_PRICE_REVISED / existing event with structured re-exam reason
WRITTEN_TEST_FINANCIAL_REVIEW_REQUIRED (if supported)
```

Record actor, server timestamp, tenant, branch, application, attempt, old/new values where applicable, reason, command/correlation ID and selected linked actions. Avoid duplicate semantic audit events where existing services already record them. Transactional audit or existing reliable outbox must preserve causality and avoid duplicate events on retries. Do not allow silent historical overwrite/delete. Corrections preserve previous official result and commercial history. For affected projections, use a deterministic rebuild/reconciliation approach consistent with existing architecture.

## 13. Reporting foundation (not dashboard implementation)

Ensure persisted records support later metrics without changing domain semantics:

- Total appointments and attended exams (distinct; exclude absence/cancellation from attended attempts).
- Exam pass rate = passed / (passed + failed), based on effective resolved attended results, with awaiting results excluded.
- First attended-exam pass rate per applicant/application, ignoring cancelled/absent appointments; define denominator and period explicitly when implementing analytics.
- Absence rate based on resolved attendance (attended + absent), excluding cancellations and unresolved attendance; do not equate absent with failed.
- Applicants awaiting re-examination (failed/absent and no new unresolved appointment, no applicable valid pass), using open-application scope for work queues.
- Time between appointments, branch/application-type performance and association with theory training completion.
- Re-examination price revision totals and actual receipts as separate metrics; distinguish agreed price increases from cash collected and government pass-through fees. Do not assume a receipt pays a specific charge unless the existing ledger explicitly allocates it.

Historical reporting may later include finalized applications with proper permission/date filters; the operational list in Chunk 12F must not. No analytics dashboards or new financial reporting subsystem in this chunk.

## 14. Testing and acceptance criteria

Use the established Jest/unit/integration/e2e conventions, real PostgreSQL tests for database constraints/transactions where supported, and repository mocks only for appropriate unit tests. Include positive/negative permission cases, concurrent operations and tenant isolation. Verify migrations and regression suites for Chunks 9–11.

### 12A — Core

- [ ] Applicable active application can own multiple independent attempts over its lifetime, with stable sequence and historical records.
- [ ] Same DMT date/time/location for separate applicants is allowed; no session/batch entity or bulk scheduling endpoint exists.
- [ ] Resolved applicability is sourced from pinned configuration; exempt and unresolved conditional cases cannot create normal attempts. Exemption is not a pass.
- [ ] State/result combinations are valid; absence/cancellation do not count as attended exams.
- [ ] Unresolved-attempt database invariant and sequence uniqueness work under concurrent creation; tenant/branch/parent consistency enforced.
- [ ] Migrations do not manufacture legacy results, staff IDs, dates or fees.

### 12B — Scheduling and readiness

- [ ] ACTIVE can schedule; DRAFT, ON_HOLD and finalized blocked from normal scheduling; DRAFT/ON_HOLD still visible in applicable administrative queue.
- [ ] Incomplete applicable theory training requires explicit current acknowledgement, then permits appointment recording. Missing/stale acknowledgement rejected. Exempt theory does not create spurious warning.
- [ ] Missing documents, medical uncertainty, configured age/holding-period rules and unknown dates surface correctly; no false clearance; outstanding payments alone do not block recording.
- [ ] Current readiness is reevaluated inside mutation; review uses correct configured event date, not server creation date.
- [ ] Date-only and optional time/location/reference/score supported; civil dates do not drift across timezone boundaries.
- [ ] Reschedule cancels old and creates linked new atomically; rollback retains old on failure. Cancellation reason/actor retained. Clerical correction does not fabricate cancellation.
- [ ] AWAITING_RESULT cannot be ordinarily cancelled to bypass pending result; a second appointment is rejected until resolution.

### 12C — Results and history

- [ ] Attendance -> awaiting result -> PASSED/FAILED, and combined result recording, work with appropriate actual date and actor attribution.
- [ ] Explicit ABSENT preserves nonattendance; no automatic absence from past appointment. Future attendance/results rejected; inconsistent scores/status rejected.
- [ ] PASSED completes written stage, blocks ordinary new appointment; FAILED/ABSENT allow subsequent eligible appointment without closing application.
- [ ] Privileged corrections preserve prior values, update effective evidence and guard downstream consistency; correcting a pass does not silently revoke permit/close/reopen case.
- [ ] Hold/finalization does not silently cancel an external appointment; historical evidence path, where supported, cannot authorize new official progression or fabricate missing facts.
- [ ] Appointment count, attended count, passed/failed/absent/cancelled counts correct after corrections and repeated commands.

### 12D — Financial integration

- [ ] Failed result without fee leaves package and payments unchanged. No automatic charge for absence/cancellation, failure, scheduling or retry.
- [ ] Initial LKR 25,000, paid 15,000, fee 500 produces new total 25,500, paid still 15,000, outstanding 10,500. Subsequent actual receipt 500 reduces outstanding to 10,000.
- [ ] Original agreement/revision history preserved; structured fee reason and same-application failed-attempt link recorded with staff attribution.
- [ ] Later fee confirmation supported on eligible open case. Invalid amount, wrong currency, stale price, uninitialized agreement, wrong attempt, finalized case or non-failed outcome rejected under applicable rules.
- [ ] Two concurrent requests/retries for same failed attempt cannot create duplicate fee. Separate failed attempts may each have a fee. Result-only permission cannot revise price; combined action requires both permissions.
- [ ] Combined failure/fee transaction rolls back on failure; no phantom receipt, stage mutation or audit success. Correcting failed to passed flags fee review; no automatic refund/reversal.

### 12E — Workflow and future class entitlement contract

- [ ] Failed result does not automatically reopen theory stage; explicit permitted reason uses existing reopening cycle; prior sufficient outcome cannot complete new cycle.
- [ ] Official pass with incomplete theory leaves training evidence unchanged. No automatic activation or permit issuance.
- [ ] Add a compatible class after valid pass via existing amendment service: preserve passed result, written stage, original exam date/history; review medical/permit separately and preserve price revision.
- [ ] Withdrawal preserves history; unsupported cross-type/coverage exception gets explicit review rather than automatic reset or blanket clearance.
- [ ] Future handoff clearly supports independent actual permit entitlement dates per class: A/B 2026-12-10 -> 2027-03-10; B1 2026-12-17 -> 2027-03-17 by waiting period alone. No permit tables or trial engine implemented in this chunk.
- [ ] Existing class-amendment, eligibility acknowledgements, payment/closure and theory training regression tests pass.

### 12F — Workspace, privacy and authorization

- [ ] Branch-scoped list includes applicable/conditional DRAFT, ACTIVE, ON_HOLD only; all finalized and exempt cases excluded from ordinary work queue; individual history remains accessible under authorization.
- [ ] One row per application, correct stable pagination/search/filters/counts, overdue attendance distinguished from absence, failed/absent without new booking appear for follow-up; new booking clears corresponding follow-up.
- [ ] On-hold warning and blocked normal actions, no data leakage from list counts, QR, manual search, linked fees or nested routes.
- [ ] QR resolves application only, including draft ID; scanning twice does not create attendance/results/fees. Unauthorized or cross-tenant/branch scan rejected safely.
- [ ] Stage summary and detail endpoints support accordion lazy fetch; authoritative progress and allowed actions consistent with admin workspace.
- [ ] Permissions, audit/correction history, transaction rollback and concurrent result/price/class/lifecycle changes covered. No raw sensitive data or tokens in logs.

## 15. Delivery order and verification

| Subchunk | Deliverables |
| --- | --- |
| 12A | Attempt schema/migration, repository and core state invariants, application/stage linkage |
| 12B | Individual scheduling, readiness preview/acknowledgements, cancellation/reschedule/correction |
| 12C | Attendance and official result recording, reattempt history, privileged corrections |
| 12D | Failed-attempt fee using existing financial service, traceability, idempotency and tests |
| 12E | Stage progression, optional theory reopening, class amendments and lifecycle integration; permit handoff |
| 12F | Open-application list/follow-ups, detail/QR contract, permission/audit integration and final verification |

At each subchunk, report files/migrations changed, implemented routes/DTOs, domain invariants, permission additions, tests run and outcomes, known gaps or assumptions. Verify exact money calculations, enum mappings and database constraints against actual schema, not pseudocode. Do not implement frontend in the backend repository unless explicitly requested. Document frontend integration contracts and migration/permission seeding changes for the tenant app agent. If current repository implementation differs significantly from the plan, consult architecture-reviewer and explain the minimal adaptation.

## 16. Explicitly out of scope

- Shared examination sessions, examination batches, group/bulk scheduling and group coordination/transportation.
- Direct DMT booking, availability or result retrieval integration; actual examination administration or invigilation.
- Mock exams, question banks, automatic marking, pass marks or automated statutory attempt caps/reattempt intervals without confirmed rules.
- New additional-charge ledger, automatic re-exam fee, automatic cash receipt or refund; government pass-through accounting/remittance subsystem.
- Issuing learner permits, permit record persistence, practical test eligibility engine, practical exam scheduling, practical training or actual licence issuance.
- Separate examiner workspace, dedicated DMT attendance scanner, automatic reminders and analytics dashboards.
- Reimplementation of existing application, customer, medical, financial, theory training, regulatory configuration, eligibility or QR subsystems.

## 17. Definition of done

Chunk 12 is complete when authorized school staff can individually record confirmed external DMT written exam appointments for active applicable applications, acknowledge school-readiness warnings without conflating them with official clearance, preserve all attendance/results/reattempts, optionally revise package prices for failed attempts exactly once per failure, and see accurate written-stage progress in the application and open-case administrative workspace. Class amendments within valid written-result scope must preserve the pass, and future learner permit handling must be able to distinguish entitlement dates per class. All changes must retain tenant/branch isolation, existing financial integrity, explicit actor attribution, audit history and documented limitations.

Next feature: **Chunk 13 — Learner Permit** (actual issue/expiry, entitlement dates per class, coverage changes and independent practical-test waiting periods). Do not implement Chunk 13 until separately instructed.
