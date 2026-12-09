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
