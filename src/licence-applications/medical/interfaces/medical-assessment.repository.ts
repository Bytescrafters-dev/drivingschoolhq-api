import type {
  ApplicationVehicleClassStatus,
  MedicalAssessmentEventKind,
  MedicalAssessmentStatus,
  MedicalOutcome,
  MedicalRestrictionType,
} from '../../../generated/prisma/enums.js';
import type { PersonRef } from '../../applications/interfaces/licence-application.repository.js';
import type { AssessmentFact } from '../domain/medical-coverage.js';
import type {
  ClassResultInput,
  RestrictionInput,
} from '../domain/medical-rules.js';

export const MEDICAL_ASSESSMENT_REPOSITORY = Symbol(
  'MEDICAL_ASSESSMENT_REPOSITORY',
);

export interface AppointmentFields {
  scheduledAt: Date | null;
  appointmentReference: string | null;
  provider: string | null;
  location: string | null;
  notes: string | null;
}

export interface ResultFields {
  assessmentDate: Date;
  provider: string | null;
  location: string | null;
  certificateNumber: string | null;
  certificateIssuedDate: Date | null;
  certificateExpiryDate: Date | null;
  restrictionDetailsPending: boolean;
  certificateFileId: string | null;
  notes: string | null;
  recordedAt: Date;
  recordedByTenantUserId: string;
}

export interface NewAssessment {
  tenantId: string;
  applicationId: string;
  clientRequestId: string;
  createdByTenantUserId: string;
  appointment: AppointmentFields | null;
  /** Set: created straight as RESULT_RECORDED. */
  result: ResultFields | null;
  correction: { supersedesAssessmentId: string; reason: string } | null;
}

/** Lean row (transaction-safe). */
export interface AssessmentRow {
  id: string;
  applicationId: string;
  status: MedicalAssessmentStatus;
  scheduledAt: Date | null;
  appointmentReference: string | null;
  provider: string | null;
  location: string | null;
  notes: string | null;
  supersedesAssessmentId: string | null;
}

export interface AssessmentView {
  id: string;
  status: MedicalAssessmentStatus;
  scheduledAt: Date | null;
  appointmentReference: string | null;
  provider: string | null;
  location: string | null;
  assessmentDate: Date | null;
  certificateNumber: string | null;
  certificateIssuedDate: Date | null;
  certificateExpiryDate: Date | null;
  restrictionDetailsPending: boolean;
  notes: string | null;
  certificateFile: {
    id: string;
    originalFileName: string;
    contentType: string;
    sizeBytes: number;
  } | null;
  supersedesAssessmentId: string | null;
  supersededByAssessmentId: string | null;
  correctionReason: string | null;
  createdBy: PersonRef;
  createdAt: Date;
  resultRecordedBy: PersonRef | null;
  resultRecordedAt: Date | null;
  cancelledBy: PersonRef | null;
  cancelledAt: Date | null;
  cancellationReason: string | null;
  classResults: {
    applicationVehicleClassId: string;
    vehicleClass: { code: string; name: string };
    classStatus: ApplicationVehicleClassStatus;
    outcome: MedicalOutcome;
    notes: string | null;
  }[];
  restrictions: {
    id: string;
    applicationVehicleClassId: string | null;
    restrictionType: MedicalRestrictionType;
    instructions: string | null;
    authorityReference: string | null;
  }[];
  events: {
    id: string;
    kind: MedicalAssessmentEventKind;
    scheduledAt: Date | null;
    notes: string | null;
    actor: PersonRef;
    createdAt: Date;
  }[];
}

export interface NewMedicalEvent {
  tenantId: string;
  applicationId: string;
  assessmentId: string;
  kind: MedicalAssessmentEventKind;
  scheduledAt?: Date | null;
  notes?: string | null;
  actorTenantUserId: string;
}

/**
 * An application's medical assessments, their class results, restrictions
 * and history. Scoped by tenant and application; callers check access and
 * hold the application lock for writes. Recorded and cancelled assessments
 * are frozen (DB trigger).
 */
export interface MedicalAssessmentRepository {
  /**
   * REQUEST_ID_REUSED when the request id is taken by another application;
   * MEDICAL_RESULT_ALREADY_CORRECTED when the superseded result already has
   * a correction.
   */
  create(input: NewAssessment): Promise<string>;
  findRow(
    tenantId: string,
    applicationId: string,
    id: string,
  ): Promise<AssessmentRow | null>;
  findByRequest(
    tenantId: string,
    clientRequestId: string,
  ): Promise<AssessmentRow | null>;
  /** SCHEDULED / PENDING_RESULT only (the trigger refuses others). */
  updateAppointment(
    tenantId: string,
    applicationId: string,
    id: string,
    patch: Partial<AppointmentFields> & { status?: 'PENDING_RESULT' },
  ): Promise<void>;
  recordResult(
    tenantId: string,
    applicationId: string,
    id: string,
    result: ResultFields,
  ): Promise<void>;
  cancel(
    tenantId: string,
    applicationId: string,
    id: string,
    cancellation: { at: Date; byTenantUserId: string; reason: string },
  ): Promise<void>;
  addClassResults(
    tenantId: string,
    applicationId: string,
    assessmentId: string,
    results: ClassResultInput[],
  ): Promise<void>;
  addRestrictions(
    tenantId: string,
    applicationId: string,
    assessmentId: string,
    restrictions: RestrictionInput[],
  ): Promise<void>;
  addEvent(event: NewMedicalEvent): Promise<void>;
  /** Coverage inputs: single-table reads, transaction-safe. */
  listFacts(tenantId: string, applicationId: string): Promise<AssessmentFact[]>;
  /** Several relations: call outside transactions. */
  listViews(tenantId: string, applicationId: string): Promise<AssessmentView[]>;
}
