import {
  CopyObjectCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  S3Client,
  S3ServiceException,
} from '@aws-sdk/client-s3';
import { createPresignedPost } from '@aws-sdk/s3-presigned-post';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { CLOCK, type Clock } from '../../common/clock/clock.js';
import { AppError } from '../../common/errors/app-error.js';
import type { Env } from '../../config/env.js';
import type {
  ObjectInfo,
  ObjectStorage,
  PresignedUpload,
  SignedUrl,
} from '../interfaces/object-storage.js';

/**
 * AWS S3 (or S3-compatible) adapter. Credentials come from the AWS default
 * provider chain (IAM role in production) and are never logged. Provider
 * errors are logged by operation/key and mapped to FILE_STORAGE_UNAVAILABLE.
 */
@Injectable()
export class S3ObjectStorage implements ObjectStorage {
  private readonly logger = new Logger(S3ObjectStorage.name);
  private readonly client: S3Client;
  private readonly bucket: string;
  private readonly uploadTtl: number;
  private readonly downloadTtl: number;

  constructor(
    config: ConfigService<Env, true>,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {
    this.bucket = config.get('S3_BUCKET', { infer: true });
    this.uploadTtl = config.get('STORAGE_UPLOAD_URL_TTL_SECONDS', {
      infer: true,
    });
    this.downloadTtl = config.get('STORAGE_DOWNLOAD_URL_TTL_SECONDS', {
      infer: true,
    });
    this.client = new S3Client({
      region: config.get('S3_REGION', { infer: true }),
      endpoint: config.get('S3_ENDPOINT', { infer: true }),
      forcePathStyle: config.get('S3_FORCE_PATH_STYLE', { infer: true }),
    });
  }

  presignUpload(input: {
    key: string;
    contentType: string;
    sizeBytes: number;
  }): Promise<PresignedUpload> {
    return this.call('presignUpload', input.key, async () => {
      const { url, fields } = await createPresignedPost(this.client, {
        Bucket: this.bucket,
        Key: input.key,
        Fields: { 'Content-Type': input.contentType },
        Conditions: [
          ['eq', '$Content-Type', input.contentType],
          ['content-length-range', input.sizeBytes, input.sizeBytes],
        ],
        Expires: this.uploadTtl,
      });
      return { url, fields, expiresAt: this.expiry(this.uploadTtl) };
    });
  }

  copy(sourceKey: string, targetKey: string): Promise<void> {
    return this.call('copy', targetKey, async () => {
      await this.client.send(
        new CopyObjectCommand({
          Bucket: this.bucket,
          Key: targetKey,
          CopySource: `${this.bucket}/${sourceKey}`,
          MetadataDirective: 'COPY',
        }),
      );
    });
  }

  head(key: string): Promise<ObjectInfo | null> {
    return this.call('head', key, async () => {
      try {
        const head = await this.client.send(
          new HeadObjectCommand({ Bucket: this.bucket, Key: key }),
        );
        return {
          sizeBytes: head.ContentLength ?? 0,
          contentType: head.ContentType ?? null,
        };
      } catch (error) {
        if (isNotFound(error)) return null;
        throw error;
      }
    });
  }

  readPrefix(key: string, bytes: number): Promise<Uint8Array> {
    return this.call('readPrefix', key, async () => {
      const object = await this.client.send(
        new GetObjectCommand({
          Bucket: this.bucket,
          Key: key,
          Range: `bytes=0-${bytes - 1}`,
        }),
      );
      const body = object.Body
        ? await object.Body.transformToByteArray()
        : null;
      return body ? body.slice(0, bytes) : new Uint8Array();
    });
  }

  presignDownload(input: {
    key: string;
    contentType: string;
    contentDisposition: string;
  }): Promise<SignedUrl> {
    return this.call('presignDownload', input.key, async () => {
      const url = await getSignedUrl(
        this.client,
        new GetObjectCommand({
          Bucket: this.bucket,
          Key: input.key,
          ResponseContentType: input.contentType,
          ResponseContentDisposition: input.contentDisposition,
        }),
        { expiresIn: this.downloadTtl },
      );
      return { url, expiresAt: this.expiry(this.downloadTtl) };
    });
  }

  delete(key: string): Promise<void> {
    return this.call('delete', key, async () => {
      await this.client.send(
        new DeleteObjectCommand({ Bucket: this.bucket, Key: key }),
      );
    });
  }

  private async call<T>(
    operation: string,
    key: string,
    work: () => Promise<T>,
  ): Promise<T> {
    try {
      return await work();
    } catch (error) {
      if (error instanceof AppError) throw error;
      this.logger.error(
        `Object storage ${operation} failed for ${key}: ${errorName(error)}`,
      );
      throw new AppError(
        'UNAVAILABLE',
        'FILE_STORAGE_UNAVAILABLE',
        'File storage is temporarily unavailable; please try again',
      );
    }
  }

  private expiry(seconds: number): Date {
    return new Date(this.clock.now().getTime() + seconds * 1000);
  }
}

/**
 * 404 for a missing key. AWS answers 403 instead when the role lacks
 * s3:ListBucket, which the documented IAM policy grants for our prefixes.
 */
function isNotFound(error: unknown): boolean {
  return (
    error instanceof S3ServiceException &&
    (error.name === 'NotFound' ||
      error.name === 'NoSuchKey' ||
      error.$metadata.httpStatusCode === 404)
  );
}

function errorName(error: unknown): string {
  return error instanceof Error ? error.name : 'UnknownError';
}
