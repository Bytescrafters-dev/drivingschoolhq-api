# Frontend plan — Tenant dashboard: vehicles (fleet, compliance, odometer, maintenance, loans and rentals)

**Audience:** the frontend agent building the tenant (driving-school) dashboard (`../drivingschoolhq`).

**Prerequisites:**
- `plans/tenant-auth-plan.md`: sign-in, the BFF session and `me` (with `permissions`).
- `plans/tenant-dashboard-branches.md`: the active branch, `apiFetch(..., { branchScoped: true })`
  and `X-Branch-Id`.
- `plans/tenant-dashboard-branch-profile.md`: vehicle classes, offered classes and the readiness
  banner pattern (reuse it).

This doc adds a **Vehicles** page for the active branch's fleet: register, edit, status,
retire/reactivate, transfer, revenue licence and insurance, the odometer history, the
**maintenance history** with service-due warnings (§9), **loans between branches and
rentals-out** (§10), and **renting vehicles in from outside** (§11).

**Backend:** branch `feat/tenancy-plans-subscriptions-auth` (`src/tenant/vehicles/`), chunks 8c-1 (fleet), 8c-2
(maintenance, `src/tenant/vehicles/maintenance/`), 8c-3a (loans and rentals-out,
`src/tenant/vehicles/{availability,loans,rentals-out}/`) and 8c-3b (rentals-in,
`src/tenant/vehicles/rentals-in/`).

**All calls go through the BFF:** `apiFetch('/api/proxy/<backend path>')`. The list and register
endpoints are **branch-scoped** (send `X-Branch-Id`).

**Error shape:** `{ statusCode, code, message }`; switch on `code`.

**Not in these chunks:** training usage.

---

## 1. Concepts

```text
Vehicle  = one physical vehicle known to the school (never duplicated)
 ├── ownershipType  TENANT_OWNED (the school's fleet) | EXTERNAL (rented in from outside, §11)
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
- **Status:** "in use" is not a status; it is derived from loans and rentals (`usage`, §10) and
  later from training.
  - `ACTIVE`, `MAINTENANCE` and `UNAVAILABLE` are set from the status menu.
  - `RETIRED` has its own retire/reactivate actions.
  - A retired vehicle is **read-only** until reactivated.
- **Plan limit `MAX_VEHICLES`:** counts the school's **non-retired** own vehicles, including those
  in maintenance or unavailable.
  - Registering or reactivating needs a free seat; retiring frees one.
  - A downgrade never removes vehicles.
- **Transfer** permanently moves the vehicle to another branch. The target must be ACTIVE and offer
  its class. Temporary use by another branch is a **loan** (§10); it never moves the home branch.
  Transfer and retire wait until the vehicle has no open loans or rentals.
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
| `OdometerSource` | `INITIAL`, `MANUAL`, `CORRECTION`, `MAINTENANCE`, `TRAINING_SESSION_START`, `TRAINING_SESSION_END`, `INTERNAL_LOAN_HANDOVER`, `INTERNAL_LOAN_RETURN`, `RENTAL_IN_HANDOVER`, `RENTAL_IN_RETURN`, `RENTAL_OUT_HANDOVER`, `RENTAL_OUT_RETURN` (all but `TRAINING_*` occur now) |

Labels for the odometer sources:
- **Current sources:** Initial reading, Manual reading, Correction, Maintenance, Loan
  handover/return, Rental-out handover/return, Rental-in handover/return.
- **Later:** Training start/end.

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
  - Borrowing staff (`viewerAccess: 'BORROWER'`, §10) get `canManage: false`, and `canOperate`
    only while the loan is active. For them it covers **status and odometer readings only**.
  - `canManage` is false when the home branch is closed.

---

## 3. Endpoints

| Method | Path | Branch-scoped | Permission | Body | Response |
|---|---|---|---|---|---|
| GET | `/tenant/vehicles?status=&vehicleClass=&search=&holding=&page=&pageSize=` | **yes** | VIEW | — | `{ items: Vehicle[], total, page, pageSize, classes: ClassFacet[] }` |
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
- **`holding`** (§10, §11):
  - `OWN` = registered to the branch;
  - `BORROWED` = on an active loan to it;
  - `RENTED_IN` = an outside vehicle on an active rental to it;
  - omitted = all three.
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
  service: VehicleService | null;          // §9; null until a record sets a next service
  usage: VehicleBooking | null;            // §10; the loan/rental that has it away from home now
  nextBooking: VehicleBooking | null;      // §10; earliest scheduled loan/rental
  viewerAccess: 'HOME' | 'BORROWER' | 'RENTER';   // §10, §11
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
    | { code: 'VEHICLE_CLASS_NOT_OFFERED' }   // the branch holding it doesn't offer the class
    | { code: 'VEHICLE_ON_LOAN' }             // §10: lent to another branch (list of the home branch)
    | { code: 'VEHICLE_RENTED_OUT' }          // §10: with an outside renter
    | { code: 'VEHICLE_NOT_ON_RENTAL' }       // §11: outside vehicle between rentals
  )[];
  warnings: (                              // never block; none for retired vehicles
    | { code: 'REVENUE_LICENCE_NOT_RECORDED' }
    | { code: 'REVENUE_LICENCE_EXPIRED'; expiredOn: string }
    | { code: 'REVENUE_LICENCE_EXPIRING'; expiresOn: string; daysLeft: number } // ≤ 30 days
    | { code: 'INSURANCE_NOT_RECORDED' }
    | { code: 'INSURANCE_EXPIRED'; expiredOn: string }
    | { code: 'INSURANCE_EXPIRING'; expiresOn: string; daysLeft: number }
    | ServiceWarning                        // §9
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
- After a maintenance change, also invalidate `['vehicle-maintenance', id]`. Recording maintenance
  with a km can update the odometer and the service warnings.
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
├── MaintenanceCard.tsx        history table + record/edit dialogs (§9)
├── ServiceStatusChip.tsx      next service / due soon / overdue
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
- **Converting a rented vehicle into a school vehicle** (buying a vehicle the school used to rent).
- **Training usage:** vehicle in-use state and distance per branch.
- **Platform admin:** vehicle usage against `MAX_VEHICLES`.
- **Maintenance extras:** service reminders by SMS/email, scheduled (future) downtime, parts, fuel,
  and maintenance cost accounting.
- **Suspension:** blocking writes of suspended schools (a separate cross-cutting chunk).

---

## 9. Maintenance (chunk 8c-2)

### Concepts
```text
VehicleMaintenanceRecord  = completed work on one of the school's own vehicles
 ├── maintenanceType   ROUTINE_SERVICE | REPAIR | INSPECTION | OTHER
 ├── performedAt       when it was done (date-time, not in the future)
 ├── odometerKm?       km at the time (fixed after creation)
 ├── description · serviceProvider? · cost? (LKR) · notes?
 └── nextServiceDate? · nextServiceOdometerKm?   → the vehicle's service plan
```

- **Who:** every role (`VEHICLES_OPERATE`) records and edits maintenance, on vehicles of branches
  they work in. Anyone with `VEHICLES_VIEW` reads it. Retired vehicles and vehicles of closed
  branches are read-only.
- **Records are history:**
  - never deleted;
  - `performedAt` and `odometerKm` can't change after creation;
  - other fields can be edited. Fix a wrong km with an odometer **correction**.
- **Odometer link:**
  - **Most recent event:** if the record is the vehicle's most recent event (`performedAt` not
    before the latest odometer reading), its km becomes a **Maintenance** odometer reading and the
    current odometer. The response's `odometerRecorded` is then `true`.
  - **Lower km:** a km below the current odometer at that point is rejected (`ODOMETER_DECREASE`).
  - **Backdated record:** an older `performedAt` keeps the km on the record only;
    `odometerRecorded` is `false` and the odometer is unchanged.
- **Status:** recording maintenance never changes the vehicle status. Setting **Maintenance** status
  is still a separate action; suggest it in the UI but don't do it automatically.
- **Service plan:** the vehicle's next service comes from the **latest record that sets a next
  service date and/or km**. A later repair without those fields keeps the existing plan.
- **Service warnings only warn; nothing is blocked. Retired vehicles get none:**
  - **Due soon:** within **14 days** of the due date or **500 km** of the due km.
  - **Overdue:** the due date has passed, or the current km has reached the due km.

### Endpoints
| Method | Path | Permission | Body | Response |
|---|---|---|---|---|
| GET | `/tenant/vehicles/:id/maintenance?type=&page=&pageSize=` | VIEW | — | `{ items: MaintenanceRecord[], total, page, pageSize }` (newest first) |
| POST | `/tenant/vehicles/:id/maintenance` | OPERATE | `CreateMaintenanceBody` | `201 { record: MaintenanceRecord, vehicle: Vehicle, odometerRecorded: boolean }` |
| PATCH | `/tenant/vehicles/:id/maintenance/:recordId` | OPERATE | `UpdateMaintenanceBody` | `200 { record: MaintenanceRecord, vehicle: Vehicle }` |

- **The returned `vehicle`** carries the updated `currentOdometerKm`, `service` and `readiness`.
  Use it to refresh the vehicle without another request.
- **No-op edits:** a PATCH that changes nothing returns `200` without an audit entry.

### Types
```ts
type MaintenanceType = 'ROUTINE_SERVICE' | 'REPAIR' | 'INSPECTION' | 'OTHER';

type MaintenanceRecord = {
  id: string;
  vehicleId: string;
  maintenanceType: MaintenanceType;
  performedAt: string;                    // ISO date-time
  odometerKm: number | null;
  description: string;
  serviceProvider: string | null;
  cost: string | null;                    // LKR, 2 decimals, e.g. "15000.00"
  nextServiceDate: string | null;         // YYYY-MM-DD
  nextServiceOdometerKm: number | null;
  notes: string | null;
  recordedBy: { id: string; fullName: string } | null;
  createdAt: string;
  updatedAt: string;
};

type CreateMaintenanceBody = {
  maintenanceType: MaintenanceType;
  description: string;                    // 1–1000
  performedAt?: string;                   // ISO date-time, default now, not in the future
  odometerKm?: number;                    // 0 … 9,999,999
  serviceProvider?: string;               // ≤ 100
  cost?: string;                          // LKR decimal string, ≤ 2 decimals ("15000", "15000.50")
  nextServiceDate?: string;               // YYYY-MM-DD, after the maintenance date
  nextServiceOdometerKm?: number;         // above odometerKm when both are set
  notes?: string;                         // ≤ 1000
};

// performedAt and odometerKm are not accepted (400 if sent). null clears optional fields.
type UpdateMaintenanceBody = Partial<{
  maintenanceType: MaintenanceType;
  description: string;
  serviceProvider: string | null;
  cost: string | null;
  nextServiceDate: string | null;
  nextServiceOdometerKm: number | null;
  notes: string | null;
}>;

type VehicleService = {
  lastServiceAt: string;                  // the record that set the plan
  lastServiceType: MaintenanceType;
  nextServiceDate: string | null;         // YYYY-MM-DD
  nextServiceOdometerKm: number | null;
  daysUntilService: number | null;        // negative when overdue
  kmUntilService: number | null;          // negative when overdue; null without a current odometer
};

type ServiceWarning =
  | { code: 'SERVICE_DUE_SOON'; dueOn: string | null; dueAtKm: number | null;
      daysLeft: number | null; kmLeft: number | null }      // the matching side is set
  | { code: 'SERVICE_OVERDUE'; dueOn: string | null; dueAtKm: number | null;
      daysOverdue: number | null; kmOverdue: number | null };
```

### Errors
| Code | When | UI |
|---|---|---|
| `400 MAINTENANCE_IN_FUTURE` | `performedAt` in the future | field error on the date |
| `400 INVALID_NEXT_SERVICE` | next date not after the maintenance date, or next km not above its km | field error on the next-service field |
| `400 INVALID_DATE` / `INVALID_AMOUNT` | impossible date / bad cost | field error |
| `404 VEHICLE_NOT_FOUND` | vehicle you can't reach | "Vehicle not found" |
| `404 MAINTENANCE_RECORD_NOT_FOUND` | stale record id | refetch the history |
| `409 VEHICLE_RETIRED` / `BRANCH_CLOSED` | adding or editing on a retired vehicle or closed branch | read-only state |
| `409 ODOMETER_DECREASE` | a current-time km below the odometer | inline: "Current is N km. Use Correct reading if the odometer was wrong." |

### Screens
- **Vehicles list:**
  - add a **Next service** column: the date and/or km left from `service`, e.g. "in 300 km",
    "12 days";
  - show a **Due soon** (yellow) or **Overdue** (red) chip from the `SERVICE_*` warnings;
  - empty when `service` is null.
- **Vehicle page — Service summary** (in the readiness area):
  - last service (type, date) and next service (date / km, with days / km left);
  - the due-soon/overdue chip;
  - "No service plan yet" with **Record service** when `service` is null.
- **Vehicle page — Maintenance card:**
  - a paginated history table: date, type, description, km, provider, cost (LKR), next service,
    recorded by;
  - a type filter;
  - **Record maintenance** (`canOperate`) opens a dialog with type, description, date/time (default
    now), km (prefill hint: the current odometer), provider, cost, next service date, next service
    km and notes;
  - a row **Edit** (`canOperate`) opens the same dialog, with the date and km read-only and a note:
    "Fix a wrong km with Correct reading on the Odometer card".
- **After recording:**
  - when `odometerRecorded` is false and a km was given, show "Kept on this record only — it was
    dated before the latest odometer reading";
  - when the vehicle's status isn't `MAINTENANCE`, optionally offer "Mark as in maintenance?" (a
    separate status call).

### Acceptance checks
1. Front desk, instructor and accountant users can record and edit maintenance on their branch's
   vehicles.
2. Recording a service at 54,700 km updates the odometer to 54,700, and the odometer history shows
   a **Maintenance** reading.
3. A next service 300 km ahead shows **Due soon** ("300 km left"). A later reading past the due km
   shows **Overdue**. Nothing is disabled.
4. A repair without next-service fields keeps the previous service plan and warnings.
5. A current-time km below the odometer shows the decrease message. A backdated record with an older
   km is saved and shows the "kept on this record only" note.
6. A next-service km below the record's km, or a next date not after the maintenance date, shows a
   field error.
7. Editing a record can't change its date or km. Cost and provider edits save and show the new
   values.
8. Retired vehicles show maintenance history read-only.
9. Costs display as LKR with 2 decimals.

---

## 10. Loans between branches and rentals-out (chunk 8c-3a)

### Concepts
```text
Booking = a period during which a vehicle is away from its home branch
 ├── Loan        (INTERNAL_LOAN)  one of the school's vehicles used by another branch
 └── Rental-out  (RENTAL_OUT)     one of the school's vehicles rented to an outside party

SCHEDULED ──handover──▶ ACTIVE ──return──▶ COMPLETED
    └──cancel──▶ CANCELLED          (an ACTIVE booking is returned, never cancelled)
```
- **One vehicle, one timeline.** Loans and rentals-out share it. Open bookings (SCHEDULED/ACTIVE)
  never overlap (`VEHICLE_BOOKING_CONFLICT`). Periods are half-open, so back-to-back bookings are
  fine.
  - An **overdue** ACTIVE booking keeps blocking until it is returned.
- **The home branch never changes** and the vehicle is never copied.
  - **Active loan:** the **borrowing branch** holds the vehicle; the home branch can't use it.
  - **Active rental-out:** **no branch** can use it.
  - **Scheduled booking:** the vehicle stays at home until handover.
- **Planned vs actual:** `startsAt`/`endsAt` are planned (date-times, so hourly rentals work).
  - **Handover/return:** `handedOverAt`/`returnedAt` record what happened.
  - **Early handover:** allowed (before `startsAt`), but not after the planned end
    (`BOOKING_PERIOD_ENDED`: move the end first).
- **Odometer:** handover and return each need an odometer reading.
  - The readings become **Loan handover/return** or **Rental-out handover/return** entries in the
    odometer history.
  - The same rules as manual readings apply: never below the current km, never dated before the
    latest reading.
  - `distanceKm` = return − handover.
- **Flags (never block):**
  - `overdue`: ACTIVE past `endsAt`;
  - `handoverLate`: SCHEDULED past `startsAt`.
- **History:** bookings are never deleted. Completed/cancelled ones are read-only
  (`BOOKING_CLOSED`).
- **Effects elsewhere:**
  - **Retire and transfer:** blocked while the vehicle has open bookings
    (`VEHICLE_HAS_OPEN_BOOKINGS`).
  - **Closing a branch:** blocked while it is **borrowing** vehicles
    (`BRANCH_HAS_VEHICLE_BOOKINGS`).
  - **Status changes:** stay allowed, but handover needs status `ACTIVE` (`VEHICLE_NOT_USABLE`).

### Loans
- **Booking** is done by the **lending side**: someone with `VEHICLES_MANAGE` (owner, admin,
  branch manager) who works in the vehicle's home branch.
  - **Borrower:** any **ACTIVE** branch of the school, even one the user doesn't work in.
  - **No approval step.**
  - **Class:** the borrower must offer the vehicle's class (`BRANCH_PROFILE_INCOMPLETE` /
    `VEHICLE_CLASS_NOT_OFFERED`); this is checked again at handover.
- **Edit and cancel:** lending side only (`VEHICLE_HOME_BRANCH_ONLY` for borrowers).
  - **Edit:** the period and notes. After handover, only the end and notes can change.
- **Handover and return:** anyone with `VEHICLES_OPERATE` (every role) in **either** branch.
- **The borrowing branch's staff:**
  - **While the loan is open:** see the vehicle (`viewerAccess: 'BORROWER'`) and the loan.
  - **While it is active:**
    - the vehicle appears in their branch's vehicle list;
    - they can **set its status** and **record odometer readings**;
    - everything else (details, compliance, maintenance, corrections, retire/transfer) stays with
      the home branch: `403 VEHICLE_HOME_BRANCH_ONLY`.
  - **After return:** they lose sight of the vehicle, but keep seeing the loan record.
- No pricing on loans.
- **Booking odometer readings can't be corrected yet.** The handover km is the floor for the return
  km, so a mistyped (too high) handover km forces the return to at least that value and the
  distance stays wrong.
  - **Workaround:** record the real return km in the notes and fix the vehicle's odometer with a
    correction afterwards. For rentals, override the final amount.
  - An audited booking-reading correction may come later.

### Rentals-out
- **Booking, edit and cancel** need `VEHICLES_MANAGE`, from the vehicle's home branch.
  **Handover and return** need `VEHICLES_OPERATE`, also from the home branch. Other branches don't
  see rentals-out (`404`).
  - **Borrowing staff:** a branch borrowing the vehicle sees rental-out entries in the vehicle's
    `/bookings` timeline (the vehicle is unavailable then), but `renterName` is `null` for them.
- **Renter:** `renterName` (required), `renterPhone?`, `renterReference?` (NIC or company
  registration). Free text; there are no renter records yet.
- **Rate:** `rateType` + `rateAmount` (LKR).
  - **Rate types:** `FREE` (amount 0 / omitted), `FLAT`, `PER_HOUR`, `PER_DAY`, `PER_KM`.
  - **`estimatedAmount`:** from the planned period.
    - FLAT = amount;
    - PER_HOUR = started hours × amount;
    - PER_DAY = started 24-hour days × amount (minimum 1);
    - FREE = 0;
    - PER_KM = `null`.
  - It is recalculated when the period or rate changes.
  - **On return,** `finalAmount` is computed the same way from the **actual** handover→return
    period and distance.
    - **Override:** send `finalAmount` to override it. The override is audited with both values.
      - If the calculated amount is too large to store (e.g. a mistyped return km on a per-km
        rate), the return is rejected with `RENTAL_AMOUNT_TOO_LARGE` unless a `finalAmount` is sent.
      - With an override, `computedFinalAmount` is `null` in that case.
    - **`computedFinalAmount`:** what the rate gave, so the UI can show "overridden".
  - No payments or invoices.

### Endpoints
| Method | Path | Branch-scoped | Permission | Body | Response |
|---|---|---|---|---|---|
| GET | `/tenant/vehicles/:id/bookings?status=&page=&pageSize=` | no | VIEW | — | `{ items: VehicleBooking[], total, page, pageSize }` (newest start first) |
| GET | `/tenant/vehicles/:id/loan-targets` | no | MANAGE | — | `{ items: LoanTarget[] }` |
| POST | `/tenant/vehicles/:id/loans` | no | MANAGE | `BookLoanBody` | `201 VehicleLoan` |
| GET | `/tenant/vehicle-loans?direction=IN\|OUT&status=&page=&pageSize=` | **yes** | VIEW | — | `{ items: VehicleLoan[], total, page, pageSize }` |
| GET | `/tenant/vehicle-loans/:loanId` | no | VIEW | — | `VehicleLoan` |
| PATCH | `/tenant/vehicle-loans/:loanId` | no | MANAGE | `{ startsAt?, endsAt?, notes? }` | `200 VehicleLoan` |
| POST | `/tenant/vehicle-loans/:loanId/handover` | no | OPERATE | `BookingEventBody` | `200 VehicleLoan` |
| POST | `/tenant/vehicle-loans/:loanId/return` | no | OPERATE | `BookingEventBody` | `200 VehicleLoan` |
| POST | `/tenant/vehicle-loans/:loanId/cancel` | no | MANAGE | `{ reason? }` | `200 VehicleLoan` |
| POST | `/tenant/vehicles/:id/rentals-out` | no | MANAGE | `BookRentalOutBody` | `201 VehicleRentalOut` |
| GET | `/tenant/vehicle-rentals-out?status=&page=&pageSize=` | **yes** | VIEW | — | `{ items: VehicleRentalOut[], total, page, pageSize }` |
| GET | `/tenant/vehicle-rentals-out/:rentalId` | no | VIEW | — | `VehicleRentalOut` |
| PATCH | `/tenant/vehicle-rentals-out/:rentalId` | no | MANAGE | `Partial<BookRentalOutBody>` | `200 VehicleRentalOut` |
| POST | `/tenant/vehicle-rentals-out/:rentalId/handover` | no | OPERATE | `BookingEventBody` | `200 VehicleRentalOut` |
| POST | `/tenant/vehicle-rentals-out/:rentalId/return` | no | OPERATE | `BookingEventBody & { finalAmount? }` | `200 VehicleRentalOut` |
| POST | `/tenant/vehicle-rentals-out/:rentalId/cancel` | no | MANAGE | `{ reason? }` | `200 VehicleRentalOut` |

- **Loan targets:** every other **ACTIVE** branch of the school, **including branches the user
  doesn't work in** (lenders may lend anywhere in the school).
  - **Order:** eligible branches (`canBorrow: true`) first, then the rest with the reason, each
    group in branch-list order.
  - **Access:** the same as booking a loan: the lending side with `VEHICLES_MANAGE`.
    - Borrowers get `403 VEHICLE_HOME_BRANCH_ONLY`.
    - Outside vehicles get `409 VEHICLE_NOT_TENANT_OWNED`.
    - Retired vehicles get `409 VEHICLE_RETIRED`.
  - **Not covered:** period availability. The booking still checks clashes.
- **Loan list `direction`:** `OUT` = loans the active branch lends, `IN` = loans it borrows,
  omitted = both. Lists are newest start first, `pageSize` ≤ 100.
- **Rentals-out list:** rentals booked by the active branch (its own vehicles).

### Types
```ts
type BookingStatus = 'SCHEDULED' | 'ACTIVE' | 'COMPLETED' | 'CANCELLED';
type RateType = 'FREE' | 'FLAT' | 'PER_HOUR' | 'PER_DAY' | 'PER_KM';
type Person = { id: string; fullName: string };
type BranchRef = { id: string; name: string; status: 'ACTIVE' | 'CLOSED' };

// Timeline entry (vehicle bookings, Vehicle.usage / nextBooking).
type VehicleBooking = {
  id: string;
  type: 'INTERNAL_LOAN' | 'RENTAL_OUT' | 'RENTAL_IN';
  status: BookingStatus;
  startsAt: string; endsAt: string;                      // ISO date-times (planned)
  handedOverAt: string | null; returnedAt: string | null; cancelledAt: string | null;
  branch: { id: string; name: string } | null;           // the borrowing/renting branch
  renterName: string | null;                             // rentals-out; null unless you work in the home branch
  overdue: boolean; handoverLate: boolean;
};

type BookingRecord = {
  id: string;
  vehicle: { id: string; registrationNumber: string; make: string; model: string;
             vehicleClass: { code: string; name: string } };
  status: BookingStatus;
  startsAt: string; endsAt: string;
  handedOverAt: string | null; handoverOdometerKm: number | null;
  returnedAt: string | null; returnOdometerKm: number | null;
  distanceKm: number | null;                             // once returned
  cancelledAt: string | null; cancelReason: string | null;
  notes: string | null;
  overdue: boolean; handoverLate: boolean;
  createdBy: Person; handedOverBy: Person | null; returnedBy: Person | null; cancelledBy: Person | null;
  canManage: boolean;                                    // edit / cancel
  canOperate: boolean;                                   // handover / return
  createdAt: string; updatedAt: string;
};

type VehicleLoan = BookingRecord & {
  type: 'INTERNAL_LOAN';
  lenderBranch: BranchRef;                               // the home branch when booked
  borrowerBranch: BranchRef;
};

type VehicleRentalOut = BookingRecord & {
  type: 'RENTAL_OUT';
  homeBranch: BranchRef;
  renter: { name: string; phone: string | null; reference: string | null };
  rateType: RateType;
  rateAmount: string;                                    // LKR "12000.00"
  estimatedAmount: string | null;                        // null for PER_KM
  finalAmount: string | null;                            // set on return
  computedFinalAmount: string | null;                    // what the rate gave (once returned)
};

type LoanTarget = {
  id: string;
  name: string;
  canBorrow: boolean;
  blocker: null | 'BRANCH_PROFILE_INCOMPLETE' | 'VEHICLE_CLASS_NOT_OFFERED';
};

type BookLoanBody = {
  branchId: string;                                      // borrowing branch
  startsAt: string; endsAt: string;                      // ISO; end > start, end in the future
  notes?: string;                                        // ≤ 1000
};

type BookRentalOutBody = {
  renterName: string;                                    // 1–120
  renterPhone?: string;                                  // ≤ 20
  renterReference?: string;                              // ≤ 50 (NIC / company reg.)
  startsAt: string; endsAt: string;
  rateType: RateType;
  rateAmount?: string;                                   // LKR, required unless FREE
  notes?: string;                                        // ≤ 1000
};

type BookingEventBody = {
  odometerKm: number;                                    // 0 … 9,999,999
  at?: string;                                           // ISO; defaults to now; not in the future
  notes?: string | null;                                 // replaces the booking's notes when sent
};
```

### Errors
| Code | When | UI |
|---|---|---|
| `400 INVALID_BOOKING_PERIOD` | end not after start | field error on the end |
| `400 BOOKING_IN_PAST` | end already passed | field error on the end |
| `400 BOOKING_TIME_IN_FUTURE` | handover/return `at` in the future | field error |
| `400 LOAN_TO_HOME_BRANCH` | lending to the vehicle's own branch | hide the home branch in the picker |
| `400 RATE_AMOUNT_REQUIRED` / `INVALID_RATE` / `INVALID_AMOUNT` | missing amount for a paid rate / an amount on FREE / bad LKR string | field error |
| `400 RETURN_BEFORE_HANDOVER` | return dated before the handover | field error |
| `403 VEHICLE_HOME_BRANCH_ONLY` | a borrower editing the loan, the vehicle, or recording before handover | hide the action for `viewerAccess: 'BORROWER'` |
| `404 VEHICLE_NOT_FOUND` / `LOAN_NOT_FOUND` / `RENTAL_OUT_NOT_FOUND` | not reachable | "Not found" |
| `404 BRANCH_NOT_FOUND` | unknown borrower branch | refresh the branch list |
| `409 BRANCH_CLOSED` | borrower branch closed | "That branch is closed" |
| `409 BRANCH_PROFILE_INCOMPLETE` / `VEHICLE_CLASS_NOT_OFFERED` | borrower can't serve the class | "Kandy doesn't offer class B" |
| `409 VEHICLE_BOOKING_CONFLICT` | overlaps another loan/rental (message gives the clashing period) | show the message; link to the vehicle's bookings |
| `409 VEHICLE_IN_USE` | handover while another booking is still out | "Return the other booking first" |
| `409 VEHICLE_NOT_USABLE` | handover of a vehicle not in status Active | "Set the vehicle to Active first" |
| `409 BOOKING_PERIOD_ENDED` | handover after the planned end | "Move the end date first" |
| `409 BOOKING_ALREADY_HANDED_OVER` | cancel / change the start after handover, or handover twice | refetch; offer Return |
| `409 BOOKING_NOT_HANDED_OVER` | return before handover | offer Cancel / Handover |
| `409 BOOKING_CLOSED` | any change to a completed/cancelled booking | read-only |
| `409 ODOMETER_DECREASE` / `ODOMETER_OUT_OF_ORDER` | handover/return km below the current (or handover) km, or dated before the latest reading | inline, as for readings |
| `409 CONCURRENT_UPDATE` | another change to the same vehicle/branches was saved at the same moment | "Someone else just changed this — please try again" (safe to retry) |
| `400 RENTAL_AMOUNT_TOO_LARGE` | the rate gives an amount too large to store (usually a mistyped km) | check the km, or enter the final amount |
| `409 VEHICLE_HAS_OPEN_BOOKINGS` | retire/transfer with open bookings | "Complete or cancel its loans and rentals first" |
| `409 BRANCH_HAS_VEHICLE_BOOKINGS` | closing a branch that is borrowing vehicles | "Return or cancel the loans to this branch first" |

### Screens
- **Vehicles list:**
  - a **Holding** filter: All / Own / Borrowed / Rented in (`holding`, §11);
  - badges from `usage`:
    - "On loan to Kandy until 15 Nov" (home view);
    - "On loan from Main until 15 Nov" (`viewerAccess: 'BORROWER'`);
    - "Rented out to Lanka Films until …";
  - a red **Overdue** chip when `usage.overdue`;
  - a small "Booked from 20 Nov" hint from `nextBooking`;
  - readiness blockers `VEHICLE_ON_LOAN` / `VEHICLE_RENTED_OUT` show as "Not available here".
- **Vehicle page — Bookings card:**
  - the timeline from `/bookings` (type, period, branch or renter, status chips, overdue/late
    flags);
  - actions:
    - **Lend to branch** (`canManage`): the branch picker comes from
      **`/tenant/vehicles/:id/loan-targets`**, not from `/tenant/branches` (that list holds only
      the user's own branches).
      - Eligible branches are selectable.
      - The others show disabled with their reason: "No branch licence yet" / "Doesn't offer
        class B".
      - The dialog also takes start, end and notes;
    - **Rent out** (`canManage`): renter, period, rate type/amount with a live estimate and notes.
- **Booking detail drawer (loan or rental):**
  - **Shows:** people (booked/handed over/returned/cancelled by), km and distance, and amounts.
  - **Actions:**
    - **Hand over** (`canOperate`, SCHEDULED): odometer km, prefilled hint = current km; time
      (default now); notes;
    - **Return** (`canOperate`, ACTIVE): odometer km, time and notes. Rentals also show the
      computed amount and an optional **override**;
    - **Edit** / **Cancel** (`canManage`).
- **Branch "Vehicle loans" page** (Vehicles group, `VEHICLES_VIEW`): tabs **Lent out** / **Borrowed**
  (`direction`), status filter, overdue chips.
- **Branch "Rentals-out" page** (Vehicles group): list with status filter, renter, period, estimate
  and final amount.
- For `viewerAccess: 'BORROWER'` on the vehicle page:
  - show a banner "On loan from Main — details are managed by Main";
  - only offer **Set status** and **Record reading** (when `canOperate`).

### Acceptance checks
1. A branch manager at Main lends a car to Kandy for two days. Front desk users can't book. An
   overlapping loan or rental shows the conflict message.
2. Kandy staff see the vehicle (banner, read-only) and the loan before handover. After a handover at
   50,500 km, the car appears in Kandy's list under **Borrowed** and Main's list shows "On loan to
   Kandy".
3. Kandy staff can record a reading and set the status during the loan. Editing details shows
   `VEHICLE_HOME_BRANCH_ONLY`.
4. Returning at 50,581 km completes the loan with "81 km". The odometer history shows the handover
   and return readings. Kandy no longer sees the vehicle but still sees the loan.
5. Retiring or transferring a vehicle with an open loan or rental, and closing a branch that is
   borrowing, show their messages.
6. A per-day rental for 3 days shows an estimate of 3 × the rate. A per-km rental shows no estimate
   until the return, then distance × rate. An override shows both values.
7. Cancelling a scheduled booking frees its period. Completed and cancelled bookings are read-only.

---

## 11. Rentals-in: vehicles rented from outside (chunk 8c-3b)

### Concepts
```text
Outside vehicle (ownershipType EXTERNAL) = a third party's vehicle the school rents, e.g. a bus
 ├── no home branch; never counts toward MAX_VEHICLES
 ├── one record per physical vehicle: found again by registration number on the next rental
 └── Rental-in (RENTAL_IN): a branch rents it for a period (same lifecycle as §10)
```
- **Rental-in vs rental-out:** a **rental-in** brings an outside vehicle into a branch; a
  **rental-out** (§10) sends one of the school's own vehicles out.
- **Lifecycle, timeline and flags:** the same as §10.
  - One outside vehicle is never in two overlapping rentals, even for different branches.
  - It shows in the vehicle's `/bookings` timeline with type `RENTAL_IN` and `branch` = the renting
    branch.
- **Everything happens at the renting branch:**
  - booking (with `X-Branch-Id`), edit and cancel need `VEHICLES_MANAGE`;
  - handover and return need `VEHICLES_OPERATE`;
  - other branches don't see the rental (`404 RENTAL_IN_NOT_FOUND`).
- **Class:** the renting branch must offer the vehicle's class. This is checked again at handover.
- **Odometer:** **required** at handover and return, with the usual rules.
  - **Shared history:** the vehicle keeps one history across all its rentals, and `distanceKm` is
    always known after return.
  - **Lower reading:** if the provider's vehicle shows fewer km than last time (e.g. a replaced
    meter), the handover is refused with `ODOMETER_DECREASE`. Record a **correction** on the vehicle
    first.
- **Pricing:** the same as rentals-out (rate types, estimate, final amount, override and
  `computedFinalAmount`).
  - The other party is the **provider**: `provider` (required) and `providerContact`.
  - No payments.

### Reusing outside vehicles
- **The booking form** sends the vehicle's registration number, class, make, model, and optionally
  year, transmission and dual controls.
- **What the backend does with the registration number:**
  - **an outside vehicle with that number:** it is **reused**. Make, model, year, transmission and
    dual controls are refreshed from the fields **sent** (omitted optional fields keep their stored
    value; the refresh is audited as `VEHICLE_UPDATED`); the class must match
    (`EXTERNAL_VEHICLE_CLASS_MISMATCH`: fix the class on the vehicle first);
  - **one of the school's own vehicles:** `REGISTRATION_IS_FLEET_VEHICLE`;
  - **otherwise:** a new outside vehicle is created. If two bookings create the same new vehicle at
    the same moment, one gets `409 CONCURRENT_UPDATE`; retrying reuses the vehicle.
- **Autocomplete:** `GET /tenant/vehicles/external?search=` (any branch of the school) returns up to
  20 matches. Picking one prefills the form.
- **Registering a school vehicle** with the number of an outside vehicle gives
  `REGISTRATION_IS_RENTED_VEHICLE`.

### The outside vehicle's page
- **Who sees it:** staff of a branch with an open rental of it, or that rented it before (handed
  over at least once) (`viewerAccess: 'RENTER'`). A rental cancelled before handover doesn't keep
  the vehicle visible; the rental record itself stays in the branch's list.
- **During an open rental** (scheduled or active), the renting branch's staff with
  `VEHICLES_OPERATE` (`canOperate`) may:
  - edit details and compliance;
  - set status;
  - record readings and corrections.
  - Outside an open rental, changes give `403 RENTAL_IN_NOT_OPEN`.
- **Never for outside vehicles** (`409 VEHICLE_NOT_TENANT_OWNED`): maintenance, loans, rentals-out,
  retire/reactivate and transfer. `canManage` is always false. Hide the Maintenance card and the
  fleet actions.
- **Readiness:**
  - between rentals: blocker `VEHICLE_NOT_ON_RENTAL`;
  - during an active rental: usable by the renting branch;
  - missing revenue licence/insurance don't warn (the provider's job); expired/expiring dates that
    were entered still do.

### Endpoints
| Method | Path | Branch-scoped | Permission | Body | Response |
|---|---|---|---|---|---|
| GET | `/tenant/vehicles/external?search=` | no | VIEW | — | `{ items: ExternalVehicleSummary[] }` (≤ 20, by registration) |
| POST | `/tenant/vehicle-rentals-in` | **yes** (the renting branch) | MANAGE | `BookRentalInBody` | `201 VehicleRentalIn` |
| GET | `/tenant/vehicle-rentals-in?status=&page=&pageSize=` | **yes** | VIEW | — | `{ items: VehicleRentalIn[], total, page, pageSize }` (newest start first) |
| GET | `/tenant/vehicle-rentals-in/:rentalId` | no | VIEW | — | `VehicleRentalIn` |
| PATCH | `/tenant/vehicle-rentals-in/:rentalId` | no | MANAGE | `Partial<Omit<BookRentalInBody, 'vehicle'>>` | `200 VehicleRentalIn` |
| POST | `/tenant/vehicle-rentals-in/:rentalId/handover` | no | OPERATE | `BookingEventBody` | `200 VehicleRentalIn` |
| POST | `/tenant/vehicle-rentals-in/:rentalId/return` | no | OPERATE | `BookingEventBody & { finalAmount? }` | `200 VehicleRentalIn` |
| POST | `/tenant/vehicle-rentals-in/:rentalId/cancel` | no | MANAGE | `{ reason? }` | `200 VehicleRentalIn` |

### Types
```ts
type ExternalVehicleSummary = {
  id: string;
  registrationNumber: string;
  vehicleClass: { code: string; name: string };
  make: string; model: string; year: number | null;
  transmission: 'MANUAL' | 'AUTOMATIC' | null;
  hasDualControls: boolean;
  currentOdometerKm: number | null;      // hint for the handover km
};

type VehicleRentalIn = BookingRecord & {           // BookingRecord: §10
  type: 'RENTAL_IN';
  branch: BranchRef;                               // the renting branch
  provider: { name: string; contact: string | null };
  rateType: RateType;
  rateAmount: string;                              // LKR "8000.00"
  estimatedAmount: string | null;                  // null for PER_KM
  finalAmount: string | null;                      // set on return
  computedFinalAmount: string | null;              // what the rate gave (once returned)
};

type BookRentalInBody = {
  vehicle: {
    registrationNumber: string;                    // without the province, e.g. NB-1234
    vehicleClass: string;                          // offered by the renting branch
    make: string; model: string;                   // 1–60
    year?: number; transmission?: 'MANUAL' | 'AUTOMATIC'; hasDualControls?: boolean;
  };
  provider: string;                                // 1–120
  providerContact?: string;                        // ≤ 100
  startsAt: string; endsAt: string;                // ISO; end > start, end in the future
  rateType: RateType;
  rateAmount?: string;                             // LKR, required unless FREE
  notes?: string;                                  // ≤ 1000
};
```

### Errors (in addition to §10)
| Code | When | UI |
|---|---|---|
| `400 INVALID_REGISTRATION_NUMBER` | not a recognised plate | field error |
| `404 RENTAL_IN_NOT_FOUND` | not this branch's rental, or another school's | "Not found" |
| `409 REGISTRATION_IS_FLEET_VEHICLE` | renting in one of the school's own vehicles | field error: "This is one of your own vehicles" |
| `409 EXTERNAL_VEHICLE_CLASS_MISMATCH` | the known outside vehicle has another class | "Recorded as class X — correct it on the vehicle first" (link) |
| `409 REGISTRATION_IS_RENTED_VEHICLE` | registering a school vehicle with an outside vehicle's number | field error |
| `409 VEHICLE_NOT_TENANT_OWNED` | maintenance, loan, rental-out, retire or transfer on an outside vehicle | hide those actions |
| `403 RENTAL_IN_NOT_OPEN` | changing an outside vehicle with no open rental at your branch | read-only |

### Screens
- **Branch "Rentals-in" page** (Vehicles group, `VEHICLES_VIEW`):
  - list with status filter: vehicle, provider, period, estimate/final amount, overdue/late chips;
  - **Rent a vehicle** (`VEHICLES_MANAGE`) opens a dialog: the registration number with
    autocomplete from `/vehicles/external` (picking one prefills class, make and model); class
    limited to the branch's offered classes; make, model, year, transmission, dual controls;
    provider and contact; period; rate type and amount with a live estimate; notes.
- **Booking drawer:** the same as §10. The handover km hint comes from the vehicle's
  `currentOdometerKm`. The return shows the computed amount and an optional override.
- **Vehicles list:**
  - **Rented in** holding filter;
  - an "Rented from XYZ Transport until …" badge from `usage`.
- **Outside vehicle page:**
  - banner "Rented vehicle — no home branch";
  - Bookings card (rentals-in only);
  - Odometer card;
  - details editable when `canOperate`;
  - no Maintenance card and no fleet actions.

### Acceptance checks
1. A Kandy branch manager rents bus NB-1234 from XYZ Transport. Front desk users can't book. A full
   plan (`MAX_VEHICLES` reached) doesn't stop it.
2. Before handover the bus shows "Not on rental". The handover needs a km. After the handover the
   bus appears under **Rented in** and is usable.
3. During the rental Kandy staff can edit the bus's insurance. Maintenance, lending, renting out and
   retiring show `VEHICLE_NOT_TENANT_OWNED`.
4. Returning after 580 km completes the rental with the per-day amount. Afterwards the bus page is
   read-only for Kandy (`RENTAL_IN_NOT_OPEN`) but its history stays.
5. A second rental of NB-1234, from Kandy or Main, reuses the same vehicle, can't overlap the first
   and refreshes the model. A different class shows the mismatch message.
6. Renting in `CAA-3250` (a school vehicle) and registering `NB-1234` as a school vehicle both show
   their messages.
7. Other branches don't see Kandy's rentals. Other schools see nothing.

## Chunk 14 update: practical training

- Loans, rentals, transfer and retire are refused when they clash with a planned training session
  (`VEHICLE_RESERVED_FOR_TRAINING`); handovers, returns and status changes are refused while a
  session is running with the vehicle (`VEHICLE_IN_TRAINING`).
- The odometer history has the sources `TRAINING_SESSION_START` and `TRAINING_SESSION_END`.

## 12. DMT training vehicle certificate

### Concepts
- **What:** the DMT training-vehicle (fitness) certificate of a school vehicle (TENANT_OWNED),
  recorded from the paper certificate. Product label: **"DMT Training Vehicle Certificate"**.
- **Records, not rules:** the status is informational only. A missing or expired certificate
  never blocks or warns in training, practical tests, loans, rentals or vehicle registration, and
  it is **not** part of `readiness`. The school stays responsible for lawful use.
- **No soft copies:** no upload, file id, preview or attachment anywhere in these forms.
- **History:** a renewal is a **new record**; older records stay. Mistakes are fixed with a
  **correction** (reason, audited) or **void** (entered in error; kept, flagged, ignored for the
  status). Nothing is deleted.
- **Status today** (derived on every read, Asia/Colombo date; no stored status):
  - `NOT_RECORDED`: nothing recorded (or everything voided). Show "Not recorded", **not** Expired.
  - `VALID`: a record covers today and expires in more than 30 days.
  - `EXPIRING_SOON`: a record covers today and expires within 30 days (0 on the expiry day; the
    expiry day is still valid).
  - `EXPIRED`: no record covers today, but earlier ones exist.
- **Early renewal:** recorded while the old one is still valid. Both cover today and the **newer
  issue date** is shown as current.
- **Who:**
  - read: `VEHICLES_VIEW` (anyone who can see the vehicle, including a borrowing branch);
  - record / renew / correct: `VEHICLES_OPERATE`, home-branch staff only;
  - void: `VEHICLES_MANAGE`, home-branch staff only.
  - Retired vehicles and closed home branches are read-only. Outside (rented-in) vehicles have no
    certificate section (`trainingVehicleCertificate: null`).
  - **Show actions from the vehicle's flags** `canRecordTrainingCertificate` (record / renew /
    correct) and `canVoidTrainingCertificate` (void). Don't use `canOperate` / `canManage`: a
    borrowing branch has `canOperate` but can't write certificates.

### Endpoints
| Method | Path | Body / query | Permission |
|---|---|---|---|
| GET | `/tenant/vehicles/:id/training-certificates` | `?page=&pageSize=` | VEHICLES_VIEW |
| POST | `/tenant/vehicles/:id/training-certificates` | `RecordCertificate` → 201 | VEHICLES_OPERATE |
| POST | `/tenant/vehicles/:id/training-certificates/:certificateId/correct` | `CorrectCertificate` → 200 | VEHICLES_OPERATE |
| POST | `/tenant/vehicles/:id/training-certificates/:certificateId/void` | `{ reason }` → 200 | VEHICLES_MANAGE |

Vehicle list filters (`GET /tenant/vehicles`, branch-scoped as before):
- `certificateStatus=NOT_RECORDED|VALID|EXPIRING_SOON|EXPIRED`;
- `certificateExpiresBy=YYYY-MM-DD`: the current certificate expires on or before that day
  (vehicles without a current certificate are not included; use `EXPIRED` / `NOT_RECORDED`).
  Combining it with `EXPIRED` or `NOT_RECORDED` → `400 CERTIFICATE_FILTER_CONFLICT`.

### Types
```ts
// On VehicleResponse (list rows and detail), and in every certificate response.
type TrainingVehicleCertificateSummary = {
  status: 'NOT_RECORDED' | 'VALID' | 'EXPIRING_SOON' | 'EXPIRED';
  currentCertificate: { id; certificateNumber: string | null; issuedDate: string; expiryDate: string } | null;
  daysUntilExpiry: number | null;   // 0 on the expiry day; null without a current certificate
  lastExpiredOn: string | null;     // latest expiry before today (history), YYYY-MM-DD
};
// VehicleResponse.trainingVehicleCertificate: TrainingVehicleCertificateSummary | null (outside vehicles)
// VehicleResponse.canRecordTrainingCertificate: boolean; VehicleResponse.canVoidTrainingCertificate: boolean

type TrainingCertificate = {
  id: string;
  certificateNumber: string | null;
  inspectionDate: string | null;    // YYYY-MM-DD
  issuedDate: string;
  expiryDate: string;               // last valid day
  notes: string | null;
  recordStatus: 'RECORDED' | 'VOIDED';
  voidReason: string | null; voidedAt: string | null; voidedBy: { id; fullName } | null;
  version: number;                  // send as expectedVersion to correct
  recordedBy: { id; fullName }; recordedAt: string; updatedAt: string;
};

// GET → { trainingVehicleCertificate: Summary | null, items: TrainingCertificate[], total, page, pageSize }
//        items newest issue first, voided included.
// POST → 201 { certificate, trainingVehicleCertificate, replayed }   (replayed: a retry)
// correct / void → 200 { certificate, trainingVehicleCertificate }

type RecordCertificate = {
  requestId: string;                // new uuid per form submission; reuse it on retry
  certificateNumber?: string | null; // ≤ 50, optional (blank = none)
  inspectionDate?: string | null;   // ≤ issuedDate
  issuedDate: string;               // not in the future
  expiryDate: string;               // ≥ issuedDate; may be in the past (history)
  notes?: string | null;            // ≤ 1000
};
type CorrectCertificate = {
  expectedVersion: number;
  reason: string;                   // 1–500
  certificateNumber?: string | null; // omit = keep, null/blank = clear
  inspectionDate?: string | null;   // omit = keep, null = clear
  issuedDate?: string;              // omit = keep; null is a 400 (required)
  expiryDate?: string;              // omit = keep; null is a 400 (required)
  notes?: string | null;            // omit = keep, null/blank = clear
};
```
A correction that changes nothing returns 200 with the same version and writes no audit entry.
Unknown fields (status, file ids, actor, timestamps) are rejected with 400.

### Errors
| Status / code | When | UI |
|---|---|---|
| `400 TRAINING_CERTIFICATE_ISSUED_IN_FUTURE` | issue date after today | field error |
| `400 TRAINING_CERTIFICATE_EXPIRY_BEFORE_ISSUE` | expiry before issue | field error |
| `400 TRAINING_CERTIFICATE_INSPECTION_AFTER_ISSUE` | inspection after issue | field error |
| `400 INVALID_DATE` | impossible date | field error |
| `403 VEHICLE_HOME_BRANCH_ONLY` | borrowing branch tries to write | hide actions |
| `404 VEHICLE_NOT_FOUND` / `TRAINING_CERTIFICATE_NOT_FOUND` | not reachable / not this vehicle's | not-found |
| `409 VEHICLE_RETIRED` | retired vehicle | read-only |
| `409 BRANCH_CLOSED` | the home branch is closed | read-only |
| `400 CERTIFICATE_FILTER_CONFLICT` | `certificateExpiresBy` with EXPIRED / NOT_RECORDED | fix filter |
| `409 VEHICLE_NOT_TENANT_OWNED` | outside vehicle | no section |
| `409 TRAINING_CERTIFICATE_STALE_VERSION` | changed meanwhile (`details.version`) | reload, retry |
| `409 TRAINING_CERTIFICATE_VOIDED` | correcting/voiding a voided record | reload |
| `409 REQUEST_ID_REUSED` | same requestId, different data | new requestId |

### Screens
- **Vehicle page:** a "DMT Training Vehicle Certificate" card next to the compliance card:
  - status badge (Not recorded / Valid / Expiring in N days / Expiry day / Expired on …);
  - current number, issue and expiry dates; the last expiry when expired;
  - "Record certificate" (first) or "Record renewal" (later): the same form;
  - history table (paged, newest first) with Correct (reason) and Void (managers; reason
    + confirm) actions; voided rows struck through with the reason.
- **Vehicles list:** a small certificate badge per row and a "Certificate" filter
  (Not recorded / Valid / Expiring soon / Expired).
- Keep the revenue licence and insurance sections exactly as they are. No upload area.
- After record / correct / void, invalidate the vehicle detail, the certificate history and the
  vehicle list.

### Acceptance checks
1. A vehicle with no records shows "Not recorded" (never "Expired").
2. Recording a past certificate shows Expired with its last expiry.
3. An early renewal becomes current; the older record stays in the history.
4. The expiry day shows "Expiring soon · 0 days"; the next day shows Expired.
5. Voiding the current record falls back to the previous one (or Not recorded).
6. Borrowing branches see the card read-only; retired vehicles are read-only.
7. Training, test, loan and rental screens show no certificate warning.
