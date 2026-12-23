import { Injectable } from '@nestjs/common';
import type { TransmissionType } from '../../generated/prisma/enums.js';
import type { LockedApplication } from '../applications/interfaces/licence-application.repository.js';
import {
  type ClassPermitReadiness,
  LearnerPermitReadinessService,
} from '../learner-permits/learner-permit-readiness.service.js';
import { drivingConditions } from './domain/driving-conditions.js';

export interface DrivingReadiness {
  permit: ClassPermitReadiness;
  /** Everything recorded (or missing) that stops them driving that day. */
  conditions: string[];
}

/** The application facts it needs (a locked row or a detail read). */
export type ReadinessApplication = Pick<
  LockedApplication,
  | 'id'
  | 'tenantId'
  | 'status'
  | 'applicationTypeVersionId'
  | 'dmtApplicationDate'
>;

/**
 * Whether an applicant may drive a given vehicle on a date: the shared
 * learner-permit readiness contract plus the vehicle-related medical
 * restrictions. A booking may go ahead with open conditions (acknowledged);
 * a driving turn never does.
 */
@Injectable()
export class PracticalReadinessService {
  constructor(private readonly permits: LearnerPermitReadinessService) {}

  /** null: the class is no longer on the application. */
  async evaluate(
    application: ReadinessApplication,
    applicationVehicleClassId: string,
    date: Date,
    vehicle: { transmission: TransmissionType | null } | null,
  ): Promise<DrivingReadiness | null> {
    const permit = await this.permits.forClass(
      application.tenantId,
      {
        id: application.id,
        status: application.status,
        versionId: application.applicationTypeVersionId,
        dmtApplicationDate: application.dmtApplicationDate,
      },
      applicationVehicleClassId,
      date,
    );
    return (
      permit && {
        permit,
        conditions: drivingConditions({
          conditions: permit.practicalTraining.conditions,
          restrictions: permit.medical.restrictions,
          vehicle,
        }),
      }
    );
  }
}
