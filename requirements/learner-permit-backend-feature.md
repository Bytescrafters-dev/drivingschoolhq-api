# Chunk 13 — Learner Permit Management

## Backend implementation brief for `backend-dev`

**Project:** DrivingSchoolHQ — multi-tenant Sri Lankan driving-school SaaS (NestJS, Prisma, PostgreSQL)  
**Prerequisites:** Licence application foundation (9A–9F), medical assessment (10), written test training (11), official written examination (12). Verify actual implementation and integration points in the repository.  
**Scope:** Chunks 13A–13E — recording official learner permits, independently dated vehicle-class entitlements, permit lifecycle/history, dynamic validity and readiness, application workflow integration and frontend API contracts.  
**UI decision:** Keep learner permit management entirely within the existing licence application's **Stages tab / Learner Permit accordion**. No separate sidebar item, Learner Permits administration page, or new application tab.  
**Next:** Chunk 14 — Practical Training; Chunk 15 — Practical Test; Chunk 16 — Licence Issuance.

---

## 1. Instructions to the implementation agent

- Read the repository's `AGENT.md` / `CLAUDE.md`, architecture docs, actual Prisma schema/migrations, module structure, tests and completed feature code before implementing. Inspect the completed application, class-amendment, pricing, eligibility, document, medical and written examination modules.
- Use the relevant skills: `backend-architecture`, `prisma-repositories`, `multi-tenancy-security`, `driving-school-domain`, `platform-saas`, `backend-testing`, `backend-verification`. Use the actual installed skill names and established project instructions if they differ.
- Consult `architecture-reviewer` for schema design, temporal entitlement history, current-record invariants, stage synchronization, transaction boundaries and cross-module lifecycle changes.
- Follow the existing NestJS modular-monolith architecture, repository interfaces and injection tokens, DTO validation, unit-of-work/transaction conventions, domain errors, RBAC, tenant access and trusted branch context. Controllers must not directly query Prisma or independently implement domain invariants.
- Field names, models, statuses and routes below are conceptual contracts, not mandates to introduce duplicates. Adapt to the existing schema and conventions. Reuse completed features instead of reimplementing Chunks 9–12.
- Implement in order 13A–13E, with focused tests and migration verification after each. Frontend requirements below are integration contracts for `drivingschoolhq`; the backend agent should expose the required APIs and permissions, not implement the tenant UI unless separately requested.
- Treat this brief as the latest product specification, superseding earlier proposals that used a single application-wide permit issue date or proposed a standalone permit workspace.
- This is an operational record-management feature, not an official DMT permit-issuance system or independent legal eligibility determination. Record the facts shown by official evidence; do not invent DMT rules, dates, permit numbers, exam outcomes or renewal rights. The exact procedures for some replacement, extension and reissue cases are not confirmed here.

## 2. Locked product decisions

| Area | Required behaviour |
| --- | --- |
| Source of permit | DMT issues permits externally; school records them |
| Ownership | Permit belongs to a licence application, not directly to a customer |
| Record model | Multiple permits and historical records per application |
| Class scope | Each entitlement references an individual application vehicle class |
| Permit number / issuing office | Optional |
| Document issue and expiry dates | Required for normal permit records; actual official dates, not inferred |
| Entitlement timing | Independently recorded class issue date, recognized learner-period start and optional class expiry |
| Initial dates | May default to confirmed document issue date for newly issued classes only |
| Unknown dates / continuity | Show UNKNOWN; do not assume a replacement document date or original learner period |
| Adding vehicle classes | Preserve existing covered classes and applicable valid written pass; separately record new entitlement |
| Removing vehicle classes | Preserve permit history; exclude withdrawn classes from current application progress |
| Waiting period | Read existing pinned versioned eligibility rule; typical configured value is three calendar months |
| Minimum age | Use existing applicable class/type rule; no hardcoded fallback by application name |
| Maximum permit validity | Existing regulatory rule, typically 18 months for initial permit; actual expiry from authority |
| Date validity | Calculated on demand for the requested date, not a daily status-update job |
| Current entitlement | At most one current effective entitlement per application class; keep history |
| Replacement / extension / reissue | Record externally confirmed subsequent issuance and continuity; preserve prior records |
| Expired permit | Flag unfinished affected classes; do not automatically abandon application or reset written result |
| Draft / on hold | Record actual permits; allow otherwise authorized practical training later; no normal official trial progression |
| Finalized applications | Read history; privileged audited correction only, no normal new issuance recording |
| Documents | Optional one supporting file per permit, reuse existing private file infrastructure |
| Finance | Existing package price revision and payment system; no automatic charges |
| Stage UI | Existing Stages accordion only; no new sidebar/module/page |
| Future integration | Shared backend validity and readiness services for Chunks 14 and 15 |

## 3. Domain boundaries and regulatory configuration

```text
LicenceApplication
├── ApplicantSnapshot / ExistingLicenceSnapshot
├── ApplicationVehicleClass[]
├── ApplicationStage (WRITTEN_TEST) — existing Chunk 12
├── ApplicationStage (MEDICAL_ASSESSMENT) — existing Chunk 10
├── ApplicationStage (LEARNER_PERMIT)
│   └── LearnerPermit[]
│       ├── Official document metadata / optional private file
│       ├── Previous permit link / issuance reason
│       └── LearnerPermitVehicleClass[]
│           ├── ApplicationVehicleClass reference
│           ├── Actual class entitlement issue date
│           ├── Recognized learner-period start
│           ├── Applicable expiry / status / supersession history
│           └── Official restriction information, if recorded
├── ApplicationDocumentRequirement[] — existing Chunk 9E
├── Versioned eligibility rules and acknowledgements — existing Chunk 9D
└── Package revisions and payments — existing Chunk 9C
```

A single application-level `permitIssuedDate` is insufficient. Do not attach permit dates to global `VehicleClass`, overwrite an existing customer-level permit field, or derive a class entitlement from the price agreement or requested-class list.

Resolve applicability from the application's pinned `LEARNER_PERMIT` stage and existing conditional-resolution mechanisms. Initial application types already have their own written-test and learner-permit configuration. Do not infer regulatory applicability solely from type names. A written-test exemption is not a fabricated pass. A valid written pass is not proof of permit issuance. An unresolved conditional requirement needs staff review, not an automatic exemption.

Reuse the existing supported eligibility rule types or their actual equivalents:

- `MINIMUM_AGE`, evaluated at the appropriate practical-test evaluation point.
- `MINIMUM_PERMIT_HOLDING_PERIOD`, using the applicable class's recognized learner-period start.
- `MAXIMUM_PERMIT_VALIDITY`, using actual official dates and the applicable issuance scenario.
- Existing medical coverage, existing licence and other relevant prerequisites, evaluated at their configured points.

The agreed initial product configuration includes typical 18/21-year practical-test age thresholds, three-calendar-month learner periods and an initial permit validity maximum of 18 months where applicable. These are not global constants to duplicate in the service. Missing or unresolved rule configuration must not silently produce a positive eligibility result. Preserve the application's configuration version. Any new regulatory rule or retrospective change must use the existing platform configuration publication/migration process.

## 4. Chunk 13A — Learner permit core

### 4.1 Conceptual persistence model

```ts
LearnerPermit {
  id
  tenantId
  applicationId
  applicationStageId

  permitNumber?          // actual official identifier, not a generated DMT number
  issuedDate             // date-only official document issue date
  expiryDate             // date-only actual official expiry
  issuingOffice?
  issuanceType
  previousPermitId?
  status
  statusEffectiveDate?   // official effective date where known
  notes?

  uploadedFileId?        // optional existing private file reference
  recordedByUserId
  recordedAt
  createdAt
  updatedAt
}
```

Derive branch ownership from the application, or persist a consistent branch reference only if established repository patterns require it. Do not let a request body override branch/tenant scope. A previous permit must belong to the same application and tenant. Prevent self-links and cyclic replacement chains. Permit number is optional and may repeat for an endorsement/replacement if the authority uses the same reference; avoid an unjustified global uniqueness constraint on an external permit number. The internal identifier remains unique.

Use a database date-only type / established date-only domain abstraction for official dates. API date-only values should be ISO `YYYY-MM-DD`; do not convert them through browser local time or mix them with event timestamps. Audit timestamps are server-generated instants. Use the application's Sri Lankan business date (`Asia/Colombo`) consistently for today's validity.

### 4.2 Issuance type and administrative status

```ts
enum LearnerPermitIssuanceType {
  INITIAL
  ADDITIONAL_CLASS
  EXTENSION
  REPLACEMENT
  REISSUE
}

enum LearnerPermitStatus {
  RECORDED
  SUPERSEDED
  CANCELLED
  REVOKED
}
```

These are internal record classifications, not an assertion that every service exists for every DMT case. An additional-class endorsement on the same permit does not require a second physical permit record. If DMT issues another document, record the new permit with the appropriate relation. Keep reason and official reference/notes where available for any supersession, cancellation or revocation.

Distinguish an externally confirmed cancellation/revocation from a locally erroneous record: staff cannot revoke an official permit through this software. Reuse an audited correction/invalidation mechanism for entry errors; do not mislabel them as official revocations. An expired permit is a date-derived condition, not a manually selected administrative status. Never hard-delete official history or evidence to remove an erroneous entry.

### 4.3 Record an initial permit

Normal flow from the Learner Permit accordion:

1. Select Record Learner Permit.
2. Enter official issue date, expiry date, optional permit reference/office and notes.
3. Select one or more currently requested applicable application vehicle classes.
4. Confirm class-specific entitlement dates, recognized learner period and optional class expiry; default dates only when justified by the official evidence.
5. Optionally indicate physical document collection and attach one supporting copy.
6. Review backend-derived validity, configured timing warnings and any required acknowledgements.
7. Persist the permit, entitlements and corresponding stage/eligibility updates atomically.

Normal recording must include at least one class; do not create empty active permits. Dates reflect actual issuance, not a planned future DMT appointment. Support historical entry of an already-issued or already-expired permit. Reject an unissued future document being represented as an issued permit; if an official document has a future entitlement effective date, represent that explicitly as not yet valid. Do not derive expiry as issue plus 18 months without staff confirmation. The UI may display an indicative maximum from configuration, but it is not the official expiry.

### 4.4 Written-test and medical prerequisites

Normal issuance recording follows a recorded applicable pass or an appropriately resolved exemption. Read existing written-stage data and effective pass validity. Do not infer that a new class requires another written exam merely because the original pass's class snapshot differs; reuse the covered valid result policy in Chunk 12.

If an applicant presents an actual official permit but the local written-test record is missing, unresolved, inconsistent or not yet recorded, permit an authorized evidence-recording/reconciliation path with a reason and audit. Preserve the actual permit facts and flag missing prerequisites. Do not fabricate an examination pass, silently resolve conditional applicability, mark medical clearance, activate the application or claim overall official eligibility.

Read the current class-specific medical assessment and restrictions from Chunk 10. Missing or inconsistent medical evidence must be surfaced, but recording actual official evidence is not the same operation as authorizing driving. Acknowledgements record review; they do not grant permission to drive or sit an examination.

## 5. Chunk 13B — Class-level entitlements

### 5.1 Conceptual model

```ts
LearnerPermitVehicleClass {
  id
  tenantId
  learnerPermitId
  applicationVehicleClassId

  entitlementIssuedDate             // actual issue date for this class
  entitlementExpiryDate?            // official class-specific limit if present
  recognisedLearnerSinceDate?       // nullable if DMT-recognized continuity is unresolved
  previousEntitlementId?
  status                            // recorded/current, superseded, cancelled/revoked as applicable
  statusEffectiveDate?
  notes?
  continuityConfirmationReference?
  continuityConfirmedByUserId?
  continuityConfirmedAt?

  recordedByUserId
  recordedAt
  createdAt
  updatedAt
}
```

Use existing audit metadata instead of duplicating fields where it captures equivalent information reliably. For normal new entitlements require a known official class issue date. If existing historical data is incomplete, expose UNKNOWN readiness and use an explicit incomplete-evidence/reconciliation path if needed; do not invent dates to backfill records. Do not make `recognisedLearnerSinceDate` non-null by automatically copying a date for a replacement or reissue when continuity is unknown.

The class reference must be to the application's own class record, not an unscoped catalogue code. The permit and class must belong to the same application and tenant. Enforce class-level status and applicability with the existing application class and amendment service. New normal entitlements must not be created for withdrawn classes or classes outside the permitted application scope.

### 5.2 Date semantics

| Date | Meaning |
| --- | --- |
| `LearnerPermit.issuedDate` | Date the official document was issued |
| `entitlementIssuedDate` | Date the authority issued the current class entitlement |
| `recognisedLearnerSinceDate` | Beginning of the learner period the authority recognizes for practical-test timing |
| `entitlementExpiryDate` | Optional specific expiry applying to this class |
| `LearnerPermit.expiryDate` | Parent document's official expiry |
| `recordedAt` | Timestamp staff entered this record in the system |

For a genuinely new entitlement, the class issue date and recognized learner-period start ordinarily match. For a replacement or reissued document, the original recognized learner date may precede the document issue date if confirmed. Do not reject legitimate continuity merely because the recognized date precedes the replacement document. Do not automatically carry forward continuity after an expiry or gap without supporting confirmation.

An endorsement may be issued after the parent permit's original issue date. Ensure entitlement dates are internally coherent: effective end must not precede the effective beginning; a recognized prior learner-period start cannot be after the entitlement issue date unless an explicitly modeled official effective-date distinction supports it. Reject impossible or contradictory date combinations, not legitimate later endorsements or historical dates. If an entitlement starts later than the document, use that later date for driving validity. A recognized historical learner-period start is not permission to drive before the current entitlement becomes effective.

### 5.3 Additional vehicle classes

The existing class-amendment service remains authoritative for adding a class, branch/class eligibility, price changes, audit and stage creation. Permit management must not silently add a requested class or change the application type to fit a permit.

Example:

| Event | Date |
| --- | --- |
| Written exam passed | 2026-12-10 |
| Initial permit issued for A and B | 2026-12-10 |
| Staff adds B1 through class amendment | 2026-12-17 |
| DMT actually issues B1 entitlement | 2026-12-20 |

| Class | Recognized learner period begins | Three-month waiting period ends |
| --- | --- | --- |
| A | 2026-12-10 | 2027-03-10 |
| B | 2026-12-10 | 2027-03-10 |
| B1 | 2026-12-20 | 2027-03-20 |

Assume the three-calendar-month rule applies and all dates are confirmed. This is the waiting-period component only, not an official trial eligibility decision. A and B must not be delayed until B1's later date. The date of the local amendment, package price revision, original exam pass or data entry is not a substitute for the official class entitlement date.

Support two recording flows:

- DMT endorses the class on an existing permit: append a class entitlement to that permit, preserving existing entitlement dates and audit history.
- DMT issues another permit: create the new official record and its specified entitlements, linking to the previous document where applicable. Supersede only those records officially replaced.

Do not automatically add all application classes to a permit. Do not automatically extend a parent permit's expiry when adding an entitlement. A newly recorded class without a currently valid applicable parent document must not be shown as valid.

### 5.4 Withdrawn and re-added classes

- Withdrawal uses the existing class-amendment flow, including package-price review. Never delete historical permit, medical, training or exam records.
- Exclude withdrawn classes from the current application coverage/readiness denominator. Do not treat local withdrawal as an official DMT revocation or change the permit expiry/status solely because of withdrawal.
- Re-addition must explicitly review whether the previous entitlement is still officially valid and applicable. Reuse the historical entitlement only through an audited supported reconciliation/relink flow, preserving original evidence and dates. If it is not applicable, record the newly issued entitlement instead. If uncertain, report review required.
- Respect the actual identity semantics of `ApplicationVehicleClass` when a class is re-added (reactivated row versus new row). Never silently repoint old historical foreign keys. Do not allow two effective entitlements for the same current class through re-addition.

### 5.5 Current effective entitlement invariant

At most one designated current effective entitlement for a given application vehicle class. Expired historical or current-designated records may remain present; date validity is calculated separately. Support prior versions with their original parent, class dates and status. Do not select an entitlement simply by newest `createdAt`, because a historical import or late correction may be recorded out of chronological order.

Choose an explicit current reference, an effective-record marker with database uniqueness, or an equivalent robust pattern already used in the repository. Apply concurrency protection for the invariant, for example a partial unique index on the application class for the current marker, with transactional locking/serialization for supersession. If multiple historical records exist, return the relevant evidence for historical reads using confirmed effective dates; if official transition timing is unknown, report that limitation instead of retroactively assuming continuous authorization.

## 6. Chunk 13C — Dynamic validity and practical readiness

### 6.1 Validity calculation

```ts
enum LearnerPermitValidity {
  NOT_YET_VALID
  VALID
  EXPIRED
  INVALIDATED
  UNKNOWN
}
```

Return a structured validity result with reason codes, evaluated date, source permit/entitlement identifiers and effective bounds. Distinguish a missing entitlement (`MISSING_ENTITLEMENT` in readiness reasons) from an existing entitlement whose information is unknown. Resolve both the parent document's and class entitlement's effective status. A revoked, cancelled, invalidated or superseded record is not usable as a current permit. Historical queries must respect effective dates where available, not reinterpret past authorization solely from the current administrative state.

For the normal current entitlement, the effective validity start is the later of the applicable parent document and class effective/issue dates; the end is the earlier of the parent expiry and any class-specific expiry. A previously recognized learner date affects waiting-period timing, not the effective validity start. Respect any official effective-date semantics recorded by the authority. A class expiry cannot be used to extend the parent document's expiry. Contradictions or missing necessary evidence should produce a structured warning/UNKNOWN, not a valid result.

Use inclusive expiry-day comparison if that matches the existing date convention and official evidence; document the chosen boundary and use it consistently in tests and API/UI. Never imply a permit remains valid beyond an actual recorded expiry. Evaluate a proposed activity date, defaulting to the Sri Lankan local business date. Do not introduce a cron job to update every row to EXPIRED. Dynamic validity must also be used in stage summaries and list/filter responses.

### 6.2 Calendar-date arithmetic

Calculate full calendar months and years rather than 90/730-day approximations. Reuse the existing eligibility/date arithmetic utilities and conventions; define and test end-of-month clamping, leap-day birthdays, date-only serialization and Sri Lankan midnight boundaries. If authority-specific boundary semantics are unresolved, document the software convention and expose uncertainty rather than silently claiming official precision.

Conceptual pure calculation:

```ts
waitingPeriodEndsOn = addCalendarMonths(
  recognisedLearnerSinceDate,
  configuredMinimumLearnerMonths,
);
minimumAgeReachedOn = addCalendarYears(
  applicantSnapshot.dateOfBirth,
  configuredMinimumPracticalAgeYears,
);
earliestPracticalTestDate = max(
  waitingPeriodEndsOn,
  minimumAgeReachedOn,
);
```

This is the age-and-waiting-period date, not a guarantee of a valid test date. A later effective permit start, an expiry, medical restrictions, missing evidence or other prerequisites can prevent a test on that date. If either required timing input is missing/unknown, return null for the complete earliest date and provide known components individually. If the earliest date is beyond effective expiry, flag that no date in the currently recorded validity window satisfies the timing rules. Do not produce an appointment automatically.

Use the application's pinned regulatory version and the class-specific rule applicability/evaluation point. For multiple applicable timing rules, follow the existing evaluator's combination semantics. Do not assume absence of a rule means zero waiting period or zero age threshold. Explicit exemption of a specific rule is distinct from missing configuration. Use the official recognized class learner-period start, never the last-added class date for all classes.

### 6.3 Shared readiness service contract

Provide reusable domain/application services consumed by future training and practical-test use cases (do not implement those use cases now).

```ts
interface LearnerPermitReadinessService {
  getClassEntitlement(scope, applicationId, applicationVehicleClassId, asOfDate?): Promise<...>;
  evaluatePermitValidity(scope, applicationId, applicationVehicleClassId, date): Promise<...>;
  evaluatePracticalTrainingReadiness(scope, applicationId, applicationVehicleClassId, date): Promise<...>;
  evaluatePracticalTestTiming(scope, applicationId, applicationVehicleClassId, date): Promise<...>;
  getApplicationPermitSummary(scope, applicationId, date?): Promise<...>;
}
```

Names are illustrative. Reuse existing public module contracts; avoid circular imports and unscoped direct repository access. Backend must be authoritative; frontend should not independently implement eligibility logic. Do not conflate the timing computation with full regulatory readiness.

Recommended response concepts:

```json
{
  "applicationVehicleClassId": "class-id",
  "vehicleClassCode": "B",
  "permitId": "permit-id",
  "entitlementId": "entitlement-id",
  "evaluatedForDate": "2027-02-20",
  "permitValidity": "VALID",
  "entitlementIssuedDate": "2026-12-10",
  "recognisedLearnerSinceDate": "2026-12-10",
  "effectiveExpiryDate": "2028-06-10",
  "waitingPeriodEndsOn": "2027-03-10",
  "minimumAgeReachedOn": "2027-02-15",
  "earliestPracticalTestDate": "2027-03-10",
  "timingRequirementsMet": false,
  "applicationStatusAllowsOfficialProgression": true,
  "outstandingConditions": ["MINIMUM_LEARNER_PERIOD_NOT_MET"]
}
```

Return independent checks for permit validity, application status, class status, timing, medical/restriction evidence and other relevant requirements where available. Use tri-state or existing result types to distinguish not met, unknown and not applicable. Do not expose `eligible: true` as a full DMT determination when only timing checks have been performed. Surface evaluation configuration/version and source references as useful for audit and future tests.

### 6.4 Practical training vs practical test

| Condition | Practical training involving actual driving (future 14) | Official practical test (future 15) |
| --- | --- | --- |
| Valid class entitlement | Required unless another applicable lawful authorization is evidenced | Required under applicable workflow |
| Three-month waiting period incomplete | Not a training blocker by itself | Timing requirement not satisfied |
| Minimum practical-test age not reached | Not a training blocker by itself if lawful learner authorization exists | Timing requirement not satisfied |
| Draft/on hold | May train if otherwise lawfully authorized | Normal progression blocked |
| Expired/revoked/missing entitlement | Block normal permit-dependent driving | Not cleared |
| Unknown evidence or relevant medical restrictions | Review; no automatic driving authorization | Review; no automatic clearance |
| Finalized application | No new training under that application | No normal new trial |

Distinguish actual driving from non-driving instruction. A student's existing driving licence may authorize a different activity/class, but do not assume it authorizes the newly requested class. Any alternative authorization must be explicitly evidenced and evaluated against applicable policy; do not build a generic override granting driving privileges. Training and trial modules will enforce operational/safety constraints when implemented. This chunk supplies facts and structured readiness rather than creating sessions, booking tests or assigning vehicles.

### 6.5 Restrictions and medical information

Reuse the existing medical assessment coverage and structured operational restrictions from Chunk 10. Where a permit itself records a distinct restriction, preserve the official wording/source and class scope using existing restriction structures or minimal permit metadata if required. Do not infer medical clearance from possession of a permit or vice versa. A restriction from either authoritative record must not be silently discarded by a replacement or a class amendment. Expose conflicting or unknown restrictions for review. No new diagnoses, clinical data or independent medical fitness decisions.

## 7. Chunk 13D — Permit lifecycle and application integration

### 7.1 Subsequent permits and entitlement history

Support recording externally confirmed replacements, extensions and reissues. Do not implement an official renewal application, an automated DMT extension, or a presumed renewal eligibility rule. Staff select the issuance type, identify the prior record where applicable, enter actual official dates and confirm which class entitlements are affected.

The command must distinguish:

- **Replacement:** another official document replaces the previous document. Preserve the prior recognized learner period only where continuity is confirmed.
- **Extension:** record the new officially confirmed validity dates and affected classes. Preserve the previous expiry and evidence in history.
- **Reissue:** record a new issuance following an official decision. The recognized learner period may start again, continue, or remain unknown pending confirmation.
- **Additional class:** append the actual new entitlement to the existing document, or record an additional official document as appropriate. Other classes' dates must remain unaffected unless explicitly changed by the authority.

Example: original permit issued 2026-12-10; replacement document issued 2027-02-15. If the DMT recognizes continuity from 2026-12-10, the three-month waiting period ends on 2027-03-10, not 2027-05-15. Driving authorization for the replacement is still evaluated against that document's actual effective dates. If continuity is unknown, return an unresolved waiting-period result; never assume that replacement necessarily restarts or preserves the learner period.

Do not supersede an entire document merely because one class is moved to a new permit. If the original document remains effective for other classes, retain those entitlements. If the entire document is officially replaced, supersede all affected entitlements and require explicit mapping to the new document or a clear missing-coverage warning. Prevent dangling current-designated entitlements backed by superseded documents. Preserve prior files, date bounds, links, actors and reasons.

### 7.2 Expiry, cancellation and revocation

Expiry is derived dynamically from dates. An expired permit must remain visible in history and in the current coverage summary where relevant. Do not delete the permit, automatically close the application, revoke a recorded official licence, or reset the written examination result on expiry.

For actual cancellation/revocation, require the appropriate permission, reason, official effective date if known, and authority reference or supporting notes. Mark the affected record and entitlements consistently. If the effective date is unknown, show historical validity uncertainty. Local record corrections are separate from externally confirmed cancellations/revocations. If a valid replacement is provided, record it as a new linked record using the normal replacement flow.

Where dates, scope or official status are corrected, re-evaluate affected class readiness and notify downstream consumers. Future training sessions and practical tests must be revalidated at their actual activity date, not merely at booking time. Preserve already recorded historical attendance/test outcomes and flag conflicts for review. Do not silently change external appointments or delete financial or examination records. Chunk 13 does not create those future operational modules; expose a reliable integration contract for them.

### 7.3 Audited correction

Provide an authorized correction operation for incorrectly recorded official details or entitlement dates. Require a reason; capture old/new values, affected classes, actor and server timestamp. Use the project's existing immutable revision/audit pattern. Never disguise a correction as a new official issuance. Correcting the date does not grant DMT authorization; it records corrected evidence.

If a correction would conflict with existing effective entitlements, official written-result scope or downstream records, either reconcile the change explicitly within the command or reject with actionable conflict details. Do not leave contradictory current records. Preserve historical evidence and previous acknowledgement snapshots. Re-evaluate relevant eligibility rules and invalidate only affected current acknowledgements according to the existing version/fingerprint model.

### 7.4 Application status policy

| Application status | Record already-issued official permit | Future lawful practical training | Normal official practical test |
| --- | --- | --- | --- |
| `DRAFT` | Yes | Yes, subject to actual authorization | No |
| `ACTIVE` | Yes | Yes, subject to actual authorization | Subject to all applicable checks |
| `ON_HOLD` | Yes | Yes, subject to actual authorization | No |
| `COMPLETED`, `CANCELLED`, `REJECTED`, `ABANDONED` | Privileged historical correction only | No new training | No |

Use existing lifecycle definitions rather than guessing enum values in the codebase. Recording actual official evidence for draft/on-hold applications does not activate/resume them. A hold or local closure does not by itself cancel a DMT permit. Preserve historical permit records, financial records, and external facts when an application is finalized. Do not modify the application closure/financial balance policy.

### 7.5 Application stage synchronization

Reuse the existing `ApplicationStage` record for `LEARNER_PERMIT`. Do not add an independent overall learner permit status to `LicenceApplication`, nor manually complete a stage without underlying evidence.

Distinguish recorded issuance/coverage from current operational validity. A permit may have been correctly issued historically yet be expired today. A completed permit stage must not be treated as proof of current driving or trial readiness. Expose separate coverage, validity and attention summaries, and integrate with existing stage progression conventions.

| Situation | Stage behaviour / summary |
| --- | --- |
| No applicable entitlement recorded | `PENDING` |
| Only some applicable requested classes have recorded coverage | `IN_PROGRESS`, with covered/missing classes |
| All applicable requested classes have recorded entitlement coverage | `COMPLETED` if existing stage completion policy is met |
| New requested class lacks entitlement | Recompute coverage; `IN_PROGRESS` for the incomplete stage |
| Current entitlement is expired/revoked/invalid for an unfinished class | Requires attention; show dynamic validity and prevent unsafe progression; do not erase historic issuance |
| Exempt / not applicable | Display actual resolved applicability; do not fabricate a permit |
| Conditional applicability unresolved | Show confirmation required; do not silently exempt |

If the existing stage framework represents loss of effective coverage by reopening the stage, use the established transition service and preserve the previous completion event. Do not invent a new status solely for permit expiry. Define and test the selected convention with the architecture reviewer. Time-dependent readiness must be accurate even if a persisted stage progress value has not changed at midnight.

For partially covered applications, the aggregate stage can remain incomplete while covered classes continue independently. Never gate future lawful practical training for Class A merely because Class B1's permit is not recorded. Do not reset the written test, medical or training progress of unaffected classes when adding a class. Re-evaluate new class medical coverage and restrictions separately.

If a class has already been officially awarded in a future licence issuance workflow, preserve its historical permit and exclude it from ongoing learner validity requirements. Do not reopen a completed class because an old permit has expired. Until Chunk 16 exists, use available authoritative class lifecycle states; do not invent licence issuance data to approximate this future behaviour.

### 7.6 Documents and optional evidence

Preserve the existing document collection philosophy: recording official facts and collecting physical documents are distinct from uploading a soft copy. A learner permit can be recorded without uploading evidence. Allow one optional supporting file per permit record, through the existing private file/upload service, using the same security and file validation conventions. Do not create a separate upload subsystem or require a new S3 bucket.

If the application configuration contains a learner permit document requirement, reuse that checklist. Support explicitly marking the physical document collected and optionally associating the existing file reference; do not silently mark collection from the presence of structured permit metadata. Where the same current document is referenced by the checklist and the permit, avoid duplicate uploads. Do not imply a single checklist file proves coverage for every historical permit or every class.

On replacement, retain previous evidence where the project's retention policy requires or permits it. A new file does not overwrite the old object. Ensure shared references remain valid and cleanup does not delete referenced files. Enforce tenant/application ownership, file purpose, authorized upload completion, size/type limits and private download authorization. If historical document storage is not supported by the existing abstraction, extend it minimally rather than introducing a separate document vault.

### 7.7 Financial integration

Continue to use the existing application package price revisions and payment ledger (Chunk 9C). Do not create an automatic charge when a permit, additional class endorsement, replacement, extension or reissue is recorded. Staff can explicitly revise the package price using the existing authorized financial workflow where an extra fee is agreed. Do not hardcode government fees or assume a fee is applicable to every issuance scenario.

Potential structured reasons, if supported by the existing reason model:

- `LEARNER_PERMIT_ADDITIONAL_CLASS_FEE`
- `LEARNER_PERMIT_REPLACEMENT_FEE`
- `LEARNER_PERMIT_EXTENSION_FEE`
- `LEARNER_PERMIT_REISSUE_FEE`

Use an optional permit/entitlement reference in the existing price revision mechanism where practical and consistent with architecture. Do not build a parallel financial ledger or require a new payment form in the Learner Permit accordion. A price revision is not a payment receipt. Avoid double charging where a class amendment already includes the permit-related cost; preserve staff attribution, reason, and financial history. If a linked permit record is corrected, flag associated fees for review rather than automatically refunding or reversing them. Government pass-through receipts are a separate future accounting concern; do not represent them as earned revenue by assumption.

## 8. Chunk 13E — Frontend integration contract

### 8.1 Navigation (explicit user decision)

**Do not introduce a Learner Permits sidebar item, standalone administrative page, new tab, or separate workflow navigation in this chunk.** Use the existing licence application detail page, Stages tab and reusable application-stage accordion. Preserve existing navigation for Trainings and Examinations; do not add Practical Training or Practical Test functionality in this chunk.

```text
Licence Applications
  └── Application details
      └── Stages
          ├── Medical Assessment
          ├── Written Test Training
          ├── Written Test
          ├── Learner Permit    ← expand to manage permit details
          ├── Practical Training (future)
          ├── Practical Test (future)
          └── Licence Issuance (future)
```

### 8.2 Collapsed and expanded views

Collapsed summary should contain stage applicability/status, number of currently requested applicable classes with recorded coverage, missing or invalid class coverage, and expiry/attention warnings. Avoid a single ambiguous `permitValid` flag for a multi-class application.

Expanded content should expose:

- Current official permit(s): number/reference if recorded, issue date, expiry, issuing office, issuance type, current validity and notes.
- Class entitlement rows: class code/name, actual entitlement issue date, recognized learner-period start, effective expiry, waiting-period end, minimum age date, earliest timing-based trial date, validity and outstanding conditions.
- Missing coverage for newly added classes and conditional requirement warnings.
- Optional document collection status and file access, subject to authorization.
- Historical permit and entitlement records, including replacement/extension/reissue links and audit attribution.
- Authorized actions: record initial permit, add entitlement, record subsequent permit, record confirmed status change, correct record, attach/replace optional copy and review readiness.

Example:

```text
Learner Permit — In progress — 2 of 3 applicable classes covered

Current permit: LP-2026-001258 (example)
Issued 2026-12-10 | Expires 2028-06-10

A   Valid          Learner since 2026-12-10 | Waiting ends 2027-03-10
B   Valid          Learner since 2026-12-10 | Waiting ends 2027-03-10
B1  Not recorded   Awaiting official entitlement

[Record additional class entitlement] [Record subsequent permit]
[Permit history]
```

If B1 is subsequently issued on 2026-12-20, its own waiting end becomes 2027-03-20; A and B remain unchanged. Display actual current validity for the evaluated date, not static example labels. Label the calculated date as timing-based, subject to all applicable official conditions.

### 8.3 Form contract

Return the currently applicable requested classes and current entitlement coverage. Default dates for multiple newly issued classes from the confirmed document issue date, with staff able to enter class-specific dates. Do not submit an assumed expiry or assumed continuity as an official fact. On replacement/reissue, explicitly prompt for whether the authority recognizes the previous learner period, requires a new period, or has not yet confirmed it. Require supporting notes/confirmation where relevant. Keep the full form in the existing Dialog/Sheet conventions if it is too long for the accordion.

Display server-returned readiness warnings and acknowledgement requirements. The frontend must not independently decide official eligibility, authorization, expiry or stage completion. On insufficient information, show "Not recorded" / "Unknown — review required" rather than a false success state. Enforce all mutation permissions and invariants server-side even when buttons are disabled in the UI.

### 8.4 Frontend architecture and data fetching

Use the existing Next.js tenant frontend's BFF proxy, trusted branch context (`X-Branch-Id` validated by backend), authenticated cookies, TanStack Query hooks, shadcn/ui, and existing API/DTO conventions. Never put database access, token handling or domain eligibility logic into browser components.

Load lightweight stage summaries as part of the application Stages tab. Fetch detailed permits and histories when the accordion expands; paginate historical data if needed. After mutations invalidate/refetch relevant permit detail and summary, application stage progress, class coverage, document checklist, eligibility acknowledgement and financial history queries as appropriate. Avoid fetching sensitive permit file links until needed. Do not introduce a cross-application learner permit dashboard now; future dashboard filters may consume the shared backend summary when separately requested.

## 9. Suggested API contracts

These paths are conceptual. Adapt to the current tenant API route hierarchy, module naming, use-case patterns and API versioning. All resources must be resolved under authenticated tenant and authorized branch/application scope; do not accept an arbitrary tenant ID as authority.

```http
GET  /tenant/licence-applications/:applicationId/learner-permits
POST /tenant/licence-applications/:applicationId/learner-permits
GET  /tenant/licence-applications/:applicationId/learner-permits/readiness?date=YYYY-MM-DD

GET  /tenant/learner-permits/:permitId
POST /tenant/learner-permits/:permitId/entitlements
POST /tenant/learner-permits/:permitId/replace
POST /tenant/learner-permits/:permitId/correct
POST /tenant/learner-permits/:permitId/record-status-change

GET  /tenant/licence-applications/:applicationId/vehicle-classes/:classId/permit-readiness?date=YYYY-MM-DD
```

A subsequent issuance endpoint can cover replacement, extension and reissue with an explicit issuance type, or use the application's existing create command with a previous-permit reference. Avoid redundant APIs that bypass common validation. Use existing file/document endpoints or a thin application-level orchestration command as appropriate.

Example initial permit command (illustrative, not an exact Prisma schema):

```json
{
  "permitNumber": "LP-2026-001258",
  "issuedDate": "2026-12-10",
  "expiryDate": "2028-06-10",
  "issuingOffice": "Example DMT office",
  "issuanceType": "INITIAL",
  "entitlements": [
    {
      "applicationVehicleClassId": "application-class-a-id",
      "entitlementIssuedDate": "2026-12-10",
      "recognisedLearnerSinceDate": "2026-12-10"
    },
    {
      "applicationVehicleClassId": "application-class-b-id",
      "entitlementIssuedDate": "2026-12-10",
      "recognisedLearnerSinceDate": "2026-12-10"
    }
  ],
  "markDocumentCollected": false,
  "notes": "Official issue and expiry dates recorded from permit."
}
```

Provide DTOs for current summaries, class entitlement history, validity/readiness, warnings and permitted actions. Validate date-only values, enum values, IDs, array sizes, distinct class IDs, text bounds, nullable fields and optional file references according to existing project practices. Actor, tenant, branch, audit timestamps and calculated status are server-controlled. Do not allow mass assignment of administrative status or stage progress via generic update endpoints.

Use the existing acknowledgement mechanism when a maximum-validity or missing-prerequisite guideline requires review. Distinguish structural validation (reject invalid data) from advisory regulatory warnings (record actual evidence, flag review). Return meaningful domain error codes consistent with the repository, for example:

```text
LEARNER_PERMIT_NOT_APPLICABLE
LEARNER_PERMIT_CLASS_NOT_IN_APPLICATION
LEARNER_PERMIT_CLASS_WITHDRAWN
LEARNER_PERMIT_DUPLICATE_CURRENT_ENTITLEMENT
LEARNER_PERMIT_INVALID_DATE_RANGE
LEARNER_PERMIT_REPLACEMENT_CONFLICT
LEARNER_PERMIT_RECONCILIATION_REQUIRED
LEARNER_PERMIT_ACKNOWLEDGEMENT_REQUIRED
```

Avoid leaking cross-tenant resource existence through error details. Include updated summary/readiness on successful mutations where useful, following existing response patterns. No bulk cross-application recording or standalone administration list endpoint is needed for V1.

## 10. Permissions, isolation and privacy

Use the existing tenant RBAC, tenant-access checks, branch access and application authorization. Suggested permission names (adapt rather than duplicate):

```text
LEARNER_PERMIT_READ
LEARNER_PERMIT_CREATE
LEARNER_PERMIT_ADD_ENTITLEMENT
LEARNER_PERMIT_REPLACE
LEARNER_PERMIT_CORRECT
LEARNER_PERMIT_RECORD_STATUS_CHANGE
LEARNER_PERMIT_MANAGE_DOCUMENT
```

Authorized front-desk staff or higher can normally record permits and additional entitlements. Corrections, revocation/cancellation evidence and historical changes to finalized applications should require the appropriate elevated permission according to existing policy. Do not hardcode role hierarchy as a substitute for permission checks. Require authorization both on parent application and nested permit/entitlement resources. Validate every related class, prior permit, previous entitlement and file reference under the same tenant/application; validate branch visibility using trusted context.

Future instructors need a minimal operational projection: application class, actual driving authorization validity, expiry and applicable restrictions. They do not automatically need access to full permit history, sensitive document copies, financial records or medical assessment details. Do not grant general permit write permissions merely because a trainer/instructor can access their own sessions. Avoid logging official permit numbers, file URLs or sensitive notes unnecessarily. QR scan identity remains application-specific and is not proof of legal authorization or a public bearer credential.

## 11. Transactions, database integrity and audit

- Create permit and entitlements, explicitly requested document changes, stage synchronization and related eligibility acknowledgement invalidation within the established transaction boundary. Validate all affected entities before commit. Reuse existing cross-module orchestration conventions; do not bypass public domain services.
- Guard against concurrent recordings for the same application class. Implement a database-backed current-entitlement uniqueness invariant and serialize/lock conflicting replacement or class-amendment operations as appropriate. A read-before-write check alone is insufficient. Use consistent locking order and existing retry/conflict handling.
- Recheck class status, application state, current record, relevant configuration and expected revision at commit where concurrent changes could invalidate an operation. A withdrawal racing an entitlement creation must not leave an unauthorized current record. Preserve the officially issued evidence through an explicit reconciliation path if a concurrent amendment prevents normal recording.
- Supersede old records and create new effective entitlements atomically. A partially failed replacement must not remove valid coverage. Do not use cascading deletions that erase historical evidence.
- Make retryable commands idempotent using the project's existing request/idempotency mechanisms or a robust equivalent. Prevent duplicate permit/entitlement creation from double clicks or retries. External permit references alone are not reliable idempotency keys.
- Preserve server-generated actor/timestamps and old/new values in the existing audit infrastructure. Ensure audit persistence and domain changes have the established consistency guarantees.
- Keep expiry/readiness derived from dates; do not persist redundant booleans that become stale. If storing a current summary for performance, derive or invalidate it reliably and never use a stale summary to authorize actual driving or testing.
- Add migration indexes for tenant/application lookups, permit history, class-entitlement lookups and current markers. Inspect existing records before introducing new non-null or unique constraints. Do not fabricate official dates, passes or permit data for legacy applications. If migration/backfill is necessary, document assumptions, unresolved cases and rollback strategy.

Suggested audit events:

```text
LEARNER_PERMIT_RECORDED
LEARNER_PERMIT_ENTITLEMENT_ADDED
LEARNER_PERMIT_REPLACED
LEARNER_PERMIT_EXTENDED
LEARNER_PERMIT_REISSUED
LEARNER_PERMIT_CONTINUITY_CONFIRMED
LEARNER_PERMIT_STATUS_RECORDED
LEARNER_PERMIT_CORRECTED
LEARNER_PERMIT_ENTITLEMENT_SUPERSEDED
LEARNER_PERMIT_DOCUMENT_UPDATED
LEARNER_PERMIT_STAGE_UPDATED
```

Use actual existing event naming conventions. Audit local data changes separately from reported official events. Include relevant application, permit/class references, effective date, reason, actor and timestamp; avoid storing unnecessary sensitive data in general audit payloads.

## 12. Acceptance criteria and testing

Use the repository's existing unit, integration and end-to-end testing conventions, real PostgreSQL integration where necessary to verify constraints and concurrency, and existing tenant/branch fixtures. Test success, failure, permission and historical cases. Mocking a repository alone does not verify uniqueness, transactions or isolation.

### 13A — Permit core

- Authorized staff can record an already-issued permit for an eligible open application, with required issue/expiry dates, optional permit number/office and one or more selected classes.
- Written test pass alone does not create a permit; a resolved written exemption does not create a fake pass.
- Invalid date formats, expiry before issue, empty entitlement list, duplicate selected class IDs and invalid foreign references are rejected.
- Historical expired permits can be recorded without being presented as currently valid. An unissued future document is not recorded as issued.
- Missing written-result evidence is handled through an explicit authorized reconciliation path with notes, not fabricated data.
- Draft and on-hold applications accept actual official evidence without changing their application status; finalized applications reject normal new recording.
- No digital copy or permit number is required.

### 13B — Class coverage

- A and B initially issued on 2026-12-10 both have waiting-period end 2027-03-10 under a three-month rule.
- B1 is locally added 2026-12-17 but officially endorsed 2026-12-20: waiting-period end is 2027-03-20; A/B dates and written pass remain unchanged.
- Adding a class on an existing permit does not rewrite existing entitlement dates or extend the parent expiry.
- Partial coverage is represented correctly; covered classes remain individually usable where authorized.
- Withdrawn classes are excluded from current readiness but retain all historical entitlements.
- Re-addition requires explicit entitlement applicability confirmation; old foreign keys and history remain intact.
- New entitlement for a withdrawn or unrelated class is rejected. Cross-application and cross-tenant permit/entitlement links are rejected.
- Concurrent create requests cannot produce two current effective entitlements for one application class.

### 13C — Validity and readiness

- Evaluate valid, expired, not-yet-valid, invalidated, missing and unknown cases independently per class, including parent and class date bounds.
- The effective expiry uses the stricter of parent and class expiry. A historical recognized learner date does not make a future-issued document currently valid.
- Calendar arithmetic tests cover end-of-month clamping, leap dates, exact waiting-period boundary, age birthday boundary, expiry boundary and `Asia/Colombo` date transition.
- Use pinned configured waiting period and minimum age, not duplicated hardcoded values. Changing a new template version does not silently change old application's rules.
- Earliest age-and-waiting date is the later of the two applicable components; when a required component is unknown, full timing readiness is unknown.
- Proposed future trial dates are evaluated for the selected date, not only today; a date outside permit validity is not cleared.
- If waiting/age threshold falls after expiry, show no qualifying date within the current recorded permit window.
- Incomplete waiting period does not independently block lawful supervised driving lessons; it does block official trial timing readiness.
- Draft/on-hold applications are not cleared for normal official trials even if timing checks are met. Validity is not a substitute for all safety/medical requirements.

### 13D — Lifecycle and integration

- Replacing a document with confirmed continuity preserves the recognized learner-period start; unknown continuity does not generate an assumed date.
- Reissue with a confirmed new learner period uses the actual new date. Previous records, expiry, files and audit links are retained.
- Partial replacement preserves entitlements still covered by the original document; full replacement cannot leave current records pointing to an invalidated parent.
- Failed replacement rolls back without losing current valid coverage. Concurrent replacement attempts do not create contradictory current entitlements.
- Corrections are authorized, reasoned and audited; cancellation/revocation evidence is distinct from local correction.
- Expiry requires no scheduled status update job and does not automatically reset the exam result, abandon the application or revoke an awarded class.
- Stage coverage recalculates after additions/withdrawals and subsequent records; unrelated class progress and acknowledged historical evidence remain unchanged.
- Relevant rule acknowledgements are invalidated/re-evaluated using existing mechanisms when evidence changes; unrelated rules are unaffected.
- Optional uploads use existing file security, references and retention; physical collection is independently recorded. A shared document reference does not result in duplicate uploads or accidental deletion.
- Permit recording does not automatically change price or collect money. Existing explicit financial revisions remain traceable and do not duplicate class-amendment fees.

### 13E — API, authorization and frontend contract

- Application detail/stage summary and expanded permit history expose correct applicability, coverage, validity, class timing and permitted actions.
- No new standalone Learner Permits sidebar or administration page is required; the existing Stages accordion can perform all supported operations using the exposed API.
- Tenant access, role/permission checks and branch scope are enforced for each read/mutation, including nested IDs, historical records and file download.
- A user authorized for one branch cannot retrieve or mutate an inaccessible application via a direct permit ID. Tenant B cannot access Tenant A's permit or file references.
- Minimal instructor-facing readiness projection omits unnecessary private information and does not confer permit-management permissions.
- Mutation retries, double submission, transaction rollback and invalid state transitions are tested. Error responses do not expose other tenants' data.
- Stage summary and readiness remain correct as dates change without a manual status update. API date values remain consistent across frontend and backend.

## 13. Delivery order and verification

| Subchunk | Implementation scope | Completion checkpoint |
| --- | --- | --- |
| **13A** | Permit core, official dates, ownership, applicability, optional references | Record and retrieve actual permits securely |
| **13B** | Independently dated class entitlements, additional/withdrawn classes, current record invariants | Preserve class-specific histories and partial coverage |
| **13C** | Dynamic validity, configured calendar waiting and age checks, shared readiness | Future modules can evaluate each class on a proposed date |
| **13D** | Replacements/extensions/reissues, correction, lifecycle, stages, documents, existing finances | All cross-module changes preserve facts, history and consistency |
| **13E** | API summaries and frontend integration contracts, permission/audit and end-to-end verification | Existing Stages accordion can consume the full module without new navigation |

At the start, inspect the current repository and report discrepancies with the conceptual contracts. Make the smallest compatible architecture changes. At each checkpoint run focused tests; review migration/schema changes and transaction safety before proceeding. At the end run the applicable Prisma validation/generation, migration checks in a safe development/test environment, unit/integration/e2e tests, lint, typecheck and build using repository scripts. Do not run destructive migrations against production. Report actual commands and outcomes, files/modules changed, API contracts, relevant migration/backfill notes, known limitations and any failing or unexecuted checks. Do not claim the frontend implementation is complete merely because backend endpoints are available.

## 14. Explicitly out of scope

- Issuing, booking, renewing or validating official permits directly with DMT systems; direct DMT API integrations.
- Unconfirmed statutory renewal, replacement, reissue, waiting-period continuity or special-category exceptions inferred by the application.
- A separate Learner Permits sidebar module, administrative page, cross-application work queue or dashboard in this version.
- Automated expiry reminders, background expiry status jobs, automatic fee charging and a new payments ledger.
- Creating or evaluating official written examinations (reuse Chunk 12), independent medical clearance (reuse Chunk 10), or changing existing regulatory rules silently.
- Practical training scheduling, instructor/vehicle assignments, odometer tracking, QR attendance or training completion (Chunk 14).
- Practical-test scheduling, reattempts, official results or test readiness overrides (Chunk 15).
- Official licence issuance, award of vehicle classes and final financial closure (Chunk 16 / existing closure mechanism).

## 15. Definition of done

Chunk 13 is complete when an authorized school staff member can record an actual official learner permit and its selected application vehicle-class entitlements; later add, replace, extend, reissue or correct recorded evidence without losing history; and see trustworthy, independently evaluated class-specific validity and timing information inside the existing licence application's Stages accordion contract. The backend must support partial coverage and preserve valid written examination results and original class dates when another covered class is added. A later entitlement must start its own recognized learner period based on official evidence rather than the application amendment date. No separate Learner Permits navigation is introduced. Future practical training and practical test modules must be able to consume the shared, date-aware readiness services without implementing their own conflicting calculations. All actions retain existing tenant/branch isolation, permissions, document/financial integrity, regulatory versioning, explicit staff attribution and audited history.
