# Frontend plan — Tenant: Practical Training (Chunk 14)

Schools plan practical sessions (class, time, vehicle, instructor), book applicants into them,
record who came and **who actually drove, for how long**, and the instructor's assessment per class.

- **Completion is only the instructor's SUFFICIENT assessment.** Attendance, turns and driving time
  never complete anything.
- **Information only:** unfinished training never blocks the official practical test, and a
  completed class says nothing about official eligibility.

Read with `plans/tenant-theory-training.md`, `…-learner-permits.md`, `…-vehicle-management.md` and
`…-licence-application-review-activation.md` (Stages tab).

---

## 1. Concepts

- **Session:** one class, one branch, one vehicle, one instructor, many applicants.
  - `status`: `SCHEDULED → IN_PROGRESS → COMPLETED`, or `SCHEDULED → CANCELLED`.
  - Show `label` (derived): `AWAITING_VEHICLE`, `AWAITING_INSTRUCTOR`, `AWAITING_ACCEPTANCE`,
    `INSTRUCTOR_DECLINED`, `INSTRUCTOR_WITHDREW`, `OPEN_FOR_ENROLMENT`, `NEEDS_REVIEW` (the
    vehicle or instructor stopped being usable: see `bookingBlocker`), `OVERDUE`, `IN_PROGRESS`,
    `COMPLETED`, `CANCELLED`.
  - `revision` changes with the class, time, vehicle or place. **The instructor then has to accept
    again**; bookings stay.
- **Instructor offer:** `PENDING_ACCEPTANCE → ACCEPTED` (→ `WITHDRAWN`) or `DECLINED`. Only the
  assigned instructor answers, starts, completes, runs turns and assesses. No role gets around this.
- **Booking (participant):** one application class in one session. Attendance: `PENDING`,
  `ATTENDED`, `ABSENT`, `CANCELLED`.
- **Driving turn:** one applicant driving, with a start and an end. An applicant, an instructor and a
  vehicle can each be in **one open turn at a time**, across all sessions and branches.
- **Cycle:** starts at 1, +1 each time a completed class is reopened. Progress is per cycle;
  `lifetimeTotals` covers everything.

### Permissions

| Action | Permission | Roles |
|---|---|---|
| Lists, application overview, history, follow-ups | `PRACTICAL_TRAINING_VIEW` | office roles |
| Plan, edit, cancel, vehicle, instructor, book | `PRACTICAL_TRAINING_MANAGE` | office roles |
| Attendance and QR for someone else's session | `PRACTICAL_TRAINING_RECORD` | office roles |
| My sessions, accept/decline, run the session | `PRACTICAL_TRAINING_TRAIN` | everyone: **the session's own instructor** |
| Corrections, reopen a class | `PRACTICAL_TRAINING_CORRECT` | office roles that correct |

Use the permissions from `/tenant/auth/me` for menus, and the `capabilities` of each session/class
for buttons. An instructor sees only sessions currently assigned to them (others → 404).

---

## 2. Warnings that need an acknowledgement

Some commands return `409 TRAINING_ACKNOWLEDGEMENT_REQUIRED` with:

```ts
details: {
  acknowledgementRequired: true,
  warnings: { code, message, ...details }[],
  fingerprint: string,
}
```

Show the warnings and a "Continue anyway" button, then **send the same request again** (same
`requestId`) with:

```ts
acknowledgement: { warnings: string[] /* every code shown */, fingerprint }
```

`409 TRAINING_WARNINGS_CHANGED` has the same shape: the facts changed, so show the new list.

| code | when |
|---|---|
| `INSTRUCTOR_SCHEDULE_OVERLAP` | the instructor has other practical/theory training then |
| `APPLICANT_SCHEDULE_OVERLAP` | the applicant has other training then |
| `SESSION_CAPACITY_EXCEEDED` | booking over the soft limit |
| `CAPACITY_BELOW_ENROLMENT` | lowering capacity below the bookings |
| `CAPACITY_INCREASED_AFTER_ACCEPTANCE` | raising it after the instructor accepted |
| `UNUSUAL_START_TIME` | starting over an hour early, or after the planned end (a start can't be undone) |
| `DRIVING_READINESS_REVIEW` | permit, medical or vehicle conditions are open on the session date |

**A vehicle double-booking is never acknowledgeable** (`VEHICLE_RESERVED_FOR_TRAINING`).

---

## 3. Sessions — `/tenant/practical-training`

`X-Branch-Id` is needed on: list, create, eligible vehicles/instructors, follow-ups.

| Method | Path | Body / query |
|---|---|---|
| GET | `/sessions` | `from,to,status,vehicleClassCode,vehicleId,instructorProfileId,assignment` (a status or `UNASSIGNED`)`,overdue,bookable,page,pageSize` |
| POST | `/sessions` | `{ vehicleClassCode, scheduledStartAt, scheduledEndAt, vehicleId?, instructorProfileId?, instructorNote?, capacity?, location?, notes?, acknowledgement? }` |
| GET | `/sessions/:id` | full detail |
| PATCH | `/sessions/:id` | any of the above except vehicle/instructor, plus `expectedRevision?` |
| PUT | `/sessions/:id/vehicle` | `{ vehicleId \| null, reason?, expectedRevision?, acknowledgement? }` |
| PUT | `/sessions/:id/instructor` | `{ instructorProfileId \| null, reason?, note?, expectedRevision?, acknowledgement? }` |
| POST | `/sessions/:id/cancel` | `{ reason }` (bookings are cancelled with it) |
| GET | `/eligible-vehicles`, `/eligible-instructors` | `vehicleClassCode,startAt,endAt,sessionId?` |

- `reason` is required when replacing or removing a vehicle or instructor. Sending the same
  instructor again after a decline offers the session again.
- Pickers return every candidate with `eligible` and `blocker`; instructors also have `warnings`.
  Disable the ineligible ones and show why.
- The class can't change once anyone has been booked.
- **Detail:** adds `participants`, `assignments` (every offer and answer), `odometer`
  (`startKm, endKm, distanceKm, corrected`; `distanceKm: null` = unknown, also when the vehicle's
  odometer was corrected during the session) and `capabilities`.

### Instructor (My sessions)

| Method | Path | Body / query |
|---|---|---|
| GET | `/my-sessions` | `scope=today\|awaiting\|upcoming\|ongoing\|history\|all` |
| POST | `/sessions/:id/accept` | `{ revision, acknowledgement? }` |
| POST | `/sessions/:id/decline`, `/withdraw-acceptance` | `{ revision, reason }` |

- An instructor gets driving readiness only **after accepting**, and no participants once they
  declined or withdrew. They never see other instructors' answers.
- `scope=history` is newest first.

Send the `revision` on screen. If the session changed meanwhile → 409: refetch and review.

### Bookings (office, or the accepted instructor)

| Method | Path | Body |
|---|---|---|
| GET | `/sessions/:id/eligible-applications` | `search,page,pageSize` |
| POST | `/sessions/:id/participants` | `{ requestId, applicationId, acknowledgement? }` |
| POST | `/sessions/:id/participants/bulk` | `{ applicationIds[1..50], acknowledgement? }`: all or nothing (`BULK_ENROLMENT_FAILED`, `details.errors[]`) |
| POST | `/sessions/:id/participants/:pid/cancel` | `{ reason }` |
| POST | `/sessions/:id/participants/:pid/reschedule` | `{ targetSessionId, reason, acknowledgement? }`: returns the **target** session |

---

## 4. Running a session (instructor)

Every command returns the session detail, except scan.

| Method | Path | Body |
|---|---|---|
| POST | `/sessions/:id/start` | `{ odometerKm }` **or** `{ odometerException }`, `acknowledgement?` |
| GET | `/sessions/:id/readiness` | live driving conditions per participant |
| POST | `/sessions/:id/scan` | `{ code, checkIn? }` |
| POST | `/sessions/:id/walk-in` | `{ requestId, applicationId \| code, markAttended?, acknowledgement? }` |
| POST | `/sessions/:id/attendance/bulk` | `{ participantIds, status: ATTENDED\|ABSENT, absenceNotes? }` |
| POST | `/sessions/:id/participants/:pid/no-driving` | `{ reason }` |
| POST | `/sessions/:id/participants/:pid/turns` | `{ requestId, markAttended?, existingLicenceNote?, notes? }` |
| POST | `/sessions/:id/participants/:pid/turns/:tid/end` | `{ notes? }` |
| POST | `/sessions/:id/participants/:pid/outcome` | `{ outcome: SUFFICIENT\|MORE_TRAINING_REQUIRED, feedback }` |
| POST | `/sessions/:id/complete` | odometer as for start, `{ markRemainingAbsent?, noDrivingReasons?: [{ participantId, reason }], notes? }` |

- **Timer:** run it from `activeTurn.startedAt`; the server decides both times and
  `durationSeconds`. Starting and ending can be retried safely (keep the same `requestId`).
- **Scan** only identifies unless `checkIn: true`. Results: `ENROLLED`, `CHECKED_IN`,
  `ALREADY_CHECKED_IN`, `MARKED_ABSENT`, `NOT_ENROLLED` (then `canWalkIn` / `walkInBlocker`).
- **Conditions block driving**, not booking: `DRIVING_NOT_AUTHORIZED` (`details.conditions`).
  Nobody can override it.
- **No learner permit needed:** `EXISTING_LICENCE_CONFIRMATION_REQUIRED` → ask the instructor how
  they checked the applicant's licence and send it as `existingLicenceNote`.
- `drivingReadiness.officialRestrictions` and `medicalRestrictions` (e.g. lenses) must be visible
  to the instructor before a turn.
- **Assessment:** after at least one finished turn, during or after the session. `feedbackDue`
  marks who still needs one; driving again after an assessment asks for a new one.
- **Completing** is refused with `DRIVING_TURN_IN_PROGRESS`, `PENDING_ATTENDANCE` or
  `NO_DRIVING_REASON_REQUIRED` (`details.participantIds`). Missing feedback doesn't block it.
- If the assigned instructor can't continue a running session, V1 has no takeover.

### Corrections (`PRACTICAL_TRAINING_CORRECT`)

- `POST …/participants/:pid/correct-attendance { status, reason }` (not for someone who drove)
- `POST …/participants/:pid/correct-outcome { outcome, feedback, reason }`
- `POST …/turns/:tid/correct { startedAt, endedAt, reason }` (inside the session's actual times;
  `TURN_TIMES_INVALID`, `TURN_TIMES_OVERLAP`); a turn can't move across the recorded assessment

Records of closed applications are frozen.

---

## 5. Application → Stages → Practical training

- `GET /tenant/licence-applications/:id/stages`: each `PRACTICAL_TRAINING` item has a `practical`
  summary: the class's own progress plus `overall { status, completed, total }`.
- `GET /tenant/licence-applications/:id/practical-training`: `overall`, `totals`, and per class:
  `progressStatus`, `summaryCode`, `currentCycle`, `latestOutcome`, `latestFeedback`, `upcoming`,
  totals, `reopenings`, `drivingReadiness`, `capabilities { canSchedule, canReopen }`.
- `GET …/practical-training/history` and
  `GET …/vehicle-classes/:classId/practical-training/history` (paged, with turns and events).
- `GET …/vehicle-classes/:classId/practical-training/available-sessions` (`{ items, hasMore }`; the
  soonest 100 are considered) → pick one →
  `POST …/schedule { requestId, sessionId, acknowledgement? }`.
- `POST …/vehicle-classes/:classId/practical-training/reopen { reason }`: only for a completed
  class. Booking a completed class is refused until it is reopened. Bookings not attended yet move
  to the new cycle.

`:classId` is the **application** vehicle class id. `summaryCode`: `NOT_SCHEDULED`, `REOPENED`,
`SCHEDULED`, `IN_SESSION`, `AWAITING_FEEDBACK`, `FURTHER_TRAINING_REQUIRED`, `NEEDS_RESCHEDULING`,
`COMPLETED`.

**Withdrawing a class or closing the application** cancels its outstanding bookings; it is refused
with `APPLICANT_DRIVING_IN_PROGRESS` while the applicant is driving. A class added back starts a new
cycle if it was trained before.

---

## 6. Follow-ups — `GET /tenant/practical-training/follow-ups`

`counts` plus `furtherTraining`, `needsRescheduling`, `pendingFeedback` (one row per application
class), `overdueSessions` (planned and past, or running past the end) and `unreadySessions`
(no vehicle, no acceptance, or a resource that stopped being usable).

Each application queue returns at most 200 rows; `counts` is always the full number.

---

## 7. Changes to existing screens

- **Theory training:** create, edit, assign trainer, book, bulk book, reschedule and walk-in accept
  `acknowledgement` too (an overlap with practical training warns, §2). Starting a theory session
  while driving with someone → `INSTRUCTOR_DRIVING_IN_PROGRESS`; starting a turn while teaching
  theory → `INSTRUCTOR_TEACHING_THEORY`.
- **Vehicles:** loans, rentals, transfer and retire → `VEHICLE_RESERVED_FOR_TRAINING` when they
  clash with a planned session; returns, handovers and status changes → `VEHICLE_IN_TRAINING` during
  a running one. Setting MAINTENANCE beforehand is allowed; the session then shows `NEEDS_REVIEW`.
- **Odometer history:** new sources `TRAINING_SESSION_START` and `TRAINING_SESSION_END`.

---

## 8. Other errors

| HTTP | code | meaning |
|---|---|---|
| 403 | `ASSIGNED_INSTRUCTOR_ONLY` | only the session's instructor |
| 409 | `SESSION_NOT_SCHEDULED`, `SESSION_NOT_IN_PROGRESS` | wrong session status |
| 400 | `ODOMETER_REQUIRED` | exactly one of the reading and the reason |
| 409 | `OUTCOME_ALREADY_RECORDED` | correct it instead |
| 409 | `OUTCOME_PENDING` | they drove again: the instructor assesses first |
| 409 | `BOOKING_OF_EARLIER_CYCLE` | booked before the class was reopened |
| 409 | `APPLICATION_NOT_OPEN` | the application is closed |
| 409 | `OPERATION_TIMED_OUT`, `CONCURRENT_UPDATE` | nothing was saved: offer to try again |
| 404 | — | not in your branch/school, or not your session |

## 9. After a change, refetch

The session detail (returned by the command), session lists, my sessions, follow-ups, the
application's stages and practical overview, and the vehicle after a start or completion.

## Chunk 15 update: practical test pass

- A practical test pass (`plans/tenant-practical-tests.md`) completes the class. The student's
  **upcoming** SCHEDULED bookings for that class are then cancelled (reason "The class passed its
  practical test"). The sessions themselves stay for the other students.
- Bookings are not restored if the pass is later corrected. A completed class can't be booked.
