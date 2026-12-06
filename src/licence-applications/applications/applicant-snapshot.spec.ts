import { parseIsoDate } from '../../common/time/calendar-date.js';
import type { LockedCustomer } from '../../customers/interfaces/customer.repository.js';
import {
  captureApplicantSnapshot,
  changedSnapshotFields,
} from './applicant-snapshot.js';
import type { LicenceApplicationDetails } from './interfaces/licence-application.repository.js';
import { warningsOf } from './licence-applications.service.js';

const CUSTOMER: LockedCustomer = {
  id: 'c1',
  tenantId: 't1',
  registeredBranchId: 'b1',
  status: 'ACTIVE',
  deactivationReason: null,
  profilePhotoFileId: 'photo-1',
  lastName: 'Perera',
  otherNames: 'Nimal',
  nameWithInitials: 'N. Perera',
  dateOfBirth: parseIsoDate('1991-08-21'),
  gender: 'MALE',
  heightCm: 170,
  bloodGroup: 'O_POS',
  phone: '+94771234567',
  email: null,
  addressLine1: '12 Temple Road',
  addressLine2: null,
  city: 'Kandy',
  district: 'KANDY',
  postalCode: null,
  nationality: 'LK',
  preferredLanguage: 'SINHALA',
  nicNumber: '912345678V',
  nicKey: '199123405678',
  passportNumber: null,
  passportCountry: null,
  drivingConditions: [
    { type: 'MONOCULAR_VISION', note: 'left eye' },
    { type: 'HEARING_IMPAIRMENT', note: null },
  ],
};

describe('applicant snapshot', () => {
  it('captures what the application needs, without blood group, language or condition notes', () => {
    const snapshot = captureApplicantSnapshot(CUSTOMER);
    expect(snapshot).toMatchObject({
      lastName: 'Perera',
      nicKey: '199123405678',
      heightCm: 170,
      photoFileId: 'photo-1',
      drivingConditionTypes: ['HEARING_IMPAIRMENT', 'MONOCULAR_VISION'],
      requiresSpecialAssessment: true,
    });
    expect(snapshot).not.toHaveProperty('bloodGroup');
    expect(snapshot).not.toHaveProperty('preferredLanguage');
    expect(JSON.stringify(snapshot)).not.toContain('left eye');
  });

  it('names the changed fields only', () => {
    const before = captureApplicantSnapshot(CUSTOMER);
    const after = captureApplicantSnapshot({
      ...CUSTOMER,
      phone: '+94770000000',
      profilePhotoFileId: 'photo-2',
      drivingConditions: [],
      dateOfBirth: parseIsoDate('1991-08-21'),
    });
    expect(changedSnapshotFields(before, after)).toEqual([
      'phone',
      'photoFileId',
      'drivingConditionTypes',
      'requiresSpecialAssessment',
    ]);
    expect(
      changedSnapshotFields(before, captureApplicantSnapshot(CUSTOMER)),
    ).toEqual([]);
  });
});

describe('warningsOf', () => {
  const cls = (code: string) => ({ id: code, code, name: code });
  it('warns when a requested class is already held, without blocking', () => {
    const application = {
      vehicleClasses: [
        { id: '1', status: 'ACTIVE', vehicleClass: cls('B') },
        { id: '2', status: 'ACTIVE', vehicleClass: cls('A') },
      ],
      existingLicence: {
        licenceNumber: null,
        currentCardIssuedAt: null,
        expiresAt: null,
        classes: [{ vehicleClass: cls('B'), firstObtainedAt: null }],
      },
    } as unknown as LicenceApplicationDetails;
    expect(warningsOf(application)).toEqual([
      expect.objectContaining({
        code: 'REQUESTED_CLASS_ALREADY_HELD',
        vehicleClassCodes: ['B'],
      }),
    ]);
    expect(warningsOf({ ...application, existingLicence: null })).toEqual([]);
  });
});
