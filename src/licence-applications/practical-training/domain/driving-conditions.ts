import type {
  MedicalRestrictionType,
  TransmissionType,
} from '../../../generated/prisma/enums.js';

/** What stops (or, at booking, may stop) an applicant from driving. */
export interface DrivingConditionInput {
  /** From the shared learner-permit readiness service. */
  conditions: { code: string }[];
  restrictions: readonly MedicalRestrictionType[];
  /** null: no vehicle assigned yet. */
  vehicle: { transmission: TransmissionType | null } | null;
}

/** The permit isn't needed: an existing licence must be checked instead. */
export const EXISTING_LICENCE_CONDITION =
  'OTHER_DRIVING_AUTHORIZATION_REQUIRED';

/**
 * Every recorded reason the applicant may not drive this vehicle on the
 * evaluated date. Unknown or unclear facts count: a turn needs them
 * resolved. Lenses, hearing aids and other notes are for the instructor to
 * apply, so they never appear here. Pure.
 */
export function drivingConditions(input: DrivingConditionInput): string[] {
  const codes = input.conditions.map((c) => c.code);
  for (const restriction of input.restrictions) {
    switch (restriction) {
      case 'AUTOMATIC_TRANSMISSION_ONLY':
        if (input.vehicle && input.vehicle.transmission !== 'AUTOMATIC') {
          codes.push('AUTOMATIC_VEHICLE_REQUIRED');
        }
        break;
      case 'ADAPTED_VEHICLE_REQUIRED':
      case 'APPLICANT_OWNED_VEHICLE_REQUIRED':
      case 'FURTHER_AUTHORITY_APPROVAL_REQUIRED':
        codes.push(restriction);
        break;
      default:
        break;
    }
  }
  return codes;
}

/** Whole seconds of a finished turn (the only place duration is computed). */
export function turnSeconds(startedAt: Date, endedAt: Date): number {
  return Math.floor((endedAt.getTime() - startedAt.getTime()) / 1000);
}
