# Vehicle Management Feature

## Goal

Implement the vehicle domain for tenant driving schools.

The design must support:

- tenant-owned vehicles;
- branch ownership;
- temporary cross-branch vehicle usage;
- externally rented vehicles;
- future rental-out of tenant-owned vehicles to external parties;
- vehicle-class compatibility;
- odometer history;
- maintenance history;
- future training-session usage;
- future maintenance warnings;
- `MAX_VEHICLES` plan enforcement.

Do not tightly couple the vehicle implementation to training, because training will be implemented later.

---

# 1. Core Domain Principle

Treat `Vehicle` as the identity of a physical vehicle known to the tenant.

Do not define `Vehicle` only as:

> a vehicle owned by a branch.

A physical vehicle may be:

- owned by the tenant;
- temporarily used by another branch of the same tenant;
- externally owned and rented by the tenant;
- tenant-owned and temporarily rented out to an external party.

Recommended ownership distinction:

- `TENANT_OWNED`
- `EXTERNAL`

A `TENANT_OWNED` vehicle has a home branch.

An `EXTERNAL` vehicle normally has no tenant home branch.

---

# 2. Vehicle Entity

Create a `Vehicle` aggregate/entity conceptually containing:

- `id`
- `tenantId`
- `homeBranchId?`
- `vehicleClassId`
- `ownershipType`
- `registrationNumber`
- normalized registration number if required
- `make`
- `model`
- `year?`
- `transmissionType?`
- `status`
- `currentOdometerKm?`
- timestamps

Recommended ownership types:

- `TENANT_OWNED`
- `EXTERNAL`

Recommended persistent operational statuses:

- `ACTIVE`
- `MAINTENANCE`
- `UNAVAILABLE`
- `RETIRED`

Do not persist `IN_USE` as the main vehicle status.

Future "currently in use" state should be derived from:

- active training usage;
- internal branch access;
- external rental-in/out state;
- other active operational bookings.

---

# 3. Tenant-Owned Vehicles

For `TENANT_OWNED` vehicles:

- `homeBranchId` is required;
- home branch must belong to the authenticated tenant;
- vehicle class must be offered by the home branch;
- vehicle counts towards `MAX_VEHICLES`.

Example:

```text
Vehicle CAA-1234

ownershipType = TENANT_OWNED
homeBranch = Branch A
vehicleClass = B
```

Do not duplicate the vehicle when another branch uses it.

---

# 4. External Vehicles

External vehicles are physical vehicles owned by third parties but temporarily used by the tenant.

Example:

```text
Bus NB-1234

ownershipType = EXTERNAL
homeBranchId = null
vehicleClass = D
```

External vehicles should not appear as normal tenant-owned fleet assets.

Prefer creating/reusing them through the external-rental workflow.

When an external rental is created:

1. normalize/search registration;
2. reuse an existing matching external vehicle where appropriate;
3. otherwise create a lightweight external `Vehicle`;
4. create the rental/access record separately.

This preserves the physical vehicle identity across multiple rentals.

---

# 5. Registration Number

Registration number identifies the physical vehicle.

Use tenant-aware uniqueness where appropriate.

Normalize values before comparison where practical.

Examples that should not accidentally become different vehicles:

```text
CAA-1234
CAA 1234
caa-1234
```

Do not leak another tenant's vehicle existence through global uniqueness errors.

---

# 6. Vehicle Class

For V1, each vehicle belongs to one `VehicleClass`.

Use:

```text
Vehicle N:1 VehicleClass
```

Do not introduce vehicle-to-many-classes unless a real business requirement appears.

For tenant-owned vehicle creation:

```text
vehicle.vehicleClass
must belong to
homeBranch.offeredVehicleClasses
```

Reject invalid selections.

Possible error:

```text
VEHICLE_CLASS_NOT_OFFERED_BY_BRANCH
```

---

# 7. Branch Scope

Tenant-owned vehicles are registered to one home branch.

Use the existing trusted branch context from:

```text
X-Branch-Id
```

for branch-scoped operations where appropriate.

For example:

```text
GET /tenant/vehicles
```

should return vehicles currently available/visible to the selected branch according to business rules.

For normal owned-vehicle creation:

```text
POST /tenant/vehicles
```

prefer trusted branch context instead of arbitrary client-supplied branch ownership.

Validate:

- branch exists;
- branch belongs to tenant;
- authenticated user may operate that branch;
- selected class is offered by branch.

---

# 8. Physical Ownership vs Temporary Access

Do not change `homeBranchId` when another branch temporarily uses the vehicle.

Example:

```text
Vehicle CAA-1234
Home Branch = A

Branch B wants to use it temporarily.
```

The result remains:

```text
Vehicle.homeBranch = A
```

and a separate temporary-access record is created.

---

# 9. Internal Cross-Branch Access

Introduce a concept such as:

```text
BranchVehicleAccess
```

for temporary use of a tenant-owned vehicle by another branch of the same tenant.

Conceptual fields:

- `id`
- `tenantId`
- `vehicleId`
- `branchId`
- `accessType`
- `startsAt`
- `endsAt`
- `status`
- `rateType`
- `rateAmount?`
- `currency?`
- `estimatedCost?`
- `finalCost?`
- `notes?`
- timestamps

For an internal branch loan:

```text
accessType = INTERNAL_LOAN
```

Normally:

```text
rateType = FREE
rateAmount = 0
```

---

# 10. Internal Loan Example

```text
Tenant ABC

Vehicle CAA-1234
Home Branch = A

Branch B needs it for 2 days.
```

Create:

```text
BranchVehicleAccess

vehicle = CAA-1234
branch = B
accessType = INTERNAL_LOAN
startsAt = ...
endsAt = ...
rateType = FREE
rateAmount = 0
```

The vehicle remains one physical record.

---

# 11. External Rental-In

Support the scenario where a branch offers a vehicle class but does not own a suitable vehicle.

Example:

```text
Branch B offers class D
Branch B does not own a bus
Branch B rents a bus from XYZ Transport
```

Use an external physical vehicle:

```text
Vehicle

ownershipType = EXTERNAL
registrationNumber = NB-1234
vehicleClass = D
```

Then create a rental/access record for Branch B.

Do not make the external bus look like a tenant-owned asset.

---

# 12. External Rental-In Record

The rental/access record should contain business information such as:

- external provider;
- access period;
- rate;
- rate type;
- currency;
- estimated cost;
- final cost;
- notes;
- handover/return data.

Possible access type:

```text
EXTERNAL_RENTAL
```

Possible rate types:

- `FREE`
- `FLAT`
- `PER_HOUR`
- `PER_DAY`
- `PER_KM`

Do not model the rental fee as a `Payment` yet.

Supplier/payment accounting is a separate future concern.

---

# 13. Vehicle Rental-Out

Future requirements must also support:

> A tenant-owned vehicle from a branch is rented out to an external party.

Example:

```text
Branch A owns CAA-1234.

The school rents CAA-1234 to an external party
for 3 days.
```

Do not:

- change its home branch;
- duplicate the vehicle;
- represent this only as odometer notes.

Introduce a proper outbound-rental domain record.

Recommended concept:

```text
VehicleRentalOut
```

---

# 14. VehicleRentalOut

Conceptual fields:

- `id`
- `tenantId`
- `vehicleId`
- `homeBranchId`
- renter/external-party information
- `startsAt`
- `endsAt`
- `status`
- `rateType`
- `rateAmount`
- `currency`
- `estimatedAmount?`
- `finalAmount?`
- `notes?`
- timestamps

Possible status values:

- `SCHEDULED`
- `ACTIVE`
- `COMPLETED`
- `CANCELLED`

Do not implement full customer/supplier accounting as part of this feature.

---

# 15. Rental-Out Rules

Only suitable tenant-owned vehicles should normally be rentable out.

Enforce:

```text
ownershipType = TENANT_OWNED
```

unless the business explicitly supports sub-renting external vehicles.

A vehicle rented out externally must not simultaneously be available for:

- branch training;
- internal branch loan;
- another external rental-out;
- other conflicting operational use.

---

# 16. Rental-Out Pricing

Store rental commercial information on `VehicleRentalOut`.

Possible rate types:

- `FREE`
- `FLAT`
- `PER_HOUR`
- `PER_DAY`
- `PER_KM`

Example:

```text
rateType = PER_DAY
rateAmount = 12,000
currency = LKR
```

Do not store price/renter details in odometer records.

The rental agreement is the commercial source of truth.

---

# 17. Branch Offered Class Validation

For branch usage, validate:

```text
vehicle.vehicleClass
∈
targetBranch.offeredVehicleClasses
```

This applies to:

- home-branch fleet usage;
- internal loans;
- external rental-in.

Example:

```text
Branch B does not offer class D
Vehicle class = D

→ reject branch use
```

---

# 18. Vehicle Availability

Future business logic should be able to answer:

> Can this branch use this vehicle during this time?

A vehicle may be usable by a branch if:

```text
vehicle.homeBranchId = branch
```

OR:

```text
valid BranchVehicleAccess exists
```

and:

- vehicle operational status allows it;
- class is offered by the branch;
- no conflicting rental-out exists;
- no conflicting internal/external access exists;
- no conflicting training booking exists.

Do not implement the full booking engine now.

Design data so these checks are possible later.

---

# 19. MAX_VEHICLES

Activate the existing `MAX_VEHICLES` limit.

Define it as:

> Maximum number of active tenant-owned fleet vehicles.

Recommended counting rule:

```text
TENANT_OWNED active vehicle
→ counts

EXTERNAL vehicle
→ does not count

same owned vehicle loaned to another branch
→ still counts once

same owned vehicle rented out externally
→ still counts once
```

Temporary external rentals should not consume permanent fleet capacity.

---

# 20. Plan Downgrade Behaviour

If:

```text
current vehicles = 12
new MAX_VEHICLES = 8
```

do not automatically remove or retire vehicles.

Allow:

- view;
- edit;
- retire.

Block:

- creation of new counted vehicles;
- reactivation that would exceed the limit.

Use existing plan-limit error conventions.

---

# 21. Vehicle Odometer Strategy

Odometer is historical operational data.

Maintain both:

```text
Vehicle.currentOdometerKm
```

and:

```text
VehicleOdometerReading[]
```

`currentOdometerKm` is a convenient current snapshot.

`VehicleOdometerReading` is the history/audit trail.

---

# 22. VehicleOdometerReading

Conceptual fields:

- `id`
- `tenantId`
- `vehicleId`
- `readingKm`
- `recordedAt`
- `sourceType`
- `sourceId?`
- `recordedByUserId?`
- `notes?`
- timestamps

Do not put rental pricing or maintenance details into the odometer reading itself.

Use `sourceType` + `sourceId` to relate the reading to the originating business action.

---

# 23. Odometer Source Types

Design the source enum for current and future workflows.

Recommended values:

```text
MANUAL

TRAINING_SESSION_START
TRAINING_SESSION_END

MAINTENANCE

INTERNAL_LOAN_HANDOVER
INTERNAL_LOAN_RETURN

EXTERNAL_RENTAL_IN_HANDOVER
EXTERNAL_RENTAL_IN_RETURN

EXTERNAL_RENTAL_OUT_HANDOVER
EXTERNAL_RENTAL_OUT_RETURN

CORRECTION
```

If project naming conventions prefer shorter names, adapt accordingly.

The important distinction is:

```text
RENTAL_IN
= tenant rents a third-party vehicle

RENTAL_OUT
= tenant rents its own vehicle to a third party
```

---

# 24. Internal Loan Odometer Example

```text
Branch A vehicle
CAA-1234

Handover to Branch B:
54,500 km

Return:
54,581 km
```

Create:

```text
INTERNAL_LOAN_HANDOVER
54,500 km

INTERNAL_LOAN_RETURN
54,581 km
```

Later:

```text
Branch B usage distance = 81 km
```

The readings remain on the same physical vehicle.

---

# 25. External Rental-In Odometer Example

```text
External bus NB-1234

Rental handover:
212,500 km

Rental return:
213,080 km
```

Record:

```text
EXTERNAL_RENTAL_IN_HANDOVER
212,500

EXTERNAL_RENTAL_IN_RETURN
213,080
```

Then:

```text
Rental distance = 580 km
```

Odometer may be optional for external rentals if reliable readings are unavailable.

---

# 26. External Rental-Out Odometer Example

```text
Tenant-owned CAA-1234

Rented out to external party.

Handover:
54,500 km

Return:
55,120 km
```

Record:

```text
EXTERNAL_RENTAL_OUT_HANDOVER
54,500

EXTERNAL_RENTAL_OUT_RETURN
55,120
```

The system can later derive:

```text
External rental distance = 620 km
```

The associated `VehicleRentalOut` record holds:

- renter;
- period;
- pricing;
- final fee.

---

# 27. Odometer Invariants

Normally enforce:

```text
new reading >= current accepted odometer
```

Do not silently allow the odometer to move backwards.

For corrections:

- use explicit correction handling;
- preserve history;
- audit the correction.

When accepting a new latest reading:

1. create `VehicleOdometerReading`;
2. update `Vehicle.currentOdometerKm`;

within one transaction where appropriate.

---

# 28. Maintenance History

Create:

```text
VehicleMaintenanceRecord
```

for tenant-owned fleet maintenance.

Conceptual fields:

- `id`
- `tenantId`
- `vehicleId`
- `maintenanceType`
- `performedAt`
- `odometerKm?`
- `description`
- `serviceProvider?`
- `cost?`
- `currency?`
- `nextServiceDate?`
- `nextServiceOdometerKm?`
- `notes?`
- timestamps

---

# 29. Maintenance and Odometer

If a maintenance record contains an odometer reading:

- validate it;
- preserve it on the maintenance record;
- create/update odometer history when appropriate;
- update current odometer if it becomes the latest valid reading.

Example:

```text
Service:
50,000 km

Next service:
55,000 km
```

Later:

```text
current odometer = 54,700

→ 300 km until service
```

---

# 30. Maintenance Scope

Initial maintenance support may include:

- routine service;
- repair;
- inspection;
- maintenance date;
- maintenance odometer;
- cost;
- provider;
- notes;
- next service date;
- next service odometer.

Leave for later:

- predictive maintenance;
- parts inventory;
- fuel tracking;
- automatic SMS/email reminders;
- full fleet accounting.

---

# 31. Future Training Integration

Do not implement training now.

Design the vehicle domain so training can later reference vehicles cleanly.

Future model:

```text
TrainingSession
    │
    ├── Branch
    ├── VehicleClass
    ├── Instructor
    ├── TrainingVehicleUsage
    └── TrainingSessionParticipant[]
```

---

# 32. Training Vehicle Usage

Future concept:

```text
TrainingVehicleUsage
```

should support:

- `trainingSessionId`
- `vehicleId`
- `startedAt`
- `endedAt`
- `startOdometerKm`
- `endOdometerKm`

Do not record odometer once per customer.

Record it once per actual vehicle-use block/session.

---

# 33. Multi-Customer Training Sessions

A training session may contain many customers.

Example:

```text
Training Session
09:00 - 12:00

Instructor:
Kamal

Vehicle:
CAA-1234

Customers:
10
```

Each customer later gets a participant record with:

- actual start time;
- actual end time;
- attendance;
- instructor feedback.

Therefore:

```text
Customer training time
= participant.end - participant.start
```

while:

```text
Vehicle distance
= session end odometer - session start odometer
```

Do not create per-customer odometer readings.

---

# 34. Future Metrics

The model should eventually support:

- customer training duration;
- instructor training hours;
- vehicle distance travelled;
- vehicle kilometres by branch;
- internal-loan usage;
- external rental-in distance/cost;
- external rental-out distance/revenue;
- vehicle maintenance history;
- kilometres since service;
- upcoming service threshold.

Avoid schema decisions that make these calculations difficult later.

---

# 35. Tenant Access

Vehicle endpoints must respect the existing tenant-access model.

Suspended tenants should not perform normal vehicle-management mutations.

Use centralized tenant-access enforcement.

Do not duplicate suspension checks manually inside every controller.

---

# 36. Branch Context

For branch-scoped operations use trusted branch context.

Validate:

- selected branch belongs to tenant;
- authenticated user may access it;
- branch offers the required vehicle class.

Do not trust arbitrary client-provided branch IDs as authorization.

---

# 37. Authorization

Use existing tenant RBAC patterns.

Likely permissions may include:

```text
VEHICLE_READ
VEHICLE_CREATE
VEHICLE_UPDATE
VEHICLE_RETIRE

VEHICLE_MAINTENANCE_READ
VEHICLE_MAINTENANCE_MANAGE

VEHICLE_RENTAL_READ
VEHICLE_RENTAL_MANAGE
```

Do not introduce unnecessary permission granularity if current conventions are broader.

---

# 38. Recommended Implementation Order

Implement in subchunks.

## Chunk 3A — Vehicle Foundation

Implement:

- `Vehicle`;
- ownership type;
- home branch;
- vehicle class;
- registration details;
- transmission;
- operational status;
- current odometer;
- `VehicleOdometerReading`;
- `MAX_VEHICLES`;
- branch scoping;
- tenant-access enforcement;
- RBAC;
- list/get/create/update/retire.

---

## Chunk 3B — Temporary Vehicle Access / Rental-In

Implement:

- `BranchVehicleAccess`;
- `INTERNAL_LOAN`;
- `EXTERNAL_RENTAL`;
- access period;
- external provider;
- rate/rate type;
- cost fields;
- handover/return odometer;
- class validation;
- overlap validation.

---

## Chunk 3C — Maintenance

Implement:

- `VehicleMaintenanceRecord`;
- maintenance history;
- repair/service types;
- maintenance odometer;
- cost/provider;
- next service date;
- next service odometer.

Do not implement automatic reminders yet.

---

## Chunk 3D — Rental-Out

Can be implemented now or later depending on immediate scope.

Introduce:

```text
VehicleRentalOut
```

supporting:

- tenant-owned vehicle;
- renter/external party;
- start/end period;
- pricing;
- rate type;
- estimated/final fee;
- handover odometer;
- return odometer;
- rental status;
- vehicle availability conflict checks.

Use odometer sources:

```text
EXTERNAL_RENTAL_OUT_HANDOVER
EXTERNAL_RENTAL_OUT_RETURN
```

Do not implement full accounting/payment processing unless explicitly requested.

---

# 39. Availability Conflicts

The design should prevent logically incompatible overlapping usage.

A tenant-owned vehicle should not simultaneously have conflicting:

- training usage;
- internal branch loan;
- external rental-out;
- maintenance/unavailable period;
- another incompatible vehicle-access period.

An external rented-in vehicle should only be usable within its valid access/rental period.

Use centralized availability/conflict logic rather than scattering checks across controllers.

---

# 40. Important Invariants

Enforce at minimum:

- every vehicle belongs to the authenticated tenant context;
- tenant-owned vehicle has valid home branch;
- home branch belongs to tenant;
- tenant-owned vehicle class is offered by home branch;
- branch borrowing/renting can only use classes offered by destination branch;
- internal loan references a tenant-owned vehicle;
- external rental-in references an external vehicle;
- rental-out references a tenant-owned vehicle;
- same physical vehicle is never duplicated for internal branch usage;
- external rental-in vehicles do not consume `MAX_VEHICLES`;
- owned vehicles count once even when loaned/rented out;
- odometer normally cannot decrease;
- access/rental periods must be logically valid;
- conflicting vehicle usage periods are rejected;
- retired/unavailable/maintenance vehicles cannot be used where prohibited.

---

# 41. Persistence Considerations

Follow existing repository and Prisma conventions.

Consider indexes for:

- `tenantId`;
- `homeBranchId`;
- `vehicleClassId`;
- `ownershipType`;
- `status`;
- normalized registration number;
- `vehicleId + recordedAt` for odometer history;
- `vehicleId + performedAt` for maintenance;
- `vehicleId + startsAt + endsAt` for access/rental;
- `branchId + startsAt + endsAt` for branch access.

Use database constraints for true invariants where practical.

Do not use JSON for stable relational data.

---

# 42. Transaction Considerations

Use transactions for multi-record invariant-changing operations.

Examples:

```text
Create vehicle
+ initial odometer reading
```

```text
Record odometer
+ update current odometer snapshot
```

```text
Complete internal loan
+ return odometer
+ access status update
```

```text
Complete rental-out
+ return odometer
+ rental status
+ final rental metrics
```

```text
Create maintenance record
+ odometer history update
```

Do not keep DB transactions open across external network operations.

---

# 43. Audit

Use existing audit infrastructure.

Meaningful auditable actions include:

- vehicle created;
- vehicle updated;
- vehicle retired/reactivated;
- odometer corrected;
- internal loan created/completed;
- external rental-in created/completed;
- external rental-out created/completed;
- maintenance record created/updated.

---

# 45. Avoid

Do not:

- duplicate vehicles for each branch that uses them;
- move `homeBranchId` for temporary loans;
- put renter/provider/rate information inside odometer records;
- record odometer separately for every training customer;
- maintain only one mutable odometer with no history;
- count external rental-in vehicles against `MAX_VEHICLES`;
- automatically remove vehicles after plan downgrade;
- build training/scheduling now;
- build complete supplier/customer accounting now;
- build predictive maintenance now;

---
