# Customer management: customer core (chunk 9A)

Frontend contract for the **tenant dashboard** (`drivingschoolhq`).

## 1. Concepts

- **Customer = a person.** Customers belong to the whole school, not to a branch: any staff member can find, open and serve any customer, whichever branch registered them.
- **Registering branch:** `registeredBranch` is where the customer was first registered. It is history only and never restricts access.
- **Customer number:** a human-readable number, `CUS-000001`, per school. Show it, but always use `id` in URLs and API calls.
- **Identity:** a NIC, a passport, or both. At least one is required.
  - NICs are compared on their canonical 12-digit form, so `912345678V` and `199123405678` are the same person.
  - Passports are unique per issuing country.
- **Driving conditions:** driving-relevant needs such as hearing impairment. `requiresSpecialDrivingAssessment` is **derived**: it's `true` when there is at least one condition. Never send it.
- **Profile photo:** optional, one current photo per customer (§7).
- **Documents** aren't stored on the customer. They belong to licence applications (later chunks): a checklist with a "collected" tick and an optional scan.
- **Height and blood group** are optional current values. The medical assessment will record the official ones later.

## 2. Permissions

| Permission | Roles | Allows |
|---|---|---|
| `CUSTOMERS_VIEW` | all roles | list, look up, open (including driving conditions) |
| `CUSTOMERS_MANAGE` | OWNER, ADMIN, BRANCH_MANAGER, FRONT_DESK | register, edit, replace conditions |
| `CUSTOMERS_ADMIN` | OWNER, ADMIN, BRANCH_MANAGER | deactivate, reactivate |

Use `permissions` from `GET /tenant/auth/me` to show or hide actions.

**Suspended school:** every change returns `403 TENANT_SUSPENDED`, while reads still work. See `plans/tenant-access-suspension.md`.

## 3. Registration flow (recommended)

1. **Look up first:** `GET /tenant/customers/lookup?identity=<NIC or passport>`.
2. **If `matches` isn't empty:** the person is already a customer, maybe inactive. Show the match(es) and open the existing customer. Don't offer "create".
3. **If there's no match:** open the create form.
   - If `nic` is present, prefill **date of birth** and **gender** from `nic.dateOfBirth` / `nic.gender`. `dateOfBirth` can be `null`; leave the field empty then.
   - Prefill the NIC or passport field with what was typed.
4. **Submit** `POST /tenant/customers` with the `X-Branch-Id` header (the working branch becomes the registering branch).
5. **Warnings:** if the response has `warnings`, show them as a non-blocking notice ("The NIC gives a birth date of …"). The customer is already saved; staff can fix the details with PATCH.

## 4. Endpoints

All need `Authorization: Bearer …`.

### Look up an identity
`GET /tenant/customers/lookup?identity=912345678V[&passportCountry=GB]` (VIEW)

- It searches the whole school, including inactive customers.
- It matches exact values only: a partial value never matches and returns `400 INVALID_CUSTOMER_IDENTITY`.
- The value is tried both as a NIC and as a passport number.

```json
{
  "nic": { "number": "912345678V", "dateOfBirth": "1991-08-21", "gender": "MALE" },
  "passportNumber": "912345678V",
  "matches": [ CustomerSummary ]
}
```

- `nic` is `null` when the value isn't a valid NIC.
- `passportNumber` is the normalized passport form, or `null` when the value can't be a passport.

### List and search
`GET /tenant/customers` (VIEW, needs **`X-Branch-Id`**)

| Query | Default | Notes |
|---|---|---|
| `scope` | `BRANCH` | `BRANCH` = registered at the working branch; `SCHOOL` = everyone |
| `registeredBranchId` | — | only with `scope=SCHOOL` (otherwise `400 INVALID_CUSTOMER_FILTER`): filter by registering branch |
| `status` | `ACTIVE` | `ACTIVE` · `INACTIVE` · `ALL` |
| `search` | — | min 2 characters; see below |
| `sort` | `createdAt` (newest first) | `createdAt` · `name` · `customerNumber` |
| `page`, `pageSize` | 1, 20 | `pageSize` ≤ 100 |

How `search` matches:
- **Customer number:** a partial number works (`000012`, `CUS-00001`).
- **NIC:** the start of either format (`19912`, `91234`). Typing the old format also finds NICs stored in the new format.
- **Passport:** the start of the number (`N12`).
- Numbers and identifiers need at least 3 characters; 2 characters search names and phones only.
- **Phone:** the start of the number, typed any way (`077 123`, `+4420`).
- **Name:** any part of the last name, other names or name with initials, case-insensitive.

The response is `{ items: CustomerSummary[], total }`.

```ts
interface CustomerSummary {
  id: string;
  customerNumber: string;
  lastName: string;
  otherNames: string;
  nameWithInitials: string;
  nicNumber: string | null;
  passportNumber: string | null;
  passportCountry: string | null;   // ISO alpha-2
  phone: string;                    // E.164
  status: 'ACTIVE' | 'INACTIVE';
  registeredBranch: { id: string; name: string };
  conditionTypes: DrivingConditionType[];
  requiresSpecialDrivingAssessment: boolean;
  createdAt: string;
}
```

### Open
`GET /tenant/customers/:id` (VIEW) returns `Customer`. An unknown id, or another school's, gets `404 CUSTOMER_NOT_FOUND`.

```ts
interface Customer {
  id: string;
  customerNumber: string;
  registeredBranch: { id: string; name: string };
  lastName: string;
  otherNames: string;
  nameWithInitials: string;
  nicNumber: string | null;
  passportNumber: string | null;
  passportCountry: string | null;
  dateOfBirth: string;              // "YYYY-MM-DD"
  gender: 'MALE' | 'FEMALE';
  heightCm: number | null;
  bloodGroup: BloodGroup | null;
  phone: string;
  email: string | null;
  addressLine1: string;
  addressLine2: string | null;
  city: string;
  district: District;
  postalCode: string | null;
  nationality: string;              // ISO alpha-2, e.g. "LK"
  preferredLanguage: 'SINHALA' | 'TAMIL' | 'ENGLISH' | null;
  status: 'ACTIVE' | 'INACTIVE';
  deactivatedAt: string | null;
  deactivatedBy: { id: string; fullName: string } | null;
  deactivationReason: string | null;
  createdBy: { id: string; fullName: string };
  createdAt: string;
  updatedAt: string;
  drivingConditions: { type: DrivingConditionType; note: string | null }[];
  requiresSpecialDrivingAssessment: boolean;
}

type DrivingConditionType =
  'HEARING_IMPAIRMENT' | 'MONOCULAR_VISION' | 'PHYSICAL_DISABILITY' | 'OTHER';
type BloodGroup =
  'A_POS' | 'A_NEG' | 'B_POS' | 'B_NEG' | 'AB_POS' | 'AB_NEG' | 'O_POS' | 'O_NEG';
```

### Register
`POST /tenant/customers` (MANAGE, needs **`X-Branch-Id`**) returns `201` with `{ customer: Customer, warnings: Warning[] }`.

| Field | Rules |
|---|---|
| `lastName` | required, 1–100 |
| `otherNames` | required, 1–150 |
| `nameWithInitials` | required, 1–150 |
| `nicNumber` | old (`912345678V`) or new (`199123405678`); NIC and/or passport required |
| `passportNumber` | 5–20 letters/digits (spaces and hyphens are removed) |
| `passportCountry` | ISO alpha-2, **required with a passport** |
| `dateOfBirth` | `YYYY-MM-DD`, not in the future, not before 1900 |
| `gender` | `MALE` · `FEMALE` |
| `heightCm` | optional, 50–250 |
| `bloodGroup` | optional |
| `phone` | required; Sri Lankan forms (`0771234567`) or international (`+44…`, `0044…`) |
| `email` | optional |
| `addressLine1` | required, 1–200 |
| `addressLine2` | optional, 1–200 |
| `city` | required, 1–100 |
| `district` | required, Sri Lankan district enum |
| `postalCode` | optional, 5 digits |
| `nationality` | ISO alpha-2, default `LK` (omit it rather than sending `null`). Ask explicitly; don't infer it from the NIC or passport |
| `preferredLanguage` | optional |
| `drivingConditions` | optional `[{ type, note? }]`, one per type; `note` ≤ 200 characters. Short operational notes only, no medical detail |

```ts
interface Warning { code: 'NIC_DOB_MISMATCH' | 'NIC_GENDER_MISMATCH'; message: string }
```

### Edit
`PATCH /tenant/customers/:id` (MANAGE) returns `{ customer, warnings }`.

- Send only the fields that changed.
- `null` clears an optional field: `email`, `addressLine2`, `postalCode`, `heightCm`, `bloodGroup`, `preferredLanguage`, `nicNumber`, `passportNumber`/`passportCountry`.
- Required fields can't be `null`.
- Removing the NIC or passport is allowed only while the other one remains. Clearing `passportNumber` also clears its country.
- `warnings` always reflect the saved state, so show them after every save.
- An identity that belongs to another customer returns the same `409` with `details` as on create.

### Driving conditions
`PUT /tenant/customers/:id/driving-conditions` (MANAGE) with `{ "conditions": [{ "type": "OTHER", "note": "Uses a hand control" }] }` returns `Customer`. It replaces the whole set; send `[]` to remove them all.

### Deactivate and reactivate
- `POST /tenant/customers/:id/deactivate` (ADMIN) with `{ "reason": "Moved abroad" }` (1–500 characters) returns `Customer`.
- `POST /tenant/customers/:id/reactivate` (ADMIN) returns `Customer`.
- **What inactive means:**
  - the customer is read-only: edits return `409 CUSTOMER_INACTIVE`;
  - they're hidden from the default list (use `status=INACTIVE` or `ALL` to see them);
  - lookup still finds them, so nobody registers them twice;
  - nothing is deleted.

## 5. Errors

| Status | Code | UX |
|---|---|---|
| 400 | `VALIDATION_FAILED` | field errors from `message` |
| 400 | `CUSTOMER_IDENTITY_REQUIRED` | "Enter a NIC or a passport number" |
| 400 | `PASSPORT_COUNTRY_REQUIRED` | highlight the country field |
| 400 | `INVALID_CUSTOMER_IDENTITY` | highlight the NIC/passport field |
| 400 | `INVALID_DATE_OF_BIRTH` | highlight the date of birth |
| 400 | `DUPLICATE_DRIVING_CONDITION` | the same condition twice |
| 400 | `INVALID_CUSTOMER_FILTER` | `registeredBranchId` sent without `scope=SCHOOL` |
| 400 | `BRANCH_REQUIRED` | missing `X-Branch-Id` |
| 403 | `BRANCH_ACCESS_DENIED` | the working branch isn't accessible |
| 403 | `TENANT_PERMISSION_DENIED` | hide the action |
| 403 | `TENANT_SUSPENDED` | read-only mode banner |
| 404 | `CUSTOMER_NOT_FOUND` | not found page |
| 409 | `CUSTOMER_NIC_ALREADY_EXISTS` / `CUSTOMER_PASSPORT_ALREADY_EXISTS` | "Already registered as {details.customerNumber}" with a link to `details.customerId` |
| 409 | `CUSTOMER_INACTIVE` | offer "Reactivate" (if permitted) |
| 409 | `CUSTOMER_ALREADY_INACTIVE` / `CUSTOMER_NOT_INACTIVE` | refetch |
| 409 | `CONCURRENT_UPDATE` | "Someone saved at the same time, try again" |

## 6. Privacy

- Show NIC, passport, date of birth, address and conditions only on the customer screens. Don't put them in URLs, page titles or logs.
- The audit log records identity changes with only the last 4 characters, and condition changes by type only.

## 7. Profile photo

A customer has at most one **current** photo, and it's optional. Replacing it uploads a new file; the old file is kept, because future applications will keep the photo they were created with.

### Upload sequence
1. **Shrink and clean the image in the browser first:** about 600–800 px on the long side, JPEG quality around 0.85, and **strip EXIF** (phone photos carry GPS location). Re-encoding through a `<canvas>` does all of this.
2. **Create an upload:**
   ```http
   POST /tenant/files/uploads
   { "purpose": "CUSTOMER_PHOTO", "contentType": "image/jpeg", "sizeBytes": 48211, "fileName": "nimal.jpg" }
   ```
   - The response is `201 { fileId, upload: { url, fields, expiresAt } }`.
   - Allowed types: `image/jpeg` or `image/png`, at most 5 MB.
   - `sizeBytes` must be the **exact** byte size of the file you'll send.
3. **Upload the file straight to storage** before `expiresAt` (about 10 minutes):
   ```js
   const form = new FormData();
   Object.entries(upload.fields).forEach(([k, v]) => form.append(k, v));
   form.append('file', blob);            // must be last
   await fetch(upload.url, { method: 'POST', body: form });  // 204 on success
   ```
   Don't send the bearer token to storage. The form fields are the authorization.
4. **Attach it:** `PUT /tenant/customers/:id/profile-photo` with `{ "fileId" }` (MANAGE) returns `Customer`.
   - The API copies the uploaded file to permanent storage, then checks that copy: the declared size and type, and that the content really is a JPEG or PNG.
   - Each upload can be attached **once**.

### Showing the photo
- `Customer` and `CustomerSummary` carry `profilePhoto: { fileId, uploadedAt } | null`. There's no URL in them.
- `GET /tenant/customers/:id/profile-photo` (VIEW, all roles) returns `{ url, expiresAt }`, a link that expires after about 5 minutes. Use it as `<img src>`.
  - Cache it by `fileId` until `expiresAt`.
  - If the image fails to load after that, fetch a new link.

### Removing
`DELETE /tenant/customers/:id/profile-photo` (MANAGE) returns `Customer`.

### Photo errors
| Status | Code | When |
|---|---|---|
| 400 | `FILE_TYPE_NOT_ALLOWED` / `FILE_TOO_LARGE` | create upload: wrong type or over 5 MB |
| 400 | `FILE_SIZE_MISMATCH` | the uploaded bytes ≠ `sizeBytes` |
| 400 | `FILE_TYPE_MISMATCH` | the content isn't the declared image type |
| 404 | `FILE_NOT_FOUND` | unknown or expired upload (abandoned uploads are removed after 24 h) |
| 409 | `FILE_NOT_UPLOADED` | attach called before the upload to storage finished |
| 409 | `FILE_ALREADY_USED` | that upload is already attached; upload again |
| 404 | `PROFILE_PHOTO_NOT_SET` | `GET` with no photo |
| 409 | `PROFILE_PHOTO_NOT_SET` | `DELETE` with no photo |
| 409 | `CUSTOMER_INACTIVE` | inactive customers are read-only |
| 403 | `TENANT_PERMISSION_DENIED` | only OWNER, ADMIN, BRANCH_MANAGER and FRONT_DESK can upload or change photos |
| 429 | `TOO_MANY_PENDING_UPLOADS` | 20 unfinished uploads for this user; attach or wait (they expire after 24 h) |
| 429 | `TOO_MANY_REQUESTS` | more than 30 upload requests a minute |
| 503 | `FILE_STORAGE_UNAVAILABLE` | storage is temporarily unavailable; retry |
