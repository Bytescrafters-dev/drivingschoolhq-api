import type { LockedCustomer } from '../../customers/interfaces/customer.repository.js';
import type { ApplicantSnapshotData } from './interfaces/licence-application.repository.js';

/**
 * The customer details an application keeps. Only what the application
 * needs: blood group, preferred language and condition notes are not copied.
 */
export function captureApplicantSnapshot(
  customer: LockedCustomer,
): ApplicantSnapshotData {
  const conditionTypes = customer.drivingConditions.map((c) => c.type).sort();
  return {
    lastName: customer.lastName,
    otherNames: customer.otherNames,
    nameWithInitials: customer.nameWithInitials,
    dateOfBirth: customer.dateOfBirth,
    gender: customer.gender,
    nicNumber: customer.nicNumber,
    nicKey: customer.nicKey,
    passportNumber: customer.passportNumber,
    passportCountry: customer.passportCountry,
    nationality: customer.nationality,
    phone: customer.phone,
    email: customer.email,
    addressLine1: customer.addressLine1,
    addressLine2: customer.addressLine2,
    city: customer.city,
    district: customer.district,
    postalCode: customer.postalCode,
    heightCm: customer.heightCm,
    photoFileId: customer.profilePhotoFileId,
    drivingConditionTypes: conditionTypes,
    requiresSpecialAssessment: conditionTypes.length > 0,
  };
}

/** Names of the snapshot fields that differ (never their values). */
export function changedSnapshotFields(
  before: ApplicantSnapshotData,
  after: ApplicantSnapshotData,
): (keyof ApplicantSnapshotData)[] {
  return (Object.keys(after) as (keyof ApplicantSnapshotData)[]).filter(
    (key) => !same(before[key], after[key]),
  );
}

function same(a: unknown, b: unknown): boolean {
  if (a instanceof Date && b instanceof Date) {
    return a.getTime() === b.getTime();
  }
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((v, i) => v === b[i]);
  }
  return a === b;
}
