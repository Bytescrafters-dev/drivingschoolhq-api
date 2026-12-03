# Customer Management Feature — Backend Implementation Brief

## Goal

Implement the core `Customer` domain for the tenant-facing DrivingSchoolHQ backend.

This feature must establish a reusable, tenant-scoped person record that future licence applications, documents, training records, payments, driving licences, and other workflows can reference.

The implementation must support:

- local customers identified by NIC;
- foreign customers identified by passport;
- customers who may have both NIC and passport;
- tenant-scoped duplicate detection;
- exact identity lookup by NIC or passport;
- general customer search;
- branch-origin tracking without making Customer permanently branch-owned;
- driving-related disability/accommodation information required for future licence workflows;
- future special-assessment / applicant-owned-vehicle flows;
- tenant access enforcement;
- tenant RBAC;
- auditability.

Do not implement licence applications, medical assessments, training, practical tests, or applicant-owned vehicles in this feature.

---

# 1. Core Domain Principle

`Customer` represents the person.

`LicenceApplication` represents a business case / licence transaction for that person.

A customer may have multiple licence applications over time.

Example:

```text
Customer: Nimal Perera
    │
    ├── Application #001
    │     └── NEW_LICENCE → B
    │
    ├── Application #002
    │     └── ADD_CLASS → A
    │
    └── Application #003
          └── RENEWAL
```

Do not store licence-workflow state directly on `Customer`.

Do not add fields such as:

```text
medicalStatus
writtenTestStatus
learnerPermitStatus
trainingStatus
practicalTestStatus
currentApplicationStage
```

to the Customer entity.

Those belong to future application-specific domains.

---

# 2. Tenant Ownership

`Customer` is tenant-scoped.

Conceptually:

```text
Tenant
   │
   └── Customer
```

A customer does not permanently belong to one branch.

This is important because the same person may interact with different branches of the same driving school over time.

Example:

```text
Customer Nimal

2026:
NEW_LICENCE
Branch A

2028:
ADD_CLASS
Branch B
```

Do not create another customer simply because the person later uses another branch.

---

# 3. Registered Branch / Origin Branch

Although Customer is tenant-level, record the branch where the customer was first registered.

Use a field conceptually similar to:

```text
registeredBranchId
```

or the naming convention already established in the repository.

This field represents:

> The branch that originally registered the customer.

It does not mean:

> The customer permanently belongs to this branch.

For normal customer creation, derive this value from trusted branch context:

```text
X-Branch-Id
```

Do not trust an arbitrary `registeredBranchId` supplied by the request body.

Validate:

- selected branch exists;
- branch belongs to authenticated tenant;
- authenticated staff can access that branch.

---

# 4. Future Application Branch Ownership

Future `LicenceApplication` records should carry the actual operational branch.

Conceptually:

```text
Customer
   │
   └── LicenceApplication
           └── branchId
```

This allows:

```text
Customer registered at Branch A
Application #1 at Branch A
Application #2 at Branch B
```

Do not design Customer in a way that prevents this.

---

# 5. Customer Entity

Create a Customer entity conceptually containing:

```text
id
tenantId
registeredBranchId
customerNumber

lastName
otherName
nameWithInitials

nicNumber?
normalizedNicNumber?

passportNumber?
normalizedPassportNumber?

dateOfBirth
gender
height
bloodGroup

phone
email?

addressLine1
addressLine2?
city
district
postalCode?

nationality
preferredLanguage?

profilePhotoFileId?

requiresSpecialDrivingAssessment

status

createdAt
updatedAt
```

Follow existing repository naming conventions rather than copying these names blindly.

---

# 6. Customer Number

Each customer should have a tenant-scoped human-readable business identifier.

Examples:

```text
CUS-000001
CUS-000002
CUS-000003
```

Use:

```text
id
→ technical/database identity

customerNumber
→ business-facing identity
```

Customer number must be unique within the tenant.

Do not rely on customer number for authorization.

---

# 7. Identity Requirements

A Customer must have at least one accepted identity identifier.

Supported combinations:

```text
NIC only                valid
Passport only           valid
NIC + Passport          valid
Neither                 invalid
```

Business validation should conceptually enforce:

```ts
if (!nicNumber && !passportNumber) {
  throw CUSTOMER_IDENTITY_REQUIRED;
}
```

Do not require NIC for every customer.

This supports:

- Sri Lankan customers using NIC;
- foreign customers using passport;
- customers who may legitimately use passport;
- customers who have both identifiers.

---

# 8. Do Not Infer Nationality from Identity Type

Do not assume:

```text
NIC present → Sri Lankan
Passport only → foreign
```

A customer record may legitimately contain combinations that do not fit that assumption.

Store nationality explicitly when required.

Application-specific DMT eligibility rules should be evaluated later by the Licence Application domain.

---

# 9. NIC Normalization

Normalize NIC before uniqueness comparison and exact lookup.

Normalization should account for repository/business conventions such as:

- whitespace;
- casing where relevant;
- consistent accepted representation.

Keep original/display value if useful, but use a normalized value for comparison.

Do not allow formatting differences to create duplicate customers.

---

# 10. Passport Normalization

Normalize passport number independently from NIC.

Potential normalization may include:

- trimming whitespace;
- uppercase conversion;
- removing formatting characters only if valid according to the project rule.

Do not use NIC normalization rules blindly for passports.

---

# 11. Tenant-Scoped Identity Uniqueness

Identity uniqueness must be tenant-scoped.

Conceptually enforce:

```text
UNIQUE(tenantId, normalizedNicNumber)

UNIQUE(tenantId, normalizedPassportNumber)
```

with nullable values supported appropriately.

Example:

```text
Tenant ABC
NIC = 200012345678
→ only one Customer inside Tenant ABC
```

But:

```text
Tenant ABC
Customer Nimal
NIC = 200012345678

Tenant XYZ
Customer Nimal
NIC = 200012345678
```

is valid because the two tenants are isolated businesses.

Do not globally enforce customer identity across the entire SaaS.

Do not leak another tenant's customer existence through uniqueness errors.

---

# 12. Duplicate Detection

Duplicate prevention must use exact normalized identity matching.

Do not use wildcard matching for uniqueness or duplicate protection.

Example:

```text
Entered NIC:
200012345678

Normalize
   ↓
Exact match against normalizedNicNumber
```

Likewise for passport.

A partial match must never be treated as proof that the customer is a duplicate.

---

# 13. Customer Identity Lookup

Provide a tenant-scoped lookup workflow for finding an existing customer by identity.

Conceptually:

```text
GET /tenant/customers/lookup?identity=<value>
```

or follow the project's existing endpoint style.

The backend should:

1. normalize the supplied identity value;
2. search exact normalized NIC;
3. search exact normalized passport;
4. return the matching customer if found;
5. never search outside the authenticated tenant.

This lookup will later be used before creating licence applications.

---

# 14. General Customer Search

General customer list/search is different from identity duplicate lookup.

General search should support appropriate matching across:

- customer number;
- name;
- NIC;
- passport;
- phone.

For identifiers such as NIC/passport, prefer exact or prefix matching where practical.

Examples:

```text
Search: N123
→ Passport: N1234567
```

```text
Search: 200012
→ NIC: 200012345678
```

Do not use unrestricted wildcard matching for duplicate validation.

Names may use broader contains/fuzzy matching according to existing project patterns.

---

# 15. Customer List Scope

Customer is tenant-level, but list endpoints may use current branch context for operational convenience.

Initially:

```text
GET /tenant/customers
X-Branch-Id: Branch A
```

may reasonably default to customers originally registered at Branch A.

However, do not design `Customer.branchId` as a permanent ownership boundary.

Later, branch association may also include:

```text
customers with LicenceApplications at Branch A
```

Design repository/query boundaries so this can evolve without rewriting Customer ownership.

---

# 16. Customer Status

Keep lifecycle simple.

Recommended statuses:

```text
ACTIVE
INACTIVE
```

Prefer deactivation/reactivation over normal hard deletion.

Customers will eventually be referenced by:

- licence applications;
- training records;
- payments;
- licences;
- documents;
- audit history.

Do not create normal business workflows that destroy historical customer identity.

---

# 17. Driving-Related Disability / Accommodation Information

Some customers may require special driving assessment or accommodations because of driving-relevant conditions.

Do not model this as only:

```text
disabled: boolean
```

Do not attempt to represent the person's full medical history.

Instead, model minimal driving-related operational information.

Recommended high-level Customer field:

```text
requiresSpecialDrivingAssessment
```

or equivalent naming consistent with the project.

This field means:

> This customer may require the special medical / DMT workflow.

It does not mean:

> This customer is medically eligible for a licence.

---

# 18. CustomerDrivingCondition

Prefer a related domain model instead of putting many medical/disability fields directly on Customer.

Conceptually:

```text
Customer
   │
   └── CustomerDrivingCondition[]
```

Potential initial condition types:

```text
HEARING_IMPAIRMENT
MONOCULAR_VISION
PHYSICAL_DISABILITY
OTHER
```

Do not assume this enum represents every medical condition.

The purpose is to identify driving-workflow needs, not to build a clinical record.

---

# 19. Minimize Sensitive Medical Data

Do not store unnecessary medical details.

Avoid fields such as:

```text
diagnosis
treatment history
clinical notes
detailed medical findings
```

unless a future explicit requirement requires them.

Customer-driving-condition information should remain minimal and operational.

Detailed medical assessment results belong later to:

```text
LicenceApplication
    ↓
MedicalAssessment
```

---

# 20. Medical Eligibility Must Not Be Stored on Customer

Do not add fields such as:

```text
medicallyEligible
eligibleForLicence
trialApproved
```

to Customer.

Eligibility is application-specific and may change over time.

The future source of truth should be:

```text
LicenceApplication
      ↓
MedicalAssessment
      ↓
Eligibility / Restrictions
```

A Customer condition only indicates that special handling may be required.

---

# 21. Do Not Hardcode Own-Vehicle Requirement on Customer

Do not add:

```text
mustOwnVehicle
```

or similar permanent Customer properties.

Rules around applicant-owned/adapted vehicles are application/regulatory rules and may change.

The future flow should be:

```text
Customer has driving-related condition
        ↓
LicenceApplication created
        ↓
Medical / DMT assessment
        ↓
Application-specific eligibility / restriction
        ↓
Applicant-owned/adapted vehicle required if applicable
```

Do not hardcode current regulatory policy into Customer.

---

# 22. Prepare for CustomerVehicle / ApplicantVehicle Later

The future system may need to represent a customer's privately owned vehicle used for special practical trials.

Do not reuse the driving school's fleet `Vehicle` domain for this.

Future concept may be:

```text
CustomerVehicle
```

or:

```text
ApplicantVehicle
```

Potential future information:

```text
customerId
registrationNumber
vehicleClassId
make/model
ownershipVerified
adaptedVehicle
adaptationNotes
```

Do not implement this entity in Customer Chunk 9A unless explicitly requested.

The current Customer model must simply remain compatible with it.

---

# 23. Applicant Snapshot Is Not Part of Customer

Do not implement `ApplicantSnapshot` as part of Customer creation.

It belongs to future `LicenceApplication`.

Future flow:

```text
Customer current profile
        ↓
Create LicenceApplication
        ↓
ApplicantSnapshot created
```

The snapshot preserves historical application-time information.

---

# 24. Customer Profile Photo and Future Application Photo Snapshot

The system will eventually generate a licence-application/customer ID that includes the applicant's photograph.

Model the photograph at two different levels for two different purposes:

```text
Customer
│
├── current profile photo
│
└── LicenceApplication
      └── ApplicantSnapshot
            └── application-time profile photo reference
```

## Customer Owns the Current Photo

`Customer` should hold an optional reference to the customer's current reusable profile photograph.

Conceptually:

```text
Customer.profilePhotoFileId?
```

Use the project's existing file/storage abstraction where possible.

The actual image should live in object/file storage such as the project's existing S3/storage infrastructure.

Do not store:

```text
base64 image data
large binary image blobs
```

directly on the Customer database row unless the project has an explicit established reason to do so.

The customer-level photo is the current image used for:

- customer profile/avatar;
- customer search/list UI where appropriate;
- pre-populating a future LicenceApplication;
- other current-profile use cases.

## Profile Photo Is Optional at Customer Registration

Do not require a photograph just to create a Customer unless the business later explicitly changes that requirement.

Recommended rule:

```text
Create Customer
→ profile photo optional
```

The customer may be registered before their photograph is captured.

A future LicenceApplication workflow may require the photograph before the application can be submitted/activated.

Conceptually:

```text
Create Customer
    ↓
Photo may be absent

Create / prepare LicenceApplication
    ↓
Photo must exist before the application reaches the stage
that requires the official applicant/application ID
```

The exact application-stage validation belongs to the future LicenceApplication domain.

## Future ApplicantSnapshot Must Preserve the Photo Used for That Application

When a future LicenceApplication is created/submitted, `ApplicantSnapshot` must preserve the exact photo used for that application.

Conceptually:

```text
Customer current profile
├── identity
├── address
├── other snapshot fields
└── profilePhotoFileId
        ↓
Create LicenceApplication
        ↓
ApplicantSnapshot
└── profilePhotoFileId
```

The generated application/customer ID must use:

```text
ApplicantSnapshot.profilePhotoFileId
```

rather than dynamically reading:

```text
Customer.profilePhotoFileId
```

This preserves historical correctness.

Example:

```text
2026
Customer photo = File A
Application #1 snapshot = File A
ID for Application #1 uses File A

2028
Customer uploads new photo = File B
Customer.profilePhotoFileId = File B

Application #1 still uses File A
Application #2 may use File B
```

Updating the Customer's current photo must never silently change the photograph shown on an existing LicenceApplication or previously generated application ID.

## Do Not Physically Duplicate the Image Unless Required

If the storage abstraction uses immutable file records, the application snapshot may reference the same immutable file record that the Customer referenced at application creation time.

Example:

```text
StoredFile A
    ↑
    ├── Customer.profilePhotoFileId        (at the time)
    └── ApplicantSnapshot.profilePhotoFileId
```

Later:

```text
StoredFile B
    ↑
    └── Customer.profilePhotoFileId
```

The existing ApplicantSnapshot continues referencing File A.

Do not overwrite the underlying object for File A when replacing the Customer's current profile photo.

Instead:

1. create/upload a new immutable file;
2. update `Customer.profilePhotoFileId` to the new file;
3. leave historical snapshot references unchanged.

## File Lifecycle

Do not delete an old profile-photo file merely because the Customer changes their current photo if that file is still referenced by an ApplicantSnapshot or other historical record.

File cleanup must respect references.

The storage/file layer should be able to determine whether an old file is still in use before physical deletion.

## Secure Access

Customer profile photographs are private tenant data.

Requirements:

- do not use permanent public object URLs;
- use authenticated/authorized file access;
- use signed/temporary URLs where that matches existing storage architecture;
- enforce tenant ownership before returning image access;
- avoid logging raw image data or sensitive storage credentials;
- follow existing file-upload validation rules for MIME type, size, and supported image formats.

## Updating the Current Customer Photo

Updating the current profile photo should:

1. validate tenant/customer access;
2. validate uploaded file ownership/storage metadata;
3. update the Customer's current photo reference;
4. preserve the previous immutable file if historically referenced;
5. create the appropriate audit event.

If the project already has a generic upload flow, reuse it rather than creating a separate binary-upload mechanism only for Customer.

## Audit

Audit meaningful profile-photo changes, including:

```text
CUSTOMER_PROFILE_PHOTO_SET
CUSTOMER_PROFILE_PHOTO_CHANGED
CUSTOMER_PROFILE_PHOTO_REMOVED
```

or equivalent existing audit action naming.

Audit metadata should identify the customer and file reference as appropriate without exposing image contents.

## Testing Expectations for Profile Photos

Add tests covering:

- customer can be created without a photo;
- current profile photo can be set;
- current profile photo can be replaced;
- file belongs to the same tenant / valid storage context;
- unauthorized users cannot update/read another tenant's customer photo;
- historical ApplicantSnapshot photo reference remains unchanged after Customer photo replacement;
- replacing a current photo does not physically overwrite the historical file;
- an old photo still referenced by an application is not incorrectly deleted.

The ApplicantSnapshot-specific tests should be implemented when LicenceApplication is built, but the current Customer/file design must support them.

---

# 25. Customer Update Rules

Allow updating current profile data according to RBAC.

Typical editable information:

- name;
- contact details;
- address;
- nationality;
- preferred language;
- current profile photo;
- NIC/passport where business rules permit;
- driving-related needs/conditions.

Identity changes must be treated carefully because they affect duplicate detection.

When NIC or passport changes:

- normalize new value;
- enforce tenant-scoped uniqueness;
- audit the change.

Do not silently overwrite identity without audit.

---

# 26. Customer API Scope

Implement endpoints/use cases according to existing project patterns for:

- list customers;
- get customer;
- create customer;
- update customer;
- deactivate customer;
- reactivate customer if supported;
- exact identity lookup by NIC/passport;
- general customer search/filtering;
- set/replace/remove current profile photo using the existing secure file-storage pattern where supported.

Do not invent endpoint names if the project already has a standard resource convention.

---

# 27. Pagination and Filtering

Customer list endpoints should support server-side pagination.

Support project-standard filters such as:

- page;
- page size;
- search;
- status;
- registered branch where appropriate;
- sorting.

Search should be efficient enough for future large tenant datasets.

Consider indexes based on actual query patterns.

---

# 28. Tenant Access Enforcement

Customer business endpoints must respect existing `TenantAccess`.

Suspended/restricted schools should not be able to perform normal customer mutations.

Use the project's centralized tenant-access enforcement.

Do not duplicate access checks manually inside every controller.

---

# 29. Branch Context

Use trusted `X-Branch-Id` for branch-origin operations.

For customer creation:

```text
X-Branch-Id
→ registeredBranchId
```

Validate:

- branch belongs to tenant;
- authenticated staff has access;
- branch is valid for the operation.

Do not trust request-body branch IDs as authorization evidence.

---

# 30. RBAC

Use existing tenant RBAC patterns.

Likely permissions may include:

```text
CUSTOMER_READ
CUSTOMER_CREATE
CUSTOMER_UPDATE
CUSTOMER_DEACTIVATE
```

Profile-photo access follows customer permissions (Chunk 9B). Document permissions belong to the licence-application chunks.

Do not create unnecessary permission granularity if project conventions use broader permissions.

---

# 31. Audit

Use existing tenant audit infrastructure.

Audit meaningful customer mutations, including:

- customer created;
- customer updated;
- NIC changed;
- passport changed;
- customer deactivated;
- customer reactivated;
- special-driving-assessment requirement changed;
- driving-related condition added/removed/changed.

Do not create a separate customer-specific audit system.

---

# 32. Privacy and Data Minimization

Customer information includes sensitive personal data.

Only return fields required by the use case.

Be especially careful with:

- NIC;
- passport;
- date of birth;
- address;
- phone;
- profile photograph;
- driving-related conditions.

Do not expose tenant customer information through public endpoints.

Do not log full identity documents or sensitive values unnecessarily.

Follow existing project logging/redaction conventions.

---

# 33. Customer Files — Photo Only (Separate Subchunk)

Do not block Customer Core on file-storage implementation.

Recommended sequencing:

```text
Chunk 9A
Customer Core

Chunk 9B
File storage foundation (S3) + Customer profile photo
```

Chunk 9A should be fully usable without file storage.

The Customer stores exactly one kind of file: the current profile photo (§24).

The Customer does **not** hold identity or other documents. There is no
`CustomerDocument` entity.

---

# 34. Documents Belong to Licence Applications

Documents such as:

```text
NIC / passport copy
birth certificate
medical certificate
DMT payment receipt
existing driving licence
other application documents
```

are collected **per licence application**, not per customer.

Rationale:

- driving schools already collect and keep hard copies;
- each application is its own record of what was checked for it;
- the same document (e.g. NIC) may be collected again for a later
  application; this repetition is accepted.

The source of truth for a document is its **collection status** on the
application checklist (collected or not, who marked it, when). Uploading a
soft copy is **optional**:

```text
Licence application created
    ↓
System shows the documents to collect (from configured requirements)
    ↓
Staff mark each document as collected (checkbox / switch)  ← required evidence
    ↓
Staff may optionally upload a scan                          ← optional
```

Schools that do not scan documents must be able to use the full workflow
without ever uploading a file. Schools that want soft copies can keep them.

Detailed design notes for the future application chunks:
`requirements/application-documents-design-notes.md`.

---

# 35. Medical Certificate and Payment Receipts

The medical certificate's business data (certificate number, issue/expiry,
outcome) belongs to `MedicalAssessment`; payment details belong to the
relevant payment record.

The application document checklist only records that the paper was
collected (and optionally its scan), and links to those domain records
rather than duplicating their data.

---

# 36. Persistence Considerations

Follow existing Prisma/repository abstractions.

Consider indexes for:

```text
tenantId
registeredBranchId
customerNumber
normalizedNicNumber
normalizedPassportNumber
profilePhotoFileId / stored-file relation where applicable
status
phone
name/search fields where supported
```

Use database constraints for true uniqueness invariants.

Do not use JSON blobs for stable relational driving-condition data if proper relations are more appropriate.

---

# 37. Transaction Considerations

Use transactions where a single business operation changes multiple required records.

Examples:

```text
Create Customer
+ CustomerDrivingCondition records
+ Audit record
```

where project architecture treats these as one atomic business operation.

Do not keep database transactions open across unrelated external/network operations.

---

# 38. Error Codes

Use existing project error conventions.

Potential domain error codes may include:

```text
CUSTOMER_IDENTITY_REQUIRED
CUSTOMER_NIC_ALREADY_EXISTS
CUSTOMER_PASSPORT_ALREADY_EXISTS
CUSTOMER_NOT_FOUND
CUSTOMER_INACTIVE
INVALID_CUSTOMER_IDENTITY
```

Do not expose raw Prisma unique-constraint errors.

Map persistence conflicts to meaningful application errors.

---

# 39. Testing Expectations

Add appropriate unit, integration, and e2e tests.

Important scenarios include:

- create customer with NIC only;
- create customer with passport only;
- create customer with both NIC and passport;
- reject customer with neither;
- duplicate NIC rejected within same tenant;
- duplicate passport rejected within same tenant;
- same NIC allowed across different tenants;
- same passport allowed across different tenants;
- normalized NIC duplicates detected;
- normalized passport duplicates detected;
- exact identity lookup finds NIC;
- exact identity lookup finds passport;
- lookup never leaks another tenant's customer;
- general search can find customer by NIC prefix;
- general search can find customer by passport prefix;
- customer creation uses trusted branch context;
- cross-tenant branch/customer IDs rejected;
- suspended tenant blocked;
- user without required permission blocked;
- customer can be deactivated without deletion;
- customer can exist without a profile photo;
- current profile photo can be set and replaced securely;
- profile-photo file access remains tenant-isolated;
- driving-condition data persists correctly;
- identity and profile-photo changes are audited;
- transaction rollback prevents partial customer setup.

---

# 40. Avoid

Do not:

- require NIC for every customer;
- require passport for every customer;
- allow a customer with neither NIC nor passport;
- enforce NIC/passport globally across all tenants;
- use wildcard matching for duplicate prevention;
- infer nationality solely from identity type;
- make Customer permanently branch-owned;
- duplicate customers when they use another branch;
- store licence workflow stages on Customer;
- store medical eligibility on Customer;
- store detailed clinical records unnecessarily;
- hardcode applicant-owned-vehicle requirements into Customer;
- reuse driving-school fleet `Vehicle` for future applicant-owned vehicles;
- store profile images as base64/blob fields on Customer when file/object storage is available;
- overwrite the same stored image object when the Customer changes their photo;
- make historical applications read the live Customer photo dynamically;
- create ApplicantSnapshot before LicenceApplication exists;
- implement medical, written tests, learner permits, training, practical tests, or licence issuance in this chunk.

---

# 41. Recommended Implementation Order

## Chunk 9A — Customer Core

Implement:

1. `Customer` entity.
2. Tenant ownership.
3. `registeredBranchId`.
4. Customer number generation.
5. Personal/contact/address fields.
6. Optional NIC.
7. Optional passport.
8. Require at least one of NIC/passport.
9. NIC normalization.
10. Passport normalization.
11. Tenant-scoped NIC uniqueness.
12. Tenant-scoped passport uniqueness.
13. `ACTIVE / INACTIVE`.
14. `requiresSpecialDrivingAssessment` or equivalent.
15. `CustomerDrivingCondition` / equivalent domain model.
16. Exact NIC/passport lookup.
17. General customer search.
18. Pagination/filtering.
19. Get customer profile.
20. Optional `profilePhotoFileId` / current profile-photo relationship.
21. Secure set/replace/remove current profile photo using existing file-storage infrastructure where available.
22. Create/update/deactivate/reactivate.
23. TenantAccess enforcement.
24. Trusted branch context.
25. RBAC.
26. Audit, including profile-photo changes.
27. Tenant-isolation, duplicate, and profile-photo security tests.

---

# 42. Chunk 9B — File Storage Foundation and Customer Profile Photo

After Customer Core is stable, implement separately:

1. Secure private object storage (S3) behind a storage abstraction.
2. Immutable stored-file records (a replaced file is never overwritten).
3. Upload validation (MIME type, size, file signature).
4. Short-lived signed access after tenant and permission checks.
5. Reference-aware deletion (a referenced file can never be deleted).
6. Customer current profile photo: set, replace, remove, view.
7. RBAC, audit and tenant isolation for all of the above.

Do not implement customer documents. Application documents (checklist with
collected status + optional scans) are built with the licence-application
chunks and reuse this storage foundation.

The Customer profile photograph is not an application document. It is the
Customer's current image/file reference. A future `ApplicantSnapshot` will
preserve the immutable photo reference used by each LicenceApplication.

---

# 43. Explicitly Out of Scope

Do not implement in this feature:

```text
LicenceApplication
ApplicantSnapshot
ApplicationVehicleClass
MedicalAssessment
WrittenTest
WrittenTestAttempt
LearnerPermit
TrainingPlan
TrainingSession
PracticalTest
PracticalTestAttempt
DrivingLicence
LicenceClass
CustomerVehicle / ApplicantVehicle
special-trial vehicle rules
DMT eligibility engine
```

Those belong to later chunks.

---

# 44. End-State Domain

After Chunk 9A, the model should conceptually support:

```text
Tenant
   │
   └── Customer
         │
         ├── Identity
         │     ├── NIC?
         │     └── Passport?
         │
         ├── Contact / Address
         │
         ├── Current Profile Photo
         │
         ├── Registered Branch
         │
         ├── Driving-related needs
         │     └── CustomerDrivingCondition[]
         │
         └── Status
```

Later:

```text
Customer
   │
   ├── CustomerVehicle[]
   │
   └── LicenceApplication[]
          │
          ├── ApplicantSnapshot
          ├── ApplicationDocument[]  (collected status + optional scan)
          ├── MedicalAssessment
          ├── application eligibility / restrictions
          └── special trial vehicle requirements
```

The key architecture rules are:

```text
Customer
= reusable tenant-level person

registeredBranchId
= registration origin, not permanent ownership

NIC / Passport
= flexible identity, at least one required

Customer profile photo
= current reusable image reference

ApplicantSnapshot profile photo
= immutable application-time photo reference used by the future application ID

CustomerDrivingCondition
= minimal indication of special driving needs

MedicalAssessment
= future application-specific eligibility source of truth

CustomerVehicle
= future applicant-owned/adapted vehicle, separate from driving-school fleet
```
