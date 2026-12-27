import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
} from '@nestjs/common';
import {
  ReqMeta,
  type RequestMeta,
} from '../../../common/http/request-meta.js';
import {
  CurrentTenantUser,
  RequireTenantPermissions,
  TenantAuth,
} from '../../auth/common/decorators.js';
import type { AuthenticatedTenantUser } from '../../auth/interfaces/authenticated-tenant-user.js';
import { TenantPermission as P } from '../../permissions/tenant-permission.js';
import {
  CorrectTrainingCertificateDto,
  ListTrainingCertificatesQuery,
  RecordTrainingCertificateDto,
  VoidTrainingCertificateDto,
} from './dto/training-certificate.dto.js';
import {
  toTrainingCertificateResponse,
  toTrainingCertificateSummaryResponse,
} from './interfaces/training-certificate.response.js';
import {
  type CertificateResult,
  VehicleTrainingCertificatesService,
} from './vehicle-training-certificates.service.js';

function toResultResponse(result: CertificateResult) {
  return {
    certificate: toTrainingCertificateResponse(result.certificate),
    trainingVehicleCertificate: toTrainingCertificateSummaryResponse(
      result.summary,
    ),
  };
}

/** DMT training vehicle certificates of a school vehicle (informational). */
@Controller('tenant/vehicles/:vehicleId/training-certificates')
@TenantAuth()
export class VehicleTrainingCertificatesController {
  constructor(
    private readonly certificates: VehicleTrainingCertificatesService,
  ) {}

  /** Today's summary and the history (newest issue first, voided included). */
  @Get()
  @RequireTenantPermissions(P.VEHICLES_VIEW)
  async list(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Param('vehicleId', ParseUUIDPipe) vehicleId: string,
    @Query() query: ListTrainingCertificatesQuery,
  ) {
    const { summary, items, total } = await this.certificates.list(
      actor,
      vehicleId,
      query,
    );
    return {
      trainingVehicleCertificate: summary
        ? toTrainingCertificateSummaryResponse(summary)
        : null,
      items: items.map(toTrainingCertificateResponse),
      total,
      page: query.page,
      pageSize: query.pageSize,
    };
  }

  /** Records a certificate or a renewal (a new record; history kept). */
  @Post()
  @RequireTenantPermissions(P.VEHICLES_OPERATE)
  async record(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Param('vehicleId', ParseUUIDPipe) vehicleId: string,
    @Body() body: RecordTrainingCertificateDto,
    @ReqMeta() meta: RequestMeta,
  ) {
    const result = await this.certificates.record(actor, vehicleId, body, meta);
    return { ...toResultResponse(result), replayed: result.replayed };
  }

  @Post(':certificateId/correct')
  @HttpCode(HttpStatus.OK)
  @RequireTenantPermissions(P.VEHICLES_OPERATE)
  async correct(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Param('vehicleId', ParseUUIDPipe) vehicleId: string,
    @Param('certificateId', ParseUUIDPipe) certificateId: string,
    @Body() body: CorrectTrainingCertificateDto,
    @ReqMeta() meta: RequestMeta,
  ) {
    return toResultResponse(
      await this.certificates.correct(
        actor,
        vehicleId,
        certificateId,
        body,
        meta,
      ),
    );
  }

  /** Entered in error (VEHICLES_MANAGE): kept, excluded from the status. */
  @Post(':certificateId/void')
  @HttpCode(HttpStatus.OK)
  @RequireTenantPermissions(P.VEHICLES_MANAGE)
  async void(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Param('vehicleId', ParseUUIDPipe) vehicleId: string,
    @Param('certificateId', ParseUUIDPipe) certificateId: string,
    @Body() body: VoidTrainingCertificateDto,
    @ReqMeta() meta: RequestMeta,
  ) {
    return toResultResponse(
      await this.certificates.void(
        actor,
        vehicleId,
        certificateId,
        body.reason,
        meta,
      ),
    );
  }
}
