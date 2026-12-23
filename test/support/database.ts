import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../../src/generated/prisma/client.js';
import { assertTestDatabase } from './test-env.js';

const MIGRATIONS_DIR = 'prisma/migrations';

/**
 * Regulatory reference data, replayed after TRUNCATE: every block between
 * "-- BEGIN REGULATORY SEED" and "-- END REGULATORY SEED", from every
 * migration in order, so tests start from exactly what production has. A
 * later migration changing that data must mark its statements the same way.
 * Statements inside a block end with ";" at the end of a line.
 */
const REGULATORY_SEED: string[] = readdirSync(MIGRATIONS_DIR)
  .filter((name) => existsSync(`${MIGRATIONS_DIR}/${name}/migration.sql`))
  .sort()
  .flatMap((name) => {
    const sql = readFileSync(`${MIGRATIONS_DIR}/${name}/migration.sql`, 'utf8');
    const blocks: string[] = [];
    let from = 0;
    for (;;) {
      const start = sql.indexOf('-- BEGIN REGULATORY SEED', from);
      if (start < 0) break;
      const end = sql.indexOf('-- END REGULATORY SEED', start);
      if (end < 0) throw new Error(`Unterminated regulatory seed in ${name}`);
      blocks.push(sql.slice(start, end));
      from = end;
    }
    return blocks;
  })
  .flatMap((block) =>
    block
      .split(/;[ \t]*\n/)
      .map((statement) =>
        statement
          .split('\n')
          .filter((line) => !line.trim().startsWith('--'))
          .join('\n')
          .trim(),
      )
      .filter((statement) => statement.length > 0),
  );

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
       written_test_readiness_acknowledgements, written_test_attempt_events,
       written_test_attempts,
       practical_training_participant_events, practical_training_reopenings,
       practical_training_activities, practical_training_participants,
       practical_instructor_assignments, practical_training_sessions,
       learner_permit_events, learner_permit_entitlements, learner_permits,
       theory_training_participant_events, theory_training_reopenings,
       theory_training_participants, theory_training_sessions,
       medical_assessment_events, medical_assessment_restrictions,
       medical_assessment_class_results, medical_assessments,
       application_document_events, application_documents,
       application_eligibility_acknowledgements,
       application_stage_determinations, application_stages,
       application_financial_closures, application_class_amendment_lines,
       application_class_amendments, application_ledger_entries,
       application_package_price_revisions,
       existing_licence_classes, existing_licence_snapshots,
       application_vehicle_classes, applicant_snapshots, licence_applications,
       customer_driving_conditions, customers, tenant_sequences, stored_files,
       vehicle_rental_outs, branch_vehicle_accesses,
       vehicle_maintenance_records, vehicle_odometer_readings, vehicles,
       instructor_vehicle_classes, instructor_licences, instructor_profiles,
       branch_vehicle_classes, branch_school_licences,
       tenant_users, branches, tenant_access, tenant_subscriptions, tenants,
       plan_features, plan_limits, plan_prices, price_plans,
       platform_audit_logs, platform_admin_sessions, platform_admin_users,
       application_type_eligibility_rule_vehicle_classes,
       application_type_eligibility_rules, application_type_stage_requirements,
       application_type_document_requirements, application_type_vehicle_classes,
       licence_application_type_versions, licence_application_types,
       document_types
     CASCADE`,
  );
  // Versions reference platform admins, so the CASCADE above empties the
  // regulatory configuration; restore the migrations' seed.
  for (const statement of REGULATORY_SEED) {
    await prisma.$executeRawUnsafe(statement);
  }
}
