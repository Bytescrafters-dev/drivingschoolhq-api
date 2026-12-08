import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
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
  toFinancialHistoryResponse,
  toFinancialResultResponse,
  toFinancialViewResponse,
} from './application-finance.response.js';
import { ApplicationFinancesService } from './application-finances.service.js';
import {
  PackagePriceDto,
  RecordPaymentDto,
  RecordRefundDto,
  ReverseLedgerEntryDto,
  RevisePackagePriceDto,
} from './dto/application-finance.dto.js';

const P = TenantPermission;

/**
 * An application's package price, payments and money history. Routes use
 * the application's own branch (never X-Branch-Id). Every change returns the
 * updated financial summary.
 */
@Controller('tenant/licence-applications/:id')
@TenantAuth()
export class ApplicationFinancesController {
  constructor(private readonly finances: ApplicationFinancesService) {}

  @Get('financial-summary')
  @RequireTenantPermissions(P.APPLICATION_FINANCE_VIEW)
  async summary(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return toFinancialViewResponse(await this.finances.summary(actor, id));
  }

  @Get('financial-history')
  @RequireTenantPermissions(P.APPLICATION_FINANCE_VIEW)
  async history(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    const { view, history } = await this.finances.history(actor, id);
    return toFinancialHistoryResponse(view, history);
  }

  /** The first agreed price of a draft saved before pricing existed. */
  @Post('package-price')
  @RequireTenantPermissions(P.APPLICATION_PRICE_REVISE)
  async initializePrice(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: PackagePriceDto,
    @ReqMeta() meta: RequestMeta,
  ) {
    return toFinancialResultResponse(
      await this.finances.initializePrice(actor, id, body, meta),
    );
  }

  @Post('package-price-revisions')
  @RequireTenantPermissions(P.APPLICATION_PRICE_REVISE)
  async revisePrice(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: RevisePackagePriceDto,
    @ReqMeta() meta: RequestMeta,
  ) {
    return toFinancialResultResponse(
      await this.finances.revisePrice(actor, id, body, meta),
    );
  }

  @Post('payments')
  @RequireTenantPermissions(P.APPLICATION_PAYMENTS_RECORD)
  async recordPayment(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: RecordPaymentDto,
    @ReqMeta() meta: RequestMeta,
  ) {
    return toFinancialResultResponse(
      await this.finances.recordPayment(actor, id, body, meta),
    );
  }

  @Post('refunds')
  @RequireTenantPermissions(P.APPLICATION_PAYMENTS_CORRECT)
  async recordRefund(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: RecordRefundDto,
    @ReqMeta() meta: RequestMeta,
  ) {
    return toFinancialResultResponse(
      await this.finances.recordRefund(actor, id, body, meta),
    );
  }

  @Post('ledger-entries/:entryId/reverse')
  @HttpCode(HttpStatus.CREATED)
  @RequireTenantPermissions(P.APPLICATION_PAYMENTS_CORRECT)
  async reverse(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('entryId', ParseUUIDPipe) entryId: string,
    @Body() body: ReverseLedgerEntryDto,
    @ReqMeta() meta: RequestMeta,
  ) {
    return toFinancialResultResponse(
      await this.finances.reverseEntry(actor, id, entryId, body, meta),
    );
  }
}
