# Frontend plan: Tenant Licence Issuance & Application Completion (Chunk 16)

When every required practical test is passed, the DMT **endorses the learner permit**. That
endorsed permit is the temporary driving licence until the card arrives. The school then:
1. **records that endorsement as evidence** (dates, classes, an optional scan);
2. **completes the application** once nothing is owed in either direction and no official
   appointment is still open.

These are separate facts and the UI keeps them apart:
- **Tests done:** every current class has its practical test passed.
- **Endorsement recorded:** the evidence exists. This can happen while money is still owed.
- **Case closed:** the application is `COMPLETED`.

Nothing happens automatically: a pass never records issuance, and recorded issuance never
completes the application.

Read with `plans/tenant-licence-application-core.md`, `…-review-activation.md` (Stages tab),
`…-finances.md` (§7 changed: strict settlement), `plans/tenant-learner-permits.md` and
`plans/tenant-practical-tests.md`.

---

## 1. Concepts

- **No new page.** Everything lives in the application's **Stages → Licence issuance** accordion
  item, plus a final-step panel driven by `GET …/finalization-readiness`.
- **The issuance record** (`TEMPORARY_ENDORSED_LEARNER_PERMIT`) holds:
  - `issuedDate`: the official date of the endorsement that completed the current coverage;
  - `expiryDate`: **only when officially stated**, never defaulted;
  - `officialReference`, `notes` and an optional scan;
  - one row per covered class, with the class's practical-test pass and learner-permit
    entitlement linked automatically and an optional per-class `endorsedDate`.
- **Exact coverage.** The classes listed must be exactly the classes the application still
  requests: withdrawn classes are left out, and every other class is listed once.
- **Always required.** Regulatory versions can't exempt the `LICENCE_ISSUANCE` stage or make it
  conditional: every application ends with the recorded endorsement.
- **Stage.** Recording the evidence makes the `LICENCE_ISSUANCE` stage `COMPLETED`; voiding it
  makes the stage `PENDING` again. The **application status changes only through "Complete"**.
- **Once evidence is recorded:**
  - cancel/abandon is refused (`LICENCE_ISSUANCE_RECORDED`);
  - class amendments are refused;
  - correcting or raising a review on an issued class's practical-test result is refused.
  - To change any of this, a manager first corrects or voids the evidence.
- **Strict settlement (all closures, not only completion).** An application closes only when
  nothing is owed either way:
  - money owed by the customer: collect it, or waive it **inline** in the closing dialog (needs
    `APPLICATION_BALANCE_WAIVE`);
  - credit owed back: refund it first (`…/refunds`); it can't be carried past closure;
  - "keep as receivable" and "refund later" no longer exist for new closures. Cases closed
    earlier keep their stored choice and can still be collected.

### Permissions

| Permission | Roles | Covers |
|---|---|---|
| `APPLICATIONS_VIEW` | all staff | overview, readiness (amounts only with `APPLICATION_FINANCE_VIEW`) |
| `LICENCE_ISSUANCE_RECORD` | OWNER, ADMIN, BRANCH_MANAGER, FRONT_DESK | record, attach a copy (open applications), download the copy |
| `LICENCE_ISSUANCE_CORRECT` | OWNER, ADMIN, BRANCH_MANAGER | correct, void, attach a copy after closure |
| `APPLICATIONS_COMPLETE` | OWNER, ADMIN, BRANCH_MANAGER, FRONT_DESK | "Mark licence issued & complete" |
| `APPLICATION_BALANCE_WAIVE` | (finances doc) | an inline waiver while completing/closing |

Branch access comes from the application: anything outside the user's branches or school returns
404.

---

## 2. Final-step panel: `GET /tenant/licence-applications/:id/finalization-readiness`

```json
{
  "applicationStatus": "ACTIVE",
  "label": "ENDORSED_AWAITING_SETTLEMENT",
  "blockers": ["APPLICATION_OUTSTANDING_BALANCE"],
  "practicalTests": {
    "prerequisiteMet": true,
    "blockers": [],
    "classes": [
      { "applicationVehicleClassId": "…", "vehicleClassCode": "A", "classStatus": "COMPLETED",
        "practicalTestApplicability": "REQUIRED", "practicalTestPassed": true,
        "practicalTestPassDate": "2027-03-08", "passUnderReview": false },
      { "vehicleClassCode": "B1", "classStatus": "WITHDRAWN", "…": "…" }
    ]
  },
  "issuance": {
    "endorsementConfirmed": true, "issuanceId": "…", "issuedDate": "2027-03-08",
    "expiryDate": null, "classCodes": ["A", "B"], "hasCopy": false,
    "confirmedAt": "…", "version": 1,
    "coverageMatches": true, "missingClassIds": [], "unexpectedClassIds": []
  },
  "openAppointments": [],
  "financialSettlement": {
    "currency": "LKR", "financialSequence": 7, "outstanding": "4000.00", "credit": "0.00",
    "…": "the finances summary fields", "settled": false
  },
  "capabilities": {
    "canRecordIssuance": false, "canAttachDocument": true, "canCorrectIssuance": true,
    "canVoidIssuance": true, "canComplete": false, "canCompleteWithWaiver": true,
    "canRecordAndComplete": false, "canRecordPayment": true, "canWaive": true, "canResolveCredit": false, "canAbandon": false
  }
}
```

- **`financialSettlement`:** without `APPLICATION_FINANCE_VIEW` it is only `{ "settled": bool }`.
- **`openAppointments`:** each has `kind` (`WRITTEN_TEST` | `PRACTICAL_TEST`), `attemptId`,
  `status` (`SCHEDULED` | `AWAITING_RESULT`), `scheduledDate` and `vehicleClassCode`.

| `label` | Meaning | Primary action |
|---|---|---|
| `NOT_READY` | tests incomplete, a pass under review, the case not ACTIVE, or coverage no longer matches | show the blockers |
| `READY_TO_RECORD` | tests done, no evidence yet (money owed doesn't matter) | "Record DMT endorsement" |
| `ENDORSED_AWAITING_SETTLEMENT` | evidence recorded; still blocked by money or open appointments | "Record payment" / "Refund" / "Complete with waiver" |
| `READY_TO_COMPLETE` | evidence recorded, nothing owed, nothing open | "Mark licence issued & complete" |
| `COMPLETED` / `ABANDONED` / `CANCELLED` / `REJECTED` | closed | read-only |

**`blockers`** (show each with a short explanation):

| Code | Text |
|---|---|
| `APPLICATION_NOT_ACTIVE` | The application is on hold / draft |
| `NO_CURRENT_CLASSES` | No class is left on the application |
| `PRACTICAL_TEST_NOT_PASSED` | A class still needs its practical test |
| `PRACTICAL_TEST_REVIEW_REQUIRED` | A pass is under review |
| `PRACTICAL_TEST_REQUIREMENT_UNRESOLVED` | Decide whether a class needs a practical test (stage still conditional) |
| `OFFICIAL_ENDORSEMENT_NOT_CONFIRMED` | Record the DMT endorsement |
| `ISSUANCE_CLASS_COVERAGE_MISMATCH` | The recorded endorsement no longer matches the classes |
| `APPLICATION_OPERATIONAL_ACTIVITY_UNRESOLVED` | A written/practical appointment is still open: record its outcome or cancel it |
| `APPLICATION_OUTSTANDING_BALANCE` | LKR X still owed: collect it or waive it |
| `APPLICATION_REFUNDABLE_CREDIT_UNRESOLVED` | LKR X to refund first |
| `APPLICATION_FINANCIAL_UNINITIALIZED_OR_INCONSISTENT` | No agreed price recorded |

The capabilities are hints only. The server checks everything again.

---

## 3. The Licence issuance stage

### 3.1 Overview: `GET /tenant/licence-applications/:id/licence-issuance`

```json
{
  "applicationStatus": "ACTIVE",
  "stageApplicable": true,
  "current": { "…issuance…" },
  "history": [ { "…issuance, including voided ones…" } ],
  "classes": [ "…as in readiness.practicalTests.classes…" ],
  "blockers": [ "…practical-test blockers…" ],
  "capabilities": { "canRecord": true, "canAttachDocument": false, "canCorrect": false, "canVoid": false }
}
```

**The issuance object:**

```json
{
  "id": "…", "status": "RECORDED", "issuanceType": "TEMPORARY_ENDORSED_LEARNER_PERMIT",
  "issuedDate": "2027-03-08", "expiryDate": null, "officialReference": "WP/123", "notes": null,
  "hasCopy": true, "version": 2,
  "confirmed": { "at": "…", "by": { "id": "…", "fullName": "…" } },
  "lastCorrected": null,
  "voided": null,
  "classes": [
    { "applicationVehicleClassId": "…", "vehicleClassCode": "B",
      "practicalTestAttemptId": "…", "practicalTestPassDate": "2027-03-08",
      "learnerPermitEntitlementId": "…",
      "learnerPermit": { "permitId": "…", "permitIssuedDate": "2026-11-02",
                         "permitExpiryDate": "2028-05-01", "entitlementIssuedDate": "2026-11-02" },
      "endorsedDate": null }
  ],
  "history": [ { "kind": "RECORDED", "…": "…" }, { "kind": "DOCUMENT_ATTACHED" } ]
}
```

- `confirmed.at` is when someone recorded the evidence in the system; it is not the official
  date. Show both.
- The Stages listing item `LICENCE_ISSUANCE` also carries a compact
  `licenceIssuance: { endorsementConfirmed, issuanceId, issuedDate, expiryDate, classCodes,
  hasCopy, confirmedAt }` (or `{ endorsementConfirmed: false }`).

### 3.2 Record: `POST /tenant/licence-applications/:id/licence-issuance`

```json
{
  "requestId": "uuid (recommended)",
  "confirmedEndorsedLearnerPermit": true,
  "issuedDate": "2027-03-08",
  "expiryDate": null,
  "officialReference": "WP/123",
  "notes": null,
  "classes": [
    { "applicationVehicleClassId": "…" },
    { "applicationVehicleClassId": "…", "endorsedDate": "2027-03-05", "learnerPermitEntitlementId": "…" }
  ],
  "fileId": "uploaded APPLICATION_DOCUMENT file id (optional)"
}
```

- **Form:**
  - pre-fill the classes with every non-withdrawn class (read-only checklist);
  - issue date defaults to today;
  - expiry stays empty unless printed;
  - a **required** "I confirm the DMT endorsed the learner permit" checkbox;
  - an optional scan (upload first through `/tenant/files/uploads`, as for other documents).
- **Entitlement:** by default the class's current learner-permit entitlement is linked. Send
  `learnerPermitEntitlementId` only to pick another one of **the same class**.
- **Response:** 201 with the overview (§3.1).
- **Retries:**
  - the same `requestId`, or identical evidence (dates, reference, notes, classes), returns the
    existing record. This works even when the request carries the same `fileId` again;
  - a `requestId` whose record was voided since → 409 `LICENCE_ISSUANCE_VOIDED`: record again
    with a new `requestId`;
  - different evidence → 409 `ISSUANCE_ALREADY_CONFIRMED_REVIEW_REQUIRED`: offer "Correct"
    instead.

### 3.3 Copy: `PUT /tenant/licence-issuances/:issuanceId/document` `{ "fileId": "…" }`

- **Permissions:** `LICENCE_ISSUANCE_RECORD` while the application is open; after closure only
  `LICENCE_ISSUANCE_CORRECT`.
- **Replacing:** the previous copy stays in the history.
- **Download:** `GET /tenant/licence-issuances/:issuanceId/file` → `{ url, expiresAt }`
  (short-lived; fetch it again when it expires). 404 `LICENCE_ISSUANCE_FILE_NOT_FOUND` when
  there is no copy.

### 3.4 Correct: `POST /tenant/licence-issuances/:issuanceId/correct` (`LICENCE_ISSUANCE_CORRECT`)

```json
{ "expectedVersion": 1, "reason": "Typo in the date",
  "issuedDate": "2027-03-08", "expiryDate": "2027-09-08", "officialReference": "WP/124", "notes": null,
  "classes": [ { "applicationVehicleClassId": "…", "endorsedDate": "2027-03-06" } ] }
```

- **Send only what changes;** `null` clears an optional field. `classes` must list the same
  classes; coverage itself never changes here (void and record again while the case is open).
- **After completion:** allowed. The closed case and its closure snapshot are never touched; the
  audit flags the correction for review.

### 3.5 Void: `POST /tenant/licence-issuances/:issuanceId/void` (`LICENCE_ISSUANCE_CORRECT`)

```json
{ "expectedVersion": 1, "reason": "Recorded on the wrong application" }
```

- **When:** open applications only (after closure → 409 `APPLICATION_ALREADY_FINALIZED`; correct
  instead).
- **Effect:** the record stays in `history` as `VOIDED`. The stage returns to `PENDING`, and the
  endorsement can be recorded again.

---

## 4. Complete: `POST /tenant/licence-applications/:id/complete` (`APPLICATIONS_COMPLETE`)

```json
{
  "licenceIssuanceId": "the issuance shown (recommended)",
  "notes": "Licence handed over",
  "expectedFinancialSequence": 7,
  "financialDisposition": "WAIVE_OUTSTANDING",
  "financialReason": "Goodwill discount",
  "evidence": { "…the §3.2 body, to record and complete in one step…" }
}
```

- **Dialog flow:**
  - **`READY_TO_COMPLETE`:** confirm, with optional notes. Send `licenceIssuanceId` and
    `expectedFinancialSequence`.
  - **Only `APPLICATION_OUTSTANDING_BALANCE` blocks** and the user can waive: offer "Waive LKR X
    and complete" with a required reason. Send `financialDisposition: "WAIVE_OUTSTANDING"`,
    `financialReason` and `expectedFinancialSequence` from the readiness `financialSettlement`.
  - **`capabilities.canRecordAndComplete`** (`READY_TO_RECORD`, nothing else blocking, both
    permissions): a single "Mark licence issued & complete" dialog can carry `evidence`. Both happen in one transaction, or neither does.
- **Response:** 200 with the application result (as `GET /tenant/licence-applications/:id`):
  status `COMPLETED`.
- **Retries:** sending it again returns the completed case.
- **After completion:**
  - the application is read-only;
  - the closure snapshot records the settled position and the issuance;
  - nothing else (classes, tests, permits) is changed by completing.

---

## 5. Cancel / abandon (changed)

- **Refused once evidence is recorded:** 409 `LICENCE_ISSUANCE_RECORDED`. Void the evidence first
  if it was a mistake.
- **Strict settlement:** see `…-finances.md` §7. Only `WAIVE_OUTSTANDING` (inline) or nothing;
  credit must be refunded first.
- **Open appointments are cancelled automatically:** SCHEDULED written and practical test
  appointments are cancelled (audited), and training bookings end as before. An appointment
  awaiting its result doesn't block cancelling or abandoning.

---

## 6. Errors

| Status | Code | UI |
|---|---|---|
| 400 | `OFFICIAL_ENDORSEMENT_NOT_CONFIRMED` | the confirmation checkbox is required |
| 409 | `OFFICIAL_ENDORSEMENT_NOT_CONFIRMED` | completing without recorded evidence |
| 409 | `INCOMPLETE_REQUIRED_PRACTICAL_TESTS` | `details.blockers` (as in readiness) |
| 409 | `ISSUANCE_CLASS_COVERAGE_MISMATCH` | `details.missingClassCodes` / `unexpectedClassCodes` |
| 400 | `LICENCE_ISSUANCE_CLASS_NOT_IN_APPLICATION` / `LICENCE_ISSUANCE_SOURCE_INVALID` | reload the form |
| 400 | `LICENCE_ISSUANCE_DATE_IN_FUTURE` / `…_BEFORE_PRACTICAL_TEST` / `…_EXPIRY_INVALID` / `…_ENDORSEMENT_DATE_INVALID` | date field errors |
| 409 | `LICENCE_ISSUANCE_NOT_APPLICABLE` | the stage is exempt |
| 409 | `APPLICATION_NOT_ACTIVE` / `APPLICATION_ALREADY_FINALIZED` | status changed: reload |
| 409 | `ISSUANCE_ALREADY_CONFIRMED_REVIEW_REQUIRED` | evidence already recorded: offer Correct |
| 409 | `LICENCE_ISSUANCE_RECORDED` | cancel/abandon/class change/practical correction blocked by the evidence |
| 409 | `LICENCE_ISSUANCE_CHANGED` | the issuance shown is no longer current: reload |
| 409 | `LICENCE_ISSUANCE_STALE_REVISION` | outdated `expectedVersion`: reload |
| 409 | `LICENCE_ISSUANCE_VOIDED` | acting on a voided record, or replaying its `requestId` |
| 409 | `APPLICATION_OPERATIONAL_ACTIVITY_UNRESOLVED` | `details.appointments` |
| 409 | `APPLICATION_OUTSTANDING_BALANCE` | `details.outstanding`, `details.allowed: ["WAIVE_OUTSTANDING"]` |
| 409 | `APPLICATION_REFUNDABLE_CREDIT_UNRESOLVED` | `details.credit`: refund first |
| 409 | `APPLICATION_FINANCIAL_UNINITIALIZED_OR_INCONSISTENT` | record the agreed price first |
| 409 | `APPLICATION_FINANCIAL_CLOSURE_STALE` | the balance changed: reload readiness |
| 404 | `LICENCE_ISSUANCE_NOT_FOUND` / `LICENCE_ISSUANCE_FILE_NOT_FOUND` | |
| 409 | `REQUEST_ID_REUSED` | a `requestId` reused for a different request |
| 403 | `TENANT_PERMISSION_DENIED` | missing permission (e.g. a waiver without `APPLICATION_BALANCE_WAIVE`) |

---

## 7. Not in v1

- The plastic licence card, `DrivingLicence` / `LicenceClass` records, or DMT integration.
- Reopening a completed application.
- A standalone waiver outside closure.
- Notifications on endorsement or completion.
