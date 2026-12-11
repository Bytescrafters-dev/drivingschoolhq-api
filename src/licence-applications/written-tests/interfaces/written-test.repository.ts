import type {
  LicenceApplicationStatus,
  PreferredLanguage,
  StageApplicability,
  WrittenTestAttemptStatus,
  WrittenTestEventKind,
  WrittenTestMethod,
  WrittenTestResult,
} from '../../../generated/prisma/enums.js';
import type { PersonRef } from '../../applications/interfaces/licence-application.repository.js';

export const WRITTEN_TEST_REPOSITORY = Symbol('WRITTEN_TEST_REPOSITORY');

export interface AppointmentFields {
  scheduledDate: Date;
  scheduledTime: string | null;
  location: string | null;
  language: PreferredLanguage | null;
  method: WrittenTestMethod | null;
  examReference: string | null;
  appointmentNotes: string | null;
}

export interface OutcomeFields {
  actualExamDate: Date | null;
  attendanceRecordedAt: Date | null;
  attendanceRecordedByTenantUserId: string | null;
  absenceNotes: string | null;
  result: WrittenTestResult | null;
  score: number | null;
  maximumScore: number | null;
  resultReference: string | null;
  resultNotes: string | null;
  resultRecordedAt: Date | null;
  resultRecordedByTenantUserId: string | null;
}

/** Lean attempt row (transaction-safe). */
export interface AttemptRow extends AppointmentFields, OutcomeFields {
  id: string;
  applicationId: string;
  applicationStageId: string;
  appointmentNumber: number;
  status: WrittenTestAttemptStatus;
  rescheduledFromAttemptId: string | null;
  historical: boolean;
  version: number;
  clientRequestId: string | null;
}

export interface NewAttempt extends AppointmentFields {
  tenantId: string;
  applicationId: string;
  applicationStageId: string;
  appointmentNumber: number;
  status: WrittenTestAttemptStatus;
  rescheduledFromAttemptId: string | null;
  historical: boolean;
  scheduledByTenantUserId: string;
  clientRequestId: string | null;
  outcome?: Partial<OutcomeFields>;
}

export type AttemptChange = Partial<AppointmentFields> &
  Partial<OutcomeFields> & {
    status?: WrittenTestAttemptStatus;
    cancelledAt?: Date;
    cancelledByTenantUserId?: string;
    cancellationReason?: string;
  };

export interface AttemptView extends AttemptRow {
  scheduledBy: PersonRef;
  scheduledAt: Date;
  attendanceRecordedBy: PersonRef | null;
  resultRecordedBy: PersonRef | null;
  cancelledAt: Date | null;
  cancelledBy: PersonRef | null;
  cancellationReason: string | null;
  events: {
    id: string;
    kind: WrittenTestEventKind;
    previous: unknown;
    next: unknown;
    notes: string | null;
    actor: PersonRef;
    createdAt: Date;
  }[];
  acknowledgements: {
    id: string;
    warningCode: string;
    details: unknown;
    actor: PersonRef;
    createdAt: Date;
  }[];
  feeRevision: {
    id: string;
    revisionNumber: number;
    previousAmount: string | null;
    agreedAmount: string;
    agreedAt: Date;
    agreedBy: PersonRef;
  } | null;
}

export interface QueueApplication {
  id: string;
  applicationNumber: string;
  status: LicenceApplicationStatus;
  nameWithInitials: string;
  hasPhoto: boolean;
  applicationType: { code: string; name: string };
  writtenTestApplicability: StageApplicability;
  createdAt: Date;
}

/**
 * Official written test attempts of applications (Chunk 12). Scoped by
 * tenant and application; callers check access and hold the application
 * lock for writes. Attempts are never deleted.
 */
export interface WrittenTestRepository {
  /**
   * UNRESOLVED_WRITTEN_TEST_EXISTS / REQUEST_ID_REUSED on the unique
   * indexes.
   */
  create(attempt: NewAttempt): Promise<string>;
  find(tenantId: string, id: string): Promise<AttemptRow | null>;
  findByRequest(
    tenantId: string,
    clientRequestId: string,
  ): Promise<AttemptRow | null>;
  listFor(tenantId: string, applicationId: string): Promise<AttemptRow[]>;
  /** Next application-local appointment number (lock held). */
  nextNumber(tenantId: string, applicationId: string): Promise<number>;
  /**
   * Applies the change and bumps the version, only while the attempt is at
   * `expectedVersion`; false otherwise.
   */
  update(
    tenantId: string,
    applicationId: string,
    id: string,
    change: AttemptChange,
    expectedVersion: number,
  ): Promise<boolean>;
  addEvent(event: {
    tenantId: string;
    applicationId: string;
    attemptId: string;
    kind: WrittenTestEventKind;
    previous?: Record<string, unknown> | null;
    next?: Record<string, unknown> | null;
    notes?: string | null;
    actorTenantUserId: string;
  }): Promise<void>;
  addAcknowledgements(
    acks: {
      tenantId: string;
      applicationId: string;
      attemptId: string;
      warningCode: string;
      fingerprint: string;
      details: Record<string, unknown>;
      actorTenantUserId: string;
    }[],
  ): Promise<void>;

  /** Several relations: call outside transactions. */
  views(
    tenantId: string,
    applicationId: string,
    page: { page: number; pageSize: number } | null,
  ): Promise<{ items: AttemptView[]; total: number }>;
  /** Open applications of the branch where the written test is relevant. */
  queueApplications(
    tenantId: string,
    branchId: string,
    search: string | undefined,
    limit: number,
  ): Promise<QueueApplication[]>;
  attemptsOf(tenantId: string, applicationIds: string[]): Promise<AttemptRow[]>;
}
