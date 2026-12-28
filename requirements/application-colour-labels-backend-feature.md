# Licence Application — Colour Labels

## 1. Objective

Introduce lightweight, multi-select colour labels on existing licence applications in DrivingSchoolHQ.

Driving schools can use colours to organise applications according to their own internal conventions (for example, green for family and friends). The platform must not assign business meaning to any colour.

This is a small enhancement to the existing licence application module, not a new domain or workflow.

## 2. Scope and agreed decisions

- Support exactly five colours: red, green, blue, purple and yellow.
- An application can have zero, one or multiple colours, up to all five.
- Staff can select and deselect colours independently.
- Save each selection immediately, without a confirmation dialog or a separate save action.
- Show the selected colours as consecutive small bars below the registration/application number in the Applications View list.
- Allow the list to be filtered by one or more colours.
- Store the colour array directly on the licence application.
- Each driving school determines what the colours mean internally. Do not implement configurable label names, custom colours, or a separate label management module.
- Labels are organisational metadata only. They must not affect application status, eligibility, stages, financial records, training, test results, permit issuance or licence issuance.
- Allow authorised staff to update labels on both open and finalized applications, including completed and abandoned applications. This is a narrow metadata-only exception to finalized application immutability; it must not reopen the application or modify historical business data.

## 3. Instructions for the backend-dev agent

- Read the root project instructions and inspect the existing licence application implementation before making changes.
- Follow the existing NestJS module, controller, service, repository, dependency injection, DTO, error handling and audit conventions.
- Apply the relevant backend architecture, Prisma repository, multi-tenancy/security, driving-school domain, testing and verification skills.
- Reuse existing licence application repositories, permissions, list query DTOs, pagination and scope resolution. Do not introduce a new module, label repository or generalized tagging framework.
- Names and API paths in this specification are illustrative. Adapt them to the actual codebase without changing the agreed behaviour.
- Review the changes and execute relevant verification before claiming completion.

## 4. Persistence

Extend the existing licence application Prisma model with an enum array.

Suggested schema adaptation (not a replacement for the existing model):

```prisma
enum ApplicationColorLabel {
  RED
  GREEN
  BLUE
  PURPLE
  YELLOW
}

model LicenceApplication {
  // Existing fields and relations remain unchanged.
  labels ApplicationColorLabel[] @default([])
}
```

- Use a non-null PostgreSQL scalar enum array.
- Existing applications must have an empty array after migration. New applications default to an empty array.
- A colour must appear at most once in an application's array.
- Canonical display order: RED, GREEN, BLUE, PURPLE, YELLOW.
- An empty array is valid and means the application has no colour labels.
- Preserve historical applications and all existing fields.
- Do not create a label table, join table, tenant-specific colour catalogue, or customer-level labels.
- Use an additive migration. Review the generated migration against the existing database.
- Consider query indexing only if the existing application volume or query plans justify it; do not overengineer this initial implementation.

## 5. Update labels

### 5.1 Endpoint

Suggested tenant endpoint:

```http
PATCH /tenant/licence-applications/:applicationId/labels
```

Example request to select red:

```json
{
  "color": "RED",
  "selected": true
}
```

Example request to deselect red:

```json
{
  "color": "RED",
  "selected": false
}
```

Example response (use the existing response envelope, if any):

```json
{
  "labels": ["GREEN", "BLUE"]
}
```

Return the complete authoritative label array in canonical order after each successful operation.

### 5.2 Business rules

- Validate that the application exists within the actor's authorised scope.
- Validate that color is one of the five enum values and selected is an explicit boolean. Reject invalid or missing values and unexpected writable fields according to the project's validation conventions.
- If selected is true, ensure the requested colour is present exactly once.
- If selected is false, ensure the requested colour is absent.
- Selecting a colour that already exists or removing an absent colour is a successful no-op.
- Removing the last colour leaves an empty array.
- Do not modify other colours when applying an individual selection.
- Do not use a server-side blind toggle: retrying an identical request must not reverse the intended change.
- Do not accept a stale whole-array replacement in the ordinary toggle flow.
- Return labels on normal application detail and list responses as well, including for applications without labels.

### 5.3 Concurrent updates

Make the read/modify/write behaviour safe when multiple users or fast successive clicks modify labels.

For example, if two authorised staff members concurrently select RED and BLUE on an initially unlabelled application, both colours must be retained.

Use an atomic database update or the project's existing concurrency-safe transaction/locking strategy. If implementing optimistic concurrency, retry or report conflicts according to existing conventions. An ordinary transaction containing an unprotected read followed by an array replacement is not sufficient.

Concurrent requests for the same colour may be resolved by the order in which the desired-state updates are applied. Ensure the returned array represents the operation's resulting state.

## 6. Application list and filtering

Extend the existing Applications View list API and query DTO rather than creating a separate labelled-applications endpoint.

Suggested request:

```http
GET /tenant/licence-applications?labels=RED,BLUE
```

- Support zero, one or multiple selected filter colours.
- Use OR matching: return applications containing **at least one** of the selected colours.
- For example, filtering by RED and BLUE includes red-only, blue-only and red-plus-blue applications.
- Do not require the application to contain every selected colour.
- An omitted or empty filter means no colour restriction and includes unlabelled applications.
- Reject unsupported colours and validate the filter according to existing query conventions.
- Deduplicate repeated valid filter values, or reject them consistently with existing DTO conventions.
- Combine the colour filter with existing tenant/branch restrictions, search, status, date and other list filters.
- Apply filtering in the database before pagination and total-count calculation. Prisma's scalar-list hasSome operator is suitable for non-empty OR filters.
- Include labels in each list item and keep existing list ordering and response shape compatible.
- Do not perform client-side filtering over only the current page of results.
- No separate AND-matching option or unlabelled-only filter is required for this version.

## 7. Permissions, tenant isolation and audit

- Only an authenticated and authorised tenant staff actor may update labels.
- Reuse the existing licence application management permission, or the equivalent role/permission policy in the repository. Do not grant all staff write access merely because they can view an application.
- Follow the existing TenantAccess enforcement and branch context (X-Branch-Id) policies. Resolve scope through the authenticated actor and authorised branch assignments, not untrusted body fields.
- Prevent cross-tenant and unauthorised cross-branch reads, mutations and filtering. Do not expose another tenant's application or its labels through error messages.
- If finalized applications normally reject updates, make only this explicit label operation exempt from that lifecycle guard. Keep authentication, permissions, tenant/branch access and all other protections in force.
- Do not permit changes to stages, requested classes, package prices, payments, timestamps recording official completion, issued licence snapshots or any other finalized business record via this endpoint. Normal technical update metadata may follow existing conventions.
- Follow existing application audit conventions for actual label changes, recording the actor, application, changed colour and desired state (or before/after labels) and timestamp as appropriate.
- Avoid duplicate change events for idempotent no-ops. Do not introduce a dedicated label-history system for this feature.

## 8. Frontend integration contract

The backend should support the following behaviour. Frontend implementation belongs to the tenant Next.js application, not the backend.

### 8.1 Application header

- Show five selectable colour controls within the common application header so the controls remain available across application tabs.
- Present colours in the fixed order: Red, Green, Blue, Purple, Yellow.
- Indicate selected state with a checkmark or equivalent clear visual state.
- Staff can select or deselect any colour independently, with no confirmation dialog.
- Save immediately using the individual-colour endpoint.
- Provide accessible names and keyboard interaction. Do not rely on colour alone to identify selection.
- On API failure, reconcile with the last confirmed server state or refetch and show an error toast.
- Prevent stale responses or optimistic rollback from overwriting subsequent successful selections. Serialize or otherwise correctly reconcile rapid mutations.

### 8.2 Applications View

Display a small row of consecutive colour bars immediately below the existing registration/application number.

Examples:

| Selected labels | Bars (in display order) |
| --- | --- |
| None | No bars |
| BLUE | Blue |
| RED, GREEN, BLUE | Red, green, blue |
| All five | Red, green, blue, purple, yellow |

- Use one bar per selected colour. Do not render placeholders for unselected colours.
- Keep the existing registration number column; no new label column is required.
- Make each colour distinguishable and provide an accessible text description.
- Labels have no built-in meaning: red is not automatically a warning, and green is not automatically a pass.

### 8.3 List filters and data layer

- Provide a multi-select colour filter in the existing Applications View filters.
- Store filter selections in URL search parameters, following existing list-page conventions. Reset pagination when the filter changes.
- Use existing domain hooks under hooks/, shared API types under types/, and TanStack Query for reads and mutations.
- Include the label filter in list query keys and invalidate/update affected application detail and list caches after mutations.
- Send requests through the existing Next.js BFF at /api/proxy/tenant/...; do not call the backend directly from browser components or expose authentication tokens.
- Preserve the existing user interface and feature structure. No new sidebar navigation is needed.

## 9. Out of scope

- Custom label names, tenant-specific label definitions, additional colours or label usage rules.
- Labels on customers, individual vehicle classes, training sessions or other entities.
- Bulk labelling operations.
- Colour-based automated actions, status transitions, payment restrictions, alerts or notifications.
- Label-specific reporting or analytics.
- Separate label administration screen or storage.
- Any changes to existing driving school regulatory requirements or financial workflows.

## 10. Testing and acceptance criteria

### Persistence and API

- [ ] Migration is additive and existing applications receive an empty label array.
- [ ] New applications default to no labels.
- [ ] Authorised staff can add one or multiple colours, remove one colour without affecting others and remove the last colour.
- [ ] All five colours are supported and returned in the agreed order.
- [ ] Repeated selection or deselection is idempotent and never creates duplicates.
- [ ] Invalid colours, missing fields and non-boolean selection values are rejected.
- [ ] Concurrent changes to different colours retain both changes.
- [ ] Detail and list responses contain the authoritative array, including an empty array when unlabelled.

### Filtering

- [ ] A single selected colour returns matching applications.
- [ ] Multiple selected colours use OR semantics, including applications with either or both colours.
- [ ] Empty or omitted filters return all applications otherwise available to the actor, including unlabelled applications.
- [ ] Combined search, status, branch and colour filters work together.
- [ ] Pagination and total counts reflect filtered results.
- [ ] Invalid filter colours are rejected.

### Security and domain integrity

- [ ] Unauthenticated and unauthorised writes are denied.
- [ ] Tenant and branch isolation are enforced for reads and mutations.
- [ ] Existing tenant access restrictions remain effective.
- [ ] Authorised staff can label completed and abandoned applications without changing their historical business state.
- [ ] The label endpoint cannot modify unrelated application properties.
- [ ] Actual changes follow existing audit conventions; repeated no-op requests do not create duplicate change events.
- [ ] Labels have no effect on application eligibility, stage progression, training, tests, payments, settlement or licence issuance.

## 11. Suggested implementation order

1. Inspect current schema, application read/list projections, permissions, branch scoping and terminal-state guards.
2. Add the enum, scalar array and migration.
3. Extend shared backend DTOs and application response projections.
4. Implement the concurrency-safe repository mutation, scoped service and controller endpoint.
5. Extend list filtering, query validation and count logic.
6. Add audit integration and automated tests.
7. Review tenant isolation, concurrent updates and the finalized-application exception.
8. Execute relevant repository/project verification (including Prisma validation/generation, tests, lint, type checking and build where configured).
9. Report the changed files, migration, final API contract, actual verification results and any unresolved issues for the frontend-dev agent.

Keep the implementation small and consistent with the existing architecture. Do not introduce unrelated refactoring or a general-purpose labelling system.
