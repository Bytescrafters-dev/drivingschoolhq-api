# Frontend plan: Tenant Practical Tests (official DMT trial, Chunk 15)

The school records each applicant's **official DMT practical test (trial)** separately for each
vehicle class:
- the dated appointment;
- arrival on the trial day;
- the PASSED/FAILED result the DMT gives;
- reattempts;
- the trial vehicle;
- optionally, a re-examination fee.

The system never books with the DMT and never grades the trial. A pass completes the **class**,
not the application. Licence issuance (Chunk 16) completes the application.

Read with `plans/tenant-licence-application-core.md`, `…-review-activation.md` (Stages tab),
`…-finances.md`, `plans/tenant-learner-permits.md`, `plans/tenant-practical-training.md` and
`plans/tenant-student-training-id.md` (QR codes).

---

## 1. Concepts

- **Dated attempts per class.** There are no sessions, groups or instructor assignment. Several
  applicants (and several DMT examiners) can share a date and place.
- **Only the date is required.** Reporting time (`HH:mm`), location (free text), DMT examiner
  name, exam reference and notes are optional. They can be added or changed later (single or
  bulk) until the result is recorded. The examiner name can also be given with the result.
- **The appointment number** (1, 2, 3… per class) is the school's history number, **not** an
  official DMT attempt count.
- **Statuses:**

| status | result | meaning |
|---|---|---|
| `SCHEDULED` | — | appointment recorded (attendance `PENDING` or `PRESENT`) |
| `AWAITING_RESULT` | — | examined, result not known yet |
| `COMPLETED` | `PASSED` / `FAILED` | official result |
| `ABSENT` | — | didn't attend (not a failure) |
| `NOT_CONDUCTED` | — | attended but the DMT didn't examine (with a reason) |
| `CANCELLED` | — | cancelled, replaced by a reschedule, or auto-cancelled |

- **One open appointment per class** (SCHEDULED or AWAITING_RESULT). A passed class can't be
  scheduled again.
- **Only ACTIVE applications can be scheduled.** On-hold applications can still record what
  happened to an existing appointment. A pass recorded while on hold is flagged for review.
- **Every attempt is scheduled in the system first.** There is no "past exam" entry. A result
  may be entered late for a scheduled attempt (the actual test date must be on or after the
  appointment and not in the future).
- **Effective pass:** the latest PASSED result with **no review flag**. It sets the
  application class to `COMPLETED` and the class's PRACTICAL_TEST stage to COMPLETED, and it
  **cancels the student's upcoming practical training bookings** for that class. The shared
  session stays. Bookings are not restored if the pass is later corrected.
- **Correcting a pass away, or raising a review,** returns the class to `ACTIVE`.
- **A completed class can't be withdrawn.** A class withdrawn and added back needs a **new** pass.
- **Withdrawing a class** auto-cancels its SCHEDULED attempts. **Cancelling or abandoning the
  application** auto-cancels all of its SCHEDULED attempts. AWAITING_RESULT attempts stay so the
  result can still be recorded.
- **Overdue** (a past date still SCHEDULED) is never turned into an absence automatically. It
  shows in follow-ups.

### Trial vehicle

| `source` | fields | notes |
|---|---|---|
| `SCHOOL_MANAGED` | `vehicleId` | must be the class's vehicle, usable, and at or lent to the branch that day |
| `EXTERNAL` | `registrationNumber` | another vehicle (normalised to upper case) |
| `CUSTOMER_OWNED` | `registrationNumber` | the applicant's own vehicle (ownership not checked) |
| `NOT_RECORDED` | — | explicitly unknown |

- **Medical restrictions** appear on the candidate card (`vehicleRestrictions`):
  `APPLICANT_OWNED_VEHICLE_REQUIRED`, `ADAPTED_VEHICLE_REQUIRED`, `AUTOMATIC_TRANSMISSION_ONLY`.
- **Only `APPLICANT_OWNED_VEHICLE_REQUIRED` is acted on:** a PASS with any source other than
  `CUSTOMER_OWNED` is saved with review `VEHICLE_REQUIREMENT_UNMET` and **does not count** until
  a manager resolves it. The other restrictions are shown only.
- A vehicle can be preselected when scheduling (`PUT …/vehicle`; no reservation).
- At the result step, either send `vehicle` or `keepSelectedVehicle: true`.

### Review flag

- One reason per attempt: `VEHICLE_REQUIREMENT_UNMET`, `READINESS_NOT_MET` (a blocker on the
  actual test date, e.g. an expired permit), `APPLICATION_NOT_ACTIVE` (a pass while on hold) or
  `OTHER`.
- Raised automatically on a pass, or by a manager (`POST …/review`).
- Cleared only by `POST …/resolve-review` with notes (audited).
- Responses carry `reviewRequired: true` when the command left a review in place.

### Permissions

| Action | Permission | Roles |
|---|---|---|
| Application tab, workspace, follow-ups, lookup, attempt detail, trial-day card | `PRACTICAL_TEST_VIEW` | all roles except instructor-only views below |
| Readiness, schedule, reschedule, cancel, details (single/bulk) | `PRACTICAL_TEST_SCHEDULE` | owner, admin, branch manager, front desk |
| Check-in, absent, conducted, not conducted, vehicle, result | `PRACTICAL_TEST_RECORD` | owner, admin, branch manager, front desk, instructor |
| Correct, raise review, resolve review | `PRACTICAL_TEST_CORRECT` | owner, admin, branch manager |
| Re-examination fee | `APPLICATION_PRICE_REVISE` (+ `APPLICATION_FINANCE_VIEW`) | finance roles |

- Instructors have VIEW + RECORD (anyone recording a result is stored as the recorder; there is no
  examiner assignment or qualification check). Accountants have VIEW.
- Fee details (`reExaminationFee`) appear only with `APPLICATION_FINANCE_VIEW`.
- Each attempt carries `actions.can…` hints; the server always re-checks.
- Other branches' or tenants' attempts and applications return **404**.

---

## 2. Screens

### 2.1 Application → Stages tab (PRACTICAL_TEST item per class)

The stage item gains `practicalTest`:

```jsonc
{ "class": ClassRow | null, "overall": Summary }
```

Show the class's `summaryCode` badge and a "Open practical tests" link to the tab below.

### 2.2 Application → Practical tests tab

`GET /tenant/licence-applications/:id/practical-tests?page=&pageSize=` (VIEW)

```jsonc
{
  "summary": {
    "status": "NOT_REQUIRED|PENDING|IN_PROGRESS|COMPLETED",
    "requiredClasses": 3, "passedClasses": 2,
    "reviewBlockedClasses": 0, "unresolvedClasses": 0,
    "prerequisiteMet": false          // the Chunk 16 licence prerequisite
  },
  "classes": [ClassRow],
  "applicationStatus": "ACTIVE",
  "history": { "items": [Attempt], "page": 1, "pageSize": 20, "total": 4 },
  "capabilities": { "canSchedule": true, "canRecord": true, "canCorrect": false }
}
```

`ClassRow`:

```jsonc
{
  "applicationVehicleClassId": "uuid", "vehicleClassCode": "B",
  "classStatus": "ACTIVE|COMPLETED|WITHDRAWN",
  "applicability": "REQUIRED|OPTIONAL|EXEMPT|CONDITIONAL",
  "summaryCode": "NOT_SCHEDULED|SCHEDULED|OVERDUE|AWAITING_RESULT|FOLLOW_UP|REVIEW_REQUIRED|PASSED|NOT_REQUIRED|PENDING_CONFIRMATION|WITHDRAWN",
  "progressStatus": "PENDING|IN_PROGRESS|COMPLETED",
  "currentAppointment": AttemptBrief | null,
  "lastOutcome": AttemptBrief | null,
  "effectivePass": { "attemptId": "uuid", "actualTestDate": "2027-03-10" } | null,
  "passUnderReview": AttemptBrief | null,
  "counts": { "appointments": 2, "examined": 2, "passed": 1, "failed": 1, "absent": 0, "notConducted": 0, "cancelled": 0 }
}
```

`FOLLOW_UP` = the last outcome was a failure, an absence or not conducted, with nothing open:
offer "Schedule reattempt".

`Attempt` (list rows; the detail endpoint adds more):

```jsonc
{
  "id": "uuid", "applicationId": "uuid", "applicationVehicleClassId": "uuid",
  "vehicleClassCode": "B", "appointmentNumber": 2, "version": 3,
  "status": "SCHEDULED", "attendance": "PENDING|PRESENT|ABSENT",
  "scheduledDate": "2027-03-10", "reportingTime": "07:30", "location": "Werahera",
  "examinerName": "Mr. Silva", "examReference": null, "notes": null,
  "actualTestDate": null, "result": null, "notConductedReason": null, "absenceNotes": null,
  "vehicle": { "source": "EXTERNAL", "vehicleId": null, "registrationNumber": "CAB 1234", "notes": null, "confirmed": false } | null,
  "review": { "reason": "VEHICLE_REQUIREMENT_UNMET", "notes": null, "raisedAt": "…" } | null,
  "resultRecordedAt": null, "rescheduledFromAttemptId": null,
  "actions": { "canReschedule": true, "canCancel": true, "canUpdateDetails": true, "canSelectVehicle": true,
               "canCheckIn": true, "canMarkAbsent": true, "canMarkConducted": true, "canMarkNotConducted": true,
               "canRecordResult": true, "canCorrect": false, "canRaiseReview": false, "canResolveReview": false, "canAddFee": false },
  // detail / history rows also have:
  "resultReference": null, "resultNotes": null,
  "scheduledBy": Person, "scheduledAt": "…",
  "checkedIn": { "at", "by" } | null, "outcomeRecorded": { "at", "by" } | null,
  "resultRecorded": { "at", "by" } | null,   // the staff member who entered it, never the examiner
  "lastCorrected": { "at", "by" } | null,
  "cancellation": { "at", "by", "reason" } | null,
  "history": [Event],                         // SCHEDULED, RESCHEDULED, DETAILS_UPDATED, CHECKED_IN, RESULT_RECORDED, RESULT_CORRECTED, REVIEW_RAISED, …
  "reExaminationFee": FeeRevision | null      // finance viewers only
}
```

#### Schedule dialog

1. Pick classes and a date per class (default: the same date for all). The optional details can
   be entered here too.
2. `GET …/practical-tests/readiness?date=YYYY-MM-DD` (SCHEDULE) returns per-class `status`,
   `blockers[]`, `warnings[]`, permit window, `vehicleRestrictions`, practical training and
   written test summaries. Re-run it whenever the date changes. There is never an "eligible"
   flag.
   - **Blockers** (can't schedule): `NOT_APPLICABLE`, `REQUIREMENT_UNRESOLVED` (confirm the
     conditional stage first), `ALREADY_PASSED`, `REVIEW_REQUIRED`, `UNRESOLVED_ATTEMPT_EXISTS`,
     plus learner permit blockers (missing, expired or not yet valid on the date, waiting period,
     minimum age…).
   - **Warnings** (need acknowledgement): `PRACTICAL_TRAINING_INCOMPLETE`,
     `WRITTEN_TEST_NOT_PASSED`, permit review conditions.
3. `POST …/practical-tests/schedule` (SCHEDULE):

```jsonc
{
  "requestId": "uuid",                    // keep it for retries
  "classes": [{ "applicationVehicleClassId": "uuid", "scheduledDate": "2027-03-10",
                "reportingTime": "07:30", "location": "…", "examinerName": "…", "examReference": "…", "notes": "…",
                "vehicle": { "source": "SCHOOL_MANAGED", "vehicleId": "uuid" } }],   // 1–10, all or nothing
  "acknowledgement": { "warnings": ["PRACTICAL_TRAINING_INCOMPLETE"], "fingerprint": "…" }
}
```

- The first call without `acknowledgement` returns **409 `PRACTICAL_TEST_ACKNOWLEDGEMENT_REQUIRED`**
  with `details: { warnings, fingerprint }`. Show the warnings and resend with them.
- `PRACTICAL_TEST_WARNINGS_CHANGED` means the facts changed: show the new list.
- Blockers return 409 with the single blocker's code (e.g. `PRACTICAL_TEST_ALREADY_PASSED`), or
  `PRACTICAL_TEST_SCHEDULING_BLOCKED` with `details.classes` when there are several.
- The same `requestId` again returns the same attempts (safe retry).

#### Per-attempt actions

| Action | Endpoint | Body |
|---|---|---|
| Reschedule | `POST /tenant/practical-tests/:attemptId/reschedule` | `{ requestId, reason, scheduledDate, …details?, vehicle?: Vehicle\|null, acknowledgement? }`. Cancels this attempt and creates a linked new one (201) |
| Cancel | `POST …/:attemptId/cancel` | `{ reason }` |
| Edit details | `POST …/:attemptId/details` | `{ reportingTime?, location?, examinerName?, examReference?, notes?, expectedVersion? }` (`null` clears, omitted keeps) |
| Vehicle | `PUT …/:attemptId/vehicle` | `{ vehicle, expectedVersion? }` |
| Re-examination fee | `POST …/:attemptId/re-examination-fee` | `{ amount, expectedFinancialSequence, notes? }`. FAILED attempts only, once per attempt |
| Correct | `POST …/:attemptId/correct` | `{ expectedVersion, reason, status: COMPLETED\|ABSENT\|NOT_CONDUCTED, result?, actualTestDate?, notConductedReason?, absenceNotes?, vehicle?, examinerName?, resultReference?, resultNotes? }` |
| Raise review | `POST …/:attemptId/review` | `{ reason, notes }` |
| Resolve review | `POST …/:attemptId/resolve-review` | `{ notes }` |

- Corrections keep the original recorder and add `lastCorrected` plus a history event.
- A correction that **turns an attempt into a pass** (from awaiting result, absent, not conducted
  or failed) is reviewed exactly like a recorded pass, so it can come back with
  `reviewRequired: true`. Correcting an existing pass keeps its review state; only a changed
  vehicle is re-checked.
- A result recorded for a **withdrawn class's** leftover appointment is always saved under review
  (`OTHER`) and never completes anything.
- When a fee exists, the response has `financialReviewRequired: true`: show a hint to check the
  agreed price. Nothing is reversed automatically.
- **Every command response:**
  `{ attemptIds, reviewRequired, financialReviewRequired, practicalTests: <the tab body above> }`.
  Refresh the tab from it.

### 2.3 Practical Tests workspace (sidebar: "Practical tests")

Scoped to the **working branch** (`X-Branch-Id`).

`GET /tenant/practical-tests?date=&from=&to=&status=&vehicleClassCode=&location=&search=&page=&pageSize=`

- The default is **today in Sri Lanka**. A range is `from`/`to` (at most 31 days).
- The default `status` excludes CANCELLED. `ALL` includes them. (`metrics.cancelled` is therefore 0 unless `status=ALL`.)
- `search` matches the application number or the applicant's name/NIC.

```jsonc
{
  "from": "2027-03-10", "to": "2027-03-10",
  "items": [{ "application": { "id", "applicationNumber", "status", "nameWithInitials", "hasPhoto" }, "scheduledDate": "2027-03-10",
              "attempts": [AttemptBrief & { "resultRecordedBy": Person|null }] }],   // grouped by applicant
  "total": 14,
  "metrics": { "applicants": 9, "appointments": 14, "scheduled": 10, "awaitingResult": 1, "passed": 2, "failed": 1,
               "absent": 0, "notConducted": 0, "cancelled": 0, "reviewRequired": 0 },
  "truncated": false
}
```

- **Toolbar:** a date picker (default today), filters, a "Scan / enter number" button, and a bulk
  **"Update details"** for the selected rows:
  `POST /tenant/practical-tests/details { attemptIds (1–100), reportingTime?, location?, examinerName?, examReference?, notes? }`
  (SCHEDULE; working branch; SCHEDULED/AWAITING_RESULT only).
- **Row actions** follow `actions.can…`. **Check in** all of an applicant's classes at once with
  `POST /tenant/practical-tests/check-in { attemptIds }` (one application per call:
  `PRACTICAL_TEST_CHECK_IN_MIXED` otherwise). It works only on or after the appointment date
  (`PRACTICAL_TEST_NOT_YET_DUE`).

**Follow-ups tab:** `GET /tenant/practical-tests/follow-ups?mode=OVERDUE|AWAITING_RESULT|NOT_SCHEDULED&page=&pageSize=`

- `OVERDUE` / `AWAITING_RESULT` return `attempts[]` (each with `application`).
- `NOT_SCHEDULED` returns `classes[]`: active classes with a current learner permit entitlement,
  no open appointment and no pass (`lastOutcome` shown when there was a previous attempt).

### 2.4 Scan / lookup and the candidate card

`POST /tenant/practical-tests/lookup { code? | applicationNumber?, date? }` (VIEW, working branch; exactly one of `code`/`applicationNumber`)

- Read-only; the code is never logged.
- Not found, or another branch's application, returns a generic **404**.
- Found returns the candidate card:

```jsonc
{
  "application": { "id", "applicationNumber", "status", "nameWithInitials", "hasPhoto", "applicationType": { "code", "name" } },
  "photo": { "url": "signed…", "expiresAt": "…" } | null,
  "date": "2027-03-10",
  "scheduledOnDate": true,
  "attempts": [AttemptBrief],                 // this date's appointments
  "otherAppointments": [{ "attemptId", "vehicleClassCode", "scheduledDate", "status" }],
  "classes": [{ "applicationVehicleClassId", "vehicleClassCode", "summaryCode", "vehicleRestrictions": ["APPLICANT_OWNED_VEHICLE_REQUIRED"] }]
}
```

- `scheduledOnDate: false` → show **"No practical test on this date"** and list
  `otherAppointments`.
- Show the vehicle restriction flags prominently (e.g. "Applicant's own vehicle required").
- The same card is opened from a list row with
  `GET /tenant/licence-applications/:id/practical-tests/trial-day?date=`.

### 2.5 Recording on the trial day

Per class on the card:

- **Absent:** `POST …/:attemptId/mark-absent { notes? }`. Refused once checked in
  (`PRACTICAL_TEST_APPLICANT_PRESENT`).
- **Examined, result later:** `POST …/:attemptId/mark-conducted { actualTestDate }` →
  AWAITING_RESULT.
- **Not examined:** `POST …/:attemptId/mark-not-conducted { reason }`.
- **Result:** `POST …/:attemptId/result`:

```jsonc
{
  "result": "PASSED|FAILED",
  "expectedVersion": 3,                         // the version shown
  "actualTestDate": "2027-03-10",               // required unless already marked conducted
  "confirmExaminationConducted": true,          // required from SCHEDULED (checkbox "the DMT examined this class")
  "vehicle": { "source": "CUSTOMER_OWNED", "registrationNumber": "CAB-1234" },  // or "keepSelectedVehicle": true
  "examinerName": "Mr. Silva", "resultReference": "…", "resultNotes": "…",
  "reExaminationFee": { "amount": "2500", "expectedFinancialSequence": 12 }      // FAILED only, optional
}
```

- Recording checks the applicant in automatically.
- The same result again is a no-op (200). A different result returns 409
  `PRACTICAL_TEST_RESULT_ALREADY_RECORDED`: use **Correct**.
- A stale `expectedVersion` returns 409 `PRACTICAL_TEST_STALE_REVISION`: reload and confirm.

---

## 3. Error codes

| Code | When |
|---|---|
| `PRACTICAL_TEST_NOT_FOUND` | unknown or inaccessible attempt (404) |
| `APPLICATION_NOT_ACTIVE` | scheduling a non-ACTIVE application |
| `PRACTICAL_TEST_ACKNOWLEDGEMENT_REQUIRED` / `…_WARNINGS_CHANGED` | warnings to acknowledge |
| `PRACTICAL_TEST_SCHEDULING_BLOCKED` and blocker codes (`PRACTICAL_TEST_ALREADY_PASSED`, `PRACTICAL_TEST_UNRESOLVED_ATTEMPT_EXISTS`, …) | can't schedule |
| `PRACTICAL_TEST_DATE_IN_PAST` | appointment date before today |
| `PRACTICAL_TEST_NOT_YET_DUE` | trial-day actions before the appointment date |
| `PRACTICAL_TEST_DATE_IN_FUTURE` / `…_DATE_BEFORE_APPOINTMENT` | invalid actual test date |
| `INVALID_PRACTICAL_TEST_TRANSITION` | action not allowed in the current status |
| `PRACTICAL_TEST_APPLICANT_PRESENT` | absent after check-in |
| `PRACTICAL_TEST_CHECK_IN_MIXED` | bulk check-in across applications |
| `PRACTICAL_TEST_ATTEMPT_NOT_CONDUCTED` | result from SCHEDULED without `confirmExaminationConducted` |
| `PRACTICAL_TEST_VEHICLE_CONFIRMATION_REQUIRED` | result without `vehicle`/`keepSelectedVehicle` |
| `VEHICLE_NOT_FOUND` / `VEHICLE_CLASS_MISMATCH` / `VEHICLE_NOT_USABLE` / `VEHICLE_NOT_IN_BRANCH` | invalid school vehicle |
| `PRACTICAL_TEST_RESULT_ALREADY_RECORDED` | a different result on a recorded attempt |
| `PRACTICAL_TEST_STALE_REVISION` | outdated `expectedVersion` |
| `PRACTICAL_TEST_REEXAM_FEE_ALREADY_RECORDED` | a second fee for the same attempt |
| `PRACTICAL_TEST_HAS_RECORDS` | determining the stage EXEMPT while a pass or open appointment exists |
| `REQUEST_ID_REUSED` | a `requestId` reused for a different request |
| `CONCURRENT_UPDATE` | retry |

---

## 4. Not in v1

- DMT integration or booking.
- Sessions or examiner rosters.
- Batch reschedule.
- Enforcing transmission or adapted-vehicle restrictions (shown only).
- Restoring training bookings after a corrected pass.
- Completing the application (see `plans/tenant-licence-issuance.md`).

---

## Chunk 16 update: licence issuance

- **Locked results:** once the DMT endorsement is recorded (`plans/tenant-licence-issuance.md`),
  correcting or raising a review on an **issued class's** result is refused with 409
  `LICENCE_ISSUANCE_RECORDED`. A manager corrects or voids the issuance evidence first.
- **Appointments at closure:** SCHEDULED appointments are cancelled automatically when an
  application is cancelled or abandoned. Completion is refused while any appointment is
  `SCHEDULED` or `AWAITING_RESULT`.
