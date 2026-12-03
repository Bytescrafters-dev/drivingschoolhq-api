import type {
  StoredFilePurpose,
  StoredFileStatus,
} from '../../generated/prisma/enums.js';

export const STORED_FILE_REPOSITORY = Symbol('STORED_FILE_REPOSITORY');

export interface StoredFile {
  id: string;
  tenantId: string;
  purpose: StoredFilePurpose;
  /** Permanent object; null until the file is AVAILABLE. */
  storageKey: string | null;
  contentType: string;
  sizeBytes: number;
  originalFileName: string;
  status: StoredFileStatus;
  uploadedByTenantUserId: string;
  createdAt: Date;
  availableAt: Date | null;
}

export interface NewStoredFile {
  id: string;
  tenantId: string;
  purpose: StoredFilePurpose;
  contentType: string;
  sizeBytes: number;
  originalFileName: string;
  uploadedByTenantUserId: string;
}

export interface StoredFileRepository {
  create(file: NewStoredFile): Promise<StoredFile>;
  findById(tenantId: string, id: string): Promise<StoredFile | null>;
  /** SELECT … FOR UPDATE; call inside a transaction. */
  lockById(tenantId: string, id: string): Promise<StoredFile | null>;
  markAvailable(
    tenantId: string,
    id: string,
    storageKey: string,
    at: Date,
  ): Promise<void>;
  /** PENDING uploads of one user created after `since`. */
  countPendingByUploader(
    tenantId: string,
    tenantUserId: string,
    since: Date,
  ): Promise<number>;
  /** PENDING files created before `before` (oldest first). */
  listStalePending(
    before: Date,
    limit: number,
  ): Promise<Pick<StoredFile, 'id' | 'tenantId'>[]>;
  /** Deletes the row only while it is still PENDING. */
  deleteIfPending(tenantId: string, id: string): Promise<boolean>;
}
