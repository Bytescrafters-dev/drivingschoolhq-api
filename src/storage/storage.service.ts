import { randomUUID } from 'node:crypto';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { CLOCK, type Clock } from '../common/clock/clock.js';
import { AppError } from '../common/errors/app-error.js';
import {
  StoredFileStatus,
  type StoredFilePurpose,
} from '../generated/prisma/enums.js';
import type { AuthenticatedTenantUser } from '../tenant/auth/interfaces/authenticated-tenant-user.js';
import { tenantRoleHasPermissions } from '../tenant/permissions/tenant-role-permissions.js';
import {
  type AllowedContentType,
  contentDisposition,
  FILE_POLICIES,
  matchesSignature,
  sanitizeFileName,
  SIGNATURE_BYTES,
} from './file-policy.js';
import {
  OBJECT_STORAGE,
  type ObjectStorage,
  type PresignedUpload,
  type SignedUrl,
} from './interfaces/object-storage.js';
import {
  STORED_FILE_REPOSITORY,
  type StoredFile,
  type StoredFileRepository,
} from './interfaces/stored-file.repository.js';

export interface UploadRequest {
  purpose: StoredFilePurpose;
  contentType: string;
  sizeBytes: number;
  fileName: string;
}

export interface CreatedUpload {
  fileId: string;
  upload: PresignedUpload;
}

/** An uploaded file whose permanent copy has been written and checked. */
export interface VerifiedUpload {
  fileId: string;
  purpose: StoredFilePurpose;
  storageKey: string;
}

/** Abandoned uploads (never attached) are removed after this. */
export const PENDING_UPLOAD_MAX_AGE_MS = 24 * 60 * 60 * 1000;
/** Unattached uploads one user may have open at a time. */
export const MAX_PENDING_UPLOADS_PER_USER = 20;

/** Clients may only ever write here (presigned POST). */
export function stagingKey(tenantId: string, fileId: string): string {
  return `uploads/${tenantId}/${fileId}`;
}

/**
 * Tenant file storage.
 *
 * - Clients upload to a STAGING key with a presigned POST. A POST policy can
 *   be reused until it expires, so staging content is never trusted.
 * - Attaching (`attach`) copies the staging object server-side to a fresh
 *   permanent key no client can write, checks THAT copy (size, type, file
 *   signature) and then, inside the caller's transaction, `markAvailable`
 *   records the key under the file row lock — exactly once per upload.
 *   The verified bytes are therefore the stored bytes, forever.
 * - All storage I/O happens outside database transactions.
 * - AVAILABLE files are immutable; reference FKs (Restrict) stop referenced
 *   rows from being deleted. Access is only via short-lived signed URLs that
 *   callers issue after their own authorization.
 */
@Injectable()
export class StorageService {
  private readonly logger = new Logger(StorageService.name);

  constructor(
    @Inject(STORED_FILE_REPOSITORY)
    private readonly files: StoredFileRepository,
    @Inject(OBJECT_STORAGE) private readonly storage: ObjectStorage,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async createUpload(
    actor: AuthenticatedTenantUser,
    request: UploadRequest,
  ): Promise<CreatedUpload> {
    const policy = FILE_POLICIES[request.purpose];
    if (!tenantRoleHasPermissions(actor.role, [policy.uploadPermission])) {
      throw new AppError(
        'FORBIDDEN',
        'TENANT_PERMISSION_DENIED',
        'You do not have permission to upload this kind of file',
      );
    }
    if (
      !(policy.contentTypes as readonly string[]).includes(request.contentType)
    ) {
      throw new AppError(
        'BAD_REQUEST',
        'FILE_TYPE_NOT_ALLOWED',
        `Allowed file types: ${policy.contentTypes.join(', ')}`,
      );
    }
    if (request.sizeBytes < 1 || request.sizeBytes > policy.maxBytes) {
      throw new AppError(
        'BAD_REQUEST',
        'FILE_TOO_LARGE',
        `Files can be at most ${policy.maxBytes / (1024 * 1024)} MB`,
      );
    }
    const since = new Date(
      this.clock.now().getTime() - PENDING_UPLOAD_MAX_AGE_MS,
    );
    const open = await this.files.countPendingByUploader(
      actor.tenantId,
      actor.id,
      since,
    );
    if (open >= MAX_PENDING_UPLOADS_PER_USER) {
      throw new AppError(
        'TOO_MANY_REQUESTS',
        'TOO_MANY_PENDING_UPLOADS',
        'Too many unfinished uploads; attach or wait for them to expire',
      );
    }
    const id = randomUUID();
    await this.files.create({
      id,
      tenantId: actor.tenantId,
      purpose: request.purpose,
      contentType: request.contentType,
      sizeBytes: request.sizeBytes,
      originalFileName: sanitizeFileName(request.fileName),
      uploadedByTenantUserId: actor.id,
    });
    const upload = await this.storage.presignUpload({
      key: stagingKey(actor.tenantId, id),
      contentType: request.contentType,
      sizeBytes: request.sizeBytes,
    });
    return { fileId: id, upload };
  }

  /**
   * Attaches an uploaded file. `work` must run the caller's transaction and
   * call `markAvailable(tenantId, verified)` inside it together with the
   * reference update. Never call this inside a transaction.
   */
  async attach<T>(
    tenantId: string,
    fileId: string,
    purpose: StoredFilePurpose,
    work: (verified: VerifiedUpload) => Promise<T>,
  ): Promise<T> {
    const verified = await this.verifyUploaded(tenantId, fileId, purpose);
    let result: T;
    try {
      result = await work(verified);
    } catch (error) {
      // The copy was never recorded: remove it (best effort).
      await this.deleteQuietly(verified.storageKey);
      throw error;
    }
    await this.deleteQuietly(stagingKey(tenantId, fileId));
    return result;
  }

  /**
   * Records the verified permanent copy. Call INSIDE the transaction that
   * stores the reference; a second use of the upload gets FILE_ALREADY_USED.
   */
  async markAvailable(
    tenantId: string,
    verified: VerifiedUpload,
  ): Promise<StoredFile> {
    const file = await this.files.lockById(tenantId, verified.fileId);
    if (!file || file.purpose !== verified.purpose) throw fileNotFound();
    if (file.status !== StoredFileStatus.PENDING) throw fileAlreadyUsed();
    const at = this.clock.now();
    await this.files.markAvailable(
      tenantId,
      verified.fileId,
      verified.storageKey,
      at,
    );
    return {
      ...file,
      status: StoredFileStatus.AVAILABLE,
      storageKey: verified.storageKey,
      availableAt: at,
    };
  }

  /** A short-lived signed URL. Callers must authorize access first. */
  async signedUrl(
    tenantId: string,
    fileId: string,
    disposition: 'inline' | 'attachment',
  ): Promise<SignedUrl> {
    const file = await this.files.findById(tenantId, fileId);
    if (
      !file ||
      file.status !== StoredFileStatus.AVAILABLE ||
      file.storageKey === null
    ) {
      throw fileNotFound();
    }
    return this.storage.presignDownload({
      key: file.storageKey,
      contentType: file.contentType,
      contentDisposition: contentDisposition(
        disposition,
        file.originalFileName,
      ),
    });
  }

  /**
   * Removes uploads that were never attached. Only PENDING files qualify,
   * and nothing can reference a PENDING file. The row goes first (only while
   * still PENDING, so a racing attach wins), then its staging object; a
   * failed object delete is logged and left to the bucket's lifecycle rule
   * on the uploads/ prefix. Returns how many uploads were removed.
   */
  async removeAbandonedUploads(limit = 100): Promise<number> {
    const before = new Date(
      this.clock.now().getTime() - PENDING_UPLOAD_MAX_AGE_MS,
    );
    let removed = 0;
    for (const file of await this.files.listStalePending(before, limit)) {
      if (await this.files.deleteIfPending(file.tenantId, file.id)) {
        await this.deleteQuietly(stagingKey(file.tenantId, file.id));
        removed++;
      }
    }
    return removed;
  }

  /**
   * Network checks, OUTSIDE any transaction: the staging upload exists with
   * the declared size; it is copied to a fresh permanent key; the COPY is
   * checked for size, type and file signature (staging may change after).
   */
  private async verifyUploaded(
    tenantId: string,
    fileId: string,
    purpose: StoredFilePurpose,
  ): Promise<VerifiedUpload> {
    const file = await this.files.findById(tenantId, fileId);
    if (!file || file.purpose !== purpose) throw fileNotFound();
    if (file.status !== StoredFileStatus.PENDING) throw fileAlreadyUsed();
    const staged = await this.storage.head(stagingKey(tenantId, fileId));
    if (!staged) {
      throw new AppError(
        'CONFLICT',
        'FILE_NOT_UPLOADED',
        'The file has not been uploaded yet',
      );
    }
    const storageKey = `tenants/${tenantId}/files/${fileId}/${randomUUID()}`;
    await this.storage.copy(stagingKey(tenantId, fileId), storageKey);
    try {
      await this.checkContent(file, storageKey);
    } catch (error) {
      await this.deleteQuietly(storageKey);
      throw error;
    }
    return { fileId, purpose, storageKey };
  }

  private async checkContent(file: StoredFile, key: string): Promise<void> {
    const object = await this.storage.head(key);
    if (!object || object.sizeBytes !== file.sizeBytes) {
      throw new AppError(
        'BAD_REQUEST',
        'FILE_SIZE_MISMATCH',
        'The uploaded file does not have the declared size',
      );
    }
    const head = await this.storage.readPrefix(key, SIGNATURE_BYTES);
    if (
      (object.contentType !== null &&
        object.contentType !== file.contentType) ||
      !matchesSignature(file.contentType as AllowedContentType, head)
    ) {
      throw new AppError(
        'BAD_REQUEST',
        'FILE_TYPE_MISMATCH',
        `The uploaded file is not a valid ${file.contentType} file`,
      );
    }
  }

  private async deleteQuietly(key: string): Promise<void> {
    try {
      await this.storage.delete(key);
    } catch {
      // Logged by the adapter; staging keys also expire by lifecycle rule.
      this.logger.warn(`Could not delete ${key}; left for cleanup`);
    }
  }
}

function fileNotFound(): AppError {
  return new AppError('NOT_FOUND', 'FILE_NOT_FOUND', 'File not found');
}

function fileAlreadyUsed(): AppError {
  return new AppError(
    'CONFLICT',
    'FILE_ALREADY_USED',
    'This upload has already been used; upload the file again',
  );
}
