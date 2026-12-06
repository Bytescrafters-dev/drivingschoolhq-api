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
  Query,
} from '@nestjs/common';
import { ReqMeta, type RequestMeta } from '../../common/http/request-meta.js';
import { LicenceApplicationTypeStatus } from '../../generated/prisma/enums.js';
import { VehicleClassCatalogService } from '../../reference-data/vehicle-classes/vehicle-class-catalog.service.js';
import {
  CurrentPlatformAdmin,
  PlatformAuth,
  RequirePlatformPermissions,
} from '../admin-auth/common/decorators.js';
import type { AuthenticatedPlatformAdmin } from '../admin-auth/interfaces/authenticated-platform-admin.js';
import { PlatformPermission } from '../permissions/platform-permission.js';
import {
  CreateCatalogEntryDto,
  CreateVersionDto,
  ListApplicationTypesQuery,
  ListDocumentTypesQuery,
  PublishVersionDto,
  SetDocumentRequirementsDto,
  SetEligibilityRulesDto,
  SetStageRequirementsDto,
  SetVehicleClassesDto,
  UpdateCatalogEntryDto,
  UpdateVersionDto,
} from './dto/regulatory.dto.js';
import { RegulatoryCatalogService } from './regulatory-catalog.service.js';
import { regulatoryMetadata } from './regulatory-metadata.js';
import { RegulatoryVersionsService } from './regulatory-versions.service.js';

const READ = PlatformPermission.REGULATORY_CONFIG_READ;
const MANAGE = PlatformPermission.REGULATORY_CONFIG_MANAGE;
const PUBLISH = PlatformPermission.REGULATORY_CONFIG_PUBLISH;

/**
 * Global regulatory configuration (platform admins only). Schools read the
 * published result through the tenant licence-application endpoints.
 */
@Controller('platform/regulatory')
@PlatformAuth()
export class RegulatoryController {
  constructor(
    private readonly catalog: RegulatoryCatalogService,
    private readonly versions: RegulatoryVersionsService,
    private readonly vehicleClasses: VehicleClassCatalogService,
  ) {}

  @Get('metadata')
  @RequirePlatformPermissions(READ)
  async metadata() {
    return regulatoryMetadata(await this.vehicleClasses.list());
  }

  // -- application types ----------------------------------------------------

  @Get('application-types')
  @RequirePlatformPermissions(READ)
  async listApplicationTypes(@Query() query: ListApplicationTypesQuery) {
    return { items: await this.catalog.listApplicationTypes(query) };
  }

  @Post('application-types')
  @RequirePlatformPermissions(MANAGE)
  createApplicationType(
    @CurrentPlatformAdmin() actor: AuthenticatedPlatformAdmin,
    @Body() body: CreateCatalogEntryDto,
    @ReqMeta() meta: RequestMeta,
  ) {
    return this.catalog.createApplicationType(actor, body, meta);
  }

  @Get('application-types/:id')
  @RequirePlatformPermissions(READ)
  async getApplicationType(@Param('id', ParseUUIDPipe) id: string) {
    const { type, versions } = await this.catalog.getApplicationType(id);
    return { ...type, versions };
  }

  @Patch('application-types/:id')
  @RequirePlatformPermissions(MANAGE)
  updateApplicationType(
    @CurrentPlatformAdmin() actor: AuthenticatedPlatformAdmin,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: UpdateCatalogEntryDto,
    @ReqMeta() meta: RequestMeta,
  ) {
    return this.catalog.updateApplicationType(actor, id, body, meta);
  }

  @Post('application-types/:id/activate')
  @HttpCode(HttpStatus.OK)
  @RequirePlatformPermissions(MANAGE)
  activateApplicationType(
    @CurrentPlatformAdmin() actor: AuthenticatedPlatformAdmin,
    @Param('id', ParseUUIDPipe) id: string,
    @ReqMeta() meta: RequestMeta,
  ) {
    return this.catalog.setApplicationTypeStatus(
      actor,
      id,
      LicenceApplicationTypeStatus.ACTIVE,
      meta,
    );
  }

  @Post('application-types/:id/deactivate')
  @HttpCode(HttpStatus.OK)
  @RequirePlatformPermissions(MANAGE)
  deactivateApplicationType(
    @CurrentPlatformAdmin() actor: AuthenticatedPlatformAdmin,
    @Param('id', ParseUUIDPipe) id: string,
    @ReqMeta() meta: RequestMeta,
  ) {
    return this.catalog.setApplicationTypeStatus(
      actor,
      id,
      LicenceApplicationTypeStatus.INACTIVE,
      meta,
    );
  }

  // -- versions -------------------------------------------------------------

  @Get('application-types/:id/versions')
  @RequirePlatformPermissions(READ)
  async listVersions(@Param('id', ParseUUIDPipe) id: string) {
    return { items: await this.versions.listForType(id) };
  }

  @Post('application-types/:id/versions')
  @RequirePlatformPermissions(MANAGE)
  createDraft(
    @CurrentPlatformAdmin() actor: AuthenticatedPlatformAdmin,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: CreateVersionDto,
    @ReqMeta() meta: RequestMeta,
  ) {
    return this.versions.createDraft(actor, id, body, meta);
  }

  @Get('versions/:id')
  @RequirePlatformPermissions(READ)
  getVersion(@Param('id', ParseUUIDPipe) id: string) {
    return this.versions.get(id);
  }

  @Patch('versions/:id')
  @RequirePlatformPermissions(MANAGE)
  updateVersion(
    @CurrentPlatformAdmin() actor: AuthenticatedPlatformAdmin,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: UpdateVersionDto,
    @ReqMeta() meta: RequestMeta,
  ) {
    return this.versions.updateHeader(actor, id, body, meta);
  }

  @Delete('versions/:id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @RequirePlatformPermissions(MANAGE)
  deleteDraft(
    @CurrentPlatformAdmin() actor: AuthenticatedPlatformAdmin,
    @Param('id', ParseUUIDPipe) id: string,
    @ReqMeta() meta: RequestMeta,
  ) {
    return this.versions.deleteDraft(actor, id, meta);
  }

  @Put('versions/:id/vehicle-classes')
  @RequirePlatformPermissions(MANAGE)
  setVehicleClasses(
    @CurrentPlatformAdmin() actor: AuthenticatedPlatformAdmin,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: SetVehicleClassesDto,
    @ReqMeta() meta: RequestMeta,
  ) {
    return this.versions.setVehicleClasses(
      actor,
      id,
      body.vehicleClassCodes,
      meta,
    );
  }

  @Put('versions/:id/document-requirements')
  @RequirePlatformPermissions(MANAGE)
  setDocumentRequirements(
    @CurrentPlatformAdmin() actor: AuthenticatedPlatformAdmin,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: SetDocumentRequirementsDto,
    @ReqMeta() meta: RequestMeta,
  ) {
    return this.versions.setDocumentRequirements(
      actor,
      id,
      body.requirements,
      meta,
    );
  }

  @Put('versions/:id/stage-requirements')
  @RequirePlatformPermissions(MANAGE)
  setStageRequirements(
    @CurrentPlatformAdmin() actor: AuthenticatedPlatformAdmin,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: SetStageRequirementsDto,
    @ReqMeta() meta: RequestMeta,
  ) {
    return this.versions.setStageRequirements(actor, id, body.stages, meta);
  }

  @Put('versions/:id/eligibility-rules')
  @RequirePlatformPermissions(MANAGE)
  setEligibilityRules(
    @CurrentPlatformAdmin() actor: AuthenticatedPlatformAdmin,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: SetEligibilityRulesDto,
    @ReqMeta() meta: RequestMeta,
  ) {
    return this.versions.setEligibilityRules(actor, id, body.rules, meta);
  }

  @Post('versions/:id/validate')
  @HttpCode(HttpStatus.OK)
  @RequirePlatformPermissions(READ)
  async validate(@Param('id', ParseUUIDPipe) id: string) {
    const issues = await this.versions.validate(id);
    return { publishable: issues.length === 0, issues };
  }

  @Post('versions/:id/publish')
  @HttpCode(HttpStatus.OK)
  @RequirePlatformPermissions(PUBLISH)
  publish(
    @CurrentPlatformAdmin() actor: AuthenticatedPlatformAdmin,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: PublishVersionDto,
    @ReqMeta() meta: RequestMeta,
  ) {
    return this.versions.publish(actor, id, body, meta);
  }

  @Post('versions/:id/retire')
  @HttpCode(HttpStatus.OK)
  @RequirePlatformPermissions(PUBLISH)
  retire(
    @CurrentPlatformAdmin() actor: AuthenticatedPlatformAdmin,
    @Param('id', ParseUUIDPipe) id: string,
    @ReqMeta() meta: RequestMeta,
  ) {
    return this.versions.retire(actor, id, meta);
  }

  // -- document types -------------------------------------------------------

  @Get('document-types')
  @RequirePlatformPermissions(READ)
  async listDocumentTypes(@Query() query: ListDocumentTypesQuery) {
    return {
      items: await this.catalog.listDocumentTypes({
        isActive:
          query.active === undefined ? undefined : query.active === 'true',
      }),
    };
  }

  @Post('document-types')
  @RequirePlatformPermissions(MANAGE)
  createDocumentType(
    @CurrentPlatformAdmin() actor: AuthenticatedPlatformAdmin,
    @Body() body: CreateCatalogEntryDto,
    @ReqMeta() meta: RequestMeta,
  ) {
    return this.catalog.createDocumentType(actor, body, meta);
  }

  @Get('document-types/:id')
  @RequirePlatformPermissions(READ)
  getDocumentType(@Param('id', ParseUUIDPipe) id: string) {
    return this.catalog.getDocumentType(id);
  }

  @Patch('document-types/:id')
  @RequirePlatformPermissions(MANAGE)
  updateDocumentType(
    @CurrentPlatformAdmin() actor: AuthenticatedPlatformAdmin,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: UpdateCatalogEntryDto,
    @ReqMeta() meta: RequestMeta,
  ) {
    return this.catalog.updateDocumentType(actor, id, body, meta);
  }

  @Post('document-types/:id/activate')
  @HttpCode(HttpStatus.OK)
  @RequirePlatformPermissions(MANAGE)
  activateDocumentType(
    @CurrentPlatformAdmin() actor: AuthenticatedPlatformAdmin,
    @Param('id', ParseUUIDPipe) id: string,
    @ReqMeta() meta: RequestMeta,
  ) {
    return this.catalog.setDocumentTypeActive(actor, id, true, meta);
  }

  @Post('document-types/:id/deactivate')
  @HttpCode(HttpStatus.OK)
  @RequirePlatformPermissions(MANAGE)
  deactivateDocumentType(
    @CurrentPlatformAdmin() actor: AuthenticatedPlatformAdmin,
    @Param('id', ParseUUIDPipe) id: string,
    @ReqMeta() meta: RequestMeta,
  ) {
    return this.catalog.setDocumentTypeActive(actor, id, false, meta);
  }
}
