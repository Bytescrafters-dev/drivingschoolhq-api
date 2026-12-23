# Chunk 14 — Practical Training

## Backend implementation brief for `backend-dev`

**Project:** DrivingSchoolHQ — NestJS + Prisma multi-tenant backend API  
**Prerequisites:** Branches, vehicle classes, instructors, vehicles, customers, licence applications (9A–9F), medical assessment (10), written test training (11), official written test (12), learner permits (13). Inspect the repository to confirm the actual contracts and completion status before making changes.  
**Objective:** Implement branch-scoped practical training sessions, resource allocation, instructor acceptance before applicant enrolment, individual driving-time tracking, feedback, class-specific training progression and session-level vehicle odometer integration.  
**Delivery:** Chunks 14A–14G, in order.  
**Next:** Chunk 15 — Official practical test; Chunk 16 — Licence issuance.

---

## 1. Instructions to the implementation agent

- Read the root `AGENT.md` / `CLAUDE.md`, existing domain documentation and the actual repository implementation before changing architecture.
- Use the project's applicable skills, including `backend-architecture`, `prisma-repositories`, `multi-tenancy-security`, `driving-school-domain`, `platform-saas`, `backend-testing`, `backend-verification` and any other currently configured relevant skills.
- Follow existing NestJS modular-monolith boundaries: controllers/DTOs → application or domain services → repository interfaces / DI tokens → Prisma repositories → PostgreSQL. Reuse the existing authorization, validation, transaction, audit, pagination, error handling and upload conventions.
- Use the architecture-reviewer subagent for the schema, resource concurrency invariants, authorization, and class-amendment/stage integration. Perform an independent review of high-risk mutations before completion.
- Names, schemas, status names, response codes and API paths in this brief are conceptual; match existing repository conventions. They express required behaviour, not a requirement to create duplicate abstractions.
- Inspect and reuse the existing instructor profile, branch offerings, vehicle allocation/rental and odometer services, application/class amendment services, Student Training ID, stage progression and learner-permit readiness services. Do not rebuild any of them.
- Follow the written test training feature's established interaction and infrastructure patterns, but do not force theory and practical training into one generic session table. The domains differ materially.
- Treat this as school-side operational management, not DMT exam administration, licensing or regulatory clearance. Do not invent new licensing rules.
- Implement incrementally, with migrations and verification for each subchunk. The brief includes the frontend integration contract; the backend agent is not asked to implement the Next.js UI itself.
- If a repository assumption is incorrect, identify the mismatch and adapt to the existing domain contract. Do not weaken security, actual driving authorization, vehicle exclusivity or data integrity to make a design fit.

## 2. Locked product decisions

The following decisions consolidate the approved Chunk 14 plan and the final applicant-overlap amendment. This is the authoritative feature plan for this chunk.

| Area | Required behaviour |
| --- | --- |
| Session model | A branch-scoped group session with one vehicle class, one instructor and one training vehicle at execution time |
| Creation | Front-desk or authorized higher-level staff creates future sessions; vehicle class and scheduled start/end required |
| Resources | Vehicle and instructor are optional at creation and assignable later |
| Instructor acceptance | Assigned instructor must explicitly accept the current allocation before any new applicant enrolment is allowed |
| Decline/withdraw | Assigned instructor may decline or withdraw acceptance before start, with a reason |
| Significant edits | Changes to time, class, vehicle, instructor or location invalidate prior acceptance; existing bookings are preserved, new bookings frozen |
| Vehicle class | Cannot change once any applicant has been enrolled; create a new session instead |
| Instructor reassignment | Allowed before session start only; no takeover after start in V1 |
| Vehicle substitutions | Allowed before start with reacceptance; no mid-session vehicle swap in V1 |
| Start / finish | Only the current assigned, accepted instructor with appropriate permissions may start or complete their session |
| Instructor overlaps | Overlapping scheduled practical sessions are allowed with warning and acknowledgement; weekly availability conflicts are also warnings |
| Applicant overlaps | **Overlapping practical booking windows are allowed with warning and acknowledgement, including same-class, different-class and theory/practical booking overlaps** |
| Vehicle overlaps | The same physical vehicle cannot be reserved for overlapping practical sessions or used in two live sessions |
| Live sessions | An instructor may have multiple group practical sessions in progress, provided resource and execution constraints are satisfied |
| Actual driving | Only one ongoing individual driving activity per instructor, per applicant and per physical vehicle; no active theory teaching concurrent with individual driving instruction |
| Enrolment actors | Front desk/higher and an authorized instructor on their own accepted session; future self-service is not implemented |
| Capacity | Soft positive-integer limit (optional); staff/instructor overbooking requires warning acknowledgement and audit |
| Applicant lifecycle | DRAFT, ACTIVE and ON_HOLD can participate; finalized applications cannot enrol or start new training |
| Permit | Conditional staff/instructor future bookings permitted with acknowledged readiness warning; actual permit-dependent driving requires current valid class authorization and applicable restrictions satisfied |
| Student ID | Existing application-specific QR exists for draft applications too; scan resolves identity, separate explicit action starts individual driving |
| Attendance | QR/manual check-in, absent, cancellation, attended-without-driving and rescheduling supported |
| Duration | Actual per-participant driving activities; support multiple turns within one session |
| Odometer | Actual start/end readings per session, not per student; reuse existing vehicle ledger |
| Feedback | SUFFICIENT or MORE_TRAINING_REQUIRED, with nonblank note; pending feedback can be completed later |
| Stage progress | Per requested application class, with the existing aggregate PRACTICAL_TRAINING stage |
| Finance | No new ledger, automatic charges, payment requirement or refund logic |
| Navigation | Trainings → Practical Training / My Practical Training Sessions; application Stages accordion for class-specific history and booking |
| Branch scope | Same-branch applicant/session enrolment in V1; borrowed/rented vehicles may be accessible through existing allocation rules |
| Customer application | Prepare reusable enrolment use case and booking availability contract only; no customer auth, APIs or app in this chunk |

### 2.1 Critical distinction: scheduled overlap is not actual overlap

A session is a shared time window, not the exact period during which every participant drives.

Example:

| Session | Scheduled window | Applicant's actual driving activity |
| --- | --- | --- |
| Class A | 08:00–10:00 | 08:25–08:45 |
| Class B | 09:00–11:00 | 09:20–09:40 |

- Staff may enrol the same applicant in both sessions after acknowledging the scheduled conflict.
- The applicant may start Class B training after ending their Class A driving activity even though the Class A session remains IN_PROGRESS.
- Do not require the first group session to finish before the student can drive in the second.
- If the instructor attempts to start a second individual activity at 08:40 while the first is unfinished, reject the command.
- A scheduling warning acknowledgement does not override actual driving exclusivity, instructor qualification, vehicle allocation, or permit/safety readiness.
- Apply the same distinction to an instructor who alternates between multiple practical sessions with distinct vehicles.
- Do not introduce individual appointment slot reservations, simultaneous group driving supervision or a general scheduling engine in this version.

## 3. Domain model and module boundaries

```text
Tenant
└── Branch
    └── PracticalTrainingSession
        ├── GlobalVehicleClass / BranchOfferedClass
        ├── Vehicle resource + existing allocation reference (if applicable)
        ├── InstructorAssignment[] (one current assignment)
        │   └── InstructorProfile → TenantStaffUser
        ├── Start/end odometer reading references → existing vehicle ledger
        └── PracticalTrainingParticipant[]
            ├── LicenceApplication → Customer
            ├── ApplicationVehicleClass (specific requested-class record)
            ├── Practical training stage / current class progression cycle
            ├── Attendance + enrolment history
            ├── Class-specific outcome + feedback
            └── PracticalTrainingActivity[]
                ├── Actual start/end timestamps
                └── Individual driving duration

LicenceApplication
└── Existing PRACTICAL_TRAINING stage
    └── Per-application-class progression (current cycle and history)
```

Three different concepts must remain separate:

1. **Session** — shared schedule, instructor, vehicle, capacity, actual group window and aggregate vehicle usage.
2. **Participant** — a particular licence application class's enrolment, attendance and school training outcome in that session.
3. **Individual activity** — one actual driving turn with server-recorded start and end. A participant may have multiple activities.

An application may participate in many sessions, including multiple sessions for each class. Multiple applicants may share a session. Do not create one physical session for each applicant or assume a participant receives its entire duration.

The participant must link to the existing requested application class record rather than merely the global vehicle-class code. The global class determines session compatibility; the application class identifies the specific entitlement/request and progression history.

Training is school-provided instruction; completion is not proof of a DMT practical-test pass, licence issuance or full legal eligibility for the official practical test.

---

## 4. Chunk 14A — Practical training session management

### 4.1 Conceptual session model

```ts
PracticalTrainingSession {
  id
  tenantId
  branchId
  vehicleClassId
  scheduledStartAt
  scheduledEndAt
  actualStartAt?
  actualEndAt?
  capacity?
  location?
  notes?
  status
  // References to existing resource + allocation models
  vehicleResourceId?
  vehicleAllocationId?
  currentInstructorAssignmentId?
  startOdometerReadingId?
  endOdometerReadingId?
  createdByUserId
  startedByUserId?
  completedByUserId?
  cancelledByUserId?
  cancelledAt?
  cancellationReason?
  createdAt
  updatedAt
  version? // if needed for optimistic concurrency
}
```

- Adapt resource references to the existing vehicle model. If external rentals do not have a permanent vehicle record, use the existing external rental resource/allocation identity rather than creating a fictitious owned vehicle.
- Capture the operational resource and allocation used at execution so later edits/transitions in the vehicle module cannot rewrite training history.
- Use one authoritative current instructor assignment, not independently editable duplicate instructor/status columns. Denormalized fields are acceptable only if maintained transactionally and impossible to disagree with the current assignment.
- Tenant ID, branch ID, actor IDs and ordinary action timestamps come from trusted backend context.
- Capacity is optional and, when supplied, must be a positive integer. Null is not zero.
- The scheduled interval must be nonempty (start before end) and future at ordinary creation time. Store absolute timestamps consistently with existing scheduling conventions; use Asia/Colombo for local date/time interpretation, including permit checks.
- Validate the selected global class against the branch's current offered class subset and regulatory grade configuration through existing services. Do not hardcode class codes or driving-school grades.
- Permit creation of an empty session with no instructor and no vehicle. An incomplete session must not accept enrolments or start.

### 4.2 Session lifecycle

```ts
enum PracticalTrainingSessionStatus {
  SCHEDULED
  IN_PROGRESS
  COMPLETED
  CANCELLED
}
```

| From | To | Action | Normal actor |
| --- | --- | --- | --- |
| — | SCHEDULED | Create | Administrative staff |
| SCHEDULED | SCHEDULED | Edit, allocate resources, reschedule | Administrative staff |
| SCHEDULED | IN_PROGRESS | Start | Current accepted instructor only |
| IN_PROGRESS | COMPLETED | Complete | Current accepted instructor only |
| SCHEDULED | CANCELLED | Cancel with reason | Administrative staff |

- Use explicit lifecycle commands; never expose unrestricted status mutation via PATCH.
- No normal transition out of COMPLETED/CANCELLED. Preserve history, not destructive deletion.
- No instructor or vehicle replacement, class change, or schedule mutation after start in V1. Actual start/end timestamps are independent of planned times.
- Cancellation while scheduled atomically cancels outstanding active participant bookings with attributable reasons and frees reservation capacity. Do not silently mark participants absent.
- If a vehicle breaks down during a live session, terminate any actual driving turns accurately, mark attendance/remaining non-driving participation correctly, complete the original session with an incident note and valid odometer or explicit exception, and arrange a new session. No mid-session resource substitution.
- No ordinary admin force-start, takeover or proxy completion. Expose unresolved sessions requiring operational attention if assigned instructor becomes unavailable. Emergency takeover is a future decision.

### 4.3 Derived readiness for booking

Keep assignment acceptance and session lifecycle separate. Derive UI availability server-side from the current state.

```ts
canAcceptBookings =
  status === 'SCHEDULED' &&
  currentAssignment?.status === 'ACCEPTED' &&
  vehicleResourceIsAssigned &&
  currentResourcesAreEligible &&
  currentAcceptanceMatchesAllocationAndSchedule &&
  scheduledStartAt > now;
```

Also expose whether a session is full/over capacity, whether an authorized staff override could allow booking, and reasons it is not open. Capacity and advisory booking warnings do not determine instructor acceptance. An accepted but temporarily unavailable session is not open.

Suggested display labels (derived, not extra lifecycle statuses):

- Awaiting vehicle
- Awaiting instructor
- Awaiting instructor acceptance
- Instructor declined / withdrew
- Open for enrolment
- Not bookable / needs review
- Overdue scheduled session
- In progress / completed / cancelled

A separate controlled walk-in command may admit applicants to an IN_PROGRESS session under the applicable execution and authorization rules. Normal upcoming-session lookups must not expose in-progress or overdue sessions as future open sessions.

### 4.4 Session listing and editing

- Authorized, paginated administration list by branch, date range, class, instructor, vehicle resource, lifecycle, assignment response status, booking availability and capacity condition.
- Include count summaries rather than loading entire rosters in a list. Detail endpoints return authorized roster and operational history.
- Include schedule, actual times, branch, class, allocated vehicle, instructor, acceptance state, capacity, active enrolment count, attendance counts, open-activity count and feedback pending count.
- Rescheduling must re-evaluate vehicle reservation, instructor overlaps, availability, permit readiness for booked applicants and applicant booking conflicts. Reject hard conflicts; require acknowledgement of soft warnings before committing. Existing bookings survive valid schedule/resource changes and are flagged for operational follow-up/reconfirmation.
- Do not permit changing the session class once any enrolment has ever been recorded. In cases with an incorrect class already used, cancel/reschedule into a correctly classified session; preserve history.
- Capacity decreases below existing enrolment or increases beyond the instructor's accepted expectation require a warning and audit, not automatic participant cancellation. Ordinary additions/removals within the planned capacity do not require reacceptance.
- Free-text general notes can change before start without invalidating acceptance; operational location/class/time/vehicle/instructor changes are material.
- Do not auto-cancel overdue scheduled sessions or silently mark students absent.

---

## 5. Chunk 14B — Resource allocation and instructor acceptance

### 5.1 Instructor eligibility

Use the existing extended instructor profile linked to a tenant staff user.

- Active instructor profile and staff account; eligible to perform practical instruction; authorized for the branch; class-specific training qualification; appropriate permissions.
- Do not infer qualification from a role label or from a vehicle's class.
- Enforce active tenant access and staff scope using established guards/services.
- Weekly instructor availability and conflicting scheduled obligations are advisory warnings only.
- Provide an eligible-instructor lookup filtered by branch, class and schedule with availability/conflict metadata. Avoid sensitive staff profile fields.
- Re-evaluate qualifications, account/assignment status and authorization at allocation, acceptance, session start and actual driving activity start. Eligibility data may change after scheduling.

### 5.2 Vehicle resource eligibility

Use the established vehicle/rental domain as source of truth. Support these sources:

| Source | Conditions |
| --- | --- |
| Branch-owned school vehicle | Compatible class, active/operational, available to the branch |
| Tenant-owned vehicle from another branch | Existing inter-branch loan/rental allocation grants borrowing branch access for the intended period |
| Externally rented vehicle | Existing external rental arrangement grants branch access for the intended period |

- Check class compatibility, branch access, maintenance/out-of-service status, reservation overlap and any existing operational restrictions.
- Require scheduled rental/allocation coverage of the planned interval when assigning or rescheduling.
- Recheck actual handover/availability and current allocation validity at start, and at individual activity start. A scheduled rental is not proof that the vehicle has been handed over.
- Do not create an ownership, loan, handover, or external rental record automatically from a planned training session. These remain separate vehicle-domain operations.
- Internal borrowed vehicle usage updates the physical vehicle's original ledger; the operational branch of the session remains the borrowing branch.
- External rental references must resolve to a stable physical vehicle identity for exclusivity and odometer tracking using the existing rental model. If the existing model cannot safely identify repeated rentals of the same vehicle, identify that gap and implement the minimal consistent integration; do not pretend each rental is a different car.
- Reserve the physical vehicle for a scheduled session once assigned, including sessions awaiting instructor acceptance. Cancelled/completed sessions release future reservations; actual ongoing sessions still hold exclusive use even if their scheduled end has passed.
- Block overlapping reservations across tenant branches, regardless of ownership or allocation source. Adjacent scheduled intervals are allowed, subject to actual handover and availability at execution time.
- For V1, one vehicle resource per session. No live swapping, fleet optimization, applicant-owned/adapted vehicle registration workflow or multi-vehicle group sessions. A student requiring a particular vehicle/restriction must not be assigned an incompatible resource. Do not create a fake school vehicle/rental to work around the missing personal-vehicle workflow.

### 5.3 Instructor assignment and response history

```ts
PracticalTrainingInstructorAssignment {
  id
  tenantId
  sessionId
  instructorProfileId
  status // PENDING_ACCEPTANCE, ACCEPTED, DECLINED, WITHDRAWN (or equivalent)
  assignedByUserId
  assignedAt
  // Version/snapshot of material details being acknowledged
  assignmentRevision
  respondedAt?
  respondedByUserId?
  responseReason?
  supersededAt?
  supersededReason?
}
```

UNASSIGNED is the derived state when there is no current assignment. The concrete names may differ, but retain prior assignments and responses. Do not overwrite or delete another instructor's previous acceptance/decline.

- Administrative staff may assign/remove/replace an instructor only while SCHEDULED. Require a reason for replacing/removing an assignment; initial allocation note optional.
- An assigned instructor can see a pending assignment even if a vehicle is not yet assigned. The acceptance action requires a complete, valid material allocation (class, vehicle, time, branch/location).
- Only the current assigned instructor may accept, decline or withdraw their own assignment. Administrative staff cannot accept on behalf of the instructor, even when an admin created the session.
- Acceptance records authenticated responder, server timestamp, current revision and acknowledged warnings. Response must match the current assignment version. Reject stale responses after reassignment or material schedule/resource change.
- Decline or withdrawal before start requires a nonblank reason. A declined/withdrawn session is closed to new enrolments until reallocated or expressly reoffered and accepted.
- Staff may reoffer a corrected assignment to the same instructor. Create a new revision; do not erase the original decline/withdrawal.
- No response changes after start. Only the accepted current instructor can start and complete the session.
- If a material detail changes after acceptance, supersede the accepted revision and create a new pending assignment/revision. Freeze new bookings immediately. Preserve existing bookings, display affected participants, require staff to coordinate any schedule changes, and permit cancellation/rescheduling. Reopen only after current valid reacceptance.
- If vehicle/instructor eligibility changes externally, do not expose a session as open or permit start merely because a previously accepted response exists. Return actionable unavailability reasons.
- Persist assignment, response, warning acknowledgement and reacceptance events with actors and timestamps. Prefer established audit structures and transaction boundaries.

### 5.4 Conflict policy — revised final requirement

Use scheduled half-open intervals [start, end), so adjacent intervals are not overlaps. Compare tenant-wide where resource/actor identity requires it, subject to caller access. Ignore cancelled/completed reservations for normal future conflict checks; do not ignore an actual unresolved live activity or vehicle use.

| Condition | Decision |
| --- | --- |
| Instructor assigned to overlapping practical group sessions | Warning, explicit acknowledgement |
| Instructor assigned to overlapping written test training | Warning, explicit acknowledgement |
| Instructor's weekly availability does not match | Warning, explicit acknowledgement |
| Applicant scheduled into overlapping practical sessions, same or different class | Warning, explicit acknowledgement |
| Applicant scheduled into overlapping theory/practical sessions | Warning, explicit acknowledgement |
| Capacity exceeded | Warning, explicit acknowledgement |
| Duplicate live enrolment in same session | Hard conflict |
| Instructor unqualified, inactive or outside authorized branch | Hard conflict |
| Vehicle class incompatible, unavailable, outside allocation/maintenance constraints | Hard conflict |
| Same physical vehicle reserved for overlapping practical sessions | Hard conflict |
| Same vehicle used by another IN_PROGRESS session | Hard conflict |
| Applicant already has an ongoing individual driving activity | Hard conflict |
| Instructor already has an ongoing individual driving activity | Hard conflict |
| Vehicle already has an ongoing individual driving activity | Hard conflict |
| Instructor actively teaching a theory session while starting individual driving, or vice versa | Hard conflict |
| Missing/invalid required authorization at actual driving start | Hard conflict |

**This supersedes the earlier proposal to hard-reject overlapping applicant practical bookings.**

- Check conflicts at creation/allocation, material schedule changes, acceptance, enrolment/rescheduling, session start or activity start as appropriate. Different checks apply to planned reservations and actual execution.
- When an administrative actor allocates an instructor to overlapping scheduled sessions, record their acknowledgement. The instructor also sees and acknowledges the current conflicts on acceptance. Later edits must not reuse an unrelated or stale acknowledgement.
- An instructor may have two group practical windows IN_PROGRESS simultaneously only with separate available vehicles and compliant operational arrangements. Do not introduce a one-live-group-per-instructor uniqueness constraint for practical sessions.
- The individual-activity invariant remains strict. One live activity per instructor, applicant and vehicle across all relevant sessions/branches. An accepted warning never bypasses it.
- Extend only the necessary interfaces in theory training to detect cross-type scheduling warnings consistently when bookings/assignments are changed from either module. Preserve existing theory-to-theory hard conflict policy; do not silently relax it. Actual theory start must also reject an ongoing practical activity for that instructor; practical activity start must reject active theory teaching. A group practical window remaining open alone is not proof a particular student or instructor is actively driving.
- No generic resource scheduler, appointment slot allocation system, geographic travel-time engine or simultaneous multi-student driving capability in this chunk.

### 5.5 Structured warnings and acknowledgement contract

Warnings must be backend-generated, not inferred solely from UI state.

Illustrative response:

```json
{
  "code": "TRAINING_ACKNOWLEDGEMENT_REQUIRED",
  "warnings": [
    {
      "code": "INSTRUCTOR_SCHEDULE_OVERLAP",
      "conflicts": [{ "sessionId": "visible-session", "classCode": "A", "scheduledStartAt": "2027-01-05T02:30:00Z", "scheduledEndAt": "2027-01-05T04:30:00Z" }]
    },
    { "code": "INSTRUCTOR_OUTSIDE_WEEKLY_AVAILABILITY" }
  ],
  "acknowledgementRequired": true
}
```

Use the existing error conventions. Request acknowledgements scoped to the specific operation, actor, resource/booking revision and warning codes (or a server-issued fingerprint/version). Re-evaluate under transaction at write time, and require renewed acknowledgement if material warnings have changed. Never trust a client-supplied capacity count, arbitrary actor ID, conflict facts or permanent override flag.

Audit the acknowledged warning codes, facts/counts, operation, affected records, actor and timestamp. Return limited conflict metadata where a caller cannot see another branch's full session detail. Hard conflicts must have separate error codes and cannot be bypassed by acknowledgements.

---

## 6. Chunk 14C — Applicant enrolment

### 6.1 Conceptual participant model

```ts
PracticalTrainingParticipant {
  id
  tenantId
  sessionId
  licenceApplicationId
  applicationVehicleClassId
  applicationStageId
  trainingCycleId? // or current progression revision
  attendanceStatus
  attendedAt?
  attendanceSource? // QR / MANUAL
  attendanceRecordedByUserId?
  attendanceRecordedAt?
  trainingOutcome?
  feedback?
  outcomeRecordedByUserId?
  outcomeRecordedAt?
  noDrivingReason?
  enrolmentSource
  enrolledByUserId
  enrolledAt
  cancelledByUserId?
  cancelledAt?
  cancellationReason?
  absenceNotes?
  rescheduledFromParticipantId?
  createdAt
  updatedAt
}
```

- Link to the actual application vehicle class; resolve global class compatibility on the server.
- Reuse the existing application snapshot and QR identity for minimal authorized applicant display. Do not copy customer PII or document content into participant rows.
- Preserve attendance, cancelled enrolments, feedback and activity history. Prevent duplicate live enrolment within the same session; legitimate rebooking after a cancellation may create a new record.
- Conceptual enrolment sources: STAFF, INSTRUCTOR; reserve the use-case boundary for future CUSTOMER_SELF_SERVICE without implementing that actor or API now.
- Actor and enrolment source must be derived from authenticated context and authorized command path, not supplied by the client.
- Store current class-specific training cycle/version when relevant to prevent historical outcomes completing a reopened progression.

### 6.2 Enrolment actor and entry points

1. **Licence application Stages accordion:** choose the specific requested class, list upcoming accepted open sessions for that branch/class, select and enrol. If no suitable session exists, create/allocate a session first through the existing administrative workflow; it must be accepted before enrolment.
2. **Administrative session detail:** search eligible applications, add individually or in bulk (if existing patterns support a safe bulk contract).
3. **My Practical Training Sessions:** assigned instructor with enrolment permission can add participants to their own accepted future session or explicitly enrol walk-ins while IN_PROGRESS.

One authoritative use case handles enrolment. The actor's authorization depends on entry point; an instructor cannot manage another instructor's session simply by knowing its ID. No customer self-service routes in this chunk.

### 6.3 Applicant eligibility

- Same tenant and application operational branch as session; customer's original registration branch is not the session scope authority.
- Application is DRAFT, ACTIVE or ON_HOLD. Finalized applications cannot be newly enrolled or start an activity.
- The requested application class is current, not withdrawn/finalized/awarded, matches the session class and has applicable school practical training under the existing stage configuration.
- Do not reopen completed class training silently. Require explicit reopening for additional required training, or explicitly classify a retained/extra booking as supplemental practice that cannot mutate a completed cycle.
- No payment prerequisite, automatic package charge, automatic application activation, or general complete-document-checklist prerequisite for a booking.
- A valid Student Training ID is available for draft applications too; do not require activation to resolve their QR.
- Reject duplicate active enrolment in the same session. Allow multiple other bookings with scheduling-overlap warnings and acknowledgement.
- Do not require all requested application classes to have learner permits before enrolling/training one class independently.
- Revalidate state and class applicability on schedule edits, check-in and individual activity start.

### 6.4 Learner permit readiness — plan vs actual driving

Reuse the Chunk 13 class-specific readiness service, current effective entitlement, date validity, medical/restriction evidence and existing policy resolution. Do not reimplement DMT date equations here or derive authority from QR, application status, requested classes, training attendance or staff acknowledgement.

**Future booking:**
- Evaluate readiness for the intended session date, including the scheduled period where relevant.
- If required learner authorization is not yet recorded, expires before the planned session, or a relevant condition is unresolved, allow a conditional staff/instructor booking only after an explicit readiness warning acknowledgement. Show the specific issue and follow-up indicator; do not label the applicant cleared.
- A planned booking is not permission to drive. The only soft exception is reservation of a future school training place; attendance/non-driving instruction must remain distinct from a driving activity.
- Conditional booking cannot bypass tenant, branch, class, finalized status or duplicate constraints.
- Re-evaluate current readiness on reads and material changes; a stale booking-time result does not confer authority.

**Actual individual driving start:**
- Use actual server time/local business date and the exact requested class. Verify current valid class entitlement or another applicable explicitly evidenced lawful authorization through existing policy/readiness services.
- Block normal permit-dependent driving if required entitlement is missing, expired, revoked, not effective, or authorization cannot be established. Resolve unknown/conflicting required evidence and incompatible restrictions first; no generic override.
- Respect relevant medical/permit restrictions and vehicle compatibility. Do not infer medical clearance from a permit or vice versa; do not expose full clinical records to instructors.
- DRAFT/ON_HOLD may train if otherwise authorized. Do not require application activation or resumption solely for school training.
- Do not use official practical-test minimum age/waiting-period timing requirements as automatic learner-training blockers; use the training-specific readiness contract already established in Chunk 13.
- The system records and evaluates operational evidence, not an official licensing decision.
- If actual authorization changes during a live turn, stop the activity safely as appropriate, record its true end and prevent subsequent starts. Do not block ending a running activity solely because entitlement expired or the class's readiness changed after start.

These requirements implement the existing policy contract, not new DMT rules. If an alternative authorization or personal/adapted-vehicle scenario is not supported by existing domain data, surface the limitation for review rather than fabricating eligibility.

### 6.5 Applicant scheduled overlap — explicit revised policy

- Evaluate other live/future bookings using the applicant's stable customer identity within the tenant (or an equivalently enforced canonical applicant identifier), not only the class ID.
- Practical/practical and theory/practical time-window overlaps are soft warnings, including two distinct sessions of the same class. Check across authorized operations even when classes differ.
- Compute conflicts on new enrolment, rescheduling, material session schedule changes and walk-in enrolment. Include existing in-progress windows where relevant; do not assume group participation means active driving.
- Allow authorized staff/instructor to acknowledge and proceed. Use narrow acknowledgement scoped to the current request and audit it.
- An existing open individual activity is not a duplicate group enrolment and does not require ending the first group session; actual simultaneous activity is still blocked by the start command.
- Preserve theory-to-theory booking constraints in Chunk 11. Add minimal cross-type warning integration where necessary so creation order does not change the policy.
- Customer self-service overlap policy is deferred. Do not accidentally grant staff override permissions to a future customer actor.

### 6.6 Capacity

- Configured capacity is a soft scheduling limit; count all non-cancelled active bookings, including conditionally booked places. Cancelled bookings release capacity. Attendance outcomes do not release a previously used slot during the live session.
- Allow adding the 11th participant to a capacity-10 session when the authorized actor explicitly acknowledges the warning.
- Evaluate counts including the proposed net change/bulk additions under transaction. Audit capacity, count before/after, participant(s), actor, acknowledgement time.
- Missing capacity means no configured booking limit, not unlimited physical occupancy permission. No override of actual supervision, vehicle or legal safety constraints.
- An optional estimated average available time per applicant could be derived from scheduled duration divided by expected participant count; defer any time-guarantee or exact scheduling logic. This estimate is not actual training time.

### 6.7 Cancellation, absence and rescheduling

- Cancel pending enrolments with reason/actor/timestamp; do not delete history.
- Rescheduling a pending booking must validate destination eligibility, resources, acceptance, capacity and scheduling warnings before cancelling the source. Commit both atomically; on any failure the original booking stays.
- After ABSENT, create a new booking and preserve the absence. After MORE_TRAINING_REQUIRED or attended-without-driving, create another booking as appropriate.
- Never move historical attendance/activities to a new session by modifying its foreign key.
- Do not cancel an active driving activity mid-turn via enrolment deletion. End the actual activity first and preserve facts; use explicit audited lifecycle coordination.
- Material session edits requiring instructor reacceptance preserve existing bookings but block new ones until acceptance; staff must review affected participants.
- Cancelling an entire scheduled session cancels live pending bookings atomically and preserves historical records.
- Walk-ins must be explicitly enrolled by an authorized actor; QR lookup alone does not enrol them. IN_PROGRESS admission is a controlled path for the current accepted instructor or appropriately authorized administrative staff, subject to resource validity, current scope, eligibility, capacity and overlap warnings.

## 7. Chunk 14D — Instructor workspace and session lifecycle

### 7.1 Personal workspace

Implement My Practical Training Sessions from authenticated staff identity and its instructor profile. Do not accept an arbitrary instructor ID as a personal-list scope.

- Current assignments only for normal personal session list, with awaiting acceptance, upcoming, in-progress, completed and cancelled views. Retain prior assignment history in authorized historical/admin views.
- Derive current/authorized branch scope from the same validated X-Branch-Id and staff access model used by existing endpoints. A trainer with administrative permissions may access wider data through authorized administrative routes, not by altering the identity of the personal workspace.
- Return class, date/time, vehicle/allocation summary, capacity, current acceptance status, branch/location, relevant warnings, actual times, roster and counts via suitable list/detail projections.
- Provide server-derived action capability hints (`canAccept`, `canDecline`, `canWithdrawAcceptance`, `canStart`, `canComplete`, `canEnrol`, `canCheckIn`, `canStartActivity`, `canRecordFeedback`) and blocking reasons. Recheck permissions and invariants on all mutations.
- A reassigned instructor loses authority to respond/start/complete using stale UI data. Reveal only necessary applicant data to assigned instructors with permission.

### 7.2 Start session

Only current assigned accepted instructor can transition SCHEDULED → IN_PROGRESS, even when another user has admin rights. Within one consistency boundary:

1. Authenticate tenant staff, validate tenant access, branch access, permission and assigned profile identity.
2. Load and lock/conditionally update the session/current assignment and relevant physical vehicle resource.
3. Confirm SCHEDULED and that acceptance applies to the current resource/time/location/class revision.
4. Recheck instructor qualification and operational eligibility, current vehicle compatibility, handover/rental access, maintenance status and exclusive live use.
5. Confirm starting odometer or authorized exception as described below.
6. Record the actual start timestamp from the server, startedByUserId and starting odometer reference, then transition IN_PROGRESS and write attributable audit.
7. Return actual times, refreshed capabilities and operational warnings.

- A planned session may start earlier/later than scheduled if authorized resource availability supports actual execution; flag unusual timing and actual access conflicts. Do not allow starting solely because the originally scheduled time has arrived.
- Multiple in-progress group practical sessions under one instructor are permitted where separate available vehicles are assigned. Do not infer that each group session's entire window represents direct driving supervision.
- Do not start a second live session for the same physical vehicle, including when its first session has overrun its original booking.
- Do not require every enrolled applicant to be present or have valid permit evidence just to start a group session; actual driving authorization is checked individually.
- Starting, assignment replacement, cancellation and vehicle allocation changes must be race-safe. A network retry must not reset actual start time or duplicate a ledger entry.

### 7.3 Odometer integration

Record only session-level vehicle mileage.

```ts
// Illustrative sources: reuse existing vehicle-domain naming conventions
PRACTICAL_TRAINING_START
PRACTICAL_TRAINING_END
```

- Use the existing odometer history/ledger service. Store source reference to session, physical vehicle and applicable rental/allocation reference, operational branch, measured reading, recorded-at timestamp and actor using existing conventions.
- A session stores references to exactly one ordinary start reading and one ordinary end reading. Do not duplicate authoritative numeric readings in a separate training-only ledger.
- Start reading must be consistent with the vehicle's latest authoritative reading. End reading must not regress below the session start or intervening authoritative readings, except through the established audited odometer correction workflow. Use actual units and numeric precision from the vehicle module.
- Equal start/end readings are valid; do not fabricate distance or assign total session distance to each participant.
- Create readings and lifecycle updates atomically, or use the established transaction/outbox design with equivalent integrity. An incomplete/failed start/end must not leave a duplicate ledger event or falsely report transition success.
- Ledger events are unique by originating session and event type under ordinary execution, with explicit versioned/audited correction handling if needed.
- Use a minimal explicit exception for vehicles without an odometer or unavailable readings: require permission/approved exception policy, reason, affected start/end, actor and time. Never request fabricated readings; report distance as unknown if either measurement is missing. Preserve a record of the exception. Do not use zero to represent unknown.
- If ordinary end reading cannot be captured due to breakdown/device failure, allow the existing authorized exception path to close the operational session without inventing mileage.
- Maintain existing odometer timeline validation for handovers/returns, rentals, service readings and other users across branches. Training reads/writes must use the same vehicle-domain locking/correctness boundary as other odometer events.
- A training session does not automatically create a maintenance alert, service record, rental handover/return or financial charge. Existing vehicle logic can consume authoritative readings.

Illustrative inter-branch example:

| Odometer (km) | Source | Operational branch |
| ---: | --- | --- |
| 45,200 | Internal handover | Branch A, owner |
| 45,205 | Practical training start | Branch B, borrower |
| 45,236 | Practical training end | Branch B, borrower |
| 45,240 | Internal return | Branch A, owner |

One physical vehicle ledger; training distance = 31 km, loan-period distance = 40 km. Neither is attributed as mileage to individual applicants. Apply equivalent existing rental odometer recording to external rental allocations supported by the vehicle module.

### 7.4 Complete session

Only the assigned accepted instructor can transition IN_PROGRESS → COMPLETED.

- Revalidate tenant, branch, session state and current assignment under transaction. Lifecycle performer identity must match the assigned instructor; no higher-role bypass.
- No individual driving activity in that session may remain open. Return a conflict with actionable authorized references; do not silently stop all timers or fabricate end times.
- Resolve every non-cancelled participant as ATTENDED or ABSENT. For PENDING rows, offer explicit review/confirmed bulk absence, recording attribution per participant. Never infer absence from a lack of training activities.
- Attended participants who never drove remain ATTENDED with zero completed driving duration and an explanatory no-driving reason. Permit future booking.
- Pending feedback is allowed; do not block physical completion because a note is missing. Such participants remain incomplete unless an independently valid current-cycle outcome already exists.
- Capture ending odometer or valid explicit exception, actual end timestamp and completion actor; ensure end is not before start or any completed activity end.
- Release live vehicle-use reservation and write audit atomically with transition and odometer event. A retry must not change original actual end or duplicate end reading.
- End/close operations should record actual facts even if a permit or vehicle eligibility condition changed after start; do not permit a new activity with invalid conditions. Preserve ordinary tenant/actor authorization and raise follow-up for unavailable actors. Do not fabricate a substitute instructor response.
- If a session legitimately ran with zero applicants or no driving turns, it may still be completed with actual times, reading/exception and explanatory notes. Do not invent attendance/outcomes.
- After completion, no new enrolments or activities; only explicit authorized historical feedback/corrections according to the next sections.

### 7.5 V1 limitation and operational attention

No administrative force-start, force-completion, instructor takeover, mid-session vehicle replacement or automatic completion. Where an assigned instructor becomes unavailable or their account/tenant access is revoked, show unresolved sessions/activities for authorized operational review; do not create hidden guard bypasses. Any emergency recovery feature must be separately designed and audited.

---

## 8. Chunk 14E — Individual practical training, attendance and feedback

### 8.1 Attendance

```ts
enum PracticalTrainingAttendanceStatus {
  PENDING
  ATTENDED
  ABSENT
  CANCELLED
}
```

- Record attendance only for an eligible non-cancelled participant within an in-progress session, using QR/manual source, authenticated actor and actual server time.
- Assigned instructor can manage their session roster; properly authorized administrative staff may record attendance where supported by existing theory patterns. This does not entitle admin staff to start or end individual driving or the session.
- Check-in represents arrival/presence, not actual driving and not training sufficiency.
- An applicant may attend without receiving a driving turn. Preserve attendance, record no-driving reason and allow rescheduling.
- Mark ABSENT explicitly (optional absence note), not automatically from a missing activity. CANCELLED and ABSENT remain distinct.
- Starting an eligible individual activity may atomically mark a PENDING enrolment ATTENDED if explicit in the command and otherwise authorized; do not silently reverse ABSENT/CANCELLED.
- Do not change attendance to ABSENT/CANCELLED when an actual activity exists unless an explicit authorized correction preserves and reconciles the history.

### 8.2 Student QR resolution

Reuse the application-level opaque scan identifier and Student Training ID from Chunk 9F. It exists even for DRAFT applications.

- QR is identification, not authentication, consent, admission or permission to drive. Authenticate and authorize every scan and every mutation.
- Resolve only within authorized tenant, branch, selected session and actor scope; match the current application class to the session class.
- Provide minimal roster confirmation: name, authorized photo, application number, session class, enrolment/attendance status, current class-specific training readiness and applicable operational restrictions. Prior same-class training notes may be returned where necessary/authorized. No unrestricted identity documents, financial records, full medical details, or private permit attachments.
- When roster member is PENDING, allow explicit check-in. For already attended, return idempotent current state; do not reset attendance timestamp.
- For eligible but unenrolled applicant, return NOT_ENROLLED and whether explicit walk-in enrolment is available. Never auto-admit on scan; ordinary eligibility/capacity/warning rules apply. Inaccessible/unknown identifiers receive a generic non-disclosing response.
- Manual authorized lookup by roster name/application number identifier is always available when camera fails. Reuse existing authorized application search for eligible walk-ins.
- Resolve/identify on scan; use an explicit Start Training command afterwards to prevent accidental repeated scans from toggling timers. Use explicit End Training for the active activity; never infer end from a second scan.
- Do not log raw scan IDs or add them to audit payloads. Apply existing rate limiting and abuse protections.

### 8.3 Individual activity model

```ts
PracticalTrainingActivity {
  id
  tenantId
  participantId
  // Stable identity references if needed to enforce DB concurrency
  applicantCustomerId
  instructorProfileId
  vehicleResourceId
  startedAt
  endedAt?
  durationSeconds? // derived from authoritative finalized timestamps
  startedByUserId
  endedByUserId?
  notes?
  createdAt
  updatedAt
}
```

- Persist stable applicant, instructor and physical vehicle identity as required by the concurrency implementation; enforce consistency with parent records, never accept arbitrary IDs from the activity DTO.
- One activity is one actual individual driving turn, not the session attendance period.
- Open activity: endedAt is null (or existing equivalent active status); finalized activity has recorded end. Duration must be nonnegative.
- Use authoritative actual server timestamps for ordinary start/end. If storing durationSeconds, compute from finalized timestamps in one place using consistent rounding and transactionally maintain it on permitted corrections. Never accept client-supplied duration as truth.
- Return active start timestamp to UI for a live elapsed timer; the browser counter is display-only.
- Sum completed activities to calculate per-participant, per-class and applicant totals. Keep unfinished activities separate; never include a live timer as finalized duration.
- Do not infer individual distance or driving time from session-level elapsed time or odometer.
- An activity duration represents the recorded actual exercise window; document that breaks not separately stopped are included. No GPS tracking, telematics, stopwatch pause engine or automatic time deduction in V1. End and start another turn to capture actual interruptions.

### 8.4 Explicit start driving activity

Only the current assigned accepted instructor, with execution permission, may perform the actual activity start/end actions in V1.

Within an atomic transaction:

1. Authenticate tenant/branch/actor and authorize assignment to the selected ongoing session.
2. Resolve participant and its exact current requested application class. Verify enrolment, non-cancelled attendance, class applicability, current lifecycle and current training-cycle state.
3. Re-evaluate instructor qualification, active profile, branch entitlement and actual vehicle availability/allocation.
4. Evaluate training-specific driving authorization and applicable restrictions for actual local date/time using Chunk 13/10 services.
5. Enforce all exclusive live activity rules by stable tenant-scoped applicant/customer, instructor and physical vehicle identities. Reject if any has a currently open activity elsewhere. Also reject a practical driving start for an instructor actively teaching theory.
6. Resolve attendance to ATTENDED if explicitly requested and eligible, and write the new activity start with server time, actor and audit.

**Required hard conflict example:** Applicant's Class A activity starts 08:25. Attempt to begin Class B at 08:40 must fail while A is open. End A at 08:45; B at 09:20 now succeeds even though the Class A session remains IN_PROGRESS. The same invariant applies across classes, sessions and relevant branches.

- A scheduled overlap acknowledgement never bypasses the actual-execution conflict.
- Do not apply a broad "applicant is in another IN_PROGRESS group session" rejection; inspect actual individual activity state.
- Do not start a turn in a completed/cancelled session or for a withdrawn/finalized class/application.
- Concurrent starts from different instructors/sessions must serialize correctly. An idempotent retry may return an existing activity only if it corresponds to the same command; never treat an unrelated competing activity as a successful new start.

### 8.5 Explicit end driving activity

- End by activity ID in the selected session/participant context; validate assignment and authorization. Set endedAt from actual server time and endedByUserId from authenticated actor, and calculate finalized duration.
- A duplicate end request must return the original result rather than extending the activity.
- Finalize activity promptly even if feedback is not entered yet. A missing feedback note must not prolong the driving timer.
- Permit multiple sequential turns for the same participant within a session. For example 15 minutes + 10 minutes = 25 minutes, not the interval from the start of the first turn to the end of the last.
- Ending an activity is a factual closure action. Do not demand reauthorization to drive merely to stop an ongoing timer; prevent future starts if readiness is now invalid.
- Do not end another instructor's activity or convert a scan into an implicit end.
- Audit any authorized historical timestamp correction with prior/new facts, reason, actor, source and recalculated totals; validate against actual session bounds and instructor/applicant/vehicle activity overlaps. Corrections must not create an impossible timeline or fake performance on someone else's behalf.

### 8.6 Individual feedback and outcome

```ts
enum PracticalTrainingOutcome {
  SUFFICIENT
  MORE_TRAINING_REQUIRED
}
```

- A participant may have null outcome until assessed. Require ATTENDED with at least one legitimate finalized driving activity and no currently open activity for the participant before recording a practical driving sufficiency outcome.
- Record a nonblank validated feedback note for BOTH outcomes, outcome actor, recorded timestamp and progression-cycle reference.
- End each driving turn without requiring a full outcome. Capture overall participant/session/class feedback when instructor has evaluated the student's actual practice; optional activity note may capture a specific turn.
- Only the assigned eligible instructor with appropriate permission records the normal instructional outcome. Any separately authorized historical correction must record actual correcting actor/reason without impersonating the instructor. Do not allow generic admin field editing as a bypass.
- Outcomes may be recorded during or after session completion. Feedback pending must remain visible for follow-up; no invented SUFFICIENT on session completion.
- A participant who attends but never drives cannot receive driving time or normal sufficiency outcome from that session; record why and rebook.
- If a participant with a recorded assessment takes another turn later in the same session, preserve prior assessment history. Require explicit reassessment when the old outcome is no longer intended to represent current progress; do not silently flip a class's completion based on a new booking/turn.
- Late outcome from a prior progression cycle must not complete a reopened class; if historical edits to finalized/withdrawn applications are allowed by existing project policy, they must not resurrect stage progress.
- Structured skill scoring, per-manoeuvre rubric and dynamic assessment templates are out of scope. Plain feedback and the two outcomes are sufficient.

---

## 9. Chunk 14F — Class-level application progression

### 9.1 Reuse the canonical application stage

The existing application's PRACTICAL_TRAINING stage remains the aggregate source of workflow status. Unlike theory training, practical training is class-specific.

Track the progression of each current required application vehicle class using the existing class-level stage/progression model if one exists. If not, introduce a minimal class-level training projection/history compatible with stage applicability, amendments and cycle tracking. Avoid creating a second independent overall practical-training status.

Illustrative display mapping:

| Current class cycle condition | Class progress |
| --- | --- |
| No training activity or booking | Pending |
| Enrolled / attended / driving activity occurred | In progress |
| Absent, no driving turn, or needs rescheduling | In progress with follow-up |
| Driving completed but feedback pending | In progress with pending feedback |
| MORE_TRAINING_REQUIRED | In progress with additional-training follow-up |
| Valid current-cycle SUFFICIENT | Completed |
| Explicitly reopened | In progress (new cycle) |
| Exempt/not required/withdrawn | Existing applicability semantics; exclude from required aggregate |

The aggregate stage is COMPLETED only when every currently applicable required class has a valid completed progression. If no class requires school training, use existing not-required/applicability conventions rather than inventing a completed assessment.

- Do not complete a class from a number of sessions, duration threshold, attendance or session completion.
- Do not mark an official trial eligible or passed from school training sufficiency. Chunk 15 evaluates official prerequisites independently and can use school training as an input/advisory.
- Preserve actual completed classes if another class is booked or needs more practice.
- A class already awarded/withdrawn/finalized should follow existing class lifecycle semantics, not silently reset or reintroduce an outstanding requirement.
- If all bookings cancel before any activity on a pending class, follow existing incomplete-stage convention, preferably Pending when no activity or live booking remains.

### 9.2 Completion and reopening cycles

A completion is an explicit school assessment in the applicable current class cycle.

- Bind participation/outcome to class-specific progression cycle or existing stage history revision. Preserve historical attendance, durations and sufficient results.
- Reopen a completed class explicitly with authorized actor, nonblank reason and timestamp. Create a new cycle/revision and recompute aggregate stage; do not erase prior history.
- Example: Class B passed school training, then future official practical trial fails → reopen Class B only; completed Class A stays completed.
- Extra practice after completed training can be explicitly marked supplemental or require reopening if the intent is new required training. A supplemental booking must not automatically regress the completed class or complete a newer cycle.
- On sufficient outcome, identify any upcoming bookings for the same class and offer explicit cancellation or retention as supplemental practice. Do not silently cancel scheduled sessions that may still be operationally useful.
- Late corrections may invalidate a completion or change derived state only through existing authorized correction/reconciliation rules; do not let a stale outcome overwrite a newer progression decision.

### 9.3 Application class amendments

Use the existing class-amendment service as the authority; do not create a second route for requesting/removing vehicle classes.

**Add class:**
- New requested class begins its own practical training progression and permit-readiness evaluation.
- Existing unaffected completed classes, history and written/medical/permit records remain unchanged.
- Re-evaluate aggregate practical-training stage for the new required class.

**Remove class:**
- Cancel future pending bookings for that specific class with explicit reason and actor attribution.
- Preserve all attended sessions, actual activities, time, feedback, assessment, vehicle mileage and historical financial records.
- Exclude withdrawn class from required current progression; recompute aggregate.
- Prevent new activities for the withdrawn class. Do not remove a class while it has an open actual activity without first resolving factual activity closure.
- If re-added, follow the existing amendment identity/cycle semantics; do not automatically treat a withdrawn historical completion as sufficient for a new progression cycle.
- Financial package revisions already belong to the established application finance module. Do not add or refund training fees automatically.

### 9.4 Application lifecycle integration

- DRAFT and ON_HOLD may enrol, attend and undertake authorized practical driving even if documents/payment/activation are pending. Hold still prevents normal official exam/trial progression in existing/future modules.
- Transition to a finalized application status: preserve actual recorded history, stop new bookings and turns, cancel future pending bookings with reason; coordinate any active driving activity before finalization so factual timing remains intact.
- A session may include applicants from many applications; finalizing/removing one must not cancel the whole session.
- Permit, medical or resource changes should expose blocked/conditional bookings dynamically and prompt review. Do not retroactively invalidate genuine recorded participation or treat school training as official permission.
- Protect state transitions against concurrent enrolment, session start, individual activity start, outcomes, class amendment and application finalization. Avoid partial writes or hidden stage reactivation.

### 9.5 Application read model

For the existing Practical Training card in the Stages accordion, return:

- Aggregate stage status and count of completed required classes.
- Per current requested class: status, current cycle, required/supplemental state, upcoming bookings, attended session count, completed driving activity count and total duration, absent/no-driving follow-up, latest relevant feedback/outcome and pending outcomes.
- Class-specific permit/training-readiness indicator using shared service, distinct from official practical-test eligibility.
- Paginated history including previous cycles, withdrawn classes and cancelled/absent bookings.
- Relevant allowed actions (schedule, reopen, cancel/reschedule, view feedback); no duplicate finance or permit editing UI.
- History and current-cycle metrics must be clearly distinguished. Report lifetime activity time separately from current-cycle totals as needed.

---

## 10. Chunk 14G — Cross-module integration, API and security

### 10.1 Suggested API contract

Adapt endpoints, DTOs and HTTP conventions to the actual project rather than duplicating existing routes.

```http
# Administrative sessions/resources
GET    /tenant/practical-training/sessions
POST   /tenant/practical-training/sessions
GET    /tenant/practical-training/sessions/:sessionId
PATCH  /tenant/practical-training/sessions/:sessionId
POST   /tenant/practical-training/sessions/:sessionId/cancel
PUT    /tenant/practical-training/sessions/:sessionId/vehicle
PUT    /tenant/practical-training/sessions/:sessionId/instructor
GET    /tenant/practical-training/eligible-vehicles
GET    /tenant/practical-training/eligible-instructors

# Personal workspace / current assignment response
GET    /tenant/practical-training/my-sessions
GET    /tenant/practical-training/my-sessions/:sessionId
POST   /tenant/practical-training/sessions/:sessionId/accept
POST   /tenant/practical-training/sessions/:sessionId/decline
POST   /tenant/practical-training/sessions/:sessionId/withdraw-acceptance

# Application/session booking
GET    /tenant/licence-applications/:applicationId/vehicle-classes/:applicationClassId/practical-training/available-sessions
GET    /tenant/practical-training/sessions/:sessionId/eligible-applications
GET    /tenant/practical-training/sessions/:sessionId/participants
POST   /tenant/practical-training/sessions/:sessionId/participants
POST   /tenant/practical-training/sessions/:sessionId/participants/:participantId/cancel
POST   /tenant/practical-training/sessions/:sessionId/participants/:participantId/reschedule
POST   /tenant/practical-training/sessions/:sessionId/walk-ins

# Execution / attendance / individual activity
POST   /tenant/practical-training/sessions/:sessionId/start
POST   /tenant/practical-training/sessions/:sessionId/complete
POST   /tenant/practical-training/sessions/:sessionId/scan
POST   /tenant/practical-training/sessions/:sessionId/participants/:participantId/attendance
POST   /tenant/practical-training/sessions/:sessionId/participants/:participantId/activities/start
POST   /tenant/practical-training/sessions/:sessionId/participants/:participantId/activities/:activityId/end
POST   /tenant/practical-training/sessions/:sessionId/participants/:participantId/outcome

# Application training progression and history
GET    /tenant/licence-applications/:applicationId/practical-training
GET    /tenant/licence-applications/:applicationId/vehicle-classes/:applicationClassId/practical-training/history
POST   /tenant/licence-applications/:applicationId/vehicle-classes/:applicationClassId/practical-training/reopen
```

- Use explicit unassign/reassign semantics on resource commands, not unrestricted PATCH of IDs/statuses.
- Support pagination, deterministic ordering and bounded date-range filtering.
- Provide structured hard-conflict vs acknowledged-warning responses; no policy logic duplicated only in frontend.
- Normal execution request carries only needed identifiers/reading/note/action, not tenant/branch/actor/timestamps/duration/status forged by client.
- Require assignment/session revision for instructor response/material edits where concurrency design needs it.
- Return updated state/capabilities after mutations so UI can resolve stale data. Conflicts should be actionable but non-disclosing to unauthorized actors.
- Use idempotency/conditional update/concurrency patterns already in project.

Illustrative enrolment command:

```json
{
  "licenceApplicationId": "application-id",
  "applicationVehicleClassId": "specific-requested-class-id",
  "acknowledgements": ["APPLICANT_SCHEDULE_OVERLAP", "SESSION_CAPACITY_EXCEEDED"],
  "warningRevision": "server-derived-current-warning-revision"
}
```

Exact warning receipt/version design may follow current conventions; backend recomputes conflicts and counts and binds acknowledgement to the requested operation. No acknowledgement can override actual activity exclusivity or vehicle resource constraints.

Illustrative start session:

```json
{ "odometerReading": 45200 }
```

Use the existing vehicle DTO units and exception representation. For a valid missing-reading exception, require corresponding authorization, reason and affected event instead of an invented numeric value.

Illustrative individual outcome:

```json
{
  "trainingOutcome": "MORE_TRAINING_REQUIRED",
  "feedback": "Needs additional practice with reversing and steering control."
}
```

### 10.2 Future customer self-service boundary

Design enrolment as a reusable application use case, not controller-specific business logic.

```ts
enrolParticipant({
  scope,            // verified tenant and branch
  actor,            // verified authenticated actor
  sessionId,
  applicationId,
  applicationClassId,
  source,           // derived from authenticated context
  acknowledgements
})
```

- V1 implements STAFF and INSTRUCTOR only. No public/customer booking routes, mobile app, customer JWTs or additional actor type required by this chunk.
- A future customer actor must only enrol their own authorized application, through normal class/branch/permit/session policy. Never trust a submitted customer ID or enrolment source.
- Return an available-session projection with capacity, conflicts/readiness hints and booking eligibility to support future callers.
- Current staff/instructor capacity override remains explicit and permission-scoped. Future self-service should normally enforce configured capacity without overbooking; overlap/conditional booking policy for customers is deferred.
- Ensure last-slot booking can be made atomic without redesigning the enrolment model.
- Do not use Student Training ID as a login or public bearer credential.

### 10.3 Permission and actor matrix

Use existing tenant roles / granular permission constants; do not hardcode role names as the only policy. Front-desk-or-higher means the actual authorized operational permissions.

| Action | Authorized administrative staff | Current assigned instructor with permission | Other instructor |
| --- | --- | --- | --- |
| Create session / edit schedule / allocate resources / cancel scheduled session | Yes | Only with additional administrative permission | Only with additional administrative permission |
| View admin list/details | Yes, scope-limited | Only with additional administrative permission | Only with additional administrative permission |
| View personal sessions | If also assigned | Yes, own scope | Own assignments only |
| Accept / decline / withdraw current assignment | Only if also current assigned instructor | Yes | No |
| Enrol/cancel/reschedule participant | Yes | Yes, own eligible session and applicable state | No, unless administrative permission |
| Check-in / record absence | Yes, authorized | Yes, own session | No, unless administrative permission |
| Start/end group session | Only if current assigned accepted instructor | Yes | No |
| Start/end individual driving | Only if current assigned accepted instructor | Yes | No |
| Record normal instructional feedback/outcome | Only if current assigned instructor | Yes | No |
| Audited historical correction / reopen class progression | Explicit authorized permission | If specifically authorized and scoped | Not by instructor role alone |

Tenant admins are not exempt from performer identity, assignment acceptance, resource exclusivity or driving readiness. Super-admin/platform actors do not become tenant operational instructors.

- Tenant access restrictions: reuse the actual TenantAccess/subscription guard implementation. If access enforcement is still missing from the project, flag it as a release gap and integrate the established guard or required minimal foundation; do not silently expose suspended schools' operational actions. Follow existing authorized recovery/access policy.
- Verify selected X-Branch-Id belongs to the tenant and actor has branch permission before every ordinary scoped action. Instructor assignments, vehicle allocation grants, application class and session IDs must all be authorized independently.
- Avoid IDOR through participant/activity/assignment nested routes. Validate actual parent-child association; a valid session ID must not authorize a participant from another session.
- Tenant scoping is not just a controller concern: enforce repository filters, relation integrity, trusted actor identity and scoped reads/mutations.
- Tenant-wide conflict detection is internal and must not leak foreign branch or customer records. Return minimal generic warning/conflict when caller lacks detailed view permission.
- No new plan-limit counters for sessions or participants unless explicitly defined by existing product plan. Reuse active tenant/plan policies; vehicle/instructor limits belong to existing resource creation modules.
- Protect sensitive information and document access; no unnecessary NIC/passport/medical details in roster reports or raw QR/official permit tokens in logs.

### 10.4 Transactions and concurrency

Use the project's Prisma transaction and repository patterns. Coordinate relevant shared resources and use database-enforced invariants wherever practical (e.g. PostgreSQL partial unique constraints, exclusion constraints, locks or conditional writes; align with existing schema/migration strategy). Do not rely on an unprotected read-then-write check.

Critical invariants:

- One current instructor assignment/revision per session; only current version can accept/start.
- One live enrolment per application class/application in each session. Historical cancelled rows retained; retries cannot duplicate active enrolments.
- One exclusive scheduled reservation of a physical vehicle for overlapping intervals across branches, plus at most one live practical session holding that vehicle. Release at completion/cancellation as applicable, not just scheduled end.
- **No uniqueness or exclusion rule prohibiting scheduled applicant/instructor overlap across practical sessions.** These are acknowledged warnings.
- At most one open individual activity per tenant + stable applicant/customer identity, per tenant + instructor identity, and per tenant + physical vehicle identity. Ensure keys are consistent with parent session/participant so different class/branch IDs cannot bypass uniqueness.
- Prevent incompatible instructor actual theory/practical execution in both start directions with shared concurrency coordination; do not rely on separate non-atomic service checks.
- Race-safe capacity/count acknowledgement and warning recalculation; concurrent future self-service last-slot policy must be supportable without broad redesign.
- Start vs reassign/cancel/reschedule/vehicle unavailability; session complete vs walk-in/start activity/check-in; activity start vs application class removal/finalization/permit revocation; activity end vs session complete; feedback vs reset/reopen/amendment; odometer updates vs handover/return/maintenance.
- Start/end session and ledger events must be consistent and idempotent. Do not create a second start or end event due to retries.
- Reschedule preserves source booking until target validation succeeds. Class changes, cancellations and stage aggregate recomputation must be transactionally consistent.
- Derive finalized duration from timestamps and prevent contradictory historical intervals during authorized corrections.

Use consistent lock ordering and handle retryable serialization/unique/exclusion conflicts via existing error patterns. If cross-module mutations cannot share a transaction executor, design an explicit consistency mechanism with the reviewer; do not claim atomicity that is absent. Scope out broad refactors; add only the minimal shared operational conflict and readiness interfaces needed.

### 10.5 Audit and operational reporting

Reuse current audit module. Record actor, tenant, operational branch, authoritative resource/source references, server timestamp, and old/new values or reason as appropriate.

Events include:
- Session created, edited, rescheduled, cancelled, started, completed.
- Vehicle resource/loan allocation assigned, removed, changed.
- Instructor assigned, reoffered, replaced, accepted, declined, withdrew; prior response superseded.
- Scheduling, capacity, conditional permit and material-change warning acknowledgements.
- Participant enrolled/walked in, cancelled, rescheduled, checked in, marked absent, attended without driving.
- Individual activity started/ended/corrected.
- Odometer start/end recorded; exception and correction.
- Feedback/outcome recorded/corrected, class progress completed/reopened, aggregate stage changed.
- Class amendment/finalization-triggered booking cancellation and relevant follow-up.

Do not invent a separate training financial ledger. Preserve future reporting foundations:

| Area | Metrics enabled |
| --- | --- |
| Applicant | Sessions, attendance/absence, completed activities, actual recorded duration per class, feedback and progression history |
| Instructor | Assignments/acceptance/decline, sessions conducted, unique trainees, sum of individual driving activity time |
| Vehicle | Session usage, known distance, mileage history and loan/rental utilization |
| Branch | Future availability, participant counts, attendance, overbookings, unresolved feedback, rescheduling needs |

Keep planned window, group actual elapsed time, individual exercise time and distance separate. Summing overlapping group windows can overstate instructor time; do not label that sum actual work time. No allocation of total session kilometres to individual trainees. Dedicated analytics dashboards, maintenance warning rules, payroll and cost allocation are future scope.

---

## 11. Frontend integration contract (tenant app)

The existing `drivingschoolhq` Next.js app consumes backend endpoints through its BFF. No frontend database, browser-visible access/refresh tokens or direct backend call.

### 11.1 Navigation

```text
Trainings
├── Written Test Training
├── My Written Test Sessions
├── Practical Training
└── My Practical Training Sessions
```

- Administrative Practical Training page: filterable session list, schedule and resource selection, instructor response, open/bookable state, roster management and outstanding follow-ups.
- My Practical Training Sessions page: pending responses, upcoming, live and historical own sessions. Instructor accepts/declines, starts/completes, checks in, starts/ends a particular participant's turn and enters feedback.
- Application detail → Stages → Practical Training accordion: per-class progress, upcoming sessions, activity/duration/feedback history, schedule/reopen/reschedule actions.
- No separate customer app, new permit sidebar or unrelated vehicle/financial UI in this chunk.

### 11.2 Suggested session detail interaction

1. Staff selects scheduled time/class and optionally vehicle/instructor.
2. Show incomplete/pending acceptance indicators and hard validation issues. Display warning dialogue for instructor overlaps/availability; retry only after explicit acknowledgement.
3. Instructor sees assignment snapshot, capacity, warnings and Accept / Decline actions.
4. Accepted session becomes available for enrolment; staff/instructor adds eligible students. Show structured overlapping applicant/conditional permit/capacity warning before submit.
5. Instructor begins actual session with starting odometer/authorized exception.
6. Participant arrives: QR scan or manual lookup → confirm/check-in; for unenrolled eligible student show explicit walk-in action.
7. Start Training is a distinct action: check current readiness, ensure no conflicting live activity, then render live timer from server start timestamp.
8. End Training finalizes elapsed time immediately. Show note/outcome form; pending feedback can be entered later. A student may take another sequential turn.
9. Complete session: resolve outstanding attendance, verify no open activity, capture ending odometer/exception; display pending feedback follow-up.
10. Refresh class-level progress in the application Stages card after outcome/corrections.

- The instructor should be able to move between two permitted live group sessions without creating two simultaneous individual training timers. Display the current active turn/block reason if trying to start another.
- Never show the whole session duration as the student's driving time.
- For conditional bookings, clearly show "Permit/readiness review required"; do not present as permission to drive.
- On material reassignment/schedule edit, show reacceptance required and affected bookings.
- Render structured backend warnings and hard errors faithfully. Do not hide hard conflicts behind an override button.

### 11.3 Frontend structure

- Follow existing route groups and feature-local components in `app/(dashboard)/`.
- Use domain hooks under `hooks/` with TanStack Query; browser fetches only `/api/proxy/tenant/...`. Keep shared API types in `types/`.
- Use existing query invalidation and URL filter/pagination patterns; invalidate session lists, personal list, resources, roster, activity, application stage and odometer history after related successful mutations.
- Use shadcn/ui, Tailwind, react-hook-form + Zod, Sonner and existing Student Training ID/QR scanner affordances.
- Server remains authoritative for permission, warning, capacity, actual time, duration, permit readiness and concurrency. Camera is optional frontend functionality; preserve manual lookup.
- No offline sync, push notification service, WhatsApp integration or public booking UI required.

## 12. Acceptance criteria and verification plan

Test at the relevant layers: unit tests for domain rules/date evaluation and service transitions, repository/integration tests for database integrity and concurrent writes, and API/e2e tests for guards, branch isolation and endpoint contracts. Mocked unit tests alone do not prove PostgreSQL race safety. Follow current test harness conventions.

### 14A — Session management

- [ ] Create a future session with class/time but no instructor/vehicle; remains scheduled and non-bookable.
- [ ] Reject invalid class, class not offered by branch, invalid time range and invalid capacity; nullable capacity works.
- [ ] Enforce branch/tenant/actor scope and pagination/filtering; no arbitrary status update.
- [ ] Correctly derive incomplete, pending acceptance, open, overdue, cancelled and completed labels.
- [ ] Cancel scheduled session/history safely; no starting or reopening cancelled/completed session.
- [ ] Reject vehicle-class change after any applicant enrolment; no silent class reassignment.

### 14B — Allocation, acceptance and planned conflicts

- [ ] Assign qualified instructor and class-compatible branch-owned, internally borrowed and external rental vehicle using existing resource access rules.
- [ ] Reject unavailable/maintenance vehicle, incompatible class, wrong tenant/branch, expired allocation and unqualified/inactive instructor.
- [ ] Same physical vehicle overlapping scheduled sessions blocked, including through different allocations/branches; adjacent intervals permitted.
- [ ] Overlapping instructor assignments, cross-type schedule conflicts and weekly availability conflicts require warning acknowledgement; proceed with attribution when acknowledged.
- [ ] Assigned instructor can see pending assignment, cannot accept an incomplete vehicle allocation, can accept current complete eligible assignment; session opens.
- [ ] Another instructor/admin not assigned cannot respond; stale response after reassignment/material edit rejected.
- [ ] Decline and pre-start withdrawal require reason; close booking availability and retain historical response.
- [ ] Material change after acceptance freezes enrolment, preserves existing bookings and requires current reacceptance. Ordinary note/roster change does not.
- [ ] Instructor change after start, vehicle/class/time change after start and arbitrary assignment status mutation rejected.
- [ ] Race between acceptance, reallocation and session start does not admit a stale assignment or invalidate committed history.

### 14C — Applicant enrolment and revised scheduled overlap

- [ ] Enrol matching class from DRAFT, ACTIVE and ON_HOLD in same branch; reject finalized/withdrawn/nonapplicable/wrong-class/foreign records.
- [ ] Session must have current accepted assignment and eligible vehicle. Pending/declined/withdrawn/overdue/cancelled/completed session rejects ordinary bookings.
- [ ] Authorized staff and instructor can enrol; instructor cannot act on someone else's session from personal workspace.
- [ ] Capacity is soft for authorized staff; warning withheld until acknowledged, exact counts audited. Concurrent enrolments do not silently bypass acknowledgement.
- [ ] Duplicate active enrolment in same group is hard-blocked; cancellation preserves history; legitimate rebooking succeeds.
- [ ] Create Class A 08:00–10:00 and Class B 09:00–11:00; enrol the same applicant into both. Second enrolment warns and, after acknowledgement, succeeds.
- [ ] Overlapping sessions of the same class also warn and allow; adjacent windows do not warn.
- [ ] Cross-type theory/practical overlap warns and allows, regardless of which booking is created/updated first. Existing theory-to-theory conflict behaviour unchanged.
- [ ] Rescheduling into overlapping window requires acknowledgement, not rejection solely due to applicant calendar overlap. Hard vehicle conflict still rejects.
- [ ] Conditional future booking for unresolved/missing or expiring permit is allowed only with explicit acknowledgement and visible readiness follow-up.
- [ ] Cancellation/reschedule atomic; failed target validation leaves source pending booking intact. Absence stays absent after rebooking.
- [ ] Walk-in explicit, scope-checked, duplicate/capacity/overlap validated; lookup alone does not enrol.

### 14D — Session execution and odometer

- [ ] Only the current accepted assigned instructor starts/completes, no unassigned admin/other instructor bypass.
- [ ] Sessions may start with no roster; actual times server-generated, scheduled times preserved; invalid actual resource access blocks start.
- [ ] Two practical group sessions with distinct vehicles may be in progress under one instructor after acknowledged scheduling conflict; same physical vehicle cannot have two live sessions.
- [ ] Vehicle exclusivity survives scheduled end overrun and cross-branch/rental-identity references.
- [ ] Start reading creates one correct session-linked vehicle ledger event and state transition; end reading likewise.
- [ ] Verify reading monotonicity, zero distance, missing reading exception, audit, external rental and inter-branch ledger integration.
- [ ] Transaction failure/duplicate start/end request cannot produce orphaned or duplicate readings; no reset timestamps.
- [ ] Session completion rejects open activities, unresolved attendance without explicit confirmation, invalid end timestamp/reading; valid recorded exception allows closure without fabricated mileage.
- [ ] Pending feedback does not block completion; completed session cannot start a new activity.
- [ ] Breakdown/attendance without driving preserves factual history; no resource swap or invented training.

### 14E — QR, attendance, activities and feedback

- [ ] Existing DRAFT application QR resolves within authorized scope; invalid/cross-tenant/branch QR non-disclosing; no raw token log.
- [ ] QR check-in/manual check-in works; repeated scan does not reset attendance or create activities; explicit start/end required.
- [ ] Attendance, absence, cancellation and attended-without-driving remain distinct; no automatic credit or outcome.
- [ ] Actual class-valid learner authorization and relevant restrictions required at individual start; conditional reservation alone cannot start driving.
- [ ] An otherwise authorized applicant may train before the official trial minimum waiting date, including while ON_HOLD.
- [ ] **Exact revised overlap test:** start Class A activity at 08:25; attempt Class B start at 08:40 fails; end A at 08:45; start B at 09:20 succeeds although Class A session is still IN_PROGRESS; end B at 09:40. Each class totals 20 minutes.
- [ ] Same applicant concurrent starts through two instructors/sessions/classes fail atomically; stable applicant identifier prevents bypass.
- [ ] Same instructor concurrent activity starts across their live sessions fail atomically. Sequential alternating activities succeed.
- [ ] Same vehicle concurrent active driving rejected; activity start during instructor's active theory teaching rejected and theory start while practical activity active rejected.
- [ ] Multiple turns: 15 + 10 minutes = 25 minutes, separate from attendance or group session duration.
- [ ] End activity immediately records actual end even without feedback; retries do not extend duration.
- [ ] SUFFICIENT and MORE_TRAINING_REQUIRED require meaningful nonblank instructor feedback and actual finalized driving activity; no outcome from mere absence/check-in.
- [ ] Post-session pending feedback and auditable corrections work; corrections do not violate chronology/exclusivity or rewrite performer identity.

### 14F — Class progression and lifecycle integration

- [ ] Class A sufficient does not complete Class B; overall stage completes only all current required classes.
- [ ] Attendance, elapsed time and session completion do not set class sufficient automatically.
- [ ] Reopening one class starts new cycle/revision, preserves other classes and history. Prior-cycle outcomes cannot complete new cycle.
- [ ] Supplemental practice does not silently reopen a completed class or mutate newer progression.
- [ ] Adding class preserves unaffected progression and recomputes aggregate; new class readiness independent.
- [ ] Removing class cancels future affected bookings only, preserves prior duration/attendance/feedback/mileage and excludes withdrawn class from current aggregate.
- [ ] Class removal/finalization with ongoing activity handled explicitly without orphaned timers. New activities blocked after class/application becomes ineligible.
- [ ] Finalized application history stays readable through authorized routes, not reactivated by late feedback.
- [ ] No obligation to pay or automatic finance entries created. Existing class amendment/financial history remains correct.

### 14G — Authorization, API, race safety and regressions

- [ ] Every read/write/list/lookup validates tenant and branch scope, permission and nested parent-child associations. Personal list derives identity from actor.
- [ ] No cross-tenant or unauthorized other-branch PII; shared vehicle/instructor conflict details scoped. TenantAccess enforcement verified or explicitly reported as unresolved release blocker.
- [ ] Reusable enrolment source/actor policy cannot be manipulated through payloads; customer self-service routes not exposed.
- [ ] Verify documented structured warnings and hard conflicts including changed warning facts between preview and commit.
- [ ] Real database/concurrency cases for duplicate enrolment, capacity acknowledgement races, vehicle reservation overlap, assignment response stale revision, simultaneous activity starts, theory/exercise start race, odometer ledger consistency, complete vs activity start, finalization vs booking and feedback vs reopen.
- [ ] Migration preserves existing data and constraints; indexes support branch lists, assigned-instructor lists, active resource/activity checks and application history.
- [ ] Regression tests for theory training, official written exams, permits, vehicle rental/odometer, class amendment, application stage and financial modules.
- [ ] Run applicable Prisma validation/generation, migrations against a test database, test suites, lint/typecheck/build and architecture/security review according to the project's verification skill. Report actual commands/results; do not claim unexecuted checks passed.

---

## 13. Delivery sequence and boundaries

| Subchunk | Deliverable | Completion gate |
| --- | --- | --- |
| 14A | Session core, branch scope, class validation and admin list/CRUD | Incomplete future sessions represented correctly; lifecycle and scope tested |
| 14B | Vehicle resource assignment, instructor assignment/acceptance history, conflicts and derived bookability | Accepted current allocation required; all resource/overlap/response tests |
| 14C | Participants, class-specific enrolment, soft scheduling conflicts/capacity, conditional readiness, rescheduling | Booking rules and revised overlap policy verified transactionally |
| 14D | Personal workspace, start/complete, session-level vehicle usage | Correct instructor authority, vehicle exclusivity and ledger integration |
| 14E | QR/manual attendance, actual individual turns, duration, feedback | Actual exclusivity and timing verified, including concurrent and multi-turn cases |
| 14F | Class progression, application stage integration, reopening and amendments | Current-cycle/class isolation and historical integrity verified |
| 14G | Integration, read contracts, security/concurrency, regression and handoff | End-to-end scenarios, migrations and review/verification complete |

Subchunks may prepare schema and shared contracts for later implementation, but must not expose incomplete unsupported commands. For example, 14D establishes session completion invariants; 14E delivers attendance/activity functionality consumed by those invariants. The practical training feature is complete only after all seven gates have passed.

## 14. Explicitly out of scope

- Official DMT practical trial scheduling, results, retakes, licence issuance and official licence authorization (Chunks 15 and 16).
- Customer authentication, self-service endpoints/mobile app, customer-facing booking UI or customer-specific overlap/conditional booking policy.
- Individual fixed appointment slots, guaranteed per-participant time allocation, complete scheduling/optimization engine, automatic group supervision or simultaneous individual driving under one instructor.
- Mid-session instructor/vehicle takeover, administrative force-completion, automated recovery and proxy instructional assessment.
- Applicant-owned/adapted vehicle registration and full separate personal-vehicle workflow.
- Dedicated practical training fee ledger, automatic pricing changes, refunds, fuel allocation, payroll or instructor commission calculations.
- Odometer per individual student, GPS/telematics, automatic maintenance warnings and dedicated analytics dashboards.
- Dynamic skill rubric, formal driving-test score engine, push notification service, offline sync, biometric attendance or public QR access.

## 15. Definition of done and handoff

The implementation agent must deliver:

1. Actual schema/migrations and backend modules/services/repositories/DTOs/guards consistent with repository architecture.
2. Explicit notes describing reuse of instructor/vehicle/odometer, permit readiness, application/class progression and audit contracts.
3. API contracts, permissions, warning vs hard-conflict codes, sample requests and frontend handoff notes.
4. Test coverage of the approved session-first design, particularly the revised applicant-overlap scenario and database-safe individual activity exclusivity.
5. Architecture/security review findings and fixes.
6. Actual verification commands and outcomes, including any unexecuted tests/environment issues.
7. Clearly identified limitations/gaps (including any unsupported external-rental resource identity, TenantAccess or alternative authorization integration) and deferred work. Do not claim an unresolved invariant is implemented.

The final feature must allow driving schools to operate shared practical training sessions flexibly without confusing scheduled attendance, individual driving time, school training completion, vehicle availability or official driving authorization.

---
