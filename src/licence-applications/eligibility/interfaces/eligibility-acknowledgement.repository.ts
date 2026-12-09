import type {
  EligibilityEvaluationPoint,
  EligibilityOutcome,
} from '../../../generated/prisma/enums.js';
import type { PersonRef } from '../../applications/interfaces/licence-application.repository.js';

export const ELIGIBILITY_ACKNOWLEDGEMENT_REPOSITORY = Symbol(
  'ELIGIBILITY_ACKNOWLEDGEMENT_REPOSITORY',
);

export interface NewAcknowledgement {
  tenantId: string;
  applicationId: string;
  eligibilityRuleId: string;
  scopeKey: string;
  applicationVehicleClassId: string | null;
  evaluationPoint: EligibilityEvaluationPoint;
  outcome: EligibilityOutcome;
  evaluatedForDate: Date | null;
  evidence: Record<string, unknown>;
  fingerprint: string;
  notes: string | null;
  acknowledgedByTenantUserId: string;
}

/** Lean row (transaction-safe). */
export interface AcknowledgementRow {
  id: string;
  eligibilityRuleId: string;
  scopeKey: string;
  outcome: EligibilityOutcome;
  fingerprint: string;
  acknowledgedAt: Date;
}

export interface AcknowledgementView extends AcknowledgementRow {
  evaluationPoint: EligibilityEvaluationPoint;
  evaluatedForDate: Date | null;
  evidence: unknown;
  notes: string | null;
  acknowledgedBy: PersonRef;
  rule: { id: string; code: string; title: string };
}

/**
 * Guideline acknowledgements (append-only). Whether one is current is
 * derived by comparing fingerprints, never stored.
 */
export interface EligibilityAcknowledgementRepository {
  /** Every acknowledgement of the application, newest first (lean). */
  list(tenantId: string, applicationId: string): Promise<AcknowledgementRow[]>;
  createMany(rows: NewAcknowledgement[]): Promise<void>;
  /** With actors and rules: call outside transactions. */
  history(
    tenantId: string,
    applicationId: string,
  ): Promise<AcknowledgementView[]>;
}
