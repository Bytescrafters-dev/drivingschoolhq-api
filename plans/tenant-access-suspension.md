# Tenant access: suspension and restore (chunk 9A-0)

Frontend contract for the **admin dashboard** (`drivingschoolhq-admin`) and the
**tenant dashboard** (`drivingschoolhq`).

## 1. What suspension means

| `accessStatus` | Tenant reads | Tenant changes |
|---|---|---|
| `ACTIVE` | ✓ | ✓ |
| `GRACE_PERIOD` | ✓ | ✓ (show a payment-due banner) |
| `SUSPENDED` | ✓ (read-only) | ✗ `403 TENANT_SUSPENDED` |

- Users stay signed in and can still sign in. Suspension never disables user accounts or signs anyone out.
- **Still allowed while suspended:**
  - `POST /tenant/auth/logout`;
  - `POST /tenant/auth/change-password`, including the temporary-password flow;
  - `PATCH /tenant/me/default-branch`, which is a personal preference.
- **Blocked:** every other tenant `POST`/`PATCH`/`PUT`/`DELETE`, including `PATCH /tenant/me`. It answers:
  ```json
  { "statusCode": 403, "code": "TENANT_SUSPENDED", "message": "Your school's access is suspended. …" }
  ```
- Closing a school is different: a closed school can't sign in at all.

## 2. Tenant dashboard

- Read `tenant.accessStatus` from `GET /tenant/auth/me`, which the login flow already loads.
- **When it's `SUSPENDED`:**
  - show a persistent banner: "Your school's access is suspended. You can view your data, but changes are blocked. Contact Driving School HQ support."
  - disable or hide create, edit and action buttons (read-only mode). Keep sign-out and change-password available.
- **When it's `GRACE_PERIOD`:** show a warning banner. Everything still works.
- **Global error handler:** on `403 TENANT_SUSPENDED`, refetch `/tenant/auth/me`, switch to read-only mode and show the banner. Access can change while someone is using the app.
- **Restore:** access returns immediately. The next `/me` (or a page reload) shows `ACTIVE`.

## 3. Admin dashboard

### Suspend
`POST /platform/tenants/:id/suspend`, which needs the `TENANT_ACCESS_MANAGE` permission (SUPER_ADMIN, OPERATIONS_ADMIN).

```json
{ "reason": "MANUAL_ADMIN_SUSPENSION", "note": "Contract review" }
```

| Field | Rules |
|---|---|
| `reason` | `MANUAL_ADMIN_SUSPENSION` · `SUBSCRIPTION_CANCELLED` · `COMPLIANCE` · `OTHER` |
| `note` | optional, 1–500 characters |

`PAYMENT_OVERDUE` exists but is reserved for billing. Sending it returns `400 VALIDATION_FAILED`, so don't offer it in the UI.

### Restore
`POST /platform/tenants/:id/restore-access` with an optional body `{ "note": "Resolved" }`, which needs the same permission.

### Responses
Both return the tenant details, like `GET /platform/tenants/:id`. The `access` field there now includes:

```json
"access": {
  "status": "SUSPENDED",
  "statusChangedAt": "2026-12-02T08:30:00.000Z",
  "suspensionReason": "MANUAL_ADMIN_SUSPENSION",
  "suspensionNote": "Contract review"
}
```

`suspensionReason` and `suspensionNote` are `null` unless the school is suspended.

### Errors
| Status | Code | When |
|---|---|---|
| 409 | `TENANT_ALREADY_SUSPENDED` | suspending again |
| 409 | `TENANT_NOT_SUSPENDED` | restoring a school that isn't suspended |
| 409 | `TENANT_CLOSED` | suspending or restoring a closed school (reopening restores access) |
| 403 | `PLATFORM_PERMISSION_DENIED` | the admin lacks `TENANT_ACCESS_MANAGE` |

### UI suggestions
- Tenant detail: show an access badge (Active / Grace period / Suspended), with the reason, note and date when suspended.
- Show the "Suspend access" and "Restore access" actions only with `TENANT_ACCESS_MANAGE`.
- Suspend opens a dialog with a reason select and a note.
- The tenant list can already filter by `accessStatus`.
- Audit log entries: `TENANT_SUSPENDED` and `TENANT_ACCESS_RESTORED`.
