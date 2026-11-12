# Frontend plan — Tenant dashboard: vehicles (fleet, compliance, odometer and maintenance)

**Audience:** the frontend agent building the tenant (driving-school) dashboard (`../drivingschoolhq`).

**Prerequisites:**
- `plans/tenant-auth-plan.md`: sign-in, the BFF session and `me` (with `permissions`).
- `plans/tenant-dashboard-branches.md`: the active branch, `apiFetch(..., { branchScoped: true })`
  and `X-Branch-Id`.
- `plans/tenant-dashboard-branch-profile.md`: vehicle classes, offered classes and the readiness
  banner pattern (reuse it).

This doc adds a **Vehicles** page for the active branch's fleet: register, edit, status,
retire/reactivate, transfer, revenue licence and insurance, the odometer history and the
**maintenance history** with service-due warnings (§9).

**Backend:** branch `feat/tenancy-plans-subscriptions-auth` (`src/tenant/vehicles/`), chunks 8c-1 (fleet) and 8c-2
(maintenance, `src/tenant/vehicles/maintenance/`).

**All calls go through the BFF:** `apiFetch('/api/proxy/<backend path>')`. The list and register
endpoints are **branch-scoped** (send `X-Branch-Id`).

**Error shape:** `{ statusCode, code, message }`; switch on `code`.

**Not in these chunks:** internal loans, external rental-in and rental-out (8c-3); training
usage.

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
| `OdometerSource` | `INITIAL`, `MANUAL`, `CORRECTION`, `MAINTENANCE`, `TRAINING_SESSION_START`, `TRAINING_SESSION_END`, `INTERNAL_LOAN_HANDOVER`, `INTERNAL_LOAN_RETURN`, `RENTAL_IN_HANDOVER`, `RENTAL_IN_RETURN`, `RENTAL_OUT_HANDOVER`, `RENTAL_OUT_RETURN` (`INITIAL`, `MANUAL`, `CORRECTION` and `MAINTENANCE` occur now) |

Labels for the odometer sources:
- **Current sources:** Initial reading, Manual reading, Correction, Maintenance.
- **The others:** Training start/end, Loan handover/return, Rental-in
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
  service: VehicleService | null;          // §9; null until a record sets a next service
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
- **Internal loans:** between branches (the home branch loses the vehicle during a loan).
- **External rental-in:** vehicles (`EXTERNAL`) and rental-out, with availability conflicts (8c-3).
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
