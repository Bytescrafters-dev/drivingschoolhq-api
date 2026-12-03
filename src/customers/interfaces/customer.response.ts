import { toIsoDate } from '../../common/time/calendar-date.js';
import { requiresSpecialDrivingAssessment } from '../customer-identity.js';
import type { CustomerWarning } from '../customer-identity.js';
import type { IdentityLookup } from '../customers.service.js';
import type { Customer, CustomerSummary } from './customer.repository.js';

export type CustomerSummaryResponse = Omit<CustomerSummary, 'tenantId'> & {
  requiresSpecialDrivingAssessment: boolean;
};

export type CustomerResponse = Omit<
  Customer,
  'tenantId' | 'nicKey' | 'dateOfBirth'
> & {
  /** "YYYY-MM-DD". */
  dateOfBirth: string;
  /** Derived: true when the customer has any driving condition. */
  requiresSpecialDrivingAssessment: boolean;
};

export function toCustomerSummaryResponse({
  tenantId: _tenantId,
  ...summary
}: CustomerSummary): CustomerSummaryResponse {
  return {
    ...summary,
    requiresSpecialDrivingAssessment: summary.conditionTypes.length > 0,
  };
}

export function toCustomerResponse({
  tenantId: _tenantId,
  nicKey: _nicKey,
  dateOfBirth,
  ...customer
}: Customer): CustomerResponse {
  return {
    ...customer,
    dateOfBirth: toIsoDate(dateOfBirth),
    requiresSpecialDrivingAssessment: requiresSpecialDrivingAssessment(
      customer.drivingConditions,
    ),
  };
}

export function toCustomerResultResponse(result: {
  customer: Customer;
  warnings: CustomerWarning[];
}) {
  return {
    customer: toCustomerResponse(result.customer),
    warnings: result.warnings,
  };
}

export function toIdentityLookupResponse(lookup: IdentityLookup) {
  return { ...lookup, matches: lookup.matches.map(toCustomerSummaryResponse) };
}
