export const OBJECT_STORAGE = Symbol('OBJECT_STORAGE');

export interface PresignedUpload {
  /** POST the form fields plus the file (field name "file") to this URL. */
  url: string;
  fields: Record<string, string>;
  expiresAt: Date;
}

export interface SignedUrl {
  url: string;
  expiresAt: Date;
}

export interface ObjectInfo {
  sizeBytes: number;
  contentType: string | null;
}

/**
 * Private object storage (S3). The only boundary to the provider SDK: domain
 * code never sees buckets, credentials or SDK types. Clients write only to
 * staging keys through presigned uploads; permanent objects are written once
 * by the API (server-side copy) and never overwritten. Provider failures
 * surface as AppError FILE_STORAGE_UNAVAILABLE (503).
 */
export interface ObjectStorage {
  /**
   * A presigned POST that only accepts this exact key, content type and
   * size, until it expires.
   */
  presignUpload(input: {
    key: string;
    contentType: string;
    sizeBytes: number;
  }): Promise<PresignedUpload>;
  /** Server-side copy to a new key (the API's only write). */
  copy(sourceKey: string, targetKey: string): Promise<void>;
  /** Null when the object does not exist. */
  head(key: string): Promise<ObjectInfo | null>;
  /** The first `bytes` bytes of the object (fewer if it is shorter). */
  readPrefix(key: string, bytes: number): Promise<Uint8Array>;
  /** A short-lived signed GET that serves the object with these headers. */
  presignDownload(input: {
    key: string;
    contentType: string;
    contentDisposition: string;
  }): Promise<SignedUrl>;
  delete(key: string): Promise<void>;
}
