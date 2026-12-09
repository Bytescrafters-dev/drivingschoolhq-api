import { formatScanCode, parseScanCode } from './scan-code.js';

const ID = '3f2b8c1e-9d4a-4e6b-8a7c-1b2d3e4f5a6b';

describe('scan code', () => {
  it('round-trips the versioned payload', () => {
    expect(formatScanCode(ID)).toBe(`DSHQ1:${ID}`);
    expect(parseScanCode(formatScanCode(ID))).toBe(ID);
  });

  it('accepts a bare UUID and normalises case and spaces', () => {
    expect(parseScanCode(ID)).toBe(ID);
    expect(parseScanCode(`  dshq1:${ID.toUpperCase()} `)).toBe(ID);
  });

  it('rejects codes that are not ours', () => {
    for (const code of [
      '',
      'hello',
      `DSHQ2:${ID}`,
      `DSHQ1:${ID}x`,
      `https://example.com/${ID}`,
      `DSHQ1:${'a'.repeat(200)}`,
    ]) {
      expect(parseScanCode(code)).toBeNull();
    }
  });
});
