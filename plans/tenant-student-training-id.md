# Frontend plan — Tenant: Student Training ID (Chunk 9F)

Covers printing an application's **Student Training ID** card and finding an application by
scanning its QR (or typing the number printed on it).

Read with `plans/tenant-licence-application-core.md` (application endpoints, branch rules).

---

## 1. Concepts

- **The card identifies the application, not the customer.** Each application has its own card
  and QR; a later application for the same person gets a new one.
- **The QR is a lookup key, not a pass.** Scanning only finds the application; the person
  scanning still needs to be logged in, have the permission and work in that branch. It never
  starts training, records attendance or changes anything.
- **Any status can be printed and scanned**, drafts included. The scan result shows the status,
  so staff can see when a case is a draft, on hold or closed.
- **The QR never changes.** A reprint (e.g. after adding a class) shows the current classes with
  the same QR, so old cards keep working.
- **Not an official document.** Always print the title and disclaimer from the response.

### Permissions

| Action | Permission | Roles |
|---|---|---|
| Print (card data) | `STUDENT_ID_PRINT` | Owner, Admin, Branch Manager, Front Desk |
| Scan / look up by number | `APPLICATIONS_SCAN` | the same, plus Instructor |

Accountants have neither. Hide the buttons for users without the permission (`403
TENANT_PERMISSION_DENIED` otherwise).

---

## 2. Print: card data

`GET /tenant/licence-applications/:id/student-id`

Uses the application's own branch (`404 APPLICATION_NOT_FOUND` when not accessible). Works in a
suspended school (it's a read). **Every call is audited as a print**, so call it when the user
prints or opens the print preview, not on every page load.

```ts
{
  title: 'Student Training ID';
  disclaimer: 'For driving-school use only. Not a DMT driving licence or learner permit.';
  school: { displayName: string; dsCode: string };
  issuingBranch: { name: string };          // the application's branch
  applicant: { nameWithInitials: string; lastName: string; otherNames: string };
  photo: { url: string; expiresAt: string } | null;   // null until the snapshot has a photo
  applicationNumber: string;                // "LA-000123": print it as the manual fallback
  applicationType: { code: string; name: string };
  vehicleClasses: { code: string; name: string }[];   // current (not withdrawn) classes
  registeredAt: string;                     // label "Registered"
  activatedAt: string | null;               // label "Activated"; null for drafts
  qr: { payload: string };                  // e.g. "DSHQ1:3f2b8c1e-…"
}
```

- **Name and photo** come from the applicant snapshot, not the live customer profile. For a
  draft, use "Refresh applicant snapshot" first if the customer changed their details or photo.
- **QR:** encode `qr.payload` **exactly as given** with a standard QR library (e.g. `qrcode`),
  error correction M or higher, at least ~2.5 cm when printed. Don't build the payload yourself
  and don't add URLs.
- **Photo:** a short-lived link. Load it into the print view straight away; don't store it.
- **Never on the card:** NIC, passport, date of birth, address, phone (they aren't in the
  response).

### Suggested layout (credit-card size)

School name + branch, title, photo, name with initials, application number (large, readable),
classes, registered/activated date, QR, disclaimer in small print.

---

## 3. Scan / manual lookup

`POST /tenant/licence-applications/scan` with **X-Branch-Id** (the branch the user is working in).

Body, exactly one of:
- `{ "code": "<the QR text as read by the scanner>" }` (a bare identifier also works);
- `{ "applicationNumber": "LA-000123" }` (case-insensitive).

`200`:

```ts
{
  application: { id: string; applicationNumber: string; status: string;
                 applicationType: { code: string; name: string } };
  applicant: { nameWithInitials: string };
  photo: { url: string; expiresAt: string } | null;
  vehicleClasses: { code: string; name: string }[];
  branch: { name: string };
}
```

- **Show** the photo large next to the name so staff can confirm the person, plus the status
  badge. Link to the application detail with `application.id` (subject to normal permissions).
- **Closed branches:** cards of applications in a closed branch can be printed (for records) but
  not scanned, since nobody can work in a closed branch.
- **Only the working branch:** a card from another branch, or another school, is `404
  APPLICATION_NOT_FOUND` ("No application with this card in this branch"). Users who work in
  several branches switch branch and scan again.

| Status | Code | When |
|---|---|---|
| 400 | `SCAN_CODE_INVALID` | the QR isn't a Student Training ID (another product's QR) |
| 400 | `VALIDATION_FAILED` | both or neither field; number not like `LA-000123`; code too long |
| 400 | `BRANCH_REQUIRED` | no X-Branch-Id |
| 403 | `BRANCH_ACCESS_DENIED` | the user can't work in that branch |
| 403 | `TENANT_SUSPENDED` | the school is suspended |
| 404 | `APPLICATION_NOT_FOUND` | unknown, other branch or other school |
| 429 | — | more than 60 scans a minute by one user; wait and retry |

### Suggested UI

- A "Scan Student ID" button (camera scanner) with a "Type application number" fallback.
- Result card: photo, name, application number, type, classes, status badge, branch.
- Later (Chunk 11) the instructor flow adds "not suitable for training" checks and starting a
  session from the scan; nothing like that exists yet.
