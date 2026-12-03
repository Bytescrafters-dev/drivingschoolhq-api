import { Body, Controller, Post, UseGuards } from '@nestjs/common';
import { Throttle, ThrottlerGuard } from '@nestjs/throttler';
import {
  CurrentTenantUser,
  TenantAuth,
} from '../tenant/auth/common/decorators.js';
import type { AuthenticatedTenantUser } from '../tenant/auth/interfaces/authenticated-tenant-user.js';
import { CreateUploadDto } from './dto/upload.dto.js';
import { StorageService } from './storage.service.js';

/**
 * Upload intents. The client then POSTs the returned form fields plus the
 * file to `upload.url`, and attaches `fileId` through the owning resource
 * (e.g. PUT /tenant/customers/:id/profile-photo). The upload permission
 * depends on the purpose and is checked by the service.
 */
@Controller('tenant/files')
@TenantAuth()
export class StorageController {
  constructor(private readonly storage: StorageService) {}

  /** Per client: 30 upload intents per minute (plus a per-user cap). */
  @Post('uploads')
  @UseGuards(ThrottlerGuard)
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  createUpload(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Body() body: CreateUploadDto,
  ) {
    return this.storage.createUpload(actor, body);
  }
}
