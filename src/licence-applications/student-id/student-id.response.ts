import type { ScanResult, StudentIdCard } from './student-id.service.js';

export const STUDENT_ID_TITLE = 'Student Training ID';
export const STUDENT_ID_DISCLAIMER =
  'For driving-school use only. Not a DMT driving licence or learner permit.';

/** Print data. No NIC, passport, DOB, address, phone, conditions or money. */
export function toStudentIdCardResponse(card: StudentIdCard) {
  return {
    title: STUDENT_ID_TITLE,
    disclaimer: STUDENT_ID_DISCLAIMER,
    school: card.school,
    issuingBranch: card.issuingBranch,
    applicant: card.applicant,
    photo: card.photo,
    applicationNumber: card.applicationNumber,
    applicationType: card.applicationType,
    vehicleClasses: card.vehicleClasses,
    registeredAt: card.registeredAt.toISOString(),
    activatedAt: card.activatedAt?.toISOString() ?? null,
    qr: { payload: card.qrPayload },
  };
}

/** Minimal identification, whatever the role. */
export function toScanResponse({ application, photo }: ScanResult) {
  return {
    application: {
      id: application.id,
      applicationNumber: application.applicationNumber,
      status: application.status,
      applicationType: application.applicationType,
    },
    applicant: { nameWithInitials: application.applicant.nameWithInitials },
    photo,
    vehicleClasses: application.vehicleClasses,
    branch: { name: application.branch.name },
  };
}
