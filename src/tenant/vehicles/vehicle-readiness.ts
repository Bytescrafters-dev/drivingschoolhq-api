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
  | { code: 'VEHICLE_CLASS_NOT_OFFERED' };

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
 * (availability over time arrives with loans, rentals and scheduling).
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

  const warnings: VehicleWarning[] = [];
  if (input.status !== VehicleStatus.RETIRED) {
    warnings.push(
      ...documentWarnings(
        'REVENUE_LICENCE',
        input.revenueLicenceExpiresOn,
        today,
      ),
      ...documentWarnings('INSURANCE', input.insuranceExpiresOn, today),
      ...serviceWarnings(input.service ?? null),
    );
  }
  return { usable: blockers.length === 0, blockers, warnings };
}

function documentWarnings(
  kind: 'REVENUE_LICENCE' | 'INSURANCE',
  expiresOn: Date | null,
  today: Date,
): VehicleWarning[] {
  if (!expiresOn) return [{ code: `${kind}_NOT_RECORDED` }];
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
