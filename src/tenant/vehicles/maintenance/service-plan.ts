import { toIsoDate } from '../../../common/time/calendar-date.js';
import type { MaintenanceType } from '../../../generated/prisma/enums.js';

/** "Service due soon" thresholds. */
export const SERVICE_DUE_SOON_DAYS = 14;
export const SERVICE_DUE_SOON_KM = 500;

const DAY_MS = 24 * 60 * 60 * 1000;

/** The record that set the vehicle's current service plan. */
export interface ServicePlanRecord {
  performedAt: Date;
  maintenanceType: MaintenanceType;
  nextServiceDate: Date | null;
  nextServiceOdometerKm: number | null;
}

/** Where the vehicle stands against its service plan. */
export interface ServiceStatus {
  lastServiceAt: Date;
  lastServiceType: MaintenanceType;
  nextServiceDate: Date | null;
  nextServiceOdometerKm: number | null;
  /** Negative when overdue; null without a due date. */
  daysUntilService: number | null;
  /** Negative when overdue; null without a due km or a current odometer. */
  kmUntilService: number | null;
}

/**
 * Informational only: servicing is the school's responsibility, so these
 * never block anything.
 */
export type ServiceWarning =
  | {
      code: 'SERVICE_OVERDUE';
      dueOn: string | null;
      dueAtKm: number | null;
      daysOverdue: number | null;
      kmOverdue: number | null;
    }
  | {
      code: 'SERVICE_DUE_SOON';
      dueOn: string | null;
      dueAtKm: number | null;
      daysLeft: number | null;
      kmLeft: number | null;
    };

/** The plan is the latest record setting a next service date and/or km. */
export function hasServicePlan(record: {
  nextServiceDate: Date | null;
  nextServiceOdometerKm: number | null;
}): boolean {
  return (
    record.nextServiceDate !== null || record.nextServiceOdometerKm !== null
  );
}

/** `today` is a calendar date (UTC midnight); the due day itself is not overdue. */
export function serviceStatus(
  plan: ServicePlanRecord | null,
  currentOdometerKm: number | null,
  today: Date,
): ServiceStatus | null {
  if (!plan || !hasServicePlan(plan)) return null;
  return {
    lastServiceAt: plan.performedAt,
    lastServiceType: plan.maintenanceType,
    nextServiceDate: plan.nextServiceDate,
    nextServiceOdometerKm: plan.nextServiceOdometerKm,
    daysUntilService: plan.nextServiceDate
      ? Math.round((plan.nextServiceDate.getTime() - today.getTime()) / DAY_MS)
      : null,
    kmUntilService:
      plan.nextServiceOdometerKm !== null && currentOdometerKm !== null
        ? plan.nextServiceOdometerKm - currentOdometerKm
        : null,
  };
}

/**
 * Overdue when the due date has passed or the due km has been reached;
 * due soon within SERVICE_DUE_SOON_DAYS days or SERVICE_DUE_SOON_KM km.
 */
export function serviceWarnings(
  status: ServiceStatus | null,
): ServiceWarning[] {
  if (!status) return [];
  const days = status.daysUntilService;
  const km = status.kmUntilService;
  const dueOn = status.nextServiceDate
    ? toIsoDate(status.nextServiceDate)
    : null;
  const dueAtKm = status.nextServiceOdometerKm;
  const daysOverdue = days !== null && days < 0 ? -days : null;
  const kmOverdue = km !== null && km <= 0 ? Math.abs(km) : null;
  if (daysOverdue !== null || kmOverdue !== null) {
    return [
      { code: 'SERVICE_OVERDUE', dueOn, dueAtKm, daysOverdue, kmOverdue },
    ];
  }
  const daysLeft = days !== null && days <= SERVICE_DUE_SOON_DAYS ? days : null;
  const kmLeft = km !== null && km <= SERVICE_DUE_SOON_KM ? km : null;
  if (daysLeft !== null || kmLeft !== null) {
    return [{ code: 'SERVICE_DUE_SOON', dueOn, dueAtKm, daysLeft, kmLeft }];
  }
  return [];
}

/**
 * What to do with the odometer reading of a new maintenance record:
 * - RECORD: it is the latest reading → odometer history + current snapshot;
 * - KEEP_ON_RECORD: backdated before the latest reading → kept on the
 *   maintenance record only;
 * - DECREASE: latest, but below the current odometer → rejected;
 * - NONE: no reading given.
 */
export type MaintenanceOdometerDecision =
  'RECORD' | 'KEEP_ON_RECORD' | 'DECREASE' | 'NONE';

export function maintenanceOdometerDecision(args: {
  odometerKm: number | null;
  performedAt: Date;
  currentOdometerKm: number | null;
  latestReadingAt: Date | null;
}): MaintenanceOdometerDecision {
  if (args.odometerKm === null) return 'NONE';
  if (
    args.latestReadingAt &&
    args.performedAt.getTime() < args.latestReadingAt.getTime()
  ) {
    return 'KEEP_ON_RECORD';
  }
  if (
    args.currentOdometerKm !== null &&
    args.odometerKm < args.currentOdometerKm
  ) {
    return 'DECREASE';
  }
  return 'RECORD';
}
