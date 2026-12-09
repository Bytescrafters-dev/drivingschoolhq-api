# Frontend plan — Tenant: Medical assessment (Chunk 10, the 10D contract)

Covers the medical stage of a licence application: appointments, results reported by the medical
authority (normally NTMI) per class, restrictions, reassessments, corrections, and how they link
to the document checklist, the stage list and the guidelines.

Read with `plans/tenant-licence-application-core.md`, `…-review-activation.md` (stages,
guidelines) and `…-documents.md` (checklist, uploads).

---

## 1. Concepts

- **We record what the authority reported; we never decide fitness.** The software categories
  below are not official NTMI wording.
- **An assessment** is one medical event of the application:
  - an appointment (optional);
  - and/or a recorded result.
  - An application can have many: reassessments, renewed certificates, corrections.
- **Outcomes are per class**: `FIT`, `FIT_WITH_RESTRICTIONS`, `NOT_FIT`,
  `FURTHER_ASSESSMENT_REQUIRED`, `UNKNOWN`. There is **no overall outcome**; show the per-class
  results (e.g. "Fit: A, B · Not fit: C").
- **A class that wasn't assessed is "not covered"**, never "not fit".
- **Current result per class:** the backend picks, for each current (not withdrawn) class, the
  latest recorded result by assessment date. A reassessment of B leaves A's result in place. Two
  different results on the same date are flagged as a conflict.
- **A class added or re-added by an amendment** counts only results recorded after that: a
  re-added class never brings back its old result. Record its coverage again.
- **History is never rewritten:**
  - a recorded result is final;
  - mistakes are fixed with a **correction**, a new record that replaces the old one, which stays
    visible as "superseded";
  - cancelled appointments stay in the list.
- **The medical stage's progress is derived, never set by hand.** There is no "mark complete"
  button.
- **Unsuccessful results never close the application.** If the customer drops an unfit class,
  withdraw it through the class amendment (core finances doc). The stage then completes for the
  remaining classes, and the history still shows the result.
- **Open on drafts too:** DRAFT, ACTIVE and ON_HOLD can be changed; closed applications are
  read-only (`409 INVALID_APPLICATION_TRANSITION`).

### Permissions

| Action | Permission | Roles |
|---|---|---|
| Medical details and history (`GET …/medical-assessments`) | `MEDICAL_ASSESSMENTS_VIEW` | Owner, Admin, Branch Manager, Front Desk |
| Schedule, edit, attend, record, cancel, correct | `MEDICAL_ASSESSMENTS_MANAGE` | same |
| Stage summary (in `GET …/stages`) | `APPLICATIONS_VIEW` | everyone (instructors, accountants) |

- Instructors and accountants only get a reduced stage summary (§2): progress, uncovered classes
  and whether restrictions apply. They get no outcomes, reasons, certificate details, notes or
  history.
- The Student ID scan returns no medical data.
- Routes use the application's own branch (core doc §4.2). Another branch's or school's
  application → `404 APPLICATION_NOT_FOUND`. Suspended school → `403 TENANT_SUSPENDED` on writes.

---

## 2. Stage summary (collapsed accordion)

`GET /tenant/licence-applications/:id/stages`: the `MEDICAL_ASSESSMENT` item now has a `medical`
field:

```ts
medical: {
  applicability: 'REQUIRED' | 'EXEMPT' | 'CONDITIONAL';
  summaryCode: 'NO_ASSESSMENT' | 'APPOINTMENT_SCHEDULED' | 'AWAITING_RESULT'
             | 'ACTION_REQUIRED' | 'COMPLETED' | 'NOT_REQUIRED' | 'PENDING_CONFIRMATION';
  progressStatus: 'PENDING' | 'IN_PROGRESS' | 'COMPLETED';   // same as the stage's
  reasons: { code: ReasonCode; classCodes: string[] }[];     // why it isn't complete
  warnings: ('REASSESSMENT_SCHEDULED' | 'REASSESSMENT_AWAITING_RESULT')[];
  requiredClassCount: number; coveredClassCount: number; uncoveredClassCodes: string[];
  hasEffectiveRestrictions: boolean; requiresFurtherAssessment: boolean;
  hasUnresolvedAuthorityRequirement: boolean;
  nextAppointmentAt: string | null;
  certificateTiming: {
    issuedDate: string | null;                       // oldest current certificate
    indicativeLatestSubmissionDate: string | null;   // guidance from the configured guideline
    recordedExpiryDate: string | null;               // only an expiry the authority printed
  } | null;
} | null
```

- **Without `MEDICAL_ASSESSMENTS_VIEW`** (instructors, accountants), `medical` is reduced to
  `{ applicability, summaryCode, progressStatus, requiredClassCount, coveredClassCount,
  uncoveredClassCodes, hasEffectiveRestrictions, nextAppointmentAt, detailsHidden: true }`.

`ReasonCode` is one of `NO_ASSESSMENT`, `APPOINTMENT_SCHEDULED`, `AWAITING_RESULT`,
`CLASS_NOT_COVERED`, `NOT_FIT_REPORTED`, `FURTHER_ASSESSMENT_REQUIRED`, `OUTCOME_UNKNOWN`,
`RESTRICTIONS_PENDING`, `AUTHORITY_APPROVAL_PENDING` or `CONFLICTING_RESULTS`.

**Suggested short texts:**

| summaryCode | Text |
|---|---|
| NO_ASSESSMENT | "No assessment recorded" |
| APPOINTMENT_SCHEDULED | "Appointment on {nextAppointmentAt}" |
| AWAITING_RESULT | "Awaiting result" |
| ACTION_REQUIRED | the first reason: "Not fit for C", "Class B1 not covered", "Further assessment required", "Restriction details pending", "Authority approval pending", "Conflicting results: review" |
| COMPLETED | "Fit for A, B" (+ "with restrictions" badge if `hasEffectiveRestrictions`; + reassessment warning if any) |
| NOT_REQUIRED | "Not required for this application" (muted; doesn't count against progress) |
| PENDING_CONFIRMATION | "Confirm with the DMT whether a medical is needed" (existing determination controls) |

- `indicativeLatestSubmissionDate` is **guidance** ("submit to the DMT by…"), never an expiry.
  The full check is the `MEDICAL_RECENCY` guideline on the Guidelines screen.

---

## 3. Medical details (expanded accordion)

`GET /tenant/licence-applications/:id/medical-assessments`. Fetch it when the accordion opens;
every write below returns this same shape.

```ts
{
  summary: {
    ...the stage summary above (applicability null if the type has no medical stage),
    classes: {                       // current classes, in catalogue order
      applicationVehicleClassId: string; code: string; conflict: boolean;
      current: {
        assessmentId: string; outcome: Outcome; assessmentDate: string;
        certificateIssuedDate: string | null; certificateExpiryDate: string | null;
        restrictionDetailsPending: boolean;
        restrictions: { id; restrictionType; appliesTo: 'CLASS' | 'ALL';
                        instructions: string | null; authorityReference: string | null }[];
      } | null;                      // null = not covered
    }[];
  };
  assessments: Assessment[];         // newest first
}

Assessment = {
  id: string;
  status: 'SCHEDULED' | 'PENDING_RESULT' | 'RESULT_RECORDED' | 'CANCELLED';
  appointment: { scheduledAt: string; appointmentReference: string | null } | null;
  provider: string | null; location: string | null;
  assessmentDate: string | null;
  certificate: { number: string | null; issuedDate: string | null; expiryDate: string | null;
                 file: { fileId; fileName; contentType; sizeBytes } | null };
  classResults: { applicationVehicleClassId; code; name; classStatus: 'ACTIVE' | 'WITHDRAWN';
                  outcome: Outcome; notes: string | null }[];
  restrictions: { id; applicationVehicleClassId: string | null; restrictionType;
                  instructions; authorityReference }[];
  restrictionDetailsPending: boolean;
  notes: string | null;
  correction: { supersedesAssessmentId: string; reason: string } | null;   // this record corrects another
  supersededByAssessmentId: string | null;                                // this record was corrected
  createdBy: { id; fullName }; createdAt: string;
  result: { recordedAt: string; recordedBy: { id; fullName } } | null;
  cancellation: { at; by: { id; fullName }; reason } | null;
  history: { id; kind: 'SCHEDULED' | 'RESCHEDULED' | 'DETAILS_UPDATED' | 'MARKED_ATTENDED'
                     | 'RESULT_RECORDED' | 'CANCELLED' | 'CORRECTED';
             scheduledAt: string | null; notes: string | null; actor: { id; fullName }; createdAt }[];
}
```

- `GET …/medical-assessments/:assessmentId` returns one `Assessment`.
- Show superseded records muted, with "Corrected on … : {reason}".
- To show a certificate scan, use the documents scan link (`GET …/documents/:documentId/file`)
  for the checklist's current copy.

---

## 4. Actions

All are under `/tenant/licence-applications/:id/medical-assessments`. `requestId` is a fresh
UUID per form submission: a retry with the same id changes nothing. Reusing an id for something
else → `409 REQUEST_ID_REUSED`.

| Action | Route | Body |
|---|---|---|
| Schedule appointment | `POST /` → 201 | `{ requestId, scheduledAt (ISO date-time), appointmentReference?, provider?, location?, notes? }` |
| Edit / reschedule | `PATCH /:assessmentId` | any of `scheduledAt, appointmentReference, provider, location, notes` (`null` clears the text fields; the time can't be cleared: cancel instead) |
| Mark attended (awaiting result) | `POST /:assessmentId/mark-attended` | — |
| Record result of an appointment | `POST /:assessmentId/record-result` | **Result** |
| Record an assessment that already happened | `POST /completed` → 201 | **Result** + `requestId` |
| Cancel appointment / pending | `POST /:assessmentId/cancel` | `{ reason }` |
| Correct a recorded result | `POST /:assessmentId/correct` → 201 | **Result** + `requestId`, `reason` |

**Result** (one form for outcome, classes, restrictions and the checklist):

```ts
{
  assessmentDate: 'YYYY-MM-DD';            // required, not in the future
  provider?: string;  location?: string;   // suggest "NTMI"
  certificateNumber?: string;
  certificateIssuedDate?: 'YYYY-MM-DD';    // not in the future
  certificateExpiryDate?: 'YYYY-MM-DD';    // only if printed; ≥ issue date
  classResults: { applicationVehicleClassId: string; outcome: Outcome; notes?: string }[]; // 1..20
  restrictions?: { applicationVehicleClassId?: string | null;   // omitted = all covered classes
                   restrictionType: RestrictionType; instructions?: string; authorityReference?: string }[];
  restrictionDetailsPending?: boolean;     // "fit with restrictions", details to follow
  notes?: string;                          // operational only, no diagnoses
  documentCollection?: { markCollected: true; notes?: string };  // also tick the checklist item
  certificateFileId?: string;              // an APPLICATION_DOCUMENT upload (documents doc §4)
}
```

- `RestrictionType` is one of: `CORRECTIVE_LENSES_REQUIRED`, `HEARING_ASSISTANCE_REQUIRED`,
  `AUTOMATIC_TRANSMISSION_ONLY`, `ADAPTED_VEHICLE_REQUIRED`, `APPLICANT_OWNED_VEHICLE_REQUIRED`,
  `FURTHER_AUTHORITY_APPROVAL_REQUIRED`, `OTHER` (needs instructions).
- **Class selection:** default the checkboxes to the current classes, but staff must confirm what
  the certificate actually covers. Offer "same outcome for all selected", then per-class
  overrides.
- **Restrictions:**
  - only for classes reported `FIT_WITH_RESTRICTIONS`;
  - each such class needs a restriction, or tick "details pending";
  - **never pre-fill restrictions from the customer's driving conditions.**
- **Checklist:**
  - recording a result **does not** tick the certificate unless `documentCollection` is sent (a
    "Certificate collected" checkbox, unticked by default);
  - `certificateFileId` (optional) becomes the checklist's current copy **and** is linked to this
    assessment, so an older scan is never shown as proof of a newer result;
  - collecting the certificate alone never completes the stage.

### Errors

| Status | Code | When |
|---|---|---|
| 400 | `MEDICAL_ASSESSMENT_DATE_IN_FUTURE`, `CERTIFICATE_ISSUE_DATE_IN_FUTURE`, `CERTIFICATE_DATES_INVALID`, `INVALID_DATE` | dates |
| 400 | `DUPLICATE_VEHICLE_CLASS`, `DUPLICATE_MEDICAL_RESTRICTION` | listed twice |
| 400 | `MEDICAL_RESTRICTIONS_REQUIRED` | a "fit with restrictions" class without restrictions or "details pending" |
| 400 | `MEDICAL_RESTRICTION_OUTCOME_MISMATCH`, `MEDICAL_RESTRICTION_CLASS_NOT_COVERED`, `MEDICAL_RESTRICTION_INSTRUCTIONS_REQUIRED` | restriction rules |
| 400 | `MEDICAL_APPOINTMENT_TIME_REQUIRED` | `scheduledAt: null` in PATCH |
| 400 | `REASON_REQUIRED`, `VALIDATION_FAILED` | input |
| 404 | `APPLICATION_VEHICLE_CLASS_NOT_FOUND` | class not on this application |
| 409 | `VEHICLE_CLASS_NOT_ACTIVE` | withdrawn class |
| 404 | `MEDICAL_ASSESSMENT_NOT_FOUND` | not this application's assessment |
| 409 | `MEDICAL_ASSESSMENT_NOT_EDITABLE`, `MEDICAL_ASSESSMENT_NOT_SCHEDULED`, `MEDICAL_RESULT_ALREADY_FINAL`, `MEDICAL_ASSESSMENT_NOT_CANCELLABLE`, `MEDICAL_RESULT_NOT_RECORDED` | wrong status for the action |
| 409 | `MEDICAL_RESULT_ALREADY_CORRECTED` | correct the newer record instead |
| 409 | `MEDICAL_DOCUMENT_NOT_CONFIGURED` | collection/scan asked but the type has no medical certificate item |
| 400/404/409 | `FILE_TYPE_MISMATCH`, `FILE_NOT_FOUND`, `FILE_NOT_UPLOADED`, `FILE_ALREADY_USED` | upload (documents doc) |
| 409 | `INVALID_APPLICATION_TRANSITION`, `BRANCH_CLOSED` | closed application / closed branch |

---

## 5. Guidelines

- The `MEDICAL_RECENCY` guideline (`MAXIMUM_MEDICAL_CERTIFICATE_AGE`) now uses the recorded
  certificates.
- **Outcomes:**
  - no result yet → `NOT_YET_APPLICABLE`;
  - some classes or the issue date missing → `UNKNOWN`;
  - **no DMT application date yet → `UNKNOWN`** (it never checks against today, so it doesn't
    change by itself);
  - otherwise `MET` / `NOT_MET` against the DMT application date, with the configured months
    (calendar months) and any recorded expiry.
- `observed` has `certificateIssuedDate`, `indicativeLatestSubmissionDate`,
  `recordedExpiryDate`.
- Recording or correcting a result makes **only that guideline's** acknowledgement `STALE`; ask
  staff to review it again. The rest stay current.

---

## 6. Suggested UI (Stages tab, no new sidebar item or tab)

- **Stage list:** an accordion item per stage from `GET …/stages` (backend order); several can be
  open at once.
  - Medical: header = label + applicability badge + `summaryCode` text + warning icons.
  - Exempt: muted.
  - Conditional: the existing determination controls.
  - Stages without an implemented module: read-only placeholder.
- **Expanded medical:**
  - per-class current results (with restriction chips and instructions);
  - the appointment card;
  - the certificate (number, dates, scan link via the documents tab item);
  - timing hint;
  - history list.
  - Buttons by status: "Schedule", "Record result", "Record past assessment", "Mark attended",
    "Reschedule", "Cancel", "Correct".
  - Long forms go in a Dialog or Sheet.
- **After a write, invalidate:** medical details, stages, documents (when
  collection or a scan was sent), eligibility/guidelines, application detail.
- **Hide actions** without `MEDICAL_ASSESSMENTS_MANAGE`, and all actions on closed applications.
  The backend still enforces both.
