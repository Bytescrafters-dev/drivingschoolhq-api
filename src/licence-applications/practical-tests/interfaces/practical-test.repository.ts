import type {
  LicenceApplicationStatus,
  PracticalTestAttemptStatus,
  PracticalTestAttendance,
  PracticalTestEventKind,
  PracticalTestResult,
  PracticalTestReviewReason,
  PracticalTestVehicleSource,
} from '../../../generated/prisma/enums.js';
import type { PersonRef } from '../../applications/interfaces/licence-application.repository.js';

export const PRACTICAL_TEST_REPOSITORY = Symbol('PRACTICAL_TEST_REPOSITORY');

/** Optional appointment details, editable until the result. */
export interface DetailFields {
  reportingTime: string | null;
  location: string | null;
  examinerName: string | null;
  examReference: string | null;
  appointmentNotes: string | null;
}

export interface VehicleFields {
  vehicleSource: PracticalTestVehicleSource | null;
  vehicleId: string | null;
  vehicleRegistration: string | null;
  vehicleNotes: string | null;
  vehicleConfirmedAt: Date | null;
}

export interface OutcomeFields {
  attendance: PracticalTestAttendance;
  checkedInAt: Date | null;
  checkedInByTenantUserId: string | null;
  actualTestDate: Date | null;
  outcomeRecordedAt: Date | null;
  outcomeRecordedByTenantUserId: string | null;
  absenceNotes: string | null;
  notConductedReason: string | null;
  result: PracticalTestResult | null;
  resultReference: string | null;
  resultNotes: string | null;
  resultRecordedAt: Date | null;
  resultRecordedByTenantUserId: string | null;
  reviewReason: PracticalTestReviewReason | null;
  reviewNotes: string | null;
  reviewRaisedAt: Date | null;
}

/** Lean attempt row (transaction-safe). */
export interface AttemptRow extends DetailFields, VehicleFields, OutcomeFields {
  id: string;
  applicationId: string;
  applicationVehicleClassId: string;
  applicationStageId: string;
  appointmentNumber: number;
  scheduledDate: Date;
  scheduledAt: Date;
  status: PracticalTestAttemptStatus;
  rescheduledFromAttemptId: string | null;
  cancelledAt: Date | null;
  cancellationReason: string | null;
  lastCorrectedAt: Date | null;
  version: number;
  clientRequestId: string | null;
}

export interface NewAttempt extends DetailFields {
  tenantId: string;
  applicationId: string;
  applicationVehicleClassId: string;
  applicationStageId: string;
  appointmentNumber: number;
  scheduledDate: Date;
  rescheduledFromAttemptId: string | null;
  scheduledByTenantUserId: string;
  clientRequestId: string;
  vehicle: Omit<VehicleFields, 'vehicleConfirmedAt'> | null;
}

export type AttemptChange = Partial<DetailFields> &
  Partial<VehicleFields> &
  Partial<OutcomeFields> & {
    status?: PracticalTestAttemptStatus;
    cancelledAt?: Date;
    cancelledByTenantUserId?: string;
    cancellationReason?: string;
    lastCorrectedAt?: Date;
    lastCorrectedByTenantUserId?: string;
  };

export interface NewAttemptEvent {
  tenantId: string;
  applicationId: string;
  attemptId: string;
  kind: PracticalTestEventKind;
  previous?: Record<string, unknown> | null;
  next?: Record<string, unknown> | null;
  notes?: string | null;
  actorTenantUserId: string;
}

export interface AttemptView extends AttemptRow {
  vehicleClassCode: string;
  scheduledBy: PersonRef;
  checkedInBy: PersonRef | null;
  outcomeRecordedBy: PersonRef | null;
  resultRecordedBy: PersonRef | null;
  cancelledBy: PersonRef | null;
  lastCorrectedBy: PersonRef | null;
  events: {
    id: string;
    kind: PracticalTestEventKind;
    previous: unknown;
    next: unknown;
    notes: string | null;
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

/** An attempt with what the trial-day list shows next to it. */
export interface WorkspaceAttempt extends AttemptRow {
  vehicleClassCode: string;
  application: WorkspaceApplication;
  resultRecordedBy: PersonRef | null;
}

export interface WorkspaceApplication {
  id: string;
  applicationNumber: string;
  status: LicenceApplicationStatus;
  nameWithInitials: string;
  hasPhoto: boolean;
}

export interface AttemptFilter {
  from?: Date;
  to?: Date;
  statuses?: PracticalTestAttemptStatus[];
  vehicleClassId?: string;
  location?: string;
  search?: string;
  /** Only open applications (DRAFT / ACTIVE / ON_HOLD). */
  openApplicationsOnly?: boolean;
}

/** A current class with a permit entitlement but no appointment or pass. */
export interface UnscheduledClass {
  application: WorkspaceApplication;
  applicationVehicleClassId: string;
  vehicleClassCode: string;
  lastOutcome: {
    attemptId: string;
    status: PracticalTestAttemptStatus;
    result: PracticalTestResult | null;
    scheduledDate: Date;
  } | null;
}

/**
 * Official practical test attempts (Chunk 15). Scoped by tenant (and branch
 * through the application for workspace reads); callers check access and
 * hold the application lock for writes. Attempts are never deleted.
 */
export interface PracticalTestRepository {
  /**
   * PRACTICAL_TEST_UNRESOLVED_ATTEMPT_EXISTS / REQUEST_ID_REUSED on the
   * unique indexes.
   */
  create(attempt: NewAttempt): Promise<string>;
  find(tenantId: string, id: string): Promise<AttemptRow | null>;
  /** Every attempt a scheduling request created (one per class). */
  findByRequest(
    tenantId: string,
    clientRequestId: string,
  ): Promise<AttemptRow[]>;
  listFor(tenantId: string, applicationId: string): Promise<AttemptRow[]>;
  /** Next class-local appointment number (application lock held). */
  nextNumber(
    tenantId: string,
    applicationVehicleClassId: string,
  ): Promise<number>;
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
  addEvent(event: NewAttemptEvent): Promise<void>;
  /** The latest withdrawal of each class of the application. */
  lastWithdrawals(
    tenantId: string,
    applicationId: string,
  ): Promise<Map<string, Date>>;

  /** Several relations: call outside transactions. */
  views(
    tenantId: string,
    applicationId: string,
    page: { page: number; pageSize: number },
  ): Promise<{ items: AttemptView[]; total: number }>;
  view(tenantId: string, id: string): Promise<AttemptView | null>;
  /** Attempts of the branch's applications (bounded). */
  branchAttempts(
    tenantId: string,
    branchId: string,
    filter: AttemptFilter,
    limit: number,
  ): Promise<WorkspaceAttempt[]>;
  unscheduledClasses(
    tenantId: string,
    branchId: string,
    limit: number,
  ): Promise<UnscheduledClass[]>;
}
