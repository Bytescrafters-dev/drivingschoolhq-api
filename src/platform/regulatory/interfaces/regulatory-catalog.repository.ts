import type { LicenceApplicationTypeStatus } from '../../../generated/prisma/enums.js';
import type { ApplicationType, DocumentType } from './regulatory-config.js';

export const REGULATORY_CATALOG_REPOSITORY = Symbol(
  'REGULATORY_CATALOG_REPOSITORY',
);

export interface CatalogEntryInput {
  code: string;
  name: string;
  description: string | null;
  sortOrder: number;
}

export type CatalogEntryChange = Partial<
  Pick<CatalogEntryInput, 'name' | 'description' | 'sortOrder'>
>;

/** Global application-type and document-type catalogues. */
export interface RegulatoryCatalogRepository {
  listApplicationTypes(filter: {
    status?: LicenceApplicationTypeStatus;
  }): Promise<ApplicationType[]>;
  findApplicationType(id: string): Promise<ApplicationType | null>;
  /** SELECT … FOR UPDATE; serialises version numbering and publication. */
  lockApplicationType(id: string): Promise<ApplicationType | null>;
  /** Throws APPLICATION_TYPE_CODE_TAKEN on a duplicate code. */
  createApplicationType(input: CatalogEntryInput): Promise<ApplicationType>;
  updateApplicationType(
    id: string,
    change: CatalogEntryChange & { status?: LicenceApplicationTypeStatus },
  ): Promise<void>;

  listDocumentTypes(filter: { isActive?: boolean }): Promise<DocumentType[]>;
  findDocumentType(id: string): Promise<DocumentType | null>;
  lockDocumentType(id: string): Promise<DocumentType | null>;
  /** By code (uppercase), active or not. */
  findDocumentTypesByCodes(codes: string[]): Promise<DocumentType[]>;
  /** Throws DOCUMENT_TYPE_CODE_TAKEN on a duplicate code. */
  createDocumentType(input: CatalogEntryInput): Promise<DocumentType>;
  updateDocumentType(
    id: string,
    change: CatalogEntryChange & { isActive?: boolean },
  ): Promise<void>;
}
