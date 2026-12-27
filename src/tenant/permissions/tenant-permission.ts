/**
 * Permissions inside a driving school. Authorization checks must use
 * permissions, never role names.
 */
export const TenantPermission = {
  BRANCHES_MANAGE: 'BRANCHES_MANAGE',
  STAFF_MANAGE: 'STAFF_MANAGE',
  /** See instructors and their profiles (every role). */
  INSTRUCTORS_VIEW: 'INSTRUCTORS_VIEW',
  /** Manage other people's instructor profiles (within staff-policy rules). */
  INSTRUCTORS_MANAGE: 'INSTRUCTORS_MANAGE',
  /** See vehicles and their odometer history (every role). */
  VEHICLES_VIEW: 'VEHICLES_VIEW',
  /** Day-to-day vehicle work: details, status, odometer (every role). */
  VEHICLES_OPERATE: 'VEHICLES_OPERATE',
  /** Fleet changes: register, retire, reactivate, transfer. */
  VEHICLES_MANAGE: 'VEHICLES_MANAGE',
  /** See customers, their profiles and driving conditions (every role). */
  CUSTOMERS_VIEW: 'CUSTOMERS_VIEW',
  /** Register and edit customers, including identity and conditions. */
  CUSTOMERS_MANAGE: 'CUSTOMERS_MANAGE',
  /** Deactivate and reactivate customers. */
  CUSTOMERS_ADMIN: 'CUSTOMERS_ADMIN',
  /** See licence applications and the configuration they use (every role). */
  APPLICATIONS_VIEW: 'APPLICATIONS_VIEW',
  /** Day-to-day application work: drafts, documents, reviews, activation. */
  APPLICATIONS_MANAGE: 'APPLICATIONS_MANAGE',
  /** Close applications: cancel, abandon (and later reject/finalize). */
  APPLICATIONS_ADMIN: 'APPLICATIONS_ADMIN',
  /**
   * Mark licence issued & complete an application (after the endorsement,
   * required tests and a settled balance; a waiver also needs
   * APPLICATION_BALANCE_WAIVE).
   */
  APPLICATIONS_COMPLETE: 'APPLICATIONS_COMPLETE',
  /** Print an application's Student Training ID (card data with its QR). */
  STUDENT_ID_PRINT: 'STUDENT_ID_PRINT',
  /** Identify an application by its Student Training ID QR or number. */
  APPLICATIONS_SCAN: 'APPLICATIONS_SCAN',
  /** See medical assessments: certificates, outcomes, restrictions, history. */
  MEDICAL_ASSESSMENTS_VIEW: 'MEDICAL_ASSESSMENTS_VIEW',
  /** Schedule, record, cancel and correct medical assessments. */
  MEDICAL_ASSESSMENTS_MANAGE: 'MEDICAL_ASSESSMENTS_MANAGE',
  /** Written test training: sessions, rosters, follow-ups (administrative view). */
  THEORY_TRAINING_VIEW: 'THEORY_TRAINING_VIEW',
  /** Create/edit/cancel sessions, assign trainers, enrol, cancel, reschedule, walk-ins. */
  THEORY_TRAINING_MANAGE: 'THEORY_TRAINING_MANAGE',
  /**
   * Can be assigned as a trainer: own sessions, start/complete them (only
   * when assigned), attendance and outcomes on them.
   */
  THEORY_TRAINING_TRAIN: 'THEORY_TRAINING_TRAIN',
  /** Attendance and outcomes on any session of the branch (never start/complete). */
  THEORY_TRAINING_RECORD: 'THEORY_TRAINING_RECORD',
  /** Correct attendance/outcomes and reopen theory training (reason required). */
  THEORY_TRAINING_CORRECT: 'THEORY_TRAINING_CORRECT',
  /** Practical training: sessions, rosters, progress (administrative view). */
  PRACTICAL_TRAINING_VIEW: 'PRACTICAL_TRAINING_VIEW',
  /** Create/edit/cancel sessions, assign vehicles and instructors, book applicants. */
  PRACTICAL_TRAINING_MANAGE: 'PRACTICAL_TRAINING_MANAGE',
  /**
   * Own assigned sessions: accept/decline, run them, book applicants, time
   * driving, record outcomes. The instructor profile decides who can be
   * assigned; this permission (or a role) alone never qualifies anyone.
   */
  PRACTICAL_TRAINING_TRAIN: 'PRACTICAL_TRAINING_TRAIN',
  /** Attendance on any session of the branch (never driving or outcomes). */
  PRACTICAL_TRAINING_RECORD: 'PRACTICAL_TRAINING_RECORD',
  /** Correct records and reopen a class's practical training (reason required). */
  PRACTICAL_TRAINING_CORRECT: 'PRACTICAL_TRAINING_CORRECT',
  /** Official written tests: appointments, results, the workspace (read). */
  WRITTEN_TEST_VIEW: 'WRITTEN_TEST_VIEW',
  /** Schedule, reschedule, cancel, fix appointments, record attendance/results. */
  WRITTEN_TEST_MANAGE: 'WRITTEN_TEST_MANAGE',
  /** Correct recorded results and record past exams (reason required). */
  WRITTEN_TEST_CORRECT: 'WRITTEN_TEST_CORRECT',
  /** Official practical tests: the trial-day workspace, appointments, results (read). */
  PRACTICAL_TEST_VIEW: 'PRACTICAL_TEST_VIEW',
  /** Schedule, reschedule, cancel and update practical test appointments. */
  PRACTICAL_TEST_SCHEDULE: 'PRACTICAL_TEST_SCHEDULE',
  /**
   * Check-in, absence, conduct, the trial vehicle and the official result. No
   * instructor qualification or assignment is involved.
   */
  PRACTICAL_TEST_RECORD: 'PRACTICAL_TEST_RECORD',
  /** Correct recorded outcomes and raise / resolve reviews (reason required). */
  PRACTICAL_TEST_CORRECT: 'PRACTICAL_TEST_CORRECT',
  /** Learner permits: history, per-class validity/readiness, the copy. */
  LEARNER_PERMIT_VIEW: 'LEARNER_PERMIT_VIEW',
  /** Record permits, endorsements, subsequent permits, continuity, copies. */
  LEARNER_PERMIT_MANAGE: 'LEARNER_PERMIT_MANAGE',
  /** Correct, void, record official cancellation/revocation (reason required). */
  LEARNER_PERMIT_CORRECT: 'LEARNER_PERMIT_CORRECT',
  /** Record the DMT-endorsed learner permit (temporary licence) and its copy. */
  LICENCE_ISSUANCE_RECORD: 'LICENCE_ISSUANCE_RECORD',
  /** Correct or void recorded issuance evidence (reason required). */
  LICENCE_ISSUANCE_CORRECT: 'LICENCE_ISSUANCE_CORRECT',
  /** See an application's package price, payments and financial history. */
  APPLICATION_FINANCE_VIEW: 'APPLICATION_FINANCE_VIEW',
  /** Record payments received (including the advance at creation). */
  APPLICATION_PAYMENTS_RECORD: 'APPLICATION_PAYMENTS_RECORD',
  /** Change the agreed package price (discount, correction); reason required. */
  APPLICATION_PRICE_REVISE: 'APPLICATION_PRICE_REVISE',
  /** Reverse mistaken entries and record refunds; reason required. */
  APPLICATION_PAYMENTS_CORRECT: 'APPLICATION_PAYMENTS_CORRECT',
  /** Waive an outstanding balance when closing; reason required. */
  APPLICATION_BALANCE_WAIVE: 'APPLICATION_BALANCE_WAIVE',
} as const;

export type TenantPermission =
  (typeof TenantPermission)[keyof typeof TenantPermission];
