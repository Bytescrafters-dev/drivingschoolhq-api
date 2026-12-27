# Frontend plan — Tenant: Licence Application Stages, Guideline Reviews and Activation (Chunk 9D)

Covers the stage list of an application, confirming conditional stages with the DMT, the
guideline review (advisory eligibility) with acknowledgements, and activate / hold / resume.

Read with `plans/tenant-licence-application-core.md` (application endpoints, branch rules) and
`plans/tenant-licence-application-finances.md` (price, class amendments).

---

## 1. Concepts

- **Stage:** a step of this application (medical, written test training, written test, learner
  permit, practical training, practical test, licence issuance), created from its pinned
  configuration when the draft is saved.
  - Shared stages exist once; **practical training and practical test exist per requested class**.
  - **Applicability** (does it apply?) is separate from **progress** (has it been done?).
- **Applicability values:**

| Value | Meaning | Show as |
|---|---|---|
| `REQUIRED` | must happen | "Required" |
| `OPTIONAL` | a school activity offered to the customer | "Offered" |
| `EXEMPT` | doesn't need to happen (not "passed") | "Not needed" |
| `CONDITIONAL` | staff must confirm with the DMT | "Confirm with DMT" (warning style) |

- **Progress** is always `PENDING` for now. Marking training or tests done comes with later chunks
  (theory training in Chunk 11 etc.). There is **no** "complete" action: don't build one.
- **Guidelines** are advisory DMT guidance (ages, height, holding periods…), evaluated by the
  backend from this application's data. They never block registration, and the results are not
  DMT decisions.
- **Acknowledgement:** a staff member recording "I reviewed this guideline with this result".
  Kept forever. It becomes **stale** when the facts behind that guideline change (e.g. the DMT
  date is entered, a first-obtained date changes, a birthday flips an age result); unrelated edits
  (phone, address) never make it stale.
- **Activation** completes school registration: draft → `ACTIVE`. It locks the applicant
  snapshot.

### Permissions

| Action | Permission |
|---|---|
| View stages | `APPLICATIONS_VIEW` (everyone, instructors included) |
| Confirm a conditional stage | `APPLICATIONS_MANAGE` |
| View guideline results and history, acknowledge | `APPLICATIONS_MANAGE` (they show age and height evidence; hide the tab for others) |
| Activate, hold, resume | `APPLICATIONS_MANAGE` |

Routes use the application's own branch, as in the core doc (`404 APPLICATION_NOT_FOUND` when not
accessible; `409 BRANCH_CLOSED` for changes in a closed branch).

---

## 2. Stages

`GET /tenant/licence-applications/:id/stages` → `{ items: Stage[] }` (display order: medical,
theory, written test, permit, practical training per class, practical test per class, issuance).

```ts
Stage = {
  id: string;
  stageType: 'MEDICAL_ASSESSMENT' | 'THEORY_TRAINING' | 'WRITTEN_TEST' | 'LEARNER_PERMIT'
    | 'PRACTICAL_TRAINING' | 'PRACTICAL_TEST' | 'LICENCE_ISSUANCE';
  label: string;                        // "Written test training" — show this, don't hard-code
  kind: 'OFFICIAL' | 'SCHOOL_ACTIVITY';
  scope: 'APPLICATION' | 'VEHICLE_CLASS';
  vehicleClass: { applicationVehicleClassId; id; code; name; status: 'ACTIVE' | 'WITHDRAWN' | 'COMPLETED' } | null;
  configuredApplicability: Applicability;   // from the configuration
  resolvedApplicability: Applicability | null; // the DMT confirmation, for CONDITIONAL stages
  applicability: Applicability;             // what to show (CONDITIONAL until confirmed)
  needsDetermination: boolean;              // show "Confirm with DMT"
  progressStatus: 'PENDING' | 'IN_PROGRESS' | 'COMPLETED';
  determinedBy: { id; fullName } | null; determinedAt: string | null; determinationNotes: string | null;
  determinations: { id; kind: 'CONFIRMED' | 'FOLLOWED_WRITTEN_TEST' | 'RESET';
                    resolvedApplicability: Applicability | null; notes; actor: { id; fullName }; createdAt }[];
}
```

- **Class stages of a withdrawn class** stay in the list (`vehicleClass.status: 'WITHDRAWN'`):
  grey them out.
- **Undetermined conditional stages never mean "not needed".**

### 2.1 Confirm a conditional stage

`POST /tenant/licence-applications/:id/stages/:stageId/determination` with
`{ "applicability": "REQUIRED" | "EXEMPT", "notes": "DMT Werahera counter, 8 Dec, ref 77" }`.

- Only for stages with `configuredApplicability: 'CONDITIONAL'` (today: the written test, the
  learner permit and the written test training of "Add heavy vehicle class").
- **Notes are required** (1–1000): how the requirement was confirmed.
- **Written test training follows the written test:** confirming the written test `REQUIRED` sets
  training to `OPTIONAL` (offered); `EXEMPT` sets it to `EXEMPT`. Training can't be confirmed on
  its own (`409 STAGE_FOLLOWS_WRITTEN_TEST`): show no action on it.
- A confirmed stage can be confirmed again with another value (history keeps both).
- **Returns** the updated stage list (`200 { items }`).
- **When classes change** (class amendment) **or the existing licence is edited**, confirmed
  shared conditional stages go back to "Confirm with DMT" (a `RESET` history entry). Show a notice
  afterwards if any stage now `needsDetermination`; staff can confirm again straight away.
- Sending the same value and notes again changes nothing.

| Status | Code | When |
|---|---|---|
| 409 | `STAGE_NOT_CONDITIONAL` | a fixed stage (e.g. a REQUIRED written test) can't be overridden |
| 409 | `STAGE_FOLLOWS_WRITTEN_TEST` | theory training |
| 404 | `APPLICATION_STAGE_NOT_FOUND` | |
| 409 | `STAGE_CLASS_WITHDRAWN` | a stage of a withdrawn class |
| 409 | `INVALID_APPLICATION_TRANSITION` | closed application |
| 400 | `REASON_REQUIRED` / `VALIDATION_FAILED` | missing notes |

---

## 3. Guideline review

`GET /tenant/licence-applications/:id/eligibility` (`APPLICATIONS_MANAGE`):

```ts
{
  acknowledgementsMissing: number;   // guidelines needing review before activation
  items: Guideline[];                // configuration order
}

Guideline = {
  rule: { id; code; title; description; ruleType; parameters; evaluationPoint; regulatoryReference };
  scope: { key: 'application' | `class:${string}`; vehicleClass: { id; code } | null };
  outcome: 'MET' | 'NOT_MET' | 'UNKNOWN' | 'NOT_YET_APPLICABLE' | 'NOT_EVALUATED';
  observed: Record<string, unknown> | null;   // e.g. { ageYears }, { heightCm }, { qualifyingSince, monthsHeld }
  referenceDate: 'YYYY-MM-DD' | null;          // what it was checked against (today, the DMT date)
  earliestDate: 'YYYY-MM-DD' | null;           // PREVIEW: earliest date it would be met
  requiresAcknowledgement: boolean;
  fingerprint: string;                          // send back when acknowledging
  acknowledgement: { status: 'NONE' | 'CURRENT' | 'STALE'; latest: { id; outcome; acknowledgedAt } | null };
}
```

**Outcomes:**

| Outcome | Show | Meaning |
|---|---|---|
| `MET` | green "Meets guideline" | |
| `NOT_MET` | amber "Below guideline" | advisory: registration can still go ahead after review |
| `UNKNOWN` | grey "Information missing" | e.g. no height, no first-obtained date, DMT date not entered yet. Say what's missing. |
| `NOT_YET_APPLICABLE` | grey "Checked later" | for a future event (written/practical test, permit, medical). Show `earliestDate` as "Earliest: 15 Mar 2027 (preview)" when present. |
| `NOT_EVALUATED` | grey "For review" | informational guideline: read and acknowledge |

- **Class guidelines** (e.g. height for C1/D1) appear once per requested class in scope, with
  `scope.vehicleClass`. A guideline for classes not requested isn't listed.
- **The DMT date** (core doc §5.6) drives guidelines like "light class held 24 months on the DMT
  application date": `UNKNOWN` (with an earliest-date preview) until the date is entered.
- **Never** present results as DMT approval.

### 3.1 Acknowledge

`POST /tenant/licence-applications/:id/eligibility/acknowledgements`:

```json
{
  "items": [
    { "ruleId": "…", "scopeKey": "application", "fingerprint": "<from GET>" },
    { "ruleId": "…", "scopeKey": "class:<vehicleClassId>", "fingerprint": "<from GET>" }
  ],
  "notes": "Explained the age guidelines to the applicant"
}
```

- **UI:** a checkbox per guideline plus "Acknowledge all reviewed". Send the `fingerprint` you
  displayed: it proves which result was reviewed.
- **All or nothing:** if any result changed since the page loaded →
  `409 ELIGIBILITY_REVIEW_STALE` with `details.stale [{ ruleId, scopeKey, fingerprint }]` and
  nothing is recorded. Reload the review, highlight the changed items, let staff review again.
- Acknowledging something already `CURRENT` records nothing new (safe to resend), **including
  its notes**: notes are stored only with new acknowledgements.
- `NOT_MET`, `UNKNOWN`, `NOT_YET_APPLICABLE` and `NOT_EVALUATED` can all be acknowledged.
- `404 ELIGIBILITY_RULE_NOT_FOUND`: the guideline doesn't apply to this application (e.g. its
  class was withdrawn). `400 DUPLICATE_ACKNOWLEDGEMENT`: an item listed twice.
- **Returns** the updated review (same shape as GET).
- **Stale items** (`acknowledgement.status: 'STALE'`) show "Changed since reviewed" and need a new
  acknowledgement.
- **A qualifying class without a first-obtained date** makes a holding-period guideline `UNKNOWN`
  (unless another class already meets it): ask for the date.

### 3.2 History

`GET /tenant/licence-applications/:id/eligibility/acknowledgements` →
`{ items: [{ id, rule: { id, code, title }, scopeKey, evaluationPoint, outcome, evaluatedForDate,
evidence: { ruleCode, ruleType, expected, observed, referenceDate, earliestDate,
vehicleClassCode }, notes, acknowledgedBy: { id, fullName }, acknowledgedAt }] }`, newest first.
Show it as a "Review history" drawer.

---

## 4. Activate, hold, resume

### 4.1 Activate

`POST /tenant/licence-applications/:id/activate` (no body) → the application detail.

Checks, in this order:

| Status | Code | UI |
|---|---|---|
| 409 | `APPLICATION_PACKAGE_PRICE_REQUIRED` | agree a price first (finances doc §4) |
| 409 | `APPLICATION_SNAPSHOT_PHOTO_REQUIRED` | add a photo to the customer, then "Refresh from customer" (core doc §5.5) |
| 409 | `APPLICATION_ACKNOWLEDGEMENT_REQUIRED` | `details.missing [{ ruleId, code, scopeKey, status: 'NONE' \| 'STALE' }]`: open the guideline review |
| 409 | `INVALID_APPLICATION_TRANSITION` | not a draft |

- **Don't block on:** `NOT_MET` results, stages still "Confirm with DMT", uncollected documents.
- **Show readiness before the button:** price agreed, photo present, `acknowledgementsMissing === 0`.
- **After activation:** `status: 'ACTIVE'`, `activatedAt`, `applicantSnapshot.lockedAt` set. The
  applicant snapshot, existing licence and type can no longer change. Class amendments, the DMT
  date, stage confirmations and re-acknowledging stale guidelines still work. The Student Training
  ID comes in 9F.

### 4.2 Hold and resume

- `POST /tenant/licence-applications/:id/hold` with `{ "reason": "Customer abroad until March" }`
  (1–500): ACTIVE → `ON_HOLD`; `heldAt` and `holdReason` appear on the application. Show them in
  the header.
- `POST /tenant/licence-applications/:id/resume` (no body): ON_HOLD → ACTIVE; both are cleared.
- Wrong status → `409 INVALID_APPLICATION_TRANSITION`.
- Cancel / abandon still work from ACTIVE and ON_HOLD (core doc §5.7); closing a held case ends
  the hold.

New application fields: `heldAt: string | null`, `holdReason: string | null`.

---

## 5. Suggested UI

- **Application detail → "Stages" tab:** grouped list (shared stages, then per class), each with
  the applicability badge; "Confirm with DMT" button on stages with `needsDetermination` (and a
  "Change" link on confirmed ones), opening a dialog with Required / Exempt and a notes field;
  determination history under each stage.
- **"Guidelines" tab** (managers and front desk): the outcome table with checkboxes, "Acknowledge
  all reviewed", stale highlights and a history drawer.
- **Header:** "Activate" while DRAFT (with a readiness checklist: price, photo, guidelines);
  "Put on hold" while ACTIVE; "Resume" while ON_HOLD.
- After a class amendment or entering the DMT date, refresh the stages and guidelines.

---

## 6. Not in 9D

- Marking any stage in progress or completed (later chunks: theory training, medical, tests,
  permits).
- The document checklist (9E) and the Student Training ID / QR (9F).

---

## Chunk 10 update: medical stage

- `GET …/stages`: the `MEDICAL_ASSESSMENT` item has a `medical` summary, and its `progressStatus`
  is now derived from medical records (PENDING / IN_PROGRESS / COMPLETED). See
  `plans/tenant-licence-application-medical.md` §2.
- The `MEDICAL_RECENCY` guideline evaluates recorded certificates (same doc §5).

## Chunk 11 update: written test training stage

- `GET …/stages`: the `THEORY_TRAINING` item has a `theory` summary, and its `progressStatus` is
  derived from bookings and outcomes. See `plans/tenant-theory-training.md` §4.
- Determining the written test EXEMPT cancels outstanding theory bookings (theory follows it).

## Chunk 12 update: written test stage

- `GET …/stages`: the `WRITTEN_TEST` item has a `writtenTest` summary, and its `progressStatus` is
  derived from exam appointments (completed on an effective pass). See
  `plans/tenant-written-tests.md` §3.
- A class amendment no longer resets a confirmed conditional written test (and the theory
  training following it) once the application has a pass.

## Chunk 13 update: learner permit stage

- `GET …/stages`: the `LEARNER_PERMIT` item has a `learnerPermit` summary (coverage per class and
  live attention flags for today). Its `progressStatus` follows class coverage: pending, in
  progress, completed. Expiry never reopens it. See `plans/tenant-learner-permits.md`.
- Determining a conditional learner permit stage EXEMPT is refused while permits are recorded
  (`LEARNER_PERMIT_HAS_RECORDS`).
- Class amendments re-sync it: withdrawn classes stop counting, and a class added back needs its
  earlier entitlement reconfirmed.

## Chunk 14 update: practical training stage

- `GET …/stages`: each `PRACTICAL_TRAINING` item (one per class) has a `practical` summary: the
  class's cycle, summary code and totals, plus the application's `overall` status. See
  `plans/tenant-practical-training.md`.
- Withdrawing a class or closing the application cancels outstanding practical bookings, and is
  refused while the applicant is driving (`APPLICANT_DRIVING_IN_PROGRESS`).

## Chunk 15 update: practical test stage

- `GET …/stages`: each `PRACTICAL_TEST` item (one per class) has a `practicalTest` summary:
  `{ class: ClassRow, overall: Summary }` (summary code, current appointment, last outcome,
  effective pass). See `plans/tenant-practical-tests.md`.
- An effective pass sets the stage COMPLETED and the application class `COMPLETED`. Correcting
  the pass or raising a review reopens both.
- Determining the stage EXEMPT is refused while the class has a pass or an open appointment
  (`PRACTICAL_TEST_HAS_RECORDS`).
- Withdrawing a class or closing the application cancels its SCHEDULED practical tests. A
  completed class can't be withdrawn.

## Chunk 16 update: licence issuance stage

- `GET …/stages`: the `LICENCE_ISSUANCE` item has a `licenceIssuance` summary:
  `{ endorsementConfirmed, issuanceId, issuedDate, expiryDate, classCodes, hasCopy, confirmedAt }`,
  or `{ endorsementConfirmed: false }`. See `plans/tenant-licence-issuance.md`.
- Recording the DMT endorsement sets the stage COMPLETED; voiding it sets the stage PENDING. The
  application stays ACTIVE until someone uses "Mark licence issued & complete"
  (`POST …/complete`, readiness at `GET …/finalization-readiness`).
- Once evidence is recorded, cancel/abandon and class amendments are refused
  (`LICENCE_ISSUANCE_RECORDED`).
