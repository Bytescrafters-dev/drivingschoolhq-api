import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  UseGuards,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { ReqMeta, type RequestMeta } from '../../common/http/request-meta.js';
import {
  CurrentTenantUser,
  RequireTenantPermissions,
  TenantAuth,
} from '../../tenant/auth/common/decorators.js';
import { TenantUserThrottlerGuard } from '../../tenant/auth/guards/tenant-user-throttler.guard.js';
import type { AuthenticatedTenantUser } from '../../tenant/auth/interfaces/authenticated-tenant-user.js';
import {
  BranchScoped,
  CurrentBranch,
} from '../../tenant/branches/common/decorators.js';
import type { WorkingBranch } from '../../tenant/branches/interfaces/working-branch.js';
import { TenantPermission } from '../../tenant/permissions/tenant-permission.js';
import { ScanStudentIdDto } from './dto/scan.dto.js';
import {
  toScanResponse,
  toStudentIdCardResponse,
} from './student-id.response.js';
import { StudentIdService } from './student-id.service.js';

/**
 * Student Training ID: print data (the application's own branch) and the
 * scan / manual lookup (the working branch, X-Branch-Id).
 */
@Controller('tenant/licence-applications')
@TenantAuth()
export class StudentIdController {
  constructor(private readonly studentIds: StudentIdService) {}

  @Get(':id/student-id')
  @RequireTenantPermissions(TenantPermission.STUDENT_ID_PRINT)
  async card(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Param('id', ParseUUIDPipe) id: string,
    @ReqMeta() meta: RequestMeta,
  ) {
    return toStudentIdCardResponse(await this.studentIds.card(actor, id, meta));
  }

  @Post('scan')
  @HttpCode(HttpStatus.OK)
  @BranchScoped()
  @RequireTenantPermissions(TenantPermission.APPLICATIONS_SCAN)
  // Per signed-in user (not per IP: offices and mobile carriers share IPs).
  @UseGuards(TenantUserThrottlerGuard)
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  async scan(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @CurrentBranch() branch: WorkingBranch,
    @Body() body: ScanStudentIdDto,
  ) {
    return toScanResponse(await this.studentIds.scan(actor, branch, body));
  }
}
