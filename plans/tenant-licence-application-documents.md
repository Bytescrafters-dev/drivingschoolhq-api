# Frontend plan — Tenant: Licence Application Documents (Chunk 9E)

Covers an application's document checklist: marking documents collected, optional scans, extra
items and history.

Read with `plans/tenant-licence-application-core.md` (application endpoints, branch rules).

---

## 1. Concepts

- **Checklist:** created with the draft from its pinned configuration: one item per configured
  document (identity document, birth certificate, medical certificate, existing licence,
  passport-size photographs… depending on the type). Labels and instructions are the
  configuration's at that time and never change afterwards.
- **Collected** is the business fact: who marked it, when, an optional note. Schools keep the
  paper; that's enough.
- **A scan is optional evidence.** Uploading a scan does **not** mark the item collected, and
  unmarking does **not** remove the scan. Show both independently.
- **Nothing is blocked by documents.** Activation and every other action ignore the checklist.
  "Required" means "the school should collect it", not "the system will stop you".
- **Extra items:** staff can add an optional item for this application only (e.g. "Police
  report"), and archive it with a reason. Configured items can't be removed.
- **History:** every change (added, collected, uncollected, scan attached, scan removed, removed)
  is kept per item.
- **Closed applications are read-only.**

### Permissions

| Action | Permission |
|---|---|
| See the checklist and history | `APPLICATIONS_VIEW` (everyone) |
| Mark/unmark, attach/remove scans, add/remove extra items | `APPLICATIONS_MANAGE` |
| Open a scan | `APPLICATIONS_MANAGE` (identity documents are sensitive: instructors and accountants see the checklist but not scans) |

Routes use the application's own branch (core doc §4.2): `404 APPLICATION_NOT_FOUND` when not
accessible, `409 BRANCH_CLOSED` for changes in a closed branch, `409
INVALID_APPLICATION_TRANSITION` for changes on a closed application.

---

## 2. Checklist

`GET /tenant/licence-applications/:id/documents`

```ts
{
  progress: {
    required: number; requiredCollected: number;   // from collection only
    optional: number; optionalCollected: number;
    withFile: number;                              // scans attached (informational)
  };
  items: Document[];     // current items, configuration order, extra items last
  removed: Document[];   // archived extra items
}

Document = {
  id: string;
  source: 'CONFIGURED' | 'EXTRA';
  documentType: { id; code } | null;    // null for extra items
  label: string; instructions: string | null;
  isRequired: boolean;
  collected: { at: string; by: { id; fullName }; notes: string | null } | null;
  // Without APPLICATIONS_MANAGE only { attachedAt } (file names can carry identity numbers),
  // and history items have no fileId.
  file: { fileId; fileName; contentType; sizeBytes; attachedAt; attachedBy: { id; fullName } } | null;
  addedBy: { id; fullName } | null;     // extra items
  removed: { at; by: { id; fullName }; reason } | null;
  history: { id; kind: 'ADDED' | 'COLLECTED' | 'UNCOLLECTED' | 'FILE_ATTACHED' | 'FILE_REMOVED' | 'REMOVED';
             fileId: string | null; notes: string | null; actor: { id; fullName }; createdAt }[];
}
```

- **Progress bar:** "Required documents: 2 of 3 collected". Don't count scans as collected.
- Every write below returns this same shape (`200`, or `201` for adding an item).

---

## 3. Mark collected / not collected

`PATCH /tenant/licence-applications/:id/documents/:documentId/collection`

- `{ "collected": true, "notes": "Original NIC sighted" }` (notes optional, ≤ 500).
- `{ "collected": false, "reason": "Marked on the wrong application" }`: **reason required**
  (`400 REASON_REQUIRED` / `VALIDATION_FAILED`).
- Sending the current state again changes nothing: who, when and the note stay those of the
  actual collection. To correct a note, unmark (with a reason) and mark again.
- `409 DOCUMENT_REMOVED`: the extra item was archived. `404 APPLICATION_DOCUMENT_NOT_FOUND`.

---

## 4. Scans (optional)

1. **Upload intent:** `POST /tenant/files/uploads` with
   `{ "purpose": "APPLICATION_DOCUMENT", "contentType": "application/pdf" | "image/jpeg" | "image/png", "sizeBytes": n, "fileName": "nic.pdf" }`
   (max 10 MB; same flow as the customer photo). Upload the bytes directly with the returned
   presigned POST.
2. **Attach:** `PUT /tenant/licence-applications/:id/documents/:documentId/file` with
   `{ "fileId": "<from step 1>" }`. Attaching again with a new upload **replaces** the scan; the
   previous one stays in the history.
3. **Remove:** `DELETE /tenant/licence-applications/:id/documents/:documentId/file` (no body).
   The item stays collected if it was.
4. **View:** `GET /tenant/licence-applications/:id/documents/:documentId/file` →
   `{ url, expiresAt }`: a short-lived link that opens inline (image/PDF preview). Open it at
   once; request a new one after it expires; **never store it**. Each view is audited.

- **A multi-page or front-and-back document:** upload one PDF.
- **Errors:**

| Status | Code | When |
|---|---|---|
| 409 | `FILE_NOT_UPLOADED` | attach before the bytes were uploaded |
| 400 | `FILE_TYPE_MISMATCH` | the content isn't what the type says (e.g. a JPEG named .pdf) |
| 400 | `FILE_TYPE_NOT_ALLOWED`, `FILE_TOO_LARGE` | at upload intent |
| 409 | `FILE_ALREADY_USED` | each upload can be attached once |
| 404 | `FILE_NOT_FOUND` | wrong purpose (e.g. a customer-photo upload) or another school's file |
| 404 | `DOCUMENT_FILE_NOT_SET` | viewing an item without a scan |
| 409 | `DOCUMENT_FILE_NOT_SET` | removing a scan that isn't there |

---

## 5. Extra items

- **Add:** `POST /tenant/licence-applications/:id/documents` with
  `{ "label": "Police report", "instructions": "For the lost licence" }` (label 1–200,
  instructions ≤ 2000) → `201`. Always optional.
- **Remove:** `POST /tenant/licence-applications/:id/documents/:documentId/archive` with
  `{ "reason": "Not needed after all" }` (required) → `200`. It moves to `removed`, keeping its history
  and scan. Configured items → `409 DOCUMENT_NOT_REMOVABLE`.

---

## 6. Suggested UI

- **Application detail → "Documents" tab:** progress bar, then one row per item: label (with a
  "Required"/"Optional" tag and instructions on hover), a "Collected" toggle (asking for a reason
  when switching off), the scan area ("Upload" / file name with "View", "Replace", "Remove"), and a
  history drawer.
- **"Add document"** button for extra items; removed items under a collapsed "Removed" section.
- Hide upload/view/change controls for users without `APPLICATIONS_MANAGE`, and all controls on
  closed applications.
