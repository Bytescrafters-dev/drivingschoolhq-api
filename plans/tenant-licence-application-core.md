# Frontend plan — Tenant: Licence Applications (core)

**Audience:** the frontend agent building the **driving-school dashboard**.

**Status:**
- **§1–§3, Chunk 9A:** the configuration a school reads before opening an application.
- **§4–§8, Chunk 9B:** drafts, the applicant snapshot, existing licence details, the list, the
  detail view, the customer history and cancelling.
- **Chunk 9C (finances):** the package price at Step 2, payments and class amendments, in
  `plans/tenant-licence-application-finances.md`; the changes it makes here are marked "(9C)".
- **Chunk 9D:** stages, guideline reviews, activation and hold/resume, in
  `plans/tenant-licence-application-review-activation.md`.
- **Chunk 9E:** the document checklist, in `plans/tenant-licence-application-documents.md`.
- **Chunk 9F:** the Student Training ID (print data, QR and scan lookup), in
  `plans/tenant-student-training-id.md`.
- **Chunk 10:** the medical assessment (Stages tab accordion), in
  `plans/tenant-licence-application-medical.md`.
- **Chunk 11:** written test (theory) training, in `plans/tenant-theory-training.md`. Closing an
  application cancels its outstanding theory bookings.
- **Chunk 12:** the official written test (DMT exam), in `plans/tenant-written-tests.md`. Closing
  an application doesn't cancel an external exam appointment; it is shown as "closed with an open
  appointment".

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
  (9D). They are **not** DMT decisions.
- **Classes need two conditions.** A class can be requested only if the version allows it **and**
  the working branch currently offers it: the branch profile has a licence and the class is
  switched on.

### Permissions

| Permission | Roles | Allows |
|---|---|---|
| `APPLICATIONS_VIEW` | all roles | see application types (and, from 9B, applications) |
| `APPLICATIONS_MANAGE` | OWNER, ADMIN, BRANCH_MANAGER, FRONT_DESK | open the creation form; drafts and class amendments; later documents, guideline reviews, activation, hold/resume (9D/9E) |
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
    { "id": "…", "stageType": "WRITTEN_TEST", "scope": "APPLICATION", "applicability": "REQUIRED", "label": "Written test", "kind": "OFFICIAL", "instructions": null, "sortOrder": 3 }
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
| `stageRequirements` | For display ("This application includes: Medical assessment, Written test, …"). **Show `label`**: don't hard-code stage names. `kind` is `OFFICIAL` (a DMT step) or `SCHOOL_ACTIVITY` (training the school offers). Show EXEMPT stages as "Not needed". CONDITIONAL means staff confirm with the DMT later (9D). Practical training/test (`scope: VEHICLE_CLASS`) happen per class. |
| `eligibilityRules` | Guidance to show at Step 2. `vehicleClasses` empty = applies to every class; otherwise only when one of those classes is selected. Evaluation and acknowledgement come in 9D. |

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

---

## 4. Licence applications (Chunk 9B)

### 4.1 What an application is

```text
Customer (person, school-wide)
 └── LicenceApplication  LA-000001   one branch, one type, pinned to one published version
       ├── applicantSnapshot         the customer's details as used for THIS application
       ├── existingLicence?          extension/upgrade types only (licence + held classes)
       └── vehicleClasses[]          the requested classes
```

**Statuses:**

| Status | Meaning | Open? |
|---|---|---|
| `DRAFT` | Saved registration, still being completed | yes |
| `ACTIVE` | Activated school case (`POST …/:id/activate`, 9D) | yes |
| `ON_HOLD` | Paused (`POST …/:id/hold` / `resume`, 9D) | yes |
| `COMPLETED` / `REJECTED` | Final (future modules) | no |
| `CANCELLED` | Closed: cancelled | no |
| `ABANDONED` | Closed: the applicant stopped coming | no |

**One open application per customer** across all branches and types. A second one returns
`409 CUSTOMER_HAS_OPEN_APPLICATION`; closing the open one frees the slot.

**Identifiers:**
- **`applicationNumber`** (`LA-000001`): what staff say and search for.
- **`scanIdentifier`**: an opaque id for the future QR on the Student Training ID (9E). Never print
  it as text and never use it in URLs.

**The applicant snapshot:**
- **Captured from the customer** when the draft is created.
- **Doesn't follow the customer:** later customer edits don't change it.
- **`applicantSnapshot.customerChangedSince: true`** means the customer record changed after
  capture. While DRAFT, show a "Refresh from customer" button.
- **Activation (9D) locks it for good.**

### 4.2 Which branch an application uses

| Endpoint | Branch used |
|---|---|
| `GET /tenant/licence-applications` (list) | the working branch (`X-Branch-Id`) |
| `POST /tenant/licence-applications` (create) | the working branch (`X-Branch-Id`): the new application belongs to it |
| everything on `/:id` | **the application's own branch**; `X-Branch-Id` is ignored |

- **Access:** you can open and work on an application in **any branch you have access to**, e.g.
  from the customer's history.
- **Not accessible:** the result is `404 APPLICATION_NOT_FOUND`.
- **Closed branch:** the application is readable, but changes return `409 BRANCH_CLOSED`.
  - A branch can only be closed when it has **no open applications**: `POST /tenant/branches/:id/close`
    returns `409 BRANCH_HAS_OPEN_APPLICATIONS`. Cancel or abandon them first, so closed branches
    only ever hold closed applications.
- **On screen:** when `application.branch.id` differs from the working branch, show "This
  application belongs to **Kandy** branch". **Do not** switch the user's working branch.

### 4.3 Permissions

| Action | Permission |
|---|---|
| List, detail, configuration, photo, customer history | `APPLICATIONS_VIEW` (all roles) |
| Create, edit draft, refresh snapshot, DMT date | `APPLICATIONS_MANAGE` (front desk and above) |
| Cancel a **DRAFT** | `APPLICATIONS_MANAGE` |
| Cancel an ACTIVE/ON_HOLD application, abandon any open one | `APPLICATIONS_ADMIN` (Branch Manager and above); otherwise `403 TENANT_PERMISSION_DENIED` |

Suspended schools: reads work, every change returns `403 TENANT_SUSPENDED`.

---

## 5. Endpoints (9B)

### 5.1 Create a draft

`POST /tenant/licence-applications` (`X-Branch-Id` required):

```json
{
  "requestId": "<a UUID generated when the form opens>",
  "customerId": "…",
  "applicationTypeId": "…",
  "expectedVersionId": "<options.id from §2.2>",
  "vehicleClassCodes": ["A", "B"],
  "packagePrice": { "amount": "25000.00", "notes": "A + B, 20 lessons" },
  "advancePayment": { "amount": "15000", "method": "CASH", "referenceNumber": null },
  "existingLicence": {
    "licenceNumber": "B7654321",
    "currentCardIssuedAt": "2024-02-01",
    "expiresAt": "2032-01-31",
    "classes": [{ "vehicleClassCode": "B", "firstObtainedAt": "2014-05-10" }]
  }
}
```

**`existingLicence`:**
- Only allowed when the options said `collectsExistingLicence: true`.
- Every field is optional, since unknown is fine.
- Dates are `YYYY-MM-DD`.
- `firstObtainedAt` is when the class was **first** obtained, not the current card's issue date.

**Package price (9C): required.** After the type and classes, Step 2 asks for the agreed package
price and, optionally, an advance actually received. The draft is saved only together with them.
See `plans/tenant-licence-application-finances.md` §3 for the fields and rules.

**`requestId`:** generate a UUID when the form opens and send the same one if you retry after a
network error: the retry returns the draft already saved (and never records the advance twice).
A new form needs a new UUID.

**`201`** returns `{ application: Application, warnings: Warning[], financialSummary?, advancePayment? }`
(§6). `advancePayment` is the advance's ledger entry with its `receiptNumber`, or `null` when none
was paid (finances doc §3).

**Warnings never block.** For now: `REQUESTED_CLASS_ALREADY_HELD`, when a requested class appears
in the recorded existing licence. Show it as a yellow notice.

**Errors:**

| Status | Code | When / UI |
|---|---|---|
| 404 | `CUSTOMER_NOT_FOUND` | unknown customer |
| 409 | `CUSTOMER_INACTIVE` | the customer is deactivated: reactivate first |
| 404 | `APPLICATION_TYPE_NOT_AVAILABLE` | the type is no longer offered: refresh the type list |
| 409 | `APPLICATION_TYPE_VERSION_STALE` | the configuration changed while the form was open. `details.currentVersionId`. Reload the options, show the updated checklist and guidelines, and let the user resubmit. |
| 400 | `VEHICLE_CLASS_NOT_ALLOWED_FOR_APPLICATION_TYPE` | `details.vehicleClassCodes` |
| 409 | `VEHICLE_CLASS_NOT_OFFERED_BY_BRANCH` | `details.vehicleClassCodes` |
| 409 | `BRANCH_PROFILE_INCOMPLETE` | the branch has no recorded licence |
| 400 | `DUPLICATE_VEHICLE_CLASS`, `VEHICLE_CLASS_REQUIRED` | |
| 400 | `EXISTING_LICENCE_NOT_APPLICABLE` | this type doesn't record an existing licence |
| 400 | `INVALID_EXISTING_LICENCE` | a future issue or first-obtained date, expiry before issue, a class listed twice, a class before the date of birth |
| 400 | `UNKNOWN_VEHICLE_CLASS` | a held class code doesn't exist |
| 409 | `CUSTOMER_HAS_OPEN_APPLICATION` | see below |
| 400 | `APPLICATION_PACKAGE_PRICE_REQUIRED`, `PACKAGE_NOTES_REQUIRED_FOR_ZERO_PRICE`, `INVALID_AMOUNT`, `INVALID_PAYMENT_AMOUNT` | price / advance problems (finances doc §3) |
| 409 | `PAYMENT_EXCEEDS_OUTSTANDING` | the advance is more than the price |
| 403 | `TENANT_PERMISSION_DENIED` | an advance without `APPLICATION_PAYMENTS_RECORD` |
| 409 | `REQUEST_ID_REUSED` | the `requestId` was used for another customer: generate a new one |

**`CUSTOMER_HAS_OPEN_APPLICATION`:**
- **The user can access that application's branch:** the error carries
  `details: { applicationId, applicationNumber, status }`. Offer "Open LA-000123".
- **Otherwise:** there are no details. Show "This customer already has an open application in
  another branch".

### 5.2 List (working branch)

`GET /tenant/licence-applications?status=&applicationTypeId=&vehicleClassCode=&labels=&search=&sort=&page=&pageSize=`

| Parameter | Values | Default |
|---|---|---|
| `status` | one status, `OPEN` (DRAFT + ACTIVE + ON_HOLD), `CLOSED` (COMPLETED + REJECTED + CANCELLED + ABANDONED) or `ALL` | `ALL` |
| `search` | ≥ 2 characters; application number (`LA000012` works too), customer number, applicant name, NIC or passport prefix, or the exact DMT barcode (6–20 digits) | |
| `labels` | colour labels, comma list (`RED,BLUE`) or repeated; **any** of them (OR). Empty = no filter. Unknown colour → 400 | |
| `sort` | `createdAt` (newest first), `applicationNumber`, `name` | `createdAt` |
| `pageSize` | ≤ 100 | 20 |

```json
{
  "items": [
    {
      "id": "…", "applicationNumber": "LA-000001", "status": "DRAFT",
      "branch": { "id": "…", "name": "Main Branch" },
      "applicationType": { "id": "…", "code": "FIRST_LIGHT_LICENCE", "name": "First Light Vehicle Licence" },
      "customer": { "id": "…", "customerNumber": "CUS-000001" },
      "applicant": { "lastName": "Perera", "otherNames": "Nimal Kumara", "nameWithInitials": "N. K. Perera", "nicNumber": "912345678V", "passportNumber": null, "passportCountry": null },
      "vehicleClassCodes": ["A", "B"],
      "dmtApplicationDate": null,
      "dmtBarcode": null,
      "labels": ["RED", "BLUE"],
      "createdAt": "…"
    }
  ],
  "total": 1, "page": 1, "pageSize": 20
}
```

Names and identity come from the **snapshot**, not the live customer.

### 5.3 Detail and related reads

| Endpoint | Returns |
|---|---|
| `GET /tenant/licence-applications/:id` | `{ application, warnings }` |
| `GET /tenant/licence-applications/:id/configuration` | the **pinned** configuration, same shape as §2.2 minus `vehicleClasses[].available`. Use it for the checklist and guidelines of an existing application, never the current options. |
| `GET /tenant/licence-applications/:id/applicant-photo` | `{ url, expiresAt }`, a short-lived signed URL of the snapshot photo. `404 APPLICANT_PHOTO_NOT_SET` when there is none. Refetch after expiry; don't cache the URL. |
| `GET /tenant/customers/:id/licence-applications` | `{ items: Summary[] }`, all the customer's applications in branches you can access, newest first. Show it on the customer profile. |

### 5.4 Edit a draft

`PATCH /tenant/licence-applications/:id` (DRAFT only):

```json
{ "existingLicence": { … } }
```

- **Fields:** `existingLicence: null` removes the recorded licence.
- **Classes are not edited here (9C).** Adding or withdrawing classes, drafts included, goes
  through `POST …/:id/class-amendments`, which also confirms the package price (finances doc §6).
  Sending `vehicleClassCodes` to PATCH returns `400`.
- **No-op edits:** sending the same values changes nothing (no revision bump, no audit entry).
- **The type can't change:** to use another type, cancel the draft and create a new one.
- **Errors:** as for create, plus `409 INVALID_APPLICATION_TRANSITION` (not a DRAFT).

### 5.5 Refresh the applicant snapshot

`POST /tenant/licence-applications/:id/refresh-applicant-snapshot` (DRAFT only):
- re-captures name, identity, contact, address, height, photo and driving-condition flags from the
  customer;
- when no snapshot field changed (e.g. only the blood group was edited), it still clears
  `customerChangedSince`, with no revision bump or audit entry.

### 5.6 DMT lodgement (date + barcode)

`PUT /tenant/licence-applications/:id/dmt-application-date` (`APPLICATIONS_MANAGE`) with
`{ "date": "2026-01-05", "barcode": "16616916" }`:
- **`date`** (required key): the date the application was actually lodged with the DMT, or
  `null` to clear it. Never in the future (`400 DMT_APPLICATION_DATE_IN_FUTURE`); it may be before
  the school registration. An impossible date (e.g. `2026-02-30`) returns `400 INVALID_DATE`.
  It feeds the DMT-date guidelines in 9D, e.g. the 24-month holding rule.
- **`barcode`** (optional): the barcode the DMT issues at lodgement. Leave it out to keep the
  stored one (the old `{ date }` body still works); `null` or a blank string clears it.
  - **Format:** digits only, 6–20 long; spaces are ignored (`" 1661 6916 "` → `"16616916"`),
    leading zeros kept. Otherwise `400 INVALID_DMT_BARCODE`.
  - **Needs a date:** a barcode without a date, or clearing the date while a barcode is stored,
    returns `400 DMT_BARCODE_REQUIRES_DATE`.
  - **Unique in the school** (closed applications included): `409 DMT_BARCODE_ALREADY_USED`.
    `details.applicationNumber` names the other application only when the user can see it
    (otherwise there are no details). Another school may hold the same barcode.
- **When:** DRAFT, ACTIVE or ON_HOLD. Completed, rejected, cancelled and abandoned applications
  are read-only (`409 INVALID_APPLICATION_TRANSITION`); there is no correction path.
- **Response:** the application, with `dmtApplicationDate` and `dmtBarcode` (also in the list
  rows). Only a date change bumps `revision` (the date feeds the guidelines; the barcode is just
  a reference). Saving unchanged values changes nothing.
- **Audit:** one entry per changed field, each `{ from, to }`: `LICENCE_APPLICATION_DMT_DATE_SET`
  and `LICENCE_APPLICATION_DMT_BARCODE_SET`.

**UI (Overview tab, DMT block):**
- Two inputs: "Date lodged with DMT (if known)" and "DMT barcode". One Save sends both.
- The barcode input is disabled until a date is entered; clearing the date asks to clear the
  barcode first. A hardware scanner typing digits + Enter should work in the barcode field.
- Read-only (values shown, no Save) when the application is not open or the user lacks
  `APPLICATIONS_MANAGE`.
- Show `INVALID_DMT_BARCODE`, `DMT_BARCODE_REQUIRES_DATE` and `DMT_BARCODE_ALREADY_USED` (with
  the application number when given) inline under the field.
- The applications list search accepts a scanned barcode.

### 5.7 Cancel / abandon

| Endpoint | Body | Permission |
|---|---|---|
| `POST /tenant/licence-applications/:id/cancel` | `{ "reason": "Created by mistake" }` | see §4.3 |
| `POST /tenant/licence-applications/:id/abandon` | `{ "reason": "No contact for 6 months" }` | ADMIN |

- **Reason:** 1–500 characters.
- **Effect:** both work on any open status, make the application read-only, and free the
  customer's open slot.
- **Errors:** `409 INVALID_APPLICATION_TRANSITION` (already closed); `400 REASON_REQUIRED` /
  `VALIDATION_FAILED`.
- **Money (9C):** when anything is outstanding or owed back, the body also needs
  `expectedFinancialSequence`, `financialDisposition` and `financialReason`. See the finances doc
  §7 for the close dialog.

### 5.8 Colour labels

Internal markers a school uses its own way (e.g. green = family and friends). They have **no
built-in meaning** and affect nothing else (status, stages, eligibility, finance, training, tests,
issuance). `labels` is always an array, in the fixed order `RED, GREEN, BLUE, PURPLE, YELLOW`,
on the application detail, list rows and the customer's application history.

`PATCH /tenant/licence-applications/:id/labels` `{ "color": "RED", "selected": true }` →
`200 { "labels": ["RED", "BLUE"] }` (the full resulting set).

- **Desired state, not a toggle:** selecting a set colour or clearing an absent one is a no-op
  (200, same set). Retries are safe; concurrent changes of other colours are kept.
- **Any status:** closed applications (completed, cancelled, abandoned…) can be labelled too.
- **Permission:** `APPLICATIONS_MANAGE`. Instructors and accountants see labels read-only.
- **Errors:** `400` (unknown colour, `selected` not a JSON boolean, extra fields);
  `404 APPLICATION_NOT_FOUND`; `409 BRANCH_CLOSED` (a closed branch's applications are
  read-only, labels included); `403 TENANT_PERMISSION_DENIED`.
- **Audit:** `LICENCE_APPLICATION_LABEL_CHANGED { color, selected, from, to }`, only on a real
  change. The revision does not change; `updatedAt` does (it is not a staleness token).
- **Case:** the body needs the exact upper-case value (`"red"` → 400); the list filter accepts
  any case.

**UI:**
- **Application header** (visible on every tab): five colour controls in the fixed order, with a
  checkmark when selected, an accessible name ("Red label, selected") and keyboard support. Don't
  rely on colour alone. Hidden or disabled without `APPLICATIONS_MANAGE` or on a closed branch.
- **Optimistic:** toggle locally at once and send `{ color, selected }`.
  - Send requests **one at a time per application** (a small queue), or ignore any response older
    than the latest request, so a late reply never overwrites a newer click.
  - On success, replace the local labels with the returned `labels` (this also picks up another
    user's change).
  - On failure, roll back that one colour (or refetch the detail) and show a toast.
  - Then update or invalidate the detail and list caches (list query keys include `labels`).
- **Applications list:** small consecutive bars under the application number, one per selected
  colour in the fixed order, no placeholders, with a text alternative ("Labels: red, blue").
- **Filter:** a multi-select colour filter, stored in the URL (`?labels=RED,BLUE`); changing it
  resets the page. The server filters before paging and counting; never filter one page on the
  client.

---

## 6. Application response

```ts
Application = {
  id; applicationNumber; scanIdentifier;
  labels;  // ("RED"|"GREEN"|"BLUE"|"PURPLE"|"YELLOW")[], fixed order (§5.8)
  status: 'DRAFT' | 'ACTIVE' | 'ON_HOLD' | 'COMPLETED' | 'REJECTED' | 'CANCELLED' | 'ABANDONED';
  revision: number;                 // increases when reviewed facts change (used in 9D)
  financialSequence: number;        // stale-check token for class amendments and closing (9C)
  dmtApplicationDate: 'YYYY-MM-DD' | null;
  dmtBarcode: string | null;        // digits as issued by the DMT at lodgement
  activatedAt: string | null;
  heldAt: string | null; holdReason: string | null;   // set while ON_HOLD (9D)
  finalizedAt: string | null; finalizedBy: { id; fullName } | null; finalizationReason: string | null;
  branch: { id; name };
  customer: { id; customerNumber };
  version: { id; versionNumber; applicationType: { id; code; name } };
  // WITHDRAWN classes stay listed (strike them through); lists and filters ignore them.
  vehicleClasses: { id; vehicleClass: { id; code; name }; status: 'ACTIVE' | 'WITHDRAWN' | 'COMPLETED'; withdrawnAt: string | null }[];
  applicantSnapshot: {
    lastName; otherNames; nameWithInitials; dateOfBirth: 'YYYY-MM-DD'; gender;
    nicNumber; passportNumber; passportCountry; nationality;
    phone; email; addressLine1; addressLine2; city; district; postalCode;
    heightCm: number | null;
    photo: { fileId } | null;
    drivingConditionTypes: ('HEARING_IMPAIRMENT' | 'MONOCULAR_VISION' | 'PHYSICAL_DISABILITY' | 'OTHER')[];
    requiresSpecialAssessment: boolean;
    capturedAt: string; lockedAt: string | null;
    customerChangedSince: boolean;
  };
  existingLicence: {
    licenceNumber: string | null; currentCardIssuedAt: string | null; expiresAt: string | null;
    classes: { vehicleClass: { id; code; name }; firstObtainedAt: string | null }[];
  } | null;
  createdBy: { id; fullName }; createdAt; updatedAt;
}
Warning = { code: 'REQUESTED_CLASS_ALREADY_HELD'; message: string; vehicleClassCodes: string[] }
// Next to `application` in every detail response, only for users with
// APPLICATION_FINANCE_VIEW (absent for instructors): see the finances doc §2.
financialSummary?: FinancialSummary
```

Condition **notes** and blood group are never part of an application.

---

## 7. Suggested screens

1. **New application** (from the Applications list or a customer profile):
   1. **Customer:** search or look up (customer module). If not found → register → come back.
   2. **Type and classes:** the §2.2 options. Show the existing-licence section only when
      `collectsExistingLicence`, and the guidelines panel. **Save as draft** → `POST`.
      - On `APPLICATION_TYPE_VERSION_STALE`: reload the options and show "Requirements were
        updated — please review".
      - On `CUSTOMER_HAS_OPEN_APPLICATION`: link to it when details are present.
   3. **After saving:** go to the application detail. Documents, guideline review and activation
      come in 9D/9E.
2. **Applications list** (working branch):
   - status tabs: All (`ALL`), Open (`OPEN`), Draft, Active, On hold (single statuses) and Closed
     (`CLOSED`);
   - type and class filters, search, and paging.
3. **Application detail:**
   - **Header:** number, status badge, branch (with the "belongs to" note), type and version, and
     "created by / at".
   - **Applicant card:** the snapshot data, and the photo via `/applicant-photo`. While DRAFT and
     `customerChangedSince`, show "Customer details changed — Refresh".
   - **Requested classes:** changed with "Change classes" (class amendment, finances doc §6)
     while open; withdrawn classes struck through.
   - **Existing licence:** editable while DRAFT, when the type collects it.
   - **DMT application date:** editable while open.
   - **Actions:** Cancel (front desk only for drafts), Abandon (managers). Closed applications show
     the reason and who closed them, read-only.
4. **Customer profile → "Applications" tab:** `GET /tenant/customers/:id/licence-applications`.
   Rows open the detail even if they belong to another branch you can access.

---

## 8. Not yet

Chunk 9 is complete (the Student Training ID is in `plans/tenant-student-training-id.md`).
The medical assessment is Chunk 10, written test training Chunk 11 and the official written test
Chunk 12 (`plans/tenant-written-tests.md`) and learner permits Chunk 13
(`plans/tenant-learner-permits.md`). Training and practical tests come later.

Activation, hold and resume are in the 9D doc.

## Chunk 16 update: completion and strict closing

- **Completion:** `POST …/:id/complete` (`APPLICATIONS_COMPLETE`, including front desk) closes
  an ACTIVE application once:
  - the DMT endorsement is recorded;
  - every required practical test is passed;
  - no appointment is open;
  - nothing is owed either way.
  See `plans/tenant-licence-issuance.md`.
- **Cancel/abandon:** refused once the endorsement is recorded (`LICENCE_ISSUANCE_RECORDED`). They
  now settle strictly (inline waiver only; credit refunded first). See `…-finances.md` §7.
