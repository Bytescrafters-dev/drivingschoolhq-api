import { randomUUID } from 'node:crypto';
import {
  CreateBucketCommand,
  HeadBucketCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { ConfigService } from '@nestjs/config';
import { validateEnv, type Env } from '../../src/config/env.js';
import { contentDisposition } from '../../src/storage/file-policy.js';
import { S3ObjectStorage } from '../../src/storage/infra/s3-object-storage.js';
import { FixedClock } from '../support/fakes.js';
import { JPEG_BYTES, PNG_BYTES } from '../support/storage-fakes.js';

/**
 * Runs the real S3 adapter against the S3-compatible server from
 * docker-compose (`docker compose up -d s3`), with authentication enabled so
 * signatures and POST policy conditions are enforced.
 */
describe('S3ObjectStorage (real S3-compatible server)', () => {
  const env = validateEnv(process.env);
  const storage = new S3ObjectStorage(
    new ConfigService<Env, true>(env as unknown as Record<string, unknown>),
    new FixedClock(new Date()),
  );

  beforeAll(async () => {
    const client = new S3Client({
      region: env.S3_REGION,
      endpoint: env.S3_ENDPOINT,
      forcePathStyle: env.S3_FORCE_PATH_STYLE,
    });
    try {
      await client.send(new HeadBucketCommand({ Bucket: env.S3_BUCKET }));
    } catch (error) {
      if ((error as { code?: string }).code === 'ECONNREFUSED') {
        throw new Error(
          `No S3 server at ${env.S3_ENDPOINT}: run "docker compose up -d s3"`,
        );
      }
      await client.send(new CreateBucketCommand({ Bucket: env.S3_BUCKET }));
    }
    client.destroy();
  });

  /** What a browser does with a presigned POST. */
  async function post(
    upload: { url: string; fields: Record<string, string> },
    bytes: Uint8Array,
    contentType: string,
  ): Promise<number> {
    const form = new FormData();
    for (const [name, value] of Object.entries(upload.fields)) {
      form.append(name, value);
    }
    form.append(
      'file',
      new Blob([Uint8Array.from(bytes)], { type: contentType }),
    );
    return (await fetch(upload.url, { method: 'POST', body: form })).status;
  }

  const key = () => `tenants/${randomUUID()}/files/${randomUUID()}`;

  it('uploads with a presigned POST, reads and serves the object', async () => {
    const objectKey = key();
    const upload = await storage.presignUpload({
      key: objectKey,
      contentType: 'image/jpeg',
      sizeBytes: JPEG_BYTES.length,
    });
    expect(await post(upload, JPEG_BYTES, 'image/jpeg')).toBeLessThan(300);

    expect(await storage.head(objectKey)).toEqual({
      sizeBytes: JPEG_BYTES.length,
      contentType: 'image/jpeg',
    });
    expect(Array.from(await storage.readPrefix(objectKey, 3))).toEqual([
      0xff, 0xd8, 0xff,
    ]);

    const { url } = await storage.presignDownload({
      key: objectKey,
      contentType: 'image/jpeg',
      contentDisposition: contentDisposition('inline', 'nimal.jpg'),
    });
    const res = await fetch(url);
    expect(res.status).toBe(200);
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(JPEG_BYTES);

    await storage.delete(objectKey);
    expect(await storage.head(objectKey)).toBeNull();
  });

  it('keeps a server-side copy unchanged when the upload form is reused', async () => {
    const staging = key();
    const permanent = key();
    const upload = await storage.presignUpload({
      key: staging,
      contentType: 'image/jpeg',
      sizeBytes: JPEG_BYTES.length,
    });
    expect(await post(upload, JPEG_BYTES, 'image/jpeg')).toBeLessThan(300);
    await storage.copy(staging, permanent);

    // The same presigned form still works until it expires — but only for
    // the staging key, so the permanent copy cannot change.
    const swapped = new Uint8Array(JPEG_BYTES.length).fill(0x41);
    swapped.set([0xff, 0xd8, 0xff]);
    expect(await post(upload, swapped, 'image/jpeg')).toBeLessThan(300);
    expect(Array.from(await storage.readPrefix(staging, 4))[3]).toBe(0x41);
    expect(await storage.readPrefix(permanent, JPEG_BYTES.length)).toEqual(
      JPEG_BYTES,
    );
    expect(await storage.head(permanent)).toEqual({
      sizeBytes: JPEG_BYTES.length,
      contentType: 'image/jpeg',
    });
  });

  it('maps provider failures to FILE_STORAGE_UNAVAILABLE', async () => {
    await expect(storage.copy(key(), key())).rejects.toMatchObject({
      code: 'FILE_STORAGE_UNAVAILABLE',
    });
  });

  it('rejects uploads that break the POST conditions', async () => {
    const objectKey = key();
    const upload = await storage.presignUpload({
      key: objectKey,
      contentType: 'image/jpeg',
      sizeBytes: JPEG_BYTES.length,
    });
    // Another size than the one signed.
    const bigger = new Uint8Array([...JPEG_BYTES, 0, 0, 0, 0]);
    expect(await post(upload, bigger, 'image/jpeg')).toBeGreaterThanOrEqual(
      400,
    );
    // Another content type than the one signed.
    const tampered = {
      ...upload,
      fields: { ...upload.fields, 'Content-Type': 'image/png' },
    };
    expect(
      await post(tampered, PNG_BYTES.slice(0, 12), 'image/png'),
    ).toBeGreaterThanOrEqual(400);
    // Another key than the one signed.
    const elsewhere = { ...upload, fields: { ...upload.fields, key: key() } };
    expect(
      await post(elsewhere, JPEG_BYTES, 'image/jpeg'),
    ).toBeGreaterThanOrEqual(400);
    expect(await storage.head(objectKey)).toBeNull();
  });

  it('refuses unsigned or tampered downloads', async () => {
    const objectKey = key();
    const upload = await storage.presignUpload({
      key: objectKey,
      contentType: 'image/jpeg',
      sizeBytes: JPEG_BYTES.length,
    });
    await post(upload, JPEG_BYTES, 'image/jpeg');
    const { url } = await storage.presignDownload({
      key: objectKey,
      contentType: 'image/jpeg',
      contentDisposition: 'inline',
    });
    const unsigned = new URL(url);
    unsigned.search = '';
    expect((await fetch(unsigned)).status).toBe(403);
    const tampered = new URL(url);
    tampered.pathname = tampered.pathname.replace(/[^/]+$/, randomUUID());
    expect((await fetch(tampered)).status).toBe(403);
  });
});
