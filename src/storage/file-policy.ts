import type { StoredFilePurpose } from '../generated/prisma/enums.js';
import { TenantPermission } from '../tenant/permissions/tenant-permission.js';

export type AllowedContentType = 'image/jpeg' | 'image/png' | 'application/pdf';

export interface FilePolicy {
  contentTypes: readonly AllowedContentType[];
  maxBytes: number;
  /** Tenant permission needed to upload a file for this purpose. */
  uploadPermission: TenantPermission;
}

const MB = 1024 * 1024;

/**
 * Allowed uploads per purpose. Mirrored by the stored_files CHECK
 * constraint; keep both in sync when adding purposes (application scans).
 */
export const FILE_POLICIES: Readonly<Record<StoredFilePurpose, FilePolicy>> = {
  CUSTOMER_PHOTO: {
    contentTypes: ['image/jpeg', 'image/png'],
    maxBytes: 5 * MB,
    uploadPermission: TenantPermission.CUSTOMERS_MANAGE,
  },
  /** Optional scans on an application's document checklist. */
  APPLICATION_DOCUMENT: {
    contentTypes: ['image/jpeg', 'image/png', 'application/pdf'],
    maxBytes: 10 * MB,
    uploadPermission: TenantPermission.APPLICATIONS_MANAGE,
  },
};

/** Leading bytes ("magic numbers") that identify each allowed type. */
const SIGNATURES: Readonly<Record<AllowedContentType, readonly number[]>> = {
  'image/jpeg': [0xff, 0xd8, 0xff],
  'image/png': [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
  // "%PDF-"
  'application/pdf': [0x25, 0x50, 0x44, 0x46, 0x2d],
};

/** Bytes to read from an uploaded object to check its signature. */
export const SIGNATURE_BYTES = 8;

/** Whether the file content starts with the signature of the declared type. */
export function matchesSignature(
  contentType: AllowedContentType,
  head: Uint8Array,
): boolean {
  const signature = SIGNATURES[contentType];
  return (
    head.length >= signature.length &&
    signature.every((byte, index) => head[index] === byte)
  );
}

/**
 * A display-only file name: no path, control characters or quotes,
 * whitespace collapsed, at most 200 characters. Never used as a storage key.
 */
export function sanitizeFileName(raw: string, fallback = 'file'): string {
  const base = raw.split(/[\\/]/).pop() ?? '';
  const clean = base
    // Control characters, quotes and angle brackets never belong in a name.
    // oxlint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f"<>]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 200);
  return clean || fallback;
}

/** Content-Disposition with an ASCII fallback and an RFC 5987 UTF-8 name. */
export function contentDisposition(
  disposition: 'inline' | 'attachment',
  fileName: string,
): string {
  // Backslashes and semicolons would break the quoted header value.
  const ascii = fileName.replace(/[^\x20-\x7e]/g, '_').replace(/[\\;]/g, '_');
  // RFC 5987 attr-chars exclude ' ( ) * ! which encodeURIComponent keeps.
  const encoded = encodeURIComponent(fileName).replace(
    /['()*!]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `${disposition}; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}
