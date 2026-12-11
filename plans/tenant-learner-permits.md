# Frontend plan — Tenant: Learner Permits (Chunk 13)

The DMT issues learner permits outside the system. The school records:
- the official permit (dates, optional number and issuing office);
- which **application classes** it covers, each with its own issue date and the learner period the
  DMT recognises;
- later endorsements, replacements, extensions and reissues, without losing history.

The system works out **per-class validity** and **practical-test timing** (waiting period,
minimum age) for any date. It never says an applicant is officially eligible.

**UI:** only inside the existing Stages accordion (`LEARNER_PERMIT` item). No page, sidebar item or
queue.

Read with `plans/tenant-licence-application-core.md`, `…-review-activation.md` (Stages tab),
`…-finances.md` and `plans/tenant-written-tests.md`.

---

## 1. Concepts

- **Permit:** one official document: `issuedDate`, `expiryDate` (**inclusive**: valid through
  the expiry day), optional `permitNumber` / `issuingOffice`, optional scanned copy.
- **Entitlement:** one class on one permit, with its own `entitlementIssuedDate` and an optional
  class-specific expiry.
  - **Validity window:** latest issue date → earliest expiry (permit or class).
  - **At most one current entitlement per class.**
- **Learner period (`continuity`):**

| value | meaning | timing |
|---|---|---|
| `NEW_PERIOD` (default) | starts on the class issue date | from the class issue date |
| `CONTINUED` | the DMT recognises an earlier start (needs a reference) | from `recognisedLearnerSinceDate` |
| `UNCONFIRMED` | not known yet (subsequent permits only) | **unknown** until confirmed |

- **Issuance types:** `INITIAL` (first permit), `ADDITIONAL_CLASS` (another document for more
  classes), `REPLACEMENT`, `EXTENSION`, `REISSUE` (the "subsequent" flow, which links the earlier
  permit).
- **Statuses (permit and entitlement):** `RECORDED`, `SUPERSEDED` (replaced), `CANCELLED` /
  `REVOKED` (official, from the DMT), `VOIDED` (entered in error, local only). A non-RECORDED
  status is final.
- **Validity for a date** (`permitValidity`): `VALID`, `NOT_YET_VALID`, `EXPIRED`, `INVALIDATED`,
  `UNKNOWN`, `MISSING` (no current entitlement). Computed live, never stored.
- **Stage progress:** counts ACTIVE classes only (withdrawn ones are excluded).
  - PENDING if none are covered, IN_PROGRESS if some are, COMPLETED if all are.
  - **Expiry doesn't reopen the stage:** it stays COMPLETED and shows an `attention` flag.
- **A class added back** (after a withdrawal) shows `coverage: REVIEW_REQUIRED` until staff
  **reconfirm** its earlier entitlement or replace it.
- **Written test prerequisite:** normally a recorded pass on or before the issue date (or an exempt
  written test). Otherwise staff must give a **reconciliation reason** (stored and audited).
- **Applicability comes from the stage:** required for first light, add light and first heavy;
  **conditional** for add heavy (determine it in Stages first). Exempt → recording refused.
  Determining EXEMPT is refused while permits are recorded (`LEARNER_PERMIT_HAS_RECORDS`).
- **Application status:** open applications (DRAFT, ACTIVE, ON_HOLD) can record; the status never
  changes. Closed applications only allow corrections, official status changes and voids
  (CORRECT permission).

### Permissions

| Action | Permission | Roles |
|---|---|---|
| Overview, readiness, permit details | `LEARNER_PERMIT_VIEW` | owner, admin, branch manager, front desk, accountant |
| Record, endorse, subsequent, continuity, reconfirm, attach copy, download copy | `LEARNER_PERMIT_MANAGE` | owner, admin, branch manager, front desk |
| Correct, official cancellation/revocation, void | `LEARNER_PERMIT_CORRECT` | owner, admin, branch manager |
| Fee on a subsequent permit | `APPLICATION_PRICE_REVISE` + `APPLICATION_FINANCE_VIEW` | finance roles |
| Minimal per-class readiness | `APPLICATIONS_VIEW` | all roles (instructors) |

- Fee details (`fee`) appear only with `APPLICATION_FINANCE_VIEW`.
- Use the overview's `capabilities` (`canRecord`, `canCorrect`, `canAddFee`, `canDownloadCopy`)
  to show buttons. Accountants see `hasCopy` but can't download the copy.
- **Instructors' minimal projection** includes medical restrictions and a `MEDICAL_NOT_FIT` /
  `MEDICAL_NOT_CLEARED` training condition: they need them to train safely. They never get the
  medical outcome, permit number, notes or copy.

---

## 2. Endpoints

All dates are `YYYY-MM-DD`. `?date=` defaults to today (Asia/Colombo).

### Reads

| Method | Path | Returns |
|---|---|---|
| GET | `/tenant/licence-applications/:id/learner-permits?date=` | overview (below) |
| GET | `/tenant/licence-applications/:id/learner-permits/readiness?date=` | `{ classes: ClassReadiness[] }` |
| GET | `/tenant/licence-applications/:id/vehicle-classes/:classId/permit-readiness?date=` | minimal projection |
| GET | `/tenant/learner-permits/:permitId` | one permit |
| GET | `/tenant/learner-permits/:permitId/file` | `{ url, expiresAt }`: a short-lived signed URL (refetch, never store) |

**Overview:**
```jsonc
{
  "applicationStatus": "ACTIVE",
  "summary": {               // null when the application has no LEARNER_PERMIT stage
    "applicability": "REQUIRED",       // REQUIRED | EXEMPT | CONDITIONAL
    "summaryCode": "PARTIALLY_COVERED", // NOT_RECORDED | PARTIALLY_COVERED | COVERED | NOT_REQUIRED | PENDING_CONFIRMATION
    "progressStatus": "IN_PROGRESS",
    "evaluatedForDate": "2026-12-11",
    "requiredClassCount": 3, "coveredClassCount": 2,
    "missingClassCodes": ["B1"],
    "attention": [{ "code": "EXPIRED", "classCode": "A" }], // EXPIRED | NOT_YET_VALID | INVALIDATED | VALIDITY_UNKNOWN | REVIEW_REQUIRED | CONTINUITY_UNCONFIRMED
    "classes": [{ "applicationVehicleClassId", "vehicleClassCode", "coverage", "validity", "permitId", "entitlementId", "effectiveFrom", "effectiveUntil" }]
  },
  "classes": [ClassReadiness],   // per class for the date
  "guidelines": [{ "ruleId", "ruleType", "code", "title", "scopeKey", "outcome" }],
  "permits": [Permit],           // newest first, including superseded/voided
  "capabilities": { "canRecord": true, "canCorrect": false, "canAddFee": true, "canDownloadCopy": true }
}
```

`coverage`: `COVERED`, `MISSING`, `INVALIDATED`, `REVIEW_REQUIRED`, `CLASS_COMPLETED`.

**ClassReadiness** (per class):
```jsonc
{
  "applicationVehicleClassId", "vehicleClassCode", "classStatus",
  "evaluatedForDate", "regulatoryVersionId",
  "permitRequirement",       // REQUIRED | NOT_REQUIRED | UNRESOLVED | NO_STAGE
  "coverage", "permitId", "entitlementId",
  "permitValidity", "validityReasons",
  "entitlementIssuedDate", "recognisedLearnerSinceDate", "continuity",
  "effectiveFrom", "effectiveExpiryDate", "officialRestrictions",
  "medical": { "outcome", "restrictions", "restrictionDetailsPending" },
  "timing": {
    "waitingPeriod": "NOT_MET",          // MET | NOT_MET | UNKNOWN | NOT_CONFIGURED
    "waitingPeriodEndsOn": "2027-03-10",
    "minimumAge": "MET",
    "minimumAgeReachedOn": "2009-03-15",
    "earliestPracticalTestDate": "2027-03-10", // null when unknown; never a guaranteed test date
    "timingRequirementsMet": false,      // true | false | null (unknown)
    "conditions": ["MINIMUM_LEARNER_PERIOD_NOT_MET"]
  },
  "applicationStatus", "applicationStatusAllowsOfficialProgression",
  "checks": { "permitValidity", "applicationStatus", "classStatus", "timing", "medical" }, // MET | NOT_MET | UNKNOWN | NOT_APPLICABLE
  "practicalTraining": { "status", "conditions": [{ "code", "severity" }] }, // NO_RECORDED_BLOCKERS | REVIEW_REQUIRED | BLOCKED
  "practicalTest": { "status", "conditions": [...] }
}
```

- Each class is timed from **its own** learner period (A and B don't wait for a later B1).
- Timing conditions: `MINIMUM_LEARNER_PERIOD_NOT_MET`, `LEARNER_PERIOD_UNKNOWN`,
  `WAITING_PERIOD_RULE_NOT_CONFIGURED`, `MINIMUM_AGE_NOT_MET`, `MINIMUM_AGE_UNKNOWN`,
  `MINIMUM_AGE_RULE_NOT_CONFIGURED`, `NO_QUALIFYING_DATE_IN_VALIDITY_WINDOW`.
- Use `?date=` to preview a proposed practical-test date.

**Permit:** `id, permitNumber, issuedDate, expiryDate, issuingOffice, issuanceType,
previousPermitId, status, statusEffectiveDate, statusReason, statusReference, statusRecordedAt,
statusRecordedBy, prerequisiteReconciliationReason, hasCopy, notes, version, recordedAt,
recordedBy, entitlements[], history[], fee?`
- `entitlements[]`: `id, applicationVehicleClassId, vehicleClassCode, entitlementIssuedDate,
  entitlementExpiryDate, continuity, recognisedLearnerSinceDate, continuityReference,
  continuityConfirmedAt/By, previousEntitlementId, isCurrent, status, statusEffectiveDate,
  officialRestrictions, notes, version, recordedAt, recordedBy`.
- `history[]`: `kind` (RECORDED, ENTITLEMENT_ADDED, SUPERSEDED, CONTINUITY_CONFIRMED,
  RECONFIRMED, STATUS_RECORDED, CORRECTED, VOIDED, FILE_ATTACHED), `previous` / `next` (changed
  fields; for copies only `hasCopy`), `notes`, `withCopy`, `actor`, `createdAt`.

**Minimal projection** (instructors): `applicationVehicleClassId, vehicleClassCode,
evaluatedForDate, permitValidity, effectiveExpiryDate, officialRestrictions,
medicalRestrictions, practicalTraining`. No permit number, notes or copy.

### Commands

All return:
```jsonc
{ "permitId", "financialReviewRequired": false, "uncoveredClassCodes": [], "learnerPermits": Overview }
```
Replace the accordion state with `learnerPermits`.

| Method | Path | Permission | Body |
|---|---|---|---|
| POST | `/tenant/licence-applications/:id/learner-permits` (201) | MANAGE | record |
| POST | `/tenant/learner-permits/:permitId/entitlements` | MANAGE | `{ entitlements: Entitlement[] }` |
| POST | `/tenant/learner-permits/:permitId/subsequent` (201) | MANAGE | subsequent |
| POST | `/tenant/learner-permits/entitlements/:entitlementId/confirm-continuity` | MANAGE | `{ continuity: NEW_PERIOD\|CONTINUED, recognisedLearnerSinceDate?, reference, notes? }` |
| POST | `/tenant/learner-permits/entitlements/:entitlementId/reconfirm` | MANAGE | `{ reason }` |
| POST | `/tenant/learner-permits/:permitId/file` | MANAGE | `{ fileId }` |
| POST | `/tenant/learner-permits/:permitId/fee` | PRICE_REVISE | `{ amount, expectedFinancialSequence, notes? }` |
| POST | `/tenant/learner-permits/:permitId/correct` | CORRECT | correction |
| POST | `/tenant/learner-permits/:permitId/record-status-change` | CORRECT | `{ status: CANCELLED\|REVOKED, effectiveDate?, authorityReference?, reason, entitlementIds? }` |
| POST | `/tenant/learner-permits/:permitId/void` | CORRECT | `{ reason }` |

**Entitlement:** `{ applicationVehicleClassId, entitlementIssuedDate, entitlementExpiryDate?,
continuity?, recognisedLearnerSinceDate?, continuityReference?, officialRestrictions?, notes? }`.

**Record:**
```jsonc
{
  "requestId": "uuid",                    // new per form open; retries return the same result
  "issuanceType": "INITIAL",              // INITIAL | ADDITIONAL_CLASS
  "permitNumber": "LP/123456", "issuedDate": "2026-12-10", "expiryDate": "2028-06-10",
  "issuingOffice": "Werahera", "notes": null,
  "entitlements": [Entitlement],          // 1..20, distinct classes
  "fileId": "uuid",                       // optional upload (purpose APPLICATION_DOCUMENT)
  "prerequisiteReconciliation": { "reason": "…" } // only when asked (409 below)
}
```

**Subsequent:** the record fields plus `issuanceType: REPLACEMENT | EXTENSION | REISSUE`,
`scope: WHOLE_PERMIT | SELECTED_CLASSES`, **`continuity` required on each entitlement**, and an
optional `priceChange: { amount, expectedFinancialSequence, notes? }`.
- `SELECTED_CLASSES`: only the listed classes move; the old permit stays in force for the others
  (its history gets a `SUPERSEDED` event with `next.scope: SELECTED_CLASSES`: label it "classes
  moved to a later permit").
- `issuedDate` can't be before the earlier permit's issue date.
- `WHOLE_PERMIT`: the old permit becomes SUPERSEDED. Classes not listed lose coverage and are
  returned in `uncoveredClassCodes` (show a warning).
- With `priceChange`, the fee is added to the agreed price in the same step (all or nothing).

**Correction:** `{ expectedVersion, reason, permitNumber?, issuedDate?, expiryDate?,
issuingOffice?, notes?, entitlements?: [{ entitlementId, expectedVersion, entitlementIssuedDate?,
entitlementExpiryDate?, continuity?, recognisedLearnerSinceDate?, continuityReference?,
officialRestrictions?, notes? }] }`. Send `null` to clear an optional field; omit it to keep it. `expectedVersion` on the
permit and on each corrected entitlement must be the loaded `version`: continuity confirmations
and reconfirmations change the entitlement's version only. A mismatch → `CONCURRENT_MODIFICATION`.
Correcting or voiding a permit that has a fee returns `financialReviewRequired: true`: tell the
user to review the price in Finances (nothing is reversed automatically).

### Errors to handle

| Code | Status | UI |
|---|---|---|
| `LEARNER_PERMIT_RECONCILIATION_REQUIRED` | 409 | ask for a reason (details show the written test state) and resend |
| `LEARNER_PERMIT_NOT_APPLICABLE` / `…_REQUIREMENT_UNRESOLVED` | 409 | the stage is exempt / needs a determination first |
| `LEARNER_PERMIT_INITIAL_ALREADY_RECORDED` | 409 | use ADDITIONAL_CLASS or the subsequent flow |
| `LEARNER_PERMIT_DUPLICATE_CURRENT_ENTITLEMENT` | 409 | the class is already covered: replace it instead |
| `LEARNER_PERMIT_CLASS_WITHDRAWN` / `…_CLASS_COMPLETED` / `…_CLASS_NOT_IN_APPLICATION` | 409/400 | refresh the classes |
| `LEARNER_PERMIT_ISSUE_DATE_IN_FUTURE` / `…_INVALID_DATE_RANGE` / `…_INVALID_CONTINUITY` / `…_DUPLICATE_CLASS` / `…_CONTINUITY_REQUIRED` | 400 | field errors |
| `LEARNER_PERMIT_NOT_IN_FORCE` / `…_ENTITLEMENT_NOT_IN_FORCE` / `…_REPLACEMENT_CONFLICT` | 409 | the permit was replaced, voided, officially changed or followed by a later permit (void refused: correct instead); reload |
| `LEARNER_PERMIT_CONTINUITY_ALREADY_CONFIRMED` / `…_RECONFIRMATION_NOT_REQUIRED` | 409 | reload |
| `LEARNER_PERMIT_FEE_NOT_APPLICABLE` / `…_FEE_ALREADY_RECORDED` | 409 | hide the fee action |
| `LEARNER_PERMIT_ALREADY_RECORDED` | 409 | a retry asked for a new fee: use the fee action |
| `CONCURRENT_MODIFICATION` | 409 | reload the permit and reapply |
| `APPLICATION_PRICE_REVISION_CONFLICT` | 409 | reload finances |
| `APPLICATION_NOT_OPEN` | 409 | the application is closed |
| `LEARNER_PERMIT_HAS_RECORDS` | 409 | (Stages determination) void or correct permits first |

---

## 3. UI (Stages accordion, `LEARNER_PERMIT` item)

- **Collapsed:** the stage list item now carries `learnerPermit` (the summary above). Show
  `summaryCode`, "2 of 3 classes covered", and attention chips (Expired, Not yet valid, Invalidated,
  Needs reconfirmation, Learner period unconfirmed).
- **Expanded:** load the overview.
  - **Per-class table:** class, coverage, validity, window, learner period (with "Unconfirmed →
    Confirm" action), waiting end, earliest practical test date (labelled "earliest by age and
    waiting period; not a booking"), conditions.
  - **Date preview:** a date picker re-fetches `?date=`.
  - **Permits:** cards (current first), entitlements, copy (View → signed URL), history timeline.
  - **Actions by capability:** Record permit, Add class, Replace/Extend/Reissue, Attach copy,
    Add fee, Correct, Record official cancellation, Void.
- **Recording form:** class checkboxes (ACTIVE classes without current coverage), a per-class
  issue date defaulting to the permit date, optional upload. On
  `LEARNER_PERMIT_RECONCILIATION_REQUIRED`, show a reason dialog and resend with the same
  `requestId`.
- **Subsequent form:** pick scope and classes; ask "Does the DMT recognise the earlier learner
  period?" (Yes with date + reference → CONTINUED; New period; Not sure → UNCONFIRMED). Optional fee
  section (finance roles only).
- **Instructor view** (training screens, Chunk 14): use the minimal projection only.
