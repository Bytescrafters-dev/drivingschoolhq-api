import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
} from '@nestjs/common';
import { ReqMeta, type RequestMeta } from '../../common/http/request-meta.js';
import {
  CurrentTenantUser,
  RequireTenantPermissions,
  TenantAuth,
} from '../../tenant/auth/common/decorators.js';
import type { AuthenticatedTenantUser } from '../../tenant/auth/interfaces/authenticated-tenant-user.js';
import { TenantPermission } from '../../tenant/permissions/tenant-permission.js';
import { tenantRoleHasPermissions } from '../../tenant/permissions/tenant-role-permissions.js';
import { toDocumentsResponse } from './application-document.response.js';
import {
  ApplicationDocumentsService,
  type CollectionInput,
} from './application-documents.service.js';
import {
  AddExtraDocumentDto,
  AttachDocumentFileDto,
  RemoveExtraDocumentDto,
  SetDocumentCollectionDto,
} from './dto/application-document.dto.js';

const VIEW = TenantPermission.APPLICATIONS_VIEW;
const MANAGE = TenantPermission.APPLICATIONS_MANAGE;

/**
 * An application's document checklist. Routes use the application's own
 * branch. Viewing scans needs APPLICATIONS_MANAGE (identity documents are
 * sensitive); the checklist itself is visible to every role.
 */
@Controller('tenant/licence-applications/:id/documents')
@TenantAuth()
export class ApplicationDocumentsController {
  constructor(private readonly documents: ApplicationDocumentsService) {}

  @Get()
  @RequireTenantPermissions(VIEW)
  async list(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return toDocumentsResponse(
      await this.documents.list(actor, id),
      canViewFiles(actor),
    );
  }

  /** An extra, optional, application-specific item. */
  @Post()
  @RequireTenantPermissions(MANAGE)
  async addExtra(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: AddExtraDocumentDto,
    @ReqMeta() meta: RequestMeta,
  ) {
    return toDocumentsResponse(
      await this.documents.addExtra(actor, id, body, meta),

      canViewFiles(actor),
    );
  }

  /** Archives an extra item (reason required). */
  @Post(':documentId/archive')
  @HttpCode(HttpStatus.OK)
  @RequireTenantPermissions(MANAGE)
  async removeExtra(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('documentId', ParseUUIDPipe) documentId: string,
    @Body() body: RemoveExtraDocumentDto,
    @ReqMeta() meta: RequestMeta,
  ) {
    return toDocumentsResponse(
      await this.documents.removeExtra(
        actor,
        id,
        documentId,
        body.reason,
        meta,
      ),

      canViewFiles(actor),
    );
  }

  @Patch(':documentId/collection')
  @RequireTenantPermissions(MANAGE)
  async setCollection(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('documentId', ParseUUIDPipe) documentId: string,
    @Body() body: SetDocumentCollectionDto,
    @ReqMeta() meta: RequestMeta,
  ) {
    const input: CollectionInput = body.collected
      ? { collected: true, notes: body.notes }
      : { collected: false, reason: body.reason ?? '' };
    return toDocumentsResponse(
      await this.documents.setCollection(actor, id, documentId, input, meta),

      canViewFiles(actor),
    );
  }

  @Put(':documentId/file')
  @RequireTenantPermissions(MANAGE)
  async attachFile(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('documentId', ParseUUIDPipe) documentId: string,
    @Body() body: AttachDocumentFileDto,
    @ReqMeta() meta: RequestMeta,
  ) {
    return toDocumentsResponse(
      await this.documents.attachFile(actor, id, documentId, body.fileId, meta),

      canViewFiles(actor),
    );
  }

  @Delete(':documentId/file')
  @RequireTenantPermissions(MANAGE)
  async removeFile(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('documentId', ParseUUIDPipe) documentId: string,
    @ReqMeta() meta: RequestMeta,
  ) {
    return toDocumentsResponse(
      await this.documents.removeFile(actor, id, documentId, meta),
      canViewFiles(actor),
    );
  }

  /** A short-lived signed URL; refetch after it expires, never store it. */
  @Get(':documentId/file')
  @RequireTenantPermissions(MANAGE)
  fileUrl(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('documentId', ParseUUIDPipe) documentId: string,
    @ReqMeta() meta: RequestMeta,
  ) {
    return this.documents.fileUrl(actor, id, documentId, meta);
  }
}

/** File details (names can carry identity numbers) only for scan viewers. */
function canViewFiles(actor: AuthenticatedTenantUser): boolean {
  return tenantRoleHasPermissions(actor.role, [MANAGE]);
}
