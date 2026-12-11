# Chunk 11 — Written Test Training (Theory Training)

## Backend implementation brief for `backend-dev`

**Project:** DrivingSchoolHQ — NestJS backend API  
**Prerequisites:** Chunks 9A–9F (licence application foundation) and the Chunk 10 medical/stage integration patterns. Inspect the current repository to confirm actual implementation status.  
**Objective:** Enable driving schools to create shared written-test training sessions, assign trainers and applicants, conduct sessions, record attendance using Student Training ID QR codes or manual lookup, capture individual feedback, and maintain accurate application-stage progress.  
**Scope:** Chunks 11A–11F. The frontend integration contract is included; the backend agent implements the supporting backend functionality, not the tenant UI unless separately instructed.

---

## 1. Instructions to the implementation agent

- Read the repository's `AGENT.md` / `CLAUDE.md`, relevant architecture documentation, and current code before implementation.
- Use the applicable skills: `backend-architecture`, `prisma-repositories`, `multi-tenancy-security`, `driving-school-domain`, `platform-saas`, `backend-testing`, and `backend-verification`.
- Follow existing modular-monolith conventions: controller → service/use case → repository interface/DI token → Prisma repository → PostgreSQL. Reuse the existing authorization, audit, validation, error handling, pagination, and transaction abstractions.
- Consult the `architecture-reviewer` agent for significant schema changes, concurrency guarantees, authorization design, and integration with the existing licence application lifecycle.
- Names, fields, route paths, and code snippets in this brief are conceptual; adapt them to the repository rather than creating duplicate abstractions.
- Do not reimplement completed licence application, customer, QR, financial, medical or regulatory configuration features. If the repository differs from this brief, identify the discrepancy and preserve the existing domain contracts except where an explicit product decision below supersedes them.
- Implement incrementally in the order 11A–11F. Run the relevant verification suite after each subchunk and report actual results, limitations, and deferred work.

## 2. Locked product decisions

The following decisions supersede earlier proposals for Chunk 11:

| Area | Required behaviour |
| --- | --- |
| Primary operational entity | Branch-owned training session; applicant participation is a separate record |
| Creation | Front desk or authorized higher-level staff creates future sessions before assigning applicants |
| Trainer | Optional at session creation; eligible active staff user, not necessarily an `InstructorProfile` |
| Reassignment | Allowed only while the session is `SCHEDULED`; never after start in this version |
| Start / complete session | **Only the currently assigned trainer** can perform either operation. No manager/admin bypass or substitute performer |
| Unavailable trainer | Authorized staff must change the assignment before the session starts |
| Applicant scheduling | From application Stages tab using an upcoming-session dropdown, or from the administrative session roster |
| Application lifecycle | `DRAFT`, `ACTIVE`, and `ON_HOLD` can participate in theory training; finalized applications cannot enrol |
| Hold restriction | `ON_HOLD` does not prevent theory training; future official DMT exam/trial modules must not permit sitting an exam/trial while on hold |
| Student Training ID | Application-specific QR ID is now available for draft applications too; do not require activation to scan a valid training ID |
| Session capacity | Soft limit; allow enrolment beyond capacity after explicit acknowledgement, with audit attribution |
| Attendance | QR scan and manual attendance supported in this chunk |
| Individual result | `SUFFICIENT` or `MORE_TRAINING_REQUIRED`, with a nonblank feedback note for either outcome |
| Absence | Preserve the old attendance record and schedule a new session/participation |
| Session completion | Resolve every participant's attendance; outstanding individual feedback may be recorded later |
| Stage completion | Explicit sufficient-training outcome in the current progression cycle; not number of sessions attended |
| Navigation | `Trainings` → `Written Test Training`, `My Written Test Sessions`; practical equivalents are future scope |
| Application UI | Reuse the existing Stages accordion; no separate theory tab in the licence application |
| Payments | Existing application package/payment domain only; no separate training charge or payment prerequisite |

The strict trainer-only start/complete rule is a domain invariant, not merely a role permission or frontend button visibility rule. Tenant administrators and branch managers are not exempt. A staff user with an administrative role may start/complete a session only when they are also the assigned eligible trainer and hold the appropriate action permission.

**Known V1 operational limitation:** If the assigned trainer becomes unavailable after starting a session, another staff member cannot take over or complete it on their behalf. This is deliberately accepted for the current version. Do not implement emergency reassignment, proxy completion, or a hidden administrative bypass. Surface the unresolved session for operational attention; any recovery workflow is a future product decision.

## 3. Domain overview and boundaries

Written test training is school-provided theory instruction. It is distinct from the official DMT written examination (`WRITTEN_TEST`), which will be implemented in Chunk 12. Theory training completion must never be treated as an official examination pass or DMT eligibility determination.

```text
Tenant
└── Branch
    └── TheoryTrainingSession[]
        ├── assigned trainer (TenantUser, optional until start)
        └── TheoryTrainingParticipant[]
            ├── LicenceApplication
            ├── ApplicationStage (THEORY_TRAINING)
            ├── attendance and timestamps
            ├── training outcome and feedback
            └── enrolment / rescheduling history
```

A session can exist with no applicants and no trainer. A session may have one participant or many. An application may participate in many sessions across its lifecycle, but must not have duplicate/overlapping active bookings. Do not create an independent physical session for each member of a shared class.

Reuse the existing `LicenceApplication`, `ApplicantSnapshot`, `ApplicationStage`, `TenantUser`, tenant/branch authorization, stage applicability, QR identifier, and audit infrastructure. No separate customer-level training state, trainer profile, financial ledger, or generic workflow engine is required.

Theory training is application-level (not per vehicle class). Practical training is a later module with vehicle, class, permit, instructor qualification and odometer concerns. Reuse architectural patterns later, but do not prematurely unify theory and practical training in a generic session schema.

---

## 4. Chunk 11A — Training Session Management

### 4.1 Conceptual entity

```ts
TheoryTrainingSession {
  id
  tenantId
  branchId
  title?
  scheduledStartAt
  scheduledEndAt
  actualStartAt?
  actualEndAt?
  trainerUserId?
  capacity?
  language?
  location?
  notes?
  status
  createdByUserId
  startedByUserId?
  completedByUserId?
  cancelledByUserId?
  cancelledAt?
  cancellationReason?
  createdAt
  updatedAt
}
```

Use the existing language catalogue where appropriate; optional session language (e.g. Sinhala, Tamil, English) helps staff select a suitable class. Location/classroom is descriptive text unless an existing location entity already fits. Capacity is an optional positive integer, not a hard occupancy constraint. Do not default missing capacity to zero.

`tenantId`, `branchId`, staff actor IDs, and timestamps for actions must come from trusted backend context, not arbitrary client values. Tenant-scoped sessions belong to a single operational branch. Derive branch from validated branch context on create; do not implement branch transfers in V1.

### 4.2 Session lifecycle

```ts
enum TheoryTrainingSessionStatus {
  SCHEDULED
  IN_PROGRESS
  COMPLETED
  CANCELLED
}
```

| From | To | Operation | Actor |
| --- | --- | --- | --- |
| — | SCHEDULED | Create future session | Authorized administrative staff |
| SCHEDULED | SCHEDULED | Edit, reschedule, assign/reassign trainer | Authorized administrative staff |
| SCHEDULED | IN_PROGRESS | Start | Assigned eligible trainer only |
| IN_PROGRESS | COMPLETED | Complete | Assigned eligible trainer only |
| SCHEDULED | CANCELLED | Cancel with reason | Authorized administrative staff |

No ordinary transition out of `COMPLETED` or `CANCELLED`. In-progress cancellation/reassignment and force-completion are out of scope. Do not expose arbitrary status mutation via a generic PATCH endpoint. Session start/end commands will be implemented in 11D; the schema and transition constraints should be established now.

### 4.3 Scheduling and updates

- Create future sessions with required scheduled start and end timestamps (`start < end`). Support optional title, trainer, language, classroom/location, capacity and notes.
- Store absolute timestamps consistently with repository conventions (prefer UTC instants); interpret/display local scheduling dates using `Asia/Colombo` or the established branch timezone. Do not use browser-local time as the business date authority.
- Allow multiple sessions in one branch to overlap if they do not conflict on assigned trainer or applicants. No classroom-resource reservation engine in V1.
- Ordinary edits and schedule changes are permitted only in `SCHEDULED`. Preserve historical schedule changes in audit.
- Changing the session schedule must validate the assigned trainer and every non-cancelled enrolled participant against existing bookings, atomically. Reject conflicts with actionable error details scoped to caller permissions.
- Allow capacity reductions even if current enrolment exceeds the new soft limit; require an explicit warning acknowledgement for the administrative reduction and audit it. This is a recommended consistency safeguard, not a physical occupancy authorization.
- List sessions by authorized branch, date range, status, trainer (including unassigned), and capacity condition. Support pagination, deterministic sorting and lightweight counts. Distinguish overdue scheduled sessions from future sessions; do not silently mark overdue sessions completed or absent.
- Cancelling a scheduled session requires a reason; atomically cancel outstanding participant bookings and retain all historical records. Affected applicants remain eligible to rebook if their application/stage allows it.

### 4.4 Administrative read model

Return session ID, title, schedule, actual times when present, branch, trainer summary, status, capacity, enrolled count, attendance counts, pending-feedback count and capacity flags. Compute counts from source records or transactionally maintained projections; cancelled bookings do not consume capacity. Avoid returning full rosters or private applicant data in session-list rows.

## 5. Chunk 11B — Trainer Assignment

### 5.1 Trainer eligibility

A theory trainer is an active tenant staff user with the required theory-training execution permission and access to the session's branch. A practical `InstructorProfile` is not required. Reuse current staff eligibility and role/permission services; do not create another account or hardcode a trainer role. Staff with multiple roles may be both administrators and trainers.

Provide an authorized eligible-trainer lookup for the assignment dropdown. Include display name and relevant branch scope; do not expose unrelated staff data.

### 5.2 Assignment and reassignment

- Creating a session without a trainer is valid; participants can be enrolled before a trainer is assigned.
- Administrative staff may assign, replace or remove the trainer while the session is `SCHEDULED`. Audit prior/new trainer, actor, timestamp, and reason for changes (require reason for replacement/removal; initial assignment reason optional).
- Check active account, tenant, branch authorization and execution permission. Reject assignment to a trainer with overlapping scheduled/in-progress theory sessions, including conflicts across branches in the same tenant where applicable.
- Treat adjacent intervals as non-overlapping (`[start, end)`). Ignore cancelled/completed sessions for ordinary future scheduling checks.
- For this chunk, check theory-session conflicts; do not build the future unified theory/practical scheduling engine. If existing availability services can be safely reused, prefer them without introducing unrelated dependencies.
- Require a valid assigned trainer before starting. An unassigned session cannot start, even for an administrator.
- **Do not permit trainer reassignment or removal once the session is `IN_PROGRESS`, `COMPLETED`, or `CANCELLED`.** Enforce this in service/repository mutation paths, including generic session updates, not only the assignment endpoint.
- Preserve assigned trainer, actual start actor and actual completion actor separately. Normal operation requires the latter two to match the trainer. Do not allow corrections to these actor IDs.

### 5.3 Personal workspace scope

`My Written Test Sessions` must query the trainer from authenticated tenant-user context, not from a user-provided trainer ID. Apply tenant, current/authorized branch and assignment filters; support date/status filters and pagination. A trainer with additional administrative permissions may see other sessions through the administrative page, but the personal list remains assigned-to-self only.

If a scheduled session is reassigned, remove it from the former trainer's personal list and include it in the new trainer's list. A stale frontend must not retain authority to start a reassigned session.

---

## 6. Chunk 11C — Applicant Enrolment

### 6.1 Participant entity

```ts
TheoryTrainingParticipant {
  id
  tenantId
  sessionId
  licenceApplicationId
  applicationStageId
  // Optional internal cycle reference, if not already supported by stages
  trainingCycleId?
  attendanceStatus
  attendedAt?
  attendanceSource? // QR or MANUAL
  trainingOutcome?
  feedback?
  enrolledByUserId
  enrolledAt
  attendanceRecordedByUserId?
  attendanceRecordedAt?
  outcomeRecordedByUserId?
  outcomeRecordedAt?
  cancelledByUserId?
  cancelledAt?
  cancellationReason?
  absenceNotes?
  rescheduledFromParticipantId?
  createdAt
  updatedAt
}
```

Use existing actor/field naming conventions. A participation row represents one application assigned to one physical session. Keep historical rows, including absences, cancellations and completed outcomes. Do not duplicate applicant identity information; use the application snapshot for authorized roster displays.

```ts
enum TheoryTrainingAttendanceStatus {
  PENDING
  ATTENDED
  ABSENT
  CANCELLED
}
enum TheoryTrainingOutcome {
  SUFFICIENT
  MORE_TRAINING_REQUIRED
}
```

`trainingOutcome` is nullable and independent from attendance. Only an attended participant can receive a training outcome. Store the feedback with the outcome, not as a separate clinical/test assessment record.

### 6.2 Eligible applications

- Existing application in the same tenant and branch; use the application's operational branch, not a customer's original registration branch.
- Application lifecycle is `DRAFT`, `ACTIVE`, or `ON_HOLD`. Reject new enrolment in `COMPLETED`, `CANCELLED`, `REJECTED`, `ABANDONED` or equivalent finalized states.
- `ON_HOLD` is explicitly allowed for theory training, attendance and outcomes. Do not require resuming first or cancel bookings on hold. This differs from future official DMT examination/trial execution, which must reject on-hold applications.
- Require resolved `THEORY_TRAINING` applicability for the application. Written test required normally means applicable theory training; use actual pinned/resolved stage configuration rather than hardcoded application-type names. Exempt/not-required theory training is not bookable unless explicitly configured as optional school training. Unresolved conditional applicability is not implicitly eligible; use existing resolution flow.
- No prerequisite of full payment, advance payment, complete document checklist, medical-stage completion, active application, or minimum official examination age for theory lessons.
- Completed theory training: require explicit reopening for further required training. If supporting explicitly retained supplemental practice bookings, keep them distinct from the current completion cycle; never implicitly reopen or regress a completed stage just because an extra booking exists.
- Do not automatically activate a draft because theory training was attended/completed.

### 6.3 Enrolment entry points

**From an application:** Provide a lightweight endpoint returning future `SCHEDULED` theory sessions in the application's branch for an upcoming-session dropdown. Include scheduled date/time, trainer (or unassigned), language, capacity and enrolled count/full indicator. Staff selects an existing session; if none are suitable, create a session first and return with that session selected. Do not create duplicate physical sessions automatically.

**From an administrative session detail:** Provide eligible-application search with pagination and individual or bulk enrolment. Search by application number, customer name, customer number, NIC or passport only through authorized existing lookup services. Return minimum roster/selection data; avoid exposing unnecessary identity or financial/medical details.

Both entry points must use the same enrolment use case. Normal enrolment targets an upcoming `SCHEDULED` session; authorized walk-ins during `IN_PROGRESS` are handled separately (11D). No enrolment into completed/cancelled sessions. Overdue scheduled sessions should be rescheduled before normal enrolment.

### 6.4 Capacity — warning and acknowledgement, not rejection

For a configured capacity of 20, enrolling the 21st participant must be possible. The frontend prompts:

> This session is full. Adding this applicant will result in 21 participants for a configured capacity of 20. Do you want to schedule anyway?

The backend must enforce acknowledgement. Do not depend on the frontend warning or trust client-reported enrolment counts.

Illustrative request:

```json
{
  "applicationId": "application-id",
  "acknowledgeCapacityExceeded": true
}
```

If acknowledgement is missing and the proposed final count exceeds capacity, return a structured domain conflict such as:

```json
{
  "code": "SESSION_CAPACITY_EXCEEDED",
  "capacity": 20,
  "currentParticipants": 20,
  "resultingParticipants": 21,
  "acknowledgementRequired": true
}
```

- Evaluate capacity using the actual non-cancelled bookings and the net change proposed by the request, including bulk enrolment and walk-ins.
- Recheck under the transaction's concurrency control. If the count reaches/exceeds capacity between dropdown load and submit, request acknowledgement before committing. Acknowledgement must be scoped to the particular requested enrolment/session and recorded with the actual counts; it is not a permanent bypass flag.
- Audit configured capacity, counts before/after, affected applications, authenticated actor and acknowledgement time. Reuse audit metadata instead of introducing a dedicated capacity override entity unless the repository requires one.
- A configured capacity is a soft scheduling target only. Never present this warning acknowledgement as permission to violate physical occupancy/safety restrictions.

### 6.5 Scheduling conflicts

Hard-reject duplicate live enrolment of the same application into the same session, overlapping live theory bookings for the same application, conflicting trainer assignments, cross-tenant/branch access, finalized applications, inapplicable stages, and invalid session states.

For historical cancelled bookings, choose a database-safe way to allow legitimate re-enrolment without erasing the cancellation (e.g. partial unique constraint for active rows plus new participation record). Do not make a cancelled row appear never to have existed. Repeated network retries must not create duplicates.

Allow booking multiple non-overlapping sessions if useful; do not infer a one-booking-per-application restriction from the existing one-open-application rule.

### 6.6 Cancellation, absence and rescheduling

- Cancellation before attendance is recorded requires a reason and actor attribution. Cancel only the selected participant booking, not the whole session.
- Pre-class reschedule: cancel original pending booking with reason and create a new participation, optionally linking via `rescheduledFromParticipantId`.
- After a no-show: retain `ABSENT`; create another booking. Do not rewrite the old date or convert the absence to cancellation.
- After `MORE_TRAINING_REQUIRED`: retain outcome/feedback; allow another session immediately or later.
- Rescheduling an existing pending booking should be atomic: validate target session, conflicts and capacity override before cancelling the source. On failure, retain the original booking.
- Do not reschedule a historical attended or absent row in place; preserve its original session association.
- Same-branch restriction applies in V1. Cross-branch theory training is deferred.

## 7. Chunk 11D — Trainer Workspace and Session Execution

### 7.1 Session detail and permitted actions

Both the administrative session page and the trainer workspace use the same session/roster domain services, with different access scopes and field projections. Return scheduled and actual times, branch, trainer, capacity, location, language, roster and attendance/feedback counts. Provide server-derived capabilities (e.g. `canStart`, `canComplete`, `canRecordAttendance`, `canRecordOutcome`, `canEnrolWalkIn`, `canAssignTrainer`) with actionable blocking reasons where appropriate. Capabilities are UI hints, never substitutes for checks on mutation endpoints.

### 7.2 Start session

`SCHEDULED → IN_PROGRESS` is an explicit command. Within a transaction:

1. Authenticate and authorize tenant access, branch access, and execution permission.
2. Load and lock/conditionally update the session. Confirm the assigned trainer is the authenticated user and remains eligible/active. No role bypass.
3. Validate `SCHEDULED` status and no other in-progress theory session for that trainer. Scheduled time is informational; do not force start exactly on the scheduled minute. Flag unusually early/late starts if useful rather than inventing a rigid time window.
4. Set `actualStartAt` from the server clock, `startedByUserId` from the authenticated actor, and status `IN_PROGRESS`.
5. Write the audit event atomically.

An unassigned session cannot start. If the assigned trainer is unavailable, staff must assign another eligible trainer while the session is still `SCHEDULED`. Concurrent reassignment and start commands must not both succeed on an inconsistent assignment. Retrying a successful start must not reset the actual start timestamp.

### 7.3 Attendance check-in

Normal attendance is recorded only for an in-progress session. Assigned trainers and authorized front-desk/administrative staff may record attendance; enforce the existing permission model and branch/assignment restrictions. This permission does **not** grant the ability to start or complete the session.

Support manual lookup and QR check-in through the same service. Manual lookup filters the selected session roster by name and application number; use minimal authorized applicant photo/name/number details from the snapshot. Allow a roster attendance action without scanning.

Transition `PENDING → ATTENDED` to capture actual attendance and server timestamps. Use `ABSENT` for an explicitly recorded no-show, not a missing value. `CANCELLED` is a separate historical state. Only allow normal attendance mutations on currently eligible, non-cancelled participants; historical corrections follow the audited correction flow below.

Record attendance source (`QR` or `MANUAL`), actor and timestamp, not raw QR secrets in audit logs. Attendance is a presence record, not an automatic training-sufficiency outcome or proof of official examination readiness. Do not infer exact individual learning duration from the attendance timestamp or from the session's actual duration.

### 7.4 QR attendance integration

Reuse the existing application-level opaque `scanIdentifier` and Student Training ID introduced in Chunk 9F. Do not create a new QR credential or encode NIC, passport, phone, medical data, or payment details into the QR.

**Updated product decision:** Student Training IDs are issued for draft applications as well. Do not add any activation requirement to QR resolution. Training actions still require an eligible application lifecycle (`DRAFT`, `ACTIVE`, `ON_HOLD`), applicable stage, valid session and authorized actor.

Illustrative scan command:

```http
POST /tenant/theory-training/sessions/:sessionId/scan
```

```json
{ "scanIdentifier": "opaque-application-scan-identifier" }
```

- Derive tenant/branch/actor from authenticated context. Validate session `IN_PROGRESS`, authorization to record attendance and roster membership before mutation.
- Resolve the opaque identifier using the existing secure application lookup service. A valid QR is an identifier, not authentication or permission to view any application.
- If already enrolled and `PENDING`, record attendance and return a minimal confirmation (application number, name, authorized photo, attendance state, timestamp).
- If already attended, return an idempotent `ALREADY_ATTENDED` result; do not duplicate attendance, reset check-in timestamp, or change feedback.
- If not enrolled but the application is within the caller's authorized scope and eligible, return `NOT_ENROLLED` and whether explicit walk-in enrolment is permitted. Do not automatically enrol or reveal unrelated details.
- For foreign-tenant, inaccessible or unknown identifiers, return a generic non-disclosing response following existing security conventions.
- Do not automatically reverse an absence or cancelled booking on scan; require an explicit authorized correction or valid walk-in enrolment as appropriate.
- Avoid logging raw tokens, rate-limit abusive lookups according to existing infrastructure, and preserve the server-side permission checks for every scan.

The frontend can offer continuous camera scanning with immediate success/already-attended feedback. The backend need not implement camera/device access; manual lookup always remains available, including where camera permission or connectivity is unavailable. Offline attendance sync is out of scope.

### 7.5 Walk-in applicants

Allow an authorized staff member to explicitly enrol an eligible walk-in into an in-progress session. They may then mark attendance as part of the same atomic command if requested. Do not require the participant to have been enrolled before the session began.

- Reuse enrolment validations, duplicate/overlap checks, capacity warning acknowledgement, tenant/branch scope and stage applicability.
- A trainer without enrolment permission cannot enrol a walk-in merely by scanning. Front desk can enrol instead.
- Use the actual current session state and time when validating conflicts. Prevent a walk-in from being enrolled in multiple simultaneously running sessions.
- Reject completed/cancelled sessions and finalized applications. Audit the enrolment and attendance actions separately or in a single attributable composite audit event.

### 7.6 Complete session

`IN_PROGRESS → COMPLETED` is an explicit command. **Only the current assigned trainer can complete it.** Revalidate assignment and permission in the transaction, not from the start actor or stale session data alone. Assignment is immutable after start in V1.

Before completion, all non-cancelled participants must have attendance resolved (`ATTENDED` or `ABSENT`). If any are `PENDING`, return a domain conflict with the pending count and authorized roster references. Offer the trainer the option to review the participants or explicitly confirm marking the remaining participants absent; no implicit absence conversion. A bulk absence command or an explicitly acknowledged atomic completion operation may be used, with per-participant actor/timestamp and audit records. Recheck pending participants at commit time.

An attended participant may still have a null training outcome. **Do not block session completion because feedback is pending.** The physical session can finish while the applicant's overall training remains incomplete. Record actual end time and completion actor from the server; ensure end time is not before actual start. Retrying completion must not change the original actual end time.

A session with zero participants can be completed by its assigned trainer after starting if the class actually took place; otherwise cancel before starting. No fabricated attendance or outcomes. This is a V1 handling decision for empty sessions.

### 7.7 Corrections and historical records

Permit authorized, explicitly audited attendance/time corrections according to existing project patterns, with reason, old/new values, actor and timestamp. Do not expose generic edits to completed session status, trainer assignment, start/complete actor identity, or a mechanism to backfill a start/finish on behalf of an unavailable trainer. A timestamp correction on an already recorded start/end is different from a lifecycle action. Re-evaluate any affected current stage outcome; if correcting `ATTENDED` to `ABSENT`, ensure any previous outcome is invalidated/superseded with historical audit, never leave an active sufficient outcome on a non-attended record.

---

## 8. Chunk 11E — Feedback and Application Stage Progression

### 8.1 Record individual outcome

For each attended participant, the trainer or other appropriately authorized staff can record:

```ts
{
  trainingOutcome: 'SUFFICIENT' | 'MORE_TRAINING_REQUIRED',
  feedback: string
}
```

- A nonblank, length-validated feedback note is mandatory for **both** outcomes. Absence notes remain optional; cancellation reason is mandatory.
- Attendance and outcome are separate commands/fields; check-in never completes theory training.
- Outcomes may be recorded during the session or after it is completed. Pending outcomes remain null; do not invent a sufficient outcome at session completion.
- Capture the actual outcome actor and timestamp; preserve prior feedback/outcome history through explicit corrections and audit.
- Require `ATTENDED` and appropriate application/stage scope. A finalized or newly inapplicable application must not be silently reopened or have stage progress mutated by late feedback; historical corrections for such cases must use an explicit authorized historical-record path or be rejected in V1.
- Provide optional bulk attendance operations for efficiency. Do not turn a bulk `ATTENDED` action into automatic sufficient training. If supporting bulk outcome entry, validate every participant, require feedback per outcome, and use the same rules as individual outcome commands.

### 8.2 Reuse the existing `ApplicationStage`

The canonical overall stage is the application's existing `THEORY_TRAINING` stage. Do not add a parallel `theoryTrainingStatus` on `LicenceApplication` or use the session status as a proxy for the stage.

| Current-cycle condition | Overall stage / display |
| --- | --- |
| No training activity | PENDING |
| Enrolled in a session | IN_PROGRESS |
| Absence / needs rescheduling | IN_PROGRESS + follow-up |
| Attended, no feedback | IN_PROGRESS + pending feedback |
| MORE_TRAINING_REQUIRED | IN_PROGRESS + further-training follow-up |
| SUFFICIENT, valid current-cycle completion | COMPLETED |
| Explicit reopening after completion | IN_PROGRESS |
| Exempt/not required | Existing applicability semantics; no invented completion |

If all bookings are cancelled before attendance, maintain the repository's existing stage convention for an incomplete stage (recommended: PENDING if there is no actual progress and no upcoming booking). Never mark it completed based on cancellation or absence. Provide a derived summary that distinguishes not scheduled, awaiting reschedule and pending feedback, even if the underlying status enum is coarse.

Use the application's resolved stage applicability and versioned template. Conditional written-test requirements must use the existing stage-resolution service; no new DMT rules. If applicability changes, invalidate affected pending bookings according to the existing explicit applicability/class-amendment workflow, with a reason/audit trail; preserve historical participation. Never silently delete an attended session or its feedback.

### 8.3 Completion and reopening cycles

A sufficient outcome is an explicit school assessment, not a regulatory decision. Do not infer sufficiency from a number of classes or total training time.

Use current stage transition history or a small progression-cycle/version marker to prevent stale historical outcomes from completing a reopened stage. A separate full workflow engine is not required.

Example:

```text
Cycle 1: absent → attended/MORE_TRAINING_REQUIRED → attended/SUFFICIENT
         Stage COMPLETED
Explicit reopen with reason (future failed written test, etc.)
Cycle 2: IN_PROGRESS; cycle 1 sufficient result does not complete cycle 2
         New valid sufficient outcome → COMPLETED
```

- Reopening requires an open application, applicable stage, appropriate permission, nonblank reason, actor and timestamp. Do not delete or rewrite historical participation.
- Bind qualifying outcomes to the progression cycle they belong to, using the current implementation's stage history or an explicit cycle reference on participation/assessment. Late feedback from a prior cycle cannot complete a newer cycle. Use optimistic/transactional checks for concurrent outcomes and reopening.
- When completing a stage, identify any upcoming bookings and show them to staff. Offer explicit cancellation or retention as supplemental practice. A retained supplemental booking must not silently reopen/regress the completed stage or override its earlier qualifying result. Prefer a minimal explicit classification if needed; do not build a separate supplemental-training subsystem.
- A delayed outcome from another class must not overwrite an already finalized sufficiency decision automatically. If the school determines further training is needed after completion, use the explicit reopening flow. Corrections to the qualifying completion outcome must update the stage consistently with current valid evidence.
- Future Chunk 12 may offer reopening after a failed official written test, but do not automatically reopen on every failed attempt or implement written-test records in this chunk.

Update participant outcome, relevant stage progress/completion attribution, and audit records in the same transaction. Reuse the existing stage service; prevent generic manual `COMPLETED` edits from bypassing the theory-specific completion rules once this module owns the stage.

### 8.4 Application summary read model

Return a lightweight summary suitable for the collapsed existing stage accordion and detailed history on expansion.

```ts
TheoryTrainingSummary {
  stageId
  applicability
  status
  enrolledCount
  attendedCount
  absentCount
  cancelledCount
  pendingFeedbackCount
  upcomingCount
  nextSession? // date/time, trainer, location, status
  currentCycleOutcome?
  needsFurtherTraining
  needsRescheduling
  completedAt?
  completedBy? // authorized summary
  capabilities
}
```

Clearly define whether counts cover all history (recommended for attendance statistics) or the current cycle (for operational progress). Do not return a full roster or detailed history for every collapsed stage. Paginate historical participation and include schedule, actual session timing where available, attendance, feedback, outcome, staff attribution and rescheduling linkage.

---

## 9. Chunk 11F — Lifecycle, Follow-ups and Integration

### 9.1 Application lifecycle integration

- All three open application states (`DRAFT`, `ACTIVE`, `ON_HOLD`) support ordinary theory participation. Moving to on hold does not cancel bookings or alter stage applicability.
- Finalizing an application must prevent new bookings and cancel outstanding pending/future participation records, with reason, attribution and audit. Do not cancel the shared session for other applicants.
- Preserve historical attendance/outcomes, completed sessions, financial history and application-stage history. Never infer that finalization means all training was completed.
- Handle a pending participant in an in-progress session when the application is finalized: explicitly cancel their outstanding booking; preserve attended participants' records and do not allow subsequent feedback to reopen the closed case. Session trainer can still finish the group session once attendance is accounted for.
- Integrate cancellation with the existing finalization/financial closure transaction or its established reliable cross-module mechanism. Do not invent a second closure flow or forgive package balances due to training cancellation.
- Reopening an application, if supported by the existing lifecycle, does not automatically revive cancelled bookings. Staff explicitly schedule new ones.
- Class amendments use the existing application/stage applicability service; theory training remains application-level. Do not duplicate application-level sessions for each requested class.
- Official DMT exams and practical trials remain future modules. Capture the explicit product rule that `ON_HOLD` blocks sitting the official exam/trial, not theory instruction. Do not add DMT-exam APIs here.

### 9.2 Administrative follow-up read model

Provide a derived branch-scoped follow-up list under Written Test Training. Suggested categories:

| Category | Inclusion rule |
| --- | --- |
| Further training required | Open/applicable, current progression incomplete, further training required and no suitable upcoming booking |
| Absent / needs rescheduling | Open/applicable, unresolved no-show in relevant current progression and no replacement/upcoming booking |
| Pending feedback | Attended participant without outcome, including completed physical sessions |
| Overdue attendance | Past scheduled/in-progress session with unresolved attendance; do not infer absence |
| Unassigned / unresolved sessions | Upcoming unassigned sessions or in-progress sessions requiring operational attention |

Exclude stale cycle completions and finalized/inapplicable cases from new-training queues. Pending historical feedback may be displayed separately without permitting unauthorized stage mutations. Deduplicate by application for scheduling queues; pending feedback is naturally participant-specific. Booking another suitable session resolves the scheduling queue item but does not complete the overall stage. Use filters, pagination and meaningful sorting. No separate task table, communications log or reminder engine required.

### 9.3 Future reporting foundations

Keep facts necessary for future reporting without building dashboards now: sessions scheduled/conducted/cancelled, trainer workload, attendance count and rate (attended / resolved attended-plus-absent; exclude cancelled and unresolved), capacity utilization, applicants awaiting further training, missing feedback, and sessions required to reach sufficient training. Later official exam pass rates may be correlated with training records. Do not create separate training billing or duplicate package revenue statistics.

## 10. Backend API contracts (conceptual)

Adapt resource names, DTOs, response envelopes, HTTP status codes, and URL patterns to the actual repository. Avoid duplicating business logic between session-centric and application-centric endpoints.

```http
# 11A / 11B — administrative session management
GET    /tenant/theory-training/sessions
POST   /tenant/theory-training/sessions
GET    /tenant/theory-training/sessions/:sessionId
PATCH  /tenant/theory-training/sessions/:sessionId
POST   /tenant/theory-training/sessions/:sessionId/assign-trainer
POST   /tenant/theory-training/sessions/:sessionId/cancel
GET    /tenant/theory-training/eligible-trainers

# 11C — applicant scheduling
GET    /tenant/theory-training/sessions/:sessionId/participants
GET    /tenant/theory-training/sessions/:sessionId/eligible-applications
POST   /tenant/theory-training/sessions/:sessionId/participants
POST   /tenant/theory-training/sessions/:sessionId/participants/bulk
POST   /tenant/theory-training/participants/:participantId/cancel
POST   /tenant/theory-training/participants/:participantId/reschedule
GET    /tenant/licence-applications/:applicationId/theory-training/available-sessions
POST   /tenant/licence-applications/:applicationId/theory-training/schedule

# 11D — trainer workspace and session lifecycle
GET    /tenant/theory-training/my-sessions
POST   /tenant/theory-training/sessions/:sessionId/start
POST   /tenant/theory-training/sessions/:sessionId/complete
POST   /tenant/theory-training/sessions/:sessionId/scan
POST   /tenant/theory-training/sessions/:sessionId/walk-in
POST   /tenant/theory-training/sessions/:sessionId/attendance/bulk
POST   /tenant/theory-training/participants/:participantId/attendance

# 11E — individual outcome and stage progress
POST   /tenant/theory-training/participants/:participantId/outcome
GET    /tenant/licence-applications/:applicationId/theory-training
POST   /tenant/licence-applications/:applicationId/theory-training/reopen

# 11F — derived administrative follow-up
GET    /tenant/theory-training/follow-ups
```

If a separate corrections endpoint is needed, expose it as an explicit reasoned action with appropriate permission and not a general historical PATCH. `assign-trainer`, `cancel`, `start`, `complete` and `reopen` are semantic commands; their invariants also apply to any alternative internal service call.

Illustrative create-session payload:

```json
{
  "title": "Morning theory class",
  "scheduledStartAt": "2027-01-09T09:00:00+05:30",
  "scheduledEndAt": "2027-01-09T11:00:00+05:30",
  "trainerUserId": null,
  "capacity": 20,
  "language": "SINHALA",
  "location": "Main classroom",
  "notes": "Road signs and traffic rules"
}
```

Trainer and capacity are optional; language values above are illustrative. Do not accept `tenantId`, creator/start/end actor IDs, arbitrary status or authoritative capacity counts in this payload. A bulk enrolment request may carry application IDs and acknowledgement for the specific proposed batch; validate all and prefer all-or-nothing behaviour with clear conflict details.

Suggested domain error codes (use existing naming conventions): `SESSION_NOT_SCHEDULED`, `SESSION_NOT_IN_PROGRESS`, `TRAINER_REQUIRED`, `ASSIGNED_TRAINER_ONLY`, `TRAINER_ASSIGNMENT_LOCKED`, `TRAINER_SCHEDULE_CONFLICT`, `APPLICATION_SCHEDULE_CONFLICT`, `DUPLICATE_ENROLMENT`, `SESSION_CAPACITY_EXCEEDED`, `APPLICATION_NOT_OPEN`, `THEORY_TRAINING_NOT_APPLICABLE`, `THEORY_TRAINING_ALREADY_COMPLETED`, `PENDING_ATTENDANCE`, `PARTICIPANT_NOT_ATTENDED`, `FEEDBACK_REQUIRED`, `STALE_TRAINING_CYCLE`. Cross-tenant/unauthorized responses must follow existing non-disclosure conventions. Expected warning/conflict responses should be distinguishable from unexpected server errors.

## 11. Authorization, tenant isolation and privacy

Use `TenantAccess`, current authenticated tenant-user context, validated `X-Branch-Id`, existing branch membership and RBAC on all applicable endpoints. Treat platform administration as separate from tenant operational access. Do not trust requested application/session/stage/trainer identifiers as authorization.

Recommended conceptual permissions (align with existing taxonomy):

| Permission family | Purpose |
| --- | --- |
| THEORY_TRAINING_READ | Administrative branch-scoped view |
| THEORY_TRAINING_SESSION_MANAGE | Create, update, reschedule, cancel scheduled sessions |
| THEORY_TRAINING_ASSIGN_TRAINER | Assign/reassign eligible trainers while scheduled |
| THEORY_TRAINING_PARTICIPANT_MANAGE | Enrol, cancel, reschedule, bulk enrol, authorized walk-in |
| THEORY_TRAINING_MY_SESSIONS_READ | Personal assigned-session view |
| THEORY_TRAINING_SESSION_EXECUTE | Start/complete, additionally requires assigned-to-self invariant |
| THEORY_TRAINING_RECORD_ATTENDANCE | QR/manual check-in, absence, bulk attendance |
| THEORY_TRAINING_RECORD_OUTCOME | Record individual sufficiency and feedback |
| THEORY_TRAINING_REOPEN | Explicit reopen with reason |
| THEORY_TRAINING_CORRECT_HISTORY | Authorized audited corrections |

Front desk and higher authorized roles manage schedules and enrolment. Assigned trainers have personal workspace/roster and execution permissions. An administrative permission alone is never sufficient to start/complete another trainer's session. Trainer-scoped attendance/outcome access requires assignment to the relevant session unless the actor has independently granted branch-administrative permissions for that action. Navigation and API grants must be permission-based, not inferred from display titles. Validate both actor and assigned trainer eligibility on execution.

For every query/mutation, enforce tenant scope on parent and child entities and consistency of branch/session/application/stage. Never resolve a participant by a bare global ID without authorization. Use relation constraints and scoped repositories where practical. Restrict roster/QR read models to application number, name, authorized snapshot photo and training-relevant information. Do not return full NIC/passport/address, medical assessment history, financial balances, or raw QR tokens to trainers unless a separate existing permission/use case specifically requires them. Use existing private-photo access paths.

## 12. Persistence, transactions and concurrency

- Add Prisma schema and migrations using the project's actual model mappings and constraints. Add indexes for `(tenantId, branchId, status, scheduledStartAt)`, trainer scheduling, session roster, application history, follow-up lookups, and any required cycle/progression identifiers. Review query plans where appropriate.
- Use foreign keys, tenant-consistent relations and unique live-enrolment constraints to defend integrity. For cross-row time conflicts, use the project's supported transaction/isolation/locking approach; a simple check-then-insert is insufficient under concurrent requests. Use deterministic resource lock order or equivalent serializable retry strategy to avoid deadlocks and write skew.
- Protect against concurrent duplicate enrolments, simultaneous overlapping bookings, trainer assignment conflicts, capacity races, start versus reassignment/cancellation, end versus check-in/walk-in, finalization versus enrolment, and outcome versus reopening/applicability change.
- Start/complete commands use guarded state transitions; repeat requests must not overwrite timestamps or create duplicate effects. If the project provides idempotency keys, reuse them. QR duplicate scans must be safe even without a frontend debounce.
- Capacity acknowledgement is validated server-side against the current transaction state; enforce soft-limit semantics without silently accepting an unacknowledged overflow.
- Session reschedule validates all affected resources in one atomic operation. Bulk enrolment/attendance and rescheduling should be all-or-nothing unless an existing partial-success contract is intentionally selected and clearly documented.
- Apply outcome updates, current stage projection and audit atomically. Reuse application lifecycle integration for closing outstanding bookings. Where an existing outbox or domain-event mechanism is necessary, preserve reliable delivery and consistent guards during the transition.
- Avoid destructive migrations or fabricated historical attendance/financial/medical data. Do not create fake sessions for existing application stages. If existing manual theory-stage completion records exist, identify and document migration compatibility rather than silently overwriting them.

## 13. Audit events

Use the existing audit service. Illustrative event names:

```text
THEORY_SESSION_CREATED
THEORY_SESSION_UPDATED
THEORY_SESSION_RESCHEDULED
THEORY_SESSION_TRAINER_ASSIGNED
THEORY_SESSION_TRAINER_REASSIGNED
THEORY_SESSION_TRAINER_UNASSIGNED
THEORY_SESSION_CANCELLED
THEORY_SESSION_STARTED
THEORY_SESSION_COMPLETED
THEORY_PARTICIPANT_ENROLLED
THEORY_PARTICIPANT_CANCELLED
THEORY_PARTICIPANT_RESCHEDULED
THEORY_CAPACITY_OVERRIDE_ACKNOWLEDGED
THEORY_PARTICIPANT_ATTENDED
THEORY_PARTICIPANT_ABSENT
THEORY_ATTENDANCE_CORRECTED
THEORY_TRAINING_OUTCOME_RECORDED
THEORY_TRAINING_OUTCOME_CORRECTED
THEORY_TRAINING_COMPLETED
THEORY_TRAINING_REOPENED
```

Record tenant, branch, entity IDs, authenticated actor, timestamp, reason when required, relevant old/new values, and correlation/request identifiers where supported. Store minimal sensitive details. Avoid duplicating raw QR secrets and unnecessary applicant personal information into logs. Preserve original outcomes, absences, cancellations and assignment history.

---

## 14. Frontend integration contract (tenant application)

The backend agent must provide the APIs and read models below. Actual Next.js UI implementation belongs to `drivingschoolhq` unless separately authorized. Follow existing tenant frontend `CLAUDE.md`: BFF-only backend access via `/api/proxy/tenant/...`, trusted branch context, existing permission checks, TanStack Query, shadcn/ui, React Hook Form/Zod and project route conventions.

### 14.1 Navigation

```text
Trainings
├── Written Test Training          [11A–11F: administrative sessions]
├── My Written Test Sessions       [11D–11E: assigned trainer workspace]
├── Practical Training             [future Chunk 14]
└── My Practical Training Sessions [future Chunk 14]
```

Implement the first two pages in Chunk 11 frontend work. Practical items should remain hidden or follow the existing future-feature convention; do not create functional placeholder links to missing pages. Show administrative/personal views according to permission/capability. The personal view lists only sessions assigned to the logged-in trainer, including relevant completed sessions and pending feedback. Do not create a second theory-specific staff account or trainer profile.

### 14.2 Administrative Written Test Training page

- List future, ongoing, completed and cancelled sessions with branch, date/time, trainer or unassigned indicator, capacity/count, status and pending feedback. Filters include date range, trainer, status, over-capacity and unassigned sessions.
- Create a future session independently of applicants. Optional trainer dropdown; support assign/change/remove before start. Disable reassignment once started, regardless of administrative role.
- Open session detail to manage participant roster, add one/multiple applicants, cancel/reschedule a booking, and view attendance/feedback. Authorized administrators may record attendance/outcomes as allowed, but must never see an enabled start or complete action unless they are the assigned trainer.
- Provide follow-up filters/tab for absent, further training and pending feedback, without another sidebar item.

### 14.3 Application → Stages → Written Test Training

Reuse the shared stage accordion established in Chunk 10. No new tab or parallel application workflow page.

Collapsed: stage name, existing applicability, progress and brief attendance/upcoming/further-training summary. Expanded: current progress, next booking(s), attendance history, individual feedback, cancellation/rescheduling/reopen actions as authorized, and schedule-training action.

**Schedule training dialog:** Use a dropdown of available upcoming `SCHEDULED` sessions for the application's branch. Show date, time, trainer (including unassigned), language and capacity in readable option labels. Full/over-capacity options remain selectable with explicit warning/acknowledgement before submission. If no suitable sessions exist, provide Create Training Session action; after creation refetch options and select the new session. Do not require selecting a trainer before enrolling. Do not filter out drafts or on-hold applications. Show structured API conflicts, including an acknowledgement-and-retry flow for concurrent capacity changes.

### 14.4 My Written Test Sessions / trainer detail

- Mobile-friendly list of assigned sessions with date/status/branch/roster summaries; today, upcoming, ongoing and history filters. Display pending feedback for completed sessions.
- Open a session to view scheduled details and participants. Start and complete actions available only to the assigned trainer when valid. Actual times are server-recorded. If assignment is stale or changed before start, refresh data and explain the refusal.
- During the session, offer continuous QR scanning and manual roster search/attendance controls. Show already-attended confirmations; unknown/inaccessible scan errors must not disclose unrelated information. Explicit authorized walk-in action with capacity warning if needed.
- Record individual training outcome and required feedback separately from attendance; support feedback after completion. Display attended, absent, pending and cancelled counts distinctly.
- Completion dialog accounts for all pending attendance, with review or explicit mark-remaining-absent action; pending feedback is allowed and visibly tracked. Do not expose trainer reassignment or manager override once a session has started.

### 14.5 Data fetching and consistency

Load lightweight summaries in lists and application accordions; fetch roster/history when needed. Use existing TanStack Query query-key conventions with branch scope. Invalidate or refresh affected session list/detail, my-sessions, upcoming dropdown, participant roster, application stages and follow-up queries after mutations. Handle concurrent conflict responses and permission changes from the backend. No frontend-only stage completion, capacity enforcement, or assigned-trainer authorization. Use existing camera permission UX and manual fallback; no offline queue in this version.

## 15. Testing requirements

Follow existing unit/integration/e2e and migration verification standards. Cover at least:

### 11A / 11B — sessions and trainers

- Create future unassigned session with zero participants; optional capacity/language/location; reject invalid dates/capacity.
- Branch-scoped lists, pagination and trainer/unassigned/capacity filters; no cross-tenant data.
- Assign eligible active branch staff without an InstructorProfile; reject foreign, inactive or unauthorized trainer.
- Reassign/remove only while scheduled, audit old/new assignment; personal list immediately reflects changes.
- Reject overlapping trainer sessions, allow adjacent intervals; reject conflicting schedule edits without partial writes.
- Start racing with reassignment: only a consistent current assignment can start. No generic PATCH bypass.
- Reject trainer changes during/after execution and after cancellation, including manager/admin attempts.

### 11C — enrolment and rescheduling

- Enrol DRAFT, ACTIVE, ON_HOLD applicants; allow missing medical/documents/payments; reject finalized cases and inapplicable/unresolved stages.
- Enrol without assigned trainer; use existing sessions from application dropdown; single and bulk paths share validations.
- Reject duplicate active enrolment and overlapping participant sessions, including concurrent requests; allow adjacent/non-overlapping sessions.
- Full session remains visible/selectable; overflow requires explicit acknowledgement, then succeeds and audits actual count/actor; test concurrent last-slot race and bulk overflow.
- Cancel/reschedule original pending booking atomically; preserve absence and outcome history; on failed target validation preserve source booking.
- Same-branch/tenant enforcement; no leakage via search, counts, or errors.

### 11D — trainer execution and QR

- Assigned trainer starts/completes with server timestamps and actor IDs; retries do not reset times.
- Unassigned session cannot start. Front desk, manager, admin and another trainer cannot start/complete unless they are the assigned eligible trainer. An assigned user still needs valid execution permission.
- Assignment change before start invalidates old trainer authority; once started, assignment cannot change. No force-complete or substitute-performer endpoint.
- Manual attendance and QR for DRAFT/ACTIVE/ON_HOLD; repeated scan idempotent, no duplicate rows or timestamp reset.
- Foreign/unknown QR does not disclose identity; scan cannot bypass branch/tenant, roster, status or permissions.
- Unenrolled scan does not auto-enrol. Authorized walk-in validates capacity and overlap; unauthorized walk-in rejected. Scan does not complete theory training.
- All attendance resolved before completion; explicit bulk absence confirmation required; attended with pending feedback permits completion; cancellation is not counted as absence.
- Race between completion and walk-in/check-in cannot leave pending roster on completed session.

### 11E — outcomes and progression

- Nonblank feedback required for both sufficient and more-training outcomes; reject outcomes for absent/cancelled/pending participants.
- Attendance alone remains incomplete; more training remains incomplete; sufficient completes current applicable stage only.
- Record feedback on completed physical session, without reopening it or modifying actual end time.
- Explicit reopening preserves history; historical sufficient result cannot complete new cycle; stale late feedback cannot overwrite current progression.
- Multiple sessions and participants progress independently; no auto-activation of draft or official written-test pass.
- Future bookings remain visible after sufficiency; explicit cancellation/retention preserves history and completed state.
- Audited attendance/outcome corrections preserve prior history and consistent current stage; cannot forge start/end actor or bypass trainer assignment.

### 11F — lifecycle, security and regressions

- On hold preserves enrolment and permits training. Finalization cancels pending bookings but not shared session/other applicants, and retains financial and attendance history.
- Concurrent finalization/enrolment and stage applicability changes cannot leave unauthorized live booking or complete a closed stage.
- Follow-up queries exclude superseded/completed/finalized cases where appropriate, detect absent/further training without upcoming booking, and track pending feedback.
- Existing customer, application, documents, QR, medical, eligibility and financial closure behaviours regressions; verify tenant access/branch/RBAC boundaries and private photo access.
- Check schema migration, repository/DI wiring, DTO validation, API response contracts, transaction behaviour, audit attribution, and actual project build/lint/typecheck/test commands.

## 16. Implementation order and acceptance criteria

| Subchunk | Deliverable | Acceptance |
| --- | --- | --- |
| 11A | Training session management | Independent future session CRUD, schedule constraints, scoped filters, cancellation and audit |
| 11B | Trainer assignment | Optional eligible trainer, conflict-aware assignment/reassignment while scheduled only, personal-list read contract |
| 11C | Applicant enrolment | Application dropdown options and session roster enrolment, draft/on-hold support, soft-capacity acknowledgement, atomic reschedule |
| 11D | Trainer workspace APIs | Assigned-only start/complete, manual and QR attendance, walk-ins, attendance reconciliation and actual times |
| 11E | Feedback and stage progression | Required feedback, sufficient/more training outcomes, pending feedback, reopening cycles and stage integration |
| 11F | Workflow/frontend integration | Application closure/applicability integration, follow-up views, frontend read models/permissions, full security and regression verification |

Implement the backend portions in order; enable dependent frontend features only once the required backend contracts are available. Frontend implementation is a separate task, not permission to change another repository. Do not mark a subchunk complete until its validation and acceptance criteria are met.

## 17. Explicitly out of scope

- Trainer reassignment after session start, emergency trainer takeover, in-progress cancellation, administrative start/finish override, or force-completion.
- Official written exam scheduling/results/reattempts (Chunk 12), learner permit management, practical training and trials.
- Shared cross-branch theory classes, classroom-resource booking, unified practical/theory scheduling engine, recurring session generation.
- Online mock tests, question banks, LMS/video lessons, mandatory regulatory training-hour calculation.
- Separate training fees, package pricing changes or a second payment domain.
- Automated SMS/email reminders, background follow-up task assignment, offline scanning/attendance synchronization.
- New QR credential scheme, new trainer profile, generic workflow builder or clinical/medical data collection.
- Full operational analytics dashboard; only preserve facts and provide agreed follow-up/summary read models.

## 18. Final verification and handoff

Before reporting completion, provide the project owner with:

1. Implemented subchunks and any remaining work.
2. Actual schema/migration files, entities, repositories, services, controllers, permissions and audit events added/changed.
3. Endpoint contracts and frontend integration notes, including upcoming-session dropdown, capacity acknowledgement, personal assigned-session scope, QR idempotency, and explicit trainer-only execution rules.
4. Tests executed and their actual results; do not claim success for unrun verification.
5. Architecture/security review findings and resolutions, migration/backward-compatibility issues and known limitations.
6. Any deviations from this brief and rationale, including how stage cycles, capacity overrides, historical corrections and application closure were implemented.

Preserve the deliberate V1 limitation: an unavailable trainer after session start cannot be replaced and nobody else can finish the session. Highlight it in the handoff so the project owner can decide on an emergency recovery feature in a later phase. Do not silently add such a feature now.

Next planned feature: Chunk 12 — Written Test (official exam scheduling, results and reattempts, with optional explicit theory-training reopening).
