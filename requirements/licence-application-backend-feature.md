# DrivingSchoolHQ — Licence Application Foundation

## Backend implementation brief | Chunk 9 (9A–9F)

**Implementation status (reported by the owner):** 9A and 9B are complete. Resume with 9C — Application package pricing, payments and class amendments. The financial feature is integrated immediately after the completed draft-application foundation. Inspect the actual repository before implementing; do not redo completed work or reset existing data.

## 1. Objective and implementation instructions

Implement the licence application foundation for the Sri Lankan driving-school multi-tenant SaaS. This is the next feature after the completed vehicle-class, instructor, vehicle and customer modules.

The feature must support global regulatory configuration managed by platform administrators, branch-scoped licence applications for existing customers, application-specific document collection, advisory eligibility rules and acknowledgements, configurable stage applicability, and an application-specific QR identifier for a printable Student Training ID.

- Read the backend repository's `AGENT.md`, `CLAUDE.md` (where present), existing module conventions and the relevant backend-dev skills before making changes.
- Inspect the implemented customer, branch, global vehicle-class, branch-offered-class, file-storage, entitlement/access, RBAC and audit modules. Reuse their abstractions and naming conventions.
- Follow the existing NestJS modular-monolith and Prisma/PostgreSQL architecture. Use controller → application/domain service → repository interface/token → repository implementation → Prisma, consistent with the repository.
- Maintain the platform-admin and tenant operational boundaries. The two Next.js frontends consume backend APIs; this brief concerns backend implementation and API contracts, not frontend implementation.
- Implement in dependency order (9A–9F); resume at 9C after checking the current completed state. Review migrations, service invariants and tests for each subchunk before moving on. Use the architecture-reviewer agent for substantial schema, tenant-security and workflow changes.
- The entities and endpoint names below are conceptual, not instructions to ignore existing project conventions. Preserve the business invariants even if implementation names differ.
- Do not implement the full medical, training, examination, permit or licence issuance modules yet. Provide the foundation those modules will consume.

## 2. Agreed domain decisions

- `Customer` is a reusable, tenant-scoped person. Registration branch is historical origin, not permanent ownership.
- `LicenceApplication` is a branch-scoped case belonging to an existing customer. Never silently create a customer as part of application creation.
- The customer already has NIC and/or passport, personal/contact/address details, optional current profile photo and driving-related condition information. Reuse the implemented model rather than redefining it.
- No customer document vault is required. Identity documents, birth certificates and other collected evidence are tracked per application. Repeated checklist records across a person's applications are intentional.
- Document collection does not require a digital copy. One optional file per requirement is enough; no verification/approval workflow.
- A customer may have only one open licence application within the tenant, including drafts and cases on hold.
- The application references the applicable immutable published version of its global configuration.
- Eligibility rules are advisory for driving-school registration; acknowledgements are required for applicable registration guidelines before activation, but do not constitute DMT eligibility or override official requirements.
- Workflow applicability is configurable for existing software-supported stages; no generic no-code workflow engine.
- Theory training (written-test training) is distinct from the official written test.
- The printed Student Training ID and QR identify the application, not the customer.
- Each draft requires an initial agreed package price, staff attribution and optional actual advance; later receipts, price revisions, class amendments and financial closure are auditable and separate from platform billing.

## 3. Domain overview

```text
GLOBAL PLATFORM CONFIGURATION
LicenceApplicationType
  └── LicenceApplicationTypeVersion
        ├── ApplicationTypeVehicleClass[]
        ├── ApplicationTypeDocumentRequirement[] → DocumentType
        ├── ApplicationTypeStageRequirement[]
        └── ApplicationTypeEligibilityRule[]

TENANT OPERATIONS
Customer ── 1:N ── LicenceApplication ── N:1 ── Branch
                         │
                         ├── configurationVersionId (global)
                         ├── ApplicantSnapshot (including photo and conditions)
                         ├── ExistingLicenceSnapshot? → ExistingLicenceClass[]
                         ├── ApplicationVehicleClass[]
                         ├── ApplicationStage[] (shared or class-level)
                         ├── ApplicationDocumentRequirement[] → optional StoredFile
                         ├── ApplicationEligibilityAcknowledgement[]
                         ├── PackagePriceRevision[] / Payment[] / FinancialAdjustment[]
                         ├── ClassAmendment[] / FinancialClosure[]
                         └── applicationNumber + scanIdentifier
```

Use explicit relations for stable domain relationships. Use validated structured JSON only where variable rule parameters/evaluation evidence genuinely warrant it. Do not encode all state in one JSON document or one workflow status enum.

# Chunk 9A — Global regulatory configuration

## 4. Application type catalogue

Create a global, platform-admin-managed `LicenceApplicationType` catalogue. Do not represent application types solely as a hardcoded enum.

Initial types:

| Stable code           | Initial display name                |
| --------------------- | ----------------------------------- |
| `FIRST_LIGHT_LICENCE` | First Light Vehicle Licence         |
| `EXTEND_LIGHT_CLASS`  | Add Light Vehicle Class             |
| `FIRST_HEAVY_LICENCE` | Upgrade from Light to Heavy Vehicle |
| `EXTEND_HEAVY_CLASS`  | Add Heavy Vehicle Class             |

- These are driving-school operational categories, not necessarily the exact names of DMT services.
- Renewal and foreign-licence conversion are excluded from the initial catalogue/scope because the product focuses on driving-school workflows. Do not implement them now; do not make future support structurally impossible.
- Suggested fields: `id`, stable unique `code`, `name`, `description`, lifecycle/active status, `sortOrder`, timestamps.
- A platform admin can introduce a new type using supported stages and rules without changing an application-type enum. New executable stages or evaluator types still require development.
- Do not reuse a code for a different semantic meaning. Deactivate instead of deleting referenced types.

## 5. Versioning and publication

Introduce `LicenceApplicationTypeVersion`.

Suggested fields:

- `id`, `applicationTypeId`, `versionNumber`, `status` (`DRAFT`, `PUBLISHED`, `RETIRED`).
- `effectiveFrom` (date/time as appropriate), `publishedAt`, `publishedBy`, `changeSummary`, regulatory source/reference and verification notes.
- Version-specific display labels/instructions where historical rendering requires them.
- Child configurations for allowed classes, documents, stages and eligibility rules.

Rules:

- Unique `(applicationTypeId, versionNumber)`; version numbering and publication must be concurrency-safe.
- Only draft versions are editable. Published content and its child configurations are immutable. Retirement may change availability for new cases, not the historical content.
- Editing an existing published type's requirements means cloning/creating a new draft version, reviewing it and publishing it.
- Resolve a single applicable published version for new applications using the backend-controlled effective date. Future-effective versions must not apply early; prevent ambiguous overlapping effective configurations (e.g. unique effective dates and deterministic latest-effective resolution).
- Existing applications, including drafts, retain the version selected when created. Never silently reconfigure existing cases after publication. Explicit migration of open cases, if eventually needed, is a separate audited workflow, out of scope now.
- Tenant APIs are read-only for global configuration and only offer active types with applicable published versions. Historical version data remains readable to authorized users of existing applications.
- If the frontend selected an outdated version before creating a draft, return a meaningful stale-configuration response and require refresh/review rather than silently changing the expected checklist/rules.
- Publication validates all references, class mappings, stage scope and applicability, supported rule parameters, uniqueness, and known dependencies. Allow incomplete regulatory research to remain in a draft; never invent an authoritative rule to make publishing easier.
- Platform audit records must include type/version, actor, publish/retire event and change summary.

## 6. Global document catalogue and requirements

Introduce a global `DocumentType` catalogue (stable code, name, description, active flag, sort order, timestamps). Platform admins can add document types without a backend enum migration.

Initial types:

| Code                        | Meaning                                                |
| --------------------------- | ------------------------------------------------------ |
| `IDENTITY_DOCUMENT`         | Accepted NIC or passport evidence                      |
| `BIRTH_CERTIFICATE`         | Original birth certificate where applicable            |
| `MEDICAL_CERTIFICATE`       | Applicable medical fitness certificate                 |
| `EXISTING_DRIVING_LICENCE`  | Current driving licence / evidence of existing classes |
| `PASSPORT_SIZE_PHOTOGRAPHS` | Physical photographs for offline processing            |

Use a single `IDENTITY_DOCUMENT` requirement with instructions about accepted alternatives, not mandatory NIC AND passport requirements. Customer identity acceptance in DrivingSchoolHQ does not establish DMT acceptance of a particular identity document.

`ApplicationTypeDocumentRequirement` belongs to a version and defines document type, required/optional flag, label/instructions snapshot, sort order and optional applicable vehicle-class restrictions if needed. No file reference or tenant data belongs here. If alternative groups are needed beyond the initial identity requirement, use a simple supported OR grouping; do not introduce arbitrary expressions.

### 6.1 Initial document matrix

| Document                   | First light    | Add light | First heavy    | Add heavy      |
| -------------------------- | -------------- | --------- | -------------- | -------------- |
| Accepted identity document | Required       | Required  | Required       | Required       |
| Original birth certificate | Required       | Optional  | Not configured | Not configured |
| Medical certificate        | Required       | Required  | Required       | Required       |
| Existing driving licence   | Not configured | Required  | Required       | Required       |
| Passport-size photographs  | Optional       | Optional  | Optional       | Optional       |

- Photographs are **optional in the product checklist**: the agreed offline-office instruction is two black-and-white passport-size photographs with a white background; digital-capture offices take the photograph. Do not describe the offline DMT requirement itself as optional.
- Keep these physical photographs separate from the customer's digital profile photo used for the Student Training ID.
- For extensions, current licence evidence should identify existing classes. The structured existing-licence snapshot (below) is separate from optional scans.
- A document marked required is a checklist requirement, not necessarily an activation prerequisite. Outstanding physical documents may be collected later. Do not require all checklist items or any uploaded copies before activation.
- Any additional document types (e.g. supporting police reports, adapted-vehicle registration evidence) must be configured based on confirmed applicability, not universally seeded as mandatory.

## 7. Version-specific allowed vehicle classes

Create `ApplicationTypeVehicleClass` or equivalent version-scoped relationship to the existing global vehicle-class catalogue.

- The selected vehicle class must be active/eligible in both the application type version and the selected branch's offered subset.
- Do not infer licence application classifications from driving-school grades. Grade controls what the branch is permitted to offer, not the applicant's licensing path.
- Suggested baseline for review: A1, A, B1, B for light templates; C1, C, D1, D for heavy templates. CE, DE require explicit review of applicable upgrade/extension pathways and existing-class requirements before enabling. Do not assume all heavy classes can be requested directly from a light licence.
- G, G1, J and any special-purpose categories must be mapped only after confirming the relevant procedures.
- Treat the suggested mappings as initial configuration candidates, not an exhaustive DMT legal classification. Where requirements are unknown, leave the relevant class/type combination unpublished or explicitly unavailable until reviewed.
- Return the intersection of the version's allowed classes and branch-offered classes in the application creation options API. Enforce again at creation and on draft edits/activation; never trust frontend filtering.
- Historical applications keep their recorded class selections when global configuration or branch offerings change. Do not silently remove classes from active/finalized applications. Flag conflicts for future operational review.

## 8. Supported workflow stage catalogue

System-defined stage types (adapt names to existing conventions):

```text
MEDICAL_ASSESSMENT
THEORY_TRAINING          # UI label: Written Test Training
WRITTEN_TEST
LEARNER_PERMIT
PRACTICAL_TRAINING
PRACTICAL_TEST
LICENCE_ISSUANCE
```

- Application types and document types are database-driven. Executable stage types are system-defined; admins cannot create new backend capabilities by entering a stage name.
- `THEORY_TRAINING` is driving-school instruction/preparation. `WRITTEN_TEST` is the official examination. Keep their records and outcomes independent when implemented later.
- Theory/practical training are enabled school activities, not automatically statutory pass/fail prerequisites.
- `ApplicationTypeStageRequirement` defines version, supported stage type, applicability, scope, ordering and optional instructions/class applicability. Use order for display, not as an inflexible state machine.
- Supported applicability: `REQUIRED`, `OPTIONAL`, `EXEMPT`, `CONDITIONAL`. OPTIONAL can be enabled school activity; EXEMPT means it does not need to be performed, not passed; CONDITIONAL requires an explicit determination.
- Keep progress independent of applicability.

### 8.1 Initial workflow applicability matrix

| Stage                 | First light      | Add light              | First heavy      | Add heavy                                                                   |
| --------------------- | ---------------- | ---------------------- | ---------------- | --------------------------------------------------------------------------- |
| Medical assessment    | REQUIRED         | REQUIRED               | REQUIRED         | REQUIRED                                                                    |
| Written test training | OPTIONAL/enabled | EXEMPT                 | OPTIONAL/enabled | CONDITIONAL (linked to written test)                                        |
| Written test          | REQUIRED         | EXEMPT                 | REQUIRED         | CONDITIONAL                                                                 |
| Learner permit        | REQUIRED         | REQUIRED for new class | REQUIRED         | CONDITIONAL, confirm applicability                                          |
| Practical training    | OPTIONAL/enabled | OPTIONAL/enabled       | OPTIONAL/enabled | OPTIONAL/enabled                                                            |
| Practical test        | REQUIRED         | REQUIRED for new class | REQUIRED         | Required for new class subject to confirmed entitlements/applicable process |
| Licence issuance      | REQUIRED         | REQUIRED               | REQUIRED         | REQUIRED                                                                    |

- If written test is required, enable theory training. If officially exempt, default theory training to not required. Unresolved written-test applicability must not silently become exempt.
- For add-heavy cases, staff must confirm the actual written-test requirement for the requested combination with DMT. A conditional requirement is not permission for the school to waive an official test.
- Do not seed unknown heavy-to-heavy permit/test combinations as conclusively exempt. Use conditional review where necessary, with explicit staff confirmation and evidence notes. If applicability differs by class, represent it at the supported scope or restrict unsupported mixed-class combinations until the workflow can represent them accurately.
- Activities can overlap in time where appropriate (e.g. theory training while medical evidence is being collected). No generic stage completion endpoint that can falsely mark an official test passed.

## 9. Eligibility rules — supported, configurable, advisory

Create `ApplicationTypeEligibilityRule` per immutable version.

Suggested fields:

- `id`, `applicationTypeVersionId`, stable `code` within version, `title`, `description`/instructions.
- `ruleType`, validated `parameters`, `evaluationPoint`, optional applicable vehicle-class relationships.
- `requiresAcknowledgement`, `sortOrder`, optional regulatory reference/verification note.

Supported rule types (implement only known, typed evaluators):

```text
INFORMATIONAL
MINIMUM_AGE
MINIMUM_HEIGHT
EXISTING_LICENCE_REQUIRED
EXISTING_VEHICLE_CLASS_REQUIRED
MINIMUM_LICENCE_HOLDING_PERIOD
MINIMUM_PERMIT_HOLDING_PERIOD
MAXIMUM_PERMIT_VALIDITY
MAXIMUM_MEDICAL_CERTIFICATE_AGE
```

- Platform admins configure parameters and descriptions; backend validates them against a schema for the selected type. Reject unknown rule types, invalid ranges, units, unknown classes or unsupported evaluation points at publication.
- Never execute admin-supplied JavaScript, SQL or arbitrary expressions. No generic rules DSL or no-code engine.
- Use structured JSON for variable rule parameters where appropriate, with server validation; use relations for class mappings as appropriate.
- Advisory rules do not reject school registration because the applicant does not yet meet a DMT age, holding-period or height guideline. Hard system invariants (tenant/branch, authorization, valid type/class selection, duplicate prevention) are enforced independently.
- Acknowledgement does not establish fitness, legal eligibility, official approval or permission to drive/take a test.

### 9.1 Evaluation points

Use stable supported points such as:

| Point                | Example                                                           |
| -------------------- | ----------------------------------------------------------------- |
| `REGISTRATION`       | School intake/advisory review                                     |
| `DMT_APPLICATION`    | Qualifying licence holding period as of official application date |
| `MEDICAL_ASSESSMENT` | Medical certificate recency                                       |
| `WRITTEN_TEST`       | Exam age                                                          |
| `LEARNER_PERMIT`     | Actual permit validity                                            |
| `PRACTICAL_TEST`     | Exam age and waiting period for the relevant class                |

Distinguish the school's registration/draft/activation timestamps from `dmtApplicationDate` and actual/planned exam dates. Do not substitute the system creation date for the official DMT application date. Store an official application date when known; clearly identify planned-date previews if used.

### 9.2 Initial eligibility/timing seed specification

The following are agreed initial product requirements based on the planning discussion. They are **not a newly verified complete legal rule matrix**. See section 10 for publication controls and items requiring confirmation.

#### First light-vehicle licence

- Minimum age 17 to register with DMT and sit written test. School intake can occur before the threshold with advisory warning/review.
- Minimum age 18 to sit practical test.
- At least 3 calendar months elapsed since issuance of the relevant learner permit before practical test.
- Permit may be issued for up to 18 months; use actual recorded expiry for validity later.
- Medical certificate obtained within the preceding six months from NTMI, according to previously discussed DMT guidance; configure as a rule with the appropriate reference date confirmed before publication.

#### Add light-vehicle class

- Applicant holds an existing driving licence.
- Official written test exempt; theory training not required by default.
- Practical test for newly requested class remains applicable; existing driving experience does not imply automatic exemption.
- Learner permit for the **new class** must have been issued at least 3 calendar months before practical test, as agreed in the planning requirements.
- Practical-test age and medical recency requirements should be configured consistently with confirmed DMT rules (proposed age 18 and six-month medical recency, to confirm where necessary).
- Use actual class entitlement/permit coverage rather than an unrelated older learner permit.

#### Upgrade from light to heavy vehicle

- Existing qualifying light class: B or B1 (capture actual entitlement and first-obtained date). Confirm whether particular requested heavy classes impose additional prerequisites; do not require both B and B1 by default.
- Minimum qualifying holding period: 24 calendar months by the actual DMT application date.
- Minimum age 20 for written test and 21 for practical test.
- At least 3 calendar months from relevant learner permit issuance to practical test.
- Permit maximum validity guideline: 18 months; actual recorded expiry remains authoritative.
- Height thresholds, scoped to applicable requested classes (class mapping to be reviewed against current DMT rules):
  - C1/D1: 4 ft 10 in = 147.32 cm.
  - C/D: 5 ft = 152.40 cm.
- Do not apply those height rules to CE/DE or other special categories without confirmed mapping.
- Medical certificate recency guideline: preceding six months, with confirmed reference date.

#### Add heavy-vehicle class

- Record current licence, held classes, per-class acquisition dates where available and the specific additional class(es) requested.
- Review requested class against existing entitlements. Confirm any combination-specific qualification, timing, age, height, medical or permit requirement with DMT before publishing a definitive rule.
- Written test conditional, not freely optional: staff records whether the official requirement is required/exempt after confirmation. Theory training follows written-test applicability.
- No blanket 24-month holding-period rule or exemption copied from first-heavy or light-extension templates without confirmation.
- Where needed, use an informational rule requiring staff review of the existing entitlements and applicable class combination.

### 9.3 Date calculations and missing data

- Use date-only domain values for DOB, class-acquisition dates and official document dates; use the established Sri Lanka business timezone for interpreting local calendar dates.
- Add calendar months/years rather than 90-day/730-day approximations. Define/test month-end and leap-year handling (clamp to last day of target month when necessary, unless a confirmed official rule requires otherwise).
- Evaluate age at the relevant event date. A 17-year-old may be ready for written test but not practical test; do not treat that as a registration failure.
- Future earliest practical date preview = later of relevant minimum-age date and relevant permit-issue date + required months, subject to actual permit expiry and other applicable conditions.
- Never assume a missing date is a pass or calculate from an unrelated date. Use `UNKNOWN` / `NOT_YET_APPLICABLE` as appropriate.
- Use actual learner permit expiry when available; do not automatically set every expiry to 18 months.
- Do not create placeholder medical/permit/test domain records merely to support this chunk's evaluators. Rules depending on future modules can be stored, explained and marked not yet applicable or unknown until the data is available.

## 10. Regulatory verification and seed publication

- The four templates, document matrix and advisory timing rules reflect product decisions and the requirements supplied during planning. They should not be treated as legal determinations by the software.
- Reference points for platform-admin review: DMT new driving licence guidance (`https://dmt.gov.lk/index.php?id=48&lang=en&option=com_content&view=article`), extension guidance (`https://dmt.gov.lk/index.php?Itemid=167&id=51&lang=en&option=com_content&view=article`), and global vehicle classes (`https://dmt.gov.lk/?Itemid=163&id=46&lang=en&option=com_content&view=article`). These are previously discussed references, not independently rechecked during authoring of this brief.
- Explicitly confirm heavy-to-heavy combinations, CE/DE pathways, G/G1/J classification, class-specific entitlements and restrictions, qualifying light class details, precise medical validity reference dates and any uncertain extension requirements before definitive production publication.
- Seed idempotently by stable codes/version identifiers; never overwrite published configurations during a routine seed run. Use drafts for unconfirmed mappings or rule sets, and conditional/informational rules where confirmation per case is legitimately required.
- Avoid blocking all development on unknown regulatory combinations. Use verified/supported combinations for initial availability and keep incomplete configurations in draft for review. Record unresolved items in the implementation report.

## 11. Platform and tenant configuration APIs

Follow existing API routing, DTO, RBAC and error conventions. Provide use cases for:

- Platform admin: list/create/update/deactivate application types and document types; create/clone/edit draft versions; manage allowed classes, document requirements, stage requirements and eligibility guidelines; validate/publish/retire versions; view version history.
- Tenant: list active types and their applicable published versions; fetch creation options (allowed branch/type class intersection, document/stage definitions, guidelines and input requirements); read the pinned historical configuration for an accessible application.
- No tenant write access to global regulatory configuration. No platform administrative privilege implied by a tenant role. Platform admins do not gain unrestricted access to tenant personal data through configuration endpoints.

# Chunk 9B — Licence application core

## 12. LicenceApplication aggregate

Suggested fields:

```text
id, tenantId, branchId, customerId
applicationTypeVersionId
applicationNumber, scanIdentifier
status
registeredAt/createdAt, activatedAt?, finalizedAt?
dmtApplicationDate?
createdByUserId, updatedAt
```

- Use an existing active Customer. Validate tenant membership, authorized customer access and minimum identity data (NIC and/or passport according to the existing customer model).
- Derive operational branch from trusted `X-Branch-Id` context on creation. Validate branch belongs to authenticated tenant, is valid for operations, and user has access. Do not trust tenant/branch IDs in request bodies.
- Customer may originate from another branch in the tenant. Do not duplicate or change its registered origin. Tenant-wide customer lookup for reuse is permitted only under the existing authorized lookup policy.
- Application branch is not dynamically derived from the customer. Do not implement ordinary application transfers between branches in this chunk.
- Generate a human-readable tenant-unique `applicationNumber` using existing business-number conventions (e.g. `LA-2026-000125`). Do not use count()+1; use concurrency-safe sequence/counter or equivalent. Do not use the application number as an authorization credential.
- Generate the opaque globally unique `scanIdentifier` at draft creation (see 9F).

## 13. Overall lifecycle and one-open-application invariant

| Status      | Meaning                             | Open slot? |
| ----------- | ----------------------------------- | ---------- |
| `DRAFT`     | Persisted incomplete registration   | Yes        |
| `ACTIVE`    | Activated school application        | Yes        |
| `ON_HOLD`   | Temporarily paused case             | Yes        |
| `COMPLETED` | Case finalized successfully         | No         |
| `REJECTED`  | Case definitively rejected/closed   | No         |
| `CANCELLED` | Case cancelled                      | No         |
| `ABANDONED` | Case explicitly closed as abandoned | No         |

- A customer can have only one open application per tenant across all branches and all application types. No per-class exception in V1.
- Check existence for good UX, but enforce concurrency safety at database level. Suggested PostgreSQL partial unique index (adapt mapped table/column names and enum values):

```sql
CREATE UNIQUE INDEX unique_open_customer_application
ON licence_applications (tenant_id, customer_id)
WHERE status IN ('DRAFT', 'ACTIVE', 'ON_HOLD');
```

- Use supported Prisma schema/migration features in the installed project version or an explicit SQL migration where necessary. Preserve the index through later migration workflows. Test simultaneous creation in real PostgreSQL.
- Map conflicts to `CUSTOMER_HAS_OPEN_APPLICATION` (or project standard). Return existing draft/application navigation details only if actor may access the relevant branch/application. Otherwise provide a minimal conflict response, without personal or unauthorized case details.
- An abandoned draft must be explicitly finalized/cancelled; no implicit expiry or deletion releasing the slot without an agreed policy.
- DRAFT → ACTIVE or authorized cancellation/abandonment; ACTIVE ↔ ON_HOLD; explicit authorized finalization with reason/outcome metadata as appropriate. Prefer explicit transition use cases over arbitrary status updates.
- Do not expose unrestricted COMPLETED/REJECTED transitions that falsely imply official issuance or exam outcome. Completion criteria and official rejection records will be provided by future modules. If administrative finalization is supported now, record its reason and distinguish it from official DMT outcomes.
- No automatic reopening of finalized cases in V1; if an explicit audited reopen is introduced, enforce the same unique-open invariant.
- Failed written/practical attempts in future remain inside the same open application; a failed attempt is not automatically a rejected application.
- Terminal transitions must also enforce the financial closure rules in the financial requirements in Chunk 9C, including a reason and actor for outstanding balances. Closure is not automatic settlement.
- Never delete historical applications through normal workflows. Do not use a single `currentStage` field as the workflow authority.

## 14. Draft creation after Step 2

Frontend contract:

1. Select existing customer by NIC/passport/customer number/name. If absent, create customer through the existing separate module and return to selection.
2. Select application type, requested classes, relevant existing licence details. Show applicant summary and applicable guidance. Capture the agreed package price, notes, staff attribution and optional advance payment (see financial requirements in Chunk 9C).
3. Persist DRAFT immediately after Step 2. Then collect documents, upload optional copies and review guidelines against that saved draft.
4. Review applicant details, required acknowledgements and activate when registration conditions are met. Print ID after activation.

Backend creation transaction should:

- Resolve/validate the applicable published configuration version.
- Validate customer and branch, requested classes and one-open rule.
- Generate application number and scan identifier.
- Create `LicenceApplication`, initial `ApplicantSnapshot`, relevant `ExistingLicenceSnapshot`, requested-class records, generated document checklist and stage instances together (as soon as their respective subchunks are integrated).
- Create the initial package price revision and any actual advance receipt atomically with the draft. Return the saved draft identifier, financial summary, state and appropriate next-action data. Incomplete document collection, missing photo and missing advisory acknowledgements are allowed at draft creation.
- Consider existing idempotency conventions to make retries after a lost response safe; unique open-case enforcement prevents duplicate cases regardless.
- Resume uses persisted draft configuration, classes, snapshot and checklist rather than creating another draft.

## 15. ApplicantSnapshot — current customer versus historical applicant

- Store a snapshot of relevant customer information at draft creation: actual implemented name fields (e.g. last name, other names, name with initials), DOB, NIC/passport and issuing country where applicable, contact/address, nationality, relevant height if captured, current immutable photo reference and relevant driving-condition flags. Capture only data needed for the application.
- Do not blindly copy unrelated sensitive customer fields (e.g. blood group) without a defined operational need.
- Store minimal relevant driving-condition snapshot (hearing impairment, monocular vision, physical disability, other as supported by existing customer model) and special-assessment indicator. Do not infer medical eligibility.
- Existing customer data can continue changing. Draft snapshot may be explicitly refreshed from the Customer via an authorized, audited action; do not dynamically overwrite it on every read.
- Activation locks the snapshot (including photo and relevant conditions). Existing applications must retain the identity and photo used at activation. A later correction, if necessary, requires an explicit audited version/correction process; do not implement unrestricted edits of locked data.
- Missing current photo is allowed for a draft; require valid snapshot photo before activation for this agreed Student Training ID workflow. Provide a clear error and refresh path.
- Reuse immutable stored-file references; no physical copy necessary if the existing storage system guarantees immutability. Never overwrite the historical object. Protect referenced snapshot photos from ordinary unreferenced-file cleanup.
- Customer profile photo is not the optional physical-photo checklist upload.

## 16. ExistingLicenceSnapshot and held classes

Introduce structured application-specific information for extension/upgrade types, not only an uploaded licence scan.

```text
ExistingLicenceSnapshot (0..1 per application)
  licenceNumber?, currentCardIssuedAt?, expiresAt?
  ExistingLicenceClass[]
    vehicleClassId
    firstObtainedAt?
```

- Existing licence details are relevant to add-light, first-heavy and add-heavy cases. Capture known data at Step 2; missing/unconfirmed regulatory evidence may remain unknown and reviewed as advisory rather than fabricating values or blocking an otherwise valid school draft.
- Distinguish the current card's issue date from the original class entitlement/acquisition date. A renewed card does not reset the period for which a qualifying class has been held.
- Evaluate the 24-month heavy-upgrade rule from a confirmed qualifying class's original date at the relevant DMT application date.
- Unique existing class per snapshot; validate class references. Store date and licence details as recorded evidence, not official verification.
- Existing licence document checklist state remains independent of structured information.
- Review requested classes against explicitly held classes. Future `VehicleClassEntitlement` mappings can model derived entitlements (including restrictions); do not invent equivalence mappings now. Known already-held classes should prompt review; do not label unverified entitlement combinations as approved.
- Existing licence details are editable while draft; preserve the activation-time record. Future corrections must be audited and invalidate affected guideline acknowledgements as appropriate.

## 17. ApplicationVehicleClass

Create a real child record per requested class (unique application/class combination).

- Store `applicationId`, `tenantId` where required by security conventions, `vehicleClassId`, minimal lifecycle status if needed (`ACTIVE`, `CANCELLED`, `COMPLETED`), timestamps.
- Validate at least one selected class and no duplicate classes; validate class is offered by the branch and allowed by the pinned application version.
- Preserve class-specific identity for future training, permit coverage, practical-test attempts and issuance. No JSON list as the sole relationship.
- Permit draft edits only under explicit use cases. For changed class selection, reconcile generated checklist/stages/eligibility review atomically; do not silently delete evidence already collected. Require explicit review/removal if a change would orphan collected evidence. Preserve historical audit.
- Prefer locking application type and configuration version at draft creation; if staff need a different type, use an explicit audited reconfiguration workflow or cancel and create a new draft. V1 may choose cancel/recreate to avoid complex migrations of existing draft data.
- After activation, no ordinary changes to requested classes via generic PATCH. Explicit audited class amendments are now in scope; use the financial requirements in Chunk 9C to preserve history, reconcile requirements and confirm the revised package price.

## 18. Core query and transition APIs

Conceptual tenant endpoints, adapt to project conventions:

```text
GET    /tenant/licence-applications/options
GET    /tenant/licence-applications
POST   /tenant/licence-applications
GET    /tenant/licence-applications/:id
PATCH  /tenant/licence-applications/:id              # allowed draft fields only
POST   /tenant/licence-applications/:id/refresh-applicant-snapshot
POST   /tenant/licence-applications/:id/activate
POST   /tenant/licence-applications/:id/hold
POST   /tenant/licence-applications/:id/resume
POST   /tenant/licence-applications/:id/cancel
GET    /tenant/customers/:id/licence-applications
```

- Support list pagination, stable sorting, search by application number/name/customer number/NIC/passport and filters by status/type/class. Use existing normalized customer identity search policy and parameterized queries. Return snapshot applicant data for historical display.
- Normal list/detail/mutations are branch-scoped. Customer application history returns only authorized applications, not unrestricted cross-branch records. Provide authorized tenant-wide lookup only where explicitly permitted.
- Activation checks current system invariants, valid snapshot photo, applicable registration acknowledgements and authorized actor. Missing optional uploads or uncollected documents do not prevent activation; unmet advisory guidelines do not prevent activation after review. Do not bypass later official test/permit requirements.

# Chunk 9C — Application package pricing, payments and class amendments

## Incremental backend implementation brief — resume here after completed Chunk 9B

### 1. Scope and implementation instructions

- The user reports that implementation through 9B is complete. Inspect the actual repository and current plan; do not reimplement completed features or reset existing data.
- Extend the existing draft-creation flow after selecting the application type and requested classes. Capture the promised package price, notes, staff attribution and any actual advance payment before saving the draft.
- Support later instalments, price revisions, class additions/withdrawals, financial closure, and an auditable financial history suitable for future reports.
- These are tenant driving-school customer finances, not SaaS subscription billing (`TenantInvoice`, `TenantPayment`) or platform revenue. Reuse suitable existing customer-finance infrastructure if present; do not create a parallel ledger blindly.
- Follow the existing NestJS modular-monolith, repository/DI/Prisma conventions, centralized tenant access, branch context, RBAC, audit and backend-dev skills. Use architecture-reviewer for financial invariants, migrations and concurrency review.
- The fields and API names here are conceptual; adapt them to actual repository conventions. The product rules and invariants are mandatory unless identified as recommended or deferred.
- Do not introduce automated payment gateways, full accounting, taxation, formal invoicing, or a configurable package catalogue now. Staff manually record actual payments received. This is an application receivables and collection foundation.

### 2. Domain separation

```text
LicenceApplication
  ├── ApplicationVehicleClass[]
  ├── ApplicationClassAmendment[]
  │     └── class additions/withdrawals (historical evidence)
  ├── ApplicationPackagePriceRevision[]
  ├── ApplicationPayment[]
  ├── ApplicationFinancialAdjustment[] (waiver/refund/correction, if not in existing ledger)
  └── ApplicationFinancialClosure[] (or explicit finalization record)
```

- Application lifecycle and financial settlement are independent. An ACTIVE case can be fully paid; a COMPLETED or ABANDONED case can have an outstanding receivable or refundable credit.
- The price agreement is not a payment. A price reduction is not a refund. A waiver is not cash received. A recorded receipt is not proof of official DMT eligibility.
- Maintain an append-only history for financial entries and class amendments. Never reconstruct historical balances from the current package price alone.
- The application keeps its original branch ownership, customer, application number, scan identifier, configuration version and activation-time applicant snapshot. Financial changes must not create a replacement case or change the QR.

### 3. Draft creation — initial price agreement

Extend the existing Step 2 with:

- `agreedPackagePrice` (required, nonnegative exact LKR amount; zero-price packages are permitted with an explicit reason/notes as a recommended policy).
- `packageNotes?` (what is included or any commercial agreement/discount details).
- `agreedByUserId` — normally derived from the authenticated staff actor; optionally allow authorized attribution to a different eligible tenant staff member if the price was promised by that person. Keep the actual `recordedByUserId` independently; never trust a client-supplied actor ID as proof of identity.
- `agreedAt` (when agreed, default to server time; if backdating is supported, restrict it and retain the true server recording timestamp).
- Optional advance payment amount, method, actual received date, reference and notes. Zero/no payment means no payment row. Partial and full payment are valid.
- Do not treat the agreed package price as a regulatory rule or platform-admin configuration. It is a tenant's application-specific commercial agreement.
- Require explicit confirmation of package amount; never default an absent amount to zero. Use an exact decimal/money representation (e.g. PostgreSQL numeric/Prisma Decimal with two decimal places, or integer minor units if already standard). Never use binary floating point for money; serialize safely in DTOs. LKR only in V1; reject mixed currencies and unsupported precision.

Atomic draft creation: validate all existing customer/branch/class/version/one-open rules, create the draft and required children, create revision 1 of the price agreement, record any advance receipt, and reliably audit. Any failure rolls back the whole operation. Support retry-safe commands using existing idempotency conventions. No advance payment should be recorded twice after a lost response.

Existing drafts created before the migration: do not invent a package price, payment or staff attribution. Represent an uninitialized financial agreement explicitly and provide an authorized initialization action; report affected records and require a recorded agreement before activation under the new policy. Do not retroactively block historical read access or fabricate old receipts.

### 4. Package price revisions

Recommended `ApplicationPackagePriceRevision` fields:

```text
id, tenantId, applicationId
revisionNumber, previousRevisionId?
previousAmount? (null for initial agreement)
agreedAmount, currency (LKR)
reasonCode (INITIAL, CLASS_ADDED, CLASS_WITHDRAWN, CLASS_AMENDMENT, DISCOUNT, CORRECTION, OTHER)
reason/notes?
classAmendmentId? (explicit link for class changes)
agreedByUserId, recordedByUserId
agreedAt, createdAt
```

- Revision 1 records the original promised total; all later revisions record the new TOTAL price, not the delta alone. Calculate signed difference between old and new amounts for display.
- Unique revision number per application; allocate it safely under the application lock/optimistic concurrency convention. Never overwrite or delete an old agreement.
- Support an authorized price-only change with a required reason. Do not require a class change to grant a discount or correct a price.
- For a class amendment, require explicit confirmation of the new total price or explicit confirmation that the price remains unchanged. Do not automatically calculate the new amount from the number of classes, or infer a pro-rata discount.
- If price remains unchanged, preserve the amendment and its explicit price confirmation; either link an unchanged revision or store that confirmation on the amendment. Choose one consistent approach.
- A current-price snapshot on the application is optional for performance; update transactionally with the ledger and never allow independent editing. The latest accepted revision is authoritative.
- A price reduction below net cash collected creates a refundable credit; do not modify or erase past payments. A price increase increases the balance without recording cash that was not received.

### 5. Recording payments and correcting mistakes

Recommended `ApplicationPayment` fields (or equivalent existing receipt ledger):

```text
id, tenantId, applicationId, branchId
amount, currency
paymentMethod (e.g. CASH, BANK_TRANSFER, CARD, OTHER)
receivedAt (actual receipt date/time)
recordedAt (server timestamp), recordedByUserId
receivedByUserId? (if different, authorized attribution only)
referenceNumber?, notes?
receiptNumber? (if existing business-number convention supports it)
idempotencyKey/command reference (follow project standard)
```

- Accept any positive amount up to the current amount due for ordinary receipts; no minimum instalment schedule and no required advance. Permit a deliberate excess receipt only through an explicitly authorized credit/overpayment policy, not accidentally. Price reductions can create credits regardless of this policy.
- Multiple payments can be received on different dates or the same date. Each is an independent transaction. Never record a zero or negative receipt. Never auto-create a payment on package agreement, activation, class change or completion.
- Staff may record actual payments whenever received, including while DRAFT, ACTIVE or ON_HOLD. Allow authorized collection of an existing receivable after finalization without reopening the operational application (recommended); a fully settled closed case must not accept arbitrary new charges/receipts.
- Never silently edit/delete a recorded financial transaction. Use an explicit authorized reversal/correction referencing the original entry, with a reason and actor; replacement receipt if needed. Prevent multiple reversals or reversing more than allowed. A correction of an erroneous receipt is not a customer cash refund.
- For actual money returned to a customer, record a separate REFUND transaction with amount, actual refund date, actor, reason, and reference/notes; link to the original receipt(s) where applicable. Limit refunds to valid refundable credit under the chosen policy and never refund more than net cash held. Do not assume an automatic refund after a discount.
- In this feature, refunds/waivers/reversals may use a small typed adjustment ledger or reuse existing financial transactions. If implementing a single ledger, distinguish all event types explicitly and enforce their individual invariants. Do not represent price revisions as payments.

### 6. Financial calculations and state

Use exact arithmetic, with consistent signs and correction treatment:

```text
currentPackagePrice = latest agreed total
validReceipts = receipts less receipt corrections/reversals
netCollected = validReceipts - actual refunds (net of refund corrections)
netWaived = authorized waivers less their reversals, if supported
netCharge = currentPackagePrice - netWaived
signedBalance = netCharge - netCollected
outstanding = max(signedBalance, 0)
credit = max(-signedBalance, 0)
```

- Validate that waivers cannot exceed the currently collectible amount; prevent negative net charge and invalid negative net cash. If a later price revision would make a prior waiver inconsistent, require an explicit audited waiver adjustment or reject the revision until resolved. Do not silently reverse a waiver.
- Return original agreed price, current agreed price, net collections, refunds, waived amount, outstanding and refundable credit as separate fields. Use the same backend calculator for all views and finalization checks.
- Suggested derived settlement states: `UNPAID`, `PARTIALLY_PAID`, `SETTLED`, `CREDIT_DUE`; optionally expose `HAS_WAIVER` independently and `UNINITIALIZED` for migrated cases. A zero-price agreement is settled without a receipt. A waived amount is not equivalent to a payment; distinguish settlement from paid-in-full.
- Do not allow frontend clients to submit authoritative `paidAmount`, `balance`, or settlement status. If stored projections are needed, keep them transactional/rebuildable and reconcile against source records.

### 7. Class amendments during the application

This extends the earlier rule that ordinary requested-class edits were restricted to drafts. Add an explicit amendment use case for DRAFT, ACTIVE and ON_HOLD rather than allowing a generic PATCH on active classes.

- Capture the before/after requested-class sets or structured amendment lines, reason, optional customer request notes, agreed price before/after, staff actor, date and links to corresponding package revision. Use an application-scoped immutable `ApplicationClassAmendment` record with add/withdraw actions.
- Validate tenant and branch, current application lifecycle, expected version, pinned application-type allowed classes, branch current offerings for additions, and duplicate prevention. Keep at least one active requested class; if withdrawing the last one, use explicit case cancellation/abandonment rather than an empty active application.
- Do not permit arbitrary changes to licence type or pinned regulatory configuration. If an added class requires another application type or an unsupported official process, reject the amendment with an actionable message and require an explicit future reconfiguration/closure workflow. A school commercial amendment does not imply DMT approval.
- Withdraw a class using explicit status/withdrawal metadata instead of hard-deleting the child record. Preserve its training, attendance, test attempts, permits, document evidence, and other historical references. Do not mark a withdrawn class as passed/completed.
- Reconcile generated stages and checklist requirements, retaining collected evidence. Invalidate only affected eligibility acknowledgements; preserve their history. For future workflow modules, enforce restrictions for already-issued/completed classes, pending bookings, official submissions and permit coverage. Do not silently grant additional DMT permissions or erase prior official outcomes. If current code lacks required safeguards, reject unsafe amendments until the relevant module supports them.
- If re-adding a previously withdrawn class is allowed, use an explicit audited reactivation/amendment policy that respects existing unique application/class constraints and previous records. Do not reset historical training/test evidence; if safe lifecycle semantics are not yet available, defer re-add and return a clear error.
- Price agreement revision/confirmation, amendment, class status changes, stage/document reconciliation, affected review invalidation and audit must commit atomically. A failed amendment must not change the price. A standalone price change may be a separate authorized command.
- If a printed Student Training ID contains class labels, return updated current active classes on authorized reprint, while preserving prior issuance/print audit and unchanged QR identity. The frozen applicant snapshot is not modified by a commercial/class amendment.
- No amendments or price changes on finalized applications through normal operations. Corrections after closure require a dedicated privileged audited process; do not reopen the case implicitly.

### 8. Financial closure and outstanding amounts

- Apply the financial check to all terminal lifecycle transitions (`COMPLETED`, `ABANDONED`, `CANCELLED`, `REJECTED`), including drafts being cancelled after receiving an advance. Preserve existing official completion/rejection guards; payment or manager acknowledgement cannot substitute for those guards.
- Calculate the current financial summary on the backend at the moment of finalization, not from a client-provided balance. When there is an outstanding amount, require a nonblank reason and authenticated finalizing actor. Do not force staff to record a fictional payment to close a case.
- Recommended disposition choices: `KEEP_RECEIVABLE` (amount remains due and appears in collection reports) or `WAIVE_OUTSTANDING` (authorized waiver record with amount, reason and actor). Default to retaining the receivable; never infer waiver from abandonment or completion.
- If there is a refundable credit, explicitly record the disposition/reason (e.g. pending refund or refund already recorded in the ledger); do not silently remove the credit or call it business revenue. A later refund can settle a pending credit without reopening the operational case.
- Record a closure snapshot: terminal status/outcome, current price revision/amount, receipts/refunds/waivers, outstanding and credit before/after closure, disposition, reason, finalizedByUserId, finalizedAt. Preserve this snapshot even if payments/refunds later change the live balance. Reuse existing finalization record if it can hold this metadata; avoid two competing sources of lifecycle status.
- Waivers, refunds and reversals need distinct permissions (or existing equivalent permission model). Closing with a balance must not automatically grant permission to waive it.
- Finalization, waiver (if chosen), financial closure snapshot, status transition and audit must be atomic and protected against concurrent receipts/price changes. Stale balance/disposition requests should return a conflict for staff review.

### 9. Financial history / timeline API contract

Provide a unified read model ordered by reliable server-assigned sequence (or deterministic recording timestamp + tie-breaker), with event type, actual/effective date, recording date, actor, source ID, notes/reason, and relevant amount/class changes. A branch-visible application detail can show a financial summary and timeline. Keep sensitive payment details permission-aware. Do not implement a separate writable duplicate ledger just for rendering the timeline.

Example (all amounts LKR):

| Event                                | Package price | Net collected | Outstanding |
| ------------------------------------ | ------------: | ------------: | ----------: |
| Initial agreement for A + B          |     25,000.00 |          0.00 |   25,000.00 |
| Advance received 15,000.00           |     25,000.00 |     15,000.00 |   10,000.00 |
| A withdrawn; revised total 20,000.00 |     20,000.00 |     15,000.00 |    5,000.00 |
| Additional payment 2,000.00          |     20,000.00 |     17,000.00 |    3,000.00 |
| Complete with KEEP_RECEIVABLE        |     20,000.00 |     17,000.00 |    3,000.00 |
| Later receipt of remaining 3,000.00  |     20,000.00 |     20,000.00 |        0.00 |

Alternative scenario: full receipt of 25,000.00 followed by price reduction to 20,000.00 creates 5,000.00 credit. An actual refund of 5,000.00 leaves net collected 20,000.00 and zero balance. A later addition increasing the agreed total to 30,000.00 (while still open) creates 10,000.00 due without altering old receipts.

Class amendment and price revision should be linked and grouped for UI display, while preserving separate source records. History should show who promised a price, who recorded each payment, who approved a change, and who finalized the case with an unpaid balance.

### 10. Conceptual API use cases

Adapt to existing endpoint conventions and use existing BFF/proxy patterns in future frontend implementation.

```text
POST   /tenant/licence-applications                         # extend existing draft DTO
GET    /tenant/licence-applications/:id/financial-summary
GET    /tenant/licence-applications/:id/financial-history
POST   /tenant/licence-applications/:id/package-price-revisions
POST   /tenant/licence-applications/:id/payments
POST   /tenant/licence-applications/:id/class-amendments
POST   /tenant/licence-applications/:id/payments/:paymentId/reverse
POST   /tenant/licence-applications/:id/refunds
# extend existing terminal transition endpoints with closure disposition/reason
```

- Use explicit command DTOs, never a generic financial PATCH. Include expected revision/version where needed; derive tenant, actor and authoritative branch from trusted context. Scope nested IDs to the application and tenant.
- If a separate initialization/waiver endpoint is needed, expose it only to authorized roles. Receipt issuance/print templates and payment gateway integration are separate future features.
- Return updated financial summary after each financial mutation. Map invalid or concurrent requests to project-standard domain errors, e.g. `APPLICATION_PACKAGE_PRICE_REQUIRED`, `APPLICATION_PRICE_REVISION_CONFLICT`, `INVALID_PAYMENT_AMOUNT`, `PAYMENT_ALREADY_REVERSED`, `APPLICATION_CLASS_AMENDMENT_NOT_ALLOWED`, `APPLICATION_FINANCIAL_CLOSURE_REASON_REQUIRED`, `APPLICATION_FINANCIAL_CLOSURE_STALE`.

### 11. Future reporting foundation

Store facts needed for future financial statistics; do not implement the complete analytics dashboard in this chunk.

- Daily/weekly/monthly cash collections: sum actual valid receipt amounts by `receivedAt`, net actual refunds by their effective dates. Keep gross receipts, refunds, net cash and correction entries distinguishable. Use an explicit correction/restatement policy for backdated corrections; do not mix booking date and recording date silently.
- Agreed package values and revisions: original/new amounts, signed adjustments and relevant dates. Never sum all full price revisions as sales (double-counting). Distinguish contracted value from cash receipts and recognized accounting revenue; this feature does not define formal revenue recognition.
- Amount to be collected: sum outstanding positive balances, including finalized cases with retained receivables. Do not net one customer's credit against another customer's outstanding balance.
- Incomplete payments: list and count cases with positive balances, grouped by application lifecycle/settlement status; expose closed cases with outstanding amounts separately. Zero-price or fully waived cases are not unpaid receivables.
- Credit/refund liability: sum customer credits independently. Waived amounts: report separately, never as collected cash.
- Branch attribution: retain application-owning branch and, if cross-branch collection is explicitly supported, the collecting branch separately. V1 should use existing branch authorization, not trust arbitrary branch selection. Grouping by branch/tenant, collection period, payment method and authorized staff should be possible. Use Sri Lanka local business-day boundaries (`Asia/Colombo`) with correct UTC timestamp/date storage.
- As-of-date reports need historic price revisions, payments, reversals, refunds and waivers, not just present-day balances. Record actual/effective and server recording dates for audit and decide/report the chosen as-of convention consistently. Index common tenant/branch/date/application query paths; do not prematurely build a data warehouse or background aggregation engine.

### 12. Security, transactions and audit

- Every financial read/write must enforce TenantAccess, tenant ownership, branch authorization and appropriate tenant RBAC; platform administrators do not obtain ordinary tenant payment permissions automatically. Instructors scanning Student IDs must not receive financial information unless explicitly authorized.
- Typical capabilities: finance read, agree/revise price, record payment, amend classes, finalize with outstanding, waive, reverse/refund. Reuse project permission granularity and avoid role-name-only checks.
- Use consistent lock ordering/application-level serialization or optimistic versioning across receipts, price revisions, amendments, refunds, waivers and finalization. Enforce constraints/unique idempotency in PostgreSQL where practical. Test real concurrent requests and rollback, not only mocks.
- Index tenant + application + revision sequence, tenant + branch + receivedAt, tenant + application + recordedAt, and original transaction references as appropriate. Use restrict/reference-safe deletion policies. Do not keep transactions open over network calls.
- Audit all money mutations and financial closure with authenticated actor, timestamp, source IDs, amount change and reason; retain historical actor identity even if staff deactivated. Follow existing audit redaction/access policy. No card details or banking credentials should be stored in receipt metadata.

### 13. Implementation sequence and acceptance tests

Implement incrementally after the existing draft core; inspect the current implementation before changing it.

1. Price agreement/revision model, migration for existing drafts, draft DTO/transaction and optional advance receipt, exact financial calculator.
2. Payment recording, idempotency, permissions, read summary and history; corrections/refund primitives and tests.
3. Explicit class amendments and linked price revisions; reconcile affected class/stage/document/review records and preserve evidence.
4. Extend terminal transitions with outstanding/credit closure policies, waiver support and authorized post-closure collections/refunds.
5. Reporting-ready indexes and DTOs, audit review, architecture review, tests and updated API documentation. Continue previously planned document/stage/ID work without redoing completed parts.

Acceptance cases:

- [ ] Create a draft for LKR 25,000 with no payment, LKR 15,000 advance, and full LKR 25,000 advance; all produce correct balances and actor metadata. Zero advance creates no receipt; absent price rejected.
- [ ] Existing draft migration never fabricates amounts or staff; explicit initialization supported and audited.
- [ ] Partial payments across dates accumulate accurately; duplicate retry does not record twice; unsupported precision/negative/unauthorized receipt rejected.
- [ ] Price-only changes preserve prior totals, notes and actor; no cash event is created by a price revision.
- [ ] LKR 25,000 package / LKR 15,000 paid / class withdrawn / LKR 20,000 revised => LKR 5,000 due. Additional class can increase agreed price; unchanged-price amendment also recorded.
- [ ] Invalid class, unsupported type, last-class withdrawal, unsafe completed/issued class change and cross-tenant/branch amendment rejected; history and snapshot/QR preserved; failure rolls back price and class changes.
- [ ] Relevant stages/checklists/reviews reconciled; existing evidence never erased; stale acknowledgements handled using current plan.
- [ ] Full payment then price decrease produces credit; actual refund settles credit; excess/duplicate refund or reversal rejected; no silent deletion.
- [ ] Terminal transitions with unpaid balance require reason and actor; KEEP_RECEIVABLE keeps amount collectible, WAIVE_OUTSTANDING requires authorization and creates a separate non-cash adjustment. Closed-case payments reduce live balance without modifying closure snapshot or reopening the case.
- [ ] Closure with pending credit records explicit disposition; missing reason where required rejected; existing official completion guards remain enforced.
- [ ] Concurrent price updates, payments, refunds, amendments and closure cannot create inconsistent balances or duplicate revisions; stale commands return conflict; atomic rollback tested.
- [ ] Financial history shows original agreement, payment events, class changes, revisions and closure in consistent order, with correct running financial summaries and source IDs.
- [ ] Cash reports can distinguish receipts/refunds from price and waiver changes; branch/date grouping and closed receivables can be queried without double counting; Sri Lanka day boundary tested.
- [ ] Cross-tenant, unauthorized branch, suspended-tenant and role/permission tests pass; existing application and customer tests remain green. Run migration/schema generation, lint, typecheck, build and relevant test suites using repository scripts.

### 14. Out of scope / decisions to verify

- No full accounting system, statutory revenue recognition, taxation, invoices, online payment collection, auto instalment schedules, price catalogue, analytics dashboard or platform billing changes in this increment.
- Recommended product defaults introduced in this brief: keep receivable unless explicitly waived, support authorized collection/refund after closure, reject accidental excess receipts, allow zero-price agreements only explicitly, and preserve prior class/financial records. Verify with the owner if actual repository policies conflict; report deviations rather than silently changing product rules.
- No assumptions about DMT permitting class amendments after an official submission, issuance or assessment. Enforce known workflow constraints and preserve audit; defer unsafe cases until official rules and later modules are defined.

# Chunk 9D — Application stages and eligibility acknowledgements

## 19. ApplicationStage instances

Generate application-specific stage instances from pinned version requirements. Keep configuration distinct from operational state.

Suggested fields:

```text
id, tenantId, applicationId, sourceStageRequirementId
stageType, scope, applicationVehicleClassId?
configuredApplicability, resolvedApplicability?
progressStatus
confirmedByUserId?, confirmedAt?, confirmationNotes?
createdAt, updatedAt
```

| Stage                 | Typical scope                          |
| --------------------- | -------------------------------------- |
| Medical assessment    | Application                            |
| Written test training | Application                            |
| Written test          | Application                            |
| Learner permit        | Application, with class coverage later |
| Practical training    | Requested vehicle class                |
| Practical test        | Requested vehicle class                |
| Licence issuance      | Application, with issued classes later |

- Validate that a class-level instance references a class record belonging to the same application/tenant. Enforce unique logical instance per application/stage/scope using constraints that handle nullable class IDs correctly (e.g. separate partial unique indexes).
- Progress statuses may be `PENDING`, `IN_PROGRESS`, `COMPLETED`. A stage's applicability is separate; exempt is not passed/completed. Optional school activities must not block completion solely because they were not undertaken.
- `CONDITIONAL` unresolved is distinct from `EXEMPT`. Record resolved requirement (required or exempt, as appropriate), staff actor, timestamp and confirmation details/source. If data affecting a conditional determination changes, require review again and preserve the previous determination in audit/history.
- For add-heavy written-test confirmation, staff can leave pending, confirm required, or confirm exempt. Enable/disable related theory training accordingly. Require notes/evidence of confirmation; no arbitrary override of a fixed required statutory stage.
- Unresolved conditional stages may remain during school intake/activation, but must never be treated as ready/completed/exempt or bypass applicable future stage gates.
- Avoid a strict linear state machine: shared stages and class-level stages can progress independently; later modules derive or update progress from authoritative records. No fake completion actions for unimplemented modules.
- If a future scenario requires class-specific written tests/permits beyond the shared model, extend scope explicitly before enabling that combination; do not represent a partial exemption as universal.

## 20. Eligibility evaluation service

Implement a centralized backend service to resolve applicable rules, evaluate supported types with available authoritative application inputs and return readable advisory results.

Evaluation outcomes:

```text
MET
NOT_MET
UNKNOWN
NOT_YET_APPLICABLE
NOT_EVALUATED
```

- `UNKNOWN` = relevant data missing/unconfirmed. `NOT_YET_APPLICABLE` = the future event/rule is not currently due for evaluation. `NOT_EVALUATED` = informational rule or no implemented evaluator for the current scope. None are equivalent to MET.
- Return rule identity/version, title, instructions, expected threshold, relevant observed value if available, evaluation point/date, outcome, and whether acknowledgement is needed.
- Evaluate class-dependent rules per relevant requested class or explicitly grouped class scope. Do not let one class's satisfactory height/permit cover another class incorrectly.
- For DMT-date-dependent rules, use actual date where known. Planned-date calculation may be shown as a preview clearly labeled; never mark official eligibility based on unconfirmed dates.
- V1 supports customer/application/existing licence inputs already available. Future medical/permit/test rules are configured but evaluated definitively only once those modules provide real records.
- Backend computes outcomes; never accept client-supplied pass/fail results or rule parameter values as authoritative.

## 21. ApplicationEligibilityAcknowledgement — append-only review records

Do not store one mutable `eligibilityAcknowledged` boolean. Record which rule was reviewed, which application and immutable configuration it belongs to, what information was available, and who acknowledged it.

Suggested fields:

```text
id, tenantId, applicationId, eligibilityRuleId
applicationVehicleClassId? / canonical evaluationScopeKey
configurationVersionId (if needed; derive from immutable rule otherwise)
evaluationPoint, evaluationResult, evaluatedAt?, evaluatedForDate?
evaluationSnapshot (validated minimal structured inputs + expected/observed values)
evaluationFingerprint / inputRevision
acknowledgedByUserId, acknowledgedAt
notes?
supersededAt? / supersededBy? (or derive currentness from revision)
createdAt
```

- Each acknowledgement references the rule belonging to the application's pinned configuration version. Enforce this server-side; never accept arbitrary rule IDs.
- Acknowledgements record staff review, not applicant consent, official verification, medical eligibility or a legal waiver. Do not use them as a signature or DMT approval.
- The acknowledgement API takes rule/scope identifiers (and optionally an expected evaluation fingerprint and notes). The server recomputes/validates the current result and records the authenticated staff actor and server timestamp.
- If displayed inputs/results have changed before acknowledgement, return a stale-review response; require the staff member to review updated information. Do not silently acknowledge an unseen result.
- Example: rule expects 24 months holding B; observed 18 months as of the recorded date; result `NOT_MET`. Staff may acknowledge and proceed with school registration. Store the exact threshold, relevant entitlement/date and evaluation result at the time of review. No retrospective recalculation of the historic record.
- Allow acknowledgement of `NOT_MET`, `UNKNOWN`, informational rules and applicable future guidelines. Do not force a present-day pass for a future event. Distinguish reviewing a guideline at registration from evaluating it at the future event.
- For usability, allow bulk "Acknowledge all reviewed guidelines" with individual persisted records for each rule/scope; validate the entire request and use transactional semantics. Repeated identical requests should be idempotent where practical.
- Maintain history. If relevant facts change (DOB, height, requested class, qualifying acquisition date, reference event date, conditional requirement), invalidate only the affected current acknowledgements. Preserve old records; do not silently mutate old evidence. Use a canonical fingerprint/revision over the rule/version/scope, relevant normalized inputs and evaluation context. Do not include unrelated profile fields or a continuously changing clock timestamp in the fingerprint.
- Time-dependent review can become stale when a relevant threshold/date or outcome changes, not merely because the evaluation timestamp changed. Re-evaluate at later operational points. Preserve the original registration acknowledgement even when a later stage requires new review.
- No re-acknowledgement needed for unrelated changes such as phone number, unless that field is relevant to a configured rule.
- At activation require current acknowledgements for registration-review guidelines configured as requiring them (including applicable future guidance presented at intake); do not require completed future-stage assessments. Record `NOT_MET` warnings without blocking activation solely for that result.
- Support retrieval of current review status and historical acknowledgements for authorized staff. Restrict sensitive evaluation evidence and redact audit/log output. Do not log full identity numbers or medical data.

## 22. Future official eligibility versus school registration

- The system is a school operations tool, not a DMT decision engine. An active school case means registration completed; it does not certify eligibility to sit official tests or drive.
- Later medical, learner permit and test modules will record actual dates/results, class coverage and authoritative decisions and evaluate applicable readiness rules at their own stages. Do not implement those operations now.
- The applicant's driving conditions may flag special assessment. Applicant-owned/adapted vehicle requirements, actual medical restrictions, special trial handling and DMT determinations belong to later application-specific workflows. Do not universally require an applicant-owned vehicle based only on the customer's condition flag.

# Chunk 9E — Application document collection

## 23. Generated checklist

Create `ApplicationDocumentRequirement` instances at draft creation from the pinned version, applying the applicable class filters if configured.

Suggested fields:

```text
id, tenantId, applicationId
sourceDocumentRequirementId?, documentTypeId
labelSnapshot, instructionsSnapshot, isRequired, sortOrder
isCollected (default false), collectedAt?, collectedByUserId?
uploadedFileId?  # at most one active copy
notes?
createdAt, updatedAt
```

- One instance per logical requirement; avoid duplicates across requested classes when the same document is shared. Maintain version/source identity and stable historical labels/instructions.
- Repeated NIC/birth-certificate requirement records on different applications are intentional; no customer-level document reuse/vault is required.
- Staff can mark collected without upload, or upload without marking collected. Upload existence is not proof of physical collection. A required checklist item can still be pending at activation.
- No VERIFIED status, verification workflow or approval role.
- On mark collected, record server timestamp and actor; on unmark, clear current collection metadata and retain audit history. Do not automatically delete uploaded copy when unmarking.
- If supporting additional ad hoc documents in V1, keep them optional/application-specific with explicit label and audit. Do not modify global requirements through tenant endpoints. This is optional scope; standard generated checklist is the priority.
- If type/classes change in draft, reconcile requirements without silently dropping collected/uploaded evidence; require explicit removal/archival or block that change pending review.
- Keep medical certificate checklist separate from future structured `MedicalAssessment`, and existing licence checklist separate from `ExistingLicenceSnapshot`.

## 24. Optional upload lifecycle and privacy

- Reuse existing file/S3 upload infrastructure. Do not create a separate public upload/storage system.
- One optional `uploadedFileId` per requirement. Support appropriate image formats and PDF, using existing MIME/content validation, file-size limits, private storage and upload-finalization patterns. A multi-page/front-and-back document may be supplied as one PDF.
- Validate file is finalized, authorized, tenant-owned and associated with the correct purpose/application (where existing storage infrastructure supports purpose binding). Never trust client object keys as proof of ownership.
- Replacing the copy uses a new immutable object/file reference. Removing/replacing an attachment must not change collection status. Audit metadata changes without logging document content.
- Delete unreferenced replaced files only through the existing safe cleanup process after checking all references/retention obligations. Do not delete historical snapshot photos or other referenced files.
- Authorize each download/read; use short-lived signed URLs or existing protected delivery pattern. No permanent public document links. Avoid storing signed URLs as durable DB data.
- Do not hold DB transactions open during object storage network calls. Finalize reference changes transactionally; account for abandoned uploads and retry-safe cleanup.

## 25. Document and review API use cases

Conceptual operations (adapt naming):

```text
GET   /tenant/licence-applications/:id/documents
PATCH /tenant/licence-applications/:id/documents/:requirementId/collection
PUT   /tenant/licence-applications/:id/documents/:requirementId/file
DELETE /tenant/licence-applications/:id/documents/:requirementId/file
GET   /tenant/licence-applications/:id/stages
POST  /tenant/licence-applications/:id/stages/:stageId/confirm-applicability
GET   /tenant/licence-applications/:id/eligibility
POST  /tenant/licence-applications/:id/eligibility/acknowledgements
```

All routes validate ownership of nested resources under the authenticated tenant and authorized application branch. Return checklist progress independently of file-upload count. Restrict ordinary modifications of finalized cases; corrections require explicit permissions/policy and audit.

# Chunk 9F — QR and Student Training ID

## 26. Application identifier

There are three distinct identifiers:

| Identifier          | Purpose                               |
| ------------------- | ------------------------------------- |
| `customerNumber`    | Human-readable person identity        |
| `applicationNumber` | Human-readable case identity          |
| `scanIdentifier`    | Opaque machine-readable case identity |

- Generate `scanIdentifier` server-side at draft creation with a cryptographically secure random identifier (e.g. UUIDv4), globally unique with a DB unique constraint. Immutable in V1.
- QR identifies `LicenceApplication`, not Customer. One person may have different applications over time, each with its own QR.
- QR payload is the opaque identifier or an explicitly versioned format containing only that identifier. No NIC, passport, name, photo, phone, DOB, disability or authorization token embedded.
- Treat QR as a lookup key, not an authentication or authorization credential. Avoid embedding a public URL that reveals personal information. No unauthenticated lookup.
- Generate QR dynamically from identifier for display/print; no separate QR image storage or `ApplicationQRCode` entity required. Use a proven QR encoder and provide a manual application-number fallback.
- Reprint uses same identifier; credential rotation/revocation and multiple card versions are future scope. A closed/paused application must not become operationally active simply because an old card scans successfully.

## 27. Printable Student Training ID contract

- Issue/enable print only after activation with valid locked applicant snapshot photo. Do not issue a usable training card for a draft. Reprint policy for finalized applications may allow authorized historical display, clearly non-operational; no active training eligibility implied.
- Provide backend print-data DTO/endpoint with minimum necessary fields: school/branch display name, applicant snapshot name/photo, application number, requested classes, activation/issue date, scan identifier and suitable label. Use original activation-time snapshot information rather than live customer data. If a first print issuance timestamp is separately tracked, make it stable/audited; otherwise use activation date clearly labeled.
- Use title `Student Training ID` / for driving-school use only. It is not an official DMT licence or learner permit.
- Do not print full NIC/passport, address, medical/disability data or unnecessary contact details. Expose photo through protected file access.
- Printable layout and QR rendering may be implemented by the tenant frontend using the backend contract. Do not introduce PDF/image generation infrastructure solely for this feature unless the repository already requires server-side rendering. Ensure actual QR is scannable, not a decorative placeholder.

## 28. Secure scan lookup foundation

Conceptual route:

```text
POST /tenant/licence-applications/scan
{ "scanIdentifier": "<opaque-id>" }
```

- Authenticate, enforce TenantAccess, RBAC and trusted branch context, then look up application within authorized tenant/branch scope. Apply the same controls to manual application-number fallback. Do not allow QR possession to bypass normal permissions.
- Return only minimum applicant/application data needed for the authorized operational use case: name, snapshot photo reference/access, application number, status and requested classes. Do not return document scans, NIC/passport or sensitive conditions merely because a card was scanned.
- Use generic not-found/forbidden handling per project conventions to avoid leaking another tenant's case or unauthorized branch details. Validate payload size/format, use existing abuse/rate controls, avoid logging identifiers unnecessarily.
- For operational scanning, require active case and valid branch access; drafts, on-hold and finalized cases are not eligible for training actions. Authorized administrative historical lookup is distinct.
- Scanning performs identification only; never automatically start training, record attendance, mark exam results or grant permissions. Future training endpoints separately verify instructor assignment, class, session, vehicle availability, permits and relevant business requirements.
- Future instructor UI can scan a student into a training session, explicitly start/end individual training and record feedback. Odometer remains vehicle-session-level, not per participant. Do not implement these training or practical-test actions now.

# Cross-cutting implementation requirements

## 29. Tenant isolation, branch authorization and platform boundaries

- Every tenant repository query and mutation must be scoped to trusted authenticated tenant context, plus authorized branch/application where applicable. Tenant IDs and branch IDs supplied by clients are never authorization evidence.
- Validate nested relation ownership: customer, branch, application, class instance, stage instance, document requirement, stored file and acknowledgement. Global configuration IDs must be valid for the pinned version, not tenant-editable.
- Use existing centralized authentication, TenantAccess and RBAC guards/services. Suspended schools cannot perform normal restricted business operations; apply existing project policy consistently to reads and mutations.
- Introduce permissions using existing naming and granularity. Typical capabilities: platform regulatory read/manage/publish; tenant application read/create/update/activate/finalize; document collection/file access; guideline acknowledgement/conditional confirmation; Student ID print/scan. Do not introduce a second permissions system.
- Tenant-wide duplicate detection must not reveal unauthorized cross-branch details. Customer history, lists and scan must not become cross-branch authorization bypasses.
- Consider data minimization in DTOs, permission-aware field access, rate limiting for identity/scan lookup, sensitive-field redaction and private object storage. Do not log full personal identifiers, medical conditions, file contents or signed URLs.

## 30. Persistence, transactions and concurrency

- Use existing Prisma/repository patterns, with explicit SQL migrations for required DB constraints if not expressible in the installed Prisma version. No raw Prisma types crossing domain boundaries where the project forbids it.
- Enforce tenant-consistent relational references via constraints where practical and scoped service validation. Use unique keys for version codes/numbers, type/version class mappings, document/stage definitions, application number, scan identifier, requested classes, logical checklist/stage instances and the one-open-case invariant.
- Index actual access patterns (tenant + branch + status, tenant + customer, type version, application number, createdAt, document/stage/ack application FKs). Review nullable uniqueness behaviour and index implications in PostgreSQL.
- Use transactions for draft creation with child rows; class/checklist/stage reconciliation; activation and final snapshot lock; conditional applicability updates and linked theory stage; bulk acknowledgements; document collection/reference changes; lifecycle transitions.
- Guard concurrent activation/edit/acknowledgement and publication operations using repository conventions (locking or optimistic version checks). Prevent activation with stale acknowledgements or a concurrently modified snapshot. Do not rely on frontend checks.
- Map DB conflicts and invalid requests to project-standard domain errors; do not leak raw Prisma errors. Suggested codes: `CUSTOMER_HAS_OPEN_APPLICATION`, `APPLICATION_TYPE_VERSION_STALE`, `VEHICLE_CLASS_NOT_ALLOWED_FOR_APPLICATION_TYPE`, `VEHICLE_CLASS_NOT_OFFERED_BY_BRANCH`, `APPLICATION_SNAPSHOT_PHOTO_REQUIRED`, `APPLICATION_ACKNOWLEDGEMENT_REQUIRED`, `ELIGIBILITY_REVIEW_STALE`, `INVALID_APPLICATION_TRANSITION`.
- Regulatory failures are advisory results, not generic validation errors for intake. Hard validation is reserved for system integrity/authorization and agreed administrative workflow gates.

## 31. Audit and history

Reuse existing platform/tenant audit facilities. Record meaningful actions:

- Platform: application/document type creation/update/deactivation, version creation/edit/publish/retirement, class/stage/rule/document configuration changes.
- Tenant: draft creation, class/structured licence edits, applicant snapshot refresh, activation, pause/resume/finalization and reasons, document collection/uncollection, upload replacement/removal, conditional determination and changes, eligibility acknowledgement/supersession, ID print/reprint where supported.
- Preserve actor, timestamp, relevant entity IDs and minimal change metadata. Do not expose sensitive values to general audit readers. Distinguish operational audit from official DMT outcomes.
- Record audit atomically or via the established reliable mechanism; do not invent a separate audit system.

## 32. Testing expectations and acceptance criteria

Use existing Jest/unit/integration/e2e conventions. Test real DB constraints/concurrency rather than relying exclusively on mocked repositories.

### 9A — Configuration

- [ ] Four application types and initial document catalogue seed idempotently; routine seeding does not alter published versions.
- [ ] Only authorized platform admins can manage/publish configuration; tenants cannot mutate it.
- [ ] Invalid class mappings, rule parameters, stages and duplicate definitions rejected at publication.
- [ ] Published versions immutable; new version applies only to eligible new cases from effective date, old drafts/applications remain pinned.
- [ ] Unconfirmed regulatory combinations not exposed as verified/supported; conditional combinations remain explicit.
- [ ] Branch/type intersection returns only valid classes; stale selection rejected with meaningful error.

### 9B — Application core

- [ ] Create draft after selecting existing active customer and valid classes; invalid tenant/branch/customer/version/class rejected.
- [ ] Customer from another authorized branch can be reused without changing origin or duplicating the person.
- [ ] Draft number, scan identifier, snapshots, class records and generated children created atomically; rollback on partial failure.
- [ ] One open application across branches/types including DRAFT and ON_HOLD; finalized case permits new one; separate tenants remain independent.
- [ ] Concurrent creation cannot violate one-open invariant; unauthorized conflict responses do not reveal details.
- [ ] Resume draft without duplication; invalid lifecycle transitions rejected; no ordinary destructive deletion.
- [ ] Customer identity/photo changes do not alter existing snapshots; draft refresh explicit; activation requires photo and locks snapshot.
- [ ] Existing licence holding period uses original qualifying class date, not renewed card issue date. Missing dates are not invented.
- [ ] Application list/history/detail are permission- and branch-scoped with pagination/search/filtering.

### 9C — Application finances

- [ ] Complete the detailed financial acceptance checklist in Chunk 9C (Section 13 of that subchunk).

### 9D — Stages and advisory reviews

- [ ] Correct shared and class-level stage instances generated; no duplicate instances with nullable class scope.
- [ ] Add-light written test exempt, theory not required; first-light/first-heavy written test required; add-heavy unresolved conditional remains unresolved.
- [ ] Conditional confirmation records actor/time/notes and reconciles theory applicability. It cannot waive a fixed required official stage.
- [ ] Rule evaluation respects class scope, official event dates and missing data; month-end/leap-year calculations tested; known thresholds produce expected advisory results.
- [ ] Draft allowed without acknowledgement; activation requires current registration-review acknowledgements, not a MET result or future event completion.
- [ ] Acknowledgement records correct pinned rule, evaluation snapshot, authenticated actor and timestamp; client cannot forge results.
- [ ] Relevant data changes invalidate only affected reviews; unrelated changes do not; historic evidence preserved. Stale-review and concurrent activation cases covered.
- [ ] Failed exam attempts in future are not represented as case rejection; unimplemented stages cannot be falsely completed through generic endpoints.

### 9E — Documents

- [ ] Generated checklist matches pinned version; optional birth certificate/photos handled correctly; identity alternative represented as one requirement.
- [ ] Can mark collected without file; file upload does not automatically mark collected; unmark audited.
- [ ] One optional file reference per requirement; secure replacement/removal; tenant/application-scoped access; unsupported/oversized files rejected by existing policy.
- [ ] Missing uploads and outstanding documents do not block school activation. Referenced files remain protected from cleanup.
- [ ] No customer document library, document verification status or mandatory digital uploads introduced.

### 9F — ID and scan

- [ ] Globally unique random scan identifier generated once per application; another application for same customer has a different identifier.
- [ ] Print contract uses frozen applicant snapshot photo; draft cannot issue training ID; reprint stable.
- [ ] QR encodes only opaque identifier; functional scan/manual lookup returns correct authorized application with minimal DTO.
- [ ] Cross-tenant/cross-branch/unauthorized/suspended access blocked; inactive or finalized case cannot be used for operational training scan.
- [ ] Scan does not mutate training or stage records. No PII embedded in QR.

### General

- [ ] Existing customer/vehicle/instructor/branch flows and auth/tenant isolation tests remain green.
- [ ] Migration and seed reviewed against existing data; schema/client generation, typecheck, lint, build and relevant tests run according to project scripts.
- [ ] Document endpoints/DTOs, migration constraints, permissions, regulatory assumptions, any deferred items and verification results in the implementation handoff.

## 33. Implementation sequence and deliverables

| Subchunk | Implementation status     | Deliverables                                                                                                                                                                                              |
| -------- | ------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 9A       | Complete (owner-reported) | Global type/document catalogue, immutable version publication, class/document/stage/rule configuration, validated seed templates and platform/tenant configuration APIs                                   |
| 9B       | Complete (owner-reported) | Branch-scoped application core, existing customer workflow, draft creation, applicant/existing licence snapshots, class records, lifecycle, one-open constraint, identifiers and list/detail/history APIs |
| 9C       | Next — resume here        | Initial package agreement and advance, payment ledger, price revisions, explicit class amendments, financial closure and reporting foundation (new increment after the completed draft core)              |
| 9D       | Planned                   | Generated application stage instances, conditional stage resolution, backend advisory evaluators, individual/bulk acknowledgements and activation review rules                                            |
| 9E       | Planned                   | Generated application checklist, collected flags, optional single upload and secure file lifecycle                                                                                                        |
| 9F       | Planned                   | Student Training ID data/QR contract, secure scan/manual lookup foundation                                                                                                                                |

- Although delivered incrementally, draft creation must atomically initialize all applicable children once 9D/9E are integrated. Do not expose a supposedly complete activation flow before those required capabilities are available.
- Review each subchunk's actual code and migration plan against the existing repository; use existing skills and architecture-reviewer where applicable.
- Update relevant backend API contracts/docs and tests. Report decisions, deviations and blockers rather than silently substituting new product rules.

## 34. Explicitly out of scope

- Renewal and conversion workflows.
- Customer document vault or mandatory soft copies; document verification/approval.
- Generic executable expression/rules engine or no-code workflow builder.
- Medical assessment records, clinical decisions or applicant-owned/adapted vehicle/trial rules.
- Theory lesson attendance/scheduling and official written-test attempts/results.
- Learner permit issuance/expiry/renewal records and class coverage management.
- Practical training sessions, instructor/vehicle assignment, individual attendance/feedback, vehicle usage and odometer integration.
- Practical test attempts, official licence issuance records, detailed issuance/partial completion rules.
- Full supplier/customer accounting, online payment processing, formal invoices, taxation/revenue recognition, financial analytics dashboards, automated notifications, QR credential rotation/revocation management, or unrestricted branch transfer/reopening of applications. Manual application package agreements, payments, price revisions, class amendments and financial closure are explicitly in scope under 9C.

## 35. Expected end state and future sequence

After Chunk 9, a school can find an existing customer, select a configured licence application type and classes, save and resume a draft, record existing-licence details, review and acknowledge guidelines, collect application documents with or without uploading copies, activate the case, and print/scan its application-specific Student Training ID.

The school can also record a promised package price, optional advance and later receipts, amend classes and prices with history, and finalize cases with a recorded financial disposition.

The application remains tied to its immutable regulatory configuration and applicant snapshot. Shared and class-level stage instances establish the foundation for later modules without inventing official outcomes.

Suggested later chunks (revisit sequencing when planning each):

```text
10 Medical Assessment / Special Assessment
11 Written Test Training (Theory Training)
12 Written Test & Attempts
13 Learner Permit
14 Practical Training & Scheduling
15 Practical Tests & Attempts
16 Licence Issuance
```

Core principle: platform configuration defines what applies; the application preserves the case-specific facts and decisions; future operational modules record what actually happens. Advisory acknowledgement is not official approval, and the QR is not authentication.
