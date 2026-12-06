import { Injectable } from '@nestjs/common';
import type { Prisma } from '../../../generated/prisma/client.js';
import type { LicenceApplicationTypeStatus } from '../../../generated/prisma/enums.js';
import { AppError } from '../../../common/errors/app-error.js';
import { violatedUniqueIndex } from '../../../prisma/prisma-errors.js';
import { TransactionManager } from '../../../prisma/transaction-manager.js';
import type {
  CatalogEntryChange,
  CatalogEntryInput,
  RegulatoryCatalogRepository,
} from '../interfaces/regulatory-catalog.repository.js';
import type {
  ApplicationType,
  DocumentType,
} from '../interfaces/regulatory-config.js';

const TYPE_SELECT = {
  id: true,
  code: true,
  name: true,
  description: true,
  status: true,
  sortOrder: true,
  createdAt: true,
  updatedAt: true,
} as const satisfies Prisma.LicenceApplicationTypeSelect;

const DOCUMENT_TYPE_SELECT = {
  id: true,
  code: true,
  name: true,
  description: true,
  isActive: true,
  sortOrder: true,
  createdAt: true,
  updatedAt: true,
} as const satisfies Prisma.DocumentTypeSelect;

const ORDER = [{ sortOrder: 'asc' as const }, { code: 'asc' as const }];

@Injectable()
export class PrismaRegulatoryCatalogRepository implements RegulatoryCatalogRepository {
  constructor(private readonly tx: TransactionManager) {}

  listApplicationTypes(filter: {
    status?: LicenceApplicationTypeStatus;
  }): Promise<ApplicationType[]> {
    return this.tx.client.licenceApplicationType.findMany({
      where: filter.status ? { status: filter.status } : {},
      select: TYPE_SELECT,
      orderBy: ORDER,
    });
  }

  findApplicationType(id: string): Promise<ApplicationType | null> {
    return this.tx.client.licenceApplicationType.findUnique({
      where: { id },
      select: TYPE_SELECT,
    });
  }

  async lockApplicationType(id: string): Promise<ApplicationType | null> {
    await this.tx.client.$queryRaw`
      SELECT id FROM licence_application_types WHERE id = ${id}::uuid FOR UPDATE`;
    return this.findApplicationType(id);
  }

  async createApplicationType(
    input: CatalogEntryInput,
  ): Promise<ApplicationType> {
    try {
      return await this.tx.client.licenceApplicationType.create({
        data: input,
        select: TYPE_SELECT,
      });
    } catch (error) {
      if (
        violatedUniqueIndex(error, ['licence_application_types_code_key']) ===
        'licence_application_types_code_key'
      ) {
        throw new AppError(
          'CONFLICT',
          'APPLICATION_TYPE_CODE_TAKEN',
          `An application type with code ${input.code} already exists`,
        );
      }
      throw error;
    }
  }

  async updateApplicationType(
    id: string,
    change: CatalogEntryChange & { status?: LicenceApplicationTypeStatus },
  ): Promise<void> {
    await this.tx.client.licenceApplicationType.update({
      where: { id },
      data: change,
      select: { id: true },
    });
  }

  listDocumentTypes(filter: { isActive?: boolean }): Promise<DocumentType[]> {
    return this.tx.client.documentType.findMany({
      where: filter.isActive === undefined ? {} : { isActive: filter.isActive },
      select: DOCUMENT_TYPE_SELECT,
      orderBy: ORDER,
    });
  }

  findDocumentType(id: string): Promise<DocumentType | null> {
    return this.tx.client.documentType.findUnique({
      where: { id },
      select: DOCUMENT_TYPE_SELECT,
    });
  }

  async lockDocumentType(id: string): Promise<DocumentType | null> {
    await this.tx.client.$queryRaw`
      SELECT id FROM document_types WHERE id = ${id}::uuid FOR UPDATE`;
    return this.findDocumentType(id);
  }

  findDocumentTypesByCodes(codes: string[]): Promise<DocumentType[]> {
    return this.tx.client.documentType.findMany({
      where: { code: { in: codes } },
      select: DOCUMENT_TYPE_SELECT,
    });
  }

  async createDocumentType(input: CatalogEntryInput): Promise<DocumentType> {
    try {
      return await this.tx.client.documentType.create({
        data: input,
        select: DOCUMENT_TYPE_SELECT,
      });
    } catch (error) {
      if (
        violatedUniqueIndex(error, ['document_types_code_key']) ===
        'document_types_code_key'
      ) {
        throw new AppError(
          'CONFLICT',
          'DOCUMENT_TYPE_CODE_TAKEN',
          `A document type with code ${input.code} already exists`,
        );
      }
      throw error;
    }
  }

  async updateDocumentType(
    id: string,
    change: CatalogEntryChange & { isActive?: boolean },
  ): Promise<void> {
    await this.tx.client.documentType.update({
      where: { id },
      data: change,
      select: { id: true },
    });
  }
}
