import { Inject, Injectable } from '@nestjs/common';
import {
  LicenceApplicationTypeStatus,
  RegulatoryVersionStatus,
} from '../../generated/prisma/enums.js';
import {
  REGULATORY_CATALOG_REPOSITORY,
  type RegulatoryCatalogRepository,
} from './interfaces/regulatory-catalog.repository.js';
import {
  REGULATORY_VERSION_REPOSITORY,
  type RegulatoryVersionRepository,
} from './interfaces/regulatory-version.repository.js';
import {
  type PublishedConfiguration,
  toPublishedConfiguration,
} from './published-configuration.js';

export interface AvailableApplicationType {
  type: {
    id: string;
    code: string;
    name: string;
    description: string | null;
  };
  version: { id: string; versionNumber: number; effectiveFrom: Date };
}

/**
 * Read-only view of the published regulatory configuration for the driving-
 * school side; the only regulatory export it gets. Returns school-safe views
 * (see PublishedConfiguration). An application type is available for new
 * applications when it is ACTIVE and its version in force is PUBLISHED.
 */
@Injectable()
export class RegulatoryConfigReader {
  constructor(
    @Inject(REGULATORY_CATALOG_REPOSITORY)
    private readonly catalog: RegulatoryCatalogRepository,
    @Inject(REGULATORY_VERSION_REPOSITORY)
    private readonly versions: RegulatoryVersionRepository,
  ) {}

  async availableTypes(at: Date): Promise<AvailableApplicationType[]> {
    const types = await this.catalog.listApplicationTypes({
      status: LicenceApplicationTypeStatus.ACTIVE,
    });
    const inForce = await this.versions.versionsInForce(
      types.map((t) => t.id),
      at,
    );
    return types.flatMap((type) => {
      const version = inForce.get(type.id);
      return version?.status === RegulatoryVersionStatus.PUBLISHED
        ? [
            {
              type: {
                id: type.id,
                code: type.code,
                name: type.name,
                description: type.description,
              },
              version: {
                id: version.id,
                versionNumber: version.versionNumber,
                effectiveFrom: version.effectiveFrom!,
              },
            },
          ]
        : [];
    });
  }

  /** The configuration new applications of this type use now, or null. */
  async applicableVersion(
    applicationTypeId: string,
    at: Date,
  ): Promise<PublishedConfiguration | null> {
    const type = await this.catalog.findApplicationType(applicationTypeId);
    if (type?.status !== LicenceApplicationTypeStatus.ACTIVE) return null;
    const inForce = await this.versions.versionInForce(applicationTypeId, at);
    if (inForce?.status !== RegulatoryVersionStatus.PUBLISHED) return null;
    const version = await this.versions.findDetails(inForce.id);
    return version ? toPublishedConfiguration(version) : null;
  }

  /**
   * Any non-draft version by id, e.g. the version an existing application is
   * pinned to (callers authorise access through the application).
   */
  async publishedVersion(id: string): Promise<PublishedConfiguration | null> {
    const version = await this.versions.findDetails(id);
    return version && version.status !== RegulatoryVersionStatus.DRAFT
      ? toPublishedConfiguration(version)
      : null;
  }
}
