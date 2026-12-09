import { StoredFileStatus } from '../../src/generated/prisma/enums.js';
import type {
  ObjectInfo,
  ObjectStorage,
  PresignedUpload,
  SignedUrl,
} from '../../src/storage/interfaces/object-storage.js';
import type {
  NewStoredFile,
  StoredFile,
  StoredFileRepository,
} from '../../src/storage/interfaces/stored-file.repository.js';

/** Smallest valid-looking files for signature checks. */
export const JPEG_BYTES = new Uint8Array([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01,
]);
export const PNG_BYTES = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
]);
/** "%PDF-1.7" plus a newline. */
export const PDF_BYTES = new TextEncoder().encode('%PDF-1.7\n%\n');

interface StoredObject {
  bytes: Uint8Array;
  contentType: string;
}

/**
 * In-memory stand-in for S3. `put` plays the client's direct upload; signed
 * URLs are fake but carry the key and headers so tests can assert on them.
 */
export class InMemoryObjectStorage implements ObjectStorage {
  readonly objects = new Map<string, StoredObject>();
  readonly deleted: string[] = [];
  /** Simulates a storage outage for deletes. */
  failDeletes = false;

  put(key: string, bytes: Uint8Array, contentType: string): void {
    this.objects.set(key, { bytes, contentType });
  }

  async presignUpload(input: {
    key: string;
    contentType: string;
    sizeBytes: number;
  }): Promise<PresignedUpload> {
    return {
      url: 'https://storage.test/upload',
      fields: {
        key: input.key,
        'Content-Type': input.contentType,
        policy: `max=${input.sizeBytes}`,
      },
      expiresAt: new Date(Date.now() + 600_000),
    };
  }

  async copy(sourceKey: string, targetKey: string): Promise<void> {
    const object = this.objects.get(sourceKey);
    if (!object) throw new Error(`no object ${sourceKey}`);
    this.objects.set(targetKey, {
      bytes: object.bytes.slice(),
      contentType: object.contentType,
    });
  }

  async head(key: string): Promise<ObjectInfo | null> {
    const object = this.objects.get(key);
    return object
      ? { sizeBytes: object.bytes.length, contentType: object.contentType }
      : null;
  }

  async readPrefix(key: string, bytes: number): Promise<Uint8Array> {
    return (this.objects.get(key)?.bytes ?? new Uint8Array()).slice(0, bytes);
  }

  async presignDownload(input: {
    key: string;
    contentType: string;
    contentDisposition: string;
  }): Promise<SignedUrl> {
    const params = new URLSearchParams({
      'response-content-type': input.contentType,
      'response-content-disposition': input.contentDisposition,
    });
    return {
      url: `https://storage.test/${input.key}?${params.toString()}`,
      expiresAt: new Date(Date.now() + 300_000),
    };
  }

  async delete(key: string): Promise<void> {
    if (this.failDeletes) throw new Error('storage unavailable');
    this.objects.delete(key);
    this.deleted.push(key);
  }
}

export class InMemoryStoredFileRepository implements StoredFileRepository {
  readonly rows: StoredFile[] = [];

  async create(file: NewStoredFile): Promise<StoredFile> {
    const row: StoredFile = {
      ...file,
      storageKey: null,
      status: StoredFileStatus.PENDING,
      createdAt: new Date(),
      availableAt: null,
    };
    this.rows.push(row);
    return { ...row };
  }

  async findById(tenantId: string, id: string) {
    const row = this.rows.find((r) => r.tenantId === tenantId && r.id === id);
    return row ? { ...row } : null;
  }

  lockById(tenantId: string, id: string) {
    return this.findById(tenantId, id);
  }

  async markAvailable(
    tenantId: string,
    id: string,
    storageKey: string,
    at: Date,
  ) {
    const row = this.rows.find((r) => r.tenantId === tenantId && r.id === id)!;
    row.status = StoredFileStatus.AVAILABLE;
    row.storageKey = storageKey;
    row.availableAt = at;
  }

  async countPendingByUploader(
    tenantId: string,
    tenantUserId: string,
    since: Date,
  ) {
    return this.rows.filter(
      (r) =>
        r.tenantId === tenantId &&
        r.uploadedByTenantUserId === tenantUserId &&
        r.status === StoredFileStatus.PENDING &&
        r.createdAt >= since,
    ).length;
  }

  async listStalePending(before: Date, limit: number) {
    return this.rows
      .filter(
        (r) => r.status === StoredFileStatus.PENDING && r.createdAt < before,
      )
      .slice(0, limit)
      .map(({ id, tenantId }) => ({ id, tenantId }));
  }

  async deleteIfPending(tenantId: string, id: string) {
    const index = this.rows.findIndex(
      (r) =>
        r.tenantId === tenantId &&
        r.id === id &&
        r.status === StoredFileStatus.PENDING,
    );
    if (index < 0) return false;
    this.rows.splice(index, 1);
    return true;
  }
}
