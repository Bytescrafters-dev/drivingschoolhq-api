# Frontend plan — Platform Admin: Regulatory Configuration (licence applications)

**Audience:** the frontend agent building the **platform admin dashboard**.

**Scope:** this document is the contract for the "Regulatory configuration" screens, where platform
admins manage the global rules that every driving school's licence applications use. Backend:
`src/platform/regulatory/` (Chunk 9A).

Schools never edit any of this. They read the **published** result when they open an application
(see `tenant-licence-application-core.md`).

---

## 1. What these things are

```text
LicenceApplicationType   e.g. FIRST_LIGHT_LICENCE "First Light Vehicle Licence"
 └── Version 1, 2, 3 …   DRAFT → PUBLISHED → RETIRED
       ├── Allowed vehicle classes      (A1, A, B1, B …)
       ├── Document requirements        (→ DocumentType, required/optional)
       ├── Stage requirements           (7 supported stages, applicability each)
       └── Eligibility rules            (typed advisory guidelines)

DocumentType             e.g. IDENTITY_DOCUMENT "Identity document"
```

### Concepts

| Concept | Meaning | Key rules |
|---|---|---|
| **Application type** | A driving-school application category. | The `code` is uppercase, **immutable** and never reused. Types are **deactivated**, never deleted. Only ACTIVE types are offered to schools. |
| **Document type** | A kind of document schools collect. | Same code rules. Inactive document types can't be added to drafts, and a draft still using one can't be published. Published versions are unaffected. |
| **Version** | One complete configuration of a type. | Editable **only while DRAFT**. Publishing freezes it **forever** (also enforced by the database). To change a published configuration, create a new draft, usually copied from the current version, then edit and publish it. |
| **Existing applications** | | Always keep the version they were created with. Publishing a new version never changes them. |

### Which version schools use

**Version in force:** the latest published version whose `effectiveFrom` has passed. A version
published with a future `effectiveFrom` does **not** apply until then.

**Retire** withdraws a published version from **new** applications:
- **Retiring the version in force:** the type becomes **unavailable** to schools until a new version
  is published. There is **no fallback** to an older version.
- **Retiring a version scheduled for the future:** cancels it; the current version stays in force.

**Effective dates only move forward:**
- a new version's `effectiveFrom` must be **now or later**;
- it must be **after** the latest effective date of the type's other versions;
- otherwise you get `409 REGULATORY_EFFECTIVE_DATE_CONFLICT`. To replace a scheduled version, retire
  it first.

**One draft per type** at a time (`409 REGULATORY_DRAFT_EXISTS`, with `details.draftVersionId` so
you can link to it).

### Seeded data

The 4 types below each have **version 1 as a DRAFT**:

| Code | Name |
|---|---|
| `FIRST_LIGHT_LICENCE` | First Light Vehicle Licence |
| `EXTEND_LIGHT_CLASS` | Add Light Vehicle Class |
| `FIRST_HEAVY_LICENCE` | Upgrade from Light to Heavy Vehicle |
| `EXTEND_HEAVY_CLASS` | Add Heavy Vehicle Class |

- **Initial state:** nothing is published. Until an admin reviews and publishes, schools can't open
  any applications.
- **Review notes:** each draft's `verificationNotes` and each rule's `verificationNote` list the open
  regulatory questions.
- **Document types (5):** `IDENTITY_DOCUMENT`, `BIRTH_CERTIFICATE`, `MEDICAL_CERTIFICATE`,
  `EXISTING_DRIVING_LICENCE`, `PASSPORT_SIZE_PHOTOGRAPHS`.

---

## 2. Permissions

| Permission | Allows | Roles |
|---|---|---|
| `REGULATORY_CONFIG_READ` | everything read-only, plus `validate` | SUPER_ADMIN, OPERATIONS_ADMIN, SUPPORT |
| `REGULATORY_CONFIG_MANAGE` | create and update types and document types, (de)activate them, create, edit and delete drafts | SUPER_ADMIN, OPERATIONS_ADMIN |
| `REGULATORY_CONFIG_PUBLISH` | publish and retire versions | SUPER_ADMIN |

BILLING_ADMIN has no access (`403`). Hide or disable actions based on the permissions from
`/platform/auth/me`.

---

## 3. Endpoints

All endpoints are under `/platform/regulatory`, using the platform bearer token.

### 3.1 Metadata (build the editors from this; don't hard-code it)

`GET /metadata`:

```json
{
  "vehicleClasses": [
    { "id": "…", "code": "A1", "name": "Light motorcycle", "description": "…" }
  ],
  "stageTypes": [
    { "stageType": "MEDICAL_ASSESSMENT", "label": "Medical assessment", "scope": "APPLICATION", "kind": "OFFICIAL", "applicabilities": ["REQUIRED", "EXEMPT", "CONDITIONAL"] },
    { "stageType": "THEORY_TRAINING", "label": "Written test training", "scope": "APPLICATION", "kind": "SCHOOL_ACTIVITY", "applicabilities": ["REQUIRED", "OPTIONAL", "EXEMPT", "CONDITIONAL"] },
    { "stageType": "WRITTEN_TEST", "label": "Written test", "scope": "APPLICATION", "kind": "OFFICIAL", "applicabilities": ["REQUIRED", "EXEMPT", "CONDITIONAL"] },
    { "stageType": "LEARNER_PERMIT", "label": "Learner permit", "scope": "APPLICATION", "kind": "OFFICIAL", "applicabilities": ["REQUIRED", "EXEMPT", "CONDITIONAL"] },
    { "stageType": "PRACTICAL_TRAINING", "label": "Practical training", "scope": "VEHICLE_CLASS", "kind": "SCHOOL_ACTIVITY", "applicabilities": ["REQUIRED", "OPTIONAL", "EXEMPT"] },
    { "stageType": "PRACTICAL_TEST", "label": "Practical test", "scope": "VEHICLE_CLASS", "kind": "OFFICIAL", "applicabilities": ["REQUIRED", "EXEMPT", "CONDITIONAL"] },
    { "stageType": "LICENCE_ISSUANCE", "label": "Licence issuance", "scope": "APPLICATION", "kind": "OFFICIAL", "applicabilities": ["REQUIRED", "EXEMPT", "CONDITIONAL"] }
  ],
  "stageApplicabilities": ["REQUIRED", "OPTIONAL", "EXEMPT", "CONDITIONAL"],
  "evaluationPoints": ["REGISTRATION", "DMT_APPLICATION", "MEDICAL_ASSESSMENT", "WRITTEN_TEST", "LEARNER_PERMIT", "PRACTICAL_TEST"],
  "ruleTypes": [
    {
      "ruleType": "MINIMUM_AGE",
      "parameters": { "years": "whole years, 1–100" },
      "evaluationPoints": ["REGISTRATION", "DMT_APPLICATION", "WRITTEN_TEST", "LEARNER_PERMIT", "PRACTICAL_TEST"],
      "usesExistingLicence": false
    }
  ]
}
```

`ruleTypes` lists all 9 rule types. Their parameters:

| ruleType | parameters | Allowed evaluation points |
|---|---|---|
| `INFORMATIONAL` | `{}` | any |
| `MINIMUM_AGE` | `{ "years": 17 }` | REGISTRATION, DMT_APPLICATION, WRITTEN_TEST, LEARNER_PERMIT, PRACTICAL_TEST |
| `MINIMUM_HEIGHT` | `{ "centimetres": 147.32 }` (≤ 2 decimals) | REGISTRATION, MEDICAL_ASSESSMENT |
| `EXISTING_LICENCE_REQUIRED` | `{}` | REGISTRATION, DMT_APPLICATION |
| `EXISTING_VEHICLE_CLASS_REQUIRED` | `{ "anyOfClassCodes": ["B", "B1"] }` | REGISTRATION, DMT_APPLICATION |
| `MINIMUM_LICENCE_HOLDING_PERIOD` | `{ "months": 24, "qualifyingClassCodes": ["B", "B1"] }` | REGISTRATION, DMT_APPLICATION |
| `MINIMUM_PERMIT_HOLDING_PERIOD` | `{ "months": 3 }` | PRACTICAL_TEST |
| `MAXIMUM_PERMIT_VALIDITY` | `{ "months": 18 }` | LEARNER_PERMIT, PRACTICAL_TEST |
| `MAXIMUM_MEDICAL_CERTIFICATE_AGE` | `{ "months": 6 }` | MEDICAL_ASSESSMENT, DMT_APPLICATION |

- **Parameter editors:** render one input per parameter key (number, or vehicle-class multi-select
  for `…ClassCodes`). Unknown keys are rejected.
- **Existing-licence rules:** `usesExistingLicence: true` rule types need the version's
  `collectsExistingLicence` switched on.
- **Stage applicability dropdowns:** offer only that stage's `applicabilities`.
  - **Official stages** (medical, written test, learner permit, practical test, issuance) are
    **never OPTIONAL**: an official requirement can't be left to the school.
  - **OPTIONAL** is for school activities (written-test training, practical training). Practical
    training can't be CONDITIONAL.

### 3.2 Application types

| Method | Path | Body / query | Result |
|---|---|---|---|
| GET | `/application-types` | `?status=ACTIVE\|INACTIVE` (optional) | `{ items: ApplicationTypeOverview[] }` |
| POST | `/application-types` | `{ code, name, description?, sortOrder? }` | `201 ApplicationType` |
| GET | `/application-types/:id` | | `ApplicationTypeOverview & { versions: VersionSummary[] }` (versions newest first) |
| PATCH | `/application-types/:id` | `{ name?, description? (null clears), sortOrder? }`; `code` can't be sent, and `name`/`sortOrder` can't be null (`400`) | `ApplicationType` |
| POST | `/application-types/:id/activate` | | `200 ApplicationType` |
| POST | `/application-types/:id/deactivate` | | `200 ApplicationType` |

```ts
ApplicationType = {
  id; code; name; description: string | null;
  status: 'ACTIVE' | 'INACTIVE'; sortOrder: number; createdAt; updatedAt;
}
ApplicationTypeOverview = ApplicationType & {
  versionInForce: VersionSummary | null; // status RETIRED here = type withdrawn
  draftVersionId: string | null;
}
```

- `code`: 2–50 characters (letter first, then letters, digits or underscores). It is stored
  uppercased.
- A duplicate code gives `409 APPLICATION_TYPE_CODE_TAKEN`.

**List screen:** for each type show:
- name, code and status;
- the version in force: `vN`, its effective date, and "Withdrawn" when its status is RETIRED;
- a "Draft vN" link when `draftVersionId` is set.

### 3.3 Versions

| Method | Path | Body | Result |
|---|---|---|---|
| GET | `/application-types/:id/versions` | | `{ items: VersionSummary[] }` |
| POST | `/application-types/:id/versions` | `{ cloneFromVersionId? }` | `201 VersionDetails` (new DRAFT) |
| GET | `/versions/:id` | | `VersionDetails` |
| PATCH | `/versions/:id` | `{ instructions?, collectsExistingLicence?, changeSummary?, regulatorySource?, verificationNotes? }` (`null` clears text fields; `null` for `collectsExistingLicence` is a `400`) | `VersionDetails` |
| DELETE | `/versions/:id` | | `204` (DRAFT only) |
| PUT | `/versions/:id/vehicle-classes` | `{ vehicleClassCodes: ["A1", "A", "B1", "B"] }` | `VersionDetails` |
| PUT | `/versions/:id/document-requirements` | `{ requirements: [{ documentTypeCode, isRequired, label?, instructions?, sortOrder? }] }` | `VersionDetails` |
| PUT | `/versions/:id/stage-requirements` | `{ stages: [{ stageType, applicability, instructions?, sortOrder? }] }` | `VersionDetails` |
| PUT | `/versions/:id/eligibility-rules` | `{ rules: [Rule] }` (see below) | `VersionDetails` |
| POST | `/versions/:id/validate` | | `200 { publishable: boolean, issues: Issue[] }` |
| POST | `/versions/:id/publish` | `{ changeSummary, effectiveFrom? }` | `200 VersionDetails` |
| POST | `/versions/:id/retire` | | `200 VersionDetails` |

**The `PUT` endpoints replace the whole list** (send every row, in display order). They are only
allowed on a DRAFT (`409 REGULATORY_VERSION_NOT_DRAFT`).

**Defaults when omitted:**
- `sortOrder`: the row's position;
- document `label`: the document type's name.

```ts
Rule = {
  code: string;            // stable within the version, e.g. "AGE_PRACTICAL_TEST" (uppercased)
  title: string;           // 1–200
  description?: string | null;
  ruleType: RuleType;
  parameters: object;      // per §3.1
  evaluationPoint: EvaluationPoint;
  requiresAcknowledgement: boolean; // staff must acknowledge before activating an application
  sortOrder?: number;
  regulatoryReference?: string | null; // shown to schools
  verificationNote?: string | null;    // internal, never shown to schools
  vehicleClassCodes?: string[];        // empty = applies to every requested class
}

VersionSummary = {
  id; applicationTypeId; versionNumber: number;
  status: 'DRAFT' | 'PUBLISHED' | 'RETIRED';
  changeSummary: string | null; basedOnVersionId: string | null;
  effectiveFrom: string | null; publishedAt: string | null;
  publishedBy: { id; fullName } | null;
  retiredAt: string | null; retiredBy: { id; fullName } | null;
  createdBy: { id; fullName } | null; // null = created by the seed
  createdAt; updatedAt;
}

VersionDetails = VersionSummary & {
  applicationType: { id; code; name };
  instructions: string | null;           // shown to schools on the application form
  collectsExistingLicence: boolean;      // schools record the existing licence + held classes
  regulatorySource: string | null;       // shown to schools
  verificationNotes: string | null;      // internal research notes
  vehicleClasses: { id; code; name }[];  // DMT order
  documentRequirements: {
    id; documentType: { id; code; name; isActive };
    isRequired: boolean; label: string; instructions: string | null; sortOrder: number;
  }[];
  stageRequirements: {
    id; stageType; scope: 'APPLICATION' | 'VEHICLE_CLASS';
    applicability; instructions: string | null; sortOrder: number;
  }[];
  eligibilityRules: (Omit<Rule, 'vehicleClassCodes'> & {
    id; vehicleClasses: { id; code; name }[];
  })[];
}

Issue = { code: string; message: string; ref?: string }
```

#### Errors from section edits

These are immediate `400`s:

| Code | When |
|---|---|
| `UNKNOWN_VEHICLE_CLASS` | a class code doesn't exist (in classes, rule scopes or rule parameters) |
| `DUPLICATE_VEHICLE_CLASS` / `DUPLICATE_DOCUMENT_REQUIREMENT` / `DUPLICATE_STAGE_REQUIREMENT` / `DUPLICATE_ELIGIBILITY_RULE` | the same entry listed twice |
| `UNKNOWN_DOCUMENT_TYPE` / `DOCUMENT_TYPE_INACTIVE` | the document type is missing or inactive |
| `INVALID_RULE_PARAMETERS` | the parameters don't fit the rule type (`details.rule` names the rule) |
| `RULE_EVALUATION_POINT_NOT_ALLOWED` | the rule type can't be evaluated at that point |
| `STAGE_APPLICABILITY_NOT_ALLOWED` | e.g. an official stage set to OPTIONAL (see `metadata.stageTypes[].applicabilities`) |
| `VALIDATION_FAILED` | the DTO shape is wrong (unknown fields, lengths, enums) |

A draft may be **incomplete** (e.g. stages missing). Completeness is checked at publish.

#### Publish

`POST /versions/:id/publish` with
`{ "changeSummary": "…", "effectiveFrom": "2027-01-01T00:00:00.000Z", "acknowledgeVerificationNotes": true }`.

- `changeSummary` is required and is shown in the version history.
- `effectiveFrom` is optional; omitted means now.
- **`acknowledgeVerificationNotes`:** while the version's `verificationNotes` or any rule's
  `verificationNote` is non-empty, something is still unconfirmed. Publishing then requires
  `acknowledgeVerificationNotes: true`, otherwise `409 VERIFICATION_NOTES_NOT_ACKNOWLEDGED` with
  `details.notes: [{ ref: 'VERSION' | ruleCode, note }]`.
  - **Better path:** resolve the notes and clear them in the draft.
  - **Publishing anyway:** show the notes in a confirmation dialog ("These points are unconfirmed:
    … Publish anyway?"), then resend with the flag.
  - **Audit:** the acknowledged notes are recorded (`acknowledgedVerificationNotes`).
  - **The seeded drafts all have notes.**

**Publish runs the same checks as `validate`.** If any fail, the result is
`409 REGULATORY_VERSION_INVALID` with `details.issues: Issue[]`.

| Issue code | Meaning |
|---|---|
| `NO_VEHICLE_CLASSES` | allow at least one class |
| `STAGE_MISSING` | every one of the 7 stages must be configured (use EXEMPT when it doesn't apply); `ref` = stage |
| `STAGE_APPLICABILITY_NOT_ALLOWED` | an applicability the stage doesn't support |
| `THEORY_DOES_NOT_FOLLOW_WRITTEN_TEST` | see the stage rule below |
| `DOCUMENT_TYPE_INACTIVE` | a requirement uses a deactivated document type |
| `RULE_EVALUATION_POINT_NOT_ALLOWED`, `RULE_PARAMETERS_INVALID` | the rule is invalid (`ref` = rule code) |
| `RULE_CLASS_NOT_ALLOWED` | a class-scoped rule names a class this version doesn't allow |
| `EXISTING_LICENCE_NOT_COLLECTED` | an existing-licence rule needs `collectsExistingLicence: true` |

**Stage rule (theory follows the written test):**

| Written test | Allowed written-test training |
|---|---|
| REQUIRED | REQUIRED or OPTIONAL |
| EXEMPT | EXEMPT or OPTIONAL |
| CONDITIONAL | CONDITIONAL |
| OPTIONAL | never allowed (an official test is not optional) |

**Other publish errors:**

| Status | Code | When |
|---|---|---|
| 400 | `EFFECTIVE_FROM_IN_PAST` | `effectiveFrom` is before now |
| 400 | `CHANGE_SUMMARY_REQUIRED` | the change summary is blank |
| 409 | `REGULATORY_EFFECTIVE_DATE_CONFLICT` | not after the latest scheduled version; `details.latestEffectiveFrom` |
| 409 | `REGULATORY_VERSION_NOT_DRAFT` | the version is already published |
| 409 | `VERIFICATION_NOTES_NOT_ACKNOWLEDGED` | open verification notes; resend with `acknowledgeVerificationNotes: true` after confirming |

#### Other version errors

| Status | Code |
|---|---|
| 404 | `REGULATORY_VERSION_NOT_FOUND`, `APPLICATION_TYPE_NOT_FOUND` |
| 409 | `REGULATORY_DRAFT_EXISTS` (`details.draftVersionId`) |
| 400 | `INVALID_CLONE_SOURCE` (the clone source must be a version of the same type) |
| 409 | `REGULATORY_VERSION_NOT_PUBLISHED` (retire needs a PUBLISHED version) |

### 3.4 Document types

| Method | Path | Body / query | Result |
|---|---|---|---|
| GET | `/document-types` | `?active=true\|false` (optional) | `{ items: DocumentType[] }` |
| POST | `/document-types` | `{ code, name, description?, sortOrder? }` | `201` (`409 DOCUMENT_TYPE_CODE_TAKEN`) |
| GET | `/document-types/:id` | | `DocumentType` |
| PATCH | `/document-types/:id` | `{ name?, description?, sortOrder? }` | `DocumentType` |
| POST | `/document-types/:id/activate` \| `/deactivate` | | `200 DocumentType` |

`DocumentType = { id; code; name; description; isActive; sortOrder; createdAt; updatedAt }`

---

## 4. Suggested screens

1. **Application types list:** a table as in §3.2, plus "New type" (MANAGE).
2. **Type detail:**
   - header: name, code, status, with an Activate/Deactivate toggle;
   - version timeline (newest first): number, status badge, effective date, published by, change
     summary;
   - actions:
     - "New draft from vN" (POST with `cloneFromVersionId`); if a draft exists, show "Open draft vN"
       instead;
     - Retire, on PUBLISHED versions (PUBLISH). Confirm with a warning when it is the version in
       force: "Schools won't be able to open new applications of this type".
3. **Version editor:** read-only unless DRAFT. Tabs:
   - **Details:** instructions, collects existing licence, regulatory source, internal verification
     notes, change summary.
   - **Vehicle classes:** checkboxes of `metadata.vehicleClasses` (DMT order), saved with PUT.
   - **Documents:** a sortable list of document type, required/optional, label and instructions.
   - **Stages:** all 7 stages from `metadata.stageTypes`, each with an applicability select
     (limited to that stage's `applicabilities`) and instructions. Show the scope and the kind
     (official / school activity) as read-only badges.
   - **Eligibility rules:** a sortable list. The rule editor picks a type, then shows parameter
     inputs and allowed points from `metadata`, plus "requires acknowledgement", class scope and
     regulatory reference / internal note.
   - **Review and publish:** call `validate` on open and after each save, and show the issues
     grouped by tab. "Publish" (PUBLISH) asks for a change summary and "Effective: now / at
     date-time". If notes remain, it adds the acknowledgement step (see Publish).
4. **Document types:** a simple CRUD table with an active toggle.

**Keep every row of an edited section in the form state.** Each PUT replaces the section, so a
partial list would silently drop the other rows.

---

## 5. Audit

Every change writes a platform audit entry. Filter `GET /platform/audit-logs` by `targetType`:

| targetType | Actions |
|---|---|
| `APPLICATION_TYPE` | `APPLICATION_TYPE_CREATED`, `…_UPDATED`, `…_ACTIVATED`, `…_DEACTIVATED` |
| `DOCUMENT_TYPE` | `DOCUMENT_TYPE_CREATED`, `…_UPDATED`, `…_ACTIVATED`, `…_DEACTIVATED` |
| `REGULATORY_VERSION` | `REGULATORY_VERSION_CREATED`, `…_UPDATED` (`metadata.section` = details / vehicleClasses / documentRequirements / stageRequirements / eligibilityRules), `…_DELETED`, `…_PUBLISHED` (effectiveFrom, changeSummary), `…_RETIRED` |
