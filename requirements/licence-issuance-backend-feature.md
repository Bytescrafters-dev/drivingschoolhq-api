# Chunk 16 — Licence Issuance and Application Finalization

## Backend implementation brief for `backend-dev`

**Project:** DrivingSchoolHQ — NestJS modular monolith, Prisma and PostgreSQL.  
**Prerequisites:** Licence application foundation and financial management (9A–9F), medical assessment (10), written test training (11), official written test (12), learner permits (13), practical training (14), official practical tests (15).  
**Objective:** Record the actual DMT-endorsed learner permit as the final licence milestone managed by the driving school, require financial settlement before administrative closure, support successful completion and abandonment, and preserve complete historical evidence.  
**Delivery:** Chunks 16A–16E. This is the final chunk of the core licence application lifecycle.

---

## 1. Instructions to the implementation agent

- Read the repository root `AGENT.md` / `CLAUDE.md`, applicable skills and the current implementation before introducing changes.
- Use the project's applicable skills: `backend-architecture`, `prisma-repositories`, `multi-tenancy-security`, `driving-school-domain`, `platform-saas`, `backend-testing`, `backend-verification` and any other relevant configured skills.
- Follow the existing NestJS modular-monolith controller → service/use case → repository interface/DI token → Prisma repository conventions, validation, logging, errors, transaction and audit patterns.
- Inspect and reuse existing licence application lifecycle/stage services, class amendments, application financial calculator/receipts/waivers/refunds, closure snapshot and finalized-state guards. Reuse Chunk 13 learner-permit evidence and Chunk 15 practical-test progress/readiness services.
- Use the architecture-reviewer subagent for significant schema, financial settlement and lifecycle transitions, cross-module coordination, authorization and concurrency. Fix identified issues before final verification.
- Conceptual names, fields, HTTP endpoints, permissions and status labels in this brief should be adapted to the actual repository. Do not create parallel implementations of existing financial, document, stage or finalization services.
- This document defines school-side workflow and data capture based on the owner's described operational procedure. DMT remains the issuing authority. The software records evidence and closes a driving school's administrative case; it does not issue a driving licence, certify regulatory eligibility, generate an official credential or control DMT's actions.
- Implement incrementally in the order 16A–16E. The backend agent is responsible for supporting API functionality and frontend handoff, not for implementing the Next.js UI unless separately requested.

## 2. Final product decisions and scope

The following decisions consolidate the approved Chunk 16 plan. The strict financial closure policy supersedes the earlier Chunk 9C proposal allowing closure with retained receivables.

| Area | Required behaviour |
| --- | --- |
| Operational licence milestone | Record the actual DMT-endorsed/signed/stamped learner permit used as temporary licence, as described by the product owner |
| Permanent licence card | Out of scope; DMT posts it directly to the customer in the described workflow |
| Delivery/collection | No postal tracking, permanent-card receipt, delivery address workflow, collection acknowledgements or follow-up stage |
| Issuance eligibility | At least one currently requested class, all current applicable required practical tests effectively passed, relevant official evidence/reviews resolved |
| Withdrawn classes | Exclude from current required set; preserve their historical results, permits, training and finance |
| Issuance evidence | Explicit staff confirmation of actual official endorsement; do not infer from last practical-test pass |
| Issuance data | One effective final issuance record per application; issued class snapshot and relevant permit/result references, official issue date, optional stated expiry, optional note and staff attribution |
| Document | One optional scanned temporary licence copy using existing application upload/document service; no mandatory upload |
| Official issue vs administrative closure | Allow actual endorsement evidence to be recorded even with unpaid balance; application remains open until financial and other finalization conditions satisfied |
| Financial settlement | Collect remaining amount, waive all remaining amount, or collect part and waive the rest; no new outstanding collectible balance at closure |
| Waiver | Explicit authorized financial adjustment, nonblank reason and staff attribution; not cash received or price revision |
| Customer credit | Resolve refundable credit using existing authorized refund/adjustment workflow before ordinary finalization; do not automatically refund or forfeit credit |
| Completion | Explicit Mark licence issued & complete application action after actual endorsement and fully resolved financial position; no automatic completion after test pass/endorsement/payment |
| Abandonment | Explicit terminal reason, same strict financial settlement, resolve pending operational work and preserve all evidence |
| Other terminal states | Apply same settlement guard to existing CANCELLED/REJECTED terminal transitions (where supported) so terminal-state selection cannot bypass closure policy; do not invent new statuses |
| Historical cases | Keep completed/abandoned records; privileged audited corrections only; no ordinary reopening in V1 |
| Navigation | Existing licence application Stages accordion and financial summary; no separate licence issuance sidebar/module or card management page |
| Reporting | Preserve true issue/closure/financial dates and class/financial snapshots; dedicated reports/dashboards future scope |

### 2.1 Policy supersession — important

Earlier Chunk 9C allowed `KEEP_RECEIVABLE` as an authorized financial closure disposition for terminal applications. That option must no longer be available for ordinary new completion or abandonment, and should not be an ordinary bypass through any existing cancellation/rejection transition.

- Enforce the new policy in the **centralized terminal lifecycle transition and financial closure validation**, not just inside a new licence issuance controller or frontend button.
- Inspect every existing route/service/background path that can finalize an application. Secure existing endpoints, including draft cancellation/abandonment after an advance. Do not add a second finalization path that skips the shared guard.
- Do not retroactively rewrite or delete legacy closure snapshots, balances, waivers or payments from applications closed before this policy. Existing closed receivables remain real historical/current collectible balances where supported by the financial domain; continue existing authorized settlement/correction handling for them. Do not silently migrate old receivables into waivers or reopen historical cases.
- Do not apply this financial gate to official evidence recording, learner permit issuance, school training or official exam outcome recording. Actual DMT events must remain truthfully recordable irrespective of money owed to the school.
- The school cannot use this software to revoke, withhold or declare invalid a licence that DMT actually issued.

### 2.2 Three separate concepts

1. **Practical tests completed:** all currently applicable required classes have effective valid passes.
2. **Official temporary licence evidence confirmed:** the relevant learner permit endorsement(s) actually occurred and their issued class coverage is recorded.
3. **Application completed:** authorized school administrative closure after confirming issuance evidence, resolving all required progression/reviews and settling its financial/operational position.

These facts may occur at different times. An applicant can have genuine temporary licence evidence while an application remains ACTIVE because there is an outstanding balance. Do not collapse the three concepts into a single boolean or infer actual issuance from a practical test status.

---

## 3. Domain overview and lifecycle

```text
LicenceApplication
├── Current and historical ApplicationVehicleClass[]
├── Existing application stages
│   ├── Practical Test — class-level effective results
│   └── Licence Issuance — final school-side milestone
├── LearnerPermit[] and class entitlements (existing)
├── LicenceIssuance (one effective final application record)
│   ├── Actual endorsed learner permit source reference(s)
│   ├── Issued application class snapshot and supporting result references
│   ├── Official issuance date / optional stated validity
│   ├── Optional scanned temporary licence file
│   └── Authenticated staff confirmation and correction history
├── Existing application financial ledger
│   ├── Package price and revision history
│   ├── Payments, refunds, reversals, waivers
│   └── Derived current financial position
└── Existing closure metadata/snapshot
    ├── COMPLETED / ABANDONED / other existing supported terminal state
    ├── Finalized date/time, actor and reason
    └── Financial snapshot and linked finalization evidence
```

Maintain the existing application lifecycle enum and one-open-application invariant. Conceptual normal paths:

```text
DRAFT -> ACTIVE <-> ON_HOLD
ACTIVE -> COMPLETED    (actual final endorsement + required checks + settlement)
DRAFT / ACTIVE / ON_HOLD -> ABANDONED  (reason + operational resolution + settlement)
Other existing CANCELLED / REJECTED transitions follow established guards plus new settlement rule.
```

- Do not introduce a new application status solely for "ready for issuance", "licence endorsed", "awaiting settlement" or "ready to complete". Derive these as operational labels/capabilities from current evidence, readiness, lifecycle and finance state.
- DRAFT/ON_HOLD cannot undergo ordinary official progression or successful completion. Preserve actual historical external evidence under existing privileged reconciliation policy where appropriate; never automatically activate/resume an application.
- Standard successful completion requires ACTIVE and actual final official endorsement. Terminal applications are not ordinarily mutable/reopenable.
- Finalization releases the existing unique open-application slot according to actual repository semantics. It does not delete the application, customer or QR identifier or create a new application automatically.
- Keep a historical Student Training ID resolvable through authorized historical lookup where existing policy allows; prevent normal training enrolment/official progression on finalized case. Draft/hold training/QR policies from later chunks must remain unchanged.

---

## 4. Chunk 16A — Temporary licence issuance evidence

### 4.1 Reuse the class-specific readiness service

Consume Chunk 15 practical-test prerequisites and existing stage/applicability services. Do not calculate examination or regulatory rules again in this module.

Ordinary final issuance confirmation and completion require:
- Authorized active tenant and application operational branch; appropriate permissions.
- Application ACTIVE, not otherwise finalized or blocked under existing lifecycle rules.
- Nonempty set of current requested classes. Respect established class applicability and justified exemptions, not fabricated test passes.
- All current applicable required practical tests have effective valid pass evidence. No unresolved material review or discrepancy affecting those prerequisites.
- Actual DMT endorsement confirmed for all required classes being issued. Do not auto-fill issued coverage from requested class list without explicit confirmation.
- Other required official/application evidence as determined by existing configured applicability and established workflow; no new hardcoded regulatory gate.
- No independent payment gate for recording actual endorsement evidence. Finance settlement is mandatory only for administrative closure.
- Uploaded copy is optional; its presence alone does not establish official authenticity or replace affirmative confirmation.

Do not revalidate a genuinely valid historical completed trial simply against the learner permit's current expiry date. Use actual test-time/endorsement evidence and any confirmed applicable official validity/review rules, including class-specific restrictions. An expired learner permit today does not itself negate a previously valid DMT pass. Do not invent a licence validity date or permit waiver.

Incomplete advisory theory/practical training is not a new mandatory issue/closure blocker. Do not fabricate training assessments or mark training sufficient merely because DMT issued a licence.

Example: Class A passed, Class B passed, Class B1 failed. After legitimate withdrawal of B1 using the existing class-amendment command, remaining A/B passes can satisfy the test prerequisite. The actual DMT endorsement must cover A/B. Historical B1 evidence stays visible and excluded from current required set.

### 4.2 Conceptual persistence model

Adapt to existing schema (if an issuance stage/evidence entity already exists, extend it instead of duplicating).

```ts
LicenceIssuance {
  id
  tenantId
  branchId                 // derived operational branch, where existing pattern uses it
  licenceApplicationId
  issuanceType             // TEMPORARY_ENDORSED_LEARNER_PERMIT (single supported V1 type)
  issuedDate               // actual officially stated/confirmed date, local calendar date
  expiryDate?              // only if officially stated, never assumed
  documentFileId?          // optional authorized finalized upload reference
  notes?
  confirmedByUserId
  confirmedAt              // server recording timestamp, distinct from issuedDate
  createdAt
  updatedAt
  // existing version/review/correction mechanics as applicable
}

LicenceIssuanceClass {
  licenceIssuanceId
  applicationVehicleClassId
  // immutable class identity/snapshot per existing patterns
  vehicleClassCodeSnapshot?
  sourcePracticalTestAttemptId? // effective pass where required
  sourceLearnerPermitEntitlementId? // link actual relevant authorization/evidence
  actualEndorsementDate? // only when separately known/needed
}
```

The final confirmed issuance has a unique effective record per application; use existing immutable revision/audit/correction infrastructure as appropriate. Store issued class coverage as relational source-linked evidence (not an unvalidated frontend string list). Link one or more existing permit records/entitlements when actually used, without duplicating learner-permit issue/expiry history.

- Store actual endorsement date separately from server confirmation time and administrative closure date. Validate date-only fields and not-future actual date in Asia/Colombo/business-date convention; optional official expiry must be coherent with known issue date.
- Never default temporary licence expiry to learner permit expiry or an invented fixed validity period. No mandatory official licence number; record an optional reference only if present/needed by existing data conventions. Do not generate licence numbers, signatures, stamps, certificates or a school-issued substitute.
- Capture authenticated confirmation actor and server timestamp. Staff are recording DMT evidence, not acting as the issuing authority.
- Use restricted deletes/archival rules. No ordinary application deletion or history rewrite after closure.

### 4.3 Different class endorsement dates / partial official evidence

Keep V1 simple: one final effective issuance record with actual coverage; do not build a separate partial-licence completion process.

- Some applications may have classes endorsed on different dates or permits. The final issuance record must not assume all endorsements occurred on the same date or same permit. Reference actual relevant class-level evidence/endorsement dates where known. Define final issuedDate as the actual final endorsement date completing current required coverage.
- If only some requested classes have actually been endorsed, preserve those actual facts through existing permit/evidence/reconciliation infrastructure; do not claim full final issuance or complete the application. When later evidence completes coverage, consolidate verified coverage in the final issuance record.
- If current implementation lacks a safe way to preserve separate partial endorsements, implement the minimal evidence association or explicitly identify that limitation for review. Do not fabricate full coverage or require an unnecessary general partial-licensing subsystem.
- Validate class and permit source references belong to the same tenant/application and represent actual coverage. Where evidence is missing/inconsistent, show required review and use established privileged reconciliation; do not falsify a pass or overwrite a permit to make issuance eligible.

### 4.4 Record endorsement independently of financial settlement

An authorized staff member may explicitly save the actual endorsed learner permit information from the application Stages accordion before collecting the remaining money.

Illustrative command:

```json
{
  "confirmedEndorsedLearnerPermit": true,
  "issuedDate": "2026-12-26",
  "issuedApplicationClassIds": ["application-class-a", "application-class-b"],
  "learnerPermitIds": ["existing-permit-id"],
  "documentFileId": null,
  "notes": "DMT-endorsed learner permit confirmed",
  "expectedApplicationRevision": 7
}
```

- Server validates/derives issued class and permit/attempt evidence, eligibility and actor. Do not trust a client readiness flag or unchecked class array.
- Record factual evidence even if outstanding school balance or refundable credit exists. Do not finalize in this evidence-only action.
- If all required classes pass, but no actual official endorsement is confirmed, the application is awaiting issuance evidence, not completed.
- If official endorsement recorded but financials unresolved, return `awaitingFinancialSettlement` or equivalent derived label; keep application open.
- Repeated identical evidence-recording request must be idempotent; competing different evidence requires explicit correction/reconciliation, not silent overwriting.
- Allow finalization flow to record previously unsaved full confirmed evidence and close in one command if all checks and permissions are satisfied, or to reference a previously saved issuance record. Use one shared evidence use case, not duplicated business logic.
- If actual externally confirmed evidence conflicts with local status/reviews, preserve facts only through existing privileged reconciliation pattern (separate review state/notes, actor, official context). Do not automatically mark effective full issuance or bypass completion gates. Finalized application correction must not silently reopen the case or invalidate an official credential.

### 4.5 Optional temporary licence file

Reuse the application document/upload infrastructure and privacy conventions.

- One optional scanned PDF/image copy of the endorsed learner permit attached to the issuance record. A school keeping paper records may leave the attachment null. No mandatory scan, no OCR, verification/approval workflow, new storage provider or document vault.
- Existing file purpose/type validation, tenant/application ownership, finalized upload status, size/MIME limits, signed/private read URLs and access restrictions apply. Validate server-authorized file ID/reference; reject arbitrary object keys, another tenant's file, cross-application file or pending/unfinalized upload.
- Reuse the established upload lifecycle (prepare/upload/finalize/reference). Never hold DB transactions open across object-storage network calls. Failed/retried attachment or finalization must not silently delete unrelated files or leave incorrectly linked evidence.
- Allow attaching/replacing optional copy while open through authorized audited evidence update. Preserve previous evidence associations/history per existing file retention and correction patterns. Do not alter original confirmed issue date or class set just by adding a copy.
- After finalization, evidence edits follow explicit privileged correction/attachment policy; ordinary finalized edits remain blocked.
- When multiple actual source endorsements exist, reference existing application/permit evidence; optional final scanned copy can contain the relevant pages. No mandatory extra upload requirement.

---

## 5. Chunk 16B — Strict financial settlement

### 5.1 Reuse the canonical application finance calculator

Use existing Chunk 9C finance module and exact decimal money handling. Do not add a separate licence fee ledger, invoice, subscription charge, financial calculator or duplicated balance field.

Conceptual existing calculations (adapt to actual contract):

```text
netCollected = effective receipts - refunds/reversals as defined by ledger
netWaived    = authorized waivers - waiver reversals
netCharge    = current agreed package amount - netWaived
outstanding  = max(netCharge - netCollected, 0)
creditDue    = max(netCollected - netCharge, 0)
```

Use exact LKR Decimal/established currency representation; no floating-point rounded zero. Respect existing handling of discounts, price revisions, credits, reversals and invalid uninitialized cases. Reuse single financial summary service for UI, settlement, snapshot and closure validation.

- A valid zero-price agreement can be settled without a receipt. An uninitialized or inconsistent migrated package is not assumed zero; require authorized setup or reconciliation.
- Payment is actual money received. Refund is actual money returned. Waiver is an authorized noncash adjustment. Price revision changes agreed amount. Do not interchange these operations.
- An outstanding balance of 0 with a positive refundable credit is not fully balanced.

### 5.2 Allowed settlement paths

| Current financial state | Ordinary finalization policy |
| --- | --- |
| Outstanding > 0 | Block until collected and/or authorized waiver resolves all remainder |
| Outstanding = 0 and credit = 0 | Allow financial prerequisite |
| Outstanding = 0 and credit > 0 | Block until actual refund or other supported authorized credit resolution |
| Uninitialized/inconsistent ledger | Block until existing finance initialization/reconciliation |
| Explicit zero-price agreement, no credit | Allow |

Options:
1. Record actual full remaining payment through existing payment/receipt workflow.
2. Explicitly waive the full outstanding amount using existing authorized waiver/adjustment workflow.
3. Record actual partial payment, then explicitly waive remaining amount.
4. If price was truly renegotiated, use existing explicit price revision/class amendment flow first; recompute remaining amounts.
5. Where price reduction/overpayment created credit, resolve using existing authorized refund or confirmed credit resolution; never assume paid credit is forfeited.

Do not create automatic charges on issuance, automatic refunds on abandonment, silent discounts, fake waiver receipts or zeroing of stored balance. Do not permit new ordinary terminal closure with KEEP_RECEIVABLE.

### 5.3 Waiver permissions, reason and attribution

- A waiver must be explicit, financially authorized and limited to actual collectible outstanding amount at commit. Nonblank reason/note mandatory; actor from auth context, actual recording timestamp from server.
- Completion/abandonment permission alone does not confer waiver authority. If staff lacks waiver permission, show pending settlement and allow an authorized colleague to apply waiver.
- For an inline finalization option to waive the full current remainder, require current reviewed balance and expected finance revision. Never accept a blanket "waive whatever is due at commit" against stale review.
- For partial payment + waiver, actual payment is recorded using normal receipt details and recompute before waiver. Reuse existing distinct waiver permissions, ledger links, reversal/correction semantics.
- Preserve price agreement, revisions, cash receipts, refunds, waiver adjustment and amount separately for reporting.
- A waiver is not an indication that the customer paid cash. Do not mark payment-in-full when settlement was partly or wholly waived; expose derived settled with waiver as appropriate.

Illustrative settlement:

| Event | Agreed package | Net collected | Waived | Outstanding |
| --- | ---: | ---: | ---: | ---: |
| Before settlement | 25,000 | 20,000 | 0 | 5,000 |
| Actual additional payment | 25,000 | 22,000 | 0 | 3,000 |
| Authorized remaining waiver | 25,000 | 22,000 | 3,000 | 0 |

The application is SETTLED. Actual cash collected is LKR 22,000, not LKR 25,000.

### 5.4 Customer credit / refundable balance

Example: Customer paid LKR 25,000, then an agreed class amendment reduces package to LKR 20,000. Outstanding is zero but customer credit is LKR 5,000.

- Show refundable credit as a separate settlement blocker.
- Record an actual authorized refund using existing ledger or an explicitly supported, auditable credit-resolution transaction if policy permits. Do not introduce an arbitrary "clear credit" action, automatically convert customer credit into revenue, or record a refund that did not actually occur.
- Recheck exact ledger state after resolution; ordinary new terminal closure requires outstanding = 0 AND unresolved credit = 0.
- If existing finance architecture has no safe refund/credit resolution, identify the gap and enable only the existing proper resolution path; do not invent cash transactions. Leave closure blocked and report the limitation until supported.

### 5.5 Atomic closure and financial permissions

Prefer reusing independent payment/refund commands because they record real cash events that may occur before finalization. Actual payment remains valid if later closure fails.

- Finalization re-reads canonical current financial state under transaction and validates zero outstanding/credit. Require expected finance/application revision or equivalent stale-review protection.
- A selected inline authorized waiver as part of finalization must be atomic with waiver adjustment, closure snapshot, stage/lifecycle change and audit. If any guard fails, roll back selected inline waiver and closure; no half-finalized state.
- If the architecture cannot safely support atomic combined choices, expose explicit settlement commands then separate closure, rather than pretending partial writes are atomic. Do not silently discard selected financial actions.
- Prevent race with simultaneous cash receipt/price change/refund/waiver/revision. Use consistent application and finance lock/version strategy already in Chunk 9C.
- Do not force reversal of independently recorded actual payments/refunds when closure fails.

### 5.6 Legacy closure and post-closure adjustments

- Do not rewrite previously retained receivables or historical closure snapshots from older policy. Continue existing authorized receipts/refunds for grandfathered cases and privileged historical correction consistent with the existing financial domain.
- Ordinary package amendments/financial mutations on finalized applications remain constrained by existing policy. A legitimate later correction must be explicitly authorized, append-only/audited where applicable and visible as post-closure change, not a normal way to bypass the new guard.
- Historical snapshot reflects actual finances at time of closure; current live financial summary reflects subsequent authorized adjustments. A correction must not silently reopen or change terminal lifecycle or actual DMT licence evidence.

## 6. Chunk 16C — Successful application completion

### 6.1 Readiness summary

Provide a backend-derived summary for the existing application Stages → Licence Issuance accordion and finalization UI:

- Current lifecycle, requested classes, confirmed applicable required classes, effective passed classes, missing/review-required class IDs/reasons and practical-test prerequisite.
- Actual issued class coverage, source permit/result references, effective final issuance evidence confirmation, official issue date, optional stated expiry and optional document metadata.
- Current canonical financial position (authorized projection), settlement status, outstanding/credit, waiver/refund actions permitted, current revision.
- Pending operational activities or external appointments requiring resolution, if any.
- Derived capabilities: `canRecordIssuance`, `canAttachDocument`, `canComplete`, `canRecordPayment`, `canWaive`, `canResolveCredit`, `canAbandon` and actionable blocking reasons under existing permission patterns.
- Distinguish "not ready", "ready to record endorsement", "endorsement confirmed — settlement pending", "ready to complete", "completed" and "abandoned" through derived labels; no permanent card or postal status.

Use capability hints as UI affordances only. Enforce every guard again on mutation under transaction. Do not leak financial/medical content to roles without access; show minimal permitted blocker information.

### 6.2 Finalization command

The user selects **Mark licence issued & complete application**. This is the school's administrative final step, not an action that issues an official licence.

Required:
1. Authenticate authorized actor, active tenant, verified branch and application scope; application ACTIVE and eligible for transition.
2. Re-read/lock relevant current application/class configuration, effective practical-test evidence, review state, actual issuance evidence, financial version and closure state.
3. Verify nonempty current requested class set and all current applicable required tests effectively passed; relevant material reviews resolved.
4. Verify actual confirmed final DMT endorsement covers current applicable issuance classes. If evidence is supplied in this command, validate and record through the shared issuance use case. Optional copy can be attached from validated upload (or null); no document upload required.
5. Verify no unresolved operational activity prevents ordinary closure; execute allowed pending school booking cleanup only through existing scoped lifecycle integrations. Do not fabricate completion, absence or official cancellation.
6. Execute an explicitly selected authorized inline waiver if supported and reviewed; re-evaluate canonical financial summary. Enforce outstanding = 0 and unresolved credit = 0, valid initialized/consistent ledger.
7. Persist closure snapshot, authenticated actor, finalizedAt, completion reason/note (optional for normal success unless existing policy requires more), applicable stage transition and application status COMPLETED atomically with selected inline actions and audit.
8. Return refreshed application detail, financial/issuance/closure summary according to access permissions.

Illustrative command:

```json
{
  "licenceIssuanceId": "confirmed-issuance-id",
  "expectedApplicationRevision": 8,
  "expectedFinancialRevision": 4,
  "notes": "School application completed after confirmed endorsement and settlement"
}
```

An inline waiver, if used, must include explicit authorized amount and reason bound to current revision. In a one-step evidence-and-completion variant, include the evidence payload instead of existing issuance ID and require both issuance/finalization permissions. Do not allow client-supplied status, final balance, actor or application class outcome.

### 6.3 Stage and lifecycle semantics

- Reuse existing LICENCE_ISSUANCE stage. The stage's authoritative underlying fact is the recorded actual effective issuance evidence. If existing stage system completes this stage immediately on confirmed full official endorsement, expose financial settlement/finalization separately; if the project uses final stage completion as the school's end-of-process milestone, mark it complete transactionally on final closure and still expose endorsement confirmed separately. Select one compatible convention with reviewer and document/test it. Never conceal actual confirmation while awaiting money.
- Use central lifecycle/stage transition services, not direct arbitrary Prisma status updates. COMPLETED means true successful school case closure, not simply all tests passed or a payment fully received.
- Do not automatically set COMPLETED after the final practical pass, after saving endorsement, after uploading a file or after last payment. Require explicit finalization action.
- Do not manufacture completion of advisory training stages or retrospective official eligibility. Preserve actual outcomes and history.
- Mark completion at server current timestamp (not issue date). The application may have been officially endorsed earlier; retain both dates.
- One effective terminal transition per application; duplicates/idempotent retries return original closure, do not create duplicate snapshot, waiver or audit. A conflicting terminal action after successful closure is rejected.

### 6.4 Class changes around issuance

- Before full endorsement confirmation, existing authorized class amendments remain the authority. On add/withdrawal, recompute test prerequisites and required issuance coverage. Preserve valid existing evidence; no automatic issuance of newly requested class.
- If Class A/B pass and B1 fails then B1 is legitimately withdrawn, current test prerequisite is satisfied when A/B remain effective passes. Actual final endorsement must cover A/B; record them in issuance snapshot. Do not delete B1 records or automatically reverse fees/charges.
- If an added class becomes required before final endorsement, aggregate readiness becomes incomplete until applicable tests/endorsement resolved or class withdrawn.
- Avoid ordinary amendments that contradict already confirmed full actual issuance while awaiting school settlement. Do not silently relabel an issued class or discard actual official evidence. Require explicit authorized reconciliation or separate subsequent application per existing policy and confirmed facts.
- Once finalized, no ordinary class addition/removal or edit to issuance coverage. Historical official corrections may flag material discrepancies but must not auto-reopen application, revoke an official licence, alter closed finance snapshot or erase previous evidence.

### 6.5 Financial closure snapshot

Reuse existing Chunk 9C finalization snapshot/record. Conceptual fields:

```ts
ApplicationClosureSnapshot {
  id
  tenantId
  licenceApplicationId
  terminalStatus
  licenceIssuanceId?           // required for successful completion
  currentPackagePriceRevisionId
  originalAgreedPrice?         // where supported by existing summary
  finalAgreedPrice
  totalReceipts
  totalRefunds
  netCollected
  netWaived
  outstandingBeforeClosure?
  creditBeforeClosure?
  outstandingAtClosure         // 0 for new ordinary closure
  refundableCreditAtClosure    // 0 for new ordinary closure
  settlementDisposition        // existing suitable representation
  closureReason?
  finalizedByUserId
  finalizedAt
}
```

- Snapshot authentic current financial position at closure (include pre/post for selected inline waiver where existing model supports). All referenced source records remain retrievable by authorized readers.
- Preserve exact receipt, refund, waiver and price history, IDs, reason and actor. Do not duplicate monetary transactions in issuance entity.
- Historical snapshot immutable under normal operations; later authorized corrections/post-closure finance must not rewrite what was true at original closure. Distinguish snapshot from current balances.
- Reuse existing enum/source fields, adapting final settlement status or disposition as required. Deactivate KEEP_RECEIVABLE only for new ordinary terminal actions; keep historical value readable.
- Closure snapshot, selected inline financial adjustment, status/stage and audit must share a transaction/established equivalent consistency boundary.

---

## 7. Chunk 16D — Application abandonment and other terminal paths

### 7.1 Abandonment request

Allow appropriate authorized staff to abandon a DRAFT, ACTIVE or ON_HOLD application under existing domain rules.

- Mandatory nonblank abandonment reason and actor/time. Reuse existing reason code + note if appropriate. Do not require an exhaustive hardcoded reason catalogue; optional structured common reasons may improve reporting if existing convention supports.
- Example reasons: customer discontinued, relocated, changed school, repeated failures and chooses not to continue, school unable to continue, unresponsive customer. Do not automatically abandon after inactivity, failed exam or expired learner permit.
- Same settlement rule as successful completion: outstanding = 0 and unresolved credit = 0. Collect, waive with separate mandatory reason, negotiate legitimate price revision or resolve credit/refund through existing finance module.
- The abandonment reason and waiver reason are different. Preserve both; one does not implicitly authorize the other.
- Abandonment never fabricates a licence issuance or official rejection. Preserve actual partial clinical/training/exam/permit/endorsement evidence, including failures, passes and withdrawn classes.

Example:

| Financial position | LKR |
| --- | ---: |
| Agreed package | 25,000 |
| Actual cash collected | 10,000 |
| Explicit authorized remaining waiver | 15,000 |
| Outstanding | 0 |
| Unresolved refundable credit | 0 |

After reason, operational resolution and zero balances, ABANDONED is permitted. Cash collected remains 10,000, waived amount 15,000 (not income collected). If the agreed package is renegotiated, use actual existing price revision; no automatic write-off or refund.

### 7.2 Resolve pending operational work before terminal closure

Use existing application lifecycle guards and module-specific cancellation/resolution use cases from Chunks 11–15. Do not directly mass-update other module states from a closure controller.

| Existing activity | Required handling |
| --- | --- |
| Future school theory/practical training booking | Cancel only this application's pending booking with reason and audit, preserving the group session and others' bookings |
| In-progress individual driving activity | Must be factually ended via authorized existing instructor activity-end command before closure; no fabricated end time or admin proxy |
| Completed training session / attendance / feedback | Preserve historical facts; no automatic sufficiency or absence |
| Scheduled future DMT written/practical appointment | Resolve in accordance with actual external status; record real cancellation if confirmed, or explicit established historical review/operational resolution without pretending DMT cancelled |
| Exam actually conducted, result outstanding | Retain as outstanding official evidence and resolve through existing reported result/reconciliation path; never cancel or mark absent to bypass closure |
| Recorded learner permit / issued class / official result | Preserve historical evidence; no fabricated revocation, deletion or status rewrite |

- Check for unresolved activities/appointments in readiness, show actionable items and use normal permission/actor rules. Integrate existing minimal cleanup only where established; require explicit resolution/review where the actual external status is uncertain. If existing module lacks a safe authorized historical disposition, block and identify needed resolution; do not create fictional outcomes or unrestricted bypasses.
- Preserve sessions even if cancelling this applicant's pending bookings; do not cancel everyone or modify vehicle ledger/odometer history.
- Distinguish upcoming school bookings from government appointments. An administrative abandonment declaration does not cancel a DMT appointment externally or erase an examination already taken.
- Apply equivalent operational closure checks to successful completion so new finalized cases do not retain dangling ordinary upcoming training bookings/live driving. Explicitly record factual closure/disposition of residual appointments.
- Ordinary complete/abandon cannot race with new training/exam enrolment or individual activity start; coordinate shared application lifecycle invariants transactionally.

### 7.3 Application already has confirmed final licence evidence

- If actual final temporary licence issuance is confirmed yet the school has an outstanding balance, normal path is financial settlement and successful completion, not abandon to avoid debt or invalidate actual licence.
- Reject ordinary abandonment that misrepresents an already fully issued application. If exceptional legitimate administrative closure reason or incomplete/contradictory official evidence needs resolution, use explicit authorized reconciliation; preserve actual official evidence and review. Do not silently erase or turn an issued licence into an abandoned official outcome.
- Partial class endorsement does not mean the entire school application is completed; preserve known actual coverage when a remaining process is legitimately abandoned/withdrawn, using existing policy/review.
- No cancellation of an issued official licence, no credential revocation, no permanent card action and no DMT authority claim in this module.

### 7.4 Terminal command

Illustrative:

```json
{
  "reason": "Customer discontinued the application after written examination",
  "expectedApplicationRevision": 6,
  "expectedFinancialRevision": 3
}
```

Optional explicitly authorized inline waiver as described in 16B; real receipts/refunds use established separate actions.

Within one consistency boundary:
1. Authorize correct tenant/branch/actor and abandonment permission.
2. Require permitted open lifecycle; nonblank reason; check actual issuance facts and current evidence/review.
3. Recheck/resolve allowed pending operational records and block unresolved live activities or material external evidence requiring action.
4. Re-evaluate canonical finance with selected reviewed authorized waiver if any. Require exact outstanding = 0 and refundable credit = 0.
5. Write existing closure snapshot, reason, terminal status ABANDONED, authenticated finalizedByUserId and time, audit, and release unique open-case slot.
6. Return refreshed historical detail; no normal future progression.

- For active or on-hold application needing settlement, leave existing lifecycle in open state if abandoned action fails. Do not mark ABANDONED with retained receivable.
- Existing CANCELLED or REJECTED commands must enforce the same strict financial settlement and operational integrity, while preserving their own applicability, evidence and reason guards. Do not turn rejection into abandonment automatically or invent an official DMT rejection. Do not introduce a generic terminal-status setter.
- Idempotent same closure request should return existing result; competing completed/abandoned requests must have one committed terminal outcome.

---

## 8. Chunk 16E — Integration, security and future reporting

### 8.1 API contracts

Match actual existing application/finance/document routes; use central terminal commands rather than parallel status endpoints.

```http
# Application detail / readiness
GET  /tenant/licence-applications/:applicationId/licence-issuance
GET  /tenant/licence-applications/:applicationId/finalization-readiness

# Record official endorsement evidence without closing the school case
POST /tenant/licence-applications/:applicationId/licence-issuance

# Optional document reference on the evidence (reuse existing upload endpoints)
PUT  /tenant/licence-applications/:applicationId/licence-issuance/document

# Explicit authorized historical correction / reconciliation, if consistent with existing API
POST /tenant/licence-applications/:applicationId/licence-issuance/correct

# Reuse/extend existing terminal transition services/routes
POST /tenant/licence-applications/:applicationId/complete
POST /tenant/licence-applications/:applicationId/abandon

# Existing finance routes only (illustrative)
# POST .../payments
# POST .../financial-adjustments/waive
# POST .../refunds
```

- Reuse existing application financial summary/history and document prepare/finalize/download interfaces. No new payment gateway or uploads system.
- Complete may refer to confirmed evidence or atomically record explicitly provided valid evidence if both permissions granted. No generic PATCH to lifecycle/issuance status.
- Input DTOs validate IDs, distinct class arrays, source membership, date-only formats and date bounds, optional file refs, nonblank reason, text limits, exact monetary representation, expected revision and applicable state. Actor, tenant, operational branch, stage status, financial calculation and server action timestamps are derived.
- Return actionable structured blockers and current authorized summary; stale state triggers refresh/review instead of blind retry.
- Use existing API response/error style, not duplicate parallel conventions.

Example readiness projection (conceptual, authorization-filtered):

```json
{
  "applicationStatus": "ACTIVE",
  "practicalTestPrerequisiteMet": true,
  "requiredClassCount": 2,
  "effectivePassedClassCount": 2,
  "officialEndorsementConfirmed": true,
  "issuedDate": "2026-12-26",
  "financialSettlement": {
    "outstanding": "5000.00",
    "refundableCredit": "0.00",
    "settled": false
  },
  "canComplete": false,
  "blockingReasons": ["OUTSTANDING_BALANCE"],
  "canRecordPayment": true,
  "canWaive": false
}
```

Potential error codes (adapt to established conventions):
- APPLICATION_NOT_ACTIVE / APPLICATION_ALREADY_FINALIZED
- INCOMPLETE_REQUIRED_PRACTICAL_TESTS
- ISSUANCE_CLASS_COVERAGE_MISMATCH
- OFFICIAL_ENDORSEMENT_NOT_CONFIRMED
- ISSUANCE_RECONCILIATION_REQUIRED
- APPLICATION_FINANCIAL_UNINITIALIZED_OR_INCONSISTENT
- APPLICATION_OUTSTANDING_BALANCE
- APPLICATION_REFUNDABLE_CREDIT_UNRESOLVED
- FINANCIAL_REVIEW_STALE
- APPLICATION_OPERATIONAL_ACTIVITY_UNRESOLVED
- ABANDONMENT_REASON_REQUIRED
- ISSUANCE_ALREADY_CONFIRMED_REVIEW_REQUIRED

These are hard blockers where applicable, not general acknowledge-to-bypass warnings. Preserve specific permission/access errors without leaking inaccessible records.

### 8.2 Authorization and tenant isolation

Use current RBAC and existing finance/lifecycle permissions. Conceptual permission separation:

| Capability | Rule |
| --- | --- |
| View issuance and stage readiness | Authorized tenant/branch/application read |
| Record actual endorsement / optional evidence | Explicit issuance-evidence write permission |
| View finance amounts/history | Existing finance read permission |
| Record payment | Existing payment-record permission |
| Waive money | Existing financial waiver permission |
| Record refund/credit resolution | Existing authorized financial adjustment/refund permissions |
| Complete application | Explicit authorized successful-finalization permission |
| Abandon/cancel/reject | Existing appropriate terminal-transition permission |
| Correct finalized evidence/finance | Elevated explicit correction/reconciliation permission with reason and audit |

- Do not assume all instructors/front desk users have finance or terminal lifecycle authority. Use permission-based access, not hardcoded role labels. Default grants should follow existing application/finance conventions and be reviewed.
- Evidence recorder does not become a DMT examiner/issuer. Finalization permission does not allow waive/refund. If no finance mutation selected, an authorized finalizer may close a truly settled case according to existing read/access policy.
- Tenant access/subscription guard must apply to reads/writes according to existing authorized access/recovery policy. If TenantAccess is still unenforced, flag release gap and integrate established guard; do not claim protections not implemented.
- Validate X-Branch-Id belongs to tenant and actor is entitled to application's operational branch. Scope class, permit, result, document, finance and closure lookups by application and tenant; validate actual relation nesting.
- Keep customer sensitive PII, medical restrictions/documents, scanned temporary licence, financial amounts, signed URLs and historical records permission-scoped; no public attachments or raw upload keys in audit/logging. Do not expose full financial history simply because a role can view issuance.
- Historical access remains tenant/branch scoped even after staff deactivation, tenant suspension, application closure or vehicle/class catalogue changes. Retain historical actor attribution per existing storage/referential policy.
- No school subscription invoices or plan-limit changes. This is the school-to-customer application financial ledger only.

### 8.3 Transaction and concurrency rules

Follow project Prisma transaction abstractions and lock/version conventions. Use database-enforced uniqueness and transactional integrity where practical. Important concurrency cases:

- Two simultaneous endorsement confirmations: one effective final record, idempotent exact duplicate, conflicting evidence requires review.
- Record endorsement vs class amendment, pass correction, permit restriction reconciliation or finalization: validate current eligible class set and required source evidence consistently.
- Two staff finalize same case: only one status transition, one closure snapshot, no duplicate inline waiver or audit. Complete vs abandon also must have one committed outcome.
- Finalization vs cash receipt/refund/waiver/price revision/class amendment: recheck financial version, canonical balance and valid class state at commit. Prevent stale review from closing nonzero balance or double waiver.
- Finalization vs new school enrolment, active training start, exam scheduling, actual result/correction, appointment change: enforce central application status and operation guards. No new normal work can be committed against finalized case; resolve facts already recorded rather than erase them.
- Finalization vs correction/review of practical pass or issuance evidence: no false authoritative closure from stale readiness. After closure, authorized correction preserves/flags history without silently reopening or revoking official licence.
- Upload reference vs correction/finalization: only authorized finalized file refs; preserve audit and idempotent associations; no DB transaction held during storage network.
- Release unique open-case slot atomically with terminal transition. Concurrent new application creation obeys existing uniqueness constraints (including branches/application types under same tenant).

Use consistent locking order and existing retryable conflict handling. Ensure central closure guard shared by every terminal path. Tests must demonstrate database concurrency, not only mocked service checks. If separate transaction contexts prevent all-or-nothing inline financial action/cleanup, use explicit pre-resolution commands and honest separate semantics; report any remaining integration limitations rather than inventing atomicity.

### 8.4 Audit and historical evidence

Retain actual prior records rather than rewriting/removing:
- Applicant snapshot/photo, requested/withdrawn class history, application documents and optional scans.
- Medical assessments and operational restriction evidence.
- Written/practical training sessions and participation, actual individual driving duration, feedback, absence and cancellation history.
- Official written/practical exam appointments, results, corrections, attempts and vehicle evidence.
- Learner permits, class entitlements and linked official endorsement evidence.
- Issuance confirmation, date/covered classes, optional scan, source references, amendments and privileged corrections.
- All package price revisions, payments/refunds/waivers/reversals, financial source links and closure snapshot.
- Status history, abandonment/completion/rejection/cancellation reason where applicable, authenticated actors and actual timestamps.

Audit events follow existing module patterns, including:
- Endorsement recorded; coverage and optional document attached/replaced; factual correction/reconciliation.
- Final settlement reviewed, applicable waiver/refund/payment events via existing financial audit, finalization attempted/rejected according to existing safe logging practice.
- Pending operational bookings cancelled/resolved attributable to closure.
- Application completed or abandoned, reason, financial snapshot/reference, effective issuance ID and finalizing actor.
- Authorized post-closure correction and downstream impact flag.

Do not retain sensitive data indefinitely merely because a record is historical; apply existing authorized retention/privacy/deletion/legal hold policies. Do not expose historical document or medical contents in general analytics. No unaudited hard delete, cascade removal of evidence or normal reopening. If actual official/financial evidence later changes, use explicit privileged correction and audit; do not silently rewrite closure snapshot or original staff identity.

### 8.5 Reporting foundations (not dashboard implementation)

| Metric | Authoritative source / semantics |
| --- | --- |
| Applications successfully completed | COMPLETED transition and finalized date |
| Applications abandoned | ABANDONED transition and reason |
| Completion rate | Defined cohort/denominator of applications, avoid equating licences with all class attempts |
| Time to complete | Application creation/registration to administrative finalization |
| Time to official issuance | Registration to confirmed actual issue date, distinguish from finalization delay |
| Licences issued by date | Effective actual issuance record and issue date, not recording/closure date |
| Classes issued | Immutable issued class snapshot; distinguish one applicant/issuance from multiple classes |
| Cash collected | Effective receipts and refunds/corrections by proper actual transaction dates; not agreed package or waiver |
| Waived amount | Actual authorized waiver adjustments separately |
| Refunds / customer credits | Actual refund/credit ledger and balance |
| Final settlement snapshot | Historical closure snapshot, separate from subsequent authorized correction/live ledger |
| Open receivables | Current unresolved collectible balances, including grandfathered closed receivables where applicable; do not net customer credits across cases |
| Realized collections per package | Net collections under existing accounting/reporting convention, not automatic earned-revenue recognition |

Persist accurate issue, recorded, payment and finalized timestamps with local calendar semantics. No reporting engine, accounting/tax determination, analytics dashboard, automated reminder or SMS/email in this chunk.

---

## 9. Frontend integration contract (tenant app)

Existing `drivingschoolhq` Next.js BFF architecture: browser fetches only `/api/proxy/tenant/...`; no frontend database or browser-visible backend tokens. Backend implements APIs; frontend follows established app routes, hooks, TanStack Query, shadcn/ui forms and toasts.

### 9.1 Application Stages accordion

No new sidebar item.

- Practical test stage shows current required class results and independent readiness.
- Licence Issuance expanded section shows current class coverage, required actual endorsement confirmation, issue date, optional official expiry if present, optional notes, source permit(s) and optional scanned document upload/reference.
- Allow authorized user to save actual endorsement evidence before settlement. Display actual confirmation and recording time separate from application finalization.
- Show "Requires practical test / review", "Ready to record licence endorsement", "Endorsement confirmed — awaiting settlement", "Ready to complete" or historical closure labels based on backend summary; not new lifecycle status values.
- If a required failed class is withdrawn, re-fetch server readiness/current remaining classes; preserve historical attempt evidence in prior stage.
- Allow optional accepted PDF/image using existing upload mechanism. Empty file valid. Do not represent file upload as official verification or require permanent card details.

### 9.2 Financial settlement and complete action

- Show authorized canonical summary: package agreed amount (revised), payments, refunds, net collected, waived amount, outstanding and refundable credit.
- If outstanding > 0, provide normal existing record-payment action and, for authorized staff, waive remaining balance with mandatory reason; support partial payment then waiver. Re-fetch actual server amounts/revision after each action.
- If refundable credit > 0, show separate required resolution via existing authorized refund/credit route. No fake zeroing.
- If all checks met, offer explicit Mark licence issued & complete application action. Show final confirmation with effective issued classes and financial settlement as permitted. Require appropriate permission.
- If user lacks finance capability or readiness stale, return actionable blocker and refresh. Frontend calculation alone cannot authorize completion.
- Finalized application read-only under ordinary paths, show actual issue date, finalized time/actor, historical class and financial closure snapshot. No permanent licence card tracking/delivery fields.

### 9.3 Abandonment action

- Existing application actions menu/authorized transition dialog: mandatory reason, financial settlement summary and outstanding operational blockers.
- Reuse same settlement UI, existing payment/waiver/refund hooks and actual server summary. Abandonment note and financial waiver note are separate mandatory inputs when applicable.
- Pending activity controls link to relevant existing module; no fabricated bulk close. Confirm terminal nature and preserve history.
- On success, show ABANDONED and closure metadata, prevent ordinary operations/further exams/training.
- No direct lifecycle PATCH or normal reopen button.

### 9.4 Data consistency

- Domain hooks under `hooks/`, shared types in `types/`, route/feature components following current folder pattern. Reuse existing BFF auth, permissions, branch context and query conventions.
- Invalidate/refetch application detail/list, stage and class readiness, issuance evidence, finance summary/history, affected training/exam bookings and future reporting counts after mutations. Do not rely on a stale five-minute cached balance when finalizing.
- Handle server conflict/expected revision with refresh and clear review prompts. Do not auto-retry a stale waiver or finalization against newly changed balance.
- No customer app, QR changes, postal status UI, permanent licence number generation, new receipt editor or admin platform changes.

## 10. Acceptance criteria and verification

Use existing unit/service, Prisma repository/integration and API/e2e test patterns. Real DB integration tests should verify concurrency/atomicity; mocked unit tests alone do not prove race safety.

### 16A — Issuance evidence

- [ ] A/B passed, B1 failed: final issuance not normally eligible. Withdraw B1 legitimately: A/B effective passes meet practical prerequisite; actual confirmed endorsement for A/B required.
- [ ] All requested applicable classes effectively passed but DMT endorsement not confirmed: cannot complete.
- [ ] Correctly distinguish genuine not-required applicability, no remaining class set, unreviewed reported pass and valid effective pass; empty set cannot enable normal issuance.
- [ ] Evidence confirmed for correct application and actual issued class coverage, linked existing relevant permit/result evidence; source records from another class/application/tenant rejected.
- [ ] Actual official issued date and server confirmation time distinct; optional stated expiry supported, no default learner expiry, mandatory licence number or generated credential.
- [ ] Different class endorsement dates/permits preserved where applicable; no assumed full coverage from partial evidence.
- [ ] Optional scanned PDF/image attached through existing safe upload lifecycle; missing file allowed; reject foreign/unfinalized file, wrong purpose/reference; preserve prior reference/history via authorized correction.
- [ ] All required test passes and endorsement confirmation can be recorded despite outstanding school balance; application remains ACTIVE, not completed.
- [ ] DRAFT/ON_HOLD/finalized ordinary official progression blocked; actual historical external evidence retained only through established authorized reconciliation without normal progression.
- [ ] No permanent card, delivery, postal tracking or separate licence credential workflow introduced.
- [ ] Repeated endorsement requests safe, one effective record; stale/conflicting write or class correction cannot forge eligibility.

### 16B — Financial settlement

- [ ] Positive outstanding balance blocks ordinary completion, abandonment and other supported terminal transitions, even with discretionary reason/old KEEP_RECEIVABLE disposition.
- [ ] Fully paid application settles. Partial payment plus explicit authorized waiver settles exactly. Full outstanding waiver settles without creating cash receipt.
- [ ] Example LKR 25,000 agreed / 20,000 paid / 2,000 additional actual payment / 3,000 waiver → agreed 25,000, cash 22,000, waiver 3,000, outstanding 0; not cash collected 25,000.
- [ ] Waiver reason mandatory; unauthorized waiver blocked; exact amount cannot exceed collectible balance, no stale blanket override, no double waiver.
- [ ] Explicit zero-price agreement can settle; uninitialized/inconsistent financial record does not assume zero.
- [ ] Positive refundable credit blocks ordinary closure until resolved through correct existing authorized refund/adjustment; no automatic refund/forfeit.
- [ ] Payment/refund recording independent from actual official endorsement and finalization; previously recorded real receipt not undone by failed closure.
- [ ] Atomic selected inline waiver + closure if supported; a failing closure rolls back selected inline waiver, not unrelated prior real payments. Alternatively explicit independent commands with truthful semantics.
- [ ] Current exact summary and stale revisions validated server-side under concurrent receipt/price revision/refund/waiver.
- [ ] Grandfathered historical closed receivables preserved with actual outstanding/correct historical snapshot and existing authorized resolution; no migration silently waives or reopens them.

### 16C — Completion

- [ ] Only authorized ACTIVE application with nonempty current requested class set, all required effective passes/other required evidence, confirmed actual final endorsement, resolved operations and outstanding = credit = 0 can be completed.
- [ ] Do not complete after last pass, evidence confirmation, optional upload or last payment automatically. Explicit complete command mandatory.
- [ ] Completed status, applicable stage projection, authentic closure snapshot, actor/time and audit committed atomically.
- [ ] Official issue date may precede server record date and finalization date; all retained. Issued coverage snapshot survives later global catalogue/permit changes.
- [ ] Result correction/additional class/withdrawal before closure recomputes readiness using current evidence. Do not allow class changes that silently contradict confirmed full issuance. No fabricated advisory training outcomes.
- [ ] Failed completion preserves open app, actual prior endorsement and legitimate earlier financial transactions. Concurrent complete requests cannot duplicate closure/waiver; competing abandon rejected after successful completion.
- [ ] Normal finalized edits/add class/enrol/start exams or training/reopen blocked; customer can start a valid subsequent application through existing unique-open-case rule.
- [ ] Privileged correction preserves original official/closure evidence, flags downstream review, no automatic DMT credential revocation, status reopening or snapshot rewrite.

### 16D — Abandonment / remaining terminal paths

- [ ] Authorized DRAFT/ACTIVE/ON_HOLD abandonment with mandatory reason, zero outstanding/credit, appropriate operational resolution succeeds; no licence issuance fabricated.
- [ ] Separate abandonment and waiver reasons retained, actor/time and exact financial snapshot correct.
- [ ] LKR 25,000 agreed / 10,000 paid / 15,000 remaining explicitly waived → ABANDONED, no outstanding, actual collected 10,000 and waiver 15,000.
- [ ] Abandonment without reason, with unresolved balance/credit/live individual driving, or conflicting actual full issuance blocked under normal policy.
- [ ] Future pending school training enrolments resolved for only this applicant; other applicants/group session unaffected. No invented end times, absence, DMT cancellation or result.
- [ ] Pending official exam actual conduct/results preserved and resolved/reviewed appropriately. External appointment not falsely cancelled by administrative abandon. Actual partial official evidence retained.
- [ ] Existing CANCELLED/REJECTED terminal routes (if supported) cannot use old KEEP_RECEIVABLE to bypass settlement; preserve established official rejection/cancellation guards and history.
- [ ] Finalized application history, original snapshot, QR identity and class/finance/training/exam records preserved, authorized historical read only.

### 16E — Integration and regressions

- [ ] Every read/write verifies tenant access, branch scope, parent application ownership and relevant permission. Cross-tenant branch/class/permit/result/finance/file IDs do not leak or mutate data.
- [ ] Separate issuance, completion, abandonment, finance read/payment/waiver/refund and correction permissions; staff without financial permission cannot inline waive/refund or bypass closure.
- [ ] History/summaries correctly distinguish official issuance date vs school completion date, current live vs historical closure finances, cash vs waiver/refund, one application vs multiple issued classes.
- [ ] No mandatory new upload, generated credential, permanent licence tracking, new ledger, new duplicated finalization endpoint or arbitrary status mutation.
- [ ] Real DB concurrency tests: competing evidence confirmation, complete vs abandon, duplicate finalization, finalization vs price/receipt/refund/waiver, class amendment or pass correction, training activity start/new booking, one-open-application uniqueness and upload linkage.
- [ ] Regression tests for licence application core, finance history/post-closure legacy settlements, class amendments, medical, both training modules, official written/practical exams, learner permit, Student Training ID and tenant access. Preserve existing draft/on-hold training policy and official examination restrictions.
- [ ] Verify schema migration/additive history preservation, indexes, Prisma validate/generate/test migration, relevant unit/integration/e2e tests, lint/typecheck/build and architecture/security review. Report actual commands and outcomes, including failures and unexecuted checks.

---

## 11. Implementation order

| Subchunk | Deliverable | Completion gate |
| --- | --- | --- |
| 16A | Final temporary licence evidence model/service/readiness, class coverage and optional scan | Actual DMT evidence independent of finances, valid classes and optional document verified |
| 16B | Shared strict financial settlement and terminal guard integration | Collect/waive/credit handling and stale balance safety, old receivables preserved |
| 16C | Successful finalization and existing closure snapshot integration | Explicit atomic completion only after evidence, finance and operational readiness |
| 16D | Abandonment and existing terminal path corrections | Reasons, pending activity resolution, strict financial rule applied consistently |
| 16E | API/read contracts, permissions, auditing, historical records and verification | End-to-end and real concurrency tests, migration, regression and review |

Sequence may be adapted to actual dependencies, but do not expose a partial or insecure terminal action. If a prior chunk already implements waiver, snapshot, cancellation or finalization, extend/reuse it; do not rebuild.

## 12. Explicitly out of scope

- Permanent licence card entity, card number generation, mailing address workflow, registered-post tracking, collection/delivery acknowledgement, reminders about permanent card.
- DMT integration, generating/signing/stamping official documents, determining legal validity from a school upload, or automatically issuing/revoking official licence.
- General partial-licence workflow, automatic class entitlement inference, unverified fixed temporary licence expiry or assumed official licence number.
- New financial ledger, subscription invoices, payment gateway, automatic refunds/waivers, automatic cash collection, full accounting, taxation or revenue-recognition system.
- Normal reopening of finalized applications, bulk lifecycle mutation, unaudited deletion or artificial closure of live training/official examination records.
- Customer-facing application, SMS/WhatsApp, separate licence issuance sidebar, dedicated business intelligence/reporting dashboards and production deployment.

## 13. Definition of done

Implementation agent must deliver:
1. Actual Prisma schema/migration and NestJS services/controllers/repositories/DTOs using existing modular architecture and shared source contracts.
2. Explicit record of how existing permit, official practical test, training, stage, documents, finance, closure and tenant access services were reused.
3. Central new strict settlement guard applied to ordinary terminal transitions, with legacy historical receivables explicitly preserved.
4. API/frontend handoff for optional endorsed permit scan, actual issuance confirmation, financial settlement, completion and abandonment.
5. Tests for approved scenarios, especially failed class withdrawal enabling remaining-class issuance, endorsement despite unpaid balance, collect/waive/credit rules, concurrent finalization, operational cleanup, history retention.
6. Independent architecture/security review and fixes.
7. Actual verification commands/results and honest limitations (e.g. missing safe historical evidence reconciliation, credit resolution, operational disposition or TenantAccess guard). Do not claim any unsupported or unverified behavior.

**Final product rule:** A school-side case is successfully completed only after the actual official temporary licence endorsement is recorded for all remaining required classes and the application's financial and operational position is fully resolved. An abandoned case likewise requires explicit reason and settlement. Preserve the truth of the official event, the money actually received/waived/refunded and every meaningful historical operation.

---
