import { expectAppError, FixedClock } from '../../test/support/fakes.js';
import { staffActor } from '../../test/support/customer-fakes.js';
import {
  InMemoryObjectStorage,
  InMemoryStoredFileRepository,
  JPEG_BYTES,
  PNG_BYTES,
} from '../../test/support/storage-fakes.js';
import {
  MAX_PENDING_UPLOADS_PER_USER,
  PENDING_UPLOAD_MAX_AGE_MS,
  StorageService,
  stagingKey,
  type VerifiedUpload,
} from './storage.service.js';

function setup() {
  const objects = new InMemoryObjectStorage();
  const files = new InMemoryStoredFileRepository();
  const clock = new FixedClock();
  const service = new StorageService(files, objects, clock);
  const actor = staffActor();
  const upload = (
    overrides: Partial<{ contentType: string; sizeBytes: number }> = {},
  ) =>
    service.createUpload(actor, {
      purpose: 'CUSTOMER_PHOTO',
      contentType: 'image/jpeg',
      sizeBytes: JPEG_BYTES.length,
      fileName: '../me.jpg',
      ...overrides,
    });
  const staged = (fileId: string, bytes = JPEG_BYTES, type = 'image/jpeg') =>
    objects.put(stagingKey(actor.tenantId, fileId), bytes, type);
  /** Attaches like an owning module: markAvailable inside its "transaction". */
  const attach = (fileId: string, tenantId = actor.tenantId) =>
    service.attach(tenantId, fileId, 'CUSTOMER_PHOTO', (verified) =>
      service.markAvailable(tenantId, verified),
    );
  return { service, objects, files, clock, actor, upload, staged, attach };
}

describe('StorageService', () => {
  describe('createUpload', () => {
    it('records a pending file and presigns its staging key only', async () => {
      const { upload, files, actor } = setup();
      const { fileId, upload: presigned } = await upload();
      expect(files.rows[0]).toMatchObject({
        id: fileId,
        tenantId: actor.tenantId,
        storageKey: null,
        status: 'PENDING',
        originalFileName: 'me.jpg',
        uploadedByTenantUserId: actor.id,
      });
      expect(presigned.fields).toMatchObject({
        key: `uploads/${actor.tenantId}/${fileId}`,
        'Content-Type': 'image/jpeg',
      });
    });

    it('enforces the purpose policy', async () => {
      const { upload } = setup();
      await expectAppError(
        upload({ contentType: 'application/pdf' }),
        'FILE_TYPE_NOT_ALLOWED',
      );
      await expectAppError(
        upload({ sizeBytes: 5 * 1024 * 1024 + 1 }),
        'FILE_TOO_LARGE',
      );
    });

    it('requires the permission for the purpose', async () => {
      const { service } = setup();
      const instructor = { ...staffActor(), role: 'INSTRUCTOR' as const };
      await expectAppError(
        service.createUpload(instructor, {
          purpose: 'CUSTOMER_PHOTO',
          contentType: 'image/jpeg',
          sizeBytes: 10,
          fileName: 'a.jpg',
        }),
        'TENANT_PERMISSION_DENIED',
      );
    });

    it('caps unfinished uploads per user', async () => {
      const { upload } = setup();
      for (let i = 0; i < MAX_PENDING_UPLOADS_PER_USER; i++) await upload();
      await expectAppError(upload(), 'TOO_MANY_PENDING_UPLOADS');
    });
  });

  describe('attach', () => {
    it('copies the upload to a fresh permanent key, once', async () => {
      const { attach, upload, staged, objects, files, actor } = setup();
      const { fileId } = await upload();
      staged(fileId);

      const file = await attach(fileId);
      expect(file.storageKey).toMatch(
        new RegExp(`^tenants/${actor.tenantId}/files/${fileId}/[0-9a-f-]{36}$`),
      );
      expect(files.rows[0]).toMatchObject({
        status: 'AVAILABLE',
        storageKey: file.storageKey,
      });
      expect(objects.objects.get(file.storageKey!)?.bytes).toEqual(JPEG_BYTES);
      // The staging object is removed after a successful attach.
      expect(objects.objects.has(stagingKey(actor.tenantId, fileId))).toBe(
        false,
      );
      staged(fileId);
      await expectAppError(attach(fileId), 'FILE_ALREADY_USED');
    });

    it('keeps the verified bytes even if staging is overwritten afterwards', async () => {
      const { attach, upload, staged, objects } = setup();
      const { fileId } = await upload();
      staged(fileId);
      const file = await attach(fileId);
      // A reused presigned POST can only ever write the staging key.
      staged(fileId, new Uint8Array(JPEG_BYTES.length).fill(0x41));
      expect(objects.objects.get(file.storageKey!)?.bytes).toEqual(JPEG_BYTES);
    });

    it('rejects missing, resized or disguised uploads and removes the copy', async () => {
      const { attach, upload, staged, objects, actor } = setup();
      const { fileId } = await upload();

      await expectAppError(attach(fileId), 'FILE_NOT_UPLOADED');
      staged(fileId, JPEG_BYTES.slice(0, 5));
      await expectAppError(attach(fileId), 'FILE_SIZE_MISMATCH');
      staged(fileId, PNG_BYTES, 'image/jpeg');
      await expectAppError(attach(fileId), 'FILE_TYPE_MISMATCH');
      staged(fileId, JPEG_BYTES, 'image/png');
      await expectAppError(attach(fileId), 'FILE_TYPE_MISMATCH');
      // No permanent copies are left behind.
      expect(
        [...objects.objects.keys()].filter((k) => k.startsWith('tenants/')),
      ).toEqual([]);
      expect(objects.objects.has(stagingKey(actor.tenantId, fileId))).toBe(
        true,
      );
    });

    it('removes the copy when the caller transaction fails', async () => {
      const { service, upload, staged, objects, actor } = setup();
      const { fileId } = await upload();
      staged(fileId);
      let copied: VerifiedUpload | undefined;
      await expect(
        service.attach(actor.tenantId, fileId, 'CUSTOMER_PHOTO', (verified) => {
          copied = verified;
          return Promise.reject(new Error('rolled back'));
        }),
      ).rejects.toThrow('rolled back');
      expect(objects.objects.has(copied!.storageKey)).toBe(false);
    });

    it("hides other tenants' files", async () => {
      const { attach, upload, staged } = setup();
      const { fileId } = await upload();
      staged(fileId);
      await expectAppError(
        attach(fileId, staffActor().tenantId),
        'FILE_NOT_FOUND',
      );
    });
  });

  describe('signedUrl', () => {
    it('signs the permanent copy of available files, with name and type', async () => {
      const { service, attach, upload, staged, actor } = setup();
      const { fileId } = await upload();
      await expectAppError(
        service.signedUrl(actor.tenantId, fileId, 'inline'),
        'FILE_NOT_FOUND',
      );
      staged(fileId);
      const file = await attach(fileId);
      const { url } = await service.signedUrl(actor.tenantId, fileId, 'inline');
      const signed = new URL(url);
      expect(signed.pathname).toBe(`/${file.storageKey}`);
      expect(signed.searchParams.get('response-content-disposition')).toContain(
        'inline; filename="me.jpg"',
      );
    });
  });

  describe('removeAbandonedUploads', () => {
    function age(
      files: InMemoryStoredFileRepository,
      clock: FixedClock,
      ids: string[],
    ) {
      for (const row of files.rows.filter((r) => ids.includes(r.id))) {
        row.createdAt = new Date(
          clock.now().getTime() - PENDING_UPLOAD_MAX_AGE_MS - 1,
        );
      }
    }

    it('removes stale pending uploads only', async () => {
      const { service, attach, upload, staged, objects, files, clock, actor } =
        setup();
      const stale = await upload();
      const attached = await upload();
      const fresh = await upload();
      staged(stale.fileId);
      staged(attached.fileId);
      await attach(attached.fileId);
      age(files, clock, [stale.fileId, attached.fileId]);

      expect(await service.removeAbandonedUploads()).toBe(1);
      expect(files.rows.map((r) => r.id).sort()).toEqual(
        [attached.fileId, fresh.fileId].sort(),
      );
      expect(objects.deleted).toContain(
        stagingKey(actor.tenantId, stale.fileId),
      );
    });

    it('keeps going when object deletes fail', async () => {
      const { service, upload, objects, files, clock } = setup();
      const a = await upload();
      const b = await upload();
      age(files, clock, [a.fileId, b.fileId]);
      objects.failDeletes = true;
      expect(await service.removeAbandonedUploads()).toBe(2);
      expect(files.rows).toEqual([]);
    });
  });
});
