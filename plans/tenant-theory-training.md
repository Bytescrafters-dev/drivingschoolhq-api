# Frontend plan — Tenant: Written Test Training (Chunk 11)

School-run theory classes before the official written test: sessions, trainers, bookings,
attendance (QR or manual), outcomes and the application's **Written test training** stage.

Read with `plans/tenant-licence-application-core.md`, `…-review-activation.md` (Stages tab) and
`plans/tenant-student-training-id.md` (the QR).

---

## 1. Concepts

- **A session** is one class in a branch.
  - It is created first, then a trainer is assigned (optional) and applicants are booked.
  - It can be booked without a trainer.
  - Statuses: `SCHEDULED → IN_PROGRESS → COMPLETED`, or `SCHEDULED → CANCELLED`.
- **The trainer** is any active staff member allowed to train who can work in the branch (owner,
  admin, branch manager, front desk, instructor; not accountants). No instructor profile is
  needed; the school decides who is qualified.
  - The trainer can be changed **only before the session starts**.
- **Only the assigned trainer can start and complete a session.** This holds for owners and
  managers too. If the trainer is unavailable, assign someone else *before* starting.
- **Known V1 limitation:** once a session has started, nobody else can finish it, and closing the
  branch while it runs also blocks completing it. Those sessions appear under the "Overdue
  sessions" follow-ups.
- **A booking** is one application in one session.
  - Bookings are never deleted. A cancellation, absence or reschedule keeps the old row, and a new
    booking is a new row.
  - DRAFT, ACTIVE and ON_HOLD applications can book, with no payment, document or medical
    requirement. Closed applications can't.
- **Capacity is a soft limit:** going over needs an explicit confirmation, which is recorded.
- **Attendance and outcome are separate:**
  - attendance (present/absent) is taken during the class;
  - the outcome (`SUFFICIENT` / `MORE_TRAINING_REQUIRED`, always with feedback) can be recorded
    during or after it.
- **The stage completes only on a SUFFICIENT outcome** in the current cycle. Attendance or the
  number of classes never completes it.
  - **Reopening** (with a reason) starts a new cycle, and earlier outcomes don't count towards it.
    Bookings not yet attended carry over into the new cycle.
  - New bookings are refused while the stage is completed; reopen first.
- **Closing an application** cancels its outstanding bookings; the session and other applicants
  are untouched. Putting it on hold changes nothing.
- **When theory training is no longer needed** (the written test is confirmed EXEMPT), its
  outstanding bookings are cancelled automatically. While the written test still needs
  confirming, new bookings are blocked.

### Permissions

| Action | Permission | Roles |
|---|---|---|
| Sessions list, follow-ups, application theory tab | `THEORY_TRAINING_VIEW` | owner, admin, branch manager, front desk |
| Create/edit/cancel sessions, assign trainers, book, cancel/reschedule bookings, walk-ins | `THEORY_TRAINING_MANAGE` | same |
| Be a trainer; My sessions; start/complete **own** sessions; attendance/outcomes on own sessions | `THEORY_TRAINING_TRAIN` | same + instructor |
| Attendance and outcomes on **any** session in the branch (never start/complete) | `THEORY_TRAINING_RECORD` | owner, admin, branch manager, front desk |
| Correct attendance/outcomes, reopen the stage (reason required) | `THEORY_TRAINING_CORRECT` | same |

- Instructors only see their own sessions: another session's id → `404 THEORY_SESSION_NOT_FOUND`.
- The stage summary in `GET …/stages` is visible to everyone with `APPLICATIONS_VIEW`.

---

## 2. Navigation

```
Trainings
├── Written Test Training      (THEORY_TRAINING_VIEW)   → §3
└── My Written Test Sessions   (THEORY_TRAINING_TRAIN)  → §5
```

Practical training items stay hidden until Chunk 14.

---

## 3. Sessions (administrative)

All routes are under `/tenant/theory-training`. **X-Branch-Id** is needed for the list, create,
`eligible-trainers` and `follow-ups`. Routes by session id use the session's own branch.

### 3.1 List
`GET /sessions?from&to&status&trainer=<id|unassigned>&overdue=true|false&overCapacity=true|false&page&pageSize`

Each item:
```ts
{ id, title, status, scheduledStartAt, scheduledEndAt, actualStartAt, actualEndAt,
  branch: { id, name }, trainer: { id, fullName } | null, capacity, language, location,
  counts: { enrolled, pending, attended, absent, cancelled, pendingFeedback },
  isOverdue, isFull, isOverCapacity }
```
`isOverdue` means the session is SCHEDULED and its end time has passed: reschedule or cancel it.
It is never marked complete or absent automatically.

### 3.2 Create / edit / cancel
- **Create:** `POST /sessions` with `{ title?, scheduledStartAt, scheduledEndAt (ISO date-time), trainerTenantUserId?, capacity? (1–1000), language? (SINHALA|TAMIL|ENGLISH), location?, notes? }` → `201` with the detail (§3.4).
  - Errors: `SESSION_START_IN_PAST`, `SESSION_TIMES_INVALID`, and the trainer errors in §3.3.
- **Edit:** `PATCH /sessions/:id` (SCHEDULED only) with the same fields except the trainer.
  - Moving the time re-checks the trainer and every booked applicant: `409
    TRAINER_SCHEDULE_CONFLICT` / `APPLICATION_SCHEDULE_CONFLICT` (`details.participantIds`), and
    nothing changes.
  - Lowering the capacity below the bookings → `409 SESSION_CAPACITY_BELOW_ENROLMENT`. Resend
    with `acknowledgeCapacityBelowEnrolment: true`.
- **Cancel:** `POST /sessions/:id/cancel { reason }` (SCHEDULED only). Its outstanding bookings
  are cancelled with the same reason.
- Changes to a session that isn't SCHEDULED → `409 SESSION_NOT_SCHEDULED`.

### 3.3 Trainer
- **Dropdown:** `GET /eligible-trainers` → `{ items: [{ id, fullName }] }`.
- **Assign:** `POST /sessions/:id/assign-trainer { trainerTenantUserId | null, reason? }`.
  - A reason is required to replace or remove a trainer (`400 REASON_REQUIRED`).
- **Errors:**
  - `409 TRAINER_NOT_ELIGIBLE` (inactive, not allowed to train, or no access to the branch);
  - `409 TRAINER_SCHEDULE_CONFLICT` (overlaps another live session anywhere in the school;
    back-to-back is fine);
  - `409 TRAINER_ASSIGNMENT_LOCKED` (the session has started or ended).

### 3.4 Detail
`GET /sessions/:id`: the list item plus:
```ts
{ notes, createdBy, createdAt, startedBy, completedBy, cancellation: { at, by, reason } | null,
  capabilities: { canStart, startBlocker, canComplete, canRecordAttendance, canRecordOutcome,
                  canEnrol, canEnrolWalkIn, canAssignTrainer, canEdit, canCancel },
  participants: Participant[] }

Participant = { id, sessionId, applicationId, cycle, attendanceStatus: 'PENDING'|'ATTENDED'|'ABSENT'|'CANCELLED',
  attendanceSource: 'QR'|'MANUAL'|null, attendedAt, outcome, feedback, outcomeRecordedAt, walkIn,
  enrolledAt, rescheduledFromParticipantId,
  application: { id, applicationNumber, status, nameWithInitials, hasPhoto },
  absenceNotes, attendanceRecordedBy, outcomeRecordedBy, enrolledBy, cancellation }
```
- **Capabilities** are hints: drive the buttons from them, but the server re-checks every action.
  `startBlocker` is one of `SESSION_NOT_SCHEDULED`, `TRAINER_REQUIRED`, `ASSIGNED_TRAINER_ONLY`.
- **Photo:** `GET /tenant/licence-applications/:applicationId/applicant-photo` when `hasPhoto`.
- **The roster** has no NIC, money or medical data.

### 3.5 Booking from the roster
- **Search:** `GET /sessions/:id/eligible-applications?search=` returns open applications of the
  branch (number, name, type, status).
- **Book one:** `POST /sessions/:id/participants { requestId, applicationId, acknowledgeCapacityExceeded? }` → `201` with the detail.
- **Book several:** `POST /sessions/:id/participants/bulk { applicationIds (≤50), acknowledgeCapacityExceeded? }`.
  It is **all-or-nothing**: `409 BULK_ENROLMENT_FAILED` with `details.errors: [{ applicationId,
  code, message }]`.
- **Cancel a booking:** `POST /participants/:pid/cancel { reason }` (pending bookings only).
- **Move a booking:** `POST /participants/:pid/reschedule { targetSessionId, reason, acknowledgeCapacityExceeded? }`.
  - Pending bookings only, and only within the same branch.
  - The target is checked first; on any error the original booking stays.
  - Returns the target session's detail.

**Booking errors** (the same for every entry point):

| Status | Code | Meaning |
|---|---|---|
| 409 | `SESSION_CAPACITY_EXCEEDED` | over the soft limit: `details { capacity, currentParticipants, resultingParticipants, acknowledgementRequired }`. Show the warning ("This session is full. Adding this applicant will result in 21 participants for a configured capacity of 20. Schedule anyway?") and resend with `acknowledgeCapacityExceeded: true`. This can also happen if someone booked meanwhile. |
| 409 | `DUPLICATE_ENROLMENT` | already booked into this session |
| 409 | `APPLICATION_SCHEDULE_CONFLICT` | booked into an overlapping session |
| 409 | `APPLICATION_NOT_OPEN` | the application is closed |
| 409 | `THEORY_TRAINING_NOT_APPLICABLE` | not needed (exempt), or waiting for the written-test confirmation |
| 409 | `THEORY_TRAINING_ALREADY_COMPLETED` | reopen the stage first |
| 409 | `SESSION_NOT_SCHEDULED`, `SESSION_OVERDUE` | the session started/ended, or its time passed |
| 404 | `APPLICATION_NOT_FOUND` | another branch's or school's application |
| 409 | `REQUEST_ID_REUSED` | use a fresh `requestId` per action |

---

## 4. Application → Stages → Written test training

Use the existing Stages accordion; there is no new tab.

- **Collapsed:** the `THEORY_TRAINING` item of `GET /tenant/licence-applications/:id/stages`
  includes:
  ```ts
  theory: { applicability, summaryCode: 'NOT_SCHEDULED'|'SCHEDULED'|'AWAITING_FEEDBACK'|'FURTHER_TRAINING_REQUIRED'|'NEEDS_RESCHEDULING'|'COMPLETED'|'NOT_REQUIRED'|'PENDING_CONFIRMATION',
            progressStatus, currentCycle, currentCycleOutcome, needsFurtherTraining, needsRescheduling,
            counts: { enrolled, attended, absent, cancelled, pendingFeedback, upcoming },  // all cycles
            nextSessionAt, completedAt } | null
  ```
- **Expanded:** `GET /tenant/licence-applications/:id/theory-training?page&pageSize`
  (`THEORY_TRAINING_VIEW`) returns
  `{ stageId, summary: { …theory, completedByTenantUserId, nextSession }, capabilities: { canSchedule, canReopen }, history: { items, total, page, pageSize } }`.
  - History items are participants with `session` (times, actual times, location, trainer) and
    `events` (ENROLLED, WALKED_IN, CANCELLED, ATTENDED, ABSENT, OUTCOME_RECORDED,
    ATTENDANCE_CORRECTED, OUTCOME_CORRECTED, each with outcome, feedback (on outcome events),
    notes/reason and actor), newest first. Corrections never lose earlier feedback.
- **Schedule dialog:**
  - the dropdown comes from `GET …/theory-training/available-sessions`: upcoming sessions of the
    application's branch, with trainer (or unassigned), language, counts and `isFull`;
  - full sessions stay selectable, with the warning flow above;
  - submit `POST …/theory-training/schedule { requestId, sessionId, acknowledgeCapacityExceeded? }`;
  - if nothing suits, offer "Create session" (§3.2), then refetch and preselect it;
  - drafts and on-hold applications are allowed.
- **Reopen:** `POST …/theory-training/reopen { reason }` (`THEORY_TRAINING_CORRECT`). Errors:
  `THEORY_TRAINING_NOT_COMPLETED`, `THEORY_TRAINING_NOT_APPLICABLE`, `APPLICATION_NOT_OPEN`.

---

## 5. My Written Test Sessions (trainer)

- **List:** `GET /tenant/theory-training/my-sessions?scope=today|upcoming|ongoing|history|all&page&pageSize`
  returns only sessions assigned to the signed-in user (same item shape as §3.1). A reassigned
  session disappears from the old trainer's list at once.
- **Detail:** `GET /sessions/:id` (§3.4).
  - **Start:** `POST /sessions/:id/start`.
    - Assigned trainer only (`403 ASSIGNED_TRAINER_ONLY`, `409 TRAINER_REQUIRED`,
      `TRAINER_NOT_ELIGIBLE`, `TRAINER_ALREADY_IN_SESSION`).
    - Allowed at any time; the server records the actual time, and a repeat call keeps it.
  - **QR check-in:** `POST /sessions/:id/scan { code }` sends the QR text as read (limited to 120
    a minute per user).
    - **Response:** `{ result, participant | null, application: { id, applicationNumber, status,
      nameWithInitials }, photo: { url, expiresAt } | null, canWalkIn, walkInBlocker }`.
    - `result: ATTENDED` → show the name and photo with a green tick.
    - `ALREADY_ATTENDED` → nothing changes (safe to scan twice).
    - `MARKED_ABSENT` → explain that it needs a correction.
    - `NOT_ENROLLED` → offer "Add as walk-in" when `canWalkIn`; otherwise show `walkInBlocker`
      (e.g. `TENANT_PERMISSION_DENIED`: ask the front desk; `BOOKING_CANCELLED`: the booking was
      cancelled at that moment, e.g. the application was closed).
    - `404 APPLICATION_NOT_FOUND`: unknown, or another branch's or school's card. Show a generic
      message.
    - `400 SCAN_CODE_INVALID`: not a Student Training ID.
  - **Manual:** `POST /participants/:pid/attendance { status: 'ATTENDED'|'ABSENT', absenceNotes? }`,
    or for several `POST /sessions/:id/attendance/bulk { participantIds, status }`
    (all-or-nothing).
  - **Walk-in** (`THEORY_TRAINING_MANAGE`): `POST /sessions/:id/walk-in { requestId, applicationId | code, markAttended?, acknowledgeCapacityExceeded? }`.
    It uses the same rules and errors as booking.
  - **Complete:** `POST /sessions/:id/complete { markRemainingAbsent? }`.
    - Assigned trainer only.
    - Bookings without attendance → `409 PENDING_ATTENDANCE { count, participantIds }`. Show
      "Review" or "Mark the remaining N absent", which resends with `markRemainingAbsent: true`.
    - Missing feedback does not block completion.
- **A running session** occupies its people until it actually ends (even past its scheduled end).
- **Outcomes** (during or after the class): `POST /participants/:pid/outcome { outcome: 'SUFFICIENT'|'MORE_TRAINING_REQUIRED', feedback }`.
  - Feedback is required for both outcomes.
  - Attended only (`409 PARTICIPANT_NOT_ATTENDED`); recorded once (`409
    OUTCOME_ALREADY_RECORDED`, use a correction).
  - The application must be open (`409 APPLICATION_NOT_OPEN`).
- **Corrections** (`THEORY_TRAINING_CORRECT`):
  - `POST /participants/:pid/correct-attendance { status, reason }` (ATTENDED ⇄ ABSENT; going
    absent clears the outcome);
  - `POST /participants/:pid/correct-outcome { outcome, feedback, reason }`.
  - Session times, trainer and who started or completed a session can't be changed.

---

## 6. Follow-ups

`GET /tenant/theory-training/follow-ups` (X-Branch-Id, `THEORY_TRAINING_VIEW`):
```ts
{ counts: { FURTHER_TRAINING, NEEDS_RESCHEDULING, PENDING_FEEDBACK, OVERDUE_SESSIONS, UNASSIGNED_UPCOMING },
  furtherTraining:   [{ id, applicationNumber, status, nameWithInitials }],  // no upcoming booking
  needsRescheduling: [{ id, applicationNumber, status, nameWithInitials }],  // absent, no upcoming booking
  pendingFeedback:   [{ participantId, attendedAt, session: { id, title, status, scheduledStartAt, trainer }, application }],
  overdueSessions:   Session[],   // SCHEDULED past their end, or IN_PROGRESS past their end
  unassignedUpcoming: Session[] }
```
- Booking an applicant removes them from FURTHER_TRAINING / NEEDS_RESCHEDULING but doesn't
  complete the stage.
- Show these as tabs or filters on the Written Test Training page, not as a new menu item.

---

## 7. After a change, refetch

Session detail and lists, my-sessions, the application's theory tab, `GET …/stages`, the
available-sessions dropdown and follow-ups. Handle `409` conflicts by refreshing and explaining:
the backend is authoritative for capacity, overlaps, the trainer-only rules and stage completion.

## Chunk 14 update: overlaps with practical training

- Create, edit, assign trainer, book, bulk book, reschedule and walk-in accept `acknowledgement`:
  an overlap with **practical** training returns `409 TRAINING_ACKNOWLEDGEMENT_REQUIRED`
  (`plans/tenant-practical-training.md` §2). Overlaps between theory sessions are still refused.
- A theory session can't start while its trainer has someone driving
  (`INSTRUCTOR_DRIVING_IN_PROGRESS`).
