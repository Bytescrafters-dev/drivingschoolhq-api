# Vehicle Fleet Modification — DMT Training Vehicle Certificate

## Backend implementation brief for `backend-dev`

**Project:** DrivingSchoolHQ — NestJS + Prisma multi-tenant backend.  
**Type:** Small modification to the existing vehicle fleet module, before Chunk 17.  
**Objective:** Record the DMT training-vehicle fitness certificate of school-managed fleet vehicles, preserve renewal history and expose certificate dates/statuses for future reminders.  
**Scope:** Record management and read-only expiry monitoring only. No operational enforcement.

---

## 1. Implementation instructions

- Read the repository's root `AGENT.md` / `CLAUDE.md` and relevant skills before making changes.
- Inspect the existing vehicle fleet, revenue licence record, tenant/branch authorization and audit implementation. Follow its controller/service/repository, Prisma migration, DTO validation, errors and pagination conventions.
- Reuse `backend-architecture`, `prisma-repositories`, `multi-tenancy-security`, `driving-school-domain`, `backend-testing` and `backend-verification` as applicable.
- Prefer the existing vehicle compliance/revenue licence record pattern. If a suitable generic typed compliance model already exists, add a new type to it; otherwise add a small child record. Do not restructure completed fleet modules or duplicate existing infrastructure.
- Model, endpoint and enum names in this brief are illustrative; adapt to the actual codebase. Use the architecture-reviewer subagent where changes warrant independent review.
- This is a backend implementation brief with a frontend integration contract, not a request to implement the frontend, notification service or accounting module.

## 2. Final approved decisions

| Area | Decision |
| --- | --- |
| Scope | Record the DMT Training Vehicle Certificate for a vehicle managed in the school fleet |
| Ownership | Certificate belongs to the physical vehicle; its owning branch is responsible for managing the records |
| Certificate number | Optional if not provided on the actual certificate |
| Issued date, expiry date | Mandatory, based on actual document |
| Inspection date and notes | Optional |
| Renewals | Preserve historical records; allow recording renewals before existing validity expires |
| Soft copies | **Do not store or upload certificate scans, photos, PDFs, file keys or attachment metadata** |
| Expiry status | Derived dynamically from recorded dates |
| Existing vehicles | May have no certificate records; display Not recorded, not Expired |
| Practical training | **No integration or new certificate gating/validation in scheduling or execution** |
| Official practical test | **No integration or new certificate gating/validation** |
| Inter-branch lending | No new certificate record, validation, handover or verification workflow |
| External rentals | No certificate-recording requirement and no change to rental module |
| Notifications | Deferred; expose dates/status for later consumption |
| Certificate expenses | Deferred to financial management |
| Navigation | Extend existing vehicle detail/list; no standalone module/sidebar |

DrivingSchoolHQ records information supplied by the driving school. The software does not determine regulatory authorization to use a vehicle, certify the vehicle, authorize operation with expired/missing evidence, or enforce the school's real-world compliance obligations. The school remains responsible for lawful use.

**Important:** This scope supersedes the earlier proposal to add certificate checks to practical training. Do not introduce any new operational guard, warning acknowledgement, or workflow dependency into training, examinations, vehicle allocation or rental commands.

## 3. Terminology and validity

Use **DMT Training Vehicle Certificate** as the product label. The 2015 Motor Traffic (Driving Schools, Driving Instructors and Assistant Driving Instructors) Regulations refer to DMT-approved fitness certification for training vehicles (regulations 6(g) and 21).

Reference for context: [Gazette Extraordinary No. 1939/4, 2 November 2015](https://documents.gov.lk/view/extra-gazettes/2015/11/1939-04_E.pdf).

The product owner reports that schools receive certificates with annual validity in practice. The published regulation also describes periodic certification at the interval specified therein or by the relevant authority. Do **not** hardcode a one-year or six-month duration or infer a certificate expiry date. Store the issue/expiry dates actually provided by DMT. A future reporting threshold is an internal reminder setting, not a legal grace period.

## 4. Persistence model

### 4.1 Preferred approach

If an existing typed vehicle compliance record supports independent dates and renewal history, introduce a type such as:

```ts
DMT_TRAINING_VEHICLE_CERTIFICATE
```

Keep revenue licence records independent; adding this type must not change their existing behaviour, validation or status.

Otherwise a minimal conceptual entity:

```ts
VehicleTrainingCertificate {
  id
  tenantId
  vehicleId
  certificateNumber?
  inspectionDate?
  issuedDate
  expiryDate
  notes?
  recordedByUserId
  recordedAt
  createdAt
  updatedAt
  // Reuse existing revision/audit mechanism if needed
}
```

- One vehicle has zero or many certificate records.
- Use the existing physical vehicle identity, not rental or branch allocation identity. Owning branch is derived through the vehicle relationship; avoid duplicating mutable branch ownership unless established schema convention requires an immutable operational attribution.
- Resolve tenant and vehicle from trusted authenticated scope and parent relation. Derive recordedByUserId and recording timestamps on the backend.
- Use existing date-only storage conventions and local business date (Asia/Colombo or established equivalent). Avoid interpreting a calendar date as a browser-timezone-dependent timestamp.
- Do not introduce attachment columns, upload endpoints, storage objects or file relations for this type.
- Use existing archiving/restriction-of-deletion policy so historical certificate history is preserved. Do not delete a certificate when a new one is recorded.
- Index vehicle/tenant and issue/expiry dates as appropriate for history and expiry queries. Keep migration additive and do not fabricate records for existing vehicles.

### 4.2 Validation

- Certificate reference/number optional; if supplied, trim and validate bounded nonblank text. Do not require a fabricated number or a globally unique numbering format; the same official reference may be renewed or corrected.
- Require valid issuedDate and expiryDate. Expiry must not precede issue; validate inspectionDate consistency with issuedDate where date is supplied and existing domain permits. Allow recording genuine historical expired records and bona fide future-effective renewals without assuming official approval.
- Optional bounded notes.
- Reject cross-tenant IDs, inaccessible/non-owned branch mutations and unsupported document/file fields.
- Do not trust client-supplied status, days remaining, tenant, branch, actor or recording timestamp.
- Do not enforce certificate dates/number as mandatory vehicle registration fields. Existing vehicles with no certificate remain valid fleet records.

## 5. Certificate records, renewal and correction

### 5.1 Record certificate

Authorized staff of the vehicle's owning branch records the actual certificate details. Creation of a certificate record is independent from vehicle registration, renting, maintenance, training or examination activity.

Example:

```json
{
  "certificateNumber": "DMT-002485",
  "inspectionDate": "2026-01-05",
  "issuedDate": "2026-01-10",
  "expiryDate": "2027-01-09",
  "notes": "Training vehicle certificate renewal recorded"
}
```

The date values are illustrative only.

### 5.2 Renewal history

- Record a renewal as a new certificate row rather than overwriting prior issue/expiry dates.
- Preserve certificate number, dates, notes and authenticated recording attribution for prior records.
- Permit early renewal entry. An unexpired existing certificate must remain visible and effective for its recorded period if the newer certificate is future-effective. Do not mark the vehicle expired just because a future certificate has been recorded.
- Do not prohibit overlap of recorded validity intervals merely because a renewal was issued before the earlier record expired. Respect explicit supersession where the actual evidence/established record model supports it.
- Derive the effective record for a specified date from valid recorded intervals; where multiple overlap, use a deterministic newest effective record (e.g. most recent issuedDate with stable recording-time/ID tie-break), or established explicit supersession. Preserve all source records. This is a record-selection convention, not an assertion that DMT approved multiple simultaneous certificates.
- Handle accidental duplicate submissions with existing idempotency/concurrency patterns; never generate repeat renewal records from network retries.

### 5.3 Corrections

- Genuine data entry correction is distinct from renewal. Reuse existing authorized audited correction semantics with reason, prior/new values, actor and timestamp.
- Do not overwrite prior certificates to disguise renewal or falsify historical dates. If a record was entered erroneously, use the existing privileged void/correction/archive approach where applicable; retain audit history and exclude invalidated record from current status.
- Ensure correction and renewal operations cannot silently lose data under concurrent writes.
- No ordinary hard delete of certificate history. Respect existing privacy/authorized retention policies for genuine deletion obligations.

## 6. Derived status and future reminder foundation

Expose current recorded certificate status through existing fleet detail/list projection. Status is descriptive of recorded information only, not legal clearance for vehicle operation.

Use date-only local business date as the evaluation date. Suggested display threshold: 30 calendar days (internal reminder window only; follow existing revenue licence expiry threshold if one exists).

| Status | Meaning |
| --- | --- |
| NOT_RECORDED | No usable certificate history |
| UPCOMING | No presently effective certificate and a recorded future-effective certificate; expose expired history separately if present |
| VALID | Effective certificate expiry beyond the reminder window |
| EXPIRING_SOON | Effective certificate expiry falls within reminder window |
| EXPIRED | No effective certificate and past certificate history (if an upcoming renewal is recorded, expose that separately) |

Recommended date semantics: treat recorded expiryDate as the last valid calendar date for display, unless existing authoritative revenue-licence date semantics differ. The record is expired the next calendar day. On expiry date itself, daysUntilExpiry = 0; expiring-soon warning still applies. Confirm consistent date handling with existing code; do not invent a legal grace period.

- Prefer the effective certificate for current status. Also expose the next scheduled/future-effective record if available. With expired history plus upcoming coverage, return EXPIRED/UPCOMING according to existing UI summary convention, but clearly distinguish the uncovered current date and upcoming issue date. Never display VALID if no interval covers today.
- Provide current certificate summary (or null), latest historical record as needed, upcoming record as needed, expiry date and days until expiry. Return a stable, paginated history ordered by issue/record date.
- Expose scope-limited expiry filters or a reusable read query for missing records, expired records and expiry within configurable date range. Adapt to current vehicle list/filter patterns; no unbounded fleet scans in ordinary reads.
- Use query-time date arithmetic; status must change as calendar dates pass without a job or database status mutation. Do not schedule cron/BullMQ, send SMS/email/WhatsApp, or implement notification preferences now.
- No computed expiry/status should be consumed as a new hard or soft guard in non-certificate workflows.

## 7. Branch ownership and authorization

- Only appropriate authorized staff with fleet/certificate read/write permissions and valid tenant + owning branch scope may manage records. Reuse existing permissions; add minimal granular permission only if current patterns require it.
- Validate tenant access and X-Branch-Id using current guards; validate vehicle and nested certificate association. A certificate ID alone cannot authorize access to another vehicle/branch. Reuse trusted vehicle lookup.
- No new borrower-specific certificate permissions, access grants, certificate copy, renewal handover or inspection verification process for inter-branch lending. Existing vehicle read scopes remain unchanged; ensure the new feature does not inadvertently broaden scope.
- External rentals remain unchanged. Do not create a permanent vehicle record for an external rented vehicle to require certificate data.
- Existing rental, handover/return, maintenance, odometer, vehicle creation, class/availability and plan-limit rules remain unchanged.
- Audit certificate recorded, renewed, corrected or voided events through existing audit service; actor and time server-derived.
- Do not store extra sensitive documents or new payment/expense transactions.

## 8. Suggested API and frontend contract

Follow existing fleet resource path conventions rather than introduce duplicate routes. Conceptual:

```http
GET  /tenant/vehicles/:vehicleId/training-certificates
POST /tenant/vehicles/:vehicleId/training-certificates
POST /tenant/vehicles/:vehicleId/training-certificates/:certificateId/correct
```

Use existing correction route patterns if available. Recording and renewal can use the same create-record command. Extend existing vehicle list/detail DTO with a small optional certificate summary:

```json
{
  "trainingVehicleCertificate": {
    "status": "EXPIRING_SOON",
    "currentCertificate": {
      "id": "certificate-id",
      "certificateNumber": "DMT-002485",
      "issuedDate": "2026-01-10",
      "expiryDate": "2027-01-09"
    },
    "daysUntilExpiry": 13,
    "upcomingCertificate": null
  }
}
```

Illustrative response evaluated on 2026-12-27; actual status/count derived on backend.

- Reuse existing vehicle details UI and revenue licence record interaction patterns. Display certificate summary, expiry status, metadata and renewal history; offer record/renew/correction actions as permitted. No standalone sidebar or separate new fleet workflow.
- Keep the revenue licence section independent, using its existing contract and functionality.
- No upload section, file ID, S3 presigned URL, image/PDF preview or document attachment field in new forms/DTOs.
- Existing Next.js tenant frontend consumes via BFF `/api/proxy/tenant/...` and domain hooks under `hooks/`. Follow query invalidation, shared types, shadcn/ui and permission patterns. Invalidate vehicle detail/history and affected list summary on certificate record/correction.
- Status badges are informational. Do not change practical training, official test, rental or branch lending screens/validation or expose any new certificate warning acknowledgement.

## 9. Verification and acceptance criteria

- [ ] Migration additive; existing fleet vehicles and revenue licence records unaffected, no fabricated certificate rows. Missing record displays NOT_RECORDED.
- [ ] Authorized staff can record a certificate against a vehicle they manage, with optional number, inspection date and notes, mandatory issue/expiry dates and server-derived actor/time.
- [ ] No certificate scan or file metadata storage. No upload endpoint or required attachment.
- [ ] Reject invalid dates, inaccessible vehicle/branch/tenant and forged actor/status fields. Same-tenant unauthorized mutations also blocked.
- [ ] Renewal creates new row, previous certificate details remain accessible and auditable. Early renewal/future-effective certificate does not incorrectly replace current active evidence.
- [ ] Historical expired certificate can be recorded. Overlapping date intervals are handled deterministically without deleting records or inventing validity.
- [ ] Dynamic status and expiry day boundaries in established business timezone tested: missing, future, valid, expiring soon including day zero, expired; no certificate valid where interval does not cover date.
- [ ] History pagination and expiry summary/filter work. Future reminder consumer can identify missing/expiring/expired records without an invented persisted status.
- [ ] Deduplicate retry/concurrent writes where existing idempotency policy supports; genuine corrections attributable and histories preserved.
- [ ] Certificate missing/expired **does not add any new blocking or warning requirement** to creating a vehicle, practical training scheduling/start/finish, official practical test recording, inter-branch lending, external rental or return.
- [ ] No external rental certificate record, borrower certificate workflow, expense entries, subscription counters or notifications introduced.
- [ ] Existing authorization, revenue licences, vehicle allocation/rental, odometer, maintenance, practical training and official examination regressions verified.
- [ ] Run actual applicable Prisma migration/validate/generate, tests, typecheck/lint/build and relevant review per project verification skill. Report commands/results and limitations; do not claim unexecuted checks passed.

## 10. Explicitly out of scope

- Certificate images, scans, PDFs, attachment records or cloud object storage.
- DMT integration, inspection scheduling or determining legal validity/fitness independently of the recorded information.
- Practical training/test integration, hard/soft operational enforcement, instructor acknowledgement or controlling vehicle availability by certificate.
- Inter-branch certification verification/transfer workflow and external rental certificate tracking.
- Renewal fee/expense accounting, automatic financial transactions.
- Automated notifications, cron jobs, reminder delivery, new dashboards and a separate compliance module.

## 11. Definition of done

Deliver the smallest extension consistent with the current vehicle fleet and revenue licence implementation: certificate persistence and history, scoped CRUD/renewal/correction according to project patterns, date-derived informational status and future reminder-ready API projections, migration, tests and frontend handoff. Report any schema/route assumptions and actual verification results.

**Product rule:** Record the training vehicle certificate and its renewal history, without storing soft copies or introducing any new restrictions on the driving school's existing operational workflows.
