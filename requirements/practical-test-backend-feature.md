# Chunk 15 — Official Practical Test

## Backend implementation brief for `backend-dev`

**Project:** DrivingSchoolHQ — NestJS modular monolith, Prisma and PostgreSQL.  
**Prerequisites:** Chunks 9A–9F (licence applications, class amendments, stages, eligibility acknowledgements, package price revisions and payments), 10 (medical assessment), 11 (theory training), 12 (official written test), 13 (learner permit), 14 (practical training). Inspect actual repository contracts before implementing.  
**Objective:** Coordinate official DMT practical examinations, schedule and record attempts independently for requested vehicle classes, support a shared trial-day workspace, capture actual vehicle and official outcomes, manage class-specific reattempts and optional fees, and expose accurate licence issuance readiness.  
**Delivery:** Chunks 15A–15G.  
**Next:** Chunk 16 — Licence issuance and application finalization.

---

## 1. Instructions to the implementation agent

- Read the repository's root `AGENT.md` / `CLAUDE.md`, applicable skills and existing source before introducing changes.
- Use applicable `backend-architecture`, `prisma-repositories`, `multi-tenancy-security`, `driving-school-domain`, `platform-saas`, `backend-testing`, `backend-verification` skills and any other currently configured relevant skills.
- Follow existing controller → service/application use case → repository interface / DI token → Prisma repository conventions, modular boundaries and shared authorization, transaction, DTO, audit and error contracts.
- Reuse official written-test attempt patterns from Chunk 12, class-specific learner entitlement/readiness from Chunk 13, class-specific practical-training progression from Chunk 14, financial revisions and application stage/class amendment services from Chunk 9.
- Use the architecture-reviewer subagent for significant schema, authorization, concurrency, result correction, finance and downstream progression design. Fix review findings and verify before reporting completion.
- Conceptual names, Prisma shapes, API routes, permission names and error codes in this document are illustrative. Adapt them to the actual repository without duplicating existing domain abstractions.
- This is a school-side coordination and official-evidence recording feature. DMT is the examiner and licensing authority; neither a school instructor nor this software determines the official result, books government slots automatically, grants authorization to drive, or issues a licence.
- Implement incrementally. Frontend contracts are included for handoff; the backend agent is not asked to implement the Next.js frontend.
- When the implementation differs from an earlier planning document, inspect existing code and explain the discrepancy; the explicit final decisions below take precedence over earlier proposals about this feature.

## 2. Final product decisions

These consolidate the approved discussion, including the final simplification of instructor assignment, vehicle selection and instructor qualification policy.

| Area | Required behaviour |
| --- | --- |
| Primary model | Individual practical examination attempt per requested application vehicle class |
| Shared sessions | No practical-test session, group-exam entity, assigned instructor roster or official examination slot engine |
| Scheduling | Staff record future trial dates once learner permit evidence is available; evaluate the proposed date against class-specific readiness |
| Classes | Schedule one or multiple selected classes for one application in one command; independent attempts may occur on different dates |
| Date/time | Scheduled local calendar date required; reporting time, location, reference and notes optional |
| Eligibility | Reuse class-specific permit, configured age/waiting, applicability, medical/restriction and written-test readiness; incomplete school practical training is advisory |
| Application lifecycle | DRAFT/ON_HOLD visible where relevant, but normal official progression blocked; ACTIVE for ordinary trials; retain actual historical evidence via authorized reconciliation |
| Instructor assignment | None. Do not store an assigned/coordinating instructor on an attempt |
| Instructor acceptance | None. No acceptance, reassignment, qualification/weekly-availability check, claim, takeover or practitioner-exclusive result rule |
| Recorder | Any authorized active staff/instructor within the applicable tenant and branch can record official results |
| Instructor qualifications | **Do not check instructor's qualified training vehicle classes when viewing, scheduling (if permitted), recording attendance or results for official practical tests** |
| Vehicle selection | A single optional vehicle selection on each attempt; select during scheduling or later; confirm/change before final result recording; no planned-vs-actual parallel columns |
| Vehicle sources | SCHOOL_MANAGED (owned/borrowed/rented through existing resources), EXTERNAL (other school/unmanaged vehicle), APPLICANT_OWNED, explicit not recorded |
| Registration | Snapshot actual registration for managed vehicles; external/applicant-owned uses registration number only and optional operating note; no permanent asset |
| Vehicle after result | Ordinary edits locked; dedicated correction with reason/actor and audit |
| Vehicle reservations | No reservation, instructor conflict checks, time tracking or odometer integration for official examinations |
| Applicant vehicle restrictions | Reuse confirmed class-specific medical/permit/DMT requirements; do not infer from disability flag alone; require own vehicle registration and confirmation where applicable |
| Trial-day workspace | Examinations → Practical Tests, default today (Asia/Colombo), group applicants by selected date and expose independent class attempts |
| Attendance | Existing Student Training ID QR scan, manual QR identifier or printed application number; arrival distinct from class examination actually conducted |
| Outcomes | PASSED / FAILED reported by official examiner; ABSENT, CANCELLED, NOT_CONDUCTED and AWAITING_RESULT represented distinctly |
| Reattempt | New attempt for failed/absent/not-conducted class only; preserve valid passes, history and current class state |
| Further training | Optional explicit reopen of failed class's training cycle; no automatic reopening |
| Re-exam fee | Optional agreed positive LKR package revision referenced to effective failed attempt(s), with financial permission and duplicate-charge prevention; no automatic fee or receipt |
| Stage progression | Complete practical-test stage only when all current required classes have valid effective passes (or justified not-required applicability) |
| Class withdrawal | Withdraw failed/other class through existing amendment service; retain evidence and re-evaluate remaining classes |
| Issuance | Expose practical-test prerequisite/readiness for Chunk 16; never automatically issue licence or finalize application |
| Reporting | Persist date, class, outcome, attribution and vehicle snapshot to support future reminders, reporting and customer app; those features are deferred |

### 2.1 Explicitly distinguish training from official exams

| Practical training (Chunk 14) | Official practical test (Chunk 15) |
| --- | --- |
| School-controlled session | DMT-controlled examination appointment |
| Assigned qualified instructor teaches/evaluates | Authorized staff records externally determined official result |
| Instructor acceptance required | No assigned instructor or acceptance |
| Exclusive live vehicle and individual activity constraints | Date-based coordination, no vehicle reservation or individual driving timer |
| Per-session odometer | No official-trial odometer event |
| School feedback / SUFFICIENT | Official PASSED / FAILED |

Do not import the practical-training instructor qualification or assignment guard into this feature. An instructor qualified only to teach Class A may record a Class B, B1 or D official outcome if their existing permissions and branch scope authorize result recording. This is a data capture permission, not permission to conduct a DMT trial or provide training for that class. The school may impose internal operational policies without additional system-level class filtering.

---

## 3. Domain boundaries

```text
Tenant
└── Branch
    └── LicenceApplication
        ├── Customer / existing application identity + QR
        ├── ApplicationVehicleClass[]
        │   ├── Class-specific learner permit entitlement / readiness
        │   ├── Class-specific practical training progression
        │   └── PracticalTestAttempt[]
        │       ├── scheduled date / optional location / reporting time
        │       ├── single vehicle selection and registration snapshot
        │       ├── attendance / actual examination date
        │       ├── official result or other terminal disposition
        │       ├── staff and audit attribution
        │       └── optional failed-attempt fee linkage
        ├── Existing PRACTICAL_TEST stage (aggregate)
        └── Existing application financial history
```

- The attempt references the specific requested application class identity and the parent application, not just a global vehicle class or a customer.
- The written exam is application-level; the official practical test is application-class-level. Avoid premature unification of the tables if contracts differ.
- The trial-day list groups records by application/date for convenience. Grouping is a read projection, not a persisted group examination session.
- One applicant can have three class attempts on one date and may receive different outcomes for each. A single class may have multiple historical attempts.
- Do not infer official outcomes, additional classes passed or licence entitlements from practical training, an instructor's assessment, a score, attendance, vehicle ownership or the global class catalogue's entitlement relationships. Use confirmed evidence and existing applicability rules.

## 4. Chunk 15A — Core class-specific attempts

### 4.1 Conceptual persistence model

```ts
PracticalTestAttempt {
  id
  tenantId
  branchId             // derive from application's operational branch
  licenceApplicationId
  applicationVehicleClassId
  applicationStageId?  // if existing contracts use explicit reference
  appointmentNumber   // stable per class sequence; not DMT counted attempts

  scheduledDate        // local business calendar date
  reportingTime?       // optional local time
  examinationLocation?
  appointmentReference?
  appointmentNotes?

  vehicleSource?
  vehicleResourceId?   // existing managed resource, as applicable
  vehicleAllocationId? // existing rental/loan reference when applicable
  vehicleRegistrationNumber?
  vehicleNotes?
  vehicleConfirmedAt?  // optional server evidence of confirmation
  vehicleConfirmedByUserId?

  attendanceStatus
  arrivedAt?
  attendanceRecordedByUserId?
  attendanceRecordedAt?
  actualTestDate?
  status
  result?
  resultNotes?
  resultReference?     // optional official source/reference
  resultRecordedByUserId?
  resultRecordedAt?

  // Use established review/evidence pattern, not a competing result enum
  reconciliationState?
  rescheduledFromAttemptId?
  cancellationReason?
  dispositionReason?
  scheduledByUserId
  cancelledByUserId?
  cancelledAt?
  createdAt
  updatedAt
  version?            // if required by existing concurrency strategy
}
```

- No coordinatingInstructorId, examiner profile or assigned instructor table. Recorded-by user ID is an authenticated staff actor, not an examiner or assigned instructor.
- Never store both planned and actual vehicle IDs/registration fields. Use one set of current selection fields while scheduled; once the exam is recorded, confirm that the same fields represent actual vehicle evidence (or explicitly unrecorded). Earlier changes remain in audit history.
- Use existing schema patterns for ULIDs/UUIDs, Decimal, dates, actor references, class relations and soft deletion. Dates must not unintentionally shift with UTC/browser timezones.
- Maintain historical snapshots for facts that would otherwise drift (registration number, official class identity as needed). Use restricted deletes or established archived-resource handling.
- Derive tenant/application/branch/class identity and actors on the backend. Validate cross-relations; never trust caller-supplied tenant/branch/actor IDs.
- Index branch/date/status, application/class/appointment sequence, unresolved attempt lookup and practical-stage summary query paths.
- Migration must not fabricate practical-test passes from historical stage completion flags. Identify inconsistent legacy data and use existing audited reconciliation approach.

### 4.2 Lifecycle and independent official outcome

```ts
enum PracticalTestAttemptStatus {
  SCHEDULED
  AWAITING_RESULT
  COMPLETED
  ABSENT
  CANCELLED
  NOT_CONDUCTED
}

enum PracticalTestResult {
  PASSED
  FAILED
}

enum PracticalTestAttendanceStatus {
  PENDING
  PRESENT
  ABSENT
  // Adapt cancellation/non-applicability representation to existing code
}
```

| Status | Result | Meaning |
| --- | --- | --- |
| SCHEDULED | null | Appointment recorded; applicant may have checked in but class examination not confirmed as conducted |
| AWAITING_RESULT | null | This class examination was actually conducted; official result pending |
| COMPLETED | PASSED | Official reported pass |
| COMPLETED | FAILED | Official reported failure |
| ABSENT | null | Applicant did not attend the relevant appointment |
| CANCELLED | null | Appointment cancelled/superseded before examination |
| NOT_CONDUCTED | null | Applicant attended, but this class examination did not take place |

Normal transition examples:

```text
SCHEDULED/PENDING -> SCHEDULED/PRESENT  (arrival/check-in)
SCHEDULED -> AWAITING_RESULT           (confirm class examination occurred)
AWAITING_RESULT -> COMPLETED(PASSED or FAILED)
SCHEDULED -> COMPLETED(PASSED or FAILED)  (combined present + conducted + outcome)
SCHEDULED/PENDING -> ABSENT
SCHEDULED -> CANCELLED                (before examination; reason)
SCHEDULED/PRESENT -> NOT_CONDUCTED    (reason)
```

- QR lookup is not attendance. Presence is not proof of actual examination. AWAITING_RESULT means examination confirmed, not merely waiting for examiner to call the applicant.
- Only an actual conducted examination may receive PASSED/FAILED. A direct outcome command may capture presence, actual examination date and official result atomically.
- ABSENT, CANCELLED and NOT_CONDUCTED must not contain a normal official result or actual sat-test date; do not count these as failed tests or attended examinations. Preserve actual arrival where appropriate.
- NOT_CONDUCTED requires a reason (e.g. authority postpones class trial, vehicle failure). Do not convert a present applicant to absent to free a slot.
- No ordinary transitions out of terminal states. Use a dedicated, permission-protected audited correction/reconciliation workflow for genuine data-entry mistakes or corrected official evidence.
- No arbitrary generic PATCH to activity status, result, result recorder or official date; use intent-specific commands.
- No school-created pass/fail scoring algorithm.

### 4.3 Unresolved attempt invariant

- At most one unresolved attempt (SCHEDULED or AWAITING_RESULT) per tenant and specific requested application class.
- The same application may have unresolved attempts for different requested classes on the same or different dates.
- A valid effective pass prevents a new normal attempt for that class. A failed, absent, cancelled or not-conducted appointment releases the unresolved slot.
- Actual reported pass awaiting required reconciliation must not be silently treated as failed or permit a new ordinary retest. Require review before further normal scheduling or issuance.
- Implement a DB-safe partial unique index or equivalent transactional concurrency protection, following existing migration conventions. Consider a per-class stable sequence uniqueness invariant.
- Appointment ordinals count historical appointments, not official sat examinations. Never recycle numbers after cancellation. Derive attended/pass/fail totals from actual examination evidence.
- Do not add unverified official attempt limits, automatic result expiry or fixed reattempt intervals. Reuse confirmed configured requirements if available, otherwise expose uncertainty for review.

---

## 5. Chunk 15B — Eligibility, scheduling and appointment changes

### 5.1 Reuse readiness services

Do not copy regulatory timing, medical, written-test or training calculations into this module. Use existing pinned application configuration, class-amendment/current applicability, Chunk 13 permit/readiness and Chunk 14 practical-training projections.

| Check | Normal policy |
| --- | --- |
| Tenant/branch/actor scope | Hard guard |
| Application ACTIVE | Required for normal official trial progression |
| Current requested class, applicable trial | Hard guard |
| Existing current unresolved attempt or valid pass | Block duplicate/unnecessary scheduling |
| Learner permit evidence for exact class | Required for normal scheduling under permit-dependent workflow |
| Class entitlement effective and valid on proposed actual test date | Must be satisfied for normal clearance |
| Minimum age and learner waiting period | Existing class/application policy; evaluate proposed date |
| Written test requirement | Existing applicability and valid result/official exemption |
| Medical evidence and restrictions | Existing applicable coverage, status, restrictions and review |
| Practical training not sufficient/completed | Advisory warning; explicit acknowledgement, not a hard blocker |
| Outstanding balance | Not an independent blocker for official exam scheduling/result recording |
| Other documents or policy uncertainty | Existing configured applicability / acknowledgement / review, no invented new rules |

Separate HARD system block, advisory warning and unknown/unconfirmed regulatory evidence. A staff acknowledgement of incomplete school training is not authorization to sit a test in conflict with official requirements.

Use official evidence and previously agreed policy, not new hardcoded rules. Reference pages from prior planning for context (not a replacement for the current regulatory configuration):
- DMT new driving licence: https://dmt.gov.lk/driving-licence/new-driving-licence
- DMT licence extension: https://dmt.gov.lk/driving-licence/extension-of-driving-licence

Do not hardcode every applicant/class into the same age, waiting interval, medical expiry or result validity. For disability-related restrictions use individually confirmed evidence; the previous planning did not establish a complete official circular covering every scenario.

### 5.2 Evaluate the proposed date, not the date of scheduling

Staff may set the trial date immediately after recording the class-specific learner entitlement even though the waiting period has not yet elapsed today.

Illustrative example (assuming the configured waiting and age inputs are satisfied as shown):

| Requested class | Official class entitlement recognized from | Earliest eligible practical-test date | Proposed trial |
| --- | --- | --- | --- |
| A | 2026-12-10 | 2027-03-10 | 2027-03-18 — timing satisfied |
| B | 2026-12-10 | 2027-03-10 | 2027-03-18 — timing satisfied |
| B1 | 2026-12-20 | 2027-03-20 | 2027-03-18 — too early |

- Staff can record the first two future bookings on 2026-12-15 (assuming each relevant permit is already recorded). B1 cannot be included in a normal 2027-03-18 booking if its recognized waiting period ends later.
- Use the recognized class-specific entitlement dates and effective expiry, not a single application issue date, price-amendment date, current application create date or browser-local date.
- Use the existing date-only/timing service. The earliest practical-test date combines applicable age/waiting components, and does not override other required conditions or actual expiry.
- Normal appointment date must fall within documented authorization/eligibility windows. If a DMT-confirmed appointment conflicts with current local evidence, provide the authorized reconciliation path described below; record the appointment as an external fact without falsely marking cleared.
- Permit expiry/extension, restriction change and amendments can invalidate future readiness. Recompute on read and before recording normal progression; do not silently cancel an external DMT appointment based solely on changing local data or derived expiry.

### 5.3 Normal scheduling command

Front desk or authorized higher staff (and other explicitly authorized staff) can schedule one or more current required classes of one active application together.

Inputs:
- Application ID.
- Distinct application vehicle class IDs.
- Required local trial date, optional reporting time/location/official appointment reference/notes; optionally supply class-level vehicle selection.
- Current per-class readiness acknowledgements.

Derive actor, tenant, branch, current class and application stage server-side. Validate all selected classes and requested resources before writing. Create one independent attempt per selected class atomically; if one class fails hard validation, return class-specific actionable errors for the whole command and let staff remove/fix the affected selection or choose a later date. No partial silent success.

```json
{
  "scheduledDate": "2027-03-18",
  "reportingTime": "08:00",
  "examinationLocation": "Werahera",
  "classes": [
    { "applicationVehicleClassId": "class-a" },
    {
      "applicationVehicleClassId": "class-b",
      "vehicle": { "source": "SCHOOL_MANAGED", "vehicleResourceId": "managed-car" },
      "acknowledgements": ["PRACTICAL_TRAINING_INCOMPLETE"]
    }
  ]
}
```

Field names are illustrative. Permit no instructor assignment field. Use local business date in Asia/Colombo or established branch timezone and date-only persistence conventions. Exact test minute and government capacity are not known; this is recording a scheduled external appointment, not booking DMT slots. Do not generate a session, resource reservation or examiner assignment.

### 5.4 Warning acknowledgement and readiness summary

- Provide an authorized class-specific readiness endpoint for a proposed date, showing current permit validity window, earliest timing date, existing applicable written/medical/practical training status, restriction summary, hard blocks, warnings and review-required conditions.
- Incomplete practical training is explicitly advisory. Acknowledge current warnings before schedule/progression when required; retain actor, timestamp, evaluated date, source IDs/config version and observed warning facts using existing audit/eligibility infrastructure.
- Recheck inside transaction and reject stale acknowledgement if source facts/date/config materially change. Do not trust client-computed readiness or permanently reusable bypass flags.
- A user can schedule while the current learner waiting period is still running if the proposed date is eligible. Do not require a completed practical-training stage to schedule or store a valid reported pass.
- Acknowledgements do not override missing hard official authorizations, restrictions or scope, and never mean DMT approved the appointment.
- If existing official appointment/result evidence conflicts with local requirements, invoke the narrowly scoped historical/reconciliation path rather than block factual capture or silently approve it.

### 5.5 Rescheduling, cancellation, retest appointment

- Genuine appointment reschedule: preserve original scheduled record as cancelled/superseded with reason, actor and timestamp, then create linked replacement under the same class. Validate new date, eligibility, other unresolved constraints, and warnings before committing atomically.
- Clerical correction of date/reference/location is separate from actual rescheduling. Use explicit audited correction with prior/new values. Recompute readiness when date changes.
- AWAITING_RESULT is already conducted; cannot cancel/reschedule simply to bypass missing-result or duplicate-attempt constraints.
- A failed, absent or not-conducted attempt remains historical. Create new attempt connected to prior record if useful; do not overwrite original date/reason/result.
- Do not schedule across finalized applications or withdrawn classes. A DRAFT/ON_HOLD application remains visible if relevant, but ordinary official exam progression is blocked until active; use reconciliation for actual evidence. Do not auto-activate/resume application.
- If the school changes the planned date for multiple classes, permit a batch command for the selected attempts as a convenience, with atomic per-class checks. No group entity.
- Do not auto-mark overdue scheduled trials absent or cancelled; flag overdue/attendance-unrecorded separately for follow-up.
- If existing booked application goes on hold, show blocked readiness, not a fabricated cancellation. Staff may explicitly record actual DMT cancellation where applicable.

## 6. Chunk 15C — Single vehicle selection and restrictions

### 6.1 Final simplified approach

Do not implement separate plannedVehicle and actualVehicle fields. The final product decision is one optional selection per class attempt, editable before final result recording.

```ts
enum PracticalTestVehicleSource {
  SCHOOL_MANAGED
  EXTERNAL
  APPLICANT_OWNED
  // Use nullable source plus explicit confirmation, or NOT_RECORDED
}
```

| Source | Required vehicle information when selecting |
| --- | --- |
| SCHOOL_MANAGED | Existing managed resource reference, valid allocation/rental reference where applicable, server-populated registration snapshot |
| EXTERNAL | Vehicle registration number, optional note; no managed vehicle reference |
| APPLICANT_OWNED | Vehicle registration number, optional operational restriction note; no managed vehicle reference |
| Not recorded | Explicit unavailable/unknown selection on final result; no fabricated registration or resource |

Scheduling permits no selection. At result recording, prompt the staff member to confirm the current selection, choose a different vehicle, or explicitly mark vehicle not recorded. Do not assume a selection made weeks earlier proves which vehicle was used. If examination is confirmed and awaiting result, allow capturing/confirming vehicle before result; any changes to recorded facts must be attributable. Use minimal confirmation fields or existing event/audit representation to distinguish an optional pre-exam selection from confirmed actual vehicle evidence. After result, the one set of stored fields represents actual vehicle used, or explicit unknown.

Example: Staff initially selects the school's CAB-1234 for Class B. DMT conducts the test using another school's CAB-5678. An authorized instructor selects EXTERNAL and enters CAB-5678, saves the official result, and the audit records the previous selection and replacement. There is no duplicate planned-versus-actual vehicle schema.

### 6.2 Managed vehicles

- Prefer the school's managed resources where appropriate. Reuse existing vehicle catalogue, inter-branch allocation and external rental resource models. Existing temporary external rental reference may be the only identity rather than a permanent owned vehicle ID; adapt to actual model.
- Validate tenant ownership, branch access, class compatibility, resource availability/maintenance restrictions and any applicable allocation for ordinary resource selection. Do not create a new resource entity to represent a test.
- For a historical actual examination on a then-valid managed vehicle, allow referencing the authorized historical resource/allocation even if later archived/returned; do not evaluate historical evidence using current availability alone.
- Store the registration number as a historical snapshot populated from the selected authorized resource by the backend. Do not accept conflicting client registration strings for a managed resource in ordinary flow.
- Do not hide a reported official result because a vehicle is no longer present in the branch or because a historical record is inconsistent; use scoped reconciliation and retain evidence.
- Provide eligible/available vehicle lookup through existing services; class compatibility and branch access apply to selection, not to the result recorder's instructor teaching qualifications.

### 6.3 External / other-school vehicle and applicant-owned vehicle

Other-school vehicles may be used in actual examination-day arrangements reported by staff. The system is designed to record verified official facts even where the school's default vehicle was not used; it does not certify that cross-school use is legally permissible in every situation.

For an untracked external vehicle or applicant's personal vehicle:

```json
{
  "source": "EXTERNAL",
  "registrationNumber": "CAB-5678",
  "notes": "Alternate vehicle used in the official examination"
}
```

or

```json
{
  "source": "APPLICANT_OWNED",
  "registrationNumber": "CAA-2345"
}
```

- Registration number is the only required vehicle identifier for known external/applicant-owned vehicles. Normalize and validate nonblank/bounded input per existing registration conventions; do not depend on one strict plate format that excludes genuine older or differently formatted registrations.
- When source changes, clear incompatible resource/allocation references and populate the correct registration snapshot within the same transaction. Do not retain phantom links to the original school vehicle.
- Do not create a permanent vehicle, ownership transfer, rental/loan agreement, service history, handover/return, invoice, fee, maintenance or odometer event.
- Do not apply managed vehicle subscription limits to a one-time plate string.
- Do not look up another tenant's private vehicle record by registration number. External vehicle description is attempt-local evidence only.

### 6.4 Applicant-specific restrictions and own-vehicle requirement

Reuse the existing customer disability indicator, class-specific medical/permit restrictions, pinned application eligibility and relevant official evidence. Do not infer that every disabled applicant has the same requirement, or create a parallel disability decision engine.

- A confirmed requirement that the applicant use a personal or adapted vehicle is an operative restriction where applicable to the requested class.
- The trial-day detail should show the relevant operational requirement and source evidence/review indicator, not necessarily the underlying health diagnosis or full document.
- Normal selection/result progression where an applicant-owned vehicle is required must record APPLICANT_OWNED, actual registration and required existing ownership/adaptation/authority confirmation. The registration itself does not prove ownership or fitness. Reuse existing evidence/checklist/acknowledgement fields; no vehicle catalogue entry or new personal vehicle document vault.
- Do not override an official own-vehicle or other safety restriction with a capacity/scheduling/training-warning acknowledgement.
- If the official examiner actually conducted the trial using a different vehicle, or the plate/required confirmation is unavailable, retain the official result under authorized reconciliation and flag the discrepancy. Do not falsely mark the restriction satisfied or treat an unreviewed result as effective for licence issuance.
- For ordinary unrestricted trials, unavailable vehicle information should not block recording otherwise valid official result; explicitly represent missing information for data completeness reporting.
- Lawful alternative authorizations or exceptions must be supported by existing confirmed authority evidence; do not invent rules from customer disability flag or assume every external arrangement is approved.

### 6.5 Reservation and conflict policy

- No resource reservation or capacity engine for this feature. Multiple candidates may use the same school vehicle on the same date and any authorized instructors may coordinate them. There is no per-applicant precise driving window.
- Optional vehicle availability/maintenance/allocation conflicts can be surfaced while planning. Do not claim date-only co-scheduling constitutes a proven overlapping physical use. Validate existing access/compatibility/operational constraints where applicable; ordinary planning warnings are not legal or safety authorizations.
- No instructor scheduling, weekly availability, acceptance or class qualification checks.
- Do not create practical-test driving activity timers, live resource locks, vehicle odometer start/end, per-candidate mileage, fuel usage or rental expenses. Existing training/vehicle reservation and odometer logic must remain unchanged.

### 6.6 Editing and historical corrections

| Attempt state | Vehicle edit |
| --- | --- |
| SCHEDULED | Ordinary authorized selection/change; audit previous/new values |
| SCHEDULED/PRESENT | Can confirm/change current selection |
| AWAITING_RESULT | Can confirm/correct vehicle used with attributable factual update |
| COMPLETED (PASSED/FAILED) | Dedicated authorized historical vehicle correction, mandatory reason |
| ABSENT/CANCELLED/NOT_CONDUCTED | No ordinary edit; historical evidence correction only where justified |

A vehicle-only correction must not change pass/fail, result recorder, actual test date or financial history implicitly. Recompute restriction review/effective readiness if a fact change materially affects them; warn downstream rather than silently issue/revoke a licence. Preserve original performer and prior vehicle selection in audit.

---

## 7. Chunk 15D — Trial-day workspace, lookup and attendance

### 7.1 Navigation and operational list

```text
Examinations
├── Written Tests
└── Practical Tests
```

- Default date: today's Sri Lankan business calendar date (Asia/Colombo, or existing branch timezone policy).
- Primary operational view is an application/date grouping: one row per relevant open application on selected date (distinct application IDs, classes nested), not one visually duplicated customer per class. A date range may return application/date groups or a documented grouped range projection with per-class dates.
- Scope through verified tenant, branch context (X-Branch-Id), permissions and application operational branch. All authorized instructors in that branch see relevant candidates, not merely those they trained or an assigned list. Additional branch access follows existing roles/guards.
- Normal operational queue limited server-side to open DRAFT, ACTIVE, ON_HOLD applications with applicable trials/scheduled or unresolved attempts, consistent with written test. Surface blocked status on DRAFT/ON_HOLD; no normal result progression while blocked. Historical closed/finalized application records remain accessible only through authorized application history and future reporting.
- Date filter for trial-day list refers to scheduledDate by default; expose actualTestDate separately for conducted-result reporting. A late result entry must not silently move an appointment into today's date list.
- Filters: date/date range, class, location, attendance, attempt status/result, vehicle, relevant application status, name/application number. No assigned-instructor filter, personal exam workspace or instructor qualification filter. Result recorder filter can be optional reporting/history rather than an assignment concept.
- Paginate grouped rows deterministically (apply scope and filters in query before pagination); avoid duplicate counts from joins. Cap range/page size, order by date and stable application identifier.
- Expose distinct metrics: planned applicants, class appointments, arrived applicants, conducted class examinations, pending results, passes/fails/no-shows/not-conducted. One applicant with three class trials is one applicant and three class appointments.
- Useful follow-up modes: upcoming, due today, attendance unresolved, official result pending, failed/absent/not-conducted requiring reschedule, and not scheduled (optional independent open-class queue, no fabricated dates). Preserve written-test page query conventions where practical. Never auto-mark someone absent because day elapsed.

### 7.2 Application detail

Use existing Stages accordion → Practical Test.

Per current applicable requested class return:
- Class identity, current progression and applicable/not-required state.
- Earliest practical timing date and current/selected-date readiness.
- Current unresolved appointment if any, scheduled date, optional reporting/location/vehicle indication, arrival, result and actionable review.
- Effective official pass, failed history and scheduling/reattempt actions as permitted.
- Chronological paginated attempt history, including corrections and withdrawn classes, with scoped fee metadata for users permitted to view finances.
- Aggregate count of required passed classes, remaining classes and practical-test prerequisite for licence issuance.

### 7.3 QR/manual applicant lookup

Use existing application-specific Student Training ID from Chunk 9F. Do not generate a second QR, use it as login, or expose raw scan identifiers in logs.

Lookup methods:
1. QR scan through frontend camera/scanning hardware.
2. Manual entry of the exact QR identifier when hardware is unavailable.
3. Manual entry of the printed licence application number; optionally existing authorized name search.

- Resolve using authenticated tenant and validated operational branch, selected date and authorized application scope.
- Student Training ID may exist for DRAFT; do not add activation rule to identity resolution. However normal official examination actions retain ACTIVE guard.
- Return minimal candidate display (name, authorized photo, application number, relevant class attempts on selected scheduled date, statuses and operational restrictions/readiness). Avoid exposing NIC/passport, address, financial records or medical document contents unnecessarily.
- Scanning/lookup alone must not mark arrival, create appointments, record actual exam or pass/fail. Require explicit action. Repeated scans are safe and read-only.
- If authorized applicant has no appointment on selected date, show actionable no-appointment-on-this-date result and authorized date summary where useful; allow staff to choose the correct date or schedule normally. Do not silently create a trial. Inaccessible, unknown or foreign-tenant lookup should be generic and non-disclosing.
- Use existing rate limits/abuse controls and avoid raw QR token in query-string logs, server audit, telemetry or analytics.

### 7.4 Attendance operations

Separate arrival from every individual class examination's actual conduct.

- Mark PRESENT for explicitly selected scheduled class attempts on that date, optionally a single convenient application-level check-in command over selected/current same-day attempts. Store per-attempt attribution/time so later class disposition remains independent. No persistent shared attendance session/entity required.
- QR lookup can present a Check in button; allow manual participant search and explicit arrival record. Do not require scanning hardware.
- A repeated check-in for the same attempt must not reset original arrival time, duplicate events or affect result.
- Mark explicit ABSENT when applicant did not attend. Do not equate absent with FAILED or assume absence automatically.
- Use NOT_CONDUCTED with required reason when applicant was present but class test did not occur. Preserve arrival; no actual test date, result or failed-attempt fee.
- AWAITING_RESULT explicitly confirms the examination occurred and records actual exam date and actor/time. Arrival alone should not transition into AWAITING_RESULT.
- Normal combined result command may capture PRESENT and conducted exam date in one atomic action, preventing unnecessary steps on busy trial days.
- If an applicant arrives for classes A, B and B1 but only A/B tests occur, A/B can be confirmed conducted and B1 stays present/not-conducted. Never mark all requested classes as sat or passed because one examination was conducted.
- Authorized staff may record official attendance/result after the trial date using the actual confirmed date and separate server recording timestamps. Reject invented future actual dates. Do not confuse date of entry with date examined.
- Readiness/hold checks apply to normal progression. Where staff is reporting actual externally confirmed events that occurred despite discrepancies or prior to hold, use the explicit reconciliation workflow; do not fabricate nonattendance.

---

## 8. Chunk 15E — Official results, reattempts and fees

### 8.1 Record reported official result

Any active, authorized staff/instructor with the Practical Test Result permission can record a DMT-reported PASSED or FAILED result within their tenant/branch scope.

**No instructor assignment or qualification check.** A Class A-only instructor may enter a reported Class B, B1, D or other applicable class result. They are not independently grading the candidate. No "claim examination" UI or role-based bypass of normal authorization. A permitted front-desk/admin user may also record results.

Within the transactional command:
1. Authenticate actor and tenant access; verify branch, application, class and attempt association, normal lifecycle/permission and expected revision.
2. Confirm attempt is unresolved and current, requested class applicable and result not already recorded.
3. Check actual date, official conducted evidence (including combined attendance where requested), applicable readiness and current review requirements. Use actual date for time-sensitive authorization; distinguish actual fact from readiness.
4. Confirm or update single vehicle source and registration snapshot, or explicit unknown where permitted. Apply relevant operational restrictions; where conflict remains use authorized reconciliation, not false confirmation.
5. Record PASSED/FAILED, actual test date, result recorder's user ID and server recorded-at time; optional result note/official reference. Preserve attendance timestamps and actor separately.
6. Recompute this class's effective outcome and aggregate practical-test stage through existing centralized service. If optional authorized linked actions are selected, apply as described below.
7. Write audit and return updated attempt/stage/readiness.

- Staff records reported result, not examiner identity. Optional existing official result/reference metadata may be used; no new examiner user accounts, examiner scheduling, scoring, sign-in or signature engine.
- No invented DMT pass/fail scoring thresholds. A score is not required; use official pass/fail.
- Normal pass/fail is immutable under ordinary updates. Duplicate identical idempotent command may return the original state; conflicting subsequent payload returns actionable conflict.
- Record-result permission does not grant financial or correction permission.
- Result recorded by staff A cannot be overwritten by staff B's stale browser even if both are authorized instructors.

### 8.2 Historical evidence and discrepancies

Reuse the existing written-test/permit historical reconciliation pattern with explicit elevated permission, reason, confirmed source/evidence, actor/time and audit. Do not make this a generic override.

- Differentiate actual externally reported examination facts from effective approved/current readiness. Staff must not be forced to falsify or lose actual evidence if a real DMT examination occurred before an application hold or while local records are incomplete, show expired/incorrect dates or have a restriction discrepancy.
- Store the actual reported result and vehicle evidence, with a structured review-required indicator and source/reason where applicable, without marking unmet requirements satisfied. For required own-vehicle mismatch/unknown proof, retain evidence but do not mark automatically effective for issuance.
- Normal progression on DRAFT/ON_HOLD is blocked. Historical evidence can be retained; do not automatically activate/resume, complete or issue on a blocked application. Require current eligibility, appropriate review and controlled resolution.
- For finalized applications: only explicit authorized historical correction/reconciliation where supported. Never silently reopen financial closure, application or issued licence records. Notify/flag downstream impact for authorized review in Chunk 16.
- Before normal scheduling/issuance, resolve any unresolved material review affecting the current applicable class. Do not count a pass under review as an effective valid pass without confirmed resolution.
- A genuine historical unscheduled DMT examination may need recording. If the existing architecture safely supports it, use a privileged historical-evidence command that validates actual date/class and source, keeps full audit and respects unresolved/valid-pass constraints. Otherwise require correction/reconciliation of an existing appointment and disclose the remaining limitation; do not fabricate a past appointment or expose unrestricted result creation.
- A medical/permit discrepancy entered later does not retroactively mean that a genuine earlier valid completed examination failed. Evaluate applicable official evidence and effective dates for the actual event.

### 8.3 Audited result corrections

Provide dedicated elevated permission and explicit command following the existing written-test correction pattern (not generic PATCH).

- Require current attempt revision, correction reason, prior/new values and verified official source as appropriate. Record original result/recorder/time and separate correction actor/time. Never impersonate the initial recorder or examiner.
- Allow correction of genuine mistaken status, attendance, result, actual date, vehicle or evidence according to existing allowed transitions/corrections. Distinguish actual cancellation/reschedule from a data-entry mistake.
- Normal terminal result cannot be overwritten by another result command. Correct via dedicated correction.
- Recalculate the exact class and aggregate practical-test stage based on effective corrected authoritative evidence. Never delete other classes' valid results.
- If correcting a pass to fail while another attempt/issued licence/downstream action creates inconsistent evidence, do not silently mutate or reverse downstream facts. Require explicit reconciliation and preserve history. If issuance not yet recorded, invalidate affected readiness and recompute; if issued/finalized, flag controlled review.
- If correcting a failed attempt to passed with a linked package fee, preserve the revision and flag financial review. No automatic price reversal, payment refund, debt forgiveness or cash mutation.
- Correcting vehicle details only does not itself change the official result. Review impact on applicable restrictions and downstream readiness.
- Recheck unresolved-attempt and effective-pass invariants and lock coordinated class/application/financial records as required.

### 8.4 Reattempts and optional practical training

- A FAILED result leaves the application open. Create a new class-specific appointment when staff reschedules; current valid passes for unaffected classes persist.
- Preserve original test date, vehicle, result, recorder, notes and financial reference. Do not reuse/overwrite failed attempts.
- ABSENT, CANCELLED, NOT_CONDUCTED allow a replacement appointment after ordinary checks; never count as failed official tests. AWAITING_RESULT must be resolved before scheduling another unresolved attempt for the same class.
- Suggest additional practice or allow authorized staff explicitly reopen the failed class's practical-training progression with reason using Chunk 14's existing reopen command; do not automatically reopen all classes or infer skill failure from the official result alone.
- Retain prior training duration/feedback/cycles. Valid passing results for other classes remain intact.
- Do not invent fixed waiting periods or maximum retakes. Evaluate current class readiness at new scheduled date and actual examination; official evidence may establish a confirmed rule via existing configuration.

### 8.5 Re-examination fee — reuse existing package-price revisions

Do not create a separate payable ledger, receipt, DMT remittance system or invoice. Use the application package price revision domain from Chunk 9C and the failed-written-test fee integration from Chunk 12.

Conceptual reason: `PRACTICAL_TEST_REEXAMINATION_FEE`.

- A failed attended examination may result in an agreed positive additional LKR fee, but charging is optional. The instructor can record failure regardless of financial permission.
- Authorized staff can explicitly add a fee at the same time as result (both permissions required) or later, referencing one effective failed practical-test attempt. No automatic charge at failure, reschedule or reattempt.
- A fee can be zero/not charged by omitting the financial action. Validate positive exact decimal for an actual additional fee; no hardcoded official fee schedule or default amount.
- Record one ordinary fee per failed attempt. If a shared agreed fee covers multiple failed classes, support a single revision with all relevant failed attempt references through the existing typed financial source linking mechanism (or minimal association where needed). Do not charge the full shared amount per class or silently divide it into invented amounts. Ensure one ordinary fee linkage per covered failed attempt.
- Reuse existing package revision service to calculate current agreed total plus confirmed additional amount, preserve prior revision, attribution (agreed by/recorded by per existing contract), notes, currency and calculated outstanding balance. Recheck expected current financial revision; no client-authoritative total or silent price rebasing.
- Linked attempts must be effective FAILED attended records of the same tenant/application. ABSENT, CANCELLED, NOT_CONDUCTED, PASSED or unconfirmed results do not qualify under this reason; ordinary other commercial adjustments remain in existing finance workflows.
- Do not bypass financial closure/lifecycle rules; finalized applications cannot receive ordinary revisions. Financial correction is explicitly authorized, append-only where applicable, not an exam-result overwrite.

Example (illustrative amounts, not an official fee schedule):

| Event | Agreed price (LKR) | Amount paid (LKR) | Outstanding (LKR) |
| --- | ---: | ---: | ---: |
| Original package | 25,000.00 | 0.00 | 25,000.00 |
| Advance payment | 25,000.00 | 15,000.00 | 10,000.00 |
| Class B practical test fails | 25,000.00 | 15,000.00 | 10,000.00 |
| Staff confirms re-exam fee 1,500 | 26,500.00 | 15,000.00 | 11,500.00 |

Payment is collected separately using the existing receipt/payment service. A price revision does not imply that money was collected or earned revenue recognized. Government pass-through remittance accounting is out of scope.

### 8.6 Transactional fee linking and failure handling

- Use existing typed source reference or explicit minimal relational linkage to failed attempt(s). Validate uniqueness atomically (tenant/application/source/reason), including shared-fee coverage and legitimate correction entries; do not check-then-insert unprotected.
- For combined record-failure + explicitly selected fee and/or training reopen, verify each permission and all invariants; use existing transaction boundary to commit all selected operations including audit. Roll back combined command if any selected action fails. Staff can explicitly retry as failure-only if appropriate.
- If fee is recorded in a later separate command, failure record remains valid even if fee command fails. Do not silently discard a selected fee or fabricate a payable record.
- Financial correction linked to a failure corrected to pass should be a separate authorized compensating revision, and actual refund if necessary handled by the existing refund service. Keep original fee/source linkage even if result is corrected later.
- Withdrawal of a failed class does not automatically waive a linked retry fee or refund paid amounts. Use existing negotiated class/price amendment and financial correction workflows.
- Preserve appointment, correction, optional re-opened training cycle and financial references in history.

## 9. Chunk 15F — Class and application stage progression

### 9.1 Canonical practical-test stage

Reuse the existing application stage and class-level progression/applicability model. The effective official outcome for each current applicable class is determined from its own authoritative attempt evidence and review state. Do not add a second independently editable overall practical-test status.

| Current class evidence | Operational state |
| --- | --- |
| Not applicable/exempt (confirmed existing policy) | Not required, not a fabricated pass |
| No effective result or booking | Pending / unscheduled |
| SCHEDULED | Scheduled / awaiting attendance if overdue |
| AWAITING_RESULT | Exam conducted, official result outstanding |
| FAILED (no newer unresolved attempt) | Needs reattempt |
| ABSENT or NOT_CONDUCTED (no newer unresolved attempt) | Needs reschedule |
| Valid effective PASSED | Completed for class |
| Material evidence discrepancy / reported pass under review | Review required; not automatically completed |
| Withdrawn class | Historical; excluded from current requirements |

- Overall PRACTICAL_TEST stage completes when every currently applicable required class has an effective valid pass, with no unresolved material review that blocks those requirements. Respect the existing stage applicability convention if no test is required; do not fabricate passes.
- Explicitly distinguish no remaining requested classes (invalid/abandonment or existing application amendment rule) from all remaining applicable classes passed. Empty class set must not satisfy normal issuance merely through vacuous truth.
- A scheduled/attended/awaiting-result/failed/absent attempt never completes the practical-test stage.
- Other classes' passes are independent. Failure/absence does not reject, abandon or finalize the application.
- Do not automatically mark practical training as completed because the student has passed the official examination. Training is an advisory school assessment; passing an exam is official evidence. Incomplete optional/advisory training must not create a contradictory hard issuance gate.
- A learner permit expiring after a genuinely valid official pass does not itself invalidate the earlier pass. Use event-time facts, applicable actual DMT validity rules and existing evidence correction mechanisms, not invented result expiry.
- Class codes/entitlement hierarchy alone do not imply an additional requested class passed. Use authoritative class applicability/resolution where established.

### 9.2 Class amendment — failed class withdrawal

Example:

| Requested class | Result |
| --- | --- |
| A | PASSED |
| B | FAILED |
| B1 | PASSED |

2/3 currently required classes passed. The applicant chooses to remove B.

The existing class-amendment service must:
1. Validate the authorized amendment under existing lifecycle/business rules.
2. Withdraw Class B's request without deleting its failed attempt, prior training, learner permit history, financial history or audit evidence.
3. Resolve/cancel only affected pending future B appointments with attributable reason. If an examination already occurred and is awaiting result, do not falsely cancel it; record its actual outcome or keep appropriate historical reconciliation separate from current class progression.
4. Apply explicitly agreed package-price revision if needed through existing finance service; no automatic fee refund/reversal.
5. Recalculate aggregate practical-test stage against current remaining classes A and B1.
6. If both remaining classes have effective valid passes and no relevant blocking review, complete the practical-test prerequisite and enable normal licence issuance readiness subject to other current prerequisites.

Withdrawing one failed class must not invalidate the passes of unaffected classes. Historical withdrawn results remain visible and reportable; they do not count against current completion.

### 9.3 Additional or re-added class

- If Class A/B passed and applicant legitimately adds B1 before issuance, keep A/B passes and histories; new class begins independent readiness/examination progression.
- Evaluate newly added class's own permit effective date, waiting period and other conditions. Aggregate stage returns to incomplete when another applicable required class is added.
- Prior withdrawn/re-added class identity and evidence reuse must follow current application amendment/official applicability contracts. Do not silently treat an old withdrawn pass as a valid pass for a new requested-class record. Require appropriate confirmed official evidence/reconciliation if reuse is justified.
- Do not modify an already finalized/issued application through this module to add a class; use existing authorized subsequent application or correction rules.

### 9.4 Application lifecycle

- Normal official progression requires ACTIVE; DRAFT/ON_HOLD can retain historical evidence only under the explicit authorized reconciliation path. Do not change application status on scan, booking, attendance, pass, fail or fee.
- When application moves ON_HOLD, preserve real appointments and expose blocked readiness; cancel only when actual appointment cancelled, not automatically pretend DMT cancelled. Resume after existing hold resolution; recheck actual readiness.
- On finalization, withdrawal or abandonment: follow existing pending-appointment policy, prevent new ordinary exams and preserve history. Explicitly review/cancel planned pending records where appropriate; do not cancel away examinations already conducted. Never mutate closed finances or licence evidence by implication.
- Class withdrawal, correction, finalization and result recording must be coordinated transactionally to avoid a pass credited to an ineligible/withdrawn class or a result overwriting finalized evidence.
- If an actual external result arrives late, keep factual historical evidence and controlled review without reactivating closed applications.

### 9.5 Licence issuance handoff (Chunk 16)

Keep three concepts distinct:

1. **Practical test stage complete:** all currently applicable required classes have effective passes.
2. **Ready for licence issuance:** practical-test prerequisite satisfied plus other required official/application conditions evaluated by existing stage/lifecycle services and future Chunk 16.
3. **Application completed:** actual licence issuance evidence is recorded and existing financial/finalization rules are satisfied.

Expose a reusable practical-test summary contract to future licence issuance service, for example:

```ts
interface PracticalTestProgressService {
  getClassResult(scope, applicationId, applicationClassId): Promise<...>
  getApplicationSummary(scope, applicationId): Promise<...>
  evaluatePracticalTestPrerequisite(scope, applicationId): Promise<...>
}
```

Return all currently applicable required classes, valid effective passed classes, pending/failed/review-required class IDs, stage applicability/status, source attempt references, and practical-test prerequisite status. Represent unknown/not-applicable separately from a false complete state. The app lifecycle gate (e.g. ON_HOLD) remains separate.

No licence number, physical card issuance, DMT entitlement issuance, permanent/temporary licence record, final balance waiver or completion command in this chunk. Do not expose `applicationCompleted = true` when last official test passes. Chunk 16 owns recording actual issuance and application closure.

---

## 10. Chunk 15G — API, permissions, security and integration

### 10.1 Suggested API surface

Adapt to existing route structure and DTO patterns. Multiple endpoints may be consolidated into equivalent intent-specific commands, provided the invariants are retained.

```http
# Operational date-filtered workspace, open applications
GET    /tenant/practical-tests
POST   /tenant/practical-tests/lookup

# Application / class readiness and history
GET    /tenant/licence-applications/:applicationId/practical-tests
GET    /tenant/licence-applications/:applicationId/vehicle-classes/:applicationClassId/practical-test-readiness?date=YYYY-MM-DD
GET    /tenant/licence-applications/:applicationId/vehicle-classes/:applicationClassId/practical-tests
POST   /tenant/licence-applications/:applicationId/practical-tests/schedule

# Per-attempt coordination
GET    /tenant/practical-tests/:attemptId
POST   /tenant/practical-tests/:attemptId/reschedule
POST   /tenant/practical-tests/:attemptId/cancel
PUT    /tenant/practical-tests/:attemptId/vehicle
POST   /tenant/practical-tests/:attemptId/check-in
POST   /tenant/practical-tests/:attemptId/mark-absent
POST   /tenant/practical-tests/:attemptId/mark-conducted
POST   /tenant/practical-tests/:attemptId/mark-not-conducted

# Official result (can combine explicit attendance/conduct and result)
POST   /tenant/practical-tests/:attemptId/result

# Privileged correction/reconciliation, adapt to existing patterns
POST   /tenant/practical-tests/:attemptId/correct
POST   /tenant/practical-tests/:attemptId/reconcile

# Financial integration, use existing finance routes where appropriate
POST   /tenant/licence-applications/:applicationId/practical-test-reexam-fee
```

- A combined multi-class scheduling command creates separate attempts, not a persistent session. An optional grouped check-in command may explicitly check in selected scheduled class attempts within a single scoped application/date, never assign all results.
- A retest uses the scheduling use case with optional predecessor link; no overwriting a terminal attempt.
- Reuse existing vehicle resource lookup, application search, practical-training reopen and package price revision endpoints where they already satisfy the necessary contract.
- Correction/reconciliation routes should reuse existing authorized evidence-correction abstractions where available rather than expose unconstrained mutation.
- No endpoint for instructor assignments, acceptance, availability gating, session start/stop, resource reservation, driving duration or vehicle mileage.

Illustrative official result payload:

```json
{
  "result": "PASSED",
  "actualTestDate": "2027-03-18",
  "confirmExaminationConducted": true,
  "vehicle": {
    "source": "EXTERNAL",
    "registrationNumber": "CAB-5678"
  },
  "resultNotes": "Official reported result",
  "expectedRevision": 3
}
```

If retaining the existing selection, explicitly confirm it using the expected record revision. An explicit unrecorded vehicle option is distinct from silently omitting required confirmation. Managed registration is populated server-side. No instructor class code, assigned instructor ID, caller-supplied recorder ID or arbitrary stage status in the command.

Illustrative re-exam fee payload:

```json
{
  "failedAttemptIds": ["failed-class-b-attempt-id"],
  "additionalFee": "1500.00",
  "reasonCode": "PRACTICAL_TEST_REEXAMINATION_FEE",
  "notes": "Agreed Class B practical test re-examination fee",
  "expectedPackageRevision": 2
}
```

Use actual established money/price revision DTOs. A shared fee may link multiple effective failed attempts of the same application once; reject duplicate IDs and already ordinary-charged attempts.

### 10.2 Structured read and error contract

Trial-day query example: `GET /tenant/practical-tests?date=2027-03-18&page=1&limit=20`. Server defaults date when missing; validate date-only values, mutually compatible range parameters, enum filters, search length, pagination bounds and scope.

Return grouped application/date rows and nested class attempts including ID, class code, schedule, attendance status, lifecycle/result, actual test date, vehicle snapshot/source, permitted actions, minimal readiness/review and appropriate staff attribution. Detail reads may return scoped history and financial links as authorized. Do not retrieve unbounded full histories for every list row.

Illustrative domain errors (adapt naming):
- PRACTICAL_TEST_NOT_APPLICABLE
- APPLICATION_NOT_ACTIVE
- PRACTICAL_TEST_ALREADY_PASSED
- PRACTICAL_TEST_UNRESOLVED_ATTEMPT_EXISTS
- PRACTICAL_TEST_DATE_OUTSIDE_READINESS_WINDOW
- PRACTICAL_TEST_REVIEW_REQUIRED
- PRACTICAL_TEST_ACKNOWLEDGEMENT_REQUIRED
- PRACTICAL_TEST_VEHICLE_RESTRICTION_UNRESOLVED
- PRACTICAL_TEST_RESULT_ALREADY_RECORDED
- PRACTICAL_TEST_STALE_REVISION
- PRACTICAL_TEST_ATTEMPT_NOT_CONDUCTED
- PRACTICAL_TEST_REEXAM_FEE_ALREADY_RECORDED

Separate hard conflicts, advisory acknowledgements and evidence reconciliation. Return only conflict details visible to caller. On stale result show actionable refresh message rather than overwrite. Do not return forbidden cross-owner IDs or private customer data.

### 10.3 Permissions — finalized instructor policy

Use existing granular permission system; conceptual names only:

```ts
PRACTICAL_TEST_VIEW
PRACTICAL_TEST_SCHEDULE
PRACTICAL_TEST_RECORD_ATTENDANCE
PRACTICAL_TEST_RECORD_RESULT
PRACTICAL_TEST_CORRECT_RESULT
// Historical reconciliation and financial permissions reuse existing policies.
```

Suggested default grants, not hardcoded role-only constraints:

| Action | Admin | Branch manager | Front desk | Instructor |
| --- | --- | --- | --- | --- |
| View branch practical-test workspace/eligible details | Yes | Yes | Yes | Yes |
| Schedule/change/cancel appointments | Yes | Yes | Yes | Optional explicit permission |
| Select/confirm actual vehicle during authorized result action | Yes | Yes | Yes | Yes |
| Record attendance / conduct / nonattendance | Yes | Yes | Yes | Yes |
| Record official outcome | Yes | Yes | Yes | Yes |
| Correct historical result | Elevated permission | Elevated permission | Only if explicitly elevated | Not default |
| Reconcile historical discrepancy | Elevated permission | Elevated permission | Only if explicitly elevated | Not default |
| Add fee, see financial history | Existing financial permissions only | Existing financial permissions only | Existing financial permissions only | Existing financial permissions only |

**Important:** Do not filter the examination list, result action or class selection by an instructor's training qualifications. Do not require instructor profile ownership, training-session assignment, acceptance, weekly availability, or class-specific authorization to record an official result. Use the actual active authorized tenant staff actor and examination permissions. Staff with multiple roles can perform whatever their granted permissions allow, but do not infer extra finance/correction privileges from being an instructor.

Schools may enforce internal operational class allocation rules verbally; V1 system deliberately does not implement that restriction. Class-based compatibility/readiness of the candidate and vehicle remains enforced where applicable; this is distinct from the result recorder's training qualification.

### 10.4 Isolation, validation and privacy

- Reuse active TenantAccess/subscription and tenant authorization guards. If TenantAccess is still unenforced, identify it as a release gap and integrate the established minimum guard; do not claim suspended-school protection that was not implemented.
- Validate X-Branch-Id against tenant and actor access. The application and attempts must be in the applicable authorized operational branch. The customer's original registration branch is not the authority.
- Scope every repository query and nested mutation to tenant, branch where applicable, parent application, exact class and attempt. Do not expose another school's vehicle through plate matching or an arbitrary cross-branch ID lookup.
- Ordinary instructor access is not restricted to own sessions, but is restricted to granted branch/tenant scope and examination permission. Super-admin platform actor does not become a tenant examiner or staff actor.
- Derive actor, tenant, timestamps, linked class/resource identity, computed readiness and outcome projections server-side. Validate date/time, enum/status, text bounds, decimal precision, distinct IDs/array bounds, parent links and managed/external vehicle mutually exclusive fields.
- Limit instructor view to operational information necessary to coordinate applicants and record outcomes. Do not expose full financial, health or identity document details absent permissions.
- QR identifier is sensitive opaque identification, not authentication; scope/rate limit resolution and exclude raw identifier/PIN/credentials from logs.
- Reuse existing file/document policies if optional official evidence refs are supported. Do not introduce mandatory soft-copy uploads or new storage workflow.
- No new subscription limit on number of official attempts, external plate strings or result-recording staff in this chunk beyond existing plan/access model.

### 10.5 Transaction, concurrency and integrity requirements

Follow existing Prisma transaction/repository patterns. DB constraints plus transaction/conditional writes must enforce invariants; mocked unit tests alone are insufficient to prove them.

Critical race cases:
- Two staff simultaneously schedule same requested class: at most one unresolved appointment, meaningful conflict; other distinct classes permitted.
- Schedule/reschedule and class amendment or application status change: no orphaned live appointment or unauthorized progression; old appointment preserved on failed replacement.
- Two instructors/staff open the same unresolved attempt. One records PASSED; another attempts FAILED using stale data. First successful result is retained, second rejected with refresh conflict. No need for UI claim/assignee locks.
- Idempotent retry of scheduling, check-in, result and fee actions does not create duplicate attempts/outcomes/events/fees or reset factual timestamps.
- Attendance vs absent/cancel/not-conducted/result; result vs vehicle selection/correction: no contradictory states, stale preselected vehicle or silently overwritten confirmed fact.
- Correction vs result recording or new reattempt; preserve terminal history and effective result/unresolved invariants.
- Record result, fee and optional training reopen; if combined, transaction includes all selected granted actions, stage/finance projections and audit. Duplicate ordinary fee linkage prevented even with overlapping shared-fee attempt sets.
- Result vs class withdrawal/addition/finalization: correct class and stage aggregate; no historical erasure or closed ledger mutation.
- Concurrent passes for different classes: aggregate practical-test stage must become correct when all required classes passed, not remain stuck due to stale reads.
- Correction or material evidence review vs issuance readiness: expose updated current prerequisite and review flags; do not silently issue/revoke a future licence.

Consider PostgreSQL partial unique indexes for active/unresolved attempt scopes and fee source uniqueness, stable sequence constraints, row/version locking of current application/class/result under a consistent lock order. Adapt to actual schema and cross-module transaction facilities. Preserve tenant-aware relation integrity. If the architecture cannot safely support a combined command atomically, implement separate explicit actions with honest semantics and report limitation; do not pretend partial updates are atomic.

### 10.6 Audit and reporting foundation

Reuse existing audit module and actor attribution. Capture authoritative IDs, class, tenant/branch, old/new values, reason, evaluated date, actual server timestamp and source reference as relevant.

Audit:
- Appointment created, rescheduled, cancelled, clerical corrected.
- Readiness warning acknowledgements / material review.
- Vehicle selected/changed/confirmed, source/registration snapshot, actual confirmation/explicit missing information, historical correction.
- Applicant present, absence, examination conducted, not-conducted and outcome recorded.
- Historical evidence/reconciliation and official result corrections with original recorder and correction actor.
- Reattempt booking link, explicit class training reopening, class withdrawal/addition and stage recomputation.
- Fee revision/linked failed attempts, correction requiring fee review, approved financial adjustment (through existing financial audit).

Persist facts now for later:
- Upcoming trials by scheduled date, location and class; reminders and customer app are future consumers.
- Unique applicants vs class appointments vs conducted attempts; result date separate from date recorded.
- Pass/fail counts from effective reported results (and separate material review counts), not absence/cancel/no-test. Pass rate denominator is actual tests with confirmed effective outcomes, not all appointments. Document treatment of pending review/unreported results.
- Historical outcomes of withdrawn classes retained, but excluded from present workflow requirements.
- Managed vehicle use count from confirmed vehicle source/ref, not mere preselection; unknown/external plate separate. No mileage/time inference.
- Recorder audit / operational attribution; do not treat the staff member recording a DMT result as examiner, training instructor or measure of instructor success.
- Re-exam fee revisions and collected payments remain different financial records.

---

## 11. Frontend integration contract

The existing tenant app `drivingschoolhq` is a Next.js BFF frontend, with no frontend database or browser-visible backend tokens.

- Feature route under existing dashboard pattern; Examinations → Practical Tests.
- Domain hooks in `hooks/` using TanStack Query; data through `/api/proxy/tenant/...`, verified branch context and established auth proxy. Shared API types in `types/`. Use established URL filter/pagination, shadcn/ui and Sonner conventions.
- Default practical-test list date is today in established Sri Lankan business timezone. Support filter changes, class badges, distinct applicant/exam counts, QR/manual identifier and application number search. No assigned instructor dropdown, My Practical Tests or class qualification ownership gate.
- Schedule from application Stages accordion, select current applicable classes with independent readiness, choose trial date/reporting/location and optional vehicle per class. Show class-specific warnings and hard blocks. Create separate attempts through one batch use case; selection does not reserve resources.
- Open selected candidate and display the class attempts for selected date. Explicit check-in, mark conducted/awaiting result, pass/fail, absent, cancel and not-conducted actions. One result action for one class; scan never changes outcome.
- Vehicle source control: school-managed dropdown (registration snapshot automatic), other-school/external plate, applicant-owned plate, explicit not recorded. Preselection editable until result; confirm real vehicle at recording. Show restrictions/review; not mandatory permanent asset.
- Show result recorder and recording time, actual test date, corrections and historical statuses. Disable ordinary result edits after completion; privileged correction UI separate.
- Failure follow-up: schedule replacement for failed class only, optional authorized reopen practice, optional fee through existing financial revision flow. Recorder without financial permission must still be able to record failure.
- Practical-test stage aggregate with current requested classes, remaining failures and readiness, history of withdrawn classes, and licence issuance prerequisite; do not mark application complete.
- Refresh affected group row/list counts, attempt, application class/stage, training/financial projection when relevant. Stale concurrent result returns refresh guidance.
- Backend remains authoritative for readiness, permissions, date, result integrity and financial amounts; no client-only bypass.
- Customer app, reminders, print/export reports and dedicated analytics dashboards deferred.

## 12. Acceptance criteria and verification plan

Use existing unit/service, Prisma repository integration and API/e2e test patterns. Verify real database concurrency for uniqueness, concurrent result recording, stage recomputation and fee duplication. Record actual verification results; do not claim tests executed if they were not.

### 15A — Attempt core

- [ ] Persist separate attempts per requested application class; parent application, class, tenant and branch relations enforced.
- [ ] Multiple classes may have unresolved appointments independently; duplicate unresolved attempt in same class rejected transactionally.
- [ ] Existing effective pass prevents ordinary retest; cancelled/failed/absent/not-conducted history retained and a legitimate new appointment possible.
- [ ] Attendance, actual examination, official result and terminal dispositions are distinct. Only conducted examinations receive PASSED/FAILED.
- [ ] No session, assigned/coordinating instructor, instructor acceptance or planned/actual duplicate vehicle schema.
- [ ] Correct appointment vs actual sat attempt counts and stable historical sequence identifiers; migrations do not invent historical passes.

### 15B — Eligibility and scheduling

- [ ] A/B learner entitlements recognized 2026-12-10, proposed 2027-03-18: schedule early (e.g. 2026-12-15) if eligible on planned date. B1 recognized later 2026-12-20, earliest 2027-03-20, blocks normal earlier planned test. Use configured age/waiting policy rather than hardcoded example.
- [ ] Date outside effective permit/window, applicable age/medical/restriction/evidence issue correctly blocked or marked review as appropriate. No false readiness from local issue date, requested class or acknowledgement.
- [ ] Incomplete practical training warns and allows explicit acknowledgement; outstanding payment does not independently prevent booking/result.
- [ ] Multi-class schedule creates only selected independent attempts, atomic on failure; no group/session.
- [ ] DRAFT/ON_HOLD/finalized ordinary official progression blocked; eligible open applications visible and real external evidence handled by privileged review without automatic lifecycle change.
- [ ] New date rescheduling preserves old cancelled record and linked replacement; failure leaves source intact. AWAITING_RESULT not cancelled to create duplicate ordinary attempt.
- [ ] Overdue trials remain unresolved instead of automatic absent; changing local readiness does not fabricate official cancellation.
- [ ] Date-only values and default day use established Sri Lankan business date, not client timezone. Historical actual dates separate from recording timestamps.

### 15C — Simplified vehicle selection

- [ ] Create without vehicle; select/change one managed/external/personal vehicle on attempt before final result. No unrelated instructor allocation.
- [ ] Managed vehicle uses valid existing school-owned/borrowed/rented resource and snapshot registration from trusted server; archived/changed plates do not rewrite history.
- [ ] Change managed preselection to external/other school's vehicle before result; old selection audit retained and incompatible references cleared. No fake asset/rental, odometer, maintenance, fee or plan-limit count.
- [ ] Applicant-owned vehicle uses registration number only as identifying field. Confirmed individual requirement uses existing medical/permit restriction evidence; disability flag alone not universal own-vehicle rule.
- [ ] Unrestricted trial can record otherwise valid official result with explicit unknown vehicle. Required own vehicle mismatch/missing evidence retains factual result under authorized review but does not automatically satisfy issuance prerequisite.
- [ ] Vehicle on completed attempt locked under normal edit; dedicated correction preserves official result and recorder.
- [ ] Same school vehicle on many date-only trial bookings allowed; no practical-training reservation/odometer changes. Existing permission/access/compatibility restrictions remain intact.

### 15D — Trial-day list and attendance

- [ ] Default today in Asia/Colombo; date range, class/location/status/vehicle/search filters and pagination scoped server-side; grouped applicant/date rows without inflated counts.
- [ ] All authorized instructors in branch view relevant scheduled candidates regardless of instructor class qualification or who trained applicant. No assignment-dependent filter.
- [ ] Candidate with three scheduled classes shows one grouped row and three independent class attempts.
- [ ] QR scan, manual QR identifier and manual printed application number resolve scoped application. Draft QR lookup works, normal official actions blocked until eligible. Unknown/foreign identifiers non-disclosing, raw QR not logged.
- [ ] Lookup does not mutate attendance/result or create appointment. Explicit check-in (selected class attempts) idempotent.
- [ ] Arrival alone not conducted. A/B conducted, B1 present but postponed yields NOT_CONDUCTED with reason, not absence or fail. ABSENT, CANCELLED and result-pending distinguished.
- [ ] Direct authorized pass/fail command may confirm arrival and actual class examination together. Late entry uses actual official date and current recording timestamp.

### 15E — Results, corrections, reattempt and finance

- [ ] **Key final permission test:** instructor qualified only for Class A (or with no qualification for examined class) can view and record official Class B/D outcome with proper examination permissions and branch access. They cannot record without permission or for inaccessible branch/tenant. Do not invoke practical training qualification/assignment guard.
- [ ] Authorized non-instructor staff can record official result. Recorder user ID/time derived from authenticated server context, never assigned as DMT examiner.
- [ ] PASSED and FAILED independent by class; no outcome for absent/not-conducted record, no automatic training grade or application completion.
- [ ] Instructor A records PASS; stale instructor B attempts FAIL: second ordinary write rejected. Idempotent exact retry returns original without duplicate events.
- [ ] Explicit elevated correction preserves previous result/vehicle/recorder and correction reason/time/actor; ordinary mutation denied. Downstream evidence and fee review recomputed appropriately.
- [ ] Genuine historical evidence conflicting with current local readiness can be retained by authorized reconciliation without falsely clearing restriction or auto-reopening closed app.
- [ ] Failed exam permits new class-specific attempt and optional explicitly authorized training reopen; unaffected class passes/training progress unchanged; no fixed unverified retake cap/delay.
- [ ] Failure-only allowed, including recorder lacking financial permission. Optional confirmed positive LKR fee increases package exactly, does not create payment. Later fee confirmation works.
- [ ] One ordinary fee coverage per failed attempt; same attempt cannot be charged twice by retry or race; shared fee covers multiple failed attempts once and prevents subsequent ordinary charge against covered attempts.
- [ ] Reject wrong application/tenant, non-failed/absent/not-conducted attempt, invalid amount, stale package revision, closed financial ledger or missing finance permission.
- [ ] Combined chosen result+fee/reopen atomic, or explicit separated commands with truthful behavior; no dropped selected fee.
- [ ] Correcting failure to pass or withdrawing failed class preserves existing fees/payments, flags financial review, only existing explicit compensating financial mechanisms adjust amount/refund.

### 15F — Class progression and issuance handoff

- [ ] A passed, B failed, B1 passed → 2/3 current required classes passed; practical stage incomplete, normal issuance prerequisite not met.
- [ ] Successful retest B → 3/3 passes and practical-test stage completed, no automatic licence issuance or application completion.
- [ ] Alternative: withdraw failed B through established class amendment → 2/2 remaining required passes, history including failed B retained, only affected pending bookings resolved and practical-test prerequisite met.
- [ ] Add new B1 after A/B pass → preserve passes, evaluate newly added class, aggregate incomplete until new required class passed/legitimately withdrawn.
- [ ] All classes removed / no class set cannot accidentally enable issuance; genuine no-required-test configuration uses existing applicability semantics.
- [ ] Permit expiry after genuinely valid completed examination does not invent pass expiry. Actual test-time discrepancy reviewed separately.
- [ ] Advisory practical training incomplete does not fabricate completed feedback or impose contradictory hard issuance gate.
- [ ] Class removal, correction, on-hold and application finalization races handled without deleting evidence, mutating closed finances, creating unauthorized new attempts or issuing licence.
- [ ] Issuance summary distinguishes effective passes, review blocks, aggregate stage and application lifecycle; no licence fields or finalization mutation in this chunk.

### 15G — Integration, authorization and regressions

- [ ] All reads/mutations verify tenant, active access, branch scope, parent application/class/attempt linkage and relevant permission. Same vehicle/plate or QR across tenant does not reveal unauthorized data.
- [ ] No instructor acceptance, instructor ID, class qualifications or weekly schedule dependency in official exam operation; existing practical training enforcement remains intact.
- [ ] Frontend BFF endpoints support date-filtered grouped operational view, QR/manual lookup, readiness, independent appointment/result operations, permission hints and structured warnings/conflicts.
- [ ] Test actual database concurrency: duplicate scheduling, concurrent class passes, simultaneous result recording, result vs vehicle edit, result vs withdrawal/finalization, correction vs new attempt, shared fee uniqueness and atomic package revision. Validate transactions with integration tests, not only mocks.
- [ ] Unit/integration/API tests cover all status transitions, date-only timezone semantics, reconciliation and audited correction. Confirm no unintended data leakage.
- [ ] Regression test written exam, learner permit, practical training, stage/class amendment, vehicle management/odometer, financial and tenancy/access modules. No unrelated behavior change from reused helpers.
- [ ] Run applicable Prisma validation/generation, migration in test environment, relevant unit/integration/e2e, lint/typecheck/build, architecture/security review. Report actual commands and results, issues and limitations.

---

## 13. Implementation sequence

| Subchunk | Deliverable | Completion gate |
| --- | --- | --- |
| 15A | Class-level examination attempt model, lifecycle and history | Independent class attempts, valid transitions and DB constraints verified |
| 15B | Existing readiness integration, dates, scheduling, rescheduling/cancellation | Date-specific, multi-class booking and scope/acknowledgement verified |
| 15C | Single optional vehicle selection, snapshot, applicant restrictions | No redundant resources; school/external/personal paths and audit verified |
| 15D | Date-filtered trial-day workspace, QR/manual identification and attendance | Authorized instructors see all accessible candidates; class attendance independent |
| 15E | Official outcomes, correction, reattempt and financial linkage | Concurrency-safe recording, no qualification restriction, optional duplicate-safe fees |
| 15F | Class and aggregate stage integration, class amendments, issuance readiness | Partial passes and withdrawal/addition scenarios verified |
| 15G | Integration, permissions, transactions, APIs, regression and handoff | End-to-end integrity and actual verification/review complete |

Implement in this order or adapt minor sequencing to existing code dependencies. A partial subchunk should not expose unsupported or unsafe public endpoints. Do not declare Chunk 15 complete until all gates and relevant verification pass.

## 14. Explicitly out of scope

- DMT government system integration, examiner accounts/assignment, actual official test scheduling capacity or official examiner scoring.
- Practical-test sessions/groups, assigned/coordinating instructors, acceptance flows, instructor class-qualification restriction, instructor time-slot or weekly-availability scheduling.
- Parallel planned-vs-actual vehicle records, trial vehicle reservations, live activity timers, odometers, maintenance, external rental fees or applicant-owned fleet registration.
- A blanket assumption that every disability requires a particular vehicle; independent medical/legal determination, new clinical records or authorization override.
- Automatic fee charging, government fee schedule, separate invoice/payment ledger, remittance accounting, automatic refunds or settlement.
- Customer-facing app, notifications/reminders, SMS/WhatsApp, analytics dashboards, individual exam slot booking, bulk cross-application examination scheduling.
- Official licence issuance, temporary/permanent licence evidence, application completion/financial closure (Chunk 16).

## 15. Definition of done

Deliver:
1. Actual Prisma schema/migration and NestJS modules/controllers/services/repositories/DTOs consistent with existing project architecture.
2. Documentation of reused learner permit, written examination, practical-training, vehicle, stage/class-amendment, finance and audit contracts.
3. API/request-response contracts, permission mapping, readiness/reconciliation and correction semantics, and frontend integration notes.
4. Tests demonstrating all approved workflows, especially unrestricted authorized instructor class result recording, one mutable-until-confirmed vehicle selection, overlapping date-only vehicle appointments, per-class results, withdrawal enabling remaining-class completion, and concurrent write safety.
5. Architecture/security review findings, resolved issues and actual verification commands/results.
6. Explicit limitations and gaps (including unsupported historical reconciliation/shared-fee linking if the existing system cannot safely support them, incomplete confirmed policy data, and TenantAccess enforcement if unresolved). Do not claim features or tests completed that were not implemented or run.

The feature must record what actually happened at the DMT examination while allowing the school to coordinate candidates efficiently. It must never confuse an authorized staff recorder with the examiner, a scheduled date with examination eligibility, a selected vehicle with confirmed actual usage, a class pass with completion of every requested class, or successful tests with licence issuance.

---
