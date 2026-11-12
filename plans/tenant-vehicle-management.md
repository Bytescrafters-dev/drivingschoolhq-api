# Frontend plan — Tenant dashboard: vehicles (fleet, compliance and odometer)

**Audience:** the frontend agent building the tenant (driving-school) dashboard (`../drivingschoolhq`).

**Prerequisites:**
- `plans/tenant-auth-plan.md`: sign-in, the BFF session and `me` (with `permissions`).
- `plans/tenant-dashboard-branches.md`: the active branch, `apiFetch(..., { branchScoped: true })`
  and `X-Branch-Id`.
- `plans/tenant-dashboard-branch-profile.md`: vehicle classes, offered classes and the readiness
  banner pattern (reuse it).

This doc adds a **Vehicles** page for the active branch's fleet: register, edit, status,
retire/reactivate, transfer, revenue licence and insurance, and the odometer history.

**Backend:** branch `feat/tenancy-plans-subscriptions-auth` (`src/tenant/vehicles/`), chunk 8c-1.

**All calls go through the BFF:** `apiFetch('/api/proxy/<backend path>')`. The list and register
endpoints are **branch-scoped** (send `X-Branch-Id`).

**Error shape:** `{ statusCode, code, message }`; switch on `code`.

**Not in this chunk:** maintenance records (8c-2); internal loans, external rental-in and
rental-out (8c-3); training usage.

---

## 1. Concepts

```text
Vehicle  = one physical vehicle known to the school (never duplicated)
 ├── ownershipType  TENANT_OWNED (the school's fleet) | EXTERNAL (rented in — later chunk)
 ├── home branch    the branch it is registered to (TENANT_OWNED only)
 ├── vehicle class  exactly one, e.g. B; must be offered by the home branch
 ├── status         ACTIVE | MAINTENANCE | UNAVAILABLE | RETIRED
 ├── compliance     revenue licence (number, expiry) · insurance (provider, policy, expiry)
 └── odometer       currentOdometerKm + full reading history
```

### Key rules
- **The vehicles page shows the active branch.** It lists vehicles whose **home branch** is the
  active branch, and switching branch refetches. People only reach vehicles of branches they can
  work in.
- **Registering a vehicle** registers it to the **active branch**. There is no branch picker; to
  register for another branch, switch branch first. Its class must be one the branch **offers**:
  - offer only the branch profile's offered classes;
  - a branch without a licence offers nothing.
- **Registration number:**
  - **Format:** enter it without the province, e.g. `CAA-3250`, `GM-1234`, `YL-4567`, `SRI-232`,
    `65-1234`. The backend normalises spacing, hyphens and case; `caa 3250` becomes `CAA-3250`.
  - **Uniqueness:** the number is unique within the school.
  - **Number series:** a series made of digits needs a hyphen or space (`65-1234`, not `651234`).
  - **Field hint:** "Registration number without the province prefix (e.g. CAA-3250)".
- **Status:** "in use" is not a status; it will be derived from training, loans and rentals later.
  - `ACTIVE`, `MAINTENANCE` and `UNAVAILABLE` are set from the status menu.
  - `RETIRED` has its own retire/reactivate actions.
  - A retired vehicle is **read-only** until reactivated.
- **Plan limit `MAX_VEHICLES`:** counts the school's **non-retired** own vehicles, including those
  in maintenance or unavailable.
  - Registering or reactivating needs a free seat; retiring frees one.
  - A downgrade never removes vehicles.
- **Transfer** permanently moves the vehicle to another branch. The target must be ACTIVE and offer
  its class. Temporary use by another branch will be a loan (later); it never moves the home branch.
- **Class no longer offered:** if a branch stops offering a vehicle's class, the vehicle stays but
  is flagged `VEHICLE_CLASS_NOT_OFFERED`. It is not usable for that branch's training until fixed:
  re-offer the class, transfer the vehicle or reclassify it.
- **Revenue licence and insurance only warn.** They can be missing, expired or expiring within
  30 days. Keeping them valid is the school's responsibility; nothing is blocked.
- **Odometer:**
  - Readings only go **up**: a lower value is rejected.
  - Readings cannot be dated in the future or before the latest one.
  - A wrong reading is fixed with a **correction**, which may be lower, needs a reason, and is kept
    in history and audited.
- **No deletes:** vehicles are retired.
- **Closing a branch:** a branch that is home to non-retired vehicles cannot be closed
  (`BRANCH_HAS_VEHICLES`).

### Enums
| Enum | Values |
|---|---|
| `VehicleStatus` | `ACTIVE`, `MAINTENANCE`, `UNAVAILABLE`, `RETIRED` |
| `VehicleOwnershipType` | `TENANT_OWNED`, `EXTERNAL` |
| `TransmissionType` | `MANUAL`, `AUTOMATIC` |
| `OdometerSource` | `INITIAL`, `MANUAL`, `CORRECTION`, `MAINTENANCE`, `TRAINING_SESSION_START`, `TRAINING_SESSION_END`, `INTERNAL_LOAN_HANDOVER`, `INTERNAL_LOAN_RETURN`, `RENTAL_IN_HANDOVER`, `RENTAL_IN_RETURN`, `RENTAL_OUT_HANDOVER`, `RENTAL_OUT_RETURN` (only the first three occur now) |

Labels for the odometer sources:
- **Current sources:** Initial reading, Manual reading, Correction.
- **The others:** Maintenance, Training start/end, Loan handover/return, Rental-in
  handover/return, Rental-out handover/return.

---

## 2. Permissions

| Permission | Roles | Allows |
|---|---|---|
| `VEHICLES_VIEW` | every role | list, details, odometer history |
| `VEHICLES_OPERATE` | every role | edit details/compliance/class, set status, record odometer, corrections |
| `VEHICLES_MANAGE` | OWNER, ADMIN, BRANCH_MANAGER | register, retire, reactivate, transfer |

- **Branch scope:** everything is limited to vehicles whose home branch the user can work in.
  Transfer targets are limited to the user's own ACTIVE branches.
- **Per-vehicle flags:** each vehicle carries `canOperate` and `canManage`. Use them for buttons;
  use `me.permissions` (`VEHICLES_MANAGE`) for the page-level **Register vehicle** button.
  - `canOperate` is false for retired vehicles and vehicles of closed branches.
  - `canManage` is false when the home branch is closed.

---

## 3. Endpoints

| Method | Path | Branch-scoped | Permission | Body | Response |
|---|---|---|---|---|---|
| GET | `/tenant/vehicles?status=&vehicleClass=&search=&page=&pageSize=` | **yes** | VIEW | — | `{ items: Vehicle[], total, page, pageSize, classes: ClassFacet[] }` |
| POST | `/tenant/vehicles` | **yes** | MANAGE | `CreateVehicleBody` | `201 Vehicle` |
| GET | `/tenant/vehicles/:id` | no | VIEW | — | `Vehicle` |
| PATCH | `/tenant/vehicles/:id` | no | OPERATE | `UpdateVehicleBody` | `200 Vehicle` |
| POST | `/tenant/vehicles/:id/status` | no | OPERATE | `{ status: 'ACTIVE' \| 'MAINTENANCE' \| 'UNAVAILABLE' }` | `200 Vehicle` |
| POST | `/tenant/vehicles/:id/retire` | no | MANAGE | — | `200 Vehicle` |
| POST | `/tenant/vehicles/:id/reactivate` | no | MANAGE | — | `200 Vehicle` |
| POST | `/tenant/vehicles/:id/transfer` | no | MANAGE | `{ branchId }` | `200 Vehicle` |
| POST | `/tenant/vehicles/:id/odometer` | no | OPERATE | `{ readingKm, recordedAt?, notes? }` | `201 Vehicle` |
| POST | `/tenant/vehicles/:id/odometer/corrections` | no | OPERATE | `{ readingKm, notes }` | `201 Vehicle` |
| GET | `/tenant/vehicles/:id/odometer?page=&pageSize=` | no | VIEW | — | `{ items: OdometerReading[], total, page, pageSize }` |

- **List:** sorted by registration number; `pageSize` ≤ 100 (default 20). `search` matches the
  registration number, make or model. `vehicleClass` is a class code.
- **`classes` (filter options):** every class present in the branch's fleet, in DMT order, with
  counts. It applies `status` and `search` but ignores `vehicleClass` and paging, so the options and
  counts stay stable while filtering by class.
- **Setting the same status again** is a no-op `200`.
- **Correction equal to the current reading** is a no-op.

### Types
```ts
type Vehicle = {
  id: string;
  registrationNumber: string;            // canonical, e.g. "CAA-3250"
  ownershipType: 'TENANT_OWNED' | 'EXTERNAL';
  homeBranch: { id: string; name: string; status: 'ACTIVE' | 'CLOSED' } | null;
  vehicleClass: { code: string; name: string };
  make: string;
  model: string;
  year: number | null;
  transmission: 'MANUAL' | 'AUTOMATIC' | null;
  hasDualControls: boolean;
  status: 'ACTIVE' | 'MAINTENANCE' | 'UNAVAILABLE' | 'RETIRED';
  retiredAt: string | null;
  currentOdometerKm: number | null;
  revenueLicence: { number: string | null; expiresOn: string | null };          // YYYY-MM-DD
  insurance: { provider: string | null; policyNumber: string | null; expiresOn: string | null };
  readiness: VehicleReadiness;
  canOperate: boolean;
  canManage: boolean;
  createdAt: string;
  updatedAt: string;
};

type VehicleReadiness = {
  usable: boolean;                        // false when any blocker exists
  blockers: (
    | { code: 'VEHICLE_RETIRED' }
    | { code: 'VEHICLE_IN_MAINTENANCE' }
    | { code: 'VEHICLE_UNAVAILABLE' }
    | { code: 'VEHICLE_CLASS_NOT_OFFERED' }   // home branch no longer offers the class
  )[];
  warnings: (                              // never block; none for retired vehicles
    | { code: 'REVENUE_LICENCE_NOT_RECORDED' }
    | { code: 'REVENUE_LICENCE_EXPIRED'; expiredOn: string }
    | { code: 'REVENUE_LICENCE_EXPIRING'; expiresOn: string; daysLeft: number } // ≤ 30 days
    | { code: 'INSURANCE_NOT_RECORDED' }
    | { code: 'INSURANCE_EXPIRED'; expiredOn: string }
    | { code: 'INSURANCE_EXPIRING'; expiresOn: string; daysLeft: number }
  )[];
};

type CreateVehicleBody = {
  registrationNumber: string;             // 1–20 chars, see the format rules
  vehicleClass: string;                   // class code, offered by the active branch
  make: string;                           // 1–60
  model: string;                          // 1–60
  year?: number;                          // 1950 … next year
  transmission?: 'MANUAL' | 'AUTOMATIC';
  hasDualControls?: boolean;              // default false
  initialOdometerKm?: number;             // 0 … 9,999,999; creates the first reading
  revenueLicenceNumber?: string;          // ≤ 50
  revenueLicenceExpiresOn?: string;       // YYYY-MM-DD
  insuranceProvider?: string;             // ≤ 100
  insurancePolicyNumber?: string;         // ≤ 50
  insuranceExpiresOn?: string;            // YYYY-MM-DD
};

// Send only changed fields. `null` clears an optional field (year, transmission, the
// compliance fields); null on required fields is ignored.
type UpdateVehicleBody = Partial<Omit<CreateVehicleBody, 'initialOdometerKm'>> & {
  [K in 'year' | 'transmission' | 'revenueLicenceNumber' | 'revenueLicenceExpiresOn'
    | 'insuranceProvider' | 'insurancePolicyNumber' | 'insuranceExpiresOn']?: CreateVehicleBody[K] | null;
};

type ClassFacet = { code: string; name: string; count: number };

type OdometerReading = {
  id: string;
  readingKm: number;
  recordedAt: string;                     // ISO date-time
  sourceType: OdometerSource;
  sourceId: string | null;                // originating record (later chunks)
  recordedByTenantUserId: string | null;
  recordedBy: { id: string; fullName: string } | null;   // who recorded it
  notes: string | null;
  createdAt: string;
};
```

### Field rules
- **Odometer `recordedAt`:** optional ISO date-time; defaults to now. A clock skew of up to
  5 minutes is tolerated.
- **Correction `notes`:** required, 1–500 chars.
- **Reading `notes`:** ≤ 500 chars.

### Errors
| Code | When | UI |
|---|---|---|
| `400 BRANCH_REQUIRED` | list/register without `X-Branch-Id` | send the active branch |
| `403 BRANCH_ACCESS_DENIED` | the active branch is no longer accessible | fall back to the default branch |
| `400 INVALID_REGISTRATION_NUMBER` | not a recognised plate (e.g. province prefix included) | field error: "Enter it without the province, e.g. CAA-3250" |
| `400 UNKNOWN_VEHICLE_CLASS` | unknown class code | shouldn't happen |
| `400 INVALID_DATE` | impossible compliance date | field error |
| `400 ODOMETER_IN_FUTURE` | `recordedAt` in the future | field error |
| `403 TENANT_PERMISSION_DENIED` | a MANAGE action without `VEHICLES_MANAGE` | hide the action |
| `404 VEHICLE_NOT_FOUND` | unknown, other school's, or a vehicle of a branch you can't work in | "Vehicle not found" |
| `404 BRANCH_NOT_FOUND` | transfer target you can't work in | refresh the branch list |
| `409 VEHICLE_REGISTRATION_TAKEN` | another vehicle of the school has this number | field error: "Already registered" |
| `409 BRANCH_PROFILE_INCOMPLETE` | the branch has no licence (register/transfer) | "Add this branch's licence in the branch profile first" (link) |
| `409 VEHICLE_CLASS_NOT_OFFERED` | the class isn't offered by the (target) branch | "This branch doesn't offer class X" |
| `409 PLAN_LIMIT_REACHED` | register/reactivate with no free vehicle seat | "Your plan's vehicle limit is reached. Retire a vehicle or upgrade the plan." |
| `409 VEHICLE_RETIRED` | edit/status/odometer/transfer on a retired vehicle | refetch; offer Reactivate |
| `409 VEHICLE_ALREADY_RETIRED` / `VEHICLE_NOT_RETIRED` | stale retire/reactivate | refetch |
| `409 VEHICLE_ALREADY_IN_BRANCH` | transfer to the current home branch | hide that option |
| `409 BRANCH_CLOSED` | changing a vehicle of a closed branch, or reactivating one | "Reopen the branch first" |
| `409 ODOMETER_DECREASE` | reading below the current odometer | inline: "Current is N km. Use Correct reading if it was wrong." |
| `409 ODOMETER_OUT_OF_ORDER` | `recordedAt` before the latest reading | inline error on the date |

Compliance expiry never causes an error.

---

## 4. Screens

### 4.1 Vehicles page (`/vehicles`, everyone)
- **Title:** "Vehicles — `<active branch name>`". The query key includes the branch id.
- **Filters:**
  - status tabs: All / Active / Maintenance / Unavailable / Retired;
  - class select fed by the list's `classes` (show counts, e.g. "B (4)"); optionally add the
    branch's offered classes with 0 vehicles;
  - search box.
- **Table columns:**
  - Registration;
  - Class;
  - Make & model (+ year);
  - Status badge:
    - Active green, Maintenance amber, Unavailable grey, Retired muted;
    - plus a red **Class not offered** badge for that blocker;
  - Odometer (km, formatted);
  - Revenue licence and Insurance expiry, with warning icons from `readiness.warnings`;
  - Dual controls icon.
- **Row actions (from the flags):**
  - **Open**;
  - **Record reading** (`canOperate`);
  - **Set status** (`canOperate`);
  - **Retire** / **Reactivate** (`canManage`).
- **Header:** **Register vehicle** (only with `VEHICLES_MANAGE`).
- **Empty state:** "No vehicles registered to this branch yet."
  - If the branch profile has no licence, say "Add the branch licence first" and link to it.

### 4.2 Register vehicle dialog
- **Fields:**
  - Registration number, with the hint "without the province prefix";
  - Class: select limited to the active branch's offered classes, from
    `GET /tenant/branches/:id/profile`;
  - Make, Model, Year, Transmission, Dual controls;
  - Current odometer (optional);
  - collapsible "Revenue licence & insurance" section.
- **On success:** go to the vehicle page.
- **Errors:** registration and class errors show inline on their fields.

### 4.3 Vehicle page (`/vehicles/:id`)
- **Header:**
  - registration, class, make/model, status badge, home branch;
  - actions: Edit, Set status, Transfer, Retire/Reactivate.
- **Readiness banner:**
  - blockers in amber/red ("In maintenance", "Branch no longer offers class B");
  - warnings in yellow ("Insurance expires in 12 days", "Revenue licence not recorded").
- **Details card:** edit in a dialog with PATCH, sending only changed fields.
- **Compliance card:** revenue licence and insurance, with expiry chips.
- **Odometer card:**
  - current km;
  - **Record reading** (km, date/time defaulting to now, notes);
  - **Correct reading** (km, reason required; confirm text: "Use this only to fix a wrong
    reading");
  - a paginated history table: date, km, source label, notes, recorded by (`recordedBy.fullName`;
    "—" when null).
- **Transfer dialog:**
  - target select from the user's ACTIVE branches except the current one (`/tenant/branches`);
  - grey out branches whose profile summary doesn't offer the class;
  - confirm text: "This permanently moves the vehicle".
- **Retired vehicles:** every edit control is disabled; show a "Retired on …" banner with
  **Reactivate**.

### 4.4 Branch settings (small addition)
- Closing a branch can fail with `BRANCH_HAS_VEHICLES`. Show the message with a link to that
  branch's Vehicles page.

---

## 5. Flows

### Register
1. `POST /tenant/vehicles` with `X-Branch-Id`.
2. Errors:
   - `PLAN_LIMIT_REACHED`: plan message.
   - `BRANCH_PROFILE_INCOMPLETE`: link to the branch profile.

### Record odometer
1. `POST .../odometer`.
2. On `ODOMETER_DECREASE`, show the current value and offer **Correct reading**.

### Correct odometer
`POST .../odometer/corrections` with a reason; the history shows the correction on top.

### Retire / reactivate
1. **Retire:** the confirm reads "It won't be usable and frees a vehicle seat."
2. **Reactivate:** may fail with `PLAN_LIMIT_REACHED` or `BRANCH_CLOSED`.

### Transfer
1. `POST .../transfer`.
2. On success the vehicle leaves this branch's list. Navigate to it or toast "Moved to <branch>".

### Invalidation
- After any mutation, invalidate `['vehicles', branchId]` (every branch, so transfers refresh both
  lists), `['vehicle', id]` and `['vehicle-odometer', id]`.
- After branch-profile changes, invalidate `['vehicles']`: the `VEHICLE_CLASS_NOT_OFFERED` flags
  may change.

---

## 6. Hooks and files (suggested)
```text
src/features/vehicles/
├── api.ts                     fetchers (list/register use branchScoped: true)
├── hooks.ts                   useVehicles(branchId, filters), useVehicle(id), useOdometer(id, page), mutations
├── VehiclesPage.tsx
├── VehiclePage.tsx
├── RegisterVehicleDialog.tsx
├── EditVehicleDialog.tsx
├── OdometerCard.tsx           record / correct / history
├── TransferVehicleDialog.tsx
└── badges.tsx                 VehicleStatusBadge, ComplianceChip
```
- **Reuse:** `ReadinessBanner` and the vehicle-class chips from the branch profile feature.
- **Registration hint:** a shared `RegistrationNumberField` with the hint and client-side
  uppercase. Leave the real validation to the backend.

---

## 7. Acceptance checks
1. The list shows only vehicles registered to the active branch; switching branch refetches.
2. Registering `caa 3250` stores `CAA-3250`. `CAA3250` afterwards fails with "Already registered".
   `WP CAA-3250` shows the province hint.
3. The register dialog's class select offers only the branch's offered classes; the list filter
   shows the classes present with counts. A branch without a licence shows the
   "add licence first" state.
4. Front desk, instructor and accountant users can edit details, set status and record readings,
   but don't see Register/Retire/Reactivate/Transfer.
5. A branch manager sees only their branches' vehicles; opening another branch's vehicle URL shows
   "Vehicle not found".
6. With `MAX_VEHICLES` reached, registering shows the plan message; retiring one then registering
   works.
7. Setting Maintenance shows the blocker; Active clears it.
8. A lower odometer reading shows the decrease message; a correction with a reason succeeds and
   appears in history.
9. Missing or expiring insurance and revenue licence show warnings only; nothing is disabled.
10. A transfer to a branch that doesn't offer the class is prevented. A valid transfer moves the
    vehicle between the lists.
11. When a branch stops offering a class, its vehicles of that class show "Class not offered".
12. Closing a branch with vehicles shows the `BRANCH_HAS_VEHICLES` message.
13. Retired vehicles are read-only until reactivated.

---

## 8. Not available yet
- **Maintenance records:** service/repair history and next service date/km (8c-2).
- **Internal loans:** between branches (the home branch loses the vehicle during a loan).
- **External rental-in:** vehicles (`EXTERNAL`) and rental-out, with availability conflicts (8c-3).
- **Training usage:** vehicle in-use state and distance per branch.
- **Platform admin:** vehicle usage against `MAX_VEHICLES`.
- **Suspension:** blocking writes of suspended schools (a separate cross-cutting chunk).
