# Frontend plan — Tenant: Written Tests (official DMT exam, Chunk 12)

The school records each applicant's **official DMT written exam**:
- the appointment the DMT gave;
- whether they attended;
- the reported PASSED/FAILED result;
- reattempts;
- optionally, an agreed re-examination fee and more theory training.

The system never books with the DMT, grades the exam or says an applicant is officially eligible.

Read with `plans/tenant-licence-application-core.md`, `…-review-activation.md` (Stages tab),
`…-finances.md` (prices and payments) and `plans/tenant-theory-training.md`.

---

## 1. Concepts

- **Appointments are individual**: no exam sessions or groups. Several applicants can share a
  date and place.
- **The appointment number** (1, 2, 3…) is the school's history number, **not** an official DMT
  attempt count.
- **Statuses:**

| status | result | meaning |
|---|---|---|
| `SCHEDULED` | — | appointment recorded |
| `AWAITING_RESULT` | — | attended, result not known yet |
| `COMPLETED` | `PASSED` / `FAILED` | official result |
| `ABSENT` | — | didn't attend (not a failure) |
| `CANCELLED` | — | cancelled or replaced (reschedule) |

- **One open appointment at a time** (SCHEDULED or AWAITING_RESULT). No new appointment after a
  pass.
- **Applicability comes from the stage:** first light and light→heavy are required; add-light is
  exempt; add-heavy is conditional (confirm it with the existing Stages determination first).
  Exempt never means "passed".
- **Only ACTIVE applications can be scheduled.** Drafts and on-hold applications show up but
  can't be scheduled.
  - **On hold:** staff can still record what happened to an existing appointment (attended,
    result, absent, cancelled).
  - **Closed applications are read-only**, except manager corrections and recording that an
    appointment was cancelled.
- **A pass completes the WRITTEN_TEST stage.** Fails and absences leave the application open for
  another appointment; nothing is closed or rejected automatically.
- **Adding a class after a pass keeps the pass** (the exam is application-level).
- **History is never rewritten:** reschedules cancel and link; typo fixes, corrections and past
  exams keep the old values in each appointment's `history`.

### Permissions

| Action | Permission | Roles |
|---|---|---|
| Read (application tab, workspace, appointment) | `WRITTEN_TEST_VIEW` | all roles |
| Readiness, schedule, reschedule, cancel, fix typo, attendance, results | `WRITTEN_TEST_MANAGE` | owner, admin, branch manager, front desk |
| Correct results, record past exams | `WRITTEN_TEST_CORRECT` | owner, admin, branch manager |
| Re-examination fee | `APPLICATION_PRICE_REVISE` (+ `APPLICATION_FINANCE_VIEW`) | finance roles |
| Reopen theory training with a failure | `THEORY_TRAINING_CORRECT` | front office |

- Fee details appear only for users with `APPLICATION_FINANCE_VIEW`.
- Hide buttons using `capabilities`; the server re-checks every action.

---

## 2. Navigation

```
Examinations
├── Written Tests     (WRITTEN_TEST_VIEW) → §6
└── Practical Tests   (Chunk 15; hidden)
```

On the application, use the **Stages** accordion (`WRITTEN_TEST` item), not a new tab.

---

## 3. Application: summary, history, readiness

- **Collapsed accordion:** in `GET /tenant/licence-applications/:id/stages`, the `WRITTEN_TEST`
  item has:
  ```ts
  writtenTest: {
    applicability, summaryCode: 'NOT_SCHEDULED'|'SCHEDULED'|'ATTENDANCE_OVERDUE'|'AWAITING_RESULT'|'FOLLOW_UP'|'PASSED'|'NOT_REQUIRED'|'PENDING_CONFIRMATION',
    progressStatus, currentAppointment: Brief | null, lastOutcome: Brief | null,
    effectivePass: { attemptId, actualExamDate } | null,
    counts: { appointments, attended, passed, failed, absent, cancelled }, needsReview
  }
  Brief = { id, appointmentNumber, status, result, scheduledDate, scheduledTime, actualExamDate }
  ```
  - `ATTENDANCE_OVERDUE`: the appointment's date has passed with nothing recorded. Nothing is
    ever marked absent automatically.
  - `FOLLOW_UP`: the last outcome was a fail or an absence, and nothing is booked.
- **Expanded:** `GET /tenant/licence-applications/:id/written-tests?page&pageSize` returns
  `{ stageId, applicationStatus, summary: { …above, onHold, closedWithOpenAppointment }, capabilities: { canSchedule, canRecordOutcome, canCorrect, canRecordHistorical, canAddFee }, history }`.
  - `history.items` are appointments (newest first):
    `{ id, appointmentNumber, status, historical, version, appointment: { scheduledDate, scheduledTime, location, language, method, examReference, notes }, actualExamDate, absenceNotes, result, score, maximumScore, resultReference, resultNotes, rescheduledFromAttemptId, scheduledBy, scheduledAt, attendance, resultRecorded, cancellation, acknowledgements, history, reExaminationFee? }`.
  - `reExaminationFee` is present only with finance access:
    `{ id, revisionNumber, previousAmount, agreedAmount, agreedAt, agreedBy }`.
  - A single appointment: `GET /tenant/written-tests/:attemptId`.
- **Readiness:** `GET …/written-tests/readiness?date=YYYY-MM-DD` (`WRITTEN_TEST_MANAGE`):
  ```ts
  { date, blockers: { code, message }[], warnings: { key, code, message, acknowledgementRequired, details }[],
    acknowledgementsRequired: string[], fingerprint }
  ```
  - **Blockers:** `APPLICATION_NOT_ACTIVE_FOR_EXAM`, `WRITTEN_TEST_NOT_APPLICABLE`,
    `WRITTEN_TEST_REQUIREMENT_UNRESOLVED`, `UNRESOLVED_WRITTEN_TEST_EXISTS`,
    `WRITTEN_TEST_ALREADY_PASSED`.
  - **Warnings:**
    - `THEORY_TRAINING_INCOMPLETE` (**needs acknowledgement**);
    - `REGULATORY_GUIDELINE` (key `REGULATORY_GUIDELINE:<ruleCode>`, e.g. the minimum age on the
      exam date, with `earliestDate`; **needs acknowledgement**);
    - `MEDICAL_NOT_CLEARED`, `DOCUMENTS_NOT_COLLECTED`, `OUTSTANDING_BALANCE` (information only;
      the balance never blocks).
  - Show "No recorded blockers". **Never** show "eligible"; acknowledging a warning is not
    official clearance.

---

## 4. Appointment actions

**Schedule:** `POST /tenant/licence-applications/:id/written-tests` → `201`, with:
```ts
{ requestId, scheduledDate: 'YYYY-MM-DD', scheduledTime?: 'HH:mm', location?, language?: 'SINHALA'|'TAMIL'|'ENGLISH',
  method?: 'PAPER'|'COMPUTER'|'OTHER', examReference?, notes?,
  acknowledgedWarningCodes: string[], expectedReadinessFingerprint: string }
```
- **Readiness first:** load readiness for the chosen date and show the warnings. Send the
  `acknowledgementsRequired` keys the user ticked and the `fingerprint`.
- **Date:** today or later; for today with a time, the time must not have passed
  (`400 EXAM_APPOINTMENT_IN_PAST`).
- **Errors:**
  - `409 EXAM_READINESS_ACKNOWLEDGEMENT_REQUIRED` (`details.missing`) or `409
    EXAM_READINESS_CHANGED`: show `details.readiness` again and ask for a new review;
  - blockers → `409 <blocker code>`.
- **Retries:** reusing a `requestId` returns the original appointment.

**Appointment by id** (all routes are under `/tenant/written-tests/:attemptId`):

| Action | Route | Body | When |
|---|---|---|---|
| Reschedule | `POST /reschedule` → 201 | schedule body + `reason` | SCHEDULED; cancels it and links the new one, with a fresh readiness review |
| Cancel | `POST /cancel` | `{ reason }` | SCHEDULED (any application status). AWAITING_RESULT can't be cancelled |
| Fix a typo | `POST /correct-appointment` | `{ expectedVersion, reason, scheduledDate?, scheduledTime?, location?, language?, method?, examReference?, notes?, acknowledgedWarningCodes?, expectedReadinessFingerprint? }` | SCHEDULED on an open application; no cancellation recorded. **Changing the date/time needs a fresh readiness review** (like scheduling, so ACTIVE only) |
| Attendance | `POST /record-attendance` | `{ status: 'ATTENDED', actualExamDate }` or `{ status: 'ABSENT', notes? }` | SCHEDULED, open application |
| Result | `POST /record-result` | §5 | SCHEDULED (records attendance too) or AWAITING_RESULT |
| Fee later | `POST /re-examination-fee` | `{ amount, expectedFinancialSequence, notes? }` | FAILED exam, open application |
| Correct result | `POST /correct-result` | `{ expectedVersion, reason, status: 'COMPLETED'|'ABSENT', result?, actualExamDate?, score?, maximumScore?, resultReference?, notes? }` | managers |

**Past exam** (managers): `POST /tenant/licence-applications/:id/written-tests/historical-record`
→ `201`, with
`{ requestId, reason, status: 'COMPLETED'|'ABSENT', result?, actualExamDate, scheduledDate?, score?, maximumScore?, resultReference?, location?, examReference? }`.
It is for open applications with no open appointment, and is never in the future.

**Every command returns**
`{ attemptId, financialReviewRequired, theoryTraining: 'REOPENED'|'ALREADY_INCOMPLETE'|null, writtenTests: <the §3 overview> }`.

---

## 5. Recording a result

```ts
{ result: 'PASSED'|'FAILED', actualExamDate?: 'YYYY-MM-DD' /* required from SCHEDULED */,
  score?, maximumScore?, resultReference?, notes?,
  // FAILED only:
  reExaminationFee?: { amount: '500', expectedFinancialSequence, notes? },
  reopenTheoryTraining?: { reason } }
```
- **The actual exam date is required and can't be in the future.** Don't default it to today
  silently: ask the user to confirm it.
- **The score is optional** (0 ≤ score ≤ maximum); pass or fail is never worked out from it.
- **Fee:**
  - `amount` is the **extra** agreed amount. The server adds it to the current agreed price.
  - Show the preview from `GET …/financial-summary` (current price + fee), never your own
    arithmetic.
  - `expectedFinancialSequence` comes from the financial summary (stale → `409
    APPLICATION_PRICE_REVISION_CONFLICT`).
  - At most one fee per failed exam (`409 WRITTEN_TEST_FEE_ALREADY_RECORDED`).
  - No price agreed yet → `409 APPLICATION_PACKAGE_PRICE_REQUIRED`.
  - Cash is collected with the normal **Payments** action.
  - Example: 25,000 with 15,000 paid, plus a 500 fee → total 25,500, outstanding 10,500; paying
    500 → 10,000.
- **More theory training:** it only reopens completed training. Already incomplete →
  `theoryTraining: 'ALREADY_INCOMPLETE'`; arrange classes in Written Test Training.
- **All-or-nothing:** if any selected option fails, nothing is saved. Offer "save the result
  without the fee" as a separate retry.
- **Errors:**
  - with PASSED → `400 WRITTEN_TEST_OPTION_REQUIRES_FAILURE`;
  - a missing permission for an option → `403 TENANT_PERMISSION_DENIED`;
  - `400 EXAM_EVENT_IN_FUTURE`, `ACTUAL_EXAM_DATE_REQUIRED`, `WRITTEN_TEST_SCORE_INVALID`;
  - `409 EXAM_NOT_YET_HELD` (absence before the appointment);
  - `409 INVALID_WRITTEN_TEST_TRANSITION`, `APPLICATION_NOT_OPEN`, `CONCURRENT_MODIFICATION`
    (reload).
- **Retries:** repeating the same result changes nothing (no second fee).
  - Repeating it **with** a fee or theory reopen that wasn't applied the first time →
    `409 WRITTEN_TEST_RESULT_ALREADY_RECORDED`. Use `re-examination-fee` (or Written Test
    Training) instead.
- **Date order:** the actual exam date can't be before the appointment date
  (`400 EXAM_DATE_BEFORE_APPOINTMENT`: fix the appointment first). A fee that is too large →
  `400 INVALID_FEE_AMOUNT`.

**Corrections** (managers, reason required):
- **Failed → passed with a fee:** returns `financialReviewRequired: true`. The fee is **not**
  reversed; handle it in finances (price correction or refund) if needed.
- **Passed → failed:** removes the completion unless another pass exists.
- **A pass while another appointment is open** → `409 EXAM_RESULT_REQUIRES_REVIEW` (resolve that
  appointment first).
- **Closed applications:** corrections are recorded, but the stage stays as it was when the case
  closed; the audit flags a review.
- **Stage confirmation:** a conditional written test can't be determined EXEMPT once there is a
  pass or an open appointment (`409 WRITTEN_TEST_HAS_RECORDS`). Confirming it re-syncs the stage
  progress.
- **Finance history:** fee revisions carry `writtenTestAttemptId`.

---

## 6. Written Tests page

`GET /tenant/written-tests?queue&search&from&to&page&pageSize` (X-Branch-Id):
- **Rows:** open applications (DRAFT, ACTIVE, ON_HOLD) of the branch whose written test is
  required/offered or awaiting confirmation, **one row each**. Exempt and closed applications are
  never listed; their history stays on the application.
- **Queues** (exclusive):

| queue | meaning |
|---|---|
| `NEEDS_CONFIRMATION` | conditional written test not yet confirmed |
| `PASSED` | effective pass |
| `AWAITING` | attended, waiting for the result; or the appointment date has passed with nothing recorded |
| `UPCOMING` | appointment ahead |
| `FOLLOW_UP` | last outcome failed or absent, nothing booked |
| `NOT_SCHEDULED` | nothing booked yet (including only-cancelled history) |
| `ALL` | everything |

- **Response:** `{ items, total, counts: { ALL, NEEDS_CONFIRMATION, PASSED, AWAITING, UPCOMING, FOLLOW_UP, NOT_SCHEDULED }, truncated, page, pageSize }`.
  - `truncated`: the branch has more than 2,000 open applications in scope; the oldest are left
    out. Show a notice and suggest searching.
- **Confirmation with an open appointment:** an unconfirmed (conditional) test that already has
  an open appointment appears under AWAITING/UPCOMING, not NEEDS_CONFIRMATION.
- **Each row:** `{ application: { id, applicationNumber, status, nameWithInitials, hasPhoto, applicationType }, applicability, queue, summaryCode, progressStatus, currentAppointment, lastOutcome, counts, relevantDate, theory: { summaryCode, progressStatus } | null, onHold, needsReview, actions: { canSchedule, canRecordOutcome } }`.
  - `needsReview`: a pass sits next to an open appointment.
- **Search:** application number, customer number, name, NIC/passport prefix.
- **`from`/`to`:** filter on `relevantDate` (the current appointment, else the last outcome).
  Rows with no date are left out when filtering.
- **Badges:** show an "On hold" badge; scheduling is disabled for drafts and on-hold
  applications.
- **QR:** use the existing `POST /tenant/licence-applications/scan`, then open that application's
  written tests. A scan never records anything.

---

## 7. After a change, refetch

The written-test overview, `GET …/stages`, the Written Tests list and counts, the financial
summary and history (fees), and theory training (when reopened). Handle `409`s by refreshing:
the backend is authoritative for readiness, the one-open-appointment rule, fees and stage
completion.

## Chunk 16 update: closing the application

- Cancelling or abandoning an application cancels its SCHEDULED written test appointments
  (audited as `WRITTEN_TEST_AUTO_CANCELLED`). An appointment `AWAITING_RESULT` is left as is.
- Completing the application (`plans/tenant-licence-issuance.md`) is refused while a written test
  appointment is `SCHEDULED` or `AWAITING_RESULT`.
