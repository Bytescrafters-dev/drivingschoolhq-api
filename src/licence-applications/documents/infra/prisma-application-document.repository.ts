import { Injectable } from '@nestjs/common';
import { TransactionManager } from '../../../prisma/transaction-manager.js';
import type {
  ApplicationDocumentRepository,
  DocumentRow,
  DocumentView,
  NewDocument,
  NewDocumentEvent,
} from '../interfaces/application-document.repository.js';

const PERSON = { select: { id: true, fullName: true } } as const;

@Injectable()
export class PrismaApplicationDocumentRepository implements ApplicationDocumentRepository {
  constructor(private readonly tx: TransactionManager) {}

  async createMissing(
    tenantId: string,
    applicationId: string,
    documents: NewDocument[],
  ): Promise<void> {
    if (documents.length === 0) return;
    // ON CONFLICT DO NOTHING on the per-requirement partial unique index.
    await this.tx.client.applicationDocument.createMany({
      data: documents.map((d) => ({ ...d, tenantId, applicationId })),
      skipDuplicates: true,
    });
  }

  async create(
    tenantId: string,
    applicationId: string,
    document: NewDocument,
  ): Promise<string> {
    const row = await this.tx.client.applicationDocument.create({
      data: { ...document, tenantId, applicationId },
      select: { id: true },
    });
    return row.id;
  }

  list(tenantId: string, applicationId: string): Promise<DocumentRow[]> {
    return this.tx.client.applicationDocument.findMany({
      where: { tenantId, applicationId },
      select: {
        id: true,
        documentRequirementId: true,
        label: true,
        isRequired: true,
        sortOrder: true,
        collectedAt: true,
        collectionNotes: true,
        fileId: true,
        removedAt: true,
      },
    });
  }

  async setCollection(
    tenantId: string,
    applicationId: string,
    id: string,
    collection: {
      at: Date;
      byTenantUserId: string;
      notes: string | null;
    } | null,
  ): Promise<void> {
    await this.tx.client.applicationDocument.update({
      where: { tenantId_applicationId_id: { tenantId, applicationId, id } },
      data: {
        collectedAt: collection?.at ?? null,
        collectedByTenantUserId: collection?.byTenantUserId ?? null,
        collectionNotes: collection?.notes ?? null,
      },
      select: { id: true },
    });
  }

  async setFile(
    tenantId: string,
    applicationId: string,
    id: string,
    file: { fileId: string; at: Date; byTenantUserId: string } | null,
  ): Promise<void> {
    await this.tx.client.applicationDocument.update({
      where: { tenantId_applicationId_id: { tenantId, applicationId, id } },
      data: {
        fileId: file?.fileId ?? null,
        fileAttachedAt: file?.at ?? null,
        fileAttachedByTenantUserId: file?.byTenantUserId ?? null,
      },
      select: { id: true },
    });
  }

  async markRemoved(
    tenantId: string,
    applicationId: string,
    id: string,
    removal: { at: Date; byTenantUserId: string; reason: string },
  ): Promise<void> {
    await this.tx.client.applicationDocument.update({
      where: { tenantId_applicationId_id: { tenantId, applicationId, id } },
      data: {
        removedAt: removal.at,
        removedByTenantUserId: removal.byTenantUserId,
        removalReason: removal.reason,
      },
      select: { id: true },
    });
  }

  async addEvent(event: NewDocumentEvent): Promise<void> {
    await this.tx.client.applicationDocumentEvent.create({
      data: event,
      select: { id: true },
    });
  }

  listViews(tenantId: string, applicationId: string): Promise<DocumentView[]> {
    return this.tx.client.applicationDocument.findMany({
      where: { tenantId, applicationId },
      select: {
        id: true,
        documentRequirementId: true,
        documentType: { select: { id: true, code: true } },
        label: true,
        instructions: true,
        isRequired: true,
        sortOrder: true,
        collectedAt: true,
        collectedBy: PERSON,
        collectionNotes: true,
        file: {
          select: {
            id: true,
            originalFileName: true,
            contentType: true,
            sizeBytes: true,
          },
        },
        fileAttachedAt: true,
        fileAttachedBy: PERSON,
        addedBy: PERSON,
        removedAt: true,
        removedBy: PERSON,
        removalReason: true,
        events: {
          select: {
            id: true,
            kind: true,
            fileId: true,
            notes: true,
            actor: PERSON,
            createdAt: true,
          },
          orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        },
      },
      orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
    });
  }
}
