import { TenantSuspensionReason } from '../../../generated/prisma/enums.js';

/** Reasons a platform admin may choose; PAYMENT_OVERDUE belongs to billing. */
export const MANUAL_SUSPENSION_REASONS: ReadonlySet<TenantSuspensionReason> =
  new Set([
    TenantSuspensionReason.MANUAL_ADMIN_SUSPENSION,
    TenantSuspensionReason.SUBSCRIPTION_CANCELLED,
    TenantSuspensionReason.COMPLIANCE,
    TenantSuspensionReason.OTHER,
  ]);
