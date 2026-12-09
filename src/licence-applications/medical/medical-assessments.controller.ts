import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
} from '@nestjs/common';
import { ReqMeta, type RequestMeta } from '../../common/http/request-meta.js';
import {
  CurrentTenantUser,
  RequireTenantPermissions,
  TenantAuth,
} from '../../tenant/auth/common/decorators.js';
import type { AuthenticatedTenantUser } from '../../tenant/auth/interfaces/authenticated-tenant-user.js';
import { TenantPermission } from '../../tenant/permissions/tenant-permission.js';
import {
  CancelMedicalAssessmentDto,
  CorrectMedicalResultDto,
  RecordCompletedMedicalAssessmentDto,
  RecordMedicalResultDto,
  ScheduleMedicalAssessmentDto,
  toAppointmentInput,
  toAppointmentPatch,
  toResultInput,
  UpdateMedicalAppointmentDto,
} from './dto/medical-assessment.dto.js';
import {
  toAssessmentResponse,
  toMedicalOverviewResponse,
} from './medical-assessment.response.js';
import { MedicalAssessmentsService } from './medical-assessments.service.js';

const VIEW = TenantPermission.MEDICAL_ASSESSMENTS_VIEW;
const MANAGE = TenantPermission.MEDICAL_ASSESSMENTS_MANAGE;

/**
 * An application's medical assessments (the application's own branch).
 * Every write returns the updated overview.
 */
@Controller('tenant/licence-applications/:id/medical-assessments')
@TenantAuth()
export class MedicalAssessmentsController {
  constructor(private readonly medical: MedicalAssessmentsService) {}

  @Get()
  @RequireTenantPermissions(VIEW)
  async overview(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return toMedicalOverviewResponse(await this.medical.overview(actor, id));
  }

  /** An appointment (coordination record only). */
  @Post()
  @RequireTenantPermissions(MANAGE)
  async schedule(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: ScheduleMedicalAssessmentDto,
    @ReqMeta() meta: RequestMeta,
  ) {
    return toMedicalOverviewResponse(
      await this.medical.schedule(
        actor,
        id,
        body.requestId,
        toAppointmentInput(body),
        meta,
      ),
    );
  }

  /** An assessment that already happened (no appointment needed). */
  @Post('completed')
  @RequireTenantPermissions(MANAGE)
  async recordCompleted(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: RecordCompletedMedicalAssessmentDto,
    @ReqMeta() meta: RequestMeta,
  ) {
    return toMedicalOverviewResponse(
      await this.medical.recordCompleted(
        actor,
        id,
        body.requestId,
        toResultInput(body),
        meta,
      ),
    );
  }

  @Get(':assessmentId')
  @RequireTenantPermissions(VIEW)
  async assessment(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('assessmentId', ParseUUIDPipe) assessmentId: string,
  ) {
    return toAssessmentResponse(
      await this.medical.assessment(actor, id, assessmentId),
    );
  }

  /** Appointment details / reschedule (before a result exists). */
  @Patch(':assessmentId')
  @RequireTenantPermissions(MANAGE)
  async update(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('assessmentId', ParseUUIDPipe) assessmentId: string,
    @Body() body: UpdateMedicalAppointmentDto,
    @ReqMeta() meta: RequestMeta,
  ) {
    return toMedicalOverviewResponse(
      await this.medical.updateAppointment(
        actor,
        id,
        assessmentId,
        toAppointmentPatch(body),
        meta,
      ),
    );
  }

  @Post(':assessmentId/mark-attended')
  @HttpCode(HttpStatus.OK)
  @RequireTenantPermissions(MANAGE)
  async markAttended(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('assessmentId', ParseUUIDPipe) assessmentId: string,
    @ReqMeta() meta: RequestMeta,
  ) {
    return toMedicalOverviewResponse(
      await this.medical.markAttended(actor, id, assessmentId, meta),
    );
  }

  @Post(':assessmentId/record-result')
  @HttpCode(HttpStatus.OK)
  @RequireTenantPermissions(MANAGE)
  async recordResult(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('assessmentId', ParseUUIDPipe) assessmentId: string,
    @Body() body: RecordMedicalResultDto,
    @ReqMeta() meta: RequestMeta,
  ) {
    return toMedicalOverviewResponse(
      await this.medical.recordResult(
        actor,
        id,
        assessmentId,
        toResultInput(body),
        meta,
      ),
    );
  }

  @Post(':assessmentId/cancel')
  @HttpCode(HttpStatus.OK)
  @RequireTenantPermissions(MANAGE)
  async cancel(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('assessmentId', ParseUUIDPipe) assessmentId: string,
    @Body() body: CancelMedicalAssessmentDto,
    @ReqMeta() meta: RequestMeta,
  ) {
    return toMedicalOverviewResponse(
      await this.medical.cancel(actor, id, assessmentId, body.reason, meta),
    );
  }

  /** A new record superseding a recorded result (the original is kept). */
  @Post(':assessmentId/correct')
  @RequireTenantPermissions(MANAGE)
  async correct(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('assessmentId', ParseUUIDPipe) assessmentId: string,
    @Body() body: CorrectMedicalResultDto,
    @ReqMeta() meta: RequestMeta,
  ) {
    return toMedicalOverviewResponse(
      await this.medical.correct(
        actor,
        id,
        assessmentId,
        body.requestId,
        body.reason,
        toResultInput(body),
        meta,
      ),
    );
  }
}
