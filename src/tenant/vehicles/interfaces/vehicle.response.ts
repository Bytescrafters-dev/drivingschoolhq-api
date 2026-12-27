import { toIsoDate } from '../../../common/time/calendar-date.js';
import type {
  BranchStatus,
  MaintenanceType,
  OdometerSource,
  TransmissionType,
  VehicleOwnershipType,
  VehicleStatus,
} from '../../../generated/prisma/enums.js';
import {
  toVehicleBookingResponse,
  type VehicleBookingResponse,
} from '../availability/interfaces/vehicle-booking.response.js';
import {
  toTrainingCertificateSummaryResponse,
  type TrainingCertificateSummaryResponse,
} from '../training-certificates/interfaces/training-certificate.response.js';
import type { VehicleReadiness } from '../vehicle-readiness.js';
import type { VehicleView } from '../vehicles.service.js';
import type { OdometerReading } from './vehicle.repository.js';

export interface VehicleResponse {
  id: string;
  registrationNumber: string;
  ownershipType: VehicleOwnershipType;
  homeBranch: { id: string; name: string; status: BranchStatus } | null;
  vehicleClass: { code: string; name: string };
  make: string;
  model: string;
  year: number | null;
  transmission: TransmissionType | null;
  hasDualControls: boolean;
  status: VehicleStatus;
  retiredAt: Date | null;
  currentOdometerKm: number | null;
  revenueLicence: { number: string | null; expiresOn: string | null };
  insurance: {
    provider: string | null;
    policyNumber: string | null;
    expiresOn: string | null;
  };
  readiness: VehicleReadiness;
  /** Against the latest service plan; null when no record sets one. */
  service: VehicleServiceResponse | null;
  /**
   * DMT training vehicle certificate as recorded (informational; never
   * blocks anything). Null for outside vehicles.
   */
  trainingVehicleCertificate: TrainingCertificateSummaryResponse | null;
  /** Record / renew / correct certificates (home staff, not retired). */
  canRecordTrainingCertificate: boolean;
  /** Void a certificate entered in error (home managers, not retired). */
  canVoidTrainingCertificate: boolean;
  /** The loan/rental that has the vehicle away from home now (null: at home). */
  usage: VehicleBookingResponse | null;
  /** The earliest scheduled loan/rental. */
  nextBooking: VehicleBookingResponse | null;
  /**
   * HOME: actor works in the home branch; BORROWER: only in a borrowing
   * branch; RENTER: an outside vehicle seen by a renting branch.
   */
  viewerAccess: 'HOME' | 'BORROWER' | 'RENTER';
  canOperate: boolean;
  canManage: boolean;
  createdAt: Date;
  updatedAt: Date;
}

export interface VehicleServiceResponse {
  lastServiceAt: Date;
  lastServiceType: MaintenanceType;
  nextServiceDate: string | null;
  nextServiceOdometerKm: number | null;
  daysUntilService: number | null;
  kmUntilService: number | null;
}

export interface OdometerReadingResponse {
  id: string;
  readingKm: number;
  recordedAt: Date;
  sourceType: OdometerSource;
  sourceId: string | null;
  recordedByTenantUserId: string | null;
  recordedBy: { id: string; fullName: string } | null;
  notes: string | null;
  createdAt: Date;
}

const isoOrNull = (d: Date | null) => (d ? toIsoDate(d) : null);

export function toVehicleResponse(view: VehicleView): VehicleResponse {
  const v = view.vehicle;
  return {
    id: v.id,
    registrationNumber: v.registrationNumber,
    ownershipType: v.ownershipType,
    homeBranch: v.homeBranch,
    vehicleClass: {
      code: view.vehicleClass.code,
      name: view.vehicleClass.name,
    },
    make: v.make,
    model: v.model,
    year: v.year,
    transmission: v.transmission,
    hasDualControls: v.hasDualControls,
    status: v.status,
    retiredAt: v.retiredAt,
    currentOdometerKm: v.currentOdometerKm,
    revenueLicence: {
      number: v.revenueLicenceNumber,
      expiresOn: isoOrNull(v.revenueLicenceExpiresOn),
    },
    insurance: {
      provider: v.insuranceProvider,
      policyNumber: v.insurancePolicyNumber,
      expiresOn: isoOrNull(v.insuranceExpiresOn),
    },
    readiness: view.readiness,
    service: view.service
      ? {
          lastServiceAt: view.service.lastServiceAt,
          lastServiceType: view.service.lastServiceType,
          nextServiceDate: isoOrNull(view.service.nextServiceDate),
          nextServiceOdometerKm: view.service.nextServiceOdometerKm,
          daysUntilService: view.service.daysUntilService,
          kmUntilService: view.service.kmUntilService,
        }
      : null,
    trainingVehicleCertificate: view.trainingCertificate
      ? toTrainingCertificateSummaryResponse(view.trainingCertificate)
      : null,
    usage: view.usage ? toVehicleBookingResponse(view.usage) : null,
    nextBooking: view.nextBooking
      ? toVehicleBookingResponse(view.nextBooking)
      : null,
    viewerAccess: view.viewerAccess,
    canOperate: view.canOperate,
    canManage: view.canManage,
    canRecordTrainingCertificate: view.canRecordTrainingCertificate,
    canVoidTrainingCertificate: view.canVoidTrainingCertificate,
    createdAt: v.createdAt,
    updatedAt: v.updatedAt,
  };
}

export function toOdometerReadingResponse(
  reading: OdometerReading,
): OdometerReadingResponse {
  return {
    id: reading.id,
    readingKm: reading.readingKm,
    recordedAt: reading.recordedAt,
    sourceType: reading.sourceType,
    sourceId: reading.sourceId,
    recordedByTenantUserId: reading.recordedByTenantUserId,
    recordedBy: reading.recordedBy,
    notes: reading.notes,
    createdAt: reading.createdAt,
  };
}
