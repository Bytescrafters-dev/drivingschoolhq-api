# Application Documents — Design Notes (for the licence-application chunks)

Status: implemented in Chunk 9E (2026-12-10) with the simplifications below.
Builds on the file-storage foundation from Chunk 9B (customer profile photo).

## As built (Chunk 9E)

Following the licence-application brief, the first version is simpler than
these notes:

- **Collection** is one fact per item (collected: who, when, optional note;
  unmarking needs a reason). No collection modes (§4) and no reference
  numbers or dates (§5).
- **One optional scan per item** (jpeg/png/pdf, 10 MB), purpose
  `APPLICATION_DOCUMENT`. No per-school upload switch (§7). Replaced and
  removed scans are kept (immutable files referenced by the item history).
- **Viewing scans** needs `APPLICATIONS_MANAGE` (§10), audited per view.
- **No gating** (§8): documents never block activation or other actions.
- **Extra items:** staff can add optional application-specific items and
  archive them (with a reason).
- **Not built:** reusing scans across applications (§7), links to
  MedicalAssessment/payment records (§6, later modules), physical file
  location (§9), retention policy (§11, needs a business/legal decision).

The rest of this document is the original direction.

## 1. Principle

Driving schools already collect and keep **hard copies**. The system's job is
to record **that** each required document was collected for an application.
Keeping a soft copy is **optional**.

```text
Source of truth   = collection status on the application checklist
Optional evidence = an uploaded scan (immutable stored file)
```

A school that never scans must be able to run the full workflow. A school
that wants soft copies can keep them.

Documents belong to the **licence application**, not to the customer. The
same document (e.g. NIC) may be collected again for a later application;
this is accepted — each application is its own record of what was checked.

## 2. Domain concepts

```text
DocumentRequirement        (configuration)
    what must be collected, for which application type / applicant

LicenceApplication
    └── ApplicationDocument[]   (one per required document on this application)
            ├── collection status: collected? who? when? how?
            ├── optional reference number / dates
            ├── optional note
            └── optional scan(s) → StoredFile (immutable)
```

## 3. Requirements are configuration, not code

The checklist shown when an application is created is generated from
`DocumentRequirement` configuration — never hardcoded in the frontend.

Requirements can depend on:

- application type (new licence, add class, renewal, …);
- the applicant (passport instead of NIC for foreign applicants;
  additional items when the customer has driving conditions);
- requested vehicle classes, where relevant.

Start with system defaults; allow per-tenant adjustments later.

The checklist is generated when the application is created. Later changes to
the configuration must not silently change existing applications.

## 4. What "collected" means — collection mode

In practice some documents are only **sighted and returned** (e.g. the
original NIC or passport), while others are **kept** (a photocopy, the
original medical certificate). Each requirement declares its mode so the
checkbox means the same thing in every school:

```text
ORIGINAL_SIGHTED   original checked and handed back
COPY_KEPT          photocopy kept in the school's file
ORIGINAL_KEPT      original kept (e.g. medical certificate)
```

Marking an item collected records:

- who marked it, and when;
- an optional note.

Unmarking is allowed but audited (who / when / reason). Collection history
must not be silently overwritten.

## 5. Reference numbers without scans

Optional structured fields capture useful data even when no file exists:

- document / certificate / receipt number;
- issue and expiry dates;
- note.

These are never mandatory just because the field exists.

## 6. Avoid duplicating domain records

Some checklist items correspond to domain records that own the business data:

| Checklist item          | Source of truth for its data |
|-------------------------|------------------------------|
| Medical certificate     | `MedicalAssessment` (certificate number, issue/expiry, outcome) |
| DMT payment receipt     | the relevant payment record |
| Learner permit          | `LearnerPermit` |

The `ApplicationDocument` records only that the paper was collected (and an
optional scan), and **links** to the domain record. It does not copy the
certificate or payment data.

## 7. Optional uploads

- Upload uses the 9B storage foundation: direct-to-S3 upload, attach-time
  verification (size, MIME type, file signature), immutable files, short-lived
  signed downloads after tenant and permission checks.
- A per-tenant setting (later possibly a plan feature with a storage limit)
  controls whether upload actions are offered. Schools that don't scan never
  see them.
- Uploading a scan never replaces the collected checkbox; collection status
  stays the business fact.
- Replacing a scan adds a new immutable file; the old one is kept while
  referenced.

### Reusing a previous scan without duplicating storage

Because stored files are immutable, a new application may offer
"reuse the NIC scan from application #N": the new `ApplicationDocument`
references the **same** `StoredFile`. The record is repeated; the file is not.
(Optional convenience; not required for the first version.)

## 8. Workflow gating

Stage transitions may require certain documents to be collected, e.g.:

```text
Cannot submit to DMT until NIC/passport, birth certificate and
medical certificate are marked collected.
```

These rules live in the central eligibility service and return structured
blockers listing the missing documents. They are based on **collection
status only**, never on whether a scan was uploaded.

## 9. Physical file location (optional)

Because the paper copy is the real record, an application may optionally
record where its physical file is kept (file number / shelf / branch), so
staff can find it.

## 10. Privacy, permissions and audit

- Scans of NIC, passport and birth certificates are sensitive: viewing scans
  needs a dedicated permission (not every role; e.g. instructors likely not).
- Audit: item marked collected / unmarked, scan attached / replaced,
  scan downloaded.
- No permanent public URLs; signed URLs expire after a few minutes.

## 11. Retention

Kept files cost little when images are resized before upload and old files
move to a cheaper S3 storage class (lifecycle rule). Keeping personal data
indefinitely is, however, a legal question under Sri Lanka's Personal Data
Protection Act (No. 9 of 2022): a retention policy (e.g. delete scans N years
after the application closes) needs a business/legal decision. The storage
design supports it because a referenced file can never be deleted.
