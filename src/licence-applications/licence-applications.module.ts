import { Module } from '@nestjs/common';
import { CustomersModule } from '../customers/customers.module.js';
import { RegulatoryCoreModule } from '../platform/regulatory/regulatory-core.module.js';
import { StorageModule } from '../storage/storage.module.js';
import { TenantAuditModule } from '../tenant/audit/tenant-audit.module.js';
import { TenantAuthCoreModule } from '../tenant/auth/tenant-auth-core.module.js';
import { BranchesCoreModule } from '../tenant/branches/branches-core.module.js';
import { BranchProfileCoreModule } from '../tenant/branches/profile/branch-profile-core.module.js';
import { TenantContextModule } from '../tenant/context/tenant-context.module.js';
import { TenantSequencesModule } from '../tenant/sequences/tenant-sequences.module.js';
import { ApplicationClassAmendmentsController } from './amendments/application-class-amendments.controller.js';
import { ApplicationClassAmendmentsService } from './amendments/application-class-amendments.service.js';
import { ApplicationAccess } from './applications/application-access.service.js';
import { PrismaLicenceApplicationRepository } from './applications/infra/prisma-licence-application.repository.js';
import { LICENCE_APPLICATION_REPOSITORY } from './applications/interfaces/licence-application.repository.js';
import {
  CustomerLicenceApplicationsController,
  LicenceApplicationsController,
} from './applications/licence-applications.controller.js';
import { LicenceApplicationsService } from './applications/licence-applications.service.js';
import {
  LicenceApplicationOptionsController,
  LicenceApplicationTypesController,
} from './configuration/licence-application-options.controller.js';
import { LicenceApplicationOptionsService } from './configuration/licence-application-options.service.js';
import { ApplicationFinancesController } from './finances/application-finances.controller.js';
import { ApplicationFinancesService } from './finances/application-finances.service.js';
import { PrismaApplicationFinanceRepository } from './finances/infra/prisma-application-finance.repository.js';
import { APPLICATION_FINANCE_REPOSITORY } from './finances/interfaces/application-finance.repository.js';
import { ApplicationDocumentsController } from './documents/application-documents.controller.js';
import { ApplicationDocumentsService } from './documents/application-documents.service.js';
import { PrismaApplicationDocumentRepository } from './documents/infra/prisma-application-document.repository.js';
import { APPLICATION_DOCUMENT_REPOSITORY } from './documents/interfaces/application-document.repository.js';
import { ApplicationEligibilityController } from './eligibility/application-eligibility.controller.js';
import { ApplicationEligibilityService } from './eligibility/application-eligibility.service.js';
import { PrismaEligibilityAcknowledgementRepository } from './eligibility/infra/prisma-eligibility-acknowledgement.repository.js';
import { ELIGIBILITY_ACKNOWLEDGEMENT_REPOSITORY } from './eligibility/interfaces/eligibility-acknowledgement.repository.js';
import { PrismaMedicalAssessmentRepository } from './medical/infra/prisma-medical-assessment.repository.js';
import { MEDICAL_ASSESSMENT_REPOSITORY } from './medical/interfaces/medical-assessment.repository.js';
import { MedicalAssessmentsController } from './medical/medical-assessments.controller.js';
import { MedicalAssessmentsService } from './medical/medical-assessments.service.js';
import { MedicalProgressService } from './medical/medical-progress.service.js';
import { PrismaTheoryTrainingRepository } from './theory-training/infra/prisma-theory-training.repository.js';
import { THEORY_TRAINING_REPOSITORY } from './theory-training/interfaces/theory-training.repository.js';
import { ApplicationTheoryTrainingController } from './theory-training/application-theory-training.controller.js';
import { TheoryApplicationsService } from './theory-training/theory-applications.service.js';
import { TheoryBookingsService } from './theory-training/theory-bookings.service.js';
import { TheoryClassroomController } from './theory-training/theory-classroom.controller.js';
import { TheoryClassroomService } from './theory-training/theory-classroom.service.js';
import { TheoryProgressService } from './theory-training/theory-progress.service.js';
import { TheorySessionAccess } from './theory-training/theory-session-access.service.js';
import { TheorySessionsController } from './theory-training/theory-sessions.controller.js';
import { TheorySessionsService } from './theory-training/theory-sessions.service.js';
import { PrismaWrittenTestRepository } from './written-tests/infra/prisma-written-test.repository.js';
import { WRITTEN_TEST_REPOSITORY } from './written-tests/interfaces/written-test.repository.js';
import { WrittenTestProgressService } from './written-tests/written-test-progress.service.js';
import { WrittenTestQueueService } from './written-tests/written-test-queue.service.js';
import { WrittenTestReadinessService } from './written-tests/written-test-readiness.service.js';
import {
  ApplicationWrittenTestsController,
  WrittenTestsController,
} from './written-tests/written-tests.controller.js';
import { WrittenTestsService } from './written-tests/written-tests.service.js';
import { PrismaLearnerPermitRepository } from './learner-permits/infra/prisma-learner-permit.repository.js';
import { LEARNER_PERMIT_REPOSITORY } from './learner-permits/interfaces/learner-permit.repository.js';
import { LearnerPermitProgressService } from './learner-permits/learner-permit-progress.service.js';
import { LearnerPermitReadinessService } from './learner-permits/learner-permit-readiness.service.js';
import {
  ApplicationLearnerPermitsController,
  LearnerPermitsController,
} from './learner-permits/learner-permits.controller.js';
import { LearnerPermitsService } from './learner-permits/learner-permits.service.js';
import { StudentIdController } from './student-id/student-id.controller.js';
import { StudentIdService } from './student-id/student-id.service.js';
import { ApplicationStagesController } from './stages/application-stages.controller.js';
import { ApplicationStagesService } from './stages/application-stages.service.js';
import { PrismaApplicationStageRepository } from './stages/infra/prisma-application-stage.repository.js';
import { APPLICATION_STAGE_REPOSITORY } from './stages/interfaces/application-stage.repository.js';

/**
 * Licence applications (driving-school domain): the core case, its finances
 * (package price, payments, closure) and class amendments. Depends on
 * customers (never the reverse) and reads the global regulatory
 * configuration through RegulatoryConfigReader only. Also the Student
 * Training ID (print data and scan lookup)
 * medical assessments (Chunk 10), written test training (Chunk 11) and the
 * official written test (Chunk 12). Customer finances here
 * are unrelated to platform billing (TenantInvoice/TenantPayment).
 */
@Module({
  imports: [
    TenantAuthCoreModule,
    BranchesCoreModule,
    BranchProfileCoreModule,
    RegulatoryCoreModule,
    CustomersModule,
    TenantSequencesModule,
    TenantAuditModule,
    TenantContextModule,
    StorageModule,
  ],
  // The options controller first: GET …/options must not match GET …/:id.
  controllers: [
    LicenceApplicationTypesController,
    LicenceApplicationOptionsController,
    LicenceApplicationsController,
    CustomerLicenceApplicationsController,
    ApplicationFinancesController,
    ApplicationClassAmendmentsController,
    ApplicationStagesController,
    ApplicationEligibilityController,
    ApplicationDocumentsController,
    StudentIdController,
    MedicalAssessmentsController,
    TheorySessionsController,
    TheoryClassroomController,
    ApplicationTheoryTrainingController,
    ApplicationWrittenTestsController,
    WrittenTestsController,
    ApplicationLearnerPermitsController,
    LearnerPermitsController,
  ],
  providers: [
    LicenceApplicationOptionsService,
    ApplicationAccess,
    LicenceApplicationsService,
    ApplicationFinancesService,
    ApplicationClassAmendmentsService,
    ApplicationStagesService,
    ApplicationEligibilityService,
    ApplicationDocumentsService,
    StudentIdService,
    MedicalProgressService,
    MedicalAssessmentsService,
    TheorySessionAccess,
    TheorySessionsService,
    TheoryProgressService,
    TheoryBookingsService,
    TheoryClassroomService,
    TheoryApplicationsService,
    WrittenTestProgressService,
    WrittenTestReadinessService,
    WrittenTestsService,
    WrittenTestQueueService,
    LearnerPermitProgressService,
    LearnerPermitReadinessService,
    LearnerPermitsService,
    {
      provide: LEARNER_PERMIT_REPOSITORY,
      useClass: PrismaLearnerPermitRepository,
    },
    {
      provide: WRITTEN_TEST_REPOSITORY,
      useClass: PrismaWrittenTestRepository,
    },
    {
      provide: THEORY_TRAINING_REPOSITORY,
      useClass: PrismaTheoryTrainingRepository,
    },
    {
      provide: MEDICAL_ASSESSMENT_REPOSITORY,
      useClass: PrismaMedicalAssessmentRepository,
    },
    {
      provide: APPLICATION_DOCUMENT_REPOSITORY,
      useClass: PrismaApplicationDocumentRepository,
    },
    {
      provide: APPLICATION_STAGE_REPOSITORY,
      useClass: PrismaApplicationStageRepository,
    },
    {
      provide: ELIGIBILITY_ACKNOWLEDGEMENT_REPOSITORY,
      useClass: PrismaEligibilityAcknowledgementRepository,
    },
    {
      provide: LICENCE_APPLICATION_REPOSITORY,
      useClass: PrismaLicenceApplicationRepository,
    },
    {
      provide: APPLICATION_FINANCE_REPOSITORY,
      useClass: PrismaApplicationFinanceRepository,
    },
  ],
})
export class LicenceApplicationsModule {}
