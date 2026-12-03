import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../../src/generated/prisma/client.js';
import { assertTestDatabase } from './test-env.js';

export function createTestPrisma(): PrismaClient {
  const url = process.env.DATABASE_URL!;
  assertTestDatabase(url);
  return new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
}

/** TRUNCATE bypasses the audit log's row-level append-only trigger by design. */
export async function resetDatabase(prisma: PrismaClient): Promise<void> {
  assertTestDatabase(process.env.DATABASE_URL!);
  await prisma.$executeRawUnsafe(
    `TRUNCATE
       tenant_audit_logs, tenant_user_sessions, tenant_user_branches,
       customer_driving_conditions, customers, tenant_sequences, stored_files,
       vehicle_rental_outs, branch_vehicle_accesses,
       vehicle_maintenance_records, vehicle_odometer_readings, vehicles,
       instructor_vehicle_classes, instructor_licences, instructor_profiles,
       branch_vehicle_classes, branch_school_licences,
       tenant_users, branches, tenant_access, tenant_subscriptions, tenants,
       plan_features, plan_limits, plan_prices, price_plans,
       platform_audit_logs, platform_admin_sessions, platform_admin_users
     CASCADE`,
  );
}
