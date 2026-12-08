export const TENANT_SEQUENCE_REPOSITORY = Symbol('TENANT_SEQUENCE_REPOSITORY');

/** Keys of per-tenant counters. */
export const TenantSequenceKey = {
  CUSTOMER: 'CUSTOMER',
  /** Licence application numbers (LA-000001), continuous. */
  LICENCE_APPLICATION: 'LICENCE_APPLICATION',
  /** Payment receipt numbers (RCPT-000001), continuous. */
  APPLICATION_RECEIPT: 'APPLICATION_RECEIPT',
} as const;

export type TenantSequenceKey =
  (typeof TenantSequenceKey)[keyof typeof TenantSequenceKey];

export interface TenantSequenceRepository {
  /**
   * Allocates the next value (1, 2, 3…) of a tenant's counter. Must run inside
   * the creating transaction: the counter row stays locked until it commits,
   * so concurrent creates serialise, and a rollback gives the value back.
   */
  next(tenantId: string, key: TenantSequenceKey): Promise<number>;
}
