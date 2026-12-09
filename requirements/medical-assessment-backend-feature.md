# Chunk 10 — Medical Assessment

## Backend Implementation Brief for `backend-dev`

**Project:** DrivingSchoolHQ — NestJS backend API  
**Prerequisite:** Chunks 9A–9F completed (as reported by the project owner).  
**Scope:** Medical assessment tracking, certificate details, class coverage, restrictions, reassessment history, and integration with existing licence application workflows.

---

## 1. Instructions to the implementation agent

- Read the root `AGENT.md` / `CLAUDE.md`, relevant project documentation, and the existing implementation before proposing schema or API changes.
- Use the applicable skills: `backend-architecture`, `prisma-repositories`, `multi-tenancy-security`, `driving-school-domain`, `platform-saas`, `backend-testing`, and `backend-verification`.
- Follow the existing modular-monolith architecture: controller → service → repository interface/DI token → repository implementation → Prisma → PostgreSQL.
- Use the `architecture-reviewer` agent for material schema, security, transaction, or cross-module changes.
- Inspect the actual names and behaviours of the completed Chunk 9 entities, services, enums, permissions, audit and upload infrastructure. Names and API paths in this brief are conceptual unless already established in the repository.
- Do not reimplement Chunks 9A–9F. Extend the existing application, stage, eligibility, document and financial closure services through their established interfaces.
- Implement incrementally in Chunks 10A–10C. Chunk 10D is a frontend implementation contract; implement only its supporting backend read models in this repository unless explicitly instructed to work on the tenant frontend.
- Identify any conflicts between this brief and the current implementation before changing shared contracts. Avoid unrelated refactors.

## 2. Goal and boundaries

The driving school tracks a medical assessment performed by an external medical authority, normally the National Transport Medical Institute (NTMI). DrivingSchoolHQ is not a clinical examination system and does not issue medical clearance.

Support:

- Optional medical appointment information.
- Recording an assessment that has already occurred, without a prior appointment record.
- Certificate metadata and reported outcomes.
- One or more assessment records per licence application.
- Assessment coverage and outcomes for requested vehicle classes.
- Officially reported driving restrictions and special assessment requirements.
- Integration with the application's existing medical document checklist, with optional digital copies.
- Evaluation of existing versioned eligibility guidelines using medical data.
- Derived medical-stage progress and reasons why requirements are not yet satisfied.
- Historical accuracy, tenant isolation, branch authorization, RBAC and auditability.

Do not diagnose applicants, calculate medical fitness from clinical measurements, or treat a staff acknowledgement as official clearance. Do not hardcode new Sri Lankan regulatory rules. Reuse the published application configuration version pinned to the application; unresolved legal/medical requirements must remain explicitly unresolved.

---

## 3. Existing domain dependencies

Chunk 9 established the following concepts (inspect actual implementations):

- `LicenceApplication`, tenant and operational branch ownership, lifecycle and application-specific QR identity.
- `ApplicantSnapshot`, including the application-time photo and driving-related conditions.
- `ApplicationVehicleClass`, including class addition/withdrawal history and financial amendments.
- Versioned global application types, stage applicability and eligibility rules.
- `ApplicationStage` instances and eligibility acknowledgements.
- Application document requirements with collected/not collected tracking and at most one optional uploaded copy per requirement.
- Package price revisions, payments, financial closure and outstanding balance handling.

Medical assessment must attach to this foundation, not introduce a parallel application lifecycle, document vault, eligibility engine or financial subsystem.

```text
LicenceApplication
├── ApplicantSnapshot
├── ApplicationVehicleClass[]
├── ApplicationStage (MEDICAL_ASSESSMENT)
├── ApplicationDocumentRequirement (medical certificate)
├── MedicalAssessment[]
│   ├── MedicalAssessmentVehicleClass[]
│   └── MedicalAssessmentRestriction[]
└── Existing eligibility rules / acknowledgements
```

## 4. Medical assessment ownership and history

- `MedicalAssessment` belongs to a specific `LicenceApplication`, not directly to `Customer`.
- A customer may have different medical outcomes in different applications.
- One application can have multiple assessments, including unsuccessful assessments, reassessments and renewed/revised certificates.
- Keep prior assessments and their class coverage/restrictions. Do not overwrite an old result with a new assessment.
- Use the application's branch as the operational scope. Add a separate historical branch field only if existing audit/reporting conventions require it.
- Do not duplicate applicant identity or store permanent medical status on `Customer`.
- Customer driving-condition flags and the application snapshot describe reported needs; they do not establish medical clearance or official restrictions.

## 5. Chunk 10A — Medical assessment core

### 5.1 Conceptual entity

```ts
MedicalAssessment {
  id
  tenantId
  applicationId
  scheduledAt?
  appointmentReference?
  assessmentDate?
  assessmentProvider?
  assessmentLocation?
  certificateNumber?
  certificateIssuedDate?
  certificateExpiryDate?
  status
  outcome?
  notes?
  recordedByUserId
  recordedAt
  resultRecordedByUserId?
  resultRecordedAt?
  createdAt
  updatedAt
}
```

- Adapt field names and actor references to existing conventions.
- Store date-only fields as date-only values according to project conventions; use timezone-aware timestamps for appointments and audit events. Use Asia/Colombo for local business date interpretation where appropriate.
- Certificate number, appointment reference, location and explicit certificate expiry are optional unless a confirmed requirement in the existing configuration says otherwise.
- NTMI can be a default provider suggestion. Do not present a staff-entered provider name as independent verification of authenticity.
- Derive staff identity from authenticated context, not a user-supplied actor ID.
- Keep notes minimal and operational. Do not collect detailed diagnoses, laboratory results, treatment history or clinical examination data.

### 5.2 Administrative status versus medical outcome

Suggested administrative statuses:

```text
SCHEDULED
PENDING_RESULT
RESULT_RECORDED
CANCELLED
```

Suggested reported outcomes:

```text
FIT
FIT_WITH_RESTRICTIONS
NOT_FIT
FURTHER_ASSESSMENT_REQUIRED
UNKNOWN
```

These are internal software categories, not a verified list of official NTMI certificate wording.

- A recorded result is not necessarily a successful result.
- `RESULT_RECORDED + NOT_FIT` is valid.
- `UNKNOWN` or `FURTHER_ASSESSMENT_REQUIRED` must never imply clearance.
- Separate the administrative state from the result.
- For mixed class outcomes, do not introduce a misleading overall `FIT` result. Derive a class-level summary; if the official overall outcome is separately recorded, clearly distinguish it from derived coverage.

### 5.3 Supported operations

1. Schedule an assessment (optional coordination record; no external booking action).
2. Amend/reschedule a pending appointment with audit history.
3. Mark an attended assessment as awaiting a result.
4. Record the result of a scheduled/pending assessment.
5. Record an already completed assessment directly, without creating a dummy appointment.
6. Record a further assessment or replacement certificate as a new assessment record.
7. Cancel an outstanding assessment appointment/record where permitted.
8. Read current effective assessment information and historical records.

Do not treat cancellation of an appointment as cancellation of the licence application. Do not use cancellation to erase a previously recorded medical outcome. Corrections to recorded outcomes must be explicit, authorized and audited; preserve the original result through the project's established revision/supersession mechanism.

### 5.4 Validation

- Require an assessment date and an explicit outcome when recording a result; an unknown outcome is allowed but does not satisfy the medical stage.
- Require a scheduled date for a scheduled assessment.
- Do not record a completed assessment/result against a future assessment date.
- Validate logical certificate dates, including expiry not preceding issue. Do not impose unconfirmed relationships between assessment date and issue date beyond what the business can reliably validate.
- If certificate details are missing, distinguish incomplete information from a confirmed invalid certificate.
- Validate permissible status transitions centrally.
- Permit recording on open applications according to existing lifecycle rules. Finalized applications are read-only for ordinary operations; use an existing authorized correction mechanism if one is available.
- Do not enable operational processing on drafts contrary to the existing application lifecycle. Decide explicitly whether drafts may capture preliminary medical metadata; do not mark a draft medically cleared merely because a record was entered.

---

## 6. Chunk 10B — Class coverage and restrictions

### 6.1 Assessment coverage per requested class

An application may request several vehicle classes, and a medical result may not cover all of them.

```ts
MedicalAssessmentVehicleClass {
  id
  tenantId
  medicalAssessmentId
  applicationVehicleClassId
  outcome
  notes?
  createdAt
  updatedAt
}
```

- Reference the actual `ApplicationVehicleClass` record, not an arbitrary global class ID.
- Validate that the class belongs to the same application and tenant.
- Enforce uniqueness of the assessment/class pair.
- Allow staff to record one common outcome for several explicitly selected classes in a single request.
- Frontend may default to all currently requested classes, but staff must confirm coverage. Do not infer that an assessment covers a class merely because it is in the application.
- Represent an unassessed class as no applicable coverage record (or an explicit unassessed state if existing conventions require it); do not conflate it with `NOT_FIT`.
- Retain coverage for withdrawn classes for historical purposes, but exclude them from current required coverage/progress.

Example:

| Requested class | Reported outcome |
|---|---|
| C1 | FIT |
| C | FURTHER_ASSESSMENT_REQUIRED |
| D | Not assessed |

The medical stage is not satisfied while an applicable requested class lacks satisfactory coverage.

### 6.2 Current effective assessment per class

- Resolve the current accepted result for each active requested class, rather than blindly using the most recently created assessment for the whole application.
- A later assessment for C must not silently erase valid coverage for C1 if it did not assess C1.
- A newer authoritative adverse result or superseding assessment must not be ignored in favour of an older favourable result for the same class.
- An appointment or pending result is not itself a replacement certificate. If a referral or pending reassessment explicitly makes previous clearance uncertain, surface that uncertainty rather than continuing to report unqualified clearance.
- Use explicit assessment dates and supersession/correction information where available; use a deterministic tie-breaker and do not rely solely on insertion time for backdated records.
- Document and test the current-result selection policy. For conflicting or ambiguous records, flag for review rather than inventing a medical determination.
- Current coverage is a derived view; historical records remain unchanged.

### 6.3 Reported driving restrictions

```ts
MedicalAssessmentRestriction {
  id
  tenantId
  medicalAssessmentId
  applicationVehicleClassId?
  restrictionType
  instructions?
  authorityReference?
  createdAt
  updatedAt
}
```

Suggested supported software restriction types:

```text
CORRECTIVE_LENSES_REQUIRED
HEARING_ASSISTANCE_REQUIRED
AUTOMATIC_TRANSMISSION_ONLY
ADAPTED_VEHICLE_REQUIRED
APPLICANT_OWNED_VEHICLE_REQUIRED
FURTHER_AUTHORITY_APPROVAL_REQUIRED
OTHER
```

- These are operational categories, not official DMT restriction codes. Do not seed them as statutory codes or infer them from disability flags.
- Store restrictions as reported by the medical authority or DMT, including minimal instructions and authority/reference information when available.
- A null class reference indicates the restriction applies to the covered classes of that assessment generally; a class-specific restriction must reference a class covered by that assessment.
- `OTHER` requires meaningful instructions so downstream users understand the operational restriction.
- A `FIT_WITH_RESTRICTIONS` result must have sufficient reported restriction information or explicitly identify that details are pending. Do not display it as unrestricted fitness.
- Resolve effective restrictions from current applicable assessment coverage and preserve historical restrictions.
- Do not automatically apply an applicant-owned/adapted vehicle requirement solely because the customer reports hearing impairment, monocular vision or physical disability.
- Do not build `CustomerVehicle` / `ApplicantVehicle` now. Future practical training and test modules will consume these restrictions and record appropriate vehicles separately.
- An unresolved requirement for further authority approval must remain visible and must not be presented as unconditional clearance.

---

## 7. Chunk 10C — Existing document checklist integration

The medical assessment is structured operational information. The document checklist records whether staff collected a certificate and optionally uploaded a copy.

```text
MedicalAssessment
  → dates, outcome, coverage, restrictions

ApplicationDocumentRequirement (medical certificate)
  → isCollected, collectedAt, collectedBy, uploadedFileId?
```

- Reuse the existing document requirement identified by its stable type/code and application configuration, not its display label.
- Do not create a new customer document store, independent medical file-upload pipeline, or verification status.
- Do not require a digital copy for an assessment or document collection.
- A collected certificate does not mean `FIT` or medical-stage completion.
- Recording an outcome does not silently mark the document collected. Allow an explicit optional collection action in the same request/form using the existing document service.
- A digital upload and collection status remain independent according to Chunk 9E behaviour.
- Maintain at most one current uploaded copy per document requirement, as already agreed.
- On reassessment, staff may update the existing checklist to reflect collection of the new certificate and optionally replace the copy. Make the evidence association explicit when possible; do not imply an old uploaded certificate proves a newer assessment.
- Keep assessment certificate metadata and any retained immutable file reference needed to identify historical evidence. Reuse existing file references rather than physically duplicating documents. Preserve references according to the existing retention policy; do not mandate keeping every optional soft copy indefinitely.
- If multiple class-specific assessments share one checklist requirement, the single current copy is not proof of every assessment. Use certificate metadata and class coverage as the structured source of truth.
- If the pinned application configuration does not contain a medical document requirement, do not silently generate an unconfigured mandatory requirement. Follow existing configuration/extra-document conventions and surface the missing association if relevant.
- Use private storage, same-tenant file validation, authorized temporary access URLs and existing upload limits/validation. Never expose permanent public medical document URLs.

---

## 8. Eligibility rule integration and certificate timing

Reuse the existing versioned eligibility evaluator from Chunk 9D, especially the existing `MAXIMUM_MEDICAL_CERTIFICATE_AGE` rule or its actual equivalent.

- Supply certificate issue date, any officially recorded expiry date, relevant class coverage and the appropriate evaluation date to the existing evaluator.
- Use the rule parameters and evaluation point from the application's pinned published configuration version.
- Do not hardcode a six-month threshold in the medical module. The initial configured guideline may use six calendar months at the applicable DMT submission point.
- Distinguish school registration date, actual/planned DMT application date, certificate issue date and any explicit official expiry date.
- Use calendar arithmetic, not an approximation such as 180 days. Reuse existing date utilities and boundary conventions.
- If the evaluation date or certificate issue date is unavailable, return `UNKNOWN` or the existing appropriate unresolved result; do not fabricate dates.
- A certificate-age guideline for DMT submission is not automatically a universal expiry date for every later training activity.
- Do not automatically expire or reject the entire application six months after issuance.
- Keep the actual recorded expiry separate from any indicative latest submission date calculated by a rule.
- Reevaluate affected rules when relevant certificate information, evaluation dates or class coverage changes.
- Apply existing acknowledgement invalidation/supersession rules only to affected acknowledgements. Preserve previous evaluations and staff acknowledgements.
- Eligibility guidelines remain advisory during school registration. An acknowledgement is not medical approval, and it does not satisfy missing coverage or permit unsafe/unauthorized driving or official tests.
- Future training and test modules must make their own relevant readiness checks using the existing authority information and rules; this chunk must not implement those workflows.

Example:

```text
Certificate issued: 2026-12-09
Configured submission-age guideline: 6 calendar months
Indicative latest submission date: 2027-06-09
Actual official certificate expiry: not recorded
```

The indicative date is derived guidance, not an invented expiry date.

---

## 9. Integration with ApplicationStage

- Use the existing `MEDICAL_ASSESSMENT` stage instance and applicability configuration.
- Do not add a second `medicalStatus` truth to `LicenceApplication` or `Customer`.
- Medical progress should be derived from medical records. If the existing stage model persists progress, synchronize it through the existing stage service transactionally; do not create independent mutable progress fields.
- Do not expose a generic manual complete-stage action that can bypass the required medical evidence/coverage.
- Preserve the distinction between configured applicability and actual progress.
- Do not silently convert `CONDITIONAL` to `EXEMPT` or `REQUIRED`; reuse the existing conditional-stage confirmation flow.
- Exempt stages do not require an assessment and should not count against application progress. Do not create a medical clearance result for an exempt stage.

Suggested stage summary mapping (adapt to actual status enum):

| Situation | Stage progress / derived summary |
|---|---|
| Required stage, no assessment | Pending |
| Appointment scheduled | Pending or in progress; appointment scheduled |
| Result pending | In progress; awaiting result |
| Further assessment needed | In progress; action required |
| Reported not fit | Action required; not medically cleared |
| Missing coverage for requested class | Action required; incomplete coverage |
| Fit with unresolved restrictions/authority approval | Action required; restrictions pending |
| Applicable class coverage and medical requirements satisfied | Completed, with applicable restrictions clearly displayed |
| Exempt | Exempt / not required, not an artificial successful result |
| Conditional, unresolved | Pending confirmation |

- Do not unnecessarily add medical-specific values to the shared stage status enum. Expose medical-specific reason codes and summaries separately.
- Stage completion means the recorded medical-stage requirements are satisfied according to the configured workflow. It does not certify legal eligibility independently of the authorities.
- Distinguish completion of the recording process from readiness for a specific DMT submission or future test. An advisory timing warning may coexist with a recorded assessment; do not claim readiness when a relevant requirement is unresolved or unmet.
- Recalculate progress after result recording/correction, relevant coverage changes, class amendments and applicable stage-configuration resolution.
- Use the existing application progress service to update overall summaries. Do not assume all stages execute sequentially; theory training and administrative work can overlap where permitted.

## 10. Class amendments and reassessment

Chunk 9C already supports adding and withdrawing vehicle classes with package-price revisions and financial history.

- Reuse the existing class amendment service; do not bypass or duplicate its financial operations.
- When a class is added, assess coverage for the new active `ApplicationVehicleClass`. If no applicable reported medical coverage exists, expose the gap and recalculate stage progress. Do not automatically copy the old assessment result.
- When a class is withdrawn, retain previous assessment/coverage/restriction rows and exclude withdrawn classes from current required coverage.
- A class amendment must not erase assessment history, mutate the applicant snapshot silently, or change package pricing as a side effect of medical result recording.
- If a class is later re-added, follow the existing class identity/amendment semantics. Require explicit confirmation of coverage where it cannot be reliably linked to the new active class record.
- Reevaluate affected class-specific eligibility rules and acknowledgements through existing services.
- Coordinate class changes and medical updates transactionally or with the project's reliable synchronization mechanism so stale completion is not left behind.

Example:

```text
Application classes: A, B
Medical coverage: A = FIT, B = FIT
Medical stage: completed

Customer adds B1 via existing class amendment workflow
Medical coverage for B1: not established
Medical stage: action required / incomplete coverage

Staff records authority-confirmed coverage for B1
Medical stage: recomputed
```

## 11. Unsuccessful assessments and application closure

- `NOT_FIT`, further assessment required or missing information must not automatically set the entire application to `REJECTED`, `CANCELLED` or `ABANDONED`.
- Keep the application open while staff coordinate reassessment or authority review, according to the existing application lifecycle.
- Staff may use the existing hold/finalization workflows where appropriate.
- Do not allow an unsuccessful/unresolved result to be represented as medical clearance.
- If an authorized user finalizes or abandons the application, use the existing application closure and financial closure flow from Chunk 9C. Preserve outstanding balances, reasons, staff attribution, refunds/waivers where applicable.
- Medical outcome changes must not automatically waive fees, issue refunds or alter the package amount.
- Do not implement a separate appeal-management module; minimal operational follow-up notes and new assessment records are sufficient for this chunk.

---

## 12. API contracts (conceptual)

Follow existing resource naming and DTO conventions. Nested application routes are preferred unless the project has a consistent alternative.

```http
GET    /tenant/licence-applications/:applicationId/medical-assessments
GET    /tenant/licence-applications/:applicationId/medical-assessments/:assessmentId
POST   /tenant/licence-applications/:applicationId/medical-assessments
PATCH  /tenant/licence-applications/:applicationId/medical-assessments/:assessmentId
POST   /tenant/licence-applications/:applicationId/medical-assessments/:assessmentId/record-result
POST   /tenant/licence-applications/:applicationId/medical-assessments/:assessmentId/cancel
```

- Creation supports an optional scheduled assessment or an already conducted assessment. Choose explicit DTO variants/actions consistent with existing conventions.
- Restrict ordinary PATCH to permitted pending-record fields. Recorded results require explicit audited correction or new assessment semantics.
- Prefer one result-recording command for outcome, class coverage, restrictions and optional document collection update.
- Do not allow arbitrary client-set stage completion, tenant IDs, actor IDs, financial fields or lifecycle transitions through these DTOs.
- Expose paginated or bounded history reads, with deterministic sorting.
- Use existing error response conventions and return actionable domain errors without exposing raw database exceptions.

### 12.1 Illustrative record-result payload

```json
{
  "assessmentDate": "2026-12-09",
  "assessmentProvider": "NTMI",
  "certificateNumber": "MED-001234",
  "certificateIssuedDate": "2026-12-09",
  "outcome": "FIT_WITH_RESTRICTIONS",
  "classResults": [
    { "applicationVehicleClassId": "class-a-record-id", "outcome": "FIT" },
    { "applicationVehicleClassId": "class-b-record-id", "outcome": "FIT_WITH_RESTRICTIONS" }
  ],
  "restrictions": [
    {
      "applicationVehicleClassId": "class-b-record-id",
      "restrictionType": "AUTOMATIC_TRANSMISSION_ONLY",
      "instructions": "As stated in the authority's assessment"
    }
  ],
  "documentCollection": { "markCollected": true },
  "notes": "Reported outcome recorded from certificate."
}
```

This is illustrative, not a fixed contract. If mixed outcomes are supported, validate consistency of any separately entered overall result and the class results. Derive the document requirement and staff attribution server-side. Use the existing upload flow for an optional file reference.

### 12.2 Lightweight stage summary read model

The existing application stages read endpoint should expose sufficient summary data for a collapsed medical accordion without loading all medical records.

Potential fields:

```text
stageId
stageType
applicability
progressStatus
summary / summaryCode
currentOutcomeSummary
coveredClassCount
requiredClassCount
uncoveredClassCodes
hasEffectiveRestrictions
requiresFurtherAssessment
hasUnresolvedAuthorityRequirement
nextAppointmentAt?
certificateTimingSummary?
allowedActions[] (if established by existing API conventions)
```

- Return only information authorized for the caller.
- Detailed current assessment, coverage, certificate metadata, restrictions, history and document metadata should be available through the stage-specific detail endpoint/read model.
- Do not return full medical histories in general application list endpoints or QR lookup responses.
- Avoid N+1 queries when constructing the stage summary.

---

## 13. Tenant isolation, branch authorization and RBAC

- Reuse existing tenant authentication and `TenantAccess` enforcement.
- Use trusted `X-Branch-Id` context wherever required by existing branch-scoped application operations.
- Resolve and authorize the parent application before reading or mutating any assessment.
- Validate assessment, class, restriction, document and file references against the same tenant and parent application. A valid ID from another application is not sufficient authorization.
- All repository methods must apply required tenant/branch filters. Do not rely on frontend filtering.
- Follow existing rules for privileged cross-branch access; ordinary staff must not obtain another branch's restricted application records through nested identifiers.
- Follow existing suspended-tenant and finalized-application access rules.
- Use project-standard permissions. Suggested capability names, if granular RBAC is appropriate:

```text
MEDICAL_ASSESSMENT_READ
MEDICAL_ASSESSMENT_CREATE
MEDICAL_ASSESSMENT_UPDATE
MEDICAL_ASSESSMENT_RECORD_RESULT
MEDICAL_ASSESSMENT_CANCEL
MEDICAL_ASSESSMENT_CORRECT_RESULT
```

- Do not unnecessarily introduce six permissions if existing conventions use fewer. Distinguish sensitive medical read access from general application access if necessary.
- Instructors using the application QR should only receive necessary operational restrictions and readiness information, subject to existing instructor/branch/application authorization. Possession of a QR is not authorization.
- Do not expose clinical notes, complete medical histories or medical documents in ordinary instructor lookup.
- Do not return sensitive details in unauthorized conflict or not-found responses.

## 14. Privacy and audit

- Record only information necessary for driving-school operations.
- Audit appointment scheduling/rescheduling/cancellation, result recording, corrections, class coverage changes, restriction changes and document collection/file-reference changes.
- Include authenticated actor, tenant, application, assessment, action time and meaningful change metadata according to existing audit conventions.
- Preserve historical outcomes and correction reasons; do not log full medical document contents or unnecessary sensitive personal information in generic audit/log streams.
- Apply existing retention, deletion, file access and redaction policies. Avoid accidental exposure through debug logging, exception messages or public endpoints.
- Do not introduce a separate audit framework.

## 15. Persistence, transactions and concurrency

- Use repository interfaces and existing Prisma conventions. Do not access Prisma directly from controllers.
- Add relational constraints for assessment ownership and unique assessment/class pairs where feasible. Ensure cross-tenant/application integrity with existing composite relation or service validation patterns.
- Consider indexes based on actual queries: tenant/application, status, scheduled date, assessment date, assessment/class pair and class coverage lookup.
- Prefer normalized relations for class results and restrictions rather than a single opaque JSON medical payload.
- Use a transaction for result recording, coverage/restrictions, explicitly requested document collection changes, stage progress synchronization and related audit/eligibility invalidation where the existing architecture supports it.
- If an existing service performs post-commit asynchronous work, use its established reliable mechanism; do not claim atomicity for operations outside the transaction.
- Do not hold a database transaction open across object storage or other network operations. Validate/stage uploads via existing mechanisms and commit only authorized file references.
- Guard against concurrent result updates, duplicate submissions, stale corrections and races with class amendments or application closure. Reuse optimistic concurrency, locks or existing transaction patterns as appropriate.
- A retry must not accidentally create duplicate assessment results or duplicate history events. Follow existing idempotency conventions for commands if available.
- Keep migrations additive and compatible with existing applications. Do not fabricate assessments, outcomes or clearance for existing applications. Do not auto-mark medical stages complete simply because a certificate checklist item is collected.
- If existing applications have inconsistent stage progress, report the migration/reconciliation need and propose an explicit audited policy rather than silently rewriting history.

---

## 16. Chunk 10D — Frontend integration contract

The project owner explicitly decided:

- No medical assessment sidebar module.
- No separate Medical tab.
- Use the existing licence application details page and its **Stages** tab.
- Render each configured stage as an expandable/collapsible item (accordion).
- The medical stage is the first operational implementation of this reusable UI pattern; future stages reuse it.

The backend agent should implement the read/write APIs and types needed for this UI. Do not modify the separate Next.js tenant app from this backend task unless explicitly authorized.

### 16.1 Shared stage container

Illustrative frontend component structure (adapt to existing repository):

```text
licence-applications/components/stages/
├── application-stages.tsx
├── application-stage-card.tsx
├── stage-status-badge.tsx
└── medical-assessment/
    ├── medical-assessment-content.tsx
    ├── medical-assessment-summary.tsx
    ├── medical-assessment-form.tsx
    ├── medical-assessment-history.tsx
    └── medical-restrictions.tsx
```

- Use the existing shadcn/ui Accordion or equivalent shared component.
- Render the stages returned by the backend in configured order, not a hardcoded list of seven stages.
- Map system-defined stage types to their supported content components. Show a read-only placeholder for a future module that has not been implemented; do not expose fake completion actions.
- Allow multiple stages to be expanded simultaneously.
- Keep exempt/not-required stages visible but visually muted; show why they are not required. Exempt stages must not count against progress.
- Conditional stages display the existing applicability confirmation controls where authorized.
- The shared accordion container owns header/layout; individual stage content owns its records, forms and actions.

### 16.2 Medical collapsed view

Display:

- Stage name and applicability/progress.
- Short current summary, such as `No assessment recorded`, `Appointment scheduled`, `Awaiting result`, `Fit for A, B`, `Class C coverage missing`, or `Further assessment required`.
- Relevant actionable warning indicators (without unnecessary medical details).
- Expand/collapse control.

### 16.3 Medical expanded view

Display, as applicable:

- Current effective assessment summary and class coverage.
- Appointment details if scheduled.
- Assessment date, provider/location and certificate metadata.
- Reported outcomes and operational restrictions by class where needed.
- Existing medical document checklist collection status and optional file access.
- Configured timing/eligibility guidance and unresolved requirement warnings.
- Assessment history, including prior results and reassessments.
- Authorized actions: schedule assessment, record existing assessment, record result, record new assessment, cancel pending appointment, and explicit correction if supported.

Use a compact Dialog or Sheet for longer forms rather than embedding a large edit form inside the accordion. Default class selection to active requested classes for convenience, but require explicit confirmation of actual coverage. Support bulk common outcomes and class-specific differences.

### 16.4 Frontend data flow

- Use existing TanStack Query hooks and BFF proxy architecture (`/api/proxy/tenant/...`). No direct browser calls to the backend and no exposed auth tokens.
- Fetch lightweight stage summaries when opening the Stages tab; fetch medical detail/history when the medical accordion is expanded.
- Cache by application/tenant/branch context as appropriate to avoid stale or cross-context data.
- Invalidate/refetch relevant medical detail, stage summary, application progress, document checklist and eligibility queries after mutations.
- Render permissions and lifecycle restrictions from the backend; hiding buttons is not an authorization boundary.
- Do not fetch every future training or assessment history on the application overview page.
- Backend is authoritative for completion, current effective class coverage and eligibility evaluation.

---

## 17. Testing expectations

Add unit, integration and end-to-end tests according to existing project standards.

### Core and history

- Create an optional scheduled appointment; reschedule and cancel a pending appointment with attribution.
- Record an existing completed assessment without an appointment.
- Record a pending result and subsequently record the outcome.
- Accept optional certificate number/expiry and no digital copy.
- Reject invalid state transitions and impossible dates.
- Record FIT, FIT_WITH_RESTRICTIONS, NOT_FIT, FURTHER_ASSESSMENT_REQUIRED and UNKNOWN appropriately.
- Preserve previous assessments and explicit correction history; do not overwrite a prior result on reassessment.
- A pending or cancelled appointment does not silently replace a recorded result.
- Resolve out-of-order and class-specific reassessments deterministically; flag ambiguity.

### Class coverage and restrictions

- Record one common outcome for multiple explicitly selected classes.
- Record different outcomes across classes; missing coverage is not treated as fit.
- Reject a class from a different application or tenant and duplicate assessment/class pairs.
- Reject class-specific restrictions for classes not covered by that assessment.
- Do not infer restrictions from the customer disability flag.
- Preserve class A coverage when a new assessment concerns only class B.
- A newer superseding adverse outcome must not be ignored in favour of an older favourable result.
- Restriction details/authority approval pending does not become unrestricted clearance.
- Added class triggers coverage reevaluation; withdrawn class preserves historical records but does not count against current coverage.

### Documents and eligibility

- Mark certificate collected without any upload.
- Collection alone does not pass the medical stage.
- Record medical outcome without silently marking the document collected.
- Explicit document update reuses the existing checklist service; no duplicate requirement/file pipeline.
- Replacement certificate does not misattribute the prior uploaded copy to a newer assessment.
- Validate same-tenant file access and preserve still-referenced immutable files under existing policy.
- Evaluate configured certificate age using the pinned version and correct evaluation date.
- Test calendar month boundaries, missing inputs, explicit expiry and distinction between submission-age guideline and later training dates.
- Changing relevant medical data invalidates affected acknowledgements while preserving history and unrelated acknowledgements.

### Workflow and finance

- Medical stage pending/in progress/completed/exempt/conditional mapping follows existing stage conventions.
- Required missing or adverse coverage cannot be manually marked complete.
- Reassessment/class amendments recompute progress without destroying history.
- Unsuccessful outcome does not automatically close/reject the application.
- No unauthorized mutation of a finalized application.
- Existing financial closure rules apply when staff finalize an application with an unpaid balance; medical result recording does not change agreed price or payments.
- Existing application and document/stage APIs remain compatible.

### Security, concurrency and regression

- Reject cross-tenant and unauthorized cross-branch reads/writes, including nested ID substitution.
- Enforce tenant access, RBAC and authenticated actor attribution.
- Instructor QR lookup does not disclose detailed medical history or private files.
- Audit events and errors do not leak unnecessary sensitive information.
- Failed multi-record command rolls back its database changes; no partial stage completion.
- Concurrent updates and retries do not create inconsistent current coverage or duplicate results.
- Class amendment/application closure races cannot leave unauthorized or stale stage state.
- Existing applications are migrated without fabricated medical outcomes.

---

## 18. Implementation sequence and acceptance criteria

### 10A — Medical Assessment Core

- Inspect existing application/stage/lifecycle conventions.
- Add medical assessment schema, repository, service, DTOs, endpoints and permissions.
- Support optional appointments, direct result entry, certificate metadata, history and audited corrections.
- Add core validation, tenant isolation and tests.

**Done when:** staff can record and retrieve an assessment or reassessment securely, distinguish administrative status from reported outcome, and preserve history without any document upload requirement.

### 10B — Class Coverage and Restrictions

- Add class coverage relations and reported restrictions.
- Implement bulk class outcomes, class-specific overrides and current-effective-result resolution.
- Handle incomplete coverage, supersession and unresolved restrictions.
- Add relationship constraints and coverage/restriction tests.

**Done when:** the system can reliably describe the current reported outcome and applicable restrictions for every active requested class, including gaps and conflicting/unresolved information, without making its own medical determination.

### 10C — Workflow Integration

- Reuse application document collection service and optional file references.
- Integrate certificate dates with existing versioned eligibility evaluation and acknowledgement invalidation.
- Integrate medical progress with existing stage service and overall application progress.
- Handle class amendments, reassessments and application lifecycle/financial closure boundaries.
- Add summary/detail read models for the frontend and integration/concurrency/regression tests.

**Done when:** medical data updates the existing application stage and related workflow information consistently, without creating a duplicate document, eligibility, financial or workflow system.

### 10D — Stages Accordion UI (frontend contract)

- Implement in the tenant frontend separately using the API contracts produced by 10A–10C.
- Reuse the current Stages tab and a common stage accordion container.
- Render medical summary, details, class coverage, restrictions, checklist state, history and authorized actions.
- Use lazy detail queries, proper cache invalidation, Dialog/Sheet forms and existing BFF.

**Done when:** authorized staff can manage the entire medical stage from the existing Stages tab, with no new sidebar item or separate Medical tab. Future stage components can reuse the same container.

## 19. Explicitly out of scope

- NTMI API integration, automated bookings, or appointment submission to external services.
- Medical diagnosis, clinical records, lab results and independent medical eligibility decisions.
- New customer-level medical/document vault or mandatory soft-copy storage.
- Applicant-owned/adapted vehicle management and vehicle allocation.
- Written-test training, written test attempts, learner permits, practical training, practical tests and licence issuance.
- New fee collection on behalf of NTMI or medical billing (not an established requirement).
- Automated SMS/email notifications, background reminder jobs and dedicated medical dashboards.
- General-purpose regulatory expression engine or new hardcoded legal thresholds.
- Reimplementation of completed Chunk 9 features or unrelated frontend changes.

## 20. Final verification and handoff

- Run the project's prescribed formatting, linting, type checks, migrations/schema validation and applicable test suites via the backend verification skill.
- Review tenancy, branch authorization, sensitive medical data exposure, concurrency and cross-module integration with the architecture reviewer as appropriate.
- Report actual changes, migration names, API contracts, new permissions, test results and any limitations or unresolved repository/regulatory decisions.
- Clearly distinguish completed backend work from the frontend work still required in 10D.
- Provide a concise frontend handoff covering stage summary fields, detailed response shape, mutations, errors, authorization, and query invalidation expectations.
- Stop after the Chunk 10 scope. The next planned feature is Chunk 11 — Written Test Training (theory training).

**Core principle:** record externally reported medical assessment information at application level, retain history and explicit class coverage, and integrate it into the existing configurable licence workflow. Keep the driving school's interface simple and the storage of certificate copies optional.
