import { toIsoDate } from '../../../../common/time/calendar-date.js';
import type { VehicleTrainingCertificateStatus } from '../../../../generated/prisma/enums.js';
import type {
  CertificateSummary,
  TrainingCertificateStatus,
} from '../domain/certificate-status.js';
import type { TrainingCertificate } from './training-certificate.repository.js';

const isoOrNull = (d: Date | null) => (d ? toIsoDate(d) : null);

export interface TrainingCertificateResponse {
  id: string;
  certificateNumber: string | null;
  inspectionDate: string | null;
  issuedDate: string;
  expiryDate: string;
  notes: string | null;
  /** RECORDED, or VOIDED (entered in error; ignored for the status). */
  recordStatus: VehicleTrainingCertificateStatus;
  voidReason: string | null;
  voidedAt: Date | null;
  voidedBy: { id: string; fullName: string } | null;
  /** Send back as expectedVersion when correcting. */
  version: number;
  recordedBy: { id: string; fullName: string };
  recordedAt: Date;
  updatedAt: Date;
}

export interface TrainingCertificateSummaryResponse {
  status: TrainingCertificateStatus;
  currentCertificate: {
    id: string;
    certificateNumber: string | null;
    issuedDate: string;
    expiryDate: string;
  } | null;
  daysUntilExpiry: number | null;
  lastExpiredOn: string | null;
}

export function toTrainingCertificateResponse(
  c: TrainingCertificate,
): TrainingCertificateResponse {
  return {
    id: c.id,
    certificateNumber: c.certificateNumber,
    inspectionDate: isoOrNull(c.inspectionDate),
    issuedDate: toIsoDate(c.issuedDate),
    expiryDate: toIsoDate(c.expiryDate),
    notes: c.notes,
    recordStatus: c.status,
    voidReason: c.voidReason,
    voidedAt: c.voidedAt,
    voidedBy: c.voidedBy,
    version: c.version,
    recordedBy: c.recordedBy,
    recordedAt: c.recordedAt,
    updatedAt: c.updatedAt,
  };
}

export function toTrainingCertificateSummaryResponse(
  summary: CertificateSummary<TrainingCertificate>,
): TrainingCertificateSummaryResponse {
  const current = summary.current;
  return {
    status: summary.status,
    currentCertificate: current
      ? {
          id: current.id,
          certificateNumber: current.certificateNumber,
          issuedDate: toIsoDate(current.issuedDate),
          expiryDate: toIsoDate(current.expiryDate),
        }
      : null,
    daysUntilExpiry: summary.daysUntilExpiry,
    lastExpiredOn: summary.lastExpiredOn,
  };
}
