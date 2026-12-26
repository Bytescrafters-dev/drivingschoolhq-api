import { AppError } from '../../../common/errors/app-error.js';
import type { ScanLookup } from '../../applications/interfaces/licence-application.repository.js';

/**
 * The Student Training ID's QR payload: a versioned prefix plus the
 * application's opaque scanIdentifier, nothing else (no URL, name, NIC or
 * token). The QR is a lookup key, never a credential.
 */
const PREFIX = 'DSHQ1:';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Longest payload a scan accepts (prefix + UUID, with room to spare). */
export const SCAN_CODE_MAX_LENGTH = 100;

export function formatScanCode(scanIdentifier: string): string {
  return `${PREFIX}${scanIdentifier}`;
}

/**
 * The scanIdentifier in a scanned code: the versioned payload or a bare
 * UUID (manual entry). Null when the code isn't one of ours.
 */
export function parseScanCode(code: string): string | null {
  const value = code.trim();
  if (value.length > SCAN_CODE_MAX_LENGTH) return null;
  const id = value.toUpperCase().startsWith(PREFIX)
    ? value.slice(PREFIX.length)
    : value;
  return UUID.test(id) ? id.toLowerCase() : null;
}

const APPLICATION_NUMBER = /^LA-\d{6,}$/;

/**
 * The lookup of a scanned Student Training ID code or a typed application
 * number (exactly one of them).
 */
export function scanLookupOf(input: {
  code?: string;
  applicationNumber?: string;
}): ScanLookup {
  const hasCode = input.code !== undefined;
  if (hasCode === (input.applicationNumber !== undefined)) {
    throw new AppError(
      'BAD_REQUEST',
      'VALIDATION_FAILED',
      'Send either the scanned code or the application number',
    );
  }
  if (hasCode) {
    const scanIdentifier = parseScanCode(input.code!);
    if (!scanIdentifier) {
      throw new AppError(
        'BAD_REQUEST',
        'SCAN_CODE_INVALID',
        'This is not a Student Training ID code',
      );
    }
    return { scanIdentifier };
  }
  // "LA000123" (hyphen omitted, as the list search allows) means LA-000123.
  const applicationNumber = input
    .applicationNumber!.trim()
    .toUpperCase()
    .replace(/^LA(?=\d)/, 'LA-');
  if (!APPLICATION_NUMBER.test(applicationNumber)) {
    throw new AppError(
      'BAD_REQUEST',
      'VALIDATION_FAILED',
      'Application numbers look like LA-000123',
    );
  }
  return { applicationNumber };
}
