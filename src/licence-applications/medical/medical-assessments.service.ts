import { Inject, Injectable } from '@nestjs/common';
import { CLOCK, type Clock } from '../../common/clock/clock.js';
import { AppError } from '../../common/errors/app-error.js';
import type { RequestMeta } from '../../common/http/request-meta.js';
import { businessToday } from '../../common/time/calendar-date.js';
import {
  MedicalAssessmentEventKind,
  StoredFilePurpose,
} from '../../generated/prisma/enums.js';
import { TransactionManager } from '../../prisma/transaction-manager.js';
import {
  StorageService,
  type VerifiedUpload,
} from '../../storage/storage.service.js';
import { TenantAuditAction } from '../../tenant/audit/common/tenant-audit-action.js';
import type { AuthenticatedTenantUser } from '../../tenant/auth/interfaces/authenticated-tenant-user.js';
import {
  ApplicationAccess,
  assertStatus,
} from '../applications/application-access.service.js';
import {
  LICENCE_APPLICATION_REPOSITORY,
  type LicenceApplicationRepository,
  type LockedApplication,
  OPEN_STATUSES,
} from '../applications/interfaces/licence-application.repository.js';
import { ApplicationDocumentsService } from '../documents/application-documents.service.js';
import type { DocumentRow } from '../documents/interfaces/application-document.repository.js';
import type { MedicalStageSummary } from './domain/medical-summary.js';
import {
  alreadyCorrected,
  assertMedicalTransition,
  type ClassResultInput,
  type RestrictionInput,
  validateResult,
} from './domain/medical-rules.js';
import {
  type AppointmentFields,
  type AssessmentRow,
  type AssessmentView,
  MEDICAL_ASSESSMENT_REPOSITORY,
  type MedicalAssessmentRepository,
  type ResultFields,
} from './interfaces/medical-assessment.repository.js';
import {
  type MedicalState,
  MedicalProgressService,
} from './medical-progress.service.js';

export interface AppointmentInput {
  scheduledAt: Date;
  appointmentReference?: string | null;
  provider?: string | null;
  location?: string | null;
  notes?: string | null;
}

/** Appointment changes (undefined = untouched; a null time is refused). */
export type AppointmentPatch = Omit<
  Partial<AppointmentInput>,
  'scheduledAt'
> & {
  scheduledAt?: Date | null;
};

/** A reported result (per class), as recorded by staff from the certificate. */
export interface ResultInput {
  assessmentDate: Date;
  provider?: string | null;
  location?: string | null;
  certificateNumber?: string | null;
  certificateIssuedDate?: Date | null;
  certificateExpiryDate?: Date | null;
  classResults: {
    applicationVehicleClassId: string;
    outcome: ClassResultInput['outcome'];
    notes?: string | null;
  }[];
  restrictions?: {
    applicationVehicleClassId?: string | null;
    restrictionType: RestrictionInput['restrictionType'];
    instructions?: string | null;
    authorityReference?: string | null;
  }[];
  restrictionDetailsPending?: boolean;
  notes?: string | null;
  /** Also mark the checklist's medical certificate collected (explicit). */
  documentCollection?: { notes?: string | null } | null;
  /** A fresh upload: the checklist's current copy, linked to this assessment. */
  certificateFileId?: string | null;
}

export interface MedicalOverview {
  state: MedicalState;
  summary: MedicalStageSummary | null;
  assessments: AssessmentView[];
}

const MEDICAL_CERTIFICATE = 'MEDICAL_CERTIFICATE';

/**
 * Medical assessments of a licence application (Chunk 10): appointments,
 * results reported per class by the medical authority (normally NTMI),
 * restrictions and corrections. Records what the authority reported; it
 * never decides fitness. History is kept: recorded results are frozen, a
 * correction is a new record superseding the old one, and a reassessment is
 * just another assessment. Every change runs under the application lock and
 * re-derives the medical stage progress in the same transaction.
 */
@Injectable()
export class MedicalAssessmentsService {
  constructor(
    private readonly access: ApplicationAccess,
    @Inject(MEDICAL_ASSESSMENT_REPOSITORY)
    private readonly medical: MedicalAssessmentRepository,
    @Inject(LICENCE_APPLICATION_REPOSITORY)
    private readonly applications: LicenceApplicationRepository,
    private readonly progress: MedicalProgressService,
    private readonly documents: ApplicationDocumentsService,
    private readonly storage: StorageService,
    private readonly tx: TransactionManager,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async overview(
    actor: AuthenticatedTenantUser,
    id: string,
  ): Promise<MedicalOverview> {
    const application = await this.access.readable(actor, id);
    return this.overviewOf(actor.tenantId, id, application.version.id);
  }

  async assessment(
    actor: AuthenticatedTenantUser,
    id: string,
    assessmentId: string,
  ): Promise<AssessmentView> {
    await this.access.readable(actor, id);
    const view = (await this.medical.listViews(actor.tenantId, id)).find(
      (a) => a.id === assessmentId,
    );
    if (!view) throw assessmentNotFound();
    return view;
  }

  /** An appointment (coordination only; nothing is booked externally). */
  async schedule(
    actor: AuthenticatedTenantUser,
    id: string,
    requestId: string,
    input: AppointmentInput,
    meta: RequestMeta,
  ): Promise<MedicalOverview> {
    const appointment = appointmentFields(input);
    const { versionId } = await this.write(
      actor,
      id,
      meta,
      async (application) => {
        if (await this.replayed(actor, id, requestId, APPOINTMENT)) return null;
        const assessmentId = await this.medical.create({
          tenantId: actor.tenantId,
          applicationId: id,
          clientRequestId: requestId,
          createdByTenantUserId: actor.id,
          appointment,
          result: null,
          correction: null,
        });
        await this.event(actor, application, assessmentId, 'SCHEDULED', {
          scheduledAt: appointment.scheduledAt,
        });
        return {
          action: TenantAuditAction.LICENCE_APPLICATION_MEDICAL_SCHEDULED,
          metadata: { assessmentId },
        };
      },
    );
    return this.overviewOf(actor.tenantId, id, versionId);
  }

  /** Appointment details; moving the time is a reschedule. */
  async updateAppointment(
    actor: AuthenticatedTenantUser,
    id: string,
    assessmentId: string,
    input: AppointmentPatch,
    meta: RequestMeta,
  ): Promise<MedicalOverview> {
    const { versionId } = await this.write(
      actor,
      id,
      meta,
      async (application) => {
        const row = await this.lockedAssessment(actor, id, assessmentId);
        assertMedicalTransition(row.status, 'edit');
        const patch = changedFields(row, input);
        if (Object.keys(patch).length === 0) return null;
        if (patch.scheduledAt === null) {
          throw new AppError(
            'BAD_REQUEST',
            'MEDICAL_APPOINTMENT_TIME_REQUIRED',
            'An appointment keeps its date and time (cancel it instead)',
          );
        }
        await this.medical.updateAppointment(actor.tenantId, id, row.id, patch);
        const moved = patch.scheduledAt !== undefined;
        await this.event(
          actor,
          application,
          row.id,
          moved ? 'RESCHEDULED' : 'DETAILS_UPDATED',
          { scheduledAt: patch.scheduledAt ?? row.scheduledAt },
        );
        return {
          action: moved
            ? TenantAuditAction.LICENCE_APPLICATION_MEDICAL_RESCHEDULED
            : TenantAuditAction.LICENCE_APPLICATION_MEDICAL_APPOINTMENT_UPDATED,
          metadata: { assessmentId: row.id, fields: Object.keys(patch) },
        };
      },
    );
    return this.overviewOf(actor.tenantId, id, versionId);
  }

  /** The applicant attended; the result is awaited. */
  async markAttended(
    actor: AuthenticatedTenantUser,
    id: string,
    assessmentId: string,
    meta: RequestMeta,
  ): Promise<MedicalOverview> {
    const { versionId } = await this.write(
      actor,
      id,
      meta,
      async (application) => {
        const row = await this.lockedAssessment(actor, id, assessmentId);
        assertMedicalTransition(row.status, 'markAttended');
        await this.medical.updateAppointment(actor.tenantId, id, row.id, {
          status: 'PENDING_RESULT',
        });
        await this.event(actor, application, row.id, 'MARKED_ATTENDED', {
          scheduledAt: row.scheduledAt,
        });
        return {
          action: TenantAuditAction.LICENCE_APPLICATION_MEDICAL_ATTENDED,
          metadata: { assessmentId: row.id },
        };
      },
    );
    return this.overviewOf(actor.tenantId, id, versionId);
  }

  /** The reported result of a scheduled / attended assessment. */
  async recordResult(
    actor: AuthenticatedTenantUser,
    id: string,
    assessmentId: string,
    input: ResultInput,
    meta: RequestMeta,
  ): Promise<MedicalOverview> {
    const { versionId } = await this.withCertificate(
      actor,
      id,
      input,
      // Fail fast (before copying the upload): it must still await a result.
      async () => {
        const row = await this.lockedAssessment(actor, id, assessmentId);
        assertMedicalTransition(row.status, 'recordResult');
        return false;
      },
      (verified) =>
        this.write(actor, id, meta, async (application) => {
          const row = await this.lockedAssessment(actor, id, assessmentId);
          assertMedicalTransition(row.status, 'recordResult');
          const prepared = await this.prepareResult(actor, application, input);
          const certificateFileId = await this.applyDocument(
            actor,
            application,
            input,
            verified,
            meta,
          );
          await this.medical.recordResult(actor.tenantId, id, row.id, {
            ...prepared.fields,
            certificateFileId,
            provider: prepared.fields.provider ?? row.provider,
            location: prepared.fields.location ?? row.location,
            notes: prepared.fields.notes ?? row.notes,
          });
          const classCodes = await this.storeResult(
            actor,
            application,
            row.id,
            prepared,
          );
          return {
            action:
              TenantAuditAction.LICENCE_APPLICATION_MEDICAL_RESULT_RECORDED,
            metadata: { assessmentId: row.id, classCodes },
          };
        }),
    );
    return this.overviewOf(actor.tenantId, id, versionId);
  }

  /** An assessment that already happened, recorded without an appointment. */
  async recordCompleted(
    actor: AuthenticatedTenantUser,
    id: string,
    requestId: string,
    input: ResultInput,
    meta: RequestMeta,
  ): Promise<MedicalOverview> {
    const { versionId } = await this.withCertificate(
      actor,
      id,
      input,
      () => this.replayed(actor, id, requestId, result(null)),
      (verified) =>
        this.write(actor, id, meta, async (application) => {
          if (await this.replayed(actor, id, requestId, result(null)))
            return null;
          const prepared = await this.prepareResult(actor, application, input);
          const certificateFileId = await this.applyDocument(
            actor,
            application,
            input,
            verified,
            meta,
          );
          const assessmentId = await this.medical.create({
            tenantId: actor.tenantId,
            applicationId: id,
            clientRequestId: requestId,
            createdByTenantUserId: actor.id,
            appointment: null,
            result: { ...prepared.fields, certificateFileId },
            correction: null,
          });
          const classCodes = await this.storeResult(
            actor,
            application,
            assessmentId,
            prepared,
          );
          return {
            action:
              TenantAuditAction.LICENCE_APPLICATION_MEDICAL_RESULT_RECORDED,
            metadata: { assessmentId, classCodes },
          };
        }),
    );
    return this.overviewOf(actor.tenantId, id, versionId);
  }

  /** Cancels an appointment or an assessment still awaiting its result. */
  async cancel(
    actor: AuthenticatedTenantUser,
    id: string,
    assessmentId: string,
    reason: string,
    meta: RequestMeta,
  ): Promise<MedicalOverview> {
    const text = required(reason);
    const { versionId } = await this.write(
      actor,
      id,
      meta,
      async (application) => {
        const row = await this.lockedAssessment(actor, id, assessmentId);
        assertMedicalTransition(row.status, 'cancel');
        await this.medical.cancel(actor.tenantId, id, row.id, {
          at: this.clock.now(),
          byTenantUserId: actor.id,
          reason: text,
        });
        await this.event(actor, application, row.id, 'CANCELLED', {
          scheduledAt: row.scheduledAt,
          notes: text,
        });
        return {
          action: TenantAuditAction.LICENCE_APPLICATION_MEDICAL_CANCELLED,
          metadata: { assessmentId: row.id },
        };
      },
    );
    return this.overviewOf(actor.tenantId, id, versionId);
  }

  /**
   * Corrects a recorded result: a new recorded assessment superseding it
   * (the original stays as it was). Each result can be corrected once;
   * later fixes correct the correction.
   */
  async correct(
    actor: AuthenticatedTenantUser,
    id: string,
    assessmentId: string,
    requestId: string,
    reason: string,
    input: ResultInput,
    meta: RequestMeta,
  ): Promise<MedicalOverview> {
    const text = required(reason);
    const { versionId } = await this.withCertificate(
      actor,
      id,
      input,
      async () => {
        if (await this.replayed(actor, id, requestId, result(assessmentId))) {
          return true;
        }
        const row = await this.lockedAssessment(actor, id, assessmentId);
        assertMedicalTransition(row.status, 'correct');
        return false;
      },
      (verified) =>
        this.write(actor, id, meta, async (application) => {
          if (await this.replayed(actor, id, requestId, result(assessmentId)))
            return null;
          const row = await this.lockedAssessment(actor, id, assessmentId);
          assertMedicalTransition(row.status, 'correct');
          const facts = await this.medical.listFacts(actor.tenantId, id);
          if (facts.some((a) => a.supersedesAssessmentId === row.id)) {
            throw alreadyCorrected();
          }
          const prepared = await this.prepareResult(actor, application, input);
          const certificateFileId = await this.applyDocument(
            actor,
            application,
            input,
            verified,
            meta,
          );
          const correctionId = await this.medical.create({
            tenantId: actor.tenantId,
            applicationId: id,
            clientRequestId: requestId,
            createdByTenantUserId: actor.id,
            appointment: null,
            result: { ...prepared.fields, certificateFileId },
            correction: { supersedesAssessmentId: row.id, reason: text },
          });
          const classCodes = await this.storeResult(
            actor,
            application,
            correctionId,
            prepared,
            'CORRECTED',
            text,
          );
          await this.event(actor, application, row.id, 'CORRECTED', {
            notes: text,
          });
          return {
            action:
              TenantAuditAction.LICENCE_APPLICATION_MEDICAL_RESULT_CORRECTED,
            metadata: {
              assessmentId: correctionId,
              supersededAssessmentId: row.id,
              classCodes,
            },
          };
        }),
    );
    return this.overviewOf(actor.tenantId, id, versionId);
  }

  // ---------------------------------------------------------------------------

  private async overviewOf(
    tenantId: string,
    id: string,
    versionId: string,
  ): Promise<MedicalOverview> {
    const state = await this.progress.state(tenantId, id);
    return {
      state,
      summary: await this.progress.summary(tenantId, id, versionId, state),
      assessments: await this.medical.listViews(tenantId, id),
    };
  }

  /**
   * Runs a result command, first copying and verifying an attached upload
   * (outside the transaction, after a fail-fast check that may also detect
   * a retry, which skips the upload). A copy the command didn't use (a
   * concurrent retry) is deleted again.
   */
  private async withCertificate(
    actor: AuthenticatedTenantUser,
    id: string,
    input: ResultInput,
    precheck: (application: LockedApplication) => Promise<boolean>,
    run: (verified: VerifiedUpload | null) => Promise<WriteOutcome>,
  ): Promise<WriteOutcome> {
    const fileId = input.certificateFileId ?? null;
    if (!fileId) return run(null);
    const replay = await this.tx.run(async () => {
      const application = await this.access.lockWritable(actor, id);
      assertStatus(application, OPEN_STATUSES);
      if (await precheck(application)) return true;
      await this.certificateItem(application);
      return false;
    });
    if (replay) return run(null);
    try {
      return await this.storage.attach(
        actor.tenantId,
        fileId,
        StoredFilePurpose.APPLICATION_DOCUMENT,
        async (verified) => {
          const outcome = await run(verified);
          // StorageService.attach removes the unused copy on a throw.
          if (!outcome.changed) throw new UnusedUpload(outcome);
          return outcome;
        },
      );
    } catch (error) {
      if (error instanceof UnusedUpload) return error.outcome;
      throw error;
    }
  }

  /** The application's medical certificate checklist item. */
  private async certificateItem(
    application: LockedApplication,
  ): Promise<DocumentRow> {
    const item = await this.documents.configuredItem(
      application,
      MEDICAL_CERTIFICATE,
    );
    if (!item) {
      throw new AppError(
        'CONFLICT',
        'MEDICAL_DOCUMENT_NOT_CONFIGURED',
        'This application has no medical certificate on its document checklist',
      );
    }
    return item;
  }

  /**
   * Explicit checklist updates requested with a result: mark the
   * certificate collected and/or attach the new copy. Returns the file to
   * link to the assessment.
   */
  private async applyDocument(
    actor: AuthenticatedTenantUser,
    application: LockedApplication,
    input: ResultInput,
    verified: VerifiedUpload | null,
    meta: RequestMeta,
  ): Promise<string | null> {
    if (!verified && !input.documentCollection) return null;
    const item = await this.certificateItem(application);
    if (input.documentCollection) {
      await this.documents.collectWithinTransaction(
        actor,
        application,
        item,
        optional(input.documentCollection.notes),
        meta,
      );
    }
    if (!verified) return null;
    await this.documents.attachWithinTransaction(
      actor,
      application,
      item,
      verified,
      meta,
    );
    return verified.fileId;
  }

  /**
   * One change: lock the application (open, writable branch), apply it,
   * audit it and re-derive the stage progress, atomically.
   */
  private async write(
    actor: AuthenticatedTenantUser,
    id: string,
    meta: RequestMeta,
    change: (application: LockedApplication) => Promise<{
      action: TenantAuditAction;
      metadata: Record<string, unknown>;
    } | null>,
  ): Promise<WriteOutcome> {
    return this.tx.run(async () => {
      const application = await this.access.lockWritable(actor, id);
      assertStatus(application, OPEN_STATUSES);
      const audit = await change(application);
      if (audit) {
        await this.access.record(actor, application.branchId, id, meta, audit);
        await this.progress.sync(actor.tenantId, id);
      }
      return {
        versionId: application.applicationTypeVersionId,
        changed: audit !== null,
      };
    });
  }

  /** The assessment of this application (callers hold the application lock). */
  private async lockedAssessment(
    actor: AuthenticatedTenantUser,
    id: string,
    assessmentId: string,
  ): Promise<AssessmentRow> {
    const row = await this.medical.findRow(actor.tenantId, id, assessmentId);
    if (!row) throw assessmentNotFound();
    return row;
  }

  /**
   * A request id seen before: the same command on the same application is a
   * retry (nothing changes); anything else misuses the id.
   */
  private async replayed(
    actor: AuthenticatedTenantUser,
    id: string,
    requestId: string,
    expected: RequestKind,
  ): Promise<boolean> {
    const previous = await this.medical.findByRequest(
      actor.tenantId,
      requestId,
    );
    if (!previous) return false;
    // Appointments always keep a time; directly recorded results never had one.
    const sameKind =
      expected.kind === 'APPOINTMENT'
        ? previous.scheduledAt !== null
        : previous.scheduledAt === null &&
          previous.supersedesAssessmentId === expected.supersedes;
    if (previous.applicationId !== id || !sameKind) {
      throw new AppError(
        'CONFLICT',
        'REQUEST_ID_REUSED',
        'This request id was already used for a different request',
      );
    }
    return true;
  }

  private async prepareResult(
    actor: AuthenticatedTenantUser,
    application: LockedApplication,
    input: ResultInput,
  ): Promise<PreparedResult> {
    const classResults = input.classResults.map((r) => ({
      applicationVehicleClassId: r.applicationVehicleClassId,
      outcome: r.outcome,
      notes: optional(r.notes),
    }));
    const restrictions = (input.restrictions ?? []).map((r) => ({
      applicationVehicleClassId: r.applicationVehicleClassId ?? null,
      restrictionType: r.restrictionType,
      instructions: optional(r.instructions),
      authorityReference: optional(r.authorityReference),
    }));
    const facts = {
      assessmentDate: input.assessmentDate,
      certificateIssuedDate: input.certificateIssuedDate ?? null,
      certificateExpiryDate: input.certificateExpiryDate ?? null,
      classResults,
      restrictions,
      restrictionDetailsPending: input.restrictionDetailsPending ?? false,
    };
    const classes = await this.applications.listVehicleClasses(
      actor.tenantId,
      application.id,
    );
    validateResult(facts, classes, businessToday(this.clock.now()));
    return {
      classResults,
      restrictions,
      fields: {
        assessmentDate: facts.assessmentDate,
        provider: optional(input.provider),
        location: optional(input.location),
        certificateNumber: optional(input.certificateNumber),
        certificateIssuedDate: facts.certificateIssuedDate,
        certificateExpiryDate: facts.certificateExpiryDate,
        restrictionDetailsPending: facts.restrictionDetailsPending,
        certificateFileId: null,
        notes: optional(input.notes),
        recordedAt: this.clock.now(),
        recordedByTenantUserId: actor.id,
      },
    };
  }

  /** Class results, restrictions and the history entry; returns class codes. */
  private async storeResult(
    actor: AuthenticatedTenantUser,
    application: LockedApplication,
    assessmentId: string,
    prepared: PreparedResult,
    kind: MedicalAssessmentEventKind = 'RESULT_RECORDED',
    notes: string | null = null,
  ): Promise<string[]> {
    await this.medical.addClassResults(
      actor.tenantId,
      application.id,
      assessmentId,
      prepared.classResults,
    );
    await this.medical.addRestrictions(
      actor.tenantId,
      application.id,
      assessmentId,
      prepared.restrictions,
    );
    await this.event(actor, application, assessmentId, kind, { notes });
    const active = await this.progress.activeClasses(
      actor.tenantId,
      application.id,
    );
    return prepared.classResults.map(
      (r) =>
        active.find((c) => c.id === r.applicationVehicleClassId)?.code ?? '?',
    );
  }

  private event(
    actor: AuthenticatedTenantUser,
    application: LockedApplication,
    assessmentId: string,
    kind: MedicalAssessmentEventKind,
    extra: { scheduledAt?: Date | null; notes?: string | null },
  ): Promise<void> {
    return this.medical.addEvent({
      tenantId: actor.tenantId,
      applicationId: application.id,
      assessmentId,
      kind,
      scheduledAt: extra.scheduledAt ?? null,
      notes: extra.notes ?? null,
      actorTenantUserId: actor.id,
    });
  }
}

interface WriteOutcome {
  versionId: string;
  /** false: nothing was written (a retried request). */
  changed: boolean;
}

/** What a request id was first used for (retries must match it). */
type RequestKind =
  { kind: 'APPOINTMENT' } | { kind: 'RESULT'; supersedes: string | null };
const APPOINTMENT: RequestKind = { kind: 'APPOINTMENT' };
const result = (supersedes: string | null): RequestKind => ({
  kind: 'RESULT',
  supersedes,
});

/** Signals a verified upload the command didn't use (so it's deleted). */
class UnusedUpload extends Error {
  constructor(readonly outcome: WriteOutcome) {
    super('upload not used');
  }
}

interface PreparedResult {
  classResults: ClassResultInput[];
  restrictions: RestrictionInput[];
  fields: ResultFields;
}

function appointmentFields(input: AppointmentInput): AppointmentFields {
  return {
    scheduledAt: input.scheduledAt,
    appointmentReference: optional(input.appointmentReference),
    provider: optional(input.provider),
    location: optional(input.location),
    notes: optional(input.notes),
  };
}

/** Only the fields that actually change (undefined = untouched). */
function changedFields(
  row: AssessmentRow,
  input: AppointmentPatch,
): Partial<AppointmentFields> {
  const patch: Partial<AppointmentFields> = {};
  if (
    input.scheduledAt !== undefined &&
    (input.scheduledAt?.getTime() ?? null) !==
      (row.scheduledAt?.getTime() ?? null)
  ) {
    patch.scheduledAt = input.scheduledAt;
  }
  for (const key of [
    'appointmentReference',
    'provider',
    'location',
    'notes',
  ] as const) {
    if (input[key] === undefined) continue;
    const value = optional(input[key]);
    if (value !== row[key]) patch[key] = value;
  }
  return patch;
}

function optional(value: string | null | undefined): string | null {
  return value?.trim() || null;
}

function required(value: string): string {
  const text = value.trim();
  if (!text) {
    throw new AppError('BAD_REQUEST', 'REASON_REQUIRED', 'Give a reason');
  }
  return text;
}

export function assessmentNotFound(): AppError {
  return new AppError(
    'NOT_FOUND',
    'MEDICAL_ASSESSMENT_NOT_FOUND',
    'Medical assessment not found',
  );
}
