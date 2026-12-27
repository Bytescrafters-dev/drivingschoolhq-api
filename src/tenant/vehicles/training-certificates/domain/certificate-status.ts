import { AppError } from '../../../../common/errors/app-error.js';
import { toIsoDate } from '../../../../common/time/calendar-date.js';
import { LICENCE_EXPIRY_WARNING_DAYS } from '../../../../reference-data/vehicle-classes/licence-validity.js';

/**
 * Descriptive only: what the school recorded, never legal clearance to use
 * the vehicle, and never a gate on training, tests, loans or rentals.
 */
export type TrainingCertificateStatus =
  'NOT_RECORDED' | 'VALID' | 'EXPIRING_SOON' | 'EXPIRED';

export const TRAINING_CERTIFICATE_STATUSES: readonly TrainingCertificateStatus[] =
  ['NOT_RECORDED', 'VALID', 'EXPIRING_SOON', 'EXPIRED'];

/** Same reminder window as the revenue licence and insurance. */
export const CERTIFICATE_EXPIRY_WARNING_DAYS = LICENCE_EXPIRY_WARNING_DAYS;

/** The fields status selection needs (calendar dates at UTC midnight). */
export interface CertificateDates {
  id: string;
  issuedDate: Date;
  expiryDate: Date;
  recordedAt: Date;
}

export interface CertificateSummary<C extends CertificateDates> {
  status: TrainingCertificateStatus;
  /** The record effective today (null when none covers today). */
  current: C | null;
  /** Days left on the current record (0 on its expiry day). */
  daysUntilExpiry: number | null;
  /** The latest expiry among records that no longer cover today. */
  lastExpiredOn: string | null;
}

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * The record effective on `date`: a (non-voided) record with
 * issued ≤ date ≤ expiry (valid through its expiry day). When an early
 * renewal overlaps the old record, the newest issue date wins, then the
 * later recording, then the id, so the choice is deterministic.
 */
export function effectiveCertificate<C extends CertificateDates>(
  records: readonly C[],
  date: Date,
): C | null {
  let best: C | null = null;
  for (const record of records) {
    if (record.issuedDate > date || record.expiryDate < date) continue;
    if (!best || newer(record, best)) best = record;
  }
  return best;
}

function newer(a: CertificateDates, b: CertificateDates): boolean {
  if (a.issuedDate.getTime() !== b.issuedDate.getTime()) {
    return a.issuedDate > b.issuedDate;
  }
  if (a.recordedAt.getTime() !== b.recordedAt.getTime()) {
    return a.recordedAt > b.recordedAt;
  }
  return a.id > b.id;
}

/**
 * The status on `today` from the covering records (`covering`: records
 * that may cover today; others are ignored) and the latest expiry before
 * today (null: none).
 */
export function certificateSummary<C extends CertificateDates>(
  covering: readonly C[],
  lastExpiry: Date | null,
  today: Date,
): CertificateSummary<C> {
  const current = effectiveCertificate(covering, today);
  const lastExpiredOn =
    lastExpiry && lastExpiry < today ? toIsoDate(lastExpiry) : null;
  if (!current) {
    return {
      status: lastExpiredOn ? 'EXPIRED' : 'NOT_RECORDED',
      current: null,
      daysUntilExpiry: null,
      lastExpiredOn,
    };
  }
  const daysUntilExpiry = Math.round(
    (current.expiryDate.getTime() - today.getTime()) / DAY_MS,
  );
  return {
    status:
      daysUntilExpiry <= CERTIFICATE_EXPIRY_WARNING_DAYS
        ? 'EXPIRING_SOON'
        : 'VALID',
    current,
    daysUntilExpiry,
    lastExpiredOn,
  };
}

/** The dates of a certificate as recorded or corrected. */
export interface CertificateDateFacts {
  inspectionDate: Date | null;
  issuedDate: Date;
  expiryDate: Date;
}

/**
 * Coherent dates: issued not in the future (no upcoming certificates),
 * expiry on or after issue (an expiry in the past is history and allowed),
 * inspection on or before issue.
 */
export function assertCertificateDates(
  facts: CertificateDateFacts,
  today: Date,
): void {
  if (facts.issuedDate > today) {
    throw new AppError(
      'BAD_REQUEST',
      'TRAINING_CERTIFICATE_ISSUED_IN_FUTURE',
      'The certificate issue date cannot be in the future',
    );
  }
  if (facts.expiryDate < facts.issuedDate) {
    throw new AppError(
      'BAD_REQUEST',
      'TRAINING_CERTIFICATE_EXPIRY_BEFORE_ISSUE',
      'The expiry date cannot be before the issue date',
    );
  }
  if (facts.inspectionDate && facts.inspectionDate > facts.issuedDate) {
    throw new AppError(
      'BAD_REQUEST',
      'TRAINING_CERTIFICATE_INSPECTION_AFTER_ISSUE',
      'The inspection date cannot be after the issue date',
    );
  }
}
