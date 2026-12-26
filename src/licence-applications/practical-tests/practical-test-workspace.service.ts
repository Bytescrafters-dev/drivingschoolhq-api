import { Inject, Injectable } from '@nestjs/common';
import { CLOCK, type Clock } from '../../common/clock/clock.js';
import { AppError } from '../../common/errors/app-error.js';
import { businessToday, toIsoDate } from '../../common/time/calendar-date.js';
import type {
  MedicalRestrictionType,
  PracticalTestAttemptStatus,
} from '../../generated/prisma/enums.js';
import { VehicleClassCatalogService } from '../../reference-data/vehicle-classes/vehicle-class-catalog.service.js';
import type { SignedUrl } from '../../storage/interfaces/object-storage.js';
import { StorageService } from '../../storage/storage.service.js';
import type { AuthenticatedTenantUser } from '../../tenant/auth/interfaces/authenticated-tenant-user.js';
import type { WorkingBranch } from '../../tenant/branches/interfaces/working-branch.js';
import {
  ApplicationAccess,
  applicationNotFound,
} from '../applications/application-access.service.js';
import {
  type ApplicationScanView,
  LICENCE_APPLICATION_REPOSITORY,
  type LicenceApplicationRepository,
} from '../applications/interfaces/licence-application.repository.js';
import { scanLookupOf } from '../student-id/domain/scan-code.js';
import type { ClassTestSummaryCode } from './domain/practical-test-progress.js';
import {
  type AttemptRow,
  PRACTICAL_TEST_REPOSITORY,
  type PracticalTestRepository,
  type UnscheduledClass,
  type WorkspaceApplication,
  type WorkspaceAttempt,
} from './interfaces/practical-test.repository.js';
import { PracticalTestProgressService } from './practical-test-progress.service.js';
import { PracticalTestReadinessService } from './practical-test-readiness.service.js';

export type StatusFilter = PracticalTestAttemptStatus | 'ALL';

export interface DayQuery {
  date?: Date;
  from?: Date;
  to?: Date;
  status?: StatusFilter;
  vehicleClassCode?: string;
  location?: string;
  search?: string;
  page: number;
  pageSize: number;
}

/** One applicant on one trial date, with their class attempts that day. */
export interface DayGroup {
  application: WorkspaceApplication;
  scheduledDate: Date;
  attempts: WorkspaceAttempt[];
}

export interface DayMetrics {
  applicants: number;
  appointments: number;
  scheduled: number;
  awaitingResult: number;
  passed: number;
  failed: number;
  absent: number;
  notConducted: number;
  cancelled: number;
  reviewRequired: number;
}

export interface DayPage {
  from: Date;
  to: Date;
  items: DayGroup[];
  total: number;
  metrics: DayMetrics;
  /** More attempts than the bound: the latest were left out. */
  truncated: boolean;
}

export type FollowUpMode = 'OVERDUE' | 'AWAITING_RESULT' | 'NOT_SCHEDULED';

export interface FollowUpPage {
  mode: FollowUpMode;
  attempts: WorkspaceAttempt[];
  classes: UnscheduledClass[];
  total: number;
  truncated: boolean;
}

/** The applicant's trial-day card (scan, typed number or list row). */
export interface Candidate {
  application: WorkspaceApplication & {
    applicationType: { code: string; name: string };
  };
  photo: SignedUrl | null;
  date: Date;
  /** Their class attempts on the date (cancelled ones excluded). */
  attempts: (AttemptRow & { vehicleClassCode: string })[];
  /** Open appointments on other dates. */
  otherAppointments: {
    attemptId: string;
    vehicleClassCode: string;
    scheduledDate: Date;
    status: PracticalTestAttemptStatus;
  }[];
  classes: {
    applicationVehicleClassId: string;
    vehicleClassCode: string;
    summaryCode: ClassTestSummaryCode;
    /** Shown at the trial; the DMT examiner checks them. */
    vehicleRestrictions: MedicalRestrictionType[];
  }[];
}

const BOUND = 2000;
const MAX_RANGE_DAYS = 31;

/**
 * The branch's Practical Tests workspace (Chunk 15D): every authorized staff
 * member of the branch sees every candidate (no instructor assignment or
 * qualification filter). Reads only: a scan or lookup never checks anyone
 * in, conducts or records a result.
 */
@Injectable()
export class PracticalTestWorkspaceService {
  constructor(
    @Inject(PRACTICAL_TEST_REPOSITORY)
    private readonly tests: PracticalTestRepository,
    @Inject(LICENCE_APPLICATION_REPOSITORY)
    private readonly applications: LicenceApplicationRepository,
    private readonly access: ApplicationAccess,
    private readonly progress: PracticalTestProgressService,
    private readonly readiness: PracticalTestReadinessService,
    private readonly catalog: VehicleClassCatalogService,
    private readonly storage: StorageService,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  /** The trial day(s): grouped by applicant and date, today by default. */
  async day(
    actor: AuthenticatedTenantUser,
    branch: WorkingBranch,
    query: DayQuery,
  ): Promise<DayPage> {
    const today = businessToday(this.clock.now());
    const from = query.from ?? query.date ?? today;
    const to = query.to ?? query.date ?? from;
    if (query.date && (query.from || query.to)) {
      throw invalid('Use either a date or a from/to range');
    }
    if (
      to < from ||
      (to.getTime() - from.getTime()) / 86_400_000 >= MAX_RANGE_DAYS
    ) {
      throw invalid(
        `The range must run forwards and span at most ${MAX_RANGE_DAYS} days`,
      );
    }
    const vehicleClassId = query.vehicleClassCode
      ? await this.classIdOf(query.vehicleClassCode)
      : undefined;
    const status = query.status ?? null;
    const rows = await this.tests.branchAttempts(
      actor.tenantId,
      branch.id,
      {
        from,
        to,
        statuses:
          status === 'ALL'
            ? undefined
            : status
              ? [status]
              : [
                  'SCHEDULED',
                  'AWAITING_RESULT',
                  'COMPLETED',
                  'ABSENT',
                  'NOT_CONDUCTED',
                ],
        vehicleClassId,
        location: query.location,
        search: query.search,
      },
      BOUND + 1,
    );
    const truncated = rows.length > BOUND;
    if (truncated) rows.length = BOUND;
    const groups = new Map<string, DayGroup>();
    for (const row of rows) {
      const key = `${row.application.id}|${toIsoDate(row.scheduledDate)}`;
      const group = groups.get(key) ?? {
        application: row.application,
        scheduledDate: row.scheduledDate,
        attempts: [],
      };
      group.attempts.push(row);
      groups.set(key, group);
    }
    const all = [...groups.values()].sort(
      (x, y) =>
        x.scheduledDate.getTime() - y.scheduledDate.getTime() ||
        x.application.applicationNumber.localeCompare(
          y.application.applicationNumber,
        ),
    );
    for (const g of all) {
      g.attempts.sort((x, y) =>
        x.vehicleClassCode.localeCompare(y.vehicleClassCode),
      );
    }
    const count = (p: (a: WorkspaceAttempt) => boolean) =>
      rows.filter(p).length;
    const start = (query.page - 1) * query.pageSize;
    return {
      from,
      to,
      items: all.slice(start, start + query.pageSize),
      total: all.length,
      metrics: {
        applicants: new Set(rows.map((r) => r.application.id)).size,
        appointments: rows.length,
        scheduled: count((a) => a.status === 'SCHEDULED'),
        awaitingResult: count((a) => a.status === 'AWAITING_RESULT'),
        passed: count((a) => a.status === 'COMPLETED' && a.result === 'PASSED'),
        failed: count((a) => a.status === 'COMPLETED' && a.result === 'FAILED'),
        absent: count((a) => a.status === 'ABSENT'),
        notConducted: count((a) => a.status === 'NOT_CONDUCTED'),
        cancelled: count((a) => a.status === 'CANCELLED'),
        reviewRequired: count((a) => a.reviewReason !== null),
      },
      truncated,
    };
  }

  /** Overdue appointments, results still awaited, classes ready but unscheduled. */
  async followUps(
    actor: AuthenticatedTenantUser,
    branch: WorkingBranch,
    mode: FollowUpMode,
    page: { page: number; pageSize: number },
  ): Promise<FollowUpPage> {
    const start = (page.page - 1) * page.pageSize;
    if (mode === 'NOT_SCHEDULED') {
      const classes = await this.tests.unscheduledClasses(
        actor.tenantId,
        branch.id,
        BOUND + 1,
      );
      const truncated = classes.length > BOUND;
      if (truncated) classes.length = BOUND;
      return {
        mode,
        attempts: [],
        classes: classes.slice(start, start + page.pageSize),
        total: classes.length,
        truncated,
      };
    }
    const today = businessToday(this.clock.now());
    const attempts = await this.tests.branchAttempts(
      actor.tenantId,
      branch.id,
      mode === 'OVERDUE'
        ? {
            statuses: ['SCHEDULED'],
            to: new Date(today.getTime() - 86_400_000),
            openApplicationsOnly: true,
          }
        : { statuses: ['AWAITING_RESULT'], openApplicationsOnly: true },
      BOUND + 1,
    );
    const truncated = attempts.length > BOUND;
    if (truncated) attempts.length = BOUND;
    return {
      mode,
      attempts: attempts.slice(start, start + page.pageSize),
      classes: [],
      total: attempts.length,
      truncated,
    };
  }

  /**
   * The applicant of a scanned QR or typed number, in the working branch
   * only (unknown, other branches' and other schools' cases: the same 404).
   * Read-only; the code itself is never logged or stored.
   */
  async lookup(
    actor: AuthenticatedTenantUser,
    branch: WorkingBranch,
    input: { code?: string; applicationNumber?: string; date?: Date },
  ): Promise<Candidate> {
    const view = await this.applications.findScanView(
      actor.tenantId,
      branch.id,
      scanLookupOf(input),
    );
    if (!view) throw applicationNotFound();
    return this.candidateOf(actor, view, input.date);
  }

  /** The same card for an application opened from the list. */
  async candidate(
    actor: AuthenticatedTenantUser,
    applicationId: string,
    date: Date | undefined,
  ): Promise<Candidate> {
    const application = await this.access.readable(actor, applicationId);
    const view = await this.applications.findScanView(
      actor.tenantId,
      application.branch.id,
      { applicationNumber: application.applicationNumber },
    );
    if (!view) throw applicationNotFound();
    return this.candidateOf(actor, view, date);
  }

  private async candidateOf(
    actor: AuthenticatedTenantUser,
    view: ApplicationScanView,
    dateInput: Date | undefined,
  ): Promise<Candidate> {
    const date = dateInput ?? businessToday(this.clock.now());
    const details = await this.access.readable(actor, view.id);
    const state = await this.progress.state(actor.tenantId, view.id);
    const readiness = await this.readiness.evaluate(
      actor.tenantId,
      {
        id: details.id,
        status: details.status,
        versionId: details.version.id,
        dmtApplicationDate: details.dmtApplicationDate,
      },
      date,
      { state },
    );
    const codeOf = new Map(
      state.classes.map((c) => [c.class.id, c.class.code]),
    );
    const all = state.classes.flatMap((c) => c.attempts);
    return {
      application: {
        id: view.id,
        applicationNumber: view.applicationNumber,
        status: view.status,
        nameWithInitials: view.applicant.nameWithInitials,
        hasPhoto: view.applicant.photoFileId !== null,
        applicationType: view.applicationType,
      },
      photo: view.applicant.photoFileId
        ? await this.storage.signedUrl(
            actor.tenantId,
            view.applicant.photoFileId,
            'inline',
          )
        : null,
      date,
      attempts: all
        .filter(
          (a) =>
            a.scheduledDate.getTime() === date.getTime() &&
            a.status !== 'CANCELLED',
        )
        .map((a) => ({
          ...a,
          vehicleClassCode: codeOf.get(a.applicationVehicleClassId)!,
        })),
      otherAppointments: all
        .filter(
          (a) =>
            (a.status === 'SCHEDULED' || a.status === 'AWAITING_RESULT') &&
            a.scheduledDate.getTime() !== date.getTime(),
        )
        .map((a) => ({
          attemptId: a.id,
          vehicleClassCode: codeOf.get(a.applicationVehicleClassId)!,
          scheduledDate: a.scheduledDate,
          status: a.status,
        })),
      classes: state.classes
        .filter((c) => c.class.status !== 'WITHDRAWN')
        .map((c) => ({
          applicationVehicleClassId: c.class.id,
          vehicleClassCode: c.class.code,
          summaryCode: c.progress.summaryCode,
          vehicleRestrictions:
            readiness.find((r) => r.applicationVehicleClassId === c.class.id)
              ?.vehicleRestrictions ?? [],
        })),
    };
  }

  private async classIdOf(code: string): Promise<string> {
    const found = (await this.catalog.list()).find(
      (c) => c.code === code.trim().toUpperCase(),
    );
    if (!found) throw invalid('Unknown vehicle class');
    return found.id;
  }
}

function invalid(message: string): AppError {
  return new AppError('BAD_REQUEST', 'VALIDATION_FAILED', message);
}
