import { toIsoDate } from '../../common/time/calendar-date.js';
import {
  toFinancialViewResponse,
  toLedgerEntryResponse,
} from '../finances/application-finance.response.js';
import type {
  LicenceApplicationDetails,
  LicenceApplicationSummary,
} from './interfaces/licence-application.repository.js';
import type { ApplicationResult } from './licence-applications.service.js';

const date = (value: Date | null) => (value ? toIsoDate(value) : null);

export function toApplicationResponse(application: LicenceApplicationDetails) {
  const {
    tenantId: _tenantId,
    customer,
    applicantSnapshot: snapshot,
    existingLicence,
    dmtApplicationDate,
    ...rest
  } = application;
  const {
    nicKey: _nicKey,
    photoFileId,
    dateOfBirth,
    capturedAt,
    ...applicant
  } = snapshot;
  return {
    ...rest,
    dmtApplicationDate: date(dmtApplicationDate),
    customer: { id: customer.id, customerNumber: customer.customerNumber },
    applicantSnapshot: {
      ...applicant,
      dateOfBirth: toIsoDate(dateOfBirth),
      photo: photoFileId ? { fileId: photoFileId } : null,
      capturedAt,
      /** The customer record changed after capture: offer "Refresh". */
      customerChangedSince: customer.updatedAt > capturedAt,
    },
    existingLicence: existingLicence
      ? {
          licenceNumber: existingLicence.licenceNumber,
          currentCardIssuedAt: date(existingLicence.currentCardIssuedAt),
          expiresAt: date(existingLicence.expiresAt),
          classes: existingLicence.classes.map((c) => ({
            vehicleClass: c.vehicleClass,
            firstObtainedAt: date(c.firstObtainedAt),
          })),
        }
      : null,
  };
}

export function toApplicationResultResponse(result: ApplicationResult) {
  return {
    application: toApplicationResponse(result.application),
    warnings: result.warnings,
    // Omitted for actors without APPLICATION_FINANCE_VIEW (e.g. instructors).
    ...(result.finances
      ? { financialSummary: toFinancialViewResponse(result.finances) }
      : {}),
    // Create only: the advance (receipt number) or null when none was paid.
    ...(result.advancePayment !== undefined
      ? {
          advancePayment: result.advancePayment
            ? toLedgerEntryResponse(result.advancePayment)
            : null,
        }
      : {}),
  };
}

export function toApplicationSummaryResponse(
  summary: LicenceApplicationSummary,
) {
  return { ...summary, dmtApplicationDate: date(summary.dmtApplicationDate) };
}
