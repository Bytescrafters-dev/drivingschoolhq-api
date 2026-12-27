# Frontend plan — Tenant: Licence Application Finances (Chunk 9C)

Covers the agreed package price at Step 2, payments, price changes, refunds and corrections, class
amendments, closing with a balance, and the financial history of an application.

Read with `plans/tenant-licence-application-core.md` (application endpoints, branch rules).

---

## 1. Concepts

- **Package price:** the total the school agreed with the customer for this application. It is a
  history of totals: revision 1 is the price agreed at Step 2; later revisions record a new total
  (never a difference). The latest revision is the current price.
- **Ledger:** money actually received or returned, plus non-cash adjustments:
  - `PAYMENT`: money received (gets a receipt number `RCPT-000001`);
  - `REFUND`: money returned to the customer;
  - `WAIVER`: an amount the school decided not to collect (only when closing, §7);
  - `REVERSAL`: cancels a mistaken `PAYMENT`, `REFUND` or `WAIVER` (once, for its full amount).
- **Nothing is edited or deleted.** A mistake is corrected with a reversal (and a new entry if
  needed). Every change records who did it and when, and the reason where one is required.
- **A price change is not a payment; a waiver is not a payment; a refund is not a price change.**
- **Money is LKR only, always a string with up to 2 decimals** (`"25000.00"`). Never parse
  amounts into JS floats for arithmetic; display them as they come. All totals come from the
  backend.
- **Closing is not settling.** An application can close while money is still due (kept as a
  receivable) or owed back (refund pending). Payments and refunds can still be recorded after
  closing, without reopening it.

### Permissions

| Permission | Roles | Lets the user |
|---|---|---|
| `APPLICATION_FINANCE_VIEW` | OWNER, ADMIN, BRANCH_MANAGER, FRONT_DESK, ACCOUNTANT | see the summary and history |
| `APPLICATION_PAYMENTS_RECORD` | same | record payments (and the advance at Step 2) |
| `APPLICATION_PRICE_REVISE` | same | change the price (discount, correction) |
| `APPLICATION_PAYMENTS_CORRECT` | same | record refunds, reverse entries |
| `APPLICATION_BALANCE_WAIVE` | same | waive the outstanding balance when closing |

- Front desk holds all of them on purpose: many schools run with front desk alone. The UI should
  make reasons clear and visible; managers review the actions flagged `sensitive` (§8).
- **Instructors** have none: hide every money element. The application detail has no
  `financialSummary` for them.
- Use `GET /tenant/auth/me` → `permissions` to show or hide actions.
- Entering the price at Step 2 and amending classes need `APPLICATIONS_MANAGE` (as before). A
  class amendment that **changes** the price also needs `APPLICATION_PRICE_REVISE`; reversing a
  `WAIVER` also needs `APPLICATION_BALANCE_WAIVE`. (Today every role with `APPLICATIONS_MANAGE`
  holds both.)
- `application.financialSequence` (§2) is on every application detail, so the class-amendment and
  close dialogs work even where the money figures are hidden.
- Routes by `:id` use the application's own branch (like the core endpoints). A closed branch's
  applications are read-only, money included (`409 BRANCH_CLOSED`).

---

## 2. Financial summary

`GET /tenant/licence-applications/:id/financial-summary` (`APPLICATION_FINANCE_VIEW`).

Also returned as `financialSummary` next to `application` in every application detail response
(for users with the permission) and after every money change.

```ts
FinancialSummary = {
  currency: 'LKR';
  financialSequence: number;   // send back as expectedFinancialSequence (§5–§7)
  settlement: 'UNINITIALIZED' | 'UNPAID' | 'PARTIALLY_PAID' | 'SETTLED' | 'CREDIT_DUE';
  originalPrice: string | null;   // revision 1
  agreedPrice: string | null;     // current price
  receipts: string;               // payments, net of reversed ones
  refunds: string;
  netCollected: string;           // receipts − refunds
  waived: string;
  outstanding: string;            // still to collect (≥ 0)
  credit: string;                 // owed back to the customer (≥ 0)
  hasWaiver: boolean;
}
```

- **Show:** agreed price (and "originally X" when it differs), collected, outstanding or credit,
  and a settlement badge:

| `settlement` | Badge |
|---|---|
| `UNINITIALIZED` | "No price agreed" (drafts saved before pricing existed; §4) |
| `UNPAID` | "Unpaid" |
| `PARTIALLY_PAID` | "Part paid" |
| `SETTLED` | "Settled" (also a free package, or a fully waived balance: add "waived" when `hasWaiver`) |
| `CREDIT_DUE` | "Refund due" |

- **`financialSequence`** changes with every money or class change. Keep the value from the last
  summary you showed; send it with price changes, class amendments and closing so the backend can
  refuse a decision made on an out-of-date balance.

---

## 3. Step 2: agreed price and advance (create a draft)

Extends `POST /tenant/licence-applications` (core doc §5.1). After the type and classes, add a
"Package" section:

```json
{
  "requestId": "<UUID generated when the form opens>",
  "...": "type, classes, existing licence as before",
  "packagePrice": { "amount": "25000", "notes": "A + B, 20 lessons" },
  "advancePayment": {
    "amount": "15000",
    "method": "CASH",
    "receivedAt": "2026-12-07T09:30:00+05:30",
    "referenceNumber": null,
    "notes": null
  }
}
```

**`packagePrice` (required):**
- `amount`: the agreed total. Never prefill `0`; the user must type it.
- `amount: "0"` is allowed for a free package, but `notes` must then say why
  (`400 PACKAGE_NOTES_REQUIRED_FOR_ZERO_PRICE`).
- `notes` (≤ 1000): what is included, discounts agreed. Optional otherwise.
- The logged-in user is recorded as the person who agreed the price.

**`advancePayment` (optional):** only money actually received now. Omit it (or send `null`) when
nothing was paid; never send `0`.
- `method`: `CASH`, `BANK_TRANSFER`, `CARD`, `CHEQUE`, `OTHER`.
- `receivedAt`: ISO date-time; defaults to now. Can be in the past, never in the future.
- `referenceNumber` (≤ 100): bank / cheque / slip reference. **Never card numbers.**
- The advance can't exceed the price (`409 PAYMENT_EXCEEDS_OUTSTANDING`, `details.outstanding`).
- Needs `APPLICATION_PAYMENTS_RECORD`; hide the advance fields without it.

**Amounts:** digits with up to 2 decimals, no commas or signs (`"25000"`, `"25000.50"`). Format with
thousands separators for display only. A bad amount returns `400 VALIDATION_FAILED` or
`400 INVALID_AMOUNT`.

**Retry:** keep the same `requestId` when resubmitting after a network error; you get the saved
draft back and the advance is recorded once.

**After save:** the `201` response has `financialSummary` and `advancePayment` (a `LedgerEntry`,
§5.4, or `null` when nothing was paid). Show `advancePayment.receiptNumber` in the success message
("Advance LKR 15,000.00 received, receipt RCPT-000001"). A retry with the same `requestId` returns
the same `advancePayment`. Both fields are absent for users without `APPLICATION_FINANCE_VIEW`.
Printed receipts are a future feature.

---

## 4. Drafts with no price (`UNINITIALIZED`)

Drafts saved before this change have no price. Show "No price agreed" and an "Agree price"
action:

`POST /tenant/licence-applications/:id/package-price` with `{ "amount": "25000", "notes": "…" }`
(`APPLICATION_PRICE_REVISE`, open applications only).

- `409 APPLICATION_PACKAGE_PRICE_ALREADY_AGREED` once a price exists (use §5 instead).
- Payments are refused until a price exists (`409 APPLICATION_PACKAGE_PRICE_REQUIRED`).
- Activation (Chunk 9D) will require a price.

---

## 5. Payments and price changes

### 5.1 Record a payment

`POST /tenant/licence-applications/:id/payments` (`APPLICATION_PAYMENTS_RECORD`):

```json
{
  "requestId": "<new UUID per payment form>",
  "amount": "5000",
  "method": "CASH",
  "receivedAt": "2026-12-07T10:00:00+05:30",
  "referenceNumber": null,
  "notes": null
}
```

- **Any positive amount up to the outstanding amount.** More than that is refused:
  `409 PAYMENT_EXCEEDS_OUTSTANDING` with `details.outstanding`. Prefill "Pay remaining" with the
  outstanding amount.
- **Allowed** while DRAFT, ACTIVE or ON_HOLD, and after closing while something is outstanding.
- **`receivedAt`** in the future → `400 PAYMENT_DATE_IN_FUTURE` (a few minutes of clock difference
  are tolerated).
- **Retry** with the same `requestId` returns the same entry. Reusing a `requestId` for a different
  payment → `409 REQUEST_ID_REUSED`.
- **`201`** returns `{ entry: LedgerEntry, financialSummary }`. `entry.receiptNumber` is the
  receipt number (`RCPT-000001`): show it in the success message.

### 5.2 Change the price (discount, correction)

`POST /tenant/licence-applications/:id/package-price-revisions` (`APPLICATION_PRICE_REVISE`):

```json
{
  "expectedFinancialSequence": 4,
  "amount": "20000",
  "reasonCode": "DISCOUNT",
  "notes": "Loyalty discount"
}
```

- `amount` is the **new total**. `reasonCode`: `DISCOUNT`, `CORRECTION` or `OTHER`. `notes`
  (required, ≤ 1000) explains it.
- Open applications only (`409 INVALID_APPLICATION_TRANSITION` when closed).
- No money moves. Cutting the price below what was already paid gives the customer **credit**
  (`settlement: CREDIT_DUE`); record a refund (§5.3) when money is actually returned.
- **Errors:**

| Status | Code | UI |
|---|---|---|
| 409 | `APPLICATION_PRICE_REVISION_CONFLICT` | money changed since the dialog opened: reload the summary, show the new figures, let the user retry |
| 400 | `PRICE_UNCHANGED` | the new total equals the current one |
| 409 | `PRICE_BELOW_WAIVED_AMOUNT` | the total can't go below an amount already waived (`details.waived`) |
| 400 | `PACKAGE_NOTES_REQUIRED_FOR_ZERO_PRICE` | |

### 5.3 Refund

`POST /tenant/licence-applications/:id/refunds` (`APPLICATION_PAYMENTS_CORRECT`):

```json
{
  "requestId": "<UUID>",
  "amount": "5000",
  "method": "CASH",
  "refundedAt": "2026-12-07T11:00:00+05:30",
  "reason": "Discount refunded",
  "referenceNumber": null,
  "notes": null
}
```

- Only up to the customer's `credit`: `409 REFUND_EXCEEDS_CREDIT` (`details.credit`). Show the
  "Refund" action only when `credit` > 0.
- `reason` is required. Allowed after closing too (settling a pending refund).

### 5.4 Reverse a mistaken entry

`POST /tenant/licence-applications/:id/ledger-entries/:entryId/reverse`
(`APPLICATION_PAYMENTS_CORRECT`) with `{ "requestId": "<UUID>", "reason": "Entered twice" }`.

- For a payment, refund or waiver recorded by mistake (wrong amount, wrong application, entered
  twice). It is **not** a refund: money returned to the customer is a refund (§5.3).
- Offer "Reverse" on history items of kind `PAYMENT`, `REFUND`, `WAIVER` that aren't reversed yet.
  Confirm with the amount and require a reason.
- **Errors:** `409 LEDGER_ENTRY_ALREADY_REVERSED`, `409 LEDGER_ENTRY_NOT_REVERSIBLE` (a reversal),
  `409 REVERSAL_WOULD_MAKE_COLLECTED_NEGATIVE` (reverse the refund first), `404
  LEDGER_ENTRY_NOT_FOUND`.
- To correct an amount: reverse the entry, then record the right one.
- **Reversing a `WAIVER`** (needs `APPLICATION_BALANCE_WAIVE`) makes the waived amount
  outstanding again, also on a closed application; its closure record keeps what was decided at
  closing.
- A retry with the same `requestId` returns the same reversal; using it to reverse another entry
  → `409 REQUEST_ID_REUSED`.

```ts
LedgerEntry = {
  id; type: 'PAYMENT' | 'REFUND' | 'WAIVER' | 'REVERSAL';
  amount: string;
  reversesEntryId: string | null;
  method: 'CASH' | 'BANK_TRANSFER' | 'CARD' | 'CHEQUE' | 'OTHER' | null;
  occurredAt: string;   // when the money moved
  recordedAt: string;   // when it was entered
  recordedBy: { id; fullName };
  receiptNumber: string | null;   // PAYMENT only
  referenceNumber: string | null;
  reason: string | null; notes: string | null;
}
```

---

## 6. Class amendments (all class changes)

`POST /tenant/licence-applications/:id/class-amendments` (`APPLICATIONS_MANAGE`; DRAFT, ACTIVE,
ON_HOLD). This replaces editing classes with `PATCH` (core doc §5.4).

```json
{
  "expectedFinancialSequence": 4,
  "add": ["B1"],
  "withdraw": ["A"],
  "reason": "Customer no longer wants the motorcycle class",
  "customerRequestNotes": "Asked by phone on 7 Dec",
  "price": { "newAmount": "20000", "notes": "Motorcycle lessons dropped" }
}
```

- **The price must be confirmed every time:** either `price.newAmount` (the new **total**) or
  `price: { "unchanged": true }`. Never computed from the number of classes.
  Missing or both → `400 CLASS_AMENDMENT_PRICE_REQUIRED`; a `newAmount` equal to the current price
  → `400 PRICE_UNCHANGED` (use `unchanged`). `price.notes` only goes with `newAmount`
  (`400 INVALID_CLASS_AMENDMENT` otherwise; use `reason`).
- A new total needs `APPLICATION_PRICE_REVISE` (`403 TENANT_PERMISSION_DENIED`).
- **Dialog:** current classes with checkboxes (withdraw), available classes from the pinned
  configuration (add), the current price and a "New total" field with a "Price stays the same"
  option, a required reason, optional customer request notes.
- **Withdrawn classes are kept** with `status: 'WITHDRAWN'` and `withdrawnAt`: show them struck
  through on the detail page. Lists and filters ignore them.
- **Re-adding a withdrawn class:** allowed while DRAFT; refused once activated
  (`409 VEHICLE_CLASS_READD_NOT_SUPPORTED`).
- **The type, configuration version, application number and QR never change.**
- **`201`** returns the application detail (`{ application, warnings, financialSummary }`).

| Status | Code | UI |
|---|---|---|
| 409 | `APPLICATION_PRICE_REVISION_CONFLICT` | reload and retry (see §5.2) |
| 409 | `APPLICATION_PACKAGE_PRICE_REQUIRED` | agree a price first (§4) |
| 400 | `INVALID_CLASS_AMENDMENT` | nothing to change, or the same class added and withdrawn |
| 400 | `DUPLICATE_VEHICLE_CLASS` | |
| 400 | `VEHICLE_CLASS_NOT_ALLOWED_FOR_APPLICATION_TYPE` | needs another application type: cancel and create a new application |
| 409 | `VEHICLE_CLASS_NOT_OFFERED_BY_BRANCH`, `BRANCH_PROFILE_INCOMPLETE` | `details.vehicleClassCodes` |
| 409 | `VEHICLE_CLASS_ALREADY_ON_APPLICATION` | |
| 409 | `VEHICLE_CLASS_NOT_ON_APPLICATION` | withdrawing a class that isn't requested |
| 409 | `APPLICATION_CLASS_AMENDMENT_NOT_ALLOWED` | e.g. a completed class |
| 409 | `APPLICATION_LAST_CLASS_WITHDRAWAL` | at least one class must remain: cancel the application instead |
| 409 | `INVALID_APPLICATION_TRANSITION` | closed application |

---

## 7. Closing with a balance (cancel / abandon / complete)

> **Changed in Chunk 16 (strict settlement).** An application closes only when nothing is owed
> either way. `KEEP_RECEIVABLE` and `CREDIT_REFUND_PENDING` are no longer accepted for new
> closures. Applications closed earlier keep their stored choice, and their balance can still be
> collected or refunded.

`POST …/:id/cancel`, `POST …/:id/abandon` and `POST …/:id/complete` (see
`plans/tenant-licence-issuance.md`) keep their permissions and take extra fields when money is
owed:

```json
{
  "reason": "Customer moved abroad",
  "expectedFinancialSequence": 6,
  "financialDisposition": "WAIVE_OUTSTANDING",
  "financialReason": "Balance written off"
}
```

**Flow:** before showing the close dialog, load the financial summary.

| Summary | The dialog asks for | `financialDisposition` |
|---|---|---|
| settled (or a **draft** with no price and no money held) | only the close reason | omit (or `NONE`) |
| `outstanding` > 0 | "Record payment" first, or "Waive LKR X" + a reason | `WAIVE_OUTSTANDING` |
| `credit` > 0 | "Refund LKR X" first (§5.3); closing is blocked until then | — |

- **Waiving** needs `APPLICATION_BALANCE_WAIVE` and creates a `WAIVER` entry for the whole
  outstanding amount. Completion also needs an agreed price.
- **Never** ask the user to record a fictional payment to close.
- **After closing:** the application is read-only. For cases closed before Chunk 16 with a kept
  receivable or a pending refund, "Record payment" and "Refund" stay available while something
  is due.

| Status | Code | UI |
|---|---|---|
| 409 | `APPLICATION_FINANCIAL_CLOSURE_STALE` | the balance changed (or a waiver was sent without `expectedFinancialSequence`): reload the summary and show the dialog again. `details.financialSequence` |
| 409 | `APPLICATION_OUTSTANDING_BALANCE` | `details.outstanding`, `details.allowed: ["WAIVE_OUTSTANDING"]` |
| 409 | `APPLICATION_REFUNDABLE_CREDIT_UNRESOLVED` | `details.credit`: refund first |
| 409 | `APPLICATION_FINANCIAL_UNINITIALIZED_OR_INCONSISTENT` | no agreed price: required unless closing a draft that holds no money |
| 400 | `APPLICATION_FINANCIAL_CLOSURE_REASON_REQUIRED` | |
| 400 | `APPLICATION_FINANCIAL_DISPOSITION_NOT_APPLICABLE` | nothing is due: drop the disposition |
| 403 | `TENANT_PERMISSION_DENIED` | waiving without `APPLICATION_BALANCE_WAIVE` |

The money position at closing is stored permanently (shown as the `CLOSURE` history item); later
payments change only the live summary.

---

## 8. Financial history

`GET /tenant/licence-applications/:id/financial-history` (`APPLICATION_FINANCE_VIEW`):

```ts
{
  financialSummary: FinancialSummary;
  items: HistoryItem[];   // oldest first, in recording order (sequence)
}

HistoryItem = {
  sequence: number;
  kind: 'PRICE_AGREED' | 'PRICE_REVISED' | 'PAYMENT' | 'REFUND' | 'WAIVER' | 'REVERSAL'
      | 'CLASS_AMENDMENT' | 'CLOSURE';
  actor: { id; fullName };          // who agreed / recorded / approved / closed
  occurredAt: string; recordedAt: string;
  sensitive: boolean;               // price cuts, refunds, waivers, reversals: highlight
  after: { agreedPrice; netCollected; waived; outstanding; credit };  // position after this event
  // PRICE_AGREED / PRICE_REVISED:
  id; revisionNumber; reasonCode; previousAmount; agreedAmount; change; notes; classAmendmentId;
  // PAYMENT / REFUND / WAIVER / REVERSAL: the LedgerEntry fields (§5.4)
  // CLASS_AMENDMENT:
  id; added: { id; code; name }[]; withdrawn: { id; code; name }[]; reason;
  customerRequestNotes; priceRevisionId; priceConfirmedUnchanged;
  // CLOSURE:
  id; terminalStatus; disposition; reason; agreedAmount; netCollected;
  outstandingBefore; creditBefore; outstandingAfter; creditAfter; waiverEntryId;
}
```

- **Render** a timeline with a running "Outstanding / Credit" column from `after` (don't compute
  it yourself).
- **Group** a `CLASS_AMENDMENT` with the `PRICE_REVISED` item it links to
  (`priceRevisionId` ↔ `classAmendmentId`); the revision always follows its amendment.
- **Reversals:** mark the original entry "Reversed" (`reversesEntryId` on the reversal) and hide
  its "Reverse" action.
- **`sensitive`:** show an icon; managers can scan for these.

---

## 9. Suggested UI

- **Application detail → "Payments" tab** (only with `APPLICATION_FINANCE_VIEW`):
  summary card (§2), actions "Record payment", "Change price", "Refund" (when credit > 0),
  "Change classes" (also on the classes card), and the history timeline (§8).
- **Step 2 of New application:** the package section (§3) after classes.
- **Close dialog:** §7.
- Every money form generates its `requestId` when it opens and keeps it for retries.

---

## 10. Not in 9C

- Printed receipts, invoices, online payments, instalment schedules, a price catalogue.
- Reports and dashboards (daily collections, outstanding totals): the data is recorded for them,
  the endpoints come later.
- Recording payments in a different branch from the application's branch.

## Chunk 12 update: re-examination fee

- A new price revision reason `WRITTEN_TEST_REEXAMINATION_FEE` links to the failed written test it
  follows (one per failed exam). It is created from the written test result/fee actions
  (`plans/tenant-written-tests.md` §5), raises the agreed total by the agreed amount, and is never
  a payment.

## Chunk 13 update: learner permit fee

- A new price revision reason `LEARNER_PERMIT_FEE` links to the learner permit it follows
  (`learnerPermitId` in the price history; one fee per permit).
- Only for subsequent permits (replacement, extension, reissue), either with the subsequent
  permit or later (`plans/tenant-learner-permits.md` §2). It raises the agreed total and is never
  a payment.
- Correcting or voiding a permit with a fee returns `financialReviewRequired: true`; nothing is
  reversed automatically.

## Chunk 15 update: practical test re-examination fee

- A new price revision reason `PRACTICAL_TEST_REEXAMINATION_FEE` links to the failed practical
  test attempt it follows (`practicalTestAttemptId` in the price history; one fee per failed
  attempt).
- It is created with the result or later (`plans/tenant-practical-tests.md` §2.2/§2.5). It
  raises the agreed total and is never a payment.
- Correcting an attempt with a fee returns `financialReviewRequired: true`; nothing is reversed
  automatically.

## Chunk 16 update: strict settlement and completion

- §7 now applies to completion too, and only a settled case closes (inline waiver at most).
- The closure snapshot of a `COMPLETED` application links its licence issuance
  (`licenceIssuanceId`). See `plans/tenant-licence-issuance.md`.
