import { VehicleStatus } from '../../generated/prisma/enums.js';
import { licenceExpiry } from '../../reference-data/vehicle-classes/licence-validity.js';
import {
  type ServiceStatus,
  type ServiceWarning,
  serviceWarnings,
} from './maintenance/service-plan.js';

/** Things that stop the vehicle from being used for new training. */
export type VehicleBlocker =
  | { code: 'VEHICLE_RETIRED' }
  | { code: 'VEHICLE_IN_MAINTENANCE' }
  | { code: 'VEHICLE_UNAVAILABLE' }
  | { code: 'VEHICLE_CLASS_NOT_OFFERED' }
  /** Another branch has it on an active loan (seen from the home branch). */
  | { code: 'VEHICLE_ON_LOAN' }
  /** Rented out to an outside party: no branch can use it. */
  | { code: 'VEHICLE_RENTED_OUT' }
  /** An outside vehicle without an active rental-in: nobody has it. */
  | { code: 'VEHICLE_NOT_ON_RENTAL' };

/**
 * Informational only: keeping the revenue licence and insurance valid and the
 * vehicle serviced is the school's responsibility, so these never block
 * anything.
 */
export type VehicleWarning =
  | { code: 'REVENUE_LICENCE_NOT_RECORDED' }
  | { code: 'REVENUE_LICENCE_EXPIRED'; expiredOn: string }
  | { code: 'REVENUE_LICENCE_EXPIRING'; expiresOn: string; daysLeft: number }
  | { code: 'INSURANCE_NOT_RECORDED' }
  | { code: 'INSURANCE_EXPIRED'; expiredOn: string }
  | { code: 'INSURANCE_EXPIRING'; expiresOn: string; daysLeft: number }
  | ServiceWarning;

export interface VehicleReadiness {
  /** True when nothing blocks using the vehicle (warnings may exist). */
  usable: boolean;
  blockers: VehicleBlocker[];
  warnings: VehicleWarning[];
}

export interface VehicleReadinessInput {
  status: VehicleStatus;
  /** Whether the branch using the vehicle offers its class. */
  classOffered: boolean;
  /**
   * Where the vehicle is, from the point of view of the branch asking:
   * ON_LOAN = another branch has it now; RENTED_OUT = outside the school.
   */
  elsewhere?: 'ON_LOAN' | 'RENTED_OUT' | 'NOT_ON_RENTAL' | null;
  /**
   * An outside (EXTERNAL) vehicle: its documents are the provider's job, so
   * missing ones don't warn (expired/expiring dates that were entered do).
   */
  external?: boolean;
  revenueLicenceExpiresOn: Date | null;
  insuranceExpiresOn: Date | null;
  /** Against the service plan from maintenance records (null: no plan). */
  service?: ServiceStatus | null;
}

const STATUS_BLOCKERS: Partial<Record<VehicleStatus, VehicleBlocker>> = {
  [VehicleStatus.RETIRED]: { code: 'VEHICLE_RETIRED' },
  [VehicleStatus.MAINTENANCE]: { code: 'VEHICLE_IN_MAINTENANCE' },
  [VehicleStatus.UNAVAILABLE]: { code: 'VEHICLE_UNAVAILABLE' },
};

/**
 * The single rule for whether a vehicle can take new training at a branch
 * right now (future bookings are checked against session times when training
 * arrives).
 * `today` is a calendar date (UTC midnight); documents are valid through
 * their expiry date.
 */
export function evaluateVehicleReadiness(
  input: VehicleReadinessInput,
  today: Date,
): VehicleReadiness {
  const blockers: VehicleBlocker[] = [];
  const statusBlocker = STATUS_BLOCKERS[input.status];
  if (statusBlocker) blockers.push(statusBlocker);
  if (!input.classOffered) blockers.push({ code: 'VEHICLE_CLASS_NOT_OFFERED' });
  if (input.elsewhere === 'ON_LOAN') blockers.push({ code: 'VEHICLE_ON_LOAN' });
  if (input.elsewhere === 'RENTED_OUT') {
    blockers.push({ code: 'VEHICLE_RENTED_OUT' });
  }
  if (input.elsewhere === 'NOT_ON_RENTAL') {
    blockers.push({ code: 'VEHICLE_NOT_ON_RENTAL' });
  }

  const warnings: VehicleWarning[] = [];
  if (input.status !== VehicleStatus.RETIRED) {
    warnings.push(
      ...documentWarnings(
        'REVENUE_LICENCE',
        input.revenueLicenceExpiresOn,
        today,
        input.external ?? false,
      ),
      ...documentWarnings(
        'INSURANCE',
        input.insuranceExpiresOn,
        today,
        input.external ?? false,
      ),
      ...serviceWarnings(input.service ?? null),
    );
  }
  return { usable: blockers.length === 0, blockers, warnings };
}

function documentWarnings(
  kind: 'REVENUE_LICENCE' | 'INSURANCE',
  expiresOn: Date | null,
  today: Date,
  external: boolean,
): VehicleWarning[] {
  if (!expiresOn) return external ? [] : [{ code: `${kind}_NOT_RECORDED` }];
  const expiry = licenceExpiry(expiresOn, today);
  if (expiry?.state === 'EXPIRED') {
    return [{ code: `${kind}_EXPIRED`, expiredOn: expiry.expiredOn }];
  }
  if (expiry?.state === 'EXPIRING') {
    return [
      {
        code: `${kind}_EXPIRING`,
        expiresOn: expiry.expiresOn,
        daysLeft: expiry.daysLeft,
      },
    ];
  }
  return [];
}
