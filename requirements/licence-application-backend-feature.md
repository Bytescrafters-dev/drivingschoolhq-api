# DrivingSchoolHQ — Licence Application Foundation

## Backend implementation brief | Chunk 9 (9A–9E)

## 1. Objective and implementation instructions

Implement the licence application foundation for the Sri Lankan driving-school multi-tenant SaaS. This is the next feature after the completed vehicle-class, instructor, vehicle and customer modules.

The feature must support global regulatory configuration managed by platform administrators, branch-scoped licence applications for existing customers, application-specific document collection, advisory eligibility rules and acknowledgements, configurable stage applicability, and an application-specific QR identifier for a printable Student Training ID.

- Read the backend repository's `CLAUDE.md`, existing module conventions and the relevant backend-dev skills before making changes.
- Inspect the implemented customer, branch, global vehicle-class, branch-offered-class, file-storage, entitlement/access, RBAC and audit modules. Reuse their abstractions and naming conventions.
- Follow the existing NestJS modular-monolith and Prisma/PostgreSQL architecture. Use controller → application/domain service → repository interface/token → repository implementation → Prisma, consistent with the repository.
- Maintain the platform-admin and tenant operational boundaries. The two Next.js frontends consume backend APIs; this brief concerns backend implementation and API contracts, not frontend implementation.
- Implement in dependency order (9A–9E). Review migrations, service invariants and tests for each subchunk before moving on. Use the architecture-reviewer agent for substantial schema, tenant-security and workflow changes.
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
- Generate the opaque globally unique `scanIdentifier` at draft creation (see 9E).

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
- Never delete historical applications through normal workflows. Do not use a single `currentStage` field as the workflow authority.

## 14. Draft creation after Step 2

Frontend contract:

1. Select existing customer by NIC/passport/customer number/name. If absent, create customer through the existing separate module and return to selection.
2. Select application type, requested classes, relevant existing licence details. Show applicant summary and applicable guidance.
3. Persist DRAFT immediately after Step 2. Then collect documents, upload optional copies and review guidelines against that saved draft.
4. Review applicant details, required acknowledgements and activate when registration conditions are met. Print ID after activation.

Backend creation transaction should:

- Resolve/validate the applicable published configuration version.
- Validate customer and branch, requested classes and one-open rule.
- Generate application number and scan identifier.
- Create `LicenceApplication`, initial `ApplicantSnapshot`, relevant `ExistingLicenceSnapshot`, requested-class records, generated document checklist and stage instances together (as soon as their respective subchunks are integrated).
- Return the saved draft identifier, state and appropriate next-action data. Incomplete document collection, missing photo and missing advisory acknowledgements are allowed at draft creation.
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
- After activation, no ordinary changes to requested classes; later class withdrawal/amendment processes require explicit rules and audit.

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

# Chunk 9C — Application stages and eligibility acknowledgements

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

# Chunk 9D — Application document collection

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

# Chunk 9E — QR and Student Training ID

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

### 9C — Stages and advisory reviews

- [ ] Correct shared and class-level stage instances generated; no duplicate instances with nullable class scope.
- [ ] Add-light written test exempt, theory not required; first-light/first-heavy written test required; add-heavy unresolved conditional remains unresolved.
- [ ] Conditional confirmation records actor/time/notes and reconciles theory applicability. It cannot waive a fixed required official stage.
- [ ] Rule evaluation respects class scope, official event dates and missing data; month-end/leap-year calculations tested; known thresholds produce expected advisory results.
- [ ] Draft allowed without acknowledgement; activation requires current registration-review acknowledgements, not a MET result or future event completion.
- [ ] Acknowledgement records correct pinned rule, evaluation snapshot, authenticated actor and timestamp; client cannot forge results.
- [ ] Relevant data changes invalidate only affected reviews; unrelated changes do not; historic evidence preserved. Stale-review and concurrent activation cases covered.
- [ ] Failed exam attempts in future are not represented as case rejection; unimplemented stages cannot be falsely completed through generic endpoints.

### 9D — Documents

- [ ] Generated checklist matches pinned version; optional birth certificate/photos handled correctly; identity alternative represented as one requirement.
- [ ] Can mark collected without file; file upload does not automatically mark collected; unmark audited.
- [ ] One optional file reference per requirement; secure replacement/removal; tenant/application-scoped access; unsupported/oversized files rejected by existing policy.
- [ ] Missing uploads and outstanding documents do not block school activation. Referenced files remain protected from cleanup.
- [ ] No customer document library, document verification status or mandatory digital uploads introduced.

### 9E — ID and scan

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

| Subchunk | Deliverables                                                                                                                                                                                              |
| -------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 9A       | Global type/document catalogue, immutable version publication, class/document/stage/rule configuration, validated seed templates and platform/tenant configuration APIs                                   |
| 9B       | Branch-scoped application core, existing customer workflow, draft creation, applicant/existing licence snapshots, class records, lifecycle, one-open constraint, identifiers and list/detail/history APIs |
| 9C       | Generated application stage instances, conditional stage resolution, backend advisory evaluators, individual/bulk acknowledgements and activation review rules                                            |
| 9D       | Generated application checklist, collected flags, optional single upload and secure file lifecycle                                                                                                        |
| 9E       | Student Training ID data/QR contract, secure scan/manual lookup foundation                                                                                                                                |

- Although delivered incrementally, draft creation must atomically initialize all applicable children once 9C/9D are integrated. Do not expose a supposedly complete activation flow before those required capabilities are available.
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
- Supplier/customer accounting, pricing/payment processing, automated notifications, QR credential rotation/revocation management, or unrestricted branch transfer/reopening of applications.

## 35. Expected end state and future sequence

After Chunk 9, a school can find an existing customer, select a configured licence application type and classes, save and resume a draft, record existing-licence details, review and acknowledge guidelines, collect application documents with or without uploading copies, activate the case, and print/scan its application-specific Student Training ID.

The application remains tied to its immutable regulatory configuration and applicant snapshot. Shared and class-level stage instances establish the foundation for later modules without inventing official outcomes.

Suggested later chunks (revisit sequencing when planning each):

```text
6  Medical Assessment / Special Assessment
7  Written Test Training (Theory Training)
8  Written Test & Attempts
9  Learner Permit
10 Practical Training & Scheduling
11 Practical Tests & Attempts
12 Licence Issuance
```

Core principle: platform configuration defines what applies; the application preserves the case-specific facts and decisions; future operational modules record what actually happens. Advisory acknowledgement is not official approval, and the QR is not authentication.
