import { parseIsoDate } from '../../../../common/time/calendar-date.js';
import { expectAppError } from '../../../../../test/support/fakes.js';
import {
  assertCertificateDates,
  certificateSummary,
  effectiveCertificate,
} from './certificate-status.js';

const d = parseIsoDate;
const TODAY = d('2026-12-27');
let seq = 0;
const cert = (issued: string, expiry: string, recordedAt = '2026-01-01') => ({
  id: `c${++seq}`,
  issuedDate: d(issued),
  expiryDate: d(expiry),
  recordedAt: new Date(`${recordedAt}T00:00:00Z`),
});

describe('certificateSummary', () => {
  it('is NOT_RECORDED without history', () => {
    expect(certificateSummary([], null, TODAY)).toEqual({
      status: 'NOT_RECORDED',
      current: null,
      daysUntilExpiry: null,
      lastExpiredOn: null,
    });
  });

  it('is VALID beyond the 30-day window and EXPIRING_SOON within it', () => {
    const far = cert('2026-06-01', '2027-01-27');
    expect(certificateSummary([far], null, TODAY)).toMatchObject({
      status: 'VALID',
      current: far,
      daysUntilExpiry: 31,
    });
    const near = cert('2026-06-01', '2027-01-26');
    expect(certificateSummary([near], null, TODAY)).toMatchObject({
      status: 'EXPIRING_SOON',
      daysUntilExpiry: 30,
    });
  });

  it('is still EXPIRING_SOON on the expiry day (0 days) and EXPIRED the next day', () => {
    const c = cert('2025-12-28', '2026-12-27');
    expect(certificateSummary([c], null, TODAY)).toMatchObject({
      status: 'EXPIRING_SOON',
      daysUntilExpiry: 0,
    });
    expect(certificateSummary([], c.expiryDate, d('2026-12-28'))).toMatchObject(
      {
        status: 'EXPIRED',
        current: null,
        lastExpiredOn: '2026-12-27',
      },
    );
  });

  it('never reports VALID when no record covers today', () => {
    const old = cert('2025-01-01', '2025-12-31');
    expect(certificateSummary([old], old.expiryDate, TODAY)).toMatchObject({
      status: 'EXPIRED',
      current: null,
    });
  });

  it('keeps the expired history beside a current record', () => {
    const now = cert('2026-12-01', '2027-11-30');
    expect(certificateSummary([now], d('2026-11-30'), TODAY)).toMatchObject({
      status: 'VALID',
      lastExpiredOn: '2026-11-30',
    });
  });
});

describe('effectiveCertificate', () => {
  it('prefers an early renewal over the older overlapping record', () => {
    const old = cert('2026-01-10', '2027-01-09');
    const renewal = cert('2026-12-20', '2027-12-19');
    expect(effectiveCertificate([renewal, old], TODAY)).toBe(renewal);
    expect(effectiveCertificate([old, renewal], d('2026-12-19'))).toBe(old);
  });

  it('breaks same-day ties by recording time, then id', () => {
    const first = cert('2026-12-01', '2027-11-30', '2026-12-01');
    const second = cert('2026-12-01', '2027-11-30', '2026-12-02');
    expect(effectiveCertificate([second, first], TODAY)).toBe(second);
    const a = { ...first, id: 'a' };
    const b = { ...first, id: 'b' };
    expect(effectiveCertificate([a, b], TODAY)).toBe(b);
    expect(effectiveCertificate([b, a], TODAY)).toBe(b);
  });
});

describe('assertCertificateDates', () => {
  const ok = { inspectionDate: null, issuedDate: TODAY, expiryDate: TODAY };

  it('accepts same-day validity and expired history', () => {
    expect(() => assertCertificateDates(ok, TODAY)).not.toThrow();
    expect(() =>
      assertCertificateDates(
        {
          inspectionDate: d('2024-01-05'),
          issuedDate: d('2024-01-10'),
          expiryDate: d('2025-01-09'),
        },
        TODAY,
      ),
    ).not.toThrow();
  });

  it.each([
    [
      { ...ok, issuedDate: d('2026-12-28'), expiryDate: d('2027-12-27') },
      'TRAINING_CERTIFICATE_ISSUED_IN_FUTURE',
    ],
    [
      { ...ok, expiryDate: d('2026-12-26') },
      'TRAINING_CERTIFICATE_EXPIRY_BEFORE_ISSUE',
    ],
    [
      { ...ok, inspectionDate: d('2026-12-28') },
      'TRAINING_CERTIFICATE_INSPECTION_AFTER_ISSUE',
    ],
  ])('rejects incoherent dates (%#)', async (facts, code) => {
    await expectAppError(
      Promise.resolve().then(() => assertCertificateDates(facts, TODAY)),
      code,
    );
  });
});
