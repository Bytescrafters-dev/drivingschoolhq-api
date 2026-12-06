import { Inject, Injectable } from '@nestjs/common';
import { CLOCK, type Clock } from '../../common/clock/clock.js';
import { AppError } from '../../common/errors/app-error.js';
import type { RequestMeta } from '../../common/http/request-meta.js';
import {
  LicenceApplicationTypeStatus,
  RegulatoryVersionStatus,
} from '../../generated/prisma/enums.js';
import { TransactionManager } from '../../prisma/transaction-manager.js';
import type { AuthenticatedPlatformAdmin } from '../admin-auth/interfaces/authenticated-platform-admin.js';
import {
  PlatformAuditAction,
  PlatformAuditTarget,
} from '../audit/common/platform-audit-action.js';
import type { AuditMetadata } from '../audit/interfaces/platform-audit.repository.js';
import { PlatformAuditService } from '../audit/platform-audit.service.js';
import {
  type CatalogEntryChange,
  type CatalogEntryInput,
  REGULATORY_CATALOG_REPOSITORY,
  type RegulatoryCatalogRepository,
} from './interfaces/regulatory-catalog.repository.js';
import type {
  ApplicationType,
  DocumentType,
  VersionSummary,
} from './interfaces/regulatory-config.js';
import {
  REGULATORY_VERSION_REPOSITORY,
  type RegulatoryVersionRepository,
} from './interfaces/regulatory-version.repository.js';

/** An application type with where its versions stand (admin view). */
export interface ApplicationTypeOverview extends ApplicationType {
  /**
   * The version in force now (null = none yet). A RETIRED version here means
   * the type is withdrawn: new applications can't use it.
   */
  versionInForce: VersionSummary | null;
  draftVersionId: string | null;
}

export interface CatalogEntryCreate {
  code: string;
  name: string;
  description?: string | null;
  sortOrder?: number;
}

/**
 * Global application-type and document-type catalogues. Codes are stable
 * identifiers: immutable and never reused; entries are deactivated, never
 * deleted. Every change is audited in the same transaction.
 */
@Injectable()
export class RegulatoryCatalogService {
  constructor(
    @Inject(REGULATORY_CATALOG_REPOSITORY)
    private readonly catalog: RegulatoryCatalogRepository,
    @Inject(REGULATORY_VERSION_REPOSITORY)
    private readonly versions: RegulatoryVersionRepository,
    private readonly audit: PlatformAuditService,
    private readonly tx: TransactionManager,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  // -- application types ----------------------------------------------------

  async listApplicationTypes(filter: {
    status?: LicenceApplicationTypeStatus;
  }): Promise<ApplicationTypeOverview[]> {
    const types = await this.catalog.listApplicationTypes(filter);
    const inForce = await this.versions.versionsInForce(
      types.map((t) => t.id),
      this.clock.now(),
    );
    const drafts = await this.versions.draftIds(types.map((t) => t.id));
    return types.map((type) => ({
      ...type,
      versionInForce: inForce.get(type.id) ?? null,
      draftVersionId: drafts.get(type.id) ?? null,
    }));
  }

  async getApplicationType(id: string): Promise<{
    type: ApplicationTypeOverview;
    versions: VersionSummary[];
  }> {
    const type = await this.catalog.findApplicationType(id);
    if (!type) throw applicationTypeNotFound();
    const versions = await this.versions.listForType(id);
    const inForce = await this.versions.versionsInForce([id], this.clock.now());
    return {
      type: {
        ...type,
        versionInForce: inForce.get(id) ?? null,
        draftVersionId:
          versions.find((v) => v.status === RegulatoryVersionStatus.DRAFT)
            ?.id ?? null,
      },
      versions,
    };
  }

  async createApplicationType(
    actor: AuthenticatedPlatformAdmin,
    input: CatalogEntryCreate,
    meta: RequestMeta,
  ): Promise<ApplicationType> {
    const entry = toEntry(input);
    return this.tx.run(async () => {
      const type = await this.catalog.createApplicationType(entry);
      await this.record(actor, meta, {
        action: PlatformAuditAction.APPLICATION_TYPE_CREATED,
        target: { type: PlatformAuditTarget.APPLICATION_TYPE, id: type.id },
        metadata: { code: type.code, name: type.name },
      });
      return type;
    });
  }

  async updateApplicationType(
    actor: AuthenticatedPlatformAdmin,
    id: string,
    input: CatalogEntryChange,
    meta: RequestMeta,
  ): Promise<ApplicationType> {
    await this.tx.run(async () => {
      const current = await this.catalog.lockApplicationType(id);
      if (!current) throw applicationTypeNotFound();
      const changes = diff(current, toChange(input));
      if (Object.keys(changes).length === 0) return;
      await this.catalog.updateApplicationType(id, toChange(input));
      await this.record(actor, meta, {
        action: PlatformAuditAction.APPLICATION_TYPE_UPDATED,
        target: { type: PlatformAuditTarget.APPLICATION_TYPE, id },
        metadata: { code: current.code, changes },
      });
    });
    return (await this.catalog.findApplicationType(id))!;
  }

  /** ACTIVE types with a published version are offered to schools. */
  async setApplicationTypeStatus(
    actor: AuthenticatedPlatformAdmin,
    id: string,
    status: LicenceApplicationTypeStatus,
    meta: RequestMeta,
  ): Promise<ApplicationType> {
    await this.tx.run(async () => {
      const current = await this.catalog.lockApplicationType(id);
      if (!current) throw applicationTypeNotFound();
      if (current.status === status) return;
      await this.catalog.updateApplicationType(id, { status });
      await this.record(actor, meta, {
        action:
          status === LicenceApplicationTypeStatus.ACTIVE
            ? PlatformAuditAction.APPLICATION_TYPE_ACTIVATED
            : PlatformAuditAction.APPLICATION_TYPE_DEACTIVATED,
        target: { type: PlatformAuditTarget.APPLICATION_TYPE, id },
        metadata: { code: current.code },
      });
    });
    return (await this.catalog.findApplicationType(id))!;
  }

  // -- document types -------------------------------------------------------

  listDocumentTypes(filter: { isActive?: boolean }): Promise<DocumentType[]> {
    return this.catalog.listDocumentTypes(filter);
  }

  async getDocumentType(id: string): Promise<DocumentType> {
    const found = await this.catalog.findDocumentType(id);
    if (!found) throw documentTypeNotFound();
    return found;
  }

  async createDocumentType(
    actor: AuthenticatedPlatformAdmin,
    input: CatalogEntryCreate,
    meta: RequestMeta,
  ): Promise<DocumentType> {
    const entry = toEntry(input);
    return this.tx.run(async () => {
      const created = await this.catalog.createDocumentType(entry);
      await this.record(actor, meta, {
        action: PlatformAuditAction.DOCUMENT_TYPE_CREATED,
        target: { type: PlatformAuditTarget.DOCUMENT_TYPE, id: created.id },
        metadata: { code: created.code, name: created.name },
      });
      return created;
    });
  }

  async updateDocumentType(
    actor: AuthenticatedPlatformAdmin,
    id: string,
    input: CatalogEntryChange,
    meta: RequestMeta,
  ): Promise<DocumentType> {
    await this.tx.run(async () => {
      const current = await this.catalog.lockDocumentType(id);
      if (!current) throw documentTypeNotFound();
      const changes = diff(current, toChange(input));
      if (Object.keys(changes).length === 0) return;
      await this.catalog.updateDocumentType(id, toChange(input));
      await this.record(actor, meta, {
        action: PlatformAuditAction.DOCUMENT_TYPE_UPDATED,
        target: { type: PlatformAuditTarget.DOCUMENT_TYPE, id },
        metadata: { code: current.code, changes },
      });
    });
    return this.getDocumentType(id);
  }

  /**
   * Inactive document types can't be added to drafts, and a draft still
   * using one can't be published. Published versions are unaffected.
   */
  async setDocumentTypeActive(
    actor: AuthenticatedPlatformAdmin,
    id: string,
    isActive: boolean,
    meta: RequestMeta,
  ): Promise<DocumentType> {
    await this.tx.run(async () => {
      const current = await this.catalog.lockDocumentType(id);
      if (!current) throw documentTypeNotFound();
      if (current.isActive === isActive) return;
      await this.catalog.updateDocumentType(id, { isActive });
      await this.record(actor, meta, {
        action: isActive
          ? PlatformAuditAction.DOCUMENT_TYPE_ACTIVATED
          : PlatformAuditAction.DOCUMENT_TYPE_DEACTIVATED,
        target: { type: PlatformAuditTarget.DOCUMENT_TYPE, id },
        metadata: { code: current.code },
      });
    });
    return this.getDocumentType(id);
  }

  private record(
    actor: AuthenticatedPlatformAdmin,
    meta: RequestMeta,
    entry: {
      action: PlatformAuditAction;
      target: { type: PlatformAuditTarget; id: string };
      metadata: AuditMetadata;
    },
  ): Promise<void> {
    return this.audit.record({ actorAdminId: actor.id, meta, ...entry });
  }
}

function toEntry(input: CatalogEntryCreate): CatalogEntryInput {
  return {
    code: input.code.trim().toUpperCase(),
    name: input.name.trim(),
    description: normalizeText(input.description),
    sortOrder: input.sortOrder ?? 0,
  };
}

function toChange(input: CatalogEntryChange): CatalogEntryChange {
  return {
    ...(input.name !== undefined ? { name: input.name.trim() } : {}),
    ...(input.description !== undefined
      ? { description: normalizeText(input.description) }
      : {}),
    ...(input.sortOrder !== undefined ? { sortOrder: input.sortOrder } : {}),
  };
}

function diff(
  current: { name: string; description: string | null; sortOrder: number },
  next: CatalogEntryChange,
): AuditMetadata {
  const changes: AuditMetadata = {};
  for (const key of Object.keys(next) as (keyof CatalogEntryChange)[]) {
    if (current[key] !== next[key]) {
      changes[key] = { from: current[key], to: next[key] };
    }
  }
  return changes;
}

export function normalizeText(value: string | null | undefined): string | null {
  const trimmed = value?.trim();
  return trimmed ? trimmed : null;
}

export function applicationTypeNotFound(): AppError {
  return new AppError(
    'NOT_FOUND',
    'APPLICATION_TYPE_NOT_FOUND',
    'Application type not found',
  );
}

function documentTypeNotFound(): AppError {
  return new AppError(
    'NOT_FOUND',
    'DOCUMENT_TYPE_NOT_FOUND',
    'Document type not found',
  );
}
