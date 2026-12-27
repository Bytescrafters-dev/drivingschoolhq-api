import type { VehicleTrainingCertificateStatus } from '../../../../generated/prisma/enums.js';
import type { TrainingCertificateStatus } from '../domain/certificate-status.js';

export const TRAINING_CERTIFICATE_REPOSITORY = Symbol(
  'TRAINING_CERTIFICATE_REPOSITORY',
);

/** Fields a correction may change (dates are calendar dates, UTC midnight). */
export interface TrainingCertificateFields {
  certificateNumber: string | null;
  inspectionDate: Date | null;
  issuedDate: Date;
  expiryDate: Date;
  notes: string | null;
}

export interface TrainingCertificate extends TrainingCertificateFields {
  id: string;
  tenantId: string;
  vehicleId: string;
  status: VehicleTrainingCertificateStatus;
  voidReason: string | null;
  voidedAt: Date | null;
  voidedBy: { id: string; fullName: string } | null;
  version: number;
  clientRequestId: string;
  recordedBy: { id: string; fullName: string };
  recordedAt: Date;
  updatedAt: Date;
}

export type NewTrainingCertificate = TrainingCertificateFields & {
  tenantId: string;
  vehicleId: string;
  clientRequestId: string;
  recordedByTenantUserId: string;
};

/** Per vehicle, what the status needs on a given day. */
export interface CertificateStatusFacts {
  /** Non-voided records covering the day (issued ≤ day ≤ expiry). */
  covering: TrainingCertificate[];
  /** Latest expiry before the day among non-voided records. */
  lastExpiry: Date | null;
}

/**
 * Training-vehicle certificates. Tenant-scoped; callers have verified access
 * to the vehicle (and lock it for writes).
 */
export interface TrainingCertificateRepository {
  /** Newest issue first (then recording), voided records included. */
  list(
    tenantId: string,
    vehicleId: string,
    page: { page: number; pageSize: number },
  ): Promise<{ items: TrainingCertificate[]; total: number }>;
  findById(
    tenantId: string,
    vehicleId: string,
    id: string,
  ): Promise<TrainingCertificate | null>;
  findByRequestId(
    tenantId: string,
    clientRequestId: string,
  ): Promise<TrainingCertificate | null>;
  /** Whether the vehicle has any non-voided record. */
  hasRecorded(tenantId: string, vehicleId: string): Promise<boolean>;
  /** Throws REQUEST_ID_REUSED when the request id is taken (a race). */
  create(record: NewTrainingCertificate): Promise<TrainingCertificate>;
  /** Applies a correction and bumps the version. */
  correct(
    tenantId: string,
    id: string,
    fields: TrainingCertificateFields,
  ): Promise<TrainingCertificate>;
  void(
    tenantId: string,
    id: string,
    input: { reason: string; at: Date; byTenantUserId: string },
  ): Promise<TrainingCertificate>;
  /** Status facts for each vehicle on `day` (vehicles without records omitted). */
  statusFacts(
    tenantId: string,
    vehicleIds: string[],
    day: Date,
  ): Promise<Map<string, CertificateStatusFacts>>;
  /**
   * Ids of the tenant's vehicles whose status on `day` is `status`
   * (VALID / EXPIRING_SOON / EXPIRED; NOT_RECORDED is "no record", see
   * the vehicle list filter), or whose effective record expires by
   * `expiresBy`. Bounded by the tenant's fleet.
   */
  vehicleIdsMatching(
    tenantId: string,
    day: Date,
    filter: {
      status?: Exclude<TrainingCertificateStatus, 'NOT_RECORDED'>;
      expiresBy?: Date;
    },
  ): Promise<string[]>;
}
