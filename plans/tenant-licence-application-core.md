# Frontend plan — Tenant: Licence Applications (core)

**Audience:** the frontend agent building the **driving-school dashboard**.

**Status:** §1–§3 cover **Chunk 9A**: the configuration a school reads before opening an
application. Chunk 9B will extend this document with drafts, the applicant snapshot, existing
licence details, the list and the detail view.

Backend: `src/licence-applications/`. Global configuration is managed by platform admins (see
`platform-regulatory-configuration.md`); schools can only read the **published** configuration.

---

## 1. Concepts

```text
Application type        e.g. "First Light Vehicle Licence" (FIRST_LIGHT_LICENCE)
 └── published version  what applies to NEW applications right now:
       allowed vehicle classes, document checklist, stages, advisory guidelines
```

- **One version at a time.** Each type offers exactly one version for new applications. An
  application is pinned to the version it was created with (9B). Later configuration changes never
  change it.
- **Guidelines are advisory.** The eligibility guidelines (age, height, holding periods, …) help
  staff review an applicant. They never block registration with the school; staff acknowledge them
  (9C). They are **not** DMT decisions.
- **Classes need two conditions.** A class can be requested only if the version allows it **and**
  the working branch currently offers it: the branch profile has a licence and the class is
  switched on.

### Permissions

| Permission | Roles | Allows |
|---|---|---|
| `APPLICATIONS_VIEW` | all roles | see application types (and, from 9B, applications) |
| `APPLICATIONS_MANAGE` | OWNER, ADMIN, BRANCH_MANAGER, FRONT_DESK | open the creation form; from 9B/9C: drafts, documents, guideline reviews, activation, hold/resume |
| `APPLICATIONS_ADMIN` | OWNER, ADMIN, BRANCH_MANAGER | cancel and abandon applications (from 9B) |

The permissions come from `GET /tenant/auth/me` → `user.permissions`.

**Suspended schools** can still read everything here; the creation actions (9B) will return
`403 TENANT_SUSPENDED`.

---

## 2. Endpoints (9A)

### 2.1 Available application types

`GET /tenant/licence-application-types` (`APPLICATIONS_VIEW`; no X-Branch-Id needed)

```json
{
  "items": [
    {
      "id": "…",
      "code": "FIRST_LIGHT_LICENCE",
      "name": "First Light Vehicle Licence",
      "description": "A first driving licence for light vehicle classes.",
      "version": { "id": "…", "versionNumber": 1, "effectiveFrom": "2026-12-06T…Z" }
    }
  ]
}
```

- The list contains only types a school can use **now**, in display order.
- An **empty list** means the platform hasn't published any configuration yet. Show "Licence
  applications aren't available yet" rather than an error.

### 2.2 Creation options for one type

`GET /tenant/licence-applications/options?applicationTypeId=<uuid>`:
- needs `APPLICATIONS_MANAGE`;
- needs the **`X-Branch-Id` header** (the working branch).

```json
{
  "id": "<versionId>",
  "versionNumber": 1,
  "effectiveFrom": "…",
  "applicationType": { "id": "…", "code": "FIRST_HEAVY_LICENCE", "name": "Upgrade from Light to Heavy Vehicle" },
  "instructions": "For holders of a light vehicle licence (B or B1). …",
  "regulatorySource": "DMT new driving licence guidance: https://… ; …",
  "collectsExistingLicence": true,
  "vehicleClasses": [
    { "id": "…", "code": "C1", "name": "Light motor lorry", "available": false, "unavailableReason": "VEHICLE_CLASS_NOT_OFFERED" },
    { "id": "…", "code": "C", "name": "Motor lorry", "available": true, "unavailableReason": null }
  ],
  "documentRequirements": [
    {
      "id": "…",
      "documentType": { "id": "…", "code": "IDENTITY_DOCUMENT" },
      "isRequired": true,
      "label": "Identity document (NIC or passport)",
      "instructions": "Original NIC or valid passport. …",
      "sortOrder": 1
    }
  ],
  "stageRequirements": [
    { "id": "…", "stageType": "WRITTEN_TEST", "scope": "APPLICATION", "applicability": "REQUIRED", "instructions": null, "sortOrder": 3 }
  ],
  "eligibilityRules": [
    {
      "id": "…",
      "code": "HEIGHT_C1_D1",
      "title": "Minimum height 4 ft 10 in (147.32 cm)",
      "description": "Applicants for C1 or D1 should be at least 147.32 cm tall.",
      "ruleType": "MINIMUM_HEIGHT",
      "parameters": { "centimetres": 147.32 },
      "evaluationPoint": "REGISTRATION",
      "requiresAcknowledgement": true,
      "sortOrder": 8,
      "regulatoryReference": null,
      "vehicleClasses": [{ "id": "…", "code": "C1", "name": "…" }, { "id": "…", "code": "D1", "name": "…" }]
    }
  ]
}
```

#### Fields

| Field | Use |
|---|---|
| `id` | The version id. Keep it: draft creation (9B) sends it back as `expectedVersionId`, so a configuration published while the form was open is detected (`APPLICATION_TYPE_VERSION_STALE`) instead of silently changing the checklist. |
| `vehicleClasses` | Every class the version allows, in DMT order, each with `available` and `unavailableReason`. Show unavailable classes disabled. |
| `collectsExistingLicence` | When true, the form asks for the applicant's existing licence (licence number, card issue/expiry dates, and each held class with the date it was **first obtained**). |
| `documentRequirements` | The checklist that will be generated for the application (9D). Display the `label` (part of the published version; it never changes). `isRequired: false` items are optional. Required documents can still be collected after activation. |
| `stageRequirements` | For display ("This application includes: Medical assessment, Written test, …"). Show EXEMPT stages as "Not needed". CONDITIONAL means staff confirm with the DMT later (9C). Practical training/test (`scope: VEHICLE_CLASS`) happen per class. |
| `eligibilityRules` | Guidance to show at Step 2. `vehicleClasses` empty = applies to every class; otherwise only when one of those classes is selected. Evaluation and acknowledgement come in 9C. |

#### Class unavailability reasons

| `unavailableReason` | Message to show |
|---|---|
| `VEHICLE_CLASS_NOT_OFFERED` | "This branch doesn't offer class X" (managers can change offered classes in the branch profile) |
| `BRANCH_PROFILE_INCOMPLETE` | "Record this branch's driving-school licence first" (every class gets this reason) |

#### Errors

| Status | Code | When |
|---|---|---|
| 404 | `APPLICATION_TYPE_NOT_AVAILABLE` | unknown, deactivated or unpublished type, or its version was withdrawn. Refresh the type list. |
| 400 | `VALIDATION_FAILED` | `applicationTypeId` missing or not a UUID |
| 400 | `BRANCH_REQUIRED` / 403 `BRANCH_ACCESS_DENIED` | X-Branch-Id missing or not accessible |
| 403 | `TENANT_PERMISSION_DENIED` | the user lacks `APPLICATIONS_MANAGE` (instructors, accountants) |

---

## 3. Suggested UI (Step 2 of the "New application" flow)

1. **Step 1:** find the existing customer (customer module). This exists today; creation itself
   arrives in 9B.
2. **Step 2:**
   - **Type picker:** cards from §2.1.
   - **On select,** call §2.2 with the working branch and show:
     - **Class checkboxes:** disabled with the reason when unavailable;
     - **Existing licence section:** only when `collectsExistingLicence`;
     - **"What you'll need" panel:** the documents (required vs optional) and the stages that apply;
     - **"Guidelines to review" panel:** the applicable rules, filtered by the selected classes.
       Label it "Advisory — the DMT decides eligibility".
   - **Keep `options.id`** for the create call (9B).
3. **Branch switch:** if the user changes the working branch, refetch the options.
