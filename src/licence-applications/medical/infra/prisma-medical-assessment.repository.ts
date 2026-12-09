import { Injectable } from '@nestjs/common';
import { AppError } from '../../../common/errors/app-error.js';
import { violatedUniqueIndex } from '../../../prisma/prisma-errors.js';
import { TransactionManager } from '../../../prisma/transaction-manager.js';
import type { AssessmentFact } from '../domain/medical-coverage.js';
import {
  alreadyCorrected,
  type ClassResultInput,
  type RestrictionInput,
} from '../domain/medical-rules.js';
import type {
  AppointmentFields,
  AssessmentRow,
  AssessmentView,
  MedicalAssessmentRepository,
  NewAssessment,
  NewMedicalEvent,
  ResultFields,
} from '../interfaces/medical-assessment.repository.js';

const CLIENT_REQUEST_INDEX = 'medical_assessments_tenantId_clientRequestId_key';
const SUPERSEDES_INDEX = 'medical_assessments_supersedes_key';
const PERSON = { select: { id: true, fullName: true } } as const;

const ROW_SELECT = {
  id: true,
  applicationId: true,
  status: true,
  scheduledAt: true,
  appointmentReference: true,
  provider: true,
  location: true,
  notes: true,
  supersedesAssessmentId: true,
} as const;

function resultData(result: ResultFields) {
  return {
    status: 'RESULT_RECORDED' as const,
    assessmentDate: result.assessmentDate,
    provider: result.provider,
    location: result.location,
    certificateNumber: result.certificateNumber,
    certificateIssuedDate: result.certificateIssuedDate,
    certificateExpiryDate: result.certificateExpiryDate,
    restrictionDetailsPending: result.restrictionDetailsPending,
    certificateFileId: result.certificateFileId,
    notes: result.notes,
    resultRecordedAt: result.recordedAt,
    resultRecordedByTenantUserId: result.recordedByTenantUserId,
  };
}

@Injectable()
export class PrismaMedicalAssessmentRepository implements MedicalAssessmentRepository {
  constructor(private readonly tx: TransactionManager) {}

  async create(input: NewAssessment): Promise<string> {
    try {
      const row = await this.tx.client.medicalAssessment.create({
        data: {
          tenantId: input.tenantId,
          applicationId: input.applicationId,
          clientRequestId: input.clientRequestId,
          createdByTenantUserId: input.createdByTenantUserId,
          status: 'SCHEDULED',
          ...input.appointment,
          ...(input.result ? resultData(input.result) : {}),
          supersedesAssessmentId:
            input.correction?.supersedesAssessmentId ?? null,
          correctionReason: input.correction?.reason ?? null,
        },
        select: { id: true },
      });
      return row.id;
    } catch (error) {
      const index = violatedUniqueIndex(error, [
        CLIENT_REQUEST_INDEX,
        SUPERSEDES_INDEX,
      ]);
      if (index === CLIENT_REQUEST_INDEX) {
        throw new AppError(
          'CONFLICT',
          'REQUEST_ID_REUSED',
          'This request id was already used for a different request',
        );
      }
      if (index === SUPERSEDES_INDEX) {
        throw alreadyCorrected();
      }
      throw error;
    }
  }

  findRow(
    tenantId: string,
    applicationId: string,
    id: string,
  ): Promise<AssessmentRow | null> {
    return this.tx.client.medicalAssessment.findFirst({
      where: { tenantId, applicationId, id },
      select: ROW_SELECT,
    });
  }

  findByRequest(
    tenantId: string,
    clientRequestId: string,
  ): Promise<AssessmentRow | null> {
    return this.tx.client.medicalAssessment.findFirst({
      where: { tenantId, clientRequestId },
      select: ROW_SELECT,
    });
  }

  async updateAppointment(
    tenantId: string,
    applicationId: string,
    id: string,
    patch: Partial<AppointmentFields> & { status?: 'PENDING_RESULT' },
  ): Promise<void> {
    await this.tx.client.medicalAssessment.update({
      where: { tenantId_applicationId_id: { tenantId, applicationId, id } },
      data: patch,
      select: { id: true },
    });
  }

  async recordResult(
    tenantId: string,
    applicationId: string,
    id: string,
    result: ResultFields,
  ): Promise<void> {
    await this.tx.client.medicalAssessment.update({
      where: { tenantId_applicationId_id: { tenantId, applicationId, id } },
      data: resultData(result),
      select: { id: true },
    });
  }

  async cancel(
    tenantId: string,
    applicationId: string,
    id: string,
    cancellation: { at: Date; byTenantUserId: string; reason: string },
  ): Promise<void> {
    await this.tx.client.medicalAssessment.update({
      where: { tenantId_applicationId_id: { tenantId, applicationId, id } },
      data: {
        status: 'CANCELLED',
        cancelledAt: cancellation.at,
        cancelledByTenantUserId: cancellation.byTenantUserId,
        cancellationReason: cancellation.reason,
      },
      select: { id: true },
    });
  }

  async addClassResults(
    tenantId: string,
    applicationId: string,
    assessmentId: string,
    results: ClassResultInput[],
  ): Promise<void> {
    await this.tx.client.medicalAssessmentClassResult.createMany({
      data: results.map((r) => ({
        tenantId,
        applicationId,
        assessmentId,
        ...r,
      })),
    });
  }

  async addRestrictions(
    tenantId: string,
    applicationId: string,
    assessmentId: string,
    restrictions: RestrictionInput[],
  ): Promise<void> {
    if (restrictions.length === 0) return;
    await this.tx.client.medicalAssessmentRestriction.createMany({
      data: restrictions.map((r) => ({
        tenantId,
        applicationId,
        assessmentId,
        ...r,
      })),
    });
  }

  async addEvent(event: NewMedicalEvent): Promise<void> {
    await this.tx.client.medicalAssessmentEvent.create({
      data: event,
      select: { id: true },
    });
  }

  async listFacts(
    tenantId: string,
    applicationId: string,
  ): Promise<AssessmentFact[]> {
    const client = this.tx.client;
    const where = { tenantId, applicationId };
    const assessments = await client.medicalAssessment.findMany({
      where,
      select: {
        id: true,
        status: true,
        scheduledAt: true,
        assessmentDate: true,
        resultRecordedAt: true,
        supersedesAssessmentId: true,
        restrictionDetailsPending: true,
        certificateIssuedDate: true,
        certificateExpiryDate: true,
      },
      orderBy: { id: 'asc' },
    });
    if (assessments.length === 0) return [];
    const results = await client.medicalAssessmentClassResult.findMany({
      where,
      select: {
        assessmentId: true,
        applicationVehicleClassId: true,
        outcome: true,
      },
    });
    const restrictions = await client.medicalAssessmentRestriction.findMany({
      where,
      select: {
        id: true,
        assessmentId: true,
        applicationVehicleClassId: true,
        restrictionType: true,
      },
      orderBy: { id: 'asc' },
    });
    return assessments.map((a) => ({
      ...a,
      classResults: results
        .filter((r) => r.assessmentId === a.id)
        .map(({ applicationVehicleClassId, outcome }) => ({
          applicationVehicleClassId,
          outcome,
        })),
      restrictions: restrictions
        .filter((r) => r.assessmentId === a.id)
        .map(({ id, applicationVehicleClassId, restrictionType }) => ({
          id,
          applicationVehicleClassId,
          restrictionType,
        })),
    }));
  }

  async listViews(
    tenantId: string,
    applicationId: string,
  ): Promise<AssessmentView[]> {
    const rows = await this.tx.client.medicalAssessment.findMany({
      where: { tenantId, applicationId },
      select: {
        id: true,
        status: true,
        scheduledAt: true,
        appointmentReference: true,
        provider: true,
        location: true,
        assessmentDate: true,
        certificateNumber: true,
        certificateIssuedDate: true,
        certificateExpiryDate: true,
        restrictionDetailsPending: true,
        notes: true,
        certificateFile: {
          select: {
            id: true,
            originalFileName: true,
            contentType: true,
            sizeBytes: true,
          },
        },
        supersedesAssessmentId: true,
        supersededBy: { select: { id: true } },
        correctionReason: true,
        createdBy: PERSON,
        createdAt: true,
        resultRecordedBy: PERSON,
        resultRecordedAt: true,
        cancelledBy: PERSON,
        cancelledAt: true,
        cancellationReason: true,
        classResults: {
          select: {
            applicationVehicleClassId: true,
            outcome: true,
            notes: true,
            applicationVehicleClass: {
              select: {
                status: true,
                vehicleClass: {
                  select: { code: true, name: true, sortOrder: true },
                },
              },
            },
          },
        },
        restrictions: {
          select: {
            id: true,
            applicationVehicleClassId: true,
            restrictionType: true,
            instructions: true,
            authorityReference: true,
          },
          orderBy: { createdAt: 'asc' },
        },
        events: {
          select: {
            id: true,
            kind: true,
            scheduledAt: true,
            notes: true,
            actor: PERSON,
            createdAt: true,
          },
          orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        },
      },
    });
    return rows.map(({ supersededBy, classResults, ...row }) => ({
      ...row,
      supersededByAssessmentId: supersededBy?.id ?? null,
      classResults: [...classResults]
        .sort(
          (x, y) =>
            x.applicationVehicleClass.vehicleClass.sortOrder -
            y.applicationVehicleClass.vehicleClass.sortOrder,
        )
        .map((r) => ({
          applicationVehicleClassId: r.applicationVehicleClassId,
          vehicleClass: {
            code: r.applicationVehicleClass.vehicleClass.code,
            name: r.applicationVehicleClass.vehicleClass.name,
          },
          classStatus: r.applicationVehicleClass.status,
          outcome: r.outcome,
          notes: r.notes,
        })),
    }));
  }
}
