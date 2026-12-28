import { Injectable } from '@nestjs/common';
import type { Prisma } from '../../../generated/prisma/client.js';
import {
  type ApplicationColorLabel,
  ApplicationVehicleClassStatus,
  LicenceApplicationStatus,
} from '../../../generated/prisma/enums.js';
import { AppError } from '../../../common/errors/app-error.js';
import { customerSearchTerms } from '../../../customers/customer-search.js';
import { violatedUniqueIndex } from '../../../prisma/prisma-errors.js';
import { TransactionManager } from '../../../prisma/transaction-manager.js';
import {
  type ApplicantSnapshotData,
  type ApplicationScanView,
  type ApplicationListFilter,
  type ApplicationSort,
  type ApplicationVehicleClassRow,
  type ExistingLicenceData,
  type LicenceApplicationDetails,
  type LicenceApplicationRepository,
  type LicenceApplicationSummary,
  type LockedApplication,
  type NewLicenceApplication,
  OPEN_STATUSES,
  type ScanLookup,
} from '../interfaces/licence-application.repository.js';
import {
  DMT_BARCODE_PATTERN,
  dmtBarcodeAlreadyUsed,
} from '../application-rules.js';

const DMT_BARCODE_INDEX = 'licence_applications_tenant_dmt_barcode_key';
const ONE_OPEN_INDEX = 'licence_applications_one_open_per_customer_key';
const CREATION_REQUEST_INDEX =
  'licence_applications_tenantId_creationRequestId_key';

/** Classes that still count (lists, filters, warnings). */
const NOT_WITHDRAWN = {
  status: { not: ApplicationVehicleClassStatus.WITHDRAWN },
} as const;

const PERSON = { select: { id: true, fullName: true } } as const;
const CLASS = { select: { id: true, code: true, name: true } } as const;

const SNAPSHOT_SELECT = {
  lastName: true,
  otherNames: true,
  nameWithInitials: true,
  dateOfBirth: true,
  gender: true,
  nicNumber: true,
  nicKey: true,
  passportNumber: true,
  passportCountry: true,
  nationality: true,
  phone: true,
  email: true,
  addressLine1: true,
  addressLine2: true,
  city: true,
  district: true,
  postalCode: true,
  heightCm: true,
  photoFileId: true,
  drivingConditionTypes: true,
  requiresSpecialAssessment: true,
} as const satisfies Prisma.ApplicantSnapshotSelect;

const DETAILS_SELECT = {
  id: true,
  tenantId: true,
  applicationNumber: true,
  scanIdentifier: true,
  status: true,
  revision: true,
  financialSequence: true,
  dmtApplicationDate: true,
  dmtBarcode: true,
  labels: true,
  activatedAt: true,
  heldAt: true,
  holdReason: true,
  finalizedAt: true,
  finalizedBy: PERSON,
  finalizationReason: true,
  branch: { select: { id: true, name: true } },
  customer: { select: { id: true, customerNumber: true, updatedAt: true } },
  applicationTypeVersion: {
    select: {
      id: true,
      versionNumber: true,
      applicationType: { select: { id: true, code: true, name: true } },
    },
  },
  vehicleClasses: {
    select: { id: true, status: true, withdrawnAt: true, vehicleClass: CLASS },
    orderBy: { vehicleClass: { sortOrder: 'asc' } },
  },
  applicantSnapshot: {
    select: { ...SNAPSHOT_SELECT, capturedAt: true, lockedAt: true },
  },
  existingLicenceSnapshot: {
    select: {
      licenceNumber: true,
      currentCardIssuedAt: true,
      expiresAt: true,
      classes: {
        select: { firstObtainedAt: true, vehicleClass: CLASS },
        orderBy: { vehicleClass: { sortOrder: 'asc' } },
      },
    },
  },
  createdBy: PERSON,
  createdAt: true,
  updatedAt: true,
} as const satisfies Prisma.LicenceApplicationSelect;

const SUMMARY_SELECT = {
  id: true,
  applicationNumber: true,
  status: true,
  dmtApplicationDate: true,
  dmtBarcode: true,
  labels: true,
  createdAt: true,
  branch: { select: { id: true, name: true } },
  customer: { select: { id: true, customerNumber: true } },
  applicationTypeVersion: {
    select: {
      applicationType: { select: { id: true, code: true, name: true } },
    },
  },
  applicantSnapshot: {
    select: {
      lastName: true,
      otherNames: true,
      nameWithInitials: true,
      nicNumber: true,
      passportNumber: true,
      passportCountry: true,
    },
  },
  vehicleClasses: {
    where: NOT_WITHDRAWN,
    select: { vehicleClass: { select: { code: true } } },
    orderBy: { vehicleClass: { sortOrder: 'asc' } },
  },
} as const satisfies Prisma.LicenceApplicationSelect;

type SummaryRow = Prisma.LicenceApplicationGetPayload<{
  select: typeof SUMMARY_SELECT;
}>;

function toSummary(row: SummaryRow): LicenceApplicationSummary {
  return {
    id: row.id,
    applicationNumber: row.applicationNumber,
    status: row.status,
    branch: row.branch,
    customer: row.customer,
    applicationType: row.applicationTypeVersion.applicationType,
    applicant: row.applicantSnapshot!,
    vehicleClassCodes: row.vehicleClasses.map((c) => c.vehicleClass.code),
    dmtApplicationDate: row.dmtApplicationDate,
    dmtBarcode: row.dmtBarcode,
    labels: row.labels,
    createdAt: row.createdAt,
  };
}

function sortOrder(
  sort: ApplicationSort,
): Prisma.LicenceApplicationOrderByWithRelationInput[] {
  switch (sort) {
    case 'applicationNumber':
      return [{ applicationNumber: 'asc' }];
    case 'name':
      return [
        { applicantSnapshot: { lastName: 'asc' } },
        { applicationNumber: 'asc' },
      ];
    case 'createdAt':
      return [{ createdAt: 'desc' }, { id: 'desc' }];
  }
}

/**
 * Number, applicant name, NIC/passport (as stored), customer number or the
 * exact DMT barcode.
 */
function searchWhere(
  search: string | undefined,
): Prisma.LicenceApplicationWhereInput[] {
  const terms = search ? customerSearchTerms(search) : null;
  if (!terms) return [];
  const { identifier, oldNicKeyPrefix, customerNumber, text } = terms;
  const snapshot: Prisma.ApplicantSnapshotWhereInput[] = [
    { lastName: { contains: text, mode: 'insensitive' } },
    { otherNames: { contains: text, mode: 'insensitive' } },
    { nameWithInitials: { contains: text, mode: 'insensitive' } },
  ];
  if (identifier) {
    snapshot.push(
      { nicNumber: { startsWith: identifier } },
      { nicKey: { startsWith: identifier } },
      { passportNumber: { startsWith: identifier } },
    );
  }
  if (oldNicKeyPrefix)
    snapshot.push({ nicKey: { startsWith: oldNicKeyPrefix } });
  const or: Prisma.LicenceApplicationWhereInput[] = [
    { applicantSnapshot: { is: { OR: snapshot } } },
  ];
  const barcode = text.replace(/\s+/g, '');
  if (DMT_BARCODE_PATTERN.test(barcode)) or.push({ dmtBarcode: barcode });
  if (customerNumber) {
    // "LA000012" (hyphen omitted) finds LA-000012 too.
    const number = customerNumber.replace(/^LA(?=\d)/, 'LA-');
    or.push(
      { applicationNumber: { contains: number } },
      { customer: { is: { customerNumber: { contains: customerNumber } } } },
    );
  }
  return [{ OR: or }];
}

@Injectable()
export class PrismaLicenceApplicationRepository implements LicenceApplicationRepository {
  constructor(private readonly tx: TransactionManager) {}

  async create(input: NewLicenceApplication): Promise<string> {
    const client = this.tx.client;
    const { tenantId } = input;
    let id: string;
    try {
      id = (
        await client.licenceApplication.create({
          data: {
            tenantId,
            branchId: input.branchId,
            customerId: input.customerId,
            applicationTypeVersionId: input.applicationTypeVersionId,
            applicationNumber: input.applicationNumber,
            scanIdentifier: input.scanIdentifier,
            createdByTenantUserId: input.createdByTenantUserId,
            creationRequestId: input.creationRequestId,
          },
          select: { id: true },
        })
      ).id;
    } catch (error) {
      const index = violatedUniqueIndex(error, [
        ONE_OPEN_INDEX,
        CREATION_REQUEST_INDEX,
      ]);
      if (index === ONE_OPEN_INDEX) {
        throw new AppError(
          'CONFLICT',
          'CUSTOMER_HAS_OPEN_APPLICATION',
          'This customer already has an open licence application',
        );
      }
      if (index === CREATION_REQUEST_INDEX) throw requestIdReused();
      throw error;
    }
    await client.applicantSnapshot.create({
      data: {
        ...input.snapshot,
        tenantId,
        applicationId: id,
        capturedAt: input.capturedAt,
      },
      select: { id: true },
    });
    await this.addVehicleClasses(tenantId, id, input.vehicleClassIds);
    if (input.existingLicence) {
      await this.replaceExistingLicence(tenantId, id, input.existingLicence);
    }
    return id;
  }

  async findDetails(
    tenantId: string,
    id: string,
  ): Promise<LicenceApplicationDetails | null> {
    const row = await this.tx.client.licenceApplication.findFirst({
      where: { tenantId, id },
      select: DETAILS_SELECT,
    });
    if (!row) return null;
    const {
      applicationTypeVersion,
      applicantSnapshot,
      existingLicenceSnapshot,
      ...rest
    } = row;
    return {
      ...rest,
      version: applicationTypeVersion,
      applicantSnapshot: applicantSnapshot!,
      existingLicence: existingLicenceSnapshot,
    };
  }

  async findScanView(
    tenantId: string,
    branchId: string,
    lookup: ScanLookup,
  ): Promise<ApplicationScanView | null> {
    const row = await this.tx.client.licenceApplication.findFirst({
      where: { tenantId, branchId, ...lookup },
      select: {
        id: true,
        applicationNumber: true,
        status: true,
        branch: { select: { id: true, name: true } },
        applicationTypeVersion: {
          select: { applicationType: { select: { code: true, name: true } } },
        },
        applicantSnapshot: {
          select: { nameWithInitials: true, photoFileId: true },
        },
        vehicleClasses: {
          where: { status: ApplicationVehicleClassStatus.ACTIVE },
          select: { vehicleClass: { select: { code: true, name: true } } },
          orderBy: { vehicleClass: { sortOrder: 'asc' } },
        },
      },
    });
    if (!row) return null;
    return {
      id: row.id,
      applicationNumber: row.applicationNumber,
      status: row.status,
      branch: row.branch,
      applicationType: row.applicationTypeVersion.applicationType,
      applicant: row.applicantSnapshot!,
      vehicleClasses: row.vehicleClasses.map((c) => c.vehicleClass),
    };
  }

  async lock(tenantId: string, id: string): Promise<LockedApplication | null> {
    const rows = await this.tx.client.$queryRaw<LockedApplication[]>`
      SELECT id, "tenantId", "branchId", "customerId",
             "applicationTypeVersionId", status::text AS status, revision,
             "financialSequence", "dmtApplicationDate", "dmtBarcode",
             labels::text[] AS labels
      FROM licence_applications
      WHERE id = ${id}::uuid AND "tenantId" = ${tenantId}::uuid
      FOR UPDATE`;
    return rows[0] ?? null;
  }

  findOpenForCustomer(tenantId: string, customerId: string) {
    return this.tx.client.licenceApplication.findFirst({
      where: {
        tenantId,
        customerId,
        status: { in: [...OPEN_STATUSES] },
      },
      select: {
        id: true,
        applicationNumber: true,
        status: true,
        branchId: true,
      },
    });
  }

  findByCreationRequest(tenantId: string, creationRequestId: string) {
    return this.tx.client.licenceApplication.findFirst({
      where: { tenantId, creationRequestId },
      select: { id: true, customerId: true },
    });
  }

  listVehicleClasses(
    tenantId: string,
    applicationId: string,
  ): Promise<ApplicationVehicleClassRow[]> {
    return this.tx.client.applicationVehicleClass.findMany({
      where: { tenantId, applicationId },
      select: { id: true, vehicleClassId: true, status: true },
    });
  }

  async addVehicleClasses(
    tenantId: string,
    applicationId: string,
    vehicleClassIds: string[],
  ): Promise<Map<string, string>> {
    const created =
      await this.tx.client.applicationVehicleClass.createManyAndReturn({
        data: vehicleClassIds.map((vehicleClassId) => ({
          tenantId,
          applicationId,
          vehicleClassId,
          status: ApplicationVehicleClassStatus.ACTIVE,
        })),
        select: { id: true, vehicleClassId: true },
      });
    return new Map(created.map((c) => [c.vehicleClassId, c.id]));
  }

  async setVehicleClassStatus(
    tenantId: string,
    applicationId: string,
    ids: string[],
    status: 'ACTIVE' | 'WITHDRAWN',
    at: Date,
  ): Promise<void> {
    await this.tx.client.applicationVehicleClass.updateMany({
      where: { tenantId, applicationId, id: { in: ids } },
      data: { status, withdrawnAt: status === 'WITHDRAWN' ? at : null },
    });
  }

  async setVehicleClassCompletion(
    tenantId: string,
    applicationId: string,
    id: string,
    completed: boolean,
  ): Promise<void> {
    await this.tx.client.applicationVehicleClass.updateMany({
      where: {
        tenantId,
        applicationId,
        id,
        status: completed ? 'ACTIVE' : 'COMPLETED',
      },
      data: { status: completed ? 'COMPLETED' : 'ACTIVE' },
    });
  }

  async findExistingLicence(
    tenantId: string,
    applicationId: string,
  ): Promise<ExistingLicenceData | null> {
    const row = await this.tx.client.existingLicenceSnapshot.findFirst({
      where: { tenantId, applicationId },
      select: {
        licenceNumber: true,
        currentCardIssuedAt: true,
        expiresAt: true,
        classes: { select: { vehicleClassId: true, firstObtainedAt: true } },
      },
    });
    return row;
  }

  findSnapshot(
    tenantId: string,
    applicationId: string,
  ): Promise<ApplicantSnapshotData | null> {
    return this.tx.client.applicantSnapshot.findFirst({
      where: { tenantId, applicationId },
      select: SNAPSHOT_SELECT,
    });
  }

  async replaceExistingLicence(
    tenantId: string,
    applicationId: string,
    licence: ExistingLicenceData | null,
  ): Promise<void> {
    const client = this.tx.client;
    // Classes cascade with the snapshot.
    await client.existingLicenceSnapshot.deleteMany({
      where: { tenantId, applicationId },
    });
    if (!licence) return;
    const { classes, ...fields } = licence;
    const created = await client.existingLicenceSnapshot.create({
      data: { ...fields, tenantId, applicationId },
      select: { id: true },
    });
    if (classes.length > 0) {
      await client.existingLicenceClass.createMany({
        data: classes.map((c) => ({ ...c, snapshotId: created.id })),
      });
    }
  }

  async replaceSnapshot(
    tenantId: string,
    applicationId: string,
    snapshot: ApplicantSnapshotData,
    capturedAt: Date,
  ): Promise<void> {
    await this.tx.client.applicantSnapshot.update({
      where: { tenantId_applicationId: { tenantId, applicationId } },
      data: { ...snapshot, capturedAt },
      select: { id: true },
    });
  }

  findByDmtBarcode(tenantId: string, barcode: string, exceptId: string) {
    return this.tx.client.licenceApplication.findFirst({
      where: { tenantId, dmtBarcode: barcode, id: { not: exceptId } },
      select: { id: true, applicationNumber: true, branchId: true },
    });
  }

  async setDmtLodgement(
    tenantId: string,
    id: string,
    date: Date | null,
    barcode: string | null,
  ): Promise<void> {
    try {
      await this.tx.client.licenceApplication.update({
        where: { tenantId_id: { tenantId, id } },
        data: { dmtApplicationDate: date, dmtBarcode: barcode },
        select: { id: true },
      });
    } catch (error) {
      // Backstop for a concurrent save of the same barcode elsewhere.
      if (violatedUniqueIndex(error, [DMT_BARCODE_INDEX]) === DMT_BARCODE_INDEX)
        throw dmtBarcodeAlreadyUsed(null);
      throw error;
    }
  }

  async setLabels(
    tenantId: string,
    id: string,
    labels: ApplicationColorLabel[],
  ): Promise<void> {
    await this.tx.client.licenceApplication.update({
      where: { tenantId_id: { tenantId, id } },
      data: { labels: { set: labels } },
      select: { id: true },
    });
  }

  async activate(tenantId: string, id: string, at: Date): Promise<void> {
    const client = this.tx.client;
    await client.licenceApplication.update({
      where: { tenantId_id: { tenantId, id } },
      data: { status: LicenceApplicationStatus.ACTIVE, activatedAt: at },
      select: { id: true },
    });
    await client.applicantSnapshot.update({
      where: { tenantId_applicationId: { tenantId, applicationId: id } },
      data: { lockedAt: at },
      select: { id: true },
    });
  }

  async setHold(
    tenantId: string,
    id: string,
    hold: { at: Date; reason: string } | null,
  ): Promise<void> {
    await this.tx.client.licenceApplication.update({
      where: { tenantId_id: { tenantId, id } },
      data: hold
        ? {
            status: LicenceApplicationStatus.ON_HOLD,
            heldAt: hold.at,
            holdReason: hold.reason,
          }
        : {
            status: LicenceApplicationStatus.ACTIVE,
            heldAt: null,
            holdReason: null,
          },
      select: { id: true },
    });
  }

  async bumpRevision(tenantId: string, id: string): Promise<void> {
    await this.tx.client.licenceApplication.update({
      where: { tenantId_id: { tenantId, id } },
      data: { revision: { increment: 1 } },
      select: { id: true },
    });
  }

  async finalize(
    tenantId: string,
    id: string,
    change: {
      status: LicenceApplicationStatus;
      at: Date;
      byTenantUserId: string;
      reason: string | null;
    },
  ): Promise<void> {
    await this.tx.client.licenceApplication.update({
      where: { tenantId_id: { tenantId, id } },
      data: {
        status: change.status,
        finalizedAt: change.at,
        finalizedByTenantUserId: change.byTenantUserId,
        finalizationReason: change.reason,
        // A held case closes too: the hold ends with it.
        heldAt: null,
        holdReason: null,
      },
      select: { id: true },
    });
  }

  async list(
    tenantId: string,
    filter: ApplicationListFilter,
    page: { page: number; pageSize: number },
  ): Promise<{ items: LicenceApplicationSummary[]; total: number }> {
    const where: Prisma.LicenceApplicationWhereInput = {
      tenantId,
      branchId: filter.branchId,
      AND: [
        ...(filter.statuses ? [{ status: { in: filter.statuses } }] : []),
        ...(filter.applicationTypeId
          ? [
              {
                applicationTypeVersion: {
                  is: { applicationTypeId: filter.applicationTypeId },
                },
              },
            ]
          : []),
        ...(filter.vehicleClassCode
          ? [
              {
                vehicleClasses: {
                  some: {
                    ...NOT_WITHDRAWN,
                    vehicleClass: { is: { code: filter.vehicleClassCode } },
                  },
                },
              },
            ]
          : []),
        ...(filter.labels?.length
          ? [{ labels: { hasSome: filter.labels } }]
          : []),
        ...searchWhere(filter.search),
      ],
    };
    const rows = await this.tx.client.licenceApplication.findMany({
      where,
      select: SUMMARY_SELECT,
      orderBy: sortOrder(filter.sort),
      skip: (page.page - 1) * page.pageSize,
      take: page.pageSize,
    });
    const total = await this.tx.client.licenceApplication.count({ where });
    return { items: rows.map(toSummary), total };
  }

  async listForCustomer(
    tenantId: string,
    customerId: string,
    branchIds: string[],
  ): Promise<LicenceApplicationSummary[]> {
    const rows = await this.tx.client.licenceApplication.findMany({
      where: { tenantId, customerId, branchId: { in: branchIds } },
      select: SUMMARY_SELECT,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    });
    return rows.map(toSummary);
  }
}

function requestIdReused(): AppError {
  return new AppError(
    'CONFLICT',
    'REQUEST_ID_REUSED',
    'This request id was already used for a different request',
  );
}
